const sessionCritical = /^\(gnome-shell:\d+\): GNOME Shell-CRITICAL \*\*: \d{2}:\d{2}:\d{2}\.\d+: (.*)$/;
const expectedSessionMessages = [
    // The headless IBus engine switch can be canceled when a grab takes input.
    /^Gio\.DBusError: GDBus\.Error:org\.freedesktop\.DBus\.Error\.Failed: Set global engine failed: Operation was cancel(?:l)?ed$/,
    // The session's stock GNOME Software search provider can return stale results.
    /^Error: Wrong number of result metas returned by search provider org\.gnome\.Software\.desktop: expected \d+ but got \d+$/,
];
const nextLogEntry = /^(?:\([\w.-]+:\d+\): |\*\* |[\w.-]+(?: [\w.-]+)*-(?:Message|INFO|DEBUG): \d{2}:\d{2}:\d{2}\.\d{3}: )/;
const stockFrame = /^\s*[^@]*@resource:\/\/\/org\/gnome\/(?:shell|gjs)\/[^\s]+:\d+:\d+\s*$/;
const stockShutdownPop = /^\(gnome-shell:\d+\): Gjs-CRITICAL \*\*: \d{2}:\d{2}:\d{2}\.\d+: JS ERROR: Error: incorrect pop$/;
const stockPasswordMode = /^(?:\(gnome-shell:\d+\): )?Gjs-WARNING \*\*: .*AccountsService\.User::password-mode does not match return type\b/;
const probeWarning = /^(?:\(gnome-shell:\d+\): )?GNOME Shell-WARNING \*\*: \d{2}:\d{2}:\d{2}\.\d+: probe:/;
const interleavedDiagnostic = /^(?:MajorGC: (?:PID\s+Runtime\s+Timestamp|\d+\s+0x[\da-f]+\s)|\*\* Message: \d{2}:\d{2}:\d{2}\.\d+: \[WINSYS\] |[ \t]+GL_(?:VENDOR|RENDERER|VERSION|EXTENSIONS): )/;

export function shellLogLines(contents, {ignoreStockShutdown = false} = {}) {
    const lines = contents.split('\n');
    const result = [];
    for (let i = 0; i < lines.length; i++) {
        const message = lines[i].match(sessionCritical)?.[1];
        const sessionNoise = message && expectedSessionMessages.some(pattern => pattern.test(message));
        // The runner has always allowed a stock late pop during Shell shutdown.
        if (sessionNoise || ignoreStockShutdown && stockShutdownPop.test(lines[i])) {
            let end = i + 1;
            while (end < lines.length && (!nextLogEntry.test(lines[end]) || interleavedDiagnostic.test(lines[end])))
                end++;
            // Profiling and renderer output share stderr with GJS. Keep those
            // lines and inspect any frames after them before dropping the error.
            const continuation = lines.slice(i + 1, end);
            if (continuation.every(line => !line.trim() ||
                ['Stack trace:', '(No stack trace)'].includes(line.trim()) ||
                stockFrame.test(line) || interleavedDiagnostic.test(line))) {
                for (const line of continuation) {
                    if (interleavedDiagnostic.test(line))
                        result.push(line);
                }
                i = end - 1;
                continue;
            }
        }
        result.push(lines[i]);
    }
    return result;
}

export function shellErrorLines(contents, pattern, options) {
    return shellLogLines(contents, options).filter(line =>
        pattern.test(line) && !probeWarning.test(line) && !stockPasswordMode.test(line));
}
