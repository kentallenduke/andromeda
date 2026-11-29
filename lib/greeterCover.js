import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {clearGreeterImageCache, loadGreeterImage} from './greeterImage.js';
import {readGreeterTheme, snapshotGreeterImage} from './greeterTheme.js';
import {curtainDim} from './lockCurtainDim.js';
import {easeActor, STANDARD_ACCELERATE} from './motion.js';

export class GreeterCover {
    constructor(extension) {
        this._extension = extension;
    }

    enable() {
        const {palette, shellTheme, cover, wallpaper} = readGreeterTheme();
        this._shellTheme = shellTheme;
        const {primaryIndex, primaryMonitor} = Main.layoutManager;
        if (wallpaper && primaryMonitor)
            loadGreeterImage(wallpaper, primaryMonitor, global.display.get_monitor_scale(primaryIndex));
        let style = 'background-color: black;';
        this._image = snapshotGreeterImage(cover);
        if (this._image)
            style += `background-image: url("${this._image.file.get_uri()}"); background-size: cover;`;
        this.actor = new St.Widget({name: 'andromeda-greeter-cover', style,
            reactive: false, layout_manager: new Clutter.BinLayout()});
        this.actor.add_accessible_state(Atk.StateType.HORIZONTAL);
        this.actor.add_constraint(new Clutter.BindConstraint({source: global.stage,
            coordinate: Clutter.BindCoordinate.SIZE}));
        const scrim = new St.Widget({style: `background-color: rgba(0, 0, 0, ${curtainDim(palette.light)});`,
            x_expand: true, y_expand: true});
        scrim.add_accessible_state(Atk.StateType.HORIZONTAL);
        this.actor.add_child(scrim);
        global.stage.add_child(this.actor);
        // New stage children and stock restacking must stay behind the cover.
        global.stage.connectObject('child-added', () => this._raise(),
            'before-paint', () => this._raise(), this);
        this.ready = new Promise(resolve => {
            this._resolve = resolve;
            this._paintId = global.stage.connect('after-paint', () => {
                if (!this.actor.mapped || !this.actor.has_allocation())
                    return;
                global.stage.disconnect(this._paintId);
                this._paintId = 0;
                // Leave painting before importing or enabling any feature.
                this._idleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                    this._idleId = 0;
                    this._presented = true;
                    this._finishWait();
                    return GLib.SOURCE_REMOVE;
                });
            });
            global.stage.queue_redraw();
        });
        this._timeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 4000, () => {
            this._timeoutId = 0;
            this.destroy();
            return GLib.SOURCE_REMOVE;
        });
        this._pollId = GLib.timeout_add(GLib.PRIORITY_DEFAULT_IDLE, 50, () => {
            if (this._fading) {
                if (!this._dialogReady()) {
                    this.actor.remove_transition('opacity');
                    this.actor.opacity = 255;
                    this._fading = false;
                }
                return GLib.SOURCE_CONTINUE;
            }
            if (!this._dialogReady() || this._removePaintId || this._removeIdleId)
                return GLib.SOURCE_CONTINUE;
            // Require a painted, fully dressed allocation before revealing it.
            this._removePaintId = global.stage.connect('after-paint', () => {
                global.stage.disconnect(this._removePaintId);
                this._removePaintId = 0;
                if (!this._dialogReady())
                    return;
                this._removeIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                    this._removeIdleId = 0;
                    if (this._dialogReady())
                        this._fadeOut();
                    return GLib.SOURCE_REMOVE;
                });
            });
            global.stage.queue_redraw();
            return GLib.SOURCE_CONTINUE;
        });
    }

    _raise() {
        if (this.actor && global.stage.get_last_child() !== this.actor)
            global.stage.set_child_above_sibling(this.actor, null);
    }

    _dialogReady() {
        if (this._extension._wantsFeature('dynamic-color', ['gdm']) &&
            (this._extension._features?.get('dynamic-color')?.greeterThemePending ||
                this._shellTheme && this._extension._loadingFeatures?.has('dynamicColor.js')))
            return false;
        const feature = this._extension._features?.get('login-screen');
        const dialog = Main.screenShield?._dialog;
        const login = feature?._dialogs.get(dialog);
        if (!feature?._enabled || !login?._enabled || !login._dressed || !login._allocated || !login._wallpaperSettled ||
            !dialog.has_allocation() || !login._background.mapped || dialog.get_paint_opacity() !== 255 ||
            dialog.get_transition('opacity'))
            return false;
        const list = dialog._userList;
        if (!list.mapped || list.get_paint_opacity() === 0)
            return true;
        const items = [...list._items.values()];
        if (!items.every(item => login._items.has(item) && item.has_allocation()))
            return false;
        const first = list._box.get_first_child();
        if (!first)
            return true;
        const monitor = Main.layoutManager.primaryMonitor;
        const [x] = first.get_transformed_position();
        const [width] = first.get_transformed_size();
        return !!monitor && Math.abs(x + width / 2 - monitor.x - monitor.width / 2) <= 2;
    }

    _fadeOut() {
        this._fading = true;
        easeActor(this.actor, {opacity: 0, duration: St.Settings.get().enable_animations ? 150 : 0,
            onComplete: () => this.destroy()}, STANDARD_ACCELERATE);
    }

    _finishWait() {
        if (this._paintId)
            global.stage.disconnect(this._paintId);
        this._paintId = 0;
        if (this._idleId)
            GLib.source_remove(this._idleId);
        this._idleId = 0;
        this._resolve?.();
        this._resolve = null;
    }

    destroy() {
        this._finishWait();
        global.stage.disconnectObject(this);
        if (this._removePaintId)
            global.stage.disconnect(this._removePaintId);
        this._removePaintId = 0;
        for (const key of ['_pollId', '_timeoutId', '_removeIdleId']) {
            if (this[key])
                GLib.source_remove(this[key]);
            this[key] = 0;
        }
        this.actor?.destroy();
        this.actor = null;
        this._image?.dispose();
        this._image = null;
    }

    disable() {
        this.destroy();
        // The extension can be disabled before the login feature takes over the preload.
        clearGreeterImageCache();
    }
}

export function createGreeterCover(extension) {
    if (Main.sessionMode.currentMode !== 'gdm' || !Main.layoutManager._startingUp ||
        !Main.layoutManager._systemBackground?.get_parent())
        return null;
    const cover = new GreeterCover(extension);
    cover.enable();
    return cover;
}
