import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const POLL_SECONDS = 1;
const GPU_LIMIT = 1024 ** 3;

function parseDrmFdinfo(text) {
    const clientId = text.match(/^drm-client-id:\s*(\d+)\s*$/m)?.[1] ?? null;
    let bytes = 0;
    for (const match of text.matchAll(/^drm-total-(?:system|gtt):[ \t]*(\d+)(?:[ \t]+(KiB|MiB))?[ \t]*$/gm))
        bytes += Number(match[1]) * ({KiB: 1024, MiB: 1024 ** 2}[match[2]] ?? 1);
    return {clientId, bytes};
}

function readText(path) {
    return new TextDecoder().decode(GLib.file_get_contents(path)[1]);
}

function gpuBytes(pid) {
    const clients = new Set();
    let bytes = 0;
    const fds = Gio.File.new_for_path(`/proc/${pid}/fd`).enumerate_children(
        'standard::name', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
    try {
        let entry;
        while ((entry = fds.next_file(null))) {
            try {
                const fd = entry.get_name();
                if (!GLib.file_read_link(`/proc/${pid}/fd/${fd}`).startsWith('/dev/dri/'))
                    continue;
                const info = parseDrmFdinfo(readText(`/proc/${pid}/fdinfo/${fd}`));
                if (info.clientId === null || clients.has(info.clientId))
                    continue;
                clients.add(info.clientId);
                bytes += info.bytes;
            } catch {
                // Descriptors and processes can disappear during a scan.
            }
        }
    } finally {
        fds.close(null);
    }
    return bytes;
}

export class WebMemoryGuard {
    constructor() {
        this._source = 0;
        this._scope = null;
        this._killed = new Set();
        this._lastKill = 0;
    }

    start() {
        if (this._source)
            return;
        try {
            const path = readText('/proc/self/cgroup').match(/^0::(\/[^\n]*)$/m)?.[1];
            if (!path || !/^run-.+\.scope$/.test(path.split('/').at(-1)))
                return; // Never scan the Shell's service or any other shared cgroup.
            this._scope = `/sys/fs/cgroup${path}/cgroup.procs`;
            this._source = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, POLL_SECONDS, () => {
                this._poll();
                return GLib.SOURCE_CONTINUE;
            });
        } catch {
            // A helper outside a private scope has no GPU guard.
        }
    }

    stop() {
        if (this._source)
            GLib.source_remove(this._source);
        this._source = 0;
        this._scope = null;
        this._killed.clear();
        this._lastKill = 0;
    }

    hadRecentKill() {
        // WebKit exposes no process PID on a view. Keep the mark for one polling
        // interval so all views sharing the killed process see its termination.
        return this._lastKill > 0 &&
            GLib.get_monotonic_time() - this._lastKill < POLL_SECONDS * 1000000;
    }

    _poll() {
        let pids;
        try {
            pids = readText(this._scope).trim().split(/\s+/).filter(pid => /^\d+$/.test(pid));
        } catch {
            return;
        }
        for (const pid of pids) {
            if (this._killed.has(pid))
                continue;
            try {
                if (readText(`/proc/${pid}/comm`).trim() !== 'WebKitWebProces' || gpuBytes(pid) <= GPU_LIMIT)
                    continue;
                Gio.Subprocess.new(['kill', '-KILL', pid], Gio.SubprocessFlags.STDERR_SILENCE);
                this._killed.add(pid);
                this._lastKill = GLib.get_monotonic_time();
            } catch {
                // The web process may have exited since cgroup.procs was read.
            }
        }
    }
}
