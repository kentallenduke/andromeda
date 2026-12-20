// Drag source for a Stash item. GNOME Shell cannot start a drag into Wayland
// clients, so Stash launches this small window under the pointer and the user
// drags the file from it into Files, a document, or any other drop target.
// Usage: gjs -m tote-drag.js <file-uri> | --surface | --capture-surface | --desktop-surface
import Adw from 'gi://Adw?version=1';
import Cairo from 'cairo';
import Gdk from 'gi://Gdk?version=4.0';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Graphene from 'gi://Graphene';
import Gtk from 'gi://Gtk?version=4.0';
import Pango from 'gi://Pango';
import System from 'system';

import {io} from './lib/desktopStore.js';
import {shelfGesture, shelfOutsideMonitor} from './lib/screenCapture.js';
import {hasPngBounds, MAX_PNG_BYTES, PREVIEW_HEIGHT, PREVIEW_WIDTH, thumbnailSize} from './lib/toteDragImage.js';

const DRAG_WIDTH = 96;
const DRAG_HEIGHT = 64;

// Libadwaita's colors, which dynamicColor.js sets from the wallpaper through gtk.css, and the
// 28px corners of the shell's popups.
const CSS = `
window.tote-drag {
    background-color: var(--popover-bg-color);
    color: var(--popover-fg-color);
    border-radius: 28px;
}
.tote-drag-preview {
    border-radius: 16px;
    background-color: var(--card-bg-color);
    color: var(--card-fg-color);
}
.tote-drag-icon {
    border-radius: 12px;
}
window.tote-surface, window.tote-surface > * {
    background: transparent;
    background-image: none;
    box-shadow: none;
    border: none;
    min-width: 0;
    min-height: 0;
    border-radius: 0;
}
`;

function fileInfo(file) {
    return file.query_info('standard::display-name,standard::content-type,standard::icon,standard::size',
        Gio.FileQueryInfoFlags.NONE, null);
}

// Shows its child at a fixed size, clipped to its rounded corners, however large the child's
// own natural size is.
const FixedFrame = GObject.registerClass(
class FixedFrame extends Adw.Bin {
    constructor(child, width, height, cssClass) {
        super({overflow: Gtk.Overflow.HIDDEN, css_classes: [cssClass]});
        this._width = width;
        this._height = height;
        // Keep our fixed measurement/allocation, but let Adw.Bin's native
        // dispose unparent the child. JS dispose cannot run during GJS GC.
        this.set_layout_manager(null);
        this.set_child(child);
    }

    vfunc_measure(orientation) {
        const size = orientation === Gtk.Orientation.HORIZONTAL ? this._width : this._height;
        return [size, size, -1, -1];
    }

    vfunc_size_allocate(width, height, baseline) {
        const child = this.get_child();
        if (!child)
            return;
        child.measure(Gtk.Orientation.HORIZONTAL, -1);
        child.allocate(width, height, baseline, null);
    }
});

// An empty, transparent Box can produce no render node at all: GTK then has
// nothing to render/attach to the Wayland surface. Keep a real texture node with
// entirely transparent pixels, even for the initial 1x1 map.
const DragSurface = GObject.registerClass(
class DragSurface extends Gtk.Widget {
    constructor() {
        super({hexpand: true, vexpand: true, focusable: false});
        this._texture = Gdk.MemoryTexture.new(1, 1, Gdk.MemoryFormat.R8G8B8A8_PREMULTIPLIED,
            new GLib.Bytes(new Uint8Array(4)), 4);
    }

    vfunc_measure() {
        return [1, 1, -1, -1];
    }

    vfunc_snapshot(snapshot) {
        const width = this.get_width();
        const height = this.get_height();
        if (width < 1 || height < 1)
            return;
        snapshot.append_texture(this._texture, new Graphene.Rect().init(0, 0, width, height));
        this.onSnapshot?.(width, height);
    }
});

// A texture just large enough to cover the preview, or null when the file isn't a readable
// image. Decoding a full-size photo for a 176px preview would waste memory and time.
function loadThumbnail(file, mime) {
    const path = file.get_path();
    if (!path || !mime.startsWith('image/'))
        return null;
    try {
        const [format, width, height] = GdkPixbuf.Pixbuf.get_file_info(path);
        if (!format || !width || !height)
            return null;
        const pixbuf = GdkPixbuf.Pixbuf.new_from_file_at_scale(path, ...thumbnailSize(width, height), false);
        return Gdk.Texture.new_for_pixbuf(pixbuf);
    } catch (error) {
        printerr(`tote-drag: no thumbnail: ${error.message}`);
        return null;
    }
}

// Glycin is optional at runtime: without its typelibs the drag icon is the file icon.
let glycinModules = null;
const glycin = () => (glycinModules ??= Promise.all([import('gi://Gly?version=2'), import('gi://GlyGtk4?version=2')])
    .then(([gly, glyGtk]) => [gly.default, glyGtk.default]));

async function loadThumbnailAsync(file, cancellable) {
    // Glycin decodes in its own process. GdkPixbuf's async loader still decodes on
    // this main loop, which can hold the input commit or start_drag past a quick press.
    const [Gly, GlyGtk4] = await glycin();
    const loader = Gly.Loader.new(file);
    const image = await io(loader, 'load_async', 'load_finish', cancellable);
    const request = new Gly.FrameRequest();
    request.set_scale(...thumbnailSize(image.get_width(), image.get_height()));
    const frame = await io(image, 'get_specific_frame_async', 'get_specific_frame_finish', request, cancellable);
    return GlyGtk4.frame_get_texture(frame);
}

function previewContent(info, thumbnail, iconSize) {
    if (thumbnail) {
        return new Gtk.Picture({paintable: thumbnail, content_fit: Gtk.ContentFit.COVER,
            can_shrink: true});
    }
    return new Gtk.Image({gicon: info.get_icon(), pixel_size: iconSize});
}

const app = new Adw.Application({
    application_id: 'org.gnome.Shell.Extensions.Andromeda.ToteDrag',
    flags: Gio.ApplicationFlags.NON_UNIQUE,
});

function installCss() {
    const provider = new Gtk.CssProvider();
    provider.load_from_string(CSS);
    Gtk.StyleContext.add_provider_for_display(Gdk.Display.get_default(), provider,
        Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION);

}

function windowMode(uri) {
    const file = Gio.File.new_for_uri(uri ?? '');
    let info;
    try {
        info = fileInfo(file);
    } catch (error) {
        printerr(`tote-drag: ${error.message}`);
        app.quit();
        return;
    }
    const window = new Gtk.ApplicationWindow({
        application: app, title: info.get_display_name(), decorated: false, resizable: false,
        css_classes: ['tote-drag'],
    });
    const box = new Gtk.Box({
        orientation: Gtk.Orientation.VERTICAL, spacing: 6,
        margin_top: 16, margin_bottom: 16, margin_start: 16, margin_end: 16,
    });
    const mime = Gio.content_type_get_mime_type(info.get_content_type() ?? '') ?? '';
    const thumbnail = loadThumbnail(file, mime);
    box.append(new FixedFrame(previewContent(info, thumbnail, 64), PREVIEW_WIDTH, PREVIEW_HEIGHT,
        'tote-drag-preview'));
    const name = new Gtk.Label({
        label: info.get_display_name(), ellipsize: Pango.EllipsizeMode.MIDDLE,
        max_width_chars: 1, width_chars: 1, hexpand: false,
    });
    name.set_size_request(PREVIEW_WIDTH, -1);
    box.append(name);
    const hint = new Gtk.Label({label: 'Drag into an app'});
    hint.add_css_class('dim-label');
    hint.add_css_class('caption');
    box.append(hint);
    window.set_child(box);

    let dragging = false;
    let cancelled = false;
    let closing = false;
    let timeoutId = 0;
    const close = () => {
        if (closing)
            return;
        // gtk_window_destroy() hides before removing its toplevel-list entry
        // (GTK 4.24.1 gtkwindow.c:6572-6580). Hiding can emit is-active again;
        // a nested close would remove the same entry twice.
        closing = true;
        if (timeoutId)
            GLib.source_remove(timeoutId);
        timeoutId = 0;
        window.set_child(null);
        window.destroy();
    };
    window.connect('close-request', () => {
        close();
        return true;
    });
    app.connect('shutdown', close);
    const source = new Gtk.DragSource({actions: Gdk.DragAction.COPY});
    // GTK serializes a file list as text/uri-list and the portal format.
    source.connect('prepare', () =>
        Gdk.ContentProvider.new_for_value(Gdk.FileList.new_from_array([file])));
    source.connect('drag-begin', (_source, drag) => {
        dragging = true;
        cancelled = false;
        // A small fixed-size copy of the preview follows the pointer.
        Gtk.DragIcon.get_for_drag(drag).child = new FixedFrame(previewContent(info, thumbnail, 48),
            DRAG_WIDTH, DRAG_HEIGHT, 'tote-drag-icon');
    });
    source.connect('drag-cancel', () => {
        cancelled = true;
        return false;
    });
    source.connect('drag-end', () => {
        dragging = false;
        // A drop finishes the job; after a canceled drag the user can try again.
        if (!cancelled)
            close();
    });
    box.add_controller(source);

    const keys = new Gtk.EventControllerKey();
    keys.connect('key-pressed', (_controller, keyval) => {
        if (keyval !== Gdk.KEY_Escape)
            return false;
        close();
        return true;
    });
    window.add_controller(keys);
    // Clicking another window dismisses it, like a popup; Stash also closes it on clicks
    // that don't move the focus, such as on the top bar or the desktop.
    window.connect('notify::is-active', () => {
        if (!window.is_active && !dragging)
            close();
    });
    timeoutId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 60, () => {
        if (dragging)
            return GLib.SOURCE_CONTINUE;
        timeoutId = 0;
        close();
        return GLib.SOURCE_REMOVE;
    });
    window.present();
}

function surfaceMode(capture = false, desktop = false) {
    // Map once and stay mapped until the process exits. Showing, rather than
    // presenting, avoids requesting activation or explicitly focusing the helper.
    app.hold();
    const window = new Gtk.ApplicationWindow({application: app, title: 'Andromeda Stash drag surface',
        decorated: false, resizable: true, default_width: 1, default_height: 1,
        focusable: false, css_classes: ['tote-surface']});
    const area = new DragSurface();
    window.set_child(area);
    const input = new Gio.DataInputStream({base_stream: new GioUnix.InputStream({fd: 0, close_fd: false})});
    const output = new GioUnix.OutputStream({fd: 1, close_fd: false});
    const cancellable = new Gio.Cancellable();
    let item = null;
    let seq = 0;
    let dragging = false;
    let press = null;
    let copy = false;
    // Each primary press asks Shell for a fresh Ctrl snapshot; the drag waits for it.
    let pressId = 0, pressAck = 0, pressAt = 0;
    const PRESS_ACK_TIMEOUT_US = 150000;
    let ready = false;
    let closing = false;
    let snapshotSize = '';
    let frameClock = null;
    let flushEventsId = 0;
    let afterPaintId = 0;
    let updateId = 0;
    let inputOpen = null;
    // Where the input region is on its way to the compositor: null, 'set', 'drawn' or 'committed'.
    let inputPending = null;
    let remapId = 0;
    const report = (event, fields = {}) => output.write_all(new TextEncoder().encode(
        `${JSON.stringify({event, uri: item?.uri ?? null, seq, ...fields})}\n`), null);
    const surfaceState = reason => {
        const surface = window.get_surface();
        return {reason, visible: window.visible, mapped: window.get_mapped(),
            inputEnabled: !!item && !inputPending,
            width: area.get_width(), height: area.get_height(),
            surfaceMapped: surface?.get_mapped() ?? false,
            scale: surface?.get_scale_factor() ?? 1,
            surfaceWidth: surface?.get_width() ?? 0, surfaceHeight: surface?.get_height() ?? 0};
    };
    // GDK applies a Wayland input region only on the surface's next commit. Re-arming
    // at an unchanged size commits nothing on its own, so the compositor would keep the
    // empty disarmed region and the press would go to Shell: draw a frame to commit it.
    // Shell re-picks the pointer once, when inputEnabled arrives, so that report waits for the
    // frame callback, which proves that the compositor applied the region. An in-place re-arm
    // keeps its open region and has nothing to wait for.
    const syncInput = () => {
        const open = !!item && !(desktop && dragging);
        if (open !== inputOpen || inputPending)
            inputPending = 'set';
        inputOpen = open;
        window.get_surface()?.set_input_region(open ? null : new Cairo.Region());
        area.queue_draw();
    };
    const disconnectFrameClock = () => {
        if (flushEventsId)
            frameClock.disconnect(flushEventsId);
        if (afterPaintId)
            frameClock.disconnect(afterPaintId);
        if (updateId)
            frameClock.disconnect(updateId);
        flushEventsId = afterPaintId = updateId = 0;
        frameClock = null;
    };
    window.connect('realize', () => {
        disconnectFrameClock();
        frameClock = window.get_surface().get_frame_clock();
        // GTK 4.24 gdkframeclock.c:1038-1087 allocates timings even for a
        // FLUSH_EVENTS-only cycle, but completes them only in after-paint
        // (:1163-1195). A later Wayland thaw/start then warns on PREPARING.
        // Finish that cycle's bookkeeping, including while we're unmapped.
        flushEventsId = frameClock.connect('flush-events', clock =>
            clock.request_phase(Gdk.FrameClockPhase.AFTER_PAINT));
        // GDK freezes the clock after a commit until its frame callback arrives.
        afterPaintId = frameClock.connect('after-paint', clock => {
            if (inputPending !== 'drawn')
                return;
            inputPending = 'committed';
            clock.request_phase(Gdk.FrameClockPhase.UPDATE);
        });
        updateId = frameClock.connect('update', () => {
            if (inputPending !== 'committed')
                return;
            inputPending = null;
            if (item)
                report('surface-state', surfaceState('input'));
        });
    });
    window.connect('unrealize', disconnectFrameClock);
    window.connect('map', () => {
        syncInput();
        report('surface-state', surfaceState('map'));
    });
    window.connect('unmap', () => report('surface-state', surfaceState('unmap')));
    area.onSnapshot = (width, height) => {
        if (inputPending)
            inputPending = 'drawn';
        const size = `${width}x${height}`;
        if (size === snapshotSize)
            return;
        snapshotSize = size;
        if (!ready) {
            ready = true;
            report('ready', surfaceState('snapshot'));
        } else {
            report('surface-state', surfaceState('snapshot'));
        }
    };
    const motion = new Gtk.EventControllerMotion();
    motion.connect('enter', () => {
        if (item)
            report('enter');
    });
    motion.connect('leave', () => {
        if (item)
            report('leave');
    });
    motion.connect('motion', (_controller, x, y) => {
        if (press && area.drag_check_threshold(press.x, press.y, x, y))
            press.moved = true;
    });
    area.add_controller(motion);
    const scroll = new Gtk.EventControllerScroll({flags: Gtk.EventControllerScrollFlags.BOTH_AXES});
    scroll.connect('scroll', (controller, dx, dy) => {
        if (!item || dragging || desktop)
            return false;
        const fields = {dx, dy, unit: controller.get_unit() === Gdk.ScrollUnit.SURFACE ? 'surface' : 'wheel'};
        if (capture)
            fields.inverted = controller.get_current_event()?.get_relative_direction() === Gdk.ScrollRelativeDirection.INVERTED;
        report('scroll', fields);
        return true;
    });
    if (capture)
        scroll.connect('scroll-end', () => {
            if (item && !dragging)
                report('scroll-end');
        });
    area.add_controller(scroll);
    const click = new Gtk.GestureClick({button: 0});
    const reportClick = (x, y) => report('click', {button: press.button, n_press: press.count,
        state: press.state, x, y, width: area.get_width(), height: area.get_height()});
    click.connect('pressed', (gesture, count, x, y) => {
        if (capture)
            return;
        const event = gesture.get_current_event();
        // A stationary touch belongs to Shell, never to this mouse bridge.
        if (desktop && event?.get_event_type() === Gdk.EventType.TOUCH_BEGIN)
            return;
        press = {x, y, button: gesture.get_current_button(), count,
            state: gesture.get_current_event_state(), moved: false};
        if (desktop && press.button === 1 && item) {
            pressId++;
            pressAt = GLib.get_monotonic_time();
            report('press', {press: pressId});
        }
        // Desktop's secondary gesture recognizes on press. Double clicks are counted by
        // Shell, per item, since one can be split between Shell and this surface.
        if (desktop && press.button === 3) {
            press.handled = true;
            reportClick(x, y);
        }
    });
    click.connect('released', (_gesture, _count, x, y) => {
        if (capture)
            return;
        if (item && press && !dragging && !press.moved &&
            !area.drag_check_threshold(press.x, press.y, x, y) && !press.handled) {
            if (desktop)
                reportClick(x, y);
            else
                report('click', {button: press.button});
        }
        press = null;
    });
    area.add_controller(click);
    if (capture) {
        // Observe before GTK's drag recognizer. Relay swipes to Shell while
        // the pointer is on the shelf's monitor.
        const events = new Gtk.EventControllerLegacy({propagation_phase: Gtk.PropagationPhase.CAPTURE});
        events.connect('event', (_controller, event) => {
            if (!item)
                return false;
            const type = event.get_event_type();
            const now = GLib.get_monotonic_time() / 1000;
            const [, x, y] = event.get_position();
            if (type === Gdk.EventType.TOUCH_BEGIN || type === Gdk.EventType.BUTTON_PRESS && event.get_button() === 1) {
                press = {x, y, at: now, samples: [{x, at: now}], choice: null};
                report('press');
            } else if ((type === Gdk.EventType.MOTION_NOTIFY || type === Gdk.EventType.TOUCH_UPDATE) && press && !dragging) {
                const dx = x - press.x, dy = y - press.y;
                const choice = shelfGesture(dx, dy, now - press.at, item.threshold);
                if (!press.choice && choice) {
                    press.choice = choice;
                    if (choice === 'swipe')
                        report('pan-begin');
                }
                press.samples.push({x, at: now});
                while (press.samples.length > 2 && press.samples[0].at < now - 100)
                    press.samples.shift();
                if (press.choice === 'swipe') {
                    if (shelfOutsideMonitor(x, y, item.bounds))
                        press.choice = 'file';
                    else
                        report('pan-update', {dx});
                }
            } else if ((type === Gdk.EventType.TOUCH_END || type === Gdk.EventType.BUTTON_RELEASE && event.get_button() === 1) &&
                press && !dragging) {
                const first = press.samples[0];
                if (press.choice === 'swipe') {
                    const elapsed = now - first.at;
                    report('pan-end', {velocity: elapsed > 0 && elapsed <= 150 ? (x - first.x) / elapsed : 0});
                } else if (!press.choice) {
                    report('click', {button: 1});
                } else {
                    report('release');
                }
                press = null;
            } else if (type === Gdk.EventType.TOUCH_CANCEL && press && !dragging) {
                report('release');
                press = null;
            }
            return false;
        });
        area.add_controller(events);
    }
    let dragIcon = null;
    const releaseDragIcon = () => {
        if (!dragIcon)
            return;
        const icon = dragIcon;
        dragIcon = null;
        icon.child = null;
        icon.set_visible(false);
        // GTK 4.24 gtkdragsource.c drag_end() emits drag-end before
        // gdk_drag_drop_done(). gtkdragicon.c keeps the icon in the drag's
        // qdata; its JS wrapper can outlive the drag surface's frame clock.
        // Unrealize the whole widget now (not just the GtkNative interface),
        // so later GC cannot run gtk_drag_icon_unrealize() on a dead surface.
        Gtk.Widget.prototype.unrealize.call(icon);
    };
    const source = new Gtk.DragSource({actions: Gdk.DragAction.COPY});
    source.connect('prepare', () => {
        if (!item || (item.canDrag && !item.canDrag(press)))
            return null;
        if (capture && (press?.choice !== 'file' || !Gio.File.new_for_uri(item.uri).query_exists(null)))
            return null;
        // 31 Rev 31: a plain drag moves. Files answers a foreign drag with Copy, so
        // offer Copy only while Ctrl is held (the compositor then picks Copy). Until
        // Shell has answered this press, decline: GTK asks again on the next motion.
        if (desktop) {
            if (pressAck !== pressId && GLib.get_monotonic_time() - pressAt < PRESS_ACK_TIMEOUT_US)
                return null;
            source.actions = copy ? Gdk.DragAction.MOVE | Gdk.DragAction.COPY : Gdk.DragAction.MOVE;
        }
        // Wayland start_drag must reach Mutter before button release. Neither
        // prepare nor drag-begin can wait for image data.
        if (item.png)
            return Gdk.ContentProvider.new_union([item.content, Gdk.ContentProvider.new_for_bytes('image/png', item.png)]);
        return item.content;
    });
    source.connect('drag-begin', (_source, drag) => {
        dragging = true;
        if (desktop)
            syncInput();
        press = null;
        dragIcon = Gtk.DragIcon.get_for_drag(drag);
        const iconSize = desktop ? Math.max(1, Math.round(item.iconSize * area.get_width() / item.width)) : 48;
        dragIcon.child = desktop
            ? new FixedFrame(new Gtk.Image({gicon: item.icon, pixel_size: iconSize}),
                iconSize, iconSize, 'tote-drag-icon')
            : new FixedFrame(previewContent(item.info, item.thumbnail, 48),
                DRAG_WIDTH, DRAG_HEIGHT, 'tote-drag-icon');
        report('drag-begin');
    });
    source.connect('drag-cancel', () => {
        releaseDragIcon();
        // The icon is already gone; suppress GTK's failed-drag animation.
        return true;
    });
    source.connect('drag-end', () => {
        releaseDragIcon();
        dragging = false;
        press = null;
        // The drop target received the release, so the click gesture never saw it and
        // would ignore every later press.
        click.reset();
        report('drag-end');
        // Shell parks the actor, then sends disarm. GTK never unmaps this window.
    });
    area.add_controller(source);

    const preloadImage = armed => {
        const request = new Gio.Cancellable();
        armed.imageRequest = request;
        const failed = error => {
            if (!request.is_cancelled())
                printerr(`tote-drag: ${error.message}`);
        };
        loadThumbnailAsync(armed.file, request).then(thumbnail => {
            if (item === armed)
                armed.thumbnail = thumbnail;
        }, failed);
        // GJS cannot override write_mime_type_async (it takes a callback).
        // Preload original PNGs only, independently of the preview decode.
        if (armed.offerPng && armed.mime === 'image/png') {
            io(armed.file, 'load_bytes_async', 'load_bytes_finish', request).then(([bytes]) => {
                if (item === armed && hasPngBounds(bytes))
                    armed.png = bytes;
            }, failed);
        }
    };

    const read = () => input.read_line_async(GLib.PRIORITY_DEFAULT, cancellable, (stream, result) => {
        try {
            const [line] = stream.read_line_finish_utf8(result);
            if (closing)
                return;
            if (line === null) {
                quit();
                return;
            }
            const command = JSON.parse(line);
            // Desktop: Ctrl state relayed by the shell (with `press` when it answers a
            // press); not an arm.
            if (desktop && 'copy' in command && !('uri' in command)) {
                if (!dragging) {
                    copy = !!command.copy;
                    if (command.press === pressId)
                        pressAck = pressId;
                }
                read();
                return;
            }
            // Exercise replacement of the native Wayland surface in the probe,
            // using the same process and arm sequence. Normal disarm never hides.
            if (command.remap && !dragging && !remapId) {
                window.set_visible(false);
                Gtk.Widget.prototype.unrealize.call(window);
                snapshotSize = '';
                remapId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                    remapId = 0;
                    window.set_visible(true);
                    return GLib.SOURCE_REMOVE;
                });
                read();
                return;
            }
            if (!dragging) {
                press = null;
                // Shell empties the input region on disarm, often before a release
                // arrives: drop any half-seen sequence and click count with the item.
                click.reset();
                source.reset();
                seq = command.seq;
                item?.imageRequest?.cancel();
                if (command.uri === null) {
                    item = null;
                    syncInput();
                    report('surface-state', surfaceState('disarm'));
                } else {
                    const uris = desktop ? command.uris : [command.uri];
                    if (!Array.isArray(uris) || !uris.length || uris.some(uri => typeof uri !== 'string'))
                        throw new Error('Invalid drag file list');
                    const files = uris.map(uri => Gio.File.new_for_uri(uri));
                    const file = files[0];
                    const info = fileInfo(file);
                    const mime = Gio.content_type_get_mime_type(info.get_content_type() ?? '') ?? '';
                    if (desktop)
                        copy = !!command.copy;
                    if (capture || desktop)
                        Gtk.Settings.get_default().gtk_dnd_drag_threshold = Math.max(1, Math.round(command.threshold));
                    item = {uri: command.uri, file, info, mime, thumbnail: null,
                        offerPng: !desktop && mime.startsWith('image/') && info.get_size() <= MAX_PNG_BYTES,
                        canDrag: desktop ? gesture => gesture?.button === 1 && !gesture.handled &&
                            files.every(sourceFile => sourceFile.query_exists(null)) : null,
                        icon: desktop && command.icon ? Gio.Icon.new_for_string(command.icon) : info.get_icon(),
                        iconSize: Math.max(1, Math.round(command.iconSize ?? 48)), width: command.width, threshold: command.threshold,
                        content: Gdk.ContentProvider.new_for_value(Gdk.FileList.new_from_array(files))};
                    if (capture)
                        item.bounds = command.bounds;
                    window.set_default_size(Math.max(1, Math.round(command.width)),
                        Math.max(1, Math.round(command.height)));
                    // Arming has no map signal: restore the full input region.
                    syncInput();
                    report('surface-state', surfaceState('arm'));
                    if (!desktop && mime.startsWith('image/'))
                        preloadImage(item);
                }
            }
            read();
        } catch (error) {
            if (!cancellable.is_cancelled()) {
                printerr(`tote-drag surface: ${error.message}`);
                quit(1);
            }
        }
    });
    // Shell owns this client's lifetime through stdin. Never let a GTK close
    // request run its default hide/destroy handler, even during overview.
    window.connect('close-request', () => true);
    const quit = (status = 0) => {
        if (closing)
            return;
        closing = true;
        if (remapId)
            GLib.source_remove(remapId);
        remapId = 0;
        disconnectFrameClock();
        // GtkWindow teardown races an overview-hidden actor's stopped clock.
        // Flush the unbuffered JSON stream and let client disconnect clean up
        // the Wayland surface; do not run GtkWindow.destroy()/Application.quit().
        try {
            output.flush(null);
        } finally {
            System.exit(status);
        }
    };
    // Shell controls painting/picking of the actor, including while Stash is
    // closed. Ready is sent from the first nonempty snapshot, not before render.
    window.set_visible(true);
    read();
}

app.connect('activate', () => {
    installCss();
    const [mode] = System.programArgs;
    if (['--surface', '--capture-surface', '--desktop-surface'].includes(mode))
        surfaceMode(mode === '--capture-surface', mode === '--desktop-surface');
    else
        windowMode(mode);
});

app.run([]);
