import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {liveAppIcon} from '../lib/appIdentity.js';
import {holdStable} from '../lib/a11y.js';
import {ControlsState} from 'resource:///org/gnome/shell/ui/overviewControls.js';
import {WorkspaceLayout} from 'resource:///org/gnome/shell/ui/workspace.js';
import {WindowPreview} from 'resource:///org/gnome/shell/ui/windowPreview.js';

import {RoundedClip} from '../lib/roundedClip.js';
import {buttonSide} from '../lib/buttonLayout.js';
import {DeskIcon} from '../lib/deskIcon.js';
import {fitWindowRectsInBounds, orderTiledWindows} from '../lib/deskLayout.js';
import {setReactiveQuiet} from '../lib/quietReactive.js';
import {sameRect} from '../lib/rect.js';
import {previewCorners, watchCloneHosts} from '../lib/windowCorners.js';

const PREFIX = 'andromeda-desks';
const HEADER_HEIGHT = 26;
const WINDOW_CORNER_RADIUS = 10;
const HEADER_RISE = HEADER_HEIGHT - WINDOW_CORNER_RADIUS;
// libadwaita headerbar in logical px: 6 px padding + window-control spacing + half the 24 px close button,
// measured against Files in the overview (user request 2026-11-11, spec 12 Rev 26).
const LIBADWAITA_CLOSE_INSET = 23;
const CLOSE_MIN_INSET = 16; // Rev 45: 6 px beside the 20 px circle.
const logged = new Set();
const setChanged = (actor, property, value) => {
    if (actor[property] !== value)
        actor[property] = value;
};
const unit = () => St.ThemeContext.get_for_stage(global.stage).scale_factor;
const boxAt = (x, y, width, height) => new Clutter.ActorBox({x1: x, y1: y, x2: x + width, y2: y + height});

// A fixed 26 dp strip overlaps the preview's rounded top by 10 dp, with a 48 px close target.
// Keep the packing stable during transitions even if the text or preview allocation changes.
const PreviewHeader = GObject.registerClass(
class PreviewHeader extends St.Widget {
    _init(preview, closeSide) {
        super._init({style_class: `${PREFIX}-header`, reactive: false, accessible_role: Atk.Role.PANEL});
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._metaWindow = preview.metaWindow;
        this._closeSide = closeSide;
        const app = Shell.WindowTracker.get_default().get_window_app(preview.metaWindow);
        this._icon = liveAppIcon(app, 14);
        this._icon.add_style_class_name(`${PREFIX}-header-icon`);
        this.title = new St.Label({style_class: `${PREFIX}-header-title`, y_align: Clutter.ActorAlign.CENTER});
        this.title.clutter_text.single_line_mode = true;
        this.title.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this.close = new St.Button({style_class: `${PREFIX}-header-close`, accessible_name: 'Close window', can_focus: true,
            child: new St.Bin({style_class: `${PREFIX}-header-close-circle`,
                x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER,
                child: new DeskIcon({style_class: `${PREFIX}-header-close-icon`, icon_name: 'window-close-symbolic', icon_size: 14})})});
        this.add_child(this._icon);
        this.add_child(this.title);
        this.add_child(this.close);
    }

    setCloseSide(side) {
        this._closeSide = side;
        this.queue_relayout();
    }

    vfunc_get_preferred_width() {
        const [, titleWidth] = this.title.get_preferred_width(-1);
        const [, iconWidth] = this._icon.get_preferred_width(-1);
        const [, closeWidth] = this.close.child.get_preferred_width(-1);
        const node = this.get_theme_node();
        const chrome = iconWidth + 2 * node.get_length('spacing') + closeWidth;
        return node.adjust_preferred_width(chrome, chrome + titleWidth);
    }

    vfunc_get_preferred_height() {
        return [HEADER_HEIGHT * unit(), HEADER_HEIGHT * unit()];
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const node = this.get_theme_node();
        const width = box.get_width();
        const content = node.get_content_box(boxAt(0, 0, width, box.get_height()));
        const gap = node.get_length('spacing');
        const [, , iconWidth, iconHeight] = this._icon.get_preferred_size();
        const [, closeWidth] = this.close.child.get_preferred_width(-1);
        const [, , targetWidth, targetHeight] = this.close.get_preferred_size();
        const centerY = (content.y1 + content.y2) / 2;
        const closeRadius = closeWidth / 2;
        const scale = unit();
        // Frame and header widths share stage units. Convert the libadwaita inset before scaling it with the clone.
        const frameWidth = this._metaWindow?.get_frame_rect?.().width ?? 0;
        const cloneScale = frameWidth > 0 ? width / frameWidth : 0;
        const minInset = Math.max(CLOSE_MIN_INSET * scale, closeRadius);
        const inset = Math.max(minInset, LIBADWAITA_CLOSE_INSET * scale * cloneScale);
        let closeX;
        if (this._closeSide === 'left') {
            closeX = Math.max(Math.round(cloneScale > 0 ? inset : content.x1 + closeRadius), Math.ceil(minInset));
            // Keep the inset based on the visible circle, and pack after the full hit target.
            const iconLimit = content.x2 - iconWidth - gap;
            if (closeX + closeRadius > iconLimit)
                closeX = Math.max(Math.floor(iconLimit - closeRadius), Math.ceil(closeRadius));
            const closeRight = closeX + closeRadius;
            const iconX = Math.ceil(Math.max(closeX + targetWidth / 2, closeRight + gap));
            const iconFits = iconX + iconWidth <= content.x2;
            const titleX = iconFits ? Math.round(iconX + iconWidth + gap) : iconX;
            this._icon.allocate(iconFits
                ? boxAt(iconX, centerY - iconHeight / 2, iconWidth, iconHeight)
                : boxAt(iconX, content.y1, 0, 0));
            this.title.allocate(boxAt(titleX, content.y1, Math.max(0, content.x2 - titleX), content.get_height()));
        } else {
            closeX = Math.round(cloneScale > 0 ? width - inset : content.x2 - closeRadius);
            if (closeX > width - minInset)
                closeX = Math.floor(width - minInset);

            // Move the circle toward the edge as needed to keep a gap after the app icon.
            const titleX = content.x1 + iconWidth + gap;
            if (closeX - closeRadius < titleX)
                closeX = Math.min(Math.ceil(titleX + closeRadius), Math.floor(width - closeRadius));
            const closeLeft = closeX - closeRadius;
            this._icon.allocate(closeLeft < titleX
                ? boxAt(content.x1, content.y1, 0, 0)
                : boxAt(content.x1, centerY - iconHeight / 2, iconWidth, iconHeight));
            this.title.allocate(boxAt(titleX, content.y1,
                Math.max(0, closeLeft - gap - titleX), content.get_height()));
        }
        this.close.allocate(boxAt(closeX - targetWidth / 2, centerY - targetHeight / 2, targetWidth, targetHeight));
    }
});

// GNOME 51's UnalignedLayoutStrategy is private. Supply its small slot interface
// at _createBestLayout instead; WorkspaceLayout still interpolates and animates
// allocations, freezes layouts during exit, and supplies its keyboard focus chain.
class DeskLayoutStrategy {
    constructor(feature, manager) {
        this._feature = feature;
        this._manager = manager;
    }

    computeWindowSlots(layout, area) {
        // Pack against the final work area even on the first transition frame.
        // WorkspaceLayout handles interpolation from desktop rects to these slots.
        const overview = this._feature._feature._overview;
        const geometry = overview.cardGeometry(this._manager._monitorIndex);
        const workarea = this._manager._workarea;
        const scale = geometry.outerWidth / workarea.width;
        const header = HEADER_RISE * unit() / scale;
        // Cache the final packing in work-area coordinates, then project it into
        // whatever intermediate box stock WorkspaceLayout is allocating. This
        // makes slot membership/target geometry independent of overview progress.
        const {half, packBounds, keepWithNext} = layout;
        layout.packed ??= fitWindowRectsInBounds(layout.inputs, packBounds,
            {scale: scale / unit(), headerHeight: header, padding: half ? 0 : undefined, keepWithNext});
        const packed = layout.packed;
        const projection = area.width / workarea.width;
        const slots = [];
        let lowest = null;
        layout.windows.forEach((preview, index) => {
            const rect = packed[index];
            const data = this._feature._previews.get(preview);
            // Omitted slots alone do not hide an already allocated stock preview.
            if (data && data.hidden !== !rect) {
                data.hidden = !rect;
                // Input follows an actual membership change, not every frame.
                this._feature._queueSync();
            }
            if (!rect)
                return;
            // Headers participate in packing above. GNOME's slots describe only
            // thumbnails: keep the packed width and place the header above them.
            // The hover ring extends outside the slot, without widening its gap.
            const bounds = layout.inputs[index].bounds;
            // Bounds include attached dialogs, which can be wider than the packed frame:
            // fit both sides so a preview never spills into its neighbor's slot.
            const thumbnailScale = Math.min((rect.height - header) * projection / bounds.height,
                rect.width * projection / bounds.width, half ? projection : Infinity);
            if (!Number.isFinite(thumbnailScale) || thumbnailScale <= 0) {
                if (data && !data.hidden) {
                    data.hidden = true;
                    this._feature._queueSync();
                }
                return;
            }
            const width = bounds.width * thumbnailScale;
            const height = bounds.height * thumbnailScale;
            const x = area.x + rect.x * projection + (rect.width * projection - width) / 2;
            const y = area.y + (rect.y + header) * projection +
                (half ? ((rect.height - header) * projection - height) / 2 : 0);
            const slot = [x, y, width, height];
            slots.push([...(half ? slot.map(Math.round) : slot), preview]);
            if (half) {
                const bottom = (y + height - area.y) / projection;
                lowest = lowest === null ? bottom : Math.max(lowest, bottom);
            }
        });
        if (half)
            overview.syncHalfSlots(this._manager._container.get_parent(), lowest);
        return slots;
    }
}

export class DesksWindows {
    constructor(feature) {
        this._feature = feature;
        this._enabled = false;
    }

    enable() {
        this._enabled = true;
        this._injections = new InjectionManager();
        this._patches = [];
        this._layouts = new Set();
        this._lookups = new Map();
        this._previews = new Map();
        this._wmPreferences = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'});
        const updateCloseSide = () => {
            const logicalSide = buttonSide(this._wmPreferences.get_string('button-layout'));
            const rtl = Clutter.get_default_text_direction() === Clutter.TextDirection.RTL;
            const side = rtl ? (logicalSide === 'left' ? 'right' : 'left') : logicalSide;
            if (side === this._closeSide)
                return;
            this._closeSide = side;
            for (const {header} of this._previews.values())
                header?.setCloseSide(side);
        };
        this._wmPreferences.connectObject('changed::button-layout', updateCloseSide, this);
        updateCloseSide();
        this._pendingHeaders = new Set();
        this._headerPaintId = this._headerIdle = 0;
        this._deferHeaders = false;
        this._hoverWarmupIdle = 0;
        this._hoverWarmedParents = new Set();
        this._later = 0;
        this._syncAll = true;
        this._dirtyPreviews = new Set();
        this._opacityAll = false;
        this._opacityPreviews = new Set();
        this._opacityDirty = false;
        this._opacitySynced = false;
        this._iconTransition = false;
        global.stage.connectObject('before-update', () => { this._opacitySynced = false; },
            'before-paint', () => {
                if (this._opacityDirty && !this._opacitySynced) {
                    this._opacityDirty = false;
                    this._opacitySynced = true;
                    const previews = this._opacityAll ? this._previews :
                        [...this._opacityPreviews].filter(preview => this._previews.has(preview))
                            .map(preview => [preview, this._previews.get(preview)]);
                    this._opacityAll = false;
                    this._opacityPreviews.clear();
                    this._syncOpacity(previews);
                }
                if (this._iconTransition && !Main.overview.animationInProgress && !this._adjustment.gestureInProgress &&
                    !this._adjustment.get_transition('value') && [0, 1, 2].includes(this._adjustment.value))
                    this._clearIconGeometry();
            }, this);
        const feature = this;
        this._patch(WorkspaceLayout.prototype, '_createBestLayout', original => function (area) {
            // The screenshot window selector (UIWindowSelectorLayout) also subclasses
            // WorkspaceLayout, with no overview adjustment. Never track it: a later
            // desks sync would invalidate its stock slots and attach preview chrome.
            if (!this._overviewAdjustment || this._sortedWindows.some(preview => !(preview instanceof WindowPreview)))
                return original.call(this, area);
            feature._trackLayout(this, false);
            const overview = feature._feature._overview;
            const anchor = overview._half?.window;
            if (!feature._inWindowPicker(this)) {
                const layout = original.call(this, area);
                // Stock slots include every preview, including those omitted by
                // the last Googlebook layout. Restore their opacity and input.
                for (const preview of this._windows.keys()) {
                    const data = feature._previews.get(preview);
                    if (data)
                        data.hidden = anchor === preview.metaWindow;
                }
                feature._queueSync();
                return layout;
            }
            this._layoutStrategy = new DeskLayoutStrategy(feature, this);
            const workspace = this._container.get_parent();
            const half = overview._isHalfWorkspace(workspace);
            const tiling = feature._feature._extension._features?.get('window-tiling');
            // Read frame/header/clone bounds once per layout. Allocation or focus
            // changes during the transition must never change packing inputs.
            const items = this._sortedWindows.filter(({metaWindow}) =>
                metaWindow !== anchor && (!half || !overview._half.skipTiling(metaWindow))).map(preview => {
                const window = preview.metaWindow;
                const {x, y, width, height} = window.get_frame_rect();
                const minimized = window.minimized;
                const bounds = preview.boundingBox;
                return {preview, x, y, width, height, minimized, tile: minimized ? null : tiling?.getTile(window),
                    bounds: {x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height}};
            });
            const {items: inputs, keepWithNext} = orderTiledWindows(items);
            const windows = inputs.map(({preview}) => preview);
            return {windows, inputs, keepWithNext, packBounds: overview.packBounds(workspace), half};
        });
        // WorkspaceLayout._getWindowSlots truncates the live box and adjusts it
        // for measured chrome. Packing already includes the constant strip/ring;
        // project its cached targets without that rounding or live padding.
        this._patch(WorkspaceLayout.prototype, '_getWindowSlots', original => function (box) {
            if (!(this._layoutStrategy instanceof DeskLayoutStrategy))
                return original.call(this, box);
            return this._layoutStrategy.computeWindowSlots(this._layout,
                {x: box.x1, y: box.y1, width: box.get_width(), height: box.get_height()});
        });
        this._patch(WorkspaceLayout.prototype, 'addWindow', original => function (...args) {
            const result = original.apply(this, args);
            feature._trackLayout(this);
            // Suppress stock overlays and reserve geometry immediately. Timed
            // opens defer only the invisible header/ring payload until paint.
            feature._attachPreview(args[0], this);
            feature._queueSync();
            return result;
        });
        this._patch(WorkspaceLayout.prototype, 'removeWindow', original => function (...args) {
            const result = original.apply(this, args);
            // Stock splices slots in place, including while the layout is frozen.
            feature._lookups.delete(this);
            return result;
        });
        this._patch(WorkspaceLayout.prototype, 'vfunc_allocate', original => function (container, box) {
            original.call(this, container, box);
            if (!(this._layoutStrategy instanceof DeskLayoutStrategy))
                return;
            const slotted = feature._previewLookup(this).slots;
            const scale = box.get_width() / this._workarea.width;
            for (const preview of this._windows.keys()) {
                if (!preview.visible || slotted.has(preview))
                    continue;
                // Stock only allocates slots. Packing can omit a new preview
                // whose clone bounds are still zero, or windows that don't fit.
                // Opacity alone leaves that entire subtree needing allocation.
                const data = feature._previews.get(preview);
                if (data && !data.hidden) {
                    data.hidden = true;
                    feature._queueSync();
                }
                if (data)
                    feature._queueOpacity(preview);
                else
                    this._syncOpacity(preview, preview.metaWindow);
                const bounds = preview.boundingBox;
                // Retain the desktop geometry for the fade out of the picker.
                preview.allocate(boxAt((bounds.x - this._workarea.x) * scale,
                    (bounds.y - this._workarea.y) * scale, bounds.width * scale, bounds.height * scale));
            }
        });
        this._patch(WorkspaceLayout.prototype, '_syncOpacities', original => function () {
            // Each workspace adjustment ticks separately. The stage's opacity
            // pass already visits these previews with their final values.
            if (feature._layouts.has(this))
                feature._queueOpacity();
            else
                original.call(this);
        });
        this._patch(WorkspaceLayout.prototype, '_syncOpacity', original => function (preview, window) {
            const data = feature._previews.get(preview);
            if (!data)
                return original.call(this, preview, window);
            let opacity;
            const half = feature._feature._overview._half;
            if (half?.dragOut && preview.metaWindow === half.window) {
                // The half clone follows the grab and no longer covers this preview.
                opacity = 0;
                data.wasHidden = true;
            } else if (preview.inDrag && preview.get_parent() === Main.uiGroup) {
                // The DND actor's fade and snap-back own opacity outside the grid.
                return;
            } else if (data.hidden || data.wasHidden) {
                const progress = this._stateAdjustment.value;
                const input = feature._previewLookup(this).inputs.get(preview);
                const bounds = input?.bounds ?? data.bounds;
                opacity = bounds?.width > 0 && bounds.height > 0
                    ? (window.showing_on_its_workspace() ? 255 : progress * 255) * (data.hidden ? 1 - progress : 1)
                    : 0;
                data.wasHidden = data.hidden;
            } else if (!window.showing_on_its_workspace()) {
                opacity = this._stateAdjustment.value * 255;
            }
            // opacity is an integer GObject property. Remember the raw target
            // as well as its applied value to avoid repeating fractional writes.
            if (opacity !== undefined && (data.opacityTarget !== opacity || data.appliedOpacity !== preview.opacity)) {
                setChanged(preview, 'opacity', opacity);
                data.opacityTarget = opacity;
                data.appliedOpacity = preview.opacity;
            }
        });
        this._patch(WindowPreview.prototype, 'allocate', original => function (box) {
            if (!feature._adjustment.gestureInProgress || !feature._inWindowPicker() ||
                !this.get_easing_duration() ||
                !(feature._previews.get(this)?.layout._layoutStrategy instanceof DeskLayoutStrategy))
                return original.call(this, box);
            // Stock can ease a slot repack during a swipe out of the picker.
            // Its first tick replays the old box after we followed the fingers.
            this.save_easing_state();
            try {
                this.set_easing_duration(0);
                return original.call(this, box);
            } finally {
                this.restore_easing_state();
            }
        });
        this._patch(WindowPreview.prototype, 'vfunc_allocate', original => function (box) {
            const data = feature._previews.get(this);
            const layout = data?.layout;
            const progress = layout?._stateAdjustment.value;
            if (layout?._layoutStrategy instanceof DeskLayoutStrategy && progress < 1 &&
                feature._adjustment.value <= ControlsState.WINDOW_PICKER) {
                const lookup = feature._previewLookup(layout);
                const slot = lookup.slots.get(this);
                const input = lookup.inputs.get(this);
                if (slot && input && layout._windowSlotsBox &&
                    !layout._windows.get(this)?.currentTransition) {
                    // WorkspaceLayout.vfunc_allocate clamps small desktop sizes
                    // up to slot sizes. It also scales the interpolated rect with
                    // the shrinking workspace, which can reverse a coordinate or
                    // size mid-entry. Correct only the preview's allocation; the
                    // stock view still owns the card, scrolling and state clock.
                    const visible = this.metaWindow.showing_on_its_workspace();
                    box = box.copy();
                    const geometry = feature._feature._overview.cardGeometry(layout._monitorIndex);
                    const area = layout._workarea;
                    const monitor = Main.layoutManager.monitors[layout._monitorIndex];
                    const finalScale = geometry.outerWidth / area.width;
                    const normalization = area.width / layout._windowSlotsBox.get_width();
                    const originX = area.x + (area.width - geometry.outerWidth) / 2;
                    const originY = (layout._monitorIndex === Main.layoutManager.primaryIndex ? monitor.y : area.y) + geometry.box.y1;
                    const final = [originX + slot[0] * normalization * finalScale,
                        originY + slot[1] * normalization * finalScale,
                        slot[2] * normalization * finalScale, slot[3] * normalization * finalScale];
                    const desktop = visible ? [input.bounds.x, input.bounds.y, input.bounds.width, input.bounds.height]
                        : feature._minimizedRect(data, input.bounds, final);
                    const rect = desktop.map((value, i) => value + (final[i] - value) * progress);
                    // Interpolate relative to a centered, unscaled card. Its real
                    // parent supplies ALL scrolling and inactive scaling. Using
                    // a fixed stage rect only on the active desk pinned previews
                    // during scrolling and changed formulas on desk activation.
                    const workspace = layout._container.get_parent();
                    const [, viewY] = workspace.get_parent().get_transformed_position();
                    const x = area.x + (area.width - layout._container.width) / 2;
                    const y = viewY + workspace.allocation.y1 + layout._container.allocation.y1;
                    box.set_origin(rect[0] - x, rect[1] - y);
                    box.set_size(rect[2], rect[3]);
                }
            }
            return original.call(this, box);
        });
        this._patch(WindowPreview.prototype, 'chromeHeights', () => function () {
            const height = HEADER_RISE * unit();
            return [height + 5 * unit(), 5 * unit()];
        });
        this._patch(WindowPreview.prototype, 'chromeWidths', () => function () {
            return [5 * unit(), 5 * unit()];
        });
        this._patch(WindowPreview.prototype, 'overlapHeights', () => function () {
            return [0, 0];
        });
        this._patch(WindowPreview.prototype, 'showOverlay', () => function () {
            feature._ensureHeader(this);
            // Workspace._addWindowClone focuses the preview on show-chrome.
            // A hover (including a popup's unmap repick) must not end a rename.
            if (!this._overlayEnabled || this._overlayShown || feature._feature._overview?._editing)
                return;
            this._overlayShown = true;
            this.emit('show-chrome');
            feature._queueSync(this);
        });
        this._patch(WindowPreview.prototype, 'hideOverlay', () => function () {
            if (!this._overlayShown)
                return;
            this._overlayShown = false;
            feature._queueSync(this);
        });
        const controls = Main.overview._overview.controls;
        this._adjustment = controls._stateAdjustment;
        this._adjustment.connectObject('notify::value', () => {
            if (this._adjustment.value > 0 && this._adjustment.value < 1)
                this._cacheIconGeometry();
            this._queueOpacity();
        }, this);
        Main.overview.connectObject('showing', () => this._cacheIconGeometry(),
            'shown', () => this._queueOpacity(),
            'window-drag-end', () => this._queueOpacity(),
            'hiding', () => {
                this._cancelPreviewHoverWarmup();
                this._cacheIconGeometry();
            }, 'hidden', () => {
                this._cancelPreviewHoverWarmup();
                this._cancelHeaders();
            }, this);
        this._feature._overview._chrome.connectObject('notify::value', () => this._queueOpacity(), this);
        this._theme = St.ThemeContext.get_for_stage(global.stage);
        this._theme.connectObject('notify::scale-factor', () => {
            for (const data of this._previews.values()) {
                if (data.header)
                    data.header.height = HEADER_HEIGHT * unit();
                for (const [constraint, offset] of data.constraints ?? [])
                    constraint.offset = offset * unit();
                data.clip.setRadius(WINDOW_CORNER_RADIUS * unit());
            }
            for (const layout of this._layouts)
                this._invalidate(layout);
            this._queueSync();
        }, 'changed', () => {
            this._hoverWarmedParents.clear();
            this._queueOpacity();
        }, this);
        for (const display of controls._workspacesDisplay._workspacesViews) {
            const view = display._workspacesView ?? display;
            for (const workspace of view._workspaces ?? [view._workspace]) {
                if (workspace)
                    this._trackLayout(workspace._container.layout_manager);
            }
        }
        if (this._adjustment.value > 0 && this._adjustment.value < 1)
            this._cacheIconGeometry();
        this._sync();
    }

    _patch(target, name, create) {
        if (typeof target?.[name] !== 'function') {
            if (!logged.has(name)) {
                logged.add(name);
                console.warn(`Andromeda desks: missing ${name}; skipping window override`);
            }
            return;
        }
        this._patches.push({target, name, original: target[name], descriptor: Object.getOwnPropertyDescriptor(target, name)});
        const feature = this;
        this._injections.overrideMethod(target, name, original => {
            const patched = create(original);
            return function (...args) {
                return feature._enabled ? patched.apply(this, args) : original.apply(this, args);
            };
        });
    }

    _trackLayout(layout, invalidate = true) {
        if (!layout._overviewAdjustment || this._layouts.has(layout))
            return;
        this._layouts.add(layout);
        // Stop tracking before the workspace destroys its container and previews.
        const workspace = layout._container.get_parent();
        workspace.connectObject('destroy', () => {
            if (!this._layouts.delete(layout))
                return;
            this._lookups.delete(layout);
            this._cancelSync();
            if (this._layouts.size)
                this._queueSync();
        }, this);
        if (invalidate)
            this._invalidate(layout);
        this._queueSync();
    }

    retireLayout(layout) {
        // A queued full sync would otherwise reattach every retired header.
        this._layouts.delete(layout);
        this._lookups.delete(layout);
        for (const preview of layout._windows.keys())
            this._forgetPreview(preview);
    }

    _forgetPreview(preview) {
        const data = this._previews.get(preview);
        if (!data)
            return false;
        data.releaseCornerHosts();
        this._feature._overview._untrackClip(data.clip);
        this._pendingHeaders.delete(preview);
        this._dirtyPreviews.delete(preview);
        this._opacityPreviews.delete(preview);
        this._previews.delete(preview);
        return true;
    }

    _invalidate(layout) {
        this._lookups.delete(layout);
        layout._needsLayout = true;
        // Rebuild even a frozen cache on live enable/disable, without changing the
        // stock layout-frozen property or its close/overview timers.
        layout._lastBox = null;
        layout.layout_changed();
    }

    _previewLookup(manager) {
        let lookup = this._lookups.get(manager);
        const layout = manager._layout;
        const slots = manager._windowSlots;
        if (!lookup) {
            lookup = {};
            this._lookups.set(manager, lookup);
        }
        // Packing inputs stay fixed while projection produces new slots each frame.
        if (lookup.layout !== layout || lookup.windows !== layout?.windows || lookup.inputSource !== layout?.inputs) {
            lookup.layout = layout;
            lookup.windows = layout?.windows;
            lookup.inputSource = layout?.inputs;
            lookup.inputs = new Map((layout?.windows ?? []).map((preview, index) => [preview, layout.inputs?.[index]]));
        }
        if (lookup.source !== slots || lookup.length !== slots?.length) {
            lookup.source = slots;
            lookup.length = slots?.length;
            lookup.slots = new Map((slots ?? []).map(slot => [slot[4], slot]));
        }
        lookup.inputs ??= new Map();
        lookup.slots ??= new Map();
        return lookup;
    }

    _inWindowPicker() {
        return this._adjustment.value <= ControlsState.WINDOW_PICKER;
    }

    _attachPreview(preview, layout) {
        if (!(preview instanceof WindowPreview) || preview._destroyed || !this._layouts.has(layout))
            return;
        const previous = this._previews.get(preview);
        if (previous) {
            previous.layout = layout;
            return;
        }
        const data = {layout, hidden: false, wasHidden: false,
            label: preview.label_actor, reactive: preview.reactive, canFocus: preview.can_focus,
            trackHover: preview.track_hover, hover: preview.hover,
            stock: [preview._title, preview._closeButton, preview._icon].map(actor =>
                ({actor, visible: actor.visible, opacity: actor.opacity}))};
        this._previews.set(preview, data);
        // WindowPreview is an St.Widget, but stock leaves hover tracking off.
        // St hover includes the picked actor's ancestors; has-pointer is deepest-only.
        preview.track_hover = true;
        data.bounds = preview.boundingBox;
        if (this._iconTransition)
            this._cachePreviewIcon(preview, data);
        for (const {actor} of data.stock) {
            actor.remove_all_transitions();
            actor.hide();
        }
        preview.window_container.remove_all_transitions();
        preview.window_container.set_scale(1, 1);
        preview._overlayShown = false;
        const source = preview.window_container;
        data.releaseCornerHosts = watchCloneHosts(source, [preview, source], 'transparent');
        const radius = WINDOW_CORNER_RADIUS * unit();
        const window = preview.metaWindow;
        data.clip = previewCorners(layout._monitorIndex, {
            radius, bottomOnly: true, applies: () => sameRect(window.get_buffer_rect(), window.get_frame_rect()),
        }, () => new RoundedClip(radius, true));
        this._feature._overview._trackClip(data.clip, layout._metaWorkspace ?? global.workspace_manager.get_active_workspace());
        source.add_effect_with_name(`${PREFIX}-window-clip`, data.clip);
        const interact = () => {
            this._ensureHeader(preview);
            this._queueSync(preview);
        };
        preview.connectObject('notify::hover', interact,
            'key-focus-in', interact, 'key-focus-out', interact,
            'drag-begin', interact, 'drag-end', interact,
            'destroy', () => {
                if (!this._forgetPreview(preview))
                    return;
                this._lookups.delete(data.layout);
                this._cancelSync();
                if (this._layouts.size)
                    this._queueSync();
            }, this);
        if (this._deferHeaders && this._feature._overview._chrome.value === 0) {
            this._pendingHeaders.add(preview);
            if (!this._headerPaintId)
                this._queueHeaders();
        } else
            this._ensureHeader(preview);
    }

    _ensureHeader(preview) {
        const data = this._previews.get(preview);
        if (!data || data.header)
            return;
        this._pendingHeaders.delete(preview);
        const header = data.header = new PreviewHeader(preview, this._closeSide);
        const ring = data.ring = new St.Widget({style_class: `${PREFIX}-window-ring`, reactive: false, opacity: 0});
        preview.add_child(ring);
        preview.add_child(header);
        header.opacity = Math.round(255 * this._feature._overview._chrome.value);
        ring.add_accessible_state(Atk.StateType.HORIZONTAL);
        const source = preview.window_container;
        const bind = (actor, coordinate, offset = 0) => {
            const constraint = new Clutter.BindConstraint({source, coordinate, offset});
            actor.add_constraint(constraint);
            data.constraints ??= [];
            data.constraints.push([constraint, offset / unit()]);
            return constraint;
        };
        bind(header, Clutter.BindCoordinate.X);
        bind(header, Clutter.BindCoordinate.Y, -HEADER_RISE * unit());
        header.height = HEADER_HEIGHT * unit();
        bind(header, Clutter.BindCoordinate.WIDTH);
        bind(ring, Clutter.BindCoordinate.X, -5 * unit());
        bind(ring, Clutter.BindCoordinate.Y, -(HEADER_RISE + 5) * unit());
        bind(ring, Clutter.BindCoordinate.WIDTH, 10 * unit());
        bind(ring, Clutter.BindCoordinate.HEIGHT, (HEADER_RISE + 10) * unit());
        data.titleBinding = preview._title.bind_property('text', header.title, 'text', GObject.BindingFlags.SYNC_CREATE);
        preview.label_actor = header.title;
        header.close.connectObject('clicked', () => preview._deleteAll(), this);
        const state = global.stage.key_focus === preview ? 'focus' : preview.hover ? 'hover' : '';
        data.ringState = state;
        ring.set_style_pseudo_class(state);
        header.close.reactive = false;
        if (this._feature._overview._chrome.value > 0)
            this._queueOpacity(preview);
    }

    deferHeaders() {
        this._cancelHeaders();
        this._deferHeaders = true;
        // The first-frame hold waits only for visible setup, never this payload.
        this._headerPaintId = global.stage.connect('after-paint', () => {
            global.stage.disconnect(this._headerPaintId);
            this._headerPaintId = 0;
            this._queueHeaders();
        });
    }

    _queueHeaders() {
        if (!this._enabled || this._headerIdle || !this._pendingHeaders.size)
            return;
        this._headerIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._headerIdle = 0;
            // At most two icon/label/button trees per idle dispatch.
            let count = 0;
            for (const preview of this._pendingHeaders) {
                this._ensureHeader(preview);
                if (++count === 2)
                    break;
            }
            this._queueHeaders();
            return GLib.SOURCE_REMOVE;
        });
    }

    _cancelHeaders() {
        if (this._headerPaintId)
            global.stage.disconnect(this._headerPaintId);
        if (this._headerIdle)
            GLib.source_remove(this._headerIdle);
        this._headerPaintId = this._headerIdle = 0;
        this._deferHeaders = false;
        this._pendingHeaders.clear();
    }

    finishHeaders() {
        if (!this._deferHeaders && !this._pendingHeaders.size)
            return;
        this._cancelHeaders();
        for (const preview of this._previews.keys())
            this._ensureHeader(preview);
    }

    _queuePreviewHoverWarmup() {
        if (this._hoverWarmupIdle || !this._previewHoverAtRest())
            return;
        this._hoverWarmupIdle = GLib.idle_add(GLib.PRIORITY_LOW, () => {
            this._hoverWarmupIdle = 0;
            if (this._previewHoverAtRest())
                this._warmPreviewHover();
            return GLib.SOURCE_REMOVE;
        });
    }

    _previewHoverAtRest() {
        const overview = this._feature._overview;
        return this._enabled && Main.overview.visibleTarget && !Main.overview.animationInProgress &&
            !Main.overview._inWindowDrag && overview._chrome.value === 1 &&
            this._adjustment.value === ControlsState.WINDOW_PICKER && !this._adjustment.gestureInProgress &&
            !overview._gesture && !overview._closing;
    }

    _cancelPreviewHoverWarmup() {
        if (this._hoverWarmupIdle)
            GLib.source_remove(this._hoverWarmupIdle);
        this._hoverWarmupIdle = 0;
    }

    _warmPreviewHover() {
        const focus = global.stage.key_focus;
        for (const preview of this._previews.keys()) {
            if (preview.hover || (focus && preview.contains(focus)))
                return;
        }
        for (const [preview, {layout, header, ring, hidden, ringState}] of this._previews) {
            const parent = preview.get_parent();
            if (preview.inDrag || parent !== layout._container || !preview.mapped || !preview.has_allocation() ||
                hidden || ringState || !header?.mapped || !header.reactive || header.opacity !== 255 ||
                !header.close.reactive || header.close.opacity !== 255)
                continue;
            // The preview container is a Clutter.Actor. St inherits from its
            // parent, the St Workspace, and interns nodes by that theme node.
            const parentNode = parent?.get_parent()?.get_theme_node();
            if (!parentNode || this._hoverWarmedParents.has(parentNode))
                continue;
            // Match the ring's own hover style as well as the styles inherited
            // from the preview, then restore both without changing St hover.
            preview.add_style_pseudo_class('hover');
            try {
                ring.add_style_pseudo_class('hover');
                this._ensurePreviewStyle(preview);
            } finally {
                preview.remove_style_pseudo_class('hover');
                ring.remove_style_pseudo_class('hover');
                this._ensurePreviewStyle(preview);
            }
            this._hoverWarmedParents.add(parentNode);
        }
    }

    _ensurePreviewStyle(preview) {
        const visit = actor => {
            if (!actor.mapped)
                return;
            if (actor instanceof St.Widget)
                actor.ensure_style();
            for (const child of actor.get_children())
                visit(child);
        };
        visit(preview);
    }

    _cachePreviewIcon(preview, data) {
        if (data.iconGeometry !== undefined)
            return;
        // This runs at setup or from the state notification, never in allocate.
        // Cache null too: an absent icon must not cause another query each frame.
        data.bounds = preview.boundingBox;
        data.iconGeometry = null;
        if (preview.metaWindow.showing_on_its_workspace())
            return;
        const [valid, rect] = preview.metaWindow.get_icon_geometry();
        if (valid && rect.width > 0 && rect.height > 0)
            data.iconGeometry = {x: rect.x, y: rect.y, width: rect.width, height: rect.height};
    }

    _cacheIconGeometry() {
        if (this._iconTransition)
            return;
        this._iconTransition = true;
        for (const [preview, data] of this._previews)
            this._cachePreviewIcon(preview, data);
    }

    _clearIconGeometry() {
        if (!this._iconTransition)
            return;
        this._iconTransition = false;
        for (const data of this._previews.values())
            data.iconGeometry = undefined;
    }

    _minimizedRect(data, bounds, slot) {
        const icon = data.iconGeometry;
        if (!icon || bounds.width <= 0 || bounds.height <= 0)
            return [slot[0] + slot[2] / 2, slot[1] + slot[3] / 2, 0, 0];
        const scale = Math.min(icon.width / bounds.width, icon.height / bounds.height);
        const width = bounds.width * scale, height = bounds.height * scale;
        return [icon.x + (icon.width - width) / 2, icon.y + (icon.height - height) / 2, width, height];
    }

    _cancelSync() {
        if (this._later)
            global.compositor.get_laters().remove(this._later);
        this._later = 0;
    }

    _queueSync(preview = null) {
        if (!this._enabled)
            return;
        if (preview)
            this._dirtyPreviews.add(preview);
        else
            this._syncAll = true;
        if (this._later)
            return;
        this._later = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._later = 0;
            this._sync();
            return GLib.SOURCE_REMOVE;
        });
    }

    _syncPreview(preview, data) {
        if (!data.ring)
            return;
        const state = global.stage.key_focus === preview ? 'focus' : preview.hover ? 'hover' : '';
        if (data.ringState !== state) {
            data.ringState = state;
            data.ring.set_style_pseudo_class(state);
        }
    }

    _sync() {
        if (!this._enabled)
            return;
        const all = this._syncAll;
        this._syncAll = false;
        if (all) {
            for (const layout of this._layouts) {
                if (this._inWindowPicker() !== (layout._layoutStrategy instanceof DeskLayoutStrategy)) {
                    // Rebuild membership on strategy changes, including frozen layouts.
                    layout._windowSlots = [];
                    this._invalidate(layout);
                }
                for (const preview of layout._windows.keys()) {
                    this._attachPreview(preview, layout);
                    const data = this._previews.get(preview);
                    if (!data)
                        continue;
                    if (!this._deferHeaders)
                        this._ensureHeader(preview);
                    this._syncPreview(preview, data);
                }
            }
            this._queueOpacity();
        } else {
            for (const preview of this._dirtyPreviews) {
                const data = this._previews.get(preview);
                if (!data)
                    continue;
                this._syncPreview(preview, data);
                this._queueOpacity(preview);
            }
        }
        this._dirtyPreviews.clear();
    }

    _queueOpacity(preview = null) {
        // A desktop monitor rebuild can sync empty overview layouts. With no
        // previews to update there is no work for the stage's before-paint.
        if (!this._previews.size)
            return;
        if (preview)
            this._opacityPreviews.add(preview);
        else
            this._opacityAll = true;
        if (this._opacityDirty)
            return;
        this._opacityDirty = true;
        global.stage.queue_redraw();
    }

    _syncOpacity(previews = this._previews) {
        // All workspace adjustments have caught up by before-paint. Only paint
        // and input properties change here; styles/packing stay in _sync().
        const progress = Math.max(0, 1 - Math.abs(this._adjustment.value - 1));
        const chrome = this._feature._overview._chrome.value;
        const headerOpacity = Math.round(255 * chrome);
        const focus = chrome === 1 ? global.stage.key_focus : null;
        // Full passes cover overview, theme and drag changes. A partial pass
        // only needs to check when a header becomes interactive.
        let checkHoverWarmup = previews === this._previews;
        for (const [preview, data] of previews) {
            const available = !(data.hidden && progress > 0);
            const reactive = data.reactive && available;
            setChanged(preview, 'reactive', reactive);
            if (data.header) {
                // GNOME 51's ClickGesture and DndStartGesture on the preview also
                // receive descendant events. Pick the raised header so crossings
                // include the preview; its close button keeps its own gesture.
                const dragging = preview.inDrag;
                const interactive = chrome === 1 && !data.hidden && !dragging && reactive;
                checkHoverWarmup ||= interactive && !data.header.reactive;
                setReactiveQuiet(data.header, interactive);
                setChanged(data.header, 'opacity', dragging ? 0 : headerOpacity);
                if (chrome > 0) {
                    const canClose = preview._windowCanClose();
                    setChanged(data.header.close, 'reactive', interactive && canClose);
                    setChanged(data.header.close, 'opacity', canClose ? 255 : 0);
                    setChanged(data.ring, 'opacity', chrome === 1 && !dragging && (focus === preview || preview.hover) ? 255 : 0);
                } else {
                    setChanged(data.header.close, 'reactive', false);
                    setChanged(data.ring, 'opacity', 0);
                }
            }
            setChanged(preview, 'can_focus', data.canFocus && available);
            if (this._layouts.has(data.layout))
                data.layout._syncOpacity(preview, preview.metaWindow);
        }
        if (checkHoverWarmup && chrome === 1)
            this._queuePreviewHoverWarmup();
    }

    disable() {
        this._enabled = false;
        this._wmPreferences.disconnectObject(this);
        this._wmPreferences = null;
        this._feature._overview._stopClips();
        this._cancelSync();
        this._cancelHeaders();
        this._cancelPreviewHoverWarmup();
        this._hoverWarmedParents.clear();
        global.stage.disconnectObject(this);
        Main.overview.disconnectObject(this);
        this._adjustment.disconnectObject(this);
        this._theme.disconnectObject(this);
        this._feature._overview._chrome.disconnectObject(this);
        // Our overlays suppress stock _restack while enabled. A removed window
        // can leave _stackAbove pointing at a disposed preview until the next
        // compositor restack. Rebuild those links from live siblings before
        // restoring hideOverlay(), which immediately follows the whole chain.
        for (const preview of this._previews.keys())
            preview._stackAbove = null;
        for (const layout of this._layouts) {
            let below = null;
            for (const preview of layout._container.get_children()) {
                if (!this._previews.has(preview))
                    continue;
                preview._stackAbove = below;
                below = preview;
            }
        }
        this._injections.clear();
        for (const {target, name, descriptor} of this._patches) {
            if (name.startsWith('vfunc_'))
                continue;
            if (descriptor)
                Object.defineProperty(target, name, descriptor);
            else
                delete target[name];
        }
        for (const [preview, data] of this._previews) {
            preview.disconnectObject(this);
            data.releaseCornerHosts();
            data.header?.close.disconnectObject(this);
            data.titleBinding?.unbind();
            preview.label_actor = data.label;
            preview.reactive = data.reactive;
            preview.can_focus = data.canFocus;
            for (const {actor, visible, opacity} of data.stock) {
                actor.visible = visible;
                actor.opacity = opacity;
            }
            // Re-evaluate stock hover/focus at the current time, including previews
            // constructed while desks were enabled. No custom chrome survives.
            preview._overlayShown = true;
            preview.hideOverlay(false);
            if (preview.overlayEnabled && (preview.hover || global.stage.key_focus === preview))
                preview.showOverlay(false);
            preview.track_hover = data.trackHover;
            if (!data.trackHover)
                preview.hover = data.hover;
            preview.opacity = preview.metaWindow.showing_on_its_workspace() ? 255 :
                (this._layouts.has(data.layout) ? data.layout._stateAdjustment.value * 255 : 0);
            this._feature._overview._untrackClip(data.clip);
            preview.window_container.remove_effect_by_name(`${PREFIX}-window-clip`);
            if (data.header) {
                // Destroying them in place lays out a visible overview, which measures the half-destroyed header.
                const release = holdStable(preview);
                for (const actor of [data.header, data.ring]) {
                    preview.remove_child(actor);
                    actor.destroy();
                }
                release();
            }
        }
        this._previews.clear();
        this._dirtyPreviews.clear();
        this._opacityPreviews.clear();
        this._syncAll = this._opacityAll = this._opacityDirty = false;
        for (const layout of this._layouts) {
            layout._container.get_parent().disconnectObject(this);
            layout._layoutStrategy = null;
            layout._layout = null;
            layout._windowSlots = [];
            this._invalidate(layout);
        }
        this._layouts.clear();
        this._lookups.clear();
    }
}
