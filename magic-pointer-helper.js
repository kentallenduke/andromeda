#!/usr/bin/gjs -m
// Keep synchronous accessibility calls outside the compositor, one JSON reply per line.
import Atspi from 'gi://Atspi?version=2.0';
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';

const MAX_DEPTH = 25;
const MAX_NODES = 3000;
const ROLES = new Set([
    Atspi.Role.IMAGE, Atspi.Role.PUSH_BUTTON, Atspi.Role.LINK, Atspi.Role.HEADING,
    Atspi.Role.PARAGRAPH, Atspi.Role.LABEL, Atspi.Role.TABLE_CELL, Atspi.Role.LIST_ITEM,
    Atspi.Role.ENTRY, Atspi.Role.TEXT, Atspi.Role.DOCUMENT_FRAME,
]);
const applications = new Map();

function applicationFor(pid) {
    const cached = applications.get(pid);
    try {
        if (cached && cached.get_process_id() === pid &&
            !cached.get_state_set().contains(Atspi.StateType.DEFUNCT))
            return cached;
    } catch (error) {
        // The application's bus name may have disappeared.
    }
    applications.clear();
    const desktop = Atspi.get_desktop(0);
    for (let i = 0; i < desktop.get_child_count(); i++) {
        try {
            const app = desktop.get_child_at_index(i);
            if (app)
                applications.set(app.get_process_id(), app);
        } catch (error) {
            // An unrelated app exiting must not prevent a reply.
        }
    }
    return applications.get(pid);
}

function windowFor(app, title) {
    const windows = [];
    let active = null;
    for (let i = 0; i < app.get_child_count(); i++) {
        try {
            const child = app.get_child_at_index(i);
            if (!child || ![Atspi.Role.FRAME, Atspi.Role.WINDOW, Atspi.Role.DIALOG].includes(child.get_role()))
                continue;
            if (title && child.get_name() === title)
                return child;
            windows.push(child);
            if (child.get_state_set().contains(Atspi.StateType.ACTIVE))
                active = child;
        } catch (error) {
            // Ignore defunct toplevels.
        }
    }
    return windows.length === 1 ? windows[0] : active;
}

function elementAt(window, x, y) {
    window.clear_cache();
    let root = window;
    let best = null;
    const seen = new Set([window]);
    // Hit testing reaches virtualized document children without enumerating the whole app.
    for (let depth = 0; depth < MAX_DEPTH; depth++) {
        try {
            const component = root.get_component_iface();
            const rect = component?.get_extents(Atspi.CoordType.WINDOW);
            if (rect && rect.width > 0 && rect.height > 0 &&
                x >= rect.x && y >= rect.y && x < rect.x + rect.width && y < rect.y + rect.height &&
                ROLES.has(root.get_role()))
                best = {x: rect.x, y: rect.y, width: rect.width, height: rect.height};
            const child = component?.get_accessible_at_point(x, y, Atspi.CoordType.WINDOW);
            if (!child || seen.has(child))
                break;
            seen.add(child);
            root = child;
        } catch (error) {
            break;
        }
    }
    const queue = [{accessible: root, depth: 0}];
    let visited = 1;
    let bestDepth = -1;
    for (let index = 0; index < queue.length; index++) {
        const {accessible, depth} = queue[index];
        try {
            const rect = accessible.get_component_iface()?.get_extents(Atspi.CoordType.WINDOW);
            if (rect && rect.width > 0 && rect.height > 0) {
                if (x < rect.x || y < rect.y || x >= rect.x + rect.width || y >= rect.y + rect.height)
                    continue;
                if (depth > bestDepth && ROLES.has(accessible.get_role())) {
                    bestDepth = depth;
                    best = {x: rect.x, y: rect.y, width: rect.width, height: rect.height};
                }
            }
            if (depth >= MAX_DEPTH)
                continue;
            const count = accessible.get_child_count();
            for (let i = 0; i < count && visited < MAX_NODES; i++, visited++) {
                try {
                    const child = accessible.get_child_at_index(i);
                    if (child)
                        queue.push({accessible: child, depth: depth + 1});
                } catch (error) {
                    // Count failed lookups too, so the walk remains bounded.
                }
            }
        } catch (error) {
            // An inaccessible subtree must not hide its siblings.
        }
    }
    return best;
}

const loop = new GLib.MainLoop(null, false);
const input = new Gio.DataInputStream({base_stream: new GioUnix.InputStream({fd: 0, close_fd: false})});
let initialized = false;
function read() {
    input.read_line_async(GLib.PRIORITY_DEFAULT, null, (stream, result) => {
        let line;
        try {
            [line] = stream.read_line_finish_utf8(result);
        } catch (error) {
            loop.quit();
            return;
        }
        if (line === null) {
            loop.quit();
            return;
        }
        const reply = {id: null, rect: null};
        try {
            const request = JSON.parse(line);
            reply.id = request?.id ?? null;
            if (Number.isInteger(request?.id) && Number.isInteger(request.pid) && request.pid > 0 &&
                Number.isFinite(request.x) && Number.isFinite(request.y)) {
                if (!initialized) {
                    Atspi.init();
                    initialized = true;
                }
                const app = applicationFor(request.pid);
                // An optional title disambiguates several windows from the same process.
                const window = app && windowFor(app, request.title);
                reply.rect = window ? elementAt(window, request.x, request.y) : null;
            }
        } catch (error) {
            // Malformed requests and unavailable accessibility both produce a null result.
        }
        try {
            print(JSON.stringify(reply));
            read();
        } catch (error) {
            loop.quit();
        }
    });
}
read();
loop.run();
input.close(null);
if (initialized)
    Atspi.exit();
