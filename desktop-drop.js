// Drop target for the shell-drawn desktop (spec 31 Rev 45). Wayland hands a client drag only
// to a client surface. The shell scales this small transparent window's actor over the desktop
// and lets the pointer reach it only during a drag. Report positions in surface coordinates.
// Usage: gjs -m desktop-drop.js <desktop directory>
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Graphene from 'gi://Graphene';
import Gtk from 'gi://Gtk?version=4.0';
import System from 'system';

const CSS = `
window.andromeda-desktop-drop, window.andromeda-desktop-drop > * {
    background: transparent;
    box-shadow: none;
    border: none;
    min-width: 0;
    min-height: 0;
    border-radius: 0;
}
`;

// An empty, transparent widget can produce no render node, and GTK then attaches nothing to
// the Wayland surface. Draw a real texture with entirely transparent pixels.
const DropSurface = GObject.registerClass(
class DropSurface extends Gtk.Widget {
    constructor() {
        super({hexpand: true, vexpand: true, focusable: false});
        this._texture = Gdk.MemoryTexture.new(1, 1, Gdk.MemoryFormat.R8G8B8A8_PREMULTIPLIED,
            new GLib.Bytes(new Uint8Array(4)), 4);
    }

    vfunc_measure() {
        // Wayland's fractional scales are multiples of 1/120, so 120 px always fill whole buffer pixels.
        // Mutter rounds other sizes up, which stretches the scaled actor and shifts drops near the far edges.
        return [120, 120, -1, -1];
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

const [desktopPath] = System.programArgs;
const desktop = Gio.File.new_for_path(desktopPath ?? GLib.get_home_dir());

function filesystem(file) {
    try {
        return file.query_info('id::filesystem', Gio.FileQueryInfoFlags.NONE, null)
            .get_attribute_string('id::filesystem');
    } catch {
        return null;
    }
}

// Files' own rule: move within one file system, copy across. The compositor still applies the
// user's Ctrl (copy) and Shift (move) over this preference.
function preferredAction(files, sameFilesystem) {
    return files.length && files.every(file => file.is_native() && sameFilesystem(file))
        ? Gdk.DragAction.MOVE : Gdk.DragAction.COPY;
}

// Reports the drag over `target` and keeps its preferred action current. Preloading the file list
// can finish after `enter` with the pointer still: GTK then does not renegotiate, so offer the
// action again from the new value (the compositor still applies Ctrl and Shift on top).
function connectDropTarget(target, sameFilesystem, report) {
    let cachedValue = null, cachedFiles = [], cachedAction = Gdk.DragAction.COPY;
    const clear = () => {
        cachedValue = null;
        cachedFiles = [];
        cachedAction = Gdk.DragAction.COPY;
    };
    const preferred = (value = target.get_value()) => {
        if (value !== cachedValue) {
            cachedValue = value;
            cachedFiles = value?.get_files?.() ?? [];
            cachedAction = preferredAction(cachedFiles, sameFilesystem);
        }
        return cachedAction;
    };
    target.connect('notify::value', () => {
        clear();
        const drop = target.get_current_drop();
        if (drop && target.get_value())
            drop.status(target.actions, preferred());
    });
    target.connect('enter', (_target, x, y) => {
        report('enter', {x, y});
        return preferred();
    });
    target.connect('motion', (_target, x, y) => {
        report('motion', {x, y});
        return preferred();
    });
    target.connect('leave', () => {
        clear();
        report('leave');
    });
    target.connect('drop', (_target, value, x, y) => {
        let action = preferred(value) === Gdk.DragAction.MOVE ? 'move' : 'copy';
        const uris = cachedFiles.map(file => file.get_uri());
        // On Wayland the compositor has chosen one action by now.
        const actions = target.get_current_drop()?.get_actions() ?? 0;
        if ((actions & Gdk.DragAction.MOVE) && !(actions & Gdk.DragAction.COPY))
            action = 'move';
        else if ((actions & Gdk.DragAction.COPY) && !(actions & Gdk.DragAction.MOVE))
            action = 'copy';
        report('drop', {uris, x, y, action});
        clear();
        return uris.length > 0;
    });
}

const app = new Gtk.Application({
    application_id: 'org.gnome.Shell.Extensions.Andromeda.DesktopDrop',
    flags: Gio.ApplicationFlags.NON_UNIQUE,
});

app.connect('activate', () => {
    app.hold();
    const provider = new Gtk.CssProvider();
    provider.load_from_string(CSS);
    Gtk.StyleContext.add_provider_for_display(Gdk.Display.get_default(), provider,
        Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION);
    const window = new Gtk.ApplicationWindow({application: app, title: 'Andromeda desktop drop target',
        decorated: false, resizable: false,
        focusable: false, css_classes: ['andromeda-desktop-drop']});
    const area = new DropSurface();
    window.set_child(area);
    const input = new Gio.DataInputStream({base_stream: new GioUnix.InputStream({fd: 0, close_fd: false})});
    const output = new GioUnix.OutputStream({fd: 1, close_fd: false});
    const cancellable = new Gio.Cancellable();
    let ready = false;
    let closing = false;
    let frameClock = null;
    let flushEventsId = 0;
    const report = (event, fields = {}) => {
        try {
            output.write_all(new TextEncoder().encode(`${JSON.stringify({event, ...fields})}\n`), null);
        } catch {
            quit();
        }
    };
    const disconnectFrameClock = () => {
        if (flushEventsId)
            frameClock.disconnect(flushEventsId);
        flushEventsId = 0;
        frameClock = null;
    };
    const quit = () => {
        if (closing)
            return;
        closing = true;
        cancellable.cancel();
        disconnectFrameClock();
        // Let the client disconnect clean up the Wayland surface; GtkWindow teardown races
        // a surface the shell never paints.
        System.exit(0);
    };
    window.connect('realize', () => {
        disconnectFrameClock();
        frameClock = window.get_surface().get_frame_clock();
        // GTK 4.24 allocates frame timings for a FLUSH_EVENTS-only cycle but completes them only
        // in after-paint; finish that bookkeeping while the shell doesn't paint this surface.
        flushEventsId = frameClock.connect('flush-events', clock =>
            clock.request_phase(Gdk.FrameClockPhase.AFTER_PAINT));
    });
    window.connect('unrealize', disconnectFrameClock);
    // The shell owns this client's lifetime through stdin.
    window.connect('close-request', () => true);
    let snapshotSize = '';
    area.onSnapshot = (width, height) => {
        const size = `${width}x${height}`;
        if (size === snapshotSize)
            return;
        snapshotSize = size;
        report(ready ? 'size' : 'ready', {width, height});
        ready = true;
    };

    let desktopFilesystem;
    const sameFilesystem = file => {
        desktopFilesystem ??= filesystem(desktop);
        const id = filesystem(file);
        return !!id && id === desktopFilesystem;
    };
    const target = new Gtk.DropTarget({actions: Gdk.DragAction.COPY | Gdk.DragAction.MOVE, preload: true});
    target.set_gtypes([Gdk.FileList.$gtype]);
    connectDropTarget(target, sameFilesystem, report);
    area.add_controller(target);

    const read = () => input.read_line_async(GLib.PRIORITY_DEFAULT, cancellable, (stream, result) => {
        try {
            const [line] = stream.read_line_finish_utf8(result);
            if (line === null) {
                quit();
                return;
            }
            read();
        } catch (error) {
            if (!cancellable.is_cancelled()) {
                printerr(`desktop-drop: ${error.message}`);
                quit();
            }
        }
    });
    // Map once, without asking for activation, and stay mapped until the process exits.
    window.set_visible(true);
    read();
});

app.run([]);
