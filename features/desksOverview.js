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
import System from 'system';

import {InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import {TransientSignalHolder} from 'resource:///org/gnome/shell/misc/signalTracker.js';
import * as Background from 'resource:///org/gnome/shell/ui/background.js';
import * as DND from 'resource:///org/gnome/shell/ui/dnd.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {ANIMATION_TIME as STOCK_OVERVIEW_ANIMATION_TIME} from 'resource:///org/gnome/shell/ui/overview.js';
import {ControlsManager} from 'resource:///org/gnome/shell/ui/overviewControls.js';
import {WindowPreview} from 'resource:///org/gnome/shell/ui/windowPreview.js';
import {Workspace, WorkspaceLayout} from 'resource:///org/gnome/shell/ui/workspace.js';
import {WorkspaceThumbnail, WindowClone as ThumbnailWindowClone, ThumbnailsBox, ThumbnailState} from 'resource:///org/gnome/shell/ui/workspaceThumbnail.js';
import {WorkspacesDisplay, WorkspacesView, ExtraWorkspaceView, SecondaryMonitorDisplay} from 'resource:///org/gnome/shell/ui/workspacesView.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {subtractBar, taskbarEdge} from '../lib/taskbarGeometry.js';
import {destroyFromStockParent} from '../lib/a11y.js';
import {DeskIcon, deferIconScales} from '../lib/deskIcon.js';
import {deskStripOffset} from '../lib/deskLayout.js';
import {DeskNameContents, watchDeskName} from '../lib/deskNameContents.js';
import {DESK_NAME_PENCIL_SIZE, deskNameWidth} from '../lib/deskNameGeometry.js';
import {defaultDeskName, DESK_NAME_MAX_LENGTH, isDefaultDeskName, limitDeskName} from '../lib/desksSettings.js';
import {editWhileFocused} from '../lib/entryFocus.js';
import {canKeepOverview, canPrebuildOverview, canReuseOverview, overviewSignature} from '../lib/overviewPrebuild.js';
import {addIdleWarmup, warmStyleSlice, WarmupOrder} from '../lib/styleWarmup.js';
import {isUserSession} from '../lib/sessionMode.js';
import {RoundedBoxClip} from '../lib/roundedClip.js';
import {setTimelineBezier} from '../lib/easing.js';
import {holdScale, stripTouchIntent} from '../lib/holdDrag.js';
import {glassFor, registerGlassProvider, unregisterGlassProvider} from '../lib/glassRegistration.js';
import {addWallpaperBlur, DESKS_SIGMA} from '../lib/wallpaperBlur.js';
import {PowerSaverWatch} from '../lib/powerSaver.js';
import {routeSwipe} from '../lib/pullDownMenu.js';
import {TouchDeskSwipe} from '../lib/touchSwipe.js';
import {DESK_SCROLL_TIME, motionTime, easeAdjustment, easeActor, EMPHASIZED_DECELERATE, STANDARD_DECELERATE, STANDARD_ACCELERATE} from '../lib/motion.js';
import {MotionTrace} from '../lib/motionTrace.js';
import {halfPackBounds, halfSessionRegion, halfSetupPosition, oppositeSide, snapAssistCandidates, snapZoneAt, snapZoneRects, visibleTiles} from '../lib/overviewSnap.js';
import {SNAP_OUTLINE_TIME, SnapZoneLayer} from '../lib/overviewSnapLayer.js';
import {addSoftShadow} from '../lib/softShadow.js';
import {topBarHighlightHeight} from '../lib/topBarHeight.js';
import {markUsed} from '../lib/tipsUsage.js';
import {landingTransform, matches} from '../lib/windowResize.js';
import {previewCorners, watchCloneHosts} from '../lib/windowCorners.js';
import {DesktopSnackbar} from './desktopSnackbar.js';
import {addonModule, addonSlot} from '../lib/slots.js';
import {snapTrace} from '../lib/snapTrace.js';
import {NO_DESK_AI} from '../lib/standIns.js';

const {DeskAi} = await addonModule('desk-ai', NO_DESK_AI);

const PREFIX = 'andromeda-desks';
const thumbnailCornerHosts = new WeakMap();
const OVERVIEW_SNAP_KEY = 'window-tiling-overview-snap';
const HALF_SETTLE_TIME = 200;
const HALF_SETTLE_LIMIT = 2000;
const THUMBNAIL_SCALE_FACTOR = 1.8;
const NAME_GAP = 8;
const NAME_HEIGHT = 24;
const NAME_OUTSET = 8;
// Non-current names rest on a 70% pill, the cards' own tile alpha, so they read on any wallpaper (Rev 70 b).
const NAME_REST_OPACITY = 0.7;
const CARD_RING_OUTSET = 5;
const CARD_CLEARANCE = 8;
const THUMBNAIL_CLOSE = 20;
const THUMBNAIL_ADD_RATIO = 0.47;
// Material's disabled content opacity (38%), for New desk at the desk limit.
const DISABLED_OPACITY = 97;
// Keep the thumbnails large enough to read in a scrollable strip.
const THUMBNAIL_MIN_WIDTH = 76;
const SCROLL_STEP = 48;
// Scroll buttons: one in the strip's start padding, one at the end of its content box,
// before New desk. The thumbnails' viewport gives up ARROW_SIZE + ARROW_GAP for the latter.
const ARROW_SIZE = 32;
const ARROW_GAP = 8;
// The strip's spacing and base end padding in stylesheet.css. Layout reserves the
// New desk pill's width plus a gap on both ends, without restyling during allocation.
const STRIP_SPACING = 16;
const STRIP_PADDING = 6;
const CARD_STRIP_RAISE = 7;
// Shell 51 SwipeTracker's VELOCITY_THRESHOLD_TOUCHPAD (unaccelerated px/ms).
const SWIPE_FLING_THRESHOLD = 0.6;
// SwipeTracker's State.SCROLLING.
const SCROLLING = 1;
const OVERVIEW_OPEN_TIME = 380;
const OVERVIEW_CLOSE_TIME = 300;
const OVERVIEW_FLING_TIME = 425;
// Setup may belong to a hidden/unmapped actor. Never gate Shell's completion
// callback indefinitely on its paint or on a pending layout flag. A normal hold
// releases after 130-150 ms; this is only the safety net for one that never does.
const FIRST_FRAME_TIMEOUT = 500;
const EXIT_FIRST_FRAME_TIMEOUT = 100;
const logged = new Set();
const unit = () => St.ThemeContext.get_for_stage(global.stage).scale_factor;
const boxAt = (x, y, width, height) => new Clutter.ActorBox({x1: x, y1: y, x2: x + width, y2: y + height});
function allocateSuggest(chip, left, top, availableWidth, scale) {
    const [, natural] = chip.get_preferred_width(-1);
    const width = Math.round(Math.min(natural, availableWidth));
    const [, height] = chip.get_preferred_height(width);
    chip.allocate(boxAt(Math.round(left + (availableWidth - width) / 2), Math.round(top + 4 * scale), width, Math.round(height)));
}
const accessible = actor => {
    actor.add_accessible_state(Atk.StateType.HORIZONTAL);
    return actor;
};
function fadeHover(actor, visible) {
    actor.ease({opacity: visible ? 255 : 0, duration: motionTime(visible ? 300 : 133)});
    const transition = actor.get_transition('opacity');
    if (transition)
        setTimelineBezier(transition, 0.05, 0.7, 0.1, 1);
}

const disconnectSkipTaskbar = (workspace, window) => {
    const id = workspace._skipTaskbarSignals.get(window);
    if (id) {
        workspace._skipTaskbarSignals.delete(window);
        window.disconnect(id);
    }
};

// Stock still allocates each child. The temporary viewport must not run a layout
// manager over those children after their slots have been allocated by the box.
const ThumbnailDragLayer = GObject.registerClass(
class ThumbnailDragLayer extends St.Widget {
    _init() {
        super._init({reactive: false});
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
    }

    vfunc_get_preferred_width() { return [0, 0]; }
    vfunc_get_preferred_height() { return [0, 0]; }
    vfunc_allocate(box) { this.set_allocation(box); }
});

const CardControls = GObject.registerClass(
class CardControls extends St.Widget {
    _init() {
        super._init({reactive: false});
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const s = unit(), w = box.get_width(), h = box.get_height();
        const [ring, chip, close, suggest] = this.get_children();
        const outset = CARD_RING_OUTSET * s;
        ring.allocate(boxAt(-outset, -outset, w + 2 * outset, h + 2 * outset));
        const [, chipWidth] = chip.get_preferred_width(30 * s);
        const width = Math.min(chipWidth, Math.max(0, w - 50 * s));
        chip.allocate(boxAt(10 * s, 10 * s, width, 30 * s));
        if (suggest)
            allocateSuggest(suggest, 10 * s, 40 * s, width, s);
        close.allocate(boxAt(w - 30 * s, 10 * s, 20 * s, 20 * s));
    }
});

// Follow the stock background without contributing a preferred size to
// Workspace's BinLayout. Parent opacity multiplies the New desk button's opacity.
const CardChrome = GObject.registerClass(
class CardChrome extends St.Widget {
    _init() {
        super._init({reactive: false, opacity: 0});
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
    }

    vfunc_get_preferred_width() { return [0, 0]; }
    vfunc_get_preferred_height() { return [0, 0]; }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const s = unit(), w = box.get_width(), h = box.get_height();
        const rtl = Clutter.get_default_text_direction() === Clutter.TextDirection.RTL;
        const gap = 44 * s, size = 48 * s;
        const right = Math.round(w + gap);
        this.controls.allocate(boxAt(0, 0, w, h));
        this.add.allocate(boxAt(rtl ? -gap - size : right, Math.round((h - size) / 2), size, size));
    }
});

export class DesksOverview {
    constructor(feature, extension, settings) {
        this._feature = feature;
        this._extension = extension;
        this._settings = settings;
        this._adoptedWorkspaceSignals = new Set();
        this._thumbnailDropTargets = new Map();
        this._retired = [];
        this._half = null;
        this._snapAction = null;
        this._snapNotice = null;
        this._snapNoticeOnHidden = null;
    }

    enable() {
        this._enabled = true;
        this._deskAi = new DeskAi(this._feature, this._extension, this._settings);
        this._deskAi.enable();
        Main.sessionMode.connectObject('updated', () => {
            if (!isUserSession(Main.sessionMode) || Main.sessionMode.isLocked) {
                if (this._editing?.suggestChip)
                    this._finishRename(this._editing, false);
                if (this._half || this._snapAction) {
                    this.cancelOverviewSnap();
                    this._cancelHalfSettling();
                }
            }
        }, this);
        this._typeToSearch = this._settings.get_boolean('overview-type-to-search');
        this._inputTarget = undefined;
        this._cards = new Map();
        this._hoverCards = new Set();
        this._hoveredCard = this._focusedCard = null;
        this._hoverFrame = this._hoverSampleId = 0;
        this._dragPeek = this._releasedPeek = null;
        this._refreshPending = false;
        this._deskNames = this._feature._wmSettings.get_strv('workspace-names');
        this._workspacesOnlyOnPrimary = this._feature._mutterSettings.get_boolean('workspaces-only-on-primary');
        this._pendingCards = new Set();
        this._geometry = new Map();
        this._workAreas = new Map();
        this._thumbnailHeights = new Map();
        this._thumbnailScales = new Map();
        this._thumbnails = new Map();
        this._thumbnailMembership = new Map();
        this._thumbnailClips = new Set();
        this._thumbnailAdds = new Map();
        this._strips = new Map();
        this._names = new Map();
        this._nameHeight = NAME_HEIGHT * unit();
        this._nameMetricsDirty = true;
        this._thumbnailDrags = new Map();
        this._windowDrags = new Map();
        this._overviewSnapEnabled = this._settings.get_boolean(OVERVIEW_SNAP_KEY);
        this._deskDrag = null;
        this._deskDragFilter = Clutter.Event.add_filter(null, event => this._deskDragEvent(event));
        this._deskExits = new Map();
        this._deskEntries = new Set();
        this._removalGlides = new Set();
        this._removalCapture = null;
        this._reorderCapture = null;
        this._additionCapture = null;
        // Thumbnail and window clips share one frame budget.
        this._clips = new Map();
        this._clipsSettled = false;
        this._thumbnailClipsKept = false;
        this._halfSettling = null;
        this._clipDelay = this._clipLater = 0;
        this._clipFrame = 0;
        this._clipBatchFrame = -1;
        this._backgrounds = [];
        this._powerSaving = false;
        this._blurEnabled = this._settings.get_boolean('popup-blur-enabled');
        this._powerSaver = new PowerSaverWatch(active => {
            this._powerSaving = active;
            this._syncProgress();
        });
        this._patches = [];
        this._injections = new InjectionManager();
        this._later = this._tooltipSource = 0;
        this._tooltipOwner = null;
        this._collect = null;
        this._heldPaintId = this._heldLater = this._heldTimeout = 0;
        this._heldTransition = this._heldScrollTransition = null;
        this._hidePaintId = this._hideLater = this._hideTimeout = 0;
        this._pendingHideDone = null;
        this._instantHalfExit = false;
        this._thumbnailLater = 0;
        this._deferSetup = this._gesture = this._closing = false;
        this._fadeExitFill = this._exitScroll = false;
        this._exitScrollTarget = null;
        this._exitScrollIdle = 0;
        this._keepViews = this._enteringViews = this._preparingGesture = this._gestureScrollLocked = false;
        this._workspaceScrollOwner = null;
        this._gesturePickerOnly = this._gestureFling = false;
        this._fourFingerSwipe = null;
        this._controls = Main.overview._overview.controls;
        global.stage.connectObject('before-update', () => {
            this._clipFrame++;
        }, 'after-paint', () => {
            this._cancelHoverSample();
            this._sampleHover();
        }, this);
        this._adjustment = this._controls._stateAdjustment;
        this._scroll = this._controls._workspaceAdjustment;
        this._chrome = new St.Adjustment({actor: this._controls, lower: 0, upper: 1, value: 0});
        this._fill = new St.Adjustment({actor: this._controls, lower: 0, upper: 1, value: 1});
        this._chrome.connectObject('notify::value', () => this._syncProgress(), this);
        this._fill.connectObject('notify::value', () => this._syncProgress(), this);
        this._halfOpacity = new St.Adjustment({actor: this._controls, lower: 0, upper: 1, value: 1});
        this._halfOpacity.connectObject('notify::value', () => this._syncHalfChrome(), this);
        this._glassHosts = new Map();
        this._glassActors = new Set();
        this._glass = registerGlassProvider(update => this._syncGlass(update));
        this._tooltip = accessible(new St.Label({style_class: `${PREFIX}-tooltip`, visible: false}));
        Main.layoutManager.addTopChrome(this._tooltip);
        const feature = this;

        // ControlsManagerLayout._computeWorkspacesBoxForState: change only the
        // picker endpoint. Stock still interpolates boxes and allocates the view.
        // stock: ui/overviewControls.js ControlsManagerLayout
        this._patch(Object.getPrototypeOf(this._controls.layout_manager), '_computeWorkspacesBoxForState', original => function (state, ...args) {
            return state === 1 ? feature.cardGeometry(Main.layoutManager.primaryIndex).box.copy() : original.call(this, state, ...args);
        });
        // SecondaryMonitorDisplay._getWorkspacesBoxForState: the same endpoint,
        // relative to its work-area MonitorConstraint.
        this._patch(SecondaryMonitorDisplay.prototype, '_getWorkspacesBoxForState', original => function (state, ...args) {
            return state === 1 ? feature.cardGeometry(this._monitorIndex).box.copy() : original.call(this, state, ...args);
        });
        // WorkspaceLayout preferred sizes: ease from the desktop work-area aspect
        // to the monitor aspect in the picker, then back for the app-grid strip.
        for (const axis of ['width', 'height']) {
            this._patch(WorkspaceLayout.prototype, `vfunc_get_preferred_${axis}`, original => function (container, constraint) {
                if (constraint < 0)
                    return original.call(this, container, constraint);
                const monitor = Main.layoutManager.monitors[this._monitorIndex];
                const p = Math.max(0, 1 - Math.abs(feature._adjustment.value - 1));
                const aspect = this._workarea.width / this._workarea.height * (1 - p) + monitor.width / monitor.height * p;
                return [0, axis === 'width' ? constraint * aspect : constraint / aspect];
            });
        }
        // WorkspacesView._getSpacing: keep GNOME's neighbor placement/scrolling.
        this._patch(WorkspacesView.prototype, '_getSpacing', original => function (box, fitMode, vertical) {
            if (fitMode !== 0 || vertical)
                return original.call(this, box, fitMode, vertical);
            const p = Math.clamp(feature._adjustment.value, 0, 1);
            const monitor = Main.layoutManager.monitors[this._monitorIndex];
            const area = feature._workArea(this._monitorIndex);
            const aspect = area.width / area.height * (1 - p) + monitor.width / monitor.height * p;
            const outerWidth = box.get_height() * aspect;
            const cardWidth = (box.get_height() - 24 * unit() * p) * aspect;
            // _getSpacing measures outer workspace boxes. Compensate the C
            // background's 12px inset; equally sized cards keep the same 44px
            // painted gap as the former active/0.94-neighbor pair.
            return 44 * unit() - outerWidth + cardWidth;
        });
        // Applies to the primary view and SecondaryMonitorDisplay's WorkspacesView.
        // ExtraWorkspaceView's single stationary card already stays at scale 1.
        this._patch(WorkspacesView.prototype, '_updateWorkspacesState', original => function (...args) {
            const owned = new Map();
            for (const card of this._workspaces) {
                if (!feature._ownsCardScale(card))
                    continue;
                // Stock's setter would replace an implicit scale transition even
                // if we restored its current value afterwards. Suppress just that
                // setter while stock updates stateAdjustment, then restore it.
                owned.set(card, Object.getOwnPropertyDescriptor(card, 'set_scale'));
                // stock: ui/workspace.js Workspace
                card.set_scale = () => {};
            }
            let result;
            try {
                result = original.apply(this, args);
            } finally {
                for (const [card, descriptor] of owned) {
                    if (descriptor)
                        Object.defineProperty(card, 'set_scale', descriptor);
                    else
                        delete card.set_scale;
                }
            }
            for (const card of this._workspaces) {
                if (!owned.has(card))
                    card.set_scale(1, 1);
            }
            return result;
        });
        // ThumbnailsBox._updateShouldShow: all creation, activation and DND stay stock.
        this._patch(ThumbnailsBox.prototype, '_updateShouldShow', () => function () {
            feature._styleThumbnails(this);
            if (!this._shouldShow) {
                this._shouldShow = true;
                this.notify('should-show');
            }
        });
        this._patch(ThumbnailsBox.prototype, 'addThumbnails', original => function (start, count) {
            feature._cancelDeskDrag(true);
            const capture = feature._additionCapture;
            const result = original.call(this, start, count);
            const box = capture?.boxes.get(this);
            if (box) {
                for (const thumbnail of this._thumbnails) {
                    if (thumbnail.state !== ThumbnailState.NEW)
                        continue;
                    this._setThumbnailState(thumbnail, ThumbnailState.NORMAL);
                    thumbnail.collapse_fraction = 0;
                    box.newThumbnails.push(thumbnail);
                }
            }
            feature._invalidateThumbnails(this);
            if (!feature._ensuringThumbnails)
                feature._syncNames(this);
            return result;
        });
        this._patch(ThumbnailsBox.prototype, 'vfunc_get_preferred_width', original => function (forHeight) {
            const [minimum, natural] = original.call(this, forHeight);
            if (!feature._thumbnails.has(this) || !this._porthole)
                return [minimum, natural];
            const padding = feature._thumbnailPadding(this);
            return [minimum + 2 * padding, natural + 2 * padding];
        });
        // Keep the full-size height when many desks shrink the thumbnails, so the ones
        // centered in that band (_centreThumbnails) stay inside the box and clickable.
        this._patch(ThumbnailsBox.prototype, 'vfunc_get_preferred_height', original => function (forWidth) {
            const padding = feature._thumbnails.has(this) && this._porthole ? feature._thumbnailPadding(this, forWidth) : 0;
            const [minimum, natural] = original.call(this, forWidth < 0 ? forWidth : Math.max(0, forWidth - 2 * padding));
            if (!feature._thumbnails.has(this) || !this._porthole)
                return [minimum, natural];
            const full = this.get_theme_node().adjust_preferred_height(
                Math.round(this._porthole.height * this._maxThumbnailScale), 0)[0];
            return [Math.max(minimum, full), Math.max(natural, full)];
        });
        this._patch(ThumbnailsBox.prototype, 'vfunc_allocate', original => function (box) {
            const strip = feature._strips.get(this);
            // Too many desks for the width: stock lays them out at the minimum width in a
            // wider box, then the strip scrolls them through its content box.
            const wide = strip ? feature._stripLayoutBox(this, box, strip) : box;
            original.call(this, wide);
            if (wide !== box)
                this.set_allocation(box);
            feature._centreThumbnails(this, box, strip);
            const s = unit();
            const budget = NAME_OUTSET * s;
            const editor = feature._editing?.thumbnail;
            const widths = this._thumbnails.map(thumbnail => {
                const data = feature._names.get(thumbnail);
                const {x1, x2} = thumbnail.allocation;
                const card = Math.round(x2 - x1);
                const pill = data ? deskNameWidth(card, data.row.textWidth, data.growth.value, s, NAME_OUTSET) : 0;
                const outset = thumbnail === editor ? budget : Math.max(0, (pill - card) / 2);
                return {card, pill, outset};
            });
            for (const [index, thumbnail] of this._thumbnails.entries()) {
                const data = feature._names.get(thumbnail);
                if (!data)
                    continue;
                const {x1, x2, y1, y2} = thumbnail.allocation;
                const ring = data.drop.get_theme_node();
                data.drop.allocate(new Clutter.ActorBox({
                    x1: Math.round(x1 - ring.get_border_width(St.Side.LEFT)),
                    y1: Math.round(y1 - ring.get_border_width(St.Side.TOP)),
                    x2: Math.round(x2 + ring.get_border_width(St.Side.RIGHT)),
                    y2: Math.round(y2 + ring.get_border_width(St.Side.BOTTOM)),
                }));
                // Adjacent pills share the strip's expansion budget when both
                // reach beyond their cards.
                const {card, pill, outset} = widths[index];
                const neighbor = Math.max(widths[index - 1]?.outset ?? 0, widths[index + 1]?.outset ?? 0);
                let pillWidth = pill;
                if (editor && (editor === this._thumbnails[index - 1] || editor === this._thumbnails[index + 1]))
                    pillWidth = Math.min(pill, card);
                else if (outset + neighbor > budget)
                    pillWidth = Math.min(pill, card + 2 * Math.floor(budget * outset / (outset + neighbor)));
                data.row.pillWidth = pillWidth;
                const width = thumbnail === editor ? card + 2 * budget : Math.max(card, pillWidth);
                data.button.allocate(boxAt(Math.round((x1 + x2 - width) / 2),
                    Math.round(y2 + NAME_GAP * s), width, feature._nameHeight));
                if (data.suggestChip)
                    allocateSuggest(data.suggestChip, (x1 + x2 - width - 24 * s) / 2,
                        y2 + NAME_GAP * s + feature._nameHeight, width + 24 * s, s);
                const rtl = Clutter.get_default_text_direction() === Clutter.TextDirection.RTL;
                const closeX = rtl ? x1 + 4 * s : x2 - (THUMBNAIL_CLOSE + 4) * s;
                data.close.allocate(boxAt(closeX, y1 + 4 * s, THUMBNAIL_CLOSE * s, THUMBNAIL_CLOSE * s));
                data.merge.allocate(boxAt(closeX + (rtl ? 1 : -1) * (THUMBNAIL_CLOSE + 4) * s,
                    y1 + 4 * s, THUMBNAIL_CLOSE * s, THUMBNAIL_CLOSE * s));
            }
            const add = feature._thumbnailAdds.get(this);
            const ends = this._thumbnails.map(thumbnail => thumbnail.allocation);
            if (add && ends.length) {
                const rtl = Clutter.get_default_text_direction() === Clutter.TextDirection.RTL;
                const spacing = this.get_theme_node().get_length('spacing');
                const height = Math.round(ends[0].y2 - ends[0].y1);
                const width = Math.round(height * THUMBNAIL_ADD_RATIO);
                let x = rtl ? Math.min(...ends.map(a => a.x1)) - spacing - width
                    : Math.max(...ends.map(a => a.x2)) + spacing;
                if (strip?.viewport)
                    x = strip.viewport[1] + (ARROW_SIZE + ARROW_GAP) * s + spacing;
                add.allocate(boxAt(Math.round(x), Math.round(ends[0].y1), width, height));
            } else if (add) {
                // Stock returns early with no thumbnails (the overview hiding). A relayout
                // queued on the button then would warn on every frame until it's allocated.
                add.allocate(boxAt(0, 0, 0, 0));
            }
            if (strip)
                feature._clipStrip(this, strip);
        });
        this._patch(ThumbnailsBox.prototype, 'handleDragOver', original => function (source, ...args) {
            const result = original.call(this, source, ...args);
            const accepted = result === DND.DragMotionResult.MOVE_DROP || result === DND.DragMotionResult.COPY_DROP;
            // A queued hover can run during snap back, after _endDrag() cleared the ring.
            // Stock offers cross-monitor moves for windows already on every desk.
            const thumbnail = accepted && !this._dragCancelled && !feature._closing && this._dropWorkspace !== -1 &&
                !source.metaWindow?.is_on_all_workspaces() ? this._thumbnails[this._dropWorkspace] : null;
            feature._setThumbnailDrop(this, feature._names.get(thumbnail)?.drop);
            return result;
        });
        this._patch(ThumbnailsBox.prototype, 'acceptDrop', original => function (...args) {
            feature._setThumbnailDrop(this);
            return original.apply(this, args);
        });
        this._patch(ThumbnailsBox.prototype, '_onLeave', original => function (...args) {
            feature._setThumbnailDrop(this);
            return original.apply(this, args);
        });
        this._patch(ThumbnailsBox.prototype, '_endDrag', original => function (...args) {
            feature._setThumbnailDrop(this);
            return original.apply(this, args);
        });
        this._patch(ThumbnailsBox.prototype, '_activateThumbnailAtPoint', original => function (x, y, time) {
            if (feature._deskDrag?.started)
                return;
            const viewport = feature._strips.get(this)?.viewport;
            if (y > this._thumbnails[0]?.allocation.y2 || feature._thumbnailButtonAt(this, x, y) ||
                (viewport && (x < viewport[0] || x > viewport[1])))
                return;
            return original.call(this, x, y, time);
        });
        this._patch(ThumbnailsBox.prototype, 'removeThumbnails', original => function (start, count) {
            feature._setThumbnailDrop(this);
            feature._cancelDeskDrag(true);
            feature._invalidateThumbnails(this);
            const capture = feature._removalCapture;
            if (!capture || count !== 1)
                return original.call(this, start, count);
            const box = capture.boxes.get(this);
            if (box)
                box.removedIndex = start;
            let position = 0;
            for (let i = 0; i < this._thumbnails.length; i++) {
                const thumbnail = this._thumbnails[i];
                if (thumbnail.state > ThumbnailState.NORMAL)
                    continue;
                if (position++ !== start)
                    continue;
                thumbnail.workspaceRemoved();
                this._stateCounts[thumbnail.state]--;
                this._thumbnails.splice(i, 1);
                thumbnail.destroy();
                break;
            }
            this.queue_relayout();
            this._queueUpdateStates();
        });
        for (const method of ['_createThumbnails', '_destroyThumbnails']) {
            this._patch(ThumbnailsBox.prototype, method, original => function (...args) {
                const hasThumbnails = this._thumbnails.length > 0;
                if (hasThumbnails === (method === '_destroyThumbnails')) {
                    // The primary box's monitors-changed handler runs before ours.
                    if (hasThumbnails && !feature._ensuringThumbnails && feature._prebuilt?.thumbnails === this) {
                        feature._invalidatePrebuild();
                        return;
                    }
                    feature._cancelDeskDrag(true);
                    feature._invalidateThumbnails(this);
                }
                return original.apply(this, args);
            });
        }
        // WorkspaceThumbnail._init: round its stock wallpaper and clones together.
        this._patch(WorkspaceThumbnail.prototype, '_init', original => function (...args) {
            original.apply(this, args);
            feature._clipThumbnail(this);
        });
        this._patch(Workspace.prototype, '_doAddWindow', original => function (window) {
            // Stock can replace the handler when skip-taskbar changes and the clone returns.
            const id = this._skipTaskbarSignals.get(window);
            original.call(this, window);
            const current = this._skipTaskbarSignals.get(window);
            if (id && current && id !== current)
                window.disconnect(id);
        });
        this._patch(Workspace.prototype, '_windowRemoved', original => function (workspace, window) {
            disconnectSkipTaskbar(this, window);
            original.call(this, workspace, window);
        });
        this._patch(Workspace.prototype, '_windowLeftMonitor', original => function (display, monitor, window) {
            if (monitor === this.monitorIndex)
                disconnectSkipTaskbar(this, window);
            original.call(this, display, monitor, window);
        });
        this._patch(ThumbnailWindowClone.prototype, '_init', original => function (...args) {
            original.apply(this, args);
            feature._inhibitThumbnailDrag(this);
        });
        this._patch(WindowPreview.prototype, '_init', original => function (...args) {
            const result = original.apply(this, args);
            feature._trackWindowDrag(this);
            return result;
        });
        this._patch(Workspace.prototype, 'handleDragOver', original => function (source, ...args) {
            if (this.metaWorkspace && !this.metaWorkspace.active && source.metaWindow?.is_on_all_workspaces()) {
                const drag = feature._windowDrags.get(source)?.drag;
                if (drag)
                    drag.refused = true;
                return DND.DragMotionResult.NO_DROP;
            }
            return original.call(this, source, ...args);
        });
        this._patch(Workspace.prototype, 'acceptDrop', original => function (source, ...args) {
            if (this.metaWorkspace && !this.metaWorkspace.active && source.metaWindow?.is_on_all_workspaces())
                return false;
            return original.call(this, source, ...args);
        });
        // ControlsManager._getThumbnailsBoxParams: slide in with the state adjustment.
        // stock: ui/overviewControls.js ControlsManager
        this._patch(this._controls, '_getThumbnailsBoxParams', original => function () {
            const index = Main.layoutManager.primaryIndex;
            if (!Main.layoutManager.monitors[index])
                return [0, 1, 0];
            const raise = feature._thumbnailRaise(index);
            if (feature._appGridActive()) {
                const params = original.call(this);
                params[2] -= raise;
                return params;
            }
            const p = Math.clamp(feature._adjustment.value, 0, 1);
            // Opacity zero makes stock hide/collapse the strip and skips its
            // clone/clip paints. Warm it at 1/255 in the held setup instead.
            const opening = feature._adjustment.get_transition('value')?.get_interval().peek_final_value() === 1;
            return [Math.max(255 * p, opening ? 1 : 0), 1,
                feature._heldTransition ? -raise : -raise - (feature._thumbnailHeight(index) + 24 * unit()) * (1 - p)];
        });
        // SecondaryMonitorDisplay._getThumbnailParamsForState: stock interpolates it.
        this._patch(SecondaryMonitorDisplay.prototype, '_getThumbnailParamsForState', original => function (state) {
            const opening = feature._adjustment.get_transition('value')?.get_interval().peek_final_value() === 1;
            return state === 0 ? {opacity: opening ? 1 : 0, scale: 1} : original.call(this, state);
        });
        this._patch(SecondaryMonitorDisplay.prototype, '_updateThumbnailParams', original => function (...args) {
            const result = original.apply(this, args);
            feature._hideHalfStrip(this._thumbnails);
            return result;
        });
        // WorkspacesView._updateVisibility: attach only previously unseen cards,
        // after stock populates the list. This dynamic call also reaches existing
        // views whose count-change handler was bound before enable. Leave all
        // stock visibility decisions intact, and avoid sharing Workspace._init
        // with workspaceCorners' independent injection manager.
        this._patch(WorkspacesView.prototype, '_updateVisibility', original => function (...args) {
            const result = original.apply(this, args);
            for (const workspace of this._workspaces)
                feature._queueCard(workspace);
            return result;
        });
        // ExtraWorkspaceView._init: the stationary secondary-monitor workspace.
        this._patch(ExtraWorkspaceView.prototype, '_init', original => function (...args) {
            original.apply(this, args);
            feature._queueCard(this._workspace);
        });
        // Workspace.vfunc_get_focus_chain: include the added controls alongside
        // stock window previews, so Tab can reach the chip and New desk.
        this._patch(Workspace.prototype, 'vfunc_get_focus_chain', original => function () {
            const data = feature._cards.get(this);
            const chain = original.call(this);
            if (feature._half && feature._half.monitor === this.monitorIndex)
                return feature._isHalfWorkspace(this) ? chain : [];
            return data ? [data.chrome, ...chain] : chain;
        });
        this._patch(Workspace.prototype, 'vfunc_navigate_focus', original => function (from, direction) {
            if (feature._half && feature._half.monitor === this.monitorIndex)
                return feature._isHalfWorkspace(this) && feature._navigateHalfWorkspace(this, from, direction);
            return original.call(this, from, direction);
        });
        this._patch(WorkspacesDisplay.prototype, 'vfunc_navigate_focus', original => function (from, direction) {
            if (feature._half)
                return feature._halfWorkspace()?.navigate_focus(from, direction, false) ?? false;
            return original.call(this, from, direction);
        });
        // StWidget's key_focus_in/out only toggle :focus, which no rule styles on
        // these two containers. The flip re-keys the theme node of every mapped
        // widget below them (~3 ms per node St hasn't interned) on each
        // pushModal/popModal, e.g. window DND, and at the end of every open.
        this._patch(WorkspacesDisplay.prototype, 'vfunc_key_focus_in', () => function () {
            // No chain-up; the stock key_focus_out still drops a :focus set earlier.
        });
        // ControlsManager.vfunc_key_focus_in, minus the chain-up.
        this._patch(ControlsManager.prototype, 'vfunc_key_focus_in', () => function () {
            this.navigate_focus(null, St.DirectionType.TAB_FORWARD, false);
        });
        const focus = global.stage.key_focus;
        if (focus === this._controls || focus === this._controls._workspacesDisplay)
            focus.remove_style_pseudo_class('focus');
        // The controls own the focus group when focus is on the display itself.
        this._patch(ControlsManager.prototype, 'vfunc_navigate_focus', original => function (from, direction) {
            if (feature._half && from === this._workspacesDisplay)
                return this._workspacesDisplay.navigate_focus(from, direction, false);
            return original.call(this, from, direction);
        });
        // Workspace._shouldLeaveOverview: clicking any card exits into that desk.
        this._patch(Workspace.prototype, '_shouldLeaveOverview', original => function () {
            if (feature._isHalfWorkspace(this))
                return true;
            const leave = feature._adjustment.value === 1 || original.call(this);
            if (leave && !feature._half && this.metaWorkspace && !this.metaWorkspace.active) {
                // Overview.hide() declines Ctrl+button events after the desk activates.
                const event = Clutter.get_current_event();
                const type = event?.type();
                if ((type === Clutter.EventType.BUTTON_PRESS || type === Clutter.EventType.BUTTON_RELEASE) &&
                    (event.get_state() & Clutter.ModifierType.CONTROL_MASK))
                    return leave;
                feature._clearExitScroll();
                feature._exitScroll = true;
                feature._exitScrollIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                    feature._exitScrollIdle = 0;
                    feature._clearExitScroll();
                    return GLib.SOURCE_REMOVE;
                });
            }
            return leave;
        });
        this._patch(Workspace.prototype, '_onCloneSelected', original => function (preview, time) {
            if (feature._pickHalfWindow(this, preview, time))
                return;
            return original.call(this, preview, time);
        });
        // Keep stock key navigation; route typing to the drawer when enabled.
        // _syncSearch keeps stock's interceptor when the drawer isn't in use.
        // stock: ui/searchController.js SearchController
        this._patch(this._controls._searchController, '_onStageKeyPress', original => function (...args) {
            if (feature._half)
                return original.apply(this, args);
            if (feature._useDrawerSearch()) {
                if (feature._editing || feature._textEntryFocused())
                    return Clutter.EVENT_PROPAGATE;
                const event = Clutter.get_current_event();
                const drawer = feature._extension._features?.get('app-drawer');
                if (drawer?._enabled && event?.type() === Clutter.EventType.KEY_PRESS &&
                    Main.overview.visibleTarget && Main.overview._shown && !feature._closing && Main.modalCount <= 1 &&
                    !Main.overview._inWindowDrag && !Main.overview._inItemDrag && !Main.overview._inXdndDrag &&
                    !feature._gesture && !feature._adjustment.gestureInProgress &&
                    !feature._controls._workspacesDisplay._gestureActive &&
                    !(event.get_state() & (Clutter.ModifierType.CONTROL_MASK | Clutter.ModifierType.MOD1_MASK |
                        Clutter.ModifierType.SUPER_MASK | Clutter.ModifierType.MOD4_MASK))) {
                    // GJS exposes gunichar as a string, already translated by the layout.
                    const text = event.get_key_unicode();
                    if (text && GLib.unichar_isgraph(text) && drawer.openWithQuery(text))
                        return Clutter.EVENT_STOP;
                }
            }
            if (feature._appGridActive())
                return original.apply(this, args);
            if (feature._editing)
                return Clutter.EVENT_PROPAGATE;
            const symbol = this._stageKeyController.get_key()[1];
            const character = Clutter.keysym_to_unicode(symbol);
            if (character >= 32 && character !== 127)
                return Clutter.EVENT_STOP;
            return original.apply(this, args);
        });
        // Finish the previous hand-off before stock examines _shown/_visible.
        // Patch the prototype: the taskbar has its own hide() instance wrapper.
        for (const name of ['show', 'hide']) {
            this._patch(Object.getPrototypeOf(Main.overview), name, original => function (...args) {
                feature._finishHide();
                // Stock hide() waits for _showDone while an open is in progress.
                // Let that callback run even if first-frame setup never settles.
                if (name === 'hide' && !feature._heldScrollTransition)
                    feature._releaseFirstFrame();
                if (name === 'hide' && feature._instantHalfExit && this._shownState === 'SHOWING')
                    feature._adjustment.remove_transition('value');
                if (name === 'show' && feature._landingHalf)
                    feature._clearHalfSession();
                const half = name === 'show' ? feature._half : null;
                if (half) {
                    args = [1];
                    if (feature._snapTrace?.desktop)
                        feature._traceOverviewShow();
                }
                const result = original.apply(this, args);
                // Stock ignores Ctrl+click on hide. A confirmed split still exits.
                if (name === 'hide' && (feature._instantHalfExit || feature._snapAction?.finishExit) &&
                    this.visibleTarget && this._shown) {
                    this._shown = false;
                    this._animateNotVisible();
                    this._syncGrab();
                }
                if (this.visibleTarget)
                    feature._ensureThumbnails();
                else if (half && feature._half === half && !half.cancelLanding)
                    feature._clearHalfSession(); // Stock can refuse the grab without emitting hidden.
                return result;
            });
        }
        this._patch(Object.getPrototypeOf(Main.overview), '_changeShownState', original => function (state) {
            // A swipe out of SHOWN doesn't pass through stock _animateNotVisible.
            // Keep hide()/grab bookkeeping in the same state as a timed exit.
            if (state === 'HIDING' && this._visible && feature._adjustment.gestureInProgress)
                this._animationInProgress = true;
            // A swipe can end at zero without ever delivering nonzero progress.
            // Stock's bound _gestureEnd still requests HIDING in that case.
            if (state === this._shownState || state === 'HIDING' && this._shownState === 'HIDDEN' &&
                !this._shown && !this._visible && feature._adjustment.gestureInProgress)
                return;
            const result = original.call(this, state);
            if (state !== 'HIDING')
                feature._finishHide();
            return result;
        });
        this._patch(Object.getPrototypeOf(Main.overview), '_showDone', original => function (...args) {
            if (this._shownState === 'SHOWING' || this._shownState === 'SHOWN')
                return original.apply(this, args);
        });
        // The timeline reaches zero before layout/paint. Paint that final clone
        // once before stock hands over to the real windows.
        this._patch(Object.getPrototypeOf(Main.overview), '_hideDone', original => function (...args) {
            if (this._shownState !== 'HIDING') {
                if (this._shownState === 'HIDDEN' && !this._visible && !this._animationInProgress)
                    Main.panel.style = null;
                return;
            }
            if (feature._pendingHideDone)
                return;
            const settings = St.Settings.get();
            // A timed hide's onStopped runs inside gestureBegin. Complete that
            // hand-off before preparing new views. A zero-duration gesture END
            // still needs its final clone painted, even while _gesture is true.
            // Stock captured swipe progress before stopping the ease, but has
            // not set gestureInProgress yet. Settle this hide before unmap's
            // synchronous layout looks up a box by the fractional state.
            if (feature._preparingGesture && !feature._adjustment.get_transition('value') &&
                !Number.isInteger(feature._adjustment.value))
                feature._adjustment.value = 0;
            if (feature._instantHalfExit || feature._preparingGesture || !settings.enable_animations || settings.reducedMotion === St.ReducedMotion.REDUCE ||
                settings.slow_down_factor <= 0 || !Main.layoutManager.monitors.length)
                return original.apply(this, args);
            const pending = {complete: () => original.apply(this, args)};
            feature._pendingHideDone = pending;
            feature._hidePaintId = global.stage.connect('after-paint', () => {
                if (feature._pendingHideDone !== pending)
                    return;
                global.stage.disconnect(feature._hidePaintId);
                feature._hidePaintId = 0;
                feature._hideLater = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
                    if (feature._pendingHideDone !== pending)
                        return GLib.SOURCE_REMOVE;
                    feature._hideLater = 0;
                    feature._finishHide(pending);
                    return GLib.SOURCE_REMOVE;
                });
            });
            feature._hideTimeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 100, () => {
                if (feature._pendingHideDone !== pending)
                    return GLib.SOURCE_REMOVE;
                feature._hideTimeout = 0;
                feature._finishHide(pending);
                return GLib.SOURCE_REMOVE;
            });
            global.stage.queue_redraw();
        });
        // ControlsManager.prepareToEnterOverview rebuilds the stock workspaces.
        // Defer chrome only within a timed open's synchronous construction, never
        // for standalone workspaces, live additions or finger-driven opens.
        // stock: ui/overviewControls.js ControlsManager
        this._patch(this._controls, 'prepareToEnterOverview', original => function (...args) {
            const previous = feature._deferSetup;
            feature._deferSetup = !feature._prebuilt && !feature._gesture && !feature._adjustment.gestureInProgress &&
                feature._adjustment.value === 0 && St.Settings.get().enable_animations &&
                St.Settings.get().slow_down_factor > 0;
            if (feature._deferSetup)
                feature._feature._windows?.deferHeaders();
            else
                feature._feature._windows?.finishHeaders();
            try {
                return original.apply(this, args);
            } finally {
                feature._deferSetup = previous;
                // Stock preparation can create secondary strips. Validate them
                // here so showing can reuse the current generations.
                feature._ensureThumbnails();
                feature._syncHalfChrome();
            }
        });
        // stock: ui/overviewControls.js ControlsManager
        this._patch(this._controls, '_updateThumbnailsBox', original => function (animate = false) {
            // Visibility updates can follow a stock destroy without another show.
            // Validate the dirty generation before stock lays out the first frame.
            if (!feature._deferSetup && (Main.overview.visibleTarget || feature._gesture))
                feature._ensureThumbnails();
            const box = this._thumbnailsBox;
            if (animate || this._searchController.searchActive || feature._appGridActive() || feature._half) {
                const result = original.call(this, animate);
                feature._hideHalfStrip(box);
                return result;
            }
            // Stock resets opacity to zero and starts an ease even on a regular
            // picker tick. Keep the strip expanded and apply each target once.
            const [opacity, scale, translationY] = this._getThumbnailsBoxParams();
            const visible = box.shouldShow && opacity !== 0;
            box.save_easing_state();
            box.set_easing_duration(0);
            try {
                for (const [property, value] of Object.entries({
                    opacity: Math.trunc(opacity), scale_x: scale, scale_y: scale, translation_y: translationY,
                })) {
                    box.remove_transition(property.replace('_', '-'));
                    if (box[property] !== value)
                        box[property] = value;
                }
                if (box.visible !== visible)
                    box.visible = visible;
                const expanded = visible ? 1 : 0;
                if (box.expandFraction !== expanded)
                    box.expandFraction = expanded;
            } finally {
                box.restore_easing_state();
            }
        });
        // stock: ui/overviewControls.js ControlsManager
        this._patch(this._controls, '_onShowAppsButtonToggled', original => function (...args) {
            if (!feature._half)
                return original.apply(this, args);
            if (this.dash.showAppsButton.checked)
                this.dash.showAppsButton.checked = false;
            return undefined;
        });
        // ControlsManager.gestureBegin/Progress/End: retain stock finger tracking,
        // including downward swipes from the picker. A stock-dock swipe keeps 2.
        // Stock prepareToEnterOverview also resets search when a gesture begins.
        // stock: ui/overviewControls.js ControlsManager
        this._patch(this._controls, 'gestureBegin', original => function (tracker) {
            if (feature._landingHalf)
                feature._clearHalfSession();
            if (feature._half)
                return;
            feature._finishHide();
            feature._stopClips();
            // Stock must be able to stop the exit and run its hide callback.
            feature._releaseFirstFrame(Boolean(feature._heldScrollTransition));
            feature._keepViews = feature._canKeepViews();
            feature._gesture = true;
            feature._gestureFling = false;
            try {
                feature._hideChrome();
                feature._gesturePickerOnly = feature._adjustment.value <= 1;
                feature._preparingGesture = true;
                feature._lockWorkspaceScroll();
                const proxy = feature._gesturePickerOnly ? {confirmSwipe: (distance, points, progress, cancel) =>
                    tracker.confirmSwipe(distance, points.filter(p => p <= 1), Math.min(progress, 1), Math.min(cancel, 1))} : tracker;
                return original.call(this, proxy);
            } finally {
                feature._keepViews = feature._preparingGesture = false;
            }
        });
        // stock: ui/overviewControls.js ControlsManager
        this._patch(this._controls, 'gestureProgress', original => function (progress) {
            return original.call(this, feature._gesturePickerOnly ? Math.min(progress, 1) : progress);
        });
        // stock: ui/overviewControls.js ControlsManager
        this._patch(this._controls, 'gestureEnd', original => function (target, duration, onComplete) {
            const owner = feature._workspaceScrollOwner;
            let ending = true, completed = false;
            // Recognition has ended. The opening clock and horizontal scroll can
            // now run independently; exits still own the final painted frame.
            if (target >= 1)
                feature._gestureScrollLocked = false;
            const unlock = () => {
                // An older opening's completion must not unlock a newer swipe.
                if (feature._enabled && feature._workspaceScrollOwner === owner &&
                    !feature._gesture && !feature._adjustment.gestureInProgress &&
                    (target !== 0 || !Main.overview.visible))
                    feature._gestureScrollLocked = false;
            };
            const complete = () => {
                completed = true;
                if (!ending)
                    unlock();
                onComplete?.();
            };
            try {
                if (!feature._gesturePickerOnly)
                    return original.call(this, target, duration, complete);
                target = Math.min(target, 1);
                const settleTime = target === 0 ? OVERVIEW_CLOSE_TIME :
                    feature._gestureFling ? OVERVIEW_FLING_TIME : OVERVIEW_OPEN_TIME;
                const result = original.call(this, target, duration === 0 ? 0 : motionTime(settleTime), complete);
                const transition = feature._adjustment.get_transition('value');
                if (transition)
                    setTimelineBezier(transition, 0.2, 0, 0, 1);
                return result;
            } finally {
                feature._gesture = feature._gesturePickerOnly = feature._gestureFling = false;
                ending = false;
                // An unmapped adjustment completes inline, before stock clears
                // gestureInProgress and before this finally clears _gesture.
                if (completed)
                    unlock();
                feature._settleChrome();
            }
        });
        // Shell 51 connects Overview's bound _gestureEnd first, at construction.
        // Capture that first end handler while installing the patch, before our
        // Workspace Wall connects (also works when desks is toggled after it).
        // A desktop swipe that never shows Overview must skip HIDDEN -> HIDING,
        // but still emit end so Workspace Wall and other listeners can settle.
        // stock: ui/swipeTracker.js SwipeTracker
        this._patch(Main.overview._swipeTracker, '_endGesture', original => {
            const stockEndId = GObject.signal_handler_find(Main.overview._swipeTracker, {signalId: 'end'});
            if (!stockEndId)
                throw new Error('Desks: cannot identify the stock overview end handler');
            return function (velocity, distance, isTouchpad) {
                if (this._state === SCROLLING && Main.overview._shownState === 'HIDDEN' &&
                    this._getEndProgress(velocity, distance, isTouchpad) === 0) {
                    this._reset();
                    const result = feature._controls.gestureEnd(0, 0);
                    // gestureEnd prepares the display to leave even though its
                    // overview group never mapped. Complete that hide lifecycle:
                    // otherwise _leavingOverview keeps its swipe tracker disabled
                    // on the next open (there is no normal hide to reset it).
                    feature._controls._workspacesDisplay.hide();
                    const box = feature._controls._thumbnailsBox;
                    box._unqueueUpdateStates();
                    box._destroyThumbnails();
                    GObject.signal_handler_block(this, stockEndId);
                    try {
                        this.emit('end', 0, 0);
                    } finally {
                        GObject.signal_handler_unblock(this, stockEndId);
                    }
                    feature._prebuildWarmup.queue();
                    return result;
                }
                return original.call(this, velocity, distance, isTouchpad);
            };
        });
        // SwipeTracker._getEndProgress runs before _reset and the overview's end
        // signal. Choose here so Overview._gestureEnd selects the matching
        // show/hide callback; changing only ControlsManager's target is too late.
        // stock: ui/swipeTracker.js SwipeTracker
        this._patch(Main.overview._swipeTracker, '_getEndProgress', original => function (velocity, distance, isTouchpad) {
            if (!isTouchpad || !feature._gesturePickerOnly)
                return original.call(this, velocity, distance, isTouchpad);
            feature._gestureFling = !this._cancelled && velocity >= SWIPE_FLING_THRESHOLD;
            if (this._cancelled)
                return this._cancelProgress;
            return feature._gestureFling || this._progress >= 0.5 ? 1 : 0;
        });
        // TouchpadSwipeGesture._handleEvent accepts >=3 fingers and is already
        // bound on the stage. Filter before it, using its 16px direction threshold,
        // so four-finger vertical input never begins an overview gesture.
        // No stage: pointer events over clients have no actor stage (AGENTS.md).
        this._swipeFilter = Clutter.Event.add_filter(null, event => {
            const type = event.type();
            if (type === Clutter.EventType.MOTION || type === Clutter.EventType.ENTER || type === Clutter.EventType.LEAVE)
                this._queueHoverSample();
            return this._filterSwipe(event);
        });
        // stock: ui/overviewControls.js OverviewAdjustment
        this._wrapStateEase('ease');
        // ControlsManager.runStartupAnimation calls easeAsync, not ease.
        // stock: ui/overviewControls.js OverviewAdjustment
        this._wrapStateEase('easeAsync');
        // WorkspacesView._scrollToActive and WorkspacesDisplay._activeWorkspaceChanged
        // share this adjustment. _switchWorkspaceEnd uses it too: preserve its
        // velocity-derived duration while the display is in a touch gesture.
        // stock: gi://St Adjustment
        this._patch(this._scroll, 'ease', original => function (target, params) {
            const exit = feature._exitScroll || feature._exitScrollTarget === target || Main.overview._shownState === 'HIDING';
            // Stock's display and views can all ease to the same target in the
            // activation signal, before hide() runs. Keep them on the same clock.
            if (feature._exitScroll && feature._exitScrollIdle)
                feature._exitScrollTarget = target;
            feature._exitScroll = false;
            // View construction/endTouchGesture can request a no-op scroll ease
            // during vertical motion. Complete its bookkeeping synchronously.
            if (feature._workspaceScrollLocked)
                return original.call(this, global.workspace_manager.get_active_workspace_index(), {...params, duration: 0});
            if (target !== this.value)
                feature._releaseFirstFrame();
            feature._stopClips(feature._thumbnailClipsAtRest());
            const display = feature._controls._workspacesDisplay;
            const appGrid = feature._appGridActive();
            const timed = !appGrid && (exit || Main.overview.visible && !display._gestureActive);
            const timing = {};
            if (exit && appGrid) {
                // Match ControlsManager.animateFromOverview(), which runs after desk activation.
                timing.duration = STOCK_OVERVIEW_ANIMATION_TIME;
                timing.mode = Clutter.AnimationMode.EASE_OUT_QUAD;
            } else if (timed) {
                timing.duration = exit ? motionTime(OVERVIEW_CLOSE_TIME) : DESK_SCROLL_TIME;
            }
            const onStopped = params.onStopped;
            const result = original.call(this, target, {...params, ...timing,
                onStopped: finished => {
                    onStopped?.(finished);
                    if (feature._enabled) {
                        feature._queueRefresh();
                        feature._syncClips();
                    }
                }});
            if (timed) {
                const transition = this.get_transition('value');
                if (transition)
                    setTimelineBezier(transition, 0.2, 0, 0, 1);
            }
            feature._syncClips();
            return result;
        });
        const display = this._controls._workspacesDisplay;
        // Stock bound its begin callback at construction. This dynamic tracker
        // entry is shared by touchpad, scroll and pan recognition.
        // stock: ui/swipeTracker.js SwipeTracker
        this._patch(display._swipeTracker, '_beginGesture', original => function (...args) {
            if (!feature._workspaceScrollLocked) {
                feature._releaseFirstFrame();
                return original.apply(this, args);
            }
            return undefined;
        });
        // Page Up/Down normally wait for exactly WINDOW_PICKER. Use the same
        // action during entry, including the held zero frame of a timed open.
        // stock: ui/workspacesView.js WorkspacesDisplay
        this._patch(display, '_moveToWorkspace', original => function (direction) {
            if (feature._workspaceScrollLocked)
                return Clutter.EVENT_STOP;
            if (!feature.canSwitchDesk || !this.reactive)
                return original.call(this, direction);
            const workspace = global.workspace_manager.get_active_workspace().get_neighbor(direction);
            if (workspace)
                Main.wm.actionMoveWorkspace(workspace);
            return Clutter.EVENT_STOP;
        });
        // Stock workspace keybindings also call this outside the display's
        // navigation path. A vertical gesture/exit must retain sole ownership.
        this._patch(Main.wm, 'actionMoveWorkspace', original => function (...args) {
            if (!feature._workspaceScrollLocked)
                return original.apply(this, args);
            return undefined;
        });
        // stock: ui/workspacesView.js WorkspacesDisplay
        this._patch(display, '_switchWorkspaceBegin', original => function (...args) {
            feature._stopClips(feature._thumbnailClipsAtRest());
            const result = original.apply(this, args);
            feature._syncClips();
            return result;
        });
        // Stock bound _switchWorkspaceBegin before enable(), so real swipes also
        // need the tracker signal. Both paths stop clips before the event returns.
        display._swipeTracker.connectObject('begin', tracker => {
            // Stock only clears this transition mid-gesture. The 250 ms _scrollToActive
            // ease after a finished gesture and shortcut eases run with _gestureActive
            // false; each timeline write restores the old value before layout, so cards
            // scale with the fingers but hold position, then jump when the ease ends.
            if (tracker._state === SCROLLING)
                this._scroll.remove_transition('value');
            this._stopClips(this._thumbnailClipsAtRest());
            this._syncClips();
            this._syncCardButtons();
        }, this);
        // stock: ui/workspacesView.js WorkspacesDisplay
        this._patch(display, '_endTouchGesture', original => function (...args) {
            const result = original.apply(this, args);
            feature._syncClips();
            feature._syncCardButtons();
            return result;
        });
        this._scroll.connectObject('notify::value', () => {
            const views = new Set();
            for (const glide of this._removalGlides) {
                if (this._scroll.value === glide.target)
                    continue;
                for (const [actor, record] of glide.actors) {
                    if (!record.view)
                        continue;
                    for (const property of ['scale-x', 'scale-y']) {
                        const transition = record.transitions.get(property);
                        if (transition && actor.get_transition(property) === transition)
                            actor.remove_transition(property);
                        record.transitions.delete(property);
                    }
                    if (glide.views.has(record.view))
                        views.add(record.view);
                }
            }
            for (const view of views)
                view._updateWorkspacesState();
            this._syncClips();
            this._syncCardButtons();
        }, this);
        global.stage.connectObject('notify::key-focus', () => {
            let actor = global.stage.key_focus;
            while (actor && !this._cards.has(actor))
                actor = actor.get_parent();
            const data = this._cards.get(actor);
            const focused = data && (global.stage.key_focus === data.workspace || data.chrome.contains(global.stage.key_focus))
                ? data : null;
            if (focused !== this._focusedCard) {
                this._queueHover(this._focusedCard);
                this._queueHover(focused);
                this._focusedCard = focused;
            }
        }, 'captured-event', (_stage, event) =>
            this._halfSetupKey(event) || this._overviewSnapKey(event) || this._workspaceEdgeEvent(event), this);
        this._controls._searchController.connectObject('notify::search-active', () => this._syncSearch(true), this);
        this._adjustment.connectObject('notify::value', () => {
            if (this._adjustment.value !== 1)
                this._cancelDeskDrag(true);
            this._syncClips();
            this._syncSearch();
            this._syncProgress();
            if (this._adjustment.gestureInProgress || this._appGridActive())
                this._hideChrome();
            else if (this._adjustment.value === 1)
                this._settleChrome();
        }, this);
        Main.overview.connectObject('showing', () => {
            if (this._landingHalf)
                this._clearHalfSession();
            this._instantHalfExit = false;
            this._snapNoticeOnHidden = null;
            if (this._snapAction?.finishExit)
                this._cancelPendingSnap();
            if (!this._gesture && !this._adjustment.gestureInProgress)
                this._gestureScrollLocked = false;
            this._ensureThumbnails();
            this._stopClips();
            this._syncSearch(true);
            this._closing = false;
            this._fill.remove_transition('value');
            this._fill.value = 1;
            this._hideChrome();
        }, 'shown', () => {
            this._settleChrome();
            this._syncHalfChrome();
            this._announceHalfSetup();
            const run = this._snapTrace;
            if (run?.showing) {
                run.trace.mark('overview.shown');
                run.shown = true;
                if (run.firstFrame && run.tileDone)
                    this._stopSnapTrace();
            }
        }, 'hiding', () => {
            if (this._editing?.suggestChip)
                this._finishRename(this._editing, false);
            this._deskAi.closeTidy();
            this._cancelHoverSample();
            this._clearSnapFeedback(true);
            this._releasedPeek = null;
            this._snapAction?.outline?.destroy();
            if (this._snapAction?.finishExit)
                this._snapTrace?.trace.mark('overview.hiding');
            this._half?.outline?.destroy();
            if (this._half?.setup)
                easeActor(this._half.setup.row, {opacity: 0, duration: this._instantHalfExit ? 0 : 150}, STANDARD_ACCELERATE);
            this._cancelHalfSettling();
            this._stopSnapTrace();
            this._releaseFirstFrame(false);
            this._cancelDeskDrag(true);
            this._stopClips();
            this._closing = true;
            for (const box of this._thumbnailDropTargets.keys())
                this._setThumbnailDrop(box);
            this._fadeExitFill = this._gesture || this._adjustment.gestureInProgress || !!this._half || this._instantHalfExit;
            this._stopRemovalGlides();
            this._stopDeskEntries();
            this._hideTooltip();
            easeAdjustment(this._chrome, 0, {duration: 100}, STANDARD_ACCELERATE);
            if (this._fadeExitFill)
                easeAdjustment(this._fill, 0, {duration: 100}, STANDARD_ACCELERATE);
        }, 'hidden', () => {
            this._clearExitScroll();
            this._instantHalfExit = false;
            if (this._snapAction?.finishExit) {
                this._restoreSnapPreview(this._snapAction);
                this._snapAction.finishExit();
            } else {
                this._cancelPendingSnap();
            }
            this._clearHalfSession();
            this._releaseFirstFrame(false);
            this._stopClips();
            // A timed hide stopped by gestureBegin completes before stock
            // constructs the new views, which must keep the same scroll lock.
            this._gestureScrollLocked = this._preparingGesture;
            this._closing = false;
            this._hideChrome();
            this._fill.value = 1;
            const showNotice = this._snapNoticeOnHidden;
            this._snapNoticeOnHidden = null;
            showNotice?.();
        }, this);
        Main.layoutManager.overviewGroup.connectObject('button-release-event', (_group, event) => {
            if (event.get_button() !== Clutter.BUTTON_PRIMARY || this._adjustment.value !== 1 ||
                this._controls._searchController.searchActive)
                return Clutter.EVENT_PROPAGATE;
            const actor = global.stage.get_event_actor(event);
            const display = this._controls._workspacesDisplay;
            const empty = actor === Main.layoutManager.overviewGroup || actor === this._controls || actor === display ||
                display._workspacesViews.some(view => actor === view || actor === view._workspacesView);
            if (!empty)
                return Clutter.EVENT_PROPAGATE;
            Main.overview.hide();
            return Clutter.EVENT_STOP;
        }, this);
        this._unsubscribe = this._feature.onCountChanged(() => {
            if (this._editing?.suggestChip && this._workspaceIndex(this._editing.workspace) === null)
                this._finishRename(this._editing, false);
            this._cancelDeskDrag();
            this._invalidateThumbnails();
            this._queueRefresh();
        });
        this._feature._wmSettings.connectObject('changed::workspace-names', () => {
            this._deskNames = this._feature._wmSettings.get_strv('workspace-names');
            this._queueRefresh();
        }, this);
        this._settings.connectObject('changed::taskbar-position', () => this._geometryChanged(),
        'changed::overview-type-to-search', () => {
            this._typeToSearch = this._settings.get_boolean('overview-type-to-search');
            this._syncSearch(true);
        },
        'changed::popup-blur-enabled', () => {
            this._blurEnabled = this._settings.get_boolean('popup-blur-enabled');
            this._syncProgress();
        }, `changed::${OVERVIEW_SNAP_KEY}`, () => {
            this._overviewSnapEnabled = this._settings.get_boolean(OVERVIEW_SNAP_KEY);
            if (!this._overviewSnapEnabled)
                this.cancelOverviewSnap();
        }, 'changed::window-tiling-quarters', () => {
            if (!this._settings.get_boolean('window-tiling-quarters'))
                this.cancelOverviewSnap();
        }, 'changed::local-model-ready', () => {
            if (!this._deskAi.available) {
                if (this._editing?.suggestChip)
                    this._finishRename(this._editing, false);
            } else if (this._editing) {
                this._addSuggestChip(this._editing);
            }
            this._queueRefresh();
        }, 'changed::debug-motion-trace', () => this._syncMotionTrace(), this);
        this._syncMotionTrace();
        global.workspace_manager.connectObject('active-workspace-changed', () => {
            if (this._editing?.suggestChip && !this._editing.workspace.metaWorkspace)
                this._finishRename(this._editing, false);
            this._cancelPendingSnap();
            this._clearHalfSession();
            this._cancelDeskDrag();
            for (const data of this._names.values())
                this._syncActiveName(data);
            this._queueRefresh();
        },
            'workspaces-reordered', () => {
                this._cancelDeskDrag();
                this._invalidateThumbnails();
                this._queueRefresh();
            }, this);
        this._feature._mutterSettings.connectObject('changed::workspaces-only-on-primary', () => {
            this._workspacesOnlyOnPrimary = this._feature._mutterSettings.get_boolean('workspaces-only-on-primary');
            this._geometryChanged();
        }, this);
        global.display.connectObject('workareas-changed', () => {
            this._clearSnapFeedback();
            this._hideHalfForDisplayChange();
            this._geometryChanged();
        },
            'in-fullscreen-changed', () => {
                this._clearSnapFeedback();
                const monitor = this._half?.monitor ?? this._snapAction?.monitor;
                if (Main.layoutManager.monitors[monitor]?.inFullscreen)
                    this._hideHalfForDisplayChange();
            },
            'window-created', () => {
                if (this._feature.count === 1)
                    this._queueRefresh();
            }, this);
        Main.layoutManager.connectObject('monitors-changed', () => {
            this._clearSnapFeedback();
            this._hideHalfForDisplayChange();
            this._cancelDeskDrag(true);
            this._releaseFirstFrame();
            this._finishHide();
            this._rebuildBackdrop();
            this._invalidateThumbnails();
            this._geometryChanged();
            // Secondary displays rebuild in the same emission. Repair their new
            // boxes after every stock monitor handler, before the next frame.
            if (!this._thumbnailLater) {
                this._thumbnailLater = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
                    this._thumbnailLater = 0;
                    if (Main.overview.visibleTarget)
                        this._ensureThumbnails();
                    return GLib.SOURCE_REMOVE;
                });
            }
        }, this);
        this._theme = St.ThemeContext.get_for_stage(global.stage);
        this._theme.connectObject('notify::scale-factor', () => {
            this._clearSnapFeedback();
            this._invalidateNameMetrics();
            this._geometryChanged();
        },
            'changed', () => {
                this._invalidateNameMetrics();
                this._geometryChanged();
            }, this);
        this._interfaceSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        this._interfaceSettings.connectObject('changed::text-scaling-factor', () => {
            this._invalidateNameMetrics();
            this._geometryChanged();
        }, this);
        this._controls.connectObject('destroy', () => {
            this._cancelDeskDrag(true, this._deskDrag?.box);
            this._removeDeskDragFilter();
            this._stopPrebuild();
            Main.sessionMode.disconnectObject(this);
            this._enabled = false;
            this._cancelHoverSample();
            this._syncMotionTrace();
            this._cancelHalfSettling();
            this._clearSnapFeedback(true);
            this._cancelPendingSnap();
            this._clearHalfSession();
            this.stopRemovalAnimations();
            this._stopClips();
            display._swipeTracker.disconnectObject(this);
            this._removeSwipeFilter();
            this._releaseFirstFrame(false);
            this._cancelCollect();
            if (this._tooltipSource)
                GLib.source_remove(this._tooltipSource);
            this._tooltipSource = 0;
            this._feature._mutterSettings.disconnectObject(this);
            this._feature._wmSettings.disconnectObject(this);
            this._settings.disconnectObject(this);
            global.workspace_manager.disconnectObject(this);
            global.display.disconnectObject(this);
            Main.layoutManager.disconnectObject(this);
            this._theme.disconnectObject(this);
            this._interfaceSettings.disconnectObject(this);
            if (this._later)
                global.compositor.get_laters().remove(this._later);
            this._later = 0;
            if (this._thumbnailLater)
                global.compositor.get_laters().remove(this._thumbnailLater);
            this._thumbnailLater = 0;
            Main.overview.disconnectObject(this);
            Main.layoutManager.overviewGroup.disconnectObject(this);
            global.stage.disconnectObject(this);
            this._finishHide();
        }, this);
        // Keep the entry out of the idle picker, but measurable during search.
        this._searchBinOpacity = this._controls._searchEntryBin.opacity;
        this._searchVisible = this._controls._searchEntry.visible;
        // Stock flattens the entry offscreen ALWAYS. Its bin collapses to 0 px in the
        // picker one layout pass before _syncSearch hides it (a reversed app-grid
        // transition), and a 0-px offscreen target is a cogl CRITICAL. Flatten only
        // for opacity fades, which is what stock needs it for.
        this._searchRedirect = this._controls._searchEntry.offscreen_redirect;
        this._controls._searchEntry.offscreen_redirect = Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY;
        this._searchShown = null;
        this._dashVisible = this._extension._features.get('taskbar')?._dashVisible ?? this._controls.dash.visible;
        this._releaseDashIconScales = deferIconScales(this._controls.dash);
        // ControlsManagerLayout.vfunc_allocate measures these even when hidden.
        // stock: gi://St Bin
        this._patch(this._controls._searchEntryBin, 'get_preferred_height', original => function (...args) {
            return feature._appGridActive() ? original.apply(this, args) : [0, 0];
        });
        // Taskbar owns an instance override. Put ours on the Dash prototype so
        // each feature can restore its own override.
        // stock: ui/dash.js Dash
        this._patch(Object.getPrototypeOf(this._controls.dash), 'get_preferred_height', () => () => [0, 0]);
        // stock: gi://Clutter Text
        this._patch(this._controls._searchController._text, 'set_input_interceptor', original => function (target) {
            if (feature._half)
                target = null;
            if (feature._inputTarget === target)
                return;
            feature._inputTarget = target;
            return original.call(this, target);
        });
        this._syncSearch(true);
        this._controls.dash.hide();
        this._controls.queue_relayout();
        this._rebuildBackdrop();
        this._styleThumbnails(this._controls._thumbnailsBox);
        this._controls._thumbnailsBox._updateShouldShow();
        this._controls._thumbnailsBox.remove_transition('expand-fraction');
        this._controls._thumbnailsBox.expandFraction = 1;
        for (const display of this._controls._workspacesDisplay._workspacesViews) {
            if (display._thumbnails) {
                this._styleThumbnails(display._thumbnails);
                display._thumbnails._updateShouldShow();
            }
            const view = display._workspacesView ?? display;
            for (const workspace of view._workspaces ?? [view._workspace]) {
                if (workspace) {
                    this._watchAdoptedWorkspace(workspace);
                    this._queueCard(workspace);
                    for (const preview of workspace._windows ?? [])
                        this._trackWindowDrag(preview);
                }
            }
        }
        this._queueRefresh();
        if (Main.overview.visibleTarget)
            this._ensureThumbnails();
        this._settleChrome();
        this._enablePrebuild(display);
        this._touchDeskSwipe = new TouchDeskSwipe();
        this._touchDeskSwipe.enable();
    }

    _canKeepViews() {
        const overview = Main.overview;
        if (overview._shownState !== 'SHOWN' || !overview._shown || !overview._visible || overview._animationInProgress)
            return false;

        const layout = Main.layoutManager;
        const manager = global.workspace_manager;
        const display = this._controls._workspacesDisplay;
        const views = display._workspacesViews;
        if (!canKeepOverview({
            picker: this._adjustment.value === 1 && !this._adjustment.get_transition('value') &&
                !this._adjustment.gestureInProgress && !this._gesture,
            display: display.visible && display.mapped && !display._leavingOverview && !display._inWindowDrag,
            scroll: !display._gestureActive && display._swipeTracker._state !== SCROLLING &&
                !this._scroll.get_transition('value') && this._scroll.value === manager.get_active_workspace_index(),
            // The search fade can outlive searchActive.
            search: !this._controls._searchController.searchActive && !display.get_transition('opacity'),
            drag: !overview._inWindowDrag && !overview._inItemDrag && !overview._inXdndDrag && !this._deskDrag,
            session: !this._half && !this._halfSettling && !this._snapAction && !this._closing && !this._pendingHideDone,
            desks: !this._editing && !this._feature._removals.size && !this._pendingCards.size && !this._deskExits.size &&
                !this._deskEntries.size && !this._removalGlides.size,
            monitors: views.length === layout.monitors.length && display._primaryIndex === layout.primaryIndex,
        }))
            return false;

        for (const {drag} of this._windowDrags.values()) {
            if (drag)
                return false;
        }
        for (const {workspace, menu, menuAction} of this._cards.values()) {
            if (workspace._layoutFrozenId !== 0 || workspace._container.layout_manager.layout_frozen ||
                menu?.actor.visible || menuAction)
                return false;
        }
        return views.every((root, index) => {
            const primary = index === layout.primaryIndex;
            if (root.get_parent() !== (primary ? display : layout.overviewGroup) || root._monitorIndex !== index)
                return false;
            const view = primary ? root : root._workspacesView;
            if (view._inDrag || (!primary && view.get_parent() !== root))
                return false;
            if (view instanceof ExtraWorkspaceView)
                return view._workspace.get_parent() === view;
            return view instanceof WorkspacesView && !view._animating && !view._gestureActive &&
                view._workspaces.length === manager.n_workspaces && view._workspaces.every((card, i) =>
                    card.get_parent() === view && card.metaWorkspace === manager.get_workspace_by_index(i));
        });
    }

    _enablePrebuild(display) {
        const feature = this;
        const buildViews = display._updateWorkspacesViews.bind(display);
        this._prebuilt = null;
        this._assembling = null;
        // Stock calls _updateWorkspaces in the constructor. Seed its array so
        // it only has to set state, visibility and the active card's z-order.
        this._patch(WorkspacesView.prototype, '_updateWorkspaces', original => function () {
            if (feature._assembling) {
                this._workspaces = feature._assembling.get(this._monitorIndex);
                for (const workspace of this._workspaces)
                    this.add_child(workspace);
            }
            return original.call(this);
        });
        this._patch(SecondaryMonitorDisplay.prototype, '_updateWorkspacesView', original => function () {
            if (!feature._assembling || !feature._workspacesOnlyOnPrimary)
                return original.call(this);
            [this._workspacesView] = feature._assembling.get(this._monitorIndex);
            this.add_child(this._workspacesView);
        });
        // Keep the opening call's signal handlers until stock hides the display.
        // stock: ui/workspacesView.js WorkspacesDisplay
        this._patch(display, 'prepareToEnterOverview', original => function () {
            if (!feature._keepViews) {
                feature._enteringViews = true;
                try {
                    return original.call(this);
                } finally {
                    feature._enteringViews = false;
                }
            }
            feature._prebuildWarmup.cancel();
            feature._cancelCollect();
        });
        // stock: ui/workspacesView.js WorkspacesDisplay
        this._patch(display, '_updateWorkspacesViews', original => function () {
            // Shell 51.2 also calls this on monitors-changed. Off screen that
            // would cancel the idle build and leave views the next entry
            // destroys again. Our own handler replaces the prebuilt set.
            if (!feature._enteringViews && !this.mapped)
                return;
            feature._prebuildWarmup.cancel();
            feature._cancelCollect();
            const build = feature._prebuilt;
            if (!build)
                return original.call(this);
            if (!canReuseOverview(build, this._workspacesViews, feature._prebuildSignature())) {
                feature._retirePrebuild(build);
                return original.call(this);
            }

            // Gestures prepare before showing. Hand ownership to stock here,
            // even for snap assist, whose layout already filters the anchor.
            feature._prebuilt = null;
            build.signals.destroy();
            for (const _step of build.steps) {
                // Drain only the unfinished slices before the first frame.
            }
            const indices = {};
            global.get_window_actors().forEach((actor, i) => {
                indices[actor.get_meta_window().get_stable_sequence()] = i;
            });
            this._onRestacked(Main.overview, indices);
        });

        // Collect the last open's wrappers after construction, so GC doesn't
        // interrupt the slices or land in the next opening animation.
        let collect = false;
        this._prebuildWarmup = addIdleWarmup(this._controls, () => canPrebuildOverview({
            user: isUserSession(Main.sessionMode), locked: Main.sessionMode.isLocked,
            monitors: Main.layoutManager.monitors.length,
            gesture: this._gesture || this._adjustment.gestureInProgress || display._gestureActive ||
                Main.wm._workspaceAnimation.gestureActive,
            dragging: this._deskDrag || Main.overview._inWindowDrag,
            half: this._half, snap: this._snapAction, hiding: this._pendingHideDone,
        }), canContinue => {
            if (this._retired.length) {
                this._destroyRetiredPiece();
                return true;
            }
            if (!this._prebuilt)
                this._startPrebuild(display, buildViews);
            const build = this._prebuilt;
            if (!build.steps.next().done)
                return true;
            if (build.styleRoot <= build.views.length) {
                const root = build.styleRoot === build.views.length ? build.thumbnails : build.views[build.styleRoot];
                // The app grid shows distant cards. Only stock preview chrome
                // stays hidden behind our own header on every entry path.
                if (warmStyleSlice(root, build.stylePath, canContinue, {
                    skipHidden: actor => {
                        const preview = actor.get_parent();
                        return preview instanceof WindowPreview &&
                            (actor === preview._title || actor === preview._closeButton || actor === preview._icon);
                    },
                }))
                    return true;
                build.stylePath = [];
                build.styleRoot++;
                if (build.styleRoot <= build.views.length)
                    return true;
            }
            if (collect) {
                collect = false;
                this._queueCollect();
            }
            return false;
        }, WarmupOrder.OVERVIEW);
        Main.overview.connectObject('hidden', () => {
            collect = true;
            this._prebuildWarmup.queue();
        }, this);
        Main.layoutManager.connectObject('monitors-changed', () => {
            if (this._prebuilt || this._prebuildWarmup.pending)
                this._invalidatePrebuild();
            // ShellWorkspaceBackground also has a native workareas-changed
            // handler which requires a valid monitor even when off stage.
            for (const [actor] of this._retired) {
                if (actor instanceof Workspace && actor._background && !Main.layoutManager.monitors[actor.monitorIndex]) {
                    actor._background.destroy();
                    actor._background = null;
                }
            }
        }, this);
        // A programmatic desk switch can release its modal without input.
        global.stage.connectObject('notify::is-grabbed', () => {
            if (this._prebuildWarmup.pending)
                this._prebuildWarmup.queue();
        }, this);
        Main.sessionMode.connectObject('updated', () => {
            if (Main.sessionMode.isLocked || !isUserSession(Main.sessionMode)) {
                this._prebuildWarmup.cancel();
                this._dropPrebuild();
            } else if (!this._prebuilt) {
                this._prebuildWarmup.queue();
            }
        }, this);
        this._prebuildWarmup.queue();
    }

    _prebuildSignature() {
        const manager = global.workspace_manager;
        const layout = Main.layoutManager;
        return overviewSignature({
            count: manager.n_workspaces, active: manager.get_active_workspace_index(), names: this._deskNames,
            primary: layout.primaryIndex, primaryOnly: this._workspacesOnlyOnPrimary,
            monitors: layout.monitors, workAreas: layout.monitors.map(({index}) => layout.getWorkAreaForMonitor(index)),
            width: global.stage.width, height: global.stage.height,
            scale: this._theme.scale_factor, textScale: this._interfaceSettings.get_double('text-scaling-factor'),
        });
    }

    _startPrebuild(display, buildViews) {
        this._feature._windows.finishHeaders();
        const signals = new TransientSignalHolder(this);
        const build = this._prebuilt = {signals, display, thumbnails: this._controls._thumbnailsBox,
            signature: this._prebuildSignature(), views: display._workspacesViews, pending: new Map(),
            styleRoot: 0, stylePath: []};
        build.steps = this._buildOverview(build, buildViews);

        // Listen before the stock workspaces do. The first change disconnects
        // the whole set, so a burst only queues one replacement.
        const invalidate = () => this._invalidatePrebuild();
        const manager = global.workspace_manager;
        manager.connectObject('notify::n-workspaces', invalidate, 'workspaces-reordered', invalidate,
            'active-workspace-changed', invalidate, signals);
        for (let i = 0; i < manager.n_workspaces; i++) {
            manager.get_workspace_by_index(i).connectObject('window-added', invalidate,
                'window-removed', invalidate, signals);
        }
        global.display.connectObject('window-created', invalidate, 'window-entered-monitor', invalidate,
            'window-left-monitor', invalidate, 'workareas-changed', invalidate, signals);
        global.window_manager.connectObject('destroy', invalidate, 'minimize', invalidate, 'unminimize', invalidate, signals);
        for (const actor of global.get_window_actors())
            actor.meta_window.connectObject('notify::minimized', invalidate, 'notify::skip-taskbar', invalidate, signals);
        this._feature._wmSettings.connectObject('changed::workspace-names', invalidate, signals);
        this._feature._mutterSettings.connectObject('changed::workspaces-only-on-primary', invalidate, signals);
        this._theme.connectObject('notify::scale-factor', invalidate, signals);
        this._interfaceSettings.connectObject('changed::text-scaling-factor', invalidate, signals);
    }

    *_buildOverview(build, buildViews) {
        // Keep partial lists private. No display or layout can see a view
        // that lacks its active workspace between idle dispatches.
        const manager = global.workspace_manager;
        for (const {index} of Main.layoutManager.monitors) {
            const cards = [];
            build.pending.set(index, cards);
            if (this._workspacesOnlyOnPrimary && index !== Main.layoutManager.primaryIndex) {
                cards.push(new ExtraWorkspaceView(index, this._adjustment));
                yield;
                continue;
            }
            for (let i = 0; i < manager.n_workspaces; i++) {
                const workspace = new Workspace(manager.get_workspace_by_index(i), index, this._adjustment);
                cards.push(workspace);
                this._queueCard(workspace);
                yield;
            }
        }
        this._assembling = build.pending;
        try {
            buildViews();
        } finally {
            this._assembling = null;
        }
        build.pending.clear();
        build.views = build.display._workspacesViews;
        yield;
        for (const box of this._thumbnailBoxes()) {
            this._ensureThumbnails([box]);
            yield;
        }
    }

    _invalidatePrebuild() {
        if (this._prebuilt)
            this._retirePrebuild(this._prebuilt);
        this._prebuildWarmup.queue();
    }

    _retirePrebuild(build) {
        this._prebuilt = null;
        build.signals.destroy();
        for (const cards of build.pending.values()) {
            for (const card of cards) {
                if (card instanceof ExtraWorkspaceView)
                    this._retireView(card);
                else
                    this._retireCard(card);
            }
        }
        if (build.views !== build.display._workspacesViews)
            return;
        build.display._workspacesViews = [];
        for (const view of build.views) {
            // Unparent the entire subtree, including secondary displays in
            // overviewGroup. A hidden child would still be in the ATK tree.
            view.get_parent().remove_child(view);
            this._retireView(view);
        }
        this._retireThumbnails(build.thumbnails);
    }

    _retireView(root) {
        const view = root._workspacesView ?? root;
        if (view !== root) {
            this._adjustment.disconnectObject(root);
            // Stock's private settings use plain connect(), not connectObject().
            root._settings.run_dispose();
            root._settings = null;
            this._retireThumbnails(root._thumbnails);
        }
        Main.overview.disconnectObject(view);
        this._adjustment.disconnectObject(view);
        if (view._workspaces) {
            global.workspace_manager.disconnectObject(view);
            global.window_manager.disconnectObject(view);
            view._fitModeAdjustment.disconnectObject(view);
            view._scrollAdjustment.disconnectObject(view);
            for (const card of view._workspaces)
                this._retireCard(card);
        } else {
            this._retireCard(view._workspace);
        }
        this._retired.push([root]);
    }

    _retireCard(card) {
        this._cards.delete(card);
        this._pendingCards.delete(card);
        card.metaWorkspace?.disconnectObject(card);
        global.display.disconnectObject(card);
        card._clearSkipTaskbarSignals();
        global.display.disconnectObject(card._background);
        const layout = card._container.layout_manager;
        global.display.disconnect(layout._workareasChangedId);
        layout._workareasChangedId = 0;
        this._feature._windows.retireLayout(layout);
        for (const preview of card._windows) {
            this._windowDrags.delete(preview);
            this._adjustment.disconnectObject(preview);
            preview.metaWindow.disconnectObject(preview);
            if (preview.metaWindow._delegate === preview)
                preview.metaWindow._delegate = null;
            // ShellWindowPreviewLayout removes its own clone on source
            // destruction. Don't let stock destroy the whole preview too.
            preview._windowActor.disconnectObject(preview);
        }
        this._retired.push([card]);
    }

    _retireThumbnails(box) {
        box._unqueueUpdateStates();
        const primary = box === this._controls._thumbnailsBox;
        if (!primary) {
            Main.overview.disconnectObject(box);
            Main.layoutManager.disconnectObject(box);
            global.display.disconnectObject(box);
            box._scrollAdjustment.disconnectObject(box);
            box._settings.run_dispose();
            box._settings = null;
            this._strips.get(box).signals.destroy();
            this._strips.delete(box);
            this._thumbnailAdds.delete(box);
            this._thumbnailMembership.delete(box);
            this._thumbnails.delete(box);
        }
        // Mirror ThumbnailsBox._destroyThumbnails, leaving the primary box
        // ready for _createThumbnails in this very turn.
        const thumbnails = box._thumbnails;
        if (!thumbnails.length)
            return;
        box._transientSignalHolder.destroy();
        delete box._transientSignalHolder;
        box._thumbnails = [];
        box._indicator.hide();
        if (primary)
            this._invalidateThumbnails(box);
        for (const thumbnail of thumbnails) {
            thumbnail.workspaceRemoved();
            for (const clone of thumbnail._windows) {
                // Clutter clears the window or attached dialog source on destroy.
                for (const child of clone)
                    child.source?.disconnectObject(clone);
                this._thumbnailDrags.delete(clone);
            }
            this._thumbnailClips.delete(thumbnail);
            this._untrackClip(thumbnail.get_effect(`${PREFIX}-thumbnail-clip`));
            // The thumbnail's destroy handler owns these four siblings.
            const {button, close, merge, drop} = this._names.get(thumbnail);
            thumbnail.metaWorkspace.disconnectObject(button);
            this._names.delete(thumbnail);
            if (primary) {
                for (const actor of [thumbnail, button, close, merge, drop])
                    box.remove_child(actor);
            }
        }
        this._retired.push(thumbnails);
    }

    _destroyRetiredPiece() {
        for (const actor of this._retired.shift()) {
            // Shutdown can drain a retired card during a fresh open. Stock
            // WindowPreview._onDestroy unconditionally clears the delegate.
            const delegates = actor instanceof Workspace
                ? actor._windows.map(({metaWindow}) => [metaWindow, metaWindow._delegate]) : [];
            actor.destroy();
            for (const [window, delegate] of delegates) {
                if (delegate)
                    window._delegate = delegate;
            }
        }
    }

    _dropPrebuild() {
        while (this._retired.length)
            this._destroyRetiredPiece();
        const build = this._prebuilt;
        if (!build)
            return;
        this._prebuilt = null;
        build.signals.destroy();
        for (const cards of build.pending.values()) {
            for (const card of cards)
                card.destroy();
        }
        const {display} = build;
        if (build.views === display._workspacesViews) {
            for (const view of build.views)
                view.destroy();
            display._workspacesViews = [];
            build.thumbnails._unqueueUpdateStates();
            build.thumbnails._destroyThumbnails();
        }
    }

    _stopPrebuild() {
        this._prebuildWarmup.remove();
        this._dropPrebuild();
    }

    _patch(target, name, create) {
        if (typeof target?.[name] !== 'function') {
            if (!logged.has(name)) {
                logged.add(name);
                console.warn(`Andromeda desks: missing ${name}; skipping override`);
            }
            return;
        }
        this._patches.push({target, name, descriptor: Object.getOwnPropertyDescriptor(target, name)});
        const feature = this;
        this._injections.overrideMethod(target, name, original => {
            const patched = create(original);
            return function (...args) {
                return feature._enabled ? patched.apply(this, args) : original.apply(this, args);
            };
        });
    }

    _watchAdoptedWorkspace(workspace) {
        // These cards may have bound the stock handlers before the overrides were installed.
        const signals = new TransientSignalHolder(workspace);
        this._adoptedWorkspaceSignals.add(signals);
        signals.connect('destroy', () => this._adoptedWorkspaceSignals.delete(signals));
        workspace.metaWorkspace?.connectObject('window-removed', (_metaWorkspace, window) => {
            disconnectSkipTaskbar(workspace, window);
        }, GObject.ConnectFlags.AFTER, signals);
        global.display.connectObject('window-left-monitor', (_display, monitor, window) => {
            if (monitor === workspace.monitorIndex)
                disconnectSkipTaskbar(workspace, window);
        }, GObject.ConnectFlags.AFTER, signals);
    }

    // The removal glide machinery also carries desk additions.
    _ownsCardScale(card) {
        if (this._deskExits.get(card.metaWorkspace)?.actors.has(card))
            return true;
        for (const entry of this._deskEntries) {
            if (entry.actor === card && ['scale-x', 'scale-y'].includes(entry.property))
                return true;
        }
        for (const glide of this._removalGlides) {
            const record = glide.actors.get(card);
            if (record?.properties.some(property => ['scale-x', 'scale-y'].includes(property) && card.get_transition(property)))
                return true;
        }
        return false;
    }

    _removalViews() {
        return this._controls._workspacesDisplay._workspacesViews
            .map(display => display._workspacesView ?? display).filter(view => view._workspaces);
    }

    _canAnimateRemoval() {
        return this._enabled && St.Settings.get().enable_animations && Main.overview.visible &&
            (!St.ReducedMotion || St.Settings.get().reducedMotion !== St.ReducedMotion.REDUCE) &&
            !this._closing && !this._appGridActive();
    }

    _removalBezier(actor, properties) {
        for (const property of properties) {
            const transition = actor.get_transition(property);
            if (transition)
                setTimelineBezier(transition, 0.2, 0, 0, 1);
        }
    }

    _easeRemoval(actor, values, duration) {
        actor.ease({...values, duration: motionTime(duration)});
        this._removalBezier(actor, Object.keys(values).map(key => key.replaceAll('_', '-')));
    }

    _watchRemoval(animation, actor, properties = [], view = null) {
        const record = {properties, transitions: new Map(), view};
        animation.actors.set(actor, record);
        record.destroyId = actor.connect('destroy', () => {
            animation.actors.delete(actor);
            animation.views.delete(actor);
            if (animation.clock?.record === record)
                animation.complete();
        });
        return record;
    }

    _waitRemoval(animation, onStopped) {
        animation.complete = () => {
            if (animation.stopped)
                return;
            animation.stopped = true;
            if (animation.clock)
                animation.clock.transition.disconnect(animation.clock.id);
            animation.clock = null;
            onStopped();
        };
        // Unmapped actors can finish synchronously; wait for the longest live ease.
        let longest = null;
        for (const [actor, record] of animation.actors) {
            for (const property of record.properties) {
                const transition = actor.get_transition(property);
                if (!transition)
                    continue;
                record.transitions.set(property, transition);
                if (!longest || transition.get_duration() > longest.transition.get_duration() ||
                    property === 'translation-x' && transition.get_duration() === longest.transition.get_duration())
                    longest = {record, transition};
            }
        }
        if (longest) {
            longest.id = longest.transition.connect('stopped', () => animation.complete());
            animation.clock = longest;
        } else {
            animation.complete();
        }
    }

    _releaseRemoval(animation, restore) {
        animation.complete();
        for (const [actor, record] of animation.actors) {
            actor.disconnect(record.destroyId);
            for (const [property, transition] of record.transitions) {
                if (actor.get_transition(property) === transition)
                    actor.remove_transition(property);
            }
            if (restore && record.properties.includes('translation-x'))
                actor.translation_x = 0;
        }
        animation.actors.clear();
    }

    _easeDeskEntry(actor, property, final, delay = 0) {
        const entry = {actor, property, final};
        this._deskEntries.add(entry);
        entry.destroyId = actor.connect('destroy', () => {
            entry.actor = null;
            this._deskEntries.delete(entry);
        });
        actor.ease_property(property, final, {duration: motionTime(200), delay: motionTime(delay),
            onStopped: () => this._finishDeskEntry(entry)});
        if (entry.actor)
            this._removalBezier(actor, [property]);
    }

    _finishDeskEntry(entry, restore = false) {
        if (!this._deskEntries.delete(entry) || !entry.actor)
            return;
        const {actor, property, final} = entry;
        actor.disconnect(entry.destroyId);
        if (restore) {
            actor.remove_transition(property);
            actor[property.replaceAll('-', '_')] = final;
        }
    }

    _dropDeskEntries(actor) {
        for (const entry of this._deskEntries) {
            if (entry.actor === actor)
                this._finishDeskEntry(entry);
        }
    }

    _stopDeskEntries() {
        this._additionCapture = null;
        for (const entry of this._deskEntries)
            this._finishDeskEntry(entry, true);
    }

    animateDeskExit(workspace, onStopped) {
        if (this._deskExits.has(workspace)) {
            const {promise} = this._deskExits.get(workspace);
            if (onStopped)
                promise.then(onStopped);
            return promise;
        }
        if (!this._canAnimateRemoval()) {
            // Hidden combines are also used to prune desks in synchronous loops.
            onStopped?.();
            return Promise.resolve();
        }
        const exit = {actors: new Map(), views: new Set()};
        exit.promise = new Promise(resolve => { exit.resolve = resolve; });
        this._deskExits.set(workspace, exit);
        this._hideTooltip();
        this._queueRefresh();
        for (const view of this._removalViews()) {
            const card = view._workspaces.find(actor => actor.metaWorkspace === workspace);
            if (!card)
                continue;
            exit.views.add(view);
            this._watchRemoval(exit, view);
            this._watchRemoval(exit, card, ['opacity', 'scale-x', 'scale-y'], view);
            this._dropDeskEntries(card);
            const data = this._cards.get(card);
            if (data) {
                this._finishRename(data);
                data.exiting = true;
                for (const button of [data.chrome.close, data.chrome.chip, data.chrome.add]) {
                    button.reactive = button.can_focus = false;
                }
            }
            this._easeRemoval(card, {opacity: 0, scale_x: card.scale_x * 0.9, scale_y: card.scale_y * 0.9}, 160);
        }
        for (const box of this._thumbnails.keys()) {
            const thumbnail = box._thumbnails.find(actor => actor.metaWorkspace === workspace);
            if (!thumbnail)
                continue;
            this._watchRemoval(exit, thumbnail, ['slide-position']);
            this._dropDeskEntries(thumbnail);
            thumbnail.ease_property('slide-position', 1, {duration: motionTime(160)});
            this._removalBezier(thumbnail, ['slide-position']);
        }
        this._waitRemoval(exit, () => exit.resolve());
        if (onStopped)
            exit.promise.then(onStopped);
        return exit.promise;
    }

    finishDeskExit(workspace, restore = true) {
        const exit = this._deskExits.get(workspace);
        if (!exit)
            return;
        this._deskExits.delete(workspace);
        const actors = [...exit.actors];
        this._releaseRemoval(exit, false);
        if (!restore)
            return;
        for (const [actor, record] of actors) {
            if (record.properties.includes('opacity')) {
                actor.opacity = 255;
                const data = this._cards.get(actor);
                if (data)
                    data.exiting = false;
            } else if (record.properties.includes('slide-position')) {
                actor.slide_position = 0;
            }
        }
        for (const view of exit.views)
            view._updateWorkspacesState();
        this._queueRefresh();
    }

    captureAddition() {
        if (!this._canAnimateRemoval())
            return {commit() {}};
        const capture = {count: global.workspace_manager.n_workspaces, boxes: new Map()};
        const rtl = Clutter.get_default_text_direction() === Clutter.TextDirection.RTL;
        for (const box of this._thumbnails.keys()) {
            const thumbnails = box._thumbnails.filter(thumbnail => thumbnail.state <= ThumbnailState.NORMAL)
                .map(thumbnail => ({thumbnail, translation: thumbnail.translation_x}));
            if (!thumbnails.length)
                continue;
            const {x1, x2} = thumbnails[0].thumbnail.allocation;
            const pitch = (x2 - x1 + box.get_theme_node().get_length('spacing')) * (rtl ? -1 : 1);
            if (!(x2 > x1) || !Number.isFinite(pitch) || pitch === 0)
                continue;
            capture.boxes.set(box, {pitch, thumbnails, newThumbnails: [], indicator: box._indicator.translation_x});
        }
        this._additionCapture = capture;
        return {commit: () => this._commitAddition(capture)};
    }

    _commitAddition(capture) {
        if (this._additionCapture !== capture)
            return;
        this._additionCapture = null;
        const manager = global.workspace_manager;
        if (!this._canAnimateRemoval() || manager.n_workspaces === capture.count)
            return;
        const workspace = manager.get_workspace_by_index(capture.count);
        const glide = {actors: new Map(), views: new Set()};
        this._removalGlides.add(glide);
        const carriedCards = new Map();
        for (const previous of this._removalGlides) {
            for (const [actor, record] of previous.actors) {
                if (record.view && record.properties.includes('translation-x'))
                    carriedCards.set(actor, record.view);
            }
        }
        this._stopRemovalGlides(false, glide);
        this._stopClips();
        // An interrupted removal can leave card translations as well as strip translations.
        for (const [card, view] of carriedCards) {
            this._watchRemoval(glide, card, ['translation-x'], view);
            this._easeRemoval(card, {translation_x: 0}, 350);
        }
        for (const [box, {pitch, thumbnails, newThumbnails, indicator}] of capture.boxes) {
            if (!this._thumbnails.has(box))
                continue;
            for (const {thumbnail, translation} of [...thumbnails, ...newThumbnails.map(actor => ({thumbnail: actor, translation: 0}))]) {
                if (!box._thumbnails.includes(thumbnail))
                    continue;
                thumbnail.translation_x = translation + pitch / 2;
                this._watchRemoval(glide, thumbnail, ['translation-x']);
                this._easeRemoval(thumbnail, {translation_x: 0}, 350);
            }
            box._indicator.translation_x = indicator + pitch / 2;
            this._watchRemoval(glide, box._indicator, ['translation-x']);
            this._easeRemoval(box._indicator, {translation_x: 0}, 350);
            for (const thumbnail of newThumbnails)
                this._easeDeskEntry(thumbnail, 'slide-position', 0, 100);
        }
        for (const view of this._removalViews()) {
            const card = view._workspaces.find(actor => actor.metaWorkspace === workspace);
            if (!card)
                continue;
            card.opacity = 0;
            this._easeDeskEntry(card, 'opacity', 255);
        }
        this._waitRemoval(glide, () => {
            if (!this._removalGlides.has(glide))
                return;
            glide.later = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
                glide.later = 0;
                this._finishRemovalGlide(glide);
                return GLib.SOURCE_REMOVE;
            });
        });
        this._syncAddButtons();
        this._queueRefresh();
    }

    captureRemoval() {
        if (!this._canAnimateRemoval())
            return {commit() {}};
        const active = global.workspace_manager.get_active_workspace_index();
        const capture = {value: this._scroll.value, views: new Map(), boxes: new Map()};
        for (const view of this._removalViews()) {
            const cards = view._workspaces;
            const neighbor = active + 1 < cards.length ? active + 1 : active - 1;
            if (!cards[active] || !cards[neighbor])
                continue;
            // Stored allocations stay valid during pending relayouts, when actor.x can be zero.
            const pitch = (cards[neighbor].allocation.x1 - cards[active].allocation.x1) / (neighbor - active);
            if (!Number.isFinite(pitch) || pitch === 0 || !Number.isFinite(capture.value))
                continue;
            capture.views.set(view, {pitch, cards: cards.map((card, oldIndex) => ({card, oldIndex,
                scale: card.scale_x, scaleY: card.scale_y, translation: card.translation_x}))});
        }
        for (const box of this._thumbnails.keys()) {
            const thumbnails = box._thumbnails.filter(thumbnail => thumbnail.state <= ThumbnailState.NORMAL)
                .map((thumbnail, oldIndex) => ({thumbnail, oldIndex, allocationX: thumbnail.allocation.x1, translation: thumbnail.translation_x}));
            capture.boxes.set(box, {thumbnails, indicator: box._indicator.translation_x});
        }
        this._removalCapture = capture;
        return {commit: () => this._commitRemoval(capture)};
    }

    captureReorder() {
        this.captureRemoval();
        const capture = this._removalCapture;
        this._removalCapture = null;
        if (!capture) {
            return {commit: () => {
                for (const box of this._thumbnails.keys()) {
                    for (const thumbnail of box._thumbnails)
                        thumbnail.translation_x = 0;
                }
            }};
        }
        this._reorderCapture = capture;
        return {commit: () => this._commitRemoval(capture, true)};
    }

    _commitRemoval(capture, reorder = false) {
        const field = reorder ? '_reorderCapture' : '_removalCapture';
        if (this[field] !== capture)
            return;
        this[field] = null;
        if (!this._canAnimateRemoval())
            return;
        const target = global.workspace_manager.get_active_workspace_index();
        const views = new Set(this._removalViews().filter(view => capture.views.has(view)));
        const glide = {actors: new Map(), views, target};
        this._removalGlides.add(glide);
        // Capture already saved the current translations; retiring an older glide
        // must neither zero them nor release this view's animation visibility.
        this._stopRemovalGlides(false, glide);
        this._scroll.remove_transition('value');
        this._stopClips();
        this._scroll.value = target;
        for (const view of views) {
            this._watchRemoval(glide, view);
            view._animating = true;
            view._updateWorkspacesState();
            view._updateVisibility();
            const {pitch, cards} = capture.views.get(view);
            for (const {card, oldIndex, scale, scaleY, translation} of cards) {
                const index = view._workspaces.indexOf(card);
                if (index < 0)
                    continue;
                card.translation_x = Math.round(translation + (oldIndex - capture.value - index + target) * pitch);
                const values = {translation_x: 0};
                if (!this._cards.get(card)?.exiting && (card.scale_x !== scale || card.scale_y !== scaleY)) {
                    values.scale_x = 1;
                    values.scale_y = 1;
                    card.set_scale(scale, scaleY);
                }
                this._watchRemoval(glide, card, Object.keys(values).map(key => key.replaceAll('_', '-')), view);
                this._easeRemoval(card, values, 350);
            }
        }
        for (const [box, {thumbnails, removedIndex, indicator}] of capture.boxes) {
            if (!this._thumbnails.has(box) || !reorder && removedIndex === undefined)
                continue;
            if (reorder)
                this._strips.get(box).reveal = false;
            const survivors = thumbnails.filter(item => box._thumbnails.includes(item.thumbnail));
            // Two desks leave only one survivor; its removed neighbor still gives
            // the same pitch. Normalize a pair straddling the removed index.
            const [first, second] = survivors.length > 1 ? survivors : thumbnails;
            if (!second)
                continue;
            const pitch = (second.allocationX - first.allocationX) / (second.oldIndex - first.oldIndex);
            if (!Number.isFinite(pitch) || pitch === 0 || !Number.isFinite(capture.value))
                continue;
            for (const {thumbnail, oldIndex, translation} of survivors) {
                thumbnail.translation_x = Math.round(translation + (reorder
                    ? thumbnails[oldIndex].allocationX - thumbnails[thumbnail.metaWorkspace.index()].allocationX
                    : oldIndex < removedIndex ? -pitch / 2 : pitch / 2));
                this._watchRemoval(glide, thumbnail, ['translation-x']);
                this._easeRemoval(thumbnail, {translation_x: 0}, reorder ? 200 : 350);
            }
            box._indicator.translation_x = reorder && box._indicator.opacity === 0 ? 0 :
                Math.round(indicator - ((target - capture.value) * pitch + (reorder ? 0 : pitch / 2)));
            this._watchRemoval(glide, box._indicator, ['translation-x']);
            this._easeRemoval(box._indicator, {translation_x: 0}, 350);
        }
        this._waitRemoval(glide, () => {
            if (!this._removalGlides.has(glide))
                return;
            // Stock destroys a removed card before splicing it out of the view.
            // A stopped timeline must not update that view from inside destroy.
            glide.later = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
                glide.later = 0;
                this._finishRemovalGlide(glide);
                return GLib.SOURCE_REMOVE;
            });
        });
        this._syncAddButtons();
        this._queueRefresh();
    }

    _finishRemovalGlide(glide, restore = true) {
        if (!this._removalGlides.delete(glide))
            return;
        if (glide.later)
            global.compositor.get_laters().remove(glide.later);
        glide.later = 0;
        this._releaseRemoval(glide, restore);
        for (const view of glide.views) {
            if ([...this._removalGlides].some(other => other.views.has(view)))
                continue;
            if (this._scroll.get_transition('value') === null)
                view._animating = false;
            view._updateWorkspacesState();
            view._updateVisibility();
        }
        this._syncClips();
        this._queueRefresh();
    }

    _stopRemovalGlides(restore = true, except = null) {
        for (const glide of this._removalGlides) {
            if (glide !== except)
                this._finishRemovalGlide(glide, restore);
        }
    }

    stopRemovalAnimations() {
        this._reorderCapture = null;
        this._removalCapture = null;
        for (const workspace of this._deskExits.keys())
            this.finishDeskExit(workspace);
        this._stopRemovalGlides();
        this._stopDeskEntries();
    }

    _filterSwipe(event) {
        if (!this._enabled || event.type() !== Clutter.EventType.TOUCHPAD_SWIPE)
            return Clutter.EVENT_PROPAGATE;
        if (this._half && !this._landingHalf || Main.overview._inWindowDrag)
            return Clutter.EVENT_STOP;
        if (event.get_touchpad_gesture_finger_count() !== 4)
            return Clutter.EVENT_PROPAGATE;
        const phase = event.get_gesture_phase();
        if (phase === Clutter.TouchpadGesturePhase.BEGIN || !this._fourFingerSwipe)
            this._fourFingerSwipe = {x: 0, y: 0, vertical: null};
        const swipe = this._fourFingerSwipe;
        if (swipe.vertical === null) {
            const [dx, dy] = event.get_gesture_motion_delta_unaccelerated();
            swipe.x += dx;
            swipe.y += dy;
            if (Math.hypot(swipe.x, swipe.y) >= 16)
                swipe.vertical = Math.abs(swipe.y) >= Math.abs(swipe.x);
        }
        if (phase === Clutter.TouchpadGesturePhase.END || phase === Clutter.TouchpadGesturePhase.CANCEL)
            this._fourFingerSwipe = null;
        if (swipe.vertical) {
            // Stopped events never reach captured-event; the pull still needs
            // every update and END/CANCEL to release the menu's grab.
            routeSwipe(event);
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _removeSwipeFilter() {
        if (this._swipeFilter)
            Clutter.Event.remove_filter(this._swipeFilter);
        this._swipeFilter = null;
        this._fourFingerSwipe = null;
    }

    _lockWorkspaceScroll() {
        const display = this._controls._workspacesDisplay;
        // A released horizontal swipe resets its tracker before its ease ends.
        // Cancel that ease (and its old activation callback) before ending the
        // display gesture, then keep the shared scroll at the active desk.
        this._gestureScrollLocked = true;
        this._workspaceScrollOwner = {};
        this._scroll.remove_transition('value');
        const active = global.workspace_manager.get_active_workspace_index();
        this._scroll.value = active;
        if (display._swipeTracker._state === SCROLLING) {
            // A lost END can leave recognition active. Its interrupt emits a
            // zero-duration end; cancel to this desk rather than the old target.
            display._swipeTracker._cancelProgress = active;
            display._swipeTracker._interrupt();
        }
        if (display._gestureActive)
            display._endTouchGesture();
    }

    _wrapStateEase(name) {
        const feature = this;
        // ControlsManager.animateToOverview/animateFromOverview and startup: wrap
        // the adjustment, retaining stock callbacks and animation-off handling.
        this._patch(this._adjustment, name, original => function (target, params) {
            if (feature._half && target > 1)
                return undefined;
            const owner = feature._workspaceScrollOwner;
            feature._stopClips();
            feature._releaseFirstFrame(Boolean(feature._heldScrollTransition));
            const timed = !Main.layoutManager._startingUp && !feature._gesture && !this.gestureInProgress &&
                ((target === 0 && this.value <= 1 && !feature._appGridActive()) || (this.value === 0 && target === 1));
            const instant = target === 0 && feature._instantHalfExit;
            const deskExit = target === 0 && this.value === 1 && feature._closing && feature._exitScrollTarget !== null;
            const onStopped = params.onStopped;
            const result = original.call(this, target, {...params,
                ...(instant ? {duration: 0} :
                    timed ? {duration: motionTime(target === 0 ? OVERVIEW_CLOSE_TIME : OVERVIEW_OPEN_TIME)} : {}),
                onStopped: finished => {
                    onStopped?.(finished);
                    if (feature._enabled) {
                        // A key/click can replace a gesture's release ease.
                        if (finished && target !== 0 && feature._workspaceScrollOwner === owner &&
                            !feature._gesture && !this.gestureInProgress)
                            feature._gestureScrollLocked = false;
                        feature._settleChrome();
                    }
                }});
            if (timed && !instant) {
                const transition = this.get_transition('value');
                if (transition)
                    setTimelineBezier(transition, 0.2, 0, 0, 1);
                if (transition && target === 1)
                    feature._holdFirstFrame(transition);
                else if (transition && deskExit && feature._scroll.value !== feature._exitScrollTarget) {
                    const scroll = feature._scroll.get_transition('value');
                    if (scroll)
                        feature._holdFirstFrame(transition, scroll);
                }
            }
            feature._syncClips();
            return result;
        });
    }

    _clearExitScroll() {
        if (this._exitScrollIdle)
            GLib.source_remove(this._exitScrollIdle);
        this._exitScrollIdle = 0;
        this._exitScroll = false;
        this._exitScrollTarget = null;
    }

    get _workspaceScrollLocked() {
        return !!(this._gestureScrollLocked || this._half && !this._landingHalf);
    }

    get canSwitchDesk() {
        return this._enabled && Main.overview.visibleTarget && !this._closing &&
            !Main.overview._inWindowDrag && !this._workspaceScrollLocked &&
            !this._appGridActive();
    }

    // Wheel toward the start on desk 1 bumps the strip; plain arrows stay St focus navigation.
    _workspaceEdgeEvent(event) {
        const wall = this._extension._features?.get('workspace-wall');
        if (!wall || event.type() !== Clutter.EventType.SCROLL ||
            !this.canSwitchDesk || this._adjustment.value !== 1 || this._deskDrag?.started || Main.modalCount > 1)
            return Clutter.EVENT_PROPAGATE;
        const rtl = Clutter.get_default_text_direction() === Clutter.TextDirection.RTL;
        const direction = event.get_scroll_direction();
        const {LEFT, RIGHT, UP} = Clutter.ScrollDirection;
        if ((direction !== UP && direction !== (rtl ? RIGHT : LEFT)) || event.is_pointer_emulated())
            return Clutter.EVENT_PROPAGATE;
        const display = this._controls._workspacesDisplay;
        if (this._workspacesOnlyOnPrimary && display._getMonitorIndexForEvent(event) !== Main.layoutManager.primaryIndex)
            return Clutter.EVENT_PROPAGATE;
        const target = global.stage.get_event_actor(event);
        const group = Main.layoutManager.overviewGroup;
        if (!target || !group.contains(target))
            return Clutter.EVENT_PROPAGATE;
        for (let actor = target; actor !== group; actor = actor.get_parent()) {
            if (actor instanceof ThumbnailsBox)
                return Clutter.EVENT_PROPAGATE;
        }
        return wall.bumpOverviewStart() ? Clutter.EVENT_STOP : Clutter.EVENT_PROPAGATE;
    }

    _appGridActive() {
        // Leaving the grid keeps stock search and measurement until the
        // adjustment arrives, so a closing grid doesn't collapse mid-animation.
        const {initialState, finalState} = this._adjustment.getStateTransitionParams();
        const value = this._adjustment.value;
        return value > 1 || finalState === 2 || (initialState === 2 && value !== finalState);
    }

    _syncSearch(force = false) {
        if (!this._enabled)
            return;
        const appGrid = this._appGridActive() && !this._useDrawerSearch();
        const controller = this._controls._searchController;
        const target = appGrid && Main.overview.visibleTarget ? global.stage : null;
        if (this._inputTarget !== target)
            controller._text.set_input_interceptor(target);
        if (this._searchShown === appGrid && !force)
            return;
        this._searchShown = appGrid;
        this._controls._searchEntry.visible = appGrid && this._searchVisible;
        this._controls._searchEntryBin.opacity = appGrid ? this._searchBinOpacity : 0;
        this._settleChrome();
        this._syncClips();
        this._controls.queue_relayout();
    }

    _useDrawerSearch() {
        return this._typeToSearch;
    }

    _textEntryFocused() {
        for (let actor = global.stage.key_focus; actor; actor = actor.get_parent()) {
            if (actor instanceof St.Entry || actor instanceof Clutter.Text && actor.editable)
                return true;
        }
        return false;
    }

    _queueCollect() {
        if (!this._enabled || this._collect)
            return;
        const collect = this._collect = {id: 0};
        const canCollect = () => this._enabled && this._collect === collect &&
            !Main.overview.visible && !Main.overview.animationInProgress;
        const schedule = (usePacer = true) => {
            if (this._collect !== collect)
                return;
            collect.id = GLib.idle_add(GLib.PRIORITY_LOW, () => {
                collect.id = 0;
                // An instant picker exit emits hidden before the resize creates its
                // snapshot. Check at idle and collect only after its handoff.
                const motion = addonSlot(this._extension._features, 'tiling')?.getOverviewSnapMotion();
                if (motion) {
                    motion.then(() => schedule(usePacer));
                } else if (canCollect()) {
                    const pacer = usePacer ? this._extension._features.get('gc-pacing')?.pacer : null;
                    collect.cancel = pacer?.collectAtIdle(canCollect, useFallback => {
                        if (this._collect !== collect)
                            return;
                        collect.cancel = null;
                        if (useFallback)
                            schedule(false);
                        else
                            this._collect = null;
                    });
                    if (!collect.cancel) {
                        System.gc();
                        this._collect = null;
                    }
                } else {
                    this._collect = null;
                }
                return GLib.SOURCE_REMOVE;
            });
        };
        schedule();
    }

    _cancelCollect() {
        const collect = this._collect;
        this._collect = null;
        if (collect?.id)
            GLib.source_remove(collect.id);
        collect?.cancel?.();
    }

    _finishHide(expected = this._pendingHideDone) {
        if (!expected || expected !== this._pendingHideDone)
            return;
        if (this._hidePaintId)
            global.stage.disconnect(this._hidePaintId);
        if (this._hideLater)
            global.compositor.get_laters().remove(this._hideLater);
        if (this._hideTimeout)
            GLib.source_remove(this._hideTimeout);
        this._hidePaintId = this._hideLater = this._hideTimeout = 0;
        const pending = this._pendingHideDone;
        this._pendingHideDone = null;
        // A replaced gesture/transition must never emit hidden for a new show.
        if (Main.overview._shownState === 'HIDING')
            pending.complete();
    }

    _invalidateThumbnails(box = null) {
        if (!this._enabled)
            return;
        if (box) {
            let record = this._thumbnailMembership.get(box);
            if (!record) {
                record = {generation: 0, validated: -1};
                this._thumbnailMembership.set(box, record);
                box.connectObject('destroy', () => this._thumbnailMembership.delete(box), this);
            }
            record.generation++;
            if (!this._ensuringThumbnails && (Main.overview.visibleTarget || this._gesture))
                this._queueRefresh();
        } else {
            for (const record of this._thumbnailMembership.values())
                record.generation++;
        }
    }

    _thumbnailBoxes() {
        return [this._controls._thumbnailsBox,
            ...this._controls._workspacesDisplay._workspacesViews.map(display => display._thumbnails)].filter(Boolean);
    }

    _ensureThumbnails(boxes = null) {
        if (!this._enabled || this._ensuringThumbnails)
            return;
        this._ensuringThumbnails = true;
        try {
            const manager = global.workspace_manager;
            for (const box of boxes ?? this._thumbnailBoxes()) {
                if (!this._thumbnailMembership.has(box))
                    this._invalidateThumbnails(box);
                const record = this._thumbnailMembership.get(box);
                if (record.validated === record.generation)
                    continue;
                const live = box._thumbnails.filter(thumbnail => thumbnail.state <= ThumbnailState.NORMAL);
                if (live.length !== manager.n_workspaces || live.some((thumbnail, index) =>
                    thumbnail.metaWorkspace !== manager.get_workspace_by_index(index))) {
                    box._destroyThumbnails();
                    box._createThumbnails();
                }
                box._updateShouldShow();
                this._syncNames(box);
                record.validated = record.generation;
            }
        } finally {
            this._ensuringThumbnails = false;
        }
    }

    _holdFirstFrame(transition, scroll = null) {
        if (!this._enabled || this._adjustment.get_transition('value') !== transition)
            return;
        transition.pause();
        transition.rewind();
        this._heldTransition = transition;
        this._syncFlattening();
        if (scroll) {
            // Stock starts the scroll during desk activation, before starting
            // the zoom. Let the click's layout and restyles paint before both.
            scroll.pause();
            scroll.rewind();
            this._heldScrollTransition = scroll;
        }
        // This deadline also covers a stalled BEFORE_REDRAW after the paint.
        // Do not scale it with animation speed: it bounds setup, not motion.
        const timeout = scroll ? EXIT_FIRST_FRAME_TIMEOUT : FIRST_FRAME_TIMEOUT;
        this._heldTimeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, timeout, () => {
            if (this._heldTransition !== transition)
                return GLib.SOURCE_REMOVE;
            this._heldTimeout = 0;
            this._releaseFirstFrame();
            return GLib.SOURCE_REMOVE;
        });
        if (!scroll) {
            this._controls._updateThumbnailsBox();
            if (this._heldTransition !== transition)
                return;
            for (const display of this._controls._workspacesDisplay._workspacesViews) {
                display._updateThumbnailParams?.();
                if (this._heldTransition !== transition)
                    return;
            }
        }
        // Like appDrawer/qsDetails, leave the paint stack before starting the
        // clock. Starting inside after-paint counts the rest of that slow frame.
        this._heldPaintId = global.stage.connect('after-paint', () => {
            if (this._heldTransition !== transition)
                return;
            // Opens can build new views and need their input and layout passes.
            // A desk exit already has its views. Give the click one paint while
            // the chrome fades independently of the zoom and scroll clocks.
            if (!scroll && (this._later || this._feature._windows?._later || this._feature._windows?._opacityDirty ||
                [...this._thumbnails.keys()].some(actor => actor._updateStateId))) {
                global.stage.queue_redraw();
                return;
            }
            global.stage.disconnect(this._heldPaintId);
            this._heldPaintId = 0;
            this._heldLater = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
                if (this._heldTransition !== transition)
                    return GLib.SOURCE_REMOVE;
                this._heldLater = 0;
                this._releaseFirstFrame();
                return GLib.SOURCE_REMOVE;
            });
            global.stage.queue_redraw();
        });
        global.stage.queue_redraw();
    }

    _releaseFirstFrame(resume = true) {
        if (this._heldPaintId)
            global.stage.disconnect(this._heldPaintId);
        this._heldPaintId = 0;
        if (this._heldLater)
            global.compositor.get_laters().remove(this._heldLater);
        this._heldLater = 0;
        if (this._heldTimeout)
            GLib.source_remove(this._heldTimeout);
        this._heldTimeout = 0;
        const transition = this._heldTransition;
        const scroll = this._heldScrollTransition;
        this._heldTransition = this._heldScrollTransition = null;
        if (transition)
            this._syncFlattening();
        try {
            if (transition && !scroll && this._enabled)
                this._controls._updateThumbnailsBox();
        } finally {
            if (resume && scroll && this._scroll.get_transition('value') === scroll && !scroll.is_playing())
                scroll.start();
            // A gesture, a reversed ease or disable() may have replaced it meanwhile.
            if (resume && transition && this._adjustment.get_transition('value') === transition &&
                !transition.is_playing()) {
                transition.start();
            }
        }
    }

    _workArea(index) {
        if (!this._workAreas.has(index))
            this._workAreas.set(index, Main.layoutManager.getWorkAreaForMonitor(index));
        return this._workAreas.get(index);
    }

    _thumbnailHeight(index) {
        if (!Main.layoutManager.monitors[index])
            return 0;
        const display = this._controls._workspacesDisplay._workspacesViews[index];
        const box = index === Main.layoutManager.primaryIndex ? this._controls._thumbnailsBox : display?._thumbnails;
        const scale = box?.maxThumbnailScale ?? 0;
        if (this._thumbnailScales.get(index) !== scale) {
            this._thumbnailScales.set(index, scale);
            this._thumbnailHeights.delete(index);
            this._geometry.delete(index);
        }
        if (!this._thumbnailHeights.has(index))
            this._thumbnailHeights.set(index, this._computeThumbnailHeight(index));
        return this._thumbnailHeights.get(index);
    }

    _computeThumbnailHeight(index) {
        const display = this._controls._workspacesDisplay._workspacesViews[index];
        const thumbnails = index === Main.layoutManager.primaryIndex ? this._controls._thumbnailsBox : display?._thumbnails;
        const area = this._workArea(index);
        // Stock ThumbnailsBox's scale cap, stable before its first allocation.
        if (index !== Main.layoutManager.primaryIndex && this._workspacesOnlyOnPrimary)
            return 0;
        return thumbnails ? area.height * thumbnails.maxThumbnailScale : 0;
    }

    _thumbnailRaise(index) {
        if (index !== Main.layoutManager.primaryIndex || !Main.layoutManager.monitors[index])
            return 0;
        return this.cardGeometry(index).thumbnailRaise;
    }

    cardGeometry(index) {
        this._thumbnailHeight(index);
        if (!this._geometry.has(index))
            this._geometry.set(index, this._computeCardGeometry(index));
        return this._geometry.get(index);
    }

    _computeCardGeometry(index) {
        const monitor = Main.layoutManager.monitors[index];
        let area = this._workArea(index);
        const s = unit();
        const bar = this._extension._features.get('taskbar')?._bars?.find(candidate => candidate.monitorIndex === index);
        const side = taskbarEdge(this._settings) !== 'bottom';
        const originalX = area.x;
        if (side && bar)
            area = subtractBar(area, bar._restingRect, bar._edgeName);
        const secondary = index !== Main.layoutManager.primaryIndex;
        // Taskbar's constructor knows this resting height before allocation.
        // Account for it even with autohide, when it has no desktop strut.
        const availableHeight = Math.min(area.height, monitor.y + monitor.height - (side ? 0 : bar?._stashDistance ?? 0) - area.y);
        const thumbnailHeight = this._thumbnailHeight(index);
        const ringClearance = (CARD_RING_OUTSET + CARD_CLEARANCE) * s;
        // Keep the old raise for the card's tightest fit. Center the strip once the card is placed.
        const stripTop = secondary ? Math.round(area.height * 0.1) : -CARD_STRIP_RAISE * s;
        const top = thumbnailHeight > 0
            ? stripTop + Math.ceil(thumbnailHeight) + NAME_GAP * s + this._nameHeight + ringClearance
            : (secondary ? Math.round(area.height * 0.1) : Math.round((monitor.height - (area.y - monitor.y)) * 0.02) * 0.6) + 8 * s;
        const bottom = Math.floor(availableHeight - ringClearance);
        const maxHeight = Math.max(1, bottom - top);
        const scale = Math.min(0.7, Math.max(0.6, (area.width - 128 * s) / monitor.width),
            maxHeight / monitor.height);
        const height = Math.round(monitor.height * scale);
        const y = Math.min(Math.max(Math.round((availableHeight - height) / 2), top), bottom - height);
        let thumbnailRaise = 0;
        if (!secondary) {
            thumbnailRaise = Math.round(Math.round((monitor.height - (area.y - monitor.y)) * 0.02) * 0.6);
            if (thumbnailHeight > 0) {
                // All edges are relative to the work area's top, the bottom of the panel.
                const highlightHeight = topBarHighlightHeight(Main.panel.get_theme_node(), s);
                const barBottom = (highlightHeight - Main.panel.height) / 2;
                const box = this._controls._thumbnailsBox;
                const node = box.get_theme_node();
                const ringTop = node.get_padding(St.Side.TOP) + node.get_border_width(St.Side.TOP) -
                    box._indicator.get_theme_node().get_border_width(St.Side.TOP);
                const namesBottom = Math.round(thumbnailHeight) - node.get_padding(St.Side.BOTTOM) -
                    node.get_border_width(St.Side.BOTTOM) + NAME_GAP * s + this._nameHeight;
                thumbnailRaise -= deskStripOffset(barBottom, ringTop, namesBottom, y - CARD_RING_OUTSET * s, CARD_CLEARANCE * s);
            } else {
                thumbnailRaise += CARD_STRIP_RAISE * s;
            }
        }
        // Shell.WorkspaceBackground reserves 12px on each edge. Compensate in
        // its endpoint box so its painted card, not the outer workspace, is 0.7.
        const outerHeight = height + 24 * s;
        return {scale, width: monitor.width * scale, height, thumbnailRaise,
            outerWidth: outerHeight * monitor.width / monitor.height, outerHeight, availableBottom: area.y + availableHeight,
            box: boxAt(side ? area.x - originalX : 0, (secondary ? 0 : area.y - monitor.y) + y - 12 * s, area.width, outerHeight)};
    }

    _inhibitThumbnailDrag(clone) {
        if (!this._thumbnailDrags || this._thumbnailDrags.has(clone))
            return;
        const gesture = clone._draggable._dndGesture;
        this._thumbnailDrags.set(clone, gesture.enabled);
        gesture.enabled = false;
        clone.connectObject('destroy', () => this._thumbnailDrags.delete(clone), this);
    }

    _trackWindowDrag(preview) {
        if (!this._enabled || !(preview instanceof WindowPreview) || !preview._workspace ||
            this._windowDrags.has(preview))
            return;
        const draggable = preview._draggable;
        const data = {draggable, opacity: draggable._dragActorOpacity, maxSize: draggable._dragActorMaxSize, drag: null,
            hold: preview.get_actions().find(action => action instanceof Clutter.LongPressGesture), lift: null};
        this._windowDrags.set(preview, data);
        draggable._dragActorOpacity = undefined;
        draggable._dragActorMaxSize = undefined;
        const updateCursor = draggable._updateCursor;
        const {NO_DROP, MOVE, GRABBING} = Clutter.CursorType;
        // stock: ui/dnd.js _Draggable
        draggable._updateCursor = cursor => {
            if (this._enabled && data.drag && (cursor === MOVE || (cursor === NO_DROP && !data.drag.refused)))
                cursor = GRABBING;
            return updateCursor.call(draggable, cursor);
        };
        draggable.startGesture.connectObject('may-recognize', () => !this._enabled ||
            !(this._deskDrag || this._gesture || this._adjustment.gestureInProgress ||
                this._controls._workspacesDisplay._gestureActive ||
                this._scroll.get_transition('value') || this._workspaceScrollLocked), this);
        // Shell's own long press, which already leaves the drag gesture running.
        data.hold.required_button = Clutter.BUTTON_PRIMARY;
        data.hold.connectObject('recognize', () => this._liftWindow(preview, data),
            'end', () => this._lowerWindow(preview, data), 'cancel', () => this._lowerWindow(preview, data), this);
        // Connected after Shell's handler, so the dragged window has its place and size by now.
        draggable.startGesture.connectObject('recognize', () => {
            if (data.drag && draggable._dragActor)
                this._moveWindowDrag(data, {dragActor: draggable._dragActor, x: draggable._dragX, y: draggable._dragY});
        }, this);
        preview.connectObject('drag-begin', () => this._beginWindowDrag(preview, data),
            'drag-cancelled', () => this._endWindowDrag(data),
            'drag-end', () => this._endWindowDrag(data),
            'destroy', () => {
                data.lift = null;
                data.hold.disconnectObject(this);
                this._endWindowDrag(data);
                delete draggable._updateCursor;
                draggable.startGesture.disconnectObject(this);
                this._windowDrags.delete(preview);
            }, this);
    }

    // A window held still grows around the pointer, so it shows that it can be moved before it is.
    _liftWindow(preview, data) {
        if (!this._enabled || preview.inDrag || !preview.has_allocation() || !Main.overview.visibleTarget ||
            this._adjustment.value !== 1 || this._closing)
            return;
        const {width, height} = preview;
        const [ok, localX, localY] = preview.transform_stage_point(...data.hold.get_point_event(-1).get_coords());
        if (!ok || width <= 0 || height <= 0)
            return;
        if (data.lift) {
            // Caught on its way back. A new record keeps the old motion's end from resetting it.
            data.lift = {...data.lift};
        } else {
            data.lift = {pivot: preview.get_pivot_point(), above: preview.get_next_sibling()};
            preview.get_parent().set_child_above_sibling(preview, null);
        }
        preview.set_pivot_point(Math.clamp(localX / width, 0, 1), Math.clamp(localY / height, 0, 1));
        const scale = holdScale(width, height, unit());
        this._easeDrag(preview, {scale_x: scale, scale_y: scale}, 150);
    }

    _lowerWindow(preview, data) {
        const {lift} = data;
        if (!lift || preview.inDrag)
            return;
        easeActor(preview, {scale_x: 1, scale_y: 1, duration: this._dragDuration(200), onStopped: () => {
            if (data.lift === lift)
                this._resetWindowLift(preview, data);
        }});
    }

    _resetWindowLift(preview, data) {
        const {lift} = data;
        if (!lift)
            return;
        data.lift = null;
        preview.remove_transition('scale-x');
        preview.remove_transition('scale-y');
        preview.set_scale(1, 1);
        preview.set_pivot_point(...lift.pivot);
        const parent = preview.get_parent();
        if (lift.above && parent && lift.above.get_parent() === parent)
            parent.set_child_below_sibling(preview, lift.above);
    }

    _windowDragDistance(rects, x, y) {
        let distance = Infinity;
        for (const {x1, y1, x2, y2} of rects)
            distance = Math.min(distance, Math.hypot(Math.max(x1 - x, 0, x - x2), Math.max(y1 - y, 0, y - y2)));
        return distance;
    }

    _beginWindowDrag(preview, data) {
        this._endWindowDrag(data);
        // Shell measures the window next. It gets the resting size, and the drag starts at the grown one.
        const lift = data.lift ? preview.scale_x : 1;
        this._resetWindowLift(preview, data);
        if (!this._enabled)
            return;
        const boxes = [...this._thumbnails.keys()].filter(box => box.mapped);
        const local = boxes.filter(box => box._monitorIndex === preview._workspace.monitorIndex);
        const rects = [];
        // A thumbnail's allocation is unscaled. Snapshot its transformed stored box
        // once, including its own scale and the strip's ancestors, in stage coordinates.
        for (const box of local.length ? local : boxes) {
            for (const thumbnail of box._thumbnails) {
                if (!thumbnail.mapped || !thumbnail.has_allocation() || thumbnail.state > ThumbnailState.NORMAL)
                    continue;
                const extents = thumbnail.get_transformed_extents();
                const width = extents.get_width(), height = extents.get_height();
                if (width > 0 && height > 0)
                    rects.push({x1: extents.origin.x, y1: extents.origin.y,
                        x2: extents.origin.x + width, y2: extents.origin.y + height, width, height});
            }
        }
        const {draggable} = data;
        const startX = draggable._dragStartX, startY = draggable._dragStartY;
        const nearest = rects.length ? rects.reduce((a, b) => this._windowDragDistance([a], startX, startY) <=
            this._windowDragDistance([b], startX, startY) ? a : b) : null;
        const drag = data.drag = {startX, startY, stripY: Math.max(...rects.map(rect => rect.y2)), rects, nearest,
            startDistance: this._windowDragDistance(rects, startX, startY), baseline: null, refused: false, lift,
            monitor: {dragMotion: event => {
                if (!this._enabled || data.drag !== drag || draggable._animationInProgress || event.source !== preview ||
                    event.dragActor !== draggable._dragActor)
                    return DND.DragMotionResult.CONTINUE;
                drag.refused = false;
                this._moveWindowDrag(data, event);
                const armed = drag.snap && this._moveSnapPreview(data, event);
                const sticky = preview.metaWindow.is_on_all_workspaces();
                const peek = armed ? null : this._peekCardAt(event.x, event.y, sticky ? null : preview);
                this._setDragPeek(sticky ? null : peek);
                if (peek && sticky) {
                    drag.refused = true;
                    return DND.DragMotionResult.NO_DROP;
                }
                return armed || peek ? DND.DragMotionResult.MOVE_DROP : DND.DragMotionResult.CONTINUE;
            }, dragDrop: event => {
                if (!this._enabled || data.drag !== drag || event.dropActor !== draggable._dragActor)
                    return DND.DragDropResult.CONTINUE;
                const [x, y] = event.clutterEvent.get_coords();
                drag.dropZone = drag.snap ? this._windowSnapAt(drag, x, y) : null;
                const sticky = preview.metaWindow.is_on_all_workspaces();
                const peek = drag.dropZone ? null : this._peekCardAt(x, y, sticky ? null : preview);
                this._setDragPeek(sticky ? null : peek);
                if (peek && sticky) {
                    // A pick can land on the active card behind the peek.
                    draggable._dragCancellable = false;
                    draggable._cancelDrag(event.clutterEvent.get_time());
                    return DND.DragDropResult.FAILURE;
                }
                if (peek)
                    return this._dropWindowOnPeek(peek.workspace, preview, draggable, event.clutterEvent);
                return DND.DragDropResult.CONTINUE;
            }}};
        this._beginSnapPreview(data, preview);
        this._queueHover(this._hoveredCard);
        DND.addDragMonitor(drag.monitor);
    }

    _peekCardAt(x, y, preview) {
        if (!Main.overview.visibleTarget || this._adjustment.value !== 1 || this._closing)
            return null;
        const monitor = this._snapMonitorAt(x, y);
        if (monitor < 0 || this._half?.monitor === monitor)
            return null;
        for (const data of this._cards.values()) {
            const {workspace} = data;
            if (workspace.monitorIndex === monitor && workspace.metaWorkspace && !workspace.metaWorkspace.active &&
                !data.exiting && this._cardContainsPoint(data, x, y) &&
                (!preview || workspace.handleDragOver(preview) === DND.DragMotionResult.MOVE_DROP))
                return data;
        }
        return null;
    }

    _dropWindowOnPeek(workspace, preview, draggable, event) {
        const time = event.get_time();
        const [, x, y] = workspace.transform_stage_point(...event.get_coords());
        // Workspace removal can destroy the dragged preview inside acceptDrop.
        // Match stock DND's accepted-target path before returning monitor SUCCESS.
        draggable._dragCancellable = false;
        let accepted = false;
        try {
            accepted = workspace.acceptDrop(preview, draggable._dragActor, x, y, time);
        } catch (error) {
            logError(error, 'Skipping overview peek drop target');
        }
        const actor = draggable._dragActor;
        if (!accepted && actor) {
            draggable._cancelDrag(time);
            return DND.DragDropResult.FAILURE;
        }
        if (actor?.get_parent() === Main.uiGroup) {
            if (draggable._restoreOnSuccess) {
                draggable._restoreDragActor(time);
                return DND.DragDropResult.SUCCESS;
            }
            actor.destroy();
        }
        draggable._updateCursor(Clutter.CursorType.DEFAULT);
        draggable.emit('drag-end', time, true);
        draggable._dragComplete();
        return DND.DragDropResult.SUCCESS;
    }

    _setDragPeek(data) {
        if (this._dragPeek === data)
            return;
        this._queueHover(this._dragPeek);
        this._dragPeek = data;
        this._queueHover(data);
    }

    _moveWindowDrag(data, event) {
        const {draggable, drag} = data;
        if (!drag.nearest && drag.lift === 1)
            return;
        const actor = event.dragActor;
        // Stock emits drag-begin BEFORE it reparents the actor and sets its scale
        // from the source's transformed size. That resulting scale is our 1.
        if (!drag.baseline) {
            const [transX, transY] = actor.get_translation();
            const width = actor.allocation.get_width() * actor.scale_x;
            const height = actor.allocation.get_height() * actor.scale_y;
            if (width <= 0 || height <= 0)
                return;
            drag.baseline = {scaleX: actor.scale_x, scaleY: actor.scale_y, transX, transY,
                offsetX: draggable._dragOffsetX + transX, offsetY: draggable._dragOffsetY + transY,
                target: drag.nearest ? Math.min(1, drag.nearest.width / width, drag.nearest.height / height) : drag.lift};
        }
        const progress = !drag.nearest ? 0 : drag.startY > drag.stripY
            ? (drag.startY - event.y) / (drag.startY - drag.stripY)
            : drag.startDistance > 0 ? 1 - this._windowDragDistance(drag.rects, event.x, event.y) / drag.startDistance : 1;
        const base = drag.baseline;
        const scale = drag.lift + (base.target - drag.lift) * Math.clamp(progress, 0, 1);
        actor.set_scale(base.scaleX * scale, base.scaleY * scale);
        // As in DND._updateActorPosition: scale the original grab offset, keeping
        // the actor's translation separate so the grabbed spot stays at the pointer.
        draggable._dragOffsetX = scale * base.offsetX - base.transX;
        draggable._dragOffsetY = scale * base.offsetY - base.transY;
        actor.set_position(Math.round(event.x + draggable._dragOffsetX), Math.round(event.y + draggable._dragOffsetY));
    }

    _snapMonitorAt(x, y) {
        return Main.layoutManager.monitors.findIndex(monitor =>
            x >= monitor.x && x < monitor.x + monitor.width && y >= monitor.y && y < monitor.y + monitor.height);
    }

    _beginSnapPreview(data, preview) {
        if (this._half || this._snapAction || !this._overviewSnapEnabled || this._adjustment.value !== 1 || !Main.overview.visibleTarget)
            return;
        const tiling = addonSlot(this._extension._features, 'tiling');
        const window = preview.metaWindow;
        if (!tiling || tiling._skipTiling(window) || !window.located_on_workspace(global.workspace_manager.get_active_workspace()))
            return;

        const {drag} = data;
        const scale = unit();
        const stripBottoms = new Map();
        for (const strip of this._thumbnails.keys()) {
            if (strip.mapped && strip.has_allocation()) {
                const extents = strip.get_transformed_extents();
                stripBottoms.set(strip._monitorIndex, extents.origin.y + extents.get_height());
            }
        }
        const areas = new Map();
        Main.layoutManager.monitors.forEach((monitor, index) => {
            if (monitor.inFullscreen)
                return;
            const zones = snapZoneRects(this._workArea(index), stripBottoms.get(index) ?? -Infinity, scale);
            if (zones)
                areas.set(index, zones);
        });
        if (!areas.size)
            return;
        const layer = new SnapZoneLayer(areas, (source, actor) =>
            source === preview && this._acceptWindowSnap(data, actor));
        drag.snap = {tiling, window, layer, areas, monitor: -1, target: null};
        layer.connectObject('destroy', () => {
            if (drag.snap?.layer === layer) {
                drag.snap.layer = null;
                this._endSnapPreview(data);
            }
        }, this);
        Main.uiGroup.add_child(layer);
    }

    _windowSnapAt(drag, x, y) {
        const snap = drag.snap;
        if (this._half || !Main.overview.visibleTarget || this._adjustment.value !== 1 ||
            !snap.window.located_on_workspace(global.workspace_manager.get_active_workspace()))
            return null;
        const monitor = this._snapMonitorAt(x, y);
        const target = snapZoneAt(snap.areas.get(monitor), x, y);
        return target ? {monitor, target} : null;
    }

    _moveSnapPreview(data, event) {
        const {drag} = data;
        const snap = drag.snap;
        if (!snap.actor) {
            snap.actor = event.dragActor;
            Main.uiGroup.set_child_below_sibling(snap.layer, snap.actor);
        }
        const zone = this._windowSnapAt(drag, event.x, event.y);
        const monitor = zone?.monitor ?? -1;
        const target = zone?.target ?? null;
        if (monitor !== snap.monitor || target !== snap.target) {
            snap.monitor = monitor;
            snap.target = target;
            const geometry = target ? snap.tiling.snapGeometry(snap.window, target, monitor) : null;
            const canSnap = geometry && snap.tiling.canSnap(snap.window, target, monitor, geometry.split);
            snap.layer.showOutline(canSnap ? geometry.rect : null);
        }
        return !!zone;
    }

    _acceptWindowSnap(data, actor) {
        const {drag, draggable} = data;
        const parent = draggable._dragOrigParent;
        if (!this._enabled || !drag?.dropZone || actor !== draggable._dragActor ||
            !parent || actor.get_parent() !== Main.uiGroup)
            return false;
        const {target, monitor} = drag.dropZone;
        const snap = drag.snap;
        const action = this._queueOverviewSnap(snap.tiling, snap.window, target, monitor, actor);
        if (!action)
            return false;
        action.source = this._snapPreviewRect(actor);
        if (this._restoreDesktopTrace)
            action.trace = this._startSnapTrace(snap.tiling, snap.window, monitor, 'overview-drop', 'snap.release');
        snap.layer.showOutline(action.rect);
        action.outline = snap.layer.takeOutline();
        action.outline.connectObject('destroy', () => { action.outline = null; }, action);

        Main.uiGroup.remove_child(actor);
        parent.add_child(actor);
        actor.set_scale(draggable._dragOrigScale, draggable._dragOrigScale);
        actor.fixed_position_set = false;
        actor.set_size(-1, -1);
        action.dragOpacity = draggable._dragOrigOpacity;
        actor.opacity = 0;
        return true;
    }

    _canOverviewSnap(workspace) {
        const monitor = Main.layoutManager.monitors[workspace.monitorIndex];
        return this._enabled && this._overviewSnapEnabled && !this._half && !this._snapAction &&
            Main.overview.visibleTarget && !!monitor && !monitor.inFullscreen &&
            this._adjustment.value === 1 && !this._workspaceScrollLocked &&
            !this._scroll.get_transition('value') && !this._controls._workspacesDisplay._gestureActive &&
            (!workspace.metaWorkspace || workspace.metaWorkspace.active);
    }

    _newHalfSession(tiling, window, side, monitor, workspace, split) {
        if (!oppositeSide(side) || !Main.layoutManager.monitors[monitor] ||
            Main.layoutManager.monitors[monitor].inFullscreen || !window.get_compositor_private() ||
            !window.located_on_workspace(workspace))
            return null;
        const windows = global.display.list_all_windows().filter(other => other.located_on_workspace(workspace));
        const skipTiling = tiling._skipTiling.bind(tiling);
        const candidates = snapAssistCandidates(windows, window, [], other => other.get_monitor() === monitor &&
            !other.skip_taskbar && !!other.get_compositor_private(), skipTiling);
        if (!candidates.length)
            return null;
        const stack = global.display.sort_windows_by_stacking(windows.filter(other =>
            other !== window && !other.minimized && other.showing_on_its_workspace())).reverse()
            .map(other => ({window: other, rect: other.get_frame_rect(),
                target: other.get_monitor() === monitor ? tiling.getTile(other) : null}));
        const region = halfSessionRegion(side, visibleTiles(stack),
            target => tiling.snapGeometry(window, target, monitor, split), tiling.dividerGap);
        return region ? {window, side, monitor, workspace, split, skipTiling, rect: region.rect, clone: null, chrome: new Map()} : null;
    }

    // Until our own show(), the desktop still owns gestures and another
    // overview request must open the full grid.
    get _landingHalf() {
        return !!this._half?.cancelLanding && !this._half.opening;
    }

    // Desktop snaps prepare the picker with the intended frame, before requesting it.
    startHalfSession(window, side, monitor = window.get_monitor(), geometry = null, cancelLanding = null) {
        const tiling = addonSlot(this._extension._features, 'tiling');
        if (!this._enabled || !oppositeSide(side) || this._half || this._snapAction || this._closing ||
            !tiling || window.minimized ||
            (!geometry && (window.get_monitor() !== monitor || tiling.getTile(window) !== side)))
            return false;
        const workspace = global.workspace_manager.get_active_workspace();
        const split = geometry?.split ?? tiling.getSplit(window) ?? 0.5;
        const half = this._newHalfSession(tiling, window, side, monitor, workspace, split);
        if (!half)
            return false;
        half.pending = !!geometry;
        half.targetFrame = geometry?.rect;
        if (cancelLanding) {
            const actor = window.get_compositor_private();
            // End only the native size effect so we open synchronously if another effect owns the transform.
            Main.wm._sizeChangeWindowDone(global.window_manager, actor);
            if (actor.scale_x === 1 && actor.scale_y === 1 && actor.translation_x === 0 && actor.translation_y === 0) {
                half.landing = actor;
                half.cancelLanding = cancelLanding;
            }
        }
        this._setHalfSession(half, null);
        if (half.cancelLanding)
            this._showHalfLanding(half);
        else
            this._showHalfClone(half);
        return this._half;
    }

    openHalfSession(half) {
        this._prepareHalfPicker(half, null);
        half.opening = true;
        Main.overview.show();
        half.opening = false;
        if (!Main.overview.visibleTarget || this._half !== half)
            return false;
        this._finishHalfLanding(half);
        this._showHalfClone(half);
        this._syncHalfChrome();
        return this._half === half;
    }

    _finishHalfLanding(half) {
        const actor = half.landing;
        half.cancelLanding = null;
        half.landing = null;
        actor.disconnectObject(half);
        actor.set_scale(1, 1);
        actor.translation_x = actor.translation_y = 0;
    }

    finishPendingHalfSession(half, accepted) {
        if (this._half !== half)
            return;
        const run = this._snapTrace;
        if (run?.desktop && !run.tileDone) {
            run.trace.mark('tile.done', {tiled: accepted});
            run.tileDone = true;
        }
        if (accepted) {
            half.pending = false;
            if (half.targetFrame) {
                half.targetFrame = null;
                this._placeHalfWindow(half);
            }
            this._announceHalfSetup();
        } else {
            this._clearHalfSession();
        }
    }

    _isHalfWorkspace(workspace) {
        return !!this._half && this._half.monitor === workspace.monitorIndex &&
            (!workspace.metaWorkspace || workspace.metaWorkspace === this._half.workspace);
    }

    _halfWorkspace() {
        return this._controls._workspacesDisplay._workspacesViews[this._half.monitor]?.getActiveWorkspace();
    }

    _halfFocusChain(workspace) {
        return workspace.get_focus_chain().filter(preview => preview instanceof WindowPreview &&
            preview.metaWindow !== this._half.window && preview.mapped && preview.can_focus);
    }

    _navigateHalfWorkspace(workspace, from, direction) {
        // St treats a can-focus Workspace as a single stop, and its previews sit
        // below a plain Clutter container. Use the layout's packed focus chain.
        const {TAB_FORWARD, TAB_BACKWARD, LEFT, RIGHT, UP} = St.DirectionType;
        const chain = this._halfFocusChain(workspace);
        const setup = this._half.setup;
        if (setup?.row.mapped && (direction === TAB_FORWARD || direction === TAB_BACKWARD))
            chain.push(setup.dismiss, setup.gear);
        const current = from && chain.find(preview => preview.contains(from));
        if (!current || direction === TAB_FORWARD || direction === TAB_BACKWARD) {
            const backward = direction === TAB_BACKWARD || direction === LEFT || direction === UP;
            const ordered = backward ? chain.reverse() : chain;
            const tab = backward ? TAB_BACKWARD : TAB_FORWARD;
            return ordered.slice(ordered.indexOf(current) + 1).some(preview => preview.navigate_focus(null, tab, false));
        }
        if (!current.has_allocation())
            return false;

        const horizontal = direction === LEFT || direction === RIGHT;
        const sign = direction === LEFT || direction === UP ? -1 : 1;
        const center = preview => {
            const {origin, size} = preview.get_transformed_extents();
            return [origin.x + size.width / 2, origin.y + size.height / 2];
        };
        const [x, y] = center(current);
        const next = chain.filter(preview => preview !== current && preview.has_allocation()).map(preview => {
            const [cx, cy] = center(preview);
            return {preview, forward: sign * (horizontal ? cx - x : cy - y), distance: Math.hypot(cx - x, cy - y)};
        }).filter(({forward}) => forward > 0).sort((a, b) => a.distance - b.distance)[0];
        return next?.preview.navigate_focus(null, direction, false) ?? false;
    }

    _halfSetupKey(event) {
        if (!this._half?.setup?.row.mapped || !Main.overview.visibleTarget || event.type() !== Clutter.EventType.KEY_PRESS)
            return Clutter.EVENT_PROPAGATE;
        const symbol = event.get_key_symbol();
        if (symbol !== Clutter.KEY_Tab && symbol !== Clutter.KEY_ISO_Left_Tab ||
            event.get_state() & (Clutter.ModifierType.CONTROL_MASK | Clutter.ModifierType.MOD1_MASK | Clutter.ModifierType.SUPER_MASK))
            return Clutter.EVENT_PROPAGATE;
        const workspace = this._halfWorkspace();
        const focus = global.stage.key_focus;
        if (!workspace || !focus || !(workspace.contains(focus) || this._half.setup.row.contains(focus)))
            return Clutter.EVENT_PROPAGATE;
        const backward = symbol === Clutter.KEY_ISO_Left_Tab || event.get_state() & Clutter.ModifierType.SHIFT_MASK;
        const direction = backward ? St.DirectionType.TAB_BACKWARD : St.DirectionType.TAB_FORWARD;
        return this._navigateHalfWorkspace(workspace, focus, direction) ||
            this._navigateHalfWorkspace(workspace, null, direction) ? Clutter.EVENT_STOP : Clutter.EVENT_PROPAGATE;
    }

    packBounds(workspace) {
        const index = workspace.monitorIndex;
        const geometry = this.cardGeometry(index);
        const {width} = workspace._container.layout_manager._workarea;
        const scale = geometry.outerWidth / width;
        const s = unit();
        if (!this._isHalfWorkspace(workspace)) {
            const inset = 12 * s / scale;
            return {x: inset, y: inset, width: width - 2 * inset, height: geometry.outerHeight / scale - 2 * inset};
        }
        const {x, y} = this._halfPackOrigin(index, geometry);
        return halfPackBounds(this._half.rect, x, y, scale, s, this._half.setup?.height);
    }

    _halfPackOrigin(index, geometry) {
        const area = this._workArea(index);
        const monitor = Main.layoutManager.monitors[index];
        const primary = index === Main.layoutManager.primaryIndex;
        return {
            x: (primary ? monitor.x : area.x) + geometry.box.x1 + (geometry.box.get_width() - geometry.outerWidth) / 2,
            y: (primary ? monitor.y : area.y) + geometry.box.y1,
        };
    }

    syncHalfSlots(workspace, lowest) {
        if (!this._isHalfWorkspace(workspace) || !this._half.setup)
            return;
        const {setup, monitor} = this._half;
        const geometry = this.cardGeometry(monitor);
        const scale = geometry.outerWidth / workspace._container.layout_manager._workarea.width;
        const bottom = lowest === null ? null : Math.round(this._halfPackOrigin(monitor, geometry).y + lowest * scale);
        if (setup.slotBottom !== bottom) {
            setup.slotBottom = bottom;
            this._queueHalfSetupLayout(this._half);
        }
    }

    _createHalfSetup(half) {
        const text = 'Choose a window for this side';
        const row = accessible(new St.BoxLayout({style_class: 'andromeda-snap-setup', accessible_name: text,
            opacity: 0, offscreen_redirect: Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY}));
        const pill = accessible(new St.BoxLayout({style_class: 'andromeda-desktop-snackbar andromeda-snap-setup-pill'}));
        const label = new St.Label({text, style_class: 'andromeda-desktop-snackbar-label', y_align: Clutter.ActorAlign.CENTER});
        label.clutter_text.set({line_wrap: true, line_wrap_mode: Pango.WrapMode.WORD_CHAR,
            ellipsize: Pango.EllipsizeMode.END});
        const dismiss = new St.Button({label: 'Dismiss', style_class: 'andromeda-desktop-snackbar-action',
            reactive: true, can_focus: true, y_align: Clutter.ActorAlign.CENTER});
        const gear = new St.Button({style_class: 'andromeda-desktop-snackbar andromeda-snap-setup-gear',
            reactive: true, can_focus: true, accessible_name: 'Window suggestions settings',
            child: new St.Icon({icon_name: 'emblem-system-symbolic', style_class: 'andromeda-snap-setup-icon'})});
        half.setup = {row, pill, label, dismiss, gear, height: 0, slotBottom: null, later: 0};
        pill.add_child(label);
        pill.add_child(dismiss);
        row.add_child(pill);
        row.add_child(gear);
        dismiss.connectObject('clicked', () => Main.overview.hide(), row);
        gear.connectObject('clicked', () => {
            Main.overview.hide();
            this._settings.set_string('prefs-initial-search', 'Window suggestions');
            this._extension.openPreferences();
        }, row);
        const group = Main.layoutManager.overviewGroup;
        const cover = Main.overview._coverPane;
        if (cover.visible)
            group.insert_child_below(row, cover);
        else
            group.add_child(row);
        for (const actor of [pill, label, dismiss])
            actor.connectObject('style-changed', () => this._queueHalfSetupLayout(half), row);
        const layers = [{x: 0, y: 3, blur: 6, alpha: 0.25}];
        addSoftShadow(pill, {radius: 24, layers});
        addSoftShadow(gear, {radius: 'capsule', layers});
        this._layoutHalfSetup(half);
        easeActor(row, {opacity: 255, duration: 150}, STANDARD_DECELERATE);
    }

    _queueHalfSetupLayout(half) {
        const {setup} = half;
        if (!setup.later) {
            setup.later = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
                setup.later = 0;
                if (this._half === half)
                    this._layoutHalfSetup(half);
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    _layoutHalfSetup(half) {
        const {setup, rect} = half;
        const {row, pill, label, dismiss, gear} = setup;
        const s = unit();
        label.ensure_style();
        const gap = row.get_theme_node().get_length('spacing');
        const labelTheme = label.get_theme_node();
        const pillTheme = pill.get_theme_node();
        const [, labelNatural] = label.clutter_text.get_preferred_width(-1);
        const [, lineHeight] = label.clutter_text.get_preferred_height(-1);
        const natural = labelTheme.adjust_preferred_width(labelNatural, labelNatural)[1];
        const maxLabelHeight = labelTheme.adjust_preferred_height(2 * lineHeight, 2 * lineHeight)[1];
        const [, actionWidth] = dismiss.get_preferred_width(-1);
        const chromeWidth = pillTheme.adjust_preferred_width(actionWidth, actionWidth)[1];
        const [, actionHeight] = dismiss.get_preferred_height(-1);
        const pillHeight = height => Math.ceil(pillTheme.adjust_preferred_height(height, height)[1]);
        const minHeight = pillHeight(actionHeight);
        const labelWidthFor = gearSize => Math.floor(Math.max(1, Math.min(natural, 512 * s,
            rect.width - 48 * s - gearSize - gap - chromeWidth)));
        const heightFor = labelWidth => pillHeight(Math.max(actionHeight,
            Math.min(maxLabelHeight, label.get_preferred_height(labelWidth)[1])));
        const gearSize = heightFor(labelWidthFor(minHeight));
        const labelWidth = labelWidthFor(gearSize);
        const height = heightFor(labelWidth);
        label.width = labelWidth;
        gear.set_size(height, height);
        const width = Math.ceil(labelWidth + chromeWidth + gap + height);
        const {x, y} = halfSetupPosition(rect, width, height, setup.slotBottom, s);
        row.set_size(width, height);
        row.set_position(x, y);
        const resized = setup.height && setup.height !== height;
        setup.height = height;
        if (resized)
            this._invalidateHalf(half);
    }

    _destroyHalfSetup(half) {
        const {setup} = half;
        if (!setup)
            return;
        if (setup.later)
            global.compositor.get_laters().remove(setup.later);
        for (const actor of [setup.pill, setup.label, setup.dismiss, setup.gear])
            actor.disconnectObject(setup.row);
        setup.row.destroy();
        half.setup = null;
    }

    _announceHalfSetup() {
        const half = this._half;
        const setup = half?.setup;
        if (!setup?.row.mapped || setup.announced || half.pending || !half.clone || !Main.overview.visibleTarget)
            return;
        setup.announced = true;
        setup.row.get_accessible().emit('announcement',
            `Snapped ${half.side}. Choose a window for the ${oppositeSide(half.side)} side.`);
    }

    _invalidateHalf(half) {
        const windows = this._feature._windows;
        for (const layout of windows?._layouts ?? []) {
            const workspace = layout._container.get_parent();
            const picker = workspace.monitorIndex === half.monitor &&
                (!workspace.metaWorkspace || workspace.metaWorkspace === half.workspace);
            if (picker || workspace.containsMetaWindow(half.window)) {
                this._halfSettling?.layouts.add(layout);
                windows._invalidate(layout);
            }
        }
    }

    _setHalfSession(half, preview) {
        this._half = half;
        this._syncHalfSessionBars();
        this._snapTrace?.trace.mark('half.set');
        this._watchHalfWindow(half);
        if (!half.cancelLanding)
            this._prepareHalfPicker(half, preview);
    }

    _prepareHalfPicker(half, preview) {
        this._createHalfSetup(half);
        this._pauseHalfClips(true);
        this._hideTooltip();
        this._halfOpacity.value = Main.overview.visibleTarget ? 1 : 0;
        this._syncSearch(true);
        this._syncProgress();
        this._invalidateHalf(half);
        const focus = global.stage.key_focus;
        if (focus && (focus === preview || [...half.chrome.keys()].some(actor => actor.contains(focus)))) {
            // Wait for packing and preview input to catch up with the new half.
            global.stage.connectObject('after-paint', () => {
                global.stage.disconnectObject(half);
                const current = global.stage.key_focus;
                // Moving across monitors can destroy the original preview and clear its focus.
                if (!Main.overview.visibleTarget || current && current !== global.stage && current !== focus)
                    return;
                const workspace = this._halfWorkspace();
                const next = workspace && this._halfFocusChain(workspace)[0];
                global.stage.set_key_focus(next ?? null);
            }, half);
        }
        easeAdjustment(this._halfOpacity, 0, {duration: HALF_SETTLE_TIME}, STANDARD_DECELERATE);
    }

    _placeHalfWindow(half) {
        const {window, landing, clone} = half;
        if (!landing && !clone)
            return;
        let {x, y, width, height} = window.get_buffer_rect();
        if (half.targetFrame) {
            const frame = window.get_frame_rect();
            const target = half.targetFrame;
            if (window.get_monitor() === half.monitor && matches(frame, target, 1)) {
                half.targetFrame = null;
            } else {
                x += target.x - frame.x;
                y += target.y - frame.y;
                width += target.width - frame.width;
                height += target.height - frame.height;
            }
        }
        if (landing) {
            const transform = landingTransform(landing, {x, y, width, height});
            landing.set_scale(transform.scaleX, transform.scaleY);
            landing.translation_x = transform.x;
            landing.translation_y = transform.y;
            return;
        }
        clone.set_position(Math.round(x), Math.round(y));
        clone.set_size(Math.round(width), Math.round(height));
    }

    _showHalfLanding(half) {
        const actor = half.landing;
        actor.set_pivot_point(0, 0);
        const place = () => this._placeHalfWindow(half);
        actor.connectObject('notify::position', place, 'notify::size', place, 'destroy', () => this._clearHalfSession(), half);
        place();
        this._snapTrace?.trace.mark('half.clone', {landing: true});
    }

    _showHalfClone(half, fade = false) {
        const {window} = half;
        const source = window.get_compositor_private();
        if (!source) {
            this._clearHalfSession();
            return;
        }
        const clone = half.clone = new Clutter.Clone({source, reactive: true, opacity: fade ? 0 : 255});
        clone.connectObject('destroy', () => { half.clone = null; }, half);
        this._placeHalfWindow(half);
        const click = new Clutter.ClickGesture({required_button: Clutter.BUTTON_PRIMARY});
        click.connectObject('recognize', () => {
            if (this._half === half && Main.overview.visibleTarget && !Main.overview.animationInProgress)
                Main.activateWindow(window);
        }, clone);
        clone.add_action(click);
        const pan = new Clutter.PanGesture({required_button: Clutter.BUTTON_PRIMARY,
            min_n_points: 1, max_n_points: 1, begin_threshold: 8 * unit()});
        pan.connectObject('may-recognize', () => this._half === half && !half.pending &&
            !this._snapAction && !!half.clone && Main.overview.visibleTarget, 'recognize', () => {
            if (half.dragLater)
                return;
            // Let recognition cancel the click before starting the window grab.
            half.dragLater = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
                half.dragLater = 0;
                this._dragHalfWindowOut(half, pan);
                return GLib.SOURCE_REMOVE;
            });
        }, clone);
        clone.add_action(pan);
        Main.layoutManager.overviewGroup.add_child(clone);
        this._snapTrace?.trace.mark('half.clone');
        this._announceHalfSetup();
        if (fade) {
            const outline = half.outline;
            if (outline) {
                easeActor(outline, {opacity: 0, duration: SNAP_OUTLINE_TIME, onComplete: () => {
                    outline.destroy();
                    if (this._snapTrace)
                        this._traceHalfSettled();
                }}, STANDARD_DECELERATE);
            }
            easeActor(clone, {opacity: 255, duration: SNAP_OUTLINE_TIME,
                onComplete: this._snapTrace ? () => this._traceHalfSettled() : undefined}, STANDARD_DECELERATE);
        }
    }

    _dragHalfWindowOut(half, pan) {
        const {window} = half;
        if (this._half !== half || pan.state !== Clutter.GestureState.RECOGNIZING || !window.get_compositor_private() ||
            !Main.overview.visibleTarget)
            return;
        // The first point: a later touch can join the gesture before this runs.
        const event = pan.get_point_event(0);
        const sprite = global.stage.get_context().get_backend().get_sprite(global.stage, event);
        // Another held button keeps the sequence alive after primary is released.
        if (sprite.get_role() === Clutter.SpriteRole.POINTER &&
            !(global.get_pointer()[2] & Clutter.ModifierType.BUTTON1_MASK))
            return;
        const time = event.get_time();
        const [x, y] = event.get_coords();
        Main.activateWindow(window, time);
        if (Main.overview.visibleTarget)
            return;
        half.dragOut = true;
        if (!window.begin_grab_op(Meta.GrabOp.MOVING, sprite, time, new Graphene.Point({x, y}))) {
            half.dragOut = false;
        } else if (half.clone && half.clone.opacity !== 255) {
            // A snap made in overview can still be fading its clone in.
            half.clone.remove_transition('opacity');
            half.clone.opacity = 255;
        }
    }

    _hideHalfActor(actor) {
        const half = this._half;
        if (!half.chrome.has(actor)) {
            half.chrome.set(actor, actor.opacity);
            actor.connectObject('destroy', () => half.chrome.delete(actor), half);
            Shell.util_set_hidden_from_pick(actor, true);
            actor.queue_relayout();
        }
        const opacity = Math.round(half.chrome.get(actor) * this._halfOpacity.value);
        if (actor.opacity !== opacity)
            actor.opacity = opacity;
    }

    _hideHalfStrip(strip) {
        if (!this._half || this._half.monitor !== strip._monitorIndex)
            return;
        strip.remove_transition('opacity');
        this._hideHalfActor(strip);
    }

    _syncHalfChrome() {
        const half = this._half;
        if (!half)
            return;
        for (const {workspace, chrome, background} of this._cards.values()) {
            if (workspace.monitorIndex !== half.monitor)
                continue;
            if (this._isHalfWorkspace(workspace)) {
                this._hideHalfActor(background);
                this._hideHalfActor(chrome);
            } else {
                this._hideHalfActor(workspace);
            }
        }
        // Timed opens attach the card chrome in the next refresh. Hide stock
        // backgrounds and peeks even if a frame paints before that refresh.
        for (const workspace of this._pendingCards) {
            if (workspace.monitorIndex === half.monitor)
                this._hideHalfActor(this._isHalfWorkspace(workspace) ? workspace._background : workspace);
        }
        for (const strip of this._thumbnails.keys())
            this._hideHalfStrip(strip);
        // prepareToEnterOverview can add secondary views after a desktop caller
        // has already installed the clone.
        const group = Main.layoutManager.overviewGroup;
        const cover = Main.overview._coverPane;
        if (half.clone?.get_parent() === group) {
            if (cover.visible && half.clone.get_next_sibling() !== cover)
                group.set_child_below_sibling(half.clone, cover);
            else if (!cover.visible && group.get_last_child() !== half.clone)
                group.set_child_above_sibling(half.clone, null);
        }
    }

    _clearHalfSession() {
        const half = this._half;
        if (!half)
            return;
        this._half = null;
        if (half.cancelLanding) {
            const cancel = half.cancelLanding;
            this._finishHalfLanding(half);
            cancel();
        }
        if (half.dragLater) {
            global.compositor.get_laters().remove(half.dragLater);
            half.dragLater = 0;
        }
        this._syncHalfSessionBars();
        this._pauseHalfClips(Main.overview.visibleTarget);
        global.stage.disconnectObject(half);
        half.window.disconnectObject(half);
        this._destroyHalfSetup(half);
        half.outline?.destroy();
        half.clone?.destroy();
        this._halfOpacity.remove_transition('value');
        this._restoreSnapPreview(half);
        half.preview?.disconnectObject(half);
        half.preview = null;
        for (const [actor, opacity] of half.chrome) {
            actor.disconnectObject(half);
            actor.opacity = opacity;
            Shell.util_set_hidden_from_pick(actor, false);
            actor.queue_relayout();
        }
        half.chrome.clear();
        this._invalidateHalf(half);
        if (this._enabled) {
            this._controls._updateThumbnailsBox();
            this._controls._workspacesDisplay._workspacesViews[half.monitor]?._updateThumbnailParams?.();
            this._syncSearch(true);
            this._syncProgress();
        }
        this._stopSnapTrace();
    }

    _syncHalfSessionBars() {
        this._extension._features?.get('status-bar')?._sync();
        addonSlot(this._extension._features, 'tiling')?.queueTaskbarFillets();
    }

    _watchHalfWindow(half) {
        const {window} = half;
        const place = () => this._placeHalfWindow(half);
        const revert = () => {
            this._cancelPendingSnap();
            this._clearHalfSession();
        };
        window.connectObject('position-changed', place, 'size-changed', place, 'unmanaged', revert, 'notify::minimized', () => {
            if (window.minimized)
                revert();
        }, 'workspace-changed', () => {
            if (!window.located_on_workspace(half.workspace))
                revert();
        }, half);
    }

    syncOverviewSnap(window, tiling, refusedTile, lateRefusal = false) {
        const half = this._half;
        if (half?.window === window && half.clone && !half.pending && !half.dragOut &&
            !tiling.isTileAwaiting(window, half.side, half.monitor) &&
            (refusedTile?.side === half.side && refusedTile.monitor === half.monitor ||
                window.get_monitor() !== half.monitor || tiling.getTile(window) !== half.side)) {
            this._cancelPendingSnap();
            this._clearHalfSession();
        }
        if (lateRefusal && this._enabled) {
            const {monitor} = refusedTile;
            if (Main.overview.visible && !Main.overview.visibleTarget) {
                const identity = tiling.getSnapMonitor(monitor);
                this._snapNoticeOnHidden = () => {
                    if (tiling.getSnapMonitor(monitor) === identity)
                        this._showSnapNotice(monitor, true);
                };
            } else {
                this._showSnapNotice(monitor, !Main.overview.visibleTarget);
            }
        }
    }

    cancelOverviewSnap() {
        this._clearSnapFeedback();
        this._cancelPendingSnap();
        this._clearHalfSession();
    }

    _hideHalfForDisplayChange() {
        if (!this._half && !this._snapAction)
            return;
        this._cancelPendingSnap();
        if (Main.overview.visibleTarget)
            Main.overview.hide();
        else if (!Main.overview.visible)
            this._clearHalfSession();
    }

    _queueOverviewSnap(tiling, window, side, monitor, preview, {fromKeyboard = false} = {}) {
        if (this._half || this._snapAction)
            return false;
        const identity = tiling.getSnapMonitor(monitor);
        const geometry = tiling.snapGeometry(window, side, monitor);
        if (!identity || Main.layoutManager.monitors[monitor]?.inFullscreen || !geometry ||
            !tiling.canSnap(window, side, monitor, geometry.split)) {
            this._showSnapNotice(monitor);
            return false;
        }
        const workspace = global.workspace_manager.get_active_workspace();
        const {rect, split} = geometry;
        const action = {tiling, window, side, monitor, workspace, identity, rect, split, preview, fromKeyboard};
        this._queueSnapAction(action);
        return action;
    }

    _snapPreviewRect(preview) {
        const {origin, size} = preview.get_transformed_extents();
        return {x: Math.round(origin.x), y: Math.round(origin.y),
            width: Math.round(size.width), height: Math.round(size.height)};
    }

    _pickHalfWindow(workspace, preview, time) {
        if (!this._isHalfWorkspace(workspace) || !Main.overview.visibleTarget)
            return false;
        if (this._snapAction)
            return true;
        const half = this._half;
        const tiling = addonSlot(this._extension._features, 'tiling');
        const {monitor, split} = half;
        const window = preview.metaWindow;
        const side = oppositeSide(half.side);
        const identity = tiling?.getSnapMonitor(monitor);
        if (!identity || !tiling.canSnap(window, side, monitor, split)) {
            Main.activateWindow(window, time);
            return true;
        }
        const source = this._snapPreviewRect(preview);
        let revealed = false;
        const reveal = () => {
            if (revealed)
                return;
            revealed = true;
            this._instantHalfExit = true;
            Main.activateWindow(window, time);
        };
        let snapped;
        try {
            snapped = tiling.snap(window, side, monitor, split, identity, {source, reveal});
        } catch (error) {
            logError(error);
            snapped = false;
        } finally {
            reveal();
        }
        Promise.resolve(snapped).catch(error => {
            logError(error);
            return false;
        }).then(done => {
            if (done === false && this._enabled && tiling.getSnapMonitor(monitor) === identity)
                this._showSnapNotice(monitor, true);
        });
        return true;
    }

    _queueSnapAction(action) {
        this._snapAction = action;
        action.preview?.connectObject('destroy', () => { action.preview = null; }, action);
        action.window.connectObject('unmanaged', () => {
            this._cancelPendingSnap();
            if (this._half?.window === action.window)
                this._clearHalfSession();
        }, action);
        action.later = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            action.later = 0;
            this._applySnapAction(action).catch(logError).finally(() => {
                if (this._snapAction === action)
                    this._cancelPendingSnap();
            });
            return GLib.SOURCE_REMOVE;
        });
    }

    async _applySnapAction(action) {
        const {tiling, window, side, monitor, workspace, identity, split, preview} = action;
        if (tiling.getSnapMonitor(monitor) !== identity || !window.located_on_workspace(workspace) ||
            global.workspace_manager.get_active_workspace() !== workspace)
            return;

        const minimized = window.minimized;
        const half = Main.overview.visibleTarget
            ? this._newHalfSession(tiling, window, side, monitor, workspace, split) : null;
        if (!half && Main.overview.visibleTarget)
            return this._snapDuringExit(action);
        if (half) {
            half.targetFrame = action.rect;
            if (preview) {
                half.preview = preview;
                half.dragOpacity = action.dragOpacity;
                preview.disconnectObject(action);
                preview.connectObject('destroy', () => { half.preview = null; }, half);
                action.preview = null;
            }
            this._setHalfSession(half, preview);
            if (action.outline)
                Main.layoutManager.overviewGroup.add_child(action.outline);
        } else {
            this._restoreSnapPreview(action);
        }

        let snapped;
        try {
            this._snapTrace?.trace.mark('tile.request');
            snapped = await tiling.snap(window, side, monitor, split, identity);
        } catch (error) {
            logError(error);
        }
        if (snapped && action.fromKeyboard)
            markUsed(this._settings, 'keyboard-quarters');
        if (this._snapAction !== action)
            return;
        if (half && snapped && action.outline) {
            const outline = half.outline = action.outline;
            action.outline = null;
            outline.disconnectObject(action);
            outline.connectObject('destroy', () => { half.outline = null; }, half);
        }
        if (half && !snapped)
            this._clearHalfSession();
        this._cancelPendingSnap(half && snapped);
        if (!snapped) {
            if (snapped !== null)
                this._showSnapNotice(monitor);
        } else if (half && Main.overview.visibleTarget) {
            if (minimized && window.minimized)
                window.unminimize();
            window.raise();
            this._showHalfClone(half, true);
        } else if (Main.overview.visibleTarget) {
            Main.activateWindow(window);
        }
    }

    async _snapDuringExit(action) {
        const {tiling, window, side, monitor, identity, split} = action;
        const source = action.source ?? (action.preview ? this._snapPreviewRect(action.preview) : null);
        const hidden = new Promise(resolve => { action.finishExit = resolve; });
        let revealed = false;
        const reveal = () => {
            if (revealed)
                return;
            revealed = true;
            const preview = action.preview;
            if (preview) {
                action.dragOpacity ??= preview.opacity;
                // WorkspaceLayout can update a minimized preview's opacity on the way out.
                preview.connectObject('notify::opacity', () => {
                    if (action.dragOpacity !== undefined && preview.opacity)
                        preview.opacity = 0;
                }, action);
                preview.opacity = 0;
            }
            Main.activateWindow(window);
        };
        let snapped;
        try {
            this._snapTrace?.trace.mark('tile.request');
            const motion = source ? {source, reveal, aboveOverview: true,
                onPrepared: cancel => { action.cancelMotion = cancel; }} : null;
            snapped = tiling.snap(window, side, monitor, split, identity, motion);
        } catch (error) {
            logError(error);
            snapped = false;
        } finally {
            reveal();
        }
        const done = await Promise.resolve(snapped).catch(error => {
            logError(error);
            return false;
        });
        if (done && action.fromKeyboard)
            markUsed(this._settings, 'keyboard-quarters');
        await hidden;
        if (done === false && this._snapAction === action && this._enabled && tiling.getSnapMonitor(monitor) === identity)
            this._showSnapNotice(monitor, true);
    }

    _cancelPendingSnap(keepTrace = false) {
        const action = this._snapAction;
        if (!action)
            return;
        this._snapAction = null;
        action.window.disconnectObject(action);
        if (action.later)
            global.compositor.get_laters().remove(action.later);
        this._restoreSnapPreview(action);
        action.cancelMotion?.();
        action.finishExit?.();
        action.preview?.disconnectObject?.(action);
        action.outline?.destroy();
        if (!keepTrace && action.trace && this._snapTrace === action.trace)
            this._stopSnapTrace();
    }

    _restoreSnapPreview(action) {
        if (action.preview && action.dragOpacity !== undefined) {
            const opacity = action.dragOpacity;
            delete action.dragOpacity;
            action.preview.opacity = opacity;
        }
    }

    _syncMotionTrace() {
        this._stopSnapTrace();
        this._restoreDesktopTrace?.();
        this._restoreDesktopTrace = null;
        if (!this._enabled || !this._settings.get_boolean('debug-motion-trace'))
            return;

        const begin = (tiling, window, side, monitor) => {
            if (!tiling._enabled || !oppositeSide(side) || Main.overview.visible)
                return null;
            const run = this._startSnapTrace(tiling, window, monitor, 'desktop-snap', 'tile.user', {side});
            return tiled => {
                if (!run.tileDone) {
                    run.trace.mark('tile.done', {tiled: tiled === true});
                    run.tileDone = true;
                }
                if (this._snapTrace === run && !this._half?.cancelLanding &&
                    (!run.showing || !Main.overview.visibleTarget || run.shown && run.firstFrame))
                    this._stopSnapTrace();
            };
        };
        snapTrace.begin = begin;
        this._restoreDesktopTrace = () => {
            if (snapTrace.begin === begin)
                snapTrace.begin = null;
        };
    }

    _startSnapTrace(tiling, window, monitor, reason, firstMark, data) {
        this._stopSnapTrace();
        const trace = new MotionTrace({path: this._extension.path, monitor: () => Main.layoutManager.monitors[monitor],
            markers: ['snap.release', 'half.set', 'tile.request', 'tile.acked', 'half.clone', 'half.settled',
                'tile.user', 'tile.done', 'overview.show', 'overview.firstFrame', 'overview.shown']});
        const run = this._snapTrace = {trace, window, desktop: reason === 'desktop-snap'};
        trace.start(reason);
        trace.mark(firstMark, data);
        trace.watch('half.clone', () => this._half?.clone);
        trace.watch('outline', () => this._snapAction?.outline ?? this._half?.outline);
        const preview = index => this._controls._workspacesDisplay._workspacesViews[monitor]?.getActiveWorkspace()
            ?._windows.filter(actor => actor.metaWindow !== window && actor.mapped)[index];
        trace.watch('grid.1', () => preview(0));
        trace.watch('grid.2', () => preview(1));
        trace.hook(this._feature._windows, '_invalidate', 'DesksWindows._invalidate');
        trace.hook(this, '_syncSearch', 'DesksOverview._syncSearch');
        trace.hook(this, '_stopClips', 'DesksOverview._stopClips');
        trace.hook(this, '_syncClips', 'DesksOverview._syncClips');
        trace.hook(tiling, '_syncDividers', 'WindowTiling._syncDividers');
        let checkGeometry, requested = false;
        trace.hook(tiling._resize, 'move', 'WindowResize.move', (moving, rect, _source, tolerance = 2) => {
            checkGeometry = null;
            if (moving !== window || requested)
                return;
            // A refused tile can request a second configure to restore the old frame.
            requested = true;
            checkGeometry = () => {
                if (!run.acked && matches(window.get_frame_rect(), rect, tolerance)) {
                    run.acked = true;
                    trace.mark('tile.acked');
                    window.disconnectObject(run);
                }
            };
            window.connectObject('position-changed', checkGeometry, 'size-changed', checkGeometry,
                'unmanaged', () => this._stopSnapTrace(), run);
        }, () => checkGeometry?.());
        return run;
    }

    _traceOverviewShow() {
        const run = this._snapTrace;
        if (run.showing)
            return;
        run.showing = true;
        run.trace.mark('overview.show');
        global.stage.connectObject('after-paint', () => {
            if (!Main.overview.visibleTarget || !Main.layoutManager.overviewGroup.mapped)
                return;
            global.stage.disconnectObject(run);
            run.trace.mark('overview.firstFrame');
            run.firstFrame = true;
            if (run.shown && run.tileDone)
                this._stopSnapTrace();
        }, run);
    }

    _traceHalfSettled() {
        if (this._snapTrace && !this._snapTrace.desktop && !this._halfSettling &&
            this._half?.clone?.opacity === 255 && !this._half.outline) {
            this._snapTrace.trace.mark('half.settled');
            this._stopSnapTrace();
        }
    }

    _stopSnapTrace() {
        const run = this._snapTrace;
        if (!run)
            return;
        this._snapTrace = null;
        global.stage.disconnectObject(run);
        run.window.disconnectObject(run);
        run.trace.stop();
    }

    handleOverviewTileBinding(tiling, target) {
        const focus = global.stage.key_focus;
        if (oppositeSide(target) && focus instanceof WindowPreview && !Main.overview._inWindowDrag &&
            this._canOverviewSnap(focus._workspace))
            this._queueOverviewSnap(tiling, focus.metaWindow, target, focus._workspace.monitorIndex, focus, {fromKeyboard: true});
    }

    _overviewSnapKey(event) {
        const focus = global.stage.key_focus;
        if (event.type() !== Clutter.EventType.KEY_PRESS || Main.actionMode !== Shell.ActionMode.OVERVIEW ||
            Main.overview._inWindowDrag || !(focus instanceof WindowPreview) || !this._canOverviewSnap(focus._workspace))
            return Clutter.EVENT_PROPAGATE;
        const tiling = addonSlot(this._extension._features, 'tiling');
        if (!tiling)
            return Clutter.EVENT_PROPAGATE;
        // Resolve the configured bindings before St treats these keys as arrows.
        const [pressed, latched, locked] = event.get_key_state();
        const modifiers = pressed | latched | (locked & ~Clutter.ModifierType.LOCK_MASK);
        const action = global.display.get_keybinding_action(event.get_key_code(), modifiers);
        const {TOGGLE_TILED_LEFT, TOGGLE_TILED_RIGHT} = Meta.KeyBindingAction;
        if (action !== TOGGLE_TILED_LEFT && action !== TOGGLE_TILED_RIGHT)
            return Clutter.EVENT_PROPAGATE;
        if (!(event.get_flags() & Clutter.EventFlags.FLAG_REPEATED))
            this.handleOverviewTileBinding(tiling, action === TOGGLE_TILED_LEFT ? 'left' : 'right');
        return Clutter.EVENT_STOP;
    }

    _showSnapNotice(monitor, desktop = false) {
        if ((desktop ? Main.overview.visible : !Main.overview.visibleTarget) || !Main.layoutManager.monitors[monitor] ||
            Main.layoutManager.monitors[monitor].inFullscreen)
            return;
        this._snapNotice?.destroy();
        const notice = new DesktopSnackbar("This app can't be split");
        this._snapNotice = notice;
        notice.connectObject('destroy', () => { this._snapNotice = null; }, this);
        notice.open(this._workArea(monitor), unit());
    }

    _endSnapPreview({drag}) {
        const snap = drag?.snap;
        if (!snap)
            return;
        drag.snap = drag.dropZone = null;
        snap.layer?.destroy();
    }

    _clearSnapFeedback(endDrag = false) {
        for (const data of this._windowDrags.values()) {
            if (endDrag)
                this._endWindowDrag(data);
            else
                this._endSnapPreview(data);
        }
        this._setDragPeek(null);
        this._snapNoticeOnHidden = null;
        this._snapNotice?.destroy();
    }

    _endWindowDrag(data) {
        if (!data.drag)
            return;
        this._releasedPeek = this._dragPeek;
        this._setDragPeek(null);
        this._queueHover(this._hoveredCard);
        DND.removeDragMonitor(data.drag.monitor);
        this._endSnapPreview(data);
        data.drag = null;
    }

    _restoreWindowDrags() {
        for (const [preview, data] of this._windowDrags) {
            this._endWindowDrag(data);
            data.hold.disconnectObject(this);
            data.hold.required_button = 0;
            this._resetWindowLift(preview, data);
            preview.disconnectObject(this);
            data.draggable.startGesture.disconnectObject(this);
            delete data.draggable._updateCursor;
            data.draggable._dragActorOpacity = data.opacity;
            data.draggable._dragActorMaxSize = data.maxSize;
        }
        this._windowDrags.clear();
    }

    _removeDeskDragFilter() {
        if (this._deskDragFilter)
            Clutter.Event.remove_filter(this._deskDragFilter);
        this._deskDragFilter = null;
    }

    _canDragDesk() {
        return this._enabled && this._feature.count > 1 && !this._editing &&
            !this._feature._removals.size && !this._deskExits.size && !this._deskEntries.size &&
            !this._removalGlides.size && Main.overview.visibleTarget && !Main.overview.animationInProgress &&
            this._adjustment.value === 1 && !this._closing && !this._gesture &&
            !this._adjustment.gestureInProgress && !this._scroll.get_transition('value') &&
            !this._appGridActive();
    }

    _deskDragEvent(event) {
        if (!this._enabled)
            return Clutter.EVENT_PROPAGATE;
        const type = event.type();
        const press = type === Clutter.EventType.BUTTON_PRESS || type === Clutter.EventType.TOUCH_BEGIN;
        let drag = this._deskDrag;
        if (drag && (type === Clutter.EventType.KEY_PRESS && event.get_key_symbol() === Clutter.KEY_Escape ||
            press && (drag.started || type === Clutter.EventType.BUTTON_PRESS && event.get_button() !== Clutter.BUTTON_PRIMARY))) {
            this._cancelDeskDrag();
            return Clutter.EVENT_STOP;
        }
        if (!drag && press && this._canDragDesk() &&
            (type === Clutter.EventType.TOUCH_BEGIN || event.get_button() === Clutter.BUTTON_PRIMARY)) {
            const actor = global.stage.get_event_actor(event);
            const coords = event.get_coords();
            for (const box of this._thumbnails.keys()) {
                if (!actor || !box.contains(actor))
                    continue;
                const [ok, x, y] = box.transform_stage_point(...coords);
                const viewport = this._strips.get(box)?.viewport;
                if (!ok || this._thumbnailButtonAt(box, x, y) || viewport && (x < viewport[0] || x > viewport[1]))
                    break;
                const thumbnail = box._thumbnails.find(({allocation: a}) =>
                    x >= a.x1 && x <= a.x2 && y >= a.y1 && y <= a.y2);
                if (thumbnail) {
                    this._deskDrag = {box, thumbnail, start: coords, touchSlot: event.get_event_sequence()?.get_slot(),
                        device: event.get_source_device(), started: false, phase: 'press', edge: 0, last: coords, actions: []};
                    this._armDeskHold(this._deskDrag);
                }
                break;
            }
            return Clutter.EVENT_PROPAGATE;
        }
        if (!drag || drag.phase === 'cancel' || drag.phase === 'drop')
            return Clutter.EVENT_PROPAGATE;
        const touch = [Clutter.EventType.TOUCH_UPDATE, Clutter.EventType.TOUCH_END, Clutter.EventType.TOUCH_CANCEL].includes(type);
        const motion = type === Clutter.EventType.MOTION || type === Clutter.EventType.TOUCH_UPDATE;
        const release = type === Clutter.EventType.BUTTON_RELEASE || type === Clutter.EventType.TOUCH_END;
        if ((touch || motion || release) && (event.get_event_sequence()?.get_slot() !== drag.touchSlot ||
            touch && event.get_source_device() !== drag.device))
            return Clutter.EVENT_PROPAGATE;
        if (type === Clutter.EventType.TOUCH_CANCEL) {
            this._cancelDeskDrag();
            return drag.started ? Clutter.EVENT_STOP : Clutter.EVENT_PROPAGATE;
        }
        if (motion) {
            const coords = event.get_coords();
            drag.last = coords;
            if (drag.phase === 'scroll') {
                this._scrollStripByTouch(drag, event);
                return Clutter.EVENT_STOP;
            }
            if (!drag.started) {
                const dx = coords[0] - drag.start[0], dy = coords[1] - drag.start[1];
                const threshold = St.Settings.get().drag_threshold * unit();
                if (Math.hypot(dx, dy) < threshold)
                    return Clutter.EVENT_PROPAGATE;
                // A finger that moves before the hold scrolls a strip that doesn't fit, or leaves the overview.
                const intent = touch ? stripTouchIntent(dx, dy, this._strips.get(drag.box).max > 0.5) : 'drag';
                if (intent === 'swipe') {
                    this._cancelDeskDrag(true);
                    return Clutter.EVENT_PROPAGATE;
                }
                if (intent === 'scroll') {
                    this._startStripTouch(drag, event);
                    return Clutter.EVENT_STOP;
                }
                if (!this._canDragDesk() || !this._startDeskDrag(drag)) {
                    this._cancelDeskDrag(true);
                    return Clutter.EVENT_PROPAGATE;
                }
            }
            const [ok, x] = drag.box.transform_stage_point(...coords);
            if (ok)
                this._moveDeskDrag(drag, x);
            return Clutter.EVENT_STOP;
        }
        if (release) {
            if (drag.phase === 'scroll') {
                this._endStripTouch(drag, event);
                return Clutter.EVENT_PROPAGATE;
            }
            if (drag.started) {
                this._dropDeskDrag(drag);
                return Clutter.EVENT_STOP;
            }
            this._cancelDeskDrag(true);
        }
        return drag.started ? Clutter.EVENT_STOP : Clutter.EVENT_PROPAGATE;
    }

    // Holding a desk still lifts it, so it shows that it can be moved before it is.
    _armDeskHold(drag) {
        drag.hold = GLib.timeout_add(GLib.PRIORITY_DEFAULT,
            global.stage.get_context().get_settings().long_press_duration, () => {
                drag.hold = 0;
                drag.start = drag.last;
                if (this._deskDrag === drag && (!this._canDragDesk() || !this._startDeskDrag(drag)))
                    this._cancelDeskDrag(true);
                return GLib.SOURCE_REMOVE;
            });
    }

    _clearDeskHold(drag) {
        if (drag.hold)
            GLib.source_remove(drag.hold);
        drag.hold = 0;
    }

    _inhibitDeskClicks(drag) {
        drag.signals = new TransientSignalHolder(drag.box);
        const inhibitClicks = actor => {
            for (const action of actor.get_actions()) {
                if (action instanceof Clutter.ClickGesture) {
                    drag.actions.push({actor, action, enabled: action.enabled});
                    action.enabled = false;
                    actor.connectObject('destroy', () => {
                        drag.actions = drag.actions.filter(record => record.actor !== actor);
                    }, drag.signals);
                }
            }
            for (const child of actor.get_children())
                inhibitClicks(child);
        };
        inhibitClicks(drag.box);
    }

    _startStripTouch(drag, event) {
        this._clearDeskHold(drag);
        const strip = this._strips.get(drag.box);
        strip.adjustment.remove_transition('value');
        drag.phase = 'scroll';
        drag.offset = strip.offset;
        drag.scale = drag.box.get_transformed_size()[0] / drag.box.width || 1;
        // From here, not from the press, so the strip doesn't jump by the threshold.
        drag.start = drag.last;
        drag.samples = [[event.get_time(), drag.last[0]]];
        this._inhibitDeskClicks(drag);
        this._hoverThumbnails(drag.box, null);
    }

    _scrollStripByTouch(drag, event) {
        const time = event.get_time();
        drag.samples.push([time, drag.last[0]]);
        while (drag.samples.length > 2 && drag.samples[0][0] < time - 100)
            drag.samples.shift();
        this._setStrip(drag.box, this._strips.get(drag.box), drag.offset - (drag.last[0] - drag.start[0]) / drag.scale);
    }

    // The strip coasts on for a moment, as far as the finger was fast.
    _endStripTouch(drag, event) {
        const [time, x] = drag.samples[0];
        const elapsed = event.get_time() - time;
        const {box, last, scale} = drag;
        this._cancelDeskDrag(true);
        if (elapsed > 0 && elapsed < 200 && this._dragDuration(1)) {
            const strip = this._strips.get(box);
            this._easeStrip(box, strip, strip.offset - (last[0] - x) / elapsed / scale * 150);
        }
    }

    _startDeskDrag(drag) {
        const {box, thumbnail} = drag;
        if (box._thumbnails.some(actor => actor.state !== ThumbnailState.NORMAL ||
            actor.slide_position !== 0 || actor.collapse_fraction !== 0))
            return false;
        const strip = this._strips.get(box);
        strip.adjustment.remove_transition('value');
        drag.offset = strip.offset;
        const allocations = new Map(box.get_children().map(child => [child, child.allocation.copy()]));
        drag.slots = box._thumbnails.map(actor => {
            const {x1, x2} = allocations.get(actor);
            return {actor, center: (x1 + x2) / 2 + strip.offset, width: x2 - x1, translation: 0};
        });
        drag.from = drag.gap = box._thumbnails.indexOf(thumbnail);
        drag.order = [...box._thumbnails];
        drag.slot = drag.slots[drag.from];
        if (!drag.slot || drag.slots.some(slot => slot.width <= 0))
            return false;
        drag.sign = drag.slots[1].center > drag.slots[0].center ? 1 : -1;
        drag.minCenter = Math.min(drag.slots[0].center, drag.slots.at(-1).center);
        drag.maxCenter = Math.max(drag.slots[0].center, drag.slots.at(-1).center);
        drag.slotByActor = new Map(drag.slots.map(slot => [slot.actor, slot]));
        drag.viewportBounds = strip.viewport ? [strip.viewport[0] + drag.slot.width / 2,
            strip.viewport[1] - drag.slot.width / 2] : null;
        drag.grab = global.stage.grab(box);
        if (!drag.grab)
            return false;
        this._clearDeskHold(drag);
        drag.started = true;
        drag.phase = 'drag';
        const [, x] = box.transform_stage_point(...drag.start);
        drag.pointerX = x;
        drag.pointerOffset = drag.slot.center - strip.offset - x;
        drag.pivot = thumbnail.get_pivot_point();
        this._inhibitDeskClicks(drag);
        // A single viewport clips translations as well as the allocated slots. Per-actor
        // clips would travel with each thumbnail and cut a sliding desk at its old edge.
        drag.children = box.get_children();
        drag.layer = new ThumbnailDragLayer();
        box.add_child(drag.layer);
        const items = new Set([...this._stripItems(box, false), box._dropPlaceholder]);
        drag.bottom = Math.max(...drag.children.filter(child => items.has(child)).map(child => allocations.get(child).y2));
        for (const child of drag.children) {
            if (!items.has(child))
                continue;
            child.remove_clip();
            box.remove_child(child);
            drag.layer.add_child(child);
        }
        this._clipStrip(box, strip);
        for (const child of drag.layer.get_children())
            child.allocate(allocations.get(child));
        // The other desks' glass is painted behind the whole strip. The lifted one passes over their windows, so it needs
        // a surface of its own in front of them: a layer that glass can be painted for, or its solid color without glass.
        drag.lift = new ThumbnailDragLayer();
        drag.layer.add_child(drag.lift);
        drag.lift.allocate(boxAt(0, 0, box.allocation.get_width(), box.allocation.get_height()));
        drag.layer.remove_child(thumbnail);
        drag.lift.add_child(thumbnail);
        thumbnail.allocate(allocations.get(thumbnail));
        thumbnail.add_style_class_name(`${PREFIX}-thumbnail-lifted`);
        this._syncGlass();
        drag.layer.set_child_above_sibling(this._names.get(thumbnail).button, null);
        thumbnail.set_pivot_point(0.5, 0.5);
        this._easeDrag(thumbnail, {scale_x: 1.08, scale_y: 1.08}, 150);
        for (const data of this._names.values()) {
            this._syncNameGrowth(data);
            this._syncThumbnailClose(data, false);
        }
        this._easeDrag(box._indicator, {opacity: 0}, 100);
        this._hideTooltip();
        return true;
    }

    _easeDrag(actor, values, duration, onComplete = null) {
        easeActor(actor, {...values, duration: this._dragDuration(duration), ...(onComplete ? {onComplete} : {})});
    }

    _dragDuration(duration) {
        const settings = St.Settings.get();
        return this._enabled && !this._closing && settings.enable_animations &&
            settings.reducedMotion !== St.ReducedMotion.REDUCE ? duration : 0;
    }

    _moveDeskDrag(drag, pointerX) {
        if (this._deskDrag !== drag || drag.phase !== 'drag')
            return;
        drag.pointerX = pointerX;
        const strip = this._strips.get(drag.box);
        let center = pointerX + drag.pointerOffset;
        let travel = center;
        if (drag.viewportBounds) {
            const [left, right] = drag.viewportBounds;
            center = Math.clamp(center, left, right);
            // Count overtravel only after scrolling has exposed the end desk.
            // Until then the viewport and edge repeat must reveal each hidden desk.
            travel = Math.clamp(travel, strip.offset > 0.5 ? left : -Infinity,
                strip.offset < strip.max - 0.5 ? right : Infinity);
        }
        travel += strip.offset;
        center = Math.clamp(center + strip.offset, drag.minCenter, drag.maxCenter);
        drag.center = center;
        drag.thumbnail.translation_x = Math.round(center - drag.slot.center);
        // Reaching the next slot's center moves its desk into the gap. The reverse
        // crossing uses the new neighbor's slot, so a still pointer cannot flip it back.
        for (const direction of [1, -1]) {
            while (drag.gap + direction >= 0 && drag.gap + direction < drag.order.length) {
                const next = drag.gap + direction;
                const slot = drag.slots[next];
                if ((travel - slot.center) * direction * drag.sign < 0)
                    break;
                const neighbor = drag.order[next];
                drag.order[drag.gap] = neighbor;
                drag.order[next] = drag.thumbnail;
                const original = drag.slotByActor.get(neighbor);
                const translation = Math.round(drag.slots[drag.gap].center - original.center);
                if (original.translation !== translation) {
                    original.translation = translation;
                    // Keep the current drawn translation when reversing an unfinished slide.
                    neighbor.remove_transition('translation-x');
                    this._easeDrag(neighbor, {translation_x: translation}, 200);
                }
                drag.gap = next;
            }
        }
        const visibleCenter = center - strip.offset;
        const edge = strip.viewport ? (visibleCenter - drag.slot.width * 1.08 / 2 <= strip.viewport[0] && strip.offset > 0.5 ? -1 :
            visibleCenter + drag.slot.width * 1.08 / 2 >= strip.viewport[1] && strip.offset < strip.max - 0.5 ? 1 : 0) : 0;
        this._setDragEdge(drag, edge);
    }

    _setDragEdge(drag, direction) {
        if (drag.edgeDirection === direction)
            return;
        if (drag.edge)
            GLib.source_remove(drag.edge);
        drag.edge = 0;
        drag.edgeDirection = direction;
        if (!direction)
            return;
        const step = () => {
            const strip = this._strips.get(drag.box);
            const pitch = Math.abs(drag.slots[1].center - drag.slots[0].center);
            this._easeStrip(drag.box, strip, strip.offset + direction * pitch);
        };
        step();
        // The adjustment's notifications update the gap and stop this repeat at an end.
        if (drag.edgeDirection !== direction)
            return;
        drag.edge = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 300, () => {
            if (this._deskDrag !== drag || drag.phase !== 'drag' || drag.edgeDirection !== direction) {
                drag.edge = 0;
                return GLib.SOURCE_REMOVE;
            }
            step();
            return drag.edge ? GLib.SOURCE_CONTINUE : GLib.SOURCE_REMOVE;
        });
    }

    _releaseDeskDragInput(drag) {
        this._clearDeskHold(drag);
        if (drag.edge)
            GLib.source_remove(drag.edge);
        drag.edge = 0;
        drag.grab?.dismiss();
        drag.grab = null;
        if (!drag.inputReleased) {
            drag.inputReleased = true;
            this._strips.get(drag.box)?.adjustment.remove_transition('value');
        }
    }

    _restoreDeskDrag(drag, destroyedBox = null) {
        this._releaseDeskDragInput(drag);
        drag.signals?.destroy();
        drag.signals = null;
        if (drag.box === destroyedBox)
            return;
        for (const {action, enabled} of drag.actions)
            action.enabled = enabled;
        drag.actions = [];
        if (!drag.started)
            return;
        for (const slot of drag.slots) {
            const actor = slot.actor;
            if (!this._names.has(actor))
                continue;
            actor.remove_transition('translation-x');
            actor.translation_x = 0;
            if (actor === drag.thumbnail) {
                actor.remove_transition('scale-x');
                actor.remove_transition('scale-y');
                actor.set_scale(1, 1);
                actor.set_pivot_point(...drag.pivot);
            }
        }
        if (drag.layer) {
            this._glass.update?.(drag.lift, null);
            for (const [index, child] of drag.children.entries()) {
                const parent = child.get_parent();
                if (parent !== drag.layer && parent !== drag.lift)
                    continue;
                parent.remove_child(child);
                drag.box.add_child(child);
                drag.box.set_child_at_index(child, index);
            }
            if (this._names.has(drag.thumbnail))
                drag.thumbnail.remove_style_class_name(`${PREFIX}-thumbnail-lifted`);
            destroyFromStockParent(drag.layer);
            drag.layer = drag.lift = null;
            this._syncGlass();
        }
        if (drag.snap) {
            drag.box._indicator.remove_transition('opacity');
            drag.box._indicator.opacity = 255;
        } else
            this._easeDrag(drag.box._indicator, {opacity: 255}, 100);
        for (const data of this._names.values())
            this._syncNameGrowth(data);
        drag.box.queue_relayout();
    }

    _cancelDeskDrag(immediate = false, destroyedBox = null) {
        const drag = this._deskDrag;
        if (!drag)
            return;
        this._releaseDeskDragInput(drag);
        if (immediate || !drag.started || drag.box === destroyedBox) {
            this._deskDrag = null;
            drag.snap = true;
            this._restoreDeskDrag(drag, destroyedBox);
            return;
        }
        if (drag.phase === 'cancel')
            return;
        drag.phase = 'cancel';
        this._easeStrip(drag.box, this._strips.get(drag.box), drag.offset);
        for (const slot of drag.slots) {
            if (slot.actor !== drag.thumbnail)
                this._easeDrag(slot.actor, {translation_x: 0}, 200);
        }
        this._easeDrag(drag.thumbnail, {translation_x: 0, scale_x: 1, scale_y: 1}, 200, () => {
            if (this._deskDrag !== drag)
                return;
            this._deskDrag = null;
            this._restoreDeskDrag(drag);
        });
    }

    _dropDeskDrag(drag) {
        this._releaseDeskDragInput(drag);
        drag.phase = 'drop';
        this._easeDrag(drag.thumbnail, {translation_x: Math.round(drag.slots[drag.gap].center - drag.slot.center),
            scale_x: 1, scale_y: 1}, 200, () => {
            if (this._deskDrag !== drag)
                return;
            // Detaching from the drag layer clears Clutter's stored allocations.
            // Capture the drawn slots before restoring the stock parent.
            const flip = drag.gap !== drag.from ? this.captureReorder() : null;
            this._deskDrag = null;
            this._restoreDeskDrag(drag);
            if (drag.gap !== drag.from)
                this._feature.reorderDesk(drag.from, drag.gap, flip);
        });
    }

    _reorderName(data, event) {
        const key = event.get_key_symbol();
        if (!(event.get_state() & Clutter.ModifierType.CONTROL_MASK) || ![Clutter.KEY_Left, Clutter.KEY_Right].includes(key))
            return Clutter.EVENT_PROPAGATE;
        if (this._deskDrag || !this._canDragDesk())
            return Clutter.EVENT_STOP;
        const rtl = Clutter.get_default_text_direction() === Clutter.TextDirection.RTL;
        const from = data.workspace.metaWorkspace.index();
        const to = from + ((key === Clutter.KEY_Right) !== rtl ? 1 : -1);
        if (this._feature.reorderDesk(from, to))
            data.button.grab_key_focus();
        return Clutter.EVENT_STOP;
    }

    _styleThumbnails(actor) {
        if (this._thumbnails.has(actor))
            return;
        this._syncNames(actor);
        // ThumbnailsBox uses this field in both preferred size and allocation;
        // changing the getter alone leaves the internal thumbnail scale stock.
        this._thumbnails.set(actor, actor.maxThumbnailScale);
        actor._maxThumbnailScale *= THUMBNAIL_SCALE_FACTOR;
        this._thumbnailHeights.clear();
        this._thumbnailScales.clear();
        this._geometry.clear();
        actor.queue_relayout();
        actor.add_style_class_name(`${PREFIX}-thumbnails`);
        for (const thumbnail of actor._thumbnails)
            this._clipThumbnail(thumbnail);
        const add = accessible(new St.Button({style_class: `${PREFIX}-thumbnail-add`, can_focus: true, track_hover: true,
            accessible_name: 'New desk', child: new DeskIcon({icon_name: 'list-add-symbolic',
                style_class: `${PREFIX}-thumbnail-add-icon`})}));
        add.connect('clicked', () => {
            const desk = this._feature.addDesk();
            desk?.activate(global.get_current_time());
        });
        add.connect('notify::hover', () => this._showTooltip(add));
        add.connect('destroy', () => {
            this._hideTooltip();
            if (this._thumbnailAdds.get(actor) === add)
                this._thumbnailAdds.delete(actor);
        });
        this._thumbnailAdds.set(actor, add);
        actor.add_child(add);
        this._createStrip(actor);
        // The thumbnails aren't reactive: the box gets the pointer and finds the one under it.
        actor.connectObject('destroy', () => {
            this._cancelDeskDrag(true, actor);
            this._geometry.clear();
            this._thumbnailHeights.clear();
            this._thumbnailScales.clear();
            this._thumbnails.delete(actor);
            this._strips.delete(actor);
        }, 'motion-event', (_actor, event) => {
                this._hoverThumbnails(actor, event.get_coords());
                return Clutter.EVENT_PROPAGATE;
            }, 'leave-event', (_actor, event) => {
                const related = event.get_related();
                if (!related || !actor.contains(related))
                    this._hoverThumbnails(actor, null);
                return Clutter.EVENT_PROPAGATE;
            }, this);
    }

    // Stock offsets the strip by half of what max-scale thumbnails would need, so once
    // many desks shrink them it slides right and off the screen. Move the stock
    // children back so the thumbnails are centered in the content box. Shrunk thumbnails
    // also drop to the middle of the band full-size ones fill (their names follow).
    _centreThumbnails(actor, allocation, strip) {
        const boxes = actor._thumbnails.map(thumbnail => thumbnail.allocation);
        if (!boxes.length || !actor._porthole)
            return;
        const node = actor.get_theme_node();
        const content = node.get_content_box(allocation);
        const left = Math.min(...boxes.map(b => b.x1));
        const right = Math.max(...boxes.map(b => b.x2));
        let dx = Math.round(content.x1 + (content.get_width() - (right - left)) / 2 - left);
        if (strip?.viewport)
            dx = this._scrollStrip(actor, strip, left, right);
        // Stock's height at max scale: its allocation takes the vertical padding off it.
        const height = actor._porthole.height;
        const full = Math.round(height * actor._maxThumbnailScale - node.get_vertical_padding());
        const dy = Math.max(0, Math.round((full - Math.round(height * actor._scale)) / 2));
        if (dx === 0 && dy === 0)
            return;
        for (const child of [...actor._thumbnails, actor._indicator, actor._dropPlaceholder]) {
            const {x1, y1, x2, y2} = child.allocation;
            child.allocate(new Clutter.ActorBox({x1: x1 + dx, y1: y1 + dy, x2: x2 + dx, y2: y2 + dy}));
        }
    }

    _createStrip(actor) {
        const strip = {offset: 0, max: 0, viewport: null, reveal: true,
            adjustment: new St.Adjustment({actor, lower: 0, upper: 1e6, value: 0}), arrows: [],
            signals: new TransientSignalHolder(actor)};
        for (const [icon, name, direction] of [['go-previous-symbolic', 'Scroll desks left', -1],
            ['go-next-symbolic', 'Scroll desks right', 1]]) {
            const arrow = accessible(new St.Button({style_class: `${PREFIX}-strip-arrow`, can_focus: false, reactive: false,
                opacity: 0, accessible_name: name, child: new DeskIcon({icon_name: icon, icon_size: 16})}));
            arrow.connect('clicked', () => this._pageStrip(actor, strip, direction));
            strip.arrows.push(arrow);
            actor.add_child(arrow);
        }
        strip.adjustment.connect('notify::value', () => {
            strip.offset = strip.adjustment.value;
            if (this._deskDrag?.box === actor && this._deskDrag.phase === 'drag')
                this._moveDeskDrag(this._deskDrag, this._deskDrag.pointerX);
            actor.queue_relayout();
        });
        this._strips.set(actor, strip);
        actor.connectObject('scroll-event', (_actor, event) => this._scrollEvent(actor, strip, event), this);
        global.workspace_manager.connectObject('active-workspace-changed', () => this._revealStrip(actor, strip),
            'notify::n-workspaces', () => this._revealStrip(actor, strip), strip.signals);
        Main.overview.connectObject('showing', () => this._revealStrip(actor, strip), strip.signals);
    }

    _destroyStrip(actor, strip) {
        strip.adjustment.remove_transition('value');
        // Stock also owns overview handlers under actor. Disconnect only ours;
        // removing actor's handlers killed _createThumbnails after lock/toggles.
        strip.signals.destroy();
        for (const item of this._stripItems(actor))
            item.remove_clip();
        for (const arrow of strip.arrows)
            destroyFromStockParent(arrow);
    }

    // One click moves by the desks that fit, less one, so a desk at the edge stays in view.
    _pageStrip(actor, strip, direction) {
        if (!strip.viewport)
            return;
        const step = THUMBNAIL_MIN_WIDTH * unit() + actor.get_theme_node().get_length('spacing');
        const fit = Math.floor((strip.viewport[1] - strip.viewport[0] + step - THUMBNAIL_MIN_WIDTH * unit()) / step);
        const transition = strip.adjustment.get_transition('value');
        const from = transition ? transition.get_interval().peek_final_value() : strip.offset;
        this._easeStrip(actor, strip, from + direction * Math.max(1, fit - 1) * step);
    }

    _revealStrip(actor, strip) {
        strip.reveal = true;
        actor.queue_relayout();
    }

    _setStrip(actor, strip, offset) {
        strip.offset = Math.clamp(offset, 0, strip.max);
        actor.queue_relayout();
    }

    _easeStrip(actor, strip, offset) {
        const target = Math.clamp(offset, 0, strip.max);
        strip.adjustment.remove_transition('value');
        strip.adjustment.value = strip.offset;
        easeAdjustment(strip.adjustment, target, {duration: this._deskDrag?.started ? this._dragDuration(200) : 200});
    }

    _scrollEvent(actor, strip, event) {
        if (this._deskDrag?.started)
            return Clutter.EVENT_STOP;
        if (!strip.viewport)
            return Clutter.EVENT_PROPAGATE;
        // A wheel notch also arrives as an emulated smooth event; count it once.
        if (event.is_pointer_emulated())
            return Clutter.EVENT_STOP;
        const direction = event.get_scroll_direction();
        const step = (THUMBNAIL_MIN_WIDTH * unit() + actor.get_theme_node().get_length('spacing'));
        if (direction === Clutter.ScrollDirection.SMOOTH) {
            const [dx, dy] = event.get_scroll_delta();
            strip.adjustment.remove_transition('value');
            this._setStrip(actor, strip, strip.offset + (Math.abs(dx) > Math.abs(dy) ? dx : dy) * SCROLL_STEP * unit());
        } else {
            const back = [Clutter.ScrollDirection.UP, Clutter.ScrollDirection.LEFT].includes(direction);
            const from = strip.adjustment.get_transition('value') ? strip.adjustment.get_transition('value')
                .get_interval().peek_final_value() : strip.offset;
            this._easeStrip(actor, strip, from + (back ? -step : step));
        }
        return Clutter.EVENT_STOP;
    }

    // Whether the desks need more than the strip's width at the minimum thumbnail width.
    // The card layout asks too, so it works from the work area and the desk count.
    _stripOverflows(index) {
        if (Clutter.get_default_text_direction() === Clutter.TextDirection.RTL)
            return false;
        const s = unit();
        const n = global.workspace_manager.n_workspaces;
        const area = this._workArea(index);
        const height = Math.round(THUMBNAIL_MIN_WIDTH * s * area.height / area.width);
        const padding = (STRIP_PADDING + STRIP_SPACING) * s + Math.round(height * THUMBNAIL_ADD_RATIO);
        return n * THUMBNAIL_MIN_WIDTH * s + (n - 1) * STRIP_SPACING * s > area.width - 2 * padding;
    }

    _thumbnailPadding(actor, forWidth = -1) {
        const node = actor.get_theme_node();
        const spacing = node.get_length('spacing');
        const {width, height} = actor._porthole;
        if (width <= 0 || height <= 0)
            return spacing;
        const n = Math.max(1, actor._thumbnails.length);
        // Stock's height cap includes the theme's vertical padding and borders.
        const inset = node.get_vertical_padding() + node.get_border_width(St.Side.TOP) + node.get_border_width(St.Side.BOTTOM);
        let scale = Math.max(0, actor._maxThumbnailScale - inset / height);
        if (forWidth >= 0) {
            // Solve row + two (gap + pill) end reserves together. The minimum
            // thumbnail width is the overflow viewport's scale, as in Rev 21.
            const available = forWidth - node.get_horizontal_padding() - (n + 1) * spacing;
            scale = Math.min(scale, Math.max(THUMBNAIL_MIN_WIDTH * unit() / width,
                available / (n * width + 2 * height * THUMBNAIL_ADD_RATIO)));
        }
        return spacing + Math.round(Math.round(height * scale) * THUMBNAIL_ADD_RATIO);
    }

    // Allocation helpers: they only compute boxes, offsets and clips, never sizes or styles.
    _stripLayoutBox(actor, box, strip) {
        const node = actor.get_theme_node();
        const content = node.get_content_box(box);
        const n = actor._thumbnails.length;
        const spacing = node.get_length('spacing');
        const needed = n * THUMBNAIL_MIN_WIDTH * unit() + Math.max(0, n - 1) * spacing;
        const padding = this._thumbnailPadding(actor, box.get_width());
        // Stock sizes the thumbnails in this narrower box. Restore the outer
        // allocation afterwards and center its children there, leaving equal end
        // reserves for the pill. No CSS or preferred-size inputs change here.
        const wide = box.copy();
        wide.x2 = Math.max(wide.x1, wide.x2 - 2 * padding);
        if (!n || !this._stripOverflows(actor._monitorIndex ?? Main.layoutManager.primaryIndex)) {
            strip.viewport = null;
            strip.offset = strip.max = 0;
            if (n && actor._porthole?.height > 0) {
                const ratio = actor._porthole.width / actor._porthole.height;
                const gaps = (n - 1) * spacing;
                const inset = node.get_vertical_padding() + node.get_border_width(St.Side.TOP) + node.get_border_width(St.Side.BOTTOM);
                const cap = actor._porthole.height * actor._maxThumbnailScale - inset;
                let height = Math.max(0, Math.round(Math.min(cap,
                    (wide.get_width() - node.get_horizontal_padding() - gaps) / n / ratio)));
                // Stock rounds height, then width. A rounding gain per desk can
                // push the pill outside even though the continuous row fits.
                // Lower stock's width constraint until the painted row and both
                // (16dp + pill) reserves fit, keeping the row centered below.
                while (height > 0 && n * Math.round(height * ratio) + gaps +
                    2 * (spacing + Math.round(height * THUMBNAIL_ADD_RATIO)) > content.get_width())
                    height--;
                wide.x2 = Math.min(wide.x2,
                    Math.floor(wide.x1 + node.get_horizontal_padding() + gaps + n * height * ratio));
            }
            return wide;
        }
        strip.viewport = [content.x1 + padding, content.x2 - padding - (ARROW_SIZE + ARROW_GAP) * unit()];
        wide.x2 = Math.max(wide.x2, wide.x1 + needed + node.get_horizontal_padding());
        return wide;
    }

    _scrollStrip(actor, strip, left, right) {
        const [x1, x2] = strip.viewport;
        const width = x2 - x1;
        strip.max = Math.max(0, right - left - width);
        if (strip.reveal && !strip.adjustment.get_transition('value')) {
            const active = global.workspace_manager.get_active_workspace();
            const thumbnail = actor._thumbnails.find(t => t.metaWorkspace === active);
            if (thumbnail) {
                const start = thumbnail.allocation.x1 - left;
                const end = thumbnail.allocation.x2 - left;
                if (start < strip.offset)
                    strip.offset = start;
                else if (end > strip.offset + width)
                    strip.offset = end - width;
            }
        }
        strip.reveal = false;
        strip.offset = Math.clamp(strip.offset, 0, strip.max);
        return Math.round(x1 - left - strip.offset);
    }

    _stripItems(actor, includeDropRings = true) {
        const items = [...actor._thumbnails, actor._indicator];
        for (const data of this._names.values()) {
            if (data.box === actor) {
                items.push(data.button, data.close, data.merge);
                if (data.suggestChip)
                    items.push(data.suggestChip);
                if (includeDropRings)
                    items.push(data.drop);
            }
        }
        return items;
    }

    _clipStrip(actor, strip) {
        const s = unit();
        const viewport = strip.viewport;
        // The current desk and drop rings sit outside the thumbnails; let them through at the edges.
        const ring = actor._indicator.get_theme_node();
        const outset = ring.get_border_width(St.Side.LEFT) + ring.get_padding(St.Side.LEFT);
        const [left, right] = viewport ? [viewport[0] - outset, viewport[1] + outset] : [0, 0];
        const drag = this._deskDrag?.box === actor ? this._deskDrag : null;
        const nameCards = new Map();
        if (drag?.layer) {
            for (const layer of [drag.layer, drag.lift])
                layer?.allocate(boxAt(0, 0, actor.allocation.get_width(), actor.allocation.get_height()));
            if (viewport)
                drag.layer.set_clip(left, -8 * s, right - left, drag.bottom + 16 * s);
        } else if (viewport) {
            for (const thumbnail of actor._thumbnails) {
                const data = this._names.get(thumbnail);
                if (data) {
                    nameCards.set(data.button, thumbnail.allocation);
                }
            }
        }
        for (const item of drag?.layer ? [] : this._stripItems(actor)) {
            const {x1, x2, y1, y2} = item.allocation;
            const card = nameCards.get(item);
            const clipLeft = left - (card ? Math.max(0, Math.round(card.x1) - x1) : 0);
            const clipRight = right + (card ? Math.max(0, x2 - Math.round(card.x2)) : 0);
            if (!viewport || (x1 >= clipLeft && x2 <= clipRight)) {
                if (item.has_clip)
                    item.remove_clip();
                continue;
            }
            const start = Math.min(Math.max(clipLeft, x1), x2) - x1;
            const end = Math.max(Math.min(clipRight, x2), x1) - x1;
            item.set_clip(start, 0, end - start, y2 - y1);
        }
        const first = actor._thumbnails[0]?.allocation;
        const size = ARROW_SIZE * s;
        const [back, forward] = strip.arrows;
        for (const [arrow, shown, x] of [
            [back, strip.offset > 0.5, viewport ? viewport[0] - (ARROW_SIZE + ARROW_GAP) * s : 0],
            [forward, strip.offset < strip.max - 0.5, viewport ? viewport[1] + ARROW_GAP * s : 0]]) {
            const visible = Boolean(viewport && first && shown);
            // Opacity and input only: showing or hiding them must not relayout the strip.
            arrow.opacity = visible ? 255 : 0;
            arrow.reactive = arrow.can_focus = visible;
            if (!visible && global.stage.key_focus === arrow)
                global.stage.set_key_focus(null);
            arrow.allocate(visible ? boxAt(x, Math.round((first.y1 + first.y2 - size) / 2), size, size) : boxAt(0, 0, 0, 0));
        }
    }

    _hoverThumbnails(box, coords) {
        if (this._deskDrag?.started)
            coords = null;
        let hovered = null;
        const viewport = this._strips.get(box)?.viewport;
        if (coords) {
            const [ok, x, y] = box.transform_stage_point(...coords);
            hovered = ok && (!viewport || (x >= viewport[0] && x <= viewport[1])) ? box._thumbnails.find(({allocation: a}) =>
                x >= a.x1 && x <= a.x2 && y >= a.y1 && y <= a.y2) : null;
        }
        for (const data of this._names.values()) {
            if (data.box === box)
                this._syncThumbnailClose(data, data.thumbnail === hovered);
        }
    }

    _syncThumbnailClose(data, hover = data.closeHover) {
        data.closeHover = hover;
        const shown = !this._deskDrag?.started && !this._editing && !this._feature._removals.size &&
            !this._deskExits.size && !this._deskEntries.size && !this._removalGlides.size &&
            Boolean(hover) && this._feature.count > 1 && this._workspaceIndex(data.workspace) !== null;
        const hasWindows = shown && this._feature._deskWindows(data.thumbnail.metaWorkspace).length > 0;
        for (const [button, key, visible] of [[data.close, 'closeShown', shown], [data.merge, 'mergeShown', hasWindows]]) {
            const changed = button.reactive !== visible;
            button.reactive = visible;
            if (changed)
                button.queue_relayout(); // Repick a still pointer when a hover control becomes reactive.
            if (data[key] === visible)
                continue;
            data[key] = visible;
            if (!visible && button.hover)
                this._hideTooltip();
            button.ease({opacity: visible ? 255 : 0, duration: motionTime(this._dragDuration(visible ? 300 : 133))});
            const transition = button.get_transition('opacity');
            if (transition)
                setTimelineBezier(transition, 0.05, 0.7, 0.1, 1);
        }
    }

    _thumbnailButtonAt(box, x, y) {
        const buttons = [this._thumbnailAdds.get(box)];
        for (const data of this._names.values()) {
            if (data.box === box)
                buttons.push(data.button, data.close, data.merge);
        }
        buttons.push(...(this._strips.get(box)?.arrows ?? []));
        return buttons.some(button => button?.reactive && button.visible &&
            x >= button.allocation.x1 && x <= button.allocation.x2 &&
            y >= button.allocation.y1 && y <= button.allocation.y2);
    }

    _setThumbnailDrop(box, drop) {
        const previous = this._thumbnailDropTargets.get(box);
        if (previous === drop)
            return;
        if (previous)
            fadeHover(previous, false);
        if (drop) {
            this._thumbnailDropTargets.set(box, drop);
            fadeHover(drop, true);
        } else {
            this._thumbnailDropTargets.delete(box);
        }
    }

    _syncNames(box) {
        for (const thumbnail of box._thumbnails) {
            for (const clone of thumbnail._windows ?? [])
                this._inhibitThumbnailDrag(clone);
            if (this._names.has(thumbnail))
                continue;
            const label = new St.Label({x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
            label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            const pencil = new DeskIcon({icon_name: 'document-edit-symbolic', icon_size: DESK_NAME_PENCIL_SIZE, opacity: 0});
            const pill = new St.Widget({style_class: `${PREFIX}-name-pill`, opacity: Math.round(255 * NAME_REST_OPACITY)});
            const row = new DeskNameContents(label, pill, pencil, NAME_OUTSET, NAME_REST_OPACITY);
            const button = accessible(new St.Button({style_class: `${PREFIX}-name`, child: row,
                track_hover: true, can_focus: true, opacity: 255 * (1 - thumbnail.slide_position)}));
            button.set_cursor_type(Clutter.CursorType.TEXT);
            const growth = new St.Adjustment({actor: button, lower: 0, upper: 1, value: 0});
            const close = accessible(new St.Button({style_class: `${PREFIX}-thumbnail-close`, can_focus: false,
                track_hover: true, reactive: false, opacity: 0, accessible_name: 'Close desk and windows',
                child: new DeskIcon({icon_name: 'window-close-symbolic', icon_size: 12})}));
            const merge = accessible(new St.Button({style_class: `${PREFIX}-thumbnail-merge`, can_focus: false,
                track_hover: true, reactive: false, opacity: 0, child: new DeskIcon({
                    gicon: Gio.icon_new_for_string(`${this._extension.path}/icons/desk-merge-symbolic.svg`), icon_size: 12})}));
            const drop = accessible(new St.Widget({style_class: `${PREFIX}-thumbnail-drop`, reactive: false, opacity: 0}));
            Shell.util_set_hidden_from_pick(drop, true);
            const data = {box, thumbnail, button, close, merge, drop, label, pill, pencil, row, growth, growthTarget: 0, active: false,
                entry: null, workspace: thumbnail, closeHover: false, closeShown: false, mergeShown: false};
            this._names.set(thumbnail, data);
            this._nameMetricsDirty = true;
            const growthId = growth.connect('notify::value', () => {
                row.syncGrowth(growth.value, data.active, this._editing === data);
                // The pill can resize within an unchanged button allocation.
                if (button.mapped)
                    row.queue_relayout();
            });
            watchDeskName(label, button, () => this._invalidateNameMetrics());
            button.connect('notify::mapped', () => {
                if (button.mapped)
                    this._syncNameGrowth(data);
            });
            const binding = thumbnail.bind_property('translation-x', button, 'translation-x', GObject.BindingFlags.SYNC_CREATE);
            const closeBinding = thumbnail.bind_property('translation-x', close, 'translation-x', GObject.BindingFlags.SYNC_CREATE);
            const mergeBinding = thumbnail.bind_property('translation-x', merge, 'translation-x', GObject.BindingFlags.SYNC_CREATE);
            const dropBinding = thumbnail.bind_property('translation-x', drop, 'translation-x', GObject.BindingFlags.SYNC_CREATE);
            const opacityBinding = thumbnail.bind_property('opacity', button, 'opacity', GObject.BindingFlags.SYNC_CREATE);
            thumbnail.connectObject('destroy', () => {
                if (this._names.has(thumbnail))
                    this._invalidateThumbnails(box);
                if (this._editing === data) {
                    this._removeSuggestChip(data);
                    this._editing = null;
                }
                destroyFromStockParent(close);
                destroyFromStockParent(merge);
                destroyFromStockParent(drop);
                destroyFromStockParent(button);
            }, button);
            close.connect('destroy', () => closeBinding.unbind());
            merge.connect('destroy', () => mergeBinding.unbind());
            drop.connect('destroy', () => {
                dropBinding.unbind();
                if (this._thumbnailDropTargets.get(box) === drop)
                    this._thumbnailDropTargets.delete(box);
            });
            for (const control of [close, merge]) {
                control.connect('notify::hover', () => this._showTooltip(control));
                control.connect('destroy', () => this._hideTooltip());
            }
            thumbnail.metaWorkspace.connectObject('window-added', () => this._queueRefresh(),
                'window-removed', () => this._queueRefresh(), button);
            button.connect('destroy', () => {
                growth.disconnect(growthId);
                growth.remove_transition('value');
                if (this._tooltipOwner === button)
                    this._hideTooltip();
                if (this._editing === data) {
                    this._removeSuggestChip(data);
                    this._editing = null;
                }
                binding.unbind();
                opacityBinding.unbind();
                this._names.delete(thumbnail);
                this._nameMetricsDirty = true;
            });
            button.connect('notify::hover', () => {
                this._syncNameGrowth(data);
                if (!this._editing)
                    this._showTooltip(button, true);
            });
            button.connect('key-focus-in', () => this._syncNameGrowth(data, true));
            button.connect('key-focus-out', () => this._syncNameGrowth(data, false));
            button.connect('clicked', () => {
                if (this._tooltipOwner === button)
                    this._hideTooltip();
                this._beginRename(data);
            });
            button.connect('key-press-event', (_button, event) => this._reorderName(data, event));
            close.connect('clicked', () => {
                const index = this._workspaceIndex(data.workspace);
                if (index !== null)
                    this._feature.removeDesk(index);
            });
            merge.connect('clicked', () => {
                const index = this._workspaceIndex(data.workspace);
                if (index !== null)
                    this._feature.combineDesk(index);
            });
            this._refreshName(data);
            box.insert_child_above(drop, thumbnail);
            box.add_child(button);
            box.add_child(close);
            box.add_child(merge);
        }
    }

    _syncNameGrowth(data, focused = data.button.has_key_focus()) {
        const editing = this._editing === data;
        const dragging = this._deskDrag?.started;
        const target = Number(editing || (!dragging && (data.button.hover || focused)));
        if (!data.button.mapped || dragging) {
            data.growth.remove_transition('value');
            data.growthTarget = target;
            data.growth.value = target;
        } else if (data.growthTarget !== target || (editing && data.growth.value !== target)) {
            data.growthTarget = target;
            easeAdjustment(data.growth, target, {duration: editing ? 0 : this._dragDuration(target ? 150 : 100)},
                EMPHASIZED_DECELERATE);
        }
        // A lifted desk's name passes over other names, so its pill is solid.
        const lifted = dragging && this._deskDrag.thumbnail === data.thumbnail;
        // Editing can begin or end with the adjustment already at its target.
        data.row.syncGrowth(data.growth.value, data.active || lifted, editing);
    }

    _syncActiveName(data) {
        const active = data.thumbnail.metaWorkspace === global.workspace_manager.get_active_workspace();
        const name = `${PREFIX}-name-active`;
        if (active === data.active)
            return;
        data.active = active;
        data.button[active ? 'add_style_class_name' : 'remove_style_class_name'](name);
        data.row.syncGrowth(data.growth.value, active, this._editing === data);
        this._invalidateNameMetrics();
    }

    _refreshName(data) {
        const index = this._workspaceIndex(data.workspace);
        if (index === null)
            return;
        const name = this._deskName(index);
        this._syncActiveName(data);
        if (data.label.text !== name) {
            data.label.text = name;
            this._nameMetricsDirty = true;
        }
        const accessibleName = `Rename ${name}`;
        if (data.button.accessible_name !== accessibleName)
            data.button.accessible_name = accessibleName;
        data.merge.accessible_name = `Combine with ${this._deskName(index > 0 ? index - 1 : 1)}`;
    }

    _clipThumbnail(actor) {
        if (this._thumbnailClips.has(actor))
            return;
        const radius = 8 * unit();
        const clip = previewCorners(actor.monitorIndex, {radius}, () => new RoundedBoxClip(radius));
        this._trackClip(clip, actor.metaWorkspace, true);
        actor.add_effect_with_name(`${PREFIX}-thumbnail-clip`, clip);
        this._thumbnailClips.add(actor);
        thumbnailCornerHosts.set(actor, watchCloneHosts(actor._contents, [actor], 'plain', true));
        this._syncFlattening([actor]);
        actor.connectObject('destroy', () => {
            this._thumbnailClips.delete(actor);
            thumbnailCornerHosts.delete(actor);
            this._untrackClip(clip);
        }, this);
    }

    // The strip fades with the overview. Fade each desk as one image, or the windows behind its top
    // one show through until the strip is opaque. The held first frame stays unflattened: flattened,
    // it doesn't warm the windows' textures, and the first opening stalls after the motion instead.
    _syncFlattening(actors = this._thumbnailClips) {
        for (const actor of actors)
            actor.offscreen_redirect = this._heldTransition ? 0 : Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY;
    }

    _trackClip(clip, workspace, thumbnail = false) {
        // Even a live addition at rest must enter through the shared batch.
        if (clip.enabled)
            clip.enabled = false;
        this._clips.set(clip, {workspace, thumbnail});
        if (this._clipsSettled)
            this._queueClipBatch();
    }

    _untrackClip(clip) {
        // The actor may already be disposing: only forget the effect here.
        this._clips.delete(clip);
    }

    _thumbnailClipsAtRest() {
        return this._enabled && Main.overview.visibleTarget && !Main.overview.animationInProgress &&
            !this._halfSettling &&
            this._adjustment.value === 1 && !this._gesture && !this._adjustment.gestureInProgress &&
            !this._closing && !this._heldTransition && !this._adjustment.get_transition('value') &&
            this._removalGlides.size === 0;
    }

    _clipsAtRest() {
        return this._thumbnailClipsAtRest() &&
            !this._scroll.get_transition('value') && Number.isInteger(this._scroll.value) &&
            !this._controls._workspacesDisplay._gestureActive;
    }

    _pauseHalfClips(repacking) {
        this._cancelHalfSettling();
        this._stopClips();
        if (!this._enabled || !repacking)
            return;
        const hold = this._halfSettling = {layouts: new Set(), timeout: 0};
        const settle = () => {
            this._cancelHalfSettling();
            this._syncClips();
            this._traceHalfSettled();
        };
        const layoutsSettled = () => {
            const layouts = this._feature._windows?._layouts;
            for (const layout of hold.layouts) {
                if (!layouts?.has(layout) || !layout._container.mapped)
                    continue;
                if (layout._needsLayout || !layout._container.has_allocation())
                    return false;
                for (const preview of layout._windows.keys()) {
                    if (preview.mapped && (!preview.has_allocation() || preview.get_transition('allocation')?.is_playing()))
                        return false;
                }
            }
            return true;
        };
        const slowDown = Math.max(1, St.Settings.get().slow_down_factor);
        const minimum = Math.ceil(HALF_SETTLE_TIME * slowDown);
        const deadline = GLib.get_monotonic_time() + HALF_SETTLE_LIMIT * slowDown * 1000;
        hold.timeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, minimum, () => {
            global.stage.connectObject('after-paint', () => {
                if (layoutsSettled())
                    settle();
            }, hold);
            // Sample even if the repack finished before the minimum elapsed.
            global.stage.queue_redraw();
            const remaining = Math.max(0, Math.ceil((deadline - GLib.get_monotonic_time()) / 1000));
            hold.timeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, remaining, () => {
                hold.timeout = 0;
                // A missing paint can delay a ready layout. Stock can also keep a
                // repack pending past the deadline, so keep watching in that case.
                if (layoutsSettled())
                    settle();
                return GLib.SOURCE_REMOVE;
            });
            return GLib.SOURCE_REMOVE;
        });
    }

    _cancelHalfSettling() {
        const hold = this._halfSettling;
        if (!hold)
            return;
        this._halfSettling = null;
        global.stage.disconnectObject(hold);
        if (hold.timeout)
            GLib.source_remove(hold.timeout);
    }

    _stopClips(keepThumbnails = false) {
        if (this._clipDelay)
            GLib.source_remove(this._clipDelay);
        if (this._clipLater)
            global.compositor.get_laters().remove(this._clipLater);
        this._clipDelay = this._clipLater = 0;
        if (!this._clipsSettled && (keepThumbnails || !this._thumbnailClipsKept))
            return;
        this._clipsSettled = false;
        this._thumbnailClipsKept = keepThumbnails;
        // The small thumbnails can stay rounded while the overview scrolls between desks.
        for (const [clip, {thumbnail}] of this._clips) {
            if ((!keepThumbnails || !thumbnail) && clip.enabled)
                clip.enabled = false;
        }
    }

    _syncClips() {
        if (!this._clipsAtRest()) {
            this._stopClips(this._thumbnailClipsAtRest());
            return;
        }
        if (this._clipsSettled)
            return;
        this._clipsSettled = true;
        this._thumbnailClipsKept = false;
        this._queueClipBatch();
    }

    _queueClipBatch() {
        if (this._clipDelay || this._clipLater)
            return;
        this._clipDelay = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 100, () => {
            this._clipDelay = 0;
            if (!this._clipsAtRest()) {
                this._stopClips(this._thumbnailClipsAtRest());
                return GLib.SOURCE_REMOVE;
            }
            this._clipLater = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
                const later = this._clipLater;
                if (!this._clipsAtRest()) {
                    this._clipLater = 0;
                    this._stopClips(this._thumbnailClipsAtRest());
                    return GLib.SOURCE_REMOVE;
                }
                // A later may be dispatched again in the same update. Share the
                // budget across both clip types, including newly attached ones.
                if (this._clipBatchFrame === this._clipFrame)
                    return GLib.SOURCE_CONTINUE;
                this._clipBatchFrame = this._clipFrame;
                const active = global.workspace_manager.get_active_workspace();
                const pending = [...this._clips].filter(([clip]) => !clip.enabled)
                    .sort(([, a], [, b]) => Number(b.workspace === active) - Number(a.workspace === active));
                for (const [clip] of pending.slice(0, 2)) {
                    // enabled emits notify synchronously. A callback can start
                    // motion or disable the feature while this batch is running.
                    if (this._clipLater !== later || !this._enabled)
                        return GLib.SOURCE_REMOVE;
                    if (this._clips.has(clip) && !clip.enabled)
                        clip.enabled = true;
                }
                if (this._clipLater !== later)
                    return GLib.SOURCE_REMOVE;
                if (pending.length <= 2 && ![...this._clips.keys()].some(clip => !clip.enabled)) {
                    this._clipLater = 0;
                    return GLib.SOURCE_REMOVE;
                }
                global.stage.queue_redraw();
                return GLib.SOURCE_CONTINUE;
            });
            return GLib.SOURCE_REMOVE;
        });
    }

    _attachCard(workspace) {
        if (this._cards.has(workspace))
            return;
        const background = workspace._background;
        const chrome = new CardChrome();
        const backgroundOpacity = this._half?.chrome.get(background) ?? background.opacity;
        const data = {workspace, background, chrome, wallpaperOpacity: background._backgroundGroup.opacity,
            backgroundOpacity, canFocus: workspace.can_focus, hover: false, windowHover: false,
            exiting: this._deskExits.has(workspace.metaWorkspace), menuAtPointer: false};
        this._cards.set(workspace, data);
        background.add_style_class_name(`${PREFIX}-card`);
        // Wallpaper never paints inside a card, including while it grows on exit.
        background._backgroundGroup.opacity = 0;
        chrome.ring = accessible(new St.Widget({style_class: `${PREFIX}-card-ring`, opacity: 0}));
        chrome.chip = new St.Button({style_class: `${PREFIX}-chip`, can_focus: false, reactive: false, track_hover: true});
        const row = accessible(new St.BoxLayout({style_class: `${PREFIX}-chip-content`}));
        row.add_child(new DeskIcon({gicon: Gio.icon_new_for_string(`${this._extension.path}/icons/desk-symbolic.svg`), icon_size: 16}));
        data.label = new St.Label({style_class: `${PREFIX}-chip-label`, y_align: Clutter.ActorAlign.CENTER});
        data.label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        row.add_child(data.label);
        row.add_child(new DeskIcon({icon_name: 'pan-down-symbolic', icon_size: 16}));
        chrome.chip.child = row;
        chrome.close = new St.Button({style_class: `${PREFIX}-card-close`, can_focus: false, reactive: false, opacity: 0,
            accessible_name: 'Close desk and windows', child: new DeskIcon({icon_name: 'window-close-symbolic', icon_size: 12})});
        chrome.add = new St.Button({style_class: `${PREFIX}-add`, can_focus: false, reactive: false, opacity: 0, track_hover: true,
            accessible_name: 'New desk', child: new DeskIcon({gicon: Gio.icon_new_for_string(`${this._extension.path}/icons/desk-add-symbolic.svg`), icon_size: 20})});
        chrome.controls = new CardControls();
        for (const child of [chrome.ring, chrome.chip, chrome.close])
            chrome.controls.add_child(child);
        chrome.add_child(chrome.controls);
        chrome.add_child(chrome.add);
        chrome.add_constraint(new Clutter.BindConstraint({source: background, coordinate: Clutter.BindCoordinate.ALL}));
        // A hidden, unfocusable stock Workspace has an empty accessible state set, so
        // AT-SPI logs Atk CRITICALs when it gains or loses a child. Keep it focusable
        // for as long as the chrome is its child.
        workspace.can_focus = true;
        workspace.add_child(chrome);
        chrome.close.connect('clicked', () => {
            const index = this._workspaceIndex(workspace);
            if (index !== null)
                this._feature.removeDesk(index);
        });
        chrome.add.connect('clicked', () => {
            if (this._workspaceIndex(workspace) === null)
                return;
            const desk = this._feature.addDesk();
            desk?.activate(global.get_current_time());
        });
        chrome.chip.connect('clicked', () => this._toggleCardMenu(data));
        const container = workspace._container;
        const click = data.menuClick = new Clutter.ClickGesture({required_button: Clutter.BUTTON_SECONDARY});
        data.menuClickBinding = container.bind_property('mapped', click, 'enabled', GObject.BindingFlags.SYNC_CREATE);
        const isEmptyCardPoint = (x, y) => {
            const picked = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y);
            return picked === container || picked === workspace || picked === background;
        };
        click.connectObject('should-handle-sequence', (_gesture, event) => isEmptyCardPoint(...event.get_coords()),
            'recognize', () => {
                const event = click.get_point_event(0);
                const [x, y] = event.get_coords();
                if (isEmptyCardPoint(x, y))
                    this._toggleCardMenu(data, {position: [Math.round(x), Math.round(y)], triggerEvent: event});
            }, chrome);
        container.add_action(click);
        chrome.add.connect('notify::hover', () => this._showTooltip(chrome.add));
        chrome.add.connect('destroy', () => this._hideTooltip());
        workspace.connectObject('key-focus-in', () => this._queueHover(data), 'key-focus-out', () => this._queueHover(data),
            'key-press-event', (_actor, event) => {
                if (global.stage.key_focus !== workspace)
                    return Clutter.EVENT_PROPAGATE;
                const key = event.get_key_symbol();
                if (key === Clutter.KEY_Menu || key === Clutter.KEY_F10 && event.get_state() & Clutter.ModifierType.SHIFT_MASK)
                    return this._toggleCardMenu(data, {triggerEvent: event}) ? Clutter.EVENT_STOP : Clutter.EVENT_PROPAGATE;
                if (this._half || key !== Clutter.KEY_Delete && key !== Clutter.KEY_BackSpace)
                    return Clutter.EVENT_PROPAGATE;
                const index = this._workspaceIndex(workspace);
                if (index === null)
                    return Clutter.EVENT_PROPAGATE;
                this._feature.removeDesk(index);
                return Clutter.EVENT_STOP;
            }, 'destroy', () => {
                this._cards.delete(workspace);
                this._destroyCard(data, false);
            }, this);
    }

    // Liquid glass only: the desks, large and in the strip, over the overview's blurred wallpaper. One layer below all
    // of a monitor's desks, so the wallpaper is captured once.
    _syncGlass(update = this._glass.update) {
        if (!update)
            return;
        const actors = [...this._cards.values()].map(({background}) => background);
        for (const box of this._thumbnails.keys())
            actors.push(...box._thumbnails);
        const hosts = new Map([...this._glassHosts.keys()].map(host => [host, []]));
        for (const actor of actors) {
            const lift = this._deskDrag?.lift;
            let host = lift?.contains(actor) ? lift : actor;
            while (host && host !== lift && host.get_parent() !== Main.layoutManager.overviewGroup)
                host = host.get_parent();
            if (!host)
                continue;
            hosts.set(host, [...hosts.get(host) ?? [], {actor, edge: 'liquid'}]);
            if (!this._glassActors.has(actor)) {
                this._glassActors.add(actor);
                actor.connectObject('destroy', () => this._forgetGlass(actor), this._glassActors);
            }
        }
        for (const [host, sources] of hosts) {
            const effect = glassFor(host);
            if (effect) {
                this._glassHosts.set(host, sources);
                effect.setSources(sources);
            } else if (sources.length) {
                const {lift, box} = this._deskDrag ?? {};
                // Over the wallpaper one capture serves every desk. Over other desks it has to follow what passes behind.
                const bounds = host === lift ? () => {
                    const {origin, size} = box.get_transformed_extents();
                    return {x: origin.x, y: origin.y, width: size.width, height: size.height};
                } : () => ({x: 0, y: 0, width: global.stage.width, height: global.stage.height});
                update(host, () => ({sources, liquidOnly: true, lifetime: host, wallpaper: host !== lift, captureBounds: bounds,
                    onAttach: () => this._glassHosts.set(host, sources), onDetach: () => this._glassHosts.delete(host)}));
            }
        }
    }

    // Stock destroys the desks of a strip one by one and drops its list last, so the list can hold dead ones here.
    _forgetGlass(actor) {
        this._glassActors.delete(actor);
        for (const [host, sources] of this._glassHosts) {
            const rest = sources.filter(source => source.actor !== actor);
            if (rest.length === sources.length)
                continue;
            this._glassHosts.set(host, rest);
            glassFor(host)?.setSources(rest, actor);
        }
    }

    _dropGlass() {
        for (const actor of this._glassActors)
            actor.disconnectObject(this._glassActors);
        this._glassActors.clear();
        unregisterGlassProvider(this._glass);
    }

    _toggleCardMenu(data, {position, triggerEvent} = {}) {
        if (!data.chrome.chip.reactive || this._editing || this._workspaceIndex(data.workspace) === null)
            return false;
        this._ensureCardMenu(data);
        this._refreshCardMenu(data);
        const {menu} = data;
        if (menu.isOpen) {
            menu.close();
        } else {
            data.menuAtPointer = Boolean(position);
            menu.open({triggerEvent});
            if (position) {
                // PopupMenu.open() resets the anchor to the chip.
                Main.layoutManager.setDummyCursorGeometry(...position, 0, 0);
                menu._boxPointer.setPosition(Main.layoutManager.dummyCursor, 0);
            }
        }
        return true;
    }

    _ensureCardMenu(data) {
        if (data.menu)
            return;
        const {workspace, chrome} = data;
        const menu = new PopupMenu.PopupMenu(chrome.chip, 0, St.Side.TOP);
        Main.uiGroup.add_child(menu.actor);
        menu.actor.add_style_class_name(`${PREFIX}-menu`);
        menu.actor.hide();
        data.menu = menu;
        data.menus = new PopupMenu.PopupMenuManager(chrome.chip);
        data.menus.addMenu(menu);
        menu.connectObject('open-state-changed', (_menu, open) => {
            chrome.chip.checked = open && !data.menuAtPointer;
            if (!open)
                data.menuAtPointer = false;
        }, chrome.chip);
        menu.connect('menu-closed', () => this._queueMenuAction(data));
        menu.addAction('Rename', () => this._afterMenu(data, () => this._beginRename(data)));
        data.suggestItem = menu.addAction('Suggest a name', () => this._afterMenu(data, () => {
            if (!this._deskAi.canSuggest(this._metaWorkspace(workspace)))
                return;
            this._beginRename(data);
            if (this._editing === data)
                this._deskAi.suggestName();
        }));
        data.combine = menu.addAction('', () => this._afterMenu(data,
            () => this._feature.combineDesk(this._workspaceIndex(workspace))));
        data.closeItem = menu.addAction('Close desk and windows', () => this._afterMenu(data,
            () => this._feature.removeDesk(this._workspaceIndex(workspace))));
        data.tidyItem = menu.addAction('Tidy desks…', () => this._afterMenu(data, () => this._deskAi.openTidy()));
    }

    _refreshCardMenu(data) {
        const index = this._workspaceIndex(data.workspace);
        if (index === null)
            return;
        const workspace = this._metaWorkspace(data.workspace);
        data.combine.label.text = `Combine with ${this._deskName(index > 0 ? index - 1 : 1)}`;
        data.combine.visible = this._feature.count > 1 && this._feature._deskWindows(workspace).length > 0;
        data.closeItem.visible = this._feature.count > 1;
        data.suggestItem.visible = this._deskAi.canSuggest(workspace);
        data.tidyItem.visible = this._deskAi.canTidy();
    }

    _queueCard(workspace) {
        if (this._cards.has(workspace) || this._pendingCards.has(workspace))
            return;
        if (this._deferSetup) {
            this._pendingCards.add(workspace);
            workspace.connectObject('destroy', () => this._pendingCards.delete(workspace), this);
        } else {
            this._attachCard(workspace);
        }
        this._queueRefresh();
    }

    _afterMenu(data, action) {
        if (this._workspaceIndex(data.workspace) === null)
            return;
        data.menuAction = action;
        // PopupMenu.itemActivated closes after invoking the action. Accessibility
        // can also activate a closed menu; both paths use the same deferred work.
        if (!data.menu.isOpen)
            this._queueMenuAction(data);
    }

    _queueMenuAction(data) {
        if (!data.menuAction || data.actionSource)
            return;
        // menu-closed is emitted during unmapping. Only schedule work here.
        data.actionSource = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            data.actionSource = 0;
            const action = data.menuAction;
            data.menuAction = null;
            if (this._enabled && this._cards.has(data.workspace) && this._workspaceIndex(data.workspace) !== null)
                action();
            return GLib.SOURCE_REMOVE;
        });
    }

    _createRenameEntry(data, styleClass) {
        data.entry = new St.Entry({style_class: styleClass, can_focus: true, visible: false});
        const text = data.entry.clutter_text;
        text.single_line_mode = true;
        text.max_length = DESK_NAME_MAX_LENGTH;
        editWhileFocused(data.entry, data.entry);
        text.connect('key-focus-in', () => {
            if (this._workspaceIndex(data.workspace) === null)
                return;
            text.set_cursor_position(-1);
        });
        text.connect_after('key-focus-out', () => this._finishRename(data));
        text.connect('activate', () => {
            if (this._workspaceIndex(data.workspace) === null)
                return;
            this._finishRename(data, true, true);
            (data.button ?? data.chrome.chip).grab_key_focus();
        });
        text.connect('key-press-event', (_text, event) => {
            if (this._workspaceIndex(data.workspace) === null)
                return Clutter.EVENT_PROPAGATE;
            const key = event.get_key_symbol();
            if (data.suggestChip && key === Clutter.KEY_Return && event.get_state() & Clutter.ModifierType.CONTROL_MASK) {
                this._deskAi.suggestName();
                return Clutter.EVENT_STOP;
            }
            if (key !== Clutter.KEY_Escape)
                return Clutter.EVENT_PROPAGATE;
            this._finishRename(data, false);
            (data.button ?? data.chrome.chip).grab_key_focus();
            return Clutter.EVENT_STOP;
        });
    }

    _beginRename(data) {
        if (data.exiting || this._deskExits.has(data.workspace.metaWorkspace) ||
            !Main.overview.visibleTarget || this._adjustment.value !== 1)
            return;
        const index = this._workspaceIndex(data.workspace);
        if (index === null)
            return;
        if (this._editing === data)
            return;
        if (this._editing)
            this._finishRename(this._editing);
        if (!data.entry) {
            this._createRenameEntry(data, data.button ? `${PREFIX}-name-entry` : `${PREFIX}-rename`);
            const row = (data.button ?? data.chrome.chip).child;
            if (data.button) {
                row.entry = data.entry;
                row.add_child(data.entry);
            } else {
                row.insert_child_at_index(data.entry, 2);
            }
        }
        // A search that just ended still fades its results out; stock hides them at the end of that
        // fade, and the unmap resets the search, which drops the key focus. Finish the fade now, as
        // stock's onComplete would (a removed ease skips it), before the entry takes focus.
        const controller = this._controls._searchController;
        if (!controller.searchActive && controller.get_transition('opacity')) {
            controller.remove_transition('opacity');
            controller.opacity = 0;
            controller.visible = false;
        }
        this._editing = data;
        if (this._tooltipOwner)
            this._hideTooltip();
        this._queueRefresh();
        data.entry.text = limitDeskName(this._feature.getName(index));
        data.initialName = data.entry.text;
        data.label.hide();
        data.entry.show();
        if (data.button) {
            data.button.add_style_class_name(`${PREFIX}-name-editing`);
            this._syncNameGrowth(data);
        }
        data.entry.grab_key_focus();
        this._addSuggestChip(data);
    }

    _metaWorkspace(workspace) {
        return workspace.metaWorkspace ?? global.workspace_manager.get_active_workspace();
    }

    _addSuggestChip(data) {
        if (data.suggestChip)
            return;
        const chip = this._deskAi.beginRename(this._metaWorkspace(data.workspace), data.entry);
        if (!chip)
            return;
        data.suggestChip = chip;
        (data.box ?? data.chrome.controls).add_child(chip);
    }

    _removeSuggestChip(data) {
        if (!data.suggestChip)
            return false;
        data.suggestChip = null;
        return this._deskAi.endRename();
    }

    _finishRename(data, commit = true, confirmed = false) {
        if (this._editing !== data)
            return;
        this._editing = null;
        const suggested = this._removeSuggestChip(data);
        const text = data.entry.clutter_text;
        if (text.has_key_focus())
            global.stage.set_key_focus(null);
        text.editable = false;
        this._queueRefresh();
        const index = this._workspaceIndex(data.workspace);
        if (commit && (!suggested || confirmed) && this._enabled && index !== null && data.entry.text !== data.initialName)
            this._feature.renameDesk(index, data.entry.text);
        data.entry.hide();
        data.label.show();
        if (data.button) {
            data.button.remove_style_class_name(`${PREFIX}-name-editing`);
            this._syncNameGrowth(data);
            this._refreshName(data);
        } else {
            this._refreshCard(data);
        }
    }

    _workspaceIndex(workspace) {
        const manager = global.workspace_manager;
        if (!workspace.metaWorkspace)
            return manager.get_active_workspace_index();
        // Stock can keep a card alive briefly after its workspace is removed.
        for (let i = 0; i < manager.n_workspaces; i++) {
            if (manager.get_workspace_by_index(i) === workspace.metaWorkspace)
                return i;
        }
        return null;
    }

    _deskName(index) {
        const name = this._deskNames[index] ?? '';
        return isDefaultDeskName(name) ? defaultDeskName(index) : name;
    }

    _refreshCard(data) {
        const index = this._workspaceIndex(data.workspace);
        if (index === null)
            return;
        const name = this._deskName(index);
        if (data.label.text !== name)
            data.label.text = name;
        if (data.chrome.chip.accessible_name !== name)
            data.chrome.chip.accessible_name = name;
        if (data.menu?.isOpen)
            this._refreshCardMenu(data);
        this._syncHover(data);
    }

    _cardContainsPoint(data, px, py, hover = false) {
        const {background} = data;
        if (!background.mapped || this._workspaceIndex(data.workspace) === null)
            return false;
        if (hover && data.hoverFrame === this._hoverFrame) {
            const [left, top, right, bottom] = data.hoverBounds;
            return px >= left && px < right && py >= top && py < bottom;
        }
        if (!background.has_allocation())
            return false;
        const [x, y] = background.get_transformed_position();
        const [width, height] = background.get_transformed_size();
        if (hover) {
            data.hoverBounds = [x, y, x + width, y + height];
            data.hoverFrame = this._hoverFrame;
        }
        return px >= x && px < x + width && py >= y && py < y + height;
    }

    _queueHoverSample() {
        if (this._hoverSampleId || !this._enabled || !Main.overview.visibleTarget ||
            this._adjustment.value !== 1 || this._closing)
            return;
        this._hoverSampleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._hoverSampleId = 0;
            this._sampleHover(false);
            return GLib.SOURCE_REMOVE;
        });
    }

    _cancelHoverSample() {
        if (this._hoverSampleId)
            GLib.source_remove(this._hoverSampleId);
        this._hoverSampleId = 0;
    }

    _sampleHover(painted = true) {
        if (!this._enabled)
            return;
        // Workspace._init leaves the Workspace non-reactive, with reactive
        // previews/container below it. Parent enter/leave is not whole-card hover:
        // crossings between descendants must not clear it, nor include New desk.
        // Reuse transformed bounds between paints. Scrolls and other geometry
        // changes paint, so a stationary pointer follows the card beneath it.
        if (painted)
            this._hoverFrame++;
        let hovered = null;
        if (Main.overview.visibleTarget && this._adjustment.value === 1 && !this._closing) {
            const [px, py] = global.get_pointer();
            for (const data of this._cards.values()) {
                if (this._cardContainsPoint(data, px, py, true)) {
                    hovered = data;
                    break;
                }
            }
        }
        if (hovered) {
            // DesksWindows enables St hover tracking on previews, so reactive
            // descendants (container, header, close) count as the same window.
            const windowHover = hovered.workspace._windows.some(preview => preview.hover);
            if (hovered.windowHover !== windowHover) {
                hovered.windowHover = windowHover;
                this._queueHover(hovered);
            }
        }
        if (hovered !== this._releasedPeek)
            this._releasedPeek = null;
        if (hovered === this._hoveredCard)
            return;
        const previous = this._hoveredCard;
        this._hoveredCard = hovered;
        if (previous) {
            previous.hover = false;
            previous.windowHover = false;
            this._queueHover(previous);
        }
        if (hovered) {
            hovered.hover = true;
            this._queueHover(hovered);
        }
    }

    _syncHover(data) {
        if (data.exiting) {
            data.chrome.close.reactive = data.chrome.close.can_focus = false;
            return;
        }
        const valid = (!this._half || this._half.monitor !== data.workspace.monitorIndex) &&
            this._workspaceIndex(data.workspace) !== null;
        const focus = global.stage.key_focus;
        const focused = focus === data.workspace || (focus && data.chrome.contains(focus));
        data.focused = Boolean(focused);
        const dragHover = this._dragPeek === data;
        // Keep the drag ring independent of the pointer's ordinary card hover.
        // After a drop, ordinary hover resumes when the pointer leaves the peek.
        const dragRing = Main.overview._inWindowDrag && data.workspace.metaWorkspace && !data.workspace.metaWorkspace.active;
        const hovering = data.hover && this._releasedPeek !== data;
        const state = dragHover ? 'hover' : dragRing ? null : hovering ? 'hover' : focused ? 'focus' : null;
        if (data.ringState !== state) {
            data.ringState = state;
            data.chrome.ring.set_style_pseudo_class(state);
        }
        const shown = valid && (data.hover || focused);
        const fade = (actor, key, visible) => {
            const target = visible ? 255 : 0;
            if (data[key] === target)
                return;
            data[key] = target;
            fadeHover(actor, visible);
        };
        fade(data.chrome.ring, 'ringTarget', valid && (dragHover || !!state && !data.windowHover));
        if (valid && this._feature.count > 1) {
            fade(data.chrome.close, 'closeTarget', shown);
        } else {
            data.closeTarget = 0;
            data.chrome.close.remove_transition('opacity');
            data.chrome.close.opacity = 0;
        }
        data.chrome.close.reactive = shown && this._feature.count > 1 && this._chrome.value === 1;
        data.chrome.close.can_focus = data.chrome.close.reactive;
    }

    _hideChrome() {
        this._chrome.remove_transition('value');
        this._chrome.value = 0;
    }

    _settleChrome() {
        this._syncClips();
        if (!Main.overview.visibleTarget || this._adjustment.value !== 1 || this._gesture || this._adjustment.gestureInProgress ||
            this._closing)
            return;
        this._feature._windows?.finishHeaders();
        if (this._chrome.value !== 1 && !this._chrome.get_transition('value'))
            easeAdjustment(this._chrome, 1, {duration: 100}, STANDARD_DECELERATE);
        for (const data of this._cards.values())
            this._syncHover(data);
    }

    _syncProgress() {
        if (!this._enabled)
            return;
        const p = Math.clamp(this._adjustment.value, 0, 1);
        const fill = Math.round(255 * (this._closing && !this._fadeExitFill ? p :
            Math.clamp((p - 0.3) / 0.4, 0, 1) * this._fill.value));
        const blur = this._powerSaving || !this._blurEnabled ? 0 : Math.round(255 * p);
        const shade = Math.round(255 * 0.16 * p);
        const chromeValue = this._chrome.value;
        const chrome = Math.round(255 * chromeValue);
        const interactive = chromeValue === 1;
        for (const {blurred, scrim} of this._backgrounds) {
            if (blurred.opacity !== blur)
                blurred.opacity = blur;
            if (scrim.opacity !== shade)
                scrim.opacity = shade;
        }
        for (const data of this._cards.values()) {
            const hidden = this._half && this._half.monitor === data.workspace.monitorIndex;
            const valid = chrome > 0 && !hidden && this._workspaceIndex(data.workspace) !== null;
            if (!hidden) {
                if (data.background.opacity !== fill)
                    data.background.opacity = fill;
                const opacity = valid ? chrome : 0;
                if (data.chrome.opacity !== opacity)
                    data.chrome.opacity = opacity;
            }
            const chip = valid && !data.exiting && interactive;
            const close = chip && this._feature.count > 1 && Boolean(data.hover || data.focused);
            if (data.chrome.chip.reactive !== chip || data.chrome.chip.can_focus !== chip)
                data.chrome.chip.reactive = data.chrome.chip.can_focus = chip;
            if (data.chrome.close.reactive !== close || data.chrome.close.can_focus !== close)
                data.chrome.close.reactive = data.chrome.close.can_focus = close;
        }
        this._syncHalfChrome();
        this._syncAddButtons();
    }

    _syncCardButtons() {
        if (!this._enabled)
            return;
        const manager = global.workspace_manager;
        const active = manager.get_active_workspace();
        const lastIndex = manager.n_workspaces - 1;
        const last = manager.get_workspace_by_index(lastIndex);
        const value = this._scroll.value;
        const canAdd = this._feature.canAddDesk;
        const picker = this.canSwitchDesk && this._adjustment.value === 1;
        const settled = picker && this._chrome.value === 1 &&
            !this._scroll.get_transition('value') && !this._controls._workspacesDisplay._gestureActive;
        for (const data of this._cards.values()) {
            const {add, chip} = data.chrome;
            const workspace = data.workspace.metaWorkspace ?? active;
            const addHere = workspace === last && !data.exiting;
            const addOpacity = addHere ? (canAdd ? 255 : DISABLED_OPACITY) : 0;
            if (add.opacity !== addOpacity)
                add.opacity = addOpacity;
            const reactive = settled && value === lastIndex && addHere && canAdd;
            if (add.reactive !== reactive) {
                if (!reactive && add.hover)
                    this._hideTooltip();
                add.reactive = add.can_focus = reactive;
                add.queue_relayout(); // Repick under a still pointer.
            }
            if (!reactive && global.stage.key_focus === add)
                global.stage.set_key_focus(chip.can_focus ? chip : null);
        }
    }

    _syncAddButtons() {
        if (!this._enabled)
            return;
        this._syncCardButtons();
        for (const data of this._names.values())
            this._syncThumbnailClose(data);
        const canAdd = this._feature.canAddDesk;
        for (const add of this._thumbnailAdds.values()) {
            if (add.reactive === canAdd)
                continue;
            add.reactive = add.can_focus = canAdd;
            add.opacity = canAdd ? 255 : DISABLED_OPACITY;
            if (!canAdd && global.stage.key_focus === add)
                global.stage.set_key_focus(null);
        }
    }

    _queueHover(data) {
        if (!this._enabled || !data)
            return;
        this._hoverCards.add(data);
        this._queueRefreshWork();
    }

    _queueRefresh() {
        if (!this._enabled)
            return;
        this._refreshPending = true;
        this._queueRefreshWork();
    }

    _queueRefreshWork() {
        if (this._later)
            return;
        this._later = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._later = 0;
            if (this._refreshPending) {
                this._refreshPending = false;
                this._refresh();
            } else {
                for (const data of this._hoverCards) {
                    if (this._cards.get(data.workspace) === data)
                        this._syncHover(data);
                }
            }
            this._hoverCards.clear();
            return GLib.SOURCE_REMOVE;
        });
    }

    _refresh() {
        if (!this._enabled)
            return;
        if (Main.overview.visibleTarget || this._gesture)
            this._ensureThumbnails();
        for (const workspace of this._pendingCards)
            this._attachCard(workspace);
        this._pendingCards.clear();
        for (const data of this._cards.values())
            this._refreshCard(data);
        for (const data of this._names.values()) {
            this._refreshName(data);
            this._syncThumbnailClose(data);
        }
        this._syncGlass();
        if (this._nameMetricsDirty)
            this._measureNames();
        // A card can arrive after shown (append, reorder, or deferred setup).
        // Inherit settled chrome even when value=1 produces no new notification.
        this._settleChrome();
        this._syncProgress();
    }

    _invalidateNameMetrics() {
        this._nameMetricsDirty = true;
        this._queueRefresh();
    }

    _measureNames() {
        const s = unit();
        let height = NAME_HEIGHT * s;
        for (const {label, row} of this._names.values()) {
            if (!label.get_stage())
                continue;
            label.ensure_style();
            const text = label.clutter_text;
            const width = text.get_preferred_width(-1)[1];
            height = Math.max(height, Math.ceil(text.get_preferred_height(-1)[1]) + 4 * s);
            if (width !== row.textWidth) {
                row.textWidth = width;
                row.queue_relayout();
            }
        }
        this._nameMetricsDirty = false;
        if (height !== this._nameHeight) {
            this._nameHeight = height;
            this._geometryChanged();
            for (const box of this._thumbnails.keys())
                box.queue_relayout();
        }
    }

    _geometryChanged() {
        this._cancelDeskDrag(true);
        if (!this._enabled)
            return;
        this._geometry.clear();
        this._workAreas.clear();
        this._thumbnailHeights.clear();
        this._thumbnailScales.clear();
        for (const actor of this._thumbnailClips)
            actor.get_effect(`${PREFIX}-thumbnail-clip`).setRadius(8 * unit());
        if (Main.overview.visibleTarget && this._controls._thumbnailsBox.visible)
            this._controls._updateThumbnailsBox();
        this._controls.queue_relayout();
        for (const layout of this._feature._windows?._layouts ?? [])
            this._feature._windows._invalidate(layout);
    }

    _rebuildBackdrop() {
        for (const {manager, actor} of this._backgrounds) {
            manager.destroy();
            actor.destroy();
        }
        this._backgrounds = [];
        // Sharp wallpaper below a fixed, prepared blur. Progress changes opacity only.
        for (const [index, monitor] of Main.layoutManager.monitors.entries()) {
            // Named so lib/sessionExit.js covers it on log out like the stock wallpaper.
            const actor = accessible(new St.Widget({name: 'andromeda-desks-backdrop', x: monitor.x, y: monitor.y, width: monitor.width,
                height: monitor.height, layout_manager: new Clutter.BinLayout()}));
            // BackgroundManager replaces/fades its children on wallpaper changes. Keep
            // those children inside the sharp layer so they cannot cover the blurred one.
            const sharp = accessible(new St.Widget({name: 'andromeda-desks-sharp',
                width: monitor.width, height: monitor.height, x_expand: true, y_expand: true,
                layout_manager: new Clutter.BinLayout()}));
            actor.add_child(sharp);
            const manager = new Background.BackgroundManager({container: sharp, monitorIndex: index,
                controlPosition: false, useContentSize: false});
            const blurred = accessible(new St.Widget({name: 'andromeda-desks-blurred',
                width: monitor.width, height: monitor.height, x_expand: true, y_expand: true, opacity: 0}));
            actor.add_child(blurred);
            const blur = addWallpaperBlur(blurred, {sigma: DESKS_SIGMA, monitorIndex: index});
            const scrim = accessible(new St.Widget({name: `${PREFIX}-backdrop-scrim`, style_class: `${PREFIX}-backdrop-scrim`,
                x_expand: true, y_expand: true, opacity: 0}));
            actor.add_child(scrim);
            // Monitor/scale changes can rebuild this while the overview is mapped.
            // Finish the sized subtree offstage before any of its children can map.
            Main.layoutManager.overviewGroup.insert_child_at_index(actor, 0);
            this._backgrounds.push({manager, actor, blurred, blur, scrim});
        }
        this._syncProgress();
    }

    _showTooltip(button, below = false) {
        if (!button.hover || !button.reactive || this._deskDrag?.started) {
            if (this._tooltipOwner === button)
                this._hideTooltip();
            return;
        }
        this._hideTooltip();
        this._tooltipOwner = button;
        this._tooltipSource = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 500, () => {
            this._tooltipSource = 0;
            if (button.mapped && button.reactive && button.hover && !this._editing) {
                this._tooltip.text = button.accessible_name;
                this._tooltip.ensure_style();
                const theme = this._tooltip.get_theme_node();
                const text = this._tooltip.clutter_text;
                const [, width] = theme.adjust_preferred_width(...text.get_preferred_width(-1));
                const [, height] = theme.adjust_preferred_height(...text.get_preferred_height(-1));
                const [x, y] = button.get_transformed_position();
                const [buttonWidth, buttonHeight] = button.get_transformed_size();
                let left = x + (buttonWidth - width) / 2;
                const monitor = Main.layoutManager.findMonitorForActor(button);
                if (monitor)
                    left = Math.clamp(left, monitor.x, monitor.x + monitor.width - width);
                // Above the button, or below it when the strip leaves no room above.
                const workArea = monitor ? Main.layoutManager.getWorkAreaForMonitor(monitor.index) : null;
                const {y: workTop, height: workHeight} = workArea ?? monitor ?? {y: 0, height: global.stage.height};
                const gap = 8 * unit();
                let top = y - height - gap;
                if (below || top < workTop)
                    top = y + buttonHeight + gap;
                const maxTop = Math.max(workTop, Math.floor(workTop + workHeight - height));
                top = Math.clamp(Math.round(top), workTop, maxTop);
                this._tooltip.set_size(width, height);
                this._tooltip.set_position(Math.round(left), top);
                this._tooltip.show();
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _hideTooltip() {
        if (this._tooltipSource)
            GLib.source_remove(this._tooltipSource);
        this._tooltipSource = 0;
        this._tooltipOwner = null;
        this._tooltip.hide();
    }

    _destroyCard(data, restore) {
        data.windowHover = false;
        this._hoverCards.delete(data);
        if (this._hoveredCard === data)
            this._hoveredCard = null;
        if (this._focusedCard === data)
            this._focusedCard = null;
        if (this._dragPeek === data)
            this._dragPeek = null;
        if (this._releasedPeek === data)
            this._releasedPeek = null;
        data.menuAction = null;
        if (data.actionSource)
            GLib.source_remove(data.actionSource);
        if (this._editing === data) {
            if (restore) {
                this._finishRename(data, false);
            } else {
                this._removeSuggestChip(data);
                this._editing = null;
                if (data.entry.clutter_text.has_key_focus())
                    global.stage.set_key_focus(null);
            }
        }
        if (data.menu) {
            data.menus.removeMenu(data.menu);
            data.menu.destroy();
        }
        if (!restore)
            return;
        data.workspace.disconnectObject(this);
        data.menuClickBinding.unbind();
        data.workspace._container.remove_action(data.menuClick);
        data.background.remove_style_class_name(`${PREFIX}-card`);
        data.background.opacity = data.backgroundOpacity;
        data.background._backgroundGroup.opacity = data.wallpaperOpacity;
        destroyFromStockParent(data.chrome);
        data.workspace.can_focus = data.canFocus;
    }

    disable() {
        this._touchDeskSwipe.disable();
        this._cancelDeskDrag(true);
        this._removeDeskDragFilter();
        this._stopPrebuild();
        this._enabled = false;
        this._dropGlass();
        Main.sessionMode.disconnectObject(this);
        this._deskAi.disable();
        this._releaseDashIconScales();
        this._releaseDashIconScales = null;
        this._cancelHoverSample();
        this._clearExitScroll();
        this._instantHalfExit = false;
        this._syncMotionTrace();
        this._cancelHalfSettling();
        for (const signals of this._adoptedWorkspaceSignals)
            signals.destroy();
        this._adoptedWorkspaceSignals.clear();
        this._restoreWindowDrags();
        this._clearSnapFeedback();
        this._cancelPendingSnap();
        this._clearHalfSession();
        this.stopRemovalAnimations();
        this._stopClips();
        this._removeSwipeFilter();
        this._gesture = this._gesturePickerOnly = this._gestureFling = false;
        this._keepViews = this._enteringViews = this._preparingGesture = this._gestureScrollLocked = false;
        this._workspaceScrollOwner = null;
        this._powerSaver.destroy();
        // Let a held open run on (stock owns the adjustment again after disable).
        this._releaseFirstFrame();
        if (this._later)
            global.compositor.get_laters().remove(this._later);
        this._later = 0;
        if (this._thumbnailLater)
            global.compositor.get_laters().remove(this._thumbnailLater);
        this._thumbnailLater = 0;
        this._cancelCollect();
        this._unsubscribe();
        this._feature._mutterSettings.disconnectObject(this);
        this._feature._wmSettings.disconnectObject(this);
        this._settings.disconnectObject(this);
        global.workspace_manager.disconnectObject(this);
        global.display.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        this._controls.disconnectObject(this);
        this._controls._searchController.disconnectObject(this);
        Main.layoutManager.overviewGroup.disconnectObject(this);
        Main.overview.disconnectObject(this);
        this._theme.disconnectObject(this);
        this._interfaceSettings.disconnectObject(this);
        global.stage.disconnectObject(this);
        this._adjustment.disconnectObject(this);
        this._scroll.disconnectObject(this);
        this._controls._workspacesDisplay._swipeTracker.disconnectObject(this);
        for (const adjustment of [this._chrome, this._fill, this._halfOpacity]) {
            adjustment.disconnectObject(this);
            adjustment.remove_transition('value');
        }
        for (const data of this._cards.values())
            this._destroyCard(data, true);
        this._cards.clear();
        this._hoverCards.clear();
        this._hoveredCard = this._focusedCard = null;
        this._deskNames = null;
        this._refreshPending = false;
        for (const data of this._names.values()) {
            destroyFromStockParent(data.close);
            destroyFromStockParent(data.merge);
            destroyFromStockParent(data.drop);
            destroyFromStockParent(data.button);
        }
        this._names.clear();
        for (const [actor, strip] of [...this._strips])
            this._destroyStrip(actor, strip);
        this._strips.clear();
        for (const add of [...this._thumbnailAdds.values()])
            destroyFromStockParent(add);
        this._thumbnailAdds.clear();
        for (const workspace of this._pendingCards)
            workspace.disconnectObject(this);
        this._pendingCards.clear();
        this._geometry.clear();
        this._workAreas.clear();
        this._thumbnailHeights.clear();
        this._thumbnailScales.clear();
        this._hideTooltip();
        Main.layoutManager.removeChrome(this._tooltip);
        this._tooltip.destroy();
        for (const {manager, actor} of this._backgrounds) {
            manager.destroy();
            actor.destroy();
        }
        this._backgrounds = [];
        this._injections.clear();
        // Stock parity for the suppressed :focus.
        for (const actor of [this._controls, this._controls._workspacesDisplay]) {
            if (global.stage.key_focus === actor)
                actor.add_style_pseudo_class('focus');
        }
        if (Main.overview.visible && Main.overview.visibleTarget)
            this._controls._searchController._text.set_input_interceptor(global.stage);
        this._inputTarget = undefined;
        for (const {target, name, descriptor} of this._patches) {
            if (name.startsWith('vfunc_'))
                continue;
            if (descriptor)
                Object.defineProperty(target, name, descriptor);
            else
                delete target[name];
        }
        for (const [actor, scale] of this._thumbnails) {
            actor.disconnectObject(this);
            actor._maxThumbnailScale = scale;
            actor.queue_relayout();
            actor.remove_style_class_name(`${PREFIX}-thumbnails`);
            actor._updateShouldShow();
        }
        this._thumbnails.clear();
        for (const box of this._thumbnailMembership.keys())
            box.disconnectObject(this);
        this._thumbnailMembership.clear();
        for (const actor of this._thumbnailClips) {
            actor.disconnectObject(this);
            thumbnailCornerHosts.get(actor)?.();
            thumbnailCornerHosts.delete(actor);
            actor.remove_effect_by_name(`${PREFIX}-thumbnail-clip`);
            actor.offscreen_redirect = 0;
        }
        this._thumbnailClips.clear();
        for (const [clone, enabled] of this._thumbnailDrags ?? []) {
            clone._draggable._dndGesture.enabled = enabled;
            clone.disconnectObject(this);
        }
        this._thumbnailDrags?.clear();
        this._clips.clear();
        this._controls._searchEntryBin.opacity = this._searchBinOpacity;
        this._controls._searchEntry.visible = this._searchVisible;
        this._controls._searchEntry.offscreen_redirect = this._searchRedirect;
        this._controls.dash.visible = this._extension._features.get('taskbar')?._dash ? false : this._dashVisible;
        this._controls._updateThumbnailsBox();
        for (const display of this._controls._workspacesDisplay._workspacesViews) {
            display._updateThumbnailVisibility?.();
            display.queue_relayout();
        }
        this._controls.queue_relayout();
        this._finishHide();
    }
}
