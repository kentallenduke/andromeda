import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import {adjustAnimationTime} from 'resource:///org/gnome/shell/misc/animationUtils.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {QuickMenuToggle} from 'resource:///org/gnome/shell/ui/quickSettings.js';

import {holdStable, stable} from '../lib/a11y.js';
import {AXB35_POWER_UUID} from '../lib/panelOrder.js';
import {ICON_MOTIONS, paintIconFrame} from '../lib/qsIconMotion.js';
import {TILE_IDS} from '../lib/qsTiles.js';

const STOCK_INDICATORS = ['_network', '_bluetooth', '_rfkill', '_powerProfiles',
    '_doNotDisturb', '_darkMode', '_nightLight', '_autoRotate'];
const OWN_TILES = ['focus', 'keep-display-on', 'quick-share'];
const ICON_LAYOUT = ['x_align', 'y_align', 'x_expand', 'y_expand'];
const PROFILES = {'power-profile-power-saver-symbolic': 0,
    'power-profile-balanced-symbolic': 1, 'power-profile-performance-symbolic': 2};
const HANDOFF_WAIT = 250;

function stockName({gicon, name}) {
    return gicon instanceof Gio.ThemedIcon ? gicon.get_names()[0] : name;
}

function tileState({tile, id, client, stock, state}) {
    switch (id) {
    case 'bluetooth':
        if (!client?.active)
            return 0;
        return [...client._client.get_devices()].some(device => device.connected) ? 2 : 1;
    case 'nm-bluetooth':
        // A tether plays Bluetooth's Off/On motion; it has no connected icon (no dots).
        return tile.checked ? 1 : 0;
    case 'power-mode': {
        const name = stockName(stock);
        return Object.hasOwn(PROFILES, name) ? PROFILES[name] : state ?? 1;
    }
    default:
        return tile.checked ? 'on' : 'off';
    }
}

function tileIcon(tile) {
    if (tile.iconButton) {
        const child = tile.iconButton.child;
        return child instanceof St.Icon ? child : child?.get_first_child();
    }
    return (tile instanceof QuickMenuToggle ? tile._box.get_first_child() : tile)._icon;
}

function powerIndicatorIcon(actor) {
    if (actor instanceof St.Icon && actor.has_style_class_name('axb35-power-indicator-icon'))
        return actor;
    for (const child of actor.get_children()) {
        const icon = powerIndicatorIcon(child);
        if (icon)
            return icon;
    }
    return null;
}

const PowerIndicatorWrapper = GObject.registerClass({GTypeName: 'AndromedaPowerIndicatorWrapper'},
class PowerIndicatorWrapper extends St.Widget {
    vfunc_get_preferred_width(forHeight) {
        return this.get_first_child()?.get_preferred_width(forHeight) ?? [0, 0];
    }

    vfunc_get_preferred_height(forWidth) {
        return this.get_first_child()?.get_preferred_height(forWidth) ?? [0, 0];
    }
});

const IconMotionArea = GObject.registerClass({GTypeName: 'AndromedaQSIconMotionArea'},
class IconMotionArea extends St.DrawingArea {
    vfunc_allocate(box) {
        // Small tiles have no padding around their St.Icon. Leave the extra
        // paint room for waves without increasing the wrapper's preferred size.
        const size = 44 * St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const width = Math.max(size, box.get_width());
        const height = Math.max(size, box.get_height());
        const x = Math.round((box.x1 + box.x2 - width) / 2);
        const y = Math.round((box.y1 + box.y2 - height) / 2);
        super.vfunc_allocate(new Clutter.ActorBox({x1: x, y1: y, x2: x + width, y2: y + height}));
    }
});

class IconOverlay {
    constructor(icon, definition, queue, iconDestroyed, wrapperDestroyed,
        wrapper = new St.Widget({layout_manager: new Clutter.BinLayout()})) {
        this.icon = icon;
        this.definition = definition;
        this.textures = new Map();
        this._textureIcons = new WeakMap();
        this.parent = icon.get_parent();
        this.single = this.parent instanceof St.Bin;
        this.wrapper = stable(wrapper);
        this.area = stable(new IconMotionArea({x_expand: true, y_expand: true}));
        this.parent.connectObject('destroy', () => (this.parent = null), this);
        this.wrapper.connectObject('destroy', () => {
            if (this.icon?.get_parent() === this.wrapper)
                iconDestroyed?.();
            this.wrapper = null;
            wrapperDestroyed?.();
            this.destroy(true);
            queue();
        }, this);
        this.area.connectObject('repaint', () => this._paint(), 'destroy', () => {
            this.area = null;
            queue();
        }, this);
        this._queue = queue;
        icon.connectObject('destroy', () => {
            this.icon = null;
            iconDestroyed?.();
            queue();
        }, 'notify::mapped', () => {
            if (!icon.mapped)
                this.interrupted = true;
            queue();
        }, 'notify::gicon', queue, 'child-added', (_icon, child) => {
            // St keeps the old child until the requested texture can replace it.
            this._textureIcons.set(child, icon.gicon);
            if (this.frame)
                this._hideTexture(child);
            queue();
        }, this);
        // A texture already showing at attach never emits child-added; record it for the current icon.
        const shown = icon.get_first_child();
        if (shown)
            this._textureIcons.set(shown, icon.gicon);
        const align = () => {
            for (const property of ICON_LAYOUT)
                this.wrapper[property] = this.icon[property];
        };
        for (const property of ICON_LAYOUT)
            icon.connectObject(`notify::${property.replace('_', '-')}`, align, this);
        align();

        const index = this.parent.get_children().indexOf(icon);
        const release = holdStable(this.parent);
        if (this.single) {
            this.parent.child = null;
            this.parent.child = this.wrapper;
        } else {
            this.parent.remove_child(icon);
            this.parent.insert_child_at_index(this.wrapper, index);
        }
        this.wrapper.add_child(icon);
        this.wrapper.add_child(this.area);
        release();
    }

    play(from, to, fromVariant, toVariant, targetIcon) {
        const ms = this.definition.duration(to, from);
        const duration = Math.round(adjustAnimationTime(ms));
        if (duration <= 0)
            return;
        const node = this.icon.get_theme_node();
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const size = this.icon.icon_size > 0 ? this.icon.icon_size * scale : node.get_length('icon-size');
        const {red, green, blue, alpha} = node.get_foreground_color();
        this.frame = {from, to, fromVariant, toVariant, targetIcon, ms, t: 0, size: Math.round(size || 16 * scale),
            color: [red / 255, green / 255, blue / 255, alpha / 255]};
        for (const child of this.icon.get_children())
            this._hideTexture(child);
        this.area.queue_repaint();

        this.timeline = new Clutter.Timeline({actor: this.area, duration});
        this.timeline.connectObject('new-frame', (_timeline, elapsed) => {
            this.frame.t = Math.min(ms, elapsed / duration * ms);
            this.area?.queue_repaint();
        }, 'completed', () => {
            this.frame.t = ms;
            this.finished = true;
            this.area?.queue_repaint();
            this._handoffTimer = GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, HANDOFF_WAIT, () => {
                this._handoffTimer = 0;
                this._queue();
            });
            this._queue();
        }, this);
        this.timeline.start();
    }

    updateTarget(toVariant, targetIcon) {
        if (!this.frame)
            return;
        this.frame.toVariant = toVariant;
        this.frame.targetIcon = targetIcon;
        this.area?.queue_repaint();
    }

    updateRest() {
        if (!this.finished)
            return;
        // St can still be displaying the child from an earlier request.
        if (this._handoffTimer) {
            const child = this.icon?.get_first_child();
            if (!child?.content || !this._textureIcons.get(child)?.equal(this.frame.targetIcon))
                return;
        }
        this.stop();
    }

    _hideTexture(child) {
        if (this.textures.has(child))
            return;
        const hide = () => {
            if (child.opacity)
                child.opacity = 0;
        };
        const owner = {};
        this.textures.set(child, owner);
        child.connectObject('destroy', () => this.textures.delete(child),
            'notify::opacity', hide, 'notify::content', this._queue, owner);
        hide();
    }

    _paint() {
        const cr = this.area.get_context();
        try {
            if (!this.frame)
                return;
            const [width, height] = this.area.get_surface_size();
            const {size, color} = this.frame;
            cr.translate(Math.round((width - size) / 2), Math.round((height - size) / 2));
            cr.scale(size / 16, size / 16);
            if (this.definition.clip) {
                cr.rectangle(0, 0, 16, 16);
                cr.clip();
            }
            cr.setSourceRGBA(...color);
            paintIconFrame(cr, this.definition, this.frame);
        } finally {
            cr.$dispose();
        }
    }

    stop(restore = true) {
        if (this._handoffTimer) {
            GLib.Source.remove(this._handoffTimer);
            this._handoffTimer = 0;
        }
        if (!this.timeline)
            return;
        this.timeline.disconnectObject(this);
        this.timeline.stop();
        this.timeline = null;
        this.finished = false;
        this.frame = null;
        for (const [child, owner] of this.textures) {
            child.disconnectObject(owner);
            if (restore)
                child.opacity = 255;
        }
        if (restore)
            this.area?.queue_repaint();
        this.textures.clear();
    }

    destroy(dying = false) {
        this.stop(!dying);
        this.icon?.disconnectObject(this);
        this.area?.disconnectObject(this);
        this.wrapper?.disconnectObject(this);
        this.parent?.disconnectObject(this);
        if (dying)
            return;
        if (this.icon && this.wrapper && this.parent &&
            this.icon.get_parent() === this.wrapper && this.wrapper.get_parent() === this.parent) {
            const release = holdStable(this.parent);
            this.wrapper.remove_child(this.icon);
            if (this.single) {
                this.parent.child = this.icon;
            } else {
                const index = this.parent.get_children().indexOf(this.wrapper);
                this.parent.remove_child(this.wrapper);
                this.parent.insert_child_at_index(this.icon, index);
            }
            release();
        }
        this.wrapper?.destroy();
    }
}

export class QSIconMotionFeature {
    constructor(extension) {
        this._extension = extension;
    }

    enable() {
        this._panel = Main.panel.statusArea.quickSettings;
        this._menu = this._panel.menu;
        this._records = new Map();
        this._deadTiles = new WeakSet();
        this._deadIcons = new WeakSet();
        this._deadPowerButtons = new WeakSet();
        this._icons = new Map();
        this._enabled = true;
        this._motion = St.Settings.get();
        const queue = () => this.queueSync();
        this._menu._grid.connectObject('child-added', queue, 'child-removed', queue,
            'notify::opacity', queue, 'destroy', () => this._disable(true), this);
        this._menu.connectObject('open-state-changed', queue, 'menu-closed', queue, this);
        this._motion.connectObject('notify::enable-animations', queue, 'notify::reduced-motion', queue, this);
        this._rightBox = Main.panel._rightBox;
        this._rightBox.connectObject('child-added', queue, 'child-removed', queue, 'destroy', () => {
            this._rightBox = null;
        }, this);
        this.queueSync();
    }

    queueSync() {
        if (!this._enabled || this._idle)
            return;
        // Stock writes checked, icon and device state through separate bindings.
        // Apply once after those bindings and outside map/unmap.
        this._idle = GLib.idle_add_once(GLib.PRIORITY_HIGH_IDLE, () => {
            this._idle = 0;
            this._sync();
        });
    }

    get _quickSettings() {
        return this._extension._features.get('quick-settings');
    }

    get _shadeClosing() {
        return this._quickSettings?._shadeReveal?.closing;
    }

    _sync() {
        this._syncPowerIndicator();
        if (this._shadeClosing) {
            // The shade keeps isOpen set until its reverse finishes.
            for (const record of this._records.values())
                record.play = false;
            return;
        }
        if (!this._menu.isOpen && this._menu._boxPointer.mapped) {
            // Closing still owns the actor tree. Resume cleanup after menu-closed.
            for (const record of this._records.values()) {
                record.play = false;
                for (const view of record.views.values()) {
                    view.timeline?.pause();
                    view.interrupted = true;
                }
            }
            return;
        }
        for (const key of STOCK_INDICATORS) {
            for (const tile of this._panel[key]?.quickSettingsItems ?? [])
                this._watch(tile, TILE_IDS[tile.constructor.name]);
        }
        for (const id of OWN_TILES) {
            const tile = this._extension._features.get(id)?._tile;
            if (tile)
                this._watch(tile, id);
        }
        for (const [id, tile] of this._quickSettings?._edit?._owned ?? [])
            this._watch(tile, id);

        const nightLight = this._quickSettings?._nightLight;
        for (const record of this._records.values()) {
            for (const [icon, view] of record.views) {
                if (!view.icon || !view.area) {
                    record.views.delete(icon);
                    view.destroy();
                }
            }
            this._addView(record, tileIcon(record.tile));
            if (nightLight?.toggle === record.tile)
                this._addView(record, nightLight.icon);
            this._syncTile(record);
        }
    }

    _syncPowerIndicator() {
        const button = Main.panel.statusArea[AXB35_POWER_UUID];
        const container = button && !this._deadPowerButtons.has(button) ? button.container : null;
        const present = this._rightBox?.get_children().includes(container);
        let record = this._powerRecord;
        if (record && (!present || record.button !== button || !record.icon || !record.view.wrapper || !record.view.area)) {
            this._dropPowerIndicator();
            record = null;
        }
        if (!record) {
            const icon = present ? powerIndicatorIcon(button) : null;
            if (!icon)
                return;
            record = this._watchPowerIndicator(button, container, icon);
        }

        const {icon, view, state: from} = record;
        const {definition} = view;
        const to = Object.hasOwn(PROFILES, record.stockName) ? PROFILES[record.stockName] : null;
        const canPlay = !view.interrupted && icon.mapped && icon.get_paint_opacity() > 0 &&
            this._motion.enable_animations && this._motion.reducedMotion !== St.ReducedMotion.REDUCE;
        const changed = from !== to;
        record.state = to;
        view.interrupted = false;
        if (changed || !canPlay || to === null)
            view.stop();
        if (to === null)
            return;

        const variant = definition.variant(to);
        const target = this._getIcon(definition.icon(to, variant));
        record.owned = target;
        if (!icon.gicon?.equal(target)) {
            record.writing = true;
            try {
                icon.gicon = target;
            } finally {
                record.writing = false;
            }
        }
        if (changed && from !== null && canPlay)
            view.play(from, to, definition.variant(from), variant, target);
        view.updateRest();
    }

    _watchPowerIndicator(button, container, icon) {
        const queue = () => this.queueSync();
        const wrapper = new PowerIndicatorWrapper({
            style_class: 'andromeda-icon-motion-wrapper', layout_manager: new Clutter.BinLayout()});
        const view = new IconOverlay(icon, ICON_MOTIONS['power-mode'], queue, null, null, wrapper);
        const readName = () => stockName({gicon: icon.gicon, name: icon.icon_name});
        const record = {button, container, icon, view, stockName: readName(), state: null};
        this._powerRecord = record;

        icon.connectObject('notify::gicon', () => {
            if (!record.writing)
                record.stockName = readName();
        }, 'destroy', () => {
            record.icon = null;
        }, record);
        container.connectObject('notify::opacity', queue, 'destroy', () => {
            record.container = null;
        }, record);
        button.connectObject('destroy', () => {
            // The overlay's own destroy handlers clean up playback as the actor tree dies.
            this._deadPowerButtons.add(button);
            this._powerRecord = null;
            queue();
        }, record);
        return record;
    }

    _dropPowerIndicator() {
        const record = this._powerRecord;
        this._powerRecord = null;
        if (!record)
            return;
        const {button, container, icon, view} = record;
        button.disconnectObject(record);
        container?.disconnectObject(record);
        icon?.disconnectObject(record);
        if (record.owned && icon?.gicon?.equal(record.owned))
            icon.icon_name = record.stockName;
        if (view.wrapper)
            view.destroy();
    }

    _watch(tile, id) {
        const definition = ICON_MOTIONS[id];
        if (!definition || this._records.has(tile) || this._deadTiles.has(tile))
            return;
        const client = id === 'bluetooth' ? tile._client : null;
        const record = {tile, id, client, definition, views: new Map(),
            stock: {gicon: tile.gicon, name: tile.icon_name}};
        record.state = tileState(record);
        record.variant = definition.variant(record.state, stockName(record.stock));
        this._records.set(tile, record);
        const queueState = () => {
            if ([...record.views.values()].some(view => this._canPlay(view)))
                record.play = true;
            this.queueSync();
        };
        const iconChanged = property => {
            if (record.writing)
                return;
            if (property === 'name' && tile instanceof QuickMenuToggle)
                record.stock = {gicon: null, name: tile.icon_name};
            else if (!record.owned || !tile.gicon || !record.owned.equal(tile.gicon))
                record.stock = {gicon: tile.gicon, name: tile.icon_name};
            queueState();
        };
        tile.connectObject('notify::checked', queueState,
            'notify::icon-name', () => iconChanged('name'),
            'notify::gicon', () => iconChanged('gicon'),
            'destroy', () => {
                this._deadTiles.add(tile);
                this._drop(record, true);
            }, record);
        client?.connectObject('notify::active', queueState, 'devices-changed', queueState, record);
    }

    _addView(record, icon) {
        if (!(icon instanceof St.Icon) || this._deadIcons.has(icon) ||
            record.views.has(icon) || !icon.get_parent())
            return;
        const view = new IconOverlay(icon, record.definition, () => this.queueSync(),
            () => this._deadIcons.add(icon), () => record.views.delete(icon));
        record.views.set(icon, view);
    }

    _canPlay(view) {
        return view.icon?.mapped && view.icon.get_paint_opacity() > 0 &&
            this._menu.isOpen && !this._shadeClosing && !this._quickSettings?._edit?.editing &&
            this._motion.enable_animations && this._motion.reducedMotion !== St.ReducedMotion.REDUCE;
    }

    _syncTile(record) {
        const {definition, state: from, variant: fromVariant} = record;
        const to = tileState(record);
        const toVariant = definition.variant(to, stockName(record.stock));
        record.state = to;
        record.variant = toVariant;
        const targetIcon = this._applyIcon(record);

        const changed = from !== to;
        for (const view of record.views.values()) {
            const canPlay = !view.interrupted && this._canPlay(view);
            view.interrupted = false;
            if (changed || !canPlay || toVariant === null)
                view.stop();
            if (changed && canPlay && record.play && fromVariant !== null && toVariant !== null)
                view.play(from, to, fromVariant, toVariant, targetIcon);
            else if (fromVariant !== toVariant)
                view.updateTarget(toVariant, targetIcon);
            view.updateRest();
        }
        record.play = false;
    }

    _applyIcon(record) {
        if (record.variant === null) {
            this._restoreIcon(record, true);
            return null;
        }
        const name = record.definition.icon(record.state, record.variant);
        const gicon = this._getIcon(name);
        const {tile} = record;
        const icon = tileIcon(tile);
        record.owned = gicon;
        record.stockNameAsGicon = null;
        if (tile.gicon && gicon.equal(tile.gicon) && icon && !this._deadIcons.has(icon) &&
            icon.gicon && gicon.equal(icon.gicon))
            return gicon;
        record.writing = true;
        try {
            if (tile.gicon && gicon.equal(tile.gicon))
                tile.notify('gicon');
            else
                tile.gicon = gicon;
        } finally {
            record.writing = false;
        }
        return gicon;
    }

    _getIcon(name) {
        let gicon = this._icons.get(name);
        if (!gicon) {
            gicon = new Gio.FileIcon({file: Gio.File.new_for_path(`${this._extension.path}/icons/${name}.svg`)});
            this._icons.set(name, gicon);
        }
        return gicon;
    }

    _restoreIcon(record, passThrough = false) {
        const {tile, stock} = record;
        if (!record.owned && (!record.stockNameAsGicon ||
            (passThrough && !stock.gicon && record.stockNameAsGicon === stock.name)))
            return;
        record.writing = true;
        try {
            if (passThrough && tile instanceof QuickMenuToggle) {
                // A null gicon clears the inner St.Icon and its visible texture.
                // Request the stock glyph directly so St can replace it when ready.
                record.stockNameAsGicon = stock.gicon ? null : stock.name;
                const gicon = stock.gicon ?? Gio.ThemedIcon.new_with_default_fallbacks(stock.name);
                if (!tile.gicon || !gicon.equal(tile.gicon))
                    tile.gicon = gicon;
            } else if (tile instanceof QuickMenuToggle) {
                if (stock.gicon) {
                    tile.icon_name = stock.name;
                    tile.gicon = stock.gicon;
                } else {
                    tile.gicon = null;
                    tile.icon_name = stock.name;
                }
                tile.notify(stock.gicon ? 'gicon' : 'icon-name');
            } else if (stock.gicon || !stock.name) {
                tile.gicon = stock.gicon;
            } else {
                tile.icon_name = stock.name;
            }
        } finally {
            record.owned = null;
            record.writing = false;
        }
    }

    _drop(record, dying = false, gridDying = false) {
        this._records.delete(record.tile);
        record.client?.disconnectObject(record);
        if (!this._deadTiles.has(record.tile))
            record.tile.disconnectObject(record);
        for (const view of record.views.values())
            view.destroy(dying || (gridDying && view.wrapper && this._menu._grid.contains(view.wrapper)));
        record.views.clear();
        if (!dying)
            this._restoreIcon(record);
    }

    disable() {
        this._disable(false);
    }

    _disable(gridDying) {
        if (!this._enabled)
            return;
        this._enabled = false;
        if (this._idle)
            GLib.Source.remove(this._idle);
        this._idle = 0;
        this._menu._grid.disconnectObject(this);
        this._menu.disconnectObject(this);
        this._motion.disconnectObject(this);
        this._rightBox?.disconnectObject(this);
        this._rightBox = null;
        this._dropPowerIndicator();
        if (!gridDying && (this._shadeClosing || (!this._menu.isOpen && this._menu._boxPointer.mapped)))
            // disable() runs outside any unmap callback; finish now so no actor is restored under the shade.
            this._menu.close({animate: false, deferForUnmap: false});
        for (const record of this._records.values())
            this._drop(record, gridDying && this._menu._grid.contains(record.tile), gridDying);
        this._icons.clear();
    }
}
