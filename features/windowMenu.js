import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as Screenshot from 'resource:///org/gnome/shell/ui/screenshot.js';
import {WindowMenu} from 'resource:///org/gnome/shell/ui/windowMenu.js';

import {liveAppIcon, watchAppIdentity} from '../lib/appIdentity.js';
import {appMenuIcon} from '../lib/appIconMenu.js';
import {MenuMotion} from '../lib/menuMotion.js';
import {MenuCardShadows} from '../lib/menuCardShadows.js';
import {registerGlassProvider, unregisterGlassProvider} from '../lib/glassRegistration.js';
import {TrayRowsLayout} from '../lib/menuTray.js';
import {RevealBounds} from '../lib/roundedClip.js';
import {windowMenuDeskLayout, windowMenuDesks, windowMenuFitY, windowMenuItems,
    windowMenuShortcut, windowMenuTileSide} from '../lib/windowMenu.js';
import {isHiddenPlayerWindow} from '../lib/hiddenWindows.js';

function container(actor) {
    actor.add_accessible_state(Atk.StateType.HORIZONTAL);
    return actor;
}

function glyph(name) {
    return new St.Icon({gicon: appMenuIcon(name), icon_size: 20, y_align: Clutter.ActorAlign.CENTER});
}

function appWindows(app) {
    const workspace = global.workspace_manager.get_active_workspace();
    return app?.get_windows().filter(window => !isHiddenPlayerWindow(window) &&
        !window.skip_taskbar && window.located_on_workspace(workspace)) ?? [];
}

function appIcon(window, app) {
    if (app)
        return liveAppIcon(app, 32);
    const icon = window.get_icon?.() ?? window.icon;
    if (icon instanceof Gio.Icon)
        return new St.Icon({gicon: icon, icon_size: 32});
    if (icon?.save_to_bufferv) {
        const [ok, bytes] = icon.save_to_bufferv('png', [], []);
        if (ok)
            return new St.Icon({gicon: new Gio.BytesIcon({bytes: new GLib.Bytes(bytes)}), icon_size: 32});
    }
    return new St.Icon({gicon: appMenuIcon('application'), icon_size: 32});
}

// The action rows set the menu width; a long app name ellipsizes instead of widening it.
// Natural must never be below minimum, or ClutterBoxLayout aborts the shell.
const WindowMenuAppName = GObject.registerClass(
class WindowMenuAppName extends St.Label {
    vfunc_get_preferred_width(forHeight) {
        const [minimum] = super.vfunc_get_preferred_width(forHeight);
        return [minimum, minimum];
    }
});

// Allocate the stock column first, then follow each pill without allocation
// signals. Both layers share BoxPointer's motion and opacity transform.
const WindowMenuSurface = GObject.registerClass(
class WindowMenuSurface extends St.Widget {
    _init(data) {
        super._init();
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._data = data;
        this._shadows = new MenuCardShadows(this, data.pills.length);
        this._contentBounds = new RevealBounds();
        data.menu.box.add_effect(this._contentBounds);
        this.add_child(data.menu.box);
        this.connect('destroy', () => this.releaseShadows());
    }

    vfunc_get_preferred_width(height) {
        return this._data.menu.box.get_preferred_width(height);
    }

    vfunc_get_preferred_height(width) {
        return this._data.menu.box.get_preferred_height(width);
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const [width, height] = box.get_size();
        this._data.menu.box.allocate(new Clutter.ActorBox({x1: 0, y1: 0, x2: width, y2: height}));
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        this._shadows.allocate(this._data.pills.map(pill => ({
            rect: pill.actor.visible ? pill.actor.allocation : null,
            radius: pill.box.get_theme_node().get_border_radius(St.Corner.TOPLEFT) / scale,
        })));
    }

    releaseShadows() {
        this._shadows.destroy();
        if (this._contentBounds)
            this._data.menu.box.remove_effect(this._contentBounds);
        this._contentBounds = null;
    }
});

export class WindowMenuFeature {
    constructor(extension, _settings) {
        this._extension = extension;
        this._enabled = false;
    }

    enable() {
        this._enabled = true;
        this._menus = new Map();
        this._glass = registerGlassProvider(update => {
            for (const data of this._menus.values())
                this._registerGlass(data, update);
        });
        this._idles = new Set();
        this._paints = new Set();
        this._laters = new Set();
        this._bindings = new Gio.Settings({schema_id: 'org.gnome.mutter.keybindings'});
        this._keyboard = global.stage.context.get_backend().get_default_seat()
            .create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
        this._original = WindowMenu.prototype._buildMenu;
        const feature = this;
        const original = this._original;
        this._buildMenu = function (window) {
            if (!feature._enabled)
                return original.call(this, window);
            return feature._build(this, window);
        };
        WindowMenu.prototype._buildMenu = this._buildMenu;
    }

    _later(callback) {
        const id = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._idles.delete(id);
            if (this._enabled)
                callback();
            return GLib.SOURCE_REMOVE;
        });
        this._idles.add(id);
    }

    // Runs after stock's navigate_focus in the same open, before the first frame.
    _beforeRedraw(callback) {
        const laters = global.compositor.get_laters();
        const id = laters.add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._laters.delete(id);
            if (this._enabled)
                callback();
            return GLib.SOURCE_REMOVE;
        });
        this._laters.add(id);
    }

    _afterPaint(callback) {
        const id = global.stage.connect('after-paint', () => {
            global.stage.disconnect(id);
            this._paints.delete(id);
            this._later(callback);
        });
        this._paints.add(id);
        global.stage.queue_redraw();
    }

    // Stock destroys WindowMenu from open-state-changed(false). Its close has
    // already queued the BoxPointer for layout, which another popup can flush
    // in this same frame. Keep it alive through that layout and leave paint
    // before disposing it, after the shared close motion has finished.
    _deferDestroy(data) {
        const {menu} = data;
        data.destroy = menu.destroy;
        data.hadDestroy = Object.hasOwn(menu, 'destroy');
        const feature = this;
        // stock: ui/windowMenu.js WindowMenu
        menu.destroy = function () {
            if (!feature._enabled)
                return data.destroy.call(this);
            if (data.destroyPending)
                return undefined;
            data.destroyPending = true;
            if (menu.isOpen)
                menu.close({animate: false});
            if (!data.motion?.closing)
                feature._finishDestroy(data);
            return undefined;
        };
    }

    _installMotion(data) {
        data.motion = new MenuMotion(data.menu, {
            enabled: () => this._enabled && this._menus.get(data.menu) === data,
            beforeOpen: () => {
                if (this._glass.update)
                    this._registerGlass(data, this._glass.update);
            },
            afterClose: () => {
                if (data.destroyPending)
                    this._finishDestroy(data);
            },
        });
    }

    _registerGlass({menu, pills, surface}, update) {
        update(menu._boxPointer, () => ({flatten: true,
            sources: pills.map(({actor}, i) => ({actor, shadow: surface._shadows.actors[i]}))}));
    }

    _installPositioning(data) {
        const pointer = data.menu._boxPointer;
        const saved = data.reposition = {original: pointer._reposition, own: Object.hasOwn(pointer, '_reposition')};
        const feature = this;
        // stock: ui/boxpointer.js BoxPointer
        pointer._reposition = function (box, ...args) {
            const result = saved.original.call(this, box, ...args);
            if (!feature._enabled || feature._menus.get(data.menu) !== data)
                return result;
            const deskY = data.desks?.y ?? null;
            if (deskY !== null) {
                box.set_origin(box.x1, deskY);
                return result;
            }
            const area = this._workArea;
            if (!area)
                return result;
            // Convert both vertical edges to the allocation's coordinates, as stock does for the origin.
            for (let parent = this.get_parent(); parent; parent = parent.get_parent()) {
                const [topValid, , top] = parent.transform_stage_point(area.x, area.y);
                const [bottomValid, , bottom] = parent.transform_stage_point(area.x, area.y + area.height);
                if (topValid && bottomValid) {
                    const y = windowMenuFitY(box.y1, box.get_height(), {y: top, height: bottom - top});
                    if (y !== box.y1)
                        box.set_origin(box.x1, y === top ? Math.ceil(y) : Math.floor(y));
                    break;
                }
            }
            return result;
        };
    }

    _restorePositioning(data) {
        const saved = data.reposition;
        if (!saved)
            return;
        const pointer = data.menu._boxPointer;
        if (saved.own)
            pointer._reposition = saved.original;
        else
            delete pointer._reposition;
        data.reposition = null;
    }

    _finishDestroy(data) {
        if (data.disposeQueued)
            return;
        data.disposeQueued = true;
        this._afterPaint(() => {
            if (this._menus.get(data.menu) !== data)
                return;
            data.motion?.destroy();
            this._restoreDestroy(data);
            data.destroy.call(data.menu);
        });
    }

    _restoreDestroy(data) {
        if (data.hadDestroy)
            data.menu.destroy = data.destroy;
        else
            delete data.menu.destroy;
    }

    _build(menu, window) {
        const app = Shell.WindowTracker.get_default().get_window_app(window);
        const workspace = window.get_workspace();
        const desksFeature = this._extension._features.get('desks');
        const names = Array.from({length: global.workspace_manager.n_workspaces}, (_unused, i) =>
            desksFeature?.getName(i) ?? '');
        const desks = windowMenuDesks(names, workspace?.index(), window.is_on_all_workspaces());
        const type = window.get_window_type();
        const hasWorkspaces = Main.sessionMode.hasWorkspaces &&
            (!Meta.prefs_get_workspaces_only_on_primary() || window.is_on_primary_monitor());
        const directions = [
            ['up', Meta.DisplayDirection.UP, 'Move to Monitor Up'],
            ['down', Meta.DisplayDirection.DOWN, 'Move to Monitor Down'],
            ['left', Meta.DisplayDirection.LEFT, 'Move to Monitor Left'],
            ['right', Meta.DisplayDirection.RIGHT, 'Move to Monitor Right'],
        ].map(([name, direction, label]) => ({name, label,
            monitor: window.get_monitor() < 0 ? -1 :
                global.display.get_monitor_neighbor_index(window.get_monitor(), direction)}))
            .filter(direction => direction.monitor !== -1);
        const tiling = this._extension._features.get('window-tiling');
        const items = windowMenuItems({
            canTileQuarter: tiling?.canTileQuarter(window),
            canMaximize: window.can_maximize(), maximized: window.is_maximized(),
            aboveForbidden: [Meta.WindowType.DOCK, Meta.WindowType.DESKTOP, Meta.WindowType.SPLASHSCREEN].includes(type),
            hasWorkspaces, sticky: window.is_on_all_workspaces(), otherDesks: desks.length,
            monitorCount: global.display.get_n_monitors(), monitorDirections: directions.map(dir => dir.name),
            canMinimize: window.can_minimize(), canClose: window.can_close(),
        }, {canOpenNewWindow: app?.can_open_new_window(), windowsOnDesk: appWindows(app).length,
            taskbarEnabled: !!this._extension._features.get('taskbar')});
        // Stock focuses the first item on every open. Keep that only for keyboard opens
        // (Alt+Space, the menu key); a pointer open shows no focus ring.
        const event = Clutter.get_current_event();
        const keyboard = event?.type() === Clutter.EventType.KEY_PRESS ||
            event?.type() === Clutter.EventType.KEY_RELEASE;
        const data = {menu, window, pills: [], gaps: [], focus: [], windowing: [],
            actorClass: menu.actor.style_class, boxClass: menu.box.style_class};
        this._menus.set(menu, data);
        menu.actor.connectObject('destroy', () => {
            this._restorePositioning(data);
            this._menus.delete(menu);
        }, this);
        this._installPositioning(data);
        this._deferDestroy(data);
        menu.actor.add_style_class_name('andromeda-window-menu');
        if (keyboard)
            menu.actor.add_style_class_name('andromeda-window-keyfocus');
        menu.box.add_style_class_name('andromeda-window-menu-column');
        this._installMotion(data);
        menu.actor.connectObject('captured-event', (_actor, event) => this._key(data, event), this);
        if (!keyboard) {
            menu.connectObject('open-state-changed', (_menu, open) => {
                if (open)
                    this._beforeRedraw(() => menu.isOpen && menu.actor.grab_key_focus());
            }, menu.actor);
        }

        const header = this._pill(data, 'app');
        const appRow = container(new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false}));
        appRow.add_style_class_name('andromeda-window-app');
        const icon = appIcon(window, app);
        icon.add_style_class_name('andromeda-window-app-icon');
        appRow.add_child(icon);
        const label = new WindowMenuAppName({text: app?.get_name() || window.get_title() || 'Application',
            style_class: 'andromeda-window-app-name', x_expand: true,
            y_align: Clutter.ActorAlign.CENTER, clip_to_allocation: true});
        watchAppIdentity(label, app, ({name}) => { label.text = name; }, {initial: true});
        label.clutter_text.single_line_mode = true;
        label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        appRow.add_child(label);
        const close = new St.Button({style_class: 'andromeda-window-button', can_focus: true,
            accessible_name: 'Close Menu', child: glyph('expand-less'), y_align: Clutter.ActorAlign.CENTER});
        close.connectObject('clicked', () => menu.close(), menu.actor);
        appRow.add_child(close);
        header.addMenuItem(appRow);
        data.focus.push(close);

        if (items.windowing.length || items.quarters.length) {
            const pill = this._pill(data, 'windowing');
            const side = windowMenuTileSide({tile: tiling?.getTile(window), maximized: window.is_maximized(),
                verticallyMaximized: window.maximized_vertically, frame: window.get_frame_rect(),
                area: window.get_work_area_current_monitor()});
            const quarter = tiling?.getQuarter(window);
            for (const ids of [items.windowing, items.quarters].filter(row => row.length)) {
                const row = container(new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false}));
                row.add_style_class_name('andromeda-window-windowing');
                if (ids === items.quarters && items.windowing.length)
                    row.add_style_class_name('andromeda-window-quarters');
                pill.addMenuItem(row);
                const buttons = [];
                data.windowing.push(buttons);
                for (const id of ids) {
                    const corner = items.quarters.includes(id) ? id.slice(5) : null;
                    const [name, image, selected, action] = corner
                        ? [`Tile ${corner.replace('-', ' ')}`, id, quarter === corner,
                            () => Promise.resolve(tiling.tileFromUser(window, corner)).catch(logError)]
                        : {
                            maximize: [window.is_maximized() ? 'Restore' : 'Maximize',
                                window.is_maximized() ? 'restore' : 'fullscreen', window.is_maximized(),
                                () => window.is_maximized() ? window.unmaximize() : window.maximize()],
                            'tile-left': ['Tile left', 'tile-left', side === 'left', () => this._tile(window, 'left')],
                            'tile-right': ['Tile right', 'tile-right', side === 'right', () => this._tile(window, 'right')],
                            above: ['Always on top', window.is_above() ? 'pin-filled' : 'pin', window.is_above(),
                                () => window.is_above() ? window.unmake_above() : window.make_above()],
                        }[id];
                    const button = new St.Button({style_class: 'andromeda-window-button', can_focus: true,
                        accessible_name: name, accessible_role: Atk.Role.TOGGLE_BUTTON,
                        child: glyph(image), y_align: Clutter.ActorAlign.CENTER});
                    if (selected) {
                        button.add_style_class_name('selected');
                        button.add_accessible_state(Atk.StateType.CHECKED);
                    }
                    button.connectObject('clicked', () => {
                        menu.close();
                        this._later(() => {
                            if (!isHiddenPlayerWindow(window) && window.get_compositor_private())
                                action();
                        });
                    }, menu.actor);
                    if (!tiling?.handlesHalfTiles && !corner && id.startsWith('tile-') && !this._bindings.get_strv(`toggle-tiled-${id.slice(5)}`)
                        .some(shortcut => windowMenuShortcut(shortcut, Clutter))) {
                        button.reactive = button.can_focus = false;
                        button.add_style_pseudo_class('insensitive');
                    }
                    row.add_child(button);
                    data.focus.push(button);
                    buttons.push(button);
                }
            }
        }

        const actions = this._pill(data, 'actions');
        for (const id of items.actions) {
            if (id === 'desks') {
                this._desks(data, actions, desks);
                continue;
            }
            if (id.startsWith('monitor-')) {
                const direction = directions.find(dir => id === `monitor-${dir.name}`);
                this._row(data, actions, direction.label, `monitor-${direction.name}`,
                    () => window.move_to_monitor(direction.monitor));
                continue;
            }
            const [name, image, action] = {
                screenshot: ['Screenshot', 'screenshot', async () => {
                    try {
                        const content = window.get_compositor_private().paint_to_content(null);
                        await Screenshot.captureScreenshot(content.get_texture(), null, 1, null);
                    } catch (error) {
                        logError(error, 'Error capturing screenshot');
                    }
                }],
                'new-window': ['New Window', 'new-window', () => app.open_new_window(-1)],
                'manage-windows': ['Manage Windows', 'manage-windows', event =>
                    this._later(() => this._manageWindows(app, window.get_monitor(), event))],
                sticky: ['Show on all desks', 'all-desks', () =>
                    window.is_on_all_workspaces() ? window.unstick() : window.stick()],
                minimize: ['Minimize', 'minimize', () => window.minimize()],
            }[id];
            const item = this._row(data, actions, name, image, action);
            if (id === 'sticky') {
                item.accessible_role = Atk.Role.CHECK_MENU_ITEM;
                if (window.is_on_all_workspaces()) {
                    item.add_child(glyph('check'));
                    item.add_accessible_state(Atk.StateType.CHECKED);
                }
                item.setSensitive(!window.is_always_on_all_workspaces());
            }
        }
        if (items.close)
            this._row(data, this._pill(data, 'close'), 'Close', 'close', event =>
                window.delete(event?.get_time() ?? global.get_current_time()));
        this._roundRows(actions);
        menu._boxPointer.bin.set_child(null);
        data.surface = new WindowMenuSurface(data);
        menu._boxPointer.bin.set_child(data.surface);
        if (this._glass.update)
            this._registerGlass(data, this._glass.update);
    }

    _pill(data, name) {
        const pill = new PopupMenu.PopupMenuSection();
        container(pill.actor);
        pill.actor.add_style_class_name('andromeda-window-pill');
        pill.actor.add_style_class_name(`andromeda-window-pill-${name}`);
        if (data.pills.length) {
            const gap = new St.Widget({style_class: 'andromeda-menu-group-separator'});
            data.menu.box.add_child(gap);
            data.gaps.push(gap);
        }
        data.menu.addMenuItem(pill);
        data.pills.push(pill);
        return pill;
    }

    _row(data, section, name, image, action) {
        const item = new PopupMenu.PopupMenuItem(name);
        item.add_style_class_name('andromeda-window-row');
        item.accessible_name = name;
        item.insert_child_below(glyph(image), item.label);
        item.label.x_expand = true;
        item.label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        item.connectObject('activate', (_item, event) => {
            if (!isHiddenPlayerWindow(data.window))
                action(event);
        }, data.menu.actor);
        section.addMenuItem(item);
        data.focus.push(item);
        this._roundRows(section);
        return item;
    }

    _desks(data, section, desks) {
        const item = new PopupMenu.PopupSubMenuMenuItem('Move to desk', false);
        item.add_style_class_name('andromeda-window-row');
        item.accessible_name = 'Move to desk';
        item.insert_child_below(glyph('desks'), item.label);
        item.label.x_expand = true;
        item.label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        item.get_children().find(child => child.has_style_class_name('popup-menu-item-expander'))?.hide();
        item._triangle.opacity = 0;
        item._triangleBin.layout_manager = new Clutter.BinLayout();
        const chevron = glyph('expand-more');
        chevron.set_pivot_point(0.5, 0.5);
        item._triangleBin.add_child(chevron);
        const scroll = item.menu.actor;
        scroll.add_style_class_name('andromeda-window-desks');
        scroll.add_style_class_name('andromeda-menu-tray');
        scroll.overlay_scrollbars = true;
        scroll.hscrollbar_policy = St.PolicyType.NEVER;
        item.menu.box.layout_manager = new TrayRowsLayout();
        scroll.set_style('max-height: 238px;');
        const state = data.desks = {item, rows: [], visibleRows: 0, rowHeights: [], rowsHeight: 0,
            y: null, needsScrollbar: item.menu._needsScrollbar,
            hadNeedsScrollbar: Object.hasOwn(item.menu, '_needsScrollbar')};
        const feature = this;
        // Stock otherwise resets the policy after open-state-changed, using the whole menu.
        // stock: ui/popupMenu.js PopupSubMenu
        item.menu._needsScrollbar = function () {
            return feature._enabled ? desks.length > state.visibleRows : state.needsScrollbar.call(this);
        };
        section.addMenuItem(item);
        data.focus.push(item);
        for (const desk of desks) {
            const row = this._row(data, item.menu, desk.name, 'desks', () => {
                const workspace = global.workspace_manager.get_workspace_by_index(desk.index);
                if (workspace)
                    data.window.change_workspace(workspace);
            });
            row._andromedaDesk = item;
            state.rows.push(row);
            row.connectObject('key-focus-in', () => this._scrollDesk(data, row), data.menu.actor);
        }
        item.menu.connectObject('open-state-changed', (_menu, open) => {
            chevron.rotation_angle_z = open ? 180 : 0;
            // Keep EXPANDED accessibility, without stock's selected fill and squared corners.
            item.remove_style_pseudo_class('checked');
            if (open) {
                this._sizeDesks(data);
                scroll.vadjustment.value = 0;
                this._afterPaint(() => {
                    if (this._menus.get(data.menu) === data && data.menu.isOpen && item.menu.isOpen)
                        this._scrollDesk(data, global.stage.get_key_focus());
                });
            }
            // Keep the fitted origin on collapse too, including stock's closing animation.
        }, data.menu.actor);
    }

    _sizeDesks(data) {
        const {menu, desks} = data;
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const pills = data.pills.filter(pill => pill.actor.visible);
        const width = Math.ceil(Math.max(218 * scale, ...pills.map(pill => pill.actor.allocation.get_width())));
        // The row viewport excludes the tray's 4 dp margin and 4 dp padding on each side.
        const innerWidth = width - 16 * scale;
        desks.rowHeights = desks.rows.map(row => row.get_preferred_height(innerWidth)[1]);
        // Sum only the ordinary rows: the submenu can still be finishing a close animation.
        const rowsHeight = pills.reduce((height, pill) => height + pill._getMenuItems()
            .filter(row => row.visible).reduce((sum, row) => sum + row.get_preferred_height(width)[1], 0), 0);
        const node = menu.box.get_theme_node();
        const contentHeight = rowsHeight + data.gaps.reduce((height, gap) =>
            height + gap.get_preferred_height(width)[1], 0);
        const baseHeight = node.adjust_preferred_height(contentHeight, contentHeight)[1];
        const index = Main.layoutManager.findIndexForActor(menu.sourceActor);
        const workArea = Main.layoutManager.getWorkAreaForMonitor(index < 0 ? Main.layoutManager.primaryIndex : index);
        const parent = menu.actor.get_parent();
        const [, menuY] = parent.get_transformed_position();
        const layout = windowMenuDeskLayout(desks.rowHeights, {
            menuY: menuY + menu.actor.allocation.y1, baseHeight, workArea, trayInset: 14 * scale,
        });
        desks.visibleRows = layout.visibleRows;
        desks.rowsHeight = layout.rowsHeight;
        const [valid, _x, y] = parent.transform_stage_point(workArea.x, layout.y);
        desks.y = valid ? y : null;
        // Rev 1: long desk names ellipsize within the existing column.
        // The scroll view's CSS caps its content box, which includes the viewport's 4 dp padding.
        const viewportHeight = layout.visibleRows ? desks.rowsHeight / scale + 8 : 0;
        const insets = layout.visibleRows ? '' : ' padding: 0;';
        desks.item.menu.actor.set_style(`max-height: ${viewportHeight}px; max-width: ${innerWidth / scale + 8}px;${insets}`);
        menu.actor.queue_relayout();
    }

    _scrollDesk(data, row) {
        const state = data.desks;
        const index = state.rows.indexOf(row);
        if (index < 0 || !state.item.menu.isOpen)
            return;
        const adjustment = state.item.menu.actor.vadjustment;
        // The measured row heights also work before the scroll view is allocated.
        const top = state.rowHeights.slice(0, index).reduce((height, row) => height + row, 0);
        const bottom = Math.round(top + state.rowHeights[index]);
        const page = adjustment.page_size || state.rowsHeight;
        adjustment.value = Math.max(0, Math.min(Math.round(top), Math.max(adjustment.value, bottom - page)));
    }

    _roundRows(section) {
        const rows = section._getMenuItems();
        for (const row of rows) {
            row.remove_style_class_name('first');
            row.remove_style_class_name('last');
        }
        rows[0]?.add_style_class_name('first');
        rows.at(-1)?.add_style_class_name('last');
    }

    _key(data, event) {
        if ([Clutter.EventType.MOTION, Clutter.EventType.BUTTON_PRESS, Clutter.EventType.TOUCH_BEGIN]
            .includes(event.type()))
            data.menu.actor.remove_style_class_name('andromeda-window-keyfocus');
        if (event.type() !== Clutter.EventType.KEY_PRESS)
            return Clutter.EVENT_PROPAGATE;
        const symbol = event.get_key_symbol();
        if ([Clutter.KEY_Up, Clutter.KEY_Down, Clutter.KEY_Left, Clutter.KEY_Right,
            Clutter.KEY_Tab, Clutter.KEY_ISO_Left_Tab, Clutter.KEY_Home, Clutter.KEY_End]
            .includes(symbol))
            data.menu.actor.add_style_class_name('andromeda-window-keyfocus');
        if (symbol === Clutter.KEY_Escape) {
            data.menu.close();
            return Clutter.EVENT_STOP;
        }
        const focus = global.stage.get_key_focus();
        const items = data.focus.filter(actor => actor.visible && actor.reactive && actor.can_focus &&
            (!actor._andromedaDesk || actor._andromedaDesk.menu.isOpen));
        const current = items.find(actor => actor === focus || focus && actor.contains(focus));
        const row = data.windowing.find(buttons => buttons.includes(current));
        if ([Clutter.KEY_Up, Clutter.KEY_Down].includes(symbol)) {
            // Treat each windowing row as one vertical stop, preserving its column.
            const groups = [];
            for (const item of items) {
                const group = data.windowing.find(buttons => buttons.includes(item)) ?? [item];
                if (!groups.includes(group))
                    groups.push(group);
            }
            const offset = symbol === Clutter.KEY_Up ? -1 : 1;
            const index = current ? groups.findIndex(group => group.includes(current)) : offset > 0 ? -1 : 0;
            const next = groups[(index + offset + groups.length) % groups.length] ?? [];
            const column = row ? row.indexOf(current) : offset > 0 ? 0 : next.length - 1;
            const target = next[Math.min(column, next.length - 1)];
            (items.includes(target) ? target : next.find(button => items.includes(button)))?.grab_key_focus();
            return Clutter.EVENT_STOP;
        }
        if ([Clutter.KEY_Left, Clutter.KEY_Right].includes(symbol) && row) {
            const buttons = row.filter(button => items.includes(button));
            const offset = symbol === Clutter.KEY_Left ? -1 : 1;
            buttons[(buttons.indexOf(current) + offset + buttons.length) % buttons.length]?.grab_key_focus();
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _tile(window, side) {
        const tiling = this._extension._features.get('window-tiling');
        if (tiling?.handlesHalfTiles) {
            Promise.resolve(tiling.tileFromUser(window, side)).catch(logError);
            return;
        }
        const shortcuts = this._bindings.get_strv(`toggle-tiled-${side}`);
        const keys = shortcuts.map(shortcut => windowMenuShortcut(shortcut, Clutter)).find(Boolean);
        if (!keys)
            return;
        window.activate(global.get_current_time());
        const now = GLib.get_monotonic_time();
        for (const key of keys)
            this._keyboard.notify_keyval(now, key, Clutter.KeyState.PRESSED);
        for (const key of [...keys].reverse())
            this._keyboard.notify_keyval(now, key, Clutter.KeyState.RELEASED);
    }

    _manageWindows(app, monitor, event) {
        const taskbar = this._extension._features.get('taskbar');
        if (!taskbar?.interactive)
            return;
        const bars = [...taskbar._bars].sort((a, b) => (b.monitorIndex === monitor) - (a.monitorIndex === monitor));
        const button = bars.map(bar => {
            const candidate = bar.buttons.get(app.get_id());
            return candidate?._grouped ? bar._appSlots(candidate)[0]?.child : candidate;
        }).find(candidate => candidate && !candidate._overflowed);
        const windows = appWindows(app);
        if (windows.length < 2)
            return;
        taskbar.hideTooltip();
        taskbar.closeMenus();
        const keyboard = event?.type() === Clutter.EventType.KEY_PRESS || event?.type() === Clutter.EventType.KEY_RELEASE;
        if (button) {
            taskbar._previews.showFor(button, windows, () => appWindows(app), {pinned: true, keyboard});
        } else {
            // Overflow icons already support pinned previews. Map the app's actual button
            // before handing it to the same preview path, keeping its parent menu open.
            const bar = bars.find(candidate => candidate._hiddenApps.some(hidden => hidden.get_id() === app.get_id()));
            bar?._openOverflow();
            if (bar?._overflowMenu?.isOpen) {
                this._afterPaint(() => {
                    const target = bar._overflowButtons.get(app.get_id());
                    if (target?.mapped && this._extension._features.get('taskbar') === taskbar)
                        taskbar._previews.showFor(target, appWindows(app), () => appWindows(app), {pinned: true, keyboard});
                });
            }
        }
    }

    disable() {
        this._enabled = false;
        unregisterGlassProvider(this._glass);
        if (WindowMenu.prototype._buildMenu === this._buildMenu)
            WindowMenu.prototype._buildMenu = this._original;
        for (const id of this._idles ?? [])
            GLib.source_remove(id);
        this._idles?.clear();
        for (const id of this._paints ?? [])
            global.stage.disconnect(id);
        this._paints?.clear();
        for (const id of this._laters ?? [])
            global.compositor.get_laters().remove(id);
        this._laters?.clear();
        for (const data of this._menus?.values() ?? []) {
            const {menu, window} = data;
            data.motion?.destroy();
            this._restorePositioning(data);
            if (data.destroy) {
                this._restoreDestroy(data);
                if (data.destroyPending) {
                    // Disable is outside allocation: drain any queued layout while
                    // the pointer is alive before canceling its deferred disposal.
                    menu.actor.get_allocation_box();
                    data.destroy.call(menu);
                    continue;
                }
            }
            menu.actor.disconnectObject(this);
            if (data.desks) {
                const state = data.desks;
                if (state.hadNeedsScrollbar)
                    state.item.menu._needsScrollbar = state.needsScrollbar;
                else
                    delete state.item.menu._needsScrollbar;
            }
            if (data.surface) {
                data.surface.releaseShadows();
                data.surface.remove_child(menu.box);
                menu._boxPointer.bin.set_child(null);
                menu._boxPointer.bin.set_child(menu.box);
                data.surface.destroy();
                data.surface = null;
            }
            for (const gap of data.gaps ?? [])
                gap.destroy();
            menu.removeAll();
            menu.actor.style_class = data.actorClass;
            menu.box.style_class = data.boxClass;
            this._original.call(menu, window);
            if (menu.isOpen)
                menu.actor.navigate_focus(null, St.DirectionType.TAB_FORWARD, false);
        }
        this._menus?.clear();
        this._keyboard?.run_dispose();
        this._keyboard = this._bindings = null;
        this._buildMenu = this._original = null;
    }
}
