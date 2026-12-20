import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import GnomeBluetooth from 'gi://GnomeBluetooth?version=3.0';
import Gvc from 'gi://Gvc';
import Meta from 'gi://Meta';
import NM from 'gi://NM';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from '../lib/st.js';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {QuickMenuToggle, QuickSlider, QuickToggle} from 'resource:///org/gnome/shell/ui/quickSettings.js';
import {Slider} from 'resource:///org/gnome/shell/ui/slider.js';

import {adjustAnimationTime} from 'resource:///org/gnome/shell/misc/animationUtils.js';

import {appIcon} from '../lib/appIconOverrides.js';
import {currentApp, watchAppIdentity} from '../lib/appIdentity.js';
import {needsWifiPassword, openWifiDialog, wifiDialogEnabled, trackWifiFeedback} from '../lib/wifiDialogBridge.js';
import {appVolumeStream, audioDeviceName, streamPort} from '../lib/audioDevice.js';
import {symbolicAudioIcon} from '../lib/audioIcons.js';
import {unmuteOnRelease} from '../lib/mutedLevel.js';
import {trackMirrorDrag} from '../lib/sliderDrag.js';
import {GLASS_INK_CLASS} from '../lib/glassRegistration.js';
import {watchBluetoothActivity} from '../lib/bluetoothQuiet.js';
import {setTimelineBezier} from '../lib/easing.js';
import {kickFrame} from '../lib/frameKick.js';
import {tileLabelsBox} from '../lib/labelMarquee.js';
import {activateTile} from '../lib/qsTileWatch.js';
import {sleepUsageText} from '../lib/batteryCare.js';
import {batteryCare} from './batteryCare.js';

import {QrCode, QrSegment} from '../lib/qrcodegen/qrcodegen.js';
import {motionTime} from '../lib/motion.js';

function detailsDuration(duration) {
    return St.Settings.get().reducedMotion === St.ReducedMotion.REDUCE ? 0 : adjustAnimationTime(motionTime(duration));
}

const PAGES = {
    QuickShareToggle: ['Swoop Share', 'Share files with nearby devices', 'quick-share'],
    KeepDisplayOnToggle: ['Keep display on', "Your screen won't dim, lock or sleep while this is on"],
    FocusToggle: ['Focus', ''],
    NMWirelessToggle: ['Internet', 'Tap a network to connect'],
    BluetoothToggle: ['Bluetooth', 'Tap to connect or disconnect a device'],
    OutputStreamSlider: ['Audio', ''],
    BackgroundAppsToggle: ['Active apps', "These apps keep running even when you're not using them"],
};

const ActiveAppsToggle = GObject.registerClass(
class ActiveAppsToggle extends QuickToggle {});

// Only the icon sets the stack's preferred size. St stores CSS margins as
// unsigned values, so negative margins on a badge in BinLayout inflate the row.
const ActiveAppsIconLayout = GObject.registerClass(
class ActiveAppsIconLayout extends Clutter.LayoutManager {
    vfunc_get_preferred_width(container, forHeight) {
        return container.get_first_child()?.get_preferred_width(forHeight) ?? [0, 0];
    }

    vfunc_get_preferred_height(container, forWidth) {
        return container.get_first_child()?.get_preferred_height(forWidth) ?? [0, 0];
    }

    vfunc_allocate(container, box) {
        const [icon, badge] = container.get_children();
        icon?.allocate_align_fill(box, 0.5, 0.5, false, false);
        if (!badge?.visible)
            return;

        const [, , naturalWidth, naturalHeight] = badge.get_preferred_size();
        const width = Math.ceil(naturalWidth);
        const height = Math.ceil(naturalHeight);
        const {x1, x2, y1} = icon.allocation;
        const outset = 8 * St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const rtl = container.get_text_direction() === Clutter.TextDirection.RTL;
        const x = Math.round(rtl ? x1 - outset : x2 + outset - width);
        const y = Math.round(y1 - outset);
        badge.allocate(new Clutter.ActorBox({x1: x, y1: y, x2: x + width, y2: y + height}));
    }
});

function networkState(network) {
    const state = network?._device.active_connection?.state;
    return {
        connected: !!network?.is_active && state === NM.ActiveConnectionState.ACTIVATED,
        connecting: !!network?.is_active && state === NM.ActiveConnectionState.ACTIVATING,
    };
}

function watchNetworkDevice(network, sync) {
    const owner = {};
    const device = network._device;
    let connection = null;
    const watch = () => {
        connection?.disconnectObject(owner);
        connection = device.active_connection;
        connection?.connectObject('notify::state', sync, owner);
        sync();
    };
    device.connectObject('state-changed', sync, 'notify::active-connection', watch, owner);
    watch();
    return () => {
        device.disconnectObject(owner);
        connection?.disconnectObject(owner);
    };
}

export function launchSettingsPanel(panel, ...args) {
    const app = Shell.AppSystem.get_default().lookup_app('org.gnome.Settings.desktop');
    const params = new GLib.Variant('av', [new GLib.Variant('(sav)',
        [panel, args.map(arg => new GLib.Variant('s', arg))])]);
    Main.panel.closeQuickSettings();
    app?.activate_action('launch-panel', params, 0, -1, null).catch(logError);
}

export class QSDetails {
    constructor(menu, sliderTypes, isRevealing = () => false, onLayoutSettled = null) {
        this._sliderTypes = sliderTypes;
        this._isRevealing = isRevealing;
        this._onLayoutSettled = onLayoutSettled;
        this._menu = menu;
        this._pages = new Map();
        this._hooks = new Map();
        this._retiredPages = new Set();
        this._undo = new Set();
        this._watched = new Set();
        this._styled = new Set();
        this._hidden = new WeakSet();
        this._separatorMenus = new WeakSet();
        this._firstSeen = new Map();
        this._pending = new Map();
        this._laters = new Map();
        this._deferredActors = new Map();
        this._destroyedActors = new WeakSet();
        this._menuDestroyed = false;
        this._stSettings = St.Settings.get();
        this._stSettings.connectObject('notify::enable-animations', () => this._settleMotion(),
            'notify::reduced-motion', () => this._settleMotion(), this);
        this._menuDestroyId = menu.actor.connect('destroy', () => {
            this._menuDestroyed = true;
            this._gridHeightCache = null;
            this._menuDestroyId = 0;
            for (const id of [...this._pending.keys()])
                this._cancelDeferred(id);
            for (const id of [...this._laters.keys()])
                this._cancelBeforeRedraw(id);
            this._stopTransition();
            for (const page of this._pages.values())
                this._stopView(page);
        });
        this._setupOwner = {};
        this._setupActors = [...new Set([menu.actor, menu._boxPointer, menu._overlay])];
        this._closeInitialPopup = menu.isOpen;
        menu.connectObject('menu-closed', () => this._queueInitialize(),
            'open-state-changed', (_menu, open) => {
                if (!open)
                    this._closeInitialPopup = false;
                this._queueInitialize();
            }, this._setupOwner);
        for (const actor of this._setupActors) {
            actor.connectObject('notify::mapped', () => this._queueInitialize(),
                'destroy', () => this._disconnectSetup(), this._setupOwner);
        }
        // enable() may run while the previous popup is still unmapping. Do not
        // hide stock tiles or build/reparent their menu contents on that stack.
        this._queueInitialize();
    }

    get transitioning() {
        return !!(this._active && (this._active.closing || this._layoutState?.overlayHeightConstraint ||
            this._placeholderPaintId || this._placeholderBindId ||
            this._menu._grid.get_transition('andromeda-height')));
    }

    _queueInitialize() {
        if (this._destroying || this._initialized || !this._setupOwner)
            return;
        // Repaints/BEFORE_REDRAW work can starve DEFAULT_IDLE until after the
        // next open. Set up the closed popup before the next input/timer turn,
        // while still leaving the previous map/unmap signal stack first.
        this._cancelDeferred(this._setupId);
        this._setupId = this._defer(() => {
            this._setupId = 0;
            const menu = this._menu;
            if (menu.isOpen) {
                // Only dismiss a popup inherited from enable(). If the user
                // opened it since then, wait for its close rather than letting
                // delayed setup dismiss that new popup and its details page.
                if (!this._closeInitialPopup)
                    return;
                this._closeInitialPopup = false;
                menu.close({animate: false});
                // Even a synchronous close emits signals inside its unmap pass.
                // Cross another idle boundary before touching the stock actors.
                this._queueInitialize();
                return;
            }
            if (this._setupActors.some(actor => actor.mapped))
                return; // mapped notifications/menu-closed will queue the retry
            this._disconnectSetup();
            this._initialized = true;
            this._initialize();
        }, this._menu.actor, GLib.PRIORITY_DEFAULT);
    }

    _disconnectSetup() {
        this._cancelDeferred(this._setupId);
        this._setupId = 0;
        if (!this._setupOwner)
            return;
        this._menu.disconnectObject(this._setupOwner);
        for (const actor of this._setupActors)
            actor.disconnectObject(this._setupOwner);
        this._setupOwner = null;
        this._setupActors = [];
    }

    _initialize() {
        const menu = this._menu;
        this._watchDeferredActor(menu._grid);
        this._gridHeightCache = null;
        this._gridHeightOwner = {};
        const invalidateHeight = () => { this._gridHeightCache = null; };
        const layout = menu._grid.layout_manager;
        this._getRows = layout._getRows;
        this._getRowHeight = layout._getRowHeight;
        // Keep allocating every visible tile, including its descendants. An empty
        // row left mapped actors dirty forever. One zero-height row reserves only
        // the overlay height while the transparent grid remains nonreactive.
        // stock: ui/quickSettings.js QuickSettingsLayout
        layout._getRows = container => {
            const rows = this._getRows.call(layout, container);
            return this._collapsed && !this._destroying ? [rows.flat()] : rows;
        };
        // stock: ui/quickSettings.js QuickSettingsLayout
        layout._getRowHeight = children => this._collapsed && !this._destroying
            ? [0, 0] : this._getRowHeight.call(layout, children);
        this._dim = menu._setDimmed;
        // stock: ui/quickSettings.js QuickSettingsMenu
        menu._setDimmed = dim => {
            if (!this._active || this._destroying)
                this._dim.call(menu, dim);
        };
        menu._grid.connectObject('child-added', (_grid, item) => {
            invalidateHeight();
            this._watchGridTile(item);
            this._hook(item);
            this._defer(() => {
                if (item.get_parent() === menu._grid)
                    this._add(item);
            }, item);
        }, 'child-removed', (_grid, item) => {
            invalidateHeight();
            item.disconnectObject(this._gridHeightOwner);
        }, 'style-changed', invalidateHeight, 'resource-scale-changed', invalidateHeight,
        'notify::mapped', invalidateHeight, this);
        menu.connectObject('open-state-changed', (_menu, open) => {
            if (open) {
                this._panelClosing = false;
                const page = this._active;
                if (page?.closing) {
                    this._defer(() => {
                        if (menu.isOpen && !this._panelClosing && this._active === page)
                            this._transition(page, false);
                    }, menu._grid);
                }
            } else {
                this._prepareClose();
                this._queuePanelRestore();
            }
        }, 'menu-closed', () => this._queuePanelRestore(), this);
        Main.sessionMode.connectObject('updated', () => {
            this._cancelDeferred(this._sessionUpdateId);
            this._sessionUpdateId = this._defer(() => {
                this._sessionUpdateId = 0;
                if (this._restricted()) {
                    this._closePages();
                } else {
                    for (const item of menu._grid.get_children())
                        this._add(item);
                }
            }, menu._grid);
        }, this);
        // Filters precede the outer PopupMenuManager's CAPTURE controller.
        // The page shares QS's grab, so Escape must reach it before QS closes.
        this._eventFilter = Clutter.Event.add_filter(null, event => this._pageEvent(event));
        for (const item of menu._grid.get_children()) {
            this._watchGridTile(item);
            this._add(item);
        }
    }

    _watchGridTile(item) {
        if (item === this._menu._grid.layout_manager._overlay)
            return;
        const invalidate = () => { this._gridHeightCache = null; };
        item.connectObject('queue-relayout', invalidate, 'notify::visible', invalidate, this._gridHeightOwner);
    }

    _cachedGridHeight(grid, width) {
        const cache = this._gridHeightCache;
        const layout = grid.layout_manager;
        if (!cache || cache.width !== width || cache.spacing !== layout.row_spacing)
            return null;
        const rows = this._getRows.call(layout, grid);
        if (rows.length !== cache.rows.length || rows.some((row, i) =>
            row.length !== cache.rows[i].length || row.some((tile, j) => tile !== cache.rows[i][j])))
            return null;
        return cache.height;
    }

    // Keep the lifetime watch after a callback runs: teardown can queue more
    // work on the same actor after its destroy signal has already been emitted.
    _watchDeferredActor(actor) {
        if (!actor || this._deferredActors.has(actor) || this._destroyedActors.has(actor))
            return;
        const id = actor.connect('destroy', () => {
            this._destroyedActors.add(actor);
            this._deferredActors.delete(actor);
            for (const [pendingId, cleanup] of [...this._pending]) {
                if (cleanup.actor === actor)
                    this._cancelDeferred(pendingId);
            }
            for (const [laterId, cleanup] of [...this._laters]) {
                if (cleanup.actor === actor)
                    this._cancelBeforeRedraw(laterId);
            }
        });
        this._deferredActors.set(actor, id);
    }

    _defer(callback, actor, priority = GLib.PRIORITY_DEFAULT_IDLE) {
        if (this._destroying || this._menuDestroyed || this._destroyedActors.has(actor))
            return 0;
        this._watchDeferredActor(actor);
        const cleanup = () => this._pending.delete(id);
        cleanup.actor = actor;
        const id = GLib.idle_add(priority, () => {
            cleanup();
            if (!this._menuDestroyed && !this._destroyedActors.has(actor))
                callback();
            return GLib.SOURCE_REMOVE;
        });
        this._pending.set(id, cleanup);
        return id;
    }

    _cancelDeferred(id) {
        const cleanup = this._pending.get(id);
        if (cleanup) {
            GLib.source_remove(id);
            cleanup();
        }
    }

    _beforeRedraw(callback, actor) {
        if (this._destroying || this._menuDestroyed || this._destroyedActors.has(actor))
            return 0;
        this._watchDeferredActor(actor);
        const laters = global.compositor.get_laters();
        const cleanup = () => this._laters.delete(id);
        cleanup.actor = actor;
        const id = laters.add(Meta.LaterType.BEFORE_REDRAW, () => {
            cleanup();
            if (!this._menuDestroyed && !this._destroyedActors.has(actor))
                callback();
            return GLib.SOURCE_REMOVE;
        });
        this._laters.set(id, cleanup);
        return id;
    }

    _cancelBeforeRedraw(id) {
        const cleanup = this._laters.get(id);
        if (cleanup) {
            global.compositor.get_laters().remove(id);
            cleanup();
        }
    }

    _restricted() {
        return Main.sessionMode.isGreeter || Main.sessionMode.isLocked;
    }

    _button(icon, name, action) {
        const button = new St.Button({style_class: 'chromeos-details-icon',
            child: new St.Icon({icon_name: icon, icon_size: 22}),
            accessible_name: name, can_focus: true});
        button.connectObject('clicked', action, this);
        return button;
    }

    // child-added runs before QuickSettings finishes adding the menu to its
    // overlay. Install methods only; building actors belongs to open or the idle.
    _hook(item) {
        if (this._hooks.has(item) || this._pages.has(item) || !item.menu ||
            (!PAGES[item.constructor.name] && !(item instanceof QuickMenuToggle)))
            return;
        const menu = item.menu;
        const open = menu.open;
        const close = menu.close;
        const forget = () => {
            menu.open = open;
            menu.close = close;
            item.disconnectObject(owner);
            menu.actor.disconnectObject(owner);
            this._hooks.delete(item);
        };
        const owner = {};
        this._hooks.set(item, forget);
        item.connectObject('destroy', forget, owner);
        menu.actor.connectObject('destroy', forget, owner);
        // stock: ui/quickSettings.js QuickToggleMenu
        menu.open = (params = {}) => {
            if (this._destroying)
                return open.call(menu, params);
            forget();
            this._add(item);
            return menu.open(params);
        };
        // stock: ui/quickSettings.js QuickToggleMenu
        menu.close = (params = {}) => this._destroying
            ? close.call(menu, params) : this._setMenuOpen(menu, false, params);
    }

    _add(item) {
        this._hooks.get(item)?.();
        if (item.constructor.name === 'InputStreamSlider') {
            const audio = [...this._pages.values()].find(p => p.item.constructor.name === 'OutputStreamSlider');
            if (audio)
                this._audioSection(audio, 'Input', item);
        }
        if (item.constructor.name === 'NMWiredToggle') {
            const wifi = [...this._pages.values()].find(p => p.item.constructor.name === 'NMWirelessToggle');
            if (wifi)
                this._wired(wifi, item);
        }
        // Register even an empty menu: third-party toggles may fill it later.
        const generic = !PAGES[item.constructor.name] && item instanceof QuickMenuToggle &&
            !!item.menu;
        const definition = PAGES[item.constructor.name] ?? (generic
            ? [item.title || item.menu._headerTitle?.text || '', ''] : null);
        if (!definition || !item.menu || this._pages.has(item))
            return;
        if (item.constructor.name === 'BackgroundAppsToggle' && this._restricted())
            return;
        const menu = item.menu;
        const [title, subtitle, classSuffix] = definition;
        const created = new Set();
        const header = new St.BoxLayout({style_class: subtitle
            ? 'chromeos-details-header' : 'chromeos-details-header chromeos-details-no-subtitle'});
        header.add_child(this._button('go-previous-symbolic', 'Back', () => menu.close()));
        header.add_child(new St.Label({text: title, x_expand: true,
            x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER,
            style_class: 'chromeos-details-title'}));
        const settings = Object.values(menu._settingsActions ?? {})[0];
        const gear = this._button('emblem-system-symbolic', 'Settings', () => {
            if (!this._restricted())
                settings?.activate(Clutter.get_current_event());
        });
        gear.opacity = settings && !this._restricted() ? 255 : 0;
        gear.reactive = !!settings && !this._restricted();
        gear.can_focus = gear.reactive;
        gear.child.icon_size = 20;
        header.add_child(gear);
        menu.box.insert_child_at_index(header, 0);
        created.add(header);
        if (subtitle) {
            const label = new St.Label({text: subtitle, style_class: 'chromeos-details-subtitle'});
            this._fadeSubtitle(label);
            label.clutter_text.line_wrap = true;
            menu.box.insert_child_at_index(label, 1);
            created.add(label);
        }
        this._hide(menu._header);
        menu.box.add_style_class_name('chromeos-details');
        const align = menu.box.y_align;
        menu.box.y_align = Clutter.ActorAlign.START;
        this._remember(menu.box, () => (menu.box.y_align = align));
        const pageClass = generic ? 'chromeos-details-generic'
            : `chromeos-details-${classSuffix ?? title.toLowerCase().replace(' ', '-')}`;
        menu.box.add_style_class_name(pageClass);
        this._remember(menu.box, () => menu.box.remove_style_class_name(pageClass));
        const page = {item, menu, created, gear, settings, cleanups: new Set(),
            trackedCreated: new WeakSet(),
            constraints: menu.actor.get_constraints().map(c => [c, c.enabled])};
        this._watchDeferredActor(menu.actor);
        this._watchDeferredActor(item._menuButton);
        this._pages.set(item, page);
        if (item.constructor.name === 'PowerProfilesToggle' && menu._headerSubtitle)
            this._mirrorPowerSubtitle(page);
        if (item.constructor.name === 'PowerProfilesToggle')
            this._batteryCare(page);
        this._guardSeparators(menu, page);
        const setSettingsVisibility = menu._setSettingsVisibility;
        // stock: ui/quickSettings.js QuickToggleMenu
        menu._setSettingsVisibility = visible => {
            for (const action of Object.values(menu._settingsActions)) {
                if (!this._hidden.has(action.actor ?? action))
                    action.visible = visible;
            }
        };
        page.cleanups.add(() => (menu._setSettingsVisibility = setSettingsVisibility));
        this._pageTransitions(page);
        const forget = actor => {
            if (page.dead)
                return;
            page.dead = true;
            page.actorDestroyed = actor === menu.actor;
            if (!page.actorDestroyed) {
                this._setMenuOpen(menu, false);
                this._restorePageFocus(page, {triggerEvent: null});
            }
            this._cancelDeferred(page.updateId);
            this._cancelDeferred(page.closeId);
            if (this._active === page)
                this._stopTransition();
            this._disconnectPage(page);
            page.menu.open = page.open;
            page.menu.close = page.close;
            this._pages.delete(item);
            this._watched.delete(menu.actor);
            // Destruction can happen inside an unmap pass. Release external
            // signals immediately; destroy owned children once that pass returns.
            // Keep the page reachable so disable can finish this synchronously.
            this._retiredPages.add(page);
            this._defer(() => {
                if (!page.actorDestroyed && !this._destroyedActors.has(menu.actor)) {
                    menu.actor.hide();
                    menu.actor.height = 0;
                    menu.emit('menu-closed');
                }
                this._restore(page);
                this._destroyCreated(page);
                this._retiredPages.delete(page);
            }, this._menu._grid);
        };
        item.connectObject('destroy', forget, this);
        menu.actor.connectObject('destroy', forget, this);
        this._unmanagePage(page);
        this._watched.add(menu.actor);
        if (!generic && (title === 'Internet' || title === 'Bluetooth'))
            this._radio(page, title === 'Internet');
        if (!generic && title === 'Audio')
            this._audio(page);
        if (!generic && title === 'Active apps') {
            this._activeApps(page);
            this._hide(item._listTitle);
            this._watchApps(page);
        }
        if (settings)
            this._hide(settings);
        for (const i of menu._getMenuItems()) {
            if (i instanceof PopupMenu.PopupSeparatorMenuItem)
                this._hide(i);
        }
        menu.connectObject('open-state-changed', () => this._queuePage(page), this);
        for (const owned of created)
            this._ownCreated(page, owned);
        this._styleTree(menu.box, page);
    }

    _batteryCare(page) {
        const once = new PopupMenu.PopupSwitchMenuItem('Charge to 100% once', batteryCare.once);
        once.add_style_class_name('chromeos-details-toggle');
        const sleep = new St.Label({style_class: 'chromeos-details-subtitle chromeos-details-sleep'});
        this._fadeSubtitle(sleep);
        sleep.clutter_text.line_wrap = true;
        for (const row of [once, sleep]) {
            page.menu.box.add_child(row);
            page.created.add(row);
        }
        let syncing = false;
        const sync = () => {
            once.visible = batteryCare.available;
            // The switch reports this change as well.
            syncing = true;
            once.setToggleState(batteryCare.once);
            syncing = false;
            sleep.visible = !!batteryCare.lastSleep;
            if (batteryCare.lastSleep)
                sleep.text = sleepUsageText(batteryCare.lastSleep);
        };
        sync();
        once.connectObject('toggled', (_item, state) => {
            if (!syncing)
                batteryCare.setOnce(state).catch(error => console.warn(`andromeda: changing the charge limit: ${error.message}`));
        }, this);
        const unwatch = batteryCare.watch(sync);
        this._scope(page, [once, sleep], unwatch);
    }

    // Subtitles on the page are 75% opaque. On glass they show the stronger gray in full.
    _fadeSubtitle(label, isFull = () => false) {
        const sync = () => {
            let ink = label.get_parent();
            while (ink && !(ink instanceof St.Widget && ink.has_style_class_name(GLASS_INK_CLASS)))
                ink = ink.get_parent();
            label.opacity = ink || isFull() ? 255 : 191;
        };
        sync();
        label.connect('style-changed', sync);
        return sync;
    }

    _mirrorPowerSubtitle(page) {
        const {menu} = page;
        const {box} = menu;
        const source = menu._headerSubtitle;
        const label = new St.Label({style_class: 'chromeos-details-subtitle'});
        label.clutter_text.line_wrap = true;
        const sync = () => {
            label.text = source.text;
            label.visible = source.visible;
        };
        sync();
        const syncOpacity = this._fadeSubtitle(label, () => box.has_style_class_name('axb35-power-qs-menu'));
        // Below the header so readings can appear without moving the title.
        menu.box.insert_child_at_index(label, 1);
        page.created.add(label);
        source.connectObject('notify::text', sync, 'notify::visible', sync, label);
        box.connectObject('notify::style-class', syncOpacity, label);
        this._scope(page, [source, label], dying => {
            if (dying !== source)
                source.disconnectObject(label);
        });
        this._scope(page, [box, label], dying => {
            if (dying !== box)
                box.disconnectObject(label);
        });

        const contrastClass = 'axb35-power-high-contrast';
        const hadContrastClass = box.has_style_class_name(contrastClass);
        const owner = {};
        const syncContrast = () => {
            const highContrast = hadContrastClass || this._stSettings.high_contrast;
            box[highContrast ? 'add_style_class_name' : 'remove_style_class_name'](contrastClass);
        };
        this._stSettings.connectObject('notify::high-contrast', syncContrast, owner);
        syncContrast();
        this._scope(page, [box], dying => {
            this._stSettings.disconnectObject(owner);
            if (!dying && !hadContrastClass)
                box.remove_style_class_name(contrastClass);
        });
    }

    _unmanagePage(page) {
        const manager = page.item._menuManager;
        const position = manager?._menus.indexOf(page.menu) ?? -1;
        if (position < 0)
            return;
        // Normally initialization/child-added finds a closed menu. Release an
        // existing stock grab before removing its links (removeMenu alone leaves
        // activeMenu pointing at the removed menu in Shell 51).
        if (manager.activeMenu === page.menu)
            page.close.call(page.menu, {animate: false});
        page.manager = manager;
        page.managerPosition = position;
        manager.removeMenu(page.menu);
    }

    _restorePageManager(page) {
        const manager = page.manager;
        page.manager = null;
        // A dying menu has no future open to manage. Reconnecting its stock
        // destroy handler would later touch the already-disposed menu actor.
        if (manager && !page.actorDestroyed && !this._menuDestroyed)
            manager.addMenu(page.menu, page.managerPosition);
    }

    _pageEvent(event) {
        const page = this._active;
        if (this._destroying || this._panelClosing || !this._menu.isOpen ||
            !page?.menu.isOpen || page.dead || global.stage.get_grab_actor() !== this._menu.actor)
            return Clutter.EVENT_PROPAGATE;
        const type = event.type();
        if (type === Clutter.EventType.KEY_PRESS) {
            const key = event.get_key_symbol();
            if (key === Clutter.KEY_Escape) {
                page.menu.close({triggerEvent: event});
                return Clutter.EVENT_STOP;
            }
            const focus = global.stage.get_key_focus();
            const view = page.share?.view ?? page.audioView?.view ?? page.menu.actor;
            // A pointer open keeps focus on QS. Its first navigation key must
            // enter the page rather than the transparent, still-allocated tiles.
            if (!focus || !view.contains(focus)) {
                let direction;
                switch (key) {
                case Clutter.KEY_Tab:
                    direction = event.get_state() & Clutter.ModifierType.SHIFT_MASK
                        ? St.DirectionType.TAB_BACKWARD : St.DirectionType.TAB_FORWARD;
                    break;
                case Clutter.KEY_ISO_Left_Tab:
                    direction = St.DirectionType.TAB_BACKWARD;
                    break;
                case Clutter.KEY_Down:
                    direction = St.DirectionType.TAB_FORWARD;
                    break;
                case Clutter.KEY_Up:
                    direction = St.DirectionType.TAB_BACKWARD;
                    break;
                case Clutter.KEY_Return:
                case Clutter.KEY_KP_Enter:
                case Clutter.KEY_ISO_Enter:
                case Clutter.KEY_space:
                case Clutter.KEY_KP_Space:
                    // Never activate the transparent tiles behind an open page.
                    return Clutter.EVENT_STOP;
                default:
                    return Clutter.EVENT_PROPAGATE;
                }
                view.navigate_focus(null, direction, false);
                return Clutter.EVENT_STOP;
            }
        } else if ([Clutter.EventType.BUTTON_PRESS, Clutter.EventType.TOUCH_BEGIN].includes(type)) {
            const target = global.stage.get_event_actor(event);
            if (!page.menu.actor.contains(target)) {
                // An outside press dismisses the page first, as its old manager
                // did. Consume it so QS's manager cannot close the grid as well.
                page.menu.close({triggerEvent: event});
                return Clutter.EVENT_STOP;
            }
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _restorePageFocus(page, params) {
        const opener = page.returnFocus;
        page.returnFocus = null;
        if (this._destroying || this._panelClosing || !this._menu.isOpen || this._restricted())
            return;
        const event = Object.hasOwn(params, 'triggerEvent') ? params.triggerEvent : Clutter.get_current_event();
        const keyboard = [Clutter.EventType.KEY_PRESS, Clutter.EventType.KEY_RELEASE].includes(event?.type());
        const available = actor => actor && !this._destroyedActors.has(actor) &&
            actor.mapped && actor.reactive && actor.can_focus;
        if (keyboard) {
            // Andromeda hides most stock arrows; the actual opener (tile, Audio
            // tune button or Active apps tile) remains the useful focus target.
            const target = [page.item._menuButton, page.focusSource,
                available(opener) && page.item.contains(opener) ? opener : null].find(available);
            if (target && this._menu.actor.contains(target)) {
                target.grab_key_focus();
                return;
            }
            // A pointer-opened page has no focused opener to remember. With
            // the stock arrow hidden, focus its visible replacement/contents.
            if (page.item.mapped && page.item.navigate_focus(null, St.DirectionType.TAB_BACKWARD, false))
                return;
        }
        const focus = global.stage.get_key_focus();
        if (focus && page.menu.actor.contains(focus))
            this._menu.actor.grab_key_focus();
    }

    _guardSeparators(menu, page) {
        if (!page || page.dead || this._separatorMenus.has(menu))
            return;
        this._separatorMenus.add(menu);
        const own = Object.hasOwn(menu, '_updateSeparatorVisibility');
        const update = menu._updateSeparatorVisibility;
        // stock: ui/quickSettings.js QuickToggleMenu
        menu._updateSeparatorVisibility = separator => {
            // Stock calls this on both open and close. Never show a separator
            // owned by the details layout, even transiently during unmap.
            if (!this._hidden.has(separator.actor ?? separator))
                return update.call(menu, separator);
        };
        this._scope(page, [menu.actor], () => {
            if (own)
                menu._updateSeparatorVisibility = update;
            else
                delete menu._updateSeparatorVisibility;
            this._separatorMenus.delete(menu);
        });
    }

    _disconnectPage(page) {
        page.returnFocus = null;
        this._restorePageManager(page);
        this._resetShare(page, false);
        this._resetAudio(page);
        page.menu.disconnectObject(this);
        page.item.disconnectObject(this);
        page.menu.actor.disconnectObject(this);
        page.item._scanningSpinner?.disconnectObject(this);
        page.item._appsSection?.box.disconnectObject(this);
        for (const cleanup of [...page.cleanups])
            cleanup();
    }

    _ownCreated(page, owned) {
        page.created.add(owned);
        if (page.trackedCreated.has(owned))
            return;
        page.trackedCreated.add(owned);
        const actor = owned.actor ?? owned;
        actor.connectObject('destroy', () => page.created.delete(owned), this);
    }

    _destroyCreated(page) {
        // Newest first: items made inside an earlier container (See all in the network
        // scroll) must go before the container destroys them along with itself.
        for (const owned of [...page.created].reverse()) {
            if (page.created.has(owned))
                owned.destroy();
        }
        page.created.clear();
    }

    // Remove all lifetime registrations as soon as either endpoint dies. Keeping
    // only a once-guarded cleanup in _undo still retains its source and proxy.
    _scope(page, actors, cleanup) {
        let live = true;
        const unregister = [];
        const dispose = (dying = null) => {
            if (!live)
                return;
            live = false;
            page?.cleanups.delete(dispose);
            for (const forget of unregister)
                forget();
            cleanup(dying);
        };
        page?.cleanups.add(dispose);
        for (const actor of actors) {
            unregister.push(this._remember(actor,
                () => dispose(), () => dispose(actor)));
        }
        return dispose;
    }

    _queuePage(page) {
        this._cancelDeferred(page.updateId);
        page.updateId = this._defer(() => {
            page.updateId = 0;
            if (page.dead)
                return;
            const {gear, settings} = page;
            gear.opacity = settings && !this._restricted() ? 255 : 0;
            gear.reactive = !!settings && !this._restricted();
            gear.can_focus = gear.reactive;
        }, page.menu.actor);
    }

    _prepareClose() {
        this._panelClosing = true;
        // Keep the last page layout throughout the outer close. This can also
        // run on an unmap stack: cancel clocks, never bind/resize/hide actors.
        this._stopTransition();
        const page = this._active;
        if (page) {
            this._stopView(page);
            this._cancelDeferred(page.closeId);
            page.closeId = 0;
        }
    }

    _queuePanelRestore() {
        this._cancelDeferred(this._panelRestoreId);
        this._panelRestoreId = this._defer(() => {
            this._panelRestoreId = 0;
            // open-state-changed precedes the end of the BoxPointer's ease.
            // Rebinding the placeholder while the overlay shrinks then dirties
            // the already-allocated grid. menu-closed retries after it unmaps;
            // the idle also leaves that unmap traversal before restoring actors.
            if (this._menu.isOpen || this._menu.actor.mapped || this._menu._boxPointer.mapped)
                return;
            const page = this._active;
            if (page) {
                if (!page.dead && page.menu.isOpen)
                    page.menu.close({animate: false});
                this._finishClose(page);
                this._restore(page);
            }
            this._panelClosing = false;
        }, this._menu._grid);
    }

    _finishClose(page) {
        if (page.dead || this._menuDestroyed || !page.closing)
            return;
        page.closing = false;
        this._resetShare(page, false);
        this._resetAudio(page);
        const {menu} = page;
        menu.actor.remove_all_transitions();
        menu.box.remove_all_transitions();
        menu.actor.hide();
        menu.actor.height = 0;
        if (page.actorClipToAllocation !== undefined) {
            menu.actor.clip_to_allocation = page.actorClipToAllocation;
            delete page.actorClipToAllocation;
        }
        menu.box.opacity = 0;
        menu.box.visible = true;
        menu.emit('menu-closed');
    }

    _setMenuOpen(menu, open, params = {}) {
        return PopupMenu.PopupMenuBase.prototype[open ? 'open' : 'close'].call(menu, params);
    }

    _pageTransitions(page) {
        const {menu} = page;
        page.open = menu.open;
        page.close = menu.close;
        // stock: ui/quickSettings.js QuickToggleMenu
        menu.open = (params = {}) => {
            if (this._destroying || page.dead)
                return page.open.call(menu, params);
            if (!this._menu.isOpen || this._panelClosing || menu.isOpen || (menu.isEmpty() && !page.appsEmpty?.visible) ||
                (page.item.constructor.name === 'BackgroundAppsToggle' && this._restricted()))
                return false;
            this._cancelDeferred(page.updateId);
            page.updateId = 0;
            const opener = global.stage.get_key_focus();
            this._watchDeferredActor(opener);
            // Set layout and opacity before PopupMenuBase maps the actor.
            this._show(page);
            page.returnFocus = opener;
            const opened = this._setMenuOpen(menu, true, params);
            // A pointer open over a tile that kept keyboard focus would leave that hidden,
            // still-allocated tile focused; move focus to QS itself (no ring, no activation).
            const event = Clutter.get_current_event();
            const keyboard = [Clutter.EventType.KEY_PRESS, Clutter.EventType.KEY_RELEASE].includes(event?.type());
            const focus = global.stage.get_key_focus();
            if (opened && !keyboard && focus && this._menu._grid.contains(focus))
                this._menu.actor.grab_key_focus();
            return opened;
        };
        // stock: ui/quickSettings.js QuickToggleMenu
        menu.close = (params = {}) => {
            if (this._destroying || page.dead)
                return page.close.call(menu, params);
            this._closeMark(page, 'begin');
            page.share?.cancellable.cancel();
            this._closeMark(page, 'cancel-share');
            const changed = this._stockClose(page, params);
            this._closeMark(page, 'stock-close');
            if (!changed)
                return false;
            this._restorePageFocus(page, params);
            page.closing = true;
            this._cancelDeferred(page.closeId);
            page.closeId = 0;
            if (!this._menu.isOpen) {
                this._prepareClose();
                this._queuePanelRestore();
            } else if (this._panelClosing) {
                // The shade keeps QS logically open until its reverse ends.
                // The page remains painted as part of that frozen panel.
            } else if (params === 0 || params.animate === false) {
                this._stopView(page);
                this._stopTransition();
                page.closeId = this._defer(() => {
                    page.closeId = 0;
                    if (!menu.isOpen) {
                        this._finishClose(page);
                        this._restore(page);
                    }
                }, menu.actor);
            } else {
                this._transition(page, false);
            }
            this._closeMark(page, 'return');
            return true;
        };
    }

    _stockClose(page, params) {
        if (!this._motionTrace)
            return this._setMenuOpen(page.menu, false, params);
        return this._traceStockClose(page, params);
    }

    _focusTraceActor(actor) {
        if (!actor)
            return null;
        if (this._destroyedActors.has(actor))
            return {destroyed: true};
        return {identity: String(actor), type: actor.constructor.name,
            classes: actor.get_style_class_name?.() ?? null,
            pseudoClasses: actor.get_style_pseudo_class?.() ?? null,
            mapped: actor.mapped, visible: actor.visible,
            allocated: actor.has_allocation(), children: actor.get_n_children(),
            // GNOME 51 exposes has_allocation, but no needs_relayout getter.
            // In particular a parentless stage always has_allocation() == false;
            // do not mistake that for a dirty stage. Count its signals below.
            needsRelayout: actor.needs_relayout?.() ?? null};
    }

    _traceKeyFocus(page, target, invoke) {
        const stage = global.stage;
        const before = stage.get_key_focus();
        const undo = [];
        const dead = new WeakSet();
        const focusActors = new Set([stage, before, target].filter(Boolean));
        const subtree = new Set();
        const changes = new Map();
        const emissions = new Map();
        let start = null;
        let focusInEnd = null;
        let notifyTail = null;
        const counters = {styles: 0, relayouts: 0, allocations: 0,
            stageRelayouts: 0, stageAllocations: 0};
        const describe = actor => dead.has(actor) ? {destroyed: true} : this._focusTraceActor(actor);
        const state = () => {
            const actors = {before: describe(before), target: describe(target),
                focus: describe(stage.get_key_focus()), stage: describe(stage),
                panel: describe(this._menu.actor), grid: describe(this._menu._grid),
                pageActor: describe(page.menu.actor)};
            return {...actors, ...counters, collapsed: !!this._collapsed,
                allocated: Object.fromEntries(['panel', 'grid', 'pageActor']
                    .map(name => [name === 'pageActor' ? 'page' : name, actors[name]?.allocated ?? null]))};
        };
        const mark = (phase, data = {}) => this._closeMark(page, phase,
            {callMs: (GLib.get_monotonic_time() - start) / 1000, ...counters, ...data});
        const connect = (actor, signal, callback, after = false) => {
            const id = after ? actor.connect_after(signal, callback) : actor.connect(signal, callback);
            undo.push(() => {
                if (!dead.has(actor))
                    actor.disconnect(id);
            });
        };
        const count = (actor, kind) => {
            if (start === null)
                return;
            counters[kind]++;
            let entry = changes.get(actor);
            if (!entry) {
                entry = {actor: describe(actor), firstMs: (GLib.get_monotonic_time() - start) / 1000,
                    styles: 0, relayouts: 0, allocations: 0};
                changes.set(actor, entry);
            }
            entry[kind]++;
        };
        const visit = actor => {
            if (!actor || subtree.has(actor) || this._destroyedActors.has(actor))
                return;
            subtree.add(actor);
            for (const child of actor.get_children())
                visit(child);
        };
        try {
            visit(this._menu.actor);
            visit(page.menu.actor);
            for (const actor of new Set([...subtree, ...focusActors])) {
                connect(actor, 'destroy', () => dead.add(actor));
                connect(actor, 'queue-relayout', () => {
                    if (start !== null && actor === stage)
                        counters.stageRelayouts++;
                    count(actor, 'relayouts');
                });
                connect(actor, 'notify::allocation', () => {
                    if (start !== null && actor === stage)
                        counters.stageAllocations++;
                    count(actor, 'allocations');
                });
                if (actor instanceof St.Widget)
                    connect(actor, 'style-changed', () => count(actor, 'styles'));
            }
            for (const signal of ['key-focus-out', 'key-focus-in']) {
                const signalId = GObject.signal_lookup(signal, Clutter.Actor.$gtype);
                // Unlike a late connect(), an emission hook runs before existing
                // JS handlers AND the RUN_LAST St/PopupBaseMenuItem vfunc.
                const hookId = GObject.signal_add_emission_hook(signalId, 0, (_hint, values) => {
                    const actor = values[0];
                    if (start !== null && focusActors.has(actor)) {
                        const stack = emissions.get(actor) ?? [];
                        stack.push({signal, t: GLib.get_monotonic_time()});
                        emissions.set(actor, stack);
                        mark(`${signal}-begin`, {actor: describe(actor)});
                    }
                    return true;
                });
                undo.push(() => GObject.signal_remove_emission_hook(signalId, hookId));
                for (const actor of focusActors) {
                    connect(actor, signal, () => mark(`${signal}-handler-tail`, {actor: describe(actor)}));
                    connect(actor, signal, () => {
                        const emission = emissions.get(actor)?.pop();
                        mark(`${signal}-end`, {actor: describe(actor),
                            durationMs: emission ? (GLib.get_monotonic_time() - emission.t) / 1000 : null});
                        if (signal === 'key-focus-in')
                            focusInEnd = GLib.get_monotonic_time();
                    }, true);
                }
            }
            // notify has NO_HOOKS. These are tails, not the start of emission:
            // the gap from key-focus-in-end includes the earlier notify handlers.
            connect(stage, 'notify::key-focus', () => {
                mark('key-focus-notify-handler-tail', {focus: describe(stage.get_key_focus())});
                notifyTail = GLib.get_monotonic_time();
            });
            connect(stage, 'notify::key-focus', () => {
                const now = GLib.get_monotonic_time();
                mark('key-focus-notify-after-tail', {focus: describe(stage.get_key_focus()),
                    tailDurationMs: notifyTail === null ? null : (now - notifyTail) / 1000,
                    // Upper bound: includes native work between actor focus-in
                    // returning and stage notify, plus all earlier JS handlers.
                    sinceFocusInEndMs: focusInEnd === null ? null : (now - focusInEnd) / 1000});
            }, true);
            const initial = state();
            this._closeMark(page, 'key-focus-restore-begin', initial);
            start = GLib.get_monotonic_time();
            try {
                return invoke();
            } finally {
                const durationMs = (GLib.get_monotonic_time() - start) / 1000;
                start = null;
                this._closeMark(page, 'key-focus-restore-end', {...state(), durationMs,
                    changedActors: [...changes.values()]});
            }
        } finally {
            for (const restore of undo.reverse())
                restore();
        }
    }

    _traceStockClose(page, params) {
        const {menu} = page;
        const undo = [];
        // has_allocation reads the dirty bit; allocation/size getters can flush
        // the layout being measured. Never query preferred sizes in this trace.
        const allocated = actor => !actor || this._menuDestroyed || this._destroyedActors.has(actor) ||
            (page.dead && actor === menu.actor) ? null : actor.has_allocation();
        const state = () => ({collapsed: !!this._collapsed,
            allocated: Object.fromEntries([
                ['panel', this._menu.actor], ['grid', this._menu._grid], ['page', menu.actor],
            ].map(([name, actor]) => [name, allocated(actor)]))});
        const hook = (object, method, phase, data = () => ({}), traceCall = null) => {
            if (typeof object?.[method] !== 'function')
                return;
            const descriptor = Object.getOwnPropertyDescriptor(object, method);
            const original = object[method];
            const details = this;
            const wrapped = function (...args) {
                if (traceCall)
                    return traceCall(() => original.apply(this, args), ...args);
                const start = GLib.get_monotonic_time();
                details._closeMark(page, `${phase}-begin`, {...state(), ...data(...args)});
                try {
                    return original.apply(this, args);
                } finally {
                    details._closeMark(page, `${phase}-end`, {...state(),
                        durationMs: (GLib.get_monotonic_time() - start) / 1000});
                }
            };
            object[method] = wrapped;
            undo.push(() => {
                if (object[method] !== wrapped)
                    return;
                if (descriptor)
                    Object.defineProperty(object, method, descriptor);
                else
                    delete object[method];
            });
        };
        // PopupMenuBase.close only changes isOpen and emits this JS signal.
        // Bracket its existing handlers without changing emission order, return
        // values or disconnect behavior. Restore even if close throws/reenters.
        try {
            // Main is an ES module namespace, so popModal itself is read-only.
            // These calls split its native grab work from key-focus restoration.
            // stock: gi://Clutter Grab
            hook(page.item._menuManager?._grab, 'dismiss', 'grab-dismiss');
            // stock: gi://Clutter Stage
            hook(global.stage, 'set_key_focus', 'key-focus-restore', null,
                (invoke, target) => this._traceKeyFocus(page, target, invoke));
            // stock: gi://Clutter Actor
            hook(menu.actor, 'remove_action', 'remove-controller', action => ({controller: action.constructor.name}));
            // stock: gi://Clutter Stage
            hook(global.stage, 'get_actor_at_pos', 'pick');
            // stock: ui/quickSettings.js QuickSettingsLayout
            hook(this._menu._grid.layout_manager, '_getRows', 'grid-rows');
            for (const [id, connection] of Object.entries(menu._signalConnections ?? {})) {
                if (connection.name !== 'open-state-changed')
                    continue;
                const callback = connection.callback;
                const wrapped = (...args) => {
                    this._closeMark(page, 'close-handler-begin', {...state(), handler: id,
                        name: callback.name, callback: callback.toString().slice(0, 400)});
                    try {
                        return callback.apply(null, args);
                    } finally {
                        this._closeMark(page, 'close-handler-end', {handler: id});
                    }
                };
                connection.callback = wrapped;
                undo.push(() => {
                    if (connection.callback === wrapped)
                        connection.callback = callback;
                });
            }
            return this._setMenuOpen(menu, false, params);
        } finally {
            for (const restore of undo.reverse())
                restore();
        }
    }

    _closeMark(page, phase, data = {}) {
        if (!this._motionTrace)
            return;
        const now = GLib.get_monotonic_time();
        if (phase === 'begin')
            page.closeTrace = {start: now, previous: now};
        const timing = page.closeTrace;
        if (!timing)
            return;
        this._motionTrace.mark('details.close-phase', {...data, phase, page: page.item.constructor.name,
            elapsedMs: (now - timing.start) / 1000, stepMs: (now - timing.previous) / 1000});
        timing.previous = now;
    }

    _settleMotion() {
        if (detailsDuration(500) || this._menuDestroyed || this._destroying || !this._initialized)
            return;
        this._defer(() => {
            const page = this._active;
            if (!page || this._panelClosing)
                return;
            this._stopTransition();
            this._stopView(page);
            if (page.share?.closing)
                this._resetShare(page, false);
            if (page.audioView?.closing)
                this._resetAudio(page);
            this._transition(page, page.menu.isOpen);
        }, this._menu._grid);
    }

    _stopTransition() {
        this._cancelPlaceholderBind();
        if (this._paintId) {
            global.stage.disconnect(this._paintId);
            this._paintId = 0;
        }
        this._cancelDeferred(this._transitionDoneId);
        this._transitionDoneId = 0;
        if (!this._menuDestroyed && !this._destroyedActors.has(this._menu._grid))
            this._menu._grid.remove_transition('andromeda-height');
        this._cancelDeferred(this._startId);
        this._startId = 0;
        for (const timeline of this._transitionTimelines ?? []) {
            timeline.stop();
            timeline.disconnectObject(this);
        }
        this._transitionTimelines = [];
    }

    _timeline(duration, points, frame, done = () => {}) {
        duration = detailsDuration(duration);
        if (duration === 0) {
            frame(1);
            done();
            return;
        }
        const timeline = new Clutter.Timeline({actor: this._menu.actor, duration});
        setTimelineBezier(timeline, ...points);
        timeline.connectObject('new-frame', () => frame(timeline.get_progress()),
            'completed', done, this);
        this._transitionTimelines.push(timeline);
        timeline.start();
    }

    // Let Clutter apply geometry in its animation phase before layout. JS frame
    // callbacks must not invalidate allocations used by stage-view updates.
    _animateHeight(actor, target) {
        const duration = detailsDuration(400);
        if (duration === 0) {
            actor.height = target;
            return;
        }
        const transition = new Clutter.PropertyTransition({
            property_name: 'height', duration, remove_on_complete: true,
        });
        transition.set_from(actor.height);
        transition.set_to(target);
        setTimelineBezier(transition, 0, 0, 0.2, 1);
        actor.add_transition('andromeda-height', transition);
    }

    _transition(page, opening) {
        if (this._panelClosing)
            return;
        const grid = this._menu._grid;
        // The outer reveal needs the final allocation, including a page selected
        // on open or mid-reveal. Inner height/crossfade motion resumes when settled.
        if (!detailsDuration(500) || this._isRevealing()) {
            this._stopView(page);
            this._stopTransition();
            if (opening) {
                const view = page.share?.view ?? page.audioView?.view;
                grid.opacity = 0;
                page.menu.box.opacity = 255;
                page.menu.box.visible = !view;
                if (view) {
                    view.visible = true;
                    view.opacity = 255;
                }
                this._collapsed = true;
                this._releaseTransitionLayout(page);
            } else {
                this._finishClose(page);
                this._restore(page);
            }
            return;
        }
        const actor = page.menu.actor;
        const gridBox = grid.allocation;
        const pageBox = actor.allocation;
        const cachedHeight = !opening && Number.isFinite(gridBox.y1 + gridBox.y2 + pageBox.y1 + pageBox.y2)
            ? this._cachedGridHeight(grid, gridBox.x2 - gridBox.x1) : null;
        const gridAllocation = cachedHeight === null ? grid.get_allocation_box() : gridBox;
        if (!opening)
            this._closeMark(page, 'grid-allocation');
        const fromHeight = gridAllocation.y2 - gridAllocation.y1;
        const gridWidth = gridAllocation.x2 - gridAllocation.x1;
        const allocation = cachedHeight === null ? actor.get_allocation_box() : pageBox;
        if (!opening)
            this._closeMark(page, 'page-allocation');
        const pageHeight = allocation.y2 - allocation.y1;
        this._stopView(page);
        this._stopTransition();
        if (!opening)
            this._closeMark(page, 'stop-motion');
        const box = page.menu.box;
        const fromGrid = grid.opacity;
        const toGrid = opening ? 0 : page.gridState[0];
        const warmGrid = !opening && fromGrid === 0 && toGrid > 0;
        const fromPage = box.opacity;
        const view = page.share?.view ?? page.audioView?.view;
        const fromView = view?.opacity ?? 0;
        // Freeze both allocations before restoring tile rows.
        // The natural page height otherwise raises the overlay's minimum size.
        grid.height = fromHeight;
        if (!opening) {
            actor.height = pageHeight;
            page.actorClipToAllocation ??= actor.clip_to_allocation;
            actor.clip_to_allocation = true;
        }
        this._bindPlaceholder(false);
        grid.layout_manager._overlay.height = 0;
        this._collapsed = false;
        grid.layout_manager.layout_changed();
        let gridHeight = cachedHeight;
        if (gridHeight !== null) {
            this._closeMark(page, 'reuse-grid-height');
        } else {
            // The opening transition already measures the full grid with the
            // placeholder out of the way. Use its allocated width, since layout
            // invalidation can make grid.width return the requested width.
            this._restoreHeight(grid, this._layoutState.gridHeight);
            if (!opening)
                this._closeMark(page, 'restore-natural-height');
            gridHeight = grid.get_preferred_height(gridWidth)[1];
            if (opening) {
                const layout = grid.layout_manager;
                this._gridHeightCache = {width: gridWidth, height: gridHeight, spacing: layout.row_spacing,
                    rows: this._getRows.call(layout, grid)};
            } else {
                this._closeMark(page, 'measure-grid');
            }
        }
        if (opening) {
            box.visible = !view;
            if (view)
                view.visible = true;
        }
        const target = opening ? this._viewHeight(page, view ?? box) : gridHeight;
        grid.height = fromHeight;
        // Clip at the common wrapper's allocation, without changing clip geometry
        // from a frame callback after layout has already run.
        grid.clip_to_allocation = true;
        this._menu._overlay.clip_to_allocation = true;
        this._clipOverlay();
        if (!opening)
            this._closeMark(page, 'clip-overlay');
        // Opacity zero skips painting the restored tile allocations/textures.
        // Warm them during the held frame, before starting either clock, while
        // the fade still interpolates from its captured (possibly zero) value.
        if (warmGrid)
            grid.opacity = 1;
        const start = () => {
            if (!opening)
                this._closeMark(page, 'start-fade');
            this._animateHeight(grid, target);
            this._timeline(500, [0.4, 0, 0.2, 1], t => {
                const opacity = Math.round(fromGrid + (toGrid - fromGrid) * t);
                // The first closing tick can round back to zero. Keep the
                // restored tiles paintable until the fade has actually begun.
                grid.opacity = warmGrid ? Math.max(1, opacity) : opacity;
                box.opacity = Math.round(fromPage + ((opening && !view ? 255 : 0) - fromPage) * t);
                if (view)
                    view.opacity = Math.round(fromView + ((opening ? 255 : 0) - fromView) * t);
            }, () => {
                // Restoring natural sizes/constraints also needs a fresh layout
                // cycle, outside the timeline's completion dispatch.
                this._transitionDoneId = this._defer(() => {
                    this._transitionDoneId = 0;
                    this._stopTransition();
                    if (opening) {
                        this._collapsed = true;
                        box.visible = !view;
                        this._releaseTransitionLayout(page);
                    } else {
                        this._finishClose(page);
                        this._restore(page);
                    }
                }, grid);
            });
            if (!opening)
                this._closeMark(page, 'fade-armed');
        };
        // Warm before arming the clocks. The idle leaves the paint stack and
        // can run on its own even when this was the stage's last pending frame.
        this._paintId = global.stage.connect('after-paint', () => {
            global.stage.disconnect(this._paintId);
            this._paintId = 0;
            if (!opening)
                this._closeMark(page, 'warm-paint');
            this._startId = this._defer(() => {
                this._startId = 0;
                start();
                kickFrame();
            }, grid, GLib.PRIORITY_HIGH_IDLE);
        });
        kickFrame();
    }

    _closePages() {
        // _active is a layout hint, not the authoritative menu-open state.
        for (const page of this._pages.values()) {
            if (this._destroying) {
                if (this._setMenuOpen(page.menu, false))
                    page.closing = true;
                this._finishClose(page);
            } else {
                page.menu.close({animate: false});
            }
        }
    }

    _hide(actor) {
        if (!actor)
            return;
        actor = actor.actor ?? actor;
        if (this._hidden.has(actor))
            return;
        this._hidden.add(actor);
        actor.add_style_class_name('chromeos-details-hidden');
        const visible = actor.visible;
        let pending = 0;
        actor.hide();
        // Re-hiding inline from notify::visible can re-enter the actor's map
        // traversal. Coalesce the correction on a cancellable idle instead.
        const visibleId = actor.connect('notify::visible', () => {
            if (!actor.visible || pending || this._destroying)
                return;
            pending = this._defer(() => {
                pending = 0;
                actor.hide();
            }, actor);
        });
        this._remember(actor, () => {
            this._cancelDeferred(pending);
            actor.disconnect(visibleId);
            this._hidden.delete(actor);
            actor.remove_style_class_name('chromeos-details-hidden');
            actor.visible = visible;
        }, () => this._cancelDeferred(pending));
    }

    _show(page) {
        page.flushNetworkRefresh?.();
        // An instant close leaves only its deferred cleanup; an animated one is still fading.
        const instantClose = Boolean(page.closeId);
        this._cancelDeferred(page.closeId);
        page.closeId = 0;
        // Reopened while its fade-out still runs (the arrow clicked twice): reverse
        // from the current frame, as a close during the opening does.
        if (page.closing && !instantClose && this._active === page && !page.dead)
            page.closing = false;
        if (page.closing) {
            this._finishClose(page);
            this._restore(page);
        }
        if (this._active === page) {
            this._transition(page, true);
            return;
        }
        if (this._active) {
            const previous = this._active;
            previous.menu.close({animate: false});
            this._cancelDeferred(previous.closeId);
            previous.closeId = 0;
            this._finishClose(previous);
            this._restore(previous);
        }
        const grid = this._menu._grid;
        this._gridState = [grid.opacity, grid.reactive];
        page.gridState = this._gridState;
        const placeholder = grid.layout_manager._overlay;
        this._layoutState = {
            gridHeight: this._heightState(grid),
            placeholderHeight: this._heightState(placeholder),
            placeholderConstraints: placeholder.get_constraints(),
            placeholderBound: true,
            gridClipToAllocation: grid.clip_to_allocation,
            boxClipToAllocation: this._menu.box.clip_to_allocation,
            gridClip: grid.has_clip ? grid.get_clip() : null,
            overlayClipToAllocation: this._menu._overlay.clip_to_allocation,
            overlayClip: this._menu._overlay.has_clip ? this._menu._overlay.get_clip() : null,
        };
        const oldHeight = grid.get_preferred_height(grid.width)[1];
        this._bindPlaceholder(false);
        placeholder.height = 0;
        grid.height = oldHeight;
        this._active = page;
        this._collapsed = false;
        this._undim();
        grid.reactive = false;
        // QuickToggleMenu binds the tile's height to its Y constraint's offset.
        // Even disabled, an attached BindConstraint queues relayout when that
        // offset changes. Collapsing rows on an instant/mid-reveal open changes
        // tile heights during grid allocation, so detach the constraints too.
        for (const [constraint] of page.constraints) {
            constraint.enabled = false;
            page.menu.actor.remove_constraint(constraint);
        }
        page.menu.actor.remove_all_transitions();
        page.menu.box.remove_all_transitions();
        page.menu.actor.height = -1;
        page.menu.box.opacity = 0;
        page.menu.box.visible = true;
        page.menu.actor.set_position(0, 0);
        this._styleTree(page.menu.box, page);
        this._transition(page, true);
    }

    _undim() {
        this._menu._boxPointer.remove_transition('@effects.dim.brightness');
        // Neutral brightness (127 grey). Setting the brightness property from JS logs a GJS
        // type-info warning, and set_brightness() drops the colour; the float setter is exact.
        this._menu._dimEffect.set_brightness_full(0, 0, 0);
        this._menu._dimEffect.enabled = false;
    }

    _restore(page) {
        this._closeMark(page, 'restore-begin');
        this._stopView(page);
        if (this._menuDestroyed || this._destroyedActors.has(this._menu._grid))
            return;
        if (this._active !== page)
            return;
        this._stopTransition();
        this._active = null;
        this._collapsed = false;
        this._gridHeightCache = null;
        if (!page.dead) {
            for (const [constraint, enabled] of page.constraints) {
                constraint.enabled = enabled;
                page.menu.actor.add_constraint(constraint);
            }
        }
        const grid = this._menu._grid;
        const state = this._layoutState;
        const placeholder = grid.layout_manager._overlay;
        this._restoreHeight(placeholder, state.placeholderHeight);
        this._restoreHeight(grid, state.gridHeight);
        this._restoreClips();
        this._bindPlaceholder(true);
        [grid.opacity, grid.reactive] = page.gridState;
        this._gridState = null;
        this._layoutState = null;
        grid.layout_manager.layout_changed();
        this._undim();
        this._closeMark(page, 'restore-end');
        this._onLayoutSettled?.();
    }

    _heightState(actor) {
        return {
            min_height: actor.min_height, natural_height: actor.natural_height,
            min_height_set: actor.min_height_set, natural_height_set: actor.natural_height_set,
        };
    }

    _restoreHeight(actor, state) {
        actor.min_height = state.min_height;
        actor.natural_height = state.natural_height;
        actor.min_height_set = state.min_height_set;
        actor.natural_height_set = state.natural_height_set;
    }

    _bindPlaceholder(bind) {
        const state = this._layoutState;
        if (state.placeholderBound === bind)
            return;
        state.placeholderBound = bind;
        const placeholder = this._menu._grid.layout_manager._overlay;
        // A disabled BindConstraint still forwards the source's queue-relayout.
        // Detach it while the overlay follows the animated grid's height, or an
        // overlay relayout dirties the placeholder after the grid allocates it.
        for (const constraint of state.placeholderConstraints) {
            if (bind)
                placeholder.add_constraint(constraint);
            else
                placeholder.remove_constraint(constraint);
        }
    }

    _clipOverlay() {
        if (this._layoutState.overlayHeightConstraint)
            return;
        // Pages are siblings of the panel box. Bind their clipping allocation
        // to the animated grid, with the placeholder binding detached meanwhile.
        const constraint = new Clutter.BindConstraint({
            source: this._menu._grid, coordinate: Clutter.BindCoordinate.HEIGHT,
        });
        this._layoutState.overlayHeightConstraint = constraint;
        this._menu._overlay.add_constraint(constraint);
    }

    _restoreClips() {
        if (this._layoutState.overlayHeightConstraint) {
            this._menu._overlay.remove_constraint(this._layoutState.overlayHeightConstraint);
            delete this._layoutState.overlayHeightConstraint;
        }
        this._menu._overlay.clip_to_allocation = this._layoutState.overlayClipToAllocation;
        this._menu._grid.clip_to_allocation = this._layoutState.gridClipToAllocation;
        this._menu.box.clip_to_allocation = this._layoutState.boxClipToAllocation;
        for (const [actor, clip] of [[this._menu._grid, this._layoutState.gridClip],
            [this._menu._overlay, this._layoutState.overlayClip]]) {
            if (clip)
                actor.set_clip(...clip);
            else
                actor.remove_clip();
        }
    }

    _radio(page, wifi) {
        const {item, menu, created} = page;
        // An unconstrained Bin can stretch its child to its content box. Keep
        // margins on the wrapper and fix the clipped track's actor dimensions
        // (actor sizes are physical pixels, so apply the St scale factor).
        const scan = new St.Bin({style_class: 'chromeos-details-scan-space',
            x_align: Clutter.ActorAlign.CENTER, x_expand: true});
        const track = new St.Widget({style_class: 'chromeos-details-scan',
            clip_to_allocation: true, x_align: Clutter.ActorAlign.CENTER});
        const segments = [0, 1].map(() => new St.Widget({
            style_class: 'chromeos-details-scan-segment', opacity: 0}));
        const themeContext = St.ThemeContext.get_for_stage(global.stage);
        let scanWidth = 152;
        const scaleScan = () => {
            const scale = themeContext.scale_factor;
            scanWidth = 152 * scale;
            track.set_size(scanWidth, 4 * scale);
            for (const segment of segments)
                segment.height = 4 * scale;
        };
        scaleScan();
        themeContext.connectObject('notify::scale-factor', scaleScan, track);
        for (const segment of segments)
            track.add_child(segment);
        scan.child = track;
        menu.box.insert_child_at_index(scan, 2);
        created.add(scan);
        const animationSettings = St.Settings.get();
        const timeline = new Clutter.Timeline({actor: track,
            duration: 2000, repeat_count: -1});
        const ease = t => {
            t = Math.max(0, Math.min(1, t));
            return t * t * (3 - 2 * t);
        };
        const frameId = timeline.connect('new-frame', () => {
            const t = timeline.get_progress();
            // Separate eased head and tail curves grow then shrink each segment.
            for (const [i, segment] of segments.entries()) {
                const start = i === 0 ? 0 : 0.5;
                const head = -0.08 + 1.2 * ease((t - start) / (i === 0 ? 0.65 : 0.32));
                const tail = -0.12 + 1.24 * ease((t - start - (i === 0 ? 0.3 : 0.12)) /
                    (i === 0 ? 0.55 : 0.36));
                segment.set_position(tail * scanWidth, 0);
                segment.set_width(Math.max(0, head - tail) * scanWidth);
            }
        });
        let pulseId = 0;
        const client = wifi ? null : item._client;
        const syncScan = () => {
            const changing = client && [GnomeBluetooth.AdapterState.TURNING_ON,
                GnomeBluetooth.AdapterState.TURNING_OFF].includes(client.adapter_state);
            const active = animationSettings.enable_animations &&
                animationSettings.reducedMotion !== St.ReducedMotion.REDUCE && menu.isOpen && (changing || pulseId !== 0 ||
                (item._scanningSpinner?.opacity ?? 0) > 0 ||
                (page.networkRows ?? []).some(row => networkState(row._network).connecting));
            for (const segment of segments)
                segment.opacity = active ? 255 : 0;
            if (active && !timeline.is_playing()) {
                timeline.set_duration(adjustAnimationTime(2000));
                timeline.start();
            } else if (!active) {
                timeline.stop();
            }
        };
        if (client) {
            const owner = {};
            const clearPulse = () => {
                if (pulseId)
                    GLib.source_remove(pulseId);
                pulseId = 0;
            };
            const pulse = () => {
                if (!menu.isOpen)
                    return;
                clearPulse();
                pulseId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1500, () => {
                    pulseId = 0;
                    syncScan();
                    return GLib.SOURCE_REMOVE;
                });
                syncScan();
            };
            client.connectObject('notify::adapter-state', syncScan, owner);
            menu.connectObject('open-state-changed', () => {
                if (menu.isOpen) {
                    pulse();
                } else {
                    clearPulse();
                    syncScan();
                }
            }, owner);
            const stopActivity = watchBluetoothActivity(client, pulse, () => {
                client.disconnectObject(owner);
                menu.disconnectObject(owner);
                clearPulse();
            });
            this._scope(page, [scan], stopActivity);
        }
        const scanOwner = {};
        menu.connectObject('open-state-changed', syncScan, scanOwner);
        if (client) {
            // Stock re-sorts the device rows with moveMenuItem() on open and,
            // since its callback tests the menu argument, on close too. That
            // emits no add/remove, so move the rounded ends after it; the close
            // path waits for the signal to return but still beats the next frame.
            // stock: ui/status/bluetooth.js _reorderDeviceItems
            const box = item._deviceSection.box;
            menu.connectObject('open-state-changed', () => {
                if (menu.isOpen)
                    this._groupRows(box);
                else
                    this._beforeRedraw(() => this._groupRows(box), box);
            }, scanOwner);
        }
        animationSettings.connectObject('notify::enable-animations', syncScan,
            'notify::reduced-motion', syncScan, track);
        this._scope(page, [scan], () => {
            menu.disconnectObject(scanOwner);
            animationSettings.disconnectObject(track);
            timeline.stop();
            timeline.disconnect(frameId);
            themeContext.disconnectObject(track);
        });
        let refreshId = 0;
        const refreshNow = () => {
            const collect = actor => actor.get_children().flatMap(child =>
                child._network ? [child] : collect(child));
            const rows = collect(page.networkList.actor);
            page.networkRows = rows;
            const available = rows.filter(row => row._andromedaSourceVisible);
            const connected = available.find(row => networkState(row._network).connected);
            const selected = connected
                ? [connected, ...available.filter(row => row !== connected)].slice(0, 3)
                : available.slice(0, 3);
            for (const row of rows)
                row.visible = selected.includes(row);
            if (page.seeAll)
                page.seeAll.visible = available.length > 3 && !this._restricted();
            for (const row of rows) {
                this._styleTree(row, page);
                row._andromedaRefresh?.();
            }
            this._groupRows(page.networkList.box);
            if (page.footer)
                page.footer.visible = !!this._activeWifi(page) && !this._restricted() && !page.share;
            syncScan();
        };
        const refresh = () => {
            if (refreshId)
                return;
            refreshId = this._beforeRedraw(() => {
                refreshId = 0;
                refreshNow();
            }, scan);
        };
        page.flushNetworkRefresh = () => {
            if (!refreshId)
                return;
            this._cancelBeforeRedraw(refreshId);
            refreshId = 0;
            refreshNow();
        };
        this._scope(page, [scan], () => {
            this._cancelBeforeRedraw(refreshId);
            refreshId = 0;
            delete page.flushNetworkRefresh;
        });
        page.refreshNetworks = refresh;
        const toggle = new PopupMenu.PopupSwitchMenuItem(wifi ? 'Wi-Fi' : 'Use Bluetooth', item.checked);
        toggle.add_style_class_name('chromeos-details-toggle');
        menu.box.insert_child_at_index(toggle, menu.box.get_children().indexOf(scan) + 1);
        created.add(toggle);
        item.connectObject('notify::checked', () => toggle.setToggleState(item.checked), this);
        toggle.connectObject('toggled', (_toggle, state) => {
            if (state !== item.checked)
                activateTile(item, 1);
        }, this);
        if (wifi && item._itemsSection) {
            const list = new PopupMenu.PopupMenuSection();
            const scroll = new St.Bin({style_class: 'chromeos-details-networks',
                x_expand: true, child: list.actor});
            menu.box.insert_child_above(scroll, toggle);
            created.add(scroll);
            this._hide(item._itemsSection.actor);
            const stop = this._mirror(list, item._itemsSection, refresh);
            this._scope(page, [scroll], () => stop(list.actor));
            page.networkList = list;
        }
        item._scanningSpinner?.connectObject('notify::opacity', syncScan, this);
        syncScan();
        // A menu item activation closes QS; sharing pushes a view within it.
        const footer = wifi
            ? new St.Button({can_focus: true})
            : new PopupMenu.PopupImageMenuItem('Pair new device', 'list-add-symbolic');
        footer.visible = !wifi && !this._restricted();
        page.footer = footer;
        footer.add_style_class_name('chromeos-details-button');
        const content = new St.BoxLayout({style_class: 'chromeos-details-button-content',
            x_align: Clutter.ActorAlign.CENTER, x_expand: true,
            y_align: Clutter.ActorAlign.CENTER});
        const children = wifi
            ? [new St.Icon({icon_name: 'network-wireless-symbolic', icon_size: 20}),
                new St.Label({text: 'Share Wi-Fi', y_align: Clutter.ActorAlign.CENTER})]
            : [footer._icon, footer.label];
        for (const child of children) {
            if (!wifi)
                footer.remove_child(child);
            content.add_child(child);
        }
        footer.add_child(content);
        footer.connectObject(wifi ? 'clicked' : 'activate', () => {
            if (!this._restricted()) {
                if (wifi)
                    this._shareWifi(page);
                else
                    page.settings?.activate(Clutter.get_current_event());
            }
        }, this);
        if (wifi)
            menu.box.add_child(footer);
        else
            menu.addMenuItem(footer);
        created.add(footer);
        menu.connectObject('open-state-changed', () => this._defer(() => {
            footer.visible = !this._restricted() && !page.share && (!wifi || !!this._activeWifi(page));
        }, footer), this);
        if (wifi) {
            const wired = this._menu._grid.get_children().find(c => c.constructor.name === 'NMWiredToggle');
            if (wired)
                this._wired(page, wired);
        }
        if (wifi && page.settings) {
            const seeAll = new PopupMenu.PopupImageMenuItem('See all', 'go-next-symbolic');
            page.seeAll = seeAll;
            seeAll.visible = false;
            seeAll.connectObject('activate', () => {
                if (!this._restricted())
                    page.settings.activate(Clutter.get_current_event());
            }, this);
            if (page.networkList)
                page.networkList.addMenuItem(seeAll);
            else
                menu.addMenuItem(seeAll, menu.numMenuItems - 1);
            created.add(seeAll);
            menu.connectObject('open-state-changed', () => this._defer(() => {
                refresh();
            }, seeAll), this);
        }
    }

    _activeWifi(page) {
        const row = (page.networkRows ?? []).find(r => networkState(r._network).connected);
        return row?._network?._device?.active_connection?.get_connection() ?? null;
    }

    _shareWifi(page) {
        if (this._restricted())
            return;
        if (page.share) {
            if (page.share.closing)
                this._switchShare(page, true);
            return;
        }
        const connection = this._activeWifi(page);
        if (!connection)
            return;
        const wireless = connection.get_setting_wireless();
        const ssid = NM.utils_ssid_to_utf8(wireless.get_ssid().get_data());
        const view = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL,
            style_class: 'chromeos-details-share', opacity: 0,
            x_expand: true, y_align: Clutter.ActorAlign.START});
        view.add_accessible_state(Atk.StateType.VERTICAL);
        const header = new St.BoxLayout({style_class: 'chromeos-details-header'});
        header.add_child(this._button('go-previous-symbolic', 'Back', () => this._resetShare(page)));
        header.add_child(new St.Label({text: 'Share Wi-Fi', x_expand: true,
            x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER,
            style_class: 'chromeos-details-title'}));
        header.add_child(new St.Widget({width: 36 * St.ThemeContext.get_for_stage(global.stage).scale_factor}));
        view.add_child(header);
        const subtitle = new St.Label({text: `Scan this QR code to join “${ssid}”`,
            style_class: 'chromeos-details-subtitle'});
        this._fadeSubtitle(subtitle);
        subtitle.clutter_text.line_wrap = true;
        view.add_child(subtitle);
        const status = new St.Label({text: 'Loading…', x_align: Clutter.ActorAlign.CENTER});
        view.add_child(status);
        const qr = new St.DrawingArea();
        const qrBin = new St.Bin({style_class: 'chromeos-details-qr',
            x_align: Clutter.ActorAlign.CENTER, visible: false, child: qr});
        view.add_child(qrBin);
        const passwordBox = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL,
            style_class: 'chromeos-details-password', visible: false});
        passwordBox.add_child(new St.Label({text: 'Password', style_class: 'chromeos-details-password-title'}));
        const passwordLabel = new St.Label({style_class: 'chromeos-details-password-value'});
        passwordLabel.clutter_text.set_selectable(true);
        passwordBox.add_child(passwordLabel);
        view.add_child(passwordBox);
        const settings = new St.Button({label: 'Open settings', can_focus: true,
            style_class: 'chromeos-details-button', visible: false});
        settings.connectObject('clicked', () => {
            if (!this._restricted())
                this._openSettings('wifi');
        }, this);
        view.add_child(settings);
        const saved = new Map(page.menu.box.get_children().map(actor => [actor, actor.visible]));
        const share = {view, saved, passwordLabel, matrix: null, cancellable: new Gio.Cancellable()};
        page.share = share;
        this._ownCreated(page, view);
        page.menu.actor.add_child(view);
        this._styleTree(view, page);
        const theme = St.ThemeContext.get_for_stage(global.stage);
        const scale = () => qr.set_size(200 * theme.scale_factor, 200 * theme.scale_factor);
        scale();
        theme.connectObject('notify::scale-factor', scale, view);
        view.connectObject('destroy', () => {
            this._cancelShareLoading(share);
            this._stopView(page);
            theme.disconnectObject(view);
            share.cancellable.cancel();
            share.matrix = null;
            if (page.share === share)
                page.share = null;
        }, this);
        qr.connectObject('repaint', () => {
            if (!share.matrix)
                return;
            const cr = qr.get_context();
            const [width, height] = qr.get_surface_size();
            const count = share.matrix.size + 8;
            const unit = Math.floor(Math.min(width, height) / count);
            const offsetX = Math.floor((width - unit * count) / 2);
            const offsetY = Math.floor((height - unit * count) / 2);
            const color = qr.get_theme_node().get_foreground_color();
            cr.setSourceRGBA(color.red / 255, color.green / 255, color.blue / 255, 1);
            for (let y = 0; y < share.matrix.size; y++) {
                for (let x = 0; x < share.matrix.size; x++) {
                    if (share.matrix.getModule(x, y))
                        cr.rectangle(offsetX + (x + 4) * unit, offsetY + (y + 4) * unit, unit, unit);
                }
            }
            cr.fill();
            cr.$dispose();
        }, this);
        const fail = () => {
            if (page.share !== share || share.cancellable.is_cancelled())
                return;
            status.text = "Can't share this network";
            status.show();
            settings.show();
            if (!share.closing)
                this._switchShare(page, true);
        };
        const render = (type, password) => {
            if (page.share !== share || share.cancellable.is_cancelled())
                return;
            const escape = value => value.replace(/[\\;,:\"]/g, '\\$&');
            const payload = `WIFI:T:${type};S:${escape(ssid)};P:${escape(password)};H:${wireless.hidden ? 'true' : 'false'};;`;
            try {
                share.matrix = QrCode.encodeSegments(QrSegment.makeSegments(payload),
                    QrCode.Ecc.MEDIUM, 1, 40, -1, false);
                passwordLabel.text = password;
                passwordBox.visible = type !== 'nopass';
                status.hide();
                qrBin.show();
                qr.queue_repaint();
                if (!share.closing)
                    this._switchShare(page, true);
            } catch {
                fail();
            }
        };
        share.loadingId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 250, () => {
            share.loadingId = 0;
            if (page.share === share && !share.closing && !share.cancellable.is_cancelled())
                this._switchShare(page, true);
            return GLib.SOURCE_REMOVE;
        });
        const security = connection.get_setting_wireless_security();
        if (!security) {
            render('nopass', '');
            return;
        }
        const management = security.key_mgmt;
        if (!['wpa-psk', 'sae', 'none'].includes(management)) {
            fail();
            return;
        }
        connection.get_secrets_async('802-11-wireless-security', share.cancellable, (remote, result) => {
            try {
                const secrets = remote.get_secrets_finish(result).recursiveUnpack();
                if (page.share !== share || share.cancellable.is_cancelled())
                    return;
                const values = secrets['802-11-wireless-security'];
                const type = management === 'none' ? 'WEP' : 'WPA';
                const password = values?.[type === 'WEP' ? 'wep-key0' : 'psk'];
                if (typeof password !== 'string' || !password)
                    fail();
                else
                    render(type, password);
            } catch {
                fail();
            }
        });
    }

    _stopView(page) {
        this._cancelDeferred(page.viewDoneId);
        page.viewDoneId = 0;
        if (!page.dead && !this._menuDestroyed)
            page.menu.actor.remove_transition('andromeda-height');
        if (!this._menuDestroyed && !this._destroyedActors.has(this._menu._grid))
            this._menu._grid.remove_transition('andromeda-height');
        if (page.viewPaintId) {
            global.stage.disconnect(page.viewPaintId);
            page.viewPaintId = 0;
        }
        this._cancelBeforeRedraw(page.viewStartId);
        page.viewStartId = 0;
        for (const timeline of page.viewTimelines ?? []) {
            timeline.stop();
            timeline.disconnectObject(page);
        }
        page.viewTimelines = [];
    }

    _cancelShareLoading(share) {
        if (share.loadingId) {
            GLib.source_remove(share.loadingId);
            share.loadingId = 0;
        }
    }

    _viewHeight(page, view) {
        // Newly attached views can be measured before their first style/layout pass.
        const ensureStyle = actor => {
            actor.ensure_style?.();
            for (const child of actor.get_children())
                ensureStyle(child);
        };
        const {actor} = page.menu;
        ensureStyle(actor);
        const height = this._heightState(actor);
        const children = actor.get_children().map(child => [child, child.visible]);
        // Measure the same wrapper and content that remain after release. In
        // particular, include the page actor's theme insets, and exclude the
        // outgoing view even while both views are visible for the crossfade.
        try {
            actor.height = -1;
            for (const [child] of children)
                child.visible = child === view;
            return actor.get_preferred_height(this._menu._grid.width)[1];
        } finally {
            for (const [child, visible] of children)
                child.visible = visible;
            this._restoreHeight(actor, height);
        }
    }

    _resizeView(page, view, resizeOnly = false) {
        const actor = page.menu.actor;
        const grid = this._menu._grid;
        const actorAllocation = actor.get_allocation_box();
        const gridAllocation = grid.get_allocation_box();
        actor.height = actorAllocation.y2 - actorAllocation.y1;
        grid.height = gridAllocation.y2 - gridAllocation.y1;
        const target = this._viewHeight(page, view);
        this._animateHeight(page.menu.actor, target);
        this._animateHeight(this._menu._grid, target);
        if (resizeOnly) {
            const release = () => {
                if (page.share?.view === view && !page.share.closing &&
                    !page.viewTimelines.length && !page.viewPaintId && !page.viewStartId)
                    this._releaseTransitionLayout(page);
            };
            const transition = page.menu.actor.get_transition('andromeda-height');
            if (transition) {
                transition.connect('stopped', (_transition, finished) => {
                    if (finished)
                        this._defer(release, page.menu.actor);
                });
            } else {
                release();
            }
        }
    }

    _switchShare(page, showing) {
        const share = page.share;
        this._cancelShareLoading(share);
        if (showing && share.showing && !share.closing) {
            this._resizeView(page, share.view, true);
            return;
        }
        share.closing = !showing;
        share.showing = showing;
        this._switchView(page, share.view, showing, () => this._resetShare(page, false));
    }

    _switchView(page, view, showing, finish) {
        const {actor, box} = page.menu;
        const grid = this._menu._grid;
        if (!detailsDuration(500) || this._isRevealing()) {
            this._stopView(page);
            this._stopTransition();
            grid.opacity = 0;
            box.opacity = view.opacity = 255;
            box.visible = !showing;
            view.visible = showing;
            this._collapsed = true;
            this._releaseTransitionLayout(page);
            if (!showing)
                finish();
            return;
        }
        const actorAllocation = actor.get_allocation_box();
        const gridAllocation = grid.get_allocation_box();
        const oldHeight = actorAllocation.y2 - actorAllocation.y1;
        const gridHeight = gridAllocation.y2 - gridAllocation.y1;
        this._stopView(page);
        // Continue any unfinished grid fade from its current opacity and size.
        this._stopTransition();
        const oldGrid = grid.opacity;
        // Freeze the last painted geometry before removing the placeholder's
        // contribution. These sizes also hold through the delayed start.
        actor.height = oldHeight;
        grid.height = gridHeight;
        this._bindPlaceholder(false);
        this._menu._grid.layout_manager._overlay.height = 0;
        const oldBox = box.opacity;
        const oldView = view.opacity;
        box.visible = true;
        view.visible = true;
        page.actorClipToAllocation ??= actor.clip_to_allocation;
        actor.clip_to_allocation = true;
        grid.clip_to_allocation = true;
        this._menu._overlay.clip_to_allocation = true;
        this._clipOverlay();
        const start = () => {
            const animate = (duration, points, frame, done = () => {}) => {
                duration = detailsDuration(duration);
                if (duration === 0) {
                    frame(1);
                    done();
                    return;
                }
                const timeline = new Clutter.Timeline({actor, duration});
                setTimelineBezier(timeline, ...points);
                timeline.connectObject('new-frame', () => frame(timeline.get_progress()),
                    'completed', done, page);
                page.viewTimelines.push(timeline);
                timeline.start();
            };
            this._resizeView(page, showing ? view : box);
            animate(500, [0.4, 0, 0.2, 1], t => {
                grid.opacity = Math.round(oldGrid * (1 - t));
                box.opacity = Math.round(oldBox + ((showing ? 0 : 255) - oldBox) * t);
                view.opacity = Math.round(oldView + ((showing ? 255 : 0) - oldView) * t);
            }, () => {
                page.viewDoneId = this._defer(() => {
                    page.viewDoneId = 0;
                    this._stopView(page);
                    this._collapsed = true;
                    box.visible = !showing;
                    view.visible = showing;
                    this._releaseTransitionLayout(page);
                    if (!showing)
                        finish();
                }, actor);
            });
        };
        page.viewPaintId = global.stage.connect('after-paint', () => {
            global.stage.disconnect(page.viewPaintId);
            page.viewPaintId = 0;
            page.viewStartId = this._beforeRedraw(() => {
                page.viewStartId = 0;
                start();
            }, actor);
            global.stage.queue_redraw();
        });
        global.stage.queue_redraw();
    }

    _resetShare(page, animate = true) {
        const share = page.share;
        if (!share)
            return;
        this._cancelShareLoading(share);
        // Keep credentials through the fade so reopening can reverse this view.
        // The completion calls back with animate=false to drop them.
        if (animate && (share.showing || share.closing) &&
            !page.dead && page.menu.isOpen && this._menu.isOpen) {
            this._switchShare(page, false);
            return;
        }
        share.cancellable.cancel();
        share.matrix = null;
        share.passwordLabel.text = '';
        this._stopView(page);
        page.share = null;
        share.saved.clear();
        share.view.destroy();
        this._resetViewLayout(page);
        if (!page.dead)
            page.refreshNetworks?.();
    }

    _resetViewLayout(page) {
        if (page.dead)
            return;
        page.menu.box.opacity = 255;
        page.menu.box.visible = true;
        this._releaseTransitionLayout(page);
    }

    _releaseTransitionLayout(page) {
        if (page.dead || this._panelClosing)
            return;
        page.menu.actor.height = -1;
        if (page.actorClipToAllocation !== undefined) {
            page.menu.actor.clip_to_allocation = page.actorClipToAllocation;
            delete page.actorClipToAllocation;
        }
        if (this._active === page) {
            const grid = this._menu._grid;
            const state = this._layoutState;
            const placeholder = grid.layout_manager._overlay;
            // The placeholder binds to the overlay, which _restoreClips releases from
            // the grid's height. Bound in the same frame, it reads the overlay before
            // the overlay is allocated after it, and is left needing an allocation
            // ("Can't update stage views"). Hold it at the overlay's natural height
            // for this frame and bind it once that frame is painted.
            this._cancelPlaceholderBind();
            this._bindPlaceholder(false);
            placeholder.height = this._menu._overlay.get_preferred_height(grid.allocation.get_width())[1];
            this._restoreHeight(grid, state.gridHeight);
            this._restoreClips();
            grid.layout_manager.layout_changed();
            this._placeholderPaintId = global.stage.connect('after-paint', () => {
                global.stage.disconnect(this._placeholderPaintId);
                this._placeholderPaintId = 0;
                this._placeholderBindId = this._beforeRedraw(() => {
                    this._placeholderBindId = 0;
                    this._restoreHeight(placeholder, state.placeholderHeight);
                    this._bindPlaceholder(true);
                    this._onLayoutSettled?.();
                }, grid);
                kickFrame();
            });
        }
    }

    _cancelPlaceholderBind() {
        if (this._placeholderPaintId)
            global.stage.disconnect(this._placeholderPaintId);
        this._placeholderPaintId = 0;
        this._cancelBeforeRedraw(this._placeholderBindId);
        this._placeholderBindId = 0;
    }

    _audioDevices(page, name, source) {
        if (page.audioView) {
            if (page.audioView.closing) {
                page.audioView.closing = false;
                this._switchView(page, page.audioView.view, true, () => {});
            }
            return;
        }
        const view = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL,
            x_expand: true, y_align: Clutter.ActorAlign.START, opacity: 0,
            style_class: 'chromeos-details'});
        view.add_accessible_state(Atk.StateType.VERTICAL);
        const header = new St.BoxLayout({
            style_class: 'chromeos-details-header chromeos-details-no-subtitle'});
        header.add_child(this._button('go-previous-symbolic', 'Back', () => {
            page.audioView.closing = true;
            this._switchView(page, view, false, () => this._resetAudio(page));
        }));
        header.add_child(new St.Label({text: name, x_expand: true,
            x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER,
            style_class: 'chromeos-details-title'}));
        header.add_child(new St.Widget({
            width: 36 * St.ThemeContext.get_for_stage(global.stage).scale_factor}));
        view.add_child(header);
        const list = new PopupMenu.PopupMenuSection();
        view.add_child(list.actor);
        const fallback = name === 'Output'
            ? 'audio-speakers-symbolic' : 'audio-input-microphone-symbolic';
        const stopMirror = this._mirror(list, source._deviceSection, null, fallback, page);
        page.audioView = {view, stopMirror, source};
        this._ownCreated(page, view);
        view.connectObject('destroy', () => {
            this._stopView(page);
            stopMirror(list.actor);
            page.audioView = null;
        }, this);
        page.menu.actor.add_child(view);
        this._styleTree(view, page);
        this._switchView(page, view, true, () => {});
    }

    _audioWork(page, phase, invoke) {
        const trace = this._motionTrace;
        if (!trace || !page)
            return invoke();
        // JS state only: a diagnostic must not measure/restyle the page, and
        // the end mark can run after invoke() destroyed its actors.
        const type = page.item.constructor.name;
        const state = () => ({phase, page: type,
            active: this._active === page, closing: !!page.closing, audioView: !!page.audioView});
        const start = GLib.get_monotonic_time();
        trace.mark('details.audio-work', {...state(), edge: 'begin'});
        try {
            return invoke();
        } finally {
            trace.mark('details.audio-work', {...state(), edge: 'end',
                durationMs: (GLib.get_monotonic_time() - start) / 1000});
        }
    }

    _resetAudio(page) {
        return this._audioWork(page, 'reset', () => {
            if (!page.audioView)
                return;
            this._stopView(page);
            const {view, stopMirror} = page.audioView;
            page.audioView = null;
            this._audioWork(page, 'reset-mirror', stopMirror);
            this._audioWork(page, 'reset-destroy', () => view.destroy());
            this._audioWork(page, 'reset-layout', () => this._resetViewLayout(page));
        });
    }

    openPage(title, {view} = {}) {
        const page = [...this._pages.values()].find(p => PAGES[p.item.constructor.name]?.[0] === title);
        if (!page || this._restricted())
            return;
        page.menu.open();
        if (title === 'Audio' && view === 'output') {
            if (page.audioView && page.audioView.source !== page.item)
                this._resetAudio(page);
            this._audioDevices(page, 'Output', page.item);
        }
    }

    _activeApps(page) {
        const tile = new ActiveAppsToggle({title: 'Active apps', icon_name: 'view-app-grid-symbolic',
            toggle_mode: false});
        page.focusSource = tile;
        this._watchDeferredActor(tile);
        tile.add_style_class_name('andromeda-qs-active-apps');
        tileLabelsBox(tile).x_expand = true;
        const iconBox = new St.Widget({layout_manager: new ActiveAppsIconLayout(),
            y_align: Clutter.ActorAlign.CENTER});
        iconBox.add_accessible_state(Atk.StateType.HORIZONTAL);
        tile._box.remove_child(tile._icon);
        iconBox.add_child(tile._icon);
        const badge = new St.Label({style_class: 'andromeda-qs-apps-badge', visible: false});
        iconBox.add_child(badge);
        tile._box.insert_child_at_index(iconBox, 0);
        const empty = page.appsEmpty = new St.Label({text: 'No apps are running in the background',
            style_class: 'chromeos-details-apps-empty', x_expand: true});
        empty.clutter_text.line_wrap = true;
        page.menu.box.insert_child_at_index(empty, 2);
        page.created.add(empty);
        const owner = {};
        tile.connectObject('clicked', () => this.openPage('Active apps'), owner);
        this._hide(page.item);
        const syncVisibility = page.item._syncVisibility;
        // stock: ui/status/backgroundApps.js BackgroundAppsToggle
        page.item._syncVisibility = () => {
            if (this._destroying || page.dead)
                syncVisibility.call(page.item);
        };
        page.cleanups.add(() => (page.item._syncVisibility = syncVisibility));
        let small = false;
        let count = 0;
        const appearance = () => {
            tile.accessible_name = `Active apps, ${tile.subtitle}`;
            badge.text = `${count}`;
            badge.visible = small && count > 0;
        };
        const sync = () => {
            const apps = page.item._appsSection._getMenuItems();
            count = apps.length;
            tile.subtitle = count === 0 ? 'None' : count === 1
                ? currentApp(apps[0].app)?.get_name() || apps[0].title || '1 app' : `${count} apps`;
            tile.opacity = count ? 255 : 153;
            tile.visible = !this._restricted();
            appearance();
            empty.visible = count === 0;
            for (const row of page.stoppedRows?.values() ?? [])
                row.visible = count > 0;
        };
        tile.setSmall = value => {
            small = value;
            appearance();
        };
        page.item.connectObject('notify::title', sync, owner);
        page.item._appsSection.box.connectObject('child-added', sync, 'child-removed', sync, owner);
        Shell.AppSystem.get_default().connectObject('installed-changed', sync, owner);
        Main.sessionMode.connectObject('updated', () => this._defer(sync, tile), owner);
        sync();
        this._menu.addItem(tile, 2);
        this._scope(page, [tile], dying => {
            tile.disconnectObject(owner);
            page.item.disconnectObject(owner);
            page.item._appsSection.box.disconnectObject(owner);
            Shell.AppSystem.get_default().disconnectObject(owner);
            Main.sessionMode.disconnectObject(owner);
            if (dying !== tile)
                tile.destroy();
        });
    }

    // Proxy rows preserve PopupMenu's ownership of dynamic stock sections. Never
    // move their actors: NM may sort/remove them or destroy their owning menu.
    _mirror(section, source, changed = null, audioIconFallback = null, audioPage = null) {
        const rows = new Map();
        const owner = {};
        let live = true;
        let pending = 0;
        let order = [];
        const remove = (row, destroyProxy = true) => {
            const entry = rows.get(row);
            if (!entry)
                return;
            rows.delete(row);
            this._cancelBeforeRedraw(entry.pending);
            row.disconnectObject(owner);
            entry.label?.disconnectObject(owner);
            entry.icon?.disconnectObject(owner);
            entry.ornament?.disconnectObject(owner);
            entry.stopState?.();
            entry.clearFeedback?.(false);
            row._network?.disconnectObject(owner);
            entry.stopMirror?.(destroyProxy ? null : entry.proxy.actor);
            if (destroyProxy)
                entry.proxy.destroy();
        };
        const add = (row, position) => {
            const nested = row.section instanceof PopupMenu.PopupMenuSection;
            const proxy = nested ? new PopupMenu.PopupMenuSection()
                : new PopupMenu.PopupImageMenuItem('', '');
            if (row._network)
                proxy.actor.hide();
            section.addMenuItem(proxy, position);
            const label = nested ? null : row.label ?? row._label;
            const icon = nested ? null : row._signalIcon ?? row._icon;
            if (row._network) {
                proxy._network = row._network;
                proxy._label = proxy.label;
            }
            const ornament = nested ? null : row._ornamentIcon;
            const entry = {proxy, label, icon, ornament, pending: 0};
            entry.clearFeedback = (refresh = true) => {
                if (entry.feedback)
                    GLib.source_remove(entry.feedback);
                entry.feedback = 0;
                entry.untrackFeedback?.();
                entry.untrackFeedback = null;
                proxy._andromedaConnecting = false;
                if (refresh)
                    proxy._andromedaRefresh?.();
            };
            rows.set(row, entry);
            const sync = () => this._audioWork(audioPage, 'device-row-sync', () => {
                const actor = proxy.actor ?? proxy;
                actor._andromedaSourceVisible = row.visible;
                if (!changed || !row._network)
                    actor.visible = row.visible;
                changed?.();
                if (nested)
                    return;
                proxy.setSensitive(row.sensitive);
                actor.reactive = row.reactive && row.sensitive;
                actor.can_focus = row.can_focus && row.sensitive;
                proxy.label.text = label?.text ?? row.name ?? '';
                proxy.setOrnament(row._network ? PopupMenu.Ornament.HIDDEN
                    : row._ornament ?? PopupMenu.Ornament.HIDDEN);
                if (audioIconFallback)
                    proxy._icon.icon_name = symbolicAudioIcon(icon?.icon_name ?? row.iconName,
                        icon?.gicon, audioIconFallback);
                else if (icon?.gicon)
                    proxy._icon.gicon = icon.gicon;
                else
                    proxy._icon.icon_name = icon?.icon_name ?? row.iconName ?? '';
            });
            const queueSync = () => {
                if (entry.pending || !live)
                    return;
                entry.pending = this._beforeRedraw(() => {
                    entry.pending = 0;
                    if (live && rows.get(row) === entry)
                        sync();
                }, row);
            };
            row.connectObject('notify::visible', queueSync,
                'notify::reactive', queueSync, 'notify::can-focus', queueSync,
                'notify::sensitive', queueSync, 'notify::name', queueSync,
                'destroy', () => remove(row), owner);
            label?.connectObject('notify::text', queueSync, owner);
            icon?.connectObject('notify::gicon', queueSync, 'notify::icon-name', queueSync, owner);
            // _ornament is a JS field, not a GObject property. setOrnament()
            // changes this icon's name/visibility after updating that field.
            ornament?.connectObject('notify::icon-name', queueSync,
                'notify::visible', queueSync, owner);
            if (nested)
                entry.stopMirror = this._mirror(proxy, row.section, changed, audioIconFallback, audioPage);
            else
                proxy.connectObject('activate', (_proxy, event) => {
                    if (needsWifiPassword(row._network)) {
                        openWifiDialog(row._network);
                        return;
                    }
                    if (row._network && wifiDialogEnabled() &&
                        (row._network._connections.length > 0 || !row._network.secure)) {
                        entry.clearFeedback();
                        entry.untrackFeedback = trackWifiFeedback(entry.clearFeedback);
                        proxy._andromedaConnecting = true;
                        proxy._andromedaRefresh?.();
                        entry.feedback = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 10000, () => {
                            entry.feedback = 0;
                            entry.clearFeedback();
                            return GLib.SOURCE_REMOVE;
                        });
                    }
                    row.activate(event);
                }, owner);
            if (row._network) {
                const stateChanged = () => {
                    if (entry.feedback)
                        entry.clearFeedback();
                    order = [];
                    queueReconcile();
                };
                row._network.connectObject('notify::is-active', stateChanged, owner);
                entry.stopState = watchNetworkDevice(row._network, stateChanged);
            }
            sync();
        };
        const reconcile = () => this._audioWork(audioPage, 'devices-reconcile', () => {
            pending = 0;
            if (!live)
                return;
            const children = source.box.get_children();
            if (children.length === order.length && children.every((row, i) => row === order[i]))
                return;
            for (const row of rows.keys()) {
                if (!children.includes(row))
                    remove(row);
            }
            children.forEach((row, i) => {
                if (!rows.has(row))
                    add(row, i);
                const actor = rows.get(row).proxy.actor ?? rows.get(row).proxy;
                if (section.box.get_child_at_index(i) !== actor)
                    section.box.set_child_at_index(actor, i);
            });
            // The connected network is its own card above the rest; GNOME's order
            // doesn't always put it first.
            for (const {proxy} of rows.values()) {
                if (networkState(proxy._network).connected)
                    section.box.set_child_at_index(proxy.actor, 0);
            }
            order = children;
            changed?.();
        });
        const queueReconcile = () => {
            if (!pending && live)
                pending = this._beforeRedraw(reconcile, section.actor);
        };
        // moveMenuItem() changes sibling order without add/remove signals. Its
        // hidden stock box may already need layout, so queue-relayout alone is
        // insufficient. Restore this scoped hook when either endpoint dies.
        const moveMenuItem = source.moveMenuItem;
        const move = (...args) => {
            const result = moveMenuItem.apply(source, args);
            queueReconcile();
            return result;
        };
        // stock: ui/popupMenu.js PopupMenuSection
        source.moveMenuItem = move;
        source.box.connectObject('child-added', queueReconcile,
            'child-removed', queueReconcile, 'queue-relayout', queueReconcile,
            'notify::first-child', queueReconcile, 'notify::last-child', queueReconcile, owner);
        reconcile();
        return this._scope(null, [source.actor, section.actor], dying => this._audioWork(audioPage, 'devices-disconnect', () => {
            live = false;
            this._cancelBeforeRedraw(pending);
            source.box.disconnectObject(owner);
            if (source.moveMenuItem === move)
                source.moveMenuItem = moveMenuItem;
            for (const row of [...rows.keys()])
                remove(row, dying !== section.actor);
            order = [];
        }));
    }

    _wired(page, wired) {
        if (page.wired || !wired._itemsSection)
            return;
        page.wired = wired;
        const section = new PopupMenu.PopupMenuSection();
        page.menu.addMenuItem(section, 1);
        this._ownCreated(page, section);
        const stopMirror = this._mirror(section, wired._itemsSection);
        this._scope(page, [wired, section.actor], dying => {
            stopMirror(page.dead ? section.actor : null);
            page.wired = null;
            if (!page.dead) {
                page.created.delete(section);
                if (dying !== section.actor)
                    section.destroy();
            }
        });
    }

    _audio(page) {
        const output = page.item;
        const input = this._menu._grid.get_children().find(i =>
            i instanceof QuickSlider && i.constructor.name === 'InputStreamSlider');
        this._audioSection(page, 'Output', output);
        this._appVolume(page, output);
        this._audioSection(page, 'Input', input);
        const button = output._menuButton;
        const visible = button.visible;
        const iconName = button.child.icon_name;
        const sync = () => this._audioWork(page, 'button-sync', () => {
            button.visible = !this._restricted();
            button.child.icon_name = output.getIcon() ?? 'audio-volume-high-symbolic';
        });
        const owner = {};
        output.connectObject('notify::menu-enabled', () => this._defer(sync, button),
            'stream-updated', () => this._defer(sync, button), owner);
        Main.sessionMode.connectObject('updated', () => this._defer(sync, button), owner);
        this._scope(page, [button], () => {
            output.disconnectObject(owner);
            Main.sessionMode.disconnectObject(owner);
        });
        sync();
        this._remember(button, () => {
            button.visible = visible;
            button.child.icon_name = iconName;
        });
    }

    _appVolume(page, output) {
        const control = output._control;
        const section = new PopupMenu.PopupMenuSection();
        page.appVolume = section;
        page.menu.addMenuItem(section);
        this._ownCreated(page, section);
        const label = new PopupMenu.PopupMenuItem('App volume', {reactive: false});
        label.add_style_class_name('chromeos-details-section');
        section.addMenuItem(label);
        const box = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL,
            style_class: 'chromeos-details-app-volume', x_expand: true});
        section.box.add_child(box);
        const rows = new Map();
        const owner = {};
        let live = true;
        let pending = 0;
        const remove = (id, destroy = true) => {
            const {stream, row, slider} = rows.get(id);
            stream.disconnectObject(row);
            rows.delete(id);
            if (destroy) {
                slider.disconnectObject(row);
                row.destroy();
            }
        };
        const add = stream => {
            const row = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL,
                style_class: 'chromeos-details-app-volume-row', x_expand: true});
            const nameLabel = new St.Label({x_expand: true, min_width: 0,
                style_class: 'chromeos-details-app-volume-name'});
            nameLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            row.add_child(nameLabel);
            const sliderBox = new St.BoxLayout({style_class: 'quick-slider chromeos-details-slider'});
            const slider = new Slider(0);
            slider.set({x_expand: true, maximum_value: 1});
            const {SliderFill, SliderOverlayLayout, setSliderMuted} = this._sliderTypes;
            const fill = new SliderFill({style_class: 'chromeos-qs-slider-fill'});
            const rest = new St.Widget({style_class: 'chromeos-qs-slider-rest'});
            const thumb = new St.Widget({style_class: 'chromeos-qs-slider-thumb'});
            const icon = new St.Button({style_class: 'icon-button flat', reactive: false,
                child: new St.Icon({fallback_icon_name: 'application-x-executable-symbolic', icon_size: 20})});
            const updateIdentity = () => {
                const appId = stream.get_application_id();
                const app = appId ? Shell.AppSystem.get_default().lookup_app(`${appId}.desktop`) : null;
                const name = app?.get_name() ?? stream.get_name() ?? 'Application';
                nameLabel.text = name;
                slider.accessible_name = `${name} volume`;
                icon.child.gicon = appIcon(app) ?? stream.get_gicon();
            };
            const overlay = new St.Widget({x_expand: true, style_class: 'chromeos-qs-slider',
                layout_manager: new SliderOverlayLayout({fill, rest, thumb, icon}, update => {
                    this._beforeRedraw(update, icon);
                })});
            for (const child of [rest, fill, thumb, slider, icon])
                overlay.add_child(child);
            sliderBox.add_child(overlay);
            row.add_child(sliderBox);
            box.add_child(row);
            rows.set(stream.get_id(), {stream, row, slider, updateIdentity});
            let syncing = false;
            let pressed = false;
            slider.connectObject('notify::value', () => {
                fill.progress = slider.value;
                if (syncing)
                    return;
                pressed = false;
                const volume = slider.value * control.get_vol_max_norm();
                const muted = stream.is_muted;
                const changed = stream.set_volume(volume < 1 ? 0 : volume);
                if (volume < 1 && !muted)
                    stream.change_is_muted(true);
                else if (volume >= 1 && muted)
                    stream.change_is_muted(false);
                if (changed)
                    stream.push_volume();
            }, 'drag-begin', () => (pressed = true), 'drag-end', () => {
                // Only a press that wrote nothing: a late level must not unmute a drag that ended at 0.
                if (pressed)
                    unmuteOnRelease(stream, slider);
            }, row);
            const sync = () => {
                syncing = true;
                slider.value = Math.max(0, Math.min(stream.volume / control.get_vol_max_norm(), 1));
                syncing = false;
                setSliderMuted([fill, thumb, icon], stream.is_muted);
            };
            stream.connectObject('notify::volume', sync, 'notify::is-muted', sync, row);
            sync();
        };
        const sync = () => this._audioWork(page, 'app-volume-sync', () => {
            const streams = this._restricted() ? [] : control.get_sink_inputs().filter(appVolumeStream);
            for (const [id, {stream}] of rows) {
                if (!streams.includes(stream))
                    remove(id);
            }
            streams.forEach((stream, i) => {
                if (!rows.has(stream.get_id()))
                    add(stream);
                const {row, updateIdentity} = rows.get(stream.get_id());
                updateIdentity();
                if (box.get_child_at_index(i) !== row)
                    box.set_child_at_index(row, i);
                for (const [name, enabled] of [['group-first', i === 0], ['group-last', i === streams.length - 1]])
                    row[enabled ? 'add_style_class_name' : 'remove_style_class_name'](name);
            });
            section.actor.visible = streams.length > 0;
        });
        const queueSync = () => {
            if (!pending && live) {
                pending = this._defer(() => {
                    pending = 0;
                    sync();
                }, section.actor);
            }
        };
        const streamChanged = (_control, id) => {
            if (control.lookup_stream_id(id) instanceof Gvc.MixerSinkInput || rows.has(id))
                queueSync();
        };
        control.connectObject('stream-added', streamChanged, 'stream-removed', streamChanged, owner);
        Shell.AppSystem.get_default().connectObject('installed-changed', queueSync, owner);
        Main.sessionMode.connectObject('updated', queueSync, owner);
        sync();
        this._scope(page, [output, section.actor], dying => {
            live = false;
            this._cancelDeferred(pending);
            control.disconnectObject(owner);
            Shell.AppSystem.get_default().disconnectObject(owner);
            Main.sessionMode.disconnectObject(owner);
            for (const id of rows.keys())
                remove(id, !page.dead && dying !== section.actor);
            page.appVolume = null;
            if (!page.dead) {
                page.created.delete(section);
                if (dying !== section.actor)
                    section.destroy();
            }
        });
    }

    _audioSection(page, name, source) {
        if (!source || page[name])
            return;
        page[name] = source;
        const section = new PopupMenu.PopupMenuSection();
        page.menu.addMenuItem(section);
        this._ownCreated(page, section);
        const label = new PopupMenu.PopupMenuItem(name, {reactive: false});
        label.add_style_class_name('chromeos-details-section');
        section.addMenuItem(label);
        const card = new St.Button({style_class: 'chromeos-details-audio-card',
            can_focus: true, x_expand: true,
            child: new St.BoxLayout({style_class: 'chromeos-details-device', x_expand: true})});
        const labels = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL,
            x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        const context = new St.Label({style_class: 'chromeos-details-context', opacity: 191});
        const deviceName = new St.Label({style_class: 'chromeos-details-device-name'});
        labels.add_child(context);
        labels.add_child(deviceName);
        card.child.add_child(new St.Icon({icon_name: name === 'Output'
            ? 'audio-speakers-symbolic' : 'audio-input-microphone-symbolic',
            icon_size: 24, y_align: Clutter.ActorAlign.CENTER}));
        card.child.add_child(labels);
        card.child.add_child(new St.Icon({icon_name: 'go-next-symbolic', icon_size: 20}));
        section.box.add_child(card);
        if (source === page.item)
            this._hide(source._deviceSection.actor);
        card.connectObject('clicked', () => this._audioDevices(page, name, source), this);
        const sliderItem = new PopupMenu.PopupBaseMenuItem({activate: false});
        sliderItem.add_style_class_name('chromeos-details-slider');
        const slider = new Slider(0);
        const {SliderFill, SliderOverlayLayout, setSliderMuted} = this._sliderTypes;
        const fill = new SliderFill({style_class: 'chromeos-qs-slider-fill'});
        const rest = new St.Widget({style_class: 'chromeos-qs-slider-rest'});
        const thumb = new St.Widget({style_class: 'chromeos-qs-slider-thumb'});
        sliderItem.add_style_class_name('quick-slider');
        const icon = new St.Button({style_class: 'icon-button flat', reactive: false,
            child: new St.Icon({icon_name: name === 'Output'
                ? 'audio-volume-high-symbolic' : 'audio-input-microphone-symbolic', icon_size: 20})});
        const overlay = new St.Widget({x_expand: true, style_class: 'chromeos-qs-slider',
            layout_manager: new SliderOverlayLayout({fill, rest, thumb, icon}, update => {
                this._beforeRedraw(update, icon);
            })});
        for (const child of [rest, fill, thumb, slider, icon])
            overlay.add_child(child);
        const owner = {};
        const drag = trackMirrorDrag(slider, source, () => unmuteOnRelease(source.stream, slider));
        slider.connectObject('drag-begin', () => drag.begin(), 'drag-end', () => drag.end(), owner);
        slider.x_expand = true;
        slider.connectObject('notify::value', () => {
            fill.progress = Math.min(slider.value / slider.maximum_value, 1);
            overlay.queue_relayout();
        }, owner);
        sliderItem.add_child(overlay);
        section.addMenuItem(sliderItem);
        section.box.add_style_class_name('chromeos-details-audio-section');
        const maximumBinding = source.slider.bind_property('maximum-value', slider, 'maximum-value',
            GObject.BindingFlags.SYNC_CREATE);
        const binding = source.slider.bind_property('value', slider, 'value',
            GObject.BindingFlags.SYNC_CREATE | GObject.BindingFlags.BIDIRECTIONAL);
        const sync = () => this._audioWork(page, `${name.toLowerCase()}-card-sync`, () => {
            const stream = source.stream;
            if (name === 'Output')
                icon.child.icon_name = source.getIcon() ?? 'audio-volume-high-symbolic';
            const playing = name === 'Output' && !this._restricted() &&
                source._control.get_sink_inputs().find(s => s.get_application_id());
            const app = playing ? Shell.AppSystem.get_default().lookup_app(`${playing.get_application_id()}.desktop`) : null;
            context.text = name === 'Input' ? 'Current mic is' : `Playing ${app?.get_name() ?? 'audio'} on`;
            deviceName.text = audioDeviceName(stream?.get_description() ?? 'No device',
                stream?.get_name(), streamPort(stream));
            slider.reactive = !!stream;
            setSliderMuted([fill, thumb, icon], !!stream?.is_muted);
            slider.value = source.slider.value;
            fill.progress = Math.min(slider.value / slider.maximum_value, 1);
            overlay.queue_relayout();
        });
        let pending = 0;
        const queueSync = () => {
            if (!pending) {
                pending = this._defer(() => {
                    pending = 0;
                    sync();
                }, section.actor);
            }
        };
        source.connectObject('stream-updated', queueSync, owner);
        Shell.AppSystem.get_default().connectObject('installed-changed', queueSync, owner);
        source.slider.connectObject('notify::maximum-value', queueSync, owner);
        if (name === 'Output') {
            source._control.connectObject('stream-added', queueSync,
                'stream-removed', queueSync, owner);
            Main.sessionMode.connectObject('updated', queueSync, owner);
        }
        sync();
        this._scope(page, [source, source.slider, section.actor], dying => {
            this._cancelDeferred(pending);
            source.disconnectObject(owner);
            Shell.AppSystem.get_default().disconnectObject(owner);
            source.slider.disconnectObject(owner);
            source._control.disconnectObject(owner);
            Main.sessionMode.disconnectObject(owner);
            slider.disconnectObject(owner);
            drag.destroy();
            binding.unbind();
            maximumBinding.unbind();
            if (page.audioView?.source === source)
                this._resetAudio(page);
            page[name] = null;
            if (!page.dead) {
                page.created.delete(section);
                if (dying !== section.actor)
                    section.destroy();
            }
        });
    }

    _watchApps(page) {
        const box = page.item._appsSection.box;
        page.stoppedRows = new Map();
        const add = (_box, row) => {
            if (!row.app)
                return;
            const id = row.app.get_id();
            page.stoppedRows.get(id)?.destroy();
            page.stoppedRows.delete(id);
            if (!this._firstSeen.has(id))
                this._firstSeen.set(id, GLib.get_monotonic_time());
            const message = row.message;
            const status = () => {
                const minutes = Math.floor((GLib.get_monotonic_time() - this._firstSeen.get(id)) / 60000000);
                return message || (minutes >= 60 ? `Running for ${Math.floor(minutes / 60)} hr` : `Running for ${minutes} min`);
            };
            const update = () => (row.message = status());
            const owner = {};
            const updateIdentity = ({name, icon}) => {
                row.label.text = name;
                row._icon.gicon = icon;
            };
            watchAppIdentity(row, row.app, updateIdentity, {initial: true});
            page.menu.connectObject('open-state-changed', update, owner);
            update();
            const button = row.get_children().find(c => c instanceof St.Button);
            if (button) {
                let stopping = false;
                const app = row.app;
                const child = button.child;
                button.remove_child(child);
                button.child = new St.Label({text: 'Stop'});
                button.add_style_class_name('chromeos-details-stop');
                button.connectObject('clicked', () => {
                    stopping = true;
                    button.show();
                    row.opacity = 115;
                    button.child.text = 'Stopping…';
                    button.reactive = false;
                }, this);
                row._spinner.connectObject('notify::visible', () => {
                    if (row._spinner.visible)
                        return;
                    stopping = false;
                    row.opacity = 255;
                    button.child.text = 'Stop';
                    button.reactive = true;
                }, owner);
                this._remember(row, () => {
                    Shell.AppSystem.get_default().disconnectObject(row);
                    row.label.text = app.get_name();
                    row._icon.gicon = app.get_icon();
                    row._spinner.disconnectObject(owner);
                    button.disconnectObject(this);
                    button.child.destroy();
                    button.child = child;
                    button.remove_style_class_name('chromeos-details-stop');
                    button.remove_style_pseudo_class('stopped');
                    button.reactive = true;
                    row.opacity = 255;
                    row.message = message;
                    page.menu.disconnectObject(owner);
                }, () => {
                    row._spinner.disconnectObject(owner);
                    child.destroy();
                    page.menu.disconnectObject(owner);
                    // A row may die with its menu. Add its replacement only
                    // after that traversal, while the destination is still live.
                    this._defer(() => {
                        if (!stopping || page.dead || this._restricted())
                            return;
                        const running = page.item._proxy?.BackgroundApps?.some(backgroundApp =>
                            `${backgroundApp.app_id.deepUnpack()}.desktop` === id);
                        if (running)
                            return;
                        const snapshot = new PopupMenu.PopupImageMenuItem('', null,
                            {reactive: false, can_focus: false});
                        watchAppIdentity(snapshot, app, ({name, icon}) => {
                            snapshot.label.text = `${name}\n${status()}`;
                            snapshot._icon.gicon = icon;
                        }, {initial: true});
                        snapshot.opacity = 115;
                        snapshot.visible = page.item._appsSection._getMenuItems().length > 0;
                        snapshot.add_style_class_name('chromeos-details-entry');
                        const stoppedButton = new St.Button({label: 'Stopped',
                            style_class: 'chromeos-details-stop', reactive: false});
                        stoppedButton.add_style_pseudo_class('stopped');
                        snapshot.add_child(stoppedButton);
                        page.menu.addMenuItem(snapshot);
                        page.created.add(snapshot);
                        snapshot.connectObject('destroy', () => {
                            page.created.delete(snapshot);
                            if (page.stoppedRows.get(id) === snapshot)
                                page.stoppedRows.delete(id);
                        }, this);
                        page.stoppedRows.set(id, snapshot);
                    }, page.menu.box);
                });
            }
        };
        box.connectObject('child-added', (_box, row) => this._defer(() => {
            if (this._pages.has(page.item) && row.get_parent() === box)
                add(box, row);
        }, row), this);
        for (const row of box.get_children())
            add(box, row);
    }

    _openSettings(panel, ...args) {
        if (!this._restricted())
            launchSettingsPanel(panel, ...args);
    }

    _decorateRow(row) {
        const network = row._network;
        const device = row.constructor.name === 'BluetoothDeviceItem' ? row._device : null;
        if ((!network && !device) || !row._label)
            return;
        if (network && row._selectedIcon)
            this._hide(row._selectedIcon);
        const secure = network ? new St.Icon({icon_name: 'network-wireless-encrypted-symbolic',
            style_class: 'chromeos-details-secure', icon_size: 22,
            y_align: Clutter.ActorAlign.CENTER}) : null;
        if (secure) {
            if (row._secureIcon)
                this._hide(row._secureIcon);
            row.add_child(secure);
        }
        const label = row._label;
        const index = row.get_children().indexOf(label);
        const text = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL,
            x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        row.remove_child(label);
        text.add_child(label);
        row.insert_child_at_index(text, index);
        text.add_style_class_name('chromeos-details-text');
        const subtitle = new St.Label({style_class: 'subtitle'});
        text.add_child(subtitle);
        const oldSubtitleVisible = row._subtitle?.visible;
        if (row._subtitle)
            this._hide(row._subtitle);
        const spinner = device ? row._spinner : null;
        spinner?.add_style_class_name('chromeos-details-device-spinner');
        const divider = new St.Widget({style_class: 'chromeos-details-divider',
            y_align: Clutter.ActorAlign.CENTER});
        if (device)
            row.add_child(divider);

        const gear = this._button('emblem-system-symbolic', 'Device settings', () => {
            const connection = network?._device?.activeConnection;
            if (connection)
                this._openSettings('wifi', 'show-connection', connection.get_uuid());
            else
                this._openSettings(network ? 'wifi' : 'bluetooth');
        });
        row.add_child(gear);
        if (device) {
            gear.add_style_class_name('chromeos-details-device-gear');
            gear.child.icon_size = 24;
        }
        const sync = () => {
            const {connected, connecting: reportedConnecting} = network ? networkState(network)
                : {connected: device.connected, connecting: false};
            const connecting = reportedConnecting || !!row._andromedaConnecting;
            subtitle.text = connecting ? 'Connecting…' : connected ? 'Connected' : device ? 'Saved' : '';
            if (device && connected && 'battery_percentage' in device) {
                const battery = device.battery_percentage;
                if (battery > 0)
                    subtitle.text = `Active, ${battery}% battery`;
            }
            subtitle.visible = connected || connecting || !!device;
            gear.visible = !this._restricted() && (connected || connecting || !!device);
            divider.visible = !!device && gear.visible;
            if (secure)
                secure.visible = network.secure && !connected && !connecting;
            if (connected)
                row.add_style_class_name('chromeos-details-connected');
            else
                row.remove_style_class_name('chromeos-details-connected');
            this._groupRows(row.get_parent());
        };
        if (network)
            row._andromedaRefresh = sync;
        const source = network ?? device;
        const owner = {};
        source.connectObject(network ? 'notify::is-active' : 'notify::connected', sync, owner);
        if (network)
            network.connectObject('notify::secure', sync, owner);
        const stopState = network ? watchNetworkDevice(network, sync) : null;
        if (device && 'battery_percentage' in device)
            device.connectObject('notify::battery-percentage', sync, owner);
        Main.sessionMode.connectObject('updated', () => this._defer(sync, row), owner);
        sync();
        this._remember(row, () => {
            delete row._andromedaRefresh;
            source.disconnectObject(owner);
            stopState?.();
            Main.sessionMode.disconnectObject(owner);
            text.remove_child(label);
            row.insert_child_at_index(label, index);
            text.destroy();
            gear.destroy();
            secure?.destroy();
            divider.destroy();
            spinner?.remove_style_class_name('chromeos-details-device-spinner');
            if (row._subtitle)
                row._subtitle.visible = oldSubtitleVisible;
            row.remove_style_class_name('chromeos-details-connected');
        }, () => {
            if (!device)
                divider.destroy();
            delete row._andromedaRefresh;
            source.disconnectObject(owner);
            stopState?.();
            Main.sessionMode.disconnectObject(owner);
        });
    }

    _remember(actor, undo, dispose = () => {}) {
        const owner = {};
        let live = true;
        const forget = () => {
            if (!live)
                return;
            live = false;
            this._undo.delete(revert);
            actor.disconnectObject(owner);
        };
        const revert = () => {
            if (!live)
                return;
            forget();
            undo();
        };
        this._undo.add(revert);
        actor.connectObject('destroy', () => {
            forget();
            dispose();
        }, owner);
        return forget;
    }

    _groupRows(parent) {
        if (!parent)
            return;
        let scroll = parent;
        while (scroll && !scroll.has_style_class_name?.('chromeos-details-networks'))
            scroll = scroll.get_parent();
        const collect = actor => actor.get_children().flatMap(child => {
            if (!child.visible)
                return [];
            if (child.has_style_class_name?.('chromeos-details-entry'))
                return child.has_style_class_name('chromeos-details-button') ? [] : [child];
            return scroll ? collect(child) : [];
        });
        const rows = collect(scroll ?? parent);
        // The connected Wi-Fi card is separate; every remaining visible row,
        // including See all, belongs to the same group across nested sections.
        const networks = rows.filter(row => !networkState(row._network).connected);
        for (const row of rows) {
            const group = scroll || row._network ? networks : rows;
            for (const [name, active] of [['group-first', row === group[0]],
                ['group-last', row === group.at(-1)]]) {
                if (active)
                    row.add_style_class_name(name);
                else
                    row.remove_style_class_name(name);
            }
        }
    }

    _ornamentRow(row) {
        const icon = row._ornamentIcon;
        if (!icon)
            return;
        const owner = {};
        const opacity = icon.opacity;
        const selected = row.has_style_class_name('chromeos-details-connected');
        let pending = 0;
        const sync = () => {
            const active = icon.visible && ['ornament-check-symbolic',
                'ornament-dot-checked-symbolic'].includes(icon.icon_name);
            icon.opacity = active ? 0 : opacity;
            if (active)
                row.add_style_class_name('chromeos-details-connected');
            else
                row.remove_style_class_name('chromeos-details-connected');
        };
        const queue = () => {
            if (!pending) {
                pending = this._defer(() => {
                    pending = 0;
                    sync();
                }, row);
            }
        };
        icon.connectObject('notify::icon-name', queue, 'notify::visible', queue, owner);
        sync();
        const disconnect = () => {
            this._cancelDeferred(pending);
            icon.disconnectObject(owner);
        };
        this._remember(row, () => {
            disconnect();
            icon.opacity = opacity;
            if (selected)
                row.add_style_class_name('chromeos-details-connected');
            else
                row.remove_style_class_name('chromeos-details-connected');
        }, disconnect);
    }

    _styleTree(actor, page) {
        if (page?.dead || this._styled.has(actor) || actor.has_style_class_name?.('andromeda-focus-popup-item') ||
            actor.has_style_class_name?.('axb35-power-qs-hint'))
            return;
        this._styled.add(actor);
        this._watched.add(actor);
        this._watchDeferredActor(actor);
        actor.connectObject('child-added', (_actor, child) => this._defer(() => {
            if (this._watched.has(actor) && child.get_parent() === actor)
                this._styleTree(child, page);
        }, child),
            'child-removed', () => this._defer(() => {
                if (this._watched.has(actor))
                    this._groupRows(actor);
            }, actor),
            'notify::visible', () => this._defer(() => {
                if (this._watched.has(actor))
                    this._groupRows(actor.get_parent());
            }, actor),
            'destroy', () => {
                this._watched.delete(actor);
                this._styled.delete(actor);
            }, this);

        let parent = actor;
        while (parent && !parent.has_style_class_name?.('chromeos-details-generic'))
            parent = parent.get_parent();
        const delegate = actor._delegate;
        const separator = delegate instanceof PopupMenu.PopupSeparatorMenuItem;
        if (delegate instanceof PopupMenu.PopupMenuBase)
            this._guardSeparators(delegate, page);
        if (separator)
            this._hide(actor);
        if (parent && actor._ornamentIcon)
            this._ornamentRow(actor);
        if (actor.has_style_class_name?.('popup-menu-item') &&
            !separator &&
            !actor.has_style_class_name('chromeos-details-entry') &&
            !['chromeos-details-toggle', 'chromeos-details-section', 'chromeos-details-slider',
                'bt-menu-placeholder'].some(name => actor.has_style_class_name(name))) {
            actor.add_style_class_name('chromeos-details-entry');
            const undo = () => {
                for (const name of ['chromeos-details-entry', 'group-first', 'group-last'])
                    actor.remove_style_class_name(name);
            };
            this._remember(actor, undo);
        }
        if (!actor._network || !actor.has_style_class_name('nm-network-item'))
            this._decorateRow(actor);
        // A decorated stock profile icon needs a centered allocation for its circle.
        if (actor.has_style_class_name?.('axb35-power-qs-watts') &&
            page?.menu.box.has_style_class_name('axb35-power-qs-menu')) {
            const icon = actor.get_parent()?._icon;
            if (icon) {
                const align = icon.y_align;
                icon.y_align = Clutter.ActorAlign.CENTER;
                this._scope(page, [actor, icon], dying => {
                    if (dying !== icon)
                        icon.y_align = align;
                });
            }
        }
        this._groupRows(actor.get_parent());
        for (const child of actor.get_children())
            this._styleTree(child, page);
    }

    destroy() {
        this._destroying = true;
        this._gridHeightCache = null;
        if (this._eventFilter) {
            Clutter.Event.remove_filter(this._eventFilter);
            this._eventFilter = null;
        }
        this._stSettings.disconnectObject(this);
        this._stopTransition();
        for (const page of this._pages.values())
            this._stopView(page);
        for (const forget of this._hooks.values())
            forget();
        this._disconnectSetup();
        for (const [id, cleanup] of this._pending) {
            GLib.source_remove(id);
            cleanup();
        }
        this._pending.clear();
        const laters = global.compositor.get_laters();
        for (const [id, cleanup] of this._laters) {
            laters.remove(id);
            cleanup();
        }
        this._laters.clear();
        for (const [actor, id] of this._deferredActors)
            actor.disconnect(id);
        this._deferredActors.clear();
        if (this._menuDestroyId) {
            this._menu.actor.disconnect(this._menuDestroyId);
            this._menuDestroyId = 0;
        }
        if (this._menuDestroyed) {
            Main.sessionMode.disconnectObject(this);
            return;
        }
        // A disable before the setup idle must not close the stock popup or undo
        // methods that this instance never replaced.
        if (!this._initialized)
            return;
        this._closePages();
        // Do not restore/reparent stock content in a live popup. Close the page
        // first, then let the outer popup's unmap finish before running undo.
        this._menu.close({animate: false});
        if (this._active)
            this._restore(this._active);
        this._menu._grid.layout_manager._getRows = this._getRows;
        this._menu._grid.layout_manager._getRowHeight = this._getRowHeight;
        this._undim();
        for (const item of this._menu._grid.get_children())
            item.disconnectObject(this._gridHeightOwner);
        this._menu._grid.disconnectObject(this);
        this._menu.disconnectObject(this);
        Main.sessionMode.disconnectObject(this);
        for (const page of this._pages.values())
            this._disconnectPage(page);
        for (const page of this._retiredPages)
            this._destroyCreated(page);
        this._retiredPages.clear();
        for (const undo of [...this._undo].reverse())
            undo();
        for (const actor of this._watched)
            actor.disconnectObject(this);
        for (const page of this._pages.values()) {
            this._destroyCreated(page);
            page.menu.box.remove_style_class_name('chromeos-details');
            page.menu.open = page.open;
            page.menu.close = page.close;
            // Saved visibility may predate background apps arriving or leaving.
            if (page.item.constructor.name === 'BackgroundAppsToggle')
                page.item._syncVisibility();
        }
        this._menu._setDimmed = this._dim;
    }
}
