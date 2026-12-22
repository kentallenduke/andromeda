import Atk from 'gi://Atk';
import Cairo from 'cairo';
import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Graphene from 'gi://Graphene';
import Meta from 'gi://Meta';
import Mtk from 'gi://Mtk';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from '../lib/st.js';

import * as AppFavorites from 'resource:///org/gnome/shell/ui/appFavorites.js';
import {AppMenu} from 'resource:///org/gnome/shell/ui/appMenu.js';
import * as DND from 'resource:///org/gnome/shell/ui/dnd.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import {adjustAnimationTime} from 'resource:///org/gnome/shell/misc/animationUtils.js';
import {ControlsState} from 'resource:///org/gnome/shell/ui/overviewControls.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {WorkspaceSwitcherPopup} from 'resource:///org/gnome/shell/ui/workspaceSwitcherPopup.js';
import {InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';

import {registerShader} from '../lib/shaderEffect.js';
import {isUserSession} from '../lib/sessionMode.js';
import {appIcon} from '../lib/appIconOverrides.js';
import {ATTENTION_FILL_DURATION, ATTENTION_GLOW_HOLD, ATTENTION_REPEAT_PAUSE, HOP_SEQUENCE, JUMP_SEQUENCE,
    attentionGlowMargin, attentionGlowOpacity, attentionGlowProfile,
    attentionHopOffset, attentionJumpOffset} from '../lib/attentionMotion.js';
import {currentApp, watchAppIdentity} from '../lib/appIdentity.js';
import {wantsLightClass, connectShellStyle, disconnectShellStyle} from '../lib/shellStyle.js';
import {cubicBezier, setTimelineBezier} from '../lib/easing.js';
import {IconPlate, setIconCircles, setIconShape, setThemedIcons} from '../lib/iconPlate.js';
import {DeskIcon} from '../lib/deskIcon.js';
import {iconShapeRadii} from '../lib/iconShapeGeometry.js';
import {activationFeedback, DIP_DURATION, HOP_DURATION, HOP_LANDING, hopFrame, LAUNCH_WAIT, launchState, launchTarget,
    LINE_DELAY, LINE_GROW, RING_FADE, STOP_GRACE} from '../lib/launchFeedback.js';
import {LampEffect} from '../lib/lampEffect.js';
import {lampSheet} from '../lib/lampSheet.js';
import {LaunchRing} from '../lib/launchRing.js';
import {LaunchCard, prepareLaunchShadows} from '../lib/launchCard.js';
import {WindowSizeStore} from '../lib/windowSizeStore.js';
import {MotionTrace} from '../lib/motionTrace.js';
import {PendingLaunches} from '../lib/pendingLaunches.js';
import {acquireWindowEffects, isIconMotionWindow, WindowIconMotion} from '../lib/windowEffects.js';
import {appDragActive, guardAppDrag} from '../lib/appDrag.js';
import {saveFavorite} from '../lib/favoriteOrder.js';
import {APP_MENU_EDGE_MARGIN, appIconMenuPosition, appMenuIcon,
    FILES_USER_DIRECTORIES, filesMenuPlaces, filesMenuTrash} from '../lib/appIconMenu.js';
import {appMenuRunning, appWindows as menuAppWindows, canFavoriteApp, canOpenAppWindow, canShowAppDetails, closeApp,
    EXTENSIONS_APP_ID, getWindowApp as menuWindowApp, hasDesktopEntry, newAppWindow,
    SETTINGS_APP_ID, showAppDetails} from '../lib/appMenuActions.js';
import {addGroupedMenuShadow, GroupedMenu, menuItemHasIcon, setMenuItemIcon} from '../lib/groupedMenu.js';
import {MenuTray} from '../lib/menuTray.js';
import {addSoftShadow} from '../lib/softShadow.js';
import {registerGlassProvider, unregisterGlassProvider} from '../lib/glassRegistration.js';
import {setOffscreenRedirect} from '../lib/offscreenRedirect.js';
import {queueMappedDeferredWork} from '../lib/desktopStartup.js';
import {deskPillAccessibleName, deskPillArrowOpacity, deskPillCanSwitch, deskPillLayout, deskPillMetrics, deskPillMotion,
    deskPillScroll, deskPillSlotLength, deskPillSlotStep, deskPillTarget, deskPillTrackLength, deskPinOffset, DESK_PILL_APPEAR_DURATION,
    DESK_PILL_APPEAR_SCALE, DESK_PILL_CLOSE_DELAY, DESK_PILL_COLLAPSE_DELAY, DESK_PILL_COLLAPSE_DURATION,
    DESK_PILL_EXPAND_DURATION, DESK_PILL_FADE_IN_DELAY, DESK_PILL_FADE_IN_DURATION, DESK_PILL_FADE_OUT_DURATION,
    DESK_PILL_HOVER_DWELL, DESK_PILL_INERT_OPACITY, DESK_PILL_NAME_MAX_WIDTH, DESK_PILL_SIZING_NUMBERS, DESK_PILL_SLIDE_CURVE,
    DESK_PILL_TOOLTIP_DELAY, DESK_PILL_TOUCH_HOLD} from '../lib/deskPill.js';
import {DeskSwipeFollower} from '../lib/deskSwipe.js';
import {deskName} from '../lib/desksSettings.js';
import {desktopHost, io, watchDesktop} from '../lib/desktopStore.js';
import {confirmEmptyTrash, queryTrashCount} from '../lib/trash.js';
import {sessionExit} from '../lib/sessionExit.js';
import {hasOnlyHiddenPlayerWindows, isHiddenPlayerWindow, WindowParentWatch} from '../lib/hiddenWindows.js';
import {spring} from '../lib/spring.js';
import {notificationSourceAppId, rememberTaskbarNotificationRemoval, taskbarDotGeometry, taskbarDotShown, taskbarNotificationArrived,
    taskbarNotificationCounts, taskbarNotificationGlowAllowed, taskbarNumberGeometry, taskbarPhoneGlowAllowed,
    taskbarShortcutNumbers} from '../lib/taskbarDots.js';
import {COMPACT, TASKBAR_START_INSET, barRestingRect, edgeHitZones, taskbarEdge, taskbarPlateOffset,
    taskbarTable, tilesFillArea, filletNotch, slidingNotch} from '../lib/taskbarGeometry.js';
import {DESK_NUMBER_ROLL, deskNumberRoll, draw as drawPillIcon,
    MOTIONS as PILL_ICON_MOTIONS} from '../lib/taskbarIconMotion.js';
import {isActiveAppSlot, moveAppSlot} from '../lib/taskbarOrder.js';
import {overflowFrame, overflowPositions, overflowLayout} from '../lib/taskbarOverflow.js';
import {taskbarDragSqueeze, taskbarWindowLayout} from '../lib/taskbarTitles.js';
import {TouchOverviewSwipe} from '../lib/touchSwipe.js';
import {TaskbarPreviews} from './taskbarPreviews.js';
import {easeActor, motionTime, scaleStiffness, STANDARD, STANDARD_DECELERATE, STANDARD_ACCELERATE,
    EMPHASIZED_DECELERATE, EMPHASIZED_ACCELERATE, TASKBAR_STASH_DURATION} from '../lib/motion.js';
import {motionTimeline, stopMotionTimeline} from '../lib/motionTimeline.js';
import {topBarActor} from '../lib/topBars.js';
import {TooltipTextLayout} from '../lib/tooltipTextLayout.js';
import {trackPointerInside} from '../lib/quietHover.js';
import {setReactiveQuiet} from '../lib/quietReactive.js';

// Shell 51 dash.js: DASH_ITEM_HOVER_TIMEOUT (not exported).
const LABEL_DELAY = 300;
// The app name label moves like the window previews popover (taskbarPreviews.js).
const LABEL_OPEN_DURATION = 200;
const LABEL_FADE_DURATION = 120;
const LABEL_HIDE_DURATION = 120;
const LABEL_MORPH_DURATION = 200;
const LABEL_TEXT_OUT_DURATION = 90;
const LABEL_TEXT_IN_DURATION = 120;
const LABEL_TEXT_IN_DELAY = 60;
const APPS_ICON = new Gio.FileIcon({
    file: Gio.File.new_for_uri(import.meta.url).get_parent().get_parent()
        .get_child('icons').get_child('apps-search-symbolic.svg'),
});
const APP_ADD_DURATION = 250;
const APP_REMOVE_DURATION = 200;
const ALIGNMENT_DURATION = 500;
const LAMP_DURATION = 400;
const SHORTCUT_NUMBER_HOLD = 500;
const SHORTCUT_NUMBER_FADE = 150;
const LAUNCH_BINDING_MODES = Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW;
const NOTIFICATION_DOT_DURATION = 300;
const NOTIFICATION_GLOW_IN = 250;
const NOTIFICATION_GLOW_HOLD = 350;
const NOTIFICATION_GLOW_OUT = 650;
const PHONE_ALERT_OUT = 450;
const HIDE_DELAY = 400;

// x and y are the plate center in stage coordinates relative to the monitor.
function snapIconPlate(plate, scale, x, y) {
    const phaseScale = scale / St.ThemeContext.get_for_stage(global.stage).scale_factor;
    const halfSize = Math.round(plate._diameter * scale) / 2;
    const plateX = x * phaseScale - halfSize;
    const plateY = y * phaseScale - halfSize;
    plate.setPlateAlignmentOffset((Math.round(plateX) - plateX) / phaseScale,
        (Math.round(plateY) - plateY) / phaseScale);
}

// SRC_ATOP preserves the plate/artwork's alpha, including full icons.
const OverflowTint = registerShader(
class OverflowTint extends Clutter.ShaderEffect {}, 'uniform sampler2D tex; uniform vec4 overflowTint;', `
                vec4 pixel = texture2D(tex, cogl_tex_coord_in[0].xy);
                pixel.rgb = mix(pixel.rgb, overflowTint.rgb * pixel.a, overflowTint.a);
                cogl_color_out = cogl_color_in * pixel;
            `);

const overflowStandard = cubicBezier(...STANDARD);
const overflowAccelerate = cubicBezier(...EMPHASIZED_ACCELERATE);
const overflowDecelerate = cubicBezier(...EMPHASIZED_DECELERATE);
// Android's EMPHASIZED path joins two cubics at (1/6, 0.4).
const overflowEmphasized = t => t < 1 / 6 ? 0.4 * overflowAccelerate(t * 6)
    : 0.4 + 0.6 * overflowDecelerate((t - 1 / 6) * 6 / 5);

function createNotificationGlow(sizes, params) {
    const glow = new St.Widget({style_class: 'andromeda-taskbar-notification-glow',
        visible: false, opacity: 0, accessible_role: Atk.Role.REDUNDANT_OBJECT, ...params});
    glow.add_accessible_state(Atk.StateType.HORIZONTAL);
    Shell.util_set_hidden_from_pick(glow, true);
    // The shadow copies the layer descriptors and keeps their shared Cogl.Color.
    const glowColor = new Cogl.Color();
    glow._shadowEffect = addSoftShadow(glow,
        {layers: sizes.notificationGlow.map(layer => ({...layer, color: glowColor})), radius: 'capsule'});
    glow.connectObject('style-changed', () => {
        const [found, color] = glow.get_theme_node().lookup_color('-glow-color', true);
        if (found) {
            glowColor.init_from_4f(color.red / 255, color.green / 255, color.blue / 255, color.alpha / 255);
            glow.queue_redraw();
        }
    }, 'destroy', () => glow.remove_all_transitions(), glow);
    return glow;
}

function pillStyle(width, height) {
    return `width: ${width}px; height: ${height}px; border-radius: ${Math.min(width, height) / 2}px;`;
}

function addAppFocusRing(stack, motionLayer = null) {
    const ring = new St.Widget({style_class: 'andromeda-taskbar-app-focus',
        x_expand: true, y_expand: true, accessible_role: Atk.Role.REDUNDANT_OBJECT});
    ring.add_accessible_state(Atk.StateType.HORIZONTAL);
    Shell.util_set_hidden_from_pick(ring, true);
    stack.add_child(ring);
    // Keep the ring above the artwork while sharing the plate's bounce.
    if (motionLayer) {
        for (const property of ['translation-x', 'translation-y'])
            motionLayer.bind_property(property, ring, property, GObject.BindingFlags.SYNC_CREATE);
    }
    return ring;
}

function startNotificationGlow(glow) {
    glow.remove_all_transitions();
    glow.show();
    const fadeOut = delay => glow.ease({opacity: 0, delay, duration: NOTIFICATION_GLOW_OUT,
        mode: Clutter.AnimationMode.EASE_IN_OUT_SINE, onComplete: () => glow.hide()});
    // At full opacity Clutter skips the first ease. Keep the same total time.
    if (glow.opacity === 255)
        fadeOut(NOTIFICATION_GLOW_IN + NOTIFICATION_GLOW_HOLD);
    else
        glow.ease({opacity: 255, duration: NOTIFICATION_GLOW_IN, mode: Clutter.AnimationMode.EASE_OUT_SINE,
            onComplete: () => fadeOut(NOTIFICATION_GLOW_HOLD)});
}

function stopNotificationGlow(glow) {
    glow.remove_all_transitions();
    glow.opacity = 0;
    glow.hide();
}

function springDuration(stiffness, dampingRatio, distance) {
    for (let ms = 16; ; ms += 16) {
        const [progress, velocity] = spring(stiffness, dampingRatio, ms / 1000);
        if (Math.abs(1 - progress) * distance < 0.5 && Math.abs(velocity) * distance < 5)
            return ms;
    }
}

let settingsWindowTitle = null;

function getWindowApp(window) {
    return menuWindowApp(window, settingsWindowTitle);
}

function appWindows(app, workspace = null, includeSkipped = false) {
    return menuAppWindows(app, workspace, settingsWindowTitle, includeSkipped);
}

function previewWindows(app) {
    const windows = appWindows(app, global.workspace_manager.get_active_workspace());
    return windows.length ? windows : appWindows(app);
}

function visibleApp(app) {
    // In particular, Stash's skip-taskbar utility must never become a shelf app.
    return !app.is_window_backed() ||
        (app.state === Shell.AppState.RUNNING && appWindows(app).length > 0);
}

function runningApp(app) {
    const id = app.get_id();
    if (id === SETTINGS_APP_ID)
        return appWindows(app).length > 0;
    return app.state === Shell.AppState.RUNNING && !hasOnlyHiddenPlayerWindows(app) &&
        (id !== EXTENSIONS_APP_ID || appWindows(app).length > 0);
}

// Closing a menu queues a relayout of its BoxPointer for the next frame; Clutter
// still lays out the queued actor after it is destroyed, calling the disposed JS
// vfuncs (Gjs/St CRITICALs). Hide it now and destroy it once a frame has painted.
const pendingMenus = new Map();

export function destroyMenuAfterPaint(menu, owner = null) {
    menu.actor.hide();
    const paintId = global.stage.connect('after-paint', () => {
        global.stage.disconnect(paintId);
        pendingMenus.delete(menu);
        menu.destroy();
    });
    pendingMenus.set(menu, {paintId, owner});
    global.stage.queue_redraw();
}

export function flushPendingMenus(owner = null) {
    for (const [menu, pending] of pendingMenus) {
        if (owner && pending.owner !== owner)
            continue;
        const {paintId} = pending;
        global.stage.disconnect(paintId);
        pendingMenus.delete(menu);
        // Run the queued layout of the still-live BoxPointer before destroying
        // it, instead of after (disable is not inside a layout).
        menu.actor.get_allocation_box();
        menu.destroy();
    }
}

function getAppFromSource(source) {
    if (source.app)
        return source.app;
    if (source.metaWindow)
        return getWindowApp(source.metaWindow);
    return null;
}

let shortcutsExpanded = false;
// The stylesheet's width of an app menu, in logical px.
const APP_MENU_WIDTH = 216;

export class TaskbarAppMenu extends AppMenu {
    constructor(sourceActor, side, {context = 'taskbar', onEmptyTrash = null, getAppUninstall = () => null,
        getDesks = () => null, isEnabled = () => true, launchNewWindow = null, ...params} = {}) {
        super(sourceActor, side, params);
        this._context = context;
        this._onEmptyTrash = onEmptyTrash;
        this._getAppUninstall = getAppUninstall;
        this._getDesks = getDesks;
        this._launchNewWindow = launchNewWindow;
        this._isEnabled = isEnabled;
        this._rowButtons = [];
        this._destroyed = false;
        this._filesQuery = 0;
        this._filesExists = {};
        this._filesSpecialDirs = {};
        this._trashCount = 0;
        this._quitItem.destroy();
        this._quitItem = this.addAction('Close', () => closeApp(this._app, settingsWindowTitle));
        this._newWindowItem.destroy();
        this._newWindowItem = this.addAction('New Window', () => this._openNewWindow());
        this._newDeskButton = this._addRowButton(this._newWindowItem, 'New desk', 'New Window on a new desk', () => {
            if (!this._getDesks()?.canAddDesk)
                return;
            this.close();
            this._openNewWindow(true);
        });
        this._newDeskButton.add_style_class_name('andromeda-new-desk');
        this._detailsItem.destroy();
        this._detailsItem = this.addAction('App info', () => {
            if (this._app && canShowAppDetails())
                showAppDetails(this._app);
        });
        this._toggleFavoriteItem.destroy();
        this._toggleFavoriteItem = this.addAction('', () => {
            if (!this._menuActive() || !this._enableFavorites || !this._app)
                return;
            const id = this._app.get_id();
            const app = this._appSystem.lookup_app(id);
            if (!canFavoriteApp(app, this._parentalControlsManager))
                return;
            const position = this._appFavorites.isFavorite(id) ? null : -1;
            saveFavorite(global.settings, this._appFavorites, app, position);
        });
        this._desktopItem = this.addAction('Add to home screen', () => {
            if (this._menuActive() && hasDesktopEntry(this._app))
                desktopHost()?.addApp(this._app.get_id());
        });
        this._groups = new GroupedMenu(this, {regroup: () => this._regroup(),
            enabled: () => this._menuActive(), getPivot: () => this._positionPivot});
        this._installPositioning();
        global.display.connectObject('workareas-changed', () => this._groups.queue(), this.actor);
        this._uninstallItem = this.addAction('Uninstall…', () => {
            if (this._context !== 'drawer' || !this._uninstallItem.visible || !this._menuActive() || !this._app)
                return;
            this._getAppUninstall()?.requestUninstall(this._app.get_id());
        });
        this._uninstallItem.hide();
        for (const [item, name] of [[this._toggleFavoriteItem, 'pin'],
            [this._detailsItem, 'properties'], [this._newWindowItem, 'new-window'], [this._quitItem, 'close'],
            [this._desktopItem, 'add-to-home']])
            setMenuItemIcon(item, this._icon(name));
        setMenuItemIcon(this._uninstallItem, new Gio.ThemedIcon({name: 'user-trash-symbolic'}));
        this._shortcutsItem = new PopupMenu.PopupSubMenuMenuItem('Shortcuts', false);
        this._shortcutsItem.accessible_name = 'Show app shortcuts menu';
        setMenuItemIcon(this._shortcutsItem, new Gio.ThemedIcon({name: 'system-run-symbolic'}));
        // Keep stock's animated arrow as its target; paint the desktop menu's chevron over it.
        this._shortcutsItem._triangle.opacity = 0;
        this._shortcutsItem._triangleBin.layout_manager = new Clutter.BinLayout();
        this._shortcutsItem._triangleBin.add_style_class_name('andromeda-desktop-expand');
        this._shortcutsChevron = new St.Icon({gicon: this._icon('expand-more'), icon_size: 18,
            x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
        this._shortcutsChevron.set_pivot_point(0.5, 0.5);
        this._shortcutsItem._triangleBin.add_child(this._shortcutsChevron);
        this._shortcutsItem.menu.actor.add_style_class_name('andromeda-app-shortcuts');
        this.moveMenuItem(this._newWindowItem, 0);
        this.addMenuItem(this._shortcutsItem, 1);
        this._shortcutsItem.hide();
        const groups = [
            [this._newWindowItem, this._shortcutsItem],
            [this._toggleFavoriteItem, this._desktopItem],
            [this._detailsItem, this._uninstallItem],
            [this._quitItem],
        ];
        this._appGroups = new Map(groups.flatMap((items, group) => items.map(item => [item, group + 1])));
        for (const [index, item] of groups.slice(1).flat().entries())
            this.moveMenuItem(item, index + 2);
        // moveMenuItem can insert the next row between a submenu and its content.
        this.box.set_child_above_sibling(this._shortcutsItem.menu.actor, this._shortcutsItem);
        const actionBox = this._actionSection.actor;
        this.box.remove_child(actionBox);
        this._shortcutsItem.menu.box.add_child(actionBox);
        this._actionSection._setParent(this._shortcutsItem.menu);
        this._shortcutsTray = new MenuTray(this._shortcutsItem.menu);
        this._shortcutsItem.menu.connectObject('open-state-changed', (_menu, open) => {
            if (this._destroyed)
                return;
            this._shortcutsChevron.rotation_angle_z = open ? 180 : 0;
            if (this.isOpen && !this._closing && !this._destroyed && this._shortcutsItem.visible)
                shortcutsExpanded = open;
            this._groups.queue();
        }, this.actor);
        this._groups.watch(this._shortcutsItem.menu.actor);
        this._groups.watch(this._shortcutsItem.menu.box, true);
        this._unwatchDesktop = watchDesktop(() => this._updateDesktopItem());
        this._updateDesktopItem();
        this._appSystem.connectObject('installed-changed', () => {
            if (this.isOpen && this._menuActive()) {
                this._updateNewWindowItem();
                this._updateUninstallItem();
            }
        }, this.actor);
        this.actor.connectObject('captured-event', (_actor, event) => this._rowButtonKey(event), this.actor);
        this.connectObject('open-state-changed', (_menu, open) => {
            if (open) {
                this._watchAppIdentity();
                this._updateFilesMenu();
                this._groups.queue();
            } else {
                this._appSystem.disconnectObject(this);
            }
        }, this.actor);
    }

    open(...args) {
        this._updateQuitItem();
        this._updateNewWindowItem();
        this._updateDetailsVisibility();
        this._updateDesktopItem();
        this._updateUninstallItem();
        return super.open(...args);
    }

    setApp(app) {
        if (this._app === app)
            return;
        this._newWindowShortcut = null;
        super.setApp(app);
        // Stock creates one row per action in the desktop entry's order.
        const index = app?.get_app_info()?.list_actions().indexOf('new-window') ?? -1;
        this._newWindowShortcut = this._actionSection._getMenuItems()[index];
        this._updateNewWindowItem();
        this._updateDetailsVisibility();
        this._updateDesktopItem();
        if (this.isOpen && this._menuActive())
            this._watchAppIdentity();
    }

    _watchAppIdentity() {
        this._appSystem.disconnectObject(this);
        watchAppIdentity(this, this._app, () => {
            if (this._menuActive())
                this._groups.queue();
        });
    }

    close(params) {
        this._closing = true;
        try {
            return super.close(params);
        } finally {
            this._closing = false;
        }
    }

    _updateFavoriteItem() {
        super._updateFavoriteItem();
        if (this._toggleFavoriteItem.visible && this._app) {
            const favorite = this._appFavorites.isFavorite(this._app.get_id());
            this._toggleFavoriteItem.label.text = favorite ? 'Remove from Taskbar' : 'Add to Taskbar';
            setMenuItemIcon(this._toggleFavoriteItem, this._icon(favorite ? 'unpin' : 'pin'));
        }
    }

    _onKeyPress(...args) {
        const symbol = this._keyController.get_key()[1];
        // A cached stock menu otherwise steals the icon's Enter/Space activation.
        if (this._context === 'taskbar' && !this.isOpen &&
            [Clutter.KEY_Return, Clutter.KEY_space].includes(symbol))
            return Clutter.EVENT_PROPAGATE;
        return super._onKeyPress(...args);
    }

    _updateWindowsSection() {
        // Manage Windows supplies the shelf's window list.
        if (this._updateWindowsLaterId) {
            global.compositor.get_laters().remove(this._updateWindowsLaterId);
            this._updateWindowsLaterId = 0;
        }
        this._openWindowsHeader.hide();
        this._windowSection.actor.hide();
        this._updateQuitItem();
        this._updateNewWindowItem();
    }

    _updateGpuItem() {
        super._updateGpuItem();
        this._onGpuMenuItem.hide();
    }

    _openNewWindow(onNewDesk = false) {
        const running = canOpenAppWindow(this._app, settingsWindowTitle);
        if (!running && !this._newWindowShortcut)
            return;
        let workspace = -1;
        if (onNewDesk) {
            const desk = this._getDesks()?.addDesk();
            if (!desk)
                return;
            // Switch first, so the window also lands there when its app ignores the launch workspace.
            desk.activate(global.get_current_time());
            workspace = desk.index();
        }
        this._animateLaunch();
        const activate = () => {
            if (running) {
                newAppWindow(this._app, settingsWindowTitle, workspace);
            } else {
                this._app.launch_action('new-window', global.get_current_time(), workspace);
                Main.overview.hide();
            }
        };
        if (this._launchNewWindow)
            this._launchNewWindow(this._app, activate);
        else
            activate();
    }

    _updateNewWindowItem() {
        // The app's own New Window action works before it runs too, and replaces its row in Shortcuts.
        const visible = canOpenAppWindow(this._app, settingsWindowTitle) || !!this._newWindowShortcut;
        this._newWindowItem.visible = visible;
        if (this._newWindowShortcut)
            this._newWindowShortcut.visible = false;
        this._newDeskButton.visible = visible && !!this._getDesks()?.canAddDesk;
    }

    // The New Window row must hold its label and button at any text size.
    _syncWidth() {
        let style = null;
        if (this._newDeskButton.visible) {
            const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
            const width = Math.ceil(this._newWindowItem.get_preferred_width(-1)[1] / scale);
            if (width > APP_MENU_WIDTH)
                style = `width: ${width}px; min-width: ${width}px; max-width: ${width}px;`;
        }
        this.box.set_style(style);
    }

    // A small trailing button inside a menu row, with its own click and key handling.
    _addRowButton(row, label, accessibleName, activate) {
        row.label.x_expand = true;
        row.label.x_align = Clutter.ActorAlign.FILL;
        const button = new St.Button({label, style_class: 'andromeda-desktop-menu-card andromeda-files-empty-trash',
            can_focus: true, reactive: true, track_hover: true, accessible_name: accessibleName,
            button_mask: St.ButtonMask.PRIMARY, x_align: Clutter.ActorAlign.END, y_align: Clutter.ActorAlign.CENTER});
        row.add_child(button);
        row._clickGesture.connectObject('should-handle-sequence', (_gesture, event) => {
            const target = global.stage.get_event_actor(event);
            return !target || !button.contains(target);
        }, this.actor);
        const press = () => {
            if (!this._menuActive() || !button.visible)
                return;
            activate();
            this.emit('activate', button);
        };
        button.connectObject('clicked', press, this.actor);
        this._rowButtons.push({row, button, press});
        return button;
    }

    _rowButtonKey(event) {
        if (!this._menuActive() || !this.isOpen || event.type() !== Clutter.EventType.KEY_PRESS)
            return Clutter.EVENT_PROPAGATE;
        const symbol = event.get_key_symbol(), focus = global.stage.get_key_focus();
        const entry = this._rowButtons.find(({row, button}) => button.visible && [row, button].includes(focus));
        if (!entry)
            return Clutter.EVENT_PROPAGATE;
        const {row, button, press} = entry;
        const target = focus === row && symbol === Clutter.KEY_Right ? button
            : focus === button && symbol === Clutter.KEY_Left ? row : null;
        if (target) {
            this.actor.add_style_class_name('andromeda-desktop-keyfocus');
            target.grab_key_focus();
            return Clutter.EVENT_STOP;
        }
        if (focus === button && [Clutter.KEY_Return, Clutter.KEY_space].includes(symbol)) {
            press();
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _updateQuitItem() {
        this._quitItem.visible = appMenuRunning(this._app, settingsWindowTitle);
    }

    _updateDetailsVisibility() {
        this._detailsItem.visible = !!this._app?.get_app_info() && canShowAppDetails();
    }

    _updateDesktopItem() {
        const host = desktopHost();
        this._desktopItem.visible = hasDesktopEntry(this._app) && !!host?._ready &&
            host._settings.get_boolean('desktop-icons-enabled') && !host.hasApp(this._app.get_id());
    }

    _updateUninstallItem() {
        if (this._context !== 'drawer') {
            this._uninstallItem.visible = false;
            return;
        }
        const appId = this._app?.get_id();
        const kind = appId && this._getAppUninstall()?.uninstallKind(appId);
        this._uninstallItem.visible = this._menuActive() && !!kind && kind !== 'none';
    }

    _icon(name) {
        return appMenuIcon(name);
    }

    _menuActive() {
        return !this._destroyed && this._isEnabled();
    }

    _menuWorkArea() {
        if (!this.sourceActor)
            return null;
        const index = Main.layoutManager.findIndexForActor(this.sourceActor);
        return Main.layoutManager.getWorkAreaForMonitor(index < 0 ? Main.layoutManager.primaryIndex : index);
    }

    _installPositioning() {
        const pointer = this._boxPointer;
        const saved = this._positionMethod = {original: pointer._reposition, own: Object.hasOwn(pointer, '_reposition')};
        const menu = this;
        // stock: ui/boxpointer.js BoxPointer
        pointer._reposition = function (box, ...args) {
            const result = saved.original.call(this, box, ...args);
            if (!menu._menuActive())
                return result;
            const area = menu._menuWorkArea(), parent = this.get_parent();
            const source = this._sourceExtents;
            if (!area || !parent || !source)
                return result;
            const points = [source.get_top_left(), source.get_bottom_right(),
                {x: area.x, y: area.y}, {x: area.x + area.width, y: area.y + area.height}]
                .map(point => parent.transform_stage_point(point.x, point.y));
            if (points.some(([valid, x, y]) => !valid || !Number.isFinite(x) || !Number.isFinite(y)))
                return result;
            const [, sx, sy] = points[0], [, ex, ey] = points[1];
            const [, left, top] = points[2], [, right, bottom] = points[3];
            const [width, allocatedHeight] = box.get_size();
            const [, preferredHeight] = this.get_preferred_height(width);
            const height = Math.max(allocatedHeight, preferredHeight);
            const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
            const side = Object.entries(St.Side).find(([, value]) => value === this.arrowSide)?.[0].toLowerCase();
            const position = appIconMenuPosition({x: sx, y: sy, width: ex - sx, height: ey - sy}, {width, height},
                {x: left, y: top, width: right - left, height: bottom - top}, side, APP_MENU_EDGE_MARGIN * scale,
                this.get_theme_node().get_length('-boxpointer-gap'));
            menu._positionPivot = null;
            if (position.shifted) {
                const vertical = this.arrowSide === St.Side.TOP || this.arrowSide === St.Side.BOTTOM;
                // Move the allocation BoxPointer supplied; never resize or restyle in allocation.
                box.set_origin(vertical ? box.x1 : position.x, vertical ? position.y : box.y1);
                const clamp = value => Math.max(0, Math.min(1, value));
                menu._positionPivot = [clamp(((sx + ex) / 2 - box.x1) / width),
                    clamp(((sy + ey) / 2 - box.y1) / height)];
            }
            menu._groups._motion.updatePivot();
            return result;
        };
    }

    _isFilesApp() {
        return this._app?.get_id() === 'org.gnome.Nautilus.desktop' &&
            isUserSession(Main.sessionMode);
    }

    _createFilesMenu() {
        this._placesSection = new PopupMenu.PopupMenuSection();
        this.addMenuItem(this._placesSection, 0);
        this._placeItems = new Map();
        const permanent = filesMenuPlaces(GLib.get_home_dir());
        for (const row of [...permanent, ...FILES_USER_DIRECTORIES]) {
            const item = new PopupMenu.PopupMenuItem(row.label);
            item.add_style_class_name('andromeda-desktop-menu-card');
            item.add_style_class_name('andromeda-files-place');
            item.accessible_name = row.label;
            setMenuItemIcon(item, new Gio.ThemedIcon({name: row.icon}));
            item.label.x_align = Clutter.ActorAlign.FILL;
            item.label.x_expand = true;
            item.label.clutter_text.single_line_mode = true;
            item.label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            item.connectObject('activate', () => this._launchFiles(item._filesUri), this.actor);
            this._placesSection.addMenuItem(item);
            this._placeItems.set(row.id, item);
        }
        this._trashRow = new PopupMenu.PopupMenuItem('Trash');
        this._trashRow.add_style_class_name('andromeda-files-place');
        this._trashRow.add_style_class_name('andromeda-files-trash-row');
        setMenuItemIcon(this._trashRow, new Gio.ThemedIcon({name: 'user-trash-symbolic'}));
        this._trashRow.connectObject('activate', () => this._launchFiles('trash:///'), this.actor);
        this._placesSection.addMenuItem(this._trashRow);
        this._placesSection.connectObject('activate', (_section, item) => this.emit('activate', item), this.actor);
        this._emptyTrashButton = this._addRowButton(this._trashRow, 'Empty', 'Empty trash', () => this._confirmEmptyTrash());
    }

    _updateFilesMenu() {
        const files = this._isFilesApp();
        if (!files) {
            this._placesSection?.actor.hide();
            return;
        }
        this._filesCancellable ??= new Gio.Cancellable();
        const home = GLib.get_home_dir();
        if (!this._placesSection)
            this._createFilesMenu();
        this._placesSection.actor.show();
        const query = ++this._filesQuery;
        const live = () => !this._destroyed && this._isFilesApp() && query === this._filesQuery;
        for (const {id, directory} of FILES_USER_DIRECTORIES) {
            const path = GLib.get_user_special_dir(GLib.UserDirectory[directory]);
            if (path !== this._filesSpecialDirs[id])
                delete this._filesExists[id];
            this._filesSpecialDirs[id] = path;
            if (!path || Gio.File.new_for_path(path).equal(Gio.File.new_for_path(home)))
                continue;
            io(Gio.File.new_for_path(path), 'query_info_async', 'query_info_finish', 'standard::type',
                Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, this._filesCancellable).then(info => {
                if (live()) {
                    this._filesExists[id] = info.get_file_type() === Gio.FileType.DIRECTORY;
                    this._syncFilesRows();
                }
            }).catch(error => {
                if (live() && error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND)) {
                    this._filesExists[id] = false;
                    this._syncFilesRows();
                }
            });
        }
        this._syncFilesRows();
        queryTrashCount(this._filesCancellable).then(count => {
            if (live()) {
                this._trashCount = count;
                this._syncFilesRows();
            }
        }).catch(error => {
            if (live() && !error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                console.warn(`andromeda Files trash: ${error.message}`);
        });
    }

    _syncFilesRows() {
        const rows = filesMenuPlaces(GLib.get_home_dir(), this._filesSpecialDirs, this._filesExists);
        const previous = this._placesSection._getMenuItems().filter(item => item.visible);
        const focus = global.stage.get_key_focus();
        const focused = previous.findIndex(item => item === focus || focus && item.contains(focus));
        for (const [id, item] of this._placeItems) {
            const row = rows.find(value => value.id === id);
            item.visible = !!row;
            if (row) {
                item._filesUri = row.uri;
                setMenuItemIcon(item, new Gio.ThemedIcon({name: row.icon}));
            }
        }
        const items = [...rows.map(row => this._placeItems.get(row.id)), this._trashRow];
        if (this.isOpen && focused >= 0 && !items.includes(previous[focused]))
            items[Math.min(focused, items.length - 1)]?.grab_key_focus();
        const trash = filesMenuTrash(this._trashCount);
        setMenuItemIcon(this._trashRow, new Gio.ThemedIcon({name: trash.icon}));
        if (!trash.emptyButton && focus && this._emptyTrashButton.contains(focus))
            this._trashRow.grab_key_focus();
        this._emptyTrashButton.visible = trash.emptyButton;
        this._groups.queue();
    }

    _launchFiles(uri) {
        if (this._destroyed || !this._isFilesApp() || !uri)
            return;
        this.close();
        const info = currentApp(this._app).get_app_info();
        io(info, 'launch_uris_async', 'launch_uris_finish', [uri], global.create_app_launch_context(0, -1),
            this._filesCancellable).catch(error => console.warn(`andromeda Files launch: ${error.message}`));
    }

    _confirmEmptyTrash() {
        if (this._destroyed || !this._isFilesApp())
            return;
        this.close();
        return this._onEmptyTrash?.();
    }

    _regroup() {
        this._shortcutsItem.visible = this._actionSection._getMenuItems().some(item => item.actor.visible);
        if (this.isOpen && this._shortcutsItem.visible && shortcutsExpanded)
            this._shortcutsItem.menu.open({animate: false});
        else if (!this._shortcutsItem.visible)
            this._shortcutsItem.menu.close({animate: false});

        // Desktop actions have no icon of their own; use the app icon in their rows.
        const icon = appIcon(currentApp(this._app)) ??
            new Gio.ThemedIcon({name: 'application-x-executable-symbolic'});
        const tray = this._shortcutsItem.menu.actor;
        const groups = [[], [], [], [], [], []];
        const collect = (box, group) => {
            for (const child of box.get_children()) {
                if (child === tray) {
                    groups[1].push(tray);
                    collect(this._shortcutsItem.menu.box, 1);
                } else if (child._delegate instanceof PopupMenu.PopupMenuSection) {
                    collect(child, child === this._placesSection?.actor ? 0 : group);
                } else if (child instanceof PopupMenu.PopupBaseMenuItem) {
                    if (group === 1 && !(child instanceof PopupMenu.PopupSeparatorMenuItem) &&
                        (child._andromedaIcon || !menuItemHasIcon(child)))
                        setMenuItemIcon(child, icon);
                    // Without Shortcuts beside it, New Window joins the taskbar and home screen rows.
                    const ownGroup = child === this._newWindowItem && !this._shortcutsItem.visible
                        ? 2 : this._appGroups.get(child);
                    groups[group ?? ownGroup ?? 5].push(child);
                }
            }
        };
        collect(this.box);
        this._shortcutsTray.sync();
        this._groups.setGroups(groups, {contentActors: [tray]});
        // Measured with the row styles the groups just set.
        this._syncWidth();
    }

    destroy() {
        this._destroyed = true;
        this._appSystem.disconnectObject(this);
        this._unwatchDesktop();
        this._onEmptyTrash = null;
        if (this._positionMethod) {
            if (this._positionMethod.own)
                this._boxPointer._reposition = this._positionMethod.original;
            else
                delete this._boxPointer._reposition;
        }
        global.display.disconnectObject(this.actor);
        this._filesCancellable?.cancel();
        this._groups.destroy();
        this.disconnectObject(this.actor);
        super.destroy();
    }
}

const TaskbarTitleFrame = GObject.registerClass(
class TaskbarTitleFrame extends St.Widget {
    _init(button, row) {
        super._init({y_expand: true});
        this._button = button;
        this._row = row;
        this._fill = new St.Widget({style_class: 'andromeda-taskbar-attention-fill', visible: false});
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
        Shell.util_set_hidden_from_pick(this._fill, true);
        this.add_child(this._fill);
        this.add_child(row);
    }

    vfunc_get_preferred_width(forHeight) {
        return this._row.get_preferred_width(forHeight);
    }

    vfunc_get_preferred_height(forWidth) {
        return this._row.get_preferred_height(forWidth);
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        this._row.allocate(new Clutter.ActorBox({x1: 0, y1: 0, x2: box.get_width(), y2: box.get_height()}));
        if (this._fill.visible) {
            // StButton allocates its child inside the padding. The fill covers
            // the button's whole box without contributing to its preferred size.
            const button = this._button.allocation;
            this._fill.allocate(new Clutter.ActorBox({x1: -box.x1, y1: -box.y1,
                x2: button.get_width() - box.x1, y2: button.get_height() - box.y1}));
        }
    }
});

const TaskbarAppButton = GObject.registerClass(
class TaskbarAppButton extends St.Button {
    _init(bar, app, inOverflow = false, window = null) {
        const sizes = bar._sizes;
        const style = window ? `height: ${sizes.windowTitle.height}px;`
            : `width: ${sizes.appButton}px; height: ${sizes.appButton}px;`;
        super._init({style_class: 'andromeda-taskbar-app', reactive: true,
            style,
            can_focus: true, track_hover: true, accessible_name: currentApp(app).get_name(),
            button_mask: St.ButtonMask.PRIMARY | St.ButtonMask.MIDDLE,
            x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
        this._bar = bar;
        this._sizes = sizes;
        this._window = window;
        this._inOverflow = inOverflow;
        this._side = bar._side;
        this._delegate = this;
        this._dragging = false;
        this._runningState = null;
        this._bounceTimeline = null;
        this._hopTimeline = null;
        this._attentionTimeline = null;
        this._attentionGlowTimeline = null;
        this._attentionRepeatId = 0;
        this._launchRing = null;
        this._launchLine = null;
        this._launchLineTimeline = null;
        this._iconPlate = new IconPlate(app, sizes.iconPlate, {themable: true,
            edgeStyleClass: 'andromeda-icon-plate-edge'});
        if (!inOverflow) {
            const {x, y} = bar._plateOffset;
            this._iconPlate.set_translation(x, y, 0);
        }
        this._plate = this._iconPlate._plate;
        this._plateLayer = this._iconPlate._plateLayer;
        // Below the plate and icon, so it shows for both and bounces with them.
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const iconSize = Math.round(sizes.iconPlate * scale);
        this._iconShadow = new St.Widget({width: iconSize, height: iconSize,
            x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER,
            visible: false});
        this._iconShadow.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._iconShadowEffect = addSoftShadow(this._iconShadow, {layers: sizes.iconShadow, radius: sizes.iconPlate / 2});
        this._iconPlate.insert_child_below(this._iconShadow, this._plateLayer);
        const glow = this._notificationGlow = createNotificationGlow(sizes, {width: iconSize, height: iconSize,
            x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
        this._iconPlate.insert_child_below(glow, this._plateLayer);
        this._icon = this._iconPlate._icon;
        const dot = this._notificationDot = new St.Widget({style_class: 'andromeda-taskbar-notification-dot',
            visible: false, scale_x: 0, scale_y: 0, accessible_role: Atk.Role.REDUNDANT_OBJECT,
            pivot_point: new Graphene.Point({x: 0.5, y: 0.5})});
        this._shortcutNumberHiding = false;
        const badge = this._shortcutNumber = inOverflow ? null : new St.Label({
            style_class: 'andromeda-taskbar-number', visible: false, opacity: 0,
            accessible_role: Atk.Role.REDUNDANT_OBJECT,
            offscreen_redirect: Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY});
        const settings = bar.feature._settings;
        this._syncIconShape(settings.get_boolean('app-icon-circles'), settings.get_string('app-icon-shape'));
        const focusRing = sizes === COMPACT ? addAppFocusRing(this._iconPlate, this._plateLayer) : null;
        Shell.util_set_hidden_from_pick(dot, true);
        this._iconPlate.add_child(dot);
        if (badge) {
            badge.add_accessible_state(Atk.StateType.HORIZONTAL);
            // The plate's BinLayout clamps a fixed-position child to the plate and squeezes it; a FixedLayout
            // layer gives the label its preferred size where it hangs past the plate edge.
            const layer = this._shortcutNumberLayer = new St.Widget({layout_manager: new Clutter.FixedLayout(),
                accessible_role: Atk.Role.REDUNDANT_OBJECT});
            layer.add_accessible_state(Atk.StateType.HORIZONTAL);
            Shell.util_set_hidden_from_pick(layer, true);
            Shell.util_set_hidden_from_pick(badge, true);
            layer.add_child(badge);
            this._iconPlate.add_child(layer);
            let positionId = 0;
            const queuePosition = () => {
                if (!badge.visible || positionId)
                    return;
                // Style and resource scale can change during stage layout.
                positionId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                    positionId = 0;
                    this._positionShortcutNumber();
                    return GLib.SOURCE_REMOVE;
                });
            };
            badge.connectObject('style-changed', queuePosition, GObject.ConnectFlags.AFTER, this);
            // ClutterText drops measurements from its last paint before this runs.
            badge.clutter_text.connectObject('resource-scale-changed', queuePosition, GObject.ConnectFlags.AFTER, this);
            badge.connect('destroy', () => {
                if (positionId)
                    GLib.source_remove(positionId);
            });
        }
        // IconPlate adds themed glyphs and raster artwork asynchronously.
        this._iconPlate.connectObject('child-added', plate => {
            if (focusRing)
                plate.set_child_above_sibling(focusRing, null);
            plate.set_child_above_sibling(dot, null);
            if (badge)
                plate.set_child_above_sibling(this._shortcutNumberLayer, null);
        }, this);
        dot.connectObject('destroy', () => dot.remove_all_transitions(), dot);
        const content = new St.Widget({layout_manager: new Clutter.BinLayout(),
            x_expand: !window, y_expand: true});
        if (this._side && sizes === COMPACT)
            content.set_text_direction(Clutter.TextDirection.LTR); // The screen edge is physical.
        content.add_accessible_state(bar._orientation);
        this._launchContent = content;
        this._launchVisual = new Clutter.Actor({layout_manager: new Clutter.BinLayout(),
            x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER,
            width: iconSize, height: iconSize});
        this._launchVisual.set_pivot_point(0.5, 0.5);
        this._launchVisual.add_child(this._iconPlate);
        if (!window)
            this._attentionFill = addAttentionGlow(this, this._launchVisual, sizes.iconPlate,
                inOverflow ? {x: 0, y: 0} : bar._plateOffset);
        content.add_child(this._launchVisual);
        // BinLayout centers children that don't expand; y_expand lets END apply.
        this._indicator = new St.Widget({style_class: 'andromeda-taskbar-indicator',
            x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.END, y_expand: true,
            translation_y: sizes.indicator.offset * scale});
        if (this._side) {
            this._indicator.set({x_align: bar._edgeName === 'left' ? Clutter.ActorAlign.START : Clutter.ActorAlign.END,
                y_align: Clutter.ActorAlign.CENTER, x_expand: true, y_expand: false,
                translation_y: 0, translation_x: (bar._edgeName === 'left' ? -1 : 1) * sizes.indicator.offset * scale});
        }
        this._indicator.set_pivot_point(0.5, 0.5);
        content.add_child(this._indicator);
        if (window) {
            // Give the icon stack the full button height so its END-aligned
            // indicator sits below the plate, as it does in an icon-only button.
            const row = this._titleRow = new St.BoxLayout({style_class: 'andromeda-taskbar-window-content', x_expand: true, y_expand: true,
                style: `spacing: ${sizes.windowTitle.gap}px;`});
            row.add_accessible_state(Atk.StateType.HORIZONTAL);
            row.add_child(content);
            const frame = new TaskbarTitleFrame(this, row);
            this._attentionFill = frame._fill;
            this.set_child(frame);
        } else {
            this.set_child(content);
        }
        const resetPressSquish = addPressSquish(this, this._iconPlate, () => {
            if (this._hopTimeline && this._attentionFill.visible)
                bar.feature.queueApps();
            this._stopLaunchHop(false);
        });
        this._pressSquish = resetPressSquish;
        this._windows = new Set();
        this.setApp(app);
        watchAppIdentity(this, app, ({name}) => this._syncAppName(name));
        this.connect('notify::hover', () => {
            if (this.hover && !this._dragging)
                bar.feature.queueTooltip(this);
            else
                bar.feature.queueTooltipHide(this);
        });
        this.connectObject('notify::mapped', () => {
            if (bar.feature._launchFeedback.size)
                bar.feature.queueIconGeometry();
            if (this.mapped)
                return;
            stopAttentionHop(this);
            this._stopLaunchHop();
            this._stopNotificationGlow();
            if (this._bounceTimeline || this._indicator.get_transition('scale-x'))
                this._finishBounce();
            if (dot.get_transition('scale-x'))
                this.syncNotificationDot(false);
        }, this);
        this.connect('button-press-event', (_actor, event) => this._onButtonPress(event));
        this.connect('popup-menu', () => this.popupMenu());
        const rightClick = new Clutter.ClickGesture({
            required_button: Clutter.BUTTON_SECONDARY, recognize_on_press: true});
        rightClick.connect('recognize', () => this.popupMenu());
        this.add_action(rightClick);
        const longPress = new Clutter.LongPressGesture();
        longPress.connectObject(
            'should-handle-sequence', (_gesture, event) => event.type() === Clutter.EventType.TOUCH_BEGIN,
            'recognize', () => this.popupMenu(), this);
        this.add_action(longPress);
        this._draggable = DND.makeDraggable(this, {timeoutThreshold: 200});
        guardAppDrag(this._draggable);
        this._draggable.connectObject('drag-begin', () => {
            // Shell reads the source plate's transformed bounds after this signal.
            this._dragStartScale = this._iconPlate.scale_x;
            stopAttentionHop(this);
            this._stopLaunchHop(false);
            resetPressSquish();
            this.remove_transition('opacity');
            this.opacity = 0;
            this._dragging = true;
            this._stopNotificationGlow();
            this.syncNotificationDot(false);
            bar.feature._dragging = true;
            bar.feature.syncVisibility();
            bar.feature.hideTooltip();
            bar.feature.closeMenus();
        }, 'drag-cancelled', () => {
            // Shell starts its snap-back ease after this signal.
            this._stopDragSpring?.();
        }, 'drag-end', () => {
            this._stopDragSpring?.();
            this._stopDragSpring = null;
            // clearDrop owns the restore while the slot is collapsed or fading back in.
            if (!this._dropCollapsed && this.opacity !== 255 && !this.get_transition('opacity'))
                this.opacity = 255;
            this._dragging = false;
            bar.feature._dragging = false;
            bar.feature.syncVisibility();
            this.syncNotificationDot();
            bar.feature.clearDropTargets();
            bar.feature.queueApps();
        }, this);
        this.connect('destroy', () => {
            // Children may already be disposed; stopping needs no actor access.
            bar.feature._launchRingButtons.delete(this);
            bar.feature._launchLineButtons.delete(this);
            stopMotionTimeline(this._launchLineTimeline, this);
            this._stopBounce();
            stopAttentionHop(this, false);
            stopMotionTimeline(this._hopTimeline, this);
            this._hopTimeline = null;
            this._stopDragSpring?.();
            longPress.disconnectObject(this);
            bar.feature.hideTooltip(this);
            this.app.disconnectObject(this);
            for (const window of this._windows)
                window.disconnectObject(this);
            this._windows.clear();
            this._draggable.disconnectObject(this);
            this._destroyMenu();
            this._draggable = null;
        });
    }

    get _restLength() {
        return this._sizes.pitch * St.ThemeContext.get_for_stage(global.stage).scale_factor;
    }

    _syncIconShape(enabled, shape) {
        this._launchInset = this._sizes === COMPACT || !enabled || shape !== 'circle';
        if (this._launchRing)
            this._launchVisual.set_scale(this._launchInset ? 0.9 : 1, this._launchInset ? 0.9 : 1);
        if (!enabled)
            shape = 'circle';
        this._shortcutNumberShape = shape;
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const {iconPlate, appButton} = this._sizes;
        const {diameter, ring, x, y} = taskbarDotGeometry(iconPlate, appButton, appButton, scale, shape);
        const plateInset = Math.floor((appButton - iconPlate) * scale / 2);
        const dot = this._notificationDot;
        dot.set_position(x - plateInset, y - plateInset);
        // St's CSS width and height describe the content inside the border.
        const fill = (diameter - 2 * ring) / scale;
        dot.set_style(`width: ${fill}px; height: ${fill}px; border-width: ${ring / scale}px; border-radius: ${diameter / (2 * scale)}px;`);
        const squareRadius = shape === 'square' ? iconShapeRadii(shape, iconPlate)[0] : null;
        this._iconShadow.visible = enabled && (shape === 'circle' || shape === 'square');
        this._iconShadowEffect.setRadius(squareRadius ?? iconPlate / 2);
        this._notificationGlow._shadowEffect.setRadius(squareRadius ?? 'capsule');
        this._positionShortcutNumber();
    }

    _positionShortcutNumber() {
        const badge = this._shortcutNumber;
        if (!badge || !badge.visible)
            return;
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const [, width] = badge.get_preferred_width(-1);
        const [, height] = badge.get_preferred_height(Math.ceil(width));
        const {iconPlate, appButton} = this._sizes;
        const {x, y} = taskbarNumberGeometry(iconPlate, appButton, appButton, scale,
            this._shortcutNumberShape, Math.ceil(width), Math.ceil(height));
        const plateInset = Math.floor((appButton - iconPlate) * scale / 2);
        badge.set_position(x - plateInset, y - plateInset);
    }

    syncShortcutNumber(number, instantHide = false) {
        const badge = this._shortcutNumber;
        if (!number && !badge.visible)
            return;
        const settings = St.Settings.get();
        const animate = settings.enable_animations && settings.reducedMotion !== St.ReducedMotion.REDUCE;
        const mode = Clutter.AnimationMode.EASE_OUT_QUAD;
        if (!number) {
            if (instantHide || !badge.mapped || !animate) {
                this._shortcutNumberHiding = false;
                badge.remove_transition('opacity');
                badge.opacity = 0;
                badge.hide();
            } else if (!this._shortcutNumberHiding) {
                this._shortcutNumberHiding = true;
                badge.ease({opacity: 0, duration: SHORTCUT_NUMBER_FADE, mode,
                    onComplete: () => {
                        this._shortcutNumberHiding = false;
                        badge.hide();
                    }});
            }
            return;
        }
        const text = String(number);
        if (badge.text !== text) {
            badge.text = text;
            if (badge.visible)
                this._positionShortcutNumber();
        }
        if (badge.visible) {
            if (animate && !this._shortcutNumberHiding)
                return;
            this._shortcutNumberHiding = false;
            badge.remove_transition('opacity');
        } else {
            badge.ensure_style();
            badge.show();
            this._positionShortcutNumber();
        }
        badge.save_easing_state();
        badge.set_easing_duration(animate ? SHORTCUT_NUMBER_FADE : 0);
        badge.set_easing_mode(mode);
        badge.opacity = 255;
        badge.restore_easing_state();
    }

    setApp(app) {
        if (this.app === app)
            return;
        this._stopNotificationGlow();
        this.app?.disconnectObject(this);
        this.app = app;
        if (!this._window) {
            app.connectObject('windows-changed', () => {
                this._syncWindows();
                this._bar.feature.queueApps();
            }, this);
        }
        this._menu?.setApp(app);
        this.syncNotificationDot();
    }

    _syncAppName(name) {
        const count = this._notificationDotCount;
        const title = this._titleLabel?.text || name;
        const accessibleName = count > 0
            ? `${title} has ${count} ${count === 1 ? 'notification' : 'notifications'}` : title;
        if (this.accessible_name !== accessibleName)
            this.accessible_name = accessibleName;
        if (this._appName === name)
            return;
        this._appName = name;
        const feature = this._bar.feature;
        if (this._titleLabel && !this._window.title)
            feature._queueWindowTitle(this);
        if (feature._tooltipButton === this && feature._tooltip.visible)
            feature.queueTooltip(this);
        if (feature._previews.button === this)
            feature._previews._queueSync();
    }

    get appName() {
        return this._appName ?? currentApp(this.app).get_name();
    }

    get _notificationDotSuppressed() {
        return this._grouped || (this._window && !this._firstInGroup) || this._dragging || this._menu?.isOpen;
    }

    syncNotificationDot(animate = true) {
        const app = currentApp(this.app);
        const {feature} = this._bar;
        const suppressed = this._notificationDotSuppressed;
        const wasShown = this._notificationDotCount > 0;
        this._notificationDotCount = suppressed ? 0 : feature.notificationDotCount(app.get_id());
        const shown = this._notificationDotCount > 0;
        this._syncAppName(app.get_name());

        const dot = this._notificationDot;
        const scale = shown ? 1 : 0;
        const settings = St.Settings.get();
        if (!animate || suppressed || !feature.interactive || !this.mapped || this._bar._hidden ||
            !settings.enable_animations || settings.reducedMotion === St.ReducedMotion.REDUCE) {
            dot.remove_all_transitions();
            dot.set_scale(scale, scale);
            dot.visible = shown;
        } else if (shown !== wasShown) {
            dot.remove_all_transitions();
            if (shown)
                dot.show();
            dot.ease({scale_x: scale, scale_y: scale, duration: NOTIFICATION_DOT_DURATION,
                mode: Clutter.AnimationMode.EASE_IN_OUT_SINE,
                onComplete: () => {
                    if (!shown)
                        dot.hide();
                }});
        }
    }

    queueNotificationGlow(state) {
        if (taskbarNotificationGlowAllowed({...state,
            suppressed: this._notificationDotSuppressed,
            mapped: this.mapped,
            barShown: this._bar.visible && this._bar.mapped && !this._bar._hidden,
            overflowOpen: !this._inOverflow || this._bar._overflowMenu?.isOpen === true,
        }))
            this._notificationGlowPending = true;
    }

    playNotificationGlow(highContrast) {
        if (!this._notificationGlowPending)
            return;
        this._notificationGlowPending = false;
        if (highContrast || !this._notificationDotCount || this._removing)
            return;
        startNotificationGlow(this._notificationGlow);
    }

    _stopNotificationGlow() {
        this._notificationGlowPending = false;
        stopNotificationGlow(this._notificationGlow);
    }

    _destroyMenu() {
        if (!this._menu)
            return;
        const menu = this._menu;
        this._menu = null;
        menu.close({animate: false});
        this._bar.menuManager.removeMenu(menu);
        menu.disconnectObject(this);
        destroyMenuAfterPaint(menu);
    }

    _syncWindows() {
        const {feature} = this._bar;
        const windows = new Set(appWindows(this.app));
        for (const window of this._windows) {
            if (!windows.has(window))
                window.disconnectObject(this);
        }
        for (const window of windows) {
            if (this._windows.has(window))
                continue;
            window.connectObject('notify::minimized', () => feature.queueApps(),
                'workspace-changed', () => {
                    // A window with no card can move onto the active desk.
                    const previews = feature._previews;
                    if (previews?.button === this && !previews.pinned)
                        previews._queueSync();
                }, this);
        }
        this._windows = windows;
    }

    sync(interactive, bounce = true) {
        if (!this._window)
            this._syncWindows();
        this._syncLaunchLine();
        const running = !!this._window || (this._windows.size > 0 &&
            (this.app.state === Shell.AppState.RUNNING || this.app.get_id() === SETTINGS_APP_ID));
        const state = running
            ? ((this._window ? [this._window] : [...this._windows]).every(window => this._bar.feature.windowLanded(window))
                ? 'minimized' : 'running')
            : 'stopped';
        if (state !== this._runningState) {
            const previous = this._runningState;
            const currentWidth = this._window ? this._paintedIndicatorWidth() : null;
            this._runningState = state;
            this._finishBounce();
            const width = currentWidth ?? (this._side ? this._indicator.get_theme_node().get_height()
                : this._indicator.get_theme_node().get_width());
            if (state === 'minimized')
                this._indicator.add_style_class_name('andromeda-taskbar-minimized');
            else
                this._indicator.remove_style_class_name('andromeda-taskbar-minimized');
            this._indicator.visible = running;
            if (bounce && !this._hopTimeline && !this._bar.feature._rebuilding && ((previous === 'running' && state === 'minimized') ||
                (previous === 'minimized' && state === 'running') ||
                (previous === null && state === 'running' &&
                    !this._bar.feature._favorites.isFavorite(this.app.get_id()))))
                this._startBounce(width);
        }
        this.reactive = interactive;
        this.can_focus = interactive;
    }

    _stopBounce() {
        if (!this._bounceTimeline)
            return;
        this._bounceTimeline.disconnectObject(this);
        this._bounceTimeline.stop();
        this._bounceTimeline.set_actor(null);
        this._bounceTimeline = null;
    }

    _finishBounce(animateIndicator = false) {
        this._stopBounce();
        const offset = this._sizes.indicator.offset * St.ThemeContext.get_for_stage(global.stage).scale_factor;
        this._setIconTravel(0);
        if (this._side) {
            this._indicator.translation_x = this._bar._edgeName === 'left' ? -offset : offset;
            this._indicator.height = -1;
            return;
        }
        this._indicator.translation_y = offset;
        if (this._window) {
            const indicator = this._indicator;
            const from = indicator.scale_x;
            const target = this._restingIndicatorScale() * (this._launchLine ?? 1);
            indicator.remove_transition('scale-x');
            if (this._launchLine == null && animateIndicator && from !== target && this.mapped && this._bar._canAnimateApps()) {
                // The fixed-width indicator scales around its center under the plate.
                indicator.scale_x = from;
                easeActor(indicator, {scale_x: target, duration: 200}, STANDARD);
            } else {
                indicator.scale_x = target;
            }
        } else {
            this._indicator.width = -1;
        }
    }

    _startBounce(fromWidth) {
        if (this._hopTimeline || this._launchLine != null || this._bar._alignmentFrom || this._bar._alignmentTimeline)
            return;
        const settings = St.Settings.get();
        if (!this.mapped || !settings.enable_animations || settings.reducedMotion === St.ReducedMotion.REDUCE)
            return;
        stopAttentionHop(this);
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const minimized = this._runningState === 'minimized';
        const edgeSign = this._side && this._bar._edgeName === 'left' ? -1 : 1;
        const sizes = this._sizes.indicator;
        const indicatorOffset = sizes.offset * scale * edgeSign;
        const offset = (minimized ? sizes.bounceOffset : -sizes.bounceOffset) * scale * edgeSign;
        const peakWidth = minimized ? sizes.bouncePeak * scale : fromWidth;
        const allocatedWidth = this._window ? this._indicator.get_theme_node().get_width() : null;
        const toWidth = this._window ? allocatedWidth * this._restingIndicatorScale() : (minimized ? sizes.minimizedLength : sizes.length) * scale;
        const first = adjustAnimationTime(motionTime(springDuration(3800, 1,
            Math.max(Math.abs(offset), Math.abs(peakWidth - fromWidth)))));
        const second = adjustAnimationTime(motionTime(springDuration(400, 0.5,
            Math.max(Math.abs(offset), Math.abs(toWidth - peakWidth)))));
        const frame = elapsed => {
            const phaseOne = elapsed < first;
            const [progress] = phaseOne ? spring(scaleStiffness(3800), 1, elapsed / 1000)
                : spring(scaleStiffness(400), 0.5, (elapsed - first) / 1000);
            const translation = phaseOne ? offset * progress : offset * (1 - progress);
            const width = phaseOne ? fromWidth + (peakWidth - fromWidth) * progress
                : peakWidth + (toWidth - peakWidth) * progress;
            this._setIconTravel(translation);
            if (this._side) {
                this._indicator.translation_x = indicatorOffset + translation;
                this._indicator.height = width;
                return;
            }
            this._indicator.translation_y = indicatorOffset + translation;
            if (this._window)
                this._indicator.scale_x = width / allocatedWidth;
            else
                this._indicator.width = width;
        };
        const timeline = new Clutter.Timeline({actor: this, duration: first + second});
        this._bounceTimeline = timeline;
        timeline.connectObject('new-frame', (_timeline, elapsed) => frame(elapsed),
            'completed', () => {
                const focusChanged = this._window && toWidth !== allocatedWidth * this._restingIndicatorScale();
                this._finishBounce(focusChanged);
                if (this._attentionFill.visible)
                    this._bar._syncAttention();
            }, this);
        frame(0);
        timeline.start();
    }

    _setIconTravel(translation) {
        const axis = this._side ? 'translation_x' : 'translation_y';
        for (const actor of [this._icon, this._plateLayer, this._iconShadow, this._notificationDot,
            this._notificationGlow, this._shortcutNumber]) {
            if (actor)
                actor[axis] = translation;
        }
    }

    _playLaunchHop(kind, fromPress) {
        stopAttentionHop(this);
        const axis = this._side ? 'translation_x' : 'translation_y';
        const translation = (this._hopTimeline ? this._launchVisual : this._icon)[axis];
        const scale = this._iconPlate.scale_x;
        stopMotionTimeline(this._hopTimeline, this);
        this._finishBounce();
        this._pressSquish.hold();
        this._hopTimeline = playLaunchHop(this, kind, fromPress, scale, translation, (s, offset) => {
            this._iconPlate.set_scale(s, s);
            this._launchVisual[axis] = offset;
        });
    }

    _stopLaunchHop(settle = true, resumePress = false) {
        if (!this._hopTimeline)
            return;
        stopMotionTimeline(this._hopTimeline, this);
        this._hopTimeline = null;
        this._launchVisual.set_translation(0, 0, 0);
        this._pressSquish.release(settle, resumePress);
    }

    _syncLaunchLine() {
        const {feature} = this._bar;
        const record = feature._launchFeedback.get(this.app.get_id());
        const mapped = record?.closeEvent === 'mapped';
        // Shell can list the new window before it maps. Hold both representations
        // so a newly built or newly visible slot starts with the right scale.
        const hold = !this._inOverflow && record?.animateLine && record.state !== 'ended' &&
            (record.state !== 'closing' || mapped) &&
            (this._window ? !record.existingWindows.has(this._window) && (!mapped || record.mappedWindow === this._window)
                : !record.existingWindows.size);
        if (!hold) {
            if (feature._launchLineButtons.delete(this))
                this._stopLaunchLine();
            return;
        }
        if (!feature._launchLineButtons.has(this)) {
            feature._launchLineButtons.add(this);
            this._setLaunchLine(0);
            this._finishBounce();
        }
        if (mapped && !this._launchLineTimeline)
            this._startLaunchLine(record);
    }

    _setLaunchLine(progress) {
        if (this._launchLine === progress)
            return;
        if (this._launchLine === null)
            this._indicator.remove_transition(this._side ? 'scale-y' : 'scale-x');
        this._launchLine = progress;
        const axis = this._side ? 'scale_y' : 'scale_x';
        this._indicator[axis] = (this._window ? this._restingIndicatorScale() : 1) * (progress ?? 1);
    }

    _startLaunchLine(record) {
        const elapsed = () => (GLib.get_monotonic_time() - record.closingAt) / 1000 / record.ringRate;
        const update = () => this._setLaunchLine(Math.clamp((elapsed() - LINE_DELAY) / LINE_GROW, 0, 1));
        update();
        const duration = Math.ceil((LINE_DELAY + LINE_GROW - elapsed()) * record.ringRate);
        if (this.mapped && duration > 0) {
            const timeline = this._launchLineTimeline = new Clutter.Timeline({actor: this, duration});
            timeline.connectObject('new-frame', update, this);
            timeline.start();
        }
    }

    _stopLaunchLine() {
        stopMotionTimeline(this._launchLineTimeline, this);
        this._launchLineTimeline = null;
        this._setLaunchLine(null);
    }

    _onButtonPress(event) {
        const {feature} = this._bar;
        const previews = feature._previews;
        if (!previews.pinned) {
            const ownMultiWindowPreview = !this._window && event.get_button() === Clutter.BUTTON_PRIMARY &&
                previews.visible && previews.button === this &&
                appWindows(this.app, global.workspace_manager.get_active_workspace()).length > 1;
            if (!ownMultiWindowPreview || getWindowApp(global.display.focus_window) !== this.app)
                feature.hideTooltip(null, {fadePreview: ownMultiWindowPreview});
        }
        return Clutter.EVENT_PROPAGATE;
    }

    vfunc_clicked(button) {
        const {feature} = this._bar;
        if (!feature.interactive || this._dragging)
            return;
        const waiting = button === Clutter.BUTTON_PRIMARY ? feature.attentionWindow(this.app) : null;
        if (waiting) {
            feature.activateAttentionWindow(waiting);
            if (this._inOverflow)
                this._bar._overflowMenu.close();
            return;
        }
        const previews = feature._previews;
        const windows = appWindows(this.app, global.workspace_manager.get_active_workspace());
        const multiWindow = button === Clutter.BUTTON_PRIMARY && windows.length > 1;
        const focused = windows.length > 0 && getWindowApp(global.display.focus_window) === this.app;
        const ownPreview = previews.visible && previews.button === this;
        if (multiWindow && focused) {
            if (ownPreview && previews.pinned) {
                previews.close();
                return;
            }
            const event = Clutter.get_current_event();
            const keyboard = event?.type() === Clutter.EventType.KEY_PRESS ||
                event?.type() === Clutter.EventType.KEY_RELEASE;
            if (!ownPreview)
                feature.hideTooltip();
            feature.closeMenus(this._inOverflow ? this._bar._overflowMenu : null);
            previews.showFor(this, windows, () =>
                appWindows(this.app, global.workspace_manager.get_active_workspace()),
            {pinned: true, keyboard});
            return;
        }
        feature.hideTooltip(null, {fadePreview: multiWindow && ownPreview && !previews.pinned});
        if (button === Clutter.BUTTON_MIDDLE) {
            if (this.app.can_open_new_window())
                feature._activateWithFeedback(this.app, 'new-window', this, () => this.app.open_new_window(-1));
        } else if (focused) {
            for (const window of appWindows(this.app))
                window.minimize();
        } else {
            feature.activateApp(this.app, this);
        }
        Main.overview.hide();
        if (this._inOverflow)
            this._bar._overflowMenu.close();
    }

    getDragActor() {
        const sprite = new IconPlate(this.app, this._sizes.iconPlate, {themable: true});
        sprite.pivot_point = new Graphene.Point({x: 0.5, y: 0.5});
        if (this._dragging) {
            // Shell adds the sprite to the stage after this returns.
            // The sprite isn't on the stage yet, so size it from the icon, not its preferred width.
            const size = this._sizes.iconPlate * St.ThemeContext.get_for_stage(global.stage).scale_factor;
            this._stopDragSpring = springPressScale(sprite, this._dragStartScale, size, global.stage);
        }
        return sprite;
    }

    getDragActorSource() {
        return this._iconPlate;
    }

    popupMenu() {
        const feature = this._bar.feature;
        if (!feature.interactive)
            return;
        this._bar._finishAlignmentSlide();
        feature.hideTooltip();
        feature.closeMenus();
        if (!this._menu) {
            this._menu = new TaskbarAppMenu(this._inOverflow ? this._bar._overflow : this, this._bar._menuSide,
                {onEmptyTrash: () => feature.confirmEmptyTrash(), isEnabled: () => feature._enabled,
                    getAppUninstall: () => feature._extension._features.get('app-uninstall'),
                    getDesks: () => feature._extension._features.get('desks'),
                    launchNewWindow: (app, activate) => feature.launchNewWindowFromMenu(app, activate, this),
                    favoritesSection: true, showSingleWindows: true});
            this._menu.setApp(this.app);
            this._menu.actor.add_style_class_name('andromeda-desktop-menu');
            this._menu.actor.add_style_class_name('andromeda-taskbar-menu');
            this._menu.actor.set_style(`-boxpointer-gap: ${this._sizes.popupGap}px;`);
            addGroupedMenuShadow(this._menu);
            Main.uiGroup.add_child(this._menu.actor);
            this._menu.actor.hide();
            this._bar.menuManager.addMenu(this._menu);
            this._menu.connectObject('open-state-changed', (menu, open) => {
                if (open) {
                    this._stopNotificationGlow();
                    feature.hideTooltip();
                }
                feature.menuOpenChanged(open);
                if (menu === this._menu)
                    this.syncNotificationDot(!open);
            }, this);
        }
        this._menu.actor[wantsLightClass()
            ? 'add_style_class_name' : 'remove_style_class_name']('andromeda-taskbar-light');
        this._menu.open();
    }
});

const TaskbarWindowButton = GObject.registerClass(
class TaskbarWindowButton extends TaskbarAppButton {
    _init(bar, app, window) {
        super._init(bar, app, false, window);
        this.x_align = Clutter.ActorAlign.FILL;
        this.add_style_class_name('andromeda-taskbar-window');
        this._titleLabel = new St.Label({style_class: 'andromeda-taskbar-window-label',
            x_expand: true, y_align: Clutter.ActorAlign.CENTER, min_width: 0});
        this._titleLabel.clutter_text.single_line_mode = true;
        this._titleLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this._titleRow.add_child(this._titleLabel);
        this.syncTitle();
        const {feature} = bar;
        this._titleLabel.clutter_text.connectObject('resource-scale-changed', () => bar._queueOverflow(true), this);
        window.connectObject('notify::title', () => feature._queueWindowTitle(this),
            'workspace-changed', () => {
                // Mutter also emits this signal when it removes a closing
                // window from its workspace.
                if (window.get_workspace())
                    bar._titleDeskChanged = true;
                feature.queueApps();
            }, this);
        this.connect('destroy', () => {
            window.disconnectObject(this);
            feature._pendingWindowTitles.delete(this);
        });
    }

    vfunc_get_preferred_width(forHeight) {
        const [minimum, natural] = super.vfunc_get_preferred_width(forHeight);
        return [Math.ceil(minimum), Math.ceil(Math.max(minimum, natural))];
    }

    get _restLength() {
        this.ensure_style();
        this._titleRow.ensure_style();
        this._titleLabel.ensure_style();
        this._slot.ensure_style();
        return this.get_preferred_width(-1)[1] + this._slot.get_theme_node().get_horizontal_padding();
    }

    get _minLength() {
        return this.get_preferred_width(-1)[0] + this._slot.get_theme_node().get_horizontal_padding();
    }

    _measureTitle() {
        const label = this._titleLabel;
        label.ensure_style();
        const node = label.get_theme_node();
        const text = label.clutter_text;
        const scale = text.get_resource_scale();
        const font = node.get_font().copy();
        font.set_weight(Pango.Weight.SEMIBOLD);
        const layout = text.create_pango_layout(label.text);
        layout.set_single_paragraph_mode(true);
        layout.set_font_description(font);
        // Match ClutterText's render pixel grid and keep the theme's title cap.
        const attrs = new Pango.AttrList();
        attrs.insert(Pango.attr_scale_new(scale));
        layout.set_attributes(attrs);
        const [width] = layout.get_size();
        const [, natural] = node.adjust_preferred_width(0, width / (Pango.SCALE * scale));
        const reserved = Math.ceil(natural);
        if (label.natural_width !== reserved)
            label.natural_width = reserved;
    }

    _restingIndicatorScale() {
        if (this._runningState === 'minimized')
            return 0.25;
        return this.has_style_class_name('window-focused') ? 1 : 0.5;
    }

    _paintedIndicatorWidth() {
        return this._indicator.get_theme_node().get_width() * this._indicator.scale_x;
    }

    syncFocus(focused) {
        if (focused === this.has_style_class_name('window-focused'))
            return;
        this[focused ? 'add_style_class_name' : 'remove_style_class_name']('window-focused');
        // The bounce still owns the indicator until the icon lands.
        if (!this._bounceTimeline)
            this._finishBounce(true);
    }

    syncTitle() {
        const title = this._window.title || this.appName;
        if (title === this._titleLabel.text)
            return false;
        this._titleLabel.text = title;
        this._syncAppName(this.appName);
        return true;
    }

    get titleEllipsized() {
        const label = this._titleLabel;
        const text = label.clutter_text;
        if (text.has_allocation())
            return text.get_layout().is_ellipsized();
        return text.get_preferred_width(-1)[1] > label.get_preferred_width(-1)[1];
    }

    vfunc_clicked(button) {
        const {feature} = this._bar;
        if (!feature.interactive || this._dragging)
            return;
        feature.hideTooltip();
        if (button === Clutter.BUTTON_MIDDLE) {
            if (this.app.can_open_new_window())
                feature._activateWithFeedback(this.app, 'new-window', this, () => this.app.open_new_window(-1));
        } else if (global.display.focus_window?.find_root_ancestor() === this._window &&
            !this._window.minimized && this._window.showing_on_its_workspace() &&
            this._window.located_on_workspace(global.workspace_manager.get_active_workspace())) {
            this._window.minimize();
        } else {
            feature._activateWithFeedback(this.app, 'click', this, () => Main.activateWindow(this._window));
        }
        Main.overview.hide();
    }
});

const TaskbarOverflowButton = GObject.registerClass(
class TaskbarOverflowButton extends St.Button {
    _init(bar) {
        const sizes = bar._sizes;
        super._init({style_class: 'andromeda-taskbar-app andromeda-taskbar-overflow',
            style: `width: ${sizes.appButton}px; height: ${sizes.appButton}px;`,
            reactive: true, can_focus: true, track_hover: true, accessible_name: 'More apps',
            x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
        this._bar = bar;
        this._sizes = sizes;
        this._active = false;
        this._progress = 0;
        this._timeline = null;
        this._colorIdle = 0;
        this._minis = [];
        this._hopTimeline = null;
        this._attentionTimeline = null;
        this._attentionGlowTimeline = null;
        this._attentionRepeatId = 0;
        this._launchRing = null;
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const iconBox = this._sizes.overflow.iconBox * scale;
        const {x: shiftX, y: shiftY} = bar._plateOffset;
        this._stack = new St.Widget({width: iconBox, height: iconBox,
            translation_x: shiftX, translation_y: shiftY,
            layout_manager: new Clutter.BinLayout()});
        this._stack.add_accessible_state(bar._orientation);
        this._stack.set_pivot_point(0.5, 0.5);
        this._launchVisual = this._stack;
        this._attentionFill = addAttentionGlow(this, this._stack, sizes.overflow.iconBox, {x: 0, y: 0});
        const content = this._launchContent = new St.Widget({layout_manager: new Clutter.BinLayout(), x_expand: true, y_expand: true});
        content.add_accessible_state(bar._orientation);
        content.add_child(this._stack);
        const offset = sizes.indicator.offset * scale;
        this._attentionLine = new St.Widget({style_class: 'andromeda-taskbar-indicator',
            visible: false, x_expand: bar._side, y_expand: !bar._side,
            x_align: !bar._side ? Clutter.ActorAlign.CENTER
                : bar._edgeName === 'left' ? Clutter.ActorAlign.START : Clutter.ActorAlign.END,
            y_align: bar._side ? Clutter.ActorAlign.CENTER : Clutter.ActorAlign.END,
            translation_x: bar._side ? (bar._edgeName === 'left' ? -offset : offset) : 0,
            translation_y: bar._side ? 0 : offset});
        content.add_child(this._attentionLine);
        this.set_child(content);
        this._dot = new St.DrawingArea({width: iconBox, height: iconBox});
        this._dot.add_accessible_state(bar._orientation);
        this._dot.connect('repaint', () => this._paintCircle(this._dot, null));
        this._stack.add_child(this._dot);
        if (sizes === COMPACT)
            addAppFocusRing(this._stack);
        this.connect('notify::hover', () => {
            if (this.hover)
                bar.feature.queueTooltip(this);
            else
                bar.feature.queueTooltipHide(this);
        });
        this.connect('style-changed', () => this._queueColors());
        this.connect('notify::text-direction', () => this._applyFrame());
        this.connectObject('notify::mapped', () => {
            if (bar.feature._launchFeedback.size)
                bar.feature.queueIconGeometry();
            if (!this.mapped) {
                stopAttentionHop(this);
                this._stopLaunchHop();
            }
        }, this);
        St.Settings.get().connectObject('notify::enable-animations', () => this._syncMotion(),
            'notify::reduced-motion', () => this._syncMotion(), this);
        this.connect('destroy', () => {
            bar.feature._launchRingButtons.delete(this);
            stopAttentionHop(this, false);
            stopMotionTimeline(this._hopTimeline, this);
            this._hopTimeline = null;
            this._stopTimeline();
            if (this._colorIdle)
                GLib.source_remove(this._colorIdle);
            this._colorIdle = 0;
            St.Settings.get().disconnectObject(this);
            bar.feature.hideTooltip(this);
        });
        this._queueColors();
    }

    _playLaunchHop(kind) {
        stopAttentionHop(this);
        const {x, y} = this._bar._plateOffset;
        const translation = this._bar._side ? this._stack.translation_x - x : this._stack.translation_y - y;
        stopMotionTimeline(this._hopTimeline, this);
        this._hopTimeline = playLaunchHop(this, kind, false, this._stack.scale_x, translation, (scale, offset) => {
            this._stack.set_scale(scale, scale);
            this._stack.set_translation(x + (this._bar._side ? offset : 0), y + (this._bar._side ? 0 : offset), 0);
        });
    }

    _stopLaunchHop() {
        if (!this._hopTimeline)
            return;
        stopMotionTimeline(this._hopTimeline, this);
        this._hopTimeline = null;
        const {x, y} = this._bar._plateOffset;
        this._stack.set_translation(x, y, 0);
        this._stack.set_scale(1, 1);
    }

    get _restLength() {
        return this._sizes.pitch * St.ThemeContext.get_for_stage(global.stage).scale_factor;
    }

    _queueColors() {
        if (this._colorIdle)
            return;
        this._colorIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._colorIdle = 0;
            // Out of the row (nothing overflows) it has no stage, hence no theme node;
            // style-changed queues this again when it is added back.
            if (!this.get_stage())
                return GLib.SOURCE_REMOVE;
            const node = this.get_theme_node();
            this._ringColor = node.lookup_color('-overflow-ring-color', true)[1];
            this._dotColor = node.lookup_color('-overflow-dot-color', true)[1];
            this._applyFrame();
            return GLib.SOURCE_REMOVE;
        });
    }

    setApps(apps) {
        const miniApps = apps.slice(0, 4);
        if (miniApps.length !== this._minis.length || miniApps.some((app, i) =>
            app.get_id() !== this._minis[i].app.get_id() ||
            app.is_window_backed() && app !== this._minis[i].app)) {
            for (const mini of this._minis)
                mini.layer.destroy();
            this._minis = miniApps.map(app => ({app}));
            const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
            const iconBox = this._sizes.overflow.iconBox * scale;
            const {size: miniSize} = overflowFrame(0, this._sizes.overflow.iconBox);
            // Interleave each ring and plate so a foreground ring covers the icon behind it.
            for (const mini of [...this._minis].reverse()) {
                mini.layer = new St.Widget({width: iconBox, height: iconBox,
                    layout_manager: new Clutter.BinLayout()});
                mini.layer.add_accessible_state(this._bar._orientation);
                mini.ring = new St.DrawingArea({width: iconBox, height: iconBox});
                mini.ring.add_accessible_state(this._bar._orientation);
                mini.ring.connect('repaint', () => this._paintCircle(mini.ring, mini));
                mini.icon = new IconPlate(mini.app, miniSize, {themable: true});
                mini.icon.set_pivot_point(0.5, 0.5);
                mini.tint = new OverflowTint();
                mini.tint.set_uniform_float('overflowTint', 4, [0, 0, 0, 0]);
                mini.tint.enabled = false;
                mini.icon.add_effect(mini.tint);
                mini.layer.add_child(mini.ring);
                mini.layer.add_child(mini.icon);
                this._stack.insert_child_below(mini.layer, this._dot);
            }
            this._applyFrame();
        }
        this.accessible_name = `More apps (${apps.length})`;
    }

    _paintCircle(area, mini) {
        const cr = area.get_context();
        const [width, height] = area.get_surface_size();
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const frame = overflowFrame(this._progress, this._sizes.overflow.iconBox);
        const color = mini ? this._ringColor : this._dotColor;
        if (color) {
            cr.setSourceRGBA(color.red / 255, color.green / 255, color.blue / 255,
                color.alpha / 255 * (mini ? 1 : frame.dotOpacity));
            cr.arc(width / 2 + (mini?.position.x ?? 0) * scale,
                height / 2 + (mini?.position.y ?? 0) * scale,
                (mini ? frame.ringRadius : frame.dotRadius) * scale, 0, 2 * Math.PI);
            cr.fill();
        }
        cr.$dispose();
    }

    _applyFrame() {
        const frame = overflowFrame(this._progress, this._sizes.overflow.iconBox);
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const positions = overflowPositions(this._minis.length, frame.offset,
            this.get_text_direction() === Clutter.TextDirection.RTL);
        for (const [i, mini] of this._minis.entries()) {
            mini.position = positions[i];
            mini.icon.set_translation(mini.position.x * scale, mini.position.y * scale, 0);
            const miniScale = frame.size / mini.icon._diameter;
            mini.icon.set_scale(miniScale, miniScale);
            if (this._dotColor) {
                const {red, green, blue} = this._dotColor;
                mini.tint.set_uniform_float('overflowTint', 4, [red / 255, green / 255, blue / 255, frame.tint]);
            }
            mini.tint.enabled = frame.tint > 0;
            mini.ring.queue_repaint();
        }
        this._dot.queue_repaint();
    }

    _syncMotion() {
        const settings = St.Settings.get();
        if (!settings.enable_animations || settings.reducedMotion === St.ReducedMotion.REDUCE)
            this.setActive(this._active, false);
    }

    _stopTimeline() {
        if (!this._timeline)
            return;
        this._timeline.disconnectObject(this);
        this._timeline.stop();
        this._timeline.set_actor(null);
        this._timeline = null;
    }

    setActive(active, animate = true) {
        const settings = St.Settings.get();
        if (!animate || !this.mapped || !settings.enable_animations || settings.reducedMotion === St.ReducedMotion.REDUCE) {
            this._stopTimeline();
            this._active = active;
            this._progress = active ? 1 : 0;
            this._applyFrame();
            return;
        }
        if (this._active === active)
            return;
        this._active = active;
        if (this._timeline) {
            this._timeline.direction = this._timeline.direction === Clutter.TimelineDirection.FORWARD
                ? Clutter.TimelineDirection.BACKWARD : Clutter.TimelineDirection.FORWARD;
            return;
        }
        const duration = adjustAnimationTime(motionTime(active ? 300 : 500));
        const timeline = new Clutter.Timeline({actor: this, duration});
        this._timeline = timeline;
        timeline.connectObject('new-frame', (_timeline, elapsed) => {
            const t = Math.clamp(elapsed / duration, 0, 1);
            this._progress = active ? overflowStandard(t) : 1 - overflowEmphasized(t);
            this._applyFrame();
        }, 'completed', () => this.setActive(this._active, false), this);
        timeline.start();
    }

    vfunc_allocate(box) {
        super.vfunc_allocate(box);
        // Keep the result: querying the allocation later can force a relayout.
        this._hasValidAllocation = [box.x1, box.y1, box.x2, box.y2].every(Number.isFinite) &&
            box.x2 > box.x1 && box.y2 > box.y1;
    }
});

// Stock DND and menu switching pick with PickMode.ALL, which also finds non-reactive actors:
// an invisible strut placeholder over the bar must never become the drop or hover target.
const StrutPlaceholder = GObject.registerClass(
class StrutPlaceholder extends St.Widget {
    vfunc_pick(_context) {}
});

const PHONE_MOTION_IDS = {open: 'P3', close: 'P3', connect: 'P4', disconnect: 'P4',
    note: 'P5', arrive: 'P6', paired: 'P6'};

function springPressScale(target, from, size, clockActor = target) {
    if (from === 1 || !St.Settings.get().enable_animations)
        return null;
    target.set_scale(from, from);
    const stiffness = 800;
    const damping = 0.6;
    const distance = Math.abs(1 - from) * size;
    const duration = adjustAnimationTime(motionTime(springDuration(stiffness, damping, distance)));
    const scaledStiffness = scaleStiffness(stiffness);
    const owner = {};
    let timeline = new Clutter.Timeline({actor: clockActor, duration: Math.max(1, Math.round(duration))});
    const stop = () => {
        if (!timeline)
            return;
        target.disconnectObject(owner);
        timeline.disconnectObject(owner);
        timeline.stop();
        timeline.set_actor(null);
        timeline = null;
    };
    target.connectObject('destroy', stop, owner);
    timeline.connectObject('new-frame', (_timeline, elapsed) => {
        const [progress] = spring(scaledStiffness, damping, elapsed / 1000);
        const scale = from + (1 - from) * progress;
        target.set_scale(scale, scale);
    }, 'completed', () => {
        stop();
        target.set_scale(1, 1);
    }, owner);
    timeline.start();
    return stop;
}

function launchAnimationsEnabled() {
    const settings = St.Settings.get();
    return settings.enable_animations && settings.reducedMotion !== St.ReducedMotion.REDUCE;
}

function createAttentionGlow(visualSize, compact, orientation, {x, y}) {
    const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
    const {radius, stops} = attentionGlowProfile(visualSize / 2, compact);
    const size = Math.round(2 * radius * scale);
    const inset = Math.round((visualSize / 2 - radius) * scale);
    const glow = new St.DrawingArea({x: inset + x, y: inset + y, width: size, height: size});
    glow.add_accessible_state(orientation);
    glow.connect('repaint', area => {
        const cr = area.get_context();
        const [width, height] = area.get_surface_size();
        const cx = width / 2, cy = height / 2;
        const gradient = new Cairo.RadialGradient(cx, cy, 0, cx, cy, cx);
        for (const [offset, alpha] of stops)
            gradient.addColorStopRGBA(offset, 226 / 255, 54 / 255, 44 / 255, alpha);
        cr.setSource(gradient);
        cr.paint();
        cr.$dispose();
    });
    Shell.util_set_hidden_from_pick(glow, true);
    return glow;
}

function addAttentionGlow(button, visual, visualSize, offset) {
    const orientation = button._bar._orientation;
    // Keep the glow centered on the plate without including it in the BinLayout's size.
    const layer = new Clutter.Actor({layout_manager: new Clutter.FixedLayout(), width: 0, height: 0,
        x_expand: true, y_expand: true});
    layer.add_accessible_state(orientation);
    Shell.util_set_hidden_from_pick(layer, true);
    const glow = createAttentionGlow(visualSize, button._sizes === COMPACT, orientation, offset);
    glow.hide();
    layer.add_child(glow);
    visual.insert_child_below(layer, null);
    return glow;
}

function setAttentionTravel(button, translation) {
    const {_side, _edgeName, _overflow, _plateOffset} = button._bar;
    const {x, y} = button === _overflow ? _plateOffset : {x: 0, y: 0};
    const travel = _edgeName === 'left' ? translation : -translation;
    button._launchVisual.set_translation(x + (_side ? travel : 0), y + (_side ? 0 : travel), 0);
}

function attentionHoldOpacity(button) {
    return button._window ? 255 : Math.round(255 * ATTENTION_GLOW_HOLD);
}

function attentionGlowFrame(fill, phase, fade = false) {
    const from = fill.opacity;
    const continuing = from === Math.round(255 * attentionGlowOpacity(phase));
    return elapsed => {
        const opacity = 255 * attentionGlowOpacity(phase + elapsed);
        const progress = Math.min(elapsed / ATTENTION_FILL_DURATION, 1);
        if (fade)
            return Math.round(opacity * progress);
        if (continuing)
            return Math.round(opacity);
        // A fresh pause or an early repeat blends from the opacity on screen.
        const blend = progress ** 2 * (3 - 2 * progress);
        return Math.round(from + (opacity - from) * blend);
    };
}

function armAttentionRepeat(button) {
    if (button._window) {
        button._attentionRepeatId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ATTENTION_REPEAT_PAUSE,
            () => button._bar._repeatAttention(button));
        return;
    }
    const fill = button._attentionFill;
    const frame = attentionGlowFrame(fill, HOP_SEQUENCE);
    const timeline = new Clutter.Timeline({actor: button, duration: ATTENTION_REPEAT_PAUSE});
    button._attentionGlowTimeline = timeline;
    timeline.connectObject('new-frame', (_timeline, elapsed) => { fill.opacity = frame(elapsed); },
        'completed', () => { button._bar._repeatAttention(button); }, button);
    timeline.start();
}

function stopAttentionRepeat(button, reset = true) {
    const {_attentionRepeatId: id, _attentionGlowTimeline: timeline} = button;
    if (!id && !timeline)
        return;
    button._attentionRepeatId = 0;
    button._attentionGlowTimeline = null;
    if (id)
        GLib.source_remove(id);
    stopMotionTimeline(timeline, button);
    if (reset)
        button._attentionFill.opacity = attentionHoldOpacity(button);
}

function stopAttentionHop(button, reset = true) {
    stopAttentionRepeat(button, reset);
    if (!button._attentionTimeline)
        return;
    stopMotionTimeline(button._attentionTimeline, button);
    button._attentionTimeline = null;
    if (reset) {
        setAttentionTravel(button, 0);
        button._attentionFill.opacity = attentionHoldOpacity(button);
    }
}

function syncButtonAttention(button, needed, hop) {
    const className = 'andromeda-taskbar-needs-attention';
    const wasNeeded = button.has_style_class_name(className);
    const fill = button._attentionFill;
    const hold = attentionHoldOpacity(button);
    if (needed !== wasNeeded) {
        if (!needed)
            stopAttentionHop(button);
        button[needed ? 'add_style_class_name' : 'remove_style_class_name'](className);
        button.get_accessible().set_description(needed ? 'Needs attention' : '');
        fill.opacity = hop ? 0 : hold;
        fill.visible = needed;
        // A hold applied out of sight (fullscreen, stashed bar) still fades in with its first visible hop.
        fill._seen = false;
        if (button === button._bar._overflow)
            button._attentionLine.visible = needed;
    }
    // The overview hides window_group and shows the bar over a fullscreen app.
    const onScreen = button.mapped && (!button._bar._monitor.inFullscreen || !global.window_group.visible);
    if (!hop) {
        // An unseen fill stays clear while its first hop waits for the slide-in.
        if (needed && !fill._seen)
            fill.opacity = button._bar._attentionDeferred ? 0 : hold;
        if (needed && onScreen && !button._bar._attentionDeferred)
            fill._seen = true;
        return;
    }
    stopAttentionRepeat(button, false);
    const fade = !fill._seen;
    fill._seen = true;
    if (fade)
        fill.opacity = 0;
    const glowFrame = button._window ? null : attentionGlowFrame(fill, 0, fade);
    const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
    button._attentionTimeline = motionTimeline(button, {duration: HOP_SEQUENCE, to: HOP_SEQUENCE,
        update: elapsed => {
            setAttentionTravel(button, Math.round(attentionHopOffset(elapsed, button._sizes.attentionHop) * scale));
            if (glowFrame)
                fill.opacity = glowFrame(elapsed);
            else if (fade && fill.opacity < hold)
                fill.opacity = Math.round(hold * Math.min(elapsed / ATTENTION_FILL_DURATION, 1));
        },
        complete: () => {
            stopAttentionHop(button, false);
            if (!fill.visible)
                return;
            if (button._bar._attentionPopupOpen())
                fill.opacity = hold;
            else
                armAttentionRepeat(button);
        },
    }, button);
    button._attentionTimeline.start();
}

function playLaunchHop(button, kind, fromPress, fromScale, translation, apply) {
    const uiScale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
    const direction = button._bar._edgeName === 'left' ? 1 : -1;
    const {thickness, iconPlate} = button._sizes;
    const lift = (thickness - iconPlate) / 2;
    const duration = kind === 'dip' ? DIP_DURATION : HOP_DURATION;
    const frame = elapsed => {
        const motion = hopFrame(elapsed, {kind, fromPress, fromScale, fromLift: translation / (direction * uiScale), lift});
        const offset = Math.sign(motion.lift) * Math.round(Math.abs(motion.lift) * uiScale);
        apply(motion.scale, offset * direction);
    };
    const timeline = motionTimeline(button, {duration, to: duration, update: frame,
        complete: () => {
            button._stopLaunchHop(true, true);
            if (button._attentionFill.visible)
                button._bar._syncAttention();
        }}, button);
    frame(0);
    timeline.start();
    return timeline;
}

function syncButtonLaunchRing(button, record, reduced) {
    if (button._launchRing && button._launchRing._record !== record) {
        button._launchRing.destroy();
        button._launchRing = null;
        button._launchVisual.set_scale(1, 1);
    }
    if (!record)
        return;
    if (!button._launchRing) {
        const {x, y} = button._bar._plateOffset;
        const plate = button === button._bar._overflow ? button._sizes.overflow.iconBox : button._sizes.iconPlate;
        const ring = button._launchRing = new LaunchRing({plate, compact: button._sizes === COMPACT, x, y, record,
            titled: button._bar._showTitles});
        ring.sync(reduced);
        if (button._launchInset)
            button._launchVisual.set_scale(0.9, 0.9);
        button._launchContent.insert_child_below(ring, button._launchVisual);
    } else {
        button._launchRing.sync(reduced);
    }
}

function addPressSquish(button, target, onPress = null) {
    const settings = St.Settings.get();
    const owner = {};
    target.pivot_point = new Graphene.Point({x: 0.5, y: 0.5});
    let pressed = button.has_style_pseudo_class('active');
    let endScale = 1;
    let stopSpring = null;
    let unmapId = 0;
    let destroyed = false;
    let held = false;

    const stopMotion = () => {
        target.remove_transition('scale-x');
        target.remove_transition('scale-y');
        stopSpring?.();
        stopSpring = null;
    };
    const finish = () => {
        stopMotion();
        target.set_scale(endScale, endScale);
    };
    const cancelUnmap = () => {
        if (unmapId)
            GLib.source_remove(unmapId);
        unmapId = 0;
    };
    const reset = () => {
        if (destroyed)
            return;
        cancelUnmap();
        held = false;
        pressed = button.has_style_pseudo_class('active');
        endScale = 1;
        finish();
    };
    const destroy = () => {
        destroyed = true;
        button.disconnectObject(owner);
        target.disconnectObject(owner);
        settings.disconnectObject(owner);
        cancelUnmap();
        stopMotion();
    };

    const syncPress = () => {
        if (!button.mapped || !target.mapped || unmapId)
            return;
        const active = button.has_style_pseudo_class('active');
        if (pressed === active)
            return;
        pressed = active;
        endScale = active ? 0.92 : 1;
        if (held && !active)
            return;
        if (held)
            onPress();
        if (!settings.enable_animations) {
            finish();
            return;
        }

        stopMotion();
        if (active) {
            easeActor(target, {scale_x: endScale, scale_y: endScale, duration: 100}, STANDARD_DECELERATE);
            return;
        }

        const box = target.allocation;
        stopSpring = springPressScale(target, target.scale_x, Math.max(box.get_width(), box.get_height()));
    };
    button.connectObject('notify::pseudo-class', syncPress, 'notify::mapped', () => {
        if (!button.mapped && !unmapId) {
            unmapId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                unmapId = 0;
                pressed = false;
                endScale = 1;
                finish();
                syncPress();
                return GLib.SOURCE_REMOVE;
            });
        }
    }, 'destroy', destroy, owner);
    target.connectObject('destroy', destroy, owner);
    settings.connectObject('notify::enable-animations', () => {
        if (!held && !settings.enable_animations && button.mapped && target.mapped && !unmapId)
            finish();
    }, owner);
    return Object.assign(reset, {
        hold() {
            stopMotion();
            held = true;
        },
        release(settle, resumePress) {
            held = false;
            if (resumePress && pressed && target.scale_x !== endScale)
                easeActor(target, {scale_x: endScale, scale_y: endScale, duration: 100}, STANDARD_DECELERATE);
            else if (settle)
                finish();
        },
    });
}

const PillIconMotion = GObject.registerClass(
class PillIconMotion extends St.DrawingArea {
    // anchor(glyphPx) gives the glyph's top left in this area; by default the glyph is centered.
    _init(glyph, orientation, glyphSize, anchor = null) {
        super._init({x_expand: true, y_expand: true, visible: false});
        this.add_accessible_state(orientation);
        this._glyph = glyph;
        this._glyphSize = glyphSize;
        this._anchor = anchor;
        this._timeline = null;
        this._ownsTimeline = false;
        this._unmapId = 0;
        this.connect('repaint', () => {
            const cr = this.get_context();
            try {
                if (this._timeline) {
                    const [width, height] = this.get_surface_size();
                    const glyphPx = this._glyphSize * St.ThemeContext.get_for_stage(global.stage).scale_factor;
                    const color = this._glyph.get_theme_node().get_foreground_color();
                    const [x, y] = this._anchor?.(glyphPx) ?? [(width - glyphPx) / 2, (height - glyphPx) / 2];
                    cr.translate(Math.round(x), Math.round(y));
                    drawPillIcon(cr, {...this._motion, color, glyphPx,
                        t: this._timeline.get_elapsed_time() * this._motion.duration / this._timeline.duration});
                }
            } finally {
                cr.$dispose();
            }
        });
        this.connect('notify::mapped', () => {
            if (!this.mapped && this._timeline && !this._unmapId) {
                this._unmapId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                    this._unmapId = 0;
                    this.stop();
                    return GLib.SOURCE_REMOVE;
                });
            }
        });
        this.connect('destroy', () => this._clearPlayback());
    }

    vfunc_pick(_context) {}

    play(id, key, from, to) {
        if (!this._glyph.mapped) // The overlay itself is hidden (unmapped) at rest.
            return false;
        this.stop();
        const {duration} = PILL_ICON_MOTIONS[id][key];
        const adjusted = adjustAnimationTime(duration);
        if (!adjusted || St.Settings.get().reducedMotion === St.ReducedMotion.REDUCE)
            return false;

        const timeline = new Clutter.Timeline({actor: this, duration: Math.max(1, Math.round(adjusted))});
        this._showMotion({id, key, from, to, duration}, timeline, true);
        timeline.start();
        return true;
    }

    joinFrom(other) {
        if (this._timeline || !other._timeline || !this._glyph.mapped)
            return;
        // Share the clock so the newly visible face draws the same frame.
        this._showMotion(other._motion, other._timeline, false);
    }

    _showMotion(motion, timeline, ownsTimeline) {
        this._motion = motion;
        this._timeline = timeline;
        this._ownsTimeline = ownsTimeline;
        timeline.connectObject('new-frame', () => this.queue_repaint(),
            'stopped', () => this.stop(), this);
        this._glyph.opacity = 0;
        // Hidden at rest so an idle pill never allocates or repaints the overlay.
        this.show();
        this.queue_repaint();
    }

    stop() {
        if (!this._timeline)
            return;
        this._clearPlayback();
        this._glyph.opacity = 255;
        this.hide();
    }

    _clearPlayback() {
        if (this._unmapId)
            GLib.source_remove(this._unmapId);
        this._unmapId = 0;
        if (this._timeline) {
            this._timeline.disconnectObject(this);
            if (this._ownsTimeline)
                this._timeline.stop();
        }
        this._timeline = null;
        this._motion = null;
        this._ownsTimeline = false;
    }
});

// Spec 108: an arrow's circle keeps its size while its segment opens; the segment clips it.
const TaskbarDeskArrow = GObject.registerClass(
class TaskbarDeskArrow extends St.Widget {
    vfunc_allocate(box) {
        this.set_allocation(box);
        const circle = this.get_first_child();
        const [, width] = circle.get_preferred_width(-1);
        const [, height] = circle.get_preferred_height(-1);
        const x = Math.round((box.get_width() - width) / 2);
        const y = Math.round((box.get_height() - height) / 2);
        circle.allocate(new Clutter.ActorBox({x1: x, y1: y, x2: x + width, y2: y + height}));
    }
});

// Spec 108: the desk switcher pill. It is the one reactive actor: presses, hover circles
// and tooltips are routed by position from the spans of its own last allocate, so nothing
// changes pickability while the pill opens. One progress value (0 collapsed, 1 expanded)
// drives the slot's length and every layer's opacity; `appear` only shows and hides it.
const TaskbarDeskPill = GObject.registerClass(
class TaskbarDeskPill extends St.Widget {
    _init(bar) {
        const side = bar._side;
        super._init({style_class: 'andromeda-taskbar-desk-pill', reactive: true, can_focus: true, track_hover: true,
            accessible_role: Atk.Role.PUSH_BUTTON, pivot_point: new Graphene.Point({x: 0.5, y: 0.5}),
            // The pill sits at the far end of its slot: END follows RTL, and the slot's
            // BinLayout only applies it to an expanding child.
            x_expand: !side, y_expand: side,
            x_align: side ? Clutter.ActorAlign.CENTER : Clutter.ActorAlign.END,
            y_align: side ? Clutter.ActorAlign.END : Clutter.ActorAlign.CENTER});
        this._bar = bar;
        const sizes = bar._sizes.deskPill;
        this._metrics = deskPillMetrics(sizes, side);
        this._progress = 0;
        this._appear = 0;
        this._presence = 0;
        this._interactive = true;
        this._pickable = false;
        this._shown = false;
        this._expanded = false;
        this._canExpand = false;
        this._labelWidth = -1;
        this._stopped = false;
        this._layout = null;
        this._origin = 0;
        this._slotLength = 0;
        this._trackSize = 0;
        this._pointed = null;
        this._pressed = null;
        this._pressedActor = null;
        this._touchPoint = null;
        this._scrollState = null;
        this._timeline = null;
        this._appearTimeline = null;
        this._presenceTimeline = null;
        this._overviewAppear = null;
        this._dwellId = 0;
        this._collapseId = 0;
        this._touchId = 0;
        this._snapId = 0;
        this._menuId = 0;
        this._menuOpen = false;
        this._menuAsked = false;
        this._menuPending = null;
        this._menuWatch = null;
        this._faces = [];
        this._deskState = null;
        this._switchMapId = 0;
        this._switchIdleId = 0;
        this._roll = null;
        this._rollStopId = 0;
        const stable = actor => {
            actor.add_accessible_state(bar._orientation);
            return actor;
        };
        stable(this);
        // The fills are the launcher pill's own rules: its resting color for the track,
        // its :checked color (with hover and pressed) for the middle segment.
        this._track = stable(new St.Widget({style_class: 'andromeda-taskbar-launcher-pill'}));
        this._hoverLayer = stable(new St.Widget({style_class: 'andromeda-taskbar-desk-hover'}));
        const glyph = new Gio.FileIcon({file: Gio.File.new_for_path(
            `${bar.feature._extension.path}/icons/desk-switcher-symbolic.svg`)});
        this._numbers = [];
        const face = (styleClass, filled) => {
            const actor = stable(new St.Widget({style_class: styleClass, layout_manager: new Clutter.BinLayout()}));
            if (filled) {
                actor.add_child(stable(new St.Widget({style_class: 'andromeda-taskbar-launcher-pill',
                    x_expand: true, y_expand: true})));
            }
            const content = stable(new St.BoxLayout({style_class: 'andromeda-taskbar-desk-content',
                style: `spacing: ${this._metrics.spacing}px;`,
                orientation: side ? Clutter.Orientation.VERTICAL : Clutter.Orientation.HORIZONTAL,
                x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER}));
            const icon = stable(new DeskIcon({style_class: 'andromeda-taskbar-launcher-glyph', gicon: glyph,
                icon_size: this._metrics.glyph, x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER}));
            content.add_child(icon);
            const number = stable(new St.Label({
                style_class: 'andromeda-taskbar-launcher-glyph andromeda-taskbar-desk-number',
                x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER}));
            this._numbers.push(number);
            content.add_child(number);
            actor.add_child(content);
            // Spec 91 Rev 2: the old text while the number rolls, and the glyph's motion over the whole face.
            // BinLayout ignores the alignment of a child that doesn't expand (it centers it).
            const oldNumber = stable(new St.Label({opacity: 0,
                style_class: 'andromeda-taskbar-launcher-glyph andromeda-taskbar-desk-number',
                x_expand: true, y_expand: true, x_align: Clutter.ActorAlign.START, y_align: Clutter.ActorAlign.START}));
            actor.add_child(oldNumber);
            const motion = new PillIconMotion(icon, bar._orientation, this._metrics.glyph, glyphPx => {
                const box = content.allocation, iconBox = icon.allocation, own = motion.allocation;
                return [box.x1 + (iconBox.x1 + iconBox.x2 - glyphPx) / 2 - own.x1,
                    box.y1 + (iconBox.y1 + iconBox.y2 - glyphPx) / 2 - own.y1];
            });
            actor.add_child(motion);
            this._faces.push({actor, content, glyph: icon, number, oldNumber, motion});
            return actor;
        };
        // Never shown: it measures the widest label in the faces' own text style.
        this._numberSizer = stable(new St.Label({
            style_class: 'andromeda-taskbar-launcher-glyph andromeda-taskbar-desk-number'}));
        this._numberSizer.hide();
        this._restFace = face('andromeda-taskbar-desk-rest', false);
        this._activeFace = face('andromeda-taskbar-launcher andromeda-taskbar-desk-active', true);
        this._activeFace.add_style_pseudo_class('checked');
        // Fade the fill and its glyph as one image.
        this._activeFace.offscreen_redirect = Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY;
        const arrow = (name, icon) => {
            const circle = stable(new St.Bin({style_class: 'andromeda-taskbar-desk-arrow',
                child: stable(new DeskIcon({style_class: 'andromeda-taskbar-launcher-glyph', icon_name: icon,
                    icon_size: this._metrics.glyph}))}));
            const segment = stable(new TaskbarDeskArrow({style_class: `andromeda-taskbar-desk-${name}`,
                clip_to_allocation: true}));
            segment.add_child(circle);
            return segment;
        };
        this._previous = arrow('previous', side ? 'pan-up-symbolic' : 'pan-start-symbolic');
        this._next = arrow('next', side ? 'pan-down-symbolic' : 'pan-end-symbolic');
        this._focusRing = stable(new St.Widget({style_class: 'andromeda-taskbar-desk-focus'}));
        this._focusRing.hide();
        for (const actor of [this._track, this._hoverLayer, this._restFace, this._previous, this._next,
            this._activeFace, this._focusRing, this._numberSizer])
            this.add_child(actor);
        // The taskbar's tooltip anchors to these and reads their hover, which is set here
        // from the pointer's position (they track nothing themselves).
        for (const actor of [this._activeFace, this._previous.get_first_child(), this._next.get_first_child()]) {
            actor._bar = bar;
            actor._tooltipDelay = DESK_PILL_TOOLTIP_DELAY;
            actor._tooltipName = null;
        }
        this.connectObject('notify::hover', () => this._hoverChanged(),
            'motion-event', (_actor, event) => {
                if (!this.sliding)
                    this._setPointed(this._targetAt(...event.get_coords()));
                return Clutter.EVENT_PROPAGATE;
            },
            'button-press-event', (_actor, event) => this._buttonPress(event),
            'button-release-event', () => {
                if (this._pressed === 'pointer')
                    this._setPressed(null);
                return Clutter.EVENT_PROPAGATE;
            },
            'touch-event', (_actor, event) => this._touch(event),
            'scroll-event', (_actor, event) => this._scrollEvent(event),
            'key-press-event', (_actor, event) => this._key(event),
            'key-focus-in', () => this._focusChanged(true),
            'key-focus-out', () => this._focusChanged(false),
            'notify::mapped', () => {
                if (!this.mapped) {
                    this.cancelPendingDeskSwitch();
                    this.queueSnap();
                    // Leave the unmap before resetting the labels.
                    if (this._roll && !this._rollStopId) {
                        this._rollStopId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                            this._rollStopId = 0;
                            this._stopRoll();
                            return GLib.SOURCE_REMOVE;
                        });
                    }
                }
            },
            'destroy', () => this.stop(), this);
    }

    get shown() {
        return this._shown;
    }

    get expanded() {
        return this._expanded;
    }

    get progress() {
        return this._progress;
    }

    get sliding() {
        return Boolean(this._timeline || this._appearTimeline || this._presenceTimeline);
    }

    // A desk switch while the pill is in use must not move it under the pointer.
    get engaged() {
        return this._shown && (this._expanded || this.hover);
    }

    // The desk menu this pill opened; it counts as one of the bar's own menus.
    get menuOpen() {
        return this._deskMenuOpen();
    }

    // The row's capacity always reserves the expanded slot, so hover never changes overflow.
    get reservedLength() {
        return this._metrics.expandedSlot;
    }

    _scale() {
        return St.ThemeContext.get_for_stage(global.stage).scale_factor;
    }

    _mirrored() {
        return !this._bar._side && this.get_text_direction() === Clutter.TextDirection.RTL;
    }

    _trackLength() {
        return deskPillTrackLength(this._metrics, this._progress, this._scale());
    }

    vfunc_get_preferred_width(_forHeight) {
        const width = this._bar._side ? this._metrics.thickness * this._scale() : this._trackLength();
        return [width, width];
    }

    vfunc_get_preferred_height(_forWidth) {
        const height = this._bar._side ? this._trackLength() : this._metrics.thickness * this._scale();
        return [height, height];
    }

    // The gap opens before the pill and closes after it. While nothing of the pill shows, a
    // press in the empty gap belongs to the nearest item (Taskbar._pickEdgeTargets), not to it.
    get present() {
        return this._presence > 0;
    }

    vfunc_pick(context) {
        if (!(this._presence > 0))
            return;
        super.vfunc_pick(context);
        // Clutter's default vfunc visits children only when it is not overridden.
        for (let child = this.get_first_child(); child; child = child.get_next_sibling())
            child.pick(context);
    }

    _syncInput() {
        const present = this._presence > 0;
        const focusable = this._interactive && present;
        if (this.can_focus !== focusable)
            this.can_focus = focusable;
        if (this._pickable === present)
            return;
        this._pickable = present;
        // Clutter re-picks the sprite under a still pointer only after a relayout.
        this.queue_relayout();
        if (!present)
            this._yieldFocus();
    }

    // `can_focus` only stops new focus. A pill that is gone hands the key focus it holds to
    // the item before it, else the one after it, else the bar.
    _yieldFocus() {
        const focus = global.stage.key_focus;
        if (this._stopped || !focus || !this.contains(focus))
            return;
        const bar = this._bar;
        const items = bar._side ? bar._content : bar.row;
        if (items.navigate_focus(this, St.DirectionType.TAB_BACKWARD, false) ||
            items.navigate_focus(this, St.DirectionType.TAB_FORWARD, false))
            return;
        if (bar.can_focus && bar.mapped)
            bar.grab_key_focus();
        else
            global.stage.set_key_focus(null);
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const side = this._bar._side;
        const mirrored = this._mirrored();
        const layout = this._layout = deskPillLayout(this._metrics, this._progress, this._scale(), mirrored);
        const length = side ? box.get_height() : box.get_width();
        const thickness = side ? box.get_width() : box.get_height();
        // While the slot appears it is shorter than the pill: keep the pill's far end.
        const origin = this._origin = mirrored ? 0 : length - layout.length;
        const place = (actor, {start, end}) => actor.allocate(side
            ? new Clutter.ActorBox({x1: 0, x2: thickness, y1: origin + start, y2: origin + end})
            : new Clutter.ActorBox({x1: origin + start, x2: origin + end, y1: 0, y2: thickness}));
        const whole = {start: 0, end: layout.length};
        for (const actor of [this._track, this._hoverLayer, this._focusRing])
            place(actor, whole);
        place(this._restFace, layout.center);
        place(this._activeFace, layout.center);
        place(this._previous, layout.previous);
        place(this._next, layout.next);
    }

    // Everything that follows progress and appear. The slot's length only changes in
    // steps of two logical px, and the pill relayouts only on those steps.
    _apply(snapLength = false) {
        const bar = this._bar;
        const slot = bar.deskSlot;
        const scale = this._scale();
        let length = deskPillSlotLength(this._metrics, this._progress, scale, this._appear);
        // In motion the slot never steps away from where it will rest (deskPillSlotStep).
        if (this.sliding && !snapLength) {
            length = deskPillSlotStep(length, this._slotLength,
                deskPillSlotLength(this._metrics, this._expanded ? 1 : 0, scale, this._shown ? 1 : 0));
        }
        if (length !== this._slotLength) {
            this._slotLength = length;
            slot[bar._length] = length;
        }
        const track = this._trackLength();
        if (track !== this._trackSize) {
            this._trackSize = track;
            this.queue_relayout();
        }
        const active = Math.round(255 * this._progress);
        if (active && !this._activeFace.opacity) {
            const [restFace, activeFace] = this._faces;
            activeFace.motion.joinFrom(restFace.motion);
        }
        this._activeFace.opacity = active;
        this._hoverLayer.opacity = 255 - active;
        this._previous.opacity = this._next.opacity = Math.round(255 * deskPillArrowOpacity(this._progress));
        // A translucent slot is one offscreen image: none for an empty one (Cogl asserts on a 0 px viewport).
        slot.opacity = length > 0 ? Math.round(255 * this._presence) : 0;
        const size = DESK_PILL_APPEAR_SCALE + (1 - DESK_PILL_APPEAR_SCALE) * this._presence;
        this.set_scale(size, size);
        this._syncInput();
    }

    sync({shown, index, count, name, previous, next, names}, {measure = false, animate = false} = {}) {
        if (this._stopped)
            return;
        const canExpand = count >= 2;
        const expansionChanged = this._canExpand !== canExpand;
        this._canExpand = canExpand;
        const text = names ? name : `${index + 1}`;
        // The bar stays mapped behind the lock shield: change the label but play nothing there.
        const motion = isUserSession(Main.sessionMode)
            ? deskPillMotion(this._deskState, shown, index, count) : null;
        this._deskState = {shown, index, count};
        const oldText = this._numbers[0].text;
        if (!shown)
            this.stopGlyphMotion();
        else if (oldText !== text || motion) {
            this.cancelPendingDeskSwitch();
            this._stopRoll();
        }
        // A stashed bar keeps its last allocation. Save the old text's position and width before changing it.
        let rollFrom = motion?.[0] === 'S1' && oldText !== text
            ? this._faces.map(({content, number}) => [content.allocation.x1 + number.allocation.x1,
                content.allocation.y1 + number.allocation.y1, number.allocation.get_width()]) : null;
        if (rollFrom?.some(([x, y]) => !Number.isFinite(x) || !Number.isFinite(y)))
            rollFrom = null;
        for (const number of this._numbers) {
            if (number.text !== text)
                number.text = text;
        }
        this.accessible_name = deskPillAccessibleName(name, index, count);
        this._activeFace._tooltipName = name;
        for (const [segment, other] of [[this._previous, previous], [this._next, next]]) {
            const circle = segment.get_first_child();
            // No name: there is no desk that way, and the arrow is inert (38 %, no circle).
            circle._tooltipName = other === null ? null : `Switch to ${other}`;
            circle.child.opacity = other === null ? Math.round(255 * DESK_PILL_INERT_OPACITY) : 255;
        }
        if (measure)
            this._measure(names, name);
        this._setShown(shown, animate);
        if (expansionChanged) {
            if (!canExpand) {
                this._scrollState = null;
                this._cancel('_dwellId');
                if (this._expanded)
                    this._setExpanded(false, animate);
            } else if (this._usable() && !this._deskMenuOpen()) {
                if (this.has_key_focus())
                    this._focusChanged(true);
                else if (this.hover)
                    this._hoverChanged();
            }
        }
        this._syncPointer(true);
        if (!motion)
            return;
        if (motion[0] === 'S1' && !this._faces[0].glyph.mapped)
            this._playDeskMotionOnMap(motion, oldText, rollFrom);
        else
            this._playDeskMotion(motion, oldText, rollFrom);
    }

    _playDeskMotionOnMap(motion, oldText, rollFrom) {
        const {glyph} = this._faces[0];
        this._switchMapId = glyph.connect('notify::mapped', () => {
            if (!glyph.mapped)
                return;
            glyph.disconnect(this._switchMapId);
            this._switchMapId = 0;
            // Leave the map dispatch and let any newer desk sync run first.
            this._switchIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE + 1, () => {
                this._switchIdleId = 0;
                if (glyph.mapped)
                    this._playDeskMotion(motion, oldText, rollFrom);
                return GLib.SOURCE_REMOVE;
            });
        });
    }

    cancelPendingDeskSwitch() {
        if (this._switchMapId) {
            this._faces[0].glyph.disconnect(this._switchMapId);
            this._switchMapId = 0;
        }
        this._cancel('_switchIdleId');
    }

    _playDeskMotion(motion, oldText, rollFrom) {
        for (const face of this._faces) {
            if (face.actor.opacity)
                face.motion.play(...motion);
            else
                face.motion.stop();
        }
        if (rollFrom)
            this._startRoll(motion[1] === 'next' ? 1 : -1, oldText, rollFrom);
    }

    // Spec 91 Rev 2: the old text rolls out and the new one rolls in, with translations and opacity only.
    _startRoll(direction, oldText, from) {
        const duration = adjustAnimationTime(DESK_NUMBER_ROLL);
        if (!duration || St.Settings.get().reducedMotion === St.ReducedMotion.REDUCE)
            return;
        const distance = this._bar._sizes.deskPill.rollDistance * this._scale();
        this._faces.forEach((face, i) => {
            const {number, oldNumber} = face;
            [face.oldX, face.oldY, face.oldWidth] = from[i];
            oldNumber.clutter_text.ellipsize = number.clutter_text.ellipsize;
            oldNumber.clutter_text.single_line_mode = number.clutter_text.single_line_mode;
            oldNumber.width = face.oldWidth;
            oldNumber.text = oldText;
        });
        const timeline = new Clutter.Timeline({actor: this, duration: Math.max(1, Math.round(duration))});
        this._roll = {timeline, direction, distance};
        timeline.connectObject('new-frame', () => this._rollFrame(), 'completed', () => this._stopRoll(), this);
        this._rollFrame();
        timeline.start();
    }

    _rollFrame() {
        const {timeline, direction, distance} = this._roll;
        const roll = deskNumberRoll(timeline.get_elapsed_time() * DESK_NUMBER_ROLL / timeline.duration, direction);
        for (const {number, oldNumber, oldX, oldY, oldWidth} of this._faces) {
            number.translation_y = Math.round(distance * roll.newY);
            number.opacity = Math.round(255 * roll.newOpacity);
            // The copy sits at the start of its face (the right edge in RTL) with the old label's width, so its
            // left edge follows from the face's stored box even before the layout after the text change.
            const own = oldNumber.allocation;
            const left = oldNumber.get_text_direction() === Clutter.TextDirection.RTL ? own.x2 - oldWidth : own.x1;
            oldNumber.translation_x = Math.round(oldX - (Number.isFinite(left) ? left : 0));
            oldNumber.translation_y = Math.round(oldY - (Number.isFinite(own.y1) ? own.y1 : 0) + distance * roll.oldY);
            oldNumber.opacity = Math.round(255 * roll.oldOpacity);
        }
    }

    // Animations turned off or reduced: end the glyph motions and the roll at rest.
    stopGlyphMotion() {
        this.cancelPendingDeskSwitch();
        this._stopRoll();
        for (const face of this._faces)
            face.motion.stop();
    }

    _stopRoll() {
        this._cancel('_rollStopId');
        if (!this._roll)
            return;
        this._roll.timeline.disconnectObject(this);
        this._roll.timeline.stop();
        this._roll = null;
        for (const {number, oldNumber} of this._faces) {
            number.translation_y = 0;
            number.opacity = 255;
            oldNumber.opacity = 0;
            oldNumber.translation_x = oldNumber.translation_y = 0;
            oldNumber.text = '';
            oldNumber.width = -1;
        }
    }

    // Size for every desk in the sync idle so a switch keeps the same width.
    _measure(names, name) {
        if (!this.get_stage())
            return;
        const side = this._bar._side;
        const sizer = this._numberSizer;
        // An unmapped label needs its style before measurement.
        sizer.ensure_style();
        const scale = this._scale();
        let natural = 0;
        let current = 0;
        for (const text of names ?? DESK_PILL_SIZING_NUMBERS) {
            sizer.text = text;
            const length = (side ? sizer.get_preferred_height(-1) : sizer.get_preferred_width(-1))[1] / scale;
            natural = Math.max(natural, length);
            if (text === name)
                current = length;
        }
        const nameMaxWidth = names ? DESK_PILL_NAME_MAX_WIDTH *
            this._bar.feature._interfaceSettings.get_double('text-scaling-factor') : null;
        const metrics = deskPillMetrics(this._bar._sizes.deskPill, side, natural, nameMaxWidth);
        const width = names ? Math.min(Math.ceil(current),
            metrics.pill - 2 * metrics.padding - metrics.glyph - metrics.spacing) * scale : -1;
        const nameModeChanged = (this._labelWidth < 0) !== (width < 0);
        if (width !== this._labelWidth) {
            for (const label of this._numbers) {
                if (nameModeChanged) {
                    label.clutter_text.ellipsize = names ? Pango.EllipsizeMode.END : sizer.clutter_text.ellipsize;
                    label.clutter_text.single_line_mode = names ? true : sizer.clutter_text.single_line_mode;
                }
                label.width = width;
            }
            this._labelWidth = width;
        }
        if (metrics.pill === this._metrics.pill)
            return;
        this._metrics = metrics;
        this._apply(Boolean(names) || nameModeChanged);
        this._bar._queueOverflow();
    }

    _animates() {
        const bar = this._bar;
        const settings = St.Settings.get();
        return bar.mapped && bar.visible && settings.enable_animations &&
            settings.reducedMotion !== St.ReducedMotion.REDUCE &&
            (!bar._hidden || (!bar.feature._endingSession &&
                Boolean(bar.get_transition(bar._stashTranslation.replace('_', '-')))));
    }

    // Labels and previews are anchored to items that are about to move.
    _beginSlide() {
        const bar = this._bar;
        const feature = bar.feature;
        if ([feature._tooltipButton, feature._tooltipShownButton, feature._previews?.button]
            .some(button => button?._bar === bar))
            feature.hideTooltip();
    }

    _settle() {
        if (this.sliding || this._stopped)
            return;
        const bar = this._bar;
        bar.feature.queueIconGeometry();
        bar.feature._resumeTooltip(bar);
        this._syncPointer(true);
        // A pin taken on hover is only released by a collapse or by the pointer leaving.
        if (!this._expanded && !this.hover)
            bar._releaseDeskPin(true);
        const pendingMenu = this._menuPending;
        if (pendingMenu) {
            this._menuPending = null;
            // After this frame's layout, so the menu anchors to the pill at rest.
            this._menuId ||= GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                this._menuId = 0;
                if (this._usable() && !this.sliding)
                    this._openMenu(pendingMenu);
                return GLib.SOURCE_REMOVE;
            });
        }
        this.syncHold();
    }

    _setShown(shown, animate) {
        if (this._shown === shown)
            return;
        this._shown = shown;
        const bar = this._bar;
        this._stopAppear();
        if (shown) {
            bar.deskSlot.show();
            bar._deskPillChanged();
            // Shown again while it was leaving expanded: it comes back collapsed.
            if (this._progress > 0)
                this._setExpanded(false, animate);
        } else {
            // From whatever state it is in: an open track closes on its own while the pill fades,
            // and the gap closes behind it (the slot's length is the sum of the two).
            for (const name of ['_dwellId', '_collapseId', '_touchId', '_menuId'])
                this._cancel(name);
            if (this._menuOpen)
                this._bar.feature._extension._features.get('desk-label')?.closeMenuFrom?.(this, {animate});
            this._setExpanded(false, animate);
            this._menuPending = null;
            this._releasePress();
            this._setPointed(null);
            bar._releaseDeskPin(animate);
        }
        const to = shown ? 1 : 0;
        if (!animate || !this._animates() || (this._appear === to && this._presence === to)) {
            this._appear = this._presence = to;
            this._apply();
            this._appearDone();
            return;
        }
        this._beginSlide();
        // Two motions, as measured: the gap opens and the pill grows into it; leaving, the
        // pill goes first and the gap closes behind it.
        const run = (name, value, params) => {
            this[name] = motionTimeline(bar, {
                ...params, from: this[value], to,
                update: now => {
                    this[value] = now;
                    this._apply();
                },
                complete: () => {
                    this[name] = null;
                    if (!this._appearTimeline && !this._presenceTimeline)
                        this._appearDone();
                },
            }, this);
        };
        run('_appearTimeline', '_appear', {duration: DESK_PILL_APPEAR_DURATION, delay: shown ? 0 : DESK_PILL_CLOSE_DELAY,
            curve: STANDARD});
        run('_presenceTimeline', '_presence', shown
            ? {duration: DESK_PILL_FADE_IN_DURATION, delay: DESK_PILL_FADE_IN_DELAY, curve: DESK_PILL_SLIDE_CURVE}
            : {duration: DESK_PILL_FADE_OUT_DURATION, curve: STANDARD_ACCELERATE});
        const start = () => {
            this._disconnectOverviewAppear();
            this._appearTimeline.start();
            this._presenceTimeline.start();
        };
        const adjustment = bar.feature._controls._stateAdjustment;
        if (!shown && Main.overview.visibleTarget && adjustment.value === ControlsState.HIDDEN) {
            // The overview holds its opening clock through setup and the first paint.
            // Start the pill's clocks when the overview moves off its initial value.
            this._overviewAppear = [adjustment, adjustment.connect('notify::value', () => {
                if (adjustment.value > ControlsState.HIDDEN)
                    start();
            })];
        } else {
            start();
        }
    }

    _disconnectOverviewAppear() {
        if (this._overviewAppear) {
            const [adjustment, id] = this._overviewAppear;
            adjustment.disconnect(id);
            this._overviewAppear = null;
        }
    }

    _stopAppear() {
        this._disconnectOverviewAppear();
        for (const name of ['_appearTimeline', '_presenceTimeline']) {
            stopMotionTimeline(this[name], this);
            this[name] = null;
        }
    }

    _appearDone() {
        if (!this._shown) {
            const bar = this._bar;
            bar.deskSlot.hide();
            stopMotionTimeline(this._timeline, this);
            this._timeline = null;
            this._progress = 0;
            this._apply();
            bar._deskPillChanged();
        }
        this._settle();
    }

    _setExpanded(expanded, animate = true) {
        this._cancel('_dwellId');
        this._cancel('_collapseId');
        if (!expanded) {
            this._cancel('_touchId');
            this._menuPending = null;
            this._bar._releaseDeskPin(animate);
        }
        const to = expanded ? 1 : 0;
        if (this._expanded === expanded && (this._progress === to || (animate && this._timeline)))
            return;
        this._expanded = expanded;
        stopMotionTimeline(this._timeline, this);
        this._timeline = null;
        if (!animate || !this._animates()) {
            this._progress = to;
            this._apply();
            this._settle();
            return;
        }
        this._beginSlide();
        this._timeline = motionTimeline(this._bar, {
            duration: expanded ? DESK_PILL_EXPAND_DURATION : DESK_PILL_COLLAPSE_DURATION,
            curve: DESK_PILL_SLIDE_CURVE, from: this._progress, to,
            update: progress => {
                this._progress = progress;
                this._apply();
            },
            complete: () => {
                this._timeline = null;
                this._settle();
            },
        }, this);
        this._timeline.start();
    }

    // Jump to the end of any motion; `collapse` also closes the pill.
    finishMotion(collapse = false) {
        if (this._stopped)
            return;
        this.stopGlyphMotion();
        if (this._appearTimeline || this._presenceTimeline) {
            this._stopAppear();
            this._appear = this._presence = this._shown ? 1 : 0;
            this._apply();
            this._appearDone();
        }
        if (collapse) {
            this._releasePress();
            this._setPointed(null);
            this._setExpanded(false, false);
        } else if (this._timeline) {
            this._setExpanded(this._expanded, false);
        }
    }

    queueSnap() {
        if (this._snapId || this._stopped)
            return;
        // Leave map/unmap and drag-begin dispatch before changing the row's layout.
        this._snapId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._snapId = 0;
            if (this._blocked(true)) {
                this.finishMotion(true);
            } else if (this._bar._hidden) {
                // Input is already off. Collapse alongside the stash slide and leave presence motion running.
                this._releasePress();
                this._setPointed(null);
                this._setExpanded(false);
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    setInteractive(interactive) {
        this._interactive = interactive;
        if (this.reactive !== interactive) {
            setReactiveQuiet(this, interactive);
            this.sync_hover();
        }
        this._syncInput();
        if (!interactive)
            this.queueSnap();
    }

    // The pill stays collapsed outside user mode, during app drags and while the bar is away.
    _blocked(allowStash = false) {
        const bar = this._bar;
        const feature = bar.feature;
        return !feature.interactive || feature._dragging || feature._overviewDragging || Boolean(bar._dropSource) ||
            !this.mapped || (bar._hidden && (!allowStash || !this._animates()));
    }

    _usable() {
        return this._shown && this._presence > 0 && !this._stopped && !this._blocked();
    }

    _deskMenuOpen() {
        return this._menuOpen && this._bar.feature._extension._features.get('desk-label')?.menuOpen === true;
    }

    // Collapsing moves the items after the pill (and, in a centered row, the ones before
    // it), so it waits for anything the user is pointing at or that is anchored to them.
    _held() {
        const bar = this._bar;
        const feature = bar.feature;
        const phone = feature._extension._features.get('phone');
        return this.hover || this._pressDown() || this._touchId !== 0 || this.has_key_focus() || this._deskMenuOpen() ||
            bar._itemHovered() || Boolean(bar.menuOpen) ||
            Boolean(phone?.panelOpen && phone._panel?.button === bar.phone) ||
            (feature._tooltip.visible && feature._tooltipButton?._bar === bar) ||
            (feature._previews.visible && feature._previews.button?._bar === bar);
    }

    // A press lasts until its release. The implicit grab brings that to the pill even from
    // outside it; a button that is up without one (a grab took it) ends the press as well.
    _pressDown() {
        return this._pressed === 'touch' ||
            (this._pressed === 'pointer' && Boolean(global.get_pointer()[2] & Clutter.ModifierType.BUTTON1_MASK));
    }

    _releasePress() {
        this._touchPoint = null;
        this._setPressed(null);
    }

    // The taskbar calls this whenever one of those holds may have ended.
    syncHold() {
        if (this._stopped || !this._shown || !(this._expanded || this._progress > 0 || this._dwellId))
            return;
        if (this._pressed === 'pointer' && !this._pressDown()) {
            // Ends in another syncHold.
            this._setPressed(null);
            return;
        }
        if (this._blocked())
            this.queueSnap();
        else if (this._expanded && !this._held())
            this._queueCollapse();
    }

    _cancel(name) {
        if (this[name])
            GLib.source_remove(this[name]);
        this[name] = 0;
    }

    _queueCollapse() {
        if (!this._expanded || this._collapseId)
            return;
        this._collapseId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, DESK_PILL_COLLAPSE_DELAY, () => {
            this._collapseId = 0;
            if (!this._held())
                this._setExpanded(false);
            return GLib.SOURCE_REMOVE;
        });
    }

    _hoverChanged() {
        if (this.hover) {
            this._cancel('_collapseId');
            if (this._canExpand && !this._expanded && !this._dwellId && this._usable() && !this._deskMenuOpen()) {
                this._dwellId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, DESK_PILL_HOVER_DWELL, () => {
                    this._dwellId = 0;
                    if (this._canExpand && this.hover && this._usable() && !this._deskMenuOpen())
                        this._setExpanded(true);
                    return GLib.SOURCE_REMOVE;
                });
            }
            this._syncPointer();
            return;
        }
        this._cancel('_dwellId');
        this._scrollState = null;
        // A held button keeps its press (and the pill) until the release, wherever that is.
        if (this._pressed === 'pointer' && !this._pressDown())
            this._setPressed(null);
        this._setPointed(null);
        if (this._expanded)
            this._queueCollapse();
        else
            this._bar._releaseDeskPin(true);
    }

    _focusChanged(focused) {
        this._focusRing.visible = focused;
        if (!focused)
            this.syncHold();
        else if (this._canExpand && this._usable() && !this._deskMenuOpen())
            this._setExpanded(true);
    }

    // Stage coordinates to a position along the pill. A lazy click in the screen-edge
    // strip or in the gap beside the pill counts for the nearest end.
    _targetAt(x, y) {
        if (!this._layout)
            return null;
        const [ok, localX, localY] = this.transform_stage_point(x, y);
        if (!ok)
            return null;
        const position = Math.clamp((this._bar._side ? localY : localX) - this._origin, 0, this._layout.length - 1);
        return deskPillTarget(this._layout, position, this._timeline ? 0 : this._progress);
    }

    // -1 / 0 / 1 to the actor that shows that segment's hover; null for an inert arrow.
    _segmentActor(target) {
        if (target === null)
            return null;
        if (target === 0)
            return this._activeFace;
        const circle = (target < 0 ? this._previous : this._next).get_first_child();
        return circle._tooltipName === null ? null : circle;
    }

    _syncPointer(refresh = false) {
        if (this.sliding)
            return;
        this._setPointed(this.hover ? this._targetAt(...global.get_pointer()) : null, refresh);
    }

    // The hover circle and tooltip follow the pointer; styles change only with the segment.
    _setPointed(target, refresh = false) {
        const actor = this._segmentActor(target);
        if (!actor)
            target = null;
        if (target === this._pointed && !refresh)
            return;
        const feature = this._bar.feature;
        const previous = this._segmentActor(this._pointed);
        this._pointed = target;
        for (const other of [this._activeFace, this._previous.get_first_child(), this._next.get_first_child()]) {
            if (other !== actor && other.hover) {
                other.hover = false;
                if (other === previous || feature._tooltipButton === other)
                    feature.queueTooltipHide(other);
            }
        }
        if (!actor)
            return;
        actor.hover = true;
        if (!this._stopped && !this._deskMenuOpen())
            feature.queueTooltip(actor);
    }

    // `pressed` is 'pointer', 'touch' or null.
    _setPressed(pressed, target = null) {
        if (this._pressed === pressed)
            return;
        this._pressed = pressed;
        if (pressed) {
            this._pressedActor = this._segmentActor(target);
            this.add_style_pseudo_class('active');
            this._pressedActor?.add_style_pseudo_class('active');
            return;
        }
        this.remove_style_pseudo_class('active');
        this._pressedActor?.remove_style_pseudo_class('active');
        this._pressedActor = null;
        this.syncHold();
    }

    _buttonPress(event) {
        if (event.get_button() !== Clutter.BUTTON_PRIMARY || !this._usable())
            return Clutter.EVENT_PROPAGATE;
        const target = this._targetAt(...event.get_coords());
        this._setPressed('pointer', target);
        this._activate(target);
        return Clutter.EVENT_STOP;
    }

    // Touch: a tap opens the pill, or presses a segment of an open one. It acts on the
    // release, so a swipe that starts here (the drawer's, a scroll) never switches desks,
    // and the pill closes 3 s after the last touch on it has ended.
    _touch(event) {
        const {TOUCH_BEGIN, TOUCH_UPDATE, TOUCH_END, TOUCH_CANCEL} = Clutter.EventType;
        const type = event.type();
        const slot = event.get_event_sequence()?.get_slot();
        const [x, y] = event.get_coords();
        if (type === TOUCH_BEGIN) {
            if (!this._usable() || this._pressed)
                return Clutter.EVENT_PROPAGATE;
            this._cancel('_touchId');
            const open = this._expanded && this._progress === 1 && !this._timeline;
            const target = open ? this._targetAt(x, y) : 0;
            this._touchPoint = {slot, x, y, open, target};
            this._setPressed('touch', target);
            return Clutter.EVENT_STOP;
        }
        const point = this._touchPoint;
        if (!point || point.slot !== slot)
            return Clutter.EVENT_PROPAGATE;
        if (type === TOUCH_UPDATE) {
            if (Math.hypot(x - point.x, y - point.y) > St.Settings.get().drag_threshold)
                this._endTouch(null);
            return Clutter.EVENT_PROPAGATE;
        }
        if (type === TOUCH_END) {
            this._endTouch(point, x, y);
            return Clutter.EVENT_STOP;
        }
        if (type === TOUCH_CANCEL)
            this._endTouch(null);
        return Clutter.EVENT_PROPAGATE;
    }

    // `tap` is the touch point of a confirmed tap, or null for a touch that moved away or was cancelled.
    _endTouch(tap, x, y) {
        this._touchPoint = null;
        if (this._usable() && this._canExpand && (tap || this._expanded)) {
            this._cancel('_touchId');
            this._touchId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, DESK_PILL_TOUCH_HOLD, () => {
                this._touchId = 0;
                if (this._expanded && !this._held())
                    this._setExpanded(false);
                return GLib.SOURCE_REMOVE;
            });
            if (tap && !tap.open)
                this._setExpanded(true);
            else if (tap && this._targetAt(x, y) === tap.target)
                this._activate(tap.target);
        } else if (this._usable() && tap?.target === 0 && this._targetAt(x, y) === 0) {
            this._activate(0);
        }
        this._setPressed(null);
    }

    _activate(target) {
        if (target === null)
            return;
        this._bar.feature.hideTooltip();
        if (target === 0)
            this._openMenu();
        else
            this._switch(target);
    }

    _switch(delta) {
        const manager = global.workspace_manager;
        if (deskPillCanSwitch(delta, manager.get_active_workspace_index(), manager.n_workspaces))
            this._bar.feature._extension._features.get('desks')?.switchDesk(delta);
    }

    _scrollEvent(event) {
        if (!this._usable())
            return Clutter.EVENT_PROPAGATE;
        if (!this._canExpand)
            return Clutter.EVENT_STOP;
        // Mutter can deliver smooth and discrete versions of the same motion.
        if (event.get_flags() & Clutter.EventFlags.FLAG_POINTER_EMULATED)
            return Clutter.EVENT_STOP;
        const mirrored = this._mirrored();
        const direction = event.get_scroll_direction();
        let steps;
        if (direction === Clutter.ScrollDirection.SMOOTH) {
            const [dx, dy] = event.get_scroll_delta();
            const finish = event.get_scroll_finish_flags();
            ({state: this._scrollState, steps} = deskPillScroll(this._scrollState, mirrored ? -dx : dx, dy, {
                horizontal: Boolean(finish & Clutter.ScrollFinishFlags.HORIZONTAL),
                vertical: Boolean(finish & Clutter.ScrollFinishFlags.VERTICAL),
            }));
        } else {
            const {UP, LEFT, RIGHT} = Clutter.ScrollDirection;
            const horizontal = direction === LEFT || direction === RIGHT;
            steps = (direction === UP || direction === LEFT ? -1 : 1) * (horizontal && mirrored ? -1 : 1);
        }
        for (let i = Math.abs(steps); i > 0; i--)
            this._switch(Math.sign(steps));
        return Clutter.EVENT_STOP;
    }

    _key(event) {
        if (!this._usable())
            return Clutter.EVENT_PROPAGATE;
        const key = event.get_key_symbol();
        if (key === Clutter.KEY_Left || key === Clutter.KEY_Right) {
            const rtl = this.get_text_direction() === Clutter.TextDirection.RTL;
            const delta = (key === Clutter.KEY_Left ? -1 : 1) * (rtl ? -1 : 1);
            const manager = global.workspace_manager;
            // With no desk that way the key moves on to the taskbar's next item.
            if (!deskPillCanSwitch(delta, manager.get_active_workspace_index(), manager.n_workspaces))
                return Clutter.EVENT_PROPAGATE;
            this._switch(delta);
            return Clutter.EVENT_STOP;
        }
        if ([Clutter.KEY_Return, Clutter.KEY_KP_Enter, Clutter.KEY_space].includes(key)) {
            this._openMenu();
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    openForTips() {
        return this._usable() && this._openMenu({openOnly: true});
    }

    _openMenu({openOnly = false} = {}) {
        const label = this._bar.feature._extension._features.get('desk-label');
        if (!label?.openMenuFrom)
            return false;
        if (openOnly && label.menuOpen)
            return true;
        // Let the pill settle before starting the menu animation.
        if (this.sliding) {
            this._menuPending = {openOnly};
            return false;
        }
        this._cancel('_dwellId');
        // Every bar's pill opens the same menu; only the one that asked holds itself open.
        this._menuWatch?.();
        this._menuWatch = label.onMenuOpenChanged?.(open => this._menuChanged(open)) ?? null;
        this._menuAsked = true;
        try {
            label.openMenuFrom(this, this._bar.monitorIndex);
        } finally {
            this._menuAsked = false;
        }
        return label.menuOpen;
    }

    _menuChanged(open) {
        if (open) {
            if (!this._menuAsked || this._stopped)
                return;
            this._menuOpen = true;
            for (const face of this._faces)
                face.motion.play('M1', 'open');
            // The menu's grab takes the release.
            this._releasePress();
            this._cancel('_dwellId');
            this._bar.feature.hideTooltip();
            // An auto-hiding bar stays up under its menu.
            this._bar.feature.menuOpenChanged(true);
            return;
        }
        this._menuWatch?.();
        this._menuWatch = null;
        if (!this._menuOpen)
            return;
        this._menuOpen = false;
        if (this._stopped)
            return;
        // Skip the close motion while the pill is leaving.
        if (this._shown && !this._blocked() && isUserSession(Main.sessionMode) &&
            this._bar.feature.canShowDeskPill(this._bar.monitorIndex)) {
            for (const face of this._faces)
                face.motion.play('M1', 'close');
        } else {
            this.stopGlyphMotion();
        }
        this._bar.feature.menuOpenChanged(false);
        if (this.hover)
            this._hoverChanged();
        else
            this.syncHold();
    }

    closeMenu() {
        if (this._menuOpen)
            this._bar.feature._extension._features.get('desk-label')?.closeMenuFrom?.(this);
    }

    stop() {
        if (this._stopped)
            return;
        this._stopped = true;
        this._touchPoint = null;
        for (const name of ['_dwellId', '_collapseId', '_touchId', '_snapId', '_menuId'])
            this._cancel(name);
        this.stopGlyphMotion();
        stopMotionTimeline(this._timeline, this);
        this._stopAppear();
        this._timeline = null;
        this._menuWatch?.();
        this._menuWatch = null;
        this._menuOpen = false;
        // A menu anchored to this pill (open or still fading out): close it while the pill is still there.
        this._bar.feature._extension._features.get('desk-label')?.closeMenuFrom?.(this);
        this.disconnectObject(this);
    }
});

const SideTaskbarLayout = GObject.registerClass(
class SideTaskbarLayout extends Clutter.BinLayout {
    constructor(bar) {
        super();
        this._bar = bar;
    }

    vfunc_allocate(_container, box) {
        const bar = this._bar;
        const width = box.get_width();
        const launcherTop = box.y1 + bar._sideLauncherLead();
        const launcherEnd = launcherTop + bar._launcherSlotLength;
        bar.launcher.allocate(new Clutter.ActorBox({x1: box.x1, x2: box.x2, y1: launcherTop, y2: launcherEnd}));

        const length = Math.round(bar.row.get_preferred_height(width)[1]);
        const start = box.y1 + bar._rowLead(length);
        const end = start + Math.min(length, Math.max(0, box.y2 - start));
        bar.row.allocate(new Clutter.ActorBox({x1: box.x1, x2: box.x2, y1: start, y2: end}));
    }
});

const PhoneSilentBadgePosition = GObject.registerClass(
class PhoneSilentBadgePosition extends Clutter.Constraint {
    vfunc_update_allocation(actor, box) {
        const face = actor.get_parent();
        const pill = face.get_parent();
        const stack = pill.get_parent();
        const button = stack.get_parent();
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const size = Math.round(16 * scale);
        const inset = 2 * scale;
        const x = stack.allocation.x1 + pill.allocation.x1 + face.allocation.x1;
        const y = stack.allocation.y1 + pill.allocation.y1 + face.allocation.y1;
        box.init_rect(Math.round(button.allocation.get_width() - x - inset - size),
            Math.round(inset - y), size, size);
    }
});

const TaskbarPhoneButton = GObject.registerClass(
class TaskbarPhoneButton extends St.Button {
    _init(settings, face, params) {
        super._init(params);
        this._settings = settings;
        this._phoneName = params.accessible_name;
        // The badge has no minimum size, and its natural size is smaller than the pill.
        const badge = this._silentBadge = new St.Bin({style_class: 'andromeda-taskbar-phone-silent',
            min_width: 0, min_height: 0, reactive: false, accessible_role: Atk.Role.REDUNDANT_OBJECT,
            child: new St.Icon({icon_name: 'notifications-disabled-symbolic',
                x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER})});
        badge.add_accessible_state(Atk.StateType.HORIZONTAL);
        Shell.util_set_hidden_from_pick(badge, true);
        badge.add_constraint(new PhoneSilentBadgePosition());
        face.add_child(badge);
        settings.connectObject('changed::phone-silent', () => this._syncSilent(), this);
        this.connect('destroy', () => settings.disconnectObject(this));
        this._syncSilent();
    }

    set phoneName(name) {
        this._phoneName = name;
        this._syncSilent();
    }

    _syncSilent() {
        const silent = this._settings.get_boolean('phone-silent');
        this._silentBadge.visible = silent;
        this.accessible_name = this._tooltipName = silent ? `${this._phoneName}, silent` : this._phoneName;
    }
});

const Taskbar = GObject.registerClass(
class Taskbar extends St.Widget {
    _init(feature, monitor, alignmentFrom) {
        super._init({style_class: 'andromeda-taskbar',
            layout_manager: new Clutter.BinLayout(), reactive: true, can_focus: true,
            accessible_role: Atk.Role.TOOL_BAR});
        // Hiding disables input and removes every transient accessible state.
        // Clutter's union of two empty state sets is NULL; children-changed during
        // destruction then breaks AT-SPI. A toolbar's orientation persists hidden.
        this._edgeName = taskbarEdge(feature._settings);
        const sizes = this._sizes = taskbarTable(feature._settings, monitor, Main.sessionMode.currentMode);
        if (sizes === COMPACT)
            this.add_style_class_name('andromeda-taskbar-compact');
        this._shortcutNumberCount = 0;
        this._launchForced = false;
        this._side = this._edgeName !== 'bottom';
        this._length = this._side ? 'height' : 'width';
        this._rowTranslation = this._side ? 'translation_y' : 'translation_x';
        this._stashTranslation = this._side ? 'translation_x' : 'translation_y';
        this._orientation = this._side ? Atk.StateType.VERTICAL : Atk.StateType.HORIZONTAL;
        this._menuSide = this._side ? (this._edgeName === 'left' ? St.Side.LEFT : St.Side.RIGHT) : St.Side.BOTTOM;
        this.add_accessible_state(this._orientation);
        if (this._side)
            this.add_style_class_name('andromeda-taskbar-side');
        this.feature = feature;
        this.monitorIndex = monitor.index;
        this._monitor = monitor;
        this._alwaysShow = feature._settings.get_boolean('taskbar-always-show');
        this._centered = feature._settings.get_boolean('taskbar-centered');
        this._showTitles = !this._side && feature._settings.get_boolean('taskbar-window-titles');
        this._overlapId = 0;
        this._hideId = 0;
        this._hideAfter = 0;
        this._hidden = false;
        this._destroying = false;
        this._pullTimeline = null;
        this._pullOffset = 0;
        this._deskPin = null;
        this._appsBuilt = false;
        this._appsLater = 0;
        this._overflowLater = 0;
        this._overflowIconPhaseIdle = 0;
        this._dropPositionIndex = null;
        this._dropSource = null;
        this._dropApp = null;
        this._dropAccepted = false;
        this._dropSlot = null;
        this._dropBudget = null;
        this._dropGapLength = null;
        this._dropSqueeze = null;
        this._heldSqueeze = null;
        this._closingDropSlots = new Set();
        this._dropButton = null;
        this._dropSlots = [];
        this._dropTimeline = null;
        this._orderedApps = [];
        this._pinnedIds = new Set();
        this._hiddenApps = [];
        this._attentionPending = feature._attentionRequests.get(monitor) ?? new Map();
        feature._attentionRequests.set(monitor, this._attentionPending);
        this._attentionHeld = false;
        this._attentionDeferred = false;
        this._attentionReplayId = 0;
        this._attentionWasFullscreen = monitor.inFullscreen;
        this._attentionJump = null;
        this._attentionJumpTimeline = null;
        this._attentionJumpRepeatId = 0;
        this._attentionJumpApp = null;
        this._attentionJumpUnredirect = false;
        this._attentionMark = null;
        this._overflowButtons = new Map();
        this._windows = new Set();
        this.buttons = new Map();
        this._windowButtons = new Map();
        this._removingButtons = new Map();
        this._glassEffect = null;
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        this._plateOffset = taskbarPlateOffset(sizes, this._edgeName, scale);
        const height = sizes.thickness * scale;
        this._launcherSlotLength = sizes.sideLauncherHeight * scale;
        this._appSlotStyle = this._side ? `width: ${sizes.thickness}px; height: ${sizes.pitch}px;`
            : `width: ${sizes.pitch}px; height: ${sizes.appButton}px;`;
        this._stashDistance = this._edgeName === 'left' ? -height : height;
        this._restingRect = barRestingRect(monitor, this._edgeName, height, 0);
        const background = new Clutter.Actor({x_expand: true, y_expand: true});
        background.add_accessible_state(this._orientation);
        this._background = background;
        this.add_child(background);
        // Created with the bar: an anchor added at open has no allocation yet, and
        // BoxPointer reads its NaN extents on the first allocation.
        this._menuAnchor = new Clutter.Actor({width: 1, height: 1});
        this._menuAnchor.add_accessible_state(this._orientation);
        background.add_child(this._menuAnchor);
        // Cover fractional client rounding with one surface extending into the seam.
        this._surface = new St.Widget({style_class: 'andromeda-taskbar-surface',
            x: 0, y: -1, width: monitor.width, height: height + 1});
        if (this._side) {
            this._surface.set({x: this._edgeName === 'left' ? 0 : -1, y: 0,
                width: height + 1, height: this._restingRect.height});
        }
        this._surface.add_accessible_state(this._orientation);
        background.add_child(this._surface);
        this.row = new St.BoxLayout({style_class: 'andromeda-taskbar-row',
            orientation: this._side ? Clutter.Orientation.VERTICAL : Clutter.Orientation.HORIZONTAL,
            x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
        // BinLayout only applies START to an expanding child on that axis.
        if (!this._side && !this._centered)
            this.row.set({x_align: Clutter.ActorAlign.START, x_expand: true});
        this.row.add_accessible_state(this._orientation);
        this._delegate = this;
        // Pixel shift translates the wrapper. On a side rail the launcher is
        // pinned separately so an alignment slide only translates the group.
        this._content = new St.Widget({layout_manager: this._side ? new SideTaskbarLayout(this) : new Clutter.BinLayout(),
            x_expand: true, y_expand: true});
        if (!this._side && !this._centered) {
            this._syncContentStyle();
            this.connectObject('notify::text-direction', () => {
                this._syncContentStyle();
                this.feature.queueIconGeometry();
            }, this);
        }
        this._content.add_accessible_state(this._orientation);
        this.add_child(this._content);
        this._launcherGlyph = new DeskIcon({style_class: 'andromeda-taskbar-launcher-glyph',
            gicon: APPS_ICON,
            icon_size: sizes.pillGlyph,
            x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
        const launcherFace = new St.Widget({layout_manager: new Clutter.BinLayout(), x_expand: true, y_expand: true});
        launcherFace.add_accessible_state(this._orientation);
        launcherFace.add_child(this._launcherGlyph);
        this._launcherMotion = new PillIconMotion(this._launcherGlyph, this._orientation, sizes.pillGlyph);
        launcherFace.add_child(this._launcherMotion);
        const launcherPill = this._side ? sizes.sideLauncherPill : sizes.launcherPill;
        this.launcher = new St.Button({style_class: 'andromeda-taskbar-launcher',
            style: this._side ? `width: ${sizes.thickness}px; height: ${sizes.sideLauncherHeight}px;`
                : `width: ${launcherPill.width}px; height: ${sizes.appButton}px;`,
            reactive: true, can_focus: true, track_hover: true, accessible_name: 'Apps',
            checked: feature._launcherExpanded,
            y_align: Clutter.ActorAlign.CENTER,
            child: new St.Bin({style_class: 'andromeda-taskbar-launcher-pill',
                style: pillStyle(launcherPill.width, launcherPill.height),
                x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER,
                child: launcherFace})});
        this.launcher.add_accessible_state(this._orientation);
        this.launcher.child.add_accessible_state(this._orientation);
        addPressSquish(this.launcher, this.launcher.child);
        this.launcher._bar = this;
        this.launcher._tooltipName = 'Launcher';
        this._launcherGlyph.add_accessible_state(this._orientation);
        this.launcher.connect('clicked', () => {
            if (feature.interactive && feature._launcherHandler) {
                feature.hideTooltip();
                feature._launcherHandler(this.launcher);
            }
        });
        this.launcher.connect('popup-menu', () => this.popupMenu(global.get_pointer()[this._side ? 1 : 0]));
        this.launcher.connectObject('notify::hover', launcher => launcher.hover
            ? feature.queueTooltip(launcher) : feature.queueTooltipHide(launcher), this);
        let launcherChecked = this.launcher.checked;
        this.launcher.connectObject('notify::checked', () => {
            const checked = this.launcher.checked;
            if (launcherChecked === checked)
                return;
            launcherChecked = checked;
            if (this.mapped && !this._destroying && isUserSession(Main.sessionMode))
                this._launcherMotion.play('L1', checked ? 'open' : 'close');
        }, this);
        if (this._side)
            this._content.add_child(this.launcher);
        else
            this.row.add_child(this.launcher);
        this._content.add_child(this.row);
        this._phoneGlyph = new DeskIcon({style_class: 'andromeda-taskbar-launcher-glyph', icon_size: sizes.pillGlyph,
            x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
        const phoneFace = new St.Widget({layout_manager: new Clutter.BinLayout(), x_expand: true, y_expand: true});
        phoneFace.add_accessible_state(this._orientation);
        const fill = this._phoneAlertFill = new St.Widget({style_class: 'andromeda-taskbar-phone-alert-fill',
            x_expand: true, y_expand: true, opacity: 0, accessible_role: Atk.Role.REDUNDANT_OBJECT});
        fill.add_accessible_state(Atk.StateType.HORIZONTAL);
        Shell.util_set_hidden_from_pick(fill, true);
        fill.hide();
        phoneFace.add_child(fill);
        phoneFace.add_child(this._phoneGlyph);
        this._phoneMotion = new PillIconMotion(this._phoneGlyph, this._orientation, sizes.pillGlyph);
        phoneFace.add_child(this._phoneMotion);
        this._phoneAlertTimeout = 0;
        const {width: phoneWidth, height: phoneHeight} = sizes.phonePill;
        const phonePill = new St.Bin({style_class: 'andromeda-taskbar-launcher-pill andromeda-taskbar-phone-pill',
            style: this._side ? pillStyle(phoneHeight, phoneWidth) : pillStyle(phoneWidth, phoneHeight),
            child: phoneFace});
        phonePill.add_accessible_state(this._orientation);
        const phonePillStack = new St.Widget({layout_manager: new Clutter.BinLayout(),
            x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
        phonePillStack.add_accessible_state(this._orientation);
        // The CSS-sized pill supplies the preferred size. The glow fills that
        // box behind the pill, so its shadow reaches past the opaque fill.
        this._phoneGlow = createNotificationGlow(sizes, {x_expand: true, y_expand: true});
        phonePillStack.add_child(this._phoneGlow);
        phonePillStack.add_child(phonePill);
        this.phone = new TaskbarPhoneButton(feature._settings, phoneFace, {
            style_class: 'andromeda-taskbar-launcher andromeda-taskbar-phone',
            style: `width: ${phoneWidth}px; height: ${sizes.appButton}px;`,
            can_focus: true, track_hover: true, accessible_name: 'Phone Link',
            accessible_role: Atk.Role.TOGGLE_BUTTON,
            // Googlebook keeps 8 dp around each taskbar item, so 16 between the launcher
            // pill and this one and none after it. The slot's BinLayout centers a child that
            // doesn't expand; END follows RTL. The side slot pads in CSS.
            x_expand: !this._side,
            x_align: this._side ? Clutter.ActorAlign.CENTER : Clutter.ActorAlign.END,
            y_align: Clutter.ActorAlign.CENTER,
            child: phonePillStack});
        addPressSquish(this.phone, phonePillStack);
        this.phone._bar = this;
        this.phone.add_accessible_state(this._orientation);
        this._phoneGlyph.add_accessible_state(this._orientation);
        const {top: phoneTop, bottom: phoneBottom} = sizes.sidePhonePadding;
        this.phoneSlot = new St.Bin({style_class: 'andromeda-taskbar-phone-slot', x_expand: false, child: this.phone,
            style: this._side
                ? `width: ${sizes.thickness}px; height: ${phoneWidth}px; padding: ${phoneTop}px 0 ${phoneBottom}px 0;`
                : `width: ${sizes.phoneReserve}px; height: ${sizes.appButton}px;`});
        this.phoneSlot.add_accessible_state(this._orientation);
        this.row.add_child(this.phoneSlot);
        this.phone.connect('clicked', () => {
            if (feature.interactive) {
                this._finishAlignmentSlide();
                feature._extension._features.get('phone')?.toggle(this.phone);
            }
        });
        this.phone.connect('popup-menu', () => this._phonePopupMenu());
        const phoneRightClick = new Clutter.ClickGesture({
            required_button: Clutter.BUTTON_SECONDARY, recognize_on_press: true});
        phoneRightClick.connect('recognize', () => this._phonePopupMenu());
        this.phone.add_action(phoneRightClick);
        const phoneLongPress = new Clutter.LongPressGesture();
        phoneLongPress.connect('should-handle-sequence', (_gesture, event) =>
            event.type() === Clutter.EventType.TOUCH_BEGIN);
        phoneLongPress.connect('recognize', () => this._phonePopupMenu());
        this.phone.add_action(phoneLongPress);
        this.phone.connect('notify::hover', () => this.phone.hover
            ? feature.queueTooltip(this.phone) : feature.queueTooltipHide(this.phone));
        this.phone.connectObject('notify::mapped', phone => {
            if (!phone.mapped)
                this._stopPhoneAlert();
        }, this);
        this.syncPhone();
        // Spec 108: the desk switcher pill, at the far end of a slot whose length follows
        // the pill's progress. Hidden (and 0 long) by default until there are two desks.
        this.deskPill = new TaskbarDeskPill(this);
        this.deskSlot = new St.Bin({style_class: 'andromeda-taskbar-desk-slot', [this._length]: 0, opacity: 0,
            style: this._side ? `width: ${sizes.thickness}px; padding-bottom: ${phoneBottom}px;`
                : `height: ${sizes.appButton}px;`,
            min_width: 0, min_height: 0, x_expand: false, y_expand: false, clip_to_allocation: true,
            // The pill's layers overlap: fade them in and out as one image.
            offscreen_redirect: Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY, child: this.deskPill});
        this.deskSlot.add_accessible_state(this._orientation);
        this.deskSlot.hide();
        this.row.add_child(this.deskSlot);
        const launcherMargin = new St.Widget(this._side
            ? {height: sizes.sideLauncherMargin * scale} : {width: sizes.launcherMargin * scale});
        launcherMargin.add_accessible_state(this._orientation);
        this.row.add_child(launcherMargin);
        const {width: dividerWidth, height: dividerHeight} = sizes.dividerBar;
        const dividerX = this._side ? dividerHeight : dividerWidth;
        const dividerY = this._side ? dividerWidth : dividerHeight;
        const divider = () => {
            const slot = new St.Bin({style_class: 'andromeda-taskbar-divider-slot',
                style: this._side ? `width: ${sizes.thickness}px;` : `height: ${sizes.appButton}px;`,
                [this._length]: 0, opacity: 0, min_width: 0, min_height: 0, clip_to_allocation: true,
                child: new St.Widget({style_class: 'andromeda-taskbar-divider',
                    style: `width: ${dividerX}px; height: ${dividerY}px; border-radius: ${dividerWidth / 2}px;`,
                    x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER})});
            slot.add_accessible_state(this._orientation);
            slot.child.add_accessible_state(this._orientation);
            this.row.add_child(slot);
            return slot;
        };
        this._dividerA = divider();
        this._dividerB = divider();
        this.menuManager = new PopupMenu.PopupMenuManager(this);
        // An open menu stays when the pointer crosses another item. Stock would switch to
        // that item's menu, but only if it had been opened before.
        // stock: ui/popupMenu.js PopupMenuManager
        this.menuManager._checkHoveredMenu = () => {};
        this._overflow = new TaskbarOverflowButton(this);
        this._overflow.add_accessible_state(this._orientation);
        this._overflowStack = this._overflow._stack;
        this._overflowSlot = new St.Bin({style_class: 'andromeda-taskbar-app-slot',
            style: this._appSlotStyle, child: this._overflow});
        this._overflowSlot.add_accessible_state(this._orientation);
        this._overflow.connectObject('clicked', () => this._openOverflow(), this);
        const longPress = new Clutter.LongPressGesture();
        let pressX = 0;
        longPress.connectObject('should-handle-sequence', (_gesture, event) => {
            if (event.type() !== Clutter.EventType.TOUCH_BEGIN ||
                this._appAt(global.stage.get_event_actor(event)) || this._phoneAt(global.stage.get_event_actor(event)))
                return false;
            pressX = event.get_coords()[this._side ? 1 : 0];
            return true;
        }, 'recognize', () => this.popupMenu(pressX), this);
        this.add_action(longPress);
        this.connectObject('button-press-event', (_actor, event) => {
            if (event.get_button() !== Clutter.BUTTON_SECONDARY ||
                this._appAt(global.stage.get_event_actor(event)) || this._phoneAt(global.stage.get_event_actor(event)))
                return Clutter.EVENT_PROPAGATE;
            this.popupMenu(event.get_coords()[this._side ? 1 : 0]);
            return Clutter.EVENT_STOP;
        }, 'key-press-event', (_actor, event) => {
            const key = event.get_key_symbol();
            const directions = {[Clutter.KEY_Left]: St.DirectionType.LEFT,
                [Clutter.KEY_Right]: St.DirectionType.RIGHT, [Clutter.KEY_Up]: St.DirectionType.UP,
                [Clutter.KEY_Down]: St.DirectionType.DOWN};
            if (key in directions && this.contains(global.stage.key_focus)) {
                const items = this._side ? this._content : this.row;
                items.navigate_focus(global.stage.key_focus, directions[key], true);
                return Clutter.EVENT_STOP;
            }
            if (event.get_key_symbol() !== Clutter.KEY_Menu || this._appAt(global.stage.key_focus))
                return Clutter.EVENT_PROPAGATE;
            this.popupMenu(global.get_pointer()[this._side ? 1 : 0]);
            return Clutter.EVENT_STOP;
        }, 'scroll-event', (_actor, event) => {
            if (!Main.layoutManager.monitors[this.monitorIndex])
                return Clutter.EVENT_PROPAGATE;
            return feature._drawer()?.handleScroll(event, this.monitorIndex) ?? Clutter.EVENT_PROPAGATE;
        }, this);
        // Set bounds before registration: layout.js checks the fullscreen monitor
        // immediately. Explicit sizes avoid measuring an off-stage St theme node.
        this.set_position(this._restingRect.x, this._restingRect.y);
        this.set_size(this._restingRect.width, this._restingRect.height);
        const syncContentClip = () => this._syncContentClip();
        this._content.connectObject('notify::allocation', syncContentClip,
            'notify::translation-x', syncContentClip, 'notify::translation-y', syncContentClip, this);
        if (alignmentFrom) {
            this._alignmentFrom = alignmentFrom;
            // Seed the translation before the row can be allocated or painted.
            const lead = Math.floor(this._rowLead(alignmentFrom.length));
            const {x, y, width} = this._restingRect;
            const start = this._side ? y + lead : x + (alignmentFrom.rtl ? width - lead : lead);
            this._setAlignmentOffset(alignmentFrom.start - start);
        }
        Main.layoutManager.addChrome(this, {affectsStruts: this._alwaysShow,
            trackFullscreen: this._alwaysShow});
        // Above the overview, below the shield even before the shield raises itself.
        this._syncStacking(this);
        this._resetPointerInside = trackPointerInside(this, global.stage, inside => {
            if (!this._alwaysShow) {
                if (!inside)
                    this._hideAfter = GLib.get_monotonic_time() + HIDE_DELAY * 1000;
                this.syncVisibility();
            }
            this.deskPill.syncHold();
        });
        this.connectObject('notify::visible', () => {
            if (feature._bars.includes(this) && !this.visible) {
                feature.hideTooltip();
                this._menu?.close({animate: false});
                this._overflowMenu?.close({animate: false});
                for (const button of this._allButtons())
                    if (!button._inOverflow)
                        button._menu?.close({animate: false});
            }
        }, 'notify::mapped', () => {
            if (this.mapped) {
                if (this._attentionHeld)
                    feature.queueApps();
            } else {
                this._finishAlignmentSlide();
                this._queueFinishApps();
                const phone = feature._extension._features.get('phone');
                if (phone?._panel?.button === this.phone)
                    phone.close(false);
            }
        }, this);
        const syncAnimation = () => {
            const settings = St.Settings.get();
            if (!settings.enable_animations || settings.reducedMotion === St.ReducedMotion.REDUCE) {
                this._finishAlignmentSlide();
                this._finishPull();
                this._finishAppAnimations();
                this.deskPill.finishMotion();
                this._launcherMotion.stop();
                this._phoneMotion.stop();
                this._stopPhoneAlert();
                this.syncShortcutNumbers();
            }
            this._syncAttention();
        };
        St.Settings.get().connectObject('notify::enable-animations', syncAnimation,
            'notify::reduced-motion', syncAnimation, 'notify::high-contrast', settings => {
                if (settings.high_contrast)
                    this._stopPhoneAlert();
            }, this);
        if (!this._alwaysShow) {
            this._trackWindows();
            this._enableAutohide();
        } else {
            this._addRestingStrut();
        }
        this.connect('destroy', () => {
            this._destroying = true;
            if (this._attentionReplayId)
                GLib.source_remove(this._attentionReplayId);
            this._stopAttentionJump();
            this._hideAttentionMark();
            unregisterGlassProvider(this._glass);
            this._finishAlignmentSlide();
            this._cancelPhoneAlertTimeout();
            const phone = feature._extension._features.get('phone');
            if (phone?._panel?.button === this.phone)
                phone.close(false);
            this._stopPull();
            longPress.disconnectObject(this);
            if (this._overlapId)
                global.compositor.get_laters().remove(this._overlapId);
            this._overlapId = 0;
            this._cancelHide();
            this.disconnectObject(this);
            St.Settings.get().disconnectObject(this);
            global.display.disconnectObject(this);
            global.workspace_manager.disconnectObject(this);
            Main.overview.disconnectObject(this);
            global.stage.disconnectObject(this);
            for (const window of this._windows)
                window.disconnectObject(this);
            this._windows.clear();
            this._edge?.destroy();
            this._edge = null;
            this._strut?.destroy();
            this._strut = null;
            this._restingStrut?.destroy();
            this._restingStrut = null;
        });
        this._glass = registerGlassProvider(update => update(this._background, () => ({
            anchor: this, sources: [{actor: this._surface, edge: false, notches: () => this._glassFillets()}],
            solid: this._screenFilled(global.display.list_all_windows()),
            onAttach: effect => this._trackGlassWindows(effect),
            onDetach: () => this._untrackGlassWindows(),
        })));
        this.syncDeskPill();
        // Labels are measured in the feature's idle, once this bar has its style.
        feature._queueDeskPills();
    }

    // Shell reads these bounds to find the monitor and strut even while the bar is hidden.
    get_transformed_position() {
        if (!this.has_allocation()) {
            const {x, y} = this._restingRect;
            return [x, y];
        }
        return super.get_transformed_position();
    }

    get_transformed_size() {
        if (!this.has_allocation()) {
            const {width, height} = this._restingRect;
            return [width, height];
        }
        return super.get_transformed_size();
    }

    // The desk pill can yield key focus to the bar. Skip St's subtree restyle.
    vfunc_key_focus_in() {}

    // The fillets copy the surface's own fill, which glass hides, so the glass draws them too.
    _glassFillets() {
        const overlap = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const notches = [...this._tileFillets?.values() ?? []].filter(actor => actor.visible).map(actor =>
            filletNotch({corner: actor._corner, x: actor.x, y: actor.y}, this._edgeName, this._tileFilletRadius, overlap));
        // While desks slide, the pieces are copies that move with them.
        const {x, y, width} = this._restingRect;
        const sliding = this.feature._extension._features.get('window-tiling')?.slidingCorners(this._surface) ?? [];
        for (const [index, piece] of sliding.entries()) {
            const notch = slidingNotch({...piece, x: piece.x - x, y: piece.y - y}, width, overlap, `slide-${index}`);
            if (notch)
                notches.push(notch);
        }
        return notches;
    }

    syncTileFillets(rects, radius) {
        const fillets = this._tileFillets ??= new Map();
        for (const [key, actor] of fillets) {
            if (radius !== this._tileFilletRadius || !rects.has(key)) {
                fillets.delete(key);
                actor.destroy();
            }
        }
        this._tileFilletRadius = radius;
        for (const [key, {corner, x, y}] of rects) {
            let actor = fillets.get(key);
            if (!actor) {
                actor = new St.DrawingArea({name: `andromeda-taskbar-fillet-${corner}`,
                    reactive: false, width: radius, height: radius});
                actor._corner = corner;
                Shell.util_set_hidden_from_pick(actor, true);
                const surface = this._surface;
                const surfaceColor = () => surface.get_theme_node().get_background_color();
                // On glass the surface's own color is transparent. The last solid one stays for the fade.
                let color = surfaceColor();
                let solid = color.alpha > 0;
                actor.opacity = solid ? 255 : 0;
                actor.connect('repaint', () => {
                    const cr = actor.get_context();
                    const {red, green, blue, alpha} = color;
                    cr.setSourceRGBA(red / 255, green / 255, blue / 255, alpha / 255);
                    cr.paint();
                    cr.setOperator(Cairo.Operator.CLEAR);
                    cr.arc(corner.endsWith('right') ? 0 : radius,
                        corner.startsWith('bottom') ? 0 : radius, radius, 0, 2 * Math.PI);
                    cr.fill();
                    cr.$dispose();
                });
                surface.connectObject('style-changed', () => {
                    const next = surfaceColor();
                    const wasSolid = solid;
                    solid = next.alpha > 0;
                    if (solid) {
                        color = next;
                        actor.queue_repaint();
                    }
                    if (solid === wasSolid)
                        return;
                    // St fades the bar's own color over the glass, so the corner follows the same curve.
                    // actor.ease() would stop direct scanout on every monitor.
                    const from = actor.opacity;
                    const duration = St.Settings.get().enable_animations ? surface.get_theme_node().get_transition_duration() : 0;
                    actor.remove_transition('glass-fade');
                    actor.opacity = duration ? from : solid ? 255 : 0;
                    if (!duration)
                        return;
                    const transition = new Clutter.PropertyTransition({property_name: 'opacity', duration,
                        progress_mode: Clutter.AnimationMode.EASE_IN_OUT_QUAD, remove_on_complete: true});
                    transition.set_from(from);
                    transition.set_to(solid ? 255 : 0);
                    actor.add_transition('glass-fade', transition);
                }, actor);
                fillets.set(key, actor);
                // The background also moves during the edge pull. Keep the
                // fillets out of the tracked chrome's input and strut bounds.
                this._background.add_child(actor);
            }
            actor.set_position(x - this._restingRect.x, y - this._restingRect.y);
        }
    }

    _syncContentStyle() {
        const edge = this.get_text_direction() === Clutter.TextDirection.RTL ? 'right' : 'left';
        this._content.set_style(`margin-${edge}: ${TASKBAR_START_INSET}px;`);
    }

    _syncContentClip() {
        const content = this._content;
        const box = content.allocation;
        if (!box.is_initialized())
            return;
        // Align the clip with the monitor at rest, correcting for the content's pixel shift.
        // The clip travels with the bar during stashes and slides.
        const {x, y, width, height} = this._monitor;
        content.set_clip(x - this._restingRect.x - box.x1 - content.translation_x,
            y - this._restingRect.y - box.y1 - content.translation_y, width, height);
    }

    vfunc_allocate(box) {
        super.vfunc_allocate(box);
        if (this._alignmentFrom)
            this._startAlignmentSlide();
        else if (Number.isFinite(this._deskPin))
            this._holdDeskPin();
        this._queueOverflow();
    }

    vfunc_pick(context) {
        const allocation = this.allocation;
        const box = new Clutter.ActorBox({x1: 0, y1: 0,
            x2: allocation.get_width(), y2: allocation.get_height()});
        if (this.should_pick(context))
            this.pick_box(context, box);
        // Clutter's default vfunc visits children only when it is not overridden.
        for (let child = this.get_first_child(); child; child = child.get_next_sibling())
            child.pick(context);
        this._pickEdgeTargets(context);
    }

    _pickEdgeTargets(context) {
        if (!this.row?.mapped || !this.has_allocation())
            return;

        // The row is culled outside its paint volume. Log the extra pick boxes
        // here so they use the bar's transform and can reach both edges.
        const axis = this._side ? 'y' : 'x';
        const origin = new Graphene.Point3D();
        const corner = new Graphene.Point3D();
        const targets = [];
        // The desk slot while its pill is not showing: open, with nothing to press in it.
        const gaps = [];
        const span = actor => {
            const box = actor.allocation;
            corner.init(box.get_width(), box.get_height(), 0);
            return [actor.apply_relative_transform_to_point(this, origin)[axis],
                actor.apply_relative_transform_to_point(this, corner)[axis]];
        };
        const slots = this.row.get_children();
        if (this._side)
            slots.unshift(this.launcher);
        for (const slot of slots) {
            const target = slot === this.launcher ? slot : slot.child;
            if (slot !== this.launcher && slot !== this.phoneSlot && slot !== this.deskSlot &&
                slot !== this._overflowSlot &&
                (!(target instanceof TaskbarAppButton) || target._slot !== slot))
                continue;
            if (target === this.deskPill && !target.present) {
                if (slot.mapped && slot.has_allocation()) {
                    const [start, end] = span(slot);
                    if (end - start >= 1)
                        gaps.push({start, end});
                }
                continue;
            }
            if (!target.mapped || target._dragging || target._removing || target._titleHiding ||
                !target.should_pick(context) || !target.has_allocation() || !slot.has_allocation())
                continue;

            const [start, end] = span(target);
            if (end - start < 1)
                continue;
            const [slotStart, slotEnd] = slot !== target ? span(slot) : [start, end];
            targets.push({target, start, end, slotStart, slotEnd});
        }
        const thickness = this._sizes.thickness * St.ThemeContext.get_for_stage(global.stage).scale_factor;
        if (this._side && this._centered && targets[0]?.target === this.launcher) {
            // Leave the empty rail between the launcher and the group pickable as background.
            this._pickTargetZones(context, [targets.shift()], axis, thickness, 0);
            if (!targets.length) {
                for (const {start, end} of gaps)
                    this.launcher.pick_box(context, new Clutter.ActorBox({x1: 0, y1: start, x2: thickness, y2: end}));
            }
        }
        const rtl = !this._side && this.row.get_text_direction() === Clutter.TextDirection.RTL;
        const leadEdge = this._centered ? null : rtl ? this.allocation.get_width() : 0;
        if (targets.length)
            this._pickTargetZones(context, targets, axis, thickness, leadEdge, gaps);
    }

    _pickTargetZones(context, targets, axis, thickness, leadEdge, gaps = []) {
        const zones = edgeHitZones(targets, thickness, leadEdge, gaps);
        const box = new Clutter.ActorBox({x1: 0, y1: 0, x2: thickness, y2: thickness});
        const startField = `${axis}1`, endField = `${axis}2`;
        for (let i = 0; i < zones.length; i++) {
            box[startField] = zones[i].start;
            box[endField] = zones[i].end;
            targets[i].target.pick_box(context, box);
        }
    }

    _rowStart(rtl) {
        const axis = this._side ? 'y1' : 'x1';
        return this.allocation[axis] + this[this._rowTranslation] +
            this._content.allocation[axis] + this._content[this._rowTranslation] +
            this.row.allocation[rtl ? 'x2' : axis] + this.row[this._rowTranslation];
    }

    _alignmentOrigin() {
        if (this._hidden || !this.mapped || this._monitor.inFullscreen)
            return null;
        const row = this.row.allocation;
        const length = this._side ? row.get_height() : row.get_width();
        const rtl = !this._side && this.row.get_text_direction() === Clutter.TextDirection.RTL;
        const start = this._rowStart(rtl);
        return length > 0 && Number.isFinite(start) ? {start, length, rtl} : null;
    }

    _setAlignmentOffset(offset) {
        const resting = this.row[this._rowTranslation] - (this._alignmentOffset ?? 0);
        this._alignmentOffset = Math.round(offset);
        this.row[this._rowTranslation] = resting + this._alignmentOffset;
    }

    _restingButtonPosition(button) {
        const position = button.get_transformed_position();
        const offset = this._slideOffset();
        if (offset && this.row.contains(button))
            position[this._side ? 1 : 0] -= offset;
        return position;
    }

    // The part of the row's offset that is still sliding away. A held desk pin is
    // where the row rests for now, so labels and icon geometry follow it.
    _slideOffset() {
        return Number.isFinite(this._deskPin) ? 0 : this._alignmentOffset ?? 0;
    }

    // Spec 108 "pin on switch": with window titles a centered row's width changes with the
    // desk, which would move the pill under a still pointer. Hold the slot's center (the
    // one point the slide itself never moves) from the switch until the pill collapses.
    _deskPinCoordinate() {
        const slot = this.deskSlot.allocation;
        return this.row.allocation.x1 + (slot.x1 + slot.x2) / 2;
    }

    pinDeskPill() {
        if (this._side || !this._centered || this._destroying || this._alignmentFrom ||
            this._deskPin !== null || !this.deskPill.engaged)
            return;
        // A release that is still sliding back stops where it is.
        stopMotionTimeline(this._alignmentTimeline, this);
        this._alignmentTimeline = null;
        const coordinate = this._deskPinCoordinate();
        if (Number.isFinite(coordinate))
            this._deskPin = coordinate + (this._alignmentOffset ?? 0);
    }

    // The pin gives way where it would push the row's ends out of the work area.
    _holdDeskPin() {
        const coordinate = this._deskPinCoordinate();
        if (!Number.isFinite(coordinate) || !Main.layoutManager.monitors[this.monitorIndex])
            return;
        const area = Main.layoutManager.getWorkAreaForMonitor(this.monitorIndex);
        const start = this._rowStart(false) - (this._alignmentOffset ?? 0);
        this._setAlignmentOffset(deskPinOffset(this._deskPin - coordinate, start, this.row.allocation.get_width(),
            area.x, area.width));
    }

    _releaseDeskPin(animate) {
        if (this._deskPin === null)
            return;
        this._deskPin = null;
        if (!this._alignmentOffset || this._alignmentTimeline || this._destroying)
            return;
        const settings = St.Settings.get();
        if (animate && this.mapped && !this._hidden && settings.enable_animations &&
            settings.reducedMotion !== St.ReducedMotion.REDUCE) {
            this._slideAlignmentOffset();
        } else {
            this._setAlignmentOffset(0);
            this.feature.queueIconGeometry();
        }
    }

    _startAlignmentSlide() {
        const {start, rtl} = this._alignmentFrom;
        // Layout can change the row length or round the lead differently.
        // Match the old leading edge on the first paint either way.
        const offset = this._alignmentOffset;
        this._setAlignmentOffset(start - this._rowStart(rtl) + offset);
        if (this._alignmentTimeline)
            return;
        if (!this._alignmentOffset) {
            this._finishAlignmentSlide();
            return;
        }
        this._slideAlignmentOffset();
    }

    _slideAlignmentOffset() {
        let from;
        this._alignmentTimeline = motionTimeline(this, {
            duration: ALIGNMENT_DURATION, curve: EMPHASIZED_DECELERATE,
            update: progress => {
                if (progress === 0)
                    return;
                from ??= this._alignmentOffset;
                this._alignmentFrom = null;
                this._setAlignmentOffset(from * (1 - progress));
            },
            complete: () => {
                this._alignmentTimeline = null;
                this.feature.queueIconGeometry();
                this.feature._resumeTooltip(this);
            },
        }, this);
        this._alignmentTimeline.start();
    }

    _finishAlignmentSlide() {
        this._releaseRowFit();
        if (!this._alignmentFrom && !this._alignmentTimeline)
            return;
        stopMotionTimeline(this._alignmentTimeline, this);
        this._alignmentTimeline = null;
        this._alignmentFrom = null;
        if (!this._destroying) {
            this._setAlignmentOffset(0);
            this.feature.queueIconGeometry();
            this.feature._resumeTooltip(this);
        }
    }

    _releaseRowFit() {
        if (!this._rowFitPaintId)
            return;
        global.stage.disconnect(this._rowFitPaintId);
        this._rowFitPaintId = 0;
        this._queueOverflow(this._showTitles);
    }

    _queueOverflow(titlesChanged = false) {
        this._titleLayoutDirty ||= titlesChanged;
        if (this._destroying || this._overflowLater || this._rowFitPaintId)
            return;
        // A rebuilt bar can sync against the previous edge's strut. Recheck
        // after allocation, without sizing children inside the layout pass.
        this._overflowLater = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._overflowLater = 0;
            this._flushOverflow();
            return GLib.SOURCE_REMOVE;
        });
    }

    _flushOverflow() {
        if (this._overflowLater) {
            global.compositor.get_laters().remove(this._overflowLater);
            this._overflowLater = 0;
        }
        if (!Main.layoutManager.monitors[this.monitorIndex] || this._rowFitPaintId)
            return;
        if (this._showTitles ? this.feature._dragging || this.feature._overviewDragging || this._dropSource
            : [...this._allButtons(), ...this._removingButtons.values()].some(appDragActive)) {
            if (this._dropSlot)
                this._syncDropBudget();
            return;
        }
        if (this._showTitles && (this._titleLayoutDirty || this._titleBudget() !== this._titlesBudget)) {
            const previousMode = this._titleMode;
            const offsets = this._titleOffsets ?? this._rowOffsets(true);
            const removing = this._titleRemoving;
            this._titleOffsets = null;
            this._titleRemoving = false;
            this._titleLayoutDirty = false;
            const animate = this._canAnimateApps();
            const motion = this._syncOverflow(removing, true, animate);
            this._animateRowOffsets(offsets, removing, animate && (motion === 'fade' || this._titleMode === previousMode));
            return;
        }
        const capacity = this._rowCapacity(this._dividerWidth(this._dropReserve));
        if (capacity !== this._overflowCapacity)
            this._syncOverflow();
    }

    // Everything queued on this bar that can still move an icon.
    flushLayout() {
        if (this._appsLater) {
            GLib.source_remove(this._appsLater);
            this._appsLater = 0;
            this._finishAppAnimations();
        }
        if (this._overflowLater)
            this._flushOverflow();
    }

    // Stock hides trackFullscreen chrome over a fullscreen window but still reads its struts
    // from the transformed box, which turns NaN once anything relayouts the hidden bar: the
    // work area then grew by the bar and maximized windows resized behind the fullscreen one.
    // An always-show bar keeps an invisible placeholder strut at its resting rect for its whole
    // life, already allocated when a window goes fullscreen, instead of adding one from
    // in-fullscreen-changed (which still lost the strut intermittently in full probe runs).
    _addRestingStrut() {
        if (!this._alwaysShow || this._restingStrut)
            return;
        this._restingStrut = new StrutPlaceholder({...this._restingRect, reactive: false, opacity: 0});
        Main.layoutManager.addChrome(this._restingStrut, {affectsStruts: true});
    }

    pullTo(distance) {
        if (this._destroying)
            return;
        const settings = St.Settings.get();
        if (!settings.enable_animations || settings.reducedMotion === St.ReducedMotion.REDUCE)
            return;
        const max = this._sizes.thickness * St.ThemeContext.get_for_stage(global.stage).scale_factor;
        if (this._pullTimeline) {
            const current = this._background[this._stashTranslation] * (this._edgeName === 'left' ? -1 : 1);
            this._stopPull();
            // Invert the resistance curve so a new pull starts where it is now.
            this._pullOffset = max * current / (max - current);
        }
        const pull = distance + this._pullOffset;
        const translation = max * pull / (pull + max) * (this._edgeName === 'left' ? -1 : 1);
        this._setPullTranslation(translation);
    }

    _setPullTranslation(translation) {
        this._background[this._stashTranslation] = translation;
        this.row[this._stashTranslation] = translation;
        // A side launcher sits outside the row (Rev 9), so it follows the pull itself.
        if (this._side)
            this.launcher[this._stashTranslation] = translation;
    }

    releasePull() {
        if (this._destroying)
            return;
        this._stopPull();
        this._pullOffset = 0;
        const from = this._background[this._stashTranslation];
        const settings = St.Settings.get();
        if (!from || !settings.enable_animations || settings.reducedMotion === St.ReducedMotion.REDUCE) {
            this._finishPull();
            return;
        }
        const timeline = new Clutter.Timeline({actor: this, duration: adjustAnimationTime(motionTime(400))});
        this._pullTimeline = timeline;
        timeline.connectObject('new-frame', (_timeline, elapsed) => {
            const translation = from * (1 - spring(scaleStiffness(380), 0.9, elapsed / 1000)[0]);
            this._setPullTranslation(translation);
        }, 'completed', () => this._finishPull(), this);
        timeline.start();
    }

    _stopPull() {
        if (!this._pullTimeline)
            return;
        this._pullTimeline.disconnectObject(this);
        this._pullTimeline.stop();
        this._pullTimeline.set_actor(null);
        this._pullTimeline = null;
    }

    _finishPull() {
        this._stopPull();
        this._pullOffset = 0;
        this._setPullTranslation(0);
    }

    _appAt(actor) {
        return [...this._allButtons()].some(button => !button._inOverflow && actor && button.contains(actor));
    }

    _phoneAt(actor) {
        return Boolean(actor && this.phone?.contains(actor));
    }

    // The phone pill's own menu (right-click, long press, Menu key).
    _phonePopupMenu() {
        const phone = this.feature._extension._features.get('phone');
        if (!this.feature.interactive || !phone?._enabled)
            return;
        this._finishAlignmentSlide();
        this.feature.hideTooltip();
        this.feature.closeMenus();
        phone.close(false);
        if (!this._phoneMenu) {
            this._phoneMenu = new PopupMenu.PopupMenu(this.phone, 0.5, this._menuSide);
            for (const name of ['andromeda-desktop-menu', 'andromeda-taskbar-menu'])
                this._phoneMenu.actor.add_style_class_name(name);
            this._phoneMenu.actor.set_style(`-boxpointer-gap: ${this._sizes.popupGap}px;`);
            Main.uiGroup.add_child(this._phoneMenu.actor);
            this._phoneMenu.actor.hide();
            this.menuManager.addMenu(this._phoneMenu);
            const settings = new PopupMenu.PopupMenuItem('Phone Link settings');
            setMenuItemIcon(settings, appMenuIcon('settings'));
            settings.connect('activate', () => this.feature._extension._features.get('phone')?.openPreferences());
            const off = new PopupMenu.PopupMenuItem('Turn off Phone Link');
            setMenuItemIcon(off, appMenuIcon('mobile-off'));
            off.connect('activate', () => this.feature.turnOffPhoneLink());
            for (const item of [settings, off])
                this._phoneMenu.addMenuItem(item);
            new GroupedMenu(this._phoneMenu).setGroups([[settings, off]]);
            this._phoneMenu.connectObject('open-state-changed', (_menu, open) => {
                if (open)
                    this._stopPhoneAlert();
                this.feature.menuOpenChanged(open);
            }, this);
        }
        this._phoneMenu.actor[wantsLightClass()
            ? 'add_style_class_name' : 'remove_style_class_name']('andromeda-taskbar-light');
        this._phoneMenu.open();
    }

    _addMenuSwitch(label, icon, key, value) {
        const item = new PopupMenu.PopupSwitchMenuItem(label, value);
        setMenuItemIcon(item, appMenuIcon(icon));
        const toggle = item._switch;
        toggle.add_style_class_name('andromeda-app-menu-switch');
        // Stock binds the handle height to the track. Let CSS give the Material
        // thumb its own size, retaining stock's horizontal alignment and gestures.
        for (const constraint of toggle._handle.get_constraints()) {
            if (constraint instanceof Clutter.BindConstraint && constraint.coordinate === Clutter.BindCoordinate.HEIGHT)
                toggle._handle.remove_constraint(constraint);
        }
        toggle._handle.add_constraint_with_name('align-y', new Clutter.AlignConstraint({
            source: toggle, align_axis: Clutter.AlignAxis.Y_AXIS, factor: 0.5,
        }));
        item.connectObject('toggled', (_item, state) => this.feature._settings.set_boolean(key, state), this);
        this._menu.addMenuItem(item);
        return item;
    }

    popupMenu(x) {
        if (!this.feature.interactive)
            return;
        this.feature.hideTooltip();
        this.feature.closeMenus();
        if (!this._menu) {
            this._menu = new PopupMenu.PopupMenu(this._menuAnchor, 0.5, this._menuSide);
            for (const name of ['andromeda-desktop-menu', 'andromeda-taskbar-menu', 'andromeda-taskbar-bar-menu'])
                this._menu.actor.add_style_class_name(name);
            this._menu.actor.set_style(`-boxpointer-gap: ${this._sizes.popupGap}px;`);
            Main.uiGroup.add_child(this._menu.actor);
            this._menu.actor.hide();
            this.menuManager.addMenu(this._menu);
            this._alwaysShowItem = this._addMenuSwitch('Always show Taskbar', 'visibility',
                'taskbar-always-show', this._alwaysShow);
            this._windowTitlesItem = this._side ? null : this._addMenuSwitch('Show window titles', 'window-titles',
                'taskbar-window-titles', this._showTitles);
            this._centeredItem = this._addMenuSwitch('Center taskbar items', 'center-items',
                'taskbar-centered', this._centered);
            this._deskAlwaysShowItem = this._addMenuSwitch('Always show virtual desks', 'desks',
                'taskbar-desk-pill-always-show', false);
            this._deskShowNameItem = this._side ? null : this._addMenuSwitch('Show virtual desk name', 'window-titles',
                'taskbar-desk-pill-show-name', false);
            const positions = [];
            for (const [edge, label] of [['left', 'Left'], ['bottom', 'Bottom'], ['right', 'Right']]) {
                const item = new PopupMenu.PopupMenuItem(label);
                setMenuItemIcon(item, appMenuIcon(`${edge}-panel-open`));
                item.setOrnament(PopupMenu.Ornament.HIDDEN);
                const check = new St.Icon({gicon: appMenuIcon('check'), icon_size: 20,
                    style_class: 'andromeda-app-menu-check', visible: edge === this._edgeName,
                    x_expand: true, x_align: Clutter.ActorAlign.END, y_align: Clutter.ActorAlign.CENTER});
                item.add_child(check);
                if (edge === this._edgeName)
                    item.add_accessible_state(Atk.StateType.CHECKED);
                item.connect('activate', () => this.feature._settings.set_string('taskbar-position', edge));
                this._menu.addMenuItem(item);
                positions.push(item);
            }
            new GroupedMenu(this._menu).setGroups([
                [this._alwaysShowItem, this._windowTitlesItem, this._centeredItem].filter(Boolean),
                [this._deskAlwaysShowItem, this._deskShowNameItem].filter(Boolean), positions]);
            this._menu.connectObject('open-state-changed', (_menu, open) => this.feature.menuOpenChanged(open), this);
        }
        const showDeskSwitches = this.feature.canShowDeskPill(this.monitorIndex);
        for (const [item, key] of [[this._deskAlwaysShowItem, 'taskbar-desk-pill-always-show'],
            [this._deskShowNameItem, 'taskbar-desk-pill-show-name']]) {
            if (item) {
                item.visible = showDeskSwitches;
                item.setToggleState(this.feature._settings.get_boolean(key));
            }
        }
        // BoxPointer reads transformed extents before reading the anchor's
        // allocation. Move the allocated anchor without invalidating its box.
        const [barX, barY] = this._background.get_transformed_position();
        this._menuAnchor.translation_x = this._side
            ? (this._edgeName === 'left' ? this.width : 0)
            : Math.clamp(x - barX, 0, this.width - 1);
        this._menuAnchor.translation_y = this._side ? Math.clamp(x - barY, 0, this.height - 1) : 0;
        this._menu.open();
    }

    get menuOpen() {
        return this._menu?.isOpen || this._phoneMenu?.isOpen || this._overflowMenu?.isOpen || this.deskPill?.menuOpen ||
            [...this._allButtons()].some(button => button._menu?.isOpen);
    }

    _destroyPopupMenus() {
        this._deskAlwaysShowItem?.disconnectObject(this);
        this._deskShowNameItem?.disconnectObject(this);
        for (const name of ['_menu', '_phoneMenu']) {
            const menu = this[name];
            this[name] = null;
            if (!menu)
                continue;
            menu.disconnectObject(this);
            menu.close({animate: false});
            this.menuManager.removeMenu(menu);
            destroyMenuAfterPaint(menu);
        }
    }

    syncPhone() {
        if (this._destroying)
            return;
        const feature = this.feature._extension._features.get('phone');
        const visible = Boolean(feature?._enabled && isUserSession(Main.sessionMode));
        const changed = this.phoneSlot.visible !== visible;
        if (visible) {
            const view = feature.view;
            this.phone.phoneName = view.name;
            const previousGlyph = this._phoneIcon;
            const glyphChanged = previousGlyph !== view.glyph;
            const pairingArrival = !glyphChanged && view.glyph === 'add-to-home-screen' &&
                view.state === 'pairing' && this._phoneViewState !== 'pairing';
            this._phoneViewState = view.state;
            const checked = feature.panelOpen && feature._panel.button === this.phone;
            const checkedChanged = this.phone.checked !== checked;
            this.phone.checked = checked;

            // Resolve both changes together so a checked change cannot interrupt a glyph transition.
            if (changed || !previousGlyph) {
                this._setPhoneGlyph(view.glyph);
            } else if (glyphChanged || pairingArrival) {
                let key;
                if (view.glyph === 'add-to-home-screen')
                    key = 'arrive';
                else if (view.glyph === 'phone')
                    key = previousGlyph === 'mobile-off' ? 'connect' : 'paired';
                else if (previousGlyph === 'phone' && view.glyph === 'mobile-off')
                    key = 'disconnect';
                if (key) {
                    this.playPhoneMotion(key, view.glyph);
                } else {
                    if (this.phone.mapped)
                        this._phoneMotion.stop();
                    this._setPhoneGlyph(view.glyph);
                }
            } else if (checkedChanged) {
                this.playPhoneMotion(checked ? 'open' : 'close');
            }
        }
        this.phoneSlot.visible = visible;
        if (changed && this._overflow)
            this._syncOverflow();
    }

    syncDeskPill(measure = false) {
        if (this._destroying || !Main.layoutManager.monitors[this.monitorIndex])
            return;
        this.deskPill.sync(this.feature.deskPillState(this.monitorIndex, this._side),
            {measure, animate: this._canAnimateDeskPill()});
    }

    // The slot reserves its expanded length whenever it is visible.
    _deskPillChanged() {
        if (this._destroying)
            return;
        if (this._appsBuilt)
            this._syncOverflow();
        this.feature.queueIconGeometry();
    }

    _itemHovered() {
        return this.launcher.hover || this.phone.hover || this._overflow.hover ||
            [...this._allButtons()].some(button => button.hover);
    }

    _setPhoneGlyph(glyph) {
        if (this._phoneIcon === glyph)
            return;
        this._phoneIcon = glyph;
        this._phoneGlyph.gicon = new Gio.FileIcon({file: Gio.File.new_for_path(
            `${this.feature._extension.path}/icons/${glyph}-symbolic.svg`)});
    }

    playPhoneMotion(key, glyph) {
        const id = PHONE_MOTION_IDS[key];
        const motion = PILL_ICON_MOTIONS[id]?.[key];
        if (!motion || this._destroying || !this._phoneIcon || !isUserSession(Main.sessionMode) ||
            (key === 'note' && this._phoneIcon !== 'phone'))
            return false;
        const from = this._phoneIcon;
        glyph ??= motion.to ?? from;
        this._setPhoneGlyph(glyph);
        return this.mapped && this._phoneMotion.play(id, key, from, glyph);
    }

    buzzPhone() {
        if (!this.playPhoneMotion('note'))
            return false;
        const settings = St.Settings.get();
        if (taskbarPhoneGlowAllowed({
            mapped: this.phone.mapped,
            barShown: this.visible && this.mapped && !this._hidden,
            menuOpen: this._phoneMenu?.isOpen === true,
            animations: settings.enable_animations,
            reducedMotion: settings.reducedMotion === St.ReducedMotion.REDUCE,
            highContrast: settings.high_contrast,
        })) {
            startNotificationGlow(this._phoneGlow);
            this._startPhoneAlert();
        }
        return true;
    }

    _startPhoneAlert() {
        const fill = this._phoneAlertFill;
        fill.remove_all_transitions();
        this._cancelPhoneAlertTimeout();
        fill.show();
        this.phone.add_style_class_name('andromeda-taskbar-phone-alert');
        // Start the fade on the same schedule even when the fill is already fully opaque.
        this._phoneAlertTimeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, Math.round(adjustAnimationTime(1200)), () => {
            this._phoneAlertTimeout = 0;
            let fade;
            const clearGlyph = () => {
                fade?.disconnectObject(this);
                fade = null;
                if (!this._destroying)
                    this.phone.remove_style_class_name('andromeda-taskbar-phone-alert');
            };
            fill.ease({opacity: 0, duration: PHONE_ALERT_OUT, mode: Clutter.AnimationMode.EASE_IN_OUT_QUAD,
                onStopped: clearGlyph, onComplete: () => fill.hide()});
            fade = fill.get_transition('opacity');
            fade?.connectObject('new-frame', timeline => {
                if (timeline.get_progress() >= 0.5)
                    clearGlyph();
            }, this);
            return GLib.SOURCE_REMOVE;
        });
        if (fill.opacity !== 255)
            fill.ease({opacity: 255, duration: 150, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
    }

    _cancelPhoneAlertTimeout() {
        if (this._phoneAlertTimeout)
            GLib.source_remove(this._phoneAlertTimeout);
        this._phoneAlertTimeout = 0;
    }

    _stopPhoneAlert() {
        this._cancelPhoneAlertTimeout();
        this._phoneAlertFill.remove_all_transitions();
        this._phoneAlertFill.opacity = 0;
        this._phoneAlertFill.hide();
        this.phone.remove_style_class_name('andromeda-taskbar-phone-alert');
        stopNotificationGlow(this._phoneGlow);
    }

    _sideLauncherLead() {
        return TASKBAR_START_INSET * St.ThemeContext.get_for_stage(global.stage).scale_factor;
    }

    _rowLead(rowLength) {
        // Side rows contain the group after the fixed launcher. Bottom rows
        // include the launcher and measure from the text direction's start.
        // A rebuild seeds the slide from this geometry before adding chrome.
        if (this._side) {
            const launcherEnd = this._sideLauncherLead() + this._launcherSlotLength;
            return this._centered
                ? Math.max(launcherEnd, Math.round((this._restingRect.height - rowLength) / 2)) : launcherEnd;
        }
        if (this._centered)
            return (this._restingRect.width - rowLength) / 2;
        return TASKBAR_START_INSET * St.ThemeContext.get_for_stage(global.stage).scale_factor;
    }

    _rowBudget(dividerWidth) {
        if (!Main.layoutManager.monitors[this.monitorIndex])
            return 0;
        dividerWidth ??= this._dividerWidth(this._dropReserve);
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const lead = this._side || !this._centered ? TASKBAR_START_INSET : 0;
        const length = this._side ? this._restingRect.height
            : Math.min(this._monitor.width, Main.layoutManager.getWorkAreaForMonitor(this.monitorIndex).width);
        const fixedSlots = this._side ? this._launcherSlotLength + this._sizes.sideLauncherMargin * scale : this._sizes.rowStart * scale;
        const reserved = lead + (this.phoneSlot.visible ? this._sizes.phoneReserve : 0) +
            (this.deskSlot.visible ? this.deskPill.reservedLength : 0) + dividerWidth;
        return length - fixedSlots - reserved * scale;
    }

    _rowCapacity(dividerWidth) {
        if (!Main.layoutManager.monitors[this.monitorIndex])
            return 0;
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        return Math.max(1, Math.floor(this._rowBudget(dividerWidth) / (this._sizes.pitch * scale)));
    }

    _titleBudget() {
        return this._rowBudget(this._dividerWidth(0));
    }

    syncShieldStacking() {
        this._syncStacking(this);
        if (this._edge)
            this._syncStacking(this._edge);
        if (this._attentionJump)
            this._syncStacking(this._attentionJump.actor);
        if (this._attentionMark)
            this._syncStacking(this._attentionMark);
    }

    _syncStacking(actor) {
        if (this._side && isUserSession(Main.sessionMode)) {
            const {panelBox, screenShieldGroup: shield} = Main.layoutManager;
            const topBar = topBarActor(this.monitorIndex) ?? panelBox;
            // Keep the full-height rail above its panel and below the shield.
            const children = Main.uiGroup.get_children();
            const shieldIndex = children.indexOf(shield);
            if (shieldIndex < children.indexOf(topBar)) {
                this.feature._raisedShield = true;
                Main.uiGroup.set_child_above_sibling(shield, topBar);
            }
            Main.uiGroup.set_child_above_sibling(actor, topBar);
        } else {
            Main.uiGroup.set_child_below_sibling(actor, Main.layoutManager.screenShieldGroup);
        }
    }

    _dividerWidth(reserve) {
        const apps = this._orderedApps.filter(app => app !== this._dropApp);
        if (apps.some(app => !this._pinnedIds.has(app.get_id())))
            return this._sizes.dividerBWidth;
        return apps.length + reserve > 0 ? this._sizes.dividerAWidth : 0;
    }

    _syncDividers(apps, reserve, removing, animate = this._canAnimateApps()) {
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const width = this._dividerWidth(reserve);
        const hasRecent = this._orderedApps.some(app => app !== this._dropApp &&
            !this._pinnedIds.has(app.get_id()));
        const firstRecent = apps.find(app => !this._pinnedIds.has(app.get_id()));
        const firstButton = this.buttons.get(firstRecent?.get_id());
        const firstSlot = firstButton?._titleFadeAnchor ?? firstButton?._slot;
        const next = firstSlot ?? this._overflowSlot;
        if (next.get_parent() === this.row)
            this.row.set_child_below_sibling(this._dividerB, next);
        else
            this.row.set_child_above_sibling(this._dividerB, null);
        // A drop is a pinned slot, including when it precedes the first recent.
        if (this._dropSlot && this.row.get_children().indexOf(this._dropSlot) >
            this.row.get_children().indexOf(this._dividerB))
            this.row.set_child_below_sibling(this._dropSlot, this._dividerB);
        // Both slots share the app change's timing: their combined width moves
        // directly between equal-width slots instead of swelling during the crossfade.
        const duration = removing ? APP_REMOVE_DURATION : APP_ADD_DURATION;
        const curve = removing ? STANDARD_ACCELERATE : EMPHASIZED_DECELERATE;
        for (const [slot, fullWidth] of [[this._dividerA, this._sizes.dividerAWidth], [this._dividerB, this._sizes.dividerBWidth]]) {
            const target = width && slot === (hasRecent ? this._dividerB : this._dividerA) ? fullWidth * scale : 0;
            if (slot._targetWidth === target && animate)
                continue;
            slot._targetWidth = target;
            slot.remove_all_transitions();
            if (animate) {
                easeActor(slot, {[this._length]: target, opacity: target ? 255 : 0, duration,
                    onComplete: () => this.feature.queueIconGeometry()}, curve);
            } else {
                slot[this._length] = target;
                slot.opacity = target ? 255 : 0;
            }
        }
    }

    _syncOverflow(removing = false, updateTitles = false, animateTitles = false, rowFit = null) {
        if (!Main.layoutManager.monitors[this.monitorIndex])
            return;
        if (this._showTitles && !updateTitles) {
            if (!this._dropSource)
                this._queueOverflow(true);
            if (!this._dropSlot)
                return;
            this._syncDropBudget();
        }
        if (!this._side && this._centered) {
            const area = Main.layoutManager.getWorkAreaForMonitor(this.monitorIndex);
            const center = Math.round(area.x + area.width / 2 - this._monitor.x - this._monitor.width / 2);
            this.row.translation_x = center + (this._alignmentOffset ?? 0);
        }
        const reserve = this._dropReserve;
        const apps = this._orderedApps.filter(app => app !== this._dropApp);
        const capacity = rowFit?.capacity ?? (this._rowFitPaintId ? this._overflowCapacity : null) ??
            this._rowCapacity(this._dividerWidth(reserve));
        this._overflowCapacity = capacity;
        const motion = updateTitles ? this._syncTitleLayout(apps, this._titleBudget(), animateTitles, rowFit) : null;
        let shown = apps.length;
        while (this._titleMode !== 'labeled' && shown > 0 && shown + reserve + (shown < apps.length ? 1 : 0) > capacity)
            shown--;
        const overflow = shown < apps.length;
        const hidden = overflow ? apps.slice(shown) : [];
        const ids = new Set(hidden.map(app => app.get_id()));
        // The labeled gap already makes room for exiting slots frame by frame.
        if (this._dropBudget == null && (overflow || apps.length + this._removingButtons.size + reserve > capacity))
            for (const button of this._removingButtons.values())
                this._destroyButton(button);
        for (const [id, button] of this.buttons) {
            // The dragged app is excluded from the overflow calculation.
            // Keep its slot's visibility so cancel can tell what it replaces.
            if (this._dropSlot && button === this._dropButton)
                continue;
            const wasHidden = button._overflowed;
            button._overflowed = ids.has(id);
            const visible = !button._overflowed && !button._grouped;
            if (!visible) {
                button._menu?.close({animate: false});
                this.feature.hideTooltip(button);
            }
            if (updateTitles)
                this._setTitleSlotVisible(button, visible, button._overflowed || wasHidden ? null : motion);
            else
                button._slot.visible = visible;
            if (!visible) {
                if (button._slotAnimating)
                    this._animateButton(button, true, false);
            } else if (wasHidden && !button._dropCollapsed && !updateTitles) {
                this._animateButton(button, true, false);
            }
        }
        const changed = hidden.map(app => app.get_id()).join() !== this._hiddenApps.map(app => app.get_id()).join();
        this._hiddenApps = hidden;
        if (overflow && capacity > reserve) {
            if (!this._overflowSlot.get_parent()) {
                this._overflow._hasValidAllocation = false;
                this.row.add_child(this._overflowSlot);
            }
            this.row.set_child_above_sibling(this._overflowSlot, null);
        } else {
            this._overflowMenu?.close({animate: false});
            for (const button of this._overflowButtons.values())
                button._menu?.close({animate: false});
            // Closing the menu reverses the icon's morph. Finish it while the
            // button still has a stage, before removing its overflow slot.
            this._overflow.setActive(false, false);
            this._overflow._hasValidAllocation = false;
            if (this._overflowSlot.get_parent())
                this.row.remove_child(this._overflowSlot);
        }
        if (changed || hidden.slice(0, 4).some((app, i) =>
            app.is_window_backed() && this._overflow._minis[i]?.app !== app))
            this._overflow.setApps(hidden);
        if (this._overflowGrid)
            this._syncOverflowGrid();
        this._syncDividers(apps.slice(0, shown), reserve, removing);
        if (updateTitles && this._heldSqueeze) {
            for (const slot of this._heldSqueeze.keys()) {
                if (!slot.child._titleSlotAnimating && !slot.child._slotAnimating)
                    slot[this._length] = -1;
            }
            this._heldSqueeze = null;
        }
        if (this.feature._shortcutNumbersShown)
            this.syncShortcutNumbers();
        // Retry requests after the new title and overflow slots have been shown.
        this._syncAttention();
        this.feature.queueIconGeometry();
        return motion;
    }

    _syncTitleLayout(apps, budget, animate, titleFit) {
        const desk = global.workspace_manager.get_active_workspace();
        const buttons = apps.map(app => this.buttons.get(app.get_id()));
        const groups = new Map(buttons.map(button => [button, appWindows(button.app, desk).flatMap(window => {
            const sequence = window.get_stable_sequence();
            const target = this._windowButtons.get(sequence);
            target?._measureTitle();
            return target ? [{sequence, slot: target, length: target._restLength, minimum: target._minLength}] : [];
        })]));
        const layout = taskbarWindowLayout(buttons, new Map([[desk, groups]]), desk, budget, {
            mode: titleFit?.mode ?? (this._heldSqueeze ? null : this._titleMode),
            previousDesk: this._titlesDesk, pitch: this._dropPitch, keepMode: !!titleFit,
        });
        const deskChanged = this._titlesDesk !== desk || this._titleDeskChanged;
        let motion = null;
        if (animate && this._titleMode) {
            if (deskChanged)
                motion = 'fade';
            else if (this._titleMode !== layout.mode)
                motion = layout.mode;
        }
        this._titlesDesk = titleFit?.desk ?? desk;
        this._titlesBudget = budget;
        this._titleMode = layout.mode;
        this._titleDeskChanged = false;
        const shown = new Set();
        const first = new Set();
        for (const [button, group] of layout.groups) {
            const grouped = group[0] !== button;
            if (button._grouped !== grouped) {
                button._grouped = grouped;
                button.syncNotificationDot(false);
            }
            if (grouped) {
                first.add(group[0]);
                for (const target of group)
                    shown.add(target);
            }
        }
        for (const button of this._windowButtons.values()) {
            if (button._firstInGroup !== first.has(button)) {
                button._firstInGroup = first.has(button);
                button.syncNotificationDot(false);
            }
            const visible = shown.has(button);
            if (button._slot.visible && !button._titleHiding && !visible) {
                this.feature.hideTooltip(button);
                button._menu?.close({animate: false});
            }
            this._setTitleSlotVisible(button, visible, motion);
        }
        return motion;
    }

    _setTitleSlotVisible(button, visible, motion) {
        const slot = button._slot;
        const wasVisible = slot.visible && !button._titleHiding;
        if (visible === wasVisible)
            return;
        const resize = !!motion && motion !== 'fade';
        const width = resize && slot.visible ? Math.round(this._dropSlotLength(slot)) : 0;
        const opacity = slot.visible ? button.opacity : 0;
        if (button._titleSlotAnimating)
            this._finishTitleSlotMotion(button);
        if (button._slotAnimating)
            this._animateButton(button, true, false);
        button.reactive = visible && this.reactive;
        button.can_focus = button.reactive;
        if (!visible)
            button._finishBounce();
        if (!motion) {
            slot.visible = visible;
            return;
        }
        if (motion === 'fade' && !visible && !this._floatTitleSlot(button)) {
            slot.hide();
            return;
        }
        const adding = resize ? motion === 'labeled' : visible;
        const duration = adding ? APP_ADD_DURATION : APP_REMOVE_DURATION;
        const curve = adding ? EMPHASIZED_DECELERATE : STANDARD_ACCELERATE;
        button._titleHiding = !visible;
        button._titleSlotAnimating = true;
        button.offscreen_redirect = Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY;
        button.set_scale(1, 1);
        button.opacity = opacity;
        if (resize) {
            const updateClip = () => {
                const box = slot.allocation;
                if (!box.is_initialized())
                    return;
                const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
                // Leave vertical room for the hop and outer glow while clipping the changing width.
                const {offset, bounceOffset} = this._sizes.indicator;
                const glowMargin = button._window ? 0 : attentionGlowMargin(this._sizes === COMPACT);
                const top = Math.round((this._sizes.attentionHop + glowMargin) * scale);
                const bottom = Math.max(offset + bounceOffset, glowMargin) * scale;
                const height = Math.ceil(box.get_height() + bottom) + top;
                slot.set_clip(0, -top, Math.round(box.get_width()), height);
            };
            slot.connectObject('notify::allocation', updateClip, button);
            updateClip();
            slot.width = width;
        }
        slot.show();
        const finish = () => this._finishTitleSlotMotion(button);
        if (resize) {
            easeActor(button, {opacity: visible ? 255 : 0, duration}, curve);
            easeActor(slot, {width: visible ? button._restLength : 0, duration, onComplete: finish}, curve);
        } else {
            easeActor(button, {opacity: visible ? 255 : 0, duration, onComplete: finish}, curve);
        }
    }

    _finishTitleSlotMotion(button) {
        if (!button._titleSlotAnimating)
            return;
        const slot = button._slot;
        button._titleSlotAnimating = false;
        slot.remove_transition('width');
        button.remove_transition('opacity');
        slot.disconnectObject(button);
        slot.remove_clip();
        slot.visible = !button._titleHiding;
        slot.width = -1;
        if (button._titleFadeAnchor) {
            const anchor = button._titleFadeAnchor;
            button._titleFadeAnchor = null;
            this._content.remove_child(slot);
            if (button._shortcutNumberHiding)
                button.syncShortcutNumber();
            slot.hide();
            slot.height = -1;
            slot.fixed_position_set = false;
            button[this._rowTranslation] = 0;
            this.row.insert_child_below(slot, anchor);
            anchor.destroy();
        }
        button._titleHiding = false;
        button.opacity = button._dragging || button._dropCollapsed ? 0 : 255;
        this.feature.queueIconGeometry();
    }

    _floatTitleSlot(button) {
        // Keep the real button mapped during the fade. An invisible marker
        // holds its order while the row lays out the incoming desk immediately.
        const row = this.row.allocation;
        const slot = button._slot;
        const box = slot.allocation;
        const x = Math.round(row.x1 + this.row.translation_x + box.x1);
        const y = Math.round(row.y1 + this.row.translation_y + box.y1);
        const width = box.get_width(), height = box.get_height();
        if (!button.mapped || !button.opacity || ![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0)
            return false;
        const anchor = new Clutter.Actor();
        anchor.hide();
        anchor._titleFadeButton = button;
        this.row.insert_child_below(anchor, slot);
        button._titleFadeAnchor = anchor;
        button.remove_transition('translation-x');
        this.row.remove_child(slot);
        // Detaching the slot cancels its children's transitions.
        if (button._shortcutNumberHiding)
            button.syncShortcutNumber();
        slot.set_position(x, y);
        slot.set_size(width, height);
        this._content.add_child(slot);
        return true;
    }

    _openOverflow() {
        if (!Main.layoutManager.monitors[this.monitorIndex] || !this.feature.interactive || !this._hiddenApps.length)
            return;
        if (this._overflowMenu?.isOpen) {
            this._overflowMenu.close();
            return;
        }
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        if (!this._overflow.mapped || !this._overflow.has_allocation() ||
            !this._overflow._hasValidAllocation || !this._overflowSlot.has_allocation() ||
            !(this._overflowSlot[this._length] >= this._overflow._restLength) || this._overflowSlot.get_transition(this._length))
            return;
        this._finishAlignmentSlide();
        this.feature.hideTooltip();
        this.feature.closeMenus();
        if (!this._overflowMenu) {
            const {edgeInset, gap: cellGap} = this._sizes.overflow;
            this._overflowMenu = new PopupMenu.PopupMenu(this._overflow, 0.5, this._menuSide);
            // Paint snapped plates directly once the popup reaches full opacity.
            setOffscreenRedirect(this._overflowMenu.actor, Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY);
            for (const name of ['andromeda-desktop-menu', 'andromeda-taskbar-menu', 'andromeda-taskbar-overflow-menu'])
                this._overflowMenu.actor.add_style_class_name(name);
            this._overflowMenu.actor.set_style(`-boxpointer-gap: ${this._sizes.popupGap}px;`);
            if (this._side)
                this._overflowMenu.actor.add_style_class_name('andromeda-taskbar-side');
            if (this._sizes === COMPACT)
                this._overflowMenu.actor.add_style_class_name('andromeda-taskbar-compact');
            addGroupedMenuShadow(this._overflowMenu);
            // Stock clamps the popup flush to the work area's edge; keep 8 dp along the
            // bar's axis (OverflownAppsContainerView clamps inside the drag layer's insets).
            // The menu is ours, so its own instance method is overridden and goes with it.
            const reposition = this._overflowMenu._boxPointer._reposition;
            const side = this._side;
            // stock: ui/boxpointer.js BoxPointer
            this._overflowMenu._boxPointer._reposition = function (box, ...args) {
                const result = reposition.call(this, box, ...args);
                const area = this._workArea, parent = this.get_parent();
                if (!area || !parent)
                    return result;
                const gap = edgeInset * St.ThemeContext.get_for_stage(global.stage).scale_factor;
                const [startValid, left, top] = parent.transform_stage_point(area.x + gap, area.y + gap);
                const [endValid, right, bottom] = parent.transform_stage_point(
                    area.x + area.width - gap, area.y + area.height - gap);
                if (startValid && endValid) {
                    const [width, height] = box.get_size();
                    box.set_origin(side ? box.x1 : Math.max(left, Math.min(box.x1, right - width)),
                        side ? Math.max(top, Math.min(box.y1, bottom - height)) : box.y1);
                }
                return result;
            };
            Main.uiGroup.add_child(this._overflowMenu.actor);
            this._overflowMenu.actor.hide();
            this.menuManager.addMenu(this._overflowMenu);
            const item = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false});
            item.add_style_class_name('andromeda-taskbar-overflow-content');
            item.add_accessible_state(this._orientation);
            item._ornamentIcon.hide();
            this._overflowGrid = new St.Widget({layout_manager: new Clutter.GridLayout({
                column_spacing: this._side ? cellGap * scale : 0,
                row_spacing: this._side ? 0 : cellGap * scale,
            })});
            this._overflowGrid.add_accessible_state(this._orientation);
            item.add_child(this._overflowGrid);
            this._overflowMenu.addMenuItem(item);
            const queueIconPhase = () => this._queueOverflowIconPhase();
            this._overflowMenu.actor.connectObject('notify::allocation', queueIconPhase,
                'notify::mapped', queueIconPhase, 'transitions-completed', queueIconPhase, this);
            this._overflowMenu.connectObject('open-state-changed', (_menu, open) => {
                if (!open) {
                    for (const button of this._overflowButtons.values())
                        button._stopNotificationGlow();
                }
                this._overflow.setActive(open, !this._destroying);
                this.feature.menuOpenChanged(open);
            }, this);
        }
        this._overflowMenu.actor[wantsLightClass()
            ? 'add_style_class_name' : 'remove_style_class_name']('andromeda-taskbar-light');
        this._syncOverflowGrid();
        this._overflowMenu.open();
        this._syncAttention();
    }

    _syncOverflowGrid() {
        if (!Main.layoutManager.monitors[this.monitorIndex] ||
            [...this._overflowButtons.values()].some(appDragActive))
            return;
        for (const [id, button] of this._overflowButtons) {
            const app = this._hiddenApps.find(candidate => candidate.get_id() === id);
            if (!app || button.app !== app && app.is_window_backed()) {
                button._destroyMenu();
                button._finishBounce();
                button.get_parent().destroy();
                this._overflowButtons.delete(id);
            } else if (button.app !== app) {
                button.setApp(app);
            }
        }
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const area = Main.layoutManager.getWorkAreaForMonitor(this.monitorIndex);
        const sizes = this._sizes.overflow;
        const layout = overflowLayout(this._hiddenApps.length,
            Math.min(this._monitor[this._length], area[this._length]) / scale, this._side, sizes);
        // CSS width excludes the popup's padding.
        this._overflowMenu.box.set_style(`width: ${layout.width}px; min-width: ${layout.width}px; max-width: ${layout.width}px; padding: ${sizes.padding}px;`);
        this._hiddenApps.forEach((app, index) => {
            const {column, row} = layout.cells[index];
            let button = this._overflowButtons.get(app.get_id());
            let cell = button?.get_parent();
            if (!button) {
                button = new TaskbarAppButton(this, app, true);
                cell = new St.Bin({width: (this._side ? sizes.across : sizes.along) * scale,
                    height: (this._side ? sizes.along : sizes.across) * scale, child: button});
                cell.add_accessible_state(this._orientation);
                cell.connectObject('notify::allocation', () => this._queueOverflowIconPhase(), this);
                this._overflowButtons.set(app.get_id(), button);
                this._overflowGrid.layout_manager.attach(cell, column, row, 1, 1);
            } else if (cell._gridColumn !== column || cell._gridRow !== row) {
                this._overflowGrid.remove_child(cell);
                this._overflowGrid.layout_manager.attach(cell, column, row, 1, 1);
            }
            cell.show();
            cell._gridColumn = column;
            cell._gridRow = row;
            button.sync(this.feature.interactive);
        });
    }

    _queueOverflowIconPhase() {
        if (this._destroying || this._overflowIconPhaseIdle || !this._overflowMenu.isOpen)
            return;
        // Read the laid-out popup at rest, outside the allocation and transition signals.
        this._overflowIconPhaseIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._overflowIconPhaseIdle = 0;
            const {actor, isOpen} = this._overflowMenu;
            if (!isOpen || !actor.mapped || !actor.has_allocation() || actor.get_transition('scale-x'))
                return GLib.SOURCE_REMOVE;
            const monitor = Main.layoutManager.findMonitorForActor(actor);
            const scale = monitor ? global.display.get_monitor_scale(monitor.index) : 0;
            if (!Number.isFinite(scale) || scale <= 0)
                return GLib.SOURCE_REMOVE;
            for (const button of this._overflowButtons.values()) {
                const plate = button._iconPlate;
                if (!plate.mapped || !plate.has_allocation())
                    continue;
                const [x, y] = plate.get_transformed_position();
                const [width, height] = plate.get_transformed_size();
                plate.setPlateDeviceScale(scale);
                snapIconPlate(plate, scale, x + width / 2 - monitor.x, y + height / 2 - monitor.y);
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    // Auto-hide follows overlapping windows. Glass also needs to know when windows fill the screen.
    _trackWindows() {
        global.display.connectObject('window-created', (_display, window) => this._trackWindow(window),
            'window-entered-monitor', () => this._queueOverlap(),
            'window-left-monitor', () => this._queueOverlap(),
            'restacked', () => this._queueOverlap(), this);
        global.workspace_manager.connectObject('active-workspace-changed', () => this._queueOverlap(), this);
        Main.overview.connectObject('showing', () => this._queueOverlap(),
            'hidden', () => this._queueOverlap(), this);
        for (const window of global.display.list_all_windows())
            this._trackWindow(window);
    }

    _trackGlassWindows(effect) {
        this._glassEffect = effect;
        if (this._alwaysShow)
            this._trackWindows();
        else
            for (const window of this._windows)
                this._watchGlassWindow(window);
    }

    _watchGlassWindow(window) {
        window.connectObject('notify::maximized-horizontally', () => this._queueOverlap(),
            'notify::maximized-vertically', () => this._queueOverlap(), this._glassEffect);
    }

    _untrackGlassWindows() {
        for (const window of this._windows)
            window.disconnectObject(this._glassEffect);
        this._glassEffect = null;
        if (this._alwaysShow) {
            global.display.disconnectObject(this);
            global.workspace_manager.disconnectObject(this);
            Main.overview.disconnectObject(this);
            for (const window of this._windows)
                window.disconnectObject(this);
            this._windows.clear();
            if (this._overlapId)
                global.compositor.get_laters().remove(this._overlapId);
            this._overlapId = 0;
        }
    }

    // A maximized window, or tiled windows that fill the screen together, leave no desktop for the glass to show.
    _screenFilled(windows) {
        if (Main.overview.visible)
            return false;
        const workspace = global.workspace_manager.get_active_workspace();
        const shown = [...windows].filter(window => window.get_monitor() === this.monitorIndex && !window.minimized &&
            window.located_on_workspace(workspace) && window.showing_on_its_workspace());
        if (shown.some(window => window.is_maximized()))
            return true;
        const tiling = this.feature._extension._features.get('window-tiling');
        return tiling ? tilesFillArea(shown.map(window => tiling.getHeldTile(window)))
            : shown.some(window => shown.includes(window.get_tile_match()));
    }

    windowTileSettled() {
        if (this._glassEffect)
            this._queueOverlap();
    }

    _enableAutohide() {
        const monitor = this._monitor;
        this._edge = new St.Widget({name: 'andromeda-taskbar-edge', reactive: true, track_hover: true,
            visible: false, x: monitor.x, y: monitor.y + monitor.height - 1,
            width: monitor.width, height: 1});
        if (this._side) {
            this._edge.set({x: this._edgeName === 'left' ? monitor.x : monitor.x + monitor.width - 1,
                y: this._restingRect.y, width: 1, height: this._restingRect.height});
        }
        Main.layoutManager.addChrome(this._edge, {trackFullscreen: false});
        this._syncStacking(this._edge);
        this._edge.connectObject('notify::hover', () => {
            if (!this._edge.hover || this.feature._startupPending || this.feature.held || this.feature._endingSession)
                return;
            this._hideAfter = GLib.get_monotonic_time() + HIDE_DELAY * 1000;
            this._cancelHide();
            this._setShown(true);
        }, this);
        global.stage.connectObject('notify::key-focus', () => this.syncVisibility(), this);
        // Let the fullscreen slide measure a revealed bar before we stash it.
        global.display.connectObject('in-fullscreen-changed', () => this.syncVisibility(),
            GObject.ConnectFlags.AFTER, this);
        this.syncVisibility();
    }

    _trackWindow(window) {
        if (this._windows.has(window) || isHiddenPlayerWindow(window))
            return;
        this._windows.add(window);
        window.connectObject('position-changed', () => this._queueOverlap(),
            'size-changed', () => this._queueOverlap(),
            'workspace-changed', () => this._queueOverlap(),
            'notify::minimized', () => this._queueOverlap(),
            'notify::skip-taskbar', () => this._queueOverlap(),
            'unmanaged', () => this._untrackWindow(window), this);
        if (this._glassEffect)
            this._watchGlassWindow(window);
        this._queueOverlap();
    }

    _untrackWindow(window) {
        if (this._windows.delete(window)) {
            window.disconnectObject(this);
            if (this._glassEffect)
                window.disconnectObject(this._glassEffect);
            this._queueOverlap();
        }
    }

    _queueOverlap() {
        if (this._destroying || this._overlapId)
            return;
        this._overlapId = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._overlapId = 0;
            if (this._glassEffect)
                this._glassEffect.setSolid(this._screenFilled(this._windows));
            if (!this._alwaysShow)
                this.syncVisibility();
            return GLib.SOURCE_REMOVE;
        });
    }

    _overlapsWindow() {
        const monitor = this._monitor;
        const workspace = global.workspace_manager.get_active_workspace();
        const top = monitor.y + monitor.height - this._sizes.thickness * St.ThemeContext.get_for_stage(global.stage).scale_factor;
        return [...this._windows].some(window => {
            if (isHiddenPlayerWindow(window) || window.get_monitor() !== this.monitorIndex || window.skip_taskbar || window.minimized ||
                !window.located_on_workspace(workspace) || !window.showing_on_its_workspace() ||
                ![Meta.WindowType.NORMAL, Meta.WindowType.DIALOG, Meta.WindowType.MODAL_DIALOG]
                    .includes(window.get_window_type()))
                return false;
            const rect = window.get_frame_rect();
            if (this._side) {
                const bar = this._restingRect;
                return rect.x < bar.x + bar.width && rect.x + rect.width > bar.x &&
                    rect.y < bar.y + bar.height && rect.y + rect.height > bar.y;
            }
            return rect.x < monitor.x + monitor.width && rect.x + rect.width > monitor.x &&
                rect.y < monitor.y + monitor.height && rect.y + rect.height > top;
        });
    }

    _cancelHide() {
        if (this._hideId)
            GLib.source_remove(this._hideId);
        this._hideId = 0;
    }

    queueAttention(window) {
        this._attentionPending.set(window, false);
        this._syncAttention();
    }

    _attentionTarget(window, forMotion = false) {
        const app = this.feature._attentionApp(window);
        const button = this.buttons.get(app?.get_id());
        if (!button)
            return null;
        const own = this._windowButtons.get(window.get_stable_sequence());
        if (forMotion && this._showTitles && !own)
            return null;
        if (button._overflowed)
            return this._overflowSlot.get_parent() ? this._overflow : null;
        // A title on this desk may belong to a different window. Its plate can
        // anchor the jump, but the waiting state belongs to the actual window.
        if (!forMotion)
            return this.windowIconTarget(button, window);
        return own?._slot.visible && !own._titleHiding ? own : button;
    }

    _attentionPopupOpen() {
        const previews = this.feature._previews;
        return this.menuOpen || previews.visible && previews.button?._bar === this;
    }

    _repeatAttention(button) {
        button._attentionRepeatId = 0;
        stopAttentionRepeat(button, false);
        this._syncAttention(button);
        if (!button._attentionTimeline && button._attentionFill.visible)
            button._attentionFill.opacity = attentionHoldOpacity(button);
        return GLib.SOURCE_REMOVE;
    }

    _syncAttention(repeatButton = null, repeatJump = false) {
        if (this._destroying || !Main.layoutManager.monitors[this.monitorIndex])
            return;
        const {feature} = this;
        const waiting = feature._attentionWindows;
        const fullscreen = this._monitor.inFullscreen;
        const fullscreenChanged = fullscreen !== this._attentionWasFullscreen;
        this._attentionWasFullscreen = fullscreen;
        const active = feature._enabled && feature.interactive && !feature.held &&
            !feature._startupPending && !feature._endingSession;
        const animated = launchAnimationsEnabled();
        const stashed = this._hidden && !this.visible;
        const covered = stashed || fullscreen && global.window_group.visible;
        const canShowHops = animated && active && !fullscreen && !this._hidden;
        const canJump = animated && active && covered;
        if (!canShowHops && this._attentionReplayId) {
            GLib.source_remove(this._attentionReplayId);
            this._attentionReplayId = 0;
        } else if (canShowHops && fullscreenChanged && this._alwaysShow) {
            // The slide registers after the taskbar's fullscreen handler.
            this._attentionReplayId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                this._attentionReplayId = 0;
                this._syncAttention();
                return GLib.SOURCE_REMOVE;
            });
        }
        if (!waiting.size && !this._attentionHeld)
            return;
        this._attentionHeld = waiting.size > 0;
        const pending = this._attentionPending;
        const focus = global.display.focus_window;
        const popup = canShowHops && this._attentionPopupOpen();
        if (!active || !animated || popup)
            pending.clear();
        for (const window of pending.keys()) {
            if (!waiting.has(window) || window === focus || window.find_root_ancestor() === focus)
                pending.delete(window);
        }
        if (!canJump || !waiting.size || fullscreenChanged ||
            this._attentionJump && !waiting.has(this._attentionJump.window))
            this._stopAttentionJump();
        if (canJump)
            this._syncAttentionJump(repeatJump);

        // Slide completion or cancellation resyncs the bar after removing its clip.
        const slides = feature._extension._features.get('fullscreen-bar-slide');
        this._attentionDeferred = canShowHops && (this._attentionReplayId > 0 || !!slides?.isTaskbarSlidingIn(this));
        const busy = button => button._attentionTimeline || button._bounceTimeline || button._hopTimeline || button._dragging;
        const canShowHop = button => canShowHops && !this._attentionDeferred && button.mapped &&
            !button._inOverflow && !button._titleHiding && !button._removing;
        const hops = new Set();
        if (canShowHops && !this._attentionDeferred) {
            for (const window of pending.keys()) {
                const target = this._attentionTarget(window, true);
                if (!target || !canShowHop(target))
                    continue;
                if (!busy(target))
                    hops.add(target);
                pending.delete(window);
            }
        }
        const buttons = [...this._allButtons(), ...this._removingButtons.values(), this._overflow];
        for (const button of buttons) {
            const needsAttention = button === this._overflow
                ? this._hiddenApps.some(app => feature.attentionWindow(app))
                : button._window ? waiting.has(button._window) : !!feature.attentionWindow(button.app);
            const canShow = canShowHop(button);
            if (!canShow)
                stopAttentionHop(button);
            else if (popup)
                stopAttentionRepeat(button);
            const canHop = canShow && !popup;
            const canStart = needsAttention && canHop && !busy(button);
            const hop = canStart && (hops.has(button) || button === repeatButton);
            syncButtonAttention(button, needsAttention, hop);
            if (canStart && !hop && !button._attentionRepeatId && !button._attentionGlowTimeline)
                armAttentionRepeat(button);
        }
        if (!animated && active && stashed && !fullscreen) {
            for (const window of [...waiting].reverse()) {
                const target = this._attentionTarget(window);
                if (target && this._showAttentionMark(target))
                    return;
            }
        }
        this._hideAttentionMark();
    }

    _syncAttentionJump(repeat) {
        const pending = this._attentionPending;
        for (const [window, deferred] of pending) {
            if (this._attentionJump) {
                // Give other apps a turn after the current cycle.
                if (this.feature._attentionApp(window)?.get_id() === this._attentionJumpApp)
                    pending.delete(window);
                else
                    pending.set(window, true);
            } else if (!deferred) {
                this._startAttentionJump(window);
            }
        }
        if (this._attentionJump || this._attentionJumpRepeatId)
            return;
        const apps = this.feature._attentionApps;
        if (repeat) {
            const ids = [...apps.keys()];
            const next = ids.indexOf(this._attentionJumpApp) + 1;
            for (const id of [...ids.slice(next), ...ids.slice(0, next)]) {
                if (this._startAttentionJump(apps.get(id)))
                    return;
            }
        } else if ([...apps.values()].some(window => this._attentionTarget(window))) {
            this._attentionJumpRepeatId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ATTENTION_REPEAT_PAUSE,
                () => this._repeatAttentionJump());
        }
    }

    _repeatAttentionJump() {
        this._attentionJumpRepeatId = 0;
        this._syncAttention(null, true);
        return GLib.SOURCE_REMOVE;
    }

    _attentionCenter(target) {
        if (target === this._overflow)
            target._slot = this._overflowSlot;
        const box = this._iconBounds(target, true, false);
        if (!box)
            return null;
        return Math.round(this._side ? box.y + box.height / 2 : box.x + box.width / 2);
    }

    _attentionEdgePosition(center, along, across) {
        const {x, y, width, height} = this._monitor;
        const lead = Math.round(center - along / 2);
        if (!this._side)
            return {x: lead, y: y + height - across, width: along, height: across};
        return {x: this._edgeName === 'left' ? x : x + width - across, y: lead, width: across, height: along};
    }

    _startAttentionJump(window) {
        const {feature} = this;
        const app = feature._attentionApp(window);
        const target = this._attentionTarget(window);
        const center = target ? this._attentionCenter(target) : null;
        if (center === null)
            return false;

        this._stopAttentionJump();
        this._hideAttentionMark();
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const diameter = this._sizes.iconPlate;
        const compact = this._sizes === COMPACT;
        const size = Math.round(diameter * scale);
        const gap = Math.round(20 * scale);
        const margin = Math.round(attentionGlowMargin(compact) * scale);
        // At the peak the whole plate clears the edge, with room for the glow inward.
        const across = gap + size + margin;
        const bounds = this._attentionEdgePosition(center, size + 2 * margin, across);
        // Clip at the monitor edge, including where another monitor touches it.
        const axis = this._side ? 'y' : 'x';
        const length = this._side ? 'height' : 'width';
        const start = Math.max(bounds[axis], this._monitor[axis]);
        const end = Math.min(bounds[axis] + bounds[length], this._monitor[axis] + this._monitor[length]);
        const along = bounds[axis] + margin - start;
        bounds[axis] = start;
        bounds[length] = end - start;
        const actor = new St.Widget({name: 'andromeda-taskbar-attention-jump',
            ...bounds, clip_to_allocation: true, layout_manager: new Clutter.FixedLayout()});
        actor.add_accessible_state(this._orientation);
        const left = this._edgeName === 'left';
        const outside = left ? -size - margin : across + margin;
        const visual = new Clutter.Actor({x: this._side ? outside : along, y: this._side ? along : outside,
            width: size, height: size, layout_manager: new Clutter.FixedLayout()});
        visual.add_accessible_state(this._orientation);
        const glow = createAttentionGlow(diameter, compact, this._orientation, {x: 0, y: 0});
        glow.opacity = Math.round(255 * 0.95);
        const icon = new St.Button({width: size, height: size, reactive: true, accessible_name: app.get_name(),
            child: new IconPlate(app, diameter, {themable: true})});
        icon.get_accessible().set_description('Needs attention');
        visual.add_child(glow);
        visual.add_child(icon);
        actor.add_child(visual);
        icon.connectObject('clicked', () => feature.activateAttentionWindow(window), actor);

        this._attentionJump = {actor, window};
        this._attentionJumpApp = app.get_id();
        for (const request of this._attentionPending.keys()) {
            if (feature._attentionApp(request)?.get_id() === this._attentionJumpApp)
                this._attentionPending.delete(request);
        }
        actor.connect('destroy', () => {
            stopMotionTimeline(this._attentionJumpTimeline, this);
            this._attentionJumpTimeline = null;
            this._attentionJump = null;
            if (this._attentionJumpUnredirect) {
                this._attentionJumpUnredirect = false;
                global.compositor.enable_unredirect();
            }
        });
        Main.layoutManager.addChrome(actor, {trackFullscreen: false});
        this._syncStacking(actor);
        if (this._monitor.inFullscreen) {
            global.compositor.disable_unredirect();
            this._attentionJumpUnredirect = true;
        }
        this._attentionJumpTimeline = motionTimeline(actor, {duration: JUMP_SEQUENCE, to: JUMP_SEQUENCE,
            update: elapsed => {
                const travel = Math.round(attentionJumpOffset(elapsed, across));
                visual[this._stashTranslation] = left ? travel : -travel;
            },
            complete: () => {
                this._stopAttentionJump();
                this._syncAttention();
            },
        }, this);
        this._attentionJumpTimeline.start();
        return true;
    }

    _stopAttentionJump() {
        if (this._attentionJumpRepeatId) {
            GLib.source_remove(this._attentionJumpRepeatId);
            this._attentionJumpRepeatId = 0;
        }
        this._attentionJump?.actor.destroy();
    }

    _showAttentionMark(target) {
        const center = this._attentionCenter(target);
        if (center === null)
            return false;
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const {length, thickness} = this._sizes.edgeMark;
        const bounds = this._attentionEdgePosition(center, Math.round(length * scale), Math.round(thickness * scale));
        if (!this._attentionMark) {
            const mark = this._attentionMark = new St.Widget({...bounds,
                style_class: `andromeda-taskbar-attention-mark andromeda-taskbar-attention-mark-${this._edgeName}`});
            mark.connect('destroy', () => { this._attentionMark = null; });
            Main.layoutManager.addChrome(mark, {trackFullscreen: true});
            this._syncStacking(mark);
        } else {
            this._attentionMark.set_position(bounds.x, bounds.y);
        }
        return true;
    }

    _hideAttentionMark() {
        this._attentionMark?.destroy();
    }

    syncVisibility() {
        if (this._destroying || this.feature._rebuilding ||
            !Main.layoutManager.monitors[this.monitorIndex])
            return;
        // Every hold on the desk pill (menus, previews, labels, drags) reports here.
        this.deskPill.syncHold();
        if (this.feature._startupPending || this.feature.held || this.feature._endingSession) {
            this._cancelHide();
            this._setShown(false, !this.feature._startupPending && !this.feature.held);
            this._edge?.hide();
            this._syncAttention();
            return;
        }
        if (this._alwaysShow) {
            this._setShown(true);
            return;
        }
        // Like layout.js _updateActorVisibility(): the overview hides window_group,
        // and tracked chrome shows over a fullscreen app there.
        if (this._monitor.inFullscreen && global.window_group.visible) {
            this._cancelHide();
            this._setShown(false, false);
            return;
        }
        if (!this.feature.interactive) {
            this._cancelHide();
            this._edge.hide();
            return;
        }
        const [px, py] = global.get_pointer();
        // Follow the slide from the resting rect: the actor's own x and y read 0 while a relayout is pending.
        const {width, height} = this._restingRect;
        const x = this._restingRect.x + this.translation_x, y = this._restingRect.y + this.translation_y;
        const pointerOver = this.visible && px >= x && px < x + width && py >= y && py < y + height;
        const focus = global.stage.key_focus;
        // The drawer keeps the bars shown until its sheet finishes closing.
        const drawerRevealsBars = (this.feature._drawer()?.launcherMonitor ?? -1) >= 0;
        const forced = (this._launchForced && !this._monitor.inFullscreen) ||
            this._shortcutNumberCount > 0 || Main.overview.visible || Main.overview.visibleTarget ||
            this.feature._launcherExpanded || drawerRevealsBars || this.feature._drawerTracking() ||
            (this.feature._extension._features.get('phone')?.panelOpen &&
                this.feature._extension._features.get('phone')._panel.button === this.phone) ||
            this.feature._dragging || this.menuOpen || pointerOver ||
            (focus && this.contains(focus)) ||
            (this.feature._tooltip.visible && this.feature._tooltipButton?._bar === this) ||
            (this.feature._previews.visible && this.feature._previews.button?._bar === this);
        if (forced || !this._overlapsWindow()) {
            this._cancelHide();
            this._setShown(true);
            return;
        }
        const remaining = Math.ceil((this._hideAfter - GLib.get_monotonic_time()) / 1000);
        if (remaining > 0) {
            if (!this._hideId) {
                this._hideId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, remaining, () => {
                    this._hideId = 0;
                    this.syncVisibility();
                    return GLib.SOURCE_REMOVE;
                });
            }
            return;
        }
        this._setShown(false);
    }

    _setShown(shown, animate = true, duration = TASKBAR_STASH_DURATION) {
        if (this._destroying || this.feature._rebuilding ||
            !Main.layoutManager.monitors[this.monitorIndex])
            return;
        const hidden = !shown;
        if (hidden && this._alwaysShow && !this._strut) {
            // LayoutManager measures transformed chrome for struts. Keep the
            // resting rect reserved while the visible bar slides off screen.
            this._strut = new St.Widget({...this._restingRect, reactive: false, opacity: 0});
            Main.layoutManager.addChrome(this._strut, {affectsStruts: true, trackFullscreen: true});
            // Only the stationary placeholder contributes struts during motion;
            // the translated bar could otherwise reserve space on a monitor below.
            Main.layoutManager.untrackChrome(this);
            Main.layoutManager.trackChrome(this, {affectsStruts: false, trackFullscreen: true});
        }
        const reveal = !this.feature._startupPending && !this.feature.held && !this.feature._endingSession &&
            !this._monitor.inFullscreen && this.feature.interactive;
        if (this._edge)
            this._edge.visible = hidden && !this.visible && reveal;
        // A stashed bar enters the overview with the pill already gone.
        if (shown && this._hidden && Main.overview.visibleTarget) {
            this.syncDeskPill();
            if (this.deskPill.sliding)
                this.deskPill.finishMotion(true);
        }
        if (this._hidden === hidden && (animate || hidden && !this.visible || this.feature.held))
            return;
        this._hidden = hidden;
        if (hidden) {
            this.deskPill.cancelPendingDeskSwitch();
            if (this._alignmentFrom || this._alignmentTimeline)
                this._finishAlignmentSlide();
            this._stopNotificationGlows();
            this._stopPhoneAlert();
            this._finishAppAnimations();
        }
        this._updateInput();
        this.remove_all_transitions();
        if (shown) {
            const fullscreen = this._alwaysShow && this._monitor.inFullscreen && global.window_group.visible;
            this.visible = !fullscreen;
            if (fullscreen)
                animate = false;
            this._edge?.hide();
        }
        this._syncAttention();
        const finish = () => {
            if (hidden) {
                this.hide();
                if (this._edge)
                    this._edge.visible = reveal;
                this._syncAttention();
            } else {
                if (this._strut) {
                    Main.layoutManager.untrackChrome(this);
                    Main.layoutManager.trackChrome(this, {affectsStruts: true, trackFullscreen: true});
                    this._strut.destroy();
                    this._strut = null;
                }
                this.syncVisibility();
            }
        };
        const translation = hidden ? this._stashDistance : 0;
        if (animate && this.mapped && St.Settings.get().enable_animations &&
            St.Settings.get().reducedMotion !== St.ReducedMotion.REDUCE) {
            easeActor(this, {[this._stashTranslation]: translation, duration,
                onComplete: finish}, shown ? EMPHASIZED_DECELERATE : EMPHASIZED_ACCELERATE);
        } else {
            this[this._stashTranslation] = translation;
            finish();
        }
    }

    _canAnimateApps() {
        return !this._alignmentFrom && !this._alignmentTimeline && this._canAnimateDeskPill();
    }

    // The desk pill's gap may open or close while the row slides to a new alignment (a pin
    // being released): the slide eases an offset to 0 and does not depend on the row's length.
    _canAnimateDeskPill() {
        return this._appsBuilt && !this.feature._rebuilding &&
            !this.feature._startupPending && !this.feature.held && !this.feature._endingSession &&
            !this._hidden && this.visible && this.mapped && St.Settings.get().enable_animations &&
            St.Settings.get().reducedMotion !== St.ReducedMotion.REDUCE;
    }

    *_allButtons() {
        yield* this.buttons.values();
        yield* this._windowButtons.values();
        yield* this._overflowButtons.values();
    }

    syncShortcutNumbers() {
        const buttons = this.row.get_children().flatMap(slot => {
            const button = slot._titleFadeButton ?? slot.child;
            if (!(button instanceof TaskbarAppButton))
                return [];
            return [{button, id: currentApp(button.app).get_id(), inOverflow: button._inOverflow,
                visible: button.visible && slot.visible && !button._titleHiding && !button._removing}];
        });
        const fullscreen = this._monitor.inFullscreen;
        const numbers = this.feature._shortcutNumbersShown && !fullscreen
            ? taskbarShortcutNumbers(this.feature._favorites.getFavorites().map(app => app.get_id()), buttons,
                Array.from({length: 9}, (_, i) => this.feature._shortcutNumberBindings.get_strv(`switch-to-application-${i + 1}`)))
            : new Map();
        this._shortcutNumberCount = numbers.size;
        for (const entry of buttons)
            entry.button.syncShortcutNumber(numbers.get(entry), fullscreen);
    }

    _stopNotificationGlows() {
        for (const button of [...this._allButtons(), ...this._removingButtons.values()])
            button._stopNotificationGlow();
    }

    _destroyButton(button) {
        if (appDragActive(button))
            return;
        if (button._titleFadeAnchor)
            this._finishTitleSlotMotion(button);
        const participating = this._dropSlots.includes(button._slot);
        const squeezed = this._dropSqueeze?.delete(button._slot);
        this._heldSqueeze?.delete(button._slot);
        const rebuildDrop = this._dropSlot &&
            (squeezed || (participating && (button._window || this._dropWaitingForRelease())));
        const removing = button._removing;
        if (rebuildDrop) {
            this._stopDropMotion();
            this._dropSlots = this._dropSlots.filter(slot => slot !== button._slot);
        } else if (participating || squeezed) {
            this.clearDrop(true);
        }
        if (this._dropButton === button)
            this._dropButton = null;
        if (button._window) {
            this._windowButtons.delete(button._window.get_stable_sequence());
        } else {
            this.buttons.delete(button.app.get_id());
            this._removingButtons.delete(button.app.get_id());
        }
        button._slot.remove_all_transitions();
        button.remove_all_transitions();
        button._destroyMenu();
        button._finishBounce();
        button._slot.destroy();
        if (rebuildDrop) {
            this._dropSlots = this._appSlots(this._dropButton);
            for (const slot of this._dropSlots) {
                slot.child._dropCollapsed = true;
                slot.child.opacity = 0;
            }
            this._moveDropLength(this._dropTargets(), false);
        } else if (removing && this._dropSlot && this._dropBudget !== null && !this._dropTimeline) {
            this._moveDropLength(this._dropTargets(), this._canAnimateApps());
        }
        this.feature.queueIconGeometry();
    }

    _animateButton(button, showing, animate) {
        if (button._titleSlotAnimating)
            this._finishTitleSlotMotion(button);
        const slot = button._slot;
        slot.remove_all_transitions();
        button.remove_all_transitions();
        const finish = () => {
            button._slotAnimating = false;
            if (showing) {
                slot[this._length] = -1;
                this.feature.queueIconGeometry();
            } else {
                this._destroyButton(button);
            }
        };
        const scale = showing ? 1 : 0.6;
        const opacity = showing ? 255 : 0;
        if (animate && slot.mapped && button.mapped) {
            button._slotAnimating = true;
            const duration = showing ? APP_ADD_DURATION : APP_REMOVE_DURATION;
            const curve = showing ? EMPHASIZED_DECELERATE : STANDARD_ACCELERATE;
            easeActor(button, {scale_x: scale, scale_y: scale, opacity, duration}, curve);
            easeActor(slot, {[this._length]: showing ? button._restLength : 0,
                duration, onComplete: finish}, curve);
        } else {
            button.set_scale(scale, scale);
            button.opacity = opacity;
            finish();
        }
    }

    _finishAppAnimations() {
        const settings = St.Settings.get();
        const animate = settings.enable_animations && settings.reducedMotion !== St.ReducedMotion.REDUCE;
        for (const divider of [this._dividerA, this._dividerB]) {
            divider.remove_all_transitions();
            divider[this._rowTranslation] = 0;
            divider[this._length] = divider._targetWidth ?? 0;
            divider.opacity = divider[this._length] ? 255 : 0;
        }
        if (!this.mapped || (!animate && this._dropSource && this._dropPositionIndex === null))
            this.clearDrop(true);
        else if (!animate && this._dropSlot)
            this._moveDropLength(this._dropTargets(), false);
        for (const button of this._removingButtons.values())
            this._destroyButton(button);
        for (const button of this._allButtons()) {
            if (button._inOverflow)
                continue;
            if (!animate && (button._bounceTimeline || button._indicator.get_transition('scale-x')))
                button._finishBounce();
            if (button._slotAnimating)
                this._animateButton(button, true, false);
            if (button._titleSlotAnimating)
                this._finishTitleSlotMotion(button);
            button.remove_transition(this._side ? 'translation-y' : 'translation-x');
            button[this._rowTranslation] = 0;
        }
    }

    _queueFinishApps() {
        if (this._destroying || this._appsLater)
            return;
        // Leave map/unmap dispatch before changing child sizes or destroying slots.
        this._appsLater = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._appsLater = 0;
            this._finishAppAnimations();
            return GLib.SOURCE_REMOVE;
        });
    }

    sync(apps, pinnedCount, rowFit = null) {
        if (!Main.layoutManager.monitors[this.monitorIndex])
            return;
        // App removal/replacement and overflow reflow must not dispose or move
        // the source while Shell still uses it. drag-end queues the next sync.
        if ((this._showTitles && (this.feature._dragging || this.feature._overviewDragging || this._dropSource)) ||
            [...this._allButtons(), ...this._removingButtons.values()].some(appDragActive))
            return;
        if (this._dropButton && !apps.includes(this._dropButton.app))
            this.clearDrop(true);
        const offsets = this._rowOffsets(true);
        const removing = apps.length < this._orderedApps.length;
        this._orderedApps = apps;
        this._pinnedIds = new Set(apps.slice(0, pinnedCount).map(app => app.get_id()));
        const animate = this._canAnimateApps();
        for (const [id, button] of this.buttons) {
            if (!apps.some(app => app.get_id() === id)) {
                this.buttons.delete(id);
                this._removingButtons.set(id, button);
                button._removing = true;
                button.syncShortcutNumber(undefined, this._monitor.inFullscreen);
                button.reactive = false;
                button.can_focus = false;
                this.feature.hideTooltip(button);
                button._menu?.close({animate: false});
                button._finishBounce();
                this._animateButton(button, false, animate);
            }
        }
        let activeSlots = this.row.get_children().filter(isActiveAppSlot);
        apps.forEach((app, index) => {
            const id = app.get_id();
            let button = this.buttons.get(id);
            let added = false;
            // Shell can replace a window-backed app with a new object under the
            // same window:N id. The old button holds a stopped app with no
            // windows; swap in a new one at its slot, without the add motion.
            let replaced = null;
            if (button && button.app !== app && app.is_window_backed()) {
                replaced = button;
                button = null;
            }
            if (!button) {
                button = this._removingButtons.get(id);
                this._removingButtons.delete(id);
                if (button && button.app !== app && app.is_window_backed()) {
                    this._destroyButton(button);
                    button = null;
                }
                if (replaced) {
                    this.feature.hideTooltip(replaced);
                    button = new TaskbarAppButton(this, app);
                    button.set_pivot_point(0.5, 0.5);
                    button._slot = new St.Bin({style_class: 'andromeda-taskbar-app-slot',
                        style: this._appSlotStyle, child: button, min_width: 0, min_height: 0});
                    button._slot.add_accessible_state(this._orientation);
                    const oldSlot = replaced._titleFadeAnchor ?? replaced._slot;
                    this.row.insert_child_above(button._slot, oldSlot);
                    activeSlots[activeSlots.indexOf(oldSlot)] = button._slot;
                    this._destroyButton(replaced);
                } else if (!button) {
                    button = new TaskbarAppButton(this, app);
                    button.set_pivot_point(0.5, 0.5);
                    button._slot = new St.Bin({style_class: 'andromeda-taskbar-app-slot',
                        style: this._appSlotStyle, child: button, min_width: 0, min_height: 0});
                    button._slot.add_accessible_state(this._orientation);
                    // Prepare before mapping: the first painted frame starts collapsed.
                    if (animate) {
                        button._slot[this._length] = 0;
                        button.set_scale(0.6, 0.6);
                        button.opacity = 0;
                    }
                    this.row.add_child(button._slot);
                    activeSlots.push(button._slot);
                } else {
                    // A returning app's shrinking slot still has its old position.
                    const slot = button._titleFadeAnchor ?? button._slot;
                    let next = slot.get_next_sibling();
                    while (next && !isActiveAppSlot(next))
                        next = next.get_next_sibling();
                    activeSlots.splice(next ? activeSlots.indexOf(next) : activeSlots.length, 0, slot);
                }
                button._removing = false;
                this.buttons.set(id, button);
                added = !replaced;
            }
            if (button.app !== app)
                button.setApp(app);
            // Keep shrinking slots in place; only reorder the active buttons.
            const target = activeSlots[index];
            const rowSlot = button._titleFadeAnchor ?? button._slot;
            if (target !== rowSlot) {
                activeSlots = moveAppSlot(activeSlots, rowSlot, index);
                if (target)
                    this.row.set_child_below_sibling(rowSlot, target);
                else
                    this.row.set_child_above_sibling(rowSlot, null);
            }
            if (added)
                this._animateButton(button, true, animate);
            button.sync(this.feature.interactive, !this._showTitles || (!this._titleDeskChanged &&
                this._titlesDesk === global.workspace_manager.get_active_workspace()));
        });
        if (this._showTitles)
            this._syncWindowButtons(apps);
        if (!animate)
            this._finishAppAnimations();
        if (rowFit && this._alignmentFrom && !this._appsBuilt) {
            // Keep the old row's mode and capacity through its first frame on this monitor.
            this._rowFitPaintId = global.stage.connect('after-paint', (_stage, view) => {
                if (this.row.mapped && this.row.peek_stage_views().includes(view))
                    this._releaseRowFit();
            });
        }
        if (this._showTitles && (rowFit || this._alignmentFrom) && !this._appsBuilt) {
            this._syncOverflow(removing, true, false, rowFit);
            this._queueOverflow(true);
        } else if (this._showTitles) {
            this._titleOffsets ??= offsets;
            this._titleRemoving = removing;
            this._queueOverflow(true);
        } else {
            this._syncOverflow(removing, false, false, rowFit);
            this._animateRowOffsets(offsets, removing, animate);
        }
        this._appsBuilt = true;
        this.setInteractive(this.feature.interactive);
        this.launcher.checked = this.feature._launcherExpanded;
    }

    _syncWindowButtons(apps) {
        const desk = global.workspace_manager.get_active_workspace();
        const alive = new Set();
        for (const app of apps) {
            const id = app.get_id();
            const launch = this.feature._launchFeedback.get(id);
            // The tracker can list a window before it is ready to take the ring.
            if (launch?.temporary && !launch.mappedWindow)
                continue;
            const appButton = this.buttons.get(id);
            let previous = appButton._titleFadeAnchor ?? appButton._slot;
            const windows = appWindows(app).sort((a, b) => a.get_stable_sequence() - b.get_stable_sequence());
            for (const window of windows) {
                const sequence = window.get_stable_sequence();
                alive.add(sequence);
                let button = this._windowButtons.get(sequence);
                if (button && button.app.get_id() !== app.get_id()) {
                    this._destroyButton(button);
                    button = null;
                }
                if (!button) {
                    button = new TaskbarWindowButton(this, app, window);
                    button.set_pivot_point(0.5, 0.5);
                    button._slot = new St.Bin({style_class: 'andromeda-taskbar-app-slot andromeda-taskbar-window-slot',
                        style: `height: ${this._sizes.windowTitle.height}px;`,
                        child: button, min_width: 0, min_height: 0});
                    button._slot.add_accessible_state(this._orientation);
                    button._slot.hide();
                    this.row.insert_child_above(button._slot, previous);
                    this._windowButtons.set(sequence, button);
                } else {
                    if (button.app !== app)
                        button.setApp(app);
                    const rowSlot = button._titleFadeAnchor ?? button._slot;
                    if (previous.get_next_sibling() !== rowSlot)
                        this.row.set_child_above_sibling(rowSlot, previous);
                }
                button.sync(this.feature.interactive, !this._titleDeskChanged && this._titlesDesk === desk &&
                    button._slot.visible && !button._titleHiding && window.located_on_workspace(desk));
                previous = button._titleFadeAnchor ?? button._slot;
            }
        }
        for (const [sequence, button] of this._windowButtons) {
            if (!alive.has(sequence))
                this._destroyButton(button);
        }
        this._syncWindowFocus(global.display.focus_window?.find_root_ancestor());
    }

    _syncWindowFocus(focus) {
        for (const button of this._windowButtons.values())
            button.syncFocus(button._window === focus);
    }

    _animateRowOffsets(offsets, removing, animate) {
        const positions = this._rowOffsets();
        for (const [button, offset] of offsets) {
            if (!positions.has(button) || button._removing || button._dropCollapsed)
                continue;
            const translation = offset - positions.get(button);
            button.remove_transition(this._side ? 'translation-y' : 'translation-x');
            button[this._rowTranslation] = animate ? translation : 0;
            if (animate && translation) {
                easeActor(button, {[this._rowTranslation]: 0, duration: removing ? APP_REMOVE_DURATION : APP_ADD_DURATION,
                    onComplete: this._showTitles ? () => this.feature.queueIconGeometry() : undefined});
            }
        }
    }

    _rowOffsets(includeTranslation = false) {
        const rtl = !this._side && this.row.get_text_direction() === Clutter.TextDirection.RTL;
        const positions = new Map();
        let offset = 0;
        for (const slot of this.row.get_children()) {
            if (!slot.visible)
                continue;
            const [, width] = (this._side ? slot.get_preferred_height(-1) : slot.get_preferred_width(-1));
            const actor = slot.child?.app ? slot.child :
                (slot === this._dividerA || slot === this._dividerB ? slot : null);
            if (actor)
                positions.set(actor, (rtl ? -offset - width : offset) +
                    (includeTranslation ? actor[this._rowTranslation] : 0));
            offset += width;
        }
        if (this._showTitles && this._centered) {
            const lead = Math.floor(this._rowLead(offset)) * (rtl ? -1 : 1);
            for (const [actor, position] of positions)
                positions.set(actor, position + lead);
        }
        return positions;
    }

    destroy() {
        this._destroying = true;
        this._finishAlignmentSlide();
        this.launcher.disconnectObject(this);
        this.phone.disconnectObject(this);
        this._launcherMotion.stop();
        this._phoneMotion.stop();
        this._stopPhoneAlert();
        this.deskPill.stop();
        this._destroyPopupMenus();
        this.clearDrop(true);
        this.remove_all_transitions();
        for (const divider of [this._dividerA, this._dividerB])
            divider.remove_all_transitions();
        if (this._appsLater)
            GLib.source_remove(this._appsLater);
        this._appsLater = 0;
        if (this._overflowLater)
            global.compositor.get_laters().remove(this._overflowLater);
        this._overflowLater = 0;
        if (this._overflowIconPhaseIdle)
            GLib.source_remove(this._overflowIconPhaseIdle);
        this._overflowIconPhaseIdle = 0;
        this._overflowMenu?.actor.disconnectObject(this);
        // Stop transitions while the children are still alive, before parent disposal.
        for (const button of [...this.buttons.values(), ...this._windowButtons.values(), ...this._removingButtons.values()])
            this._destroyButton(button);
        for (const button of this._overflowButtons.values()) {
            const cell = button.get_parent();
            cell.disconnectObject(this);
            button._destroyMenu();
            button._finishBounce();
            cell.destroy();
        }
        this._overflowButtons.clear();
        if (this._overflowMenu) {
            this._overflowMenu.disconnectObject(this);
            this._overflowMenu.close({animate: false});
            this.menuManager.removeMenu(this._overflowMenu);
            destroyMenuAfterPaint(this._overflowMenu);
        }
        this._overflowMenu = null;
        this._overflow.setActive(false, false);
        this._overflowSlot.destroy();
        super.destroy();
    }

    iconGeometry(button, plate = false, followSlide = true, slots = null) {
        if (button === this._overflow) {
            button._slot = this._overflowSlot;
        } else if (button._overflowed || (!button._slot.visible && this._overflowSlot.get_parent())) {
            this._overflow._slot = this._overflowSlot;
            button = this._overflow;
            plate = false;
        }
        const bounds = this._iconBounds(button, plate || this._sizes === COMPACT, followSlide, slots);
        return bounds ? new Mtk.Rectangle({x: Math.round(bounds.x), y: Math.round(bounds.y),
            width: Math.round(bounds.width), height: Math.round(bounds.height)}) : null;
    }

    windowIconTarget(button, window, slots = null) {
        const own = this._windowButtons.get(window.get_stable_sequence());
        if (own?._slot.visible && !own._titleHiding)
            return own;
        if (button._slot.visible && !button._titleHiding)
            return button;
        return this._appSlots(button, slots)[0]?.child ?? button;
    }

    _launchTarget(id, window, slots = null) {
        if (this._monitor.inFullscreen)
            return null;
        return launchTarget(this.buttons.get(id), window, (app, target) => this.windowIconTarget(app, target, slots),
            this._overflowSlot.get_parent() ? this._overflow : null);
    }

    _iconBounds(button, plate = false, followSlide = true, slots = null) {
        const overflow = button === this._overflow;
        if (followSlide && this._showTitles && button[this._rowTranslation] && !button._titleHiding) {
            const actor = plate ? (overflow ? button._stack : button._iconPlate) : button;
            if (actor.mapped) {
                const rect = actor.get_transformed_extents();
                const width = rect.get_width(), height = rect.get_height();
                const x = rect.get_x() - this._slideOffset(), y = rect.get_y();
                if (width > 0 && height > 0 && [x, y, width, height].every(Number.isFinite))
                    return {x, y, width, height};
            }
        }
        // Measure resting slots, including a just-added button before allocation
        // and a hidden bar. Never force a relayout from the geometry later.
        const scale = plate ? St.ThemeContext.get_for_stage(global.stage).scale_factor : 1;
        const {iconPlate, appButton} = this._sizes;
        const diameter = overflow ? this._sizes.overflow.iconBox : iconPlate;
        const size = Math.round(diameter * scale);
        const inset = Math.floor((appButton - diameter) * scale / 2);
        const {x: shiftX, y: shiftY} = this._plateOffset;
        slots ??= this.row.get_children().filter(slot => slot.visible);
        const length = slot => {
            if (!followSlide) {
                const child = slot.child;
                if (child?._removing || child?._titleHiding)
                    return 0;
                if (child?._slotAnimating || child?._titleSlotAnimating)
                    return child._restLength;
                if (slot._targetWidth !== undefined)
                    return slot._targetWidth;
            }
            return this._side ? slot.get_preferred_height(-1)[1] : slot.get_preferred_width(-1)[1];
        };
        const restingLength = () => slots.reduce((sum, slot) => sum + length(slot), 0);
        if (this._side) {
            const rowHeight = followSlide ? this.row.get_preferred_height(-1)[1] : restingLength();
            const [, width] = button.get_preferred_width(-1);
            const [, height] = button.get_preferred_height(width);
            let offset = 0;
            for (const slot of slots) {
                const slotHeight = length(slot);
                if (slot === button._slot) {
                    const x = this._restingRect.x + this._content.translation_x + Math.floor((this.width - width) / 2);
                    const y = this._restingRect.y + this._content.translation_y + this._rowLead(rowHeight) +
                        offset + Math.floor((slotHeight - height) / 2);
                    return plate ? {x: x + Math.floor((width - size) / 2) + shiftX, y: y + inset + shiftY, width: size, height: size}
                        : {x, y, width, height};
                }
                offset += slotHeight;
            }
            return null;
        }
        const rowWidth = followSlide ? this.row.get_preferred_width(-1)[1] : restingLength();
        const [, width] = button.get_preferred_width(-1);
        const [, height] = button.get_preferred_height(width);
        const rtl = this.row.get_text_direction() === Clutter.TextDirection.RTL;
        const lead = this._rowLead(rowWidth);
        const rowLeft = Math.floor(rtl ? this.width - rowWidth - lead : lead);
        let offset = 0;
        for (const slot of slots) {
            const slotWidth = length(slot);
            if (slot === button._slot) {
                const left = rtl ? rowWidth - offset - slotWidth : offset;
                // Clutter floors CENTER alignment offsets at each parent, not
                // the final stage coordinate, including the divider slots.
                const rowTranslation = this.row.translation_x - this._slideOffset();
                const x = this._restingRect.x + this._content.translation_x + rowTranslation + rowLeft + left +
                    Math.floor((slotWidth - width) / 2);
                const y = this._restingRect.y + this._content.translation_y + Math.floor((this.height - height) / 2);
                return plate ? {x: x + (rtl ? width - inset - size : inset) + shiftX,
                    y: y + Math.floor((height - size) / 2) + shiftY,
                    width: size, height: size} : {x, y, width, height};
            }
            offset += slotWidth;
        }
        return null;
    }

    syncIconPhase(slots = null) {
        const scale = this.monitorIndex >= 0 && this.monitorIndex < global.display.get_n_monitors()
            ? global.display.get_monitor_scale(this.monitorIndex) : 0;
        // A monitor can disappear before its bar rebuild. Skip stale geometry
        // and never divide device coordinates by an invalid scale.
        const validScale = Number.isFinite(scale) && scale > 0;
        const {x: shiftX, y: shiftY} = this._plateOffset;
        for (const button of this._allButtons()) {
            if (button._removing || button._inOverflow)
                continue;
            const plate = button._iconPlate;
            if (validScale)
                plate.setDeviceScale(scale);
            // Pixel alignment is relative to the resting slot even while it slides.
            const bounds = validScale ? this._iconBounds(button, !!button._window || this._sizes === COMPACT, false, slots) : null;
            if (!bounds || ![bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isFinite)) {
                plate.translation_x = shiftX;
                plate.translation_y = shiftY;
                plate.setPlateAlignmentOffset(0, 0);
                continue;
            }
            const size = Math.round(plate._diameter * 0.7 * scale);
            const x = bounds.x + bounds.width / 2 - this._monitor.x;
            const y = bounds.y + bounds.height / 2 - this._monitor.y;
            const centerX = x * scale;
            const centerY = y * scale;
            const targetX = size % 2 ? Math.floor(centerX) + 0.5 : Math.round(centerX);
            const targetY = size % 2 ? Math.floor(centerY) + 0.5 : Math.round(centerY);
            const phaseX = (targetX - centerX) / scale;
            const phaseY = (targetY - centerY) / scale;
            plate.translation_x = shiftX + phaseX;
            plate.translation_y = shiftY + phaseY;
            // Snap the plate and any edge inside their motion layer, independently of the artwork.
            snapIconPlate(plate, scale, x + phaseX, y + phaseY);
        }
    }

    setInteractive(interactive) {
        if (!interactive)
            this._stopNotificationGlows();
        this._updateInput(interactive);
        this.syncVisibility();
    }

    _updateInput(interactive = this.feature.interactive) {
        const setButtonReactive = (button, reactive) => {
            if (button.reactive === reactive)
                return;
            // App and title syncs can leave the stock pseudo-class in place.
            if (reactive && button.has_style_pseudo_class('insensitive')) {
                button.reactive = true;
            } else {
                setReactiveQuiet(button, reactive);
                button.sync_hover();
            }
        };
        interactive &&= !this._hidden && !this.feature._startupPending && !this.feature.held &&
            !this.feature._endingSession;
        setReactiveQuiet(this, interactive);
        if (!interactive)
            this._resetPointerInside();
        this.can_focus = interactive;
        setButtonReactive(this.launcher, interactive);
        this.launcher.can_focus = interactive;
        setButtonReactive(this.phone, interactive);
        this.phone.can_focus = interactive;
        this.syncPhone();
        this.deskPill.setInteractive(interactive);
        setButtonReactive(this._overflow, interactive);
        this._overflow.can_focus = interactive;
        for (const button of this._allButtons()) {
            setButtonReactive(button, interactive && !button._titleHiding);
            button.can_focus = button.reactive;
        }
    }

    _appSlots(button, slots = null) {
        if (!button)
            return [];
        if ((button._slot.visible && !button._titleHiding) || button._overflowed)
            return [button._slot];
        // The row supplies group order and omits hidden window slots.
        const group = (slots ?? this.row.get_children()).filter(slot =>
            slot.visible && slot.child?.app === button.app && !slot.child._titleHiding);
        return group.length ? group : [button._slot];
    }

    _dropPosition(source, x) {
        const app = getAppFromSource(source);
        if (!this.feature.interactive || !app || app.is_window_backed() ||
            !visibleApp(app) || !global.settings.is_writable('favorite-apps'))
            return null;
        const id = app.get_id();
        const favorites = this.feature._favorites.getFavorites().filter(favorite => favorite.get_id() !== id);
        const visible = this._orderedApps.filter(candidate => candidate.get_id() !== id &&
            !this.buttons.get(candidate.get_id())?._overflowed);
        const [, rowWidth] = (this._side ? this.row.get_preferred_height(-1) : this.row.get_preferred_width(-1));
        const rtl = !this._side && this.get_text_direction() === Clutter.TextDirection.RTL;
        if (rtl)
            x = this.width - x;
        let offset = this._rowLead(rowWidth) +
            (rtl ? -1 : 1) *
            (this.row[this._rowTranslation] - this._slideOffset() + this._content[this._rowTranslation]);
        const spans = new Map();
        for (const slot of this.row.get_children()) {
            if (!slot.visible)
                continue;
            const [, width] = (this._side ? slot.get_preferred_height(-1) : slot.get_preferred_width(-1));
            if (slot === this._dropSlot && width > 0 &&
                x >= offset && x <= offset + width)
                return this._dropPositionIndex;
            spans.set(slot, [offset, offset + width]);
            offset += width;
        }
        let position = 0;
        for (const favorite of favorites) {
            if (!visible.includes(favorite))
                break;
            const slots = this._appSlots(this.buttons.get(favorite.get_id()));
            const first = spans.get(slots[0]);
            const last = spans.get(slots.at(-1));
            if (first && last && x < (first[0] + last[1]) / 2)
                break;
            position++;
        }
        return position;
    }

    get _dropPitch() {
        return Math.round(this._sizes.pitch * St.ThemeContext.get_for_stage(global.stage).scale_factor);
    }

    get _dropReserve() {
        // The app is excluded while its slots close and the active gap opens.
        // On cancel only visible original slots can take over the gap's space.
        const restoring = this._dropSlots.some(slot => slot.visible && !slot.child._overflowed);
        return this._dropSlot || (!restoring && this._closingDropSlots.size) ? 1 : 0;
    }

    _dropSlotLength(slot) {
        return (this._side ? slot.get_preferred_height(-1) : slot.get_preferred_width(-1))[1];
    }

    _dropSlotsAdjacent(original, gap) {
        const slots = this.row.get_children();
        const first = slots.indexOf(original[0]);
        const last = slots.indexOf(original.at(-1));
        const gapIndex = slots.indexOf(gap);
        return !slots.slice(Math.min(first, gapIndex), Math.max(last, gapIndex) + 1)
            .some(slot => slot !== gap && !original.includes(slot) && slot.visible && this._dropSlotLength(slot) > 0);
    }

    _createDropSlot(position) {
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const {iconPlate, dropGhostStroke} = this._sizes;
        const center = iconPlate / 2 * scale;
        const stroke = dropGhostStroke * scale;
        const size = Math.round(iconPlate * scale);
        const {x: shiftX, y: shiftY} = this._plateOffset;
        const ghost = new St.DrawingArea({style_class: 'andromeda-taskbar-drop-ghost', width: size, height: size,
            translation_x: shiftX, translation_y: shiftY,
            x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
        ghost.connectObject('repaint', () => {
            const cr = ghost.get_context();
            const color = ghost.get_theme_node().get_foreground_color();
            cr.setSourceRGBA(color.red / 255, color.green / 255, color.blue / 255, color.alpha / 255);
            cr.setLineWidth(stroke);
            for (let i = 0; i < 16; i++) {
                const angle = i * Math.PI / 8;
                cr.arc(center, center, center - stroke / 2, angle, angle + Math.PI / 12);
                cr.stroke();
            }
            cr.$dispose();
        }, this);
        ghost.connectObject('style-changed', () => ghost.queue_repaint(), this);
        const slot = new St.Bin({style_class: 'andromeda-taskbar-app-slot',
            style: this._appSlotStyle,
            [this._length]: 0, min_width: 0, min_height: 0, clip_to_allocation: true, child: ghost});
        slot.add_accessible_state(this._orientation);
        slot._dropPositionIndex = position;
        return slot;
    }

    _stopDropMotion() {
        if (!this._dropTimeline)
            return;
        this._dropTimeline.disconnectObject(this);
        this._dropTimeline.stop();
        this._dropTimeline.set_actor(null);
        this._dropTimeline = null;
    }

    _dropTargets() {
        const targets = new Map(this._dropSqueeze);
        targets.set(this._dropSlot, this._dropGapLength ?? this._dropPitch);
        return targets;
    }

    _updateDropSqueeze() {
        if (!this._dropSlot || !this._showTitles || this._titleMode !== 'labeled')
            return false;
        const budget = Math.max(0, Math.floor(this._rowBudget(this._dividerWidth(1))));
        if (budget === this._dropBudget)
            return false;
        this._dropBudget = budget;
        // Exiting slots are headed to zero. Their live widths only limit the
        // gap while the removal animation is still running.
        const slots = this.row.get_children().filter(slot =>
            slot.visible && slot.child?.app && !slot.child._removing && !this._dropSlots.includes(slot));
        const windows = slots.filter(slot => slot.child._window);
        const lengths = windows.map(({child}) => ({rest: child._restLength, minimum: child._minLength}));
        const icons = (slots.length - windows.length) * this._dropPitch;
        const used = lengths.reduce((sum, {rest}) => sum + rest, icons);
        const minimum = lengths.reduce((sum, {minimum}) => sum + minimum, icons);
        // If a full gap is impossible, keep as much title width as fits
        // and give the gap whatever space is left.
        const gap = minimum + this._dropPitch <= budget ? this._dropPitch : 0;
        const widths = taskbarDragSqueeze(lengths, used + gap - budget);
        const fitted = widths.reduce((sum, length) => sum + length, icons);
        this._dropGapLength = Math.max(0, Math.min(this._dropPitch, budget - fitted));
        const targets = new Map();
        windows.forEach((slot, i) => {
            if (widths[i] !== lengths[i].rest || this._dropSqueeze?.has(slot) || this._heldSqueeze?.has(slot))
                targets.set(slot, widths[i]);
        });
        this._dropSqueeze = targets.size ? targets : null;
        this._heldSqueeze = null;
        return true;
    }

    _syncDropBudget() {
        if (this._updateDropSqueeze())
            this._moveDropLength(this._dropTargets(), this._canAnimateApps());
    }

    _moveDropLength(targets, animate) {
        this._stopDropMotion();
        let start = 0;
        let end = 0;
        const slots = this.row.get_children()
            .filter(slot => targets.has(slot) || (slot.visible && this._dropSlots.includes(slot)) ||
                this._closingDropSlots.has(slot))
            .map(slot => {
                start += this._dropSlotLength(slot);
                end += targets.get(slot) ?? 0;
                return {slot, start, end};
            });
        const budget = this._dropSlot || animate ? this._dropBudget : null;
        const moving = budget != null ? new Set(slots.map(({slot}) => slot)) : null;
        const gaps = slots.filter(({slot}) => slot === this._dropSlot || this._closingDropSlots.has(slot));
        const titles = budget != null ? slots.filter(({slot}) => this._dropSqueeze?.has(slot)) : [];
        for (const title of titles)
            title.minimum = title.slot.child._minLength;
        const apply = progress => {
            let offset = 0;
            // Round shared boundaries so the slots add up to the interpolated length.
            for (const entry of slots) {
                const next = Math.round(entry.start + (entry.end - entry.start) * progress);
                entry.length = next - offset;
                offset = next;
            }
            if (moving) {
                const other = this.row.get_children().reduce((sum, slot) =>
                    sum + (slot.visible && slot.child?.app && !moving.has(slot) ? this._dropSlotLength(slot) : 0), 0);
                let excess = Math.ceil(offset + other - budget);
                for (const gap of gaps) {
                    if (excess <= 0)
                        break;
                    const trim = Math.min(gap.length, excess);
                    gap.length -= trim;
                    excess -= trim;
                }
                // An abrupt budget reduction can exceed even the current gap.
                // Keep the row within the new budget while the titles retarget.
                if (excess > 0) {
                    const widths = taskbarDragSqueeze(titles.map(({length, minimum}) =>
                        ({rest: length, minimum: Math.min(length, minimum)})), excess);
                    titles.forEach((entry, i) => { entry.length = widths[i]; });
                }
            }
            for (const {slot, length} of slots)
                slot[this._length] = length;
        };
        const finish = () => {
            this._stopDropMotion();
            apply(1);
            for (const slot of this._closingDropSlots)
                slot.destroy();
            this._closingDropSlots.clear();
            for (const [slot, target] of this._dropSqueeze ?? []) {
                const rest = slot.child._restLength;
                if (this._dropSlot && target !== rest)
                    continue;
                if (budget != null && slot[this._length] < rest) {
                    if (!this._dropSlot) {
                        this._heldSqueeze ??= new Map();
                        this._heldSqueeze.set(slot, slot[this._length]);
                    }
                    continue;
                }
                slot[this._length] = -1;
                this._dropSqueeze.delete(slot);
            }
            if (!this._dropSqueeze?.size)
                this._dropSqueeze = null;
            if (!this._dropSlot) {
                const originals = this._dropSlots;
                this._dropSqueeze = null;
                this._dropBudget = null;
                this._dropGapLength = null;
                this._dropButton = null;
                this._dropSlots = [];
                this._dropSource = null;
                for (const slot of originals) {
                    const button = slot.child;
                    button._dropCollapsed = false;
                    const length = targets.get(slot) ?? button._restLength;
                    this._animateButton(button, true, length < button._restLength && this._canAnimateApps());
                }
            }
        };
        const duration = animate ? adjustAnimationTime(motionTime(APP_ADD_DURATION)) : 0;
        if (!duration || slots.every(({start, end}) => start === end)) {
            finish();
            return;
        }
        const timeline = new Clutter.Timeline({actor: this, duration,
            progress_mode: Clutter.AnimationMode.CUBIC_BEZIER});
        this._dropTimeline = timeline;
        setTimelineBezier(timeline, ...EMPHASIZED_DECELERATE);
        timeline.connectObject('new-frame', () => apply(timeline.get_progress()), 'completed', () => {
            finish();
            if (!this._dropSlot) {
                if (this._showTitles)
                    this.feature.queueApps();
                else
                    this._syncOverflow();
            } else {
                this.feature.queueIconGeometry();
            }
        }, this);
        if (moving)
            apply(0);
        timeline.start();
    }

    _showDrop(source, position) {
        // Stock can dispatch a queued hover while the accepted drag is returning.
        if (this.feature._pendingDrop?.source === source ||
            (this._dropSource === source && this._dropPositionIndex === position))
            return;
        if (this._dropSource && this._dropSource !== source)
            this.clearDrop(true);
        const starting = !this._dropSource;
        if (starting && this._showTitles) {
            for (const button of this._allButtons())
                this._finishTitleSlotMotion(button);
        }
        this._dropSource = source;
        const app = getAppFromSource(source);
        const id = app.get_id();
        const original = this._dropButton = this.buttons.get(id) ?? null;
        this._dropApp = original?.app ?? app;
        this._dropPositionIndex = position;
        this._dropAccepted = false;
        this._dropSlots = this._appSlots(original);
        let originalLength = 0;
        for (const slot of this._dropSlots) {
            const button = slot.child;
            const length = slot.visible ? Math.round(this._dropSlotLength(slot)) : 0;
            originalLength += length;
            button._dropCollapsed = true;
            slot.remove_all_transitions();
            slot[this._length] = length;
            button.remove_all_transitions();
            button._slotAnimating = false;
            button.opacity = 0;
        }
        if (this._dropSlot)
            this._closingDropSlots.add(this._dropSlot);
        const closing = [...this._closingDropSlots].find(slot => slot._dropPositionIndex === position);
        if (closing) {
            this._closingDropSlots.delete(closing);
            this._dropSlot = closing;
        } else {
            const favorites = this.feature._favorites.getFavorites().filter(favorite => favorite.get_id() !== id);
            const next = this.buttons.get(favorites[position]?.get_id())?._slot;
            this._dropSlot = this._createDropSlot(position);
            this.row.insert_child_below(this._dropSlot, next ?? this._dividerB);
        }
        const visible = this._dropSlots.filter(slot => slot.visible);
        const labeled = this._showTitles && this._titleMode === 'labeled';
        this._updateDropSqueeze();
        // Keep an interrupted icon arrival still when it can trade places with the gap.
        const exchange = starting && visible.length && (originalLength === this._dropPitch ||
            !labeled && visible.length === 1 && visible[0].child._restLength === this._dropPitch) &&
            originalLength <= (this._dropGapLength ?? this._dropPitch) &&
            this._dropSlotsAdjacent(visible, this._dropSlot);
        if (exchange)
            this._dropGapLength = originalLength;
        this._moveDropLength(this._dropTargets(), !exchange && this._canAnimateApps());
        this._syncOverflow();
    }

    _dropWaitingForRelease() {
        const drop = this.feature._pendingDrop;
        return this._dropAccepted && !this._destroying && drop?.bar === this && appDragActive(drop.source);
    }

    clearDrop(immediate = false, resync = true) {
        if (this._dropWaitingForRelease())
            return;
        const accepted = immediate && this._dropAccepted && !this._destroying && this.mapped;
        if (immediate && !accepted && this._heldSqueeze) {
            for (const slot of this._heldSqueeze.keys())
                slot[this._length] = -1;
            this._heldSqueeze = null;
        }
        if (!this._dropSource || (!immediate && (this._dropAccepted || !this._dropSlot)))
            return;
        const slot = this._dropSlot;
        const button = this._dropButton;
        const restoring = this._dropSlots.filter(slot => slot.visible && !slot.child._overflowed);
        const targets = new Map(restoring.map(slot => [slot, slot.child._restLength]));
        let exchange = false;
        if (!immediate && slot && restoring.length === 1 && targets.get(restoring[0]) === this._dropPitch &&
            !this._closingDropSlots.size && this._dropSlotsAdjacent(restoring, slot)) {
            // Swap an interrupted icon arrival back at its current length before it resumes growing.
            targets.set(restoring[0], this._dropSlotLength(slot) + this._dropSlotLength(restoring[0]));
            exchange = true;
        }
        const animate = !immediate && !exchange && this._canAnimateApps();
        if (accepted && this._dropSqueeze) {
            // Commit the full squeeze even if the drop lands during the opening timeline.
            for (const [slot, length] of this._dropSqueeze)
                targets.set(slot, length);
            this._heldSqueeze = this._dropSqueeze;
            this._dropSqueeze = null;
        } else if (animate) {
            for (const slot of this._dropSqueeze?.keys() ?? [])
                targets.set(slot, slot.child._restLength);
        }
        this._dropPositionIndex = null;
        this._dropAccepted = false;
        this._dropApp = null;
        this._dropSlot = null;
        if (slot)
            this._closingDropSlots.add(slot);
        if (restoring.length && animate) {
            for (const slot of restoring) {
                slot.child.set_scale(0.6, 0.6);
                easeActor(slot.child, {scale_x: 1, scale_y: 1, opacity: 255, duration: APP_ADD_DURATION}, EMPHASIZED_DECELERATE);
            }
        } else if (animate && button?._overflowed) {
            // Transfer the gap's space to the slot that overflow will reveal
            // when the reserve ends. The full-size app stays hidden until then.
            const next = this.buttons.get(this._hiddenApps[0]?.get_id())?._slot;
            if (next) {
                const target = new St.Bin({[this._length]: 0});
                this.row.insert_child_below(target, next);
                this._closingDropSlots.add(target);
                targets.set(target, this._dropPitch);
            }
        }
        this._moveDropLength(targets, animate);
        if (!this._destroying && this.feature._enabled) {
            if (this._showTitles) {
                if (accepted)
                    this._queueOverflow(true);
                else if (resync && !this._dropSource)
                    this.feature.queueApps();
            } else {
                this._syncOverflow();
            }
        }
    }

    handleDragOver(source, _actor, x, y) {
        const position = this._dropPosition(source, this._side ? y : x);
        for (const bar of this.feature._bars)
            if (bar !== this || position === null)
                bar.clearDrop();
        if (position === null)
            return DND.DragMotionResult.NO_DROP;
        this._showDrop(source, position);
        return this.feature._favorites.isFavorite(getAppFromSource(source).get_id())
            ? DND.DragMotionResult.MOVE_DROP : DND.DragMotionResult.COPY_DROP;
    }

    acceptDrop(source, _actor, x, y) {
        if (this.feature._pendingDrop)
            return false;
        const position = this._dropPosition(source, this._side ? y : x);
        if (position === null) {
            this.clearDrop();
            return false;
        }
        this._dropAccepted = true;
        // Do not reparent/destroy the drag source inside the drop dispatch.
        this.feature.dropFavorite(getAppFromSource(source).get_id(), position, this, source);
        return true;
    }
});

export class TaskbarFeature {
    constructor(extension, settings) {
        this._extension = extension;
        this._settings = settings;
        this._launcherHandler = null;
        this._launcherExpanded = false;
    }

    enable() {
        this._enabled = true;
        this._trashCancellable = new Gio.Cancellable();
        this._trashRequest = null;
        this._panelInsetStyles = new Map();
        settingsWindowTitle = this._extension.metadata.name;
        this._prefsWindows = new Map();
        this._panelInsetId = 0;
        this._raisedShield = false;
        for (const actor of [Main.panel, Main.panel._leftBox, Main.panel._rightBox])
            actor.connectObject('notify::style', () => this.queuePanelInset(), this);
        Main.panel.connectObject('notify::text-direction', () => this.queuePanelInset(), this);
        this._startupPending = Main.layoutManager._startingUp &&
            (!this._extension._startupChrome || this.held);
        this._startupShowingId = 0;
        this._endingSession = false;
        this._runningApps = new Map();
        if (this._startupPending) {
            this._startupHasOverview = Main.sessionMode.hasOverview;
            Main.sessionMode.hasOverview = false;
            this._startupShowingId = Main.overview.connect('showing', () => {
                if (Main.layoutManager._startingUp)
                    Main.overview.hide();
            });
            if (Main.overview.visibleTarget)
                Main.overview.hide();
        }
        this._bars = [];
        this._deskPillIdle = 0;
        this._deskSwipe = new DeskSwipeFollower(() => this._queueDeskPills());
        this._deskSwipe.enable();
        this._deskNames = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'});
        this._deskNames.connectObject('changed::workspace-names', () => this._queueDeskPills(), this);
        this._interfaceSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        this._mutterSettings = new Gio.Settings({schema_id: 'org.gnome.mutter'});
        this._mutterSettings.connectObject('changed::workspaces-only-on-primary', () => this._queueDeskPills(), this);
        global.workspace_manager.connectObject('active-workspace-changed', () => {
            this._dismissLaunchCard();
            // Before the row follows the new desk's windows.
            for (const bar of this._bars)
                bar.pinDeskPill();
            this._queueDeskPills();
        }, 'workspace-added', () => this._queueDeskPills(),
        'workspace-removed', () => this._queueDeskPills(),
        'workspaces-reordered', () => this._queueDeskPills(),
        'notify::n-workspaces', () => this._queueDeskPills(), this);
        this._syncIconCircles();
        this._pending = 0;
        this._pendingDrop = null;
        this._rebuildLater = 0;
        this._alignmentChangePending = false;
        this._sizeChangePending = false;
        this._rebuilding = false;
        this._iconGeometryLater = 0;
        this._iconWindows = new Set();
        this._windowTitleSignals = [];
        this._windowTitleWindows = new Map();
        this._pendingWindowTitles = new Set();
        this._windowTitleLater = 0;
        this._minimizeTransitions = new Map();
        this._lampSelected = false;
        this._idleLamp = null;
        this._stockUnminimizeId = 0;
        this._unminimizeId = 0;
        this._interruptedLamp = null;
        this._landingWindow = null;
        this._tooltipId = 0;
        this._tooltipAfterAlignment = null;
        this._dragging = false;
        this._overviewDragging = false;
        this._dragEndPending = false;
        this._favorites = AppFavorites.getAppFavorites();
        this._appSystem = Shell.AppSystem.get_default();
        this._tracker = Shell.WindowTracker.get_default();
        this._themeContext = St.ThemeContext.get_for_stage(global.stage);
        this._controls = Main.overview._overview.controls;
        const dash = this._dash = this._controls.dash;
        // Pick up any redisplay queued on stock's timeout since the last restore.
        queueMappedDeferredWork(dash._box, dash._workId);
        // GNOME never hides the dash itself; restore it to stock (shown) on disable.
        this._dashVisible = true;
        this._dashHeight = Object.getOwnPropertyDescriptor(dash, 'get_preferred_height');
        // overviewControls.js:174-183 measures even a hidden dash. Override just that
        // instance's measurement so its allocation and reserved height are both zero.
        const preferredHeight = dash.get_preferred_height;
        // stock: ui/dash.js Dash
        dash.get_preferred_height = (...args) => this._enabled ? [0, 0] : preferredHeight.apply(dash, args);
        // Stock redisplay can run on a timeout even while the dash is hidden.
        this._dashRedisplayDescriptor = Object.getOwnPropertyDescriptor(dash, '_queueRedisplay');
        const queueRedisplay = dash._queueRedisplay;
        this._dashDirty = false;
        // stock: ui/dash.js Dash
        Object.defineProperty(dash, '_queueRedisplay', {
            configurable: this._dashRedisplayDescriptor?.configurable ?? true,
            enumerable: this._dashRedisplayDescriptor?.enumerable ?? true,
            writable: true,
            value: (...args) => {
                if (!this._enabled)
                    return queueRedisplay.apply(dash, args);
                this._dashDirty = true;
            },
        });
        this._dash.hide();
        this._controls.queue_relayout();
        this._tooltip = new St.Widget({style_class: 'andromeda-taskbar-tooltip', visible: false,
            pivot_point: new Graphene.Point({x: 0.5, y: 1})});
        this._tooltip.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._tooltipLabel = new St.Label({style_class: 'andromeda-taskbar-tooltip-body'});
        this._tooltipLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this._tooltipTextBox = new St.Widget({layout_manager: new TooltipTextLayout(),
            clip_to_allocation: true, visible: false});
        this._tooltipTextBox.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._tooltipTextBox.add_constraint(new Clutter.BindConstraint({source: this._tooltipLabel,
            coordinate: Clutter.BindCoordinate.ALL}));
        const textLayer = () => new St.Label({style_class: 'andromeda-taskbar-tooltip-body andromeda-taskbar-tooltip-text',
            opacity: 0});
        this._tooltipTextA = textLayer();
        this._tooltipTextB = textLayer();
        this._tooltipTextBox.add_child(this._tooltipTextA);
        this._tooltipTextBox.add_child(this._tooltipTextB);
        this._tooltipMorphIncoming = null;
        this._tooltipMorphSerial = 0;
        this._tooltipShownButton = null;
        this._tooltipArrow = new St.DrawingArea();
        this._tooltip.add_child(this._tooltipLabel);
        this._tooltip.add_child(this._tooltipTextBox);
        this._tooltip.add_child(this._tooltipArrow);
        this._tooltipLabel.connectObject('style-changed', () => this._tooltipArrow.queue_repaint(), this);
        this._tooltipArrow.connectObject('repaint', () => {
            const cr = this._tooltipArrow.get_context();
            const [width, height] = this._tooltipArrow.get_surface_size();
            const color = this._tooltipLabel.get_theme_node().get_background_color();
            cr.setSourceRGBA(color.red / 255, color.green / 255, color.blue / 255, color.alpha / 255);
            // Side arrows run SIDE_ARROW_OVERLAP into the pill: its short side is a semicircle,
            // which curves away from a straight base above and below the center (hairline gap).
            const overlap = width - height;
            if (this._tooltipEdge === 'left') {
                cr.moveTo(width, 0);
                cr.lineTo(width, height);
                cr.lineTo(width - overlap, height);
                cr.lineTo(0, height / 2);
                cr.lineTo(width - overlap, 0);
            } else if (this._tooltipEdge === 'right') {
                cr.moveTo(0, 0);
                cr.lineTo(0, height);
                cr.lineTo(overlap, height);
                cr.lineTo(width, height / 2);
                cr.lineTo(overlap, 0);
            } else {
                cr.moveTo(0, 0);
                cr.lineTo(width, 0);
                cr.lineTo(width / 2, height);
            }
            cr.closePath();
            cr.fill();
            cr.$dispose();
        }, this);
        Main.layoutManager.addTopChrome(this._tooltip);
        this._previews = new TaskbarPreviews(resumeAttention => {
            this.syncVisibility();
            if (this._attentionWindows.size) {
                const button = this._previews.button;
                if (button)
                    button._bar._syncAttention();
                if (resumeAttention)
                    this.queueApps();
            }
        });
        this._enableAttention();
        this._enableNotificationDots();
        this._enableShortcutNumbers();
        this._enableLaunchFeedback();
        this._windowSizes = new WindowSizeStore(this._tracker);
        this._windowSizes.enable();
        this._releaseLaunchShadows = prepareLaunchShadows();
        this._favorites.connectObject('changed', () => this.queueApps(), this);
        this._appSystem.connectObject('app-state-changed', (_system, app) => {
            this._launchAppStateChanged(app);
            this._appStateChanged(app);
        },
            'installed-changed', () => {
                this._queueNotificationDots(true);
                this.queueApps();
            }, this);
        this._tracker.connectObject('notify::focus-app', () => this.queueApps(), this);
        this._playerWindowsChanged = false;
        this._windowParents = new WindowParentWatch(window => {
            const hidden = isHiddenPlayerWindow(window);
            if (hidden)
                this._clearAttention(window);
            else if (this._attentionWindows.has(window))
                this._syncAttention();
            for (const bar of this._bars) {
                if (hidden)
                    bar._untrackWindow(window);
                else if (!bar._alwaysShow)
                    bar._trackWindow(window);
            }
            // A player can leave the running list while the shelf is covered.
            this._playerWindowsChanged ||= hidden;
            this._previews._queueSync();
            this.queueApps();
            this.queueIconGeometry();
        });
        for (const window of global.display.list_all_windows()) {
            this._windowParents.watch(window);
            this._windowSizes.watch(window);
        }
        global.display.connectObject('window-created', (_display, window) => {
            this._windowParents.watch(window);
            this._windowSizes.watch(window);
            this._watchLaunchWindow(window);
            this.queueApps();
            this.queueIconGeometry();
        }, 'window-entered-monitor', () => this.queueIconGeometry(),
        'window-left-monitor', () => this.queueIconGeometry(),
        'in-fullscreen-changed', () => {
            if (this._launchCard?.monitor.inFullscreen)
                this._launchCard.finish();
            this._launchWindowMotion.finishFullscreen();
            for (const bar of this._bars) {
                if (bar._monitor.inFullscreen) {
                    bar._finishAlignmentSlide();
                    this._stopBarLaunchHops(bar);
                }
                if (this._shortcutNumbersShown || bar._monitor.inFullscreen)
                    bar.syncShortcutNumbers();
            }
            this.queueIconGeometry();
            this.syncVisibility();
            for (const bar of this._bars)
                bar._syncAttention();
            this._previews.syncAttention();
        },
        'workareas-changed', () => {
            this.queueApps();
            for (const bar of this._bars) {
                if (bar._showTitles && bar._dropSlot)
                    bar._queueOverflow();
            }
        }, this);
        // An open menu's modal grab hides presses from the bar, so see them first.
        this._menuPressFilter = Clutter.Event.add_filter(null, event => this._switchMenuOnPress(event));
        Main.layoutManager.connectObject('monitors-changed', () => {
            this._resetLaunchCard();
            // The rebuild syncs the new bars before later monitors-changed handlers run.
            this._extension._features.get('burn-in-shift')?.monitorLayoutChanged();
            this._rebuild(null, true);
        },
            'startup-complete', () => {
                this._restoreStartupOverview();
                this.syncVisibility();
            }, this);
        sessionExit.acquire(this);
        // Read after acquire(): it ends an exit that was canceled while no feature held it,
        // and that signal comes before this feature listens.
        this._endingSession = sessionExit.ending;
        sessionExit.connectObject('session-exit-motion', (_exit, ending) => {
            this._endingSession = ending;
            if (ending) {
                this._clearLaunchFeedback();
                this._drawer()?.close(false);
                this.hideTooltip();
                this.closeMenus();
                for (const bar of this._bars)
                    bar.deskPill.queueSnap();
            }
            this.syncVisibility();
        }, this);
        this._themeContext.connectObject('notify::scale-factor', () => {
            this._resetLaunchCard();
            this._rebuild(null, true);
        },
            // Large Text changes the desk pill's label width.
            'changed', () => this._queueDeskPills(), this);
        let alignmentOrigins = null;
        // Also run ahead of its later by _flushLayout(); _rebuild() removes the later.
        this._runRebuild = () => {
            const previous = alignmentOrigins;
            alignmentOrigins = null;
            this._rebuild(previous);
        };
        const queueRebuild = origins => {
            // A switch can change this inside menu dispatch; rebuild afterwards.
            if (!this._rebuildLater || alignmentOrigins)
                alignmentOrigins = origins;
            if (!this._rebuildLater) {
                this._rebuildLater = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
                    this._rebuildLater = 0;
                    this._runRebuild();
                    return GLib.SOURCE_REMOVE;
                });
            }
        };
        const rebuild = () => queueRebuild(null);
        this._settings.connectObject('changed::taskbar-always-show', rebuild,
            'changed::taskbar-window-titles', () => {
                if (taskbarEdge(this._settings) === 'bottom')
                    rebuild();
            },
            'changed::taskbar-centered', () => {
                this._alignmentChangePending = true;
                // Capture before the next frame can advance an interrupted slide.
                const centered = this._settings.get_boolean('taskbar-centered');
                const origins = new Map();
                for (const bar of this._bars) {
                    if (bar._centered === centered && !bar._alignmentTimeline)
                        continue;
                    const origin = bar._alignmentOrigin();
                    if (origin)
                        origins.set(bar.monitorIndex, origin);
                }
                queueRebuild(origins);
            },
            'changed::taskbar-position', rebuild,
            'changed::minimize-effect', () => this._syncMinimizeEffect(this._settings.get_string('minimize-effect')),
            'changed::bar-size', () => {
                this._sizeChangePending = true;
                rebuild();
            },
            'changed::app-icon-circles', () => this._syncIconCircles(),
            'changed::app-icon-shape', () => this._syncIconCircles(),
            'changed::themed-icons', () => this._syncIconCircles(),
            'changed::taskbar-desk-pill-always-show', () => this._queueDeskPills(),
            'changed::taskbar-desk-pill-show-name', () => this._queueDeskPills(),
            'changed::desks-enabled', () => this._queueDeskPills(), this);
        connectShellStyle(() => this._syncStyle(), this);
        Main.sessionMode.connectObject('updated', () => {
            this._syncSession();
            if (!this._canShowLaunchFeedback())
                this._clearLaunchFeedback();
            if (!Main.sessionMode.hasOverview || !this.interactive)
                this._hideShortcutNumbers();
            this._queueNotificationDots();
        }, this);
        this._controls._stateAdjustment.connectObject('notify::value', () => this.syncVisibility(), this);
        const beginOverviewDrag = () => {
            this._overviewDragging = true;
            this.hideTooltip();
        };
        const endOverviewDrag = () => {
            this._overviewDragging = false;
            this.clearDropTargets();
        };
        Main.overview.connectObject('showing', () => {
            this._dismissLaunchCard();
            // Sync before hiding tooltips or updating the launcher, which can reveal stashed bars.
            this._syncDeskPills();
            this.hideTooltip();
            this.syncVisibility();
        },
            'item-drag-begin', beginOverviewDrag,
            'window-drag-begin', beginOverviewDrag,
            'item-drag-end', endOverviewDrag,
            'window-drag-end', endOverviewDrag,
            'item-drag-cancelled', () => this.clearDropTargets(),
            'window-drag-cancelled', () => this.clearDropTargets(),
            'hiding', () => {
                this._syncDeskPills();
                this.hideTooltip();
                this.closeMenus();
                this.syncVisibility();
            }, 'hidden', () => this.syncVisibility(), this);
        global.window_group.connectObject('notify::visible', () => {
            for (const bar of this._bars) {
                if (bar._monitor.inFullscreen && bar._attentionHeld)
                    bar._syncAttention();
            }
        }, this);
        this._dragMonitor = {dragMotion: event => {
            for (const bar of this._bars) {
                if (bar._dropPositionIndex !== null &&
                    (!event.targetActor || !bar.contains(event.targetActor)))
                    bar.clearDrop();
            }
            return DND.DragMotionResult.CONTINUE;
        }};
        DND.addDragMonitor(this._dragMonitor);
        this._syncSession();
        this._overrideWorkspaceSwitcher();
        this._rebuild();
        this.syncVisibility();
        this._touchSwipe = new TouchOverviewSwipe(this);
        this._touchSwipe.enable();
        // WindowManager connected a bound method, so replacing it cannot intercept
        // the signal. Its first minimize handler is the stock one.
        this._stockMinimizeId = GObject.signal_handler_find(global.window_manager, {signalId: 'minimize'});
        if (this._stockMinimizeId) {
            GObject.signal_handler_block(global.window_manager, this._stockMinimizeId);
            global.window_manager.connectObject('minimize', (shellwm, actor) =>
                this._minimizeWindow(shellwm, actor),
            'kill-window-effects', (shellwm, actor) => this._finishMinimize(shellwm, actor), this);
        } else {
            console.warn('Andromeda taskbar: no stock minimize handler found; keeping GNOME\'s minimize effect');
        }
        this._syncMinimizeEffect(this._settings.get_string('minimize-effect'));
    }

    _enableAttention() {
        this._attentionWindows = new Set();
        this._attentionApps = new Map();
        this._attentionRequests = new WeakMap();
        const request = (_display, window) => {
            if (!this._attentionEnabled || !this._watchAttention(window))
                return;
            this._indexAttentionApps();
            for (const bar of this._bars)
                bar.queueAttention(window);
            this._previews.syncAttention();
            this.queueApps();
        };
        global.display.connectObject('window-demands-attention', request, 'window-marked-urgent', request,
            'notify::focus-window', () => this._pruneAttention(), this);
        this._settings.connectObject('changed::taskbar-attention', () => this._resetAttention(), this);
        this._resetAttention();
    }

    _resetAttention() {
        this._disconnectAttentionWindows();
        this._attentionEnabled = this._settings.get_boolean('taskbar-attention');
        if (this._attentionEnabled) {
            for (const window of global.display.list_all_windows()) {
                if (window.demands_attention || window.urgent)
                    this._watchAttention(window);
            }
        }
        for (const bar of this._bars)
            bar._attentionPending.clear();
        this._syncAttention();
    }

    _watchAttention(window) {
        const waiting = this._attentionWindows;
        const focus = global.display.focus_window;
        if (waiting.has(window) || window.skip_taskbar || isHiddenPlayerWindow(window) ||
            window === focus || window.find_root_ancestor() === focus ||
            ![Meta.WindowType.NORMAL, Meta.WindowType.DIALOG, Meta.WindowType.MODAL_DIALOG].includes(window.get_window_type()))
            return false;
        waiting.add(window);
        const stateChanged = () => {
            if (window.skip_taskbar || (!window.demands_attention && !window.urgent))
                this._clearAttention(window);
        };
        window.connectObject('notify::demands-attention', stateChanged, 'notify::urgent', stateChanged,
            'notify::skip-taskbar', stateChanged, 'unmanaged', () => this._clearAttention(window), waiting);
        return true;
    }

    _pruneAttention() {
        const focus = global.display.focus_window;
        if (!focus)
            return;
        let changed = false;
        for (const window of this._attentionWindows) {
            if (window !== focus && window.find_root_ancestor() !== focus)
                continue;
            this._attentionWindows.delete(window);
            window.disconnectObject(this._attentionWindows);
            changed = true;
        }
        if (changed)
            this._syncAttention();
    }

    _clearAttention(window) {
        if (!this._attentionWindows.delete(window))
            return;
        window.disconnectObject(this._attentionWindows);
        this._syncAttention();
    }

    _disconnectAttentionWindows() {
        for (const window of this._attentionWindows)
            window.disconnectObject(this._attentionWindows);
        this._attentionWindows.clear();
    }

    _attentionApp(window) {
        return getWindowApp(window.find_root_ancestor());
    }

    _indexAttentionApps() {
        this._attentionApps.clear();
        // Insertion order leaves the latest request as each app's click target.
        for (const window of this._attentionWindows) {
            const app = this._attentionApp(window);
            if (app)
                this._attentionApps.set(app.get_id(), window);
        }
    }

    _syncAttention() {
        this._indexAttentionApps();
        for (const bar of this._bars)
            bar._syncAttention();
        this._previews.syncAttention();
    }

    attentionWindow(app) {
        return this._attentionApps.get(app.get_id());
    }

    activateAttentionWindow(window) {
        if (!this.interactive || !this._attentionWindows.has(window))
            return;
        this.hideTooltip();
        Main.activateWindow(window);
        Main.overview.hide();
    }

    _enableNotificationDots() {
        this._notificationSources = new Set();
        this._seenTaskbarNotifications = new WeakSet();
        this._taskbarNotificationRemovals = new WeakMap();
        this._notificationDotIdle = 0;
        this._notificationCountsDirty = true;
        this._notificationSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'});
        this._notificationA11ySettings = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.interface'});
        const stopGlows = () => {
            for (const bar of this._bars)
                bar._stopNotificationGlows();
        };
        const queue = () => {
            const {dotShown, animations, reducedMotion, highContrast} = this._notificationGlowSettings();
            if (!dotShown || !animations || reducedMotion || highContrast)
                stopGlows();
            this._queueNotificationDots();
        };
        this._notificationSettings.connectObject('changed::show-banners', queue, this);
        this._settings.connectObject('changed::taskbar-notification-dots', queue, 'changed::focus-end-time', queue, this);
        // Both edges invalidate pending arrivals. Rebuilding the theme doesn't change dot counts.
        this._notificationA11ySettings.connectObject('changed::high-contrast', stopGlows, this);
        St.Settings.get().connectObject('notify::enable-animations', queue, 'notify::reduced-motion', queue,
            'notify::high-contrast', stopGlows, this);
        Main.messageTray.connectObject('source-added', (tray, source) => {
            // An earlier source-added handler (spec 72's ready blocker) may already have destroyed it.
            if (!tray.contains(source) || this._notificationSources.has(source))
                return;
            this._watchNotificationSource(source);
            this._queueNotificationDots(true);
        }, 'source-removed', (_tray, source) => this._unwatchNotificationSource(source), this);
        for (const source of Main.messageTray.getSources())
            this._watchNotificationSource(source);
        this._syncNotificationDots();
    }

    _enableShortcutNumbers() {
        this._shortcutNumbersShown = false;
        this._shortcutNumberTimeout = 0;
        this._shortcutNumbersCancelled = false;
        this._shortcutSuperDown = this._superModifierDown();
        this._shortcutNumberBindings = new Gio.Settings({schema_id: 'org.gnome.shell.keybindings'});
        this._shortcutNumberBindings.connectObject('changed', () => {
            if (this._shortcutNumbersShown)
                this._syncShortcutNumbers();
        }, this);
        this._shortcutKeymap = global.stage.context.get_backend().get_default_seat().get_keymap();
        this._shortcutKeymap.connectObject('state-changed', () => this._shortcutSuperChanged(), this);
        global.display.connectObject('grab-op-begin', () => this._shortcutGrabBegan(), this);
        // pushModal sets the action mode before it moves key focus: Super+S opening Quick Settings mid-hold.
        global.stage.connectObject('notify::key-focus', () => {
            if (this._shortcutNumbersShown && !this._shortcutNumbersAllowed())
                this._setShortcutNumbersShown(false);
        }, this);
        this._settings.connectObject('changed::taskbar-shortcut-numbers', settings => {
            if (!settings.get_boolean('taskbar-shortcut-numbers'))
                this._hideShortcutNumbers();
        }, this);
    }

    _superModifierDown() {
        return Boolean(global.get_pointer()[2] & (Clutter.ModifierType.MOD4_MASK | Clutter.ModifierType.SUPER_MASK));
    }

    _shortcutSuperChanged() {
        const down = this._superModifierDown();
        if (down === this._shortcutSuperDown)
            return;
        this._shortcutSuperDown = down;
        if (!down) {
            this._hideShortcutNumbers();
            return;
        }
        this._shortcutNumbersCancelled = false;
        if (!this._settings.get_boolean('taskbar-shortcut-numbers') || !this._shortcutNumbersAllowed())
            return;
        this._shortcutNumberTimeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, SHORTCUT_NUMBER_HOLD, () => {
            this._shortcutNumberTimeout = 0;
            if (!this._shortcutNumbersCancelled && this._shortcutNumbersAllowed())
                this._setShortcutNumbersShown(true);
            return GLib.SOURCE_REMOVE;
        });
    }

    // Stock switch-to-application-N runs only in NORMAL | OVERVIEW, so an open menu or dialog shows none.
    _shortcutNumbersAllowed() {
        return Main.sessionMode.hasOverview && this.interactive &&
            Boolean(Main.actionMode & (Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW));
    }

    _shortcutGrabBegan() {
        if (this._shortcutSuperDown) {
            this._shortcutNumbersCancelled = true;
            this._setShortcutNumbersShown(false);
        }
    }

    _hideShortcutNumbers() {
        if (this._shortcutNumberTimeout) {
            GLib.source_remove(this._shortcutNumberTimeout);
            this._shortcutNumberTimeout = 0;
        }
        this._setShortcutNumbersShown(false);
    }

    _setShortcutNumbersShown(shown) {
        if (this._shortcutNumbersShown === shown)
            return;
        this._shortcutNumbersShown = shown;
        this._syncShortcutNumbers();
        this.syncVisibility();
    }

    _syncShortcutNumbers() {
        for (const bar of this._bars)
            bar.syncShortcutNumbers();
    }

    _watchNotificationSource(source) {
        this._notificationSources.add(source);
        const removed = this._taskbarNotificationRemovals.get(source) ?? new Map();
        this._taskbarNotificationRemovals.set(source, removed);
        const queue = () => this._queueNotificationDots(true);
        const watch = (notification, added = false) => {
            const seen = this._seenTaskbarNotifications.has(notification);
            const {notifications} = source;
            this._seenTaskbarNotifications.add(notification);
            if (notifications.includes(notification))
                notification.connectObject('notify::title', queue,
                    'notify::body', queue, this);
            if (taskbarNotificationArrived(notification, {added, seen, notifications, removed, now: GLib.get_monotonic_time()}))
                this._queueNotificationGlows(source);
        };
        source.connectObject('notification-added', (_source, notification) => {
            queue();
            watch(notification, true);
        }, 'notification-removed', (_source, notification) => {
            rememberTaskbarNotificationRemoval(removed, notification.id, GLib.get_monotonic_time());
            notification.disconnectObject(this);
            queue();
        }, 'destroy', () => this._unwatchNotificationSource(source), this);
        for (const notification of source.notifications)
            watch(notification);
    }

    _notificationHighContrast() {
        // The preference can change before St has propagated the new theme.
        return this._notificationA11ySettings.get_boolean('high-contrast') || St.Settings.get().high_contrast;
    }

    _notificationGlowSettings() {
        const st = St.Settings.get();
        // The arrival contributes a count before the coalesced recount runs.
        return {
            dotShown: taskbarDotShown(1, this._settings.get_boolean('taskbar-notification-dots'),
                this._notificationSettings.get_boolean('show-banners'), this._settings.get_int64('focus-end-time')),
            animations: st.enable_animations,
            reducedMotion: st.reducedMotion === St.ReducedMotion.REDUCE,
            highContrast: this._notificationHighContrast(),
        };
    }

    _queueNotificationGlows(source) {
        if (!this._enabled || !this.interactive || this._rebuilding || Main.layoutManager._startingUp)
            return;
        const system = this._appSystem;
        const id = notificationSourceAppId(source, appId => system.lookup_app(appId), app => currentApp(app, system));
        if (!id)
            return;
        const focusedApp = currentApp(getWindowApp(global.display.focus_window), system);
        const state = {...this._notificationGlowSettings(), focused: focusedApp?.get_id() === id};
        for (const bar of this._bars) {
            for (const button of bar._allButtons()) {
                if (currentApp(button.app, system).get_id() === id)
                    button.queueNotificationGlow(state);
            }
        }
    }

    _unwatchNotificationSource(source) {
        if (!this._notificationSources.delete(source))
            return;
        source.disconnectObject(this);
        for (const notification of source.notifications)
            notification.disconnectObject(this);
        this._queueNotificationDots(true);
    }

    _queueNotificationDots(recount = false) {
        if (!this._enabled)
            return;
        this._notificationCountsDirty ||= recount;
        if (this._notificationDotIdle)
            return;
        this._notificationDotIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._notificationDotIdle = 0;
            this._syncNotificationDots();
            return GLib.SOURCE_REMOVE;
        });
    }

    _syncNotificationDots() {
        if (this._notificationCountsDirty) {
            const system = this._appSystem;
            this._notificationCounts = taskbarNotificationCounts(this._notificationSources,
                id => system.lookup_app(id), app => currentApp(app, system));
            this._notificationCountsDirty = false;
        }
        this._notificationDotEnabled = this._settings.get_boolean('taskbar-notification-dots');
        this._showBanners = this._notificationSettings.get_boolean('show-banners');
        this._focusEndTime = this._settings.get_int64('focus-end-time');
        const highContrast = this._notificationHighContrast();
        for (const bar of this._bars) {
            for (const button of [...bar._allButtons(), ...bar._removingButtons.values()]) {
                button.syncNotificationDot();
                button.playNotificationGlow(highContrast);
            }
        }
    }

    notificationDotCount(id) {
        const launch = this._launchFeedback.get(id);
        if (launch?.temporary && !launch.mappedWindow)
            return 0;
        const count = this._notificationCounts.get(id) ?? 0;
        return this._enabled && this.interactive &&
            taskbarDotShown(count, this._notificationDotEnabled, this._showBanners, this._focusEndTime) ? count : 0;
    }

    _disableNotificationDots() {
        for (const bar of this._bars)
            bar._stopNotificationGlows();
        Main.messageTray.disconnectObject(this);
        for (const source of this._notificationSources)
            this._unwatchNotificationSource(source);
        this._notificationSettings.disconnectObject(this);
        this._notificationSettings = null;
        this._notificationA11ySettings.disconnectObject(this);
        this._notificationA11ySettings = null;
        St.Settings.get().disconnectObject(this);
        if (this._notificationDotIdle)
            GLib.Source.remove(this._notificationDotIdle);
        this._notificationDotIdle = 0;
        this._notificationCounts.clear();
        this._seenTaskbarNotifications = null;
        this._taskbarNotificationRemovals = null;
    }

    confirmEmptyTrash() {
        if (!this._enabled || !isUserSession(Main.sessionMode))
            return null;
        const request = this._trashRequest;
        if (request?.dialog) {
            request.dialog.open();
            return request;
        }
        this._trashRequest = confirmEmptyTrash({cancellable: this._trashCancellable});
        return this._trashRequest;
    }

    _syncIconCircles() {
        const enabled = this._settings.get_boolean('app-icon-circles');
        const shape = this._settings.get_string('app-icon-shape');
        setIconCircles(enabled);
        setIconShape(shape);
        setThemedIcons(this._settings.get_boolean('themed-icons'));
        for (const bar of this._bars) {
            for (const button of [...bar._allButtons(), ...bar._removingButtons.values()])
                button._syncIconShape(enabled, shape);
        }
        if (this._bars.length)
            this.queueIconGeometry();
    }

    _minimizeWindow(shellwm, actor) {
        const window = actor.meta_window;
        // The icon waited for this signal to know which effect runs.
        if (this._lampSelected)
            this.queueApps();
        if (isHiddenPlayerWindow(window)) {
            shellwm.completed_minimize(actor);
            return;
        }
        const settings = St.Settings.get();
        if (!this._enabled || !settings.enable_animations || settings.reducedMotion === St.ReducedMotion.REDUCE) {
            Main.wm._minimizeWindow(shellwm, actor);
            return;
        }
        const types = [Meta.WindowType.NORMAL, Meta.WindowType.MODAL_DIALOG, Meta.WindowType.DIALOG];
        if (!Main.wm._shouldAnimateActor(actor, types)) {
            shellwm.completed_minimize(actor);
            return;
        }

        actor.remove_all_transitions();
        actor.set_scale(1, 1);
        actor.set_opacity(255);
        actor.set_pivot_point(0, 0);

        // This can sync the icons before the lamp below is registered.
        this._landingWindow = this._lampSelected ? window : null;
        let bar = null;
        try {
            bar = this._refreshIconGeometry(window);
        } catch (error) {
            // Mutter waits for this minimize to complete, so go on with the icon's last place.
            console.error(`Andromeda taskbar: icon position failed: ${error.message}\n${error.stack}`);
        }
        this._landingWindow = null;
        // GNOME's effect flies to the icon too, so it runs after the refresh.
        if (this._settings.get_string('minimize-effect') === 'gnome') {
            Main.wm._minimizeWindow(shellwm, actor);
            return;
        }
        Main.wm._minimizing.add(actor);
        const [hasIcon, geometry] = window.get_icon_geometry();
        const frame = window.get_frame_rect();
        if (this._lampSelected && hasIcon) {
            const interrupted = this._takeInterruptedLamp(actor);
            const sheet = interrupted?.sheet ?? this._lampSheet(bar, frame, geometry);
            if (sheet) {
                this._pourWindow(shellwm, actor, sheet, interrupted?.progress ?? 0, 1);
                return;
            }
        }
        if (this._lampSelected)
            this.queueApps();
        const buffer = window.get_buffer_rect();
        const dx = frame.x - buffer.x;
        const dy = frame.y - buffer.y;
        const {x, y, width, height} = frame;
        const duration = hasIcon ? 250 : 200;
        const scale = hasIcon ? 0.2 : 0.97;
        const xDest = hasIcon ? geometry.x + geometry.width / 2 - 0.2 * width / 2
            : x + 0.03 * width / 2;
        const yDest = hasIcon ? geometry.y - 0.2 * height - 10
            : y + 0.03 * height / 2 + 12;
        const fade = cubicBezier(...STANDARD_ACCELERATE);
        const position = cubicBezier(...(hasIcon ? [0.3, 0, 0.8, 0.15] : [0.3, 0, 1, 1]));
        // One actor-owned transition lets stock kill-window-effects stop us too.
        // Scale, position and the companion fade use M3 curves.
        const transition = new Clutter.PropertyTransition({property_name: 'scale-y',
            duration: adjustAnimationTime(motionTime(duration)), progress_mode: Clutter.AnimationMode.CUBIC_BEZIER,
            remove_on_complete: true,
            interval: new Clutter.Interval({value_type: Clutter.Actor.find_property('scale-y').value_type})});
        setTimelineBezier(transition, ...STANDARD_ACCELERATE);
        transition.set_from(1);
        transition.set_to(scale);
        transition.connectObject('new-frame', () => {
            const t = Math.min(1, transition.get_elapsed_time() / transition.duration);
            const s = 1 + (scale - 1) * transition.get_progress();
            const p = position(t);
            actor.scale_x = s;
            // Convert the animated frame origin to the buffer origin at *this*
            // scale. Interpolating actor endpoints alone bends the frame path
            // because CSD margins would use the position curve instead of scale.
            actor.set_position(x + (xDest - x) * p - dx * s,
                y + (yDest - y) * p - dy * s);
            if (!hasIcon)
                actor.opacity = Math.round(255 * (1 - fade(t * duration / 100)));
        }, this);
        this._startWindowTransition(shellwm, actor, {transition, hasIcon, lamp: null, restoring: false});
    }

    // Runs a minimize, or Magic Lamp's restore, and finishes it once however it ends.
    _startWindowTransition(shellwm, actor, animation) {
        Object.assign(animation, {paintId: 0, later: 0, working: false});
        const {transition, lamp, restoring} = animation;
        const running = restoring ? Main.wm._unminimizing : Main.wm._minimizing;
        this._minimizeTransitions.set(actor, animation);
        const fail = error => {
            console.error(`Andromeda taskbar: window animation failed: ${error.message}\n${error.stack}`);
            this._finishMinimize(shellwm, actor);
        };
        animation.destroyId = actor.connect('destroy', () => this._finishMinimize(shellwm, actor, true));
        // As in Shell's ease(), removal is a completion path too: a paused
        // transition can be removed without emitting Timeline::stopped.
        animation.removedId = actor.connect('transition-removed', (_actor, removed) => {
            if (removed === transition)
                this._finishMinimize(shellwm, actor);
        });
        transition.connectObject('stopped', () => this._finishMinimize(shellwm, actor), this);
        // The sheet bends the window from its first frame, so whoever ends the animation before
        // its clock starts has to find the transition too.
        if (lamp) {
            try {
                lamp.pour(actor, animation.sheet, actor.meta_window.get_buffer_rect());
                lamp.setProgress(animation.progress);
                actor.show();
                actor.add_transition('andromeda-lamp', transition);
                transition.pause();
            } catch (error) {
                fail(error);
                return;
            }
        }
        // Paint the untransformed window once before starting its clock, then
        // leave the paint stack before installing the transition.
        animation.paintId = global.stage.connect('after-paint', () => {
            global.stage.disconnect(animation.paintId);
            animation.paintId = 0;
            animation.later = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
                animation.later = 0;
                if (running.has(actor)) {
                    // A hand-installed transition bypasses Shell's ease() work
                    // accounting. Keep the compositor and JS runtime animating
                    // until the final frame or an interrupted completion.
                    global.compositor.disable_unredirect();
                    global.begin_work();
                    animation.working = true;
                    try {
                        if (lamp)
                            transition.start();
                        else
                            actor.add_transition('scale-y', transition);
                    } catch (error) {
                        fail(error);
                    }
                } else {
                    this._finishMinimize(shellwm, actor);
                }
                return GLib.SOURCE_REMOVE;
            });
        });
        global.stage.queue_redraw();
    }

    _finishMinimize(shellwm, actor, destroyed = false) {
        const animation = this._minimizeTransitions.get(actor);
        if (!animation)
            return;
        this._minimizeTransitions.delete(actor);
        if (animation.paintId)
            global.stage.disconnect(animation.paintId);
        if (animation.later)
            global.compositor.get_laters().remove(animation.later);
        actor.disconnect(animation.destroyId);
        if (animation.removedId)
            actor.disconnect(animation.removedId);
        animation.transition.disconnectObject(this);
        if (animation.working) {
            global.compositor.enable_unredirect();
            global.end_work();
        }
        if (animation.lamp)
            this._finishLamp(actor, animation, destroyed);
        // Stock kill-window-effects deletes from _minimizing before removing
        // transitions. In that case it already owns completion and actor reset.
        if (animation.restoring) {
            if (!destroyed)
                Main.wm._unminimizeWindowDone(shellwm, actor);
            else if (Main.wm._unminimizing.delete(actor))
                shellwm.completed_unminimize(actor);
        } else if (destroyed) {
            if (Main.wm._minimizing.delete(actor))
                shellwm.completed_minimize(actor);
        } else {
            // Stock unminimize only fades monitor-sized windows, so return our
            // moved actor to its buffer origin before completing the minimize.
            const buffer = actor.meta_window.get_buffer_rect();
            actor.set_position(buffer.x, buffer.y);
            if (Main.wm._minimizing.has(actor))
                Main.wm._minimizeWindowDone(shellwm, actor);
        }
    }

    // Shrink and GNOME keep the stock restore, so only Magic Lamp takes over unminimize.
    _syncMinimizeEffect(effect) {
        const selected = effect === 'magic-lamp' && this._stockMinimizeId > 0;
        if (selected === this._lampSelected)
            return;
        this._lampSelected = selected;
        if (selected) {
            this._stockUnminimizeId = GObject.signal_handler_find(global.window_manager, {signalId: 'unminimize'});
            if (this._stockUnminimizeId) {
                GObject.signal_handler_block(global.window_manager, this._stockUnminimizeId);
                this._unminimizeId = global.window_manager.connect('unminimize', (shellwm, actor) =>
                    this._unminimizeWindow(shellwm, actor));
            } else {
                console.warn('Andromeda taskbar: no stock unminimize handler found; keeping GNOME\'s restore effect');
            }
            return;
        }
        this._idleLamp = null;
        if (this._stockUnminimizeId) {
            global.window_manager.disconnect(this._unminimizeId);
            GObject.signal_handler_unblock(global.window_manager, this._stockUnminimizeId);
        }
        this._unminimizeId = 0;
        this._stockUnminimizeId = 0;
    }

    _unminimizeWindow(shellwm, actor) {
        const window = actor.meta_window;
        const settings = St.Settings.get();
        const interrupted = this._takeInterruptedLamp(actor);
        const [hasIcon, geometry] = window.get_icon_geometry();
        const animate = hasIcon && !isHiddenPlayerWindow(window) && settings.enable_animations &&
            settings.reducedMotion !== St.ReducedMotion.REDUCE;
        // Restore can start inside a click on the taskbar, so don't rebuild it here as minimize does.
        const sheet = animate ? interrupted?.sheet ??
            this._lampSheet(this._windowBar(window.get_monitor()), window.get_frame_rect(), geometry) : null;
        if (!sheet) {
            Main.wm._unminimizeWindow(shellwm, actor);
            return;
        }
        const types = [Meta.WindowType.NORMAL, Meta.WindowType.MODAL_DIALOG, Meta.WindowType.DIALOG];
        if (!Main.wm._shouldAnimateActor(actor, types)) {
            shellwm.completed_unminimize(actor);
            return;
        }
        // GNOME's own minimize, used while animations were off, leaves the actor at the icon.
        const buffer = window.get_buffer_rect();
        actor.remove_all_transitions();
        actor.set_position(buffer.x, buffer.y);
        actor.set_scale(1, 1);
        actor.set_opacity(255);
        actor.set_pivot_point(0, 0);
        Main.wm._unminimizing.add(actor);
        this._pourWindow(shellwm, actor, sheet, interrupted?.progress ?? 1, 0);
    }

    _lampSheet(bar, frame, icon) {
        const monitor = Main.layoutManager.monitors[bar?.monitorIndex];
        return monitor ? lampSheet({edge: bar._edgeName, monitor, frame, icon}) : null;
    }

    // Progress 0 is the window at rest, 1 is all of it in the icon.
    _pourWindow(shellwm, actor, sheet, from, to) {
        const lamp = this._idleLamp ?? new LampEffect();
        this._idleLamp = null;
        const transition = new Clutter.TransitionGroup({remove_on_complete: true,
            duration: Math.max(1, adjustAnimationTime(motionTime(LAMP_DURATION * Math.abs(to - from))))});
        const animation = {transition, lamp, sheet, progress: from, restoring: to === 0, hasIcon: true};
        transition.connectObject('new-frame', () => {
            animation.progress = from + (to - from) * Math.min(1, transition.get_elapsed_time() / transition.duration);
            lamp.setProgress(animation.progress);
        }, this);
        this._startWindowTransition(shellwm, actor, animation);
    }

    _finishLamp(actor, {lamp, sheet, progress, restoring}, destroyed) {
        lamp.release();
        // The icon waited for the window to land.
        this.queueApps();
        if (!this._lampSelected)
            return;
        this._idleLamp ??= lamp;
        if (destroyed || progress === (restoring ? 0 : 1))
            return;
        // Mutter stops a window that turns back and starts it the other way in the same frame.
        this._dropInterruptedLamp();
        this._interruptedLamp = {actor, sheet, progress,
            later: global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
                this._interruptedLamp = null;
                return GLib.SOURCE_REMOVE;
            })};
    }

    _takeInterruptedLamp(actor) {
        const interrupted = this._interruptedLamp;
        if (interrupted?.actor !== actor)
            return null;
        this._dropInterruptedLamp();
        return interrupted;
    }

    _dropInterruptedLamp() {
        if (this._interruptedLamp)
            global.compositor.get_laters().remove(this._interruptedLamp.later);
        this._interruptedLamp = null;
    }

    // A window that still has to pour into its icon isn't minimized yet as far as the taskbar shows.
    windowLanded(window) {
        if (!window.minimized || window === this._landingWindow)
            return false;
        const actor = window.get_compositor_private();
        const animation = this._minimizeTransitions.get(actor);
        if (animation)
            return !animation.lamp || animation.restoring;
        // Of several windows minimized together, Mutter starts one at a time.
        return !this._lampSelected || !actor?.visible || Main.wm._minimizing.has(actor);
    }

    _restoreStartupOverview() {
        if (this._startupShowingId)
            Main.overview.disconnect(this._startupShowingId);
        this._startupShowingId = 0;
        if (!this._startupPending)
            return;
        if (isUserSession(Main.sessionMode))
            Main.sessionMode.hasOverview = this._startupHasOverview;
        this._startupHasOverview = undefined;
        this._startupPending = false;
    }

    _drawer() {
        return this._extension._features.get('app-drawer');
    }

    _drawerTracking() {
        return Boolean(this._drawer()?._gesture);
    }

    setLauncherHandler(handler) {
        this._launcherHandler = handler;
        if (!handler)
            this.setLauncherExpanded(false);
        else
            this.syncVisibility();
    }

    setLauncherExpanded(expanded) {
        if (expanded)
            this._extension?._features.get('phone')?.close(false);
        this._launcherExpanded = Boolean(expanded);
        if (this._launcherExpanded && [this._tooltipButton, this._tooltipShownButton]
            .some(button => button && button === button._bar.launcher))
            this.hideTooltip();
        for (const bar of this._bars ?? [])
            bar.launcher.checked = this._launcherExpanded;
        this.syncVisibility();
    }

    syncVisibility() {
        if (!this._enabled || this._rebuilding)
            return;
        this._extension._features.get('fullscreen-front')?.setRevealMonitors('taskbar', this.getRevealMonitors());
        if (this.held && (this._launcherExpanded || this._drawerTracking()))
            this._extension._startupChrome.cancel();
        const launches = [...this._launchFeedback.values()];
        for (const bar of this._bars) {
            bar._launchForced = launches.some(record => record.monitor === null || record.monitor === bar.monitorIndex);
            bar.syncVisibility();
        }
    }

    getRevealMonitors() {
        if (!this._enabled || this._rebuilding)
            return [];
        const previewBar = this._previews?.visible ? this._previews.button?._bar : null;
        return (this._bars ?? []).filter(bar => bar.menuOpen || bar === previewBar).map(bar => bar.monitorIndex);
    }

    menuOpenChanged(open) {
        // Set the taskbar reveal hold before closing the launcher.
        this.syncVisibility();
        if (!open) {
            if (this._attentionWindows.size)
                this.queueApps();
            return;
        }
        if (this._attentionWindows.size)
            this._syncAttention();
        const drawer = this._extension._features.get('app-drawer');
        if (drawer?.isOpen)
            drawer.close();
    }

    get held() {
        return this._extension._startupChrome?.held ?? false;
    }

    prepareStartup() {
        for (const bar of this._bars ?? [])
            bar.show();
    }

    releaseStartup(animate, duration = TASKBAR_STASH_DURATION) {
        this._restoreStartupOverview();
        for (const bar of this._bars ?? []) {
            try {
                if (!bar._alwaysShow &&
                    ((bar._monitor.inFullscreen && global.window_group.visible) || bar._overlapsWindow()))
                    bar._setShown(false, false);
                else
                    bar._setShown(true, animate, duration);
            } catch (error) {
                // One failed entrance must not strand this or another monitor's bar.
                bar.remove_all_transitions();
                bar._hidden = false;
                bar.set({translation_x: 0, translation_y: 0, opacity: 255, visible: true});
                bar._updateInput();
                logError(error);
            }
        }
    }

    getBarRect(monitorIndex) {
        const bar = this._enabled && this._bars.find(candidate => candidate.monitorIndex === monitorIndex);
        // Autohide changes translation only; the stored rect stays at rest.
        return bar ? new Mtk.Rectangle(bar._restingRect) : null;
    }

    getSideRowStart(monitorIndex) {
        const bar = this._enabled && this._bars.find(candidate => candidate.monitorIndex === monitorIndex);
        return bar?._side ? bar._restingRect.y + bar._sideLauncherLead() : null;
    }

    // Observe visibility/translation/allocation without affecting autohide. Bars
    // are direct children of uiGroup, so their stored allocations use stage coordinates.
    getBarActor(monitorIndex) {
        return this._enabled && this.interactive
            ? this._bars.find(bar => bar.monitorIndex === monitorIndex) ?? null : null;
    }

    getPreviewsActor() {
        return this._enabled && this.interactive ? this._previews : null;
    }

    getBottomBarSurface(monitorIndex, workAreaBottom) {
        const bar = this.getBarActor(monitorIndex);
        return bar?._alwaysShow && bar._edgeName === 'bottom' && bar._restingRect.y === workAreaBottom
            ? bar._surface : null;
    }

    _syncSession() {
        this._syncStyle();
        const interactive = isUserSession(Main.sessionMode);
        this._syncPanelInset();
        if (this.interactive === interactive)
            return;
        this.interactive = interactive;
        if (!interactive) {
            this._restoreBarStacking();
            this._cancelDrags();
            this.hideTooltip();
            this.closeMenus();
            for (const bar of this._bars)
                bar.deskPill?.stopGlyphMotion();
        }
        // layout.js:869-872 and _updateRegions(): visibility never removes struts.
        // Keep geometry and chrome registration untouched; the shield covers the bars.
        for (const bar of this._bars) {
            bar.syncShieldStacking();
            bar.setInteractive(interactive);
            bar._syncAttention();
        }
        this._drawer()?.syncStacking();
        if (interactive)
            this.queueApps();
    }

    unlockItems() {
        return this._bars.filter(bar => bar.visible && !bar._hidden).flatMap(bar =>
            [...bar._allButtons()].filter(button => !button._inOverflow && button.visible &&
                !button._overflowed && !button._titleHiding && button._slot.visible && !hasOnlyHiddenPlayerWindows(button.app)));
    }

    _cancelDrags() {
        for (const bar of this._bars) {
            for (const button of [...bar._allButtons(), ...bar._removingButtons.values()]) {
                const draggable = button._draggable;
                if (draggable._grab) {
                    // Shell 51 releases the grab in the snap-back completion.
                    // Finish it before destroying the source and its handlers.
                    if (!draggable._animationInProgress)
                        draggable._cancelDrag(global.get_current_time());
                    draggable._dragActor?.remove_all_transitions();
                }
                button._dragging = false;
            }
        }
        this._dragging = false;
        this._dragEndPending = false;
        this.clearDropTargets(true);
    }

    _rebuild(alignmentOrigins = null, displayChanged = false) {
        if (this._rebuilding)
            return;
        this._touchSwipe?.cancel();
        this._rebuilding = true;
        try {
            this._stopWindowTitleUpdates();
            this._extension._features.get('fullscreen-front')?.setRevealMonitors('taskbar', []);
            if (this._rebuildLater)
                global.compositor.get_laters().remove(this._rebuildLater);
            this._rebuildLater = 0;
            const sizeChanged = displayChanged || this._sizeChangePending;
            const edge = taskbarEdge(this._settings);
            const edgeChanged = this._bars.some(bar => bar._edgeName !== edge);
            const alignmentChanged = this._alignmentChangePending && !sizeChanged && !edgeChanged;
            this._alignmentChangePending = false;
            this._sizeChangePending = false;
            if (sizeChanged || edgeChanged)
                alignmentOrigins = null;
            if (alignmentOrigins?.size) {
                const settings = St.Settings.get();
                if (!settings.enable_animations || settings.reducedMotion === St.ReducedMotion.REDUCE ||
                    adjustAnimationTime(motionTime(ALIGNMENT_DURATION)) <= 0)
                    alignmentOrigins = null;
            }
            const drawer = this._drawer();
            if (drawer && (sizeChanged || edgeChanged || alignmentChanged || drawer._gesture))
                drawer.close(false);
            const runningApps = new Map(this._appSystem.get_running()
                .filter(app => app.state === Shell.AppState.RUNNING).map(app => [app.get_id(), app]));
            for (const id of this._runningApps.keys()) {
                if (!runningApps.has(id) && !this._launchFeedback.has(id))
                    this._runningApps.delete(id);
            }
            // Map.set keeps the launch position of existing app and window IDs.
            for (const [id, app] of runningApps)
                this._runningApps.set(id, app);
            this._clearIconGeometry();
            this.hideTooltip();
            if (sizeChanged || edgeChanged)
                this.closeMenus();
            this._cancelDrags();
            const previous = this._bars;
            const rowFits = new Map();
            if (alignmentChanged) {
                for (const bar of previous) {
                    const sliding = alignmentOrigins?.has(bar.monitorIndex) &&
                        !Main.layoutManager.monitors[bar.monitorIndex]?.inFullscreen;
                    if (bar._edgeName === edge && (bar._titleMode || (sliding && bar._overflowCapacity != null))) {
                        rowFits.set(bar.monitorIndex,
                            {mode: bar._titleMode, desk: bar._titlesDesk, capacity: bar._overflowCapacity});
                    }
                }
            }
            this._bars = [];
            const fullscreenBars = this._extension._features.get('fullscreen-bar-slide');
            for (const bar of previous) {
                fullscreenBars?.finishTaskbarSlideIn(bar);
                bar.destroy();
            }
            if (edge === 'bottom')
                this._restoreBarStacking();
            this._bars = Main.layoutManager.monitors.map(monitor =>
                new Taskbar(this, monitor, monitor.inFullscreen ? null : alignmentOrigins?.get(monitor.index)));
            this._syncWorkspaceSwitcherMargins();
            if (this._bars.some(bar => bar._showTitles))
                this._watchWindowTitles();
            this._syncPanelInset();
            this._drawer()?.syncStacking();
            this._syncStyle();
            this._syncApps(rowFits);
            this.queueApps();
        } finally {
            this._rebuilding = false;
        }
        this._extension._features.get('desks')?._overview?._geometryChanged();
        this._extension._features.get('window-tiling')?.queueTaskbarFillets();
        this._extension._features.get('burn-in-shift')?.syncActors();
        this.syncVisibility();
    }

    _restoreBarStacking() {
        // Back to stock's place, directly below the panel box. Don't restore next to a
        // neighbor remembered at raise time: the drawer and other below-shield actors
        // restack under the raised shield, above the panel box, so that neighbor moves
        // with it and the shield would stay above the top bar on the lock screen.
        // Test the actual order, not only our flag, so a shield left above the panel
        // (by an older restore or another actor) is repaired too.
        // Callers re-sync the bars and the drawer below the shield afterwards.
        this._raisedShield = false;
        const {panelBox, screenShieldGroup: shield} = Main.layoutManager;
        if (panelBox.get_parent() !== Main.uiGroup || shield.get_parent() !== Main.uiGroup)
            return;
        const children = Main.uiGroup.get_children();
        if (children.indexOf(shield) > children.indexOf(panelBox))
            Main.uiGroup.set_child_below_sibling(shield, panelBox);
    }

    queuePanelInset() {
        if (!this._enabled || this._updatingPanelInset || this._panelInsetId)
            return;
        // Shell clears panel.style during overview transitions. Restyle outside
        // that dispatch, and never size actors from allocation notifications.
        this._panelInsetId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._panelInsetId = 0;
            this._syncPanelInset();
            return GLib.SOURCE_REMOVE;
        });
    }

    _syncPanelInset() {
        const {primaryIndex} = Main.layoutManager;
        const sideBars = this._enabled && isUserSession(Main.sessionMode)
            ? this._bars.filter(item => item._side) : [];
        this._extension._features.get('secondary-top-bar')?.syncTaskbarInsets(sideBars);
        const bar = sideBars.find(item => item.monitorIndex === primaryIndex);
        const targets = new Map();
        if (bar) {
            const side = bar._edgeName;
            const rtl = Main.panel.get_text_direction() === Clutter.TextDirection.RTL;
            const start = (side === 'left') !== rtl;
            const box = start ? Main.panel._leftBox : Main.panel._rightBox;
            const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
            const width = bar._restingRect.width / scale;
            const inset = !start && Main.panel.has_style_class_name('andromeda-compact') ? 20 : 24;
            targets.set(Main.panel, `padding-${side}: ${width + 24}px;`);
            // Panel.vfunc_allocate in Shell 51 ignores its theme's content box.
            // The physical edge BoxLayout honors padding for its own children.
            targets.set(box, `padding-${side}: ${width + inset}px;`);
        }
        this._updatingPanelInset = true;
        try {
            for (const [actor, saved] of this._panelInsetStyles) {
                if (targets.has(actor))
                    continue;
                if (actor.get_style() === saved.applied)
                    actor.set_style(saved.original);
                this._panelInsetStyles.delete(actor);
            }
            for (const [actor, padding] of targets) {
                const current = actor.get_style();
                let saved = this._panelInsetStyles.get(actor);
                if (!saved || current !== saved.applied)
                    saved = {original: current};
                saved.applied = saved.original ? `${saved.original.replace(/;?\s*$/, ';')} ${padding}` : padding;
                this._panelInsetStyles.set(actor, saved);
                if (current !== saved.applied)
                    actor.set_style(saved.applied);
            }
        } finally {
            this._updatingPanelInset = false;
        }
    }

    _syncStyle() {
        this._launchCard?.syncStyle();
        const light = wantsLightClass();
        const actors = [...this._bars, this._tooltip, this._previews];
        for (const bar of this._bars) {
            actors.push(bar._menu?.actor, bar._phoneMenu?.actor, bar._overflowMenu?.actor);
            for (const button of bar._allButtons())
                actors.push(button._menu?.actor);
        }
        for (const actor of actors.filter(Boolean)) {
            if (light)
                actor.add_style_class_name('andromeda-taskbar-light');
            else
                actor.remove_style_class_name('andromeda-taskbar-light');
        }
    }

    // Each pill shows and switches the one global desk. Secondary monitors have one
    // only when desks span all displays.
    canShowDeskPill(monitorIndex) {
        return this._settings.get_boolean('desks-enabled') &&
            (monitorIndex === Main.layoutManager.primaryIndex ||
                !this._mutterSettings.get_boolean('workspaces-only-on-primary'));
    }

    deskPillState(monitorIndex, side) {
        const manager = global.workspace_manager;
        const count = manager.n_workspaces;
        const index = this._deskSwipe.index;
        const eligible = this.canShowDeskPill(monitorIndex);
        const shown = eligible && !Main.overview.visibleTarget &&
            (count >= 2 || this._settings.get_boolean('taskbar-desk-pill-always-show'));
        const name = desk => desk >= 0 && desk < count ? deskName(this._deskNames, desk) : null;
        const names = !side && this._settings.get_boolean('taskbar-desk-pill-show-name')
            ? Array.from({length: count}, (_unused, desk) => name(desk)) : null;
        return {shown, index, count, name: name(index), previous: name(index - 1), next: name(index + 1), names};
    }

    _syncDeskPills(measure = false) {
        for (const bar of this._bars)
            bar.syncDeskPill(measure);
    }

    _queueDeskPills() {
        if (!this._enabled || this._deskPillIdle)
            return;
        this._deskPillIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._deskPillIdle = 0;
            this._syncDeskPills(true);
            return GLib.SOURCE_REMOVE;
        });
    }

    _enableLaunchFeedback() {
        this._launchCard = this._pendingCardLaunch = null;
        this._launchTraces = new Set();
        this._launchMapWatches = new Set();
        this._launchFeedback = new Map();
        this._newSlotHops = new Map();
        this._restoreLaunch = null;
        this._restoreHopId = 0;
        this._launchRingButtons = new Set();
        this._launchLineButtons = new Set();
        this._pendingLaunches = new PendingLaunches(15000, record => this._endLaunch(record, 'timeout'));
        this._launchWindowMotion = new WindowIconMotion();
        this._launchWindowEffects = acquireWindowEffects({
            map: (wm, actor, stock) => this._mapLaunch(wm, actor, stock),
            mapClaimed: actor => this._mapLaunch(null, actor, null),
            kill: actor => this._launchWindowMotion.finish(actor, false, 'killed'),
        });
        if (!this._launchWindowEffects.hasMap)
            global.window_manager.connectObject('map', (wm, actor) => this._mapLaunch(wm, actor, null), this);
        global.display.connectObject('notify::focus-window', () => this._launchFocusChanged(), this);
        Main.screenShield?.connectObject('locked-changed', () => {
            if (Main.screenShield.locked)
                this._clearLaunchFeedback();
        }, this);
        const motionChanged = () => {
            if (!launchAnimationsEnabled()) {
                this._clearRestoreHops();
                this._dismissLaunchCard('done');
                for (const record of this._launchFeedback.values()) {
                    record.animateLine = false;
                    if (record.state === 'closing')
                        this._endLaunch(record, 'closed');
                }
                this._syncLaunchLines();
                for (const bar of this._bars)
                    this._stopBarLaunchHops(bar);
                this._launchWindowMotion.finishAll();
            }
            this.queueIconGeometry();
        };
        St.Settings.get().connectObject('notify::enable-animations', motionChanged,
            'notify::reduced-motion', motionChanged, this);

        // Shell.App creates its launch context in C. Observe its synchronous
        // launched signal around the stock action to get the pid it reports.
        const context = new Gio.AppLaunchContext();
        this._appLaunchedSignal = GObject.signal_lookup('launched', context.constructor.$gtype);

        this._launchBindings = new Map();
        const bindings = [
            ['switch-to-application', 'shortcut', Main.wm._switchToApplication.bind(Main.wm)],
            ['open-new-window-application', 'new-window', Main.wm._openNewApplicationWindow.bind(Main.wm)],
        ];
        for (const [prefix, action, stock] of bindings) {
            for (let i = 1; i <= 9; i++) {
                const name = `${prefix}-${i}`;
                this._launchBindings.set(name, stock);
                Main.wm.setCustomKeybindingHandler(name, LAUNCH_BINDING_MODES, (...args) => {
                    const app = this._enabled && Main.wm._getNthFavoriteApp(i - 1);
                    const activate = () => stock(...args);
                    if (!app)
                        return activate();
                    if (action === 'shortcut' && hasOnlyHiddenPlayerWindows(app)) {
                        Main.overview.hide();
                        if (app.can_open_new_window())
                            return this._activateWithFeedback(app, 'new-window', null, () => app.open_new_window(-1));
                        return;
                    }
                    return this._activateWithFeedback(app, action, null, activate);
                });
            }
        }
    }

    _canShowLaunchFeedback() {
        return this._enabled && this.interactive && !this._endingSession &&
            isUserSession(Main.sessionMode) && !Main.sessionMode.isLocked && !Main.screenShield?.locked;
    }

    activateApp(app, source = null) {
        if (app.get_windows().some(isHiddenPlayerWindow)) {
            const window = appWindows(app)[0];
            if (window)
                return this._activateWithFeedback(app, 'click', source, () => Main.activateWindow(window));
            if (app.can_open_new_window())
                return this._activateWithFeedback(app, 'new-window', source, () => app.open_new_window(-1));
            return;
        }
        return this._activateWithFeedback(app, 'click', source, () => app.activate());
    }

    launchNewWindowFromMenu(app, activate, source = null) {
        return this._activateWithFeedback(app, 'new-window', source, activate, true);
    }

    _recordLaunch(app, windows, window, source, restore = false) {
        const id = app.get_id();
        const closing = this._launchFeedback.get(id);
        if (closing)
            this._endLaunch(closing, 'cancel');
        const record = this._pendingLaunches.record(id, {
            app, restore, state: 'started', monitor: source ? source._bar.monitorIndex : null,
            temporary: !this._favorites.isFavorite(id) && !windows.length,
            anchorWindow: window, mappedWindow: null,
            existingWindows: new Set(windows), startingApp: app.state === Shell.AppState.STARTING ? app : null,
            ringSince: null, ringRate: 1, closingAt: 0, closeEvent: null, delayId: 0, stopId: 0,
            animateLine: launchAnimationsEnabled(),
        });
        this._launchFeedback.set(id, record);
        if (record.temporary)
            this._queueNotificationDots();
        // Reserve the position before Shell reports RUNNING. A later launch can map first.
        if (!this._runningApps.has(id))
            this._runningApps.set(id, app);
        if (!restore) {
            this._dismissLaunchCard('fade', true);
            this._pendingCardLaunch = record;
        }
        record.delayId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, LAUNCH_WAIT, () => {
            record.delayId = 0;
            record.state = launchState(record.state, 'delay');
            this.queueIconGeometry();
            this._showPendingLaunchCard();
            return GLib.SOURCE_REMOVE;
        });
        return record;
    }

    sessionRestoreFeedback() {
        if (!this._canShowLaunchFeedback())
            return {};
        this._clearRestoreHops();
        const restore = {apps: new Set(), windows: new WeakSet(), hops: new Map(), finished: false, hook: 0};
        this._restoreLaunch = restore;
        restore.hook = GObject.signal_add_emission_hook(this._appLaunchedSignal, 0, (_hint, [_context, info, data]) => {
            const record = this._pendingLaunches.get(info.get_id());
            const pid = data?.lookup_value('pid', null)?.unpack();
            if (record?.restore && !record.pid && pid > 0)
                record.pid = pid;
            return true;
        });
        return {
            onLaunch: app => {
                if (this._restoreLaunch !== restore)
                    return;
                const id = app.get_id();
                restore.apps.add(id);
                if (this._pendingLaunches.has(id))
                    return;
                const record = this._recordLaunch(app, appWindows(app), null, null, true);
                this.queueApps();
                if (launchAnimationsEnabled()) {
                    restore.hops.set(id, record);
                    this._queueRestoreHops();
                }
            },
            onLaunchFailed: app => {
                if (this._restoreLaunch !== restore)
                    return;
                const id = app.get_id();
                restore.apps.delete(id);
                const record = this._pendingLaunches.get(id);
                if (record?.restore)
                    this._endLaunch(record, 'failed');
            },
            // The restore can end before the idle in _watchLaunchWindow() has matched its last window.
            onPlaced: window => {
                if (this._restoreLaunch === restore)
                    this._matchOffDeskLaunch(window);
            },
            onEnd: cancelled => {
                if (this._restoreLaunch !== restore)
                    return;
                GObject.signal_remove_emission_hook(this._appLaunchedSignal, restore.hook);
                restore.hook = 0;
                restore.finished = true;
                for (const id of restore.apps) {
                    const record = this._pendingLaunches.get(id);
                    if (record?.restore)
                        this._endLaunch(record, 'failed');
                }
                if (cancelled || !restore.hops.size)
                    this._clearRestoreHops();
            },
        };
    }

    _queueRestoreHops() {
        if (this._restoreHopId)
            return;
        this._restoreHopId = GLib.timeout_add(GLib.PRIORITY_DEFAULT_IDLE, 60, () => {
            const restore = this._restoreLaunch;
            const {hops} = restore;
            if (!this._bars.some(bar => bar.mapped && bar._titleLayoutDirty)) {
                // All bars share the same app order, including the apps in overflow.
                const order = [...this._favorites.getFavorites().map(app => app.get_id()), ...this._runningApps.keys()];
                const id = order.find(key => hops.has(key)) ?? hops.keys().next().value;
                const record = hops.get(id);
                hops.delete(id);
                if (record) {
                    this._playLaunchHops(id, record.mappedWindow, 'launch');
                    this.queueIconGeometry();
                }
            }
            if (hops.size)
                return GLib.SOURCE_CONTINUE;
            this._restoreHopId = 0;
            if (restore.finished)
                this._restoreLaunch = null;
            return GLib.SOURCE_REMOVE;
        });
    }

    _clearRestoreHops() {
        if (this._restoreHopId)
            GLib.source_remove(this._restoreHopId);
        this._restoreHopId = 0;
        if (this._restoreLaunch) {
            this._restoreLaunch.hops.clear();
            if (this._restoreLaunch.finished)
                this._restoreLaunch = null;
        }
    }

    _playLaunchHops(id, window, kind, source = null, slotsByBar = null) {
        for (const bar of this._bars) {
            const target = bar._launchTarget(id, window, slotsByBar?.get(bar));
            if (target?.mapped)
                target._playLaunchHop(kind, target === source);
        }
    }

    _activateWithFeedback(app, action, source, activate, fromMenu = false) {
        if (!this._canShowLaunchFeedback())
            return activate();
        const id = app.get_id();
        const windows = appWindows(app);
        const focus = global.display.focus_window;
        const ownWindow = fromMenu ? null : source?._window;
        const focused = ownWindow ? focus?.find_root_ancestor() === ownWindow : getWindowApp(focus)?.get_id() === id;
        const kind = activationFeedback({action, hasWindows: windows.length > 0, focused});
        if (kind === 'nothing')
            return activate();
        const stockWindows = app.get_windows();
        const stockSwitch = action === 'shortcut' || (action === 'click' && !stockWindows.some(isHiddenPlayerWindow));
        const window = ownWindow || (stockSwitch ? stockWindows[0] : windows[0]);
        const animate = launchAnimationsEnabled();
        let record = null;
        if (kind === 'launch') {
            record = this._pendingLaunches.get(id);
            // The app quit and this starts it anew.
            if (record?.stopId && this._launchProcessGone(record)) {
                this._endLaunch(record, 'cancel');
                record = null;
            }
            if (!record) {
                record = this._recordLaunch(app, windows, window, source);
                this.syncVisibility();
            }
        }
        const needsSlot = record && this._bars.some(bar => !bar.buttons.has(id));
        if (needsSlot && animate)
            this._newSlotHops.set(id, record);
        else if (animate) {
            for (const bar of this._bars) {
                const target = bar._launchTarget(id, record ? record.anchorWindow : window);
                if (target?.mapped) {
                    if (record && target !== bar._overflow)
                        target._syncLaunchLine();
                    target._playLaunchHop(kind, target === source && !fromMenu);
                }
            }
        }
        if (!record)
            return activate();

        // An already pending request keeps its first clock and known pid.
        const signal = this._appLaunchedSignal;
        const hook = GObject.signal_add_emission_hook(signal, 0, (_hint, [_context, info, data]) => {
            const pid = data?.lookup_value('pid', null)?.unpack();
            if (!record.pid && info.get_id() === id && pid > 0)
                record.pid = pid;
            return true;
        });
        try {
            if (this._settings.get_boolean('debug-motion-trace') && !record.traceMap)
                this._traceLaunch(record);
            return activate();
        } catch (error) {
            this._endLaunch(record, 'failed');
            throw error;
        } finally {
            GObject.signal_remove_emission_hook(signal, hook);
            if (needsSlot && this._launchFeedback.get(id) === record)
                this._syncApps();
        }
    }

    _traceLaunch(record) {
        const trace = new MotionTrace({path: this._extension.path,
            markers: ['launch.activation', 'launch.map', 'launch.first-frame']});
        const app = record.key;
        trace.start('taskbar-launch');
        trace.mark('launch.activation', {app});
        let actor = null;
        let timer = 0;
        const stop = () => {
            this._launchTraces.delete(stop);
            actor?.disconnectObject(trace);
            if (timer)
                GLib.source_remove(timer);
            trace.stop();
        };
        const end = () => {
            timer = 0;
            stop();
            return GLib.SOURCE_REMOVE;
        };
        // Bound the trace even when the window never paints on this desk.
        timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 16000, end);
        this._launchTraces.add(stop);
        record.traceMap = mapped => {
            actor = mapped;
            trace.mark('launch.map', {app, card: !!record.card});
            const finish = () => {
                actor.disconnectObject(trace);
                actor = null;
                GLib.source_remove(timer);
                timer = GLib.idle_add(GLib.PRIORITY_LOW, end);
            };
            actor.connectObject('first-frame', () => {
                trace.mark('launch.first-frame', {app});
                finish();
            }, 'destroy', finish, trace);
        };
    }

    _launchAppStateChanged(app) {
        const record = this._pendingLaunches.get(app.get_id());
        if (!record)
            return;
        if (app.state === Shell.AppState.STARTING)
            record.startingApp = app;
        if (record.stopId)
            GLib.source_remove(record.stopId);
        record.stopId = 0;
        if (app.state !== Shell.AppState.STOPPED || record.startingApp !== app)
            return;
        // Shell also reports STOPPED when the client completes its startup sequence. GTK does
        // that on activation, which can be seconds before the first window, so the launch only
        // ends here once its process is gone. Otherwise the 15 s limit applies.
        record.stopId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, STOP_GRACE, () => {
            if (!this._launchProcessGone(record))
                return GLib.SOURCE_CONTINUE;
            record.stopId = 0;
            this._endLaunch(record, 'stopped');
            return GLib.SOURCE_REMOVE;
        });
    }

    _launchProcessGone(record) {
        return !!record.pid && !GLib.file_test(`/proc/${record.pid}`, GLib.FileTest.EXISTS);
    }

    _launchFocusChanged() {
        const focus = global.display.focus_window;
        if ((!this._pendingLaunches.size && !this._launchCard) || !focus)
            return;
        const id = getWindowApp(focus)?.get_id();
        const record = this._pendingLaunches.get(id) ?? this._pendingLaunches.lookup(focus);
        const current = this._pendingCardLaunch ?? this._launchCard?.record;
        const otherApp = current && current.key !== id && current.mappedWindow !== focus;
        if (otherApp && id)
            this._dismissLaunchCard('fade', true);
        if (!isIconMotionWindow(focus))
            return;
        if (otherApp && !id && current !== record)
            this._dismissLaunchCard('fade', true);
        const restore = this._restoreLaunch;
        if (record?.restore || restore?.apps.has(id) || restore?.windows.has(focus))
            return;
        if (record?.existingWindows.has(focus))
            this._endLaunch(record, 'existing-focus');
    }

    _resetLaunchCard() {
        this._dismissLaunchCard('done');
        this._releaseLaunchShadows();
        this._releaseLaunchShadows = prepareLaunchShadows();
    }

    _dismissLaunchCard(exit = 'fade', keepGlide = false) {
        this._pendingCardLaunch = null;
        if (!keepGlide || !this._launchCard?.gliding)
            this._launchCard?.finish(exit);
    }

    _launchPlate(record, monitor, followSlide = false, slotsByBar = null) {
        const bar = this._bars.find(candidate => candidate.monitorIndex === (record.monitor ?? monitor)) ??
            this._bars.find(candidate => candidate.monitorIndex === Main.layoutManager.primaryIndex);
        const slots = slotsByBar?.get(bar);
        const target = bar?._launchTarget(record.key, record.anchorWindow, slots);
        const plate = target ? bar.iconGeometry(target, true, followSlide, slots) : null;
        // A window grows from the plate on screen, not from where a sliding row will rest.
        const offset = plate && followSlide ? bar._slideOffset() : 0;
        if (!offset || !bar.row.contains(target))
            return plate;
        return bar._side ? {...plate, y: plate.y + offset} : {...plate, x: plate.x + offset};
    }

    _showPendingLaunchCard(slotsByBar = null) {
        const record = this._pendingCardLaunch;
        if (record?.state !== 'waiting' || this._bars.some(bar => bar.mapped && bar._titleLayoutDirty))
            return;
        this._pendingCardLaunch = null;
        this._showLaunchCard(record, record.app, slotsByBar);
    }

    _showLaunchCard(record, app, slotsByBar = null) {
        if (!this._canShowLaunchFeedback() || !launchAnimationsEnabled() || Main.overview.visibleTarget)
            return;
        const monitor = Main.layoutManager.monitors[global.display.get_current_monitor()];
        if (!monitor || monitor.inFullscreen)
            return;
        const plate = this._launchPlate(record, monitor.index, false, slotsByBar);
        if (!plate || plate.width <= 0 || plate.height <= 0)
            return;
        this._launchCard?.finish();
        this._launchCard = record.card = new LaunchCard(record, monitor, this._launchWindowMotion, () => {
            this._launchCard = null;
            this._releaseLaunchSlot(record);
        });
        record.card.show(app, plate, this._windowSizes.get(record.key));
    }

    _watchLaunchWindow(window) {
        if (!this._canShowLaunchFeedback() || !this._pendingLaunches.size || window.is_override_redirect())
            return;
        const watches = this._launchMapWatches;
        let idle = 0;
        const stop = () => {
            window.disconnectObject(watches);
            watches.delete(stop);
            if (idle)
                GLib.source_remove(idle);
        };
        const ready = () => {
            if (!window.mapped || idle)
                return;
            // Meta.Window becomes mapped before Mutter starts the compositor effect.
            // Let active-desk maps in this visibility batch claim their launches first.
            if (window.located_on_workspace(global.workspace_manager.get_active_workspace())) {
                stop();
                return;
            }
            idle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                idle = 0;
                stop();
                this._matchOffDeskLaunch(window);
                return GLib.SOURCE_REMOVE;
            });
        };
        watches.add(stop);
        window.connectObject('notify::mapped', ready, 'unmanaging', stop, watches);
        ready();
    }

    _matchOffDeskLaunch(window) {
        if (!this._canShowLaunchFeedback() || !this._pendingLaunches.size || !window.mapped ||
            window.located_on_workspace(global.workspace_manager.get_active_workspace()) || !isIconMotionWindow(window))
            return;
        const record = this._pendingLaunches.match(window);
        if (!record)
            return;
        if (record.restore)
            this._restoreLaunch?.windows.add(window);
        record.mappedWindow = window;
        this._endLaunch(record, 'mapped');
        record.card?.finish('fade');
    }

    _mapLaunch(wm, actor, stock) {
        const window = actor.meta_window;
        if (!this._canShowLaunchFeedback() || !this._pendingLaunches.size)
            return false;
        if (!isIconMotionWindow(window)) {
            const types = Meta.WindowType;
            if (![types.MENU, types.DROPDOWN_MENU, types.POPUP_MENU, types.COMBO].includes(window.get_window_type())) {
                const pending = this._pendingLaunches.lookup(window);
                if (pending && (pending.card || pending === this._pendingCardLaunch))
                    this._dismissLaunchCard();
            }
            return false;
        }
        const record = this._pendingLaunches.match(window);
        if (!record)
            return false;
        if (record.restore) {
            this._restoreLaunch?.windows.add(window);
            record.mappedWindow = window;
            this._endLaunch(record, 'mapped');
            return false;
        }
        record.traceMap?.(actor);
        // Read the plate that launched the app before the titled slot takes over.
        const plate = stock && !record.card && this._launchPlate(record, window.get_monitor(), true);
        record.mappedWindow = window;
        this._endLaunch(record, 'mapped');
        if (record.card)
            return record.card.map(wm, actor, stock);
        return !!plate && this._launchWindowMotion.start(wm, actor, 'map', plate, stock);
    }

    _endLaunch(record, event) {
        const state = launchState(record.state, event, {animate: launchAnimationsEnabled(),
            ringShown: record.ringSince !== null, wasStarting: !!record.startingApp});
        if (state === record.state)
            return;
        if (this._pendingCardLaunch === record)
            this._pendingCardLaunch = null;
        this._pendingLaunches.forget(record);
        if (record.delayId)
            GLib.source_remove(record.delayId);
        if (record.stopId)
            GLib.source_remove(record.stopId);
        record.delayId = record.stopId = 0;
        record.state = state;
        if (event !== 'mapped' && !record.mappedWindow)
            this._newSlotHops.delete(record.key);
        if (record.restore && event !== 'mapped' && !record.mappedWindow)
            this._restoreLaunch?.hops.delete(record.key);
        if (record.card && event !== 'mapped') {
            if (event === 'existing-focus')
                record.card.finish('fade');
            else
                record.card.finish('shrink', this._launchPlate(record, record.card.monitor.index));
        }
        if (state === 'closing') {
            record.closingAt = GLib.get_monotonic_time();
            record.closeEvent = event;
            if (event === 'mapped' && record.temporary && this._bars.some(bar => bar._showTitles))
                this.queueApps();
            const duration = event === 'mapped' ? LINE_DELAY + LINE_GROW : RING_FADE;
            record.delayId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, Math.ceil(duration * record.ringRate), () => {
                record.delayId = 0;
                this._endLaunch(record, 'closed');
                return GLib.SOURCE_REMOVE;
            });
        } else {
            this._releaseLaunchSlot(record, event === 'cancel');
        }
        if (record.temporary)
            this._queueNotificationDots();
        this._syncLaunchLines();
        this.queueIconGeometry();
    }

    _releaseLaunchSlot(record, replaced = false) {
        if (record.state !== 'ended' || this._launchFeedback.get(record.key) !== record ||
            (!replaced && this._launchCard?.record === record))
            return;
        this._launchFeedback.delete(record.key);
        this.queueApps();
        this.syncVisibility();
    }

    _syncLaunchLines() {
        for (const button of this._launchLineButtons)
            button._syncLaunchLine();
    }

    _syncLaunchIndicators(slotsByBar = null) {
        this._syncLaunchLines();
        const card = this._launchCard;
        this._showPendingLaunchCard(slotsByBar);
        if (slotsByBar && card && card !== this._launchCard) {
            // Finishing the old card can hide a bar and destroy its shrinking slots.
            for (const bar of this._bars)
                slotsByBar.set(bar, bar.row.get_children().filter(slot => slot.visible));
        }
        const reduced = !launchAnimationsEnabled();
        if (this._newSlotHops.size && (reduced || !this._bars.some(bar => bar.mapped && bar._titleLayoutDirty))) {
            if (!reduced) {
                for (const record of this._newSlotHops.values())
                    this._playLaunchHops(record.key, record.anchorWindow ?? record.mappedWindow, 'launch', null, slotsByBar);
            }
            this._newSlotHops.clear();
        }
        if (!this._launchFeedback.size && !this._launchRingButtons.size)
            return;
        const targets = new Map();
        for (const record of this._launchFeedback.values()) {
            if (record.state === 'started' || record.state === 'ended')
                continue;
            // The ring follows a hop that is still queued.
            if (record.ringSince === null && (this._newSlotHops.has(record.key) || this._restoreLaunch?.hops.has(record.key)))
                continue;
            for (const bar of this._bars) {
                const button = bar._launchTarget(record.key, record.anchorWindow ?? record.mappedWindow, slotsByBar?.get(bar));
                if (button?.mapped) {
                    // Several launches can share the overflow button. Show the latest.
                    targets.set(button, record);
                }
            }
        }
        for (const button of this._launchRingButtons) {
            if (!targets.has(button))
                syncButtonLaunchRing(button, null, reduced);
        }
        for (const [button, record] of targets) {
            if (record.ringSince === null) {
                // A new slot hops later than the launch. Its ring starts once the icon has landed.
                const hop = button._hopTimeline;
                const landing = hop ? Math.max(0, hop.get_duration() * HOP_LANDING / HOP_DURATION - hop.get_elapsed_time()) : 0;
                record.ringSince = GLib.get_monotonic_time() + Math.round(landing * 1000);
                record.ringRate = Math.max(1, adjustAnimationTime(motionTime(1000))) / 1000;
            }
            syncButtonLaunchRing(button, record, reduced);
        }
        this._launchRingButtons = new Set(targets.keys());
    }

    _stopBarLaunchHops(bar) {
        bar._overflow._stopLaunchHop();
        for (const button of bar._allButtons())
            button._stopLaunchHop();
        for (const button of bar._removingButtons.values())
            button._stopLaunchHop();
    }

    _clearLaunchFeedback() {
        const hadLaunches = this._launchFeedback.size > 0;
        this._newSlotHops.clear();
        this._clearRestoreHops();
        if (this._restoreLaunch?.hook)
            GObject.signal_remove_emission_hook(this._appLaunchedSignal, this._restoreLaunch.hook);
        this._restoreLaunch = null;
        this._dismissLaunchCard('done');
        for (const stop of this._launchTraces)
            stop();
        for (const stop of this._launchMapWatches)
            stop();
        this._pendingLaunches.clear();
        for (const record of this._launchFeedback.values()) {
            record.state = 'ended';
            if (record.delayId)
                GLib.source_remove(record.delayId);
            if (record.stopId)
                GLib.source_remove(record.stopId);
        }
        this._launchFeedback.clear();
        this._syncLaunchIndicators();
        for (const bar of this._bars)
            this._stopBarLaunchHops(bar);
        this._launchWindowMotion.finishAll();
        if (hadLaunches && this._enabled)
            this._syncApps();
        this.syncVisibility();
    }

    _disableLaunchFeedback() {
        this._windowSizes.disable();
        this._releaseLaunchShadows();
        for (const [name, stock] of this._launchBindings)
            Main.wm.setCustomKeybindingHandler(name, LAUNCH_BINDING_MODES, stock);
        this._launchBindings.clear();
        St.Settings.get().disconnectObject(this);
        Main.screenShield?.disconnectObject(this);
        this._clearLaunchFeedback();
        this._launchWindowEffects.release();
        this._launchWindowEffects = this._launchWindowMotion = this._pendingLaunches = null;
    }

    _appStateChanged(app) {
        // Re-tracking a window can stop its app and start a replacement with
        // the same ID before the queued sync. Keep the existing key's order.
        if (app.state === Shell.AppState.RUNNING)
            this._runningApps.set(app.get_id(), app);
        this.queueApps();
    }

    _watchWindowTitles() {
        const manager = global.workspace_manager;
        this._windowTitleSignals = [
            [manager, manager.connect('active-workspace-changed', () => this.queueApps())],
            [global.display, global.display.connect('notify::focus-window', () => {
                const focus = global.display.focus_window?.find_root_ancestor();
                for (const bar of this._bars)
                    bar._syncWindowFocus(focus);
            })],
            [this._themeContext, this._themeContext.connect('changed', () => {
                for (const bar of this._bars)
                    bar._queueOverflow(true);
            })],
        ];
    }

    _queueWindowTitle(button = null) {
        if (!this._enabled || this._rebuilding)
            return;
        if (button)
            this._pendingWindowTitles.add(button);
        if (this._windowTitleLater || !this._pendingWindowTitles.size)
            return;
        this._windowTitleLater = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._windowTitleLater = 0;
            this._flushWindowTitles();
            return GLib.SOURCE_REMOVE;
        });
    }

    _flushWindowTitles() {
        if (this._windowTitleLater) {
            global.compositor.get_laters().remove(this._windowTitleLater);
            this._windowTitleLater = 0;
        }
        if (this._dragging || this._overviewDragging || this._bars.some(bar => bar._showTitles && bar._dropSource))
            return;
        const buttons = this._pendingWindowTitles;
        this._pendingWindowTitles = new Set();
        const bars = new Map();
        for (const target of buttons) {
            const bar = target._bar;
            if (!bars.has(bar))
                bars.set(bar, bar._rowOffsets(true));
            if (!target.syncTitle())
                continue;
            const previewOpen = this._previews.button === target;
            if (previewOpen)
                this._previews._queueSync();
            if (this._tooltipButton === target || (previewOpen && target.hover))
                this.queueTooltip(target);
            bar._titleOffsets ??= bars.get(bar);
            bar._queueOverflow(true);
        }
        this.queueIconGeometry();
    }

    _stopWindowTitleUpdates() {
        for (const [object, id] of this._windowTitleSignals)
            object.disconnect(id);
        this._windowTitleSignals = [];
        for (const [window, id] of this._windowTitleWindows)
            window.disconnect(id);
        this._windowTitleWindows.clear();
        if (this._windowTitleLater)
            global.compositor.get_laters().remove(this._windowTitleLater);
        this._windowTitleLater = 0;
        this._pendingWindowTitles.clear();
    }

    queueApps() {
        if (!this._enabled || this._pending)
            return;
        this._pending = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._pending = 0;
            this._runQueuedApps();
            return GLib.SOURCE_REMOVE;
        });
    }

    // The queued app sync, from its idle or ahead of it from _flushLayout().
    _runQueuedApps() {
        if (!this._enabled || this._dragging)
            return;
        const drop = this._pendingDrop;
        if (!drop && !this.interactive && !this._playerWindowsChanged)
            return;
        // Shell releases its drag actor and grab after emitting drag-end.
        if (drop && appDragActive(drop.source))
            return;
        if (this._dragEndPending) {
            this._dragEndPending = false;
            const desk = global.workspace_manager.get_active_workspace();
            for (const bar of this._bars) {
                // A drop gap belongs to the old desk's group of slots.
                if (!bar._dropAccepted)
                    bar.clearDrop(bar._showTitles && bar._titlesDesk !== desk, false);
            }
        }
        this._playerWindowsChanged = false;
        if (this._bars.some(bar => bar._showTitles))
            this._queueWindowTitle();
        if (drop)
            this._commitDrop();
        else
            this._syncApps();
    }

    _syncApps(rowFits = null) {
        for (const [id, app] of this._runningApps) {
            if (app.state !== Shell.AppState.RUNNING && !this._launchFeedback.has(id))
                this._runningApps.delete(id);
        }
        const prefs = this._appSystem.lookup_app(EXTENSIONS_APP_ID);
        for (const window of prefs?.get_windows() ?? []) {
            if (isHiddenPlayerWindow(window) || this._prefsWindows.has(window))
                continue;
            const signals = [window.connect('notify::title', () => this.queueApps()), window.connect('unmanaged', () => {
                for (const id of signals)
                    window.disconnect(id);
                this._prefsWindows.delete(window);
                this.queueApps();
            })];
            this._prefsWindows.set(window, signals);
        }
        const favorites = this._favorites.getFavorites().filter(visibleApp)
            .map(app => this._runningApps.get(app.get_id()) ?? currentApp(app, this._appSystem));
        const ids = new Set(favorites.map(app => app.get_id()));
        const settingsApp = this._appSystem.lookup_app(SETTINGS_APP_ID);
        const candidates = new Map(this._runningApps);
        if (settingsApp && appWindows(settingsApp).length)
            candidates.set(SETTINGS_APP_ID, settingsApp);
        const unpinned = [...candidates].flatMap(([id, app]) => {
            if (ids.has(id))
                return [];
            if (visibleApp(app) && runningApp(app))
                return [app];
            const launching = this._launchFeedback.get(id)?.app;
            return launching && visibleApp(launching) ? [launching] : [];
        });
        const apps = [...favorites, ...unpinned];
        if (this._bars.some(bar => bar._showTitles)) {
            const tracked = new Set(apps.flatMap(app => appWindows(app, null, true)));
            for (const [window, id] of this._windowTitleWindows) {
                if (!tracked.has(window)) {
                    window.disconnect(id);
                    this._windowTitleWindows.delete(window);
                }
            }
            for (const window of tracked) {
                if (!this._windowTitleWindows.has(window))
                    this._windowTitleWindows.set(window, window.connect('notify::skip-taskbar', () => this.queueApps()));
            }
        }
        if (this._restoreLaunch)
            this.syncVisibility();
        if (this._attentionWindows.size)
            this._indexAttentionApps();
        for (const bar of this._bars)
            bar.sync(apps, favorites.length, rowFits?.get(bar.monitorIndex));
        this.queueIconGeometry();
    }

    queueIconGeometry() {
        if (!this._enabled || this._iconGeometryLater)
            return;
        this._iconGeometryLater = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._iconGeometryLater = 0;
            this._syncIconGeometry();
            return GLib.SOURCE_REMOVE;
        });
    }

    _syncIconGeometry() {
        const slotsByBar = new Map(this._bars.map(bar => [bar, bar.row.get_children().filter(slot => slot.visible)]));
        this._syncLaunchIndicators(slotsByBar);
        const windows = new Set();
        const primary = this._bars.find(bar => bar.monitorIndex === Main.layoutManager.primaryIndex);
        for (const button of (primary ?? this._bars[0])?.buttons.values() ?? []) {
            for (const window of appWindows(button.app)) {
                const bar = this._bars.find(candidate => candidate.monitorIndex === window.get_monitor()) ?? primary;
                const target = bar?.buttons.get(button.app.get_id());
                if (!target)
                    continue;
                const slots = slotsByBar.get(bar);
                const icon = bar.windowIconTarget(target, window, slots);
                this._setIconGeometry(window, bar.iconGeometry(icon, !!icon._window, true, slots));
                windows.add(window);
            }
        }
        for (const window of this._iconWindows) {
            if (!windows.has(window)) {
                window.set_icon_geometry(null);
                window.disconnectObject(this);
            }
        }
        this._iconWindows = windows;
        for (const bar of this._bars)
            bar.syncIconPhase(slotsByBar.get(bar));
    }

    _setIconGeometry(window, rect) {
        window.set_icon_geometry(rect);
        if (!this._iconWindows.has(window)) {
            this._iconWindows.add(window);
            window.connectObject('unmanaged', () => {
                window.set_icon_geometry(null);
                window.disconnectObject(this);
                this._iconWindows.delete(window);
            }, this);
        }
    }

    // The minimize animation reads its target once, and a new window, a title change,
    // a desk switch or a setting can minimize before the passes they queued have run.
    // Run them in frame order: a bar rebuild, the drop commit and app sync, desk pill
    // sizes and window titles, then the bar's slots and fit. A drag or a row held for
    // its first frame stays held, as it would in those passes.
    _flushLayout(monitor) {
        if (this._rebuildLater)
            this._runRebuild();
        const pendingApps = this._pending;
        if (pendingApps) {
            GLib.source_remove(pendingApps);
            this._pending = 0;
        }
        if (this._pendingDrop || pendingApps)
            this._runQueuedApps();
        if (this._deskPillIdle) {
            GLib.source_remove(this._deskPillIdle);
            this._deskPillIdle = 0;
            this._syncDeskPills(true);
        }
        if (this._pendingWindowTitles.size)
            this._flushWindowTitles();
        const bar = this._windowBar(monitor);
        bar?.flushLayout();
        return bar;
    }

    _windowBar(monitor) {
        return this._bars.find(candidate => candidate.monitorIndex === monitor) ??
            this._bars.find(candidate => candidate.monitorIndex === Main.layoutManager.primaryIndex);
    }

    // No layout runs between the flush and this read. A button the flush set sliding
    // still has its old allocation, and a rebuilt bar has none, so the target is the
    // slot's resting place, which needs neither.
    _refreshIconGeometry(window) {
        const bar = this._flushLayout(window.get_monitor());
        const button = bar?.buttons.get(getWindowApp(window)?.get_id());
        if (button) {
            const icon = bar.windowIconTarget(button, window);
            this._setIconGeometry(window, bar.iconGeometry(icon, !!icon._window, false));
        }
        // The geometry pass follows sliding buttons by their allocation. Minimize is a
        // CALC_SHOWING later, so a pass queued by now would run in this frame's
        // BEFORE_REDRAW, still before the layout. Queue it again from there.
        if (this._iconGeometryLater) {
            const laters = global.compositor.get_laters();
            laters.remove(this._iconGeometryLater);
            this._iconGeometryLater = laters.add(Meta.LaterType.BEFORE_REDRAW, () => {
                this._iconGeometryLater = 0;
                this.queueIconGeometry();
                return GLib.SOURCE_REMOVE;
            });
        }
        return bar;
    }

    _clearIconGeometry() {
        if (this._iconGeometryLater)
            global.compositor.get_laters().remove(this._iconGeometryLater);
        this._iconGeometryLater = 0;
        for (const window of this._iconWindows) {
            window.set_icon_geometry(null);
            window.disconnectObject(this);
        }
        this._iconWindows.clear();
    }

    dropFavorite(id, position, bar, source) {
        const laters = global.compositor.get_laters();
        const restoreDrag = source.metaWindow ? guardAppDrag(source._draggable, null, {untilRelease: true}) : null;
        const drop = {id, position, bar, source, restoreDrag, later: 0};
        this._pendingDrop = drop;
        const commit = () => {
            drop.later = 0;
            this._runQueuedApps();
            // The return animation can outlast this frame and the drag-end signal.
            if (this._pendingDrop === drop)
                drop.later = laters.add(Meta.LaterType.BEFORE_REDRAW, commit);
            return GLib.SOURCE_REMOVE;
        };
        drop.later = laters.add(Meta.LaterType.BEFORE_REDRAW, commit);
    }

    // disable() saves an accepted drop too: GNOME also disables Andromeda for a moment, for example at lock.
    _saveDrop() {
        const {id, position, restoreDrag, later} = this._pendingDrop;
        this._pendingDrop = null;
        restoreDrag?.();
        if (later)
            global.compositor.get_laters().remove(later);
        const app = this._appSystem.lookup_app(id);
        if (canFavoriteApp(app, this._favorites._parentalControlsManager))
            saveFavorite(global.settings, this._favorites, app, position);
    }

    _commitDrop() {
        const {id, bar} = this._pendingDrop;
        this._saveDrop();
        this.clearDropTargets(true);
        this._syncApps();
        // A rebuild can retire the drop slot before the accepted pin is saved.
        const appButton = this._bars.includes(bar) ? bar.buttons.get(id) : null;
        if (appButton && !appButton._overflowed) {
            // Replace the full ghost slot with the real icon without closing
            // and reopening the neighbors' gap.
            for (const slot of bar._appSlots(appButton)) {
                const button = slot.child;
                slot[bar._length] = button._restLength;
                button.set_scale(0.6, 0.6);
                button.opacity = 0;
                bar._animateButton(button, true, bar._canAnimateApps());
            }
        }
    }

    clearDropTargets(immediate = false) {
        if (!immediate && !this._dragging && !this._overviewDragging && this._bars.some(bar => bar._showTitles)) {
            this._dragEndPending = true;
            this.queueApps();
            return;
        }
        for (const bar of this._bars)
            bar.clearDrop(immediate);
    }

    // With a bar menu open, one right-click on another app or Phone Link closes it and opens that item's menu.
    _switchMenuOnPress(event) {
        if (event.type() !== Clutter.EventType.BUTTON_PRESS || event.get_button() !== Clutter.BUTTON_SECONDARY ||
            !this._bars.some(bar => bar.menuManager.activeMenu?.isOpen))
            return Clutter.EVENT_PROPAGATE;
        const actor = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, ...event.get_coords());
        const phoneBar = this._bars.find(bar => bar._phoneAt(actor));
        if (phoneBar && !phoneBar._phoneMenu?.isOpen) {
            phoneBar._phonePopupMenu();
            return Clutter.EVENT_STOP;
        }
        // Icons inside the overflow menu are within its grab and open their own menus.
        const button = this._bars.flatMap(bar => [...bar._allButtons()])
            .find(candidate => !candidate._inOverflow && candidate.contains(actor));
        if (!button || button._menu?.isOpen)
            return Clutter.EVENT_PROPAGATE;
        button.popupMenu();
        return Clutter.EVENT_STOP;
    }

    closeMenus(keepOverflow = null) {
        this._extension?._features.get('phone')?.close(false);
        for (const bar of this._bars) {
            bar._menu?.close({animate: false});
            bar._phoneMenu?.close({animate: false});
            if (bar._overflowMenu !== keepOverflow)
                bar._overflowMenu?.close({animate: false});
            for (const button of bar._allButtons())
                button._menu?.close({animate: false});
            bar.deskPill?.closeMenu();
        }
    }

    queueTooltip(button) {
        if (this._previews.pinned)
            return;
        if (!this._enabled || !this.interactive || this._dragging ||
            !this._bars.includes(button._bar) || !Main.layoutManager.monitors[button._bar.monitorIndex] ||
            this._blocksTooltip(button)) {
            this.hideTooltip();
            return;
        }
        // A fade-out keeps running across other buttons; showFor() still revives it for one with windows.
        if (!this._previews._hiding || this._previews.button === button)
            this._previews.cancelHide();
        // A label still showing (or fading) skips the first-open delay.
        const sliding = this._tooltip.visible && this._tooltipLeft !== null && this._tooltipLeft !== undefined;
        this._cancelTooltipSource();
        this._tooltipButton = null;
        if (!button._window && this._previews.visible && this._previews.button === button) {
            this._clearTooltip();
            return;
        }
        // A desk pill segment always waits its own delay, even beside a label that is up.
        const switching = (this._previews.visible || sliding) && button._tooltipDelay === undefined;
        this._tooltipButton = button;
        const show = () => {
            this._tooltipId = 0;
            if (!this._enabled || !button.hover || !button.mapped || !this.interactive ||
                this._dragging || !this._bars.includes(button._bar) ||
                !Main.layoutManager.monitors[button._bar.monitorIndex] || this._blocksTooltip(button)) {
                this.hideTooltip(button);
                return GLib.SOURCE_REMOVE;
            }
            // The desk pill's slide moves the items: place the label once it has ended.
            if (button._bar.deskPill.sliding) {
                this._tooltipAfterAlignment = show;
                return GLib.SOURCE_REMOVE;
            }
            const getWindows = button._window ? () => {
                const desk = global.workspace_manager.get_active_workspace();
                return appWindows(button.app, desk).includes(button._window) ? [button._window] : [];
            } : () => button.app ? previewWindows(button.app) : [];
            const windows = getWindows();
            if (windows.length) {
                if (!this._previews.visible || this._previews.button !== button) {
                    if (button._bar._alignmentFrom || button._bar._alignmentTimeline) {
                        this._tooltipAfterAlignment = show;
                        return GLib.SOURCE_REMOVE;
                    }
                    this._previews.showFor(button, windows, getWindows);
                }
                if (!button._window || !button.titleEllipsized) {
                    this._clearTooltip();
                    return GLib.SOURCE_REMOVE;
                }
            } else {
                // Onto an app with no windows: fade out as when the pointer leaves for the desktop.
                this._previews.close();
                if (button._window) {
                    this._clearTooltip();
                    return GLib.SOURCE_REMOVE;
                }
            }
            const tooltip = this._tooltip;
            const label = this._tooltipLabel;
            const arrow = this._tooltipArrow;
            const bar = button._bar;
            const previousLeft = tooltip.visible ? this._tooltipLeft : null;
            const alreadyShown = previousLeft !== null && previousLeft !== undefined;
            const settings = St.Settings.get();
            const animate = settings.enable_animations && settings.reducedMotion !== St.ReducedMotion.REDUCE;
            const name = button._titleLabel?.text ?? button._tooltipName ??
                currentApp(button.app, this._appSystem)?.get_name() ?? 'More apps';
            const previousButton = this._tooltipShownButton;
            // Back on the morph's own target: only the hide fade is undone, the morph keeps running.
            if (this._tooltipMorphIncoming && alreadyShown && animate && previousButton === button &&
                label.text === name) {
                const running = this._tooltipMorphSerial;
                this._tooltipHiding = false;
                this._tooltipLeft = previousLeft;
                this._tooltipButton = button;
                this._tooltipShownButton = button;
                for (const property of ['opacity', 'scale-x', 'scale-y', 'translation-x', 'translation-y'])
                    tooltip.remove_transition(property);
                easeActor(tooltip, {opacity: 255, scale_x: 1, scale_y: 1, translation_x: 0, translation_y: 0,
                    duration: LABEL_MORPH_DURATION, onStopped: finished => {
                        // The morph ends on a geometry transition; without one it ends here.
                        if (finished && running === this._tooltipMorphSerial &&
                            !['x', 'y', 'width', 'height'].some(property => tooltip.get_transition(property)))
                            this._endTooltipMorph();
                    }}, EMPHASIZED_DECELERATE);
                this.syncVisibility();
                return GLib.SOURCE_REMOVE;
            }
            const morph = alreadyShown && previousButton?._bar === bar && animate &&
                (previousButton !== button || label.text !== name);
            if (!morph)
                this._endTooltipMorph();
            const current = this._tooltipMorphIncoming;
            const other = current === this._tooltipTextA ? this._tooltipTextB : this._tooltipTextA;
            const outgoing = current && current.opacity >= other.opacity ? current : other;
            const incoming = outgoing === this._tooltipTextA ? this._tooltipTextB : this._tooltipTextA;
            const textStyle = {line_wrap: !!button._window, line_wrap_mode: Pango.WrapMode.WORD_CHAR,
                ellipsize: button._window ? Pango.EllipsizeMode.NONE : Pango.EllipsizeMode.END};
            // Measure the incoming layer so the pill keeps its current size during a morph.
            const measure = morph ? incoming : label;
            measure.text = name;
            measure.clutter_text.set(textStyle);
            measure.set_size(-1, -1);
            // An unmapped label needs its style before measurement.
            measure.ensure_style();
            const [, width] = measure.get_preferred_width(-1);
            const [, height] = measure.get_preferred_height(width);
            const [x, y] = bar._restingButtonPosition(button);
            const monitor = Main.layoutManager.monitors[bar.monitorIndex];
            if (!monitor)
                return GLib.SOURCE_REMOVE;
            const scale = this._themeContext.scale_factor;
            const center = x + button.width / 2;
            const clampedLeft = Math.clamp(center - width / 2, monitor.x, monitor.x + monitor.width - width);
            const left = morph ? Math.round(clampedLeft) : clampedLeft;
            this._tooltipEdge = bar._edgeName;
            const previewTop = this._previews.button === button ? this._previews._geometry?.top : null;
            const anchorY = previewTop ?? (button._inOverflow ? y : bar.y);
            const {gap: tooltipGap, arrowSize: logicalArrowSize, sideArrowOverlap} = bar._sizes.tooltip;
            const arrowSize = logicalArrowSize * scale;
            const gap = tooltipGap * scale;
            let arrowWidth = arrowSize;
            const tooltipGeometry = {x: left, y: Math.max(monitor.y, anchorY - height - arrowSize - gap),
                width, height: height + arrowSize};
            const labelGeometry = {x: 0, y: 0, width, height};
            const arrowPosition = {x: center - left - arrowSize / 2, y: height};
            let pivot = [0.5, 1];
            if (bar._side) {
                const area = Main.layoutManager.getWorkAreaForMonitor(bar.monitorIndex);
                const top = Math.clamp(y + button.height / 2 - height / 2, area.y, area.y + area.height - height);
                const overlap = sideArrowOverlap * scale;
                const onLeft = bar._edgeName === 'left';
                labelGeometry.x = onLeft ? arrowSize : 0;
                arrowWidth = arrowSize + overlap;
                arrowPosition.x = onLeft ? 0 : width - overlap;
                arrowPosition.y = Math.clamp(y + button.height / 2 - top - arrowSize / 2, 0, height - arrowSize);
                const innerEdge = button._inOverflow ? (onLeft ? x + button.width : x)
                    : (onLeft ? bar.x + bar.width : bar.x);
                tooltipGeometry.x = onLeft ? innerEdge + gap : innerEdge - gap - width - arrowSize;
                tooltipGeometry.y = top;
                tooltipGeometry.width = width + arrowSize;
                tooltipGeometry.height = height;
                pivot = [onLeft ? 0 : 1, 0.5];
            }
            this._tooltipHiding = false;
            this._tooltipLeft = left;
            this._tooltipButton = button;
            this._tooltipShownButton = button;
            const serial = ++this._tooltipMorphSerial;
            tooltip.remove_all_transitions();
            label.remove_all_transitions();
            arrow.remove_all_transitions();
            tooltip.set_pivot_point(...pivot);
            if (morph) {
                const text = label.clutter_text;
                outgoing.remove_all_transitions();
                incoming.remove_all_transitions();
                if (!current) {
                    outgoing.text = label.text;
                    outgoing.clutter_text.set({line_wrap: text.line_wrap,
                        line_wrap_mode: text.line_wrap_mode, ellipsize: text.ellipsize});
                    outgoing.set_size(label.width, label.height);
                    outgoing.opacity = 255;
                }
                incoming.set_size(width, height);
                incoming.opacity = 0;
                this._tooltipMorphIncoming = incoming;
                text.opacity = 0;
                this._tooltipTextBox.show();
                label.text = name;
                text.set(textStyle);
                easeActor(label, {...labelGeometry, duration: LABEL_MORPH_DURATION}, EMPHASIZED_DECELERATE);
                easeActor(arrow, {x: Math.round(arrowPosition.x), y: Math.round(arrowPosition.y),
                    duration: LABEL_MORPH_DURATION}, EMPHASIZED_DECELERATE);
                // Restarted on every retarget, so it always overlaps the incoming layer's delay.
                easeActor(outgoing, {opacity: 0, duration: LABEL_TEXT_OUT_DURATION}, STANDARD_ACCELERATE);
                easeActor(incoming, {opacity: 255, duration: LABEL_TEXT_IN_DURATION,
                    delay: LABEL_TEXT_IN_DELAY}, STANDARD_DECELERATE);
                easeActor(tooltip, {...tooltipGeometry, x: Math.round(tooltipGeometry.x), y: Math.round(tooltipGeometry.y),
                    opacity: 255, scale_x: 1, scale_y: 1, translation_x: 0, translation_y: 0,
                    duration: LABEL_MORPH_DURATION, onStopped: finished => {
                        if (finished && serial === this._tooltipMorphSerial)
                            this._endTooltipMorph();
                    }}, EMPHASIZED_DECELERATE);
                arrow.queue_repaint();
            } else {
                label.set_position(labelGeometry.x, labelGeometry.y);
                label.set_size(width, height);
                arrow.set_size(arrowWidth, arrowSize);
                arrow.set_position(arrowPosition.x, arrowPosition.y);
                tooltip.set_size(tooltipGeometry.width, tooltipGeometry.height);
                tooltip.set_position(tooltipGeometry.x, tooltipGeometry.y);
                arrow.queue_repaint();
                if (alreadyShown) {
                    tooltip.set({opacity: 255, scale_x: 1, scale_y: 1, translation_x: 0, translation_y: 0});
                } else if (!animate) {
                    // ease() only skips for enable-animations; reduced motion is a separate setting.
                    tooltip.set({opacity: 255, scale_x: 1, scale_y: 1, translation_x: 0, translation_y: 0});
                    tooltip.show();
                } else {
                    tooltip.set({opacity: 0, scale_x: 0.94, scale_y: 0.94, translation_x: 0,
                        translation_y: 8 * scale});
                    if (bar._side)
                        tooltip.set({translation_y: 0, translation_x: (this._tooltipEdge === 'left' ? -8 : 8) * scale});
                    tooltip.show();
                    easeActor(tooltip, {scale_x: 1, scale_y: 1, translation_x: 0, translation_y: 0,
                        duration: LABEL_OPEN_DURATION}, EMPHASIZED_DECELERATE);
                    easeActor(tooltip, {opacity: 255, duration: LABEL_FADE_DURATION}, STANDARD_DECELERATE);
                }
            }
            this.syncVisibility();
            return GLib.SOURCE_REMOVE;
        };
        // Switching still measures in an idle, outside hover/map dispatch.
        this._tooltipId = switching
            ? GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, show)
            : GLib.timeout_add(GLib.PRIORITY_DEFAULT, button._tooltipDelay ?? LABEL_DELAY, show);
    }

    _resumeTooltip(bar) {
        if (!this._tooltipAfterAlignment || this._tooltipButton?._bar !== bar)
            return;
        this._tooltipId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, this._tooltipAfterAlignment);
        this._tooltipAfterAlignment = null;
    }

    _blocksTooltip(button) {
        if (this._launcherExpanded && button === button._bar.launcher)
            return true;
        if (this._extension._features.get('phone')?.panelOpen)
            return true;
        return this._bars.some(bar => bar.menuOpen &&
            !(button._inOverflow && button._bar === bar && bar._overflowMenu?.isOpen));
    }

    _cancelTooltipSource() {
        if (this._tooltipId)
            GLib.source_remove(this._tooltipId);
        this._tooltipId = 0;
        this._tooltipAfterAlignment = null;
    }

    _endTooltipMorph() {
        if (!this._tooltipMorphIncoming)
            return;
        this._tooltipMorphIncoming = null;
        this._tooltipMorphSerial++;
        this._tooltipLabel.clutter_text.opacity = 255;
        for (const layer of [this._tooltipTextA, this._tooltipTextB]) {
            layer.remove_all_transitions();
            layer.opacity = 0;
        }
        this._tooltipTextBox.hide();
    }

    // Without `animate`, the label goes at once (clicks, drags, menus, teardown).
    _clearTooltip(animate = false) {
        const tooltip = this._tooltip;
        const settings = animate && tooltip?.visible ? St.Settings.get() : null;
        const fade = settings?.enable_animations && settings.reducedMotion !== St.ReducedMotion.REDUCE;
        if (tooltip && !fade)
            this._endTooltipMorph();
        this._cancelTooltipSource();
        this._tooltipButton = null;
        if (!tooltip)
            return;
        if (fade) {
            if (this._tooltipHiding)
                return;
            this._tooltipHiding = true;
            const scale = this._themeContext.scale_factor;
            for (const name of ['opacity', 'scale-x', 'scale-y', 'translation-x', 'translation-y'])
                tooltip.remove_transition(name);
            const side = this._tooltipEdge === 'left' || this._tooltipEdge === 'right';
            easeActor(tooltip, {opacity: 0, scale_x: 0.97, scale_y: 0.97,
                translation_x: side ? (this._tooltipEdge === 'left' ? -4 : 4) * scale : 0,
                translation_y: side ? 0 : 4 * scale,
                duration: LABEL_HIDE_DURATION,
                onComplete: () => {
                    if (!this._tooltipHiding)
                        return;
                    this._tooltipHiding = false;
                    this._tooltipLeft = null;
                    this._tooltipShownButton = null;
                    this._endTooltipMorph();
                    // A morph's geometry eases outlast this fade; none may run on the hidden label.
                    tooltip.remove_all_transitions();
                    this._tooltipLabel.remove_all_transitions();
                    this._tooltipArrow.remove_all_transitions();
                    tooltip.hide();
                    this.syncVisibility();
                }}, EMPHASIZED_ACCELERATE);
            return;
        }
        this._tooltipHiding = false;
        this._tooltipLeft = null;
        this._tooltipShownButton = null;
        tooltip.remove_all_transitions();
        this._tooltipLabel.remove_all_transitions();
        this._tooltipArrow.remove_all_transitions();
        tooltip.hide();
        tooltip.set({opacity: 255, scale_x: 1, scale_y: 1, translation_x: 0, translation_y: 0});
    }

    queueTooltipHide(button) {
        if (this._tooltipButton === button) {
            this._clearTooltip(true);
            // A switch idle may still be pending while the old popover is up.
            this._previews.queueHide();
        } else {
            this._previews.queueHide(button);
        }
        this.syncVisibility();
    }

    hideTooltip(button = null, {fadePreview = false} = {}) {
        if (!button || this._tooltipButton === button)
            this._clearTooltip();
        if (!button || this._previews?.button === button) {
            if (fadePreview)
                this._previews?.close();
            else
                this._previews?.dismiss();
        }
        this.syncVisibility();
    }

    _overrideWorkspaceSwitcher() {
        this._workspaceSwitcherStyles = new WeakMap();
        this._workspaceSwitcherInjection = new InjectionManager();
        const feature = this;
        this._workspaceSwitcherInjection.overrideMethod(WorkspaceSwitcherPopup.prototype, '_redisplayAllPopups',
            original => function (...args) {
                const result = original.apply(this, args);
                if (feature._enabled)
                    feature._syncWorkspaceSwitcherMargins(this);
                return result;
            });
    }

    _syncWorkspaceSwitcherMargins(popup = Main.wm._workspaceSwitcherPopup) {
        if (!popup)
            return;
        const {primaryIndex} = Main.layoutManager;
        const styles = this._workspaceSwitcherStyles;
        for (const monitorPopup of popup) {
            // DeskSheet computes its own clearance from the work area.
            if (monitorPopup._andromedaDeskSwitcher)
                continue;
            const [constraint] = monitorPopup.get_constraints();
            const index = constraint.primary ? primaryIndex : constraint.index;
            const bar = this._enabled && this._bars.find(candidate => candidate.monitorIndex === index);
            const list = monitorPopup._list;
            const current = list.get_style();
            let saved = styles.get(list);
            if (bar && bar._edgeName === 'bottom') {
                if (!saved || current !== saved.applied)
                    saved = {original: current};
                const margin = `margin-bottom: ${bar._sizes.thickness + 12}px;`;
                saved.applied = saved.original ? `${saved.original.replace(/;?\s*$/, ';')} ${margin}` : margin;
                styles.set(list, saved);
                if (current !== saved.applied)
                    list.set_style(saved.applied);
            } else if (saved) {
                if (current === saved.applied)
                    list.set_style(saved.original);
                styles.delete(list);
            }
        }
    }

    // Turned off from the pill's menu: say where to turn it back on. The taskbar owns
    // this source, since turning Phone Link off destroys that feature's own one.
    turnOffPhoneLink() {
        this._settings.set_boolean('phone-enabled', false);
        if (!this._phoneOffSource) {
            const source = new MessageTray.Source({title: 'Phone Link',
                icon: new Gio.FileIcon({file: Gio.File.new_for_path(`${this._extension.path}/icons/phone-symbolic.svg`)})});
            source.connectObject('destroy', () => {
                if (this._phoneOffSource === source)
                    this._phoneOffSource = null;
            }, this);
            Main.messageTray.add(source);
            this._phoneOffSource = source;
        }
        const source = this._phoneOffSource;
        const notification = new MessageTray.Notification({source, title: 'Phone Link is off',
            body: 'You can turn it back on in Andromeda settings.'});
        // Clicking the card or its button opens settings on the Phone Link page,
        // whose first row is the switch.
        const openSettings = () => {
            if (!this._enabled)
                return;
            this._settings.set_string('prefs-initial-page', 'phone');
            this._extension.openPreferences();
        };
        notification.connect('activated', openSettings);
        notification.addAction('Open settings', openSettings);
        source.addNotification(notification);
    }

    disable() {
        this._enabled = false;
        this._disableLaunchFeedback();
        this._trashCancellable?.cancel();
        this._trashCancellable = null;
        this._trashRequest?.destroy();
        this._trashRequest = null;
        this._phoneOffSource?.destroy();
        this._phoneOffSource = null;
        this._disconnectAttentionWindows();
        this._attentionApps.clear();
        this._attentionRequests = null;
        this._workspaceSwitcherInjection.clear();
        this._syncWorkspaceSwitcherMargins();
        this._workspaceSwitcherInjection = this._workspaceSwitcherStyles = null;
        this._stopWindowTitleUpdates();
        settingsWindowTitle = null;
        for (const [window, signals] of this._prefsWindows) {
            for (const id of signals)
                window.disconnect(id);
        }
        this._prefsWindows.clear();
        for (const actor of [Main.panel, Main.panel._leftBox, Main.panel._rightBox])
            actor.disconnectObject(this);
        if (this._panelInsetId)
            GLib.source_remove(this._panelInsetId);
        this._panelInsetId = 0;
        this._syncPanelInset();
        this._touchSwipe?.disable();
        this._touchSwipe = null;
        DND.removeDragMonitor(this._dragMonitor);
        this._dragMonitor = null;
        Clutter.Event.remove_filter(this._menuPressFilter);
        this._menuPressFilter = null;
        this._syncMinimizeEffect(null);
        this._dropInterruptedLamp();
        global.window_manager.disconnectObject(this);
        if (this._stockMinimizeId) {
            GObject.signal_handler_unblock(global.window_manager, this._stockMinimizeId);
            this._stockMinimizeId = 0;
        }
        for (const actor of this._minimizeTransitions.keys())
            this._finishMinimize(global.window_manager, actor);
        this._restoreStartupOverview();
        if (this._drawer()?._gesture)
            this._drawer().close(false);
        this._runningApps.clear();
        this._windowParents.destroy();
        sessionExit.disconnectObject(this);
        sessionExit.release(this);
        global.display.disconnectObject(this);
        global.window_group.disconnectObject(this);
        this._clearIconGeometry();
        Main.layoutManager.disconnectObject(this);
        Main.sessionMode.disconnectObject(this);
        Main.overview.disconnectObject(this);
        this._controls._stateAdjustment.disconnectObject(this);
        this._themeContext.disconnectObject(this);
        disconnectShellStyle(this);
        this._favorites.disconnectObject(this);
        this._appSystem.disconnectObject(this);
        this._tracker.disconnectObject(this);
        this._disableNotificationDots();
        this._hideShortcutNumbers();
        this._shortcutKeymap.disconnectObject(this);
        this._shortcutKeymap = null;
        global.stage.disconnectObject(this);
        this._shortcutNumberBindings.disconnectObject(this);
        this._shortcutNumberBindings = null;
        this._settings.disconnectObject(this);
        global.workspace_manager.disconnectObject(this);
        this._deskNames?.disconnectObject(this);
        this._deskNames = null;
        this._interfaceSettings = null;
        this._mutterSettings?.disconnectObject(this);
        this._mutterSettings = null;
        if (this._deskPillIdle)
            GLib.source_remove(this._deskPillIdle);
        this._deskPillIdle = 0;
        if (this._pending)
            GLib.source_remove(this._pending);
        this._pending = 0;
        if (this._pendingDrop)
            this._saveDrop();
        if (this._rebuildLater)
            global.compositor.get_laters().remove(this._rebuildLater);
        this._rebuildLater = 0;
        this._runRebuild = null;
        this._alignmentChangePending = false;
        this._sizeChangePending = false;
        this._extension._features.get('fullscreen-front')?.setRevealMonitors('taskbar', []);
        this._endTooltipMorph();
        this.hideTooltip();
        this._cancelDrags();
        const bars = this._bars;
        this._bars = [];
        for (const bar of bars)
            bar.destroy(); // LayoutManager untracks destroyed chrome, including its strut.
        // After the bars: a bar can still read deskPillState() until it is destroyed.
        this._deskSwipe.disable();
        this._deskSwipe = null;
        this._restoreBarStacking();
        const desktop = desktopHost();
        setIconCircles(desktop ? this._settings.get_boolean('app-icon-circles') : true);
        setIconShape(desktop ? this._settings.get_string('app-icon-shape') : 'circle');
        setThemedIcons(!!desktop && this._settings.get_boolean('themed-icons'));
        this._tooltipLabel.disconnectObject(this);
        this._tooltipArrow.disconnectObject(this);
        this._previews.destroy();
        this._previews = null;
        this._tooltip.destroy();
        this._tooltipLabel = this._tooltipArrow = null;
        this._tooltipTextBox = this._tooltipTextA = this._tooltipTextB = null;
        this._tooltip = null;
        if (this._dashHeight)
            Object.defineProperty(this._dash, 'get_preferred_height', this._dashHeight);
        else
            delete this._dash.get_preferred_height;
        if (this._dashRedisplayDescriptor)
            Object.defineProperty(this._dash, '_queueRedisplay', this._dashRedisplayDescriptor);
        else
            delete this._dash._queueRedisplay;
        const desks = this._extension._features.get('desks')?._overview;
        desks?._geometryChanged();
        this._dash.visible = desks?._enabled ? false : this._dashVisible;
        if (this._dashDirty)
            this._dash._queueRedisplay();
        this._controls.queue_relayout();
        this._dash = null;
        this._controls = null;
        flushPendingMenus();
    }
}
