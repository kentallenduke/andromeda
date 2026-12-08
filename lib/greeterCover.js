import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import {MonitorConstraint} from 'resource:///org/gnome/shell/ui/layout.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {clearGreeterImageCache, loadGreeterImage} from './greeterImage.js';
import {readGreeterState, readGreeterTheme, readGreeterUserTheme, snapshotGreeterImage, validGreeterUid}
    from './greeterTheme.js';
import {BOUNCER_DIM, curtainScrimOpacity} from './lockCurtainDim.js';
import {easeActor, STANDARD_ACCELERATE, STANDARD_DECELERATE} from './motion.js';

export function userGreeterAllowed(settings) {
    return !settings.get_boolean('disable-user-list') && !St.Settings.get().high_contrast;
}

function lastUidFile() {
    return Gio.File.new_for_path(GLib.build_filenamev([GLib.get_user_config_dir(), 'andromeda', 'last-uid']));
}

export function rememberGreeterUid(uid) {
    if (!validGreeterUid(uid))
        return;
    try {
        const file = lastUidFile();
        GLib.mkdir_with_parents(file.get_parent().get_path(), 0o700);
        file.replace_contents(new TextEncoder().encode(String(uid)), null, false,
            Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION, null);
    } catch (error) {
        console.warn(`andromeda: can't save the last greeter UID: ${error.message}`);
    }
}

export function greeterScenePixelSize({width, height}, scale) {
    const pixelScale = Math.min(scale, 8192 / width, 8192 / height, Math.sqrt(32 * 1024 * 1024 / (width * height)));
    return {width: Math.max(1, Math.floor(width * pixelScale)), height: Math.max(1, Math.floor(height * pixelScale))};
}

export function greeterWallpaperTexture({bytes, width, height, stride, alpha}, monitorScale, size) {
    const content = St.ImageContent.new_with_preferred_size(
        size?.width ?? Math.round(width / monitorScale), size?.height ?? Math.round(height / monitorScale));
    if (!content.set_bytes(global.stage.context.get_backend().get_cogl_context(), bytes,
        alpha ? Cogl.PixelFormat.RGBA_8888 : Cogl.PixelFormat.RGB_888, width, height, stride))
        throw new Error('Could not upload the greeter wallpaper');
    return content;
}

export function allocateGreeterWallpaper(actor, width, height, allocate, fill = false) {
    const content = actor.content;
    if (content) {
        // Keep the texture at its preferred size and crop it to the monitor.
        // A texture sized for another monitor is zoomed to cover this one instead.
        const zoom = fill
            ? Math.max(width / content.get_preferred_width(), height / content.get_preferred_height()) : 1;
        const w = Math.ceil(content.get_preferred_width() * zoom);
        const h = Math.ceil(content.get_preferred_height() * zoom);
        const x = Math.floor((width - w) / 2), y = Math.floor((height - h) / 2);
        actor.set_clip(-x, -y, width, height);
        allocate(actor, x, y, w, h);
    } else {
        if (actor.has_clip)
            actor.remove_clip();
        allocate(actor, 0, 0, width, height);
    }
}

class GreeterCoverLayout extends Clutter.LayoutManager {
    static {
        GObject.registerClass(this);
    }

    vfunc_get_preferred_width() {
        return [0, 0];
    }

    vfunc_get_preferred_height() {
        return [0, 0];
    }

    vfunc_allocate(container, box) {
        const [wallpaper, scrim] = container.get_children();
        const [width, height] = box.get_size();
        const allocate = (actor, x, y, w, h) =>
            actor.allocate(new Clutter.ActorBox({x1: x, y1: y, x2: x + w, y2: y + h}));
        allocateGreeterWallpaper(wallpaper, width, height, allocate, this.fill);
        allocate(scrim, 0, 0, width, height);
    }
}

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
        this._image = snapshotGreeterImage(cover);
        this.actor = new St.Widget({name: 'andromeda-greeter-cover', style: 'background-color: black;',
            offscreen_redirect: Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY,
            layout_manager: new Clutter.BinLayout()});
        this.actor.add_accessible_state(Atk.StateType.HORIZONTAL);
        this.actor.add_constraint(new Clutter.BindConstraint({source: global.stage,
            coordinate: Clutter.BindCoordinate.SIZE}));
        this._backdrop = new St.Widget({layout_manager: new GreeterCoverLayout()});
        this._backdrop.add_constraint(new MonitorConstraint({primary: true}));
        this._wallpaper = new St.Widget({
            style: this._image ? `background-image: url("${this._image.file.get_uri()}"); background-size: cover;` : '',
            // The layout sizes the box: the texture's own size, or a zoomed one after a monitor change.
            content_gravity: Clutter.ContentGravity.RESIZE_FILL,
            clip_to_allocation: true,
        });
        // Same fill and opacity steps as the curtain's scrim, so equal dims paint equal pixels.
        this._scrim = new St.Widget({style: `background-color: rgba(0, 0, 0, ${BOUNCER_DIM});`,
            opacity: curtainScrimOpacity(palette.light)});
        this._veil = new St.Widget({style: 'background-color: black;',
            x_expand: true, y_expand: true, x_align: Clutter.ActorAlign.FILL, y_align: Clutter.ActorAlign.FILL});
        for (const actor of [this._backdrop, this._wallpaper, this._scrim, this._veil])
            actor.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._backdrop.add_child(this._wallpaper);
        this._backdrop.add_child(this._scrim);
        this.actor.add_child(this._backdrop);
        this.actor.add_child(this._veil);
        global.stage.add_child(this.actor);
        const settings = new Gio.Settings({schema_id: 'org.gnome.login-screen'});
        const loadUser = () => {
            const {primaryMonitor: monitor, primaryIndex: index} = Main.layoutManager;
            const previous = this._userCoverSize;
            if (!monitor)
                return;
            const scale = global.display.get_monitor_scale(index);
            if (monitor.width === previous?.width && monitor.height === previous.height && scale === previous.scale)
                return;
            this._userCoverSize = {width: monitor.width, height: monitor.height, scale};
            this._userCoverLoad?.cancel();
            this._userCoverLoad = null;
            if (this._wallpaper.content) {
                // Keep the painted image, zoomed over the new monitor, until its replacement
                // or the curtain's texture is ready: never a black frame in between.
                this._backdrop.layout_manager.fill = true;
                this._backdrop.queue_relayout();
            }
            if (userGreeterAllowed(settings)) {
                const cancellable = this._userCoverLoad = new Gio.Cancellable();
                void this._loadUserCover(monitor, scale, settings, cancellable).finally(() => {
                    if (this._userCoverLoad === cancellable)
                        this._userCoverLoad = null;
                });
            }
        };
        Main.layoutManager.connectObject('monitors-changed', loadUser, this);
        loadUser();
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
                    const finish = () => {
                        // destroy() may have released the wait and destroyed the veil already.
                        if (!this._resolve)
                            return;
                        this._veil.destroy();
                        this._veil = null;
                        this._finishWait();
                    };
                    if (St.Settings.get().enable_animations)
                        easeActor(this._veil, {opacity: 0, duration: 300, onStopped: finish}, STANDARD_DECELERATE);
                    else
                        finish();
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
            // Take over what the settled curtain paints (a per-user scene and its dim included),
            // image and dim in one frame, so the fade starts on its own end frame.
            const curtain = this._userCoverLoad ? null : this._curtainBackdrop();
            if (curtain && !this._matchesCurtain(curtain)) {
                if (curtain.content)
                    this._showWallpaper(curtain.content, curtain.dim);
                else
                    this._scrim.opacity = curtain.dim;
            }
            const ready = () => this._dialogReady() && this._matchesCurtain();
            if (!ready() || this._removePaintId || this._removeIdleId)
                return GLib.SOURCE_CONTINUE;
            // Require a painted, fully dressed allocation before revealing it.
            this._removePaintId = global.stage.connect('after-paint', () => {
                global.stage.disconnect(this._removePaintId);
                this._removePaintId = 0;
                if (!ready())
                    return;
                this._removeIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                    this._removeIdleId = 0;
                    if (ready())
                        this._fadeOut();
                    return GLib.SOURCE_REMOVE;
                });
            });
            global.stage.queue_redraw();
            return GLib.SOURCE_CONTINUE;
        });
    }

    async _loadUserCover(monitor, scale, settings, cancellable) {
        if (!userGreeterAllowed(settings))
            return;
        const text = await readGreeterState(lastUidFile().get_path(), new Gio.Credentials().get_unix_user(), cancellable);
        if (!text || !/^[0-9]{1,10}$/.test(text) || cancellable.is_cancelled() || !userGreeterAllowed(settings))
            return;
        const theme = await readGreeterUserTheme(Number(text), cancellable, greeterScenePixelSize(monitor, scale));
        try {
            if (!theme || cancellable.is_cancelled() || this._fading || !userGreeterAllowed(settings))
                return;
            if (theme.image)
                this._showWallpaper(greeterWallpaperTexture(theme.image, scale, monitor),
                    curtainScrimOpacity(theme.palette.light));
            else if (theme.sameAsShared && !this._wallpaper.content)
                // The shared cover is this user's wallpaper too; their curtain dims it their way.
                this._scrim.opacity = curtainScrimOpacity(theme.palette.light);
        } catch (error) {
            console.warn(`andromeda: can't show the last user's greeter cover: ${error.message}`);
        } finally {
            theme?.dispose?.();
        }
    }

    _showWallpaper(content, dim) {
        this._wallpaper.style = '';
        this._wallpaper.content = content;
        this._scrim.opacity = dim;
        this._backdrop.layout_manager.fill = false;
        this._backdrop.queue_relayout();
        this._image?.dispose();
        this._image = null;
    }

    // The texture and scrim opacity the curtain paints once its wallpaper stopped changing.
    _curtainBackdrop() {
        const login = this._login();
        if (!login?._enabled || !login._dressed || !login._wallpaperSettled || login._sceneReload ||
            login._sceneChange?.started)
            return null;
        return {content: login._background.content, dim: login._scrim.child.opacity};
    }

    _matchesCurtain(curtain = this._curtainBackdrop()) {
        // A curtain without a texture leaves the cover's own image in place.
        return !!curtain && this._scrim.opacity === curtain.dim && (!curtain.content ||
            curtain.content === this._wallpaper.content && !this._backdrop.layout_manager.fill);
    }

    _raise() {
        if (this.actor && global.stage.get_last_child() !== this.actor)
            global.stage.set_child_above_sibling(this.actor, null);
    }

    _login() {
        const feature = this._extension._features?.get('login-screen');
        return feature?._enabled && feature._dialogs.get(Main.screenShield?._dialog);
    }

    _dialogReady() {
        if (!this.actor || this._userCoverLoad)
            return false;
        if (this._extension._wantsFeature('dynamic-color', ['gdm']) &&
            (this._extension._features?.get('dynamic-color')?.greeterThemePending ||
                this._shellTheme && this._extension._loadingFeatures?.has('dynamicColor.js')))
            return false;
        const login = this._login();
        const dialog = login?.dialog;
        if (!login?._enabled || !login._dressed || !login._allocated || !login._wallpaperSettled ||
            !dialog.has_allocation() || !login._background.mapped || dialog.get_paint_opacity() !== 255 ||
            dialog.get_transition('opacity'))
            return false;
        const grid = login._grid;
        if (!grid.mapped || grid.get_paint_opacity() === 0)
            return true;
        const items = login._pages[login._gridPage] ?? [];
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor || !items.every(item => login._items.has(item) && item.has_allocation()))
            return false;
        if (!items.length)
            return true;
        const rects = items.map(item => [item.get_transformed_position()[0], item.get_transformed_size()[0]]);
        const left = Math.min(...rects.map(([x]) => x));
        const right = Math.max(...rects.map(([x, width]) => x + width));
        return Math.abs((left + right) / 2 - monitor.x - monitor.width / 2) <= 2;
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
        this._userCoverLoad?.cancel();
        this._userCoverLoad = null;
        Main.layoutManager.disconnectObject(this);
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
        this._backdrop = this._wallpaper = this._scrim = this._veil = null;
        this._userCoverSize = null;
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
