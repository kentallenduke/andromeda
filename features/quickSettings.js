import {setSliderMuted, SliderFill, SliderOverlayLayout} from '../lib/slider.js';
import {SliderGlyph} from '../lib/sliderGlyph.js';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import Gvc from 'gi://Gvc';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import St from '../lib/st.js';

import * as SystemActions from 'resource:///org/gnome/shell/misc/systemActions.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {QuickMenuToggle, QuickSlider, QuickToggle} from 'resource:///org/gnome/shell/ui/quickSettings.js';

import {followUpdateInk} from '../lib/updateIcons.js';
import {updateIndicator} from '../lib/updateIndicator.js';
import {updateMenuRows} from '../lib/osUpdates.js';
import {sessionExit} from '../lib/sessionExit.js';
import {isUserSession} from '../lib/sessionMode.js';
import {readBatteryState, paintBattery, batteryIconSize} from './battery.js';

import {batteryModel, peripheralBatteryIcon} from '../lib/batteryModel.js';
import {QSDetails, launchSettingsPanel} from './qsDetails.js';
import {QSEdit} from './qsEdit.js';
import {QSQuickNote} from './qsQuickNote.js';

import {destroyFromStockParent, holdStable, stable} from '../lib/a11y.js';
import {audioDeviceName} from '../lib/audioDevice.js';
import {acquireOutputIcons} from '../lib/audioIcons.js';
import {quietBluetoothDevices} from '../lib/bluetoothQuiet.js';
import {runningBuildLabel} from '../lib/buildLabel.js';
import {wrapTileLabel, restoreTileLabel, tileLabelsBox} from '../lib/labelMarquee.js';
import {MotionTrace} from '../lib/motionTrace.js';
import {peripheralAlertLevel, peripheralBatteryText, peripheralChipScrollValue,
    quickSettingsPeripherals} from '../lib/peripheralBattery.js';
import {resetPopupAnchor} from '../lib/popupAnchor.js';
import {PullDownMenu} from '../lib/pullDownMenu.js';
import {cancelQuickSettingsOpen, openQuickSettings} from '../lib/quickSettingsOpen.js';
import {activateTile} from '../lib/qsTileWatch.js';
import {quietFocus} from '../lib/quietFocus.js';
import {configureShadeReveal} from '../lib/shadeReveal.js';
import {addSoftShadow, removeSoftShadow} from '../lib/softShadow.js';
import {setTimelineBezier} from '../lib/easing.js';
import {motionTime, STANDARD} from '../lib/motion.js';
import {connectShellStyle, disconnectShellStyle, usesStaticColors} from '../lib/shellStyle.js';
import {trackSliderDrag} from '../lib/sliderDrag.js';
import {keepMutedLevel, unmuteOnRelease} from '../lib/mutedLevel.js';
import {smoothWheelScroll} from '../lib/smoothScroll.js';
import {addIdleWarmup, warmStyleSlice, WarmupOrder} from '../lib/styleWarmup.js';
import {largeTextEnabled, wholeLineHeight} from '../lib/textLayout.js';

let mediaModule = null;

// Four fingers open/close Quick Settings; three control the tray. Spec 25:
// follow the fingers and stretch past full; without motion, act once at 56 px.
const SWIPE_FINGERS = 4;

// Keeps the submenu overlay aligned to the popup's stored allocations.
const AllocationBindConstraint = GObject.registerClass({
    GTypeName: 'AndromedaAllocationBindConstraint',
},
class AllocationBindConstraint extends Clutter.Constraint {
    constructor(source, grid, xBinding, yBinding) {
        super();
        this._source = source;
        this._grid = grid;
        this._xBinding = xBinding;
        this._yBinding = yBinding;
    }

    vfunc_update_preferred_size(_actor, direction, _forSize, minimum, natural) {
        // The box pointer already requests the grid's width for the popup.
        return direction === Clutter.Orientation.HORIZONTAL ? [0, 0] : [minimum, natural];
    }

    vfunc_update_allocation(actor, box) {
        const {x1, y1} = this._source.allocation;
        const x = x1 + this._xBinding.offset;
        const y = y1 + this._yBinding.offset;
        // Upstream updates offsets from a relative transform before redraw. A
        // hidden/unallocated source can produce non-finite coordinates then.
        // Retain the last usable origin until both allocations are available.
        if (Number.isFinite(x) && Number.isFinite(y))
            this._origin = [x, y];
        box.set_origin(...(this._origin ?? [0, 0]));
        const width = this._grid.allocation.get_width();
        // Measure at the allocated grid width because the overlay requests no width.
        if (Number.isFinite(width))
            box.set_size(width, actor.get_preferred_height(width)[1]);
    }
});

export class QuickSettingsFeature {
    static #brightnessSliders = ['BrightnessItem', 'DdcBrightnessItem'];

    constructor(extension, settings) {
        this._extension = extension;
        this._settings = settings;
    }

    enable() {
        this._enabled = true;
        this._themeContext = St.ThemeContext.get_for_stage(global.stage);
        this._mediaGeneration = {};
        const quickSettings = Main.panel.statusArea.quickSettings;
        this._menu = quickSettings.menu;
        this._restoreBluetooth = null;
        const quietBluetooth = () => {
            if (this._enabled && !this._restoreBluetooth && quickSettings._bluetooth)
                this._restoreBluetooth = quietBluetoothDevices(quickSettings._bluetooth._client);
        };
        quietBluetooth();
        resetPopupAnchor(this._menu);
        this._actors = new Set();
        this._deadActors = new WeakSet();
        this._actorOwner = {};
        this._watchActors(this._menu.actor, this._menu.box, this._menu._grid, this._menu._overlay,
            this._menu._boxPointer);
        addSoftShadow(this._menu.box);
        this._grid = this._menu._grid;
        this._gridDestroying = false;
        // These run before Clutter destroys the children. A child's destroy
        // handler must not restore an orphaned tile into that traversal.
        for (const actor of [this._menu.actor, this._menu.box, this._grid]) {
            actor.connectObject('destroy', () => {
                this._gridDestroying = true;
                this._restorePendingNightLightTile();
            }, this);
        }
        this._sliders = new Map();
        this._tiles = new Map();
        this._tileMarquees = new Set();
        this._pendingTileWraps = new Set();
        this._gridPresented = false;
        const queueTileLabels = () => this._queueTileLabels();
        this._grid.connectObject('notify::mapped', queueTileLabels, 'notify::opacity', () => {
            if (this._gridPresented !== (this._grid.opacity === 255))
                queueTileLabels();
        }, this);
        this._menu._boxPointer.connectObject('transitions-completed', queueTileLabels, this);
        this._syncEdit();
        this._menu.connectObject('menu-closed', () => {
            this._queueEdit();
            queueTileLabels();
        }, 'open-state-changed', queueTileLabels, this);
        // Upstream adds its items asynchronously, and other extensions add theirs later.
        this._grid.connectObject('child-added', (grid, child) => {
            quietBluetooth();
            this._restyle(child);
            const row = this._buildRow;
            if (this._enabled && !this._gridDestroying && this._alive(row) && row !== grid.get_last_child())
                grid.set_child_above_sibling(row, null);
        }, 'child-removed', (_grid, child) => {
            if (this._pendingTileWraps.has(child))
                queueTileLabels();
            if (child === this._nightLight?.brightness)
                this._queueEdit();
        }, this);
        for (const child of this._grid.get_children())
            this._restyle(child);
        this._setupToolbar();
        const text = runningBuildLabel(this._extension.metadata);
        if (text) {
            const row = this._buildRow = stable(new St.BoxLayout({style_class: 'andromeda-qs-build',
                x_align: Clutter.ActorAlign.CENTER}));
            row.add_child(new St.Icon({gicon: new Gio.FileIcon({file: Gio.File.new_for_path(
                `${this._extension.path}/icons/andromeda-bug-symbolic.svg`)}), y_align: Clutter.ActorAlign.CENTER}));
            row.add_child(new St.Label({text, y_align: Clutter.ActorAlign.CENTER}));
            this._watchActors(row);
            this._grid.add_child(row);
            this._grid.layout_manager.child_set_property(this._grid, row, 'column-span', 4);
        }
        this._pinOverlay();
        this._details = new QSDetails(this._menu, {SliderFill, SliderOverlayLayout, setSliderMuted},
            () => {
                if (!this._shadeReveal?.running)
                    return false;
                this._shadeReveal.refresh();
                return true;
            }, queueTileLabels);
        this._shadeReveal = configureShadeReveal(this._menu, {floating: true, overlay: this._menu._overlay,
            fillBackground: true,
            beforeReveal: opening => this._prepareShade(opening),
            beforeDeferredClose: () => this._edit?.abandonDrag(),
            settled: () => this._settleShade(),
            cancelled: () => this._cancelShade(),
            fades: () => [[this._details._active?.menu.box.get_first_child(), 0.15, 0.25],
                [this._toolbar, 0.20, 0.33]]});
        this._settings.connectObject('changed::debug-motion-trace', () => this._syncMotionTrace(),
            'changed::media-chip-enabled', () => this._syncMedia(), this);
        this._syncMotionTrace();
        this._syncMedia();
        Main.sessionMode.connectObject('updated', () => {
            this._syncMedia();
            this._queueEdit();
        }, this);
        this._pullDown = new PullDownMenu(this._menu, SWIPE_FINGERS, closing => this._prepareSwipe(closing));
        this._setupStyleWarmup();
    }

    _prepareSwipe(closing) {
        const menu = this._menu;
        const wasOpen = menu.isOpen;
        if (closing || !Main.panel.statusArea.quickSettings.mapped || !resetPopupAnchor(menu))
            return false;
        if (wasOpen && !menu.isOpen)
            menu.open({animate: false});
        return true;
    }

    _setupStyleWarmup() {
        const {actor, _boxPointer: pointer} = this._menu;
        const {uiGroup, layoutManager, sessionMode} = Main;
        const first = new Clutter.Actor({width: 0, height: 0, reactive: false});
        const top = new Clutter.Actor({name: 'andromeda-qs-stack-sentinel', width: 0, height: 0, reactive: false});
        this._styleSentinels = [first, top];
        actor.insert_child_at_index(first, 0);
        uiGroup.insert_child_above(top, actor);

        const owner = this._styleOwner = {};
        // St updates :last-child in an idle. Restore the sentinel as soon as
        // stock raises the popup, preserving the order of the other actors.
        uiGroup.connectObject('notify::last-child', () => {
            if (uiGroup.get_last_child() === actor)
                uiGroup.set_child_above_sibling(top, null);
        }, owner);

        quietFocus(actor, owner);
        this._registerStyleWarmup(actor);
        const queue = () => this._queueStyleWarmup();
        const resume = () => this._scheduleStyleWarmup();
        const popupMappedChanged = popup => {
            if (popup.mapped)
                return;
            if (!this._menu.isOpen)
                this._edit?._queueApply(false);
            resume();
        };
        actor.connectObject('destroy', () => this._stopStyleWarmup(actor),
            'parent-set', resume, 'notify::mapped', popupMappedChanged, owner);
        pointer.connectObject('notify::mapped', popupMappedChanged, owner);
        const themeChanged = () => {
            this._edit?._invalidatePageGeometry();
            this._queueStaticIcons();
            queue();
        };
        const geometryChanged = () => {
            this._edit?._invalidatePageGeometry();
            if (this._styleMonitorIndex() >= 0 && this._alive(actor) && actor.get_stage() &&
                this._getStyleMaxHeight(actor) !== this._styleLastMaxHeight)
                queue();
            else
                resume();
        };
        layoutManager.connectObject('monitors-changed', geometryChanged, owner);
        this._themeContext.connectObject('changed', themeChanged, 'notify::scale-factor', themeChanged, owner);
        global.display.connectObject('workareas-changed', geometryChanged, owner);
        // Main.popModal() has no signal. The layout manager gets its final pop
        // even if a non-modal Clutter grab keeps the stage grabbed.
        const original = layoutManager.modalEnded;
        const descriptor = Object.getOwnPropertyDescriptor(layoutManager, 'modalEnded');
        const feature = this;
        const modalEnded = function (...args) {
            const result = original.apply(this, args);
            if (feature._styleOwner === owner)
                resume();
            return result;
        };
        // stock: ui/layout.js LayoutManager
        layoutManager.modalEnded = modalEnded;
        this._restoreStyleModalEnded = () => {
            if (layoutManager.modalEnded !== modalEnded)
                return;
            if (descriptor)
                Object.defineProperty(layoutManager, 'modalEnded', descriptor);
            else
                delete layoutManager.modalEnded;
        };
        sessionMode.connectObject('updated', queue, owner);
        this._grid.connectObject('child-added', queue, owner);
        this._menu.connectObject('menu-closed', queue, 'open-state-changed', (_menu, open) => {
            if (!open)
                resume();
        }, owner);
        connectShellStyle(() => this._queueStaticIcons(), owner);
        this._queueStaticIcons();
        queue();
        resume();
    }

    _registerStyleWarmup(actor) {
        this._styleWarmup = addIdleWarmup(actor, () => this._canWarmStyle() &&
            (!this._edit?._needsPrebuild || this._edit._canPrebuild), canContinue => {
            this._warmStyleSlice(canContinue);
            return this._styleWarmStack !== null;
        }, WarmupOrder.QUICK_SETTINGS);
        this._editWarmup = addIdleWarmup(actor, () => this._canWarmStyle() &&
            this._edit?._needsPrebuild && this._edit._canPrebuild, canContinue => {
            this._edit._prebuildSlice(canContinue);
            return !!this._edit?._needsPrebuild;
        }, WarmupOrder.QUICK_SETTINGS_EDIT);
    }

    _queueStaticIcons() {
        if (!this._styleOwner || this._staticIconsIdle || !usesStaticColors())
            return;
        // Let the uiGroup classes and Shell stylesheet settle before resolving icon ink.
        this._staticIconsIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._staticIconsIdle = 0;
            this._warmStaticIcons();
            return GLib.SOURCE_REMOVE;
        });
    }

    _warmStaticIcons() {
        const {actor, box, isOpen, _overlay: overlay} = this._menu;
        if (!usesStaticColors() || this._gridDestroying || isOpen || actor.mapped || !actor.get_stage())
            return;
        // St keeps the previous symbolic texture while it loads the new ink.
        // Resolve both named and file-backed icons while the shade is still closed.
        const warm = parent => {
            for (const child of parent.get_children()) {
                if (!child.visible)
                    continue;
                if (child instanceof St.Icon)
                    child.ensure_style();
                else
                    warm(child);
            }
        };
        // The BoxPointer is hidden while closed, but its content still needs styling.
        warm(box);
        if (this._alive(overlay) && overlay.visible)
            warm(overlay);
    }

    _withoutStyleMaxHeight(style) {
        if (!this._styleMaxHeight || !style)
            return style;
        const declarations = style.split(';');
        const index = declarations.findLastIndex(value => value.trim() === this._styleMaxHeight);
        if (index === -1)
            return style;
        declarations.splice(index, 1);
        return declarations.join(';').trim() || null;
    }

    _styleMonitorIndex() {
        const {layoutManager} = Main;
        const {isOpen, sourceActor} = this._menu;
        if (isOpen && sourceActor)
            return layoutManager.findMonitorForActor(sourceActor)?.index ?? layoutManager.primaryIndex;
        return layoutManager.primaryIndex;
    }

    _getStyleMaxHeight(actor) {
        const {height} = Main.layoutManager.getWorkAreaForMonitor(this._styleMonitorIndex());
        const margins = actor.margin_top + actor.margin_bottom;
        return `max-height: ${Math.max(1, Math.round((height - margins) / this._themeContext.scale_factor))}px`;
    }

    _warmStyleMaxHeight(actor) {
        const maxHeight = this._getStyleMaxHeight(actor);
        if (maxHeight === this._styleLastMaxHeight)
            return;
        // Remember a matching declaration even if it belongs to stock.
        this._styleLastMaxHeight = maxHeight;
        const current = actor.get_style();
        let style = this._withoutStyleMaxHeight(current);
        const base = style?.replace(/[;\s]+$/, '') ?? '';
        if (base.split(';').at(-1).trim() === maxHeight) {
            this._styleMaxHeight = null;
        } else {
            this._styleMaxHeight = maxHeight;
            style = `${[base, maxHeight].filter(Boolean).join('; ')};`;
        }
        if (style !== current)
            actor.set_style(style);
    }

    _queueStyleWarmup() {
        if (!this._styleOwner)
            return;
        this._styleWarmStack = [];
        this._styleWarmup.queue();
    }

    _canWarmStyle() {
        if (!this._styleOwner || this._gridDestroying)
            return false;
        const {actor, isOpen, _boxPointer: pointer} = this._menu;
        return !isOpen && this._alive(actor) && this._alive(pointer) && !actor.mapped && !pointer.mapped &&
            actor.get_stage() && this._styleMonitorIndex() >= 0;
    }

    _scheduleStyleWarmup() {
        if (!this._styleOwner)
            return;
        if (this._edit?._needsPrebuild) {
            if (!this._editWarmup.pending)
                this._editWarmup.queue();
        } else {
            this._editWarmup.cancel();
        }
        this._styleWarmup.resume();
    }

    _warmStyleSlice(canContinue) {
        const {actor} = this._menu;
        const stack = this._styleWarmStack;
        const deadline = GLib.get_monotonic_time() + 2000;
        const canWalk = () => this._styleWarmStack === stack && canContinue();
        if (!stack.length) {
            this._warmStyleMaxHeight(actor);
            if (!canWalk())
                return;
        }
        if (!warmStyleSlice(actor, stack, canWalk, {deadline, skip: child => child === this._edit?._page}))
            this._styleWarmStack = null;
    }

    _stopStyleWarmup(actor) {
        const owner = this._styleOwner;
        if (!owner)
            return;
        this._styleOwner = null;
        this._styleWarmup.remove();
        this._editWarmup.remove();
        disconnectShellStyle(owner);
        this._restoreStyleModalEnded();
        this._restoreStyleModalEnded = null;
        const {uiGroup, layoutManager, sessionMode} = Main;
        for (const emitter of [uiGroup, layoutManager, this._themeContext, global.display,
            sessionMode, this._menu])
            emitter.disconnectObject(owner);
        for (const watched of [actor, this._menu._boxPointer, this._grid]) {
            if (this._alive(watched))
                watched.disconnectObject(owner);
        }
        if (this._staticIconsIdle)
            GLib.source_remove(this._staticIconsIdle);
        this._staticIconsIdle = 0;
        this._styleWarmStack = null;
        if (this._alive(actor) && this._styleMaxHeight) {
            const current = actor.get_style();
            const style = this._withoutStyleMaxHeight(current);
            if (style !== current)
                actor.set_style(style);
        }
        this._styleMaxHeight = null;
        this._styleLastMaxHeight = null;
        const [first, top] = this._styleSentinels;
        if (this._alive(actor))
            first.destroy();
        top.destroy();
        this._styleSentinels = null;
    }

    _watchActors(...actors) {
        for (const actor of actors) {
            if (!actor || this._actors.has(actor) || this._deadActors.has(actor))
                continue;
            this._actors.add(actor);
            actor.connectObject('destroy', () => {
                this._deadActors.add(actor);
                this._actors.delete(actor);
            }, this._actorOwner);
        }
    }

    _alive(actor) {
        return !!actor && !this._deadActors?.has(actor);
    }

    _syncEdit() {
        if (!this._enabled || this._gridDestroying ||
            (this._menu?.isOpen === false && this._menu._boxPointer?.mapped))
            return;
        this._restorePendingNightLightTile();
        if (isUserSession(Main.sessionMode)) {
            if (!this._quickNote) {
                this._quickNote = new QSQuickNote(this._menu, this._extension);
                this._quickNote.enable();
            }
            if (!this._edit && !this._menu?.isOpen && !this._menu?._boxPointer?.mapped) {
                // A new editor must record the tile even if the locked view paired it.
                if (this._nightLight) {
                    this._restoreNightLightTile();
                    this._restoreBrightnessOrder();
                }
                this._edit = new QSEdit(this, this._settings, () => this._queueTileLabels());
                this._edit.enable();
                this._queueStyleWarmup();
            }
        } else {
            resetPopupAnchor(this._menu);
            this._edit?.destroy();
            this._edit = null;
            this._quickNote?.destroy();
            this._quickNote = null;
        }
        this._syncEditButton();
        this._pairNightLight();
    }

    _syncEditButton() {
        if (this._alive(this._editButton))
            this._editButton.visible = isUserSession(Main.sessionMode) && !!this._edit?._slot;
    }

    _queueEdit() {
        if (!this._enabled || this._editLater || this._gridDestroying)
            return;
        this._editLater = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._editLater = 0;
            if (this._enabled && !this._gridDestroying)
                this._syncEdit();
            return GLib.SOURCE_REMOVE;
        });
    }

    _prepareShade(opening) {
        this._queueTileLabels();
        const details = this._details;
        if (!opening) {
            this._edit?.abandonDrag();
            details._prepareClose();
            return;
        }
        details._panelClosing = false;
        const page = details._active;
        if (!page)
            return;
        // A details page can be selected by the media pill on the popup's first
        // open signal. Measure its final layout before unrolling the outer panel.
        details._stopTransition();
        details._stopView(page);
        const view = page.share?.view ?? page.audioView?.view;
        details._collapsed = true;
        this._grid.opacity = 0;
        page.menu.box.opacity = view ? 0 : 255;
        page.menu.box.visible = !view;
        if (view) {
            view.visible = true;
            view.opacity = 255;
        }
        details._releaseTransitionLayout(page);
    }

    _settleShade() {
        // A reversed close can settle without an open-state-changed signal.
        this._extension._features?.get('qs-icon-motion')?.queueSync();
        const details = this._details;
        details._panelClosing = false;
        const page = details._active;
        if (page && (!details._collapsed || page.closing))
            details._transition(page, page.menu.isOpen);
        this._queueTileLabels();
        this._edit?._restoreEditFocus();
    }

    _cancelShade() {
        // Controller teardown can run on an unmap stack. The details owner
        // cancels this later on disable; a replacement reveal owns the layout.
        this._details._beforeRedraw(() => {
            if (this._menu.isOpen && !this._shadeReveal?.running)
                this._settleShade();
        }, this._grid);
    }

    _syncMedia() {
        if (!this._settings.get_boolean('media-chip-enabled')) {
            this._destroyMedia();
            return;
        }
        if (!isUserSession(Main.sessionMode) || this._pill)
            return;
        if (!mediaModule) {
            const generation = this._mediaGeneration;
            import('./media.js').then(module => {
                mediaModule = module;
                if (this._mediaGeneration === generation)
                    this._syncMedia();
            }).catch(logError);
            return;
        }
        // Media plays as a live pill in the top bar; it hides itself while nothing plays.
        this._media = mediaModule.acquireMediaController();
        this._pill = new mediaModule.MediaPill(this._extension, this._media, () => this._openMediaAudio());
    }

    _openMediaAudio() {
        this._edit?.leave(false);
        if (this._menu.isOpen) {
            this._details.openPage('Audio', {view: 'output'});
            return;
        }
        openQuickSettings(this, this._extension, () => this._details.openPage('Audio', {view: 'output'}));
    }

    openSound() {
        if (!this._menu || !isUserSession(Main.sessionMode)) return;
        this._edit?.leave(false);
        openQuickSettings(this, this._extension, () => this._details.openPage('Audio'));
    }

    _destroyMedia() {
        if (this._pill) {
            this._pill.destroy();
            this._pill = null;
        }
        if (this._media) {
            mediaModule.releaseMediaController();
            this._media = null;
        }
    }

    _syncMotionTrace() {
        this._stopMotionTrace();
        if (!this._enabled || !this._settings.get_boolean('debug-motion-trace'))
            return;
        this._motionTrace = new MotionTrace({path: this._extension.path,
            markers: ['details._transition', 'details._switchView']});
        this._motionSignal = this._menu.connect('open-state-changed', (_menu, open) => {
            if (!this._enabled)
                return;
            if (this._motionStopId) {
                GLib.source_remove(this._motionStopId);
                this._motionStopId = 0;
            }
            if (open) {
                this._motionTrace.start('panel-open');
            } else {
                this._motionStopId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, () => {
                    this._motionStopId = 0;
                    if (this._enabled) {
                        this._motionTrace.stop();
                        this._armMotionTrace();
                    }
                    return GLib.SOURCE_REMOVE;
                });
            }
        });
        this._armMotionTrace();
        if (this._menu.isOpen)
            this._motionTrace.start('armed-while-open');
    }

    _armMotionTrace() {
        const trace = this._motionTrace;
        const details = this._details;
        details._motionTrace = trace;
        const qs = this._menu;
        const title = page => page.menu.box.get_first_child()?.get_children()
            .find(child => child instanceof St.Label)?.text ?? page.item.title ?? page.item.constructor.name;
        const state = () => {
            const page = details._active?.dead ? null : details._active;
            const progress = timelines => (timelines ?? []).filter(t => t.is_playing())
                .map(t => t.get_progress());
            const transitionTimelines = progress(details._transitionTimelines);
            const viewTimelines = progress(page?.viewTimelines);
            return {active: page ? title(page) : null, collapsed: details._collapsed,
                pageOpen: page?.menu.isOpen ?? false, shareClosing: page?.share?.closing ?? false,
                transitionTimelines, viewTimelines,
                timelineCount: transitionTimelines.length + viewTimelines.length,
                pending: !!(details._paintId || details._startId || details._transitionDoneId ||
                    page?.viewPaintId || page?.viewStartId || page?.viewDoneId)};
        };
        for (const [name, actor] of [['pointer', qs._boxPointer], ['bin', qs._boxPointer.bin],
            ['grid', qs._grid], ['overlay', qs._overlay],
            ['placeholder', qs._grid.layout_manager._overlay]])
            trace.watch(name, actor, state);
        for (const [name, getter] of [['page', p => p.menu.actor], ['box', p => p.menu.box],
            ['share', p => p.share?.view], ['audio', p => p.audioView?.view]])
            trace.watch(name, () => details._active && !details._active.dead ? getter(details._active) : null);
        trace.watchVisibility('box', () => details._active && !details._active.dead
            ? details._active.menu.box : null);
        const hookPage = page => {
            for (const method of ['open', 'close'])
                // stock: ui/quickSettings.js QuickToggleMenu
                trace.hook(page.menu, method, `page:${title(page)}.${method}`);
        };
        for (const page of details._pages.values())
            hookPage(page);
        // _pageTransitions installs the wrappers first; tracing must be the outer layer.
        trace.hook(details, '_pageTransitions', 'details._pageTransitions', null, hookPage);
        trace.hook(details, '_show', 'details._show', page => {
            // Attach before _show changes visibility or measures the new page.
            trace.watchVisibility('box', () => page.dead ? null : page.menu.box);
            return state();
        }, () => trace.watchVisibility('box', () => details._active && !details._active.dead
            ? details._active.menu.box : null));
        for (const method of ['_transition', '_switchView', '_switchShare', '_shareWifi',
            '_resetShare', '_stopTransition', '_stopView', '_restore', '_finishClose',
            '_releaseTransitionLayout', '_animateHeight'])
            trace.hook(details, method, `details.${method}`, state);
        // stock: ui/quickSettings.js QuickSettingsMenu
        trace.hook(qs, 'open', 'qs.open', () => trace.start('panel-open-call'));
        // stock: ui/quickSettings.js QuickSettingsMenu
        trace.hook(qs, 'close', 'qs.close');
    }

    _stopMotionTrace() {
        if (this._details)
            this._details._motionTrace = null;
        if (this._motionStopId)
            GLib.source_remove(this._motionStopId);
        this._motionStopId = 0;
        if (this._motionSignal)
            this._menu.disconnect(this._motionSignal);
        this._motionSignal = 0;
        this._motionTrace?.stop();
        this._motionTrace = null;
    }

    // Upstream adds SystemItem asynchronously, so at login it may not exist yet.
    _setupToolbar() {
        const isSystem = c => c.constructor.name === 'SystemItem';
        const system = this._grid.get_children().find(isSystem);
        if (system) {
            this._buildToolbar(system);
            return;
        }
        this._grid.connectObject('child-added', (_grid, child) => {
            if (!this._gridDestroying && !this._system && isSystem(child)) {
                this._buildToolbar(child);
            }
        }, this);
    }

    _buildToolbar(system) {
        this._system = system;
        this._stockToolbar = system.child;
        this._watchActors(system, this._stockToolbar);
        system.remove_child(this._stockToolbar);
        const container = this._toolbarContainer = stable(new St.BoxLayout({style_class: 'andromeda-qs-toolbar-container',
            orientation: Clutter.Orientation.VERTICAL, x_expand: true}));
        system.child = container;
        const openPower = () => {
            if (Main.sessionMode.allowSettings) {
                Main.overview.hide();
                launchSettingsPanel('power');
            }
        };
        const row = new St.BoxLayout({style_class: 'andromeda-qs-toolbar',
            x_expand: true, x_align: Clutter.ActorAlign.FILL});
        container.add_child(row);
        this._toolbar = row;
        this._watchActors(container, row);
        const stock = this._stockToolbar.get_children();
        const button = (icon, name, action, visible = true) => {
            const b = new St.Button({style_class: 'andromeda-qs-toolbar-button', can_focus: true, visible,
                accessible_name: name, child: new St.Icon({icon_name: icon, icon_size: 20})});
            b.connectObject('clicked', action, this);
            row.add_child(b);
            return b;
        };
        const battery = system.powerToggle;
        const batteryBox = new St.BoxLayout({style_class: 'andromeda-qs-battery-box'});
        const batteryIcon = new St.DrawingArea({style_class: 'andromeda-qs-battery-icon',
            y_align: Clutter.ActorAlign.CENTER});
        const themeContext = this._themeContext;
        let state = null;
        const repaint = () => batteryIcon.queue_repaint();
        const syncBattery = () => {
            state = readBatteryState(device, profiles, upower);
            if (state)
                batteryIcon.set_size(...batteryIconSize(state).map(size => size * themeContext.scale_factor));
            repaint();
        };
        const releaseBattery = batteryModel.ref(syncBattery);
        this._releaseBattery = releaseBattery;
        const {device, profiles, upower} = batteryModel;
        batteryIcon.connect('repaint', () => {
            const cr = batteryIcon.get_context();
            if (state) {
                const [, height] = batteryIcon.get_surface_size();
                paintBattery(cr, state, batteryIcon.get_theme_node().get_foreground_color(), height);
            }
            cr.$dispose();
        });
        batteryIcon.connect('style-changed', repaint);
        themeContext.connectObject('notify::scale-factor', syncBattery, this);
        syncBattery();
        batteryIcon.connect('destroy', () => {
            releaseBattery();
            themeContext.disconnectObject(this);
        });
        const percentage = new St.Label({y_align: Clutter.ActorAlign.CENTER});
        batteryBox.add_child(batteryIcon);
        batteryBox.add_child(percentage);
        const batteryButton = button('battery-symbolic', 'Power settings', openPower);
        batteryButton.child = batteryBox;
        batteryButton.add_style_class_name('andromeda-qs-battery');
        this._toolbarBindings = [
            battery.bind_property('title', percentage, 'text', GObject.BindingFlags.SYNC_CREATE),
            battery.bind_property('visible', batteryButton, 'visible', GObject.BindingFlags.SYNC_CREATE),
        ];
        // Edit tiles sits just before Settings (user, 2026-11-10).
        this._editButton = button('document-edit-symbolic', 'Edit tiles', () => this._edit?.enter(), false);
        this._watchActors(this._editButton);
        const settings = button('emblem-system-symbolic', 'Settings', () => {
            const item = stock.find(c => c.constructor.name === 'SettingsItem');
            if (Main.sessionMode.allowSettings && item)
                activateTile(item, 1);
        });
        this._buildPeripheralBatteries(row, openPower);
        row.add_child(new St.Widget({x_expand: true}));
        this._toolbarEnd = new St.Widget({x_expand: true});
        row.add_child(this._toolbarEnd);
        const powerBox = new St.BoxLayout({style_class: 'andromeda-qs-power-icons'});
        const powerIcon = new St.Icon({icon_size: 18});
        const setPowerIcon = followUpdateInk(powerIcon);
        powerBox.add_child(powerIcon);
        const chevron = new St.Icon({icon_name: 'pan-down-symbolic', icon_size: 20});
        powerBox.add_child(chevron);
        const power = button('system-shutdown-symbolic', 'Power menu', () => this._powerMenu.toggle());
        power.child = powerBox;
        power.add_style_class_name('andromeda-qs-power');
        this._powerMenu = new PopupMenu.PopupMenu(power, 1, St.Side.TOP);
        this._watchActors(this._powerMenu.actor, this._powerMenu.box);
        this._powerMenu.setSourceAlignment(power.get_text_direction() === Clutter.TextDirection.RTL ? 0 : 1);
        this._alignPowerMenu(this._powerMenu.actor, power);
        this._powerMenu.actor.add_style_class_name('andromeda-qs-power-menu');
        addSoftShadow(this._powerMenu.box, {radius: 20});
        Main.uiGroup.add_child(this._powerMenu.actor);
        this._powerMenu.actor.hide();
        this._powerManager = new PopupMenu.PopupMenuManager(power);
        this._powerManager.addMenu(this._powerMenu);
        const actions = SystemActions.getDefault();
        this._actions = actions;
        this._lockdownSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.lockdown'});
        this._actionBindings = [];
        const powerItems = new Map();
        const updateItems = new Map();
        let canFirmware = false;
        let toFirmware = false;
        // Googlebook's order (lock, sign out, restart, power off) with Sleep beside Lock: the
        // actions that keep the session come first, then each one ends a little more.
        for (const [label, icon, capability, method] of [
            ['Lock', 'system-lock-screen-symbolic', 'can-lock-screen', 'activateLockScreen'],
            ['Sleep', 'weather-clear-night-symbolic', 'can-suspend', 'activateSuspend'],
            ['Sign out', 'system-log-out-symbolic', 'can-logout', 'activateLogout'],
            ['Restart', 'system-reboot-symbolic', 'can-restart', 'activateRestart'],
            ['Power off', 'system-shutdown-symbolic', 'can-power-off', 'activatePowerOff'],
        ]) {
            const entry = new PopupMenu.PopupImageMenuItem(label, icon);
            entry.connectObject('activate', () => {
                // Closing the menu puts the Restart row back.
                const firmware = method === 'activateRestart' && toFirmware;
                if (firmware)
                    sessionExit.armFirmware();
                else
                    sessionExit.disarmChoice();
                this._menu.close();
                if (updateIndicator.ready && !firmware && ['activateRestart', 'activatePowerOff'].includes(method)) {
                    const action = method === 'activateRestart' ? 'reboot' : 'poweroff';
                    updateIndicator.skip(action, () => actions[method]());
                    return;
                }
                // Stock activators reject actions hidden by its lock-screen policy.
                if (method === 'activatePowerOff' && !actions.canPowerOff)
                    actions._session.ShutdownAsync(0).catch(logError);
                else if (method === 'activateRestart' && !actions.canRestart)
                    actions._session.RebootAsync().catch(logError);
                else if (method === 'activateLogout' && !actions.canLogout) {
                    Main.overview.hide();
                    actions._session.LogoutAsync(0).catch(logError);
                } else
                    actions[method]();
            }, this);
            if (method === 'activateRestart') {
                for (const {action, label, icon} of updateMenuRows({ready: true}, actions)) {
                    const item = new PopupMenu.PopupImageMenuItem(label, null);
                    followUpdateInk(item._icon, icon);
                    item.visible = false;
                    item.connectObject('activate', () => {
                        this._menu.close();
                        updateIndicator.install?.(action);
                    }, this);
                    this._powerMenu.addMenuItem(item);
                    updateItems.set(action, item);
                }
            }
            this._powerMenu.addMenuItem(entry);
            powerItems.set(capability, entry);
            if (['can-lock-screen', 'can-suspend'].includes(capability)) {
                this._actionBindings.push(actions.bind_property(capability, entry, 'visible',
                    GObject.BindingFlags.SYNC_CREATE));
            }
        }
        const syncPower = () => {
            if (!this._alive(this._powerMenu.actor))
                return;
            // AVAILABLE is safe while locked; CHALLENGE needs an authentication prompt.
            const locked = Main.sessionMode.isLocked && !Main.sessionMode.isGreeter;
            const due = updateIndicator.due && isUserSession(Main.sessionMode);
            setPowerIcon(due ? 'power' : null, 'system-shutdown-symbolic');
            power.accessible_name = due ? 'Power menu, update ready to install' : 'Power menu';
            if (this._powerMenu.isOpen)
                return;
            const updates = isUserSession(Main.sessionMode) ? updateMenuRows(updateIndicator, actions) : [];
            if (!updates.length) {
                for (const item of updateItems.values())
                    item.visible = false;
            }
            for (const {action, visible, sensitive} of updates) {
                const item = updateItems.get(action);
                item.setSensitive(sensitive);
                item.visible = visible;
            }
            powerItems.get('can-power-off').visible = actions.canPowerOff ||
                (locked && actions._canHavePowerOff && !actions._powerOffNeedsAuth);
            powerItems.get('can-restart').visible = actions.canRestart ||
                (locked && actions._canHaveReboot && !actions._rebootNeedsAuth);
            powerItems.get('can-logout').visible = !Main.sessionMode.isGreeter &&
                !this._lockdownSettings.get_boolean('disable-log-out');
        };
        updateIndicator.subscribe(this, syncPower);
        actions.connectObject('notify::can-power-off', syncPower,
            'notify::can-restart', syncPower, this);
        this._lockdownSettings.connectObject('changed::disable-log-out', syncPower, this);
        const restart = powerItems.get('can-restart');
        const syncFirmware = alt => {
            toFirmware = alt && canFirmware && isUserSession(Main.sessionMode);
            restart.label.text = toFirmware ? 'Restart to firmware settings' : 'Restart';
        };
        // As GNOME's Boot Options: holding Alt swaps the row.
        const altCapture = new Clutter.KeyController();
        const altKey = pressed => {
            const [, key] = altCapture.get_key();
            if (key === Clutter.KEY_Alt_L || key === Clutter.KEY_Alt_R)
                syncFirmware(pressed);
            // Menu rows ignore Enter and Space while a modifier is down.
            else if (pressed && toFirmware && restart.active &&
                [Clutter.KEY_Return, Clutter.KEY_KP_Enter, Clutter.KEY_space].includes(key)) {
                restart.activate(Clutter.get_current_event());
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        };
        altCapture.connectObject('key-press', () => altKey(true), 'key-release', () => altKey(false), this);
        this._powerMenu.actor.add_action_full('andromeda-alt-capture', Clutter.EventPhase.CAPTURE, altCapture);
        const altHeld = () => !!(global.get_pointer()[2] & Clutter.ModifierType.MOD1_MASK);
        // St's :first-child/:last-child count hidden items, so mark the visible ends.
        const syncEnds = () => {
            const shown = this._powerMenu._getMenuItems().filter(i => i.visible);
            for (const i of this._powerMenu._getMenuItems()) {
                i.remove_style_class_name('andromeda-qs-power-first');
                i.remove_style_class_name('andromeda-qs-power-last');
            }
            shown.at(0)?.add_style_class_name('andromeda-qs-power-first');
            shown.at(-1)?.add_style_class_name('andromeda-qs-power-last');
        };
        for (const i of this._powerMenu._getMenuItems())
            i.connectObject('notify::visible', syncEnds, this);
        syncEnds();
        this._powerMenu.connectObject('open-state-changed', (_menu, open) => {
            if (!this._alive(row))
                return;
            power.checked = open;
            chevron.icon_name = open ? 'pan-up-symbolic' : 'pan-down-symbolic';
            if (!open) {
                syncFirmware(false);
                syncPower();
                return;
            }
            actions.forceUpdate();
            const menu = this._powerMenu;
            sessionExit.canRestartToFirmware().catch(() => false).then(can => {
                if (this._powerMenu !== menu || !menu.isOpen)
                    return;
                // Without GNOME's prompt no dialog would open to confirm it.
                canFirmware = can && new Gio.Settings({schema_id: 'org.gnome.SessionManager'}).get_boolean('logout-prompt');
                syncFirmware(altHeld());
            });
        }, this);
        this._menu.connectObject('open-state-changed', (_menu, open) => {
            if (!open)
                this._powerMenu.close();
        }, this);
        const screenshot = new QuickToggle({title: 'Screenshot', icon_name: 'screenshooter-symbolic'});
        screenshot.add_style_class_name('andromeda-qs-screenshot');
        screenshot.connectObject('clicked', () => {
            if (!Main.sessionMode.isGreeter && !Main.sessionMode.isLocked) {
                this._menu.close({animate: false});
                Main.screenshotUI.open().catch(logError);
            }
        }, this);
        this._screenshot = screenshot;
        this._watchActors(screenshot);
        this._grid.add_child(screenshot);
        const sync = () => {
            if (!this._alive(row) || this._gridDestroying)
                return;
            this._syncEditButton();
            settings.visible = Main.sessionMode.allowSettings;
            batteryButton.reactive = Main.sessionMode.allowSettings;
            batteryButton.can_focus = Main.sessionMode.allowSettings;
            batteryBox.opacity = Main.sessionMode.allowSettings ? 255 : 97;
            this._syncPeripheralBatteries();
            screenshot.visible = !Main.sessionMode.isGreeter && !Main.sessionMode.isLocked;
            syncPower();
            this._powerMenu.close();
        };
        Main.sessionMode.connectObject('updated', sync, this);
        sync();
    }

    _buildPeripheralBatteries(toolbar, openPower) {
        const row = this._peripheralBatteryRow = stable(new St.BoxLayout({
            style_class: 'andromeda-qs-peripheral-batteries', orientation: Clutter.Orientation.HORIZONTAL,
        }));
        const scroll = this._peripheralBatteryScroll = stable(new St.ScrollView({
            style_class: 'andromeda-qs-peripheral-scroll', child: row, y_align: Clutter.ActorAlign.CENTER, visible: false,
            hscrollbar_policy: St.PolicyType.EXTERNAL, vscrollbar_policy: St.PolicyType.NEVER,
        }));
        const wheel = smoothWheelScroll(scroll, {horizontal: true});
        const pan = scroll.get_action('StScrollView pan');
        pan?.connectObject('recognize', wheel.stop, wheel);
        const adjustment = scroll.hadjustment;
        const syncMouseScrolling = () => {
            // St consumes scroll events even when the content fits.
            scroll.enable_mouse_scrolling = adjustment.upper - adjustment.page_size > adjustment.lower;
        };
        // St disposes the adjustment itself if the scroll view is destroyed first.
        const mouseScrollingIds = ['notify::upper', 'notify::page-size', 'notify::lower']
            .map(signal => adjustment.connect(signal, syncMouseScrolling));
        syncMouseScrolling();
        toolbar.add_child(scroll);
        this._watchActors(scroll, row);
        this._peripheralBatteryChips = new Map();
        this._openPeripheralPower = openPower;
        const chargingIcon = 'battery-charging-symbolic';
        this._peripheralChargingIcon = St.IconTheme.new().has_icon(chargingIcon)
            ? new Gio.ThemedIcon({name: chargingIcon})
            : new Gio.FileIcon({file: Gio.File.new_for_path(
                `${this._extension.path}/icons/andromeda-battery-category-symbolic.svg`)});
        const release = batteryModel.ref(() => this._syncPeripheralBatteries());
        const cleanup = this._releasePeripheralBatteries = (scrollDestroyed = false) => {
            if (this._releasePeripheralBatteries !== cleanup)
                return;
            this._releasePeripheralBatteries = null;
            toolbar.disconnectObject(wheel);
            pan?.disconnectObject(wheel);
            if (!scrollDestroyed) {
                scroll.disconnectObject(wheel);
                for (const id of mouseScrollingIds)
                    adjustment.disconnect(id);
                wheel.destroy();
            }
            release();
        };
        toolbar.connectObject('destroy', () => cleanup(), wheel);
        scroll.connectObject('destroy', () => cleanup(true), wheel);
    }

    _syncPeripheralBatteries() {
        const row = this._peripheralBatteryRow;
        const scroll = this._peripheralBatteryScroll;
        if (!this._alive(row) || !this._alive(scroll) || this._gridDestroying)
            return;
        const devices = quickSettingsPeripherals(batteryModel.peripherals);
        const ids = new Set(devices.map(device => device.id));
        const chips = this._peripheralBatteryChips;
        for (const [id, {button}] of chips) {
            if (!ids.has(id)) {
                chips.delete(id);
                button.destroy();
            }
        }
        devices.forEach((device, index) => {
            const {id, kind, name, coarse, charging, stale} = device;
            let chip = chips.get(id);
            if (!chip) {
                const content = stable(new St.BoxLayout({style_class: 'andromeda-qs-peripheral-content'}));
                const button = stable(new St.Button({style_class: 'andromeda-qs-peripheral-chip', child: content}));
                const icon = new St.Icon({y_align: Clutter.ActorAlign.CENTER});
                const label = new St.Label({y_align: Clutter.ActorAlign.CENTER});
                label.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
                const bolt = new St.Icon({style_class: 'andromeda-qs-peripheral-bolt',
                    gicon: this._peripheralChargingIcon, y_align: Clutter.ActorAlign.CENTER});
                content.add_child(icon);
                content.add_child(label);
                content.add_child(bolt);
                button.connectObject('clicked', this._openPeripheralPower, 'key-focus-in', () => {
                    const adjustment = scroll.hadjustment;
                    adjustment.remove_transition('value');
                    const fade = scroll.get_effect('fade')?.fade_margins.left ?? 0;
                    const rtl = row.get_text_direction() === Clutter.TextDirection.RTL;
                    adjustment.value = peripheralChipScrollValue(button.allocation, adjustment, fade, rtl);
                }, this);
                row.add_child(button);
                chip = {button, icon, label, bolt};
                chips.set(id, chip);
            }
            const {button, icon, label, bolt} = chip;
            if (row.get_child_at_index(index) !== button)
                row.set_child_at_index(button, index);
            if (chip.kind !== kind) {
                icon.icon_name = peripheralBatteryIcon(kind);
                chip.kind = kind;
            }
            label.text = peripheralBatteryText(device);
            bolt.visible = charging;
            button.reactive = Main.sessionMode.allowSettings;
            button.can_focus = button.reactive;
            button.opacity = stale ? 153 : 255;
            button.accessible_name = `${name}: ${label.text}${coarse ? '' : ' battery'}${charging ? ', charging' : ''}`;
            if (peripheralAlertLevel(device))
                button.add_style_class_name('andromeda-qs-peripheral-low');
            else
                button.remove_style_class_name('andromeda-qs-peripheral-low');
        });
        scroll.visible = devices.length > 0;
    }

    _alignPowerMenu(pointer, button) {
        const original = Object.hasOwn(pointer, '_reposition') ? pointer._reposition : null;
        const prototype = Object.getPrototypeOf(pointer);
        const feature = this;
        // stock: ui/boxpointer.js BoxPointer
        pointer._reposition = function (box, ...args) {
            // Resolve the prototype method at call time so WindowMenuAnchor can still wrap it.
            const result = (original ?? prototype._reposition).call(this, box, ...args);
            if (!feature._enabled || !button.has_allocation())
                return result;
            const rtl = button.get_text_direction() === Clutter.TextDirection.RTL;
            const extents = button.get_transformed_extents();
            const edge = rtl ? extents.get_top_left() : extents.get_bottom_right();
            const [valid, x] = this.get_parent().transform_stage_point(edge.x, edge.y);
            // Use the width just allocated from the popup's preferred size, including Large Text.
            if (valid && Number.isFinite(x))
                box.set_origin(Math.round(rtl ? x : x - box.get_width()), box.y1);
            return result;
        };
        this._restorePowerMenuPosition = () => {
            if (original)
                pointer._reposition = original;
            else
                delete pointer._reposition;
        };
    }

    // Read the position and width after the grid is allocated. Stock bindings forward
    // relayouts immediately, even when disabled. A tile resource-scale update during
    // stage-view traversal otherwise dirties both the overlay and its grid placeholder.
    _pinOverlay() {
        const overlay = this._menu._overlay;
        const boxPointer = this._menu._boxPointer;
        const bindings = overlay.get_constraints().filter(c => c instanceof Clutter.BindConstraint);
        const x = bindings.find(c => c.source === boxPointer && c.coordinate === Clutter.BindCoordinate.X);
        const y = bindings.find(c => c.source === boxPointer && c.coordinate === Clutter.BindCoordinate.Y);
        const width = bindings.find(c => c.source === this._grid && c.coordinate === Clutter.BindCoordinate.WIDTH);
        if (!x || !y || !width)
            return;
        this._overlayBindings = [x, y, width];
        for (const c of this._overlayBindings)
            overlay.remove_constraint(c);
        this._overlayConstraint = new AllocationBindConstraint(boxPointer, this._grid, x, y);
        overlay.add_constraint(this._overlayConstraint);
        // Stock writes these offsets in a BEFORE_REDRAW later.
        const place = () => {
            if (this._alive(overlay) && Number.isFinite(x.offset) && Number.isFinite(y.offset))
                overlay.queue_relayout();
        };
        x.connectObject('notify::offset', place, this);
        y.connectObject('notify::offset', place, this);
    }

    _restoreOverlay() {
        const overlay = this._menu._overlay;
        const bindings = this._overlayBindings;
        if (!bindings)
            return;
        const positions = bindings.slice(0, 2);
        for (const binding of positions)
            binding.disconnectObject(this);
        if (!this._alive(overlay))
            return;

        // Removing the grid from the slot clears its allocation while QS is closed.
        // Stock's queued BEFORE_REDRAW transforms can then write NaN into the X/Y
        // offsets, even after we hand the overlay back. Keep the offsets finite
        // until Mutter has run that batch of callbacks.
        const stage = global.stage;
        const owner = {};
        const release = () => {
            stage.disconnectObject(owner);
            overlay.disconnectObject(owner);
            for (const binding of positions)
                binding.disconnectObject(owner);
        };
        for (const binding of positions) {
            let lastOffset = 0;
            const repair = () => {
                const offset = binding.offset;
                if (Number.isFinite(offset))
                    lastOffset = offset;
                else
                    binding.offset = lastOffset;
            };
            repair();
            binding.connectObject('notify::offset', repair, owner);
        }
        overlay.connectObject('destroy', release, owner);
        stage.connectObject('before-update', release, GObject.ConnectFlags.AFTER, owner);

        overlay.remove_constraint(this._overlayConstraint);
        for (const binding of bindings)
            overlay.add_constraint(binding);
        stage.queue_redraw();
    }

    _restyle(item) {
        if (!this._enabled || this._gridDestroying)
            return;
        const paired = item === this._nightLight?.toggle;
        if (!paired) {
            if (item instanceof QuickSlider)
                this._restyleSlider(item);
            else if (item instanceof QuickToggle || item instanceof QuickMenuToggle)
                this._restyleTile(item);
        }
        const labelsToWrap = this._tiles.get(item)?.labelsToWrap;
        if (labelsToWrap?.length) {
            for (const pending of labelsToWrap) {
                const {label} = pending;
                if (!this._alive(label) || label.opacity === 0)
                    continue;
                // Keep the stock ellipsis out of paint without changing layout.
                pending.opacity = label.opacity;
                label.opacity = 0;
            }
            this._pendingTileWraps.add(item);
            this._queueTileLabels();
        }
        if (!paired)
            this._queueEdit();
    }

    _syncGridPresentation(presented) {
        if (this._gridPresented === presented)
            return;
        this._gridPresented = presented;
        for (const marquee of this._tileMarquees)
            marquee.presented = presented;
    }

    _queueTileLabels() {
        if (!this._enabled || this._gridDestroying || this._tileWrapLater)
            return;
        // menu-closed can run inside an unmap. Leave that stack and check again
        // in case another open or close started before this callback.
        this._tileWrapLater = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._tileWrapLater = 0;
            if (!this._enabled || this._gridDestroying || this._menu._grid !== this._grid)
                return GLib.SOURCE_REMOVE;
            const {actor, isOpen, _boxPointer: pointer} = this._menu;
            if (!this._alive(pointer))
                return GLib.SOURCE_REMOVE;
            const boxMoving = isOpen
                ? ['opacity', 'translation-x', 'translation-y', 'scale-x', 'scale-y']
                    .some(property => pointer.get_transition(property))
                : actor.mapped || pointer.mapped;
            const transitioning = boxMoving || this._shadeReveal?.running ||
                this._details?.transitioning || this._edit?.transitioning;
            const gridShown = isOpen && this._grid.mapped && this._grid.opacity === 255;
            // A shade pull clips the open grid. Keep its pass through a snap-back.
            // A fresh presentation starts after the motion settles.
            this._syncGridPresentation(gridShown && (this._gridPresented || !transitioning));
            for (const item of this._pendingTileWraps) {
                const {labelsToWrap} = this._tiles.get(item);
                // Pairing can park Night Light outside the grid until brightness goes away.
                if (item.get_parent() !== this._grid) {
                    this._restorePendingLabels(labelsToWrap);
                    continue;
                }
                if (transitioning)
                    continue;
                this._pendingTileWraps.delete(item);
                for (const pending of labelsToWrap.splice(0)) {
                    const {label} = pending;
                    if (!this._alive(label))
                        continue;
                    const restore = () => this._restorePendingLabels([pending]);
                    const marquee = wrapTileLabel(label, restore);
                    if (!marquee) {
                        restore();
                        continue;
                    }
                    marquee.presented = this._gridPresented;
                    this._tileMarquees.add(marquee);
                    marquee.connect('destroy', () => this._tileMarquees.delete(marquee));
                }
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    // A Googlebook shows Night Light as a round button beside the brightness slider
    // (SystemUIDesktopOverlay's config_qsShowNightLightButtonNextToBrightnessSlider), not as
    // a tile. While the slider shows, the tile leaves the grid for a button bound to it.
    _pairNightLight() {
        if (this._gridDestroying || (this._menu.isOpen === false && this._menu._boxPointer?.mapped))
            return;
        const children = this._grid.get_children();
        const brightness = QuickSettingsFeature.#brightnessSliders.map(name => children.find(c =>
            this._sliders.has(c) && this._alive(c) && c.constructor.name === name && c.visible)).find(Boolean);
        if (this._nightLight?.brightness !== brightness)
            this._unpairNightLight();
        if (!brightness)
            return;
        const firstSlider = this._grid.get_children().find(c => c instanceof QuickSlider);
        const moved = firstSlider !== brightness;
        if (this._nightLight) {
            const {toggle} = this._nightLight;
            if (toggle.get_parent() === this._grid)
                this._grid.remove_child(toggle);
            if (moved) {
                this._grid.set_child_below_sibling(brightness, firstSlider);
                this._nightLight.moved = true;
            }
            return;
        }
        const toggle = this._grid.get_children().find(c => c.constructor.name === 'NightLightToggle' && this._alive(c));
        if (!toggle)
            return;
        const icon = new St.Icon();
        const button = new St.Button({
            style_class: 'icon-button flat chromeos-qs-slider-side',
            child: icon,
            toggle_mode: true,
            can_focus: true,
            y_align: Clutter.ActorAlign.CENTER,
            accessible_name: toggle.title,
        });
        const bindings = [
            toggle.bind_property('gicon', icon, 'gicon', GObject.BindingFlags.SYNC_CREATE),
            toggle.bind_property('checked', button, 'checked',
                GObject.BindingFlags.SYNC_CREATE | GObject.BindingFlags.BIDIRECTIONAL),
            toggle.bind_property('visible', button, 'visible', GObject.BindingFlags.SYNC_CREATE),
        ];
        this._sliders.get(brightness).box.add_child(button);
        // Brightness leads the sliders, above volume, as on Android.
        const brightnessSibling = this._stockSibling(brightness);
        const sibling = this._stockSibling(toggle);
        if (moved)
            this._grid.set_child_below_sibling(brightness, firstSlider);
        // Keep the stock restore position when a custom layout moves the tile.
        this._nightLight = {toggle, brightness, button, icon, bindings, sibling, brightnessSibling, moved};
        this._watchActors(toggle, brightness, button, brightnessSibling, sibling);
        // The tile restyling owns other handlers on the toggle.
        this._nightLight.destroyId = toggle.connect('destroy', () => this._unpairNightLight(toggle));
        this._grid.remove_child(toggle);
        this._extension._features?.get('qs-icon-motion')?.queueSync();
    }

    _stockSibling(item) {
        const order = this._edit?._stockOrder;
        const index = order?.indexOf(item) ?? -1;
        if (index === -1)
            return item.get_next_sibling();
        return order.slice(index + 1).find(actor => this._alive(actor) && actor.get_parent() === this._grid);
    }

    _restoreNightLightTile({toggle, sibling} = this._nightLight) {
        if (this._gridDestroying || !this._alive(this._grid) || !this._alive(toggle) || toggle.get_parent())
            return;
        const visible = toggle.visible;
        if (this._alive(sibling) && sibling.get_parent() === this._grid)
            this._grid.insert_child_below(toggle, sibling);
        else
            this._grid.add_child(toggle);
        // Clutter can show the actor when it is parented again.
        if (toggle.visible !== visible)
            toggle.visible = visible;
    }

    _restorePendingNightLightTile() {
        const tile = this._pendingNightLightTile;
        this._pendingNightLightTile = null;
        if (!tile)
            return;
        const {toggle} = tile;
        if (this._gridDestroying) {
            if (this._alive(toggle) && !toggle.get_parent())
                toggle.destroy();
        } else {
            this._restoreNightLightTile(tile);
        }
    }

    _restoreBrightnessOrder() {
        const {brightness, brightnessSibling, moved} = this._nightLight;
        if (!moved || this._gridDestroying || !this._alive(brightness) || brightness.get_parent() !== this._grid)
            return;
        if (this._alive(brightnessSibling) && brightnessSibling.get_parent() === this._grid)
            this._grid.set_child_below_sibling(brightness, brightnessSibling);
        else if (this._alive(this._buildRow))
            this._grid.set_child_below_sibling(brightness, this._buildRow);
        else
            this._grid.set_child_above_sibling(brightness, null);
    }

    _unpairNightLight(dying = null) {
        if (!this._nightLight)
            return;
        const {toggle, brightness, button, bindings, destroyId, sibling} = this._nightLight;
        if (this._alive(toggle)) {
            toggle.disconnect(destroyId);
            if (this._alive(button)) {
                for (const binding of bindings)
                    binding.unbind();
            }
        }
        if (dying !== toggle && this._alive(toggle)) {
            this._pendingNightLightTile = {toggle, sibling};
            // menu-closed queues _syncEdit after the popup leaves the unmap stack.
            const defer = !this._gridDestroying && dying === brightness &&
                this._menu.isOpen === false && this._menu._boxPointer?.mapped;
            if (!defer)
                this._restorePendingNightLightTile();
        }
        if (dying !== brightness)
            this._restoreBrightnessOrder();
        if (this._alive(button))
            button.destroy();
        this._nightLight = null;
        this._extension?._features?.get('qs-icon-motion')?.queueSync();
    }

    // Android's tiles (SystemUI qs/panels/ui/compose/infinitegrid/Tile.kt): a toggle with
    // details is dual-target. Its icon toggles it and the rest of the tile opens the details,
    // here the toggle's menu, so GNOME's separate menu arrow is hidden. Keyboard activation
    // still toggles, and the Menu key opens the menu as upstream's does.
    _restyleTile(item) {
        if (this._tiles.has(item))
            return;
        this._watchActors(item);
        item.add_style_class_name('chromeos-qs-tile');
        const saved = {labelsToWrap: [], labelEllipses: []};
        this._tiles.set(item, saved);
        item.connectObject('destroy', () => {
            this._tiles.delete(item);
            this._pendingTileWraps.delete(item);
            this._restorePendingLabels(saved.labelsToWrap);
        }, this);
        const focus = item.constructor.name === 'FocusToggle';
        const contents = item instanceof QuickMenuToggle ? item._box.get_first_child() : item;
        if (item.constructor.name === 'KeyboardBrightnessToggle')
            saved.keyboard = this._installKeyboardGlyph(item, contents._icon);
        const [title, subtitle] = focus ? [item.titleLabel, item.subtitleLabel] : [contents._title, contents._subtitle];
        const wrapsTitle = item.constructor.name === 'DoNotDisturbToggle';
        const rtl = item.get_text_direction() === Clutter.TextDirection.RTL;
        for (const label of [title, subtitle]) {
            // The Quick note subtitle is a colored chip and keeps its ellipsis.
            if (!label || (label === contents._subtitle && item.has_style_class_name('andromeda-qs-quick-note')))
                continue;
            this._watchActors(label);
            if (wrapsTitle && label === title) {
                const {line_wrap, line_wrap_mode, ellipsize} = label.clutter_text;
                saved.titleStyle = {label, props: {line_wrap, line_wrap_mode, ellipsize}};
                // The full name fits on two lines within the dual-target tile.
                Object.assign(label.clutter_text, {line_wrap: true,
                    line_wrap_mode: Pango.WrapMode.WORD,
                    ellipsize: rtl ? Pango.EllipsizeMode.END : Pango.EllipsizeMode.NONE});
            } else if (rtl) {
                // Let Pango keep the reading start of each title and subtitle, including mixed scripts.
                const {ellipsize} = label.clutter_text;
                saved.labelEllipses.push({label, ellipsize});
                label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            } else {
                saved.labelsToWrap.push({label});
            }
        }
        if (title?.get_preferred_height && subtitle?.get_preferred_height) {
            const labelsBox = focus ? title.get_parent() : tileLabelsBox(contents);
            const subtitleState = focus
                ? {source: subtitle, signal: 'notify::text', shouldShow: () => subtitle.text !== ''}
                : {source: contents, signal: 'notify::subtitle', shouldShow: () => contents.subtitle !== null};
            saved.restoreLabelFit = this._fitTileSubtitle(item, title, subtitle, labelsBox, subtitleState, wrapsTitle);
        }
        // Focus supplies two real buttons, including separate accessible names.
        if (focus || !(item instanceof QuickMenuToggle))
            return;
        const menuButton = item._menuButton;
        this._watchActors(contents, menuButton);
        // Upstream forwards every click on the toggle's contents as the item's own click;
        // that is now decided per click.
        const forwardId = GObject.signal_handler_find(contents, {signalId: 'clicked'});
        if (!forwardId || !(contents instanceof QuickToggle) || !menuButton)
            return;
        GObject.signal_handler_block(contents, forwardId);
        Object.assign(saved, {contents, forwardId});
        // Contents stay out of toggle mode; activate the item like a native click instead.
        contents.connectObject('clicked', (_contents, button) => {
            if (item.menuEnabled && !item.has_style_class_name('andromeda-qs-small') &&
                !this._onTileIcon(saved.keyboard?.glyph ?? contents._icon)) {
                item.menu.open();
                return;
            }
            activateTile(item, button);
        }, this);
        // The bindings upstream sets run first, so the arrow stays hidden and the contents
        // stay out of toggle mode.
        const sync = () => {
            menuButton.visible = false;
            contents.toggleMode = false;
            if (item.menuEnabled)
                item.add_style_class_name('chromeos-qs-dual');
            else
                item.remove_style_class_name('chromeos-qs-dual');
        };
        item.connectObject(
            'notify::menu-enabled', sync,
            'notify::toggle-mode', sync, this);
        sync();
    }

    _installKeyboardGlyph(tile, stock) {
        const slider = tile._sliderItem;
        const glyph = new SliderGlyph({kind: 'keyboard', icon_size: 20,
            style_class: stock.style_class});
        const parent = stock.get_parent();
        const visible = stock.visible;
        stock.hide();
        parent.insert_child_at_index(glyph, parent.get_children().indexOf(stock));
        this._watchActors(stock, glyph);
        // The compact tile layout still updates the stock icon's alignment.
        const syncLayout = () => {
            const {x_align, y_align, x_expand, y_expand} = stock;
            Object.assign(glyph, {x_align, y_align, x_expand, y_expand});
        };
        stock.connectObject('notify::x-align', syncLayout, 'notify::y-align', syncLayout,
            'notify::x-expand', syncLayout, 'notify::y-expand', syncLayout, glyph);
        const sync = () => glyph.setLevel(slider.value / 100);
        slider.connectObject('notify::value', sync, glyph);
        syncLayout();
        sync();
        return {stock, glyph, visible};
    }

    // Large Text: the fixed 56dp tile body can't always hold both lines, so the
    // subtitle drops and the title centers. Do Not Disturb can also shorten its wrap.
    _fitTileSubtitle(item, title, subtitle, labelsBox, {source, signal, shouldShow}, wrapsTitle) {
        if (!labelsBox)
            return null;
        this._watchActors(title, subtitle, labelsBox, source);
        const owner = {};
        let idle = 0, fitted = false, showSubtitle = true;
        const titleStyle = wrapsTitle ? title.get_style() : null;
        const titleOpacity = wrapsTitle ? title.opacity : 255;
        const titleEllipsize = title.clutter_text.ellipsize;
        const restoreTitle = () => {
            title.set_style(titleStyle);
            title.opacity = titleOpacity;
            title.clutter_text.ellipsize = titleEllipsize;
        };
        const cancel = () => {
            if (idle)
                GLib.source_remove(idle);
            idle = 0;
        };
        const queue = () => {
            if (idle || !this._enabled || !this._alive(item) || (!fitted && !largeTextEnabled()))
                return;
            idle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                idle = 0;
                if (![title, subtitle, labelsBox, source].every(actor => this._alive(actor)) || !title.get_stage())
                    return GLib.SOURCE_REMOVE;
                const wasFitted = fitted;
                fitted = largeTextEnabled();
                showSubtitle = shouldShow();
                if (!fitted) {
                    subtitle.visible = showSubtitle;
                    if (wrapsTitle && wasFitted)
                        restoreTitle();
                    return GLib.SOURCE_REMOVE;
                }

                const boxNode = labelsBox.get_theme_node();
                const width = labelsBox.allocation.get_width();
                const labelWidth = width > 0 ? boxNode.adjust_for_width(width) : -1;
                const scale = this._themeContext.scale_factor;
                let budget = boxNode.adjust_for_height(56 * scale);
                const subtitleHeight = showSubtitle ? subtitle.get_preferred_height(-1)[1] + boxNode.get_length('spacing') : 0;
                if (wrapsTitle) {
                    const node = title.get_theme_node();
                    const textWidth = node.adjust_for_width(labelWidth);
                    budget = node.adjust_for_height(budget);
                    const wholeTitle = wholeLineHeight(title, textWidth, Infinity, 2, Pango.WrapMode.WORD);
                    showSubtitle &&= Math.ceil(wholeTitle + subtitleHeight) <= budget;
                    const available = budget - (showSubtitle ? subtitleHeight : 0);
                    const height = wholeTitle <= available ? wholeTitle :
                        wholeLineHeight(title, textWidth, available, 2, Pango.WrapMode.WORD);
                    const size = `${height / scale}px`;
                    const style = `${titleStyle ? `${titleStyle.replace(/;\s*$/u, '')}; ` : ''}height: ${size}; max-height: ${size};`;
                    if (title.get_style() !== style)
                        title.set_style(style);
                    // Pango still paints the first line at zero height.
                    title.opacity = height > 0 ? titleOpacity : 0;
                    title.clutter_text.ellipsize = Pango.EllipsizeMode.END;
                } else if (showSubtitle) {
                    const titleHeight = title.get_preferred_height(labelWidth)[1];
                    showSubtitle = Math.ceil(titleHeight + subtitleHeight) <= budget;
                }
                subtitle.visible = showSubtitle;
                return GLib.SOURCE_REMOVE;
            });
        };
        labelsBox.connectObject('notify::allocation', queue, owner);
        title.connectObject('style-changed', queue, 'notify::mapped', queue, 'notify::text', queue, owner);
        title.clutter_text.connectObject('resource-scale-changed', queue, owner);
        subtitle.connectObject('style-changed', queue, 'notify::visible', () => {
            // Focus also writes visibility on timer updates that leave the text unchanged.
            if (subtitle.visible && !showSubtitle)
                queue();
        }, owner);
        source.connectObject(signal, queue, owner);
        item.connectObject('destroy', cancel, owner);
        queue();
        return () => {
            cancel();
            if (this._alive(title))
                title.clutter_text.disconnectObject(owner);
            for (const actor of new Set([labelsBox, title, subtitle, source, item])) {
                if (this._alive(actor))
                    actor.disconnectObject(owner);
            }
            if (this._alive(subtitle) && this._alive(source))
                subtitle.visible = shouldShow();
            if (wrapsTitle && fitted && this._alive(title))
                restoreTitle();
        };
    }

    // Whether the pointer or touch that clicked a dual-target tile is over its icon. Anything
    // else, like a key, toggles.
    _onTileIcon(icon) {
        const event = Clutter.get_current_event();
        if (!event || ![Clutter.EventType.BUTTON_PRESS, Clutter.EventType.BUTTON_RELEASE,
            Clutter.EventType.TOUCH_BEGIN, Clutter.EventType.TOUCH_END].includes(event.type()))
            return true;
        const [x, y] = event.get_coords();
        const [iconX, iconY] = icon.get_transformed_position();
        const [width, height] = icon.get_transformed_size();
        return x >= iconX && x < iconX + width && y >= iconY && y < iconY + height;
    }

    _restorePendingLabels(labelsToWrap) {
        for (const pending of labelsToWrap) {
            const {label, opacity} = pending;
            pending.opacity = undefined;
            if (opacity !== undefined && this._alive(label) && label.opacity === 0)
                label.opacity = opacity;
        }
    }

    _unstyleTile(item, saved) {
        if (!this._alive(item))
            return;
        item.disconnectObject(this);
        item.remove_style_class_name('chromeos-qs-tile');
        item.remove_style_class_name('chromeos-qs-dual');
        saved.restoreLabelFit?.();
        this._restorePendingLabels(saved.labelsToWrap);
        if (saved.keyboard) {
            const {stock, glyph, visible} = saved.keyboard;
            destroyFromStockParent(glyph);
            if (this._alive(stock))
                stock.visible = visible;
        }
        const titleStyle = saved.titleStyle;
        if (this._alive(titleStyle?.label))
            Object.assign(titleStyle.label.clutter_text, titleStyle.props);
        for (const {label, ellipsize} of saved.labelEllipses) {
            if (this._alive(label))
                label.clutter_text.ellipsize = ellipsize;
        }
        if (this._alive(saved.contents)) {
            saved.contents.disconnectObject(this);
            GObject.signal_handler_unblock(saved.contents, saved.forwardId);
            saved.contents.toggleMode = item.toggleMode;
        }
        if (this._alive(item._menuButton))
            item._menuButton.visible = item.menuEnabled;
    }

    // Overlay the slider's icon on Android's split track, with the menu arrow as a separate
    // round button after it. The fill is a separate actor so value changes can ease instead
    // of jumping.
    _restyleSlider(item) {
        if (this._sliders.has(item))
            return;
        const box = item.get_child();
        const icon = item._iconButton;
        const slider = item.slider;
        const bin = slider.get_parent();
        const fill = new SliderFill({style_class: 'chromeos-qs-slider-fill'});
        const thumb = new St.Widget({style_class: 'chromeos-qs-slider-thumb'});
        const rest = new St.Widget({style_class: 'chromeos-qs-slider-rest'});
        // The icon's color follows the track under it. Restyling it during allocation would
        // queue another relayout, so it waits until just before the frame is drawn.
        let laterId = 0;
        let active = true;
        const iconOpacity = icon.opacity;
        const onIconPlaced = update => {
            if (!this._enabled || !active)
                return;
            if (laterId)
                global.compositor.get_laters().remove(laterId);
            laterId = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
                laterId = 0;
                if (this._enabled && active)
                    update();
                return GLib.SOURCE_REMOVE;
            });
        };
        const overlay = new St.Widget({
            layout_manager: new SliderOverlayLayout({fill, thumb, rest, icon}, onIconPlaced),
            x_expand: true,
        });
        this._watchActors(item, box, icon, slider, bin, overlay, item._menuButton);
        box.remove_child(bin);
        box.remove_child(icon);
        overlay.add_child(rest);
        overlay.add_child(fill);
        overlay.add_child(thumb);
        overlay.add_child(bin);
        overlay.add_child(icon);
        box.insert_child_at_index(overlay, 0);
        this._sliders.set(item, {box, icon, bin, overlay,
            cancelLater: () => {
                active = false;
                if (laterId)
                    global.compositor.get_laters().remove(laterId);
                laterId = 0;
                if (this._alive(icon)) {
                    icon.remove_all_transitions();
                    icon.opacity = iconOpacity;
                }
            }});
        box.add_style_class_name('chromeos-qs-slider');
        item._menuButton.add_style_class_name('chromeos-qs-slider-menu');
        if (['OutputStreamSlider', 'InputStreamSlider'].includes(item.constructor.name)) {
            const saved = this._sliders.get(item);
            const feature = this;
            const generation = this._mediaGeneration;
            const addDevice = item._addDevice;
            saved.addDevice = Object.getOwnPropertyDescriptor(item, '_addDevice');
            saved.restoreDevices = () => {
                for (const [id, row] of item._deviceItems) {
                    const device = item._lookupDevice(id);
                    if (device && this._alive(row.label))
                        row.label.text = device.origin
                            ? `${device.description} – ${device.origin}` : device.description;
                }
            };
            const relabel = id => {
                const device = item._lookupDevice(id);
                const row = item._deviceItems.get(id);
                if (!device || !row)
                    return;
                this._watchActors(row.label);
                const stream = item._control.lookup_stream_id(device.get_stream_id());
                const name = device.origin ? `${device.description} – ${device.origin}` : device.description;
                row.label.text = audioDeviceName(name,
                    stream?.get_name(), device.port_name);
            };
            // stock: ui/status/volume.js StreamSlider
            item._addDevice = function (id) {
                const result = addDevice.call(this, id);
                if (feature._enabled && feature._mediaGeneration === generation)
                    relabel(id);
                return result;
            };
            for (const id of item._deviceItems.keys())
                relabel(id);
            saved.notifyVolumeChange = Object.getOwnPropertyDescriptor(item, '_notifyVolumeChange');
            const notifyVolumeChange = item._notifyVolumeChange;
            // stock: ui/status/volume.js StreamSlider
            item._notifyVolumeChange = function () {
                if (!feature._enabled || feature._mediaGeneration !== generation)
                    return notifyVolumeChange.call(this);
                if (this._volumeCancellable)
                    this._volumeCancellable.cancel();
                this._volumeCancellable = null;
                if (this._stream.state === Gvc.MixerStreamState.RUNNING)
                    return;
                this._volumeCancellable = new Gio.Cancellable();
                const player = global.display.get_sound_player();
                player.play_from_theme('audio-volume-change', 'Volume changed', this._volumeCancellable);
            };
            saved.restoreMutedLevel = keepMutedLevel(item);
            const syncMuted = () => setSliderMuted([fill, thumb, icon], !!item.stream?.is_muted);
            item.connectObject('stream-updated', syncMuted, this);
            slider.connectObject('drag-end', () => unmuteOnRelease(item.stream, slider), this);
            syncMuted();
        }
        const installGlyph = kind => {
            const saved = this._sliders.get(item);
            saved.iconChild = icon.child;
            const glyph = new SliderGlyph({kind, icon_size: 20, style_class: saved.iconChild?.style_class ?? null});
            const release = holdStable(icon);
            icon.child = glyph;
            release();
            this._watchActors(saved.iconChild, glyph);
            return glyph;
        };
        if (item.constructor.name === 'OutputStreamSlider') {
            this._sliders.get(item).releaseOutputIcons = acquireOutputIcons(item);
            const tune = new St.Button({style_class: 'icon-button flat chromeos-qs-slider-side',
                child: new St.Icon({gicon: new Gio.FileIcon({file: Gio.File.new_for_path(
                    `${this._extension.path}/icons/tune-symbolic.svg`)}), icon_size: 20}),
                accessible_name: 'Audio', can_focus: true, y_align: Clutter.ActorAlign.CENTER});
            stable(tune);
            tune.connectObject('clicked', () => this._details.openPage('Audio'), this);
            const sync = () => {
                tune.visible = Main.sessionMode.allowSettings;
                tune.reactive = Main.sessionMode.allowSettings;
                tune.can_focus = Main.sessionMode.allowSettings;
                tune.child.opacity = 255;
            };
            Main.sessionMode.connectObject('updated', sync, tune);
            sync();
            box.add_child(tune);
            const saved = this._sliders.get(item);
            saved.tune = tune;
            saved.menuVisible = item._menuButton.visible;
            const hide = () => (item._menuButton.visible = false);
            saved.menuVisibleId = item._menuButton.connect('notify::visible', hide);
            hide();
            const glyph = installGlyph('volume');
            this._watchActors(tune);
            const syncLevel = () => {
                if (this._alive(glyph))
                    glyph.setLevel(Math.min(1, slider.value), !!item.stream?.is_muted);
            };
            const syncIcon = () => {
                if (!this._alive(glyph))
                    return;
                glyph.setMuted(item.stream?.is_muted);
                glyph.setIconName(item.getIcon() ?? 'audio-volume-high-symbolic');
            };
            slider.connectObject('notify::value', syncLevel, 'notify::maximum-value', syncLevel, this);
            item.connectObject('stream-updated', syncIcon, 'notify::icon-name', syncIcon, this);
            syncLevel();
            syncIcon();
        } else if (item.constructor.name === 'InputStreamSlider') {
            const glyph = installGlyph('microphone');
            const syncIcon = () => {
                if (this._alive(glyph))
                    glyph.setIconName(item.getIcon() ?? item.iconName);
            };
            item.connectObject('stream-updated', syncIcon, 'notify::icon-name', syncIcon, this);
            syncIcon();
        } else if (item === Main.panel.statusArea.quickSettings._brightness?.quickSettingsItems[0] ||
            item === this._extension._features?.get('ddc-brightness')?._item) {
            const glyph = installGlyph('brightness');
            const syncIcon = () => {
                if (this._alive(glyph))
                    glyph.setLevel(slider.value / slider.maximum_value);
            };
            slider.connectObject('notify::value', syncIcon, 'notify::maximum-value', syncIcon, this);
            syncIcon();
        }

        // Ease the press-on-track jump once; every subsequent motion is direct.
        const sync = animate => {
            const target = slider.maximumValue > 0
                ? Math.min(slider.value / slider.maximumValue, 1) : 0;
            if (animate && St.Settings.get().reducedMotion !== St.ReducedMotion.REDUCE) {
                fill.ease_property('progress', target, {duration: motionTime(250),
                    mode: Clutter.AnimationMode.EASE_OUT_CUBIC});
                const transition = fill.get_transition('progress');
                if (transition)
                    setTimelineBezier(transition, ...STANDARD);
            } else {
                fill.remove_all_transitions();
                fill.progress = target;
            }
        };
        const drag = trackSliderDrag(slider, item, sync);
        this._sliders.get(item).drag = drag;
        slider.connectObject(
            'drag-begin', () => drag.begin(),
            'drag-end', () => drag.end(),
            'notify::value', () => {
                if (!drag.motion)
                    sync(!drag.phase);
            },
            'notify::maximum-value', () => sync(!drag.phase), this);
        sync(false);
        const animationSettings = St.Settings.get();
        const settle = () => {
            if (animationSettings.enable_animations && animationSettings.reducedMotion !== St.ReducedMotion.REDUCE)
                return;
            sync(false);
            overlay.layout_manager.updateIcon(overlay);
        };
        animationSettings.connectObject('notify::enable-animations', settle,
            'notify::reduced-motion', settle, overlay);
        item.connectObject(
            'destroy', () => {
                if (item === this._nightLight?.brightness) {
                    this._unpairNightLight(item);
                    this._queueEdit();
                }
                this._sliders.get(item).cancelLater();
                if (this._alive(slider))
                    drag.destroy();
                const originalIcon = this._sliders.get(item).iconChild;
                if (this._alive(originalIcon))
                    originalIcon.destroy();
                this._sliders.delete(item);
            }, this);
        if (QuickSettingsFeature.#brightnessSliders.includes(item.constructor.name))
            item.connectObject('notify::visible', () => this._queueEdit(), this);
    }

    _unstyleSlider(item, {box, icon, bin, overlay, cancelLater, tune, iconChild, menuVisible, menuVisibleId,
        addDevice, restoreDevices, notifyVolumeChange, restoreMutedLevel, releaseOutputIcons, drag}) {
        cancelLater();
        if (!this._alive(item)) {
            releaseOutputIcons?.();
            return;
        }
        item.disconnectObject(this);
        if (this._alive(item.slider)) {
            drag.destroy();
            item.slider.disconnectObject(this);
        }
        releaseOutputIcons?.();
        if (restoreDevices) {
            if (addDevice)
                Object.defineProperty(item, '_addDevice', addDevice);
            else
                delete item._addDevice;
            restoreDevices();
            if (notifyVolumeChange)
                Object.defineProperty(item, '_notifyVolumeChange', notifyVolumeChange);
            else
                delete item._notifyVolumeChange;
            if (this._alive(item.slider))
                restoreMutedLevel();
        }
        if (tune) {
            if (this._alive(item._menuButton)) {
                item._menuButton.disconnect(menuVisibleId);
                // Stock binds visible to menu-enabled, which may have changed since we saved it.
                item._menuButton.visible = item.menuEnabled ?? menuVisible;
            }
            if (this._alive(tune))
                tune.destroy();
        }
        if (this._alive(icon) && this._alive(iconChild)) {
            const release = holdStable(icon);
            if (this._alive(icon.child))
                icon.child.destroy();
            icon.child = iconChild;
            release();
        }
        for (const [index, actor] of [icon, bin].entries()) {
            if (!this._alive(actor))
                continue;
            if (this._alive(overlay) && actor.get_parent() === overlay)
                overlay.remove_child(actor);
            if (this._alive(box) && !actor.get_parent())
                box.insert_child_at_index(actor, index);
        }
        if (this._alive(overlay))
            overlay.destroy();
        if (this._alive(icon)) {
            icon.remove_style_class_name('chromeos-qs-slider-icon-rest');
            setSliderMuted([icon], false);
        }
        if (this._alive(box))
            box.remove_style_class_name('chromeos-qs-slider');
        if (this._alive(item._menuButton))
            item._menuButton.remove_style_class_name('chromeos-qs-slider-menu');
    }

    disable() {
        // Closing the editor and restoring stock actors can emit signals during teardown.
        this._enabled = false;
        this._restoreBluetooth?.();
        this._restoreBluetooth = null;
        cancelQuickSettingsOpen(this);
        resetPopupAnchor(this._menu);
        this._stopStyleWarmup(this._menu.actor);
        if (this._editLater)
            global.compositor.get_laters().remove(this._editLater);
        this._editLater = 0;
        if (this._tileWrapLater)
            global.compositor.get_laters().remove(this._tileWrapLater);
        this._tileWrapLater = 0;
        this._pendingTileWraps.clear();
        this._edit?.destroy();
        this._edit = null;
        this._releaseBattery?.();
        this._releaseBattery = null;
        this._releasePeripheralBatteries?.();
        this._mediaGeneration = null;
        this._settings.disconnectObject(this);
        this._themeContext?.disconnectObject(this);
        this._stopMotionTrace();
        this._pullDown.destroy();
        this._shadeReveal.destroy();
        this._details?.destroy();
        this._quickNote?.destroy();
        this._quickNote = null;
        Main.sessionMode.disconnectObject(this);
        this._menu.disconnectObject(this);
        if (this._alive(this._menu.actor))
            this._menu.actor.disconnectObject(this);
        if (this._alive(this._menu.box))
            removeSoftShadow(this._menu.box);
        this._actions?.disconnectObject(this);
        this._lockdownSettings?.disconnectObject(this);
        updateIndicator.unsubscribe(this);
        this._powerMenu?.disconnectObject(this);
        for (const binding of [...(this._toolbarBindings ?? []), ...(this._actionBindings ?? [])])
            binding.unbind();
        if (this._powerMenu && this._alive(this._powerMenu.actor)) {
            this._restorePowerMenuPosition?.();
            if (this._alive(this._powerMenu.box))
                removeSoftShadow(this._powerMenu.box);
            this._powerMenu.destroy();
        }
        if (this._alive(this._screenshot))
            this._screenshot.destroy();
        if (this._alive(this._buildRow))
            this._buildRow.destroy();
        if (this._alive(this._system) && !this._gridDestroying) {
            if (this._alive(this._toolbarContainer))
                this._system.remove_child(this._toolbarContainer);
            if (this._alive(this._stockToolbar))
                this._system.child = this._stockToolbar;
            if (this._alive(this._toolbarContainer))
                this._toolbarContainer.destroy();
        } else if (this._alive(this._stockToolbar)) {
            // The stock row was detached while our toolbar occupied SystemItem.
            this._stockToolbar.destroy();
        }
        if (this._alive(this._grid))
            this._grid.disconnectObject(this);
        this._unpairNightLight();
        if (this._pendingNightLightTile) {
            if (!this._gridDestroying && this._menu.isOpen === false && this._menu._boxPointer?.mapped)
                this._menu.close({animate: false});
            this._restorePendingNightLightTile();
        }
        this._destroyMedia();
        for (const [item, saved] of this._sliders)
            this._unstyleSlider(item, saved);
        for (const [item, saved] of this._tiles)
            this._unstyleTile(item, saved);
        for (const marquee of this._tileMarquees)
            restoreTileLabel(marquee);
        for (const actor of this._actors) {
            actor.disconnectObject(this);
            actor.disconnectObject(this._actorOwner);
        }
        this._restoreOverlay();
        if (this._editLater)
            global.compositor.get_laters().remove(this._editLater);
        for (const field of Object.keys(this))
            this[field] = null;
    }
}
