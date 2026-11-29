import GLib from 'gi://GLib';

export function scopedCommand(command, {memoryHigh, memoryMax, swapMax, unit}) {
    const runtime = GLib.getenv('XDG_RUNTIME_DIR');
    if (!GLib.find_program_in_path('systemd-run') || !runtime ||
        !GLib.file_test(`${runtime}/systemd/private`, GLib.FileTest.EXISTS))
        return command;

    // systemd-run otherwise expands $ in the helper's command line.
    const scope = ['systemd-run', '--user', '--scope', '--collect', '--quiet',
        '--expand-environment=no', '-p', 'OOMPolicy=continue'];
    if (unit)
        scope.push(`--unit=${unit}`);
    for (const [property, value] of [['MemoryHigh', memoryHigh], ['MemoryMax', memoryMax], ['MemorySwapMax', swapMax]]) {
        if (value !== undefined)
            scope.push('-p', `${property}=${value}`);
    }
    return [...scope, ...command];
}
