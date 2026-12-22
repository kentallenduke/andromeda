import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from '../lib/st.js';

import {adjustAnimationTime} from 'resource:///org/gnome/shell/misc/animationUtils.js';
import * as ParentalControlsManager from 'resource:///org/gnome/shell/misc/parentalControlsManager.js';
import * as SignalTracker from 'resource:///org/gnome/shell/misc/signalTracker.js';
import {BoxPointer} from 'resource:///org/gnome/shell/ui/boxpointer.js';
import * as DND from 'resource:///org/gnome/shell/ui/dnd.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {loadRemoteSearchProviders} from 'resource:///org/gnome/shell/ui/remoteSearch.js';

import {isUserSession} from '../lib/sessionMode.js';
import {appIcon, settingsIcon} from '../lib/appIconOverrides.js';
import {stableTree} from '../lib/a11y.js';
import {deferIconScales} from '../lib/deskIcon.js';
import {ensureAboutComputerDesktopEntry} from '../lib/settingsDesktopEntry.js';
import {markUsed} from '../lib/tipsUsage.js';
import {parseRequirements, requirementsMet, settingsSearchItems} from '../lib/settingsIndex.js';
import {fold, indexText, indexItem, matchIndex} from '../lib/textMatch.js';
import {isSearchWindow, matchWindows, windowDeskLabel} from '../lib/windowSearch.js';
import {hasNautilusPythonAsync} from '../lib/toteScripts.js';
import {SYSTEM_TOGGLES} from '../lib/systemSettings.js';
import {activateTile, watchTiles} from '../lib/qsTileWatch.js';
import {cancelQuickSettingsOpen, openQuickSettings} from '../lib/quickSettingsOpen.js';
import {wantsLightClass, connectShellStyle, disconnectShellStyle} from '../lib/shellStyle.js';
import {cubicBezier, setTimelineBezier} from '../lib/easing.js';
import {IconPlate, IconPlateBackground} from '../lib/iconPlate.js';
import {addIconGrow} from '../lib/iconGrow.js';
import {FOLDER_DISSOLVE_DURATION, FOLDER_ICON_SIZE, FOLDER_ICON_STYLE, folderPreview} from '../lib/folderPreview.js';
import {addSoftShadow} from '../lib/softShadow.js';
import {QuietFocusBoxLayout} from '../lib/quietFocus.js';
import {kickFrame} from '../lib/frameKick.js';
import {DrawerSurface} from '../lib/drawerSurface.js';
import {glassFor, registerGlassProvider, unregisterGlassProvider} from '../lib/glassRegistration.js';
import {DrawerMotionTrace} from '../lib/drawerMotionTrace.js';
import {DrawerRowPool} from '../lib/drawerRowPool.js';
import {settleChildStyles} from '../lib/childStyles.js';
import {addIdleWarmup, addStyleWarmup, WarmupOrder, warmStyleSlice} from '../lib/styleWarmup.js';
import {guardAppDrag} from '../lib/appDrag.js';
import {appMenuIcon} from '../lib/appIconMenu.js';
import {addGroupedMenuShadow, setMenuItemIcon} from '../lib/groupedMenu.js';
import {MAX_FOLDER_APPS, MAX_FOLDER_NAME, UNNAMED_FOLDER, addToFolder, canPersistReconciledLayout, compareNames, createFolder,
    entryId, isSorted, knownRecent, move, moveFolderApp, parseLayout, pushRecent, reconcile, removeFromFolder, renamedApps, resortAfterRename,
    renameFolder, serializeLayout, sortByName} from '../lib/drawerLayout.js';
import {cascadeDuration, edgeScrollDirection, iconCenterAtPoint, slotAtPoint} from '../lib/drawerReorder.js';
import {adjacentSlot, gridColumn} from '../lib/gridSlots.js';
import {ItemSwitch} from '../lib/itemSwitch.js';
import {RevealBounds, RoundedClip} from '../lib/roundedClip.js';
import {SEARCH_ENGINES, WebSuggestions} from '../lib/webSuggestions.js';
import {smoothWheelScroll} from '../lib/smoothScroll.js';
import {TouchSwipe} from '../lib/touchSwipe.js';
import {calculate} from '../lib/drawerCalculator.js';
import {commandEnter} from '../lib/drawerCommands.js';
import {DrawerAnswerCarousel} from './drawerAnswerCarousel.js';
import {DrawerAnswers} from './drawerAnswers.js';
import {DrawerCalculatorCard} from './drawerCalculator.js';
import {DrawerDictionary} from './drawerDictionary.js';
import {ClipboardScope, CommandScope, DesksScope, DownloadsScope, NotesScope, ShortcutsScope} from './drawerScopes.js';
import {DrawerTranslate, DrawerTranslateCard} from './drawerTranslate.js';
import {canRunLocalModel} from '../lib/localModelHardware.js';
import {checkInstalledModelReady} from '../lib/modelServer.js';
import {TranslationVoice} from '../lib/translationVoice.js';
import {clearDictationField, dictationAvailable, dictationHasGrab, resumeFieldDictation,
    setDictationField, startFieldDictation} from './rambler.js';
import {parseDictionaryQuery} from '../lib/dictionary.js';
import {TaskbarAppMenu, destroyMenuAfterPaint, flushPendingMenus} from './taskbar.js';
import {DesktopSnackbar} from './desktopSnackbar.js';
import {confirmEmptyTrash} from '../lib/trash.js';
import {taskbarEdge, taskbarTable, bottomDrawerX, sideDrawerGeometry} from '../lib/taskbarGeometry.js';
import {topBarActor} from '../lib/topBars.js';
import {wholeLineHeight} from '../lib/textLayout.js';
import {motionTime, easeActor, STANDARD, EMPHASIZED_DECELERATE, EMPHASIZED_ACCELERATE,
    STANDARD_DECELERATE, STANDARD_ACCELERATE} from '../lib/motion.js';

const CELL_SIZE = 96;
const GUTTER = 12;
const SIDE_PADDING = 24 - GUTTER / 2;
const ROW_HEIGHT = CELL_SIZE + GUTTER;
const MIN_RECENT_APPS = 4;
const MAX_RECENT_APPS = 12;
const REORDER_DELAY = 120;
const REORDER_CURVE = [0.4, 0, 0, 1];
const REORDER_SCROLL_SPEED = 400;
const DRAWER_ICON_SIZE = 44;
const FOLDER_TARGET_RADIUS = 38;
const FOLDER_ACCEPT_SCALE = 1.27;
const FOLDER_ACCEPT_DURATION = 125;
const FOLDER_PANEL_DURATION = 250;
const FOLDER_COLUMNS = 4;
const FOLDER_ROWS = 4;
const SEARCH_TOP = 42;
const SEARCH_HEIGHT = 52;
const CONTENT_TOP = SEARCH_TOP + SEARCH_HEIGHT + 16;
const RESULTS_TOP = SEARCH_TOP + SEARCH_HEIGHT + 12;
const SCROLL_FADE_HEIGHT = 24;
const FAST_SCROLL_CURVE = [0.42, 0, 0.58, 1];
const standard = cubicBezier(...STANDARD);
const accelerate = cubicBezier(...EMPHASIZED_ACCELERATE);
const decelerate = cubicBezier(0.05, 0.7, 0.1, 1);
// Interpolators.EMPHASIZED: two cubics meeting at (1/6, 0.4).
const emphasized = value => value < 1 / 6
    ? 0.4 * accelerate(value * 6) : 0.4 + 0.6 * decelerate((value - 1 / 6) * 6 / 5);
// Clutter smooth-scroll units to pixels, as in Shell's ScrollGesture.
const SCROLL_MULTIPLIER = 10;
// Remote GNOME providers use search.js's debounce; local app matching is immediate.
const SEARCH_DELAY = 150;
const FILES_ID = 'org.gnome.Nautilus.desktop';
const SETTINGS_ID = 'org.gnome.Settings.desktop';

Gio._promisify(Gio.AppInfo, 'get_default_for_uri_scheme_async');

export function compareApps(a, b) {
    return compareNames(a.get_name(), b.get_name(), a.get_id(), b.get_id());
}

function label(text, styleClass = '') {
    const actor = new St.Label({text, style_class: styleClass,
        x_expand: true, y_align: Clutter.ActorAlign.CENTER});
    actor.clutter_text.set_single_line_mode(true);
    actor.clutter_text.ellipsize = Pango.EllipsizeMode.END;
    return actor;
}

// St restyles a child's subtree when :first-child or :last-child moves.
// Plain actors at the ends keep those pseudo-classes off the other children.
function childStop() {
    return new Clutter.Actor({width: 0, height: 0, reactive: false,
        x_align: Clutter.ActorAlign.START, y_align: Clutter.ActorAlign.START});
}

function addResultStops(container, grid = null) {
    for (let i = 0; i < 2; i++) {
        const stop = childStop();
        stop.accessible_role = Atk.Role.REDUNDANT_OBJECT;
        if (grid) {
            // Both zero-size stops share the first tile's cell, so they add no columns.
            grid.attach(stop, 0, 0, 1, 1);
        } else {
            container.add_child(stop);
        }
    }
}

function resultSubtitle(subtitle, container) {
    const rtl = container.get_text_direction() === Clutter.TextDirection.RTL;
    return `${rtl ? '\u200f• ' : ' • '}${subtitle}`;
}

const DrawerRoot = GObject.registerClass(
class DrawerRoot extends St.Widget {
    // Bars and previews that keep their input, in stacking order.
    // They share the root's parent, so their pick boxes use the same coordinates.
    setPassThrough(actors) {
        const current = this._passThrough ?? [];
        if (actors.length === current.length && actors.every((actor, index) => actor === current[index]))
            return;
        for (const actor of current)
            actor.disconnectObject(this);
        this._passThrough = [...actors];
        for (const actor of actors) {
            actor.connectObject('notify::visible', () => this._repick(), 'destroy', () => {
                this._passThrough = this._passThrough.filter(candidate => candidate !== actor);
                this._repick();
            }, this);
        }
        this._repick();
    }

    _repick() {
        // A pending allocation will already repick the stationary pointer.
        if (this.has_allocation())
            this.queue_relayout();
    }

    vfunc_pick(context) {
        super.vfunc_pick(context);
        for (const child of this.get_children())
            child.pick(context);
        // Log these picks again, above the root and the moving sheet.
        for (const actor of this._passThrough ?? [])
            actor.pick(context);
    }
});

let captionLineHeights;
let captionLargeText;

const DrawerAppCaption = GObject.registerClass(
class DrawerAppCaption extends St.Label {
    vfunc_get_preferred_height(width) {
        // Reserve two lines from the theme font so the icons stay aligned.
        const node = this.get_theme_node();
        let height = captionLineHeights.get(node);
        if (height === undefined) {
            const context = this.clutter_text.get_pango_context();
            const metrics = context.get_metrics(node.get_font(), null);
            height = 2 * Math.ceil((metrics.get_ascent() + metrics.get_descent()) / Pango.SCALE);
            captionLineHeights.set(node, height);
        }
        if (captionLargeText) {
            // The grid can request an unconstrained height. Each button still has a fixed width.
            const content = this.get_parent();
            const button = content?.get_parent();
            if (width < 0 && button) {
                width = content.get_theme_node().adjust_for_width(
                    button.get_theme_node().adjust_for_width(button.natural_width));
            }
            height = Math.max(height, wholeLineHeight(this, node.adjust_for_width(width), Infinity, 2,
                Pango.WrapMode.WORD_CHAR));
        }
        return node.adjust_preferred_height(height, height);
    }

    vfunc_allocate(box) {
        if (!captionLargeText) {
            super.vfunc_allocate(box);
            return;
        }
        this.set_allocation(box);
        const content = this.get_theme_node().get_content_box(box);
        const height = wholeLineHeight(this, content.get_width(), content.get_height(), 2,
            Pango.WrapMode.WORD_CHAR);
        content.y2 = content.y1 + height;
        this.clutter_text.allocate(content);
    }

    vfunc_paint(context) {
        // Pango still draws a first line at zero height.
        if (this.clutter_text.allocation.get_height() > 0)
            super.vfunc_paint(context);
    }
});

const ResultTextLayout = GObject.registerClass(
class ResultTextLayout extends Clutter.LayoutManager {
    vfunc_get_preferred_width() {
        // The expanding text slot takes the width left by the icon and controls.
        return [0, 0];
    }

    vfunc_get_preferred_height(container, forWidth) {
        const height = Math.max(...container.get_children().map(child => child.get_preferred_height(forWidth)[1]));
        return [height, height];
    }

    vfunc_allocate(container, box) {
        const children = container.get_children();
        const [title, subtitle] = children;
        const [width, height] = box.get_size();
        const [, titleWidth] = title.get_preferred_width(-1);
        const subtitleWidth = subtitle?.get_preferred_width(-1)[1] ?? 0;
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        // Keep the subtitle beside a short title; give it room before ellipsizing the title.
        const subtitleSpace = Math.min(subtitleWidth, Math.max(0, width - 16 * scale));
        const widths = [Math.min(titleWidth, width - subtitleSpace)];
        widths.push(Math.min(subtitleWidth, width - widths[0]));
        const rtl = container.get_text_direction() === Clutter.TextDirection.RTL;
        let x = 0;
        children.forEach((child, index) => {
            const [, naturalHeight] = child.get_preferred_height(widths[index]);
            const h = Math.min(height, Math.ceil(naturalHeight));
            const left = box.x1 + (rtl ? width - x - widths[index] : x);
            const childBox = new Clutter.ActorBox();
            childBox.set_origin(Math.round(left), Math.round(box.y1 + (height - h) / 2));
            childBox.set_size(Math.round(left + widths[index]) - Math.round(left), Math.round(h));
            child.allocate(childBox);
            x += widths[index];
        });
    }
});

const DrawerScopeRow = GObject.registerClass(
class DrawerScopeRow extends St.Button {
    vfunc_get_preferred_height(width) {
        // StViewport uses the minimum, even when Large Text outgrows the row's CSS minimum.
        const [, height] = super.vfunc_get_preferred_height(width);
        return [height, height];
    }
});

const DrawerFastScroller = GObject.registerClass(
class DrawerFastScroller extends St.Widget {
    _init(drawer) {
        super._init({reactive: true, style_class: 'andromeda-drawer-fast-scroll', visible: false});
        this._drawer = drawer;
        this._scale = drawer._themeContext.scale_factor;
        this._targetSection = null;
        this._highlightedButton = null;
        this._highlightId = 0;
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._track = new St.Widget({style_class: 'andromeda-drawer-scroll-track'});
        this._thumb = new St.Widget({style_class: 'andromeda-drawer-scroll-thumb'});
        this._popup = new St.Label({style_class: 'andromeda-drawer-scroll-letter',
            visible: false, opacity: 0, x_align: Clutter.ActorAlign.CENTER});
        for (const actor of [this._track, this._thumb, this._popup])
            this.add_child(actor);
        const adjustment = drawer._scroll.vadjustment;
        adjustment.connectObject('notify::value', () => this.queueSync(),
            'notify::upper', () => this.queueSync(),
            'notify::page-size', () => this.queueSync(), this);
        this.connectObject('event', (_actor, event) => this._event(event), 'destroy', () => {
            this._clearHighlight(false);
            this._grab?.dismiss();
            if (this._syncId)
                GLib.source_remove(this._syncId);
            adjustment.disconnectObject(this);
        }, this);
    }

    _event(event) {
        const type = event.type();
        const sections = this._drawer._scrollSections;
        const adjustment = this._drawer._scroll.vadjustment;
        if (type === Clutter.EventType.TOUCH_BEGIN ||
            type === Clutter.EventType.BUTTON_PRESS && event.get_button() === 1) {
            const [, y] = event.get_coords();
            const [, top] = this.get_transformed_position();
            const thumbY = this._thumb.translation_y;
            if (this._grab || y < top + thumbY || y > top + thumbY + this._thumb.height)
                return Clutter.EVENT_PROPAGATE;
            this._drawer._wheelScroll.stop();
            this._offset = y - top - thumbY;
            this._grab = global.stage.grab(this);
            const section = sections.findLast(item => this._sectionOffset(item) <= adjustment.value);
            this._popup.text = section?.name ?? '';
            this._popup.y = Math.clamp(thumbY - 24 * this._scale,
                0, Math.max(0, this.height - this._popup.height));
            this._setActive(true);
            this._selectSection(section);
            return Clutter.EVENT_STOP;
        }
        if (type === Clutter.EventType.MOTION || type === Clutter.EventType.TOUCH_UPDATE) {
            if (!this._grab)
                return Clutter.EVENT_PROPAGATE;
            const [, y] = event.get_coords();
            const [, top] = this.get_transformed_position();
            const travel = this.height - this._thumb.height;
            const fraction = Math.clamp((y - top - this._offset) / Math.max(1, travel), 0, 1);
            this._thumb.translation_y = Math.round(fraction * travel);
            if (!sections.length) {
                const {lower, upper, page_size: pageSize} = adjustment;
                adjustment.value = lower + fraction * Math.max(0, upper - pageSize - lower);
                return Clutter.EVENT_STOP;
            }
            const section = sections[Math.min(sections.length - 1, Math.floor(fraction * sections.length))];
            this._selectSection(section);
            this._popup.text = section.name;
            this._popup.y = Math.clamp(this._thumb.translation_y - 24 * this._scale,
                0, Math.max(0, this.height - this._popup.height));
            return Clutter.EVENT_STOP;
        }
        if ([Clutter.EventType.BUTTON_RELEASE, Clutter.EventType.TOUCH_END,
            Clutter.EventType.TOUCH_CANCEL].includes(type)) {
            if (!this._grab)
                return Clutter.EVENT_PROPAGATE;
            this.stop();
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _selectSection(section) {
        if (!this._grab || !section || this._targetSection === section)
            return;
        this._clearHighlight();
        this._targetSection = section;
        const adjustment = this._drawer._scroll.vadjustment;
        const max = Math.max(0, adjustment.upper - adjustment.page_size);
        this._drawer._wheelScroll.stop();
        adjustment.value = Math.min(max, this._sectionOffset(section));
        // Section scrolling is immediate. Let its adjustment notifications settle
        // before activating, and discard letters passed over in the same frame.
        this._highlightId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._highlightId = 0;
            if (this._grab && this._targetSection === section) {
                const button = this._drawer._appButtons.get(section.id) ?? this._drawer._folderButtons.get(section.id);
                if (button) {
                    this._highlightedButton = button;
                    this._scaleButton(button, true);
                }
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _sectionOffset(section) {
        // The first section also takes the thumb back to the top of the recent row.
        if (section.row === 0)
            return this._drawer._scroll.vadjustment.lower;
        const button = this._drawer._appButtons.get(section.id) ?? this._drawer._folderButtons.get(section.id);
        const top = button ? this._drawer._buttonScrollBounds(button).top : NaN;
        return Number.isFinite(top) ? top : section.row * ROW_HEIGHT * this._scale;
    }

    _scaleButton(button, active, animate = true) {
        const settings = St.Settings.get();
        const duration = animate && settings.enable_animations &&
            settings.reducedMotion !== St.ReducedMotion.REDUCE ? (active ? 225 : 275) : 0;
        easeActor(button, {scale_x: active ? 1.15 : 1, scale_y: active ? 1.15 : 1, duration}, FAST_SCROLL_CURVE);
    }

    _clearHighlight(animate = true) {
        if (this._highlightId)
            GLib.source_remove(this._highlightId);
        this._highlightId = 0;
        this._targetSection = null;
        if (this._highlightedButton)
            this._scaleButton(this._highlightedButton, false, animate);
        this._highlightedButton = null;
    }

    configure(width, height, scale) {
        const trackHeight = Math.max(0, height - (14 + 28) * scale);
        if (this._grab && trackHeight !== this.height)
            this.stop(false);
        this._scale = scale;
        // Keep the 58px touch target. The idle thumb ends 8px inside
        // the straight card edge; the track stops before its bottom radius.
        this.set_position(width - (8 + 34) * scale, 14 * scale);
        this.set_size(58 * scale, trackHeight);
        this._track.set_position(27 * scale, 0);
        this._track.set_size(6 * scale, this.height);
        this._thumb.set_position(26 * scale, 0);
        this._thumb.width = 8 * scale;
        this._popup.set_position(-40 * scale, 0);
        this._popup.set_size(58 * scale, 48 * scale);
        this.queueSync();
    }

    queueSync() {
        if (this._syncId)
            return;
        this._syncId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._syncId = 0;
            const {lower, upper, page_size: pageSize, value} = this._drawer._scroll.vadjustment;
            const range = upper - lower;
            const max = range - pageSize;
            this.visible = this._drawer._grid.visible && max > 0 && this.height > 0;
            this.opacity = this._drawer._folderView ? this._drawer._browse.opacity : this._drawer._grid.opacity;
            this.reactive = this.visible && this.opacity === 255 &&
                !this._drawer._terms.length && !this._drawer._searchTimeline;
            if (!this.reactive)
                this.stop();
            // The adjustment advances on every frame during drag auto-scroll.
            if (!this._grab) {
                const height = range > 0 ? Math.round(this.height * pageSize / range) : this.height;
                this._thumb.height = Math.min(this.height, Math.max(52 * this._scale, height));
                this._thumb.translation_y = Math.round(Math.max(0, this.height - this._thumb.height) *
                    (max > 0 ? (value - lower) / max : 0));
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _setActive(active, animate = true) {
        const duration = animate && St.Settings.get().enable_animations &&
            St.Settings.get().reduced_motion !== St.ReducedMotion.REDUCE ? 150 : 0;
        easeActor(this._track, {x: (active ? 26 : 27) * this._scale,
            width: (active ? 8 : 6) * this._scale, duration});
        easeActor(this._thumb, {x: (active ? 25 : 26) * this._scale,
            width: (active ? 10 : 8) * this._scale, duration});
        this._popup.remove_all_transitions();
        const showLetter = active && this._drawer._scrollSections.length > 0;
        if (showLetter)
            this._popup.show();
        easeActor(this._popup, {opacity: showLetter ? 255 : 0, duration: duration ? (showLetter ? 200 : 150) : 0,
            onComplete: () => {
                if (!showLetter)
                    this._popup.hide();
            }}, showLetter ? STANDARD_DECELERATE : STANDARD_ACCELERATE);
    }

    stop(animate = true) {
        this._clearHighlight(animate);
        if (!this._grab) {
            if (!animate && this._popup.visible)
                this._setActive(false, false);
            return;
        }
        this._grab.dismiss();
        this._grab = null;
        this._setActive(false, animate);
        this.queueSync();
    }
});

const DrawerAppButton = GObject.registerClass(
class DrawerAppButton extends St.Button {
    _init(drawer, app, params) {
        super._init(params);
        this._drawer = drawer;
        this.app = app;
        this._delegate = this;
        this._dragging = false;
        this._dragStartScale = 1;
        this._menu = null;
        this._menuShowing = false;
        this.connect('popup-menu', () => this.popupMenu(true));
        const rightClick = new Clutter.ClickGesture({
            required_button: Clutter.BUTTON_SECONDARY, recognize_on_press: true});
        rightClick.connect('recognize', () => this.popupMenu());
        this.add_action(rightClick);
        const longPress = new Clutter.LongPressGesture();
        longPress.connect('recognize', () => this.popupMenu());
        this.add_action(longPress);
        this._draggable = DND.makeDraggable(this, {timeoutThreshold: 200});
        guardAppDrag(this._draggable, event => {
            // Release can arrive before Shell dispatches its queued drag motion.
            if (drawer._gridDrag?.source === this) {
                const [x, y] = event.get_coords();
                drawer._leaveDragBounds(x, y);
                if (drawer._gridDrag)
                    drawer._updateGridDrag(x, y);
            }
        });
        this._draggable.connectObject('drag-begin', () => {
            this._dragStartScale = this._iconGrow.setHeld(true);
            this._setDragging(true);
            if (!drawer._beginGridDrag(this))
                drawer.close();
            Main.overview.beginItemDrag(this);
        }, 'drag-cancelled', () => {
            // Cancellation starts snap-back; the source is still owned by DND.
            this._draggable._dragActor?.remove_transition('scale-x');
            this._draggable._dragActor?.remove_transition('scale-y');
            this._draggable._grab?.disconnectObject(this);
            drawer._endGridDrag();
            Main.overview.cancelledItemDrag(this);
        }, 'drag-end', () => {
            this._draggable._grab?.disconnectObject(this);
            drawer._endGridDrag();
            this._setDragging(false);
            this._iconGrow.setHeld(false);
            Main.overview.endItemDrag(this);
            if (drawer._enabled)
                drawer._queueRefresh();
        }, this);
        this.connect('destroy', () => {
            if (this._dragging) {
                this._setDragging(false);
                Main.overview.endItemDrag(this);
            }
            this._draggable.disconnectObject(this);
            this._destroyMenu();
            this._draggable = null;
        });
    }

    _setDragging(dragging) {
        this._dragging = dragging;
        this._drawer._dragSource = dragging ? this : null;
        const taskbar = this._drawer._taskbar;
        if (taskbar) {
            taskbar._dragging = dragging;
            taskbar.syncVisibility();
            if (!dragging)
                taskbar.clearDropTargets();
        }
    }

    cancelDrag() {
        if (!this._draggable._grab)
            return;
        if (!this._draggable._animationInProgress)
            this._draggable._cancelDrag(global.get_current_time());
        this._draggable._dragActor?.remove_all_transitions();
    }

    popupMenu(keyboard = false) {
        const drawer = this._drawer;
        if (!drawer._enabled || !drawer.isOpen || this._dragging)
            return;
        drawer._closeMenu();
        this.cancelDrag();
        // Disabling the recognizer also cancels a press waiting to become a drag.
        this._draggable._dndGesture.enabled = false;
        if (!this._menu) {
            this._menu = this.folderId ? new PopupMenu.PopupMenu(this._iconPlate, 0.5, St.Side.TOP) :
                new TaskbarAppMenu(this._iconPlate, St.Side.TOP,
                {context: 'drawer', onEmptyTrash: () => drawer.confirmEmptyTrash(),
                    getAppUninstall: () => drawer._extension._features.get('app-uninstall'),
                    getDesks: () => drawer._extension._features.get('desks'),
                    isEnabled: () => drawer._enabled,
                    launchNewWindow: (app, activate) => {
                        if (drawer._taskbar)
                            drawer._taskbar.launchNewWindowFromMenu(app, activate);
                        else
                            activate();
                    },
                    favoritesSection: true, showSingleWindows: true});
            const menu = this._menu;
            if (this.folderId)
                menu.addAction('Rename', () => drawer._queueFolderRename(this.folderId));
            else
                menu.setApp(this.app);
            menu.actor.add_style_class_name('andromeda-desktop-menu');
            menu.actor.add_style_class_name('andromeda-taskbar-menu');
            menu.actor.add_style_class_name('andromeda-drawer-menu');
            addGroupedMenuShadow(menu);
            Main.uiGroup.add_child(menu.actor);
            menu.actor.hide();
            drawer._menuManager.addMenu(menu);
            menu.connectObject('open-state-changed', (_menu, open) => {
                this._draggable._dndGesture.enabled = !open;
                if (open) {
                    this._menuShowing = true;
                    drawer._menuButton = this;
                } else {
                    if (drawer._menuButton === this)
                        drawer._menuButton = null;
                }
            }, 'menu-closed', () => {
                this._menuShowing = false;
                if (drawer._resultsPending)
                    drawer._queueResultsRender();
            }, this);
            // Sections emit their own activation signal. Stock callbacks have
            // already run by this point; pinning and closing keep the sheet up.
            if (this.app) {
                menu.connectObject('activate', (_menu, item) => {
                    if (![menu._toggleFavoriteItem, menu._quitItem].includes(item))
                        drawer.close();
                }, this);
                menu._actionSection.connectObject('activate', () => drawer.close(), this);
            }
        }
        const menu = this._menu;
        menu.actor[wantsLightClass()
            ? 'add_style_class_name' : 'remove_style_class_name']('andromeda-taskbar-light');
        Main.uiGroup.set_child_above_sibling(menu.actor, drawer._actor);
        drawer._menuButton = this;
        menu.open();
        if (keyboard)
            menu.actor.navigate_focus(null, St.DirectionType.TAB_FORWARD, false);
    }

    _destroyMenu() {
        this._menuShowing = false;
        if (!this._menu)
            return;
        const menu = this._menu;
        this._menu = null;
        menu.disconnectObject(this);
        menu._actionSection?.disconnectObject(this);
        menu.close({animate: false});
        this._drawer._menuManager.removeMenu(menu);
        if (this._drawer._menuButton === this)
            this._drawer._menuButton = null;
        destroyMenuAfterPaint(menu, this._drawer);
    }

    getDragActor() {
        const sprite = this.folderId ? this._drawer._createFolderIcon(this._folderEntry) :
            new IconPlate(this.app, DRAWER_ICON_SIZE);
        if (this.folderId) {
            const syncStyle = () => sprite[wantsLightClass()
                ? 'add_style_class_name' : 'remove_style_class_name']('andromeda-drawer-light');
            syncStyle();
            connectShellStyle(syncStyle, sprite);
            sprite.connect('destroy', () => disconnectShellStyle(sprite));
        }
        const gridDrag = this._drawer._gridDrag?.source === this;
        const startScale = this._dragging ? this._dragStartScale : 1;
        if (gridDrag || startScale !== 1) {
            sprite.set_pivot_point(0.5, 0.5);
            const mappedId = sprite.connect('notify::mapped', () => {
                if (!sprite.mapped)
                    return;
                sprite.disconnect(mappedId);
                // Only the drawer owns this sprite's growth. Stock DND takes
                // over its scale for snap-back after drag-cancelled.
                sprite.set_scale(startScale, startScale);
                const scale = gridDrag ? 1.2 : 1;
                easeActor(sprite, {scale_x: scale, scale_y: scale, duration: 200},
                    gridDrag ? REORDER_CURVE : STANDARD);
            });
        }
        if (gridDrag) {
            // Stock DND normally waits for a second motion after recognition.
            this._draggable._queueUpdateDragHover();
        }
        return sprite;
    }

    getDragActorSource() {
        return this._iconPlate;
    }
});

export class AppDrawerFeature {
    constructor(extension, settings) {
        this._extension = extension;
        this._settings = settings;
        this._scopes = [];
    }

    enable() {
        this._enabled = true;
        this._trashCancellable = new Gio.Cancellable();
        this._trashRequest = null;
        this.isOpen = false;
        this.launcherMonitor = -1;
        this._grab = null;
        this._barTouch = null;
        this._grabRevokedId = 0;
        this._dictationField = null;
        this._dictationKey = null;
        this._dictationIntro = null;
        this._windowsHiddenFromPick = false;
        this._desktopEntryCancellable = new Gio.Cancellable();
        ensureAboutComputerDesktopEntry(this._extension.path, this._desktopEntryCancellable).catch(error => {
            if (!error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                console.warn(`Andromeda About This Computer desktop entry: ${error.message}`);
        });
        this._overOverview = false;
        this._layoutId = 0;
        this._paintId = this._animationLater = 0;
        this._warmTranslation = null;
        this._afterPaint = null;
        this._sheetRect = null;
        this._timeline = null;
        this._searchTimeline = null;
        this._searchPaintId = this._searchIdleId = 0;
        this._searching = false;
        this._skipSearchTransition = false;
        this._searchStarting = false;
        this._searchLayout = [];
        this._searchHeight = 0;
        this._searchProgress = 1;
        this._gesture = null;
        this._handleDrag = null;
        this._handleGrab = null;
        this._openProgress = 0;
        this._scrollSequence = null;
        this._refreshId = 0;
        this._gridBuildId = 0;
        this._refreshPending = false;
        this._overviewHiddenId = 0;
        this._queryFocusId = 0;
        this._searchTimeoutId = 0;
        this._generation = 0;
        this._queryText = '';
        this._terms = [];
        this._renderedQuery = '';
        this._renderedTerms = [];
        this._renderedGeneration = -1;
        this._previous = new Map();
        this._providerResults = new Map();
        this._providers = [];
        this._resultRows = new Map();
        this._resultSections = new Map();
        this._parkedRows = new DrawerRowPool();
        this._parkedSections = new Map();
        this._warmResultKeys = null;
        this._rowBuild = null;
        this._windowSearch = {windows: new Set(), watched: new Set(), matches: []};
        this._windowSearchNames = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'});
        this._foreignSettings = new Map();
        this._tileWatch = null;
        this._tileIndex = [];
        this._settingsIndex = null;
        this._appIndex = null;
        this._panelKeywords = new Map();
        this._searchPrewarmId = 0;
        this._searchDataCancellable = new Gio.Cancellable();
        this._browser = null;
        this._gridButtons = [];
        this._gridEntries = [];
        this._folderButtons = new Map();
        this._folderView = null;
        this._closingFolder = null;
        this._folderRenameId = 0;
        this._pendingFolderDissolve = null;
        this._gridDrag = null;
        this._retiredGridDragSource = null;
        this._moveFocusButton = null;
        this._moveFocusId = 0;
        this._pickThroughDragClose = false;
        this._recentButtons = [];
        this._activeRecentApps = null;
        this._recentMotionId = 0;
        this._dragSource = null;
        this._appButtons = new Map();
        this._apps = [];
        this._appsById = new Map();
        this._layoutSorted = true;
        this._writingLayout = null;
        this._sortUndo = null;
        this._sortSnackbar = null;
        this._columns = 6;
        this._scrollSections = [];
        this._resultButtons = [];
        this._pressedResultButtons = new Set();
        this._resultsPending = false;
        this._resultsRenderId = 0;
        this._resultRevealButton = null;
        this._resultRevealPaintId = this._resultRevealIdleId = 0;
        this._resetSearchScroll = false;
        this._appResults = [];
        this._webSuggestions = [];
        this._webCancellable = null;
        this._webSuggestionsClient = new WebSuggestions();
        this._dictionary = new DrawerDictionary(`${this._extension.path}/data/dictionary/oewn-2025.bin`);
        this._dictionaryQueryEnabled = false;
        this._calculation = null;
        const options = {settings: this._settings, changed: () => this._queueResultsRender(),
            openSetting: entry => this._openSetting(entry)};
        this._scopes = [
            {after: 'applications', key: 'command', title: 'Command', source: new CommandScope(options)},
            {after: 'applications', key: 'desks', title: 'Desks', source: new DesksScope(options)},
            {after: 'settings', key: 'shortcuts', title: 'Keyboard shortcuts', source: new ShortcutsScope(options)},
            {after: 'web', key: 'clipboard', title: 'Clipboard', source: new ClipboardScope(options)},
            {after: 'web', key: 'notes', title: 'Notes', source: new NotesScope(options)},
            {after: 'web', key: 'downloads', title: 'Downloads', source: new DownloadsScope(options)},
        ];
        for (const {source} of this._scopes)
            source.enable();
        this._translate = null;
        this._translateCanRunModel = canRunLocalModel();
        this._translateSetupChecked = false;
        this._translateSetupCancellable = null;
        this._translationVoice = new TranslationVoice(this._extension.path);
        this._heard = null;
        this._appSystem = Shell.AppSystem.get_default();
        this._parentalControls = ParentalControlsManager.getDefault();
        this._searchSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.search-providers'});
        this._a11ySettings = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.keyboard'});
        this._captionSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        this._answers = new DrawerAnswers(this._settings, this._captionSettings, () => this._queueResultsRender(),
            () => global.display.get_monitor_scale(this._monitorIndex));
        this._captionSettings.connectObject('changed::text-scaling-factor', settings => {
            captionLargeText = settings.get_double('text-scaling-factor') > 1;
        }, this);
        captionLargeText = this._captionSettings.get_double('text-scaling-factor') > 1;
        // Theme and DPI changes replace St theme nodes. Font options can change on the same node.
        captionLineHeights = new WeakMap();
        this._captionBackend = global.stage.context.get_backend();
        this._captionBackend.connectObject('font-changed', () => {
            captionLineHeights = new WeakMap();
        }, this);
        this._themeContext = St.ThemeContext.get_for_stage(global.stage);
        this._controls = Main.overview._overview.controls;

        this._actor = new DrawerRoot({reactive: true, visible: false,
            accessible_name: 'App drawer'});
        this._menuManager = new PopupMenu.PopupMenuManager(this._actor);
        this._menuButton = null;
        // Keep the menu's source inside the drawer without making the grid a hover target.
        this._gridMenuAnchor = new St.Widget({width: 0, height: 0, opacity: 0});
        this._actor.add_child(this._gridMenuAnchor);
        this._scrim = new St.Widget({style_class: 'andromeda-drawer-scrim', reactive: false});
        this._scrim.hide();
        Shell.util_set_hidden_from_pick(this._scrim, true);
        Main.uiGroup.add_child(this._scrim);
        this._actor.bind_property('visible', this._scrim, 'visible', GObject.BindingFlags.SYNC_CREATE);
        this._sheetClip = new St.Widget();
        this._sheetClip.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._actor.add_child(this._sheetClip);
        // Translate a parent of the cached card. Translating the effect's own
        // actor calls queue_redraw(), invalidating its source texture each tick.
        this._sheetMotion = new St.Widget();
        this._sheetMotion.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._sheetClip.add_child(this._sheetMotion);
        this._panel = new St.Widget({style_class: 'andromeda-app-drawer',
            layout_manager: new Clutter.BinLayout(), reactive: true});
        this._sheetMotion.add_child(this._panel);
        // Bound before the offscreen effect: the scroll grid can be much taller
        // than the sheet, and an effect cannot bound its own input framebuffer.
        this._panel.add_effect_with_name('andromeda-drawer-bounds', new RevealBounds());
        this._surface = new DrawerSurface();
        this._panel.add_effect_with_name('andromeda-drawer-surface', this._surface);
        this._panelContent = new St.BoxLayout({style_class: 'andromeda-drawer-layout',
            orientation: Clutter.Orientation.VERTICAL, x_expand: true, y_expand: true,
            style: 'spacing: 0;'});
        this._panelContent.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._panel.add_child(this._panelContent);
        // An unmarked strip above the search pill: dragging it down closes the drawer.
        this._handleBand = new St.Widget({reactive: true, can_focus: false,
            x_expand: true, y_expand: true, y_align: Clutter.ActorAlign.START});
        this._panel.add_child(this._handleBand);
        this._handleBand.connectObject('button-press-event', (_actor, event) => this._handlePress(event),
            'captured-event', (_actor, event) => this._handleDrag ? this._handleEvent(event) : Clutter.EVENT_PROPAGATE, this);
        this._entry = new St.Entry({style_class: 'andromeda-drawer-search',
            hint_text: 'Search web and more', can_focus: true, x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            accessible_name: 'Search web and more'});
        this._entry.get_hint_actor().x_align = Clutter.ActorAlign.START;
        this._entry.set_primary_icon(new St.Bin({style_class: 'andromeda-drawer-search-icon',
            y_align: Clutter.ActorAlign.CENTER,
            child: new St.Icon({icon_name: 'system-search-symbolic', icon_size: 24,
                x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER})}));
        this._clearIcon = new St.Button({style_class: 'andromeda-drawer-clear',
            visible: false, can_focus: true, reactive: true, accessible_name: 'Clear search',
            child: new St.Icon({icon_name: 'window-close-symbolic', icon_size: 24})});
        this._micIcon = new St.Button({style_class: 'andromeda-drawer-mic',
            can_focus: true, reactive: true, accessible_name: 'Dictate',
            child: new St.Icon({gicon: Gio.icon_new_for_string(`${this._extension.path}/icons/andromeda-microphone-symbolic.svg`),
                icon_size: 24})});
        const secondary = new St.Widget({layout_manager: new Clutter.BinLayout()});
        secondary.add_accessible_state(Atk.StateType.HORIZONTAL);
        secondary.add_child(this._clearIcon);
        secondary.add_child(this._micIcon);
        this._entry.set_secondary_icon(secondary);
        this._releaseSearchIconScales = deferIconScales(this._entry);
        this._syncSearchIcon();
        this._clearIcon.connectObject('clicked', () => {
            this._entry.grab_key_focus();
            this._entry.set_text('');
        }, this);
        this._micIcon.connectObject('clicked', () => this._dictate(), this);
        this._settings.connectObject('changed::rambler-enabled', () => this._syncDictationField(), this);
        this._searchBox = new St.Bin({height: SEARCH_HEIGHT * this._themeContext.scale_factor,
            x_expand: true, child: this._entry});
        this._panelContent.add_child(this._searchBox);
        this._searchGap = new St.Widget();
        this._panelContent.add_child(this._searchGap);
        this._content = new St.Viewport({style_class: 'andromeda-drawer-content',
            layout_manager: new Clutter.BinLayout(), x_expand: true});
        this._content.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._grid = new St.Widget({layout_manager: new Clutter.GridLayout({
            column_homogeneous: true}), x_expand: true, y_expand: true, y_align: Clutter.ActorAlign.START});
        this._grid.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._grid.remove_accessible_state(Atk.StateType.FOCUSABLE);
        this._gridFocus = new St.Widget({width: 0, height: 0, reactive: false,
            x_expand: true, y_expand: true,
            x_align: Clutter.ActorAlign.START, y_align: Clutter.ActorAlign.START, accessible_name: 'App grid'});
        this._grid.bind_property('visible', this._gridFocus, 'can-focus', GObject.BindingFlags.SYNC_CREATE);
        this._grid._delegate = this._gridDropDelegate(this._grid);
        this._gridDragMonitor = {dragMotion: ({source, x, y}) => {
            if (this._gridDrag && this._gridDrag.source === source) {
                if (this._leaveDragBounds(x, y))
                    source._draggable._queueUpdateDragHover();
                if (this._gridDrag)
                    this._updateGridDrag(x, y);
            }
            return DND.DragMotionResult.CONTINUE;
        }};
        DND.addDragMonitor(this._gridDragMonitor);
        this._browse = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL,
            x_expand: true, y_expand: true, y_align: Clutter.ActorAlign.START});
        this._browse.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._recentSection = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL});
        this._recentSection.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._recentSection.hide();
        this._recentRow = new St.Widget({layout_manager: new Clutter.GridLayout(),
            accessible_name: 'Recent apps'});
        if (this._grid.get_text_direction() === Clutter.TextDirection.RTL) {
            // GridLayout packs its occupied columns together even when a row is short.
            this._grid.x_align = this._recentRow.x_align = Clutter.ActorAlign.START;
        }
        this._recentRow.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._recentDivider = new St.Widget({style_class: 'andromeda-drawer-recent-divider'});
        this._recentSection.add_child(this._recentRow);
        this._recentSection.add_child(this._recentDivider);
        this._browse.add_child(childStop());
        this._browse.add_child(this._recentSection);
        this._browse.add_child(this._grid);
        this._browse.add_child(childStop());
        this._results = new St.BoxLayout({style_class: 'andromeda-drawer-results',
            orientation: Clutter.Orientation.VERTICAL, visible: false, x_expand: true,
            y_expand: true, y_align: Clutter.ActorAlign.START});
        this._results.add_accessible_state(Atk.StateType.HORIZONTAL);
        addResultStops(this._results);
        // Keep the stop first and visible so St's :first-child never moves to the browse grid.
        this._content.add_child(this._gridFocus);
        // An accessibility client can focus the stop directly while search hides the grid.
        this._gridFocus.connect('key-focus-in', stop => {
            if (!stop.can_focus)
                this._entry.grab_key_focus();
        });
        this._content.add_child(this._browse);
        this._content.add_child(this._results);
        this._content.add_child(childStop());
        this._scroll = new St.ScrollView({style_class: 'andromeda-drawer-scroll',
            overlay_scrollbars: true, x_expand: true, child: this._content,
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.EXTERNAL});
        this._wheelScroll = smoothWheelScroll(this._scroll, {touchpad: true});
        // Bound the fade's offscreen texture to the viewport. St owns the "fade" name.
        this._scroll.add_effect_with_name('andromeda-drawer-scroll-bounds', new RevealBounds());
        this._scroll.add_effect_with_name('andromeda-drawer-scroll-fade', new St.ScrollViewFade({fade_edges: false}));
        this._body = new St.Widget({clip_to_allocation: true});
        this._body.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._body.add_child(childStop());
        this._body.add_child(this._scroll);
        this._fastScroller = new DrawerFastScroller(this);
        this._body.add_child(this._fastScroller);
        this._bodyEndStop = childStop();
        this._body.add_child(this._bodyEndStop);
        this._panelContent.add_child(this._body);
        this._panel.connectObject('button-press-event', (_panel, event) => {
            if (event.get_button() === Clutter.BUTTON_SECONDARY && this._isGridMenuSpace(event) &&
                this._openGridMenu(event.get_coords()))
                return Clutter.EVENT_STOP;
            return Clutter.EVENT_PROPAGATE;
        }, this);
        const longPress = new Clutter.LongPressGesture({required_button: Clutter.BUTTON_PRIMARY,
            cancel_threshold: St.Settings.get().drag_threshold});
        longPress.connectObject('should-handle-sequence', (_gesture, event) =>
            this._canCloseGesture() && this._isGridMenuSpace(event), 'recognize', () => {
            this._openGridMenu(longPress.get_point_event(-1).get_coords());
        }, this._panel);
        this._panel.add_action(longPress);
        this._entry.clutter_text.connectObject('text-changed', () => {
            this._heard = this._dictationField?.inserting;
            this._queryChanged();
        }, this);
        const answersChanged = () => {
            this._answers.clearDisabled();
            if (this.isOpen && this._terms.length)
                this._queryChanged();
        };
        this._settings.connectObject('changed::drawer-web-suggestions', () => {
            this._cancelWebSuggestions();
            this._webSuggestions = [];
            if (!this._settings.get_boolean('drawer-web-suggestions'))
                this._webSuggestionsClient.destroy();
            this._queueRowWarmup();
            this._queryChanged();
        }, 'changed::drawer-search-engine', () => {
            this._cancelWebSuggestions();
            this._webSuggestions = [];
            this._queueRowWarmup();
            this._queryChanged();
        }, 'changed::drawer-web-suggestions-asked', () => {
            this._queueRowWarmup();
            if (this.isOpen)
                this._queueResultsRender();
        }, 'changed::drawer-layout', () => {
            if (this._settings.get_string('drawer-layout') === this._writingLayout)
                return;
            this._sortSnackbar?.dismiss();
            this._queueRefresh();
        }, 'changed::drawer-layout-custom', () => this._syncGridMenuOrder(),
        'changed::drawer-show-recent', () => this._syncRecentSetting(true),
        'changed::drawer-recent-apps', () => {
            if (this._settings.get_boolean('drawer-show-recent'))
                this._syncRecentRow();
        }, 'changed::drawer-search-windows', () => {
            this._windowSearch.matches = null;
            this._queueResultsRender();
        }, 'changed::local-model-server', () => this._queueResultsRender(),
        'changed::drawer-calculator', () => {
            if (this.isOpen && this._terms.length && !this._translate)
                this._queryChanged();
        }, 'changed::drawer-time', answersChanged,
        'changed::drawer-weather', answersChanged,
        'changed::drawer-wikipedia', () => {
            this._settings.set_boolean('drawer-wikipedia-asked', true);
            answersChanged();
        },
        'changed::drawer-wikipedia-asked', answersChanged,
        'changed::drawer-translate', () => {
            if (this.isOpen && this._terms.length)
                this._queryChanged();
        }, 'changed::drawer-dictionary', () => {
            if (!this._settings.get_boolean('drawer-dictionary')) {
                this._dictionaryQueryEnabled = false;
                this._dictionary.trim();
                if (this._answers.dictionaryQuery || this._answers.hasBareTopic)
                    this._queryChanged();
                else
                    this._queueResultsRender();
            }
        }, this);
        Main.layoutManager.addTopChrome(this._actor);
        this._glass = registerGlassProvider(update => update(this._sheetMotion, () => ({
            sources: [{actor: this._panel, opacity: this._warmTranslation === null ? 1 : 0}],
        })));
        const canWarm = () => !this.isOpen && !this._gridBuildId &&
            !this._dragSource && !this._gesture && !this._handleDrag && !this._gridDrag;
        this._styleWarmup = addStyleWarmup(this._actor, canWarm, WarmupOrder.DRAWER);
        const canBuildRows = () => canWarm() && !this._refreshId && !this._refreshPending &&
            !this._searchPrewarmId && isUserSession(Main.sessionMode) && !Main.sessionMode.isLocked;
        this._rowWarmup = addIdleWarmup(this._actor, canBuildRows,
            canContinue => this._warmResultRow(canContinue), WarmupOrder.SEARCH_ROWS);
        this._rowWarmup.queue();
        this.syncStacking();
        this._appSystem.connectObject('installed-changed', () => {
            if (this._sortUndo) {
                const ids = this._appSystem.get_installed().map(info => info.get_id());
                if (ids.some(id => !this._sortUndo.installedIds.has(id)))
                    this._sortSnackbar.dismiss();
                else
                    this._sortUndo.installedIds = new Set(ids);
            }
            this._queueRefresh();
        }, this);
        this._searchSettings.connectObject('changed', () => this._reloadProviders(), this);
        this._appInfoMonitor = Gio.AppInfoMonitor.get();
        this._appInfoMonitor.connectObject('changed', () => this._refreshBrowser(), this);
        this._parentalControls.connectObject('app-filter-changed', () => this._queueRefresh(), this);
        const invalidate = () => this._invalidateResultStyles();
        this._settingsForSchema('org.gnome.desktop.interface').connectObject('changed::text-scaling-factor', invalidate, this);
        this._themeContext.connectObject('changed', invalidate, 'notify::scale-factor', () => {
            invalidate();
            if (this._gesture || this._handleDrag || this._gridDrag)
                this.close(false);
            this._fastScroller.stop();
            this._queueRefresh();
        }, this);
        connectShellStyle(() => this._syncStyle(), this);
        this._syncStyle();
        this._settings.connectObject('changed::debug-motion-trace', () => this._syncMotionTrace(), this);
        this._syncMotionTrace();
        // BackgroundMenu makes wallpaper actors reactive. Watch replacements
        // through the persistent group, but receive input on the picked actors.
        this._backgroundGroup = Main.layoutManager._backgroundGroup;
        this._backgroundActors = new Set();
        this._backgroundGroup.connectObject('child-added', (_group, actor) => this._watchBackground(actor), this);
        for (const actor of this._backgroundGroup.get_children())
            this._watchBackground(actor);
        // The modal grab is on the stage: a capture chain holds only reactive actors
        // (and the stage), so a grab on uiGroup would never run this handler.
        // Closed, continue an existing sequence if the sheet moves under the pointer;
        // rejected sequences still propagate, through their finish event.
        global.stage.connectObject('captured-event', (_stage, event) => {
            if (this._grab && !this._grab.is_revoked())
                return this._capturedEvent(event);
            return !this._menuButton && this._scrollSequence ? this.handleScroll(event) : Clutter.EVENT_PROPAGATE;
        }, this);
        Main.layoutManager.connectObject('monitors-changed', () => this.close(false), this);
        global.display.connectObject('workareas-changed', () => this._queueLayout(),
            'in-fullscreen-changed', () => {
                const menu = this._grid._menu;
                if (menu && Main.layoutManager.monitors[menu.anchorMonitorIndex]?.inFullscreen)
                    menu.close({animate: false});
                const fullscreen = Main.layoutManager.monitors[this._monitorIndex]?.inFullscreen;
                if (this._sortSnackbar && (fullscreen || this._sortUndo))
                    this._sortSnackbar.visible = !fullscreen;
            }, this);
        // With animations off a desk switch takes no grab. Animated ones close through it.
        global.workspace_manager.connectObject('active-workspace-changed', () => {
            if (this.isOpen && !Main.wm._workspaceAnimation._switchData)
                this.close();
        }, this);
        // The sheet stacks above the overview, so it closes with its motion there too. A closing sheet just finishes.
        Main.overview.connectObject('showing', () => {
            if (this.isOpen || this._gesture)
                this.close();
        },
            'hiding', () => {
                if (this._overOverview && this.isOpen)
                    this.close(false);
            }, this);
        Main.sessionMode.connectObject('updated', () => {
            if (!isUserSession(Main.sessionMode))
                this.close(false);
        }, this);
        this._syncRecentSetting();
        this._queueRefresh();
        this._searchPrewarmId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._searchPrewarmId = 0;
            this._prewarmSearch();
            return GLib.SOURCE_REMOVE;
        });
        // extension.js enables the drawer only alongside the taskbar.
        this._taskbar = this._extension._features.get('taskbar');
        this._taskbar.setLauncherHandler(source => this.toggle(source));
        this._taskbar.setLauncherExpanded(this.isOpen);
        this._touchClose = new TouchSwipe(this._panel, {
            prepare: event => {
                const actor = global.stage.get_event_actor(event);
                const handle = this._handleBand.contains(actor);
                if (!this.isOpen || this.isAnimating || this._gesture || this._handleDrag || this._menuButton || this._folderView ||
                    this._fastScroller.contains(actor) || this._entry.contains(actor) ||
                    this._side && this._answerCarousel()?.contains(actor) ||
                    !handle && this._scroll.vadjustment.value > this._scroll.vadjustment.lower)
                    return null;
                for (let parent = actor; parent && parent !== this._panel; parent = parent.get_parent()) {
                    if (parent instanceof DrawerAppButton)
                        return null;
                }
                return {direction: this._side && this._edge === 'left' ? -1 : 1,
                    axis: this._side ? 'x' : 'y', handle};
            },
            canBegin: context => this._canCloseGesture() && !this._handleDrag &&
                (context.handle || this._scroll.vadjustment.value <= this._scroll.vadjustment.lower),
            begin: (context, event) => {
                if (!this._beginCloseGesture(event, true, context.handle))
                    return false;
                this._touchClose.watchGrab(this._grab);
                return true;
            },
            canContinue: () => this._enabled && this.isOpen && this._gesture?.tracking &&
                !this._menuButton && isUserSession(Main.sessionMode),
            update: (context, distance) => this.updateGesture(1 - distance * context.direction / this._gesture.travel),
            end: (context, velocity, cancelled) => this._settleGesture(velocity * context.direction, cancelled),
        });
        this._touchClose.enable();

        // Shell 51 overviewControls.js connects its anonymous overlay callback with
        // connectObject(..., controls). The tracker owns exactly this display handler.
        // GJS's *_matched wrapper only accepts signalId/detail/func, not tracker data;
        // using its signal-only match would also block other extensions' callbacks.
        const tracker = SignalTracker.debugGetSignalTrackers().get(global.display);
        const ids = tracker?._map.get(this._controls)?.ownerSignals ?? [];
        if (ids.length !== 1)
            throw new Error('App drawer: cannot identify the stock controls overlay-key handler');
        this._stockOverlayId = ids[0];
        GObject.signal_handler_block(global.display, this._stockOverlayId);
        global.display.connectObject('overlay-key', () => {
            // Keep overviewControls.js's sticky-keys guard.
            if (!this._a11ySettings.get_boolean('stickykeys-enable'))
                this.toggle();
        }, this);
    }

    _syncStyle() {
        const light = wantsLightClass();
        for (const actor of [this._panel, this._scrim]) {
            if (light)
                actor.add_style_class_name('andromeda-drawer-light');
            else
                actor.remove_style_class_name('andromeda-drawer-light');
        }
        this._folderView?.panel[light
            ? 'add_style_class_name' : 'remove_style_class_name']('andromeda-desktop-light');
        this._menuButton?._menu?.actor[light
            ? 'add_style_class_name' : 'remove_style_class_name']('andromeda-taskbar-light');
        this._styleWarmup.queue();
    }

    _syncMotionTrace() {
        this._motionTrace?.destroy();
        this._motionTrace = this._settings.get_boolean('debug-motion-trace')
            ? new DrawerMotionTrace(this) : null;
    }

    _queueRefresh() {
        if (this._timeline || this._gesture && this._warmTranslation === null) {
            this._refreshPending = true;
            return;
        }
        if (this._refreshId)
            return;
        this._refreshId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._refreshId = 0;
            if (this._timeline || this._gesture && this._warmTranslation === null) {
                this._refreshPending = true;
                return GLib.SOURCE_REMOVE;
            }
            const appSetChanged = this._buildGrid();
            this._reloadProviders(appSetChanged);
            if (this._resultsPending && !this._dragSource) {
                if (this.isOpen && this._terms.length)
                    this._queueResultsRender();
                else
                    this._clearResults();
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _readLayout() {
        const nameOf = id => this._appsById.get(id)?.get_name();
        const ready = canPersistReconciledLayout(this._parentalControls.initialized, this._apps);
        let stored = parseLayout(this._settings.get_string('drawer-layout'));
        if (ready)
            stored = this._resortRenamedApps(stored, nameOf);
        // Preserve orders saved before the custom key was introduced, before reconciliation can change them.
        if (ready && !this._settings.get_string('drawer-layout-custom') && !isSorted(stored, nameOf))
            this._storeCustomLayout(serializeLayout(stored));
        return reconcile(stored, this._apps);
    }

    // Once per renamed app, after its new name shows: an A–Z drawer stays A–Z (spec 113 Rev 2).
    _resortRenamedApps(stored, nameOf) {
        const renamed = renamedApps(nameOf);
        if (!renamed.length)
            return stored;
        const applied = this._settings.get_strv('drawer-renames-applied');
        const pending = renamed.filter(id => !applied.includes(id));
        if (!pending.length)
            return stored;
        // A layout that is the saved custom order is the user's own, even if it reads A–Z under the old name.
        const own = serializeLayout(reconcile(parseLayout(this._settings.get_string('drawer-layout-custom')), this._apps).entries);
        const sorted = own === serializeLayout(reconcile(stored, this._apps).entries) ? null
            : resortAfterRename(stored, this._apps, pending);
        // A rejected write leaves the rename pending, so the next read tries again.
        if (sorted && serializeLayout(sorted) !== this._settings.get_string('drawer-layout') &&
            !this._writeLayout(sorted, {automatic: true, sorted: true}))
            return sorted;
        this._settings.set_strv('drawer-renames-applied', [...applied, ...pending]);
        return sorted ?? stored;
    }

    _writeLayout(entries, {automatic = false, sorted = null} = {}) {
        const serialized = serializeLayout(entries);
        if (serialized === this._settings.get_string('drawer-layout'))
            return false;
        sorted ??= isSorted(entries, id => this._appsById.get(id)?.get_name());
        this._writingLayout = serialized;
        let written;
        try {
            written = this._settings.set_string('drawer-layout', serialized);
        } finally {
            this._writingLayout = null;
        }
        if (written) {
            if (!sorted)
                this._storeCustomLayout(serialized);
            if (!automatic)
                this._sortSnackbar?.dismiss();
        }
        return written;
    }

    _storeCustomLayout(serialized) {
        return serialized === this._settings.get_string('drawer-layout-custom') ||
            this._settings.set_string('drawer-layout-custom', serialized);
    }

    _syncRecentSetting(animate = false) {
        const show = this._settings.get_boolean('drawer-show-recent');
        if (show && !this._activeRecentApps) {
            const {STOPPED} = Shell.AppState;
            this._activeRecentApps = new WeakSet(this._appSystem.get_running());
            // Shell's running list omits apps that are still starting.
            for (const info of this._appSystem.get_installed()) {
                const app = this._appSystem.lookup_app(info.get_id());
                if (app && app.get_state() !== STOPPED)
                    this._activeRecentApps.add(app);
            }
            this._appSystem.connectObject('app-state-changed', (_system, app) => this._trackRecentApp(app),
                this._recentRow);
        } else if (!show) {
            this._appSystem.disconnectObject(this._recentRow);
            this._activeRecentApps = null;
            if (this._settings.get_strv('drawer-recent-apps').length)
                this._settings.set_strv('drawer-recent-apps', []);
        }
        this._syncRecentRow(animate);
    }

    _trackRecentApp(app) {
        const active = this._activeRecentApps;
        if (!active)
            return;
        const {STOPPED, STARTING, RUNNING} = Shell.AppState;
        const state = app.get_state();
        if (state === STOPPED) {
            active.delete(app);
            return;
        }
        const wasActive = active.has(app);
        active.add(app);
        if (wasActive || state !== STARTING && state !== RUNNING || !this._parentalControls.initialized)
            return;
        // Installed apps and filters can change before the queued grid rebuild.
        const known = {has: id => this._shouldShowApp(this._appSystem.lookup_app(id)?.get_app_info())};
        const current = this._settings.get_strv('drawer-recent-apps');
        const next = pushRecent(current, app.get_id(), known, MAX_RECENT_APPS);
        if (next !== current)
            this._settings.set_strv('drawer-recent-apps', next);
    }

    _syncRecentRow(animate = false) {
        if (this._gridDrag)
            return;
        const section = this._recentSection;
        const show = this._settings.get_boolean('drawer-show-recent') && this._parentalControls.initialized;
        const ids = show
            ? knownRecent(this._settings.get_strv('drawer-recent-apps'), this._appsById, this._columns) : [];
        const browsing = this._searchTimeline ? section.visible : !this._queryText;
        const visible = ids.length >= MIN_RECENT_APPS && browsing;
        const visibilityChanged = section.visible !== visible;
        if (visibilityChanged) {
            const settings = St.Settings.get();
            animate &&= this.isOpen && this._grid.mapped && !this._searchTimeline &&
                settings.enable_animations && settings.reduced_motion !== St.ReducedMotion.REDUCE;
            const gridY = () => this._content.allocation.y1 + this._browse.allocation.y1 +
                this._grid.allocation.y1 - Math.trunc(this._scroll.vadjustment.value);
            const fromY = animate ? gridY() + this._browse.translation_y : 0;
            this._cancelRecentMotion();
            if (animate) {
                // The viewport clamps the scroll value during layout. Use the new
                // allocation and value before the first frame with the row changed.
                this._recentMotionId = global.stage.connect('prepare-frame', () => {
                    global.stage.disconnect(this._recentMotionId);
                    this._recentMotionId = 0;
                    this._browse.translation_y = Math.round(fromY - gridY());
                    if (this._browse.translation_y)
                        easeActor(this._browse, {translation_y: 0, duration: 250}, STANDARD);
                });
                global.stage.queue_redraw();
            } else {
                this._browse.translation_y = 0;
            }
        }
        const rowIds = ids.length >= MIN_RECENT_APPS ? ids : [];
        const focus = global.stage.key_focus;
        if (focus?.recent && this._recentRow.contains(focus) &&
            (!visible || !rowIds.includes(focus.app.get_id()))) {
            const gridButton = this._queryText ? null : this._appButtons.get(focus.app.get_id());
            (gridButton ?? this._entry).grab_key_focus();
        }
        // DND owns the source through snap-back. The drag-end refresh updates the row.
        if (!this._dragSource?.recent) {
            const layout = this._recentRow.layout_manager;
            const scale = this._themeContext.scale_factor;
            const rtl = this._recentRow.get_text_direction() === Clutter.TextDirection.RTL;
            const buttons = new Map(this._recentButtons.map(button => [button.app.get_id(), button]));
            let added = false;
            this._recentButtons = rowIds.map((id, index) => {
                const column = gridColumn(index, rowIds.length, rtl);
                const app = this._appsById.get(id);
                const button = buttons.get(id);
                if (!button) {
                    const created = this._createAppButton(app, scale, true);
                    layout.attach(created, column, 0, 1, 1);
                    added = true;
                    return created;
                }
                buttons.delete(id);
                this._syncAppButton(button, app);
                button.width = this._cellWidth(scale);
                const meta = layout.get_child_meta(this._recentRow, button);
                if (meta.left_attach !== column)
                    meta.set_property('left-attach', column);
                return button;
            });
            for (const button of buttons.values())
                button.destroy();
            // A launch while closed adds a button after the warm-up has drained.
            if (added)
                this._styleWarmup.queue();
        }
        if (visibilityChanged)
            section.visible = visible;
    }

    _cancelRecentMotion() {
        if (this._recentMotionId)
            global.stage.disconnect(this._recentMotionId);
        this._recentMotionId = 0;
        this._browse.remove_transition('translation-y');
    }

    _buildGrid() {
        // Closing the drawer only hides it. Keep its source and IconPlate intact
        // through snap-back and drag-end; that signal queues a fresh app sync.
        if (this._dragSource)
            return false;
        this._retiredGridDragSource?.destroy();
        this._retiredGridDragSource = null;
        this._fastScroller?.stop(false);
        const layout = this._grid.layout_manager;
        layout.row_spacing = 0;
        layout.column_spacing = 0;
        const previousIds = new Set(this._apps.map(app => app.get_id()));
        const installed = this._appSystem.get_installed();
        this._refreshAppData(installed);
        this._panelKeywords.clear();
        for (const info of installed) {
            const id = info.get_id();
            const panel = /^gnome-(.+)-panel\.desktop$/.exec(id)?.[1];
            if (panel) {
                const keywords = (info.get_keywords() ?? []).map(indexText);
                this._panelKeywords.set(id, keywords);
                this._panelKeywords.set(panel, keywords);
            }
        }
        const settingsResults = this._providerResults.get(SETTINGS_ID);
        if (settingsResults)
            settingsResults.index = this._indexSettingsMetas(settingsResults.metas);
        const {entries, changed} = this._readLayout();
        if (changed && canPersistReconciledLayout(this._parentalControls.initialized, this._apps))
            this._writeLayout(entries, {automatic: true});
        this._syncGridButtons(entries);
        this._syncOpenFolder();
        if (this._closingFolder?.panel.opacity === 0)
            this._destroyClosingFolder();
        this._syncRecentRow();
        this._queueLayout();
        return this._appsById.size !== previousIds.size || this._apps.some(app => !previousIds.has(app.get_id()));
    }

    _syncGridButtons(entries, immediate = false) {
        if (this._gridBuildId)
            GLib.source_remove(this._gridBuildId);
        this._gridBuildId = 0;
        this._updateGridLayout(entries);
        const ids = new Set(entries.map(entryId));
        if (!ids.has(this._pendingFolderDissolve))
            this._pendingFolderDissolve = null;
        for (const buttons of [this._appButtons, this._folderButtons]) {
            for (const [id, button] of buttons) {
                if (!ids.has(id)) {
                    if (global.stage.key_focus && button.contains(global.stage.key_focus))
                        this._entry.grab_key_focus();
                    if (button === this._dragSource) {
                        // Keep the source for Shell's drop cleanup, outside the grid layout.
                        button.hide();
                        this._retiredGridDragSource = button;
                    } else {
                        button.cancelDrag();
                        button.destroy();
                    }
                    buttons.delete(id);
                }
            }
        }
        const missing = [];
        const buttons = [];
        const scale = this._themeContext.scale_factor;
        const cellWidth = this._cellWidth(scale);
        for (const [index, entry] of entries.entries()) {
            let button = this._gridButton(entry);
            if (button) {
                if (entry.app)
                    this._syncAppButton(button, this._appsById.get(entry.app));
                else
                    this._syncFolderButton(button, entry);
                button.width = cellWidth;
                this._attachGridButton(button, index);
            } else if (immediate) {
                button = this._addGridButton(entry, index, scale);
            } else {
                missing.push({index, entry});
            }
            if (button)
                buttons.push(button);
        }
        this._gridButtons = buttons;
        this._fastScroller?.queueSync();
        if (missing.length)
            this._buildMissingGridButtons(missing, scale);
        else
            this._styleWarmup.queue();
    }

    _gridButton(entry) {
        return entry.folder ? this._folderButtons.get(entry.folder) : this._appButtons.get(entry.app);
    }

    _addGridButton(entry, index, scale) {
        const button = entry.folder ? this._createFolderButton(entry, scale) :
            this._createAppButton(this._appsById.get(entry.app), scale);
        (entry.folder ? this._folderButtons : this._appButtons).set(entryId(entry), button);
        const rtl = this._grid.get_text_direction() === Clutter.TextDirection.RTL;
        this._grid.layout_manager.attach(button, gridColumn(index, this._columns, rtl), Math.floor(index / this._columns), 1, 1);
        if (entry.app && this._pendingFolderDissolve === entry.app) {
            this._pendingFolderDissolve = null;
            if (this.isOpen)
                this._animateFolderDissolve(button);
        }
        return button;
    }

    _buildMissingGridButtons(missing, scale) {
        let next = 0;
        // Prewarm after enable, yielding after 4 ms or twelve cells. Opening uses
        // the same ongoing build rather than moving the whole cost into open().
        this._gridBuildId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            if (this._dragSource && !this._gridDrag) {
                this._gridBuildId = 0;
                return GLib.SOURCE_REMOVE;
            }
            if (this._timeline || this._gesture && this._warmTranslation === null) {
                this._gridBuildId = 0;
                this._refreshPending = true;
                return GLib.SOURCE_REMOVE;
            }
            const deadline = GLib.get_monotonic_time() + 4000;
            let count = 0;
            while (next < missing.length && count++ < 12) {
                const {entry, index} = missing[next++];
                const button = this._addGridButton(entry, index, scale);
                if (this._gridDrag?.grid === this._grid)
                    button.track_hover = false;
                this._gridButtons.splice(index, 0, button);
                if (GLib.get_monotonic_time() >= deadline)
                    break;
            }
            if (this._gridDrag?.grid === this._grid)
                this._queueGridDragGeometry(this._gridDrag);
            if (next < missing.length)
                return GLib.SOURCE_CONTINUE;
            this._gridBuildId = 0;
            this._styleWarmup.queue();
            return GLib.SOURCE_REMOVE;
        });
    }

    _syncAppButton(button, app) {
        if (button.app !== app) {
            button.app = app;
            button._menu?.setApp(app);
        }
        const name = app.get_name();
        if (button.accessible_name !== name) {
            button.accessible_name = name;
            button.child.get_last_child().text = name;
        }
    }

    _createAppButton(app, scale, recent = false) {
        const button = this._createCell(app, app.get_name(), new IconPlate(app, DRAWER_ICON_SIZE), scale);
        button.recent = recent;
        button._icon = button._iconPlate._icon;
        this._wireButton(button, () => {
            const app = button.app;
            if (this._taskbar)
                this._taskbar.activateApp(app);
            else
                app.activate();
        });
        return button;
    }

    _createCell(app, caption, plate, scale) {
        const button = new DrawerAppButton(this, app, {style_class: 'andromeda-drawer-app',
            can_focus: true, reactive: true, track_hover: true,
            width: this._cellWidth(scale), accessible_name: caption});
        button.set_pivot_point(0.5, 0.5);
        const box = new St.BoxLayout({style_class: 'andromeda-drawer-app-content',
            orientation: Clutter.Orientation.VERTICAL, y_align: Clutter.ActorAlign.CENTER,
            x_expand: true});
        const icon = new St.Widget({style_class: 'andromeda-drawer-app-icon',
            layout_manager: new Clutter.BinLayout(), x_align: Clutter.ActorAlign.CENTER});
        plate.set({x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
        icon.add_child(plate);
        button._iconWell = icon;
        button._iconPlate = plate;
        box.add_child(icon);
        const name = new DrawerAppCaption({text: caption, style_class: 'andromeda-drawer-app-label',
            x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        name.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        name.clutter_text.line_wrap = true;
        name.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
        name.clutter_text.line_alignment = Pango.Alignment.CENTER;
        box.add_child(name);
        button.set_child(box);
        button._iconGrow = addIconGrow(button, () => button._iconPlate);
        return button;
    }

    _folderBackground(params = {}) {
        const size = FOLDER_ICON_SIZE * this._themeContext.scale_factor;
        const background = new IconPlateBackground(FOLDER_ICON_SIZE, {style_class: FOLDER_ICON_STYLE,
            width: size, height: size, x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER,
            ...params});
        background.set_pivot_point(0.5, 0.5);
        return background;
    }

    _createFolderIcon(folder) {
        const plate = this._folderBackground({layout_manager: new Clutter.FixedLayout()});
        this._updateFolderPreview(plate, folder.apps);
        return plate;
    }

    _updateFolderPreview(plate, apps) {
        const scale = this._themeContext.scale_factor;
        const rtl = plate.get_text_direction() === Clutter.TextDirection.RTL;
        plate.destroy_all_children();
        folderPreview(apps.length, rtl).forEach(({size, x, y}, i) => {
            const mini = new IconPlate(this._appsById.get(apps[i]), size, {themable: true});
            mini.set_position(Math.round(x * scale), Math.round(y * scale));
            plate.add_child(mini);
        });
    }

    _createFolderButton(folder, scale) {
        const name = folder.name || UNNAMED_FOLDER;
        const button = this._createCell(null, name, this._createFolderIcon(folder), scale);
        button.folderId = folder.folder;
        button._folderEntry = folder;
        button.accessible_name = `Folder: ${name}`;
        button.accessible_role = Atk.Role.PUSH_BUTTON;
        this._wireButton(button, () => this._openFolder(button._folderEntry), false);
        return button;
    }

    _syncFolderButton(button, folder) {
        const old = button._folderEntry;
        const scale = this._themeContext.scale_factor;
        const size = FOLDER_ICON_SIZE * scale;
        const plate = button._iconPlate;
        if (plate.width !== size || Math.min(old.apps.length, 4) !== Math.min(folder.apps.length, 4) ||
            folder.apps.slice(0, 4).some((id, i) => id !== old.apps[i])) {
            plate.set_size(size, size);
            this._updateFolderPreview(plate, folder.apps);
        }
        if (old.name !== folder.name) {
            const name = folder.name || UNNAMED_FOLDER;
            button.accessible_name = `Folder: ${name}`;
            button.child.get_last_child().text = name;
        }
        button._folderEntry = folder;
    }

    _animateFolderDissolve(button) {
        if (!St.Settings.get().enable_animations)
            return;
        const rtl = button.get_text_direction() === Clutter.TextDirection.RTL;
        const {x, size} = folderPreview(2, rtl)[0];
        const plate = button._iconPlate;
        const scale = this._themeContext.scale_factor;
        const background = this._folderBackground();
        button._iconWell.insert_child_below(background, plate);
        button._iconGrow.setSuspended(true);
        plate.set({scale_x: size / DRAWER_ICON_SIZE, scale_y: size / DRAWER_ICON_SIZE,
            translation_x: Math.round((x + size / 2 - FOLDER_ICON_SIZE / 2) * scale)});
        easeActor(background, {scale_x: 0, scale_y: 0, duration: FOLDER_DISSOLVE_DURATION}, STANDARD_ACCELERATE);
        // Put translation_x first so onComplete runs even if the scale transitions are removed.
        easeActor(plate, {translation_x: 0, scale_x: 1, scale_y: 1, duration: FOLDER_DISSOLVE_DURATION,
            onComplete: () => {
                background.destroy();
                button._iconGrow.setSuspended(false);
            }});
    }

    _changeFolderLayout(transform) {
        const {entries} = this._readLayout();
        if (serializeLayout(entries) !== serializeLayout(this._gridEntries))
            return null;
        const next = transform(entries);
        return this._writeLayout(next) ? next : null;
    }

    _putInFolder(id, target, folderId = null) {
        if (folderId && target.folder === folderId)
            return null;
        const next = this._changeFolderLayout(entries => {
            const topLevel = folderId ? removeFromFolder(entries, folderId, id, entries.length) : entries;
            const grouped = target.folder ? addToFolder(topLevel, target.folder, id) : createFolder(topLevel, target.app, id);
            return grouped.some(entry => entry.app === id) ? entries : grouped;
        });
        if (!next)
            return null;
        this._syncFolderDrop(next, folderId, id);
        return next.find(entry => entry.apps?.includes(id));
    }

    _syncFolderDrop(next, folderId, id) {
        const folder = folderId && this._gridEntries.find(entry => entry.folder === folderId);
        if (folder?.apps.length === 2)
            this._pendingFolderDissolve = folder.apps.find(app => app !== id);
        if (folder && this._dragSource)
            this._dragSource.opacity = 0;
        this._syncGridButtons(next, true);
    }

    _takeOutOfFolder(folderId, id, index) {
        const next = this._changeFolderLayout(entries => removeFromFolder(entries, folderId, id, index));
        if (!next)
            return false;
        this._closeFolder(true, false);
        this._syncFolderDrop(next, folderId, id);
        if (!this._dragSource) {
            const button = this._appButtons.get(id);
            this._queueMoveFocus(button);
            button.grab_key_focus();
        }
        return true;
    }

    _queueFolderRename(id) {
        this._cancelFolderRename();
        // Let the menu finish returning focus before handing it to the entry.
        this._folderRenameId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._folderRenameId = 0;
            const folder = this._gridEntries.find(entry => entry.folder === id);
            if (folder)
                this._openFolder(folder, true);
            return GLib.SOURCE_REMOVE;
        });
    }

    _cancelFolderRename() {
        if (this._folderRenameId)
            GLib.source_remove(this._folderRenameId);
        this._folderRenameId = 0;
    }

    _openFolder(folder, rename = false) {
        if (!this.isOpen || this._terms.length || this._dragSource || this._folderView)
            return;
        this._destroyClosingFolder();
        this._closeMenu();
        this._cancelHandleDrag(false);
        this._touchClose.cancel();
        this._wheelScroll.stop();
        this._fastScroller.stop(false);
        const panel = new QuietFocusBoxLayout({style_class: 'andromeda-desktop-app-folder andromeda-drawer-folder',
            orientation: Clutter.Orientation.VERTICAL, reactive: true, can_focus: true,
            opacity: 0, offscreen_redirect: Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY});
        panel[wantsLightClass() ? 'add_style_class_name' : 'remove_style_class_name']('andromeda-desktop-light');
        addSoftShadow(panel, {radius: 28});
        const entry = new St.Entry({style_class: 'andromeda-desktop-folder-name', hint_text: UNNAMED_FOLDER,
            x_align: Clutter.ActorAlign.CENTER, can_focus: true, accessible_name: 'Folder name'});
        entry.clutter_text.max_length = MAX_FOLDER_NAME;
        entry.clutter_text.editable = false;
        panel.add_child(entry);
        const grid = new St.Widget({layout_manager: new Clutter.GridLayout({column_homogeneous: true}),
            x_expand: true, y_align: Clutter.ActorAlign.START});
        grid.add_accessible_state(Atk.StateType.HORIZONTAL);
        grid._delegate = this._gridDropDelegate(grid);
        const viewport = new St.Viewport({layout_manager: new Clutter.BinLayout(), x_expand: true});
        viewport.add_accessible_state(Atk.StateType.HORIZONTAL);
        viewport.add_child(grid);
        const scroll = new St.ScrollView({style_class: 'andromeda-drawer-folder-scroll',
            reactive: true, overlay_scrollbars: true, child: viewport, hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC});
        panel.add_child(scroll);
        const view = {id: folder.folder, panel, entry, grid, scroll, viewport, buttons: [], editing: false};
        view.wheelScroll = smoothWheelScroll(scroll, {touchpad: true});
        this._folderView = view;
        entry.clutter_text.connectObject('key-focus-in', () => {
            if (this._folderView !== view)
                return;
            view.editing = true;
            entry.clutter_text.editable = true;
            entry.clutter_text.set_selection(0, -1);
        }, 'key-focus-out', () => this._finishFolderRename(view), GObject.ConnectFlags.AFTER, 'activate', () => {
            this._finishFolderRename(view);
            panel.grab_key_focus();
        }, panel);
        const focusEntry = () => {
            entry.clutter_text.grab_key_focus();
            return Clutter.EVENT_PROPAGATE;
        };
        entry.connectObject('button-press-event', (_actor, event) =>
            event.get_button() === Clutter.BUTTON_PRIMARY ? focusEntry() : Clutter.EVENT_PROPAGATE,
        'touch-event', (_actor, event) =>
            event.type() === Clutter.EventType.TOUCH_BEGIN ? focusEntry() : Clutter.EVENT_PROPAGATE, panel);
        this._body.insert_child_below(panel, this._bodyEndStop);
        global.focus_manager.add_group(panel);
        this._syncOpenFolder();
        this._browse.opacity = this._fastScroller.opacity = 102;
        Shell.util_set_hidden_from_pick(this._scroll, true);
        Shell.util_set_hidden_from_pick(this._fastScroller, true);
        this._body.queue_relayout();
        (rename ? entry.clutter_text : panel).grab_key_focus();
        easeActor(panel, {opacity: 255, duration: FOLDER_PANEL_DURATION}, STANDARD_DECELERATE);
    }

    _syncOpenFolder() {
        const view = this._folderView;
        if (!view)
            return;
        const folder = this._gridEntries.find(entry => entry.folder === view.id);
        if (!folder) {
            this._closeFolder();
            return;
        }
        if (!view.editing)
            view.entry.text = folder.name;
        view.panel.accessible_name = `Folder: ${folder.name || UNNAMED_FOLDER}`;
        const scale = this._themeContext.scale_factor;
        const columns = Math.min(FOLDER_COLUMNS, folder.apps.length);
        const layout = view.grid.layout_manager;
        const rtl = view.grid.get_text_direction() === Clutter.TextDirection.RTL;
        const existing = new Map(view.buttons.map(button => [button.app.get_id(), button]));
        view.columns = columns;
        view.buttons = folder.apps.map((id, index) => {
            const app = this._appsById.get(id);
            const column = gridColumn(index, columns, rtl), row = Math.floor(index / columns);
            let button = existing.get(id);
            if (button) {
                existing.delete(id);
                this._syncAppButton(button, app);
                const meta = layout.get_child_meta(view.grid, button);
                if (meta.left_attach !== column)
                    meta.set_property('left-attach', column);
                if (meta.top_attach !== row)
                    meta.set_property('top-attach', row);
            } else {
                button = this._createAppButton(app, scale);
                button.add_style_class_name('andromeda-desktop-folder-app');
                layout.attach(button, column, row, 1, 1);
            }
            button.width = this._cellWidth(scale);
            return button;
        });
        for (const button of existing.values()) {
            if (button === global.stage.key_focus)
                view.panel.grab_key_focus();
            button.destroy();
        }
        this._sizeFolderPanel(view, scale);
    }

    _sizeFolderPanel(view, scale) {
        const cellWidth = this._cellWidth(scale);
        const gridWidth = cellWidth * view.columns;
        const [, headerHeight] = view.entry.get_preferred_height(gridWidth);
        let gridHeight = 0;
        for (let row = 0; row < FOLDER_ROWS; row++) {
            const buttons = view.buttons.slice(row * view.columns, (row + 1) * view.columns);
            gridHeight += Math.max(0, ...buttons.map(button => button.get_preferred_height(cellWidth)[1]));
        }
        // Account for 16 dp padding on each edge and 8 dp below the name.
        const chromeHeight = Math.ceil(headerHeight) + 40 * scale;
        const scrollHeight = Math.min(Math.ceil(gridHeight), Math.max(0, this._body.height - chromeHeight));
        const width = Math.round(gridWidth + 32 * scale);
        const height = chromeHeight + scrollHeight;
        view.scroll.height = scrollHeight;
        view.panel.set_size(width, height);
        view.panel.set_position(Math.round((this._body.width - width) / 2),
            Math.max(0, Math.round((this._body.height - height) / 2)));
    }

    _finishFolderRename(view, cancel = false) {
        if (!view.editing)
            return;
        view.editing = false;
        const text = view.entry.clutter_text;
        if (text.has_key_focus())
            view.panel.grab_key_focus();
        text.editable = false;
        const next = cancel ? null : this._changeFolderLayout(entries => renameFolder(entries, view.id, view.entry.text));
        if (next) {
            this._updateGridLayout(next);
            this._fastScroller.queueSync();
        }
        const folder = this._gridEntries.find(entry => entry.folder === view.id);
        view.entry.text = folder?.name ?? '';
        view.panel.accessible_name = `Folder: ${folder?.name || UNNAMED_FOLDER}`;
        const button = this._folderButtons.get(view.id);
        if (button && folder)
            this._syncFolderButton(button, folder);
    }

    _closeFolder(animate = true, restoreFocus = true) {
        this._cancelFolderRename();
        const view = this._folderView;
        if (!view)
            return;
        this._folderView = null;
        view.wheelScroll.stop();
        this._finishFolderRename(view, !this._enabled);
        this._closeMenu();
        global.focus_manager.remove_group(view.panel);
        this._browse.opacity = 255;
        this._fastScroller.opacity = this._grid.opacity;
        Shell.util_set_hidden_from_pick(this._scroll, false);
        Shell.util_set_hidden_from_pick(this._fastScroller, false);
        Shell.util_set_hidden_from_pick(view.panel, true);
        this._body.queue_relayout();
        if (restoreFocus)
            (this._folderButtons.get(view.id) ?? this._entry).grab_key_focus();
        this._closingFolder = view;
        easeActor(view.panel, {opacity: 0, duration: animate ? FOLDER_PANEL_DURATION : 0,
            onComplete: () => {
                if (this._closingFolder === view && !(this._dragSource && view.panel.contains(this._dragSource)))
                    this._destroyClosingFolder();
            }}, STANDARD_ACCELERATE);
    }

    _destroyClosingFolder() {
        const view = this._closingFolder;
        if (!view)
            return;
        this._closingFolder = null;
        const focus = global.stage.key_focus;
        if (this._enabled && this.isOpen && focus && view.panel.contains(focus)) {
            const target = !this._terms.length && this._gridFocus.can_focus
                ? this._folderButtons.get(view.id) ?? this._gridFocus : this._entry;
            target.grab_key_focus();
        }
        view.panel.remove_all_transitions();
        view.wheelScroll.destroy();
        view.panel.destroy();
    }

    _cellWidth(scale) {
        return (CELL_SIZE + GUTTER * (this._columns - 1) / this._columns) * scale;
    }

    _updateGridLayout(entries) {
        this._gridEntries = entries;
        this._layoutSorted = isSorted(entries, id => this._appsById.get(id)?.get_name());
        this._updateScrollSections();
        this._syncGridMenuOrder();
    }

    _moveGridEntry(from, to) {
        if (this._gridDrag)
            return false;
        const source = this._gridEntries[from];
        if (!source || !this._gridEntries[to] || from === to)
            return false;
        const {entries} = this._readLayout();
        // An external layout edit can be waiting for the drag to finish.
        if (serializeLayout(entries) !== serializeLayout(this._gridEntries))
            return false;
        const next = move(entries, entryId(source), to);
        if (!this._writeLayout(next))
            return false;
        if (!this._dragSource && this._gridButtons.length !== this._gridEntries.length) {
            // Resume the idle build at the new indices after a keyboard move.
            this._syncGridButtons(next);
            return true;
        }
        // The drag-end refresh will resume any missing cells at their new indices.
        if (this._gridBuildId)
            GLib.source_remove(this._gridBuildId);
        this._gridBuildId = 0;
        this._updateGridLayout(next);
        this._gridButtons = [];
        for (const [index, entry] of next.entries()) {
            const button = this._gridButton(entry);
            if (button) {
                this._attachGridButton(button, index);
                this._gridButtons.push(button);
            }
        }
        this._fastScroller.queueSync();
        return true;
    }

    _attachGridButton(button, index) {
        const meta = this._grid.layout_manager.get_child_meta(this._grid, button);
        const rtl = this._grid.get_text_direction() === Clutter.TextDirection.RTL;
        const column = gridColumn(index, this._columns, rtl);
        const row = Math.floor(index / this._columns);
        if (meta.left_attach !== column)
            meta.set_property('left-attach', column);
        if (meta.top_attach !== row)
            meta.set_property('top-attach', row);
    }

    _gridDropDelegate(grid) {
        return {
            handleDragOver: source => {
                const drag = this._gridDrag;
                if (!drag || drag.source !== source || drag.grid !== grid)
                    return DND.DragMotionResult.CONTINUE;
                return drag.target ? DND.DragMotionResult.MOVE_DROP : DND.DragMotionResult.NO_DROP;
            },
            acceptDrop: source => {
                const drag = this._gridDrag;
                if (!drag || drag.source !== source || drag.grid !== grid)
                    return false;
                const {target} = drag;
                if (!target)
                    return false;
                // Keep the stock drag source alive until drag-end.
                this._endGridDrag();
                if (target.kind === 'item')
                    return !!this._putInFolder(source.app.get_id(), target.entry, drag.folderId);
                if (drag.folderId) {
                    if (grid === this._grid)
                        return this._takeOutOfFolder(drag.folderId, source.app.get_id(), target.index);
                    if (target.index === drag.from)
                        return true;
                    const next = this._changeFolderLayout(entries =>
                        moveFolderApp(entries, drag.folderId, source.app.get_id(), target.index));
                    if (!next)
                        return false;
                    this._syncGridButtons(next, true);
                    this._syncOpenFolder();
                    return true;
                }
                if (target.index !== drag.from && !this._moveGridEntry(drag.from, target.index))
                    return false;
                this._queueMoveFocus(source);
                return true;
            },
        };
    }

    _beginGridDrag(source) {
        if (!this.isOpen || this._terms.length)
            return false;
        const view = this._folderView;
        const from = view ? view.buttons.indexOf(source) :
            this._gridEntries.findIndex(entry => this._gridButton(entry) === source);
        if (from < 0)
            return false;
        this._startGridDrag(source, from, view?.id, view);
        const grab = source._draggable._grab;
        grab.connectObject('notify::revoked', () => {
            if (grab.is_revoked())
                source.cancelDrag();
        }, source);
        return true;
    }

    _startGridDrag(source, from, folderId, view = null) {
        const drag = this._gridDrag = {source, from, folderId, view, openSlot: from, pendingSlot: from,
            grid: view?.grid ?? this._grid, scroll: view?.scroll ?? this._scroll,
            columns: view?.columns ?? this._columns, geometryId: 0, dwellId: 0,
            x: null, y: null, scrollClock: null, scrollUpdateId: 0, moved: new Map(), folderTarget: null, target: null};
        if (folderId && !view) {
            const rtl = drag.grid.get_text_direction() === Clutter.TextDirection.RTL;
            const column = gridColumn(from, drag.columns, rtl);
            const appendSlot = drag.appendSlot = new St.Widget({reactive: true});
            if (from % drag.columns === 0) {
                const last = this._gridButtons.at(-1)?.allocation;
                appendSlot.height = last && last.y2 > last.y1 ? Math.round(last.y2 - last.y1) :
                    ROW_HEIGHT * this._themeContext.scale_factor;
            }
            drag.grid.layout_manager.attach(appendSlot, column, Math.floor(from / drag.columns), 1, 1);
        }
        this._readGridDragGeometry(drag);
        if (drag.boxes.some(box => !box))
            this._queueGridDragGeometry(drag);
        this._wheelScroll.stop();
        this._folderView?.wheelScroll.stop();
        const {vadjustment} = drag.scroll;
        vadjustment.connectObject('notify::value', () => {
            // St.Viewport can clamp the adjustment during allocation.
            if (drag.x === null || drag.scrollUpdateId)
                return;
            drag.scrollUpdateId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                drag.scrollUpdateId = 0;
                this._updateGridDrag(drag.x, drag.y, true);
                return GLib.SOURCE_REMOVE;
            });
        }, drag);
        // Translated cells keep picking. Freeze their hover state during the motion.
        for (const button of view?.buttons ?? [...this._gridButtons, ...this._recentButtons]) {
            button.track_hover = false;
            button.hover = false;
        }
        source.opacity = 0;
    }

    _readGridDragGeometry(drag) {
        // Keep layout indices even while the incremental build leaves holes.
        drag.buttons = drag.view?.buttons ?? this._gridEntries.map(entry => this._gridButton(entry));
        const slots = drag.appendSlot ? [...drag.buttons, drag.appendSlot] : drag.buttons;
        drag.boxes = slots.map(button => {
            const box = button?.allocation;
            return box && box.x2 > box.x1 && box.y2 > box.y1 ? box : null;
        });
        if (drag.view || !drag.source.app)
            return;
        drag.iconCenters = drag.buttons.map((button, i) => {
            const entry = this._gridEntries[i];
            if (!drag.boxes[i] || button === drag.source ||
                (drag.folderId && entry.folder === drag.folderId) || (entry.apps?.length ?? 0) >= MAX_FOLDER_APPS)
                return null;
            const box = button._iconWell.allocation;
            if (!(box.x2 > box.x1 && box.y2 > box.y1))
                return null;
            let x = (box.x1 + box.x2) / 2;
            let y = (box.y1 + box.y2) / 2;
            for (let parent = button._iconWell.get_parent(); parent !== drag.grid; parent = parent.get_parent()) {
                x += parent.allocation.x1;
                y += parent.allocation.y1;
            }
            return {x, y};
        });
    }

    _queueGridDragGeometry(drag) {
        if (drag.geometryId)
            return;
        drag.geometryId = global.stage.connect('after-update', () => {
            global.stage.disconnect(drag.geometryId);
            drag.geometryId = 0;
            this._readGridDragGeometry(drag);
            this._setGridDragSlot(drag, drag.openSlot);
            if (drag.x !== null)
                this._updateGridDrag(drag.x, drag.y, true);
            drag.source._draggable._queueUpdateDragHover();
        });
        global.stage.queue_redraw();
    }

    _endGridDrag() {
        const drag = this._gridDrag;
        if (!drag)
            return;
        this._gridDrag = null;
        if (drag.dwellId)
            GLib.source_remove(drag.dwellId);
        drag.dwellId = 0;
        if (drag.geometryId)
            global.stage.disconnect(drag.geometryId);
        drag.geometryId = 0;
        drag.scroll.vadjustment.disconnectObject(drag);
        if (drag.scrollUpdateId)
            GLib.source_remove(drag.scrollUpdateId);
        drag.scrollUpdateId = 0;
        this._stopGridAutoScroll(drag);
        this._setFolderTarget(drag, null);
        drag.appendSlot?.destroy();
        for (const button of drag.moved.keys()) {
            button.remove_transition('translation-x');
            button.remove_transition('translation-y');
            button.set_translation(0, 0, 0);
        }
        drag.source.opacity = 255;
        for (const button of drag.view?.buttons ?? [...this._gridButtons, ...this._recentButtons]) {
            button.track_hover = true;
            button.sync_hover();
        }
    }

    _leaveDragBounds(x, y) {
        const {x: left, y: top, width, height} = this._sheetRect;
        const localX = x - left - this._sheetMotion.translation_x;
        const localY = y - top - this._sheetMotion.translation_y;
        if (localX < 0 || localX >= width || localY < 0 || localY >= height) {
            this.close();
            return true;
        }
        const drag = this._gridDrag;
        if (drag.view) {
            const {panel} = drag.view;
            const [px, py] = this._dragLocalPoint(panel, x, y);
            const box = panel.allocation;
            if (px < 0 || py < 0 || px >= box.x2 - box.x1 || py >= box.y2 - box.y1) {
                this._endGridDrag();
                this._closeFolder(true, false);
                this._startGridDrag(drag.source, this._gridEntries.length, drag.folderId);
                return true;
            }
        }
        return false;
    }

    _dragLocalPoint(actor, x, y, ancestor = global.stage) {
        for (; actor !== ancestor; actor = actor.get_parent()) {
            x -= actor.allocation.x1 + actor.translation_x;
            y -= actor.allocation.y1 + actor.translation_y;
        }
        return [x, y];
    }

    _gridDropTarget(drag, x, y, scrollX = 0, scrollY = 0) {
        const index = slotAtPoint(drag.boxes, x, y, scrollX, scrollY);
        if (index < 0)
            return null;
        if (drag.iconCenters) {
            const centers = drag.moved.size ? drag.iconCenters.map((center, i) => {
                const button = drag.buttons[i];
                return center && drag.moved.has(button)
                    ? {x: center.x + button.translation_x, y: center.y + button.translation_y} : center;
            }) : drag.iconCenters;
            const radius = FOLDER_TARGET_RADIUS * this._themeContext.scale_factor;
            const item = iconCenterAtPoint(centers, x + scrollX, y + scrollY, radius);
            if (item >= 0)
                return {kind: 'item', index: item, entry: this._gridEntries[item]};
        }
        return {kind: 'slot', index};
    }

    _setFolderTarget(drag, button) {
        if ((drag.folderTarget?.button ?? null) === button)
            return;
        drag.folderTarget?.background.destroy();
        drag.folderTarget = null;
        if (!button)
            return;
        const iconScale = button.folderId ? 1 : DRAWER_ICON_SIZE / FOLDER_ICON_SIZE;
        const background = this._folderBackground({scale_x: iconScale, scale_y: iconScale});
        button._iconWell.insert_child_below(background, button._iconPlate);
        drag.folderTarget = {button, background};
        const acceptScale = iconScale * FOLDER_ACCEPT_SCALE;
        easeActor(background, {scale_x: acceptScale, scale_y: acceptScale,
            duration: FOLDER_ACCEPT_DURATION}, STANDARD_ACCELERATE);
    }

    _updateGridDrag(x, y, geometryChanged = false) {
        const drag = this._gridDrag;
        if (drag.scrollUpdateId) {
            GLib.source_remove(drag.scrollUpdateId);
            drag.scrollUpdateId = 0;
        } else if (!geometryChanged && drag.x === x && drag.y === y) {
            // A translated icon can pass under a stationary pointer after hover arms a slot.
            return;
        }
        drag.x = x;
        drag.y = y;
        [x, y] = this._dragLocalPoint(drag.scroll, x, y);
        const {hadjustment, vadjustment} = drag.scroll;
        const view = drag.scroll.allocation;
        const width = view.x2 - view.x1;
        const height = view.y2 - view.y1;
        const scale = this._themeContext.scale_factor;
        this._syncGridAutoScroll(drag, edgeScrollDirection(x, y, width, height, scale), scale);

        let target = null;
        if (x >= 0 && x < width && y >= 0 && y < height) {
            [x, y] = this._dragLocalPoint(drag.grid, x, y, drag.scroll);
            target = this._gridDropTarget(drag, x, y, Math.trunc(hadjustment.value), Math.trunc(vadjustment.value));
        }
        drag.target = target;
        this._setFolderTarget(drag, target?.kind === 'item' ? drag.buttons[target.index] : null);
        const next = target?.kind === 'slot' ? target.index : -1;
        if (!target)
            this._setGridDragSlot(drag, drag.from);
        if (next === drag.pendingSlot)
            return;
        if (drag.dwellId)
            GLib.source_remove(drag.dwellId);
        drag.dwellId = 0;
        drag.pendingSlot = next;
        if (target?.kind === 'item')
            return;
        if (next >= 0 && next !== drag.openSlot) {
            drag.dwellId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, REORDER_DELAY, () => {
                drag.dwellId = 0;
                this._setGridDragSlot(drag, next);
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    _setGridDragSlot(drag, target) {
        const {from, openSlot, boxes} = drag;
        const shift = (index, slot) => index > from && index <= slot ? -1 : index < from && index >= slot ? 1 : 0;
        for (let i = Math.min(from, openSlot, target); i <= Math.max(from, openSlot, target); i++) {
            const button = drag.buttons[i];
            if (!button)
                continue;
            const destination = i + shift(i, target);
            const box = boxes[i];
            const dest = boxes[destination];
            const x = box && dest ? Math.round(dest.x1 - box.x1) : 0;
            const y = box && dest ? Math.round(dest.y1 - box.y1) : 0;
            const previous = drag.moved.get(button);
            if (x === (previous?.x ?? 0) && y === (previous?.y ?? 0))
                continue;
            drag.moved.set(button, {x, y});
            easeActor(button, {
                translation_x: x,
                translation_y: y,
                duration: cascadeDuration(from, destination, drag.columns),
            }, REORDER_CURVE);
        }
        drag.openSlot = target;
    }

    _syncGridAutoScroll(drag, direction, scale) {
        const adjustment = drag.scroll.vadjustment;
        const {lower, upper, page_size: pageSize, value} = adjustment;
        const max = Math.max(lower, upper - pageSize);
        drag.scrollDirection = direction;
        if (!direction || (direction < 0 ? value <= lower : value >= max)) {
            this._stopGridAutoScroll(drag);
        } else if (!drag.scrollClock) {
            this._wheelScroll.stop();
            this._folderView?.wheelScroll.stop();
            const clock = drag.scrollClock = new Clutter.Timeline({actor: drag.scroll, duration: 1000, repeat_count: -1});
            clock.connectObject('new-frame', () => {
                const delta = drag.scrollDirection * REORDER_SCROLL_SPEED * scale * clock.get_delta() / 1000;
                adjustment.value = Math.clamp(adjustment.value + delta, adjustment.lower,
                    Math.max(adjustment.lower, adjustment.upper - adjustment.page_size));
            }, drag);
            clock.start();
        }
    }

    _stopGridAutoScroll(drag) {
        if (!drag.scrollClock)
            return;
        drag.scrollClock.disconnectObject(drag);
        drag.scrollClock.stop();
        drag.scrollClock.set_actor(null);
        drag.scrollClock = null;
    }

    _updateScrollSections() {
        this._scrollSections = [];
        if (!this._layoutSorted)
            return;
        let previous;
        this._gridEntries.forEach((entry, index) => {
            const caption = entry.folder ? entry.name || UNNAMED_FOLDER : this._appsById.get(entry.app).get_name();
            const first = Array.from(caption)[0] ?? '';
            const name = /\p{L}/u.test(first) ? first.toLocaleUpperCase() : '#';
            if (name !== previous)
                this._scrollSections.push({name, row: Math.floor(index / this._columns), id: entryId(entry)});
            previous = name;
        });
    }

    _providerKey(provider) {
        const {proxy} = provider;
        return JSON.stringify([provider.id, proxy?.g_name, proxy?.g_object_path,
            proxy?.g_interface_name, proxy?.g_flags]);
    }

    _reloadProviders(requery = true) {
        // Like search.js, respect both the stock search settings and parental controls.
        const providers = loadRemoteSearchProviders(this._searchSettings)
            .filter(provider => this._parentalControls.shouldShowApp(provider.appInfo));
        const previous = new Map(this._providers.map(provider => [this._providerKey(provider), provider]));
        let providerSetChanged = previous.size !== providers.length;
        this._providers = providers.map(provider => {
            const existing = previous.get(this._providerKey(provider));
            if (!existing) {
                providerSetChanged = true;
                return provider;
            }
            // Keep pending replies and row callbacks using the same provider.
            existing.appInfo = provider.appInfo;
            return existing;
        });
        this._queueRowWarmup();
        if (requery || providerSetChanged) {
            this._previous.clear();
            this._queryChanged();
        } else if (this.isOpen && this._terms.length) {
            this._queueResultsRender();
        }
    }

    toggle(source = null) {
        if (this.isOpen)
            this.close();
        else
            this.open(source);
    }

    openForTips() {
        if (!this._enabled)
            return false;
        if (this.isOpen)
            return true;
        const monitor = global.display.get_current_monitor();
        this.open(this._taskbar.getBarActor(monitor)?.launcher, monitor);
        return this.isOpen;
    }

    syncStacking() {
        if (!this._enabled)
            return;
        // Rebuilt taskbars also go just below the shield. Keep the drawer
        // above them while the root's pick gives the bars input:
        // every monitor's taskbar, and the top bars a side rail lifts the root over.
        Main.uiGroup.set_child_below_sibling(this._actor, Main.layoutManager.screenShieldGroup);
        if (this._sortSnackbar)
            Main.uiGroup.set_child_above_sibling(this._sortSnackbar, this._actor);
        // The taskbar paints its fillets and seam above the dimming.
        const bar = this._taskbar?.getBarActor(this._monitorIndex);
        Main.uiGroup.set_child_below_sibling(this._scrim, bar?.get_parent() === Main.uiGroup ? bar : this._actor);
        if (this.isOpen || this._gesture || this._actor.visible) {
            const bars = Main.layoutManager.monitors.flatMap(({index}) =>
                [topBarActor(index), this._taskbar?.getBarActor(index)]);
            this._actor.setPassThrough([...bars, this._taskbar?.getPreviewsActor()]
                .filter(actor => actor?.get_parent() === Main.uiGroup));
        }
    }

    open(source = null, monitorIndex = Main.layoutManager.primaryIndex, {keepOverview = false, query = null} = {}) {
        this._cancelHandleDrag(false);
        if (this._gesture)
            this.close(false);
        if (!this._enabled || this.isOpen || !isUserSession(Main.sessionMode))
            return;
        this._source = source;
        this._monitorIndex = source
            ? Main.layoutManager.findIndexForActor(source) : monitorIndex;
        if (this._monitorIndex < 0)
            this._monitorIndex = Main.layoutManager.primaryIndex;
        this._stopAnimation();
        if (!this._prepareOpen(keepOverview))
            return;
        if (query !== null) {
            // Type-to-search needs local results on the opening frame.
            this._skipSearchTransition = true;
            this._entry.set_text(query);
            this._entry.clutter_text.set_cursor_position(-1);
        }
        this._panel.opacity = 255;
        this._setOpenProgress(0);
        this._sheetMotion[this._side ? 'translation_x' : 'translation_y'] = this._shiftRange;
        this._animate(true);
    }

    openWithQuery(text) {
        if (!this._enabled || this.isOpen)
            return false;
        this.open(null, global.display.get_current_monitor(), {keepOverview: true, query: text});
        if (!this.isOpen)
            return false;
        if (this._overOverview)
            return true;
        // Restore focus synchronously if the overview's reset/modal pop steals it.
        // The next event then uses the entry's normal IM path, exactly once.
        this._queryFocusId = global.stage.connect('notify::key-focus', () => {
            // Only the hand-over needs this; later focus moves belong to the drawer and its menus.
            if (!Main.overview.visible && !Main.overview.animationInProgress) {
                global.stage.disconnect(this._queryFocusId);
                this._queryFocusId = 0;
                return;
            }
            const focus = global.stage.key_focus;
            if (this.isOpen && this._grab && !this._grab.is_revoked() &&
                (!focus || !this._actor.contains(focus)))
                this._entry.grab_key_focus();
        });
        return true;
    }

    _prepareOpen(keepOverview = false) {
        this._rowWarmup.cancel();
        this._rowBuild = null;
        this._taskbar?.hideTooltip();
        this._taskbar?.closeMenus();
        this._overOverview = keepOverview && Main.overview.visible && Main.overview.visibleTarget;
        if (!this._overOverview) {
            // The overview's modal pop can undo our initial entry focus.
            if (!this._overviewHiddenId && (Main.overview.visible || Main.overview.animationInProgress)) {
                this._overviewHiddenId = Main.overview.connect('hidden', () => {
                    Main.overview.disconnect(this._overviewHiddenId);
                    this._overviewHiddenId = 0;
                    const focus = global.stage.key_focus;
                    if (this.isOpen && !this._grab.is_revoked() && (!focus || !this._actor.contains(focus)))
                        this._entry.grab_key_focus();
                });
            }
            Main.overview.hide();
        }
        this._stopSearchAnimation();
        // Clearing the entry syncs search state through text-changed.
        if (this._entry.get_text())
            this._entry.set_text('');
        else
            this._syncSearchState();
        this.isOpen = true;
        this._position();
        this.syncStacking();
        this._restorePickAfterDragClose();
        this._actor.show();
        // As in the overview: revealed chrome stays inside the grab and receives real input.
        this._grab = Main.pushModal(global.stage, {
            actionMode: this._overOverview ? Shell.ActionMode.OVERVIEW : Shell.ActionMode.NORMAL,
        });
        if (this._grab.is_revoked()) {
            this.close(false);
            return false;
        }
        this._grab.connectObject('notify::revoked', grab => this._onGrabRevoked(grab), this);
        this._setWindowsHiddenFromPick(true);
        this._setLauncherMonitor(this._monitorIndex);
        this._taskbar?.setLauncherExpanded(true);
        this._entry.grab_key_focus();
        this._syncDictationField();
        this._wheelScroll.stop();
        this._scroll.vadjustment.value = 0;
        return true;
    }

    _onGrabRevoked(grab) {
        const revoked = grab.is_revoked();
        if (this._grabRevokedId || !revoked && !this._dictationField)
            return;
        // A short swipe can release its grab before the idle runs, so note the desk switch now.
        const switching = revoked && Main.wm._workspaceAnimation._switchData !== null;
        // Let a popup finish taking the grab, or popModal restore key focus after dismissing it.
        this._grabRevokedId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._grabRevokedId = 0;
            if (!switching && !grab.is_revoked()) {
                if (this._dictationField)
                    resumeFieldDictation(this._dictationField);
                return GLib.SOURCE_REMOVE;
            }
            const dragGrab = this._dragSource?._draggable?._grab;
            if (dragGrab && !dragGrab.is_revoked())
                return GLib.SOURCE_REMOVE;
            const actor = global.stage.get_grab_actor();
            if (this._dictationField && dictationHasGrab(this._dictationField, actor))
                return GLib.SOURCE_REMOVE;
            const source = actor?._delegate?.sourceActor;
            // Drawer controls and menus on the drawer or bars can borrow the grab.
            if ((actor && this._actor.contains(actor)) || (source && this._actor.contains(source)))
                return GLib.SOURCE_REMOVE;
            if (source) {
                const index = Main.layoutManager.findIndexForActor(source);
                if (topBarActor(index)?.contains(source) || this._taskbar?.getBarActor(index)?.contains(source))
                    return GLib.SOURCE_REMOVE;
            }
            // A desk switch slides below the sheet, so the sheet can close with its usual motion.
            this.close(switching);
            return GLib.SOURCE_REMOVE;
        });
    }

    _setWindowsHiddenFromPick(hidden) {
        if (this._windowsHiddenFromPick === hidden)
            return;
        this._windowsHiddenFromPick = hidden;
        for (const group of [global.window_group, global.top_window_group]) {
            Shell.util_set_hidden_from_pick(group, hidden);
            // A stationary pointer keeps its old pick until relayout.
            group.queue_relayout();
        }
    }

    _releaseGrab() {
        const grab = this._grab;
        this._grab = null;
        if (this._grabRevokedId)
            GLib.source_remove(this._grabRevokedId);
        this._grabRevokedId = 0;
        grab.disconnectObject(this);
        // Shell also removes revoked grabs from below an open popup.
        Main.popModal(grab);
        this._setWindowsHiddenFromPick(false);
    }

    handleScroll(event, monitorIndex = -1) {
        if (this._menuButton || this._handleDrag || event.type() !== Clutter.EventType.SCROLL ||
            event.get_scroll_direction() !== Clutter.ScrollDirection.SMOOTH ||
            (event.get_scroll_source() !== Clutter.ScrollSource.FINGER &&
             event.get_source_device()?.get_device_type() !== Clutter.InputDeviceType.TOUCHPAD_DEVICE))
            return Clutter.EVENT_PROPAGATE;
        const [dx, deltaY] = event.get_scroll_delta();
        const dy = event.get_scroll_flags() & Clutter.ScrollFlags.INVERTED ? -deltaY : deltaY;
        const finished = (dx === 0 && dy === 0) ||
            event.get_scroll_finish_flags() !== Clutter.ScrollFinishFlags.NONE;
        const time = event.get_time();
        if (!this._scrollSequence && !finished) {
            const accepted = Math.abs(dy) > Math.abs(dx) && (this.isOpen
                ? dy > 0 && this._beginCloseGesture(event)
                : dy < 0 && this.beginGesture(monitorIndex));
            this._scrollSequence = {accepted: Boolean(accepted), samples: [{time, position: 0}], position: 0};
        }
        const sequence = this._scrollSequence;
        if (!sequence)
            return Clutter.EVENT_PROPAGATE;
        if (!this._gesture?.tracking)
            sequence.accepted = false;
        if (sequence.accepted && dy !== 0) {
            const scale = this._themeContext.scale_factor;
            sequence.position += dy * SCROLL_MULTIPLIER;
            sequence.samples.push({time, position: sequence.position});
            sequence.samples = sequence.samples.filter(sample => time - sample.time <= 100);
            this.updateGesture(this._gesture.progress - dy * SCROLL_MULTIPLIER * scale / this._gesture.travel);
        }
        if (finished) {
            this._scrollSequence = null;
            if (!sequence.accepted)
                return Clutter.EVENT_PROPAGATE;
            const recent = sequence.samples.filter(sample => time - sample.time <= 100);
            const first = recent[0];
            const velocity = first && time > first.time
                ? (sequence.position - first.position) / (time - first.time) : 0;
            this._settleGesture(velocity);
            return Clutter.EVENT_STOP;
        }
        return sequence.accepted ? Clutter.EVENT_STOP : Clutter.EVENT_PROPAGATE;
    }

    _watchBackground(actor) {
        if (!(actor instanceof Meta.BackgroundActor) || this._backgroundActors.has(actor))
            return;
        this._backgroundActors.add(actor);
        actor.connectObject('scroll-event', (_actor, event) => {
            if (actor.get_parent() !== this._backgroundGroup)
                return Clutter.EVENT_PROPAGATE;
            const [x, y] = event.get_coords();
            const monitor = Main.layoutManager.monitors.find(m =>
                x >= m.x && x < m.x + m.width && y >= m.y && y < m.y + m.height);
            return this.handleScroll(event, monitor?.index ?? -1);
        }, 'destroy', () => this._backgroundActors.delete(actor), this);
    }

    get isAnimating() {
        return Boolean(this._timeline || this._searchTimeline || this._paintId || this._animationLater);
    }

    get gestureTravel() {
        return this._gesture?.travel ?? 0;
    }

    get isGestureTracking() {
        return Boolean(this._enabled && this._gesture?.tracking);
    }

    beginGesture(monitorIndex) {
        if (!this._enabled || this.isOpen || this._actor.visible || this.isAnimating || this._gesture ||
            Main.layoutManager._startingUp || this._taskbar?._endingSession ||
            !isUserSession(Main.sessionMode) || Main.actionMode !== Shell.ActionMode.NORMAL ||
            Main.modalCount > 0 || Main.overview.visible || Main.overview.visibleTarget ||
            !Main.layoutManager.monitors[monitorIndex])
            return false;
        this._source = null;
        this._monitorIndex = monitorIndex;
        this._position();
        return this._beginGesture(0);
    }

    _canCloseGesture() {
        return this._enabled && this.isOpen && !this.isAnimating && !this._gesture &&
            !this._menuButton && !this._dragSource && !this._folderView && isUserSession(Main.sessionMode);
    }

    _handlePress(event) {
        if (event.get_button() !== Clutter.BUTTON_PRIMARY || event.is_pointer_emulated() ||
            !this._canCloseGesture() || this._handleDrag || this._touchClose._context)
            return Clutter.EVENT_PROPAGATE;
        const [x, y] = event.get_coords();
        this._handleDrag = {x, y, samples: [{time: event.get_time(), position: 0}], position: 0};
        return Clutter.EVENT_STOP;
    }

    _handleEvent(event) {
        const type = event.type();
        if (type === Clutter.EventType.KEY_PRESS && event.get_key_symbol() === Clutter.KEY_Escape) {
            this._cancelHandleDrag();
            return Clutter.EVENT_STOP;
        }
        const lostButton = type === Clutter.EventType.MOTION && !(event.get_state() & Clutter.ModifierType.BUTTON1_MASK);
        const release = lostButton ||
            type === Clutter.EventType.BUTTON_RELEASE && event.get_button() === Clutter.BUTTON_PRIMARY;
        if (type !== Clutter.EventType.MOTION && !release)
            return Clutter.EVENT_PROPAGATE;
        const drag = this._handleDrag;
        if (lostButton && !this._handleGrab) {
            this._cancelHandleDrag();
            return Clutter.EVENT_PROPAGATE;
        }
        const [x, y] = event.get_coords();
        const dy = this._side ? (x - drag.x) * (this._edge === 'left' ? -1 : 1) : y - drag.y;
        const time = event.get_time();
        drag.position = dy / this._themeContext.scale_factor;
        drag.samples.push({time, position: drag.position});
        drag.samples = drag.samples.filter(sample => time - sample.time <= 100);
        if (!this._handleGrab && !release) {
            if (!this._canCloseGesture() || this._touchClose._context) {
                this._cancelHandleDrag();
                return Clutter.EVENT_PROPAGATE;
            }
            const threshold = St.Settings.get().drag_threshold;
            if (drag.body) {
                const dx = this._side ? y - drag.y : x - drag.x;
                if (Math.max(Math.abs(dx), Math.abs(dy)) <= threshold)
                    return Clutter.EVENT_PROPAGATE;
                if (dy <= threshold || dy <= Math.abs(dx)) {
                    this._cancelHandleDrag();
                    return Clutter.EVENT_PROPAGATE;
                }
            } else if (Math.abs(dy) <= threshold) {
                return Clutter.EVENT_STOP;
            }
            this._beginGesture(1);
            this._handleGrab = global.stage.grab(this._handleBand);
            this._handleGrab.connectObject('notify::revoked', grab => {
                if (grab.is_revoked())
                    this._cancelHandleDrag();
            }, this);
            if (this._handleGrab.is_revoked()) {
                this._cancelHandleDrag();
                return Clutter.EVENT_STOP;
            }
        }
        if (this._handleGrab) {
            this.updateGesture(1 - dy / this._gesture.travel);
            if (release) {
                const first = drag.samples[0];
                const velocity = !lostButton && time > first.time
                    ? (drag.position - first.position) / (time - first.time) : 0;
                this._cancelHandleDrag(false);
                this._settleGesture(velocity);
            }
        } else if (release) {
            this._cancelHandleDrag(false);
            return drag.body ? Clutter.EVENT_PROPAGATE : Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_STOP;
    }

    _cancelHandleDrag(settle = true) {
        this._handleDrag = null;
        if (!this._handleGrab)
            return;
        this._handleGrab.disconnectObject(this);
        this._handleGrab.dismiss();
        this._handleGrab = null;
        if (settle)
            this._settleGesture(0, true);
    }

    _beginCloseGesture(event, touch = false, handle = false) {
        if (!this._canCloseGesture() || this._handleDrag)
            return false;
        // Touch is admitted on the panel at its resting position. Keep its
        // ScrollView pan unless the sequence began at the top or on the handle.
        if (touch)
            return (handle || this._scroll.vadjustment.value <= this._scroll.vadjustment.lower) && this._beginGesture(1);
        const [x, y] = event.get_coords();
        const [px, py] = this._panel.get_transformed_position();
        const [pw, ph] = this._panel.get_transformed_size();
        if (x >= px && x < px + pw && y >= py && y < py + ph && this._scroll.vadjustment.value > 0)
            return false;
        return this._beginGesture(1);
    }

    _beginGesture(progress) {
        this._wheelScroll.stop();
        const monitor = Main.layoutManager.monitors[this._monitorIndex];
        const bar = this._taskbar.getBarRect(this._monitorIndex);
        if (this._side) {
            const clip = this._sideGeometry.clip;
            this._actor.set_clip(clip.x, clip.y, clip.width, clip.height);
        } else {
            this._actor.set_clip(monitor.x, monitor.y, monitor.width,
                (bar?.y ?? monitor.y + monitor.height) - monitor.y);
        }
        this._gesture = {tracking: true, closing: this.isOpen, progress,
            travel: this._side ? Math.abs(this._shiftRange) : this._panel.height + this._gestureOffset()};
        this._sheetClip.remove_clip();
        this._panel.opacity = 255;
        this.updateGesture(progress);
        this.syncStacking();
        this._actor.show();
        this._taskbar?.hideTooltip();
        this._taskbar?.syncVisibility();
        this._prepareSurface(progress === 0);
        if (progress === 0)
            this._waitForPaint(() => {});
        return true;
    }

    updateGesture(progress) {
        if (!this._gesture?.tracking)
            return;
        this._setGestureProgress(progress);
    }

    _setGestureProgress(progress) {
        this._gesture.progress = Math.clamp(progress, 0, 1);
        this._setSheetTranslation((1 - this._gesture.progress) * this._gesture.travel * (this._side && this._edge === 'left' ? -1 : 1));
        this._setOpenProgress(this._gesture.progress);
    }

    _setSheetTranslation(translation) {
        if (this._warmTranslation !== null)
            this._warmTranslation = translation;
        else
            this._sheetMotion[this._side ? 'translation_x' : 'translation_y'] = translation;
    }

    _prepareSurface(warm = false) {
        this._surface.enabled = true;
        this._surface.setAlpha(warm ? 0 : 1);
        glassFor(this._sheetMotion)?.setSourceOpacity(this._panel, warm ? 0 : 1);
        if (warm) {
            this._warmTranslation = this._sheetMotion[this._side ? 'translation_x' : 'translation_y'];
            this._sheetMotion[this._side ? 'translation_x' : 'translation_y'] = 0;
        }
    }

    _finishSurfaceWarm() {
        if (this._warmTranslation !== null) {
            this._sheetMotion[this._side ? 'translation_x' : 'translation_y'] = this._warmTranslation;
            this._warmTranslation = null;
        }
        this._surface.setAlpha(1);
        glassFor(this._sheetMotion)?.setSourceOpacity(this._panel, 1);
    }

    _releaseSurface() {
        this._finishSurfaceWarm();
        this._surface.enabled = false;
        if (this._refreshPending && this._enabled) {
            this._refreshPending = false;
            this._queueRefresh();
        }
    }

    _waitForPaint(ready) {
        this._afterPaint = ready;
        if (this._paintId || this._animationLater)
            return;
        this._paintId = global.stage.connect('after-paint', () => {
            const pending = this._refreshId || this._gridBuildId || this._layoutId || this._fastScroller._syncId;
            global.stage.disconnect(this._paintId);
            this._paintId = 0;
            this._animationLater = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
                this._animationLater = 0;
                // A cold open can overlap the incremental grid build. Finish its
                // layout and paint before starting the clock, never during motion.
                if (pending || this._refreshId || this._gridBuildId || this._layoutId || this._fastScroller._syncId) {
                    this._waitForPaint(this._afterPaint);
                    return GLib.SOURCE_REMOVE;
                }
                const callback = this._afterPaint;
                this._afterPaint = null;
                this._finishSurfaceWarm();
                callback();
                return GLib.SOURCE_REMOVE;
            });
            // The held repaint can be the last frame on an otherwise idle
            // output. Give the BEFORE_REDRAW callback its own frame.
            kickFrame();
        });
        kickFrame();
    }

    _setOpenProgress(progress) {
        this._openProgress = Math.clamp(progress, 0, 1);
        this._scrim.opacity = Math.round(this._openProgress * 255);
    }

    settleGesture(velocity, cancelled = false) {
        this._settleGesture(velocity, cancelled);
    }

    _settleGesture(velocity, cancelled = false) {
        if (!this._gesture?.tracking)
            return;
        const open = this._gesture.closing ? this._gesture.progress >= 0.5 : this._gesture.progress > 0.5;
        this.endGesture(cancelled ? this._gesture.closing : Math.abs(velocity) > 0.4 ? velocity < 0 : open);
    }

    endGesture(open) {
        if (!this._gesture?.tracking)
            return;
        this._gesture.tracking = false;
        if (open && !this._gesture.closing && !this._prepareOpen())
            return;
        const from = this._gesture.progress;
        const target = open ? 1 : 0;
        const finish = () => {
            this._setGestureProgress(target);
            this._gesture = null;
            this._releaseSurface();
            this._actor.remove_clip();
            this._clipSheet();
            if (!open)
                this.close(false);
            else if (this._dictationField)
                resumeFieldDictation(this._dictationField);
            this._taskbar?.syncVisibility();
        };
        const settings = St.Settings.get();
        if (!settings.enable_animations || settings.reduced_motion === St.ReducedMotion.REDUCE) {
            this._stopAnimation();
            finish();
            return;
        }
        const duration = adjustAnimationTime(motionTime(Math.max(100,
            Math.round(Math.abs(target - from) * (open ? 300 : 250)))));
        const start = () => {
            const timeline = new Clutter.Timeline({actor: this._panel, duration});
            setTimelineBezier(timeline, ...(open ? EMPHASIZED_DECELERATE : EMPHASIZED_ACCELERATE));
            timeline.connectObject('new-frame', () => {
                this._setGestureProgress(from + (target - from) * timeline.get_progress());
            }, 'completed', () => {
                timeline.disconnectObject(this);
                this._timeline = null;
                finish();
            }, this);
            this._timeline = timeline;
            timeline.start();
        };
        if (this._paintId || this._animationLater)
            this._waitForPaint(start);
        else
            start();
    }

    close(animate = true) {
        if (this._gridDrag && animate) {
            // The sheet closes above the desktop. Let stock DND pick through
            // the closing actor immediately, including on the release event.
            this._pickThroughDragClose = true;
            Shell.util_set_hidden_from_pick(this._actor, true);
            this._actor._repick();
        }
        this._endGridDrag();
        this._closeFolder(animate, false);
        this._pendingFolderDissolve = null;
        this._cancelMoveFocus();
        this._barTouch = null;
        this._cancelHandleDrag(false);
        this._touchClose?.cancel();
        this._closeMenu();
        if (this._scrollSequence)
            this._scrollSequence.accepted = false;
        if (this._gesture) {
            animate = false;
            this._gesture = null;
            this._actor.remove_clip();
        }
        this.isOpen = false;
        if (this._dictationField)
            this._syncDictationField();
        this._dictationKey = null;
        this._heard = null;
        this._sortSnackbar?.dismiss();
        this._overOverview = false;
        this._wheelScroll.stop();
        this._fastScroller.stop(animate);
        if (this._queryFocusId)
            global.stage.disconnect(this._queryFocusId);
        this._queryFocusId = 0;
        if (this._overviewHiddenId)
            Main.overview.disconnect(this._overviewHiddenId);
        this._overviewHiddenId = 0;
        this._translateSetupCancellable?.cancel();
        this._translateSetupCancellable = null;
        this._translateSetupChecked = false;
        this._cancelSearch();
        this._clearWindowSearch();
        this._dictionary?.trim();
        this._cancelResultsRender();
        this._cancelResultReveal();
        this._skipSearchTransition = false;
        this._stopSearchAnimation();
        this._cancelRecentMotion();
        this._browse.translation_y = 0;
        this._previous.clear();
        // Uncheck the pill when closing starts so its icon animates with the sheet.
        this._taskbar?.setLauncherExpanded(false);
        if (this._grab)
            this._releaseGrab();
        this._source = null;
        this._stopAnimation();
        this._clipSheet();
        if (!animate || !this._actor.visible || this._panel.opacity === 0) {
            this._panel.opacity = 0;
            this._setOpenProgress(0);
            this._hide();
            return;
        }
        this._animate(false);
    }

    _setLauncherMonitor(index) {
        this.launcherMonitor = index;
        this._extension._features.get('fullscreen-front')?.setLauncherMonitor(index);
    }

    _hide() {
        this._actor.hide();
        this._clearResults();
        this._styleWarmup.queue();
        if (this._enabled)
            this._rowWarmup.queue();
        this._restorePickAfterDragClose();
        this._setLauncherMonitor(-1);
        this._taskbar?.syncVisibility();
    }

    _restorePickAfterDragClose() {
        if (this._pickThroughDragClose) {
            this._pickThroughDragClose = false;
            Shell.util_set_hidden_from_pick(this._actor, false);
        }
    }

    _closeMenu() {
        this._menuButton?._menu?.close({animate: false});
        this._menuButton = null;
    }

    _isGridMenuSpace(event) {
        if (this._terms.length || this._folderView)
            return false;
        const actor = global.stage.get_event_actor(event);
        if (!actor || !this._panel.contains(actor) || this._handleBand.contains(actor) ||
            this._entry.contains(actor) || this._fastScroller.contains(actor))
            return false;
        for (let parent = actor; parent !== this._panel; parent = parent.get_parent()) {
            if (parent instanceof St.Button || parent instanceof St.ScrollBar)
                return false;
        }
        return true;
    }

    _gridMenuKeyboardAnchor(cell) {
        const box = cell?.allocation;
        const hasCell = box && box.x2 > box.x1 && box.y2 > box.y1;
        let x = hasCell ? (box.x1 + box.x2) / 2 : 0;
        let y = hasCell ? (box.y1 + box.y2) / 2 : 0;
        // The viewport offsets its children by the scroll adjustments.
        for (let actor = cell?.get_parent() ?? this._grid; actor !== this._scroll; actor = actor.get_parent()) {
            x += actor.allocation.x1 + actor.translation_x;
            y += actor.allocation.y1 + actor.translation_y;
        }
        const view = this._scroll.allocation;
        x = Math.clamp(x - this._scroll.hadjustment.value, 0, Math.max(0, view.x2 - view.x1 - 1));
        y = Math.clamp(y - this._scroll.vadjustment.value, 0, Math.max(0, view.y2 - view.y1 - 1));
        for (let actor = this._scroll; actor !== this._actor; actor = actor.get_parent()) {
            x += actor.allocation.x1 + actor.translation_x;
            y += actor.allocation.y1 + actor.translation_y;
        }
        return [Math.round(x), Math.round(y)];
    }

    _openGridMenu([x, y], keyboard = false) {
        if (this._terms.length || !this._canCloseGesture())
            return false;
        x = Math.round(x);
        y = Math.round(y);
        if (!Number.isFinite(x) || !Number.isFinite(y))
            return false;
        const monitor = Main.layoutManager.findMonitorForPoint(x, y);
        if (!monitor || monitor.inFullscreen)
            return false;
        this._cancelHandleDrag(false);
        this._touchClose.cancel();
        if (!this._grid._menu) {
            const menu = new PopupMenu.PopupMenu(this._gridMenuAnchor, 0, St.Side.TOP);
            this._grid._menu = menu;
            for (const name of ['andromeda-desktop-menu', 'andromeda-taskbar-menu', 'andromeda-drawer-menu',
                'andromeda-drawer-sort-menu'])
                menu.actor.add_style_class_name(name);
            addGroupedMenuShadow(menu);
            const checkIcon = appMenuIcon('check');
            menu.sortItems = [
                [false, 'Your own order', 'drag-handle', () => this._restoreCustomGridLayout()],
                [true, 'Name, A to Z', 'sort-alpha', () => this._sortGridByName()],
            ].map(([sorted, label, icon, activate]) => {
                const item = new PopupMenu.PopupMenuItem(label);
                item.accessible_role = Atk.Role.RADIO_MENU_ITEM;
                item.label.x_expand = sorted;
                const wrap = {line_wrap: true, line_wrap_mode: Pango.WrapMode.WORD_CHAR,
                    ellipsize: Pango.EllipsizeMode.NONE};
                item.label.clutter_text.set(wrap);
                setMenuItemIcon(item, appMenuIcon(icon), 20);
                let hint = null;
                if (!sorted) {
                    const labels = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL,
                        x_expand: true, y_expand: true, y_align: Clutter.ActorAlign.CENTER, style: 'spacing: 2px;'});
                    labels.add_accessible_state(Atk.StateType.HORIZONTAL);
                    item.replace_child(item.label, labels);
                    item.label.y_expand = false;
                    labels.add_child(item.label);
                    hint = new St.Label({text: 'Drag apps to arrange them', style_class: 'andromeda-drawer-sort-hint'});
                    hint.clutter_text.set(wrap);
                    labels.add_child(hint);
                }
                const check = new St.Icon({gicon: checkIcon, icon_size: 20, style_class: 'andromeda-app-menu-check',
                    opacity: 0, y_align: Clutter.ActorAlign.CENTER});
                item.add_child(check);
                item.connectObject('activate', activate, this);
                menu.addMenuItem(item);
                return {item, check, sorted, hint};
            });
            menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
            const recent = new ItemSwitch('Show recent apps', this._settings.get_boolean('drawer-show-recent'));
            setMenuItemIcon(recent, new Gio.ThemedIcon({name: 'preferences-system-time-symbolic'}), 20);
            this._settings.bind('drawer-show-recent', recent, 'state', Gio.SettingsBindFlags.DEFAULT);
            recent.connect('destroy', () => Gio.Settings.unbind(recent, 'state'));
            menu.addMenuItem(recent);
            Main.uiGroup.add_child(menu.actor);
            menu.actor.hide();
            this._menuManager.addMenu(menu);
            menu.connectObject('open-state-changed', (_menu, open) => {
                if (open)
                    this._menuButton = this._grid;
                else if (this._menuButton === this._grid)
                    this._menuButton = null;
            }, this);
        }
        const menu = this._grid._menu;
        this._syncGridMenuOrder();
        menu.actor[wantsLightClass()
            ? 'add_style_class_name' : 'remove_style_class_name']('andromeda-taskbar-light');
        this._gridMenuAnchor.set_position(x, y);
        menu.anchorMonitorIndex = monitor.index;
        Main.uiGroup.set_child_above_sibling(menu.actor, this._actor);
        menu.open();
        if (keyboard)
            menu.actor.navigate_focus(null, St.DirectionType.TAB_FORWARD, false);
        return true;
    }

    _syncGridMenuOrder() {
        const menu = this._grid._menu;
        if (!menu)
            return;
        const hasCustom = !this._layoutSorted || parseLayout(this._settings.get_string('drawer-layout-custom')).length > 0;
        for (const {item, check, sorted, hint} of menu.sortItems) {
            const checked = sorted === this._layoutSorted;
            const opacity = checked ? 255 : 0;
            if (check.opacity !== opacity) {
                check.opacity = opacity;
                if (checked)
                    item.add_accessible_state(Atk.StateType.CHECKED);
                else
                    item.remove_accessible_state(Atk.StateType.CHECKED);
            }
            const sensitive = sorted || hasCustom;
            item.setSensitive(sensitive);
            if (hint) {
                hint.visible = !sensitive;
                item.accessible_name = sensitive ? item.label.text : `${item.label.text}, ${hint.text}`;
            }
        }
    }

    _destroyGridMenu() {
        const menu = this._grid._menu;
        if (!menu)
            return;
        this._grid._menu = null;
        for (const {item} of menu.sortItems)
            item.disconnectObject(this);
        menu.disconnectObject(this);
        this._menuManager.removeMenu(menu);
        destroyMenuAfterPaint(menu, this);
    }

    _sortGridByName() {
        const {entries} = this._readLayout();
        const names = new Map(this._apps.map(app => [app.get_id(), app.get_name()]));
        const nameOf = id => names.get(id);
        if (isSorted(entries, nameOf) || !canPersistReconciledLayout(this._parentalControls.initialized, this._apps))
            return;
        if (!this._storeCustomLayout(serializeLayout(entries)) || !this._writeLayout(sortByName(entries, nameOf), {sorted: true}))
            return;
        this._queueRefresh();

        this._sortSnackbar?.destroy();
        this._sortUndo = {entries, installedIds: new Set(this._appSystem.get_installed().map(info => info.get_id()))};
        const snackbar = new DesktopSnackbar('Apps are sorted by name', () => {
            if (this._sortUndo)
                this._restoreGridLayout(this._sortUndo.entries);
        }, () => {
            this._sortUndo = null;
            const focus = global.stage.key_focus;
            if (this.isOpen && focus && snackbar.contains(focus))
                (!this._terms.length && this._gridFocus.can_focus ? this._gridFocus : this._entry).grab_key_focus();
        }, {persistent: true});
        this._sortSnackbar = snackbar;
        snackbar.connect('destroy', () => { this._sortSnackbar = null; });
        snackbar.open(Main.layoutManager.getWorkAreaForMonitor(this._monitorIndex), this._themeContext.scale_factor);
        Main.uiGroup.set_child_above_sibling(snackbar, this._actor);
    }

    _restoreCustomGridLayout() {
        const {entries} = this._readLayout();
        if (!isSorted(entries, id => this._appsById.get(id)?.get_name()))
            return;
        const saved = parseLayout(this._settings.get_string('drawer-layout-custom'));
        if (saved.length)
            this._restoreGridLayout(saved);
    }

    _restoreGridLayout(saved) {
        const apps = this._visibleApps();
        let entries = saved;
        let sorted = false;
        if (canPersistReconciledLayout(this._parentalControls.initialized, apps)) {
            entries = reconcile(saved, apps).entries;
            const names = new Map(apps.map(app => [app.get_id(), app.get_name()]));
            sorted = isSorted(entries, id => names.get(id));
        }
        if (this._writeLayout(entries, {sorted}))
            this._queueRefresh();
        else
            this._sortSnackbar?.dismiss();
    }

    _stopAnimation() {
        if (this._paintId)
            global.stage.disconnect(this._paintId);
        if (this._animationLater)
            global.compositor.get_laters().remove(this._animationLater);
        this._paintId = this._animationLater = 0;
        this._afterPaint = null;
        if (this._timeline) {
            this._timeline.disconnectObject(this);
            this._timeline.stop();
            this._timeline.set_actor(null);
            this._timeline = null;
        }
        if (this._closingUnredirect) {
            global.compositor.enable_unredirect();
            this._closingUnredirect = false;
        }
        this._releaseSurface();
    }

    _animate(opening) {
        const settings = St.Settings.get();
        const duration = settings.enable_animations && settings.reduced_motion !== St.ReducedMotion.REDUCE
            ? adjustAnimationTime(motionTime(opening ? 300 : 250)) : 0;
        const progress = opening ? 1 : 0;
        const translation = opening ? 0 : this._shiftRange;
        if (!duration) {
            this._panel.opacity = 255;
            this._setOpenProgress(progress);
            this._sheetMotion[this._side ? 'translation_x' : 'translation_y'] = opening ? 0 : translation;
            if (!opening)
                this._hide();
            return;
        }
        // close() releases the modal grab while the sheet can still paint.
        if (!opening && this.launcherMonitor >= 0) {
            global.compositor.disable_unredirect();
            this._closingUnredirect = true;
        }
        const start = () => {
            const fromProgress = this._openProgress;
            const fromTranslation = this._sheetMotion[this._side ? 'translation_x' : 'translation_y'];
            const timeline = new Clutter.Timeline({actor: this._panel, duration});
            timeline.connectObject('new-frame', () => {
                this._motionTrace?.recordTick(timeline);
                const fraction = timeline.get_elapsed_time() / duration;
                const t = opening ? emphasized(fraction) : accelerate(fraction);
                this._setOpenProgress(fromProgress + (progress - fromProgress) * t);
                this._sheetMotion[this._side ? 'translation_x' : 'translation_y'] = fromTranslation + (translation - fromTranslation) * t;
            }, 'completed', () => {
                timeline.disconnectObject(this);
                this._timeline = null;
                this._panel.opacity = 255;
                this._setOpenProgress(progress);
                this._sheetMotion[this._side ? 'translation_x' : 'translation_y'] = translation;
                this._stopAnimation();
                if (!opening)
                    this._hide();
            }, this);
            this._timeline = timeline;
            timeline.start();
        };
        // Warm at the resting position with transparent shader output. Warming
        // below the monitor/clip never paints the icons and defers cost into motion.
        this._prepareSurface(opening);
        this._waitForPaint(start);
    }

    _queueLayout() {
        if (!this.isOpen || this._gridDrag || this._layoutId || this._gesture && !this._sortUndo)
            return;
        this._layoutId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._layoutId = 0;
            if (this.isOpen && !this._gridDrag) {
                if (this._sortUndo) {
                    const area = Main.layoutManager.getWorkAreaForMonitor(this._monitorIndex);
                    this._sortSnackbar.reposition(area, this._themeContext.scale_factor);
                }
                if (!this._gesture)
                    this._position();
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    // The sheet rests one popup gap above the shelf, so a bottom swipe travels the shelf too.
    _gestureOffset() {
        const scale = this._themeContext.scale_factor;
        const monitor = Main.layoutManager.monitors[this._monitorIndex];
        const sizes = taskbarTable(this._settings, monitor);
        return (sizes.thickness + sizes.popupGap) * scale;
    }

    _position() {
        if (this._layoutId)
            GLib.source_remove(this._layoutId);
        this._layoutId = 0;
        const scale = this._themeContext.scale_factor;
        const monitor = Main.layoutManager.monitors[this._monitorIndex];
        if (!monitor)
            return;
        const area = Main.layoutManager.getWorkAreaForMonitor(this._monitorIndex);
        this._edge = taskbarEdge(this._settings);
        const bar = this._taskbar?.getBarRect(this._monitorIndex);
        this._side = !!bar && this._edge !== 'bottom';
        const sizes = taskbarTable(this._settings, monitor);
        const barTop = bar && !this._side ? bar.y : monitor.y + monitor.height - sizes.thickness * scale;
        const bottom = barTop - sizes.popupGap * scale;
        const columns = 6;
        if (this._columns !== columns) {
            this._columns = columns;
            this._updateScrollSections();
        }
        const cellWidth = this._cellWidth(scale);
        // Update retained cells if the shell scale or column count changed.
        for (const [index, entry] of this._gridEntries.entries()) {
            const button = this._gridButton(entry);
            if (!button)
                continue;
            if (button.width !== cellWidth)
                button.width = cellWidth;
            this._attachGridButton(button, index);
        }
        this._syncRecentRow();
        const width = Math.round((2 * SIDE_PADDING * scale) + columns * cellWidth);
        this._sideGeometry = this._side ? sideDrawerGeometry(monitor, area, bar, this._edge, width, scale,
            this._taskbar?.getSideRowStart(this._monitorIndex) ?? null) : null;
        const height = this._side ? this._sideGeometry.height : Math.max(0, Math.floor(Math.min(800 * scale,
            monitor.height * 3 / 4, bottom - area.y - 8 * scale)));
        this._entry.width = width - 56 * scale;
        this._entry.height = SEARCH_HEIGHT * scale;
        this._searchBox.height = SEARCH_HEIGHT * scale;
        this._sizeSearchBody(width, height, scale);
        for (const rows of [this._resultRows, this._parkedRows]) {
            for (const [key, button] of rows) {
                if (key.startsWith('applications:'))
                    button.width = cellWidth;
            }
        }
        const launcherBar = this._taskbar?.getBarActor(this._monitorIndex);
        const rtl = (launcherBar ?? this._panel).get_text_direction() === Clutter.TextDirection.RTL;
        const centered = rtl && launcherBar ? launcherBar._centered : this._settings.get_boolean('taskbar-centered');
        const panelX = this._side ? this._sideGeometry.x : bottomDrawerX(monitor, width,
            this._edge !== 'bottom' || centered, rtl, scale);
        const panelY = this._side ? this._sideGeometry.y : bottom - height;
        this._sheetRect = {x: panelX, y: panelY, width, height};
        this._panel.set_size(width, height);
        this._panel.set_position(panelX, panelY);
        this._handleBand.set_size(width, (this._side ? 40 : SEARCH_TOP) * scale);
        const scrimHeight = Math.clamp((bar?.y ?? monitor.y + monitor.height) - monitor.y, 0, monitor.height);
        const clip = this._sideGeometry?.clip ?? {x: monitor.x, y: monitor.y, width: monitor.width, height: scrimHeight};
        this._scrim.set_position(clip.x, clip.y);
        this._scrim.set_size(clip.width, clip.height);
        this._setOpenProgress(this._openProgress);
        this._actor.set_size(global.stage.width, global.stage.height);
        this._sheetClip.set_size(global.stage.width, global.stage.height);
        this._sheetMotion.set_size(global.stage.width, global.stage.height);
        this._sheetMotion[this._side ? 'translation_y' : 'translation_x'] = 0;
        this._shiftRange = this._side ? this._sideGeometry.shift : monitor.height;
        if (!this._gesture)
            this._clipSheet();
    }

    _clipSheet() {
        if (this._side) {
            const {x, y, width, height} = this._sideGeometry.clip;
            this._sheetClip.set_clip(x, y, width, height);
        } else if (this._sheetRect) {
            const {x, y, width, height} = this._sheetRect;
            this._sheetClip.set_clip(x, y, width, height);
        }
    }

    _sizeSearchBody(width, height, scale) {
        const contentTop = this._searching ? RESULTS_TOP : CONTENT_TOP;
        // Only the space below the pill changes. Keep the drawer's CSS stable.
        this._searchGap.height = (contentTop - SEARCH_TOP - SEARCH_HEIGHT) * scale;
        const bodyHeight = Math.max(0, height - contentTop * scale);
        this._scroll.set_size(width, bodyHeight);
        const fade = this._scroll.get_effect('andromeda-drawer-scroll-fade');
        fade.fade_margins = new Clutter.Margin({top: SCROLL_FADE_HEIGHT * scale});
        this._body.set_size(width, bodyHeight);
        this._fastScroller.configure(width, bodyHeight, scale);
        if (this._folderView)
            this._sizeFolderPanel(this._folderView, scale);
    }

    _cancelSearch() {
        this._generation++;
        this._cancellable?.cancel();
        this._cancellable = null;
        this._cancelWebSuggestions();
        this._dictionary.cancel();
        this._answers.cancel();
        this._calculation = null;
        for (const {source} of this._scopes)
            source.cancel?.();
        this._translate?.cancel();
        this._translate = null;
        if (this._searchTimeoutId)
            GLib.source_remove(this._searchTimeoutId);
        this._searchTimeoutId = 0;
        this._searchPromise = this._dictionarySearch = null;
    }

    _cancelWebSuggestions() {
        this._webCancellable?.cancel();
        this._webCancellable = null;
    }

    _syncSearchIcon() {
        const hasText = this._entry.get_text().length > 0;
        this._clearIcon.visible = hasText;
        this._micIcon.visible = !hasText;
    }

    _syncDictationField() {
        if (this._dictationField) {
            clearDictationField(this._dictationField);
            this._dictationField = null;
        }
        if (!this.isOpen || !this._settings.get_boolean('rambler-enabled'))
            return;
        const text = this._entry.clutter_text;
        const field = this._dictationField = {
            monitor: this._monitorIndex,
            overview: true,
            detectLanguage: true,
            ownsGrab: () => !this._grab.is_revoked(),
            ready: () => {
                if (!this.isOpen || this._gesture?.closing || !this._entry.mapped || !field.ownsGrab())
                    return false;
                // Both the pill's saved focus and transcript insertion need the text actor.
                if (!text.has_key_focus())
                    this._entry.grab_key_focus();
                return text.has_key_focus();
            },
            finishActor: () => this._micIcon,
            beforeCaret: () => {
                const chars = [...text.text];
                const cursor = text.cursor_position < 0 ? chars.length : text.cursor_position;
                const bound = text.selection_bound < 0 ? chars.length : text.selection_bound;
                return chars.slice(0, Math.min(cursor, bound)).join('');
            },
            insert: (transcript, language) => {
                text.delete_selection();
                const buffer = text.get_buffer();
                const before = buffer.get_length();
                const position = text.cursor_position < 0 ? before : text.cursor_position;
                // Only the synchronous edit from this insertion carries a detected language.
                field.inserting = language && {text: transcript, language};
                try {
                    text.insert_text(transcript, position);
                } finally {
                    field.inserting = null;
                }
                const end = position + buffer.get_length() - before;
                text.set_selection(end, end);
            },
            suppressKey: keycode => { this._dictationKey = keycode; },
            recording: active => {
                this._micIcon.checked = active;
                this._micIcon.accessible_name = active ? 'Stop dictating' : 'Dictate';
                if (!active && this.isOpen && !field.ownsGrab())
                    this._onGrabRevoked(this._grab);
            },
        };
        if (dictationAvailable()) {
            setDictationField(field);
        } else {
            // Enabling Dictation from a search result can still be loading the feature.
            this._extension.featureReady('rambler').then(() => {
                if (this._dictationField === field)
                    setDictationField(field);
            }).catch(() => {});
        }
    }

    _dictate() {
        if (this._settings.get_boolean('rambler-enabled') && dictationAvailable()) {
            startFieldDictation();
            return;
        }
        const monitor = Main.layoutManager.monitors[this._monitorIndex];
        this.close();
        this._openDictationIntro(monitor).catch(logError);
    }

    async _openDictationIntro(monitor) {
        const {DictationIntro} = await import('./dictationIntro.js');
        if (!this._enabled || this.isOpen || this._dictationIntro || !Main.layoutManager.monitors.includes(monitor))
            return;
        const intro = this._dictationIntro = new DictationIntro(this._extension, this._settings, monitor);
        intro.connectObject('destroy', () => { this._dictationIntro = null; },
            'closed', () => {
                if (intro.done && Main.layoutManager.monitors.includes(monitor))
                    this.open(null, monitor.index);
            }, this);
        if (!intro.open())
            intro.destroy();
    }

    _queryChanged() {
        const query = this._entry.get_text();
        const textChanged = query !== this._queryText;
        const recentVisibilityChanged = Boolean(query) !== Boolean(this._queryText);
        this._queryText = query;
        // A provider coming or going repeats the same query. Keep its translation: a cold model takes seconds to answer.
        const translate = !textChanged && this.isOpen && this._settings.get_boolean('drawer-translate') &&
            this._translate?.card && this._translate.heard === this._heard ? this._translate : null;
        if (translate)
            this._translate = null;
        this._cancelSearch();
        if (textChanged)
            this._dictionaryQueryEnabled = this._settings.get_boolean('drawer-dictionary');
        this._terms = query.trim().split(/\s+/).filter(Boolean);
        if (!this.isOpen || !this._terms.length || !isUserSession(Main.sessionMode)) {
            this._clearWindowSearch();
        } else if (textChanged) {
            // Provider replies and live title changes reuse this query's MRU order.
            const search = this._windowSearch;
            search.windows = new Set(global.display.get_tab_list(Meta.TabList.NORMAL_ALL_MRU, null)
                .filter(window => isSearchWindow(window, Meta.WindowType.NORMAL)));
            search.matches = null;
        }
        if (recentVisibilityChanged && !this._searching && !this._terms.length)
            this._syncRecentRow();
        if (Array.from(query.trim()).length < 2 ||
            !this._settings.get_boolean('drawer-web-suggestions'))
            this._webSuggestions = [];
        this._syncSearchIcon();
        if (!this._terms.length)
            this._previous.clear();
        this._providerResults.clear();
        // Same-text requeries let _renderResults restore the focused result by key.
        if (textChanged && global.stage.key_focus && this._results.contains(global.stage.key_focus))
            this._entry.grab_key_focus();
        if (!this.isOpen) {
            this._syncSearchState();
            return;
        }
        this._resetSearchScroll = true;
        if (this._terms.length) {
            const enabled = this._settings.get_boolean('drawer-translate');
            // "translate …" or a quoted phrase such as "'van' in chinese" (spec 155 B).
            const command = this._terms[0].toLowerCase() === 'translate' || /^["“']/u.test(this._terms[0]);
            if (translate) {
                this._translate = translate;
            } else if (enabled && (this._heard || command)) {
                const search = new DrawerTranslate(this._settings, this._extension.path, this._translationVoice);
                if (search.search(query, this._heard, this._translateCanRunModel, () => this._queueResultsRender())) {
                    this._translate = search;
                    if (search.needsSetup && !this._translateSetupChecked)
                        this._checkTranslateSetup().catch(logError);
                }
            }
            // Keep even incomplete translation commands and "> …" terminal commands out of online suggestions.
            this._skipWebSuggestions = enabled && (command || this._translate !== null) || query.trimStart().startsWith('>');
            if (!this._translate && this._settings.get_boolean('drawer-calculator'))
                this._calculation = calculate(query);
            if (!this._skipWebSuggestions && !this._calculation) {
                this._answers.search(query);
                this._skipWebSuggestions = this._answers.skipWebSuggestions;
            }
            if (this._skipWebSuggestions || this._calculation)
                this._webSuggestions = [];
            this._searchTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, SEARCH_DELAY, () => {
                this._searchTimeoutId = 0;
                this._startSearch();
                return GLib.SOURCE_REMOVE;
            });
        }
        this._flushResults();
    }

    _checkInstalledModelReady(cancellable) {
        return checkInstalledModelReady(this._settings, cancellable);
    }

    async _checkTranslateSetup() {
        this._translateSetupChecked = true;
        const cancellable = this._translateSetupCancellable = new Gio.Cancellable();
        let ready;
        try {
            ready = await this._checkInstalledModelReady(cancellable);
        } finally {
            if (this._translateSetupCancellable === cancellable)
                this._translateSetupCancellable = null;
        }
        if (ready && !cancellable.is_cancelled() && this.isOpen && this._translate?.needsSetup)
            this._queryChanged();
    }

    _syncSearchState() {
        const searching = this._terms.length > 0;
        // A requery while closed or a render deferred by a drag must never
        // reveal the idle sample, even during a swipe to open.
        if (searching && this._warmResultKeys)
            return;
        if (searching && this._folderView)
            this._closeFolder(false, false);
        const animate = !this._skipSearchTransition;
        this._skipSearchTransition = false;
        if (this.isOpen && this._searching === searching)
            return;
        this._searching = searching;
        this._fastScroller.stop();
        if (this.isOpen && this._sheetRect)
            this._sizeSearchBody(this._sheetRect.width, this._sheetRect.height, this._themeContext.scale_factor);
        this._animateSearchState(animate);
    }

    _clearResults() {
        if (this._dragSource) {
            this._resultsPending = true;
            return;
        }
        this._resultsPending = false;
        this._cancelResultReveal();
        if (global.stage.key_focus && this._results.contains(global.stage.key_focus))
            this._entry.grab_key_focus();
        this._pressedResultButtons.clear();
        for (const [key, row] of this._resultRows)
            this._removeResultRow(key, row);
        // Opening resets the entry before the first query claims the hidden sections.
        if (!this._warmResultKeys)
            this._syncResultSections([]);
        this._parkedRows.purge(window => !window.get_workspace());
        this._resultButtons = [];
        this._appResults = [];
        this._searchLayout = [];
        this._searchHeight = 0;
    }

    _removeResultRow(key, row, park = true) {
        this._resultRows.delete(key);
        row.cancelDrag?.();
        if (!park || row._drawerStale || !(row._drawerScope || this._parkedRows.accepts(key)) ||
            key.startsWith('quick-settings:') && !this._tileIndex.some(({item}) => item.quickSetting.actor === row._drawerIdentity)) {
            row.destroy();
            return;
        }
        row._destroyMenu?.();
        row.get_parent().remove_child(row);
        if (row._drawerScope) {
            // Keep the actor, but release private text and the clipboard entry captured by its action.
            row._drawerAction = null;
            this._updateResultText(row, '');
        }
        row.translation_y = 0;
        row.opacity = 255;
        this._parkResultRow(key, row);
    }

    _parkResultRow(key, row) {
        row._drawerParked = true;
        row._iconPlate?.setParked(true);
        this._parkedRows.park(key, row);
    }

    _invalidateResultStyles() {
        this._destroyParkedResults();
        for (const row of this._resultRows.values())
            row._drawerStale = true;
        for (const section of this._resultSections.values())
            section.stale = true;
        this._queueRowWarmup();
    }

    _destroyParkedResults() {
        this._rowBuild = null;
        if (this._warmResultKeys) {
            this._warmResultKeys = null;
            this._syncResultSections([]);
        }
        this._parkedRows.purge();
        for (const {header, group} of this._parkedSections.values()) {
            header?.destroy();
            group.destroy();
        }
        this._parkedSections.clear();
    }

    _stopSearchAnimation() {
        if (this._searchPaintId)
            global.stage.disconnect(this._searchPaintId);
        if (this._searchIdleId)
            GLib.source_remove(this._searchIdleId);
        this._searchPaintId = this._searchIdleId = 0;
        this._searchStarting = false;
        if (!this._searchTimeline)
            return;
        this._searchTimeline.disconnectObject(this);
        this._searchTimeline.stop();
        this._searchTimeline.set_actor(null);
        this._searchTimeline = null;
    }

    _queueSearchLayout() {
        if (this._searchPaintId || this._searchIdleId)
            return;
        this._searchPaintId = global.stage.connect('after-paint', () => {
            global.stage.disconnect(this._searchPaintId);
            this._searchPaintId = 0;
            this._searchIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                this._searchIdleId = 0;
                // A reply may have replaced the sections since the paint.
                if (!this._grid.has_allocation() || !this._results.has_allocation() ||
                    this._searchLayout.some(section => !section.actor.has_allocation() ||
                        section.rows.some(row => !row.actor.has_allocation()))) {
                    this._queueSearchLayout();
                    return GLib.SOURCE_REMOVE;
                }
                let height = 0;
                this._searchLayout.forEach((section, index, sections) => {
                    const next = sections[index + 1];
                    section.height = next ? next.actor.y - section.actor.y : section.actor.height;
                    for (const row of section.rows)
                        row.offset = row.actor.y;
                    if (!section.apps)
                        height += section.height;
                });
                // Keep the grid's travel fixed through provider replies and reversals.
                if (this._searchStarting && (this._searchProgress === 0 || this._searchProgress === 1))
                    this._searchHeight = height;
                this._applySearchProgress(this._searchProgress);
                if (this._searchStarting) {
                    this._searchStarting = false;
                    this._results.opacity = 255;
                    this._searchTimeline.start();
                }
                return GLib.SOURCE_REMOVE;
            });
        });
        kickFrame();
    }

    _applySearchProgress(progress) {
        this._searchProgress = progress;
        const clampProgress = (value, start, end) => Math.clamp((value - start) / (end - start), 0, 1);
        const gridAlpha = clampProgress(progress, 0.45, 1);
        const rowAlpha = 1 - clampProgress(progress, 0, 0.4);
        let removed = 0;
        // Unlike the launcher, our result icons do not line up with the grid.
        // Crossfade both icon sets; fade each pill as a whole without squashing it.
        for (const section of this._searchLayout) {
            section.actor.translation_y = -removed;
            section.actor.opacity = Math.round(255 * (section.apps ? 1 - gridAlpha : rowAlpha));
            if (section.apps)
                continue;
            for (const row of section.rows)
                row.actor.translation_y = -row.offset * progress;
            removed += section.height * progress;
        }
        this._recentSection.opacity = this._grid.opacity = Math.round(255 * gridAlpha);
        this._recentSection.translation_y = this._grid.translation_y = this._searchHeight * (1 - progress);
        this._fastScroller.opacity = this._folderView ? this._browse.opacity : this._grid.opacity;
    }

    _animateSearchState(changed) {
        const searching = this._terms.length > 0;
        const finish = () => {
            this._grid.visible = !searching;
            if (searching && global.stage.key_focus === this._gridFocus)
                this._entry.grab_key_focus();
            this._results.visible = searching;
            this._results.opacity = 255;
            this._syncRecentRow();
            if (!searching)
                this._clearResults();
            this._fastScroller.queueSync();
        };
        const settings = St.Settings.get();
        if (!this.isOpen || !settings.enable_animations || settings.reduced_motion === St.ReducedMotion.REDUCE) {
            this._stopSearchAnimation();
            this._applySearchProgress(searching ? 0 : 1);
            finish();
            return;
        }
        if (!changed) {
            this._applySearchProgress(this._searchTimeline ? this._searchProgress : searching ? 0 : 1);
            if (!this._searchTimeline)
                finish();
            return;
        }
        this._stopSearchAnimation();
        const from = this._searchProgress;
        const target = searching ? 0 : 1;
        if (from === target) {
            this._applySearchProgress(target);
            finish();
            return;
        }
        if (!this._results.visible)
            this._results.opacity = 0;
        if (!searching && !this._queryText)
            this._syncRecentRow();
        this._grid.show();
        this._results.show();
        const duration = adjustAnimationTime(motionTime(300));
        const timeline = new Clutter.Timeline({actor: this._scroll, duration});
        timeline.connectObject('new-frame', () => {
            const t = standard(timeline.get_elapsed_time() / duration);
            this._applySearchProgress(from + (target - from) * t);
        }, 'completed', () => {
            this._stopSearchAnimation();
            this._applySearchProgress(target);
            finish();
        }, this);
        this._searchTimeline = timeline;
        this._searchStarting = true;
        this._fastScroller.reactive = false;
        this._applySearchProgress(from);
        this._fastScroller.queueSync();
        this._queueSearchLayout();
    }

    _startSearch() {
        const generation = this._generation;
        const terms = [...this._terms];
        const query = terms.join(' ');
        const cancellable = this._cancellable ??= new Gio.Cancellable();
        if (!this._skipWebSuggestions && !this._calculation)
            this._startWebSuggestions();
        const searches = this._providers.map(async provider => {
            try {
                const previous = this._previous.get(provider.id);
                const subsearch = previous && query.startsWith(previous.terms.join(' '));
                const ids = subsearch
                    ? await provider.getSubsearchResultSet(previous.ids, terms, cancellable)
                    : await provider.getInitialResultSet(terms, cancellable);
                if (!this._enabled || generation !== this._generation)
                    return;
                this._previous.set(provider.id, {ids, terms});
                const uniqueIds = [...new Set(ids)];
                let metas = await provider.getResultMetas(
                    provider.id === FILES_ID ? uniqueIds.slice(0, 3) : uniqueIds, cancellable);
                if (!this._enabled || generation !== this._generation)
                    return;
                metas = [...new Map(metas.map(meta => [meta.id, meta])).values()];
                let index;
                if (provider.id === SETTINGS_ID) {
                    index = this._indexSettingsMetas(metas);
                    metas = matchIndex(index, query, 3, (a, b) => compareNames(a.name, b.name, a.id, b.id));
                    index = index.filter(({item}) => metas.includes(item));
                } else {
                    metas = metas.slice(0, 3);
                }
                this._providerResults.set(provider.id, {provider, metas, index});
                this._queueResultsRender();
            } catch (error) {
                if (!cancellable.is_cancelled())
                    console.warn(`Andromeda app drawer: ${provider.id}: ${error.message}`);
            }
        });
        const settingsSearch = searches[this._providers.findIndex(provider => provider.id === SETTINGS_ID)];
        const dictionaryQuery = this._answers.dictionaryQuery;
        const text = this._queryText;
        const hasMatches = () => this._matchApps().length || this._matchSettings().length;
        if (this._dictionaryQueryEnabled || dictionaryQuery) {
            this._dictionarySearch = this._dictionary.search(dictionaryQuery ?? text, settingsSearch, hasMatches,
                () => {
                    if (generation === this._generation)
                        this._queueResultsRender();
                });
            searches.push(this._dictionarySearch);
        }
        if (dictionaryQuery)
            this._answers.allowWikipedia(this._dictionarySearch, () => this._dictionary.resultFor(dictionaryQuery, false));
        if (this._answers.hasBareTopic) {
            const command = this._scopes.find(({key}) => key === 'command').source;
            this._answers.allowWikipedia(Promise.all([settingsSearch, this._dictionarySearch]), () =>
                this._dictionaryQueryEnabled && this._dictionary.resultFor(text, false) ||
                hasMatches() || command.match(text.trim()).length);
        }
        this._searchPromise = Promise.allSettled(searches);
    }

    _shouldShowApp(info) {
        return info?.should_show() && this._parentalControls.shouldShowApp(info);
    }

    _visibleApps(installed = this._appSystem.get_installed()) {
        return installed
            .filter(info => this._shouldShowApp(info))
            .map(info => this._appSystem.lookup_app(info.get_id())).filter(Boolean);
    }

    _refreshAppData(installed) {
        this._apps = this._visibleApps(installed).sort(compareApps);
        this._appsById = new Map(this._apps.map(app => [app.get_id(), app]));
        this._indexApps();
    }

    _indexApps() {
        // _apps is filtered for NoDisplay and parental controls. AppSystem
        // search would also match descriptions and executables.
        const apps = [...new Map(this._apps.map(app => [app.get_id(), app])).values()];
        this._appIndex = apps.map(app => {
            const info = app.get_app_info();
            return indexItem(app, app.get_name(), [...(info.get_keywords() ?? []), info.get_generic_name() ?? '']);
        });
    }

    _matchApps(query = this._terms.join(' ')) {
        // _apps is already sorted in the order used to break search ties.
        return matchIndex(this._appIndex, query, 5);
    }

    _matchWindows() {
        const search = this._windowSearch;
        if (search.matches !== null)
            return search.matches;
        if (!this._settings.get_boolean('drawer-search-windows')) {
            search.matches = [];
            this._watchSearchWindows(new Set());
            return search.matches;
        }
        const showDesk = global.workspace_manager.n_workspaces > 1;
        const tracker = Shell.WindowTracker.get_default();
        const names = this._windowSearchNames.get_strv('workspace-names');
        const candidates = [];
        for (const window of search.windows) {
            const workspace = window.get_workspace();
            if (!workspace) {
                search.windows.delete(window);
                continue;
            }
            if (!isSearchWindow(window, Meta.WindowType.NORMAL))
                continue;
            const app = tracker.get_window_app(window);
            candidates.push({window, app, sequence: window.get_stable_sequence(),
                title: window.get_title() || '', appName: app ? app.get_name() : '',
                desk: windowDeskLabel(names, workspace.index(), window.is_on_all_workspaces()), showDesk});
        }
        search.matches = matchWindows(candidates, this._terms.join(' '));
        this._watchSearchWindows(search.matches.length ? search.windows : new Set());
        return search.matches;
    }

    _watchSearchWindows(windows) {
        const search = this._windowSearch;
        const wasWatching = search.watched.size > 0;
        const changed = () => {
            search.matches = null;
            this._queueResultsRender();
        };
        for (const window of search.watched) {
            if (!windows.has(window)) {
                window.disconnectObject(search);
                search.watched.delete(window);
            }
        }
        for (const window of windows) {
            if (search.watched.has(window))
                continue;
            window.connectObject('notify::title', changed, 'workspace-changed', changed,
                'notify::on-all-workspaces', changed, 'notify::skip-taskbar', changed, 'notify::window-type', changed,
                'unmanaged', () => {
                    search.windows.delete(window);
                    changed();
                }, search);
            search.watched.add(window);
        }
        const watching = windows.size > 0;
        if (watching && !wasWatching) {
            global.workspace_manager.connectObject('notify::n-workspaces', changed,
                'workspaces-reordered', changed, search);
            this._windowSearchNames.connectObject('changed::workspace-names', changed, search);
        } else if (!watching && wasWatching) {
            global.workspace_manager.disconnectObject(search);
            this._windowSearchNames.disconnectObject(search);
        }
    }

    _clearWindowSearch() {
        const search = this._windowSearch;
        this._watchSearchWindows(new Set());
        search.windows.clear();
        search.matches = [];
    }

    _keywordsForPanel(id) {
        if (!this._panelKeywords.has(id)) {
            // Keep the provider's ID for activation, even when it's only a panel name.
            const panelId = `gnome-${id}-panel.desktop`;
            const info = GioUnix.DesktopAppInfo.new(id) ?? GioUnix.DesktopAppInfo.new(panelId);
            this._panelKeywords.set(id, (info?.get_keywords() ?? []).map(indexText));
        }
        return this._panelKeywords.get(id);
    }

    _indexSettingsMetas(metas) {
        return metas.map(meta => ({item: meta, name: indexText(meta.name), keywords: this._keywordsForPanel(meta.id)}));
    }

    _ensureSearchData() {
        if (!this._appIndex)
            this._refreshAppData();
        if (!this._settingsIndex)
            this._buildSettingsIndex(false);
        if (!this._tileWatch) {
            this._tileWatch = watchTiles(() => {
                if (this._indexTiles() && this._terms.length)
                    this._queueResultsRender();
            });
            this._indexTiles();
        }
    }

    async _prewarmSearch() {
        const cancellable = this._searchDataCancellable;
        try {
            this._ensureSearchData();
            this._refreshBrowser();
            const available = await hasNautilusPythonAsync(cancellable);
            if (!cancellable.is_cancelled() && available) {
                this._buildSettingsIndex(true);
                this._queueRowWarmup();
                this._queueResultsRender();
            }
        } catch (error) {
            if (!cancellable.is_cancelled())
                console.warn(`Andromeda app drawer: search prewarm: ${error.message}`);
        }
    }

    _buildSettingsIndex(hasNautilusPython) {
        this._settingsIndex = settingsSearchItems(hasNautilusPython);
    }

    async _refreshBrowser() {
        const cancellable = this._searchDataCancellable;
        const request = Gio.AppInfo.get_default_for_uri_scheme_async('https', cancellable);
        this._browserRequest = request;
        const browser = await request.catch(() => null);
        if (this._browserRequest !== request || cancellable.is_cancelled())
            return;
        this._browser = browser;
        this._queueRowWarmup();
        this._queueResultsRender();
    }

    _matchSettings(query = this._terms.join(' '), metas = this._providerResults.get(SETTINGS_ID)?.index ?? []) {
        const native = metas.filter(({item: meta}) => !this._tileIndex.some(({item: {quickSetting: tile}}) => tile.panel &&
            [tile.panel, `gnome-${tile.panel}-panel.desktop`].includes(meta.id) &&
            meta.name.toLowerCase() === tile.title.toLowerCase()));
        const rank = meta => meta.quickSetting ? 0 : meta.andromeda ? 1 : 2;
        const settings = this._settingsIndex.filter(({item: {andromeda}}) =>
            !andromeda.available || andromeda.available(this._settings));
        return matchIndex([...this._tileIndex, ...settings, ...native], query, 3,
            (a, b) => rank(a) - rank(b) ||
            compareNames(a.name, b.name, a.id, b.id));
    }

    _systemTiles() {
        const editor = this._extension._features?.get('quick-settings')?._edit;
        return (this._tileWatch?.source.rows() ?? []).flatMap(tile => {
            const entry = SYSTEM_TOGGLES.find(candidate => candidate.id === tile.id);
            return entry && (editor?.isNativelyVisible(tile.actor) ?? tile.actor.visible)
                ? [{id: tile.id, name: tile.title, quickSetting: {...tile, ...entry}}] : [];
        });
    }

    _indexTiles() {
        const tiles = this._systemTiles();
        const sameTitles = tiles.length === this._tileIndex.length && tiles.every(({quickSetting: tile}, index) => {
            const previous = this._tileIndex[index].item.quickSetting;
            return tile.actor === previous.actor && tile.title === previous.title;
        });
        if (sameTitles && tiles.every(({quickSetting: tile}, i) => tile.subtitle === this._tileIndex[i].item.quickSetting.subtitle))
            return false;
        for (const {item} of this._tileIndex) {
            const tile = item.quickSetting;
            if (!tiles.some(meta => meta.quickSetting.actor === tile.actor))
                this._parkedRows.take(`quick-settings:${tile.id}`)?.destroy();
        }
        this._tileIndex = tiles.map(meta => indexItem(meta, meta.name, [meta.id, ...meta.quickSetting.keywords]));
        // A changing subtitle affects the next render but never the match.
        if (!sameTitles)
            this._queueRowWarmup();
        return true;
    }

    _queueResultsRender() {
        if (!this._enabled || !this.isOpen || this._resultsRenderId)
            return;
        if (!this._terms.length && !this._searching && !this._resetSearchScroll)
            return;
        // Let the input event or popup unmap finish before reparenting the result rows.
        this._resultsRenderId = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._resultsRenderId = 0;
            this._flushResults();
            return GLib.SOURCE_REMOVE;
        });
        this._entry.queue_redraw();
    }

    _cancelResultsRender() {
        if (this._resultsRenderId)
            global.compositor.get_laters().remove(this._resultsRenderId);
        this._resultsRenderId = 0;
    }

    _cancelResultReveal() {
        if (this._resultRevealPaintId)
            global.stage.disconnect(this._resultRevealPaintId);
        if (this._resultRevealIdleId)
            GLib.source_remove(this._resultRevealIdleId);
        this._resultRevealPaintId = this._resultRevealIdleId = 0;
        this._resultRevealButton = null;
    }

    _flushResults() {
        this._cancelResultsRender();
        this._resultsPending = false;
        if (!this._enabled || !this.isOpen)
            return;
        this._renderResults();
        this._syncSearchState();
        if (this._resetSearchScroll) {
            this._resetSearchScroll = false;
            this._wheelScroll.stop();
            this._scroll.vadjustment.value = 0;
        }
    }

    _queueResultReveal(button) {
        // A render may change the allocation again before the reveal idle runs.
        this._cancelResultReveal();
        this._resultRevealButton = button;
        this._resultRevealPaintId = global.stage.connect('after-paint', () => {
            global.stage.disconnect(this._resultRevealPaintId);
            this._resultRevealPaintId = 0;
            this._resultRevealIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                this._resultRevealIdleId = 0;
                this._resultRevealButton = null;
                if (global.stage.key_focus === button)
                    this._scrollToButton(button);
                return GLib.SOURCE_REMOVE;
            });
        });
        kickFrame();
    }

    _openQuickSetting(panel) {
        const info = panel ? GioUnix.DesktopAppInfo.new(`gnome-${panel}-panel.desktop`) : null;
        if (info)
            info.launch([], global.create_app_launch_context(0, -1));
        else
            openQuickSettings(this, this._extension);
    }

    _quickSettingRow(tile) {
        const icon = new St.Icon();
        const row = this._resultRow(tile.title, this._resultIcon(icon, null, 'emblem-system-symbolic', true),
            this._quickSettingSubtitle(tile), () => this._openQuickSetting(tile.panel));
        const sync = this._addSettingSwitch(row, tile.title, () => tile.actor.checked,
            () => tile.actor.reactive, () => activateTile(tile.actor));
        const syncIcon = () => {
            if (row._drawerParked)
                return;
            icon.gicon = tile.actor.gicon ?? null;
            if (!icon.gicon)
                icon.icon_name = tile.actor.iconName || tile.actor.icon_name || 'emblem-system-symbolic';
        };
        tile.actor.connectObject('notify::checked', sync, 'notify::reactive', sync,
            'notify::icon-name', syncIcon, 'notify::gicon', syncIcon, row);
        syncIcon();
        row._drawerSync = () => {
            sync();
            syncIcon();
        };
        return row;
    }

    _quickSettingSubtitle(tile) {
        return tile.subtitle ? `Quick Settings · ${tile.subtitle}` : 'Quick Settings';
    }

    _openSetting(entry) {
        this._settings.reset('prefs-initial-search');
        this._settings.set_string('prefs-initial-page', `${entry.page}/${entry.id}`);
        this._extension.openPreferences();
    }

    _settingsForSchema(schema) {
        if (!schema)
            return this._settings;
        if (!this._foreignSettings.has(schema))
            this._foreignSettings.set(schema, new Gio.Settings({schema_id: schema}));
        return this._foreignSettings.get(schema);
    }

    _settingRow(entry) {
        const row = this._resultRow(entry.title, this._resultIcon(new St.Icon({icon_size: 40,
            gicon: settingsIcon()})),
        `Andromeda · ${entry.pageTitle}`, () => this._openSetting(entry));
        if (entry.aboutSection || !entry.key || !entry.choices && !['switch', 'expander'].includes(entry.kind))
            return row;
        const settings = this._settingsForSchema(entry.schema);
        const shell = entry.id === 'dark-theme-schedule' ? this._settingsForSchema('org.gnome.shell') : null;
        const sensitive = () => requirementsMet(entry, this._settings) &&
            (entry.key !== 'magic-pointer-enabled' || this._extension._compatibility?.magicAvailable !== false) &&
            !shell?.get_strv('enabled-extensions').includes('nightthemeswitcher@romainvigier.fr');
        const state = () => entry.values
            ? settings.get_string(entry.key) === entry.values[1] : settings.get_boolean(entry.key);
        const sync = entry.choices ? this._addSettingChoice(row, entry, settings, sensitive)
            : this._addSettingSwitch(row, entry.title, state, sensitive, () => {
                if (entry.values)
                    settings.set_string(entry.key, entry.values[Number(!state())]);
                else
                    settings.set_boolean(entry.key, !state());
            });
        row._drawerSync = sync;
        settings.connectObject(`changed::${entry.key}`, sync, row);
        for (const [key] of parseRequirements(entry))
            this._settings.connectObject(`changed::${key}`, sync, row);
        shell?.connectObject('changed::enabled-extensions', sync, row);
        return row;
    }

    _addSettingChoice(row, entry, settings, sensitive) {
        // Keep the pill at its label's natural width; the result text yields the space.
        const valueLabel = new St.Label({text: '', y_align: Clutter.ActorAlign.CENTER});
        valueLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        const content = new St.BoxLayout({style_class: 'andromeda-drawer-setting-choice-content'});
        content.add_child(valueLabel);
        content.add_child(new St.Icon({icon_name: 'pan-down-symbolic', icon_size: 16,
            y_align: Clutter.ActorAlign.CENTER}));
        stableTree(content);
        const button = new St.Button({style_class: 'andromeda-drawer-setting-choice',
            reactive: true, can_focus: false, track_hover: true,
            accessible_name: entry.title, accessible_role: Atk.Role.COMBO_BOX,
            y_align: Clutter.ActorAlign.CENTER, child: content});
        button.add_accessible_state(Atk.StateType.HORIZONTAL);
        const items = new Map();
        const sync = () => {
            if (row._drawerParked)
                return;
            const value = settings.get_string(entry.key);
            valueLabel.text = entry.choices.find(([choice]) => choice === value)?.[1] ?? value;
            button.accessible_description = valueLabel.text;
            button.reactive = sensitive();
            button.opacity = button.reactive ? 255 : 128;
            for (const [choice, item] of items)
                item.setOrnament(choice === value ? PopupMenu.Ornament.CHECK : PopupMenu.Ornament.NONE);
            if (!button.reactive && row._menu?.isOpen)
                row._menu.close();
        };
        row._destroyMenu = () => {
            const menu = row._menu;
            if (!menu)
                return;
            items.clear();
            row._menuShowing = false;
            row._menu = null;
            menu.disconnectObject(row);
            menu.close({animate: false});
            this._menuManager.removeMenu(menu);
            if (this._menuButton === row)
                this._menuButton = null;
            destroyMenuAfterPaint(menu, this);
        };
        row.connectObject('destroy', row._destroyMenu, row);
        row._drawerChoice = (keyboard = false) => {
            if (!this._enabled || !this.isOpen || !sensitive())
                return;
            this._closeMenu();
            if (!row._menu) {
                const menu = new PopupMenu.PopupMenu(button, 0.5, St.Side.TOP);
                row._menu = menu;
                for (const name of ['andromeda-desktop-menu', 'andromeda-taskbar-menu',
                    'andromeda-drawer-menu', 'andromeda-drawer-choice-menu'])
                    menu.actor.add_style_class_name(name);
                addGroupedMenuShadow(menu);
                Main.uiGroup.add_child(menu.actor);
                menu.actor.hide();
                this._menuManager.addMenu(menu);
                for (const [value, title] of entry.choices) {
                    const item = new PopupMenu.PopupMenuItem(title);
                    item.connectObject('activate', () => {
                        if (sensitive())
                            settings.set_string(entry.key, value);
                        menu.close();
                    }, row);
                    menu.addMenuItem(item);
                    items.set(value, item);
                }
                menu.actor.connectObject('captured-event', (_actor, event) => {
                    if (event.type() === Clutter.EventType.KEY_PRESS && event.get_key_symbol() === Clutter.KEY_space &&
                        event.get_flags() & Clutter.EventFlags.FLAG_REPEATED)
                        return Clutter.EVENT_STOP;
                    return Clutter.EVENT_PROPAGATE;
                }, row);
                menu.connectObject('open-state-changed', (_menu, open) => {
                    if (open) {
                        row._menuShowing = true;
                        this._menuButton = row;
                    } else if (this._menuButton === row) {
                        this._menuButton = null;
                    }
                }, 'menu-closed', () => {
                    row._menuShowing = false;
                    if (this._enabled && this.isOpen)
                        row.grab_key_focus();
                    if (this._resultsPending)
                        this._queueResultsRender();
                }, row);
            }
            sync();
            const menu = row._menu;
            menu.actor[wantsLightClass()
                ? 'add_style_class_name' : 'remove_style_class_name']('andromeda-taskbar-light');
            Main.uiGroup.set_child_above_sibling(menu.actor, this._actor);
            this._menuButton = row;
            menu.open();
            if (keyboard)
                (items.get(settings.get_string(entry.key)) ?? items.values().next().value)?.grab_key_focus();
        };
        this._wireButton(button, () => row._drawerChoice(), false);
        row.child.add_child(button);
        row._drawerChoiceButton = button;
        row._drawerChoiceLabel = valueLabel;
        sync();
        return sync;
    }

    _addSettingSwitch(row, title, state, sensitive, activate) {
        const toggle = new PopupMenu.Switch(false);
        // The button owns input; the stock pan gesture would only change the visual state.
        toggle.reactive = toggle.can_focus = false;
        stableTree(toggle);
        const button = new St.Button({style_class: 'andromeda-drawer-setting-switch',
            reactive: true, can_focus: false, track_hover: true,
            accessible_name: title, accessible_role: Atk.Role.TOGGLE_BUTTON,
            y_align: Clutter.ActorAlign.CENTER, child: toggle});
        button.add_accessible_state(Atk.StateType.HORIZONTAL);
        row.accessible_role = Atk.Role.TOGGLE_BUTTON;
        const sync = () => {
            if (row._drawerParked)
                return;
            const on = state();
            toggle.state = on;
            button.reactive = sensitive();
            button.opacity = button.reactive ? 255 : 128;
            for (const actor of [row, button]) {
                if (on)
                    actor.add_accessible_state(Atk.StateType.CHECKED);
                else
                    actor.remove_accessible_state(Atk.StateType.CHECKED);
            }
        };
        row._drawerToggle = () => {
            if (!sensitive())
                return;
            activate();
        };
        this._wireButton(button, row._drawerToggle, false);
        row.child.add_child(button);
        row._drawerSwitch = toggle;
        row._drawerSwitchButton = button;
        sync();
        return sync;
    }

    _appResult(app, reuse) {
        return reuse(`applications:${app.get_id()}`, appIcon(app)?.to_string(),
            () => this._createAppButton(app, this._themeContext.scale_factor));
    }

    _localSettingResult({quickSetting: tile, andromeda: entry}, reuse) {
        if (tile)
            return reuse(`quick-settings:${tile.id}`, '', () => this._quickSettingRow(tile), tile.actor);
        return reuse(`andromeda-settings:${entry.id}`, JSON.stringify([entry.title, entry.pageTitle]),
            () => this._settingRow(entry), entry);
    }

    _scopeResult({key, title, subtitle, icon, trailing, activate}, reuse) {
        const symbolic = typeof icon === 'string';
        const signature = JSON.stringify([symbolic ? icon : icon?.to_string(), trailing]);
        const row = reuse(key, signature, () => {
            let image = null;
            if (symbolic && icon.startsWith('andromeda-'))
                image = new St.Icon({gicon: Gio.icon_new_for_string(`${this._extension.path}/icons/${icon}.svg`)});
            else if (symbolic)
                image = new St.Icon({icon_name: icon});
            else if (icon)
                image = new St.Icon({gicon: icon, icon_size: 40});
            const end = this._scopeTrailing(trailing);
            const button = this._resultRow(title, this._resultIcon(image, null, 'text-x-generic-symbolic', symbolic),
                subtitle, activate, {trailing: end, scope: true});
            if (trailing?.kind === 'button')
                button._drawerButtons = [button, end];
            return button;
        });
        row._drawerAction = activate;
        const name = trailing?.kind === 'check' ? trailing.accessibleName
            : trailing?.kind === 'keycaps' ? `${title}, ${trailing.keys.join(' + ')}` : undefined;
        this._updateResultText(row, title, subtitle, name);
        return row;
    }

    _scopeTrailing(trailing) {
        if (!trailing)
            return null;
        const center = Clutter.ActorAlign.CENTER;
        if (trailing.kind === 'keycaps') {
            const caps = new St.BoxLayout({style_class: 'andromeda-drawer-keycaps', y_align: center});
            for (const text of trailing.keys)
                caps.add_child(new St.Label({style_class: 'andromeda-drawer-keycap', text, y_align: center}));
            return stableTree(caps);
        }
        const icon = new St.Icon({icon_name: trailing.icon, icon_size: 20, y_align: center});
        if (trailing.kind === 'check')
            return icon;
        const button = new St.Button({style_class: 'andromeda-drawer-fill-in', child: icon, y_align: center,
            reactive: true, can_focus: true, track_hover: true, accessible_name: trailing.accessibleName});
        this._wireButton(button, trailing.activate);
        return button;
    }

    _renderResults() {
        if (this._dragSource) {
            this._resultsPending = true;
            return;
        }
        if (!this._terms.length)
            return;
        // Keep a popup source or pressed button mapped through its activation.
        if (this._pressedResultButtons.size || this._resultButtons.some(button => button._menuShowing)) {
            this._resultsPending = true;
            return;
        }
        this._ensureSearchData();
        // Cards can change their controls before this render lists the new buttons.
        const focused = [...this._resultButtons, ...this._resultRows.get('translate')?._drawerButtons ?? [],
            ...this._resultRows.get('dictionary')?._drawerButtons ?? []]
            .find(button => button === global.stage.key_focus);
        let wasVisible = false;
        if (focused) {
            const {top, bottom} = this._buttonScrollBounds(focused);
            const {value, page_size: pageSize} = this._scroll.vadjustment;
            wasVisible = top < bottom && top >= value && bottom <= value + pageSize;
        }
        const focusKey = [...this._resultRows].find(([, row]) => row === focused || focused && row.contains(focused))?.[0];
        const focusIndex = this._resultRows.get(focusKey)?._drawerButtons?.indexOf(focused);
        const focusAction = focused?._drawerActionName;
        this._resultButtons = [];
        const used = new Set();
        const removeRow = (key, row, park = true) => {
            if (key === focusKey)
                this._entry.grab_key_focus();
            this._removeResultRow(key, row, park);
        };
        const reuse = (key, signature, create, identity = null) => {
            used.add(key);
            let row = this._resultRows.get(key) ?? this._parkedRows.take(key);
            if (row && (row._drawerSignature !== signature || row._drawerIdentity !== identity)) {
                removeRow(key, row, false);
                row = null;
            }
            if (!row)
                row = this._buildResultRow(signature, create, identity);
            else if (row._drawerParked) {
                row._drawerParked = false;
                row._iconPlate?.setParked(false);
                row._drawerSync?.();
            }
            this._resultRows.set(key, row);
            return row;
        };
        const sections = [];
        const section = (key, title, rows, icons = false, header = null) => {
            sections.push(this._section(key, title, rows, icons, header));
        };
        const query = this._entry.get_text();
        const trimmed = query.trim();
        const scopesAfter = sectionKey => {
            for (const {after, key, title, source} of this._scopes) {
                if (after !== sectionKey || key === 'command' && this._answers.isQuestion)
                    continue;
                const matches = source.match(trimmed);
                if (matches.length)
                    section(key, title, matches.map(match => this._scopeResult(match, reuse)));
            }
        };
        this._renderedQuery = query;
        this._renderedTerms = this._terms;
        this._appResults = this._matchApps();
        const settingsMatches = this._matchSettings();
        const translate = this._translate;
        let wikipediaPrompt = false;
        if (translate) {
            const wire = (button, action, close) => this._wireButton(button, action, close);
            if (translate.card) {
                const card = reuse('translate', translate.answer, () =>
                    new DrawerTranslateCard(translate, wire, () => this._translate === translate,
                        focus => {
                            // A new button has no allocation yet; the render reveals it.
                            if (focus)
                                this._resultRevealButton = focus;
                            this._queueResultsRender();
                        }), translate);
                sections.push({row: card});
                this._resultButtons.push(...card._drawerButtons);
                if (translate.answer && translate.copyWhenReady) {
                    translate.copyWhenReady = false;
                    card._drawerActivate();
                }
            } else {
                const rows = [reuse('translate', 'web', () => translate.row(wire), translate)];
                if (translate.needsSetup) {
                    rows.push(reuse('translate-setup', '', () => translate.setupRow(wire,
                        () => this._openSetting({page: 'glint', id: 'glint-local-status'})), translate));
                }
                section('translate', 'Translate', rows);
            }
        } else {
            const wire = (button, action, close = false) => this._wireButton(button, action, close);
            const current = () => this._enabled && this.isOpen &&
                this._renderedGeneration === this._generation && this._renderedQuery === query;
            const definition = !this._calculation && this._dictionaryQueryEnabled && this._dictionary.resultFor(
                this._answers.dictionaryQuery ?? query, this._appResults.length || settingsMatches.length);
            const canCopy = () => current() && this._dictionaryQueryEnabled;
            const card = this._calculation ? reuse('calculator', query, () =>
                new DrawerCalculatorCard(this._calculation, wire, () => current() && !!this._calculation))
                : this._answers.card(reuse, wire, definition, canCopy, action => this._activateResult(action, true),
                    (row, render, focus) => this._answerCarouselChanged(row, render, focus));
            if (card) {
                if (card instanceof DrawerAnswerCarousel)
                    card.enableTouch(this._scroll.get_action('StScrollView pan'), () =>
                        this._enabled && this.isOpen && !this.isAnimating && !this._menuButton &&
                        !this._gesture && !this._handleDrag && this._grab && !this._grab.is_revoked() &&
                        this._answerCarousel() === card);
                sections.push({row: card});
                this._resultButtons.push(...card._drawerButtons);
                wikipediaPrompt = card === this._resultRows.get('wikipedia-prompt');
            }
        }
        const windows = this._matchWindows().map(({window, app, sequence, title, appName, desk, showDesk}) => {
            const name = title || appName || 'Untitled window';
            const subtitle = appName || 'Unknown app';
            const row = reuse(`windows:${sequence}`, '',
                () => this._windowResultRow(window, app, name, subtitle, showDesk), window);
            if (row._drawerWindowApp !== app) {
                const icon = row.child.first_child;
                const replacement = this._resultIcon(null, app);
                replacement.y_align = Clutter.ActorAlign.CENTER;
                row.child.replace_child(icon, replacement);
                row._iconPlate = app ? replacement : null;
                icon.destroy();
                row._drawerWindowApp = app;
            }
            if (row._drawerDeskPill.text !== desk)
                row._drawerDeskPill.text = desk;
            if (row._drawerDeskPill.visible !== showDesk)
                row._drawerDeskPill.visible = showDesk;
            this._updateResultText(row, name, subtitle, `${name}, ${subtitle}, ${desk}`);
            return row;
        });
        if (windows.length)
            section('windows', 'Windows', windows);
        const apps = this._appResults.map(app => {
            const row = this._appResult(app, reuse);
            this._syncAppButton(row, app);
            return row;
        });
        if (apps.length)
            section('applications', 'Apps', apps, true);
        scopesAfter('applications');
        const providers = [...this._providers].sort((a, b) => {
            const rank = id => id === SETTINGS_ID ? 0 : id === FILES_ID ? 1 : 2;
            return rank(a.id) - rank(b.id);
        });
        const settingsProvider = providers.find(provider => provider.id === SETTINGS_ID) ?? {id: SETTINGS_ID};
        const renderProvider = provider => {
            const result = provider.id === SETTINGS_ID ? {metas: settingsMatches}
                : this._providerResults.get(provider.id);
            if (!result?.metas.length)
                return;
            const title = provider.appInfo?.get_name() ??
                (provider.id === SETTINGS_ID ? 'Settings' : provider.id === FILES_ID ? 'Files' : provider.id);
            const rows = result.metas.map(meta => {
                if (meta.quickSetting) {
                    const tile = meta.quickSetting;
                    const row = this._localSettingResult(meta, reuse);
                    this._updateResultText(row, tile.title, this._quickSettingSubtitle(tile));
                    if (row._drawerSwitchButton.accessible_name !== tile.title)
                        row._drawerSwitchButton.accessible_name = tile.title;
                    return row;
                }
                if (meta.andromeda)
                    return this._localSettingResult(meta, reuse);
                const subtitle = meta.description || (provider.id === SETTINGS_ID ? 'Settings' : '');
                const app = provider.id === SETTINGS_ID ? null : this._appSystem.lookup_app(meta.id);
                const name = app?.get_name() ?? meta.name;
                const key = `${provider.id}:${meta.id}`;
                const previous = this._resultRows.get(key);
                if (previous?._drawerMeta === meta && previous._drawerMetaApp === app &&
                    previous._drawerTitleLabel.text === name) {
                    previous._drawerProvider = provider;
                    used.add(key);
                    return previous;
                }
                const icon = app ? null : meta.createIcon?.(40);
                const iconKey = app ? app.get_id()
                    : icon instanceof St.Icon ? icon.gicon?.to_string() ?? icon.icon_name : null;
                const signature = JSON.stringify([name, subtitle, iconKey]);
                let usedIcon = false;
                // An unidentified thumbnail can only reuse the row for this reply.
                const row = reuse(key, signature, () => {
                    usedIcon = true;
                    return this._resultRow(name, this._resultIcon(icon, app,
                        provider.id === FILES_ID ? 'text-x-generic-symbolic' : 'emblem-system-symbolic',
                        provider.id === SETTINGS_ID),
                    subtitle, () => row._drawerProvider.activateResult(
                        row._drawerMeta.id, this._renderedTerms, global.get_current_time()));
                }, iconKey ? null : meta);
                row._drawerMeta = meta;
                row._drawerMetaApp = app;
                row._drawerProvider = provider;
                if (!usedIcon)
                    icon?.destroy();
                return row;
            });
            section(provider.id, title, rows);
        };
        renderProvider(settingsProvider);
        scopesAfter('settings');
        const {webHeader, webRow, prompt, actions} = this._fixedResults(reuse, wikipediaPrompt);
        this._updateResultText(webRow, query);
        const webRows = [webRow];
        if (this._settings.get_boolean('drawer-web-suggestions')) {
            const seen = new Set([trimmed.toLowerCase()]);
            for (const suggestion of this._webSuggestions) {
                const key = suggestion.toLowerCase();
                if (seen.has(key))
                    continue;
                seen.add(key);
                webRows.push(reuse(`web-suggestion:${suggestion}`, suggestion, () =>
                    this._resultRow(suggestion,
                        this._resultIcon(new St.Icon({icon_name: 'system-search-symbolic'})), '',
                        () => this._searchWeb(suggestion), {fillIn: true})));
            }
            if (webRows.length > 1)
                markUsed(this._settings, 'web-suggestions');
        } else if (prompt) {
            webRows.push(prompt);
        }
        section('web', 'Web Search', webRows, false, webHeader);
        scopesAfter('web');
        for (const provider of providers.filter(candidate => candidate.id !== SETTINGS_ID))
            renderProvider(provider);
        section('launchers', 'Search in Apps', actions);
        for (const [key, row] of this._resultRows) {
            if (!used.has(key))
                removeRow(key, row);
        }
        this._syncResultSections(sections, used);
        const focusRow = this._resultRows.get(focusKey);
        const liveFocus = global.stage.key_focus;
        const focusButton = (focusRow?._drawerButtons?.includes(liveFocus) ? liveFocus
            : focusAction ? focusRow?._drawerButtons?.find(button => button._drawerActionName === focusAction)
                : focusRow?._drawerButtons?.[focusIndex]) ?? focusRow;
        if (focusButton?.can_focus && focusButton !== global.stage.key_focus)
            focusButton.grab_key_focus();
        this._searchLayout = this._resultChildren(this._results).map(actor => ({actor,
            apps: actor._drawerAppSection, height: 0,
            rows: actor.has_style_class_name('andromeda-drawer-group')
                ? this._resultChildren(actor).map(row => ({actor: row, offset: 0})) : []}));
        if (this._searchTimeline) {
            this._applySearchProgress(this._searchProgress);
            this._queueSearchLayout();
        }
        this._renderedGeneration = this._generation;
        if (focusButton && focusButton === global.stage.key_focus &&
            (wasVisible || focusButton === this._resultRevealButton || focusButton === liveFocus && liveFocus !== focused))
            this._queueResultReveal(focusButton);
        else
            this._cancelResultReveal();
    }

    _answerCarouselChanged(row, render, focus) {
        if (render) {
            if (focus)
                this._resultRevealButton = focus;
            this._queueResultsRender();
            return;
        }
        if (!row.mapped || this._resultRows.get('dictionary') !== row)
            return;
        if (this._searchTimeline)
            this._queueSearchLayout();
        const button = global.stage.key_focus;
        if (!button || !this._results.contains(button) || this._resultRevealButton === button)
            return;
        const {top, bottom} = this._buttonScrollBounds(button);
        const {value, page_size: pageSize} = this._scroll.vadjustment;
        if (row.contains(button) || (top < bottom && top >= value && bottom <= value + pageSize))
            this._queueResultReveal(button);
    }

    _answerCarousel() {
        const row = this._resultRows.get('dictionary');
        return row instanceof DrawerAnswerCarousel && this._renderedGeneration === this._generation ? row : null;
    }

    _buildResultRow(signature, create, identity = null) {
        const row = create();
        row._drawerSignature = signature;
        row._drawerIdentity = identity;
        settleChildStyles(row);
        return row;
    }

    _queueRowWarmup() {
        this._rowBuild = null;
        this._rowWarmup.queue();
    }

    _warmMatches() {
        // A common word initial exercises a full grid and settings group without
        // reading search history, enumerating windows or querying any provider.
        const counts = new Map();
        let initial = '';
        for (const {name} of [...this._appIndex, ...this._settingsIndex, ...this._tileIndex]) {
            for (const word of [name.folded, ...name.wordStarts]) {
                const letter = word.match(/^\p{L}/u)?.[0];
                if (!letter)
                    continue;
                const count = (counts.get(letter) ?? 0) + 1;
                counts.set(letter, count);
                if (count > (counts.get(initial) ?? 0))
                    initial = letter;
            }
        }
        return {apps: this._matchApps(initial), settings: this._matchSettings(initial, []), stylePath: null};
    }

    _warmResultRow(canContinue) {
        if (this._rowBuild?.stylePath) {
            if (warmStyleSlice(this._results, this._rowBuild.stylePath, canContinue))
                return true;
            this._rowBuild = null;
            return false;
        }

        // Recheck signatures and identities each slice. Building one row can
        // evict another from the 64-row pool, including one we need here.
        const keys = new Set();
        let build = null;
        const prepare = (key, signature, create, identity = null) => {
            keys.add(key);
            const row = this._parkedRows.get(key);
            if (row && row._drawerSignature === signature && row._drawerIdentity === identity)
                return row;
            if (row)
                this._parkedRows.take(key).destroy();
            build ??= () => this._parkResultRow(key, this._buildResultRow(signature, create, identity));
            return null;
        };
        const {webHeader, webRow, prompt, actions} = this._fixedResults(prepare);
        for (const key of this._parkedRows.keys()) {
            if (key.startsWith('launch:') && !keys.has(key))
                this._parkedRows.take(key).destroy();
        }
        if (build) {
            build();
            return true;
        }
        if (!this._rowBuild) {
            this._rowBuild = this._warmMatches();
            return true;
        }
        const apps = this._rowBuild.apps.map(app => this._appResult(app, prepare));
        const settings = this._rowBuild.settings.map(meta => this._localSettingResult(meta, prepare));
        if (build) {
            build();
            return true;
        }

        // St clears the entire subtree's theme nodes on parent-set. Leave the
        // rows parked in their actual sections, under the hidden results list.
        this._results.hide();
        this._updateResultText(webRow, '');
        const sections = [];
        if (apps.length)
            sections.push(this._section('applications', 'Apps', apps, true));
        if (settings.length)
            sections.push(this._section(SETTINGS_ID, 'Settings', settings, false));
        sections.push(this._section('web', 'Web Search', prompt ? [webRow, prompt] : [webRow], false, webHeader));
        sections.push(this._section('launchers', 'Search in Apps', actions, false));
        this._syncResultSections(sections, keys);
        this._resultButtons = [];
        this._warmResultKeys = keys;
        this._rowBuild.stylePath = [];
        return true;
    }

    _fixedResults(reuse, wikipediaPrompt = false) {
        const engine = this._searchEngine();
        const web = () => this._searchWeb(this._renderedQuery);
        const webHeader = reuse('web-header', '', () => {
            const header = new St.Button({style_class: 'andromeda-drawer-section-header',
                reactive: true, can_focus: true, track_hover: true, accessible_name: 'Web Search'});
            const box = new St.BoxLayout({x_expand: true});
            box.add_child(label('Web Search', 'andromeda-drawer-section-title'));
            box.add_child(new St.Icon({icon_name: 'go-next-symbolic', icon_size: 20,
                style_class: 'andromeda-drawer-section-next', x_expand: true,
                x_align: Clutter.ActorAlign.END, y_align: Clutter.ActorAlign.CENTER}));
            header.set_child(box);
            this._wireButton(header, web);
            return header;
        });
        const webRow = reuse('web-query', '', () => this._resultRow('',
            this._resultIcon(new St.Icon({icon_name: 'system-search-symbolic'})), '', web));
        const prompt = !wikipediaPrompt && !this._settings.get_boolean('drawer-web-suggestions') &&
            !this._settings.get_boolean('drawer-web-suggestions-asked') &&
            reuse('web-prompt', engine.name, () => this._webSuggestionsPrompt());
        const browser = this._browser;
        const actions = [reuse('web', JSON.stringify([engine.name, browser?.get_id(), appIcon(browser)?.to_string()]),
            () => this._resultRow(`Search on ${engine.name}`,
                this._resultIcon(null, this._iconApp(browser), 'web-browser-symbolic'), '', web))];
        const launchers = this._providers.filter(provider => provider.canLaunchSearch).sort((a, b) => {
            const rank = id => id === FILES_ID ? 0 : id === SETTINGS_ID ? 1 : 2;
            return rank(a.id) - rank(b.id);
        });
        let andromedaIndex = actions.length;
        for (const provider of launchers.slice(0, 5)) {
            const info = provider.appInfo;
            const name = info?.get_name() ??
                (provider.id === FILES_ID ? 'Files' : provider.id === SETTINGS_ID ? 'Settings' : provider.id);
            const app = this._appSystem.lookup_app(provider.id) ?? this._iconApp(info);
            const signature = JSON.stringify([name, appIcon(info)?.to_string(), this._providerKey(provider)]);
            actions.push(reuse(`launch:${provider.id}`, signature,
                () => this._resultRow(`Search on ${name}`, this._resultIcon(null, app), '',
                    () => provider.launchSearch(this._renderedTerms, global.get_current_time())), provider));
            if (provider.id === FILES_ID || provider.id === SETTINGS_ID)
                andromedaIndex = actions.length;
        }
        const settingsApp = this._appSystem.lookup_app('org.gnome.Andromeda.Settings.desktop');
        actions.splice(andromedaIndex, 0, reuse('launch:andromeda-settings',
            JSON.stringify([settingsApp?.get_name(), appIcon(settingsApp)?.to_string()]), () =>
                this._resultRow(`Search on ${settingsApp?.get_name() ?? 'Andromeda Settings'}`, this._resultIcon(settingsApp ? null : new St.Icon({
                    gicon: settingsIcon(),
                    icon_size: 40,
                }), settingsApp), '', () => {
                    this._settings.reset('prefs-initial-page');
                    this._settings.set_string('prefs-initial-search', this._renderedTerms.join(' '));
                    this._extension.openPreferences();
                })));
        return {webHeader, webRow, prompt, actions};
    }

    _searchEngine() {
        const engine = this._settings.get_string('drawer-search-engine');
        return Object.hasOwn(SEARCH_ENGINES, engine) ? SEARCH_ENGINES[engine] : SEARCH_ENGINES.duckduckgo;
    }

    _searchWeb(query) {
        try {
            Gio.AppInfo.launch_default_for_uri(`${this._searchEngine().searchUrl}${encodeURIComponent(query)}`,
                global.create_app_launch_context(global.get_current_time(), -1));
        } catch {
            console.warn('Andromeda app drawer: web search activation failed');
        }
    }

    async _startWebSuggestions() {
        const query = this._entry.get_text().trim();
        if (!this._enabled || !this.isOpen || !this._settings.get_boolean('drawer-web-suggestions') ||
            Array.from(query).length < 2)
            return;
        this._cancelWebSuggestions();
        const cancellable = new Gio.Cancellable();
        this._webCancellable = cancellable;
        const suggestions = await this._webSuggestionsClient.search(query, cancellable,
            this._settings.get_string('drawer-search-engine'));
        if (!this._enabled || !this.isOpen || this._webCancellable !== cancellable || cancellable.is_cancelled())
            return;
        this._webCancellable = null;
        this._webSuggestions = suggestions;
        this._queueResultsRender();
    }

    _webSuggestionsPrompt() {
        const row = new St.BoxLayout({style_class: 'andromeda-drawer-result andromeda-drawer-web-prompt',
            x_expand: true});
        row.add_accessible_state(Atk.StateType.HORIZONTAL);
        const text = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL,
            x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        text.add_accessible_state(Atk.StateType.HORIZONTAL);
        text.add_child(label('Get web suggestions?'));
        text.add_child(label(`What you type is sent to ${this._searchEngine().name}`, 'andromeda-drawer-subtitle'));
        row.add_child(text);
        row._drawerButtons = [];
        for (const [title, enabled] of [['Turn on', true], ['No thanks', false]]) {
            const button = new St.Button({style_class: 'andromeda-drawer-prompt-button',
                label: title, reactive: true, can_focus: true, track_hover: true,
                y_align: Clutter.ActorAlign.CENTER});
            this._wireButton(button, () => {
                this._entry.grab_key_focus();
                this._settings.set_boolean('drawer-web-suggestions-asked', true);
                this._settings.set_boolean('drawer-web-suggestions', enabled);
            }, false);
            row.add_child(button);
            row._drawerButtons.push(button);
        }
        return row;
    }

    _iconApp(info) {
        return appIcon(info) ? {
            get_app_info: () => info,
            create_icon_texture: size => new St.Icon({gicon: appIcon(info), icon_size: size}),
        } : null;
    }

    _resultIcon(icon, app = null, fallback = 'application-x-executable-symbolic', forceSymbolic = false) {
        if (app)
            return new IconPlate(app, 40);
        if (forceSymbolic && icon && !(icon instanceof St.Icon)) {
            icon.destroy();
            icon = null;
        }
        icon ??= new St.Icon({icon_name: fallback});
        const names = icon instanceof St.Icon && icon.gicon instanceof Gio.ThemedIcon ? icon.gicon.get_names()
            : [icon.icon_name ?? ''];
        const symbolic = icon instanceof St.Icon && (forceSymbolic || icon.is_symbolic ||
            names.some(name => name.endsWith('-symbolic') || /^text-x-generic(?:-|$)/.test(name)));
        if (symbolic)
            icon.icon_size = 24;
        const box = new St.Bin({style_class: symbolic
            ? 'andromeda-drawer-result-icon andromeda-drawer-symbolic-icon' : 'andromeda-drawer-thumbnail',
        clip_to_allocation: true, child: icon});
        if (!symbolic)
            box.add_effect_with_name('andromeda-drawer-thumbnail-clip', new RoundedClip(8 * this._themeContext.scale_factor));
        return box;
    }

    _section(key, title, rows, icons, webHeader) {
        let section = this._resultSections.get(key);
        if (!section && this._parkedSections.has(key)) {
            section = this._parkedSections.get(key);
            this._parkedSections.delete(key);
            this._resultSections.set(key, section);
        }
        if (section && webHeader)
            section.header = webHeader;
        if (!section) {
            const header = webHeader ?? new St.Bin({style_class: 'andromeda-drawer-section-header',
                x_align: Clutter.ActorAlign.FILL, child: label(title, 'andromeda-drawer-section-title')});
            if (!header.can_focus)
                header.add_accessible_state(Atk.StateType.HORIZONTAL);
            const grid = icons ? new Clutter.GridLayout({column_homogeneous: true}) : null;
            const group = grid
                ? new St.Widget({layout_manager: grid,
                    style_class: 'andromeda-drawer-app-results', x_align: Clutter.ActorAlign.START})
                : new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, style_class: 'andromeda-drawer-group'});
            group.add_accessible_state(Atk.StateType.HORIZONTAL);
            addResultStops(group, grid);
            header._drawerAppSection = group._drawerAppSection = icons;
            section = {key, header, group};
            this._resultSections.set(key, section);
        }
        const {header, group} = section;
        if (header._drawerSectionTitle !== title) {
            header._drawerSectionTitle = title;
            if (!webHeader)
                header.child.text = title;
        }
        if (header.can_focus)
            this._resultButtons.push(header);
        const rtl = this._results.get_text_direction() === Clutter.TextDirection.RTL;
        rows.forEach((row, index) => {
            this._syncResultClass(row, 'andromeda-drawer-first', index === 0);
            this._syncResultClass(row, 'andromeda-drawer-last', index === rows.length - 1);
            this._placeResultActor(group, row, index);
            if (icons) {
                // GridLayout's explicit columns are physical. Keep actor and focus order by rank.
                const column = rtl ? rows.length - 1 - index : index;
                const meta = group.layout_manager.get_child_meta(group, row);
                if (meta.left_attach !== column)
                    meta.set_property('left-attach', column);
                if (meta.top_attach !== 0)
                    meta.set_property('top-attach', 0);
            }
            this._resultButtons.push(...(row._drawerButtons ?? [row]));
        });
        return section;
    }

    _syncResultSections(sections, used) {
        if (this._warmResultKeys) {
            // Drop nonmatches before showing the list. A tile change or pool
            // eviction can already have destroyed a parked row.
            for (const key of this._warmResultKeys) {
                if (used.has(key))
                    continue;
                const row = this._parkedRows.get(key);
                const parent = row?.get_parent();
                if (parent)
                    parent.remove_child(row);
            }
            this._warmResultKeys = null;
        }
        const keys = new Set(sections.map(section => section.key));
        for (const [key, section] of this._resultSections) {
            if (keys.has(key))
                continue;
            // The interactive web header is already owned by the row pool.
            if (key === 'web')
                section.header = null;
            this._resultSections.delete(key);
            if (section.stale) {
                section.header?.destroy();
                section.group.destroy();
                continue;
            }
            for (const actor of [section.header, section.group]) {
                if (!actor)
                    continue;
                this._results.remove_child(actor);
                actor.translation_y = 0;
                actor.opacity = 255;
            }
            this._parkedSections.set(key, section);
        }
        let index = 0;
        for (const {header, group, row} of sections) {
            if (row) {
                this._syncResultClass(row, 'andromeda-drawer-after-result', index > 0);
                this._placeResultActor(this._results, row, index++);
                continue;
            }
            // A header directly below the pill sits closer.
            this._syncResultClass(header, 'andromeda-drawer-section-first', index === 0);
            this._placeResultActor(this._results, header, index++);
            this._placeResultActor(this._results, group, index++);
        }
    }

    _resultChildren(parent) {
        return parent.get_children().slice(1, -1);
    }

    _placeResultActor(parent, actor, index) {
        const childIndex = index + 1;
        if (!actor.get_parent())
            parent.insert_child_at_index(actor, childIndex);
        else if (parent.get_child_at_index(childIndex) !== actor)
            parent.set_child_at_index(actor, childIndex);
    }

    _syncResultClass(actor, name, enabled) {
        if (actor.has_style_class_name(name) !== enabled)
            actor[enabled ? 'add_style_class_name' : 'remove_style_class_name'](name);
    }

    _windowResultRow(window, app, title, subtitle, showDesk) {
        const pill = new St.Label({style_class: 'andromeda-drawer-window-desk', y_align: Clutter.ActorAlign.CENTER});
        if (!showDesk)
            pill.hide();
        pill.clutter_text.set_single_line_mode(true);
        pill.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        pill.clutter_text.set({x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
        const row = this._resultRow(title, this._resultIcon(null, app), subtitle, () => {
            if (!this._windowSearch.windows.has(window) || !window.get_workspace())
                return;
            this.close();
            Main.activateWindow(window);
        }, {trailing: pill, close: false});
        row._drawerWindowApp = app;
        row._drawerDeskPill = pill;
        return row;
    }

    _resultRow(name, icon, subtitle, activate, {fillIn = false, trailing = null, close = true, scope = false} = {}) {
        const Button = scope ? DrawerScopeRow : St.Button;
        const row = new Button({style_class: 'andromeda-drawer-result',
            reactive: true, can_focus: true, track_hover: true, x_expand: true,
            accessible_name: [name, subtitle].filter(Boolean).join(', ')});
        row._drawerScope = scope;
        const box = new St.BoxLayout({style_class: 'andromeda-drawer-result-content', x_expand: true});
        icon.y_align = Clutter.ActorAlign.CENTER;
        if (icon instanceof IconPlate)
            row._iconPlate = icon;
        box.add_child(icon);
        const text = new St.Widget({layout_manager: new ResultTextLayout(),
            y_align: Clutter.ActorAlign.CENTER, x_expand: true});
        text.add_accessible_state(Atk.StateType.HORIZONTAL);
        row._drawerTitleLabel = label(name);
        text.add_child(row._drawerTitleLabel);
        if (subtitle) {
            row._drawerSubtitleLabel = label(resultSubtitle(subtitle, this._results), 'andromeda-drawer-subtitle');
            text.add_child(row._drawerSubtitleLabel);
        }
        box.add_child(text);
        if (fillIn) {
            const button = new St.Button({style_class: 'andromeda-drawer-fill-in',
                reactive: true, can_focus: false, track_hover: true,
                accessible_name: 'Fill in search', y_align: Clutter.ActorAlign.CENTER,
                child: new St.Icon({gicon: Gio.icon_new_for_string(`${this._extension.path}/icons/fill-in-symbolic.svg`),
                    icon_size: 20})});
            this._wireButton(button, () => {
                this._entry.grab_key_focus();
                this._entry.set_text(name);
                this._entry.clutter_text.set_cursor_position(-1);
            }, false);
            box.add_child(button);
        }
        if (trailing)
            box.add_child(trailing);
        row.set_child(box);
        this._wireButton(row, activate, close);
        return row;
    }

    _updateResultText(row, title, subtitle = '', name = subtitle ? `${title}, ${subtitle}` : title) {
        if (row._drawerTitleLabel.text !== title)
            row._drawerTitleLabel.text = title;
        if (row._drawerSubtitleLabel) {
            const subtitleText = resultSubtitle(subtitle, this._results);
            if (row._drawerSubtitleLabel.text !== subtitleText)
                row._drawerSubtitleLabel.text = subtitleText;
        }
        if (row.accessible_name !== name)
            row.accessible_name = name;
    }

    _wireButton(button, activate, close = true) {
        button._drawerAction = activate;
        button._drawerActivate = () => this._activateResult(button._drawerAction, close);
        button.connectObject('clicked', (_button, which) => {
            if (which === Clutter.BUTTON_PRIMARY && !button._drawerEnterOnly && !this._menuButton && !button._dragging)
                button._drawerActivate();
        },
            'notify::pressed', () => {
                if (button.pressed) {
                    if (this._results.contains(button))
                        this._pressedResultButtons.add(button);
                } else {
                    this._pressedResultButtons.delete(button);
                    if (this._resultsPending)
                        this._queueResultsRender();
                }
            },
            'destroy', () => this._pressedResultButtons.delete(button),
            'key-focus-in', () => {
                if (button !== this._moveFocusButton)
                    this._scrollToButton(button, button === this._resultButtons?.[0]);
            }, button);
    }

    _activateResult(action, close) {
        const overOverview = close && this._overOverview;
        if (close)
            this.close();
        try {
            action();
            if (overOverview)
                Main.overview.hide();
        } catch (error) {
            console.warn(`Andromeda app drawer: activation failed: ${error.message}`);
        }
    }

    _buttonScrollBounds(button, content = this._content) {
        // Use the stored allocations, even if relayout is pending.
        const box = button.allocation;
        let top = box.y1, bottom = box.y2;
        for (let parent = button.get_parent(); parent && parent !== content; parent = parent.get_parent()) {
            if (parent instanceof DrawerAnswerCarousel) {
                top = Math.max(top, 0);
                bottom = Math.min(bottom, parent.allocation.get_height());
            }
            top += parent.allocation.y1;
            bottom += parent.allocation.y1;
        }
        return {top, bottom};
    }

    _scrollToButton(button, showTitle = false) {
        const view = this._folderView;
        const inFolder = view?.grid.contains(button);
        const {top, bottom} = this._buttonScrollBounds(button, inFolder ? view.viewport : this._content);
        // A button not allocated yet keeps Clutter's +/-Infinity box, so its height is NaN.
        if (!(bottom > top))
            return;
        const adjustment = (inFolder ? view.scroll : this._scroll).vadjustment;
        const {lower, upper, page_size: pageSize} = adjustment;
        // Keep the whole row in view when the viewport has no room for the fade beside it.
        const fadeHeight = inFolder ? 0 : Math.min(SCROLL_FADE_HEIGHT * this._themeContext.scale_factor,
            Math.max(0, pageSize - (bottom - top)));
        const fadeLimit = Math.max(lower, top - fadeHeight);
        // The first row sits under its section title; show that too on focus.
        const value = showTitle ? lower : adjustment.value;
        this._wheelScroll.stop();
        if (inFolder)
            view.wheelScroll.stop();
        adjustment.value = Math.clamp(Math.max(value, bottom - pageSize), lower,
            Math.min(fadeLimit, Math.max(lower, upper - pageSize)));
    }

    _adjacentSlot(from, key, count, columns, grid, wrap = false) {
        const dx = key === Clutter.KEY_Left ? -1 : key === Clutter.KEY_Right ? 1 : 0;
        const dy = key === Clutter.KEY_Up ? -1 : key === Clutter.KEY_Down ? 1 : 0;
        const rtl = grid.get_text_direction() === Clutter.TextDirection.RTL;
        return adjacentSlot(from, count, columns, dx, dy, rtl, wrap);
    }

    _syncKeyboardLayout() {
        const displayed = serializeLayout(this._gridEntries);
        if (this._settings.get_string('drawer-layout') === displayed)
            return;
        // A settings edit can land before the refresh idle updates the cells.
        const {entries} = this._readLayout();
        if (serializeLayout(entries) !== displayed) {
            this._syncGridButtons(entries);
            this._syncOpenFolder();
        }
    }

    _moveFocusedGridEntry(button, key, group) {
        if (this._dragSource)
            return;
        this._syncKeyboardLayout();
        const from = this._gridEntries.findIndex(entry => this._gridButton(entry) === button);
        if (from < 0)
            return;
        const to = this._adjacentSlot(from, key, this._gridEntries.length, this._columns, this._grid, !group);
        if (to < 0)
            return;
        if (group) {
            if (!button.app)
                return;
            const target = this._gridEntries[to];
            const folder = this._putInFolder(button.app.get_id(), target);
            if (folder && !target.folder)
                this._openFolder(folder);
            else if (folder)
                this._folderButtons.get(folder.folder).grab_key_focus();
            return;
        }
        if (this._moveGridEntry(from, to))
            this._queueMoveFocus(button);
    }

    _folderKeyEvent(view, event) {
        const key = event.get_key_symbol();
        const {CONTROL_MASK, SHIFT_MASK, MOD1_MASK, SUPER_MASK} = Clutter.ModifierType;
        const modifiers = event.get_state() & (CONTROL_MASK | SHIFT_MASK | MOD1_MASK | SUPER_MASK);
        const focus = global.stage.key_focus;
        if (key === Clutter.KEY_Escape && !modifiers) {
            if (view.editing) {
                this._finishFolderRename(view, true);
                view.panel.grab_key_focus();
            } else {
                this._closeFolder();
            }
            return Clutter.EVENT_STOP;
        }
        if (key === Clutter.KEY_Tab || key === Clutter.KEY_ISO_Left_Tab) {
            const controls = [view.entry.clutter_text, ...view.buttons];
            const backwards = key === Clutter.KEY_ISO_Left_Tab || modifiers & SHIFT_MASK;
            const index = controls.indexOf(focus);
            const next = index < 0 ? (backwards ? controls.length - 1 : 0) :
                (index + (backwards ? -1 : 1) + controls.length) % controls.length;
            controls[next].grab_key_focus();
            return Clutter.EVENT_STOP;
        }
        if (view.editing)
            return Clutter.EVENT_PROPAGATE;
        const index = view.buttons.indexOf(focus);
        if ([Clutter.KEY_Left, Clutter.KEY_Right, Clutter.KEY_Up, Clutter.KEY_Down].includes(key)) {
            if (modifiers === (CONTROL_MASK | SHIFT_MASK) && index >= 0) {
                this._syncKeyboardLayout();
                if (this._folderView !== view || !view.buttons.includes(focus))
                    return Clutter.EVENT_STOP;
                const rtl = this._grid.get_text_direction() === Clutter.TextDirection.RTL;
                const before = key === Clutter.KEY_Up || key === (rtl ? Clutter.KEY_Right : Clutter.KEY_Left);
                const slot = this._gridEntries.findIndex(entry => entry.folder === view.id);
                this._takeOutOfFolder(view.id, focus.app.get_id(), before ? slot : slot + 1);
            } else if (!modifiers) {
                const next = index < 0 ? 0 : this._adjacentSlot(index, key, view.buttons.length, view.columns, view.grid);
                view.buttons[next]?.grab_key_focus();
            }
            return Clutter.EVENT_STOP;
        }
        if (index >= 0 && (key === Clutter.KEY_Menu || key === Clutter.KEY_F10 && modifiers === SHIFT_MASK)) {
            focus.popupMenu(true);
            return Clutter.EVENT_STOP;
        }
        if (index >= 0 && [Clutter.KEY_Return, Clutter.KEY_KP_Enter, Clutter.KEY_space].includes(key)) {
            if (!(event.get_flags() & Clutter.EventFlags.FLAG_REPEATED))
                focus._drawerActivate();
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _queueMoveFocus(button) {
        this._cancelMoveFocus();
        // Shell can restore focus as soon as the drag grab ends. Reveal the
        // button once the grid has laid out its new attachment.
        this._moveFocusButton = button;
        this._moveFocusId = global.stage.connect('after-update', () => {
            this._cancelMoveFocus();
            if (global.stage.key_focus === button)
                this._scrollToButton(button);
        });
        global.stage.queue_redraw();
    }

    _cancelMoveFocus() {
        if (this._moveFocusId)
            global.stage.disconnect(this._moveFocusId);
        this._moveFocusButton = null;
        this._moveFocusId = 0;
    }

    _firstSearchResult() {
        const answerRow = this._resultRows.get('dictionary');
        const carousel = answerRow instanceof DrawerAnswerCarousel ? answerRow : null;
        // Going to the article is a choice; an untouched definition keeps its usual rank.
        if (carousel?.selectedIndex === 1)
            return carousel;
        const command = this._resultRows.get('command');
        const enter = command && commandEnter(this._renderedQuery);
        if (enter === 'always')
            return command;
        if (this._resultRows.has('translate'))
            return this._resultRows.get('translate');
        if (this._resultRows.has('calculator'))
            return this._resultRows.get('calculator');
        if (this._resultRows.has('time'))
            return this._resultRows.get('time');
        const wikipedia = this._resultRows.get('wikipedia');
        if (wikipedia && !wikipedia._drawerBareTopic)
            return wikipedia;
        const query = fold(this._terms.join(' '));
        const app = this._appResults.find(result => fold(result.get_name()).startsWith(query));
        if (app)
            return this._resultRows.get(`applications:${app.get_id()}`);
        const weather = this._resultRows.get('weather');
        if (weather)
            return weather._drawerButtons[0] ?? this._resultRows.get('web-query');
        if (enter === 'no-apps' && !this._appResults.length)
            return command;
        const {header, group} = this._resultSections.get('web') ?? {};
        const launchers = this._resultSections.get('launchers')?.group;
        const ignoredWikipedia = wikipedia ?? this._resultRows.get('wikipedia-prompt');
        const first = this._resultButtons.find(button =>
            button !== command && button !== header && !group?.contains(button) &&
            !launchers?.contains(button) && !ignoredWikipedia?.contains(button));
        return first && carousel?.contains(first) ? carousel : first;
    }

    async _activateFirst() {
        if (!this._enabled || !this.isOpen || this._terms.length && this._renderedGeneration !== this._generation)
            return;
        const first = this._terms.length ? this._firstSearchResult() : this._gridButtons[0];
        const dictionaryQuery = this._answers.dictionaryQuery ?? this._queryText;
        const waitForDefinition = !this._translate && !this._calculation && !this._answers.hasLocalAnswer &&
            this._dictionaryQueryEnabled && parseDictionaryQuery(dictionaryQuery)?.explicit &&
            (!first || first !== this._resultRows.get('dictionary'));
        if (first && !waitForDefinition || !this._terms.length) {
            first?._drawerActivate();
            return;
        }
        const generation = this._generation;
        if (this._searchTimeoutId) {
            GLib.source_remove(this._searchTimeoutId);
            this._searchTimeoutId = 0;
            this._startSearch();
        }
        const current = () => this._enabled && this.isOpen && generation === this._generation;
        if (waitForDefinition) {
            await this._dictionarySearch;
            if (!current())
                return;
            if (this._resultsRenderId)
                this._flushResults();
            if (this._resultsPending && this._dictionary.resultFor(dictionaryQuery, false))
                return;
            const card = this._resultRows.get('dictionary');
            if (card) {
                card._drawerActivate();
                return;
            }
        }
        await this._searchPromise;
        if (current()) {
            if (this._resultsRenderId)
                this._flushResults();
            if (this._renderedGeneration === generation) {
                const useWeb = this._resultRows.has('wikipedia-prompt') ||
                    this._resultRows.get('wikipedia')?._drawerBareTopic;
                (this._firstSearchResult() ??
                    (useWeb ? this._resultRows.get('web-query') :
                        this._resultButtons.find(button => button !== this._resultRows.get('command'))))?._drawerActivate();
            }
        }
    }

    _capturedEvent(event) {
        // Captured events start at the stage, the modal grab actor.
        if (this._dragSource)
            return Clutter.EVENT_PROPAGATE;
        const type = event.type();
        if (this._barTouch && (type === Clutter.EventType.TOUCH_END || type === Clutter.EventType.TOUCH_CANCEL) &&
            this._barTouch.slot === event.get_event_sequence().get_slot() &&
            this._barTouch.device === event.get_source_device()) {
            this._barTouch = null;
            if (type === Clutter.EventType.TOUCH_END)
                this.close();
            return Clutter.EVENT_PROPAGATE;
        }
        if (this._handleDrag) {
            if (this._handleGrab || type !== Clutter.EventType.KEY_PRESS)
                return this._handleEvent(event);
            // A key press drops a drag that hasn't started; Escape then closes as usual.
            this._handleDrag = null;
        }
        if (!this.isOpen || this._menuButton)
            return Clutter.EVENT_PROPAGATE;
        if (this._dictationKey && (type === Clutter.EventType.KEY_PRESS || type === Clutter.EventType.KEY_RELEASE) &&
            event.get_key_code() === this._dictationKey) {
            if (type === Clutter.EventType.KEY_PRESS && event.get_flags() & Clutter.EventFlags.FLAG_REPEATED)
                return Clutter.EVENT_STOP;
            this._dictationKey = null;
            if (type === Clutter.EventType.KEY_RELEASE)
                return Clutter.EVENT_STOP;
        }
        const folder = this._folderView;
        const carousel = this._answerCarousel();
        if (type === Clutter.EventType.SCROLL) {
            if (folder) {
                const actor = global.stage.get_event_actor(event);
                return actor && folder.panel.contains(actor) ? Clutter.EVENT_PROPAGATE : Clutter.EVENT_STOP;
            }
            // Route before the ScrollView's capture handler takes touchpad input.
            // A gesture that began in the carousel owns its axis until it ends.
            const actor = carousel && global.stage.get_event_actor(event);
            if (carousel && !this._scrollSequence && (carousel.scrolling || actor && carousel.contains(actor)) &&
                carousel.handleScroll(event) === Clutter.EVENT_STOP)
                return Clutter.EVENT_STOP;
            return this.handleScroll(event);
        }
        if (type === Clutter.EventType.BUTTON_PRESS || type === Clutter.EventType.TOUCH_BEGIN) {
            const actor = global.stage.get_event_actor(event);
            if (actor) {
                if (this._sortSnackbar?.contains(actor)) {
                    if (folder)
                        this._closeFolder();
                    return Clutter.EVENT_PROPAGATE;
                }
                const inputPanel = global.compositor.get_input_panel_group();
                if (inputPanel.contains(actor))
                    return Clutter.EVENT_PROPAGATE;
                // The keyboard's NoGrabPopup actors live in top chrome.
                for (let parent = actor; parent && parent !== Main.uiGroup; parent = parent.get_parent()) {
                    if (!(parent instanceof BoxPointer))
                        continue;
                    const source = parent._sourceActor ?? parent._delegate?.sourceActor;
                    if (source && inputPanel.contains(source))
                        return Clutter.EVENT_PROPAGATE;
                }
            }
            if (folder) {
                if (actor && folder.panel.contains(actor))
                    return Clutter.EVENT_PROPAGATE;
                this._closeFolder();
                return Clutter.EVENT_STOP;
            }
            if (actor) {
                if (this._taskbar.getPreviewsActor()?.contains(actor)) {
                    this.close();
                    return Clutter.EVENT_PROPAGATE;
                }
            }
            const index = actor ? Main.layoutManager.findIndexForActor(actor) : -1;
            const bar = actor && this._taskbar.getBarActor(index);
            // The moving sheet's bounds can overlap actors exposed by pick.
            if (bar?.contains(actor)) {
                if (bar.launcher.contains(actor))
                    return Clutter.EVENT_PROPAGATE;
                // Keep the bar revealed while the touch can still become a long press.
                if (type === Clutter.EventType.TOUCH_BEGIN)
                    this._barTouch = {slot: event.get_event_sequence().get_slot(), device: event.get_source_device()};
                else
                    this.close();
                return Clutter.EVENT_PROPAGATE;
            }
            const topBar = actor && topBarActor(index);
            if (topBar?.contains(actor)) {
                // A status popup needs its source mapped, so leave the drawer open.
                for (let parent = actor; parent !== topBar; parent = parent.get_parent()) {
                    if (parent.reactive && (parent instanceof St.Button || parent instanceof PanelMenu.Button))
                        return Clutter.EVENT_PROPAGATE;
                }
                this.close();
                return Clutter.EVENT_STOP;
            }
            // The warm card is paintable at rest but still visually absent.
            if (this._warmTranslation !== null)
                return Clutter.EVENT_STOP;
            const [x, y] = event.get_coords();
            const [px, py] = this._panel.get_transformed_position();
            const [pw, ph] = this._panel.get_transformed_size();
            if (x < px || y < py || x >= px + pw || y >= py + ph) {
                this.close();
                return Clutter.EVENT_STOP;
            }
            if (type === Clutter.EventType.BUTTON_PRESS && event.get_button() === Clutter.BUTTON_PRIMARY &&
                !event.is_pointer_emulated() && this._canCloseGesture() && !this._touchClose._context &&
                !this._handleDrag && this._scroll.vadjustment.value <= this._scroll.vadjustment.lower) {
                if (this._handleBand.contains(actor) || this._entry.contains(actor) ||
                    this._clearIcon.contains(actor) || this._fastScroller.contains(actor))
                    return Clutter.EVENT_PROPAGATE;
                for (let parent = actor; parent && parent !== this._panel; parent = parent.get_parent()) {
                    if (parent instanceof St.Button || parent instanceof St.ScrollBar)
                        return Clutter.EVENT_PROPAGATE;
                }
                this._handleDrag = {y, x, body: true, samples: [{time: event.get_time(), position: 0}], position: 0};
                return Clutter.EVENT_PROPAGATE;
            }
        }
        if (type !== Clutter.EventType.KEY_PRESS)
            return Clutter.EVENT_PROPAGATE;
        if (folder)
            return this._folderKeyEvent(folder, event);
        const key = event.get_key_symbol();
        if (key === Clutter.KEY_Escape && !(event.get_state() & (Clutter.ModifierType.SHIFT_MASK |
            Clutter.ModifierType.CONTROL_MASK | Clutter.ModifierType.MOD1_MASK | Clutter.ModifierType.SUPER_MASK))) {
            if (this._entry.get_text()) {
                this._entry.grab_key_focus();
                this._entry.set_text('');
            } else {
                this.close();
            }
            return Clutter.EVENT_STOP;
        }
        const focus = global.stage.key_focus;
        const secondary = this._clearIcon.visible ? this._clearIcon : this._micIcon;
        const inSecondary = focus === secondary;
        const inEntry = !inSecondary && (focus === this._entry || focus && this._entry.contains(focus));
        const currentResults = this._renderedGeneration === this._generation;
        const recent = this._recentSection.visible ? this._recentButtons : [];
        const buttons = this._terms.length ? (currentResults ? this._resultButtons : []) :
            [...recent, ...this._gridButtons];
        const index = buttons.indexOf(focus);
        const inCarousel = index >= 0 && carousel?.contains(focus);
        if (key === Clutter.KEY_Menu || key === Clutter.KEY_F10 && event.get_state() & Clutter.ModifierType.SHIFT_MASK) {
            if (focus === this._gridFocus && !this._terms.length) {
                this._openGridMenu(this._gridMenuKeyboardAnchor(), true);
                return Clutter.EVENT_STOP;
            }
            if (buttons[index]?.popupMenu) {
                const button = buttons[index];
                if (!this._terms.length) {
                    const [x, y] = this._gridMenuKeyboardAnchor(button);
                    if (!Number.isFinite(x) || !Number.isFinite(y) ||
                        Main.layoutManager.findMonitorForPoint(x, y)?.inFullscreen)
                        return Clutter.EVENT_STOP;
                }
                button.popupMenu(true);
                return Clutter.EVENT_STOP;
            }
        }
        const snackbar = this._sortUndo && this._sortSnackbar.visible ? this._sortSnackbar : null;
        const tab = key === Clutter.KEY_Tab || key === Clutter.KEY_ISO_Left_Tab;
        if (!tab && focus && snackbar?.contains(focus))
            return Clutter.EVENT_PROPAGATE;
        if ([Clutter.KEY_Return, Clutter.KEY_KP_Enter].includes(key)) {
            // Listen moves focus to Download, and a failed model leaves Google Translate: both need a fresh press.
            if (this._translate && event.get_flags() & Clutter.EventFlags.FLAG_REPEATED)
                return Clutter.EVENT_STOP;
            if (focus === this._micIcon) {
                this._dictate();
            } else if (focus === this._clearIcon) {
                this._entry.grab_key_focus();
                this._entry.set_text('');
            } else if (inEntry && this._terms.length) {
                this._activateFirst().catch(logError);
            } else if (!inEntry) {
                buttons[index]?._drawerActivate();
            }
            return Clutter.EVENT_STOP;
        }
        if (inSecondary && key === Clutter.KEY_space)
            return Clutter.EVENT_PROPAGATE;
        if (key === Clutter.KEY_space && this._terms.length && !currentResults && focus && this._results.contains(focus))
            return Clutter.EVENT_STOP;
        if (key === Clutter.KEY_space && buttons[index]?.folderId) {
            if (!(event.get_flags() & Clutter.EventFlags.FLAG_REPEATED))
                buttons[index]._drawerActivate();
            return Clutter.EVENT_STOP;
        }
        if (key === Clutter.KEY_space && index >= 0 &&
            (focus === this._resultRows.get('launch:andromeda-settings') ||
                focus === this._resultRows.get('translate-setup') ||
                this._resultRows.get('translate')?._drawerButtons?.includes(focus) ||
                this._resultRows.get('calculator')?._drawerButtons.includes(focus) ||
                this._resultRows.get('dictionary')?._drawerButtons.includes(focus) ||
                ['time', 'weather', 'wikipedia', 'wikipedia-prompt'].some(key =>
                    this._resultRows.get(key)?._drawerButtons.includes(focus)))) {
            if (!focus._drawerEnterOnly && !(event.get_flags() & Clutter.EventFlags.FLAG_REPEATED))
                focus._drawerActivate();
            return Clutter.EVENT_STOP;
        }
        if (key === Clutter.KEY_space && (buttons[index]?._drawerToggle || buttons[index]?._drawerChoice)) {
            if (!(event.get_flags() & Clutter.EventFlags.FLAG_REPEATED)) {
                if (buttons[index]._drawerChoice)
                    buttons[index]._drawerChoice(true);
                else
                    buttons[index]._drawerToggle();
            }
            return Clutter.EVENT_STOP;
        }
        if (tab) {
            const backwards = key === Clutter.KEY_ISO_Left_Tab ||
                event.get_state() & Clutter.ModifierType.SHIFT_MASK;
            const gridFocus = !this._terms.length && this._gridFocus.can_focus ? this._gridFocus : null;
            const actions = snackbar?.get_children().filter(actor => actor.can_focus) ?? [];
            const controls = [this._entry, secondary, ...buttons, gridFocus, ...actions].filter(Boolean);
            const current = controls.indexOf(inEntry ? this._entry : focus);
            if (current < 0) {
                const fallback = backwards ? secondary : buttons[0] ?? gridFocus;
                (fallback ?? this._entry).grab_key_focus();
            } else {
                const next = current + (backwards ? -1 : 1);
                controls[(next + controls.length) % controls.length].grab_key_focus();
            }
            return Clutter.EVENT_STOP;
        }
        const arrows = [Clutter.KEY_Left, Clutter.KEY_Right, Clutter.KEY_Up, Clutter.KEY_Down];
        if (arrows.includes(key)) {
            const {CONTROL_MASK, SHIFT_MASK, MOD1_MASK, SUPER_MASK} = Clutter.ModifierType;
            const modifiers = event.get_state() & (CONTROL_MASK | SHIFT_MASK | MOD1_MASK | SUPER_MASK);
            if (modifiers & CONTROL_MASK) {
                const group = modifiers === (CONTROL_MASK | SHIFT_MASK);
                if ((modifiers === CONTROL_MASK || group) && !this._terms.length && this._gridButtons.includes(focus)) {
                    this._moveFocusedGridEntry(focus, key, group);
                    return Clutter.EVENT_STOP;
                }
                return Clutter.EVENT_PROPAGATE;
            }
        }
        if (arrows.includes(key) && (!inEntry || key === Clutter.KEY_Up || key === Clutter.KEY_Down)) {
            if (inCarousel && carousel.moveFocus(key, focus))
                return Clutter.EVENT_STOP;
            let next;
            if (inEntry || focus === this._gridFocus)
                next = key === Clutter.KEY_Up ? -1 : 0;
            else if (inCarousel && key === Clutter.KEY_Up)
                next = buttons.indexOf(carousel._drawerButtons[0]) - 1;
            else if (inCarousel && key === Clutter.KEY_Down)
                next = buttons.indexOf(carousel._drawerButtons.at(-1)) + 1;
            else {
                const vertical = !this._terms.length && [Clutter.KEY_Up, Clutter.KEY_Down].includes(key);
                const step = vertical ? this._columns : 1;
                const backwards = [Clutter.KEY_Left, Clutter.KEY_Up].includes(key);
                const rtl = this._grid.get_text_direction() === Clutter.TextDirection.RTL;
                const direction = rtl && [Clutter.KEY_Left, Clutter.KEY_Right].includes(key) ? -1 : 1;
                next = index + (backwards ? -step : step) * direction;
                if (vertical && index >= 0 && index < recent.length)
                    next = key === Clutter.KEY_Up ? -1 : recent.length + index;
                else if (vertical && recent.length && key === Clutter.KEY_Up &&
                    index >= recent.length && index < recent.length + this._columns)
                    next = Math.min(index - recent.length, recent.length - 1);
                else if (this._terms.length) {
                    const appStart = buttons.indexOf(this._resultSections.get('applications')?.group.get_child_at_index(1));
                    const appEnd = appStart + this._appResults.length;
                    if (appStart >= 0 && index >= appStart && index < appEnd) {
                        if (key === Clutter.KEY_Down)
                            next = appEnd < buttons.length ? appEnd : index;
                        else if (key === Clutter.KEY_Up)
                            next = appStart - 1;
                    }
                }
            }
            if (next < 0 && key === Clutter.KEY_Up)
                this._entry.grab_key_focus();
            else
                buttons[Math.clamp(next, 0, buttons.length - 1)]?.grab_key_focus();
            return Clutter.EVENT_STOP;
        }
        // Typing while navigating results should continue editing the query.
        if (!inEntry && key === Clutter.KEY_BackSpace) {
            this._entry.grab_key_focus();
            const characters = Array.from(this._entry.get_text());
            this._entry.set_text(characters.slice(0, -1).join(''));
            this._entry.clutter_text.set_cursor_position(-1);
            return Clutter.EVENT_STOP;
        }
        const character = Clutter.keysym_to_unicode(key);
        if (!inEntry && character >= 32 &&
            !(event.get_state() & (Clutter.ModifierType.CONTROL_MASK | Clutter.ModifierType.MOD1_MASK |
                Clutter.ModifierType.SUPER_MASK))) {
            this._entry.grab_key_focus();
            this._entry.clutter_text.insert_text(String.fromCodePoint(character), -1);
            this._entry.clutter_text.set_cursor_position(-1);
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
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

    disable() {
        this._enabled = false;
        unregisterGlassProvider(this._glass);
        cancelQuickSettingsOpen(this);
        if (this._gridDragMonitor)
            DND.removeDragMonitor(this._gridDragMonitor);
        this._gridDragMonitor = null;
        this._desktopEntryCancellable?.cancel();
        this._desktopEntryCancellable = null;
        this._trashCancellable?.cancel();
        this._trashCancellable = null;
        this._trashRequest?.destroy();
        this._trashRequest = null;
        this._dictationIntro?.destroy();
        this._touchClose?.disable();
        this._touchClose = null;
        this._dragSource?.cancelDrag();
        this._themeContext.disconnectObject(this);
        this._foreignSettings.get('org.gnome.desktop.interface').disconnectObject(this);
        this._rowWarmup.remove();
        this._rowWarmup = null;
        this.close(false);
        this._translationVoice.destroy();
        this._translationVoice = null;
        this._destroyParkedResults();
        this._windowSearchNames = null;
        this._destroyClosingFolder();
        this._sortSnackbar?.destroy();
        this._destroyGridMenu();
        if (this._searchPrewarmId)
            GLib.source_remove(this._searchPrewarmId);
        this._searchPrewarmId = 0;
        this._searchDataCancellable.cancel();
        this._searchDataCancellable = this._browserRequest = this._browser = null;
        this._appInfoMonitor.disconnectObject(this);
        this._appInfoMonitor = null;
        this._tileWatch?.destroy();
        this._tileWatch = null;
        this._tileIndex = this._appIndex = this._settingsIndex = [];
        this._panelKeywords.clear();
        this._motionTrace?.destroy();
        this._motionTrace = null;
        this._webSuggestionsClient.destroy();
        this._webSuggestionsClient = null;
        this._webSuggestions = [];
        this._dictionary.destroy();
        this._dictionary = null;
        this._answers.destroy();
        this._answers = null;
        for (const {source} of this._scopes)
            source.disable();
        this._scopes = [];
        this._settings.disconnectObject(this);
        this._captionSettings.disconnectObject(this);
        this._captionBackend.disconnectObject(this);
        this._captionSettings = this._captionBackend = null;
        for (const button of this._appButtons.values())
            button.cancelDrag();
        for (const button of this._recentButtons)
            button.cancelDrag();
        for (const row of this._resultButtons)
            row.cancelDrag?.();
        if (this._layoutId)
            GLib.source_remove(this._layoutId);
        if (this._refreshId)
            GLib.source_remove(this._refreshId);
        if (this._gridBuildId)
            GLib.source_remove(this._gridBuildId);
        this._layoutId = this._refreshId = this._gridBuildId = 0;
        this._resultsPending = false;
        global.display.disconnectObject(this);
        global.workspace_manager.disconnectObject(this);
        if (this._stockOverlayId) {
            GObject.signal_handler_unblock(global.display, this._stockOverlayId);
            this._stockOverlayId = 0;
        }
        this._taskbar?.setLauncherHandler(null);
        this._taskbar = null;
        this._backgroundGroup.disconnectObject(this);
        for (const actor of this._backgroundActors)
            actor.disconnectObject(this);
        this._backgroundActors.clear();
        this._backgroundGroup = this._scrollSequence = null;
        global.stage.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        Main.overview.disconnectObject(this);
        Main.sessionMode.disconnectObject(this);
        disconnectShellStyle(this);
        this._appSystem.disconnectObject(this);
        this._appSystem.disconnectObject(this._recentRow);
        this._activeRecentApps = null;
        this._searchSettings.disconnectObject(this);
        this._parentalControls.disconnectObject(this);
        this._entry.clutter_text.disconnectObject(this);
        this._clearIcon.disconnectObject(this);
        this._micIcon.disconnectObject(this);
        this._handleBand.disconnectObject(this);
        this._panel.disconnectObject(this);
        this._actor.disconnectObject(this);
        this._wheelScroll.destroy();
        this._wheelScroll = null;
        this._fastScroller.destroy();
        this._styleWarmup.remove();
        this._styleWarmup = null;
        this._actor.destroy();
        this._releaseSearchIconScales();
        this._releaseSearchIconScales = null;
        this._retiredGridDragSource = null;
        this._scrim.destroy();
        this._scrim = null;
        this._surface = null;
        flushPendingMenus(this);
        this._menuManager = null;
        this._gridMenuAnchor = null;
        this._handleBand = this._panelContent = null;
        this._sheetClip = this._sheetMotion = this._body = this._searchBox = this._searchGap = null;
        this._bodyEndStop = null;
        this._clearIcon = this._micIcon = this._fastScroller = null;
        this._gridFocus = null;
        this._actor = this._panel = this._entry = this._grid = this._results = this._scroll = null;
        this._gridButtons = this._resultButtons = this._apps = this._appResults = this._providers = null;
        this._gridEntries = null;
        this._browse = this._recentSection = this._recentRow = this._recentDivider = this._recentButtons = null;
        this._appsById.clear();
        this._providerResults.clear();
        this._resultRows.clear();
        this._resultSections.clear();
        this._foreignSettings.clear();
        this._searchLayout = [];
        this._appButtons.clear();
        this._folderButtons.clear();
        this._content = this._controls = this._source = null;
    }
}
