import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

export function hasChromiumProfile(cmdline, profile) {
    const argument = `--user-data-dir=${profile}`;
    const args = cmdline.split('\0').filter(Boolean);
    // Chromium can rewrite argv as one space-joined title, padded with NULs.
    return args.includes(argument) ||
        (args.length === 1 && ` ${args[0]} `.includes(` ${argument} `));
}

function findFlatpakPid(profile, entries, sandboxPid) {
    for (const {pid, cmdline, status} of entries) {
        const lastPid = status.match(/^NSpid:[ \t]+(?:\d+[ \t]+)+(\d+)[ \t]*$/m);
        if (!lastPid || (sandboxPid !== null && Number(lastPid[1]) !== sandboxPid))
            continue;
        if (!hasChromiumProfile(cmdline, profile))
            continue;
        const args = cmdline.split('\0').filter(Boolean);
        const command = args.length === 1 ? args[0].split(/[ \t]/, 1)[0] : args[0];
        // Bubblewrap carries the browser's argv too, including the profile.
        if (command.split('/').at(-1) === 'bwrap' || args.some(arg => arg.startsWith('--type=')) ||
            (args.length === 1 && /[ \t]--type=/.test(args[0])))
            continue;
        return pid;
    }
    return null;
}

export function hostPidFor(sandboxPid, profile, entries) {
    return Number.isInteger(sandboxPid) && sandboxPid > 0 ? findFlatpakPid(profile, entries, sandboxPid) : null;
}

export function* chromiumProcessEntries(profile) {
    const directory = GLib.Dir.open('/proc', 0);
    const decoder = new TextDecoder();
    try {
        let name;
        while ((name = directory.read_name()) !== null) {
            if (!/^[1-9]\d*$/.test(name))
                continue;
            try {
                const [, command] = GLib.file_get_contents(`/proc/${name}/cmdline`);
                const cmdline = decoder.decode(command);
                if (!hasChromiumProfile(cmdline, profile))
                    continue;
                const [, status] = GLib.file_get_contents(`/proc/${name}/status`);
                yield {pid: Number(name), cmdline, status: decoder.decode(status)};
            } catch {
                // A process can exit between reads or be inaccessible.
            }
        }
    } finally {
        directory.close();
    }
}

function orphanIdentity(pid, profile) {
    try {
        const [, cmdline] = GLib.file_get_contents(`/proc/${pid}/cmdline`);
        if (!hasChromiumProfile(new TextDecoder().decode(cmdline), profile))
            return null;
        const [, stat] = GLib.file_get_contents(`/proc/${pid}/stat`);
        const fields = new TextDecoder().decode(stat).split(') ').pop().split(' ');
        return fields[0] === 'Z' ? null : fields[19];
    } catch {
        return null;
    }
}

function lockedChromiumPid(profile) {
    try {
        const lock = GLib.file_read_link(`${profile}/SingletonLock`);
        const match = lock.match(/^(.+)-([1-9][0-9]*)$/);
        if (!match || match[1] !== GLib.get_host_name())
            return null;
        const pid = Number(match[2]);
        return Number.isSafeInteger(pid) && pid > 1 && pid <= 0x7fffffff ? pid : null;
    } catch {
        return null;
    }
}

export function clearChromiumOrphan(profile, onSignal = () => {}, {flatpak, entries = chromiumProcessEntries(profile)} = {}) {
    const pid = flatpak ? findFlatpakPid(profile, entries, null) : lockedChromiumPid(profile);
    if (pid === null)
        return false;
    const identity = orphanIdentity(pid, profile);
    if (!identity)
        return false;
    const signal = name => {
        // Re-read before EACH signal, including escalation: never trust a stale
        // lock, a recycled pid, or a process that no longer has our exact profile.
        if (orphanIdentity(pid, profile) !== identity)
            return false;
        try {
            const process = Gio.Subprocess.new(['kill', `-${name}`, '--', String(pid)],
                Gio.SubprocessFlags.STDERR_SILENCE);
            if (!process.wait_check(null))
                return false;
            onSignal(pid, name);
            return true;
        } catch {
            return false;
        }
    };
    if (!signal('TERM'))
        return false;
    const loop = new GLib.MainLoop(null, false);
    const deadline = GLib.get_monotonic_time() + 2 * 1000000;
    let killedAt = 0;
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, 50, () => {
        const now = GLib.get_monotonic_time();
        if (orphanIdentity(pid, profile) !== identity) {
            loop.quit();
            return GLib.SOURCE_REMOVE;
        }
        // Escalate before giving up: a starved poll can first run well past the
        // deadline, and must still send KILL rather than leave the orphan alive.
        if (!killedAt && now >= deadline) {
            if (!signal('KILL')) {
                loop.quit();
                return GLib.SOURCE_REMOVE;
            }
            killedAt = now;
        } else if (killedAt && now >= killedAt + 1000000) {
            loop.quit();
            return GLib.SOURCE_REMOVE;
        }
        return GLib.SOURCE_CONTINUE;
    });
    loop.run();
    return true;
}
