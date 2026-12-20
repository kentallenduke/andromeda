import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from '../lib/st.js';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {QuickMenuToggle, QuickToggle} from 'resource:///org/gnome/shell/ui/quickSettings.js';
import {adjustAnimationTime} from 'resource:///org/gnome/shell/misc/animationUtils.js';

import {isUserSession} from '../lib/sessionMode.js';
import {cubicBezier, setTimelineBezier} from '../lib/easing.js';
import {holdStable, isDisposed} from '../lib/a11y.js';
import {deferIconScales} from '../lib/deskIcon.js';
import {tileLabelsBox} from '../lib/labelMarquee.js';
import {TILE_IDS, TILE_NAMES, readTileLayout, discoverTiles, placeTile, dropAnchor, resetTiles} from '../lib/qsTiles.js';
import {motionTime} from '../lib/motion.js';
import {notifyTileVisibility} from '../lib/qsTileWatch.js';
import {warmStyleSlice} from '../lib/styleWarmup.js';
import {largeTextEnabled, wholeLineHeight} from '../lib/textLayout.js';

const CATALOGUE_ICONS = {
    'dark-mode': 'andromeda-contrast-symbolic',
    dnd: 'bell-off-symbolic',
    'high-contrast': 'andromeda-eye-contrast-symbolic',
    wifi: 'andromeda-wifi-full-symbolic', wired: 'andromeda-wired-on-symbolic',
    mobile: 'andromeda-mobile-broadband-on-symbolic', vpn: 'andromeda-vpn-on-symbolic',
    bluetooth: 'andromeda-bluetooth-on-symbolic', 'nm-bluetooth': 'andromeda-bluetooth-on-symbolic',
    airplane: 'andromeda-airplane-on-symbolic', 'power-mode': 'andromeda-power-balanced-symbolic',
    focus: 'andromeda-focus-symbolic', 'quick-share': 'andromeda-quick-share-symbolic',
    'keep-display-on': 'andromeda-keep-awake-off-symbolic',
    'night-light': 'andromeda-night-light-off-symbolic', rotation: 'andromeda-rotation-symbolic',
    camera: 'andromeda-camera-symbolic', microphone: 'andromeda-microphone-symbolic',
    location: 'andromeda-location-symbolic',
    zoom: 'andromeda-zoom-symbolic', 'large-text': 'andromeda-large-text-symbolic',
    'screen-reader': 'andromeda-screen-reader-symbolic',
    'screen-keyboard': 'andromeda-keyboard-symbolic', 'sticky-keys': 'andromeda-keyboard-symbolic',
};
const TILE_ICONS = {
    ...CATALOGUE_ICONS,
    'keyboard-brightness': 'keyboard-brightness-symbolic', 'background-apps': 'view-app-grid-symbolic',
    screenshot: 'camera-photo-symbolic',
    'quick-note': 'andromeda-quick-note-symbolic',
};
const EXTRA_TILES = [
    ['high-contrast', 'High contrast', CATALOGUE_ICONS['high-contrast'], 'org.gnome.desktop.a11y.interface', 'high-contrast'],
    ['zoom', 'Zoom', 'zoom-in-symbolic', 'org.gnome.desktop.a11y.applications', 'screen-magnifier-enabled'],
    ['large-text', 'Large text', 'preferences-desktop-font-symbolic', 'org.gnome.desktop.interface', 'text-scaling-factor'],
    ['screen-reader', 'Screen reader', 'preferences-desktop-accessibility-symbolic', 'org.gnome.desktop.a11y.applications', 'screen-reader-enabled'],
    ['screen-keyboard', 'Screen keyboard', 'input-keyboard-symbolic', 'org.gnome.desktop.a11y.applications', 'screen-keyboard-enabled'],
    ['sticky-keys', 'Sticky keys', 'input-keyboard-symbolic', 'org.gnome.desktop.a11y.keyboard', 'stickykeys-enable'],
    ['camera', 'Camera access', 'camera-web-symbolic', 'org.gnome.desktop.privacy', 'disable-camera', true],
    ['microphone', 'Microphone access', 'audio-input-microphone-symbolic', 'org.gnome.desktop.privacy', 'disable-microphone', true],
    ['location', 'Location', 'find-location-symbolic', 'org.gnome.system.location', 'enabled'],
];
const STOCK_TILE_IDS = new Set(Object.values(TILE_IDS));
const SECTIONS = [
    ['Connectivity', 'network-wireless-symbolic', ['wifi', 'wired', 'bluetooth', 'nm-bluetooth', 'quick-share', 'vpn', 'mobile', 'airplane']],
    ['Utilities', 'emblem-system-symbolic', ['power-mode', 'dnd', 'focus', 'screenshot', 'keyboard-brightness', 'background-apps', 'quick-note']],
    ['Display', 'video-display-symbolic', ['dark-mode', 'night-light', 'keep-display-on', 'rotation']],
    ['Privacy', 'changes-prevent-symbolic', ['camera', 'microphone', 'location']],
    ['Accessibility', 'preferences-desktop-accessibility-symbolic', ['high-contrast', 'zoom', 'large-text', 'screen-reader', 'screen-keyboard', 'sticky-keys']],
    ['From extensions', 'application-x-addon-symbolic', []],
];
const UNAVAILABLE_TILE_ICONS = {
    wifi: 'andromeda-wifi-off-symbolic', wired: 'andromeda-wired-off-symbolic',
    bluetooth: 'andromeda-bluetooth-off-symbolic', 'nm-bluetooth': 'andromeda-bluetooth-off-symbolic',
    vpn: 'andromeda-vpn-off-symbolic', mobile: 'andromeda-mobile-broadband-off-symbolic',
};

// StViewport gives its layout max(minimum, available), not the natural height.
// Keep the scrolled sections (and the Reset wrapper) from shrinking their rows.
const EditBox = GObject.registerClass(
class EditBox extends St.BoxLayout {
    vfunc_get_preferred_height(width) {
        const [, height] = super.vfunc_get_preferred_height(width);
        return [height, height];
    }
});

const EditContent = GObject.registerClass(
class EditContent extends St.BoxLayout {
    vfunc_pick(context) {
        const [top, scroll] = this.get_children();
        // Mutter can cache the full pick box of a partly clipped tile. Pick the
        // top bar last so its buttons cut into that cached region, while keeping
        // the top bar first in layout and keyboard focus order.
        scroll?.pick(context);
        top?.pick(context);
    }
});

const CatalogLabel = GObject.registerClass(
class CatalogLabel extends St.Label {
    vfunc_get_preferred_height(width) {
        const node = this.get_theme_node();
        const height = largeTextEnabled()
            ? wholeLineHeight(this, node.adjust_for_width(width), Infinity, 2, Pango.WrapMode.WORD_CHAR)
            : 0;
        // The CSS minimum is the original caption height at text scale 1.
        return node.adjust_preferred_height(height, height);
    }

    vfunc_allocate(box) {
        if (!largeTextEnabled()) {
            super.vfunc_allocate(box);
            return;
        }
        this.set_allocation(box);
        const content = this.get_theme_node().get_content_box(box);
        const height = wholeLineHeight(this, content.get_width(), content.get_height(), 2, Pango.WrapMode.WORD_CHAR);
        content.y2 = content.y1 + height;
        this.clutter_text.allocate(content);
    }
});

// The reset confirmation's scrim (the overlay's first child) dims the whole Quick
// Settings panel, padding and rounded corners included, not just the edit page inside
// it. Ancestors are allocated before their children, so their boxes are current here.
const ResetOverlayLayout = GObject.registerClass(
class ResetOverlayLayout extends Clutter.BinLayout {
    vfunc_allocate(container, box) {
        super.vfunc_allocate(container, box);
        const scrim = container.get_first_child();
        const panel = this.panel;
        if (!scrim || !panel?.contains(container))
            return;
        let [x, y] = [0, 0];
        for (let actor = container; actor !== panel; actor = actor.get_parent()) {
            x += actor.allocation.x1;
            y += actor.allocation.y1;
        }
        scrim.allocate(new Clutter.ActorBox({x1: -x, y1: -y,
            x2: panel.allocation.get_width() - x, y2: panel.allocation.get_height() - y}));
    }
});

// The edit page's scrollbar sits at the panel's edge: the view also covers the
// panel's end padding (`gutter`), and the body pads that side by as much, so its
// content keeps the panel's content width. One allocation per child, at one width:
// a second pass at another width would start the grids' placement easing.
const EditScroll = GObject.registerClass(
class EditScroll extends St.ScrollView {
    vfunc_get_preferred_width(forHeight) {
        const gutter = this.gutter ?? 0;
        return super.vfunc_get_preferred_width(forHeight).map(width => Math.max(0, width - gutter));
    }

    vfunc_allocate(box) {
        const gutter = this.gutter ?? 0;
        const wide = box.copy();
        if (this.get_text_direction() === Clutter.TextDirection.RTL)
            wide.x1 -= gutter;
        else
            wide.x2 += gutter;
        super.vfunc_allocate(wide);
    }
});

// Allocation only records placement. The owner applies the visual offset in a later,
// so neither resizing nor the placement animation can relayout inside allocation.
const EditGridLayout = GObject.registerClass(
class EditGridLayout extends Clutter.LayoutManager {
    _rows(container) {
        const rows = [];
        let used = 4;
        for (const child of container.get_children().filter(c => c.visible)) {
            const span = child._qsEditSpan ?? 1;
            if (used + span > 4) {
                rows.push([]);
                used = 0;
            }
            rows.at(-1).push(child);
            used += span;
        }
        return rows;
    }

    vfunc_get_preferred_width() {
        return [0, this.naturalWidth * St.ThemeContext.get_for_stage(global.stage).scale_factor];
    }

    vfunc_get_preferred_height(container, width) {
        const gap = 8 * St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const column = width < 0 ? -1 : Math.max(0, (width - 3 * gap) / 4);
        const heights = this._rows(container).map(row => Math.max(...row.map(child => {
            const span = child._qsEditSpan ?? 1;
            return child.get_preferred_height(column < 0 ? -1 : column * span + gap * (span - 1))[1];
        })));
        const height = Math.max(this.heldHeight ?? 0,
            heights.reduce((sum, h) => sum + h, 0) + Math.max(0, heights.length - 1) * gap);
        return [height, height];
    }

    // Where each child goes in box: the one packing both allocation and a release use.
    _place(container, {x1, x2, y1, gap, rtl}) {
        const column = Math.max(0, (x2 - x1 - 3 * gap) / 4);
        const places = [];
        let y = y1;
        for (const [rowIndex, row] of this._rows(container).entries()) {
            const height = Math.max(...row.map(child => {
                const span = child._qsEditSpan ?? 1;
                return child.get_preferred_height(column * span + gap * (span - 1))[1];
            }));
            let col = 0;
            for (const child of row) {
                const span = child._qsEditSpan ?? 1;
                const width = column * span + gap * (span - 1);
                let x = x1 + col * (column + gap);
                if (rtl)
                    x = x2 - (x - x1) - width;
                places.push({child, rect: [x, y, width, height], cell: [rowIndex, col, span]});
                col += span;
            }
            y += height + gap;
        }
        return {places, grid: {x1, x2, y1, gap, rtl, column}};
    }

    // The current children packed in the grid the user sees. A release reads
    // these, so a release before a queued refresh is allocated ends exactly like one after it.
    pendingSlots(container, painted) {
        const {places, grid} = this._place(container, painted);
        return {slots: places.map(({rect, cell}) => ({rect, cell})), grid};
    }

    vfunc_allocate(container, box) {
        this.allocatedHeight = box.get_height();
        // Only the number grows here; the height it describes is the one being allocated, so no relayout is needed.
        if (this.heldHeight)
            this.heldHeight = Math.max(this.heldHeight, this.allocatedHeight);
        // The slots as painted. They outlive their actors: motion is matched against the frame the user saw.
        const slots = [];
        const {places, grid} = this._place(container, {x1: box.x1, x2: box.x2, y1: box.y1,
            gap: 8 * St.ThemeContext.get_for_stage(global.stage).scale_factor,
            rtl: container.text_direction === Clutter.TextDirection.RTL});
        for (const {child, rect, cell} of places) {
            const [x, y, width, height] = rect;
            const target = [x, y];
            if (child._qsEditPosition && target.some((v, i) => v !== child._qsEditPosition[i]))
                this.placed?.(child, child._qsEditPosition, target);
            child._qsEditPosition = target;
            child._qsEditBounds = [y, y + height];
            child._qsEditRect = rect;
            child._qsEditCell = cell;
            slots.push({rect, cell});
            const allocation = new Clutter.ActorBox();
            allocation.set_origin(x, y);
            allocation.set_size(width, height);
            child.allocate(allocation);
        }
        this.slots = slots;
        this.grid = grid;
        this.allocated?.();
    }
});

export class QSEdit {
    constructor(owner, settings, onLayoutSettled = null) {
        this._owner = owner;
        this._settings = settings;
        this._onLayoutSettled = onLayoutSettled;
        this._pageWanted = false;
    }

    enable() {
        this._enabled = true;
        this._dead = false;
        this._applyDeferredDuringClose = false;
        this._pageStylePath = null;
        this._deadActors = new WeakSet();
        this._grid = this._owner._grid;
        this._menu = this._owner._menu;
        this._records = new Map();
        this._seen = new Set(this._settings.get_strv('qs-tiles-seen'));
        this._seenDirty = false;
        this._stockOrder = this._grid.get_children().filter(child => child !== this._owner._buildRow);
        this._stockColumns = this._grid.layout_manager.nColumns;
        this._laters = new Set();
        this._sources = new Set();
        this._startupComplete = !Main.layoutManager._startingUp;
        if (!this._startupComplete) {
            Main.layoutManager.connectObject('startup-complete', () => {
                this._startupComplete = true;
                for (const record of this._records.values())
                    this._rememberSeen(record);
            }, this);
        }
        this._owned = new Map();
        this._extraSettings = new Map();
        this._history = [];
        this._escapeKeys = new Map();
        this._editFocusTag = {};
        this._previews = new Map();
        this._tileIcons = new Map();
        this._catalogueEntries = new Map();
        this._catalogueSignature = null;
        this._animations = new Map();
        const layout = this._grid.layout_manager;
        this._layoutManager = layout;
        const maxWidth = layout._getMaxChildWidth;
        this._maxWidthDescriptor = Object.getOwnPropertyDescriptor(layout, '_getMaxChildWidth');
        const enabled = () => this._enabled;
        // Stock divides a spanned child's width by its span without subtracting
        // the gaps inside it. That would grow two 168px tiles to a 360px grid.
        // stock: ui/quickSettings.js QuickSettingsLayout
        layout._getMaxChildWidth = function (container) {
            if (!enabled())
                return maxWidth.call(this, container);
            let minWidth = 0, natWidth = 0;
            for (const child of container.get_children()) {
                if (child === this._overlay)
                    continue;
                const span = this._getColSpan(container, child);
                const gap = (span - 1) * this.column_spacing;
                const [min, nat] = child.get_preferred_width(-1);
                minWidth = Math.max(minWidth, (min - gap) / span);
                natWidth = Math.max(natWidth, (nat - gap) / span);
            }
            return [minWidth, natWidth];
        };
        this._loadLayout(this._settings.get_string('qs-tiles'));
        const complete = this._menu._completeAddItem;
        this._completeDescriptor = Object.getOwnPropertyDescriptor(this._menu, '_completeAddItem');
        const editor = this;
        // stock: ui/quickSettings.js QuickSettingsMenu
        this._menu._completeAddItem = function (item, span) {
            const result = complete.call(this, item, span);
            if (editor._enabled) {
                const record = editor._records.get(item);
                if (record)
                    record.span = span;
                editor._queueApply();
            }
            return result;
        };
        this._grid.connectObject('child-added', (_grid, child) => {
            this._track(child);
            this._queueApply();
        }, 'child-removed', (_grid, child) => {
            const record = this._records.get(child);
            record?.meta?.disconnectObject(this);
            if (record) {
                record.meta = null;
                this._cancelSource(record.pressTimer);
                record.longPressed = false;
            }
            this._queueApply();
        }, 'destroy', actor => this._onGridDestroyed(actor), this);
        this._menu.actor.connectObject('destroy', actor => this._onGridDestroyed(actor),
            'parent-set', () => this._queueApply(false), this);
        this._menu.box.connectObject('destroy', actor => this._onGridDestroyed(actor),
            'notify::text-direction', () => {
                this._invalidatePage();
                this._endForNewLayout();
            }, this);
        if (this._menu.actor.get_stage())
            this._installSlot();
        for (const child of this._stockOrder)
            this._track(child);
        this._settings.connectObject('changed::qs-tiles', () => {
            const raw = this._settings.get_string('qs-tiles');
            if (raw === this._raw)
                return;
            this._cancelDrag();
            this._cancelWrite();
            this._loadLayout(raw);
            this._history = [];
            this._queueApply();
        }, 'changed::qs-tiles-seen', () => {
            for (const id of this._settings.get_strv('qs-tiles-seen'))
                this._seen.add(id);
            this._queueApply();
        }, this);
        this._menu.connectObject('open-state-changed', (_menu, open) => {
            if (open) {
                if (this._applyDeferredDuringClose && this._slot)
                    this._queueApply(false);
                if (this.editing) {
                    this._addEscapeFilter();
                    this._reopenFocusLater ||= this._later(() => {
                        this._reopenFocusLater = 0;
                        this._syncPageGeometry();
                        this._restoreEditFocus();
                    });
                }
            } else {
                this._removeEscapeFilter();
                this.abandonDrag();
                for (const record of this._records.values()) {
                    this._cancelSource(record.pressTimer);
                    record.longPressed = false;
                }
            }
        }, 'menu-closed', () => this._later(() => {
            if (this._menu.isOpen)
                return;
            this.leave(false);
            if (this._pageMonitorIndex !== Main.layoutManager.primaryIndex)
                this._invalidatePageGeometry();
            this._queueApply(false);
        }), this);
        this._queueApply();
    }

    _installSlot() {
        const {box} = this._menu;
        const grid = this._grid;
        const visible = grid.visible;
        this._gridBoxIndex = box.get_children().indexOf(grid);
        const slot = this._slot = new St.Widget({layout_manager: new Clutter.BinLayout(), x_expand: true});
        slot.add_accessible_state(Atk.StateType.HORIZONTAL);
        // Keep St's first/last child pseudos off both views, even with one hidden.
        slot.add_child(new Clutter.Actor({width: 0, height: 0}));
        box.remove_child(grid);
        slot.add_child(grid);
        grid.visible = visible;
        slot.add_child(new Clutter.Actor({width: 0, height: 0}));
        box.insert_child_at_index(slot, this._gridBoxIndex);
        const forwardPosition = axis => {
            if (this._enabled && !this._dead && !this._owner._gridDestroying && this._menu.actor.get_stage())
                grid.notify(axis);
        };
        slot.connectObject('notify::x', () => forwardPosition('x'),
            'notify::y', () => forwardPosition('y'), 'notify::text-direction', () => {
                this._invalidatePage();
                this._endForNewLayout();
            },
            'destroy', actor => {
                this._slot = null;
                this._onGridDestroyed(actor);
            }, this);
    }

    _uninstallSlot() {
        const slot = this._slot;
        if (!slot)
            return;
        this._slot = null;
        const {box} = this._menu;
        if (this._deadActors.has(box) || this._deadActors.has(this._menu.actor) ||
            (this._dead ? !this._deadActors.has(this._grid) : this._owner._gridDestroying))
            return; // The stock parent is already destroying its children.
        slot.disconnectObject(this);
        if (!this._dead) {
            const grid = this._grid;
            const visible = grid.visible;
            slot.remove_child(grid);
            box.insert_child_at_index(grid, this._gridBoxIndex);
            grid.visible = visible;
        }
        slot.destroy();
    }

    get customized() {
        return this._customized || this.editing;
    }

    get transitioning() {
        return this._crossfading;
    }

    get _needsPrebuild() {
        return this._pageWanted && this._enabled && !this._dead && !this.editing && !this._gridState &&
            (this._pageNeedsUpdate() || this._pageStylePath !== null);
    }

    get _canPrebuild() {
        return !!this._slot && !this._applyLater;
    }

    get _prebuilt() {
        return this._enabled && !this._dead && this._menu.actor.get_stage() &&
            !this._pageNeedsUpdate() && this._pageStylePath === null && !this._owner._styleWarmStack;
    }

    _pageNeedsUpdate() {
        return !this._pageMounted || !!(this._pageInvalid || this._pageBuild ||
            this._pageDirty || this._pageGeometryDirty);
    }

    _invalidatePage() {
        if (this._dead || !this._page)
            return;
        this._pageInvalid = true;
        this._owner._scheduleStyleWarmup?.();
    }

    _invalidatePageGeometry() {
        if (this._dead || !this._page)
            return;
        this._pageGeometryDirty = true;
        this._owner._scheduleStyleWarmup?.();
    }

    _markPageDirty() {
        this._pageDirty = true;
        this._owner._scheduleStyleWarmup?.();
    }

    isNativelyVisible(actor) {
        return this._records.get(actor)?.visible ?? actor.visible;
    }

    _later(callback, when = Meta.LaterType.BEFORE_REDRAW) {
        if (!this._enabled || this._dead)
            return 0;
        const id = global.compositor.get_laters().add(when, () => {
            this._laters.delete(id);
            if (this._enabled && !this._dead)
                callback();
            return GLib.SOURCE_REMOVE;
        });
        this._laters.add(id);
        return id;
    }

    _timeout(delay, callback) {
        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
            this._sources.delete(id);
            if (this._enabled && !this._dead)
                callback();
            return GLib.SOURCE_REMOVE;
        });
        this._sources.add(id);
        return id;
    }

    _cancelSource(id) {
        if (this._sources.delete(id))
            GLib.source_remove(id);
    }

    _queueApply(pageChanged = true) {
        if (!this._enabled || this._dead)
            return;
        if (pageChanged)
            this._markPageDirty();
        if (this._applying || this._applyLater)
            return;
        // RESIZE runs before redraw and has an idle fallback when there is no frame.
        this._applyLater = this._later(() => {
            this._applyLater = 0;
            this._apply();
            this._owner._scheduleStyleWarmup?.();
        }, Meta.LaterType.RESIZE);
    }

    // Runs a queued apply now. False when none was queued.
    _flushApply() {
        if (!this._laters.delete(this._applyLater))
            return false;
        global.compositor.get_laters().remove(this._applyLater);
        this._applyLater = 0;
        this._apply();
        this._owner._scheduleStyleWarmup?.();
        return true;
    }

    // The one gate for input that edits the layout: buttons, keys, the resize handle and a drag's release. The queued
    // refresh runs first, so the edit works on the tiles that are there. Then the tile the input names must still be
    // on the page as the actor the input came from: its preview (the default, for the selected tile) or its add-list
    // button. Undo and Reset name no tile and pass no arguments. False means the input is spent.
    _editInput(...target) {
        // The editor has ended: it is fading out, or a new layout closes it before the next frame.
        if (!this._editPaint)
            return false;
        const [id, actor = this._previews.get(id)] = target;
        const catalogue = !!actor && this._catalogueEntries.get(id)?.button === actor;
        this._flushApply();
        if (!target.length)
            return true;
        // A refresh rebuilds every add-list button (editing renders the whole page at once), so an add-list click
        // needs only its entry to still be offered.
        if (catalogue)
            return this._catalogueEntries.has(id);
        return !!actor && this._previews.get(id) === actor;
    }

    _track(actor) {
        if (actor === this._owner._buildRow)
            return;
        if (this._records.has(actor)) {
            this._watchSpan(this._records.get(actor));
            return;
        }
        let id = [...this._owned].find(([, tile]) => tile === actor)?.[0] ??
            (actor === this._owner._screenshot ? 'screenshot' : TILE_IDS[actor.constructor.name]);
        // Keep restoring the hidden page source, without offering it as an extension tile.
        const tile = actor.constructor.name !== 'BackgroundAppsToggle' &&
            (actor instanceof QuickToggle || actor instanceof QuickMenuToggle);
        if (!id && tile) {
            const base = `ext:${actor.constructor.name}`;
            id = base;
            let index = 2;
            while ([...this._records.values()].some(record => record.id === id))
                id = `${base}:${index++}`;
        }
        const record = {actor, id, visible: actor.visible, writing: false,
            properties: [], methods: [], observed: new Set(), bindingSources: new Set(),
            span: this._grid.layout_manager.get_child_meta(this._grid, actor).columnSpan};
        this._records.set(actor, record);
        const visibility = this._observe(record, actor, 'visible', value => {
            const changed = record.visible !== value;
            record.visible = value;
            this._rememberSeen(record);
            if (changed)
                notifyTileVisibility(actor);
        });
        this._rememberSeen(record);
        if (id) {
            // show()/hide() bypass the JS property setter, including no-op calls.
            for (const [method, value] of [['show', true], ['hide', false]]) {
                const original = actor[method];
                record.methods.push({actor, method, descriptor: Object.getOwnPropertyDescriptor(actor, method)});
                const editor = this;
                // stock: gi://Clutter Actor
                actor[method] = function (...args) {
                    if (editor._enabled && editor._records.get(actor) === record && !record.writing)
                        visibility.update(value);
                    return original.apply(this, args);
                };
            }
            record.title = this._observe(record, actor, 'title');
            record.iconName = this._observe(record, actor, 'icon_name', () => {}, ['iconName']);
            record.gicon = this._observe(record, actor, 'gicon');
            record.subtitle = this._observe(record, actor, 'subtitle');
            const controls = target => {
                if (target === actor || target instanceof St.Button || target.reactive || target.can_focus) {
                    this._observe(record, target, 'reactive', value => {
                        // QuickMenuToggle binds its reactivity to the arrow. An
                        // equal stock write must also update that native target.
                        if (target === actor) {
                            const arrow = record.properties.find(p => p.actor === actor._menuButton && p.property === 'reactive');
                            if (arrow)
                                arrow.value = value;
                        }
                    });
                    this._observe(record, target, 'can_focus');
                }
                target.get_children().forEach(controls);
            };
            controls(actor);
            // C bindings can write the forced value without notifying. Watch the
            // stock availability sources too, including adapter/sensor return.
            if (id === 'bluetooth')
                this._watchBinding(record, actor._client, 'available', visibility);
            else if (id === 'airplane') {
                this._watchBinding(record, actor._manager, 'show-airplane-mode', visibility);
                this._watchAirplaneIndicator(record);
            } else if (id === 'rotation')
                this._watchBinding(record, actor._systemActions, 'can-lock-orientation', visibility);
            else if (id === 'night-light')
                this._watchBinding(record, global.backend?.get_monitor_manager(), 'night-light-supported', visibility);
        }
        this._watchSpan(record);
        if (!this._stockOrder.includes(actor)) {
            const children = this._grid.get_children();
            const next = children.slice(children.indexOf(actor) + 1).find(c => this._stockOrder.includes(c));
            this._stockOrder.splice(next ? this._stockOrder.indexOf(next) : this._stockOrder.length, 0, actor);
        }
        actor.connectObject('destroy', () => {
            this._deadActors.add(actor);
            this._unobserve(record);
            this._cancelSource(record.pressTimer);
            record.meta?.disconnectObject(this);
            // The title box dies with the tile; never release a hold on a
            // disposed descendant from the tile's destroy traversal.
            record.small = null;
            this._records.delete(actor);
            this._stockOrder = this._stockOrder.filter(c => c !== actor);
            this._queueApply();
        }, this);
        if (tile) {
            actor.connectObject('notify::title', () => this._queueApply(),
                'notify::gicon', () => this._queueApply(), 'notify::icon-name', () => this._queueApply(),
                'notify::checked', () => this._queueApply(), 'notify::opacity', () => this._queueApply(),
                'captured-event', (_actor, event) => this._smallEvent(record, event), this);
            if (actor instanceof QuickMenuToggle)
                actor.connectObject('notify::menu-enabled', () => this._queueApply(), this);
        }
    }

    _tileInfo({actor, id}) {
        const extra = EXTRA_TILES.find(([tileId]) => tileId === id);
        const title = actor.title || TILE_NAMES[id] ||
            extra?.[1] || actor.constructor.name;
        const iconName = actor.iconName || actor.icon_name;
        let gicon = actor.gicon ?? (iconName ? this._tileIcon(iconName) : null);
        if (!gicon)
            gicon = this._tileIcon(TILE_ICONS[id] ?? extra?.[2] ?? 'application-x-addon-symbolic');
        return {title, gicon};
    }

    _tileIcon(name) {
        if (!this._tileIcons.has(name)) {
            const icon = name.startsWith('andromeda-') || name === 'bell-off-symbolic'
                ? new Gio.FileIcon({file: Gio.File.new_for_path(`${this._owner._extension.path}/icons/${name}.svg`)})
                : new Gio.ThemedIcon({name});
            this._tileIcons.set(name, icon);
        }
        return this._tileIcons.get(name);
    }

    _watchSpan(record) {
        const meta = this._grid.layout_manager.get_child_meta(this._grid, record.actor);
        if (record.meta === meta)
            return;
        record.meta?.disconnectObject(this);
        record.meta = meta;
        meta.connectObject('notify::column-span', () => {
            if (!record.spanWriting) {
                record.span = meta.columnSpan;
                this._queueApply();
            }
        }, this);
    }

    _setVisible(record, visible) {
        if (record.actor.visible === visible)
            return;
        record.writing = true;
        record.actor.visible = visible;
        record.writing = false;
    }

    _rememberSeen(record) {
        if (!this._startupComplete || !record.visible || !STOCK_TILE_IDS.has(record.id) ||
            record.id === 'background-apps' || this._seen.has(record.id)) {
            this._cancelSource(record.seenTimer);
            record.seenTimer = 0;
            return;
        }
        if (record.seenTimer)
            return;
        record.seenTimer = this._timeout(5000, () => {
            record.seenTimer = 0;
            if (!record.visible || this._records.get(record.actor) !== record || this._seen.has(record.id))
                return;
            this._seen.add(record.id);
            this._seenDirty = true;
            this._queueApply();
        });
    }

    _flushSeen() {
        if (!this._seenDirty)
            return;
        this._seenDirty = false;
        this._settings.set_strv('qs-tiles-seen', [...this._seen]);
    }

    _observe(record, actor, property, changed = () => {}, aliases = []) {
        const state = {actor, property, value: actor[property], patches: []};
        state.update = value => {
            // Stock syncs (e.g. Bluetooth's _sync) reassign unchanged values; those still need the override
            // restored, but mustn't mark the edit page dirty and re-run its prebuild and style warm-up.
            const pageChanged = value !== state.value;
            state.value = value;
            changed(value);
            this._queueApply(pageChanged);
        };
        record.properties.push(state);
        if (!record.observed.has(actor)) {
            record.observed.add(actor);
            actor.connectObject('destroy', () => this._deadActors.add(actor), record);
        }
        actor.connectObject(`notify::${property.replaceAll('_', '-')}`, () => {
            if (!record.writing)
                state.update(actor[property]);
        }, record);
        // A setter also catches stock assignments equal to the displayed override:
        // those emit no notify, but can still change the native value we must restore.
        for (const key of [property, ...aliases]) {
            const own = Object.getOwnPropertyDescriptor(actor, key);
            let descriptor = own;
            for (let proto = Object.getPrototypeOf(actor); !descriptor && proto; proto = Object.getPrototypeOf(proto))
                descriptor = Object.getOwnPropertyDescriptor(proto, key);
            if (!descriptor?.get || !descriptor?.set)
                continue;
            const editor = this;
            Object.defineProperty(actor, key, {configurable: true, enumerable: descriptor.enumerable,
                get: descriptor.get,
                set(value) {
                    if (editor._enabled && editor._records.get(record.actor) === record && !record.writing &&
                        (value !== state.value || descriptor.get.call(this) !== value))
                        state.update(value);
                    descriptor.set.call(this, value);
                }});
            state.patches.push({key, own});
        }
        return state;
    }

    _watchBinding(record, source, property, state) {
        if (!source?.connectObject || record.bindingSources.has(source))
            return;
        record.bindingSources.add(source);
        source.connectObject(`notify::${property}`, () => state.update(source[property.replaceAll('-', '_')]), record);
    }

    _watchAirplaneIndicator(record) {
        const indicator = Main.panel.statusArea.quickSettings._rfkill;
        const {actor} = record;
        if (indicator?._rfkillToggle !== actor || isDisposed(indicator))
            return;

        const editor = this;
        const manager = actor._manager;
        const original = indicator._sync;
        const descriptor = Object.getOwnPropertyDescriptor(indicator, '_sync');
        // The patch and the rfkill callback end with the tile or with the indicator, whichever goes first:
        // the indicator's icon is disposed with it.
        const watch = {};
        record.unwatchIndicator = () => {
            record.unwatchIndicator = null;
            manager.disconnectObject(watch);
            indicator.disconnectObject(watch);
            if (descriptor)
                Object.defineProperty(indicator, '_sync', descriptor);
            else
                delete indicator._sync;
        };
        // Stock also syncs on checked changes. Watch rfkill availability directly because the tile can stay hidden.
        // stock: ui/status/rfkill.js Indicator
        indicator._sync = function () {
            if (!editor._enabled || !record.unwatchIndicator)
                return original.call(this);
            this._indicator.visible = !!manager.show_airplane_mode && actor.checked;
        };
        manager.connectObject('notify::show-airplane-mode', () => indicator._sync(), watch);
        indicator.connectObject('destroy', () => record.unwatchIndicator(), watch);
        indicator._sync();
    }

    _unobserve(record) {
        this._cancelSource(record.seenTimer);
        record.seenTimer = 0;
        for (const source of record.bindingSources)
            source.disconnectObject(record);
        record.unwatchIndicator?.();
        for (const actor of record.observed) {
            if (!this._deadActors.has(actor))
                actor.disconnectObject(record);
        }
        for (const state of record.properties) {
            for (const {key, own} of state.patches) {
                if (own)
                    Object.defineProperty(state.actor, key, own);
                else
                    delete state.actor[key];
            }
        }
        for (const {actor, method, descriptor} of record.methods) {
            if (descriptor)
                Object.defineProperty(actor, method, descriptor);
            else
                delete actor[method];
        }
    }

    _setUnavailable(record, unavailable) {
        if (!unavailable && !record.unavailable)
            return;
        record.unavailable = unavailable;
        const {actor} = record;
        if (unavailable) {
            actor.add_style_class_name('andromeda-qs-unavailable');
            this._cancelSource(record.pressTimer);
            record.longPressed = false;
            if (actor.menu?.isOpen)
                actor.menu.close();
        } else {
            actor.remove_style_class_name('andromeda-qs-unavailable');
        }
        record.writing = true;
        if (record.title) {
            const title = unavailable ? record.title.value || TILE_NAMES[record.id] || record.title.value : record.title.value;
            if (actor.title !== title)
                actor.title = title;
            const iconName = record.iconName.value;
            let gicon = record.gicon.value;
            if (unavailable && !iconName && !gicon) {
                const extra = EXTRA_TILES.find(([id]) => id === record.id);
                record.fallbackIcon ??= this._tileIcon(UNAVAILABLE_TILE_ICONS[record.id] ??
                    TILE_ICONS[record.id] ?? extra?.[2] ?? 'application-x-addon-symbolic');
                gicon = record.fallbackIcon;
            }
            if (actor.icon_name !== iconName || actor.gicon !== gicon) {
                // Set the empty side first so it cannot clear the icon just restored.
                if (gicon) {
                    actor.icon_name = iconName;
                    actor.gicon = gicon;
                } else {
                    actor.gicon = gicon;
                    actor.icon_name = iconName;
                }
                // Replay the final binding if clearing the first property changed
                // the inner icon but the final outer property didn't notify.
                if (actor instanceof QuickMenuToggle)
                    actor.notify(gicon ? 'gicon' : 'icon-name');
            }
        }
        for (const state of record.properties) {
            if (state.property === 'visible' || [record.title, record.iconName, record.gicon].includes(state) ||
                this._deadActors.has(state.actor))
                continue;
            const value = unavailable
                ? state === record.subtitle ? 'Unavailable' : false
                : state.value;
            if (state.actor[state.property] !== value)
                state.actor[state.property] = value;
        }
        record.writing = false;
        const focus = global.stage.get_key_focus();
        if (unavailable && focus && actor.contains(focus) &&
            !this._grid.navigate_focus(focus, St.DirectionType.TAB_FORWARD, false))
            global.stage.set_key_focus(null);
    }

    _small(record, small) {
        const item = record.actor;
        if (item.constructor.name === 'FocusToggle')
            return item.setSmall(small);
        const contents = item instanceof QuickMenuToggle ? item._box.get_first_child() : item;
        if (!(contents instanceof QuickToggle))
            return;
        if (small && !record.small) {
            const titleBox = tileLabelsBox(contents);
            record.small = {contents, titleBox, titleVisible: titleBox?.visible,
                layout: [contents, contents._box, contents._icon].map(actor => ({actor,
                    x_align: actor.x_align, y_align: actor.y_align,
                    x_expand: actor.x_expand, y_expand: actor.y_expand})),
                iconSize: contents._icon.icon_size,
                accessible: contents.accessible_name,
                releaseStable: titleBox ? holdStable(titleBox) : null};
            const saved = record.small;
            titleBox?.connectObject('destroy', () => (saved.titleBox = null), saved);
            titleBox?.hide();
            contents.x_align = contents.y_align = Clutter.ActorAlign.FILL;
            contents.x_expand = contents.y_expand = true;
            contents._box.x_align = Clutter.ActorAlign.CENTER;
            contents._box.y_align = Clutter.ActorAlign.CENTER;
            contents._box.x_expand = contents._box.y_expand = false;
            contents._icon.x_align = contents._icon.y_align = Clutter.ActorAlign.CENTER;
            contents._icon.x_expand = contents._icon.y_expand = false;
            contents._icon.icon_size = 20;
            item.add_style_class_name('andromeda-qs-small');
            if (item !== contents) {
                // The nested button receives input; the outer tile paints the one surface.
                const sync = () => {
                    for (const [state, active] of [['hover', contents.hover], ['active', contents.pressed],
                        ['focus', contents.has_key_focus()]]) {
                        if (active)
                            item.add_style_pseudo_class(`small-${state}`);
                        else
                            item.remove_style_pseudo_class(`small-${state}`);
                    }
                };
                contents.connectObject('notify::hover', sync, 'notify::pressed', sync,
                    'key-focus-in', sync, 'key-focus-out', sync, record.small);
                sync();
            }
        } else if (!small && record.small) {
            const saved = record.small;
            this._cancelSource(record.pressTimer);
            record.longPressed = false;
            saved.contents.disconnectObject(saved);
            if (saved.titleBox) {
                saved.titleBox.disconnectObject(saved);
                saved.titleBox.visible = saved.titleVisible;
                saved.releaseStable();
            }
            for (const {actor, ...properties} of saved.layout)
                Object.assign(actor, properties);
            saved.contents._icon.icon_size = saved.iconSize;
            saved.contents.accessible_name = saved.accessible;
            item.remove_style_class_name('andromeda-qs-small');
            for (const state of ['hover', 'active', 'focus'])
                item.remove_style_pseudo_class(`small-${state}`);
            record.small = null;
        }
        if (small)
            contents.accessible_name = this._tileInfo(record).title;
        item.setSmall?.(small);
    }

    _smallEvent(record, event) {
        const item = record.actor;
        if (record.unavailable)
            return [Clutter.EventType.ENTER, Clutter.EventType.LEAVE].includes(event.type())
                ? Clutter.EVENT_PROPAGATE : Clutter.EVENT_STOP;
        if (!record.small || !item.menu || this.editing)
            return Clutter.EVENT_PROPAGATE;
        const type = event.type();
        const press = [Clutter.EventType.BUTTON_PRESS, Clutter.EventType.TOUCH_BEGIN].includes(type);
        const release = [Clutter.EventType.BUTTON_RELEASE, Clutter.EventType.TOUCH_END,
            Clutter.EventType.TOUCH_CANCEL].includes(type);
        const open = () => {
            // A hold that outlives Quick Settings (Escape within 600 ms) must not open a page.
            if (item.menuEnabled === false || !this._menu.isOpen || this.editing)
                return;
            record.longPressed = true;
            record.small.contents.fake_release();
            item.menu.open();
        };
        if (press) {
            record.longPressed = false;
            record.pressPoint = event.get_coords();
            if (type === Clutter.EventType.BUTTON_PRESS && event.get_button() === 3) {
                open();
                return Clutter.EVENT_STOP;
            }
            this._cancelSource(record.pressTimer);
            record.pressTimer = this._timeout(600, open);
        } else if ([Clutter.EventType.MOTION, Clutter.EventType.TOUCH_UPDATE].includes(type)) {
            const [x, y] = event.get_coords();
            if (record.pressPoint && Math.hypot(x - record.pressPoint[0], y - record.pressPoint[1]) > 8)
                this._cancelSource(record.pressTimer);
        } else if (release) {
            this._cancelSource(record.pressTimer);
            if (record.longPressed) {
                record.longPressed = false;
                return Clutter.EVENT_STOP;
            }
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _syncExtras() {
        const source = Gio.SettingsSchemaSource.get_default();
        for (const [id, title, icon, schema, key, invert] of EXTRA_TILES) {
            if (!source.lookup(schema, true)?.has_key(key))
                continue;
            if (!this._extraSettings.has(id))
                this._extraSettings.set(id, new Gio.Settings({schema_id: schema}));
            const listed = this._layout.order.some(entry => entry.id === id);
            if (!listed) {
                this._owned.get(id)?.destroy();
                this._owned.delete(id);
                continue;
            }
            if (this._owned.has(id))
                continue;
            const settings = this._extraSettings.get(id);
            const gicon = this._tileIcon(icon);
            const tile = new QuickToggle({title, gicon, toggle_mode: true});
            const sync = () => {
                tile.checked = id === 'large-text' ? settings.get_double(key) > 1
                    : settings.get_boolean(key) !== !!invert;
            };
            settings.connectObject(`changed::${key}`, sync, tile);
            tile.connectObject('clicked', () => {
                if (id === 'large-text')
                    settings.set_double(key, tile.checked ? 1.25 : 1.0);
                else
                    settings.set_boolean(key, tile.checked !== !!invert);
                sync();
            }, this);
            tile.connectObject('destroy', () => settings.disconnectObject(tile), this);
            this._owned.set(id, tile);
            this._grid.add_child(tile);
            sync();
        }
    }

    _stockTileIds() {
        const paired = this._owner._nightLight?.toggle;
        const ids = this._stockOrder.filter(actor => actor === paired || actor.get_parent() === this._grid)
            .map(actor => this._records.get(actor)?.id)
            .filter(id => id && !this._owned.has(id));
        return [...ids.filter(id => !['quick-note', 'background-apps'].includes(id)),
            ...ids.filter(id => id === 'background-apps'), ...ids.filter(id => id === 'quick-note')];
    }

    _reconcileLayout() {
        const ids = this._stockTileIds();
        const drag = this._drag?.before ? this._drag : null;
        const layout = drag ? {order: drag.before, known: this._layout.known} : this._layout;
        const length = layout.order.length;
        // With nothing saved, nothing is remembered: a tile that left is not a removed one when the first edit saves.
        const reconciled = this._customized ? layout : resetTiles({order: [], known: []}, ids);
        const additions = this._customized ? discoverTiles(layout, ids) : [];
        if (additions.length) {
            const addedIds = additions.map(entry => entry.id);
            for (const snapshot of this._history)
                discoverTiles(snapshot, addedIds);
            this._scheduleWrite();
        }
        if (!drag) {
            this._layout = reconciled;
        } else if (reconciled.order.length !== length ||
            reconciled.order.some((entry, index) => entry.id !== drag.before[index].id)) {
            this._rebaseDrag(drag, reconciled);
        }
    }

    _rebaseDrag(drag, reconciled) {
        drag.before = reconciled.order;
        this._layout = {order: this._dragOrder(drag), known: reconciled.known};
    }

    // The provisional order is always derived: the baseline with only the dragged tile changed.
    _dragOrder(drag) {
        const order = placeTile(drag.before, drag.id, drag.anchor, id => this._previews.has(id), drag.size);
        if (order.every((entry, index) => entry.id === drag.before[index].id))
            drag.anchor = null;
        return order;
    }

    _updateDragOrder(drag) {
        const order = this._dragOrder(drag);
        if (JSON.stringify(order) === JSON.stringify(this._layout.order))
            return false;
        this._layout.order = order;
        return true;
    }

    _placeDrag(drag) {
        if (!this._updateDragOrder(drag))
            return;
        this._markPageDirty();
        this._apply();
    }

    _interactive() {
        return this.editing && !this._dead && this._menu.isOpen && !this._owner._shadeReveal?.closing;
    }

    // A new display scale, monitor layout or text direction lays everything out anew. An open editor ends: its drag moves
    // nothing, and the next visit builds the page for the new layout.
    _endForNewLayout() {
        if (!this._editPaint)
            return;
        this._stopPaintWatch();
        this.abandonDrag();
        // Can run in the middle of a layout or a direction change through the actor tree.
        this._later(() => this.leave(false));
    }

    _dragLive(drag) {
        const {record} = drag;
        return this._drag === drag && !drag.abandoned && this._interactive() && !!drag.preview &&
            this._previews.get(drag.id) === drag.preview && record && this._records.get(record.actor) === record &&
            record.actor.get_parent() === this._grid && this._availableOnMachine(record);
    }

    // Safe inside a close or unmap traversal: actors and layout are restored in a later.
    abandonDrag() {
        const drag = this._drag;
        if (!drag || drag.abandoned)
            return;
        drag.abandoned = true;
        this._later(() => {
            if (this._drag === drag)
                this._rollbackDrag();
        });
    }

    _apply(updatePage = true) {
        if (!this._enabled || this._dead || !this._menu.actor.get_stage())
            return;
        // At startup the hidden Quick Settings wrapper can have a visible BoxPointer.
        if (!this._menu.isOpen && (this._menu.actor.mapped || this._menu._boxPointer?.mapped)) {
            this._applyDeferredDuringClose = true;
            return;
        }
        if (this._drag?.abandoned && this._cancelDrag())
            this._markPageDirty();
        if (!this._slot) {
            if (this._menu.isOpen)
                return;
            this._installSlot();
            this._owner._syncEditButton?.();
            this._owner._queueStyleWarmup?.();
        }
        this._applying = true;
        this._owner._pairNightLight();
        this._syncExtras();
        this._reconcileLayout();
        const entries = new Map(this._layout.order.map(entry => [entry.id, entry]));
        const layout = this._grid.layout_manager;
        if (layout.nColumns !== 4)
            layout.nColumns = 4;
        for (const record of this._records.values()) {
            const {actor, id} = record;
            if (id === 'wifi') {
                // NM's client may arrive asynchronously after the tile was tracked.
                const reactive = record.properties.find(p => p.actor === actor && p.property === 'reactive');
                this._watchBinding(record, actor._client, 'wireless-hardware-enabled', reactive);
            }
            if (actor === this._owner._nightLight?.toggle && this._owner._nightLight.brightness.visible) {
                // The side button follows native availability, not the saved tile entry.
                this._setUnavailable(record, false);
                this._setVisible(record, record.visible);
                continue;
            }
            if (actor.get_parent() !== this._grid) {
                this._setUnavailable(record, false);
                continue;
            }
            const entry = entries.get(id);
            const unavailable = !!entry && STOCK_TILE_IDS.has(id) && id !== 'background-apps' &&
                !record.visible && this._seen.has(id);
            this._setUnavailable(record, unavailable);
            const visible = (record.visible || unavailable) && (!id || !!entry);
            this._setVisible(record, visible);
            const small = entry?.size === 'small';
            this._small(record, small);
            const span = !id ? 4 : small ? 1 : 2;
            if (record.meta.columnSpan !== span) {
                record.spanWriting = true;
                layout.child_set_property(this._grid, actor, 'column-span', span);
                record.spanWriting = false;
            }
        }
        // Preserve the stock positions of full-width content.
        const actors = this._layout.order.map(({id}) => [...this._records.values()]
            .find(record => record.id === id)?.actor).filter(actor => actor?.get_parent() === this._grid);
        const children = this._grid.get_children();
        let first = children.findIndex(child => actors.includes(child));
        if (first < 0)
            first = children.length;
        for (const [index, actor] of actors.entries())
            this._grid.set_child_at_index(actor, first + index);
        this._applyDeferredDuringClose = false;
        this._applying = false;
        this._flushSeen();
        if (updatePage && this.editing && !this._mountId)
            this._render();
    }

    _loadLayout(raw) {
        this._raw = raw;
        const saved = readTileLayout(raw);
        this._customized = !!saved;
        this._layout = saved ?? {order: [], known: []};
    }

    _cancelWrite() {
        this._cancelSource(this._writeTimer);
        this._writeTimer = 0;
    }

    _scheduleWrite() {
        this._cancelWrite();
        this._writeTimer = this._timeout(300, () => this._flush());
    }

    _flush() {
        if (!this._writeTimer)
            return;
        this._cancelWrite();
        if (!this._customized)
            return;
        // A pending write belongs to completed edits or tile discovery.
        this._raw = JSON.stringify({order: this._drag?.before ?? this._layout.order, known: this._layout.known});
        this._settings.set_string('qs-tiles', this._raw);
    }

    _change(change) {
        this._rollbackDrag();
        // Take the snapshot from the live tiles: a tile that arrived or left since the last
        // queued reconciliation must be in (or out of) both the change and its Undo.
        this._reconcileLayout();
        const before = JSON.stringify(this._layout);
        change();
        if (before === JSON.stringify(this._layout))
            return false;
        this._history.push(JSON.parse(before));
        this._customized = true;
        this._markPageDirty();
        this._apply();
        this._scheduleWrite();
        return true;
    }

    add(id) {
        this._change(() => {
            if (this._layout.order.some(entry => entry.id === id))
                return;
            if (this.editing)
                this._scrollToId = id;
            this._layout.order.push({id, size: 'small'});
            if (!this._layout.known.includes(id))
                this._layout.known.push(id);
        });
    }

    _scrollAddedIntoView() {
        const preview = this._previews.get(this._scrollToId);
        this._scrollToId = null;
        if (!this.editing || !preview?._qsEditBounds)
            return;
        const adjustment = this._scroll.vadjustment;
        const [top, bottom] = preview._qsEditBounds.map(y => y + this._current.allocation.y1);
        const value = Math.min(top, Math.max(adjustment.value, bottom - adjustment.page_size));
        adjustment.value = Math.max(adjustment.lower,
            Math.min(value, adjustment.upper - adjustment.page_size));
        preview._button.grab_key_focus();
    }

    remove(id = this._selected) {
        this._selected = null;
        if (!this._change(() => (this._layout.order = this._layout.order.filter(entry => entry.id !== id))))
            this._render();
    }

    resize(id = this._selected) {
        this._change(() => {
            const entry = this._layout.order.find(tile => tile.id === id);
            if (entry)
                entry.size = entry.size === 'small' ? 'wide' : 'small';
        });
    }

    move(id, index) {
        this._change(() => {
            const from = this._layout.order.findIndex(entry => entry.id === id);
            if (from < 0)
                return;
            const [entry] = this._layout.order.splice(from, 1);
            this._layout.order.splice(Math.max(0, Math.min(index, this._layout.order.length)), 0, entry);
        });
    }

    undo() {
        this._rollbackDrag();
        const layout = this._history.pop();
        if (!layout)
            return;
        this._layout = layout;
        this._customized = true;
        this._markPageDirty();
        this._apply();
        this._scheduleWrite();
    }

    reset() {
        const changed = this._change(() => {
            this._layout = resetTiles(this._layout, this._stockTileIds(), this._extraSettings.keys());
        });
        if (changed)
            return;
        // Reset also saves when the layout already matches the default.
        this._customized = true;
        this._scheduleWrite();
    }

    confirmReset() {
        if (!this.editing || this._dead || this._resetOverlay || !this._menu.actor.get_stage())
            return;
        this._rollbackDrag();
        const layout = new ResetOverlayLayout();
        layout.panel = this._menu.box;
        const overlay = new St.Widget({layout_manager: layout,
            reactive: true, x_expand: true, y_expand: true});
        overlay.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._resetOverlay = overlay;
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const radius = this._menu.box.get_theme_node().get_border_radius(St.Corner.TOPLEFT) / scale;
        overlay.add_child(new St.Widget({style_class: 'andromeda-qs-reset-scrim',
            style: `border-radius: ${radius}px;`, reactive: true, x_expand: true, y_expand: true}));
        const card = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL,
            style_class: 'andromeda-qs-reset-card', reactive: true,
            x_expand: true, y_expand: true, x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER,
            accessible_role: Atk.Role.DIALOG});
        this._resetCard = card;
        overlay.add_child(card);
        const title = new St.Label({text: 'Reset all tiles?', style_class: 'andromeda-qs-reset-title'});
        card.label_actor = title;
        card.add_child(title);
        const body = new St.Label({text: 'Tiles will reset to their original settings.',
            style_class: 'andromeda-qs-reset-body'});
        body.clutter_text.line_wrap = true;
        body.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        card.add_child(body);
        const actions = new St.BoxLayout({style_class: 'andromeda-qs-reset-actions',
            x_align: Clutter.ActorAlign.END});
        card.add_child(actions);
        this._resetCancel = new St.Button({label: 'Cancel', can_focus: true,
            style_class: 'andromeda-qs-reset-cancel'});
        this._resetConfirm = new St.Button({label: 'Reset', can_focus: true,
            style_class: 'andromeda-qs-reset-confirm'});
        actions.add_child(this._resetCancel);
        actions.add_child(this._resetConfirm);
        this._resetCancel.connectObject('clicked', () => this._closeReset(), this);
        this._resetConfirm.connectObject('clicked', () => {
            if (this._editInput())
                this.reset();
            this._closeReset();
        }, this);
        // Keep scrim and card events from reaching the editor below, but let the buttons' own
        // events through: Clutter 51 cancels a ClickGesture whose event an ancestor stops, so
        // stopping them here meant Cancel and Reset never clicked. Crossing events must
        // propagate (Clutter warns otherwise).
        overlay.connectObject('event', (_actor, event) => {
            const type = event.type();
            if (type === Clutter.EventType.ENTER || type === Clutter.EventType.LEAVE)
                return Clutter.EVENT_PROPAGATE;
            const target = global.stage.get_event_actor(event);
            return [this._resetCancel, this._resetConfirm].some(button => button?.contains(target))
                ? Clutter.EVENT_PROPAGATE : Clutter.EVENT_STOP;
        }, 'destroy', () => {
            this._resetOverlay = null;
            this._resetCard = null;
            this._resetCancel = null;
            this._resetConfirm = null;
        }, this);
        this._page.add_child(overlay);
        this._resetCancel.grab_key_focus();
    }

    _closeReset() {
        if (!this._resetOverlay)
            return;
        // Transfer focus within Quick Settings before destroying the focused card.
        if (this.editing && !this._dead && this._menu.actor.get_stage())
            this._resetButton.grab_key_focus();
        this._resetOverlay.destroy();
    }

    _button(icon, name, action) {
        const button = new St.Button({style_class: 'andromeda-qs-edit-button', can_focus: true,
            y_align: Clutter.ActorAlign.CENTER, accessible_name: name,
            child: new St.Icon({icon_name: icon, icon_size: 20})});
        button.connectObject('clicked', action, this);
        return button;
    }

    enter() {
        if (!this._enabled || this._dead || this.editing || !isUserSession(Main.sessionMode))
            return;
        this._owner._powerMenu?.close();
        this._owner._details?._closePages();
        // Finish any details close before replacing the grid's view.
        this._later(() => this._enter());
    }

    _enter() {
        if (this.editing || !this._slot || !this._menu.isOpen || !this._menu.actor.get_stage())
            return;
        if (this._gridState)
            this._parkPage();
        const details = this._owner._details;
        if (details?._active) {
            const page = details._active;
            details._finishClose(page);
            details._restore(page);
        }
        this._history.length = 0;
        this.editing = true;
        this._pageWanted = true;
        this._painted = null;
        this._editPaint = global.stage.connect('after-paint', (_stage, view) => this._editorPainted(view));
        this._gridTag = {};
        St.ThemeContext.get_for_stage(global.stage).connectObject('notify::scale-factor', () => this._endForNewLayout(), this._gridTag);
        Main.layoutManager.connectObject('monitors-changed', () => this._endForNewLayout(), this._gridTag);
        // A clean page sized for another monitor (Quick Settings opened from a secondary
        // bar, spec 84) must take the update path so its scroll fits this work area.
        const monitor = Main.layoutManager.findMonitorForActor(this._menu.sourceActor) ?? Main.layoutManager.primaryMonitor;
        if (monitor && this._pageMonitorIndex !== undefined && monitor.index !== this._pageMonitorIndex)
            this._pageGeometryDirty = true;
        const needsUpdate = this._pageNeedsUpdate();
        if (needsUpdate)
            this._refreshPage();
        this._addEscapeFilter();
        if (!needsUpdate) {
            this._mountPage();
            return;
        }
        // St assigns child pseudos at default idle. Let them settle on a new
        // or updated tree before showing it.
        this._mountId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._sources.delete(this._mountId);
            this._mountId = 0;
            if (this._enabled && !this._dead && this.editing && this._menu.isOpen && this._menu.actor.get_stage()) {
                this._refreshPage();
                this._addEscapeFilter();
                this._mountPage();
            }
            return GLib.SOURCE_REMOVE;
        });
        this._sources.add(this._mountId);
    }

    _prebuildSlice(canContinue = () => this._owner._canWarmStyle()) {
        const start = GLib.get_monotonic_time();
        // The queued live-grid apply resumes warm-up after reconciling the tiles.
        if (!this._canPrebuild || !this._menu.actor.get_stage() || !canContinue())
            return false;
        if (!this._pageNeedsUpdate()) {
            const path = this._pageStylePath;
            if (path && !warmStyleSlice(this._page, path, () => this._pageStylePath === path && canContinue()))
                this._pageStylePath = null;
            return this._needsPrebuild;
        }
        if (this._pageInvalid) {
            this._disposePage();
            return true;
        }
        if (!this._page || this._pageDirty || this._pageBuild) {
            this._startPageBuild();
            try {
                while (canContinue() && !this._pageDirty && GLib.get_monotonic_time() - start < 4000) {
                    if (this._pageBuild.next().done) {
                        this._pageBuild = null;
                        if (this._pageMounted && !this._pageGeometryDirty)
                            this._queuePageStyles();
                        break;
                    }
                }
            } catch (error) {
                this._markPageDirty();
                throw error;
            }
        } else {
            this._syncPageGeometry();
            if (!this._pageMounted)
                this._insertPage();
            else
                this._queuePageStyles();
        }
        return !!canContinue();
    }

    _startPageBuild() {
        if (!this._pageBuild || this._pageDirty) {
            this._pageDirty = false;
            this._pageBuild = this._buildPage();
        }
    }

    *_buildPage() {
        if (!this._page) {
            this._buildSkeleton();
            yield;
        }
        yield* this._renderPage();
        if (!this._resetButton) {
            this._buildReset();
            yield;
        }
    }

    _buildSkeleton() {
        this._page = new St.Widget({layout_manager: new Clutter.BinLayout(), visible: false,
            x_expand: true, y_expand: true, y_align: Clutter.ActorAlign.START,
            text_direction: this._slot.get_text_direction()});
        this._page.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._page.connectObject('destroy', actor => this._deadActors.add(actor), this);
        this._pageGeometryDirty = true;
        const content = new EditContent({orientation: Clutter.Orientation.VERTICAL,
            style_class: 'andromeda-qs-edit', x_expand: true});
        this._releasePageIconScales = deferIconScales(content);
        this._page.add_child(content);
        const top = new St.BoxLayout({style_class: 'andromeda-qs-edit-top'});
        this._back = this._button('go-previous-symbolic', 'Back', () => this.leave());
        top.add_child(this._back);
        top.add_child(new St.Label({text: 'Edit tiles', style_class: 'andromeda-qs-edit-title',
            x_expand: true, x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER}));
        this._undoButton = this._button('edit-undo-symbolic', 'Undo', () => this._editInput() && this.undo());
        top.add_child(this._undoButton);
        this._removeButton = new St.Button({label: 'Remove', can_focus: true,
            style_class: 'andromeda-qs-edit-pill andromeda-qs-remove-pill',
            y_align: Clutter.ActorAlign.CENTER, track_hover: true});
        this._removeButton.connectObject('clicked', () => {
            const id = this._selected;
            if (this._editInput(id))
                this.remove(id);
        }, 'destroy', actor => this._deadActors.add(actor), this);
        top.add_child(this._removeButton);
        content.add_child(top);
        // vfade: content scrolled under the top bar or the panel's bottom padding fades out
        // instead of stopping at a hard line.
        this._scroll = new EditScroll({style_class: 'andromeda-qs-edit-scroll vfade',
            x_expand: true, y_expand: true, overlay_scrollbars: true,
            hscrollbar_policy: St.PolicyType.NEVER, vscrollbar_policy: St.PolicyType.AUTOMATIC});
        this._body = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, x_expand: true});
        this._scroll.child = this._body;
        content.add_child(this._scroll);
        this._current = this._editGrid('andromeda-qs-edit-current');
        // Clutter also notifies the first time an actor takes its parent's direction, which the page already has.
        let direction = this._page.get_text_direction();
        this._current.connectObject('notify::text-direction', actor => {
            if (actor.get_text_direction() === direction)
                return;
            direction = actor.get_text_direction();
            this._invalidatePage();
            this._endForNewLayout();
        }, this);
        this._body.add_child(this._current);
        this._available = new EditBox({orientation: Clutter.Orientation.VERTICAL,
            style_class: 'andromeda-qs-edit-available', y_expand: false});
        this._body.add_child(this._available);
    }

    _buildReset() {
        const reset = this._resetButton = new St.Button({label: 'Reset', can_focus: true,
            style_class: 'andromeda-qs-edit-pill', x_align: Clutter.ActorAlign.CENTER});
        reset.connectObject('clicked', () => this.confirmReset(), this);
        const resetBox = new EditBox({x_align: Clutter.ActorAlign.CENTER, y_expand: false});
        resetBox.add_child(reset);
        this._body.add_child(resetBox);
    }

    _syncPageGeometry() {
        if (!this._scroll || !this._menu.actor.get_stage())
            return;
        const monitor = Main.layoutManager.findMonitorForActor(this._menu.sourceActor) ?? Main.layoutManager.primaryMonitor;
        if (!monitor || !this._pageGeometryDirty && monitor.index === this._pageMonitorIndex)
            return;
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const area = Main.layoutManager.getWorkAreaForMonitor(monitor.index);
        const [gutter, rtl] = this._gutter();
        const maxHeight = `max-height: ${Math.max(120, area.height / scale - 144)}px;`;
        if (this._scroll.get_style() !== maxHeight)
            this._scroll.set_style(maxHeight);
        const padding = `padding-${rtl ? 'left' : 'right'}: ${gutter / scale}px;`;
        if (this._body.get_style() !== padding)
            this._body.set_style(padding);
        this._scroll.gutter = gutter;
        this._pageMonitorIndex = monitor.index;
        this._pageGeometryDirty = false;
    }

    _insertPage() {
        this._slot.insert_child_below(this._page, this._slot.get_last_child());
        this._pageMounted = true;
        this._queuePageStyles();
    }

    _queuePageStyles() {
        this._pageStylePath = [];
        this._owner._scheduleStyleWarmup();
    }

    _refreshPage() {
        if (this._pageDirty && this._laters.delete(this._applyLater)) {
            global.compositor.get_laters().remove(this._applyLater);
            this._applyLater = 0;
            this._apply(false);
        }
        if (this._pageInvalid)
            this._disposePage();
        if (!this._page || this._pageDirty || this._pageBuild) {
            this._startPageBuild();
            for (const _ of this._pageBuild) {
                // Finish the build synchronously when entry beats the idle.
            }
            this._pageBuild = null;
            this._queuePageStyles();
        }
        this._syncPageGeometry();
    }

    _mountPage() {
        this._gridState = {visible: this._grid.visible, opacity: this._grid.opacity,
            yAlign: this._grid.y_align, yExpand: this._grid.y_expand, pivot: this._grid.pivot_point,
            scaleX: this._grid.scale_x, scaleY: this._grid.scale_y,
            releaseStable: holdStable(this._grid)};
        // Stock gives the popup itself focus on open. Drop that ancestor pseudo
        // before mounting the page so it maps with the final theme chain.
        if (global.stage.get_key_focus() === this._menu.actor)
            global.stage.set_key_focus(null);
        if (!this._pageMounted)
            this._insertPage();
        // Resolve parents first. St's map is bottom-up and resolving a dirty
        // parent there would restyle descendants that had just mapped.
        const ensureStyle = actor => {
            actor.ensure_style?.();
            for (const child of actor.get_children()) {
                if (child.visible)
                    ensureStyle(child);
            }
        };
        ensureStyle(this._page);
        this._page.show();
        // Quick Settings holds a popup grab on its own actor, so the stage's captured-event
        // never runs while it is open; listen on the grabbed actor (own tag, as the
        // destroy handler on the same actor is tied to `this`).
        this._eventTag = {};
        this._menu.actor.connectObject('captured-event', (_actor, event) => this._editEvent(event), this._eventTag);
        this._crossfade(true);
    }

    _editGrid(style) {
        const layout = new EditGridLayout();
        // Include each grid's surrounding padding in the panel's 344px content width.
        layout.naturalWidth = style === 'andromeda-qs-edit-current' ? 322 : 324;
        if (style === 'andromeda-qs-edit-current') {
            layout.allocated = () => {
                if (this._scrollToId && !this._scrollLater) {
                    this._scrollLater = this._later(() => {
                        this._scrollLater = 0;
                        this._scrollAddedIntoView();
                    });
                }
                // The card can grow under a still pointer (a discovered tile adds a row): the drag samples the card
                // again after it is painted (see _editorPainted), never on the allocation stack.
            };
        }
        layout.placed = (actor, old, target) => {
            if (!this.editing)
                return;
            this._animations.set(actor, [this._animations.get(actor)?.[0] ?? old, target]);
            if (!this._placementLater) {
                this._placementLater = this._later(() => {
                    this._placementLater = 0;
                    const duration = this._duration(300);
                    for (const [child, [from, to]] of duration ? this._animations : []) {
                        child.translation_x += from[0] - to[0];
                        child.translation_y += from[1] - to[1];
                        for (const property of ['translation-x', 'translation-y']) {
                            const transition = new Clutter.PropertyTransition({property_name: property,
                                duration, remove_on_complete: true});
                            transition.set_from(child[property.replace('-', '_')]);
                            transition.set_to(0);
                            setTimelineBezier(transition, 0.2, 0, 0, 1);
                            child.remove_transition(property);
                            child.add_transition(property, transition);
                        }
                    }
                    this._animations.clear();
                });
            }
        };
        const grid = new St.Widget({style_class: style, layout_manager: layout, x_expand: true, y_expand: false});
        grid.add_accessible_state(Atk.StateType.HORIZONTAL);
        return grid;
    }

    _duration(ms) {
        const settings = St.Settings.get();
        return settings.reducedMotion !== St.ReducedMotion.REDUCE ? adjustAnimationTime(motionTime(ms)) : 0;
    }

    // The panel's side padding: the edit scrollbar sits in it, at the panel's edge.
    _gutter() {
        const box = this._menu.box;
        const rtl = this._slot.get_text_direction() === Clutter.TextDirection.RTL;
        const padding = this._menu.actor.get_stage() ? box.get_theme_node().get_padding(rtl ? St.Side.LEFT : St.Side.RIGHT) : 0;
        return [padding, rtl];
    }

    // Clip the slot to its (animating) height but not its width, so the scrollbar in
    // the end padding stays visible. Clips only queue a redraw, safe from a frame.
    _clipSlot(height) {
        const [gutter, rtl] = this._gutter();
        this._slot.set_clip(rtl ? -gutter : 0, 0, this._slotWidth + gutter, height);
    }

    _setOutgoing(view) {
        if (this._outgoing === view)
            return;
        if (this._outgoing)
            Shell.util_set_hidden_from_pick(this._outgoing, false);
        this._outgoing = view;
        if (view)
            Shell.util_set_hidden_from_pick(view, true);
        this._slot.queue_relayout();
    }

    _stopCrossfade() {
        if (this._crossfadePaintId)
            global.stage.disconnect(this._crossfadePaintId);
        this._crossfadePaintId = 0;
        for (const id of [this._crossfadeStart, this._crossfadeFinish]) {
            if (this._laters.delete(id))
                global.compositor.get_laters().remove(id);
        }
        this._crossfadeStart = 0;
        this._crossfadeFinish = 0;
        this._crossfadeTimeline?.disconnectObject(this);
        this._crossfadeTimeline?.stop();
        this._crossfadeTimeline = null;
        if (!this._dead)
            this._slot?.remove_transition('height');
        this._crossfading = false;
    }

    _focusFirstTile() {
        const direction = St.DirectionType.TAB_FORWARD;
        for (const tile of this._grid.get_children()) {
            if (tile.visible && this._records.get(tile)?.id && tile.navigate_focus(null, direction, false))
                return;
        }
        this._grid.navigate_focus(null, direction, false);
    }

    // Material fade through inside the panel, with the panel's height following
    // (the details pages' style): the old view fades out over the first 30%, the
    // new one fades in and grows from 92% over the rest, and the height eases with
    // the emphasized decelerate curve. Started after the first paint of the new
    // page, so its slow first frame isn't counted by the timelines.
    _crossfade(entering) {
        const slot = this._slot;
        const grid = this._grid;
        const page = this._page;
        const duration = this._duration(350);
        this._stopCrossfade();
        this._crossfading = true;
        grid.remove_all_transitions();
        page.remove_all_transitions();
        const from = slot.allocation.get_height();
        const width = slot.allocation.get_width();
        const [outgoing, incoming] = entering ? [grid, page] : [page, grid];
        if (entering) {
            // Both views hang from the top; BinLayout centers children that don't expand,
            // which made the old grid jump to the middle of the taller panel.
            grid.y_expand = true;
            grid.y_align = Clutter.ActorAlign.START;
            this._back.grab_key_focus();
        } else {
            grid.visible = this._gridState.visible;
            if (grid.visible)
                this._focusFirstTile();
        }
        this._setOutgoing(outgoing);
        const restOpacity = entering ? 255 : this._gridState.opacity;
        const fromOut = outgoing.opacity;
        const to = incoming.get_preferred_height(width)[1];
        const finish = () => {
            this._crossfadeFinish = this._later(() => {
                this._crossfadeFinish = 0;
                if (this._page !== page)
                    return;
                if (entering && this.editing) {
                    outgoing.hide();
                    this._setOutgoing(null);
                    slot.height = -1;
                    slot.remove_clip();
                    this._crossfading = false;
                    this._onLayoutSettled?.();
                } else if (!entering && !this.editing) {
                    this._parkPage();
                }
            });
        };
        incoming.set_pivot_point(0.5, 0);
        if (!duration || !(from > 0) || !(to > 0)) {
            outgoing.opacity = 0;
            incoming.opacity = restOpacity;
            incoming.set_scale(1, 1);
            slot.height = -1;
            finish();
            return;
        }
        this._slotWidth = width;
        // Hold the old view and height for the new page's first (slow) frame. Opacity 1
        // still paints the page, so the next frames don't pay for its first paint.
        slot.height = from;
        this._clipSlot(from);
        outgoing.opacity = fromOut;
        incoming.opacity = 1;
        incoming.set_scale(0.92, 0.92);
        const fadeOut = cubicBezier(0.4, 0, 1, 1);
        const fadeIn = cubicBezier(0, 0, 0.2, 1);
        const height = cubicBezier(0.2, 0, 0, 1);
        const start = () => {
            const transition = new Clutter.PropertyTransition({property_name: 'height', duration,
                remove_on_complete: true});
            transition.set_from(from);
            transition.set_to(to);
            setTimelineBezier(transition, 0.2, 0, 0, 1);
            slot.add_transition('height', transition);
            const timeline = this._crossfadeTimeline = new Clutter.Timeline({actor: slot, duration});
            timeline.connectObject('new-frame', () => {
                const t = timeline.get_progress();
                outgoing.opacity = Math.round(fromOut * (1 - fadeOut(Math.min(1, t / 0.3))));
                const p = fadeIn(Math.max(0, (t - 0.3) / 0.7));
                incoming.opacity = Math.max(1, Math.round(restOpacity * p));
                incoming.set_scale(0.92 + 0.08 * p, 0.92 + 0.08 * p);
                this._clipSlot(from + (to - from) * height(t));
            }, 'completed', () => {
                this._crossfadeTimeline = null;
                timeline.disconnectObject(this);
                outgoing.opacity = 0;
                incoming.opacity = restOpacity;
                incoming.set_scale(1, 1);
                finish();
            }, this);
            timeline.start();
        };
        // after-paint only schedules work: never relayout on the paint stack.
        this._crossfadePaintId = global.stage.connect('after-paint', () => {
            global.stage.disconnect(this._crossfadePaintId);
            this._crossfadePaintId = 0;
            this._crossfadeStart = this._later(() => {
                this._crossfadeStart = 0;
                start();
            });
        });
        global.stage.queue_redraw();
    }

    _render() {
        if (!this.editing || this._dead)
            return;
        this._pageDirty = false;
        for (const _ of this._renderPage()) {
            // Edit actions update the entire page before returning.
        }
    }

    _snapshotPageTiles() {
        const available = new Map();
        for (const record of this._records.values()) {
            const {actor, id, unavailable} = record;
            if (!id || actor.get_parent() !== this._grid || !this._availableOnMachine(record))
                continue;
            const {checked, opacity} = actor;
            const dual = id === 'background-apps' || actor instanceof QuickMenuToggle && actor.menuEnabled;
            available.set(id, {id, ...this._tileInfo(record), checked, opacity, unavailable, dual});
        }
        return available;
    }

    *_renderPage() {
        // A live tile can be removed or destroyed before the next idle slice.
        let order = this._layout.order.map(({id, size}) => ({id, size}));
        const added = new Set(order.map(entry => entry.id));
        const available = this._snapshotPageTiles();
        const extras = new Set(this._extraSettings.keys());
        if (this._selected && (!added.has(this._selected) || !available.has(this._selected)))
            this._selected = null;
        let removedPreview = false;
        for (const [id, preview] of this._previews) {
            if (!added.has(id) || !available.has(id)) {
                if (this._drag?.id === id && this._cancelDrag())
                    this._queueApply();
                this._animations.delete(preview);
                preview.destroy();
                this._previews.delete(id);
                removedPreview = true;
                yield;
            }
        }
        // A vanished neighbor can make the provisional move a visible no-op.
        if (removedPreview && this._drag?.anchor && this._updateDragOrder(this._drag)) {
            order = this._layout.order.map(({id, size}) => ({id, size}));
            this._queueApply(false);
        }
        const handleAlign = this._current.text_direction === Clutter.TextDirection.RTL
            ? Clutter.ActorAlign.START : Clutter.ActorAlign.END;
        let index = 0;
        for (const {id, size} of order) {
            const tile = available.get(id);
            if (!tile)
                continue;
            let preview = this._previews.get(id);
            if (!preview) {
                preview = this._preview(id);
                this._previews.set(id, preview);
                this._current.add_child(preview);
            }
            const {_button: button, _handle: handle, _label: label, _icon: icon} = preview;
            const small = size === 'small';
            const wide = !small;
            const span = small ? 1 : 2;
            if (preview._qsEditSpan !== span) {
                preview._qsEditSpan = span;
                this._current.layout_manager.layout_changed();
            }
            if (label.visible !== wide)
                label.visible = wide;
            if (small)
                button.add_style_class_name('andromeda-qs-edit-small');
            else
                button.remove_style_class_name('andromeda-qs-edit-small');
            // Wide tiles start at the edge; icon-only small tiles stay centered.
            const content = button.child;
            const align = small ? Clutter.ActorAlign.CENTER : Clutter.ActorAlign.START;
            if (content.x_align !== align)
                content.x_align = align;
            if (content.x_expand !== wide)
                content.x_expand = wide;
            const {title, gicon, checked, opacity, unavailable, dual} = tile;
            const currentIcon = icon.gicon;
            if (currentIcon !== gicon && !currentIcon?.equal(gicon))
                icon.gicon = gicon;
            if (label.text !== title)
                label.text = title;
            if (button.accessible_name !== title)
                button.accessible_name = title;
            if (button.checked !== checked)
                button.checked = checked;
            if (button.opacity !== opacity)
                button.opacity = opacity;
            if (unavailable)
                button.add_style_class_name('andromeda-qs-unavailable');
            else
                button.remove_style_class_name('andromeda-qs-unavailable');
            const wideDual = wide && dual;
            if (wideDual)
                button.add_style_class_name('andromeda-qs-edit-dual');
            else
                button.remove_style_class_name('andromeda-qs-edit-dual');
            if (checked && !unavailable && !wideDual)
                handle.add_style_class_name('andromeda-qs-edit-handle-on');
            else
                handle.remove_style_class_name('andromeda-qs-edit-handle-on');
            if (handle.x_align !== handleAlign)
                handle.x_align = handleAlign;
            if (this._current.get_child_at_index(index) !== preview)
                this._current.set_child_at_index(preview, index);
            index++;
            yield;
        }
        this._renderSelection();
        this._updateEditButton(this._undoButton, this._history.length > 0);
        yield* this._renderCatalogue(added, available, extras);
    }

    _renderSelection() {
        if (!this._page || this._dead)
            return;
        for (const [id, preview] of this._previews) {
            const selected = this._selected === id;
            if (preview._handle.visible !== selected)
                preview._handle.visible = selected;
            if (selected)
                preview._button.add_style_class_name('andromeda-qs-edit-selected');
            else
                preview._button.remove_style_class_name('andromeda-qs-edit-selected');
        }
        this._updateEditButton(this._removeButton, this._previews.has(this._selected));
    }

    _updateEditButton(button, enabled) {
        if (button.reactive !== enabled)
            button.reactive = enabled;
        if (button.can_focus !== enabled)
            button.can_focus = enabled;
        const opacity = enabled ? 255 : 97;
        if (button.opacity !== opacity)
            button.opacity = opacity;
    }

    _preview(id) {
        const preview = new St.Widget({layout_manager: new Clutter.BinLayout(),
            style_class: 'andromeda-qs-edit-preview', x_expand: true});
        preview.add_accessible_state(Atk.StateType.HORIZONTAL);
        const button = new St.Button({style_class: 'andromeda-qs-edit-tile', can_focus: true,
            x_expand: true, y_expand: true});
        const box = new St.BoxLayout({style_class: 'andromeda-qs-edit-tile-content',
            x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
        const icon = new St.Icon({icon_size: 20, style_class: 'andromeda-qs-edit-tile-icon'});
        const label = new St.Label({y_align: Clutter.ActorAlign.CENTER, x_expand: true});
        if (id === 'dnd')
            Object.assign(label.clutter_text, {line_wrap: true,
                line_wrap_mode: Pango.WrapMode.WORD, ellipsize: Pango.EllipsizeMode.NONE});
        box.add_child(icon);
        box.add_child(label);
        button.child = box;
        preview.add_child(button);
        const handle = this._button('pan-end-symbolic', 'Resize tile', () => {
            if (this._interactive() && this._editInput(id, preview))
                this.resize(id);
        });
        handle.style_class = 'andromeda-qs-edit-handle';
        handle.child = new St.Widget({style_class: 'andromeda-qs-edit-handle-bar'});
        handle.x_align = Clutter.ActorAlign.END;
        handle.y_align = Clutter.ActorAlign.CENTER;
        handle.x_expand = true;
        handle.y_expand = true;
        preview.add_child(handle);
        button.connectObject('clicked', () => { this._selected = id; this._renderSelection(); }, this);
        for (const [target, resize] of [[button, false], [handle, true]]) {
            target.connectObject('captured-event', (_target, event) => {
                if (!this._interactive())
                    return Clutter.EVENT_PROPAGATE;
                const type = event.type();
                if (type === Clutter.EventType.BUTTON_PRESS || type === Clutter.EventType.TOUCH_BEGIN) {
                    const buttonNumber = type === Clutter.EventType.BUTTON_PRESS ? event.get_button() : null;
                    // The menu's capture handler consumes a press that competes with a live drag.
                    // Nothing can be dragged before its grid was painted, or once a new layout ends the editor.
                    if (this._drag || !this._painted || (buttonNumber !== null && buttonNumber !== 1) ||
                        this._previews.get(id) !== preview)
                        return Clutter.EVENT_STOP;
                    const record = [...this._records.values()].find(record => record.id === id);
                    const [x, y] = event.get_coords();
                    if (!this._customized)
                        this._reconcileLayout();
                    this._drag = {id, preview, record, resize, x, y, slot: event.get_event_sequence()?.get_slot() ?? null,
                        device: event.get_source_device(), button: buttonNumber, anchor: null, size: null,
                        before: this._layout.order.map(entry => ({...entry}))};
                    // The card on screen at the press, not one scrolled or laid out since; each paint replaces it.
                    this._drag.last = [x, y];
                    this._drag.frame = this._painted;
                    this._selected = id;
                    button.grab_key_focus();
                    this._renderSelection();
                    return Clutter.EVENT_STOP;
                }
                return Clutter.EVENT_PROPAGATE;
            }, this);
        }
        Object.assign(preview, {_button: button, _handle: handle, _label: label, _icon: icon});
        return preview;
    }

    *_renderCatalogue(added, available, extraIds) {
        const tiles = [...available.values()];
        const sections = SECTIONS.map(([title, icon, ids]) => {
            const entries = tiles.filter(({id}) => title === 'From extensions' ? id.startsWith('ext:') : ids.includes(id))
                .map(entry => {
                    const name = CATALOGUE_ICONS[entry.id];
                    return name ? {...entry, gicon: this._tileIcon(name)} : entry;
                });
            const extras = EXTRA_TILES.filter(([id]) => ids.includes(id) && extraIds.has(id) &&
                !available.has(id));
            const catalogue = [...entries, ...extras.map(([id, label, name]) =>
                ({id, title: label, gicon: this._tileIcon(TILE_ICONS[id] ?? name)}))];
            catalogue.sort((a, b) => title === 'From extensions' ? a.title.localeCompare(b.title)
                : ids.indexOf(a.id) - ids.indexOf(b.id));
            return {title, icon, catalogue};
        }).filter(({catalogue}) => catalogue.length);
        const signature = JSON.stringify(sections.map(({title, catalogue}) =>
            [title, catalogue.map(({id, title: label}) => [id, label])]));
        if (signature === this._catalogueSignature && sections.every(({catalogue}) =>
            catalogue.every(({id, gicon}) => {
                const stored = this._catalogueEntries.get(id);
                if (!stored)
                    return false;
                return stored.key !== null ? stored.key === gicon.to_string()
                    : stored.gicon === gicon || stored.gicon.equal(gicon);
            }))) {
            for (const [id, entry] of this._catalogueEntries) {
                const included = added.has(id);
                if (included === entry.included)
                    continue;
                this._updateEditButton(entry.button, !included);
                entry.badge.visible = !included;
                entry.included = included;
                yield;
            }
            return;
        }

        // A mounted catalogue can be large. Yield between buttons, then between
        // empty sections. A restarted build still sees all remaining entries.
        this._catalogueSignature = null;
        for (const [id, {button}] of this._catalogueEntries) {
            this._animations.delete(button);
            button.destroy();
            this._catalogueEntries.delete(id);
            yield;
        }
        for (const section of this._available.get_children()) {
            section.destroy();
            yield;
        }
        for (const {title, icon, catalogue} of sections) {
            const section = new EditBox({orientation: Clutter.Orientation.VERTICAL,
                style_class: 'andromeda-qs-edit-section', y_expand: false});
            const header = new St.BoxLayout({style_class: 'andromeda-qs-edit-section-header'});
            header.add_child(new St.Icon({icon_name: icon, icon_size: 20}));
            header.add_child(new St.Label({text: title, y_align: Clutter.ActorAlign.CENTER}));
            section.add_child(header);
            const grid = this._editGrid('andromeda-qs-edit-catalogue');
            section.add_child(grid);
            this._available.add_child(section);
            yield;
            for (const entry of catalogue) {
                const included = added.has(entry.id);
                const button = new St.Button({can_focus: !included, reactive: !included,
                    accessible_name: `Add ${entry.title}`, style_class: 'andromeda-qs-edit-entry',
                    opacity: included ? 97 : 255});
                const content = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL});
                const circle = new St.Widget({layout_manager: new Clutter.BinLayout(),
                    style_class: 'andromeda-qs-edit-entry-circle', x_align: Clutter.ActorAlign.CENTER});
                circle.add_accessible_state(Atk.StateType.HORIZONTAL);
                circle.add_child(new St.Icon({gicon: entry.gicon, icon_size: 20,
                    x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER}));
                // BinLayout centers children that don't expand, whatever their align.
                const badge = new St.Icon({icon_name: 'list-add-symbolic', icon_size: 12,
                    style_class: 'andromeda-qs-edit-add', x_expand: true, y_expand: true,
                    x_align: Clutter.ActorAlign.END, y_align: Clutter.ActorAlign.START, visible: !included});
                badge.add_accessible_state(Atk.StateType.HORIZONTAL);
                circle.add_child(badge);
                content.add_child(circle);
                const label = new CatalogLabel({text: entry.title ?? '', style_class: 'andromeda-qs-edit-entry-label',
                    x_align: Clutter.ActorAlign.CENTER});
                label.clutter_text.line_wrap = true;
                label.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
                label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
                label.clutter_text.line_alignment = Pango.Alignment.CENTER;
                content.add_child(label);
                button.child = content;
                button.connectObject('clicked', () => this._editInput(entry.id, button) && this.add(entry.id), this);
                grid.add_child(button);
                this._catalogueEntries.set(entry.id, {button, badge, included,
                    gicon: entry.gicon, key: entry.gicon.to_string()});
                yield;
            }
        }
        this._catalogueSignature = signature;
    }

    _availableOnMachine(record) {
        const {actor, id} = record;
        if (actor === this._owner._nightLight?.toggle && this._owner._nightLight.brightness.visible)
            return false;
        if (this._seen.has(id))
            return true;
        // Shell creates one NM toggle per device type even when there is no
        // device of that type. Its visibility can also mean "no connection",
        // so use the device set, rather than visible, for those classes.
        if (actor._nmDevices && actor._nmDevices.size === 0)
            return false;
        if (id === 'bluetooth' && actor._client && !actor._client.available)
            return false;
        return !['keyboard-brightness', 'rotation', 'power-mode'].includes(id) || record.visible;
    }

    _currentPoint(x, y) {
        return this._framePoint(this._paintedFrame(x, y), x, y);
    }

    // The card as it is now: where the ScrollView sits on stage (its transform does not scroll; StViewport translates
    // its content by the integer adjustment value), the visible viewport, which also excludes tiles clipped behind the
    // top bar, and Current tiles inside it. Read after each paint (_editorPainted), it is the card the user sees.
    _paintedFrame(x, y) {
        // Two points give the ScrollView's inverse transform, including the editor's entry scale (0.92 to 1), so a
        // release elsewhere maps through the same transform. The editor is never rotated.
        const [ok, sx, sy] = this._scroll.transform_stage_point(x, y);
        const [ok2, sx2, sy2] = this._scroll.transform_stage_point(x + 100, y + 100);
        if (!ok || !ok2 || sx2 === sx || sy2 === sy)
            return null;
        const viewport = this._scroll.allocation;
        const body = this._body.allocation;
        const current = this._current.allocation;
        const {slots, grid} = this._current.layout_manager;
        const scaleX = (sx2 - sx) / 100;
        const scaleY = (sy2 - sy) / 100;
        return {originX: x - sx / scaleX, originY: y - sy / scaleY, scaleX, scaleY,
            width: viewport.get_width(), height: viewport.get_height(),
            x: body.x1 + current.x1, y: body.y1 + current.y1 - Math.trunc(this._scroll.vadjustment.value),
            cardWidth: current.get_width(), cardHeight: current.get_height(), slots, grid};
    }

    // The stage paints one monitor at a time, so only a paint of the editor's own view shows its current layout. The
    // layout has just run for that paint, so reading the geometry here can't force another.
    _editorPainted(view) {
        // A parked page keeps its old stage views, and a page just shown has no layout yet: neither was painted.
        if (this._dead || this._deadActors.has(this._page) || !this._scroll?.mapped || !this._scroll.has_allocation() ||
            !this._current.has_allocation() || !this._scroll.peek_stage_views().includes(view))
            return;
        this._painted = this._paintedFrame(0, 0) ?? this._painted;
        const drag = this._drag;
        // The hint follows in a later (no restyle here), and only when it changes, so a still drag doesn't keep frames
        // coming.
        if (!drag || !this._dragLive(drag))
            return;
        drag.frame = this._painted;
        if (!drag.moved || drag.resize || drag.hintLater)
            return;
        if ((this._framePoint(drag.frame, ...drag.last) === null) !== Boolean(drag.outside)) {
            drag.hintLater = this._later(() => {
                drag.hintLater = 0;
                if (this._drag === drag && this._dragLive(drag))
                    this._setDragOutside(drag, this._framePoint(drag.frame, ...drag.last) === null);
            });
        }
    }

    _stopPaintWatch() {
        if (this._editPaint) {
            global.stage.disconnect(this._editPaint);
            St.ThemeContext.get_for_stage(global.stage).disconnectObject(this._gridTag);
            Main.layoutManager.disconnectObject(this._gridTag);
        }
        this._editPaint = 0;
        this._painted = null;
    }

    _framePoint(frame, x, y) {
        if (!frame)
            return null;
        const [sx, sy] = [(x - frame.originX) * frame.scaleX, (y - frame.originY) * frame.scaleY];
        if (sx < 0 || sy < 0 || sx >= frame.width || sy >= frame.height)
            return null;
        const [px, py] = [sx - frame.x, sy - frame.y];
        return px >= 0 && py >= 0 && px < frame.cardWidth && py < frame.cardHeight ? [px, py] : null;
    }

    // The grid row and fractional column under the pointer, or null in a gap.
    _dragCell(point, release = false, card = null) {
        if (!point)
            return null;
        // Use the destination boxes, not the actors sliding between them: a refresh may have destroyed the preview that
        // was painted under the pointer. A motion reads the painted card's boxes, a release the ones the refresh leaves.
        const layout = this._current.layout_manager;
        const painted = card ?? layout;
        if (!painted.grid)
            return null;
        // The direction these slots were packed in, not one that changed since.
        const {slots, grid} = release ? layout.pendingSlots(this._current, painted.grid) : painted;
        const {rtl} = grid;
        for (const {rect, cell} of slots) {
            const [ax, ay, width, height] = rect;
            // From the logical start edge, so a tile's end edge belongs to the next column in both directions.
            const offset = rtl ? ax + width - point[0] : point[0] - ax;
            if (offset < 0 || offset >= width || point[1] < ay || point[1] >= ay + height)
                continue;
            // The slot only says which row was hit and that it was a tile, not a gap. The column comes from the grid
            // itself, so a still pointer reads the same column from the painted and from the refreshed slots.
            const {gap, column} = grid;
            const along = rtl ? grid.x2 - point[0] : point[0] - grid.x1;
            // One linear scale whose integer boundaries are the centres of the gaps: each tile's body maps inside its
            // own columns, and a wide tile's physical middle, the centre of its inner gap, is exactly its midpoint,
            // with each side of it on its own side.
            const [row, start, span] = cell;
            return [row, Math.min(start + span - 1e-6, Math.max(start, (along + gap / 2) / (column + gap)))];
        }
        return null;
    }

    _setDragOutside(drag, outside) {
        if (outside === !!drag.outside)
            return;
        drag.outside = outside;
        drag.ghost?.ease({opacity: outside ? 128 : 220, duration: 100, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
        this._setRemoveHint(outside);
    }

    _setRemoveHint(outside) {
        const button = this._removeButton;
        // Suspend pointer-driven hover so crossing the pill cannot clear the hint.
        if (outside) {
            button.track_hover = false;
            button.add_style_pseudo_class('hover');
        } else {
            button.remove_style_pseudo_class('hover');
            button.track_hover = true;
        }
    }

    _addEscapeFilter() {
        if (this._escapeFilter)
            return;
        // Filters see Escape before the grabbed actor's PopupMenuManager CAPTURE action.
        this._escapeFilter = Clutter.Event.add_filter(null, event => this._escapeEvent(event));
        global.stage.connectObject('notify::key-focus', stage => {
            const focus = stage.get_key_focus();
            if (this.editing && focus?.can_focus && this._page?.contains(focus))
                this._rememberEditFocus(focus);
            if (this._escapeKeys.size && (!focus || !this._menu.actor.contains(focus))) {
                this._escapeKeys.clear();
                if (!this.editing)
                    this._removeEscapeFilter();
            }
        }, this);
    }

    _removeEscapeFilter() {
        this._escapeKeys.clear();
        if (this._escapeFilter) {
            Clutter.Event.remove_filter(this._escapeFilter);
            this._escapeFilter = null;
            global.stage.disconnectObject(this);
        }
    }

    _rememberEditFocus(focus) {
        if (focus === this._editFocus)
            return;
        this._editFocus?.disconnectObject(this._editFocusTag);
        this._editFocus = focus;
        focus?.connectObject('destroy', () => (this._editFocus = null), this._editFocusTag);
    }

    _restoreEditFocus() {
        if (!this._enabled || this._dead)
            return;
        const stage = global.stage;
        if (!this.editing || !this._menu.isOpen || stage.get_grab_actor() !== this._menu.actor)
            return;
        if (!this._gridState && !this._mountId) {
            // A close before the initial mount can consume the mount idle.
            this._refreshPage();
            this._addEscapeFilter();
            this._mountPage();
            return;
        }
        if (!this._page?.mapped)
            return;
        const view = this._resetCard ?? this._page;
        const valid = actor => actor?.mapped && actor.can_focus && view.contains(actor);
        if (!valid(stage.get_key_focus()))
            (valid(this._editFocus) ? this._editFocus : this._resetCancel ?? this._back).grab_key_focus();
    }

    _escapeEvent(event) {
        const type = event.type();
        if ((type !== Clutter.EventType.KEY_PRESS && type !== Clutter.EventType.KEY_RELEASE) ||
            this._dead || !this._menu.isOpen)
            return Clutter.EVENT_PROPAGATE;

        const device = event.get_source_device();
        const code = event.get_key_code();
        const held = this._escapeKeys.get(device);
        if (held?.has(code)) {
            if (type === Clutter.EventType.KEY_RELEASE) {
                held.delete(code);
                if (!held.size)
                    this._escapeKeys.delete(device);
                if (!this.editing && !this._escapeKeys.size)
                    this._removeEscapeFilter();
            }
            return Clutter.EVENT_STOP;
        }
        if (type !== Clutter.EventType.KEY_PRESS || event.get_key_symbol() !== Clutter.KEY_Escape ||
            !this.editing || global.stage.get_grab_actor() !== this._menu.actor)
            return Clutter.EVENT_PROPAGATE;

        // One press dismisses one layer, even if the key repeats after leaving edit mode.
        if (held)
            held.add(code);
        else
            this._escapeKeys.set(device, new Set([code]));
        if (this._resetOverlay)
            this._closeReset();
        else if (this._drag && !this._drag.abandoned)
            this._rollbackDrag();
        else
            this.leave();
        return Clutter.EVENT_STOP;
    }

    _editEvent(event) {
        const type = event.type();
        if (type === Clutter.EventType.KEY_PRESS) {
            const key = event.get_key_symbol();
            const tab = key === Clutter.KEY_Tab || key === Clutter.KEY_ISO_Left_Tab;
            if (tab && this._crossfading)
                return Clutter.EVENT_STOP;
            if (!this.editing || !this._menu.isOpen)
                return Clutter.EVENT_PROPAGATE;
            const focus = global.stage.get_key_focus();
            if (!focus || !this._page.contains(focus))
                return Clutter.EVENT_PROPAGATE;
            if (tab) {
                const backward = key === Clutter.KEY_ISO_Left_Tab ||
                    !!(event.get_state() & Clutter.ModifierType.SHIFT_MASK);
                const view = this._resetCard ?? this._page;
                view.navigate_focus(focus, backward ? St.DirectionType.TAB_BACKWARD : St.DirectionType.TAB_FORWARD,
                    true);
                return Clutter.EVENT_STOP;
            }
            if (this._resetOverlay)
                return Clutter.EVENT_PROPAGATE;
            // An edit key acts on the page the queued refresh leaves: the selected tile or its neighbor may be gone.
            const edits = [Clutter.KEY_Delete, Clutter.KEY_BackSpace].includes(key) ||
                (event.get_state() & Clutter.ModifierType.CONTROL_MASK) &&
                [Clutter.KEY_Left, Clutter.KEY_Right, Clutter.KEY_space].includes(key);
            if (this._selected && edits && !this._editInput(this._selected))
                return Clutter.EVENT_STOP;
            if (this._selected && [Clutter.KEY_Delete, Clutter.KEY_BackSpace].includes(key)) {
                this.remove();
                return Clutter.EVENT_STOP;
            }
            if (this._selected && (event.get_state() & Clutter.ModifierType.CONTROL_MASK)) {
                if ([Clutter.KEY_Left, Clutter.KEY_Right].includes(key)) {
                    if (this._interactive()) {
                        this._change(() => {
                            const {order} = this._layout;
                            const id = this._selected;
                            const visible = tileId => this._previews.has(tileId);
                            const shown = order.filter(entry => visible(entry.id));
                            const index = shown.findIndex(entry => entry.id === id);
                            const after = key === Clutter.KEY_Right;
                            const anchor = index < 0 ? null : shown[index + (after ? 1 : -1)];
                            if (anchor)
                                this._layout.order = placeTile(order, id, {id: anchor.id, after}, visible);
                        });
                    }
                    return Clutter.EVENT_STOP;
                }
                if (key === Clutter.KEY_space) {
                    if (this._interactive())
                        this.resize();
                    return Clutter.EVENT_STOP;
                }
            }
            return Clutter.EVENT_PROPAGATE;
        }
        const drag = this._drag;
        if (!drag || drag.abandoned)
            return Clutter.EVENT_PROPAGATE;
        if (type === Clutter.EventType.BUTTON_PRESS || type === Clutter.EventType.TOUCH_BEGIN) {
            // One owner per gesture: any other press ends the drag and is spent doing so.
            this._rollbackDrag();
            if (this._interactive())
                this._restoreEditFocus();
            return Clutter.EVENT_STOP;
        }
        const motion = [Clutter.EventType.MOTION, Clutter.EventType.TOUCH_UPDATE].includes(type);
        const end = [Clutter.EventType.BUTTON_RELEASE, Clutter.EventType.TOUCH_END,
            Clutter.EventType.TOUCH_CANCEL].includes(type);
        if (!motion && !end)
            return Clutter.EVENT_PROPAGATE;
        if ((event.get_event_sequence()?.get_slot() ?? null) !== drag.slot || event.get_source_device() !== drag.device ||
            (type === Clutter.EventType.BUTTON_RELEASE && event.get_button() !== drag.button))
            return Clutter.EVENT_PROPAGATE;
        const {preview} = drag;
        // Whether a release removes the tile is decided by the card last painted, the one the user saw.
        const releasePoint = !end ? null : this._framePoint(drag.frame, ...event.get_coords());
        // A release commits what the queued refresh leaves, so that refresh runs first: tiles that arrived or left since
        // the last motion are then in the records, the previews and the drag's starting order, and the provisional order
        // no longer leans on a neighbor that is gone.
        if (!this._dragLive(drag) || type === Clutter.EventType.TOUCH_CANCEL ||
            (end && !(this._editInput(drag.id, drag.preview) && this._dragLive(drag)))) {
            this._rollbackDrag();
            return Clutter.EVENT_STOP;
        }
        const [x, y] = event.get_coords();
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        if (!end)
            drag.last = [x, y];
        drag.moved ||= Math.hypot(x - drag.x, y - drag.y) > 8 * scale;
        if (!drag.resize && drag.moved && !drag.ghost) {
            const [px, py] = preview.get_transformed_position();
            const [width, height] = preview.get_transformed_size();
            drag.offset = [drag.x - px, drag.y - py];
            drag.ghost = new Clutter.Clone({source: preview, width, height, opacity: 220});
            drag.ghost.connectObject('destroy', () => (drag.ghost = null), this);
            Main.uiGroup.add_child(drag.ghost);
        }
        drag.ghost?.set_position(x - drag.offset[0], y - drag.offset[1]);
        let outside = false;
        if (drag.resize) {
            const halfColumn = Math.max(0, this._current.allocation.get_width() - 46 * scale) / 8;
            if (!drag.size && (Math.abs(x - drag.x) > halfColumn || (end && !drag.moved))) {
                const entry = drag.before.find(tile => tile.id === drag.id);
                drag.size = entry?.size === 'small' ? 'wide' : 'small';
                this._placeDrag(drag);
            }
        } else if (drag.moved) {
            // Keep the tallest height until the drop: a reorder that saves a row must not leave the pointer outside.
            // The layout holds it as minimum and natural height; an actor's min_height alone can pass its natural height.
            const layout = this._current.layout_manager;
            layout.heldHeight = Math.max(layout.heldHeight ?? 0, layout.allocatedHeight ?? 0);
            const point = end ? releasePoint : this._framePoint(drag.frame, x, y);
            outside = point === null;
            if (!end)
                this._setDragOutside(drag, outside);
            const cell = this._dragCell(point, end, drag.frame);
            const anchor = cell && dropAnchor(drag.before, this._layout.order, drag.id, cell, id => this._previews.has(id));
            if (anchor) {
                drag.anchor = anchor;
                this._placeDrag(drag);
            }
        }
        // Rendering the provisional order can remove or replace the preview.
        if (!this._dragLive(drag)) {
            if (this._drag === drag && !drag.abandoned)
                this._rollbackDrag();
            return Clutter.EVENT_STOP;
        }
        if (end) {
            this._clearDrag();
            if (outside) {
                this._layout.order = drag.before;
                const index = this._current.get_children().indexOf(this._previews.get(drag.id));
                this.remove(drag.id);
                if (!this._interactive())
                    return Clutter.EVENT_STOP;
                const previews = this._layout.order.map(({id}) => this._previews.get(id)).filter(Boolean);
                const neighbor = previews[index] ?? previews.at(-1);
                (neighbor?._button ?? this._current).grab_key_focus();
            } else if (JSON.stringify(this._layout.order) !== JSON.stringify(drag.before)) {
                // Copy the entries: the live order shares them, and a later resize mutates them in place.
                this._history.push({order: drag.before.map(entry => ({...entry})), known: [...this._layout.known]});
                this._customized = true;
                this._scheduleWrite();
            }
            this._updateEditButton(this._undoButton, this._history.length > 0);
        }
        return Clutter.EVENT_STOP;
    }

    leave(animate = true) {
        if (!this._escapeKeys.size)
            this._removeEscapeFilter();
        if (this._dead)
            return;
        if (!this.editing) {
            if (!animate && this._gridState)
                this._parkPage();
            return;
        }
        this.editing = false;
        this._stopPaintWatch();
        this._rollbackDrag();
        this._scrollToId = null;
        this._closeReset();
        this._flush();
        if (animate && this._gridState && this._menu.isOpen)
            this._crossfade(false);
        else
            this._parkPage();
    }

    _parkPage() {
        if (!this._page || this._dead)
            return;
        this._cancelSource(this._mountId);
        this._mountId = 0;
        this._stopCrossfade();
        if (this._gridState) {
            const focus = this._menu.actor.get_stage()?.get_key_focus();
            const {scaleX, scaleY, pivot, opacity, visible, yAlign, yExpand, releaseStable} = this._gridState;
            this._grid.remove_all_transitions();
            this._grid.set_scale(scaleX, scaleY);
            this._grid.pivot_point = pivot;
            this._grid.opacity = opacity;
            this._grid.visible = visible;
            this._grid.y_align = yAlign;
            this._grid.y_expand = yExpand;
            if (this._menu.isOpen && visible && focus && this._page.contains(focus))
                this._focusFirstTile();
            this._page.hide();
            this._setOutgoing(null);
            this._slot.height = -1;
            this._slot.remove_clip();
            this._menu.actor.disconnectObject(this._eventTag);
            this._eventTag = null;
            releaseStable();
            this._gridState = null;
        }
        this._page.opacity = 255;
        this._page.set_scale(1, 1);
        this._rememberEditFocus(null);
        this._selected = null;
        this._history.length = 0;
        this._renderSelection();
        this._updateEditButton(this._undoButton, false);
        const adjustment = this._scroll.vadjustment;
        adjustment.value = adjustment.lower;
        this._animations.clear();
        const resetPlacement = actor => {
            actor.remove_transition('translation-x');
            actor.remove_transition('translation-y');
            actor.translation_x = 0;
            actor.translation_y = 0;
            actor._qsEditPosition = null;
        };
        for (const preview of this._previews.values())
            resetPlacement(preview);
        for (const {button} of this._catalogueEntries.values())
            resetPlacement(button);
        this._queuePageStyles();
        this._onLayoutSettled?.();
    }

    _disposePage() {
        if (!this._escapeKeys.size)
            this._removeEscapeFilter();
        this._rememberEditFocus(null);
        // When a stock ancestor is destroying its children it owns the mounted
        // page's teardown. A detached build still belongs to the editor.
        const parentDying = !this._slot || this._deadActors.has(this._menu.box) ||
            this._deadActors.has(this._menu.actor);
        if (this._page && !(parentDying && this._pageMounted) && !this._deadActors.has(this._page))
            this._page.destroy();
        this._releasePageIconScales?.();
        this._releasePageIconScales = null;
        this._page = null;
        this._pageMounted = false;
        this._pageStylePath = null;
        this._pageInvalid = false;
        this._pageBuild = null;
        this._catalogueEntries.clear();
        this._catalogueSignature = null;
        this._back = null;
        this._undoButton = null;
        this._removeButton = null;
        this._resetButton = null;
        this._scroll = null;
        this._body = null;
        this._current = null;
        this._available = null;
        this._previews.clear();
        this._animations.clear();
    }

    _onGridDestroyed(actor) {
        this._deadActors.add(actor);
        this._dead = true;
        this._outgoing = null;
        this._cancelWork();
        this._disposePage();
    }

    _cancelWork() {
        this._stopPaintWatch();
        this._removeEscapeFilter();
        this._tileIcons.clear();
        Main.layoutManager.disconnectObject(this);
        this._cancelDrag();
        if (this._eventTag && !this._deadActors.has(this._menu.actor))
            this._menu.actor.disconnectObject(this._eventTag);
        this._eventTag = null;
        for (const id of this._sources)
            GLib.source_remove(id);
        this._sources.clear();
        this._mountId = 0;
        for (const id of this._laters)
            global.compositor.get_laters().remove(id);
        this._laters.clear();
        this._applyLater = 0;
        this._reopenFocusLater = 0;
        this._stopCrossfade();
        this._closeReset();
    }

    _clearDrag() {
        if (this._drag?.outside && this._removeButton && !this._deadActors.has(this._removeButton))
            this._setRemoveHint(false);
        if (this._drag && this._current && !this._deadActors.has(this._page)) {
            const layout = this._current.layout_manager;
            if (layout.heldHeight) {
                layout.heldHeight = 0;
                layout.layout_changed();
            }
        }
        const drag = this._drag;
        if (drag?.hintLater && this._laters.delete(drag.hintLater))
            global.compositor.get_laters().remove(drag.hintLater);
        drag?.ghost?.destroy();
        this._drag = null;
    }

    _cancelDrag() {
        const drag = this._drag;
        this._clearDrag();
        if (!drag?.before)
            return false;
        this._layout.order = drag.before;
        return true;
    }

    _rollbackDrag() {
        if (this._cancelDrag()) {
            this._markPageDirty();
            this._apply();
        }
    }

    destroy() {
        if (!this._enabled)
            return;
        this._flush();
        this._flushSeen();
        if (!this._dead && !this._owner._gridDestroying) {
            // Finish an in-flight popup close before restoring/reparenting its
            // contents. Stock close also settles a popup whose isOpen is false.
            if (this._menu.actor.get_stage())
                this._menu.close({animate: false});
            this.leave(false);
        }
        const destroyed = this._dead || !!this._owner._gridDestroying;
        this._enabled = false;
        this._pageWanted = false;
        this._dead = destroyed;
        this._cancelWork();
        this._disposePage();
        this._settings.disconnectObject(this);
        this._menu.disconnectObject(this);
        if (this._completeDescriptor)
            Object.defineProperty(this._menu, '_completeAddItem', this._completeDescriptor);
        else
            delete this._menu._completeAddItem;
        for (const actor of [this._menu.actor, this._menu.box]) {
            if (!this._deadActors.has(actor))
                actor.disconnectObject(this);
        }
        if (!destroyed) {
            this._grid.disconnectObject(this);
            if (this._maxWidthDescriptor)
                Object.defineProperty(this._layoutManager, '_getMaxChildWidth', this._maxWidthDescriptor);
            else
                delete this._layoutManager._getMaxChildWidth;
        }
        for (const tile of this._owned.values()) {
            if (!this._deadActors.has(tile))
                tile.destroy();
        }
        this._owned.clear();
        for (const record of this._records.values()) {
            record.actor.disconnectObject(this);
            record.meta?.disconnectObject(this);
            this._unobserve(record);
        }
        if (destroyed || !this._slot) {
            this._uninstallSlot();
            this._gridState = null;
            this._records.clear();
            this._extraSettings.clear();
            return;
        }
        this._grid.layout_manager.nColumns = this._stockColumns;
        for (const record of this._records.values()) {
            this._small(record, false);
            this._setUnavailable(record, false);
            if (record.actor.get_parent() === this._grid) {
                this._grid.layout_manager.child_set_property(this._grid, record.actor, 'column-span', record.span);
            }
            this._setVisible(record, record.visible);
        }
        for (const [index, actor] of this._stockOrder.filter(a => a.get_parent() === this._grid).entries())
            this._grid.set_child_at_index(actor, index);
        this._uninstallSlot();
        this._extraSettings.clear();
    }
}
