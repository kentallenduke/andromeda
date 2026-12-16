import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Graphene from 'gi://Graphene';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import {PopupAnimation} from 'resource:///org/gnome/shell/ui/boxpointer.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {DeskSheet} from './deskSwitcher.js';
import {isDisposed} from '../lib/a11y.js';
import {muteBoxPointer} from '../lib/boxPointerInput.js';
import {PopupAnchor} from '../lib/popupAnchor.js';
import {cancelAnchoredPopupMotion, closeAnchoredPopup, openAnchoredPopup} from '../lib/popupMotion.js';
import {addSoftShadow} from '../lib/softShadow.js';
import {taskbarEdge} from '../lib/taskbarGeometry.js';

const unit = () => St.ThemeContext.get_for_stage(global.stage).scale_factor;
const TASKBAR_MENU_GAP = 8;

function stageBounds(actor) {
    // Relative transforms use the stored allocation even while layout is pending.
    const {x1, y1, x2, y2} = actor.allocation;
    const width = x2 - x1;
    const project = (x, y) => actor.apply_relative_transform_to_point(global.stage, new Graphene.Point3D({x, y, z: 0}));
    const {x: left} = project(0, 0);
    const {x: right, y: bottom} = project(width, y2 - y1);
    return {left, right, bottom};
}

function taskbarPillCenter(actor, edge) {
    const {x1, y1, x2, y2} = actor.allocation;
    const x = (x2 - x1) / 2;
    const y = (y2 - y1) / 2;
    if (!Number.isFinite(x) || !Number.isFinite(y))
        return NaN;
    const center = actor.apply_relative_transform_to_point(global.stage, new Graphene.Point3D({x, y, z: 0}));
    return edge === 'bottom' ? center.x : center.y;
}

export class DeskLabelFeature {
    constructor(extension, settings) {
        this._extension = extension;
        this._settings = settings;
        this._menuOpenCallbacks = new Set();
    }

    enable() {
        this._enabled = true;
        this._desks = this._extension._features.get('desks');
        this._taskbarAnchor = new PopupAnchor();
        this._activities = Main.panel.statusArea.activities.container;
        this._activitiesVisible = this._activities.visible;
        this._hidActivities = false;
        this._panel = new PanelMenu.Button(0.0, 'Desk');
        this._panel.container.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._panel.container.hide();
        this._panel._keyController.set_enabled(false);
        const menu = this._panel.menu;
        this._installTaskbarPopup(menu._boxPointer);
        menu.setSourceAlignment(this._rtl() ? 1 : 0);
        menu._keyController.set_enabled(false);
        menu.actor.add_style_class_name('andromeda-desk-label-popup');
        menu.box.add_style_class_name('andromeda-desk-label-menu');
        menu.box.add_style_class_name('andromeda-desk-label-menu-editable');
        addSoftShadow(menu.box, {radius: 28});
        // PopupMenu refuses to open an empty menu. Only this empty host survives
        // a close; all cards, clones and sheet subscriptions are made on open.
        this._row = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false,
            style_class: 'andromeda-desk-label-row'});
        this._row.add_accessible_state(Atk.StateType.HORIZONTAL);
        menu.addMenuItem(this._row);
        // Install before PopupMenuManager's CAPTURE controller, which consumes
        // Escape. The sheet handles Escape and returns focus to the pill.
        this._menuKeys = new Clutter.KeyController();
        this._menuKeys.connectObject('key-press', controller => {
            const [, pressed, latched] = controller.get_state();
            return this._menuKey(controller.get_key()[1], pressed | latched);
        }, this);
        menu.actor.add_action_full('andromeda-desk-label-keys', Clutter.EventPhase.CAPTURE, this._menuKeys);
        menu.connectObject('open-state-changed', (_menu, open) => {
            this._menuChanged(open);
            for (const callback of this._menuOpenCallbacks) {
                try {
                    callback(open);
                } catch (error) {
                    logError(error);
                }
            }
        }, 'menu-closed', () => this._destroyClosingSheet(), this);
        this._tooltip = new St.Label({style_class: 'andromeda-tray-tooltip', visible: false});
        this._tooltip.add_accessible_state(Atk.StateType.HORIZONTAL);
        Main.layoutManager.addTopChrome(this._tooltip);
        // Keep the stock menu grab without inserting the owner into a panel box.
        Main.panel.menuManager.addMenu(menu);
        // Run after stock updates the panel for the session.
        Main.sessionMode.connectObject('updated', () => this._queueUpdate(), this);
        this._settings.connectObject('changed::taskbar-enabled', () => this._queueUpdate(), this);
        Main.layoutManager.connectObject('monitors-changed', () => this._queueUpdate(), this);
        this._update();
    }

    get menuOpen() {
        return this._panel?.menu.isOpen === true;
    }

    get taskbarAnchored() {
        return Boolean(this._taskbarAnchor?.anchor);
    }

    onMenuOpenChanged(callback) {
        this._menuOpenCallbacks.add(callback);
        return () => this._menuOpenCallbacks.delete(callback);
    }

    _installTaskbarPopup(pointer) {
        const injections = this._menuInjections = new InjectionManager();
        const taskbar = () => this._menuInjections === injections && this.taskbarAnchored;
        const {x, y} = pointer.pivot_point;
        const reset = () => {
            pointer.opacity = 255;
            pointer.set_scale(1, 1);
            pointer.set_pivot_point(x, y);
        };
        const edge = () => this._taskbarPlacement.edge;
        // Keep PopupMenu's grab, focus and state signals. Only replace the
        // BoxPointer's placement and motion while the pill owns the menu.
        // stock: ui/boxpointer.js BoxPointer
        injections.overrideMethod(pointer, '_reposition', original => box => {
            if (taskbar())
                this._positionTaskbarPopup(box);
            else
                original.call(pointer, box);
        });
        // stock: ui/boxpointer.js BoxPointer
        injections.overrideMethod(pointer, '_updateFlip', original => box => {
            if (!taskbar())
                original.call(pointer, box);
        });
        // stock: ui/boxpointer.js BoxPointer
        injections.overrideMethod(pointer, 'open', original => (animation, onComplete) => {
            // The anchor can be restored by open-state-changed before stock opens the pointer.
            const cancelled = this._menuInjections === injections && cancelAnchoredPopupMotion(pointer);
            if (!taskbar()) {
                if (cancelled)
                    reset();
                return original.call(pointer, animation, onComplete);
            }
            pointer.remove_all_transitions();
            reset();
            original.call(pointer, PopupAnimation.NONE);
            if (animation === PopupAnimation.NONE) {
                onComplete?.();
            } else {
                openAnchoredPopup(pointer, edge(), () => {
                    reset();
                    onComplete?.();
                }, () => !this._focusOnOpen && pointer.has_allocation() &&
                    this._sheet._scrollArrows.every(({button}) => button.has_allocation()));
            }
        });
        // stock: ui/boxpointer.js BoxPointer
        injections.overrideMethod(pointer, 'close', original => (animation, onComplete) => {
            if (!taskbar())
                return original.call(pointer, animation, onComplete);
            const finish = () => {
                reset();
                onComplete?.();
            };
            if (animation === PopupAnimation.NONE)
                return original.call(pointer, animation, finish);
            // Match BoxPointer's input gating while PopupMenu releases its grab.
            muteBoxPointer(pointer);
            closeAnchoredPopup(pointer, edge(), finish, true);
        });
    }

    _positionTaskbarPopup(box) {
        const {rect, monitor, edge, center} = this._taskbarPlacement;
        const area = Main.layoutManager.getWorkAreaForMonitor(monitor.index);
        const gap = TASKBAR_MENU_GAP * unit();
        const [width, height] = box.get_size();
        // The pointer is in uiGroup. Use its actual allocated size to keep the
        // facing edge fixed as the cards change size, including while it fades.
        const x = edge === 'bottom'
            ? Math.max(area.x, Math.min(center - width / 2, area.x + area.width - width))
            : edge === 'left' ? rect.x + rect.width + gap : rect.x - gap - width;
        const y = edge === 'bottom' ? rect.y - gap - height
            : Math.max(area.y, Math.min(center - height / 2, area.y + area.height - height));
        box.set_origin(Math.round(x), Math.round(y));
    }

    _queueTaskbarPopupPosition() {
        if (this._taskbarPositionIdle || !this._enabled)
            return;
        this._taskbarPositionIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._taskbarPositionIdle = 0;
            const anchor = this._taskbarAnchor?.anchor;
            if (this.menuOpen && !isDisposed(anchor) && anchor.mapped) {
                const placement = this._taskbarPlacement;
                const center = taskbarPillCenter(anchor, placement.edge);
                if (Number.isFinite(center) && center !== placement.center) {
                    placement.center = center;
                    this._panel.menu._boxPointer.queue_relayout();
                }
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    openForTips() {
        if (!this._enabled)
            return false;
        if (this.menuOpen)
            return true;
        const monitor = global.display.get_current_monitor();
        const bar = this._extension._features.get('taskbar')?.getBarActor(monitor);
        return bar?.deskPill?.openForTips() ?? false;
    }

    openMenuFrom(anchorActor, monitorIndex) {
        if (!this._enabled || !this._settings.get_boolean('taskbar-enabled'))
            return;
        if (this.menuOpen) {
            this._panel.menu.close();
            return;
        }
        const monitor = Main.layoutManager.monitors[monitorIndex];
        const rect = this._extension._features.get('taskbar')?.getBarRect(monitorIndex);
        if (!monitor || !rect || !anchorActor.mapped)
            return;
        const edge = taskbarEdge(this._settings);
        // Only the along-bar coordinate comes from the pill. Autohide moves
        // the bar across that axis, away from its resting allocation.
        const center = taskbarPillCenter(anchorActor, edge);
        if (!Number.isFinite(center))
            return;
        this._taskbarPlacement = {rect, monitor, edge, center};
        // Escape gives focus back to the pill only when the menu was opened from the keyboard.
        this._taskbarKeyOpened = anchorActor.has_key_focus?.() ?? false;
        // The menu opens away from the screen edge the taskbar sits on.
        const arrowSide = {bottom: St.Side.BOTTOM, left: St.Side.LEFT, right: St.Side.RIGHT}[edge];
        this._taskbarAnchor.openOn(this._panel, anchorActor, monitorIndex, {arrowSide});
    }

    // Close the menu held by this pill, optionally animating while the anchor is still mapped.
    closeMenuFrom(anchorActor, {animate = false} = {}) {
        if (this._taskbarAnchor?.anchor !== anchorActor)
            return;
        if (animate && this.menuOpen)
            this._panel.menu.close();
        else
            this._taskbarAnchor.reset();
    }

    _rtl() {
        return this._panel.get_text_direction() === Clutter.TextDirection.RTL;
    }

    _restoreActivities() {
        // Stock retains ownership and the original sibling position throughout.
        this._activities.visible = this._activitiesVisible && Main.sessionMode.panel.left.includes('activities');
        this._hidActivities = false;
    }

    _queueUpdate() {
        if (this._idle || !this._enabled)
            return;
        this._idle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._idle = 0;
            this._update();
            return GLib.SOURCE_REMOVE;
        });
    }

    _update() {
        if (this._settings.get_boolean('taskbar-enabled')) {
            if (this._activities.visible) {
                Main.panel.statusArea.activities.menu.close({animate: false});
                this._activities.hide();
                this._hidActivities = true;
            }
        } else {
            this._taskbarAnchor.reset();
            if (this._hidActivities)
                this._restoreActivities();
        }
        const taskbarAnchor = this._taskbarAnchor?.anchor;
        // Let a closing menu fade at its stored position until PopupAnchor releases the anchor.
        if (this.menuOpen && taskbarAnchor && (isDisposed(taskbarAnchor) || !taskbarAnchor.mapped ||
            Main.layoutManager.monitors[this._taskbarPlacement.monitor.index] !== this._taskbarPlacement.monitor))
            this._taskbarAnchor.reset();
        if (this._focusOnOpen && this._sheet) {
            this._focusOnOpen = false;
            // The sheet can receive input before this idle runs. Move focus
            // off the menu itself only, so a New desk rename keeps its entry.
            if (global.stage.get_key_focus() === this._panel.menu.actor)
                this._sheet.focusCard(global.workspace_manager.get_active_workspace_index());
        }
    }

    _menuChanged(open) {
        const source = open ? this._panel.menu.sourceActor : this._menuSource;
        this._menuSource = open ? source : null;
        this._hideTooltip();
        if (!open) {
            if (this._taskbarPositionIdle)
                GLib.source_remove(this._taskbarPositionIdle);
            this._taskbarPositionIdle = 0;
            for (const actor of this._taskbarPositionActors) {
                if (!isDisposed(actor))
                    actor.disconnectObject(this);
            }
            this._taskbarPositionActors = null;
            // Closing by a click outside or the pill is focus loss: keep the typed
            // name. Escape has already cancelled it; disable() cancels (not enabled).
            if (this._enabled && this._sheet?._editing)
                this._sheet._finishRename(true);
            const sheet = this._sheet;
            this._sheet = null;
            if (sheet && this._panel.menu._boxPointer.visible) {
                // Stock releases the grab before the fade finishes. Keep the cards
                // painted through that fade with their editing input turned off.
                this._closingSheet = sheet;
                sheet.stopMenuInput();
            } else {
                sheet?.destroy();
            }
            this._focusOnOpen = false;
            if (this._focusChipOnClose && !this._focusIdle) {
                this._focusIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                    this._focusIdle = 0;
                    if (this._enabled && !isDisposed(source) && source.mapped)
                        source.grab_key_focus();
                    return GLib.SOURCE_REMOVE;
                });
            }
            this._focusChipOnClose = false;
            return;
        }
        this._destroyClosingSheet();
        const placement = this._taskbarPlacement;
        const {monitor, edge, rect} = placement;
        const monitorIndex = monitor.index;
        source.connectObject('notify::mapped', () => this._queueUpdate(),
            'destroy', () => this._queueUpdate(), this);
        // The slot and row can move while the pill's own box stays put.
        this._taskbarPositionActors = [];
        const translation = edge === 'bottom' ? 'notify::translation-x' : 'notify::translation-y';
        const queuePosition = () => this._queueTaskbarPopupPosition();
        for (let actor = source; actor && actor !== global.stage; actor = actor.get_parent()) {
            actor.connectObject('notify::allocation', queuePosition, translation, queuePosition, this);
            this._taskbarPositionActors.push(actor);
        }
        this._sheet = new DeskSheet(this, this._row, {
            editable: true,
            monitorIndex,
            sourceActor: source,
            sourceAnchor: () => {
                const center = taskbarPillCenter(source, edge);
                return edge === 'bottom' ? [center, rect.y] : [edge === 'left' ? rect.x + rect.width : rect.x, center];
            },
            get maxWidth() {
                if (edge === 'bottom')
                    return undefined;
                const {x, width} = Main.layoutManager.getWorkAreaForMonitor(monitorIndex);
                const available = edge === 'left' ? x + width - rect.x - rect.width : rect.x - x;
                return Math.max(0, Math.min(width, available - TASKBAR_MENU_GAP * unit()));
            },
            activate: workspace => {
                workspace.activate(global.get_current_time());
                this._panel.menu.close();
            },
            tooltip: (button, text) => this._showTooltip(button, text && button.hover ? text : ''),
        });
        this._row.add_child(this._sheet.actor);
        this._sheet.update(global.workspace_manager.get_active_workspace_index());
        this._focusOnOpen = true;
        this._queueUpdate();
    }

    _destroyClosingSheet() {
        this._closingSheet?.destroy();
        this._closingSheet = null;
    }

    _menuKey(key, state = 0) {
        if (!this._sheet)
            return Clutter.EVENT_PROPAGATE;
        if (this._sheet.editKey(key, state) === Clutter.EVENT_STOP)
            return Clutter.EVENT_STOP;
        if (this._sheet._editing)
            return Clutter.EVENT_PROPAGATE;
        if (key === Clutter.KEY_Escape) {
            // PopupMenuManager's grab release restores the focus saved at open,
            // after open-state-changed; focus the pill once that has happened.
            this._focusChipOnClose = this._taskbarKeyOpened;
            this._panel.menu.close();
            return Clutter.EVENT_STOP;
        }
        const cards = [...this._sheet.items, this._sheet.newDesk];
        const focus = global.stage.get_key_focus();
        const current = focus ? cards.findIndex(item => item.column.contains(focus)) : -1;
        if ([Clutter.KEY_Left, Clutter.KEY_Right, Clutter.KEY_Down].includes(key)) {
            const delta = key === Clutter.KEY_Down ? 0 :
                (key === Clutter.KEY_Left ? -1 : 1) * (this._rtl() ? -1 : 1);
            this._sheet.focusCard(current < 0 ? this._sheet.active : current + delta);
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _showTooltip(actor, text) {
        this._hideTooltip();
        if (!text)
            return;
        this._tooltipOwner = actor;
        this._tooltipDestroyId = actor.connect('destroy', () => this._hideTooltip());
        this._tooltipId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 500, () => {
            this._tooltipId = 0;
            if (!this._enabled || !actor.hover) {
                this._hideTooltip();
                return GLib.SOURCE_REMOVE;
            }
            this._tooltip.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            this._tooltip.text = text;
            const {left, right, bottom} = stageBounds(actor);
            const tooltipWidth = this._tooltip.get_preferred_width(-1)[1];
            this._tooltip.set_position(Math.round(Math.max(0, Math.min(global.stage.width - tooltipWidth,
                (left + right - tooltipWidth) / 2))), Math.round(bottom + 8 * unit()));
            Main.layoutManager.uiGroup.set_child_above_sibling(this._tooltip, null);
            this._tooltip.show();
            return GLib.SOURCE_REMOVE;
        });
    }

    _hideTooltip() {
        if (this._tooltipId)
            GLib.source_remove(this._tooltipId);
        this._tooltipId = 0;
        if (this._tooltipOwner)
            this._tooltipOwner.disconnect(this._tooltipDestroyId);
        this._tooltipDestroyId = 0;
        this._tooltipOwner = null;
        this._tooltip?.hide();
    }

    disable() {
        this._enabled = false;
        this._taskbarAnchor.reset();
        this._taskbarAnchor = null;
        this._taskbarPlacement = null;
        this._menuInjections.clear();
        this._menuInjections = null;
        this._sheet?.destroy();
        this._sheet = null;
        this._destroyClosingSheet();
        if (this._idle)
            GLib.source_remove(this._idle);
        this._idle = 0;
        if (this._focusIdle)
            GLib.source_remove(this._focusIdle);
        this._focusIdle = 0;
        if (this._taskbarPositionIdle)
            GLib.source_remove(this._taskbarPositionIdle);
        this._taskbarPositionIdle = 0;
        for (const actor of this._taskbarPositionActors ?? []) {
            if (!isDisposed(actor))
                actor.disconnectObject(this);
        }
        this._taskbarPositionActors = null;
        this._hideTooltip();
        this._tooltip?.destroy();
        this._tooltip = null;
        Main.sessionMode.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        this._settings.disconnectObject(this);
        this._menuKeys?.disconnectObject(this);
        this._menuKeys = null;
        this._panel?.menu.disconnectObject(this);
        this._menuOpenCallbacks.clear();
        // PanelMenu.Button destroys its menu and container from its destroy handler.
        this._panel.destroy();
        this._panel = null;
        if (this._hidActivities)
            this._restoreActivities();
    }
}
