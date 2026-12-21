import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {adminArgv} from './adminHelper.js';
import {io} from './appColors.js';
import {CHROMIUM_FLATPAK_ID, findFlatpakChromium, isAtomic, packageManager, readOsRelease} from './compatibility.js';
import {recordInstalledFlatpaks, recordInstalledPackages} from './setupPackages.js';

export const CHROMIUM_NETWORK_ERROR = /could(?: not|n't) (?:resolve|connect)|failed to resolve|name resolution|name or service not known|error resolving|network is unreachable|no route to host|connection (?:timed out|refused|reset)|timeout was reached/i;

const CANCELLED = {ok: false, cancelled: true, detail: ''};

export function chromiumInstallMethod({distro = readOsRelease(), atomic = isAtomic(), manager = packageManager(),
    flatpak = Boolean(GLib.find_program_in_path('flatpak'))} = {}) {
    const ubuntu = distro.ID === 'ubuntu' || (distro.ID_LIKE ?? '').split(/\s+/).includes('ubuntu');
    if (!atomic && manager && !ubuntu)
        return 'packages';
    return flatpak ? 'flatpak' : null;
}

async function installPackages(extensionPath) {
    const process = Gio.Subprocess.new(adminArgv(extensionPath, 'packages-install', 'chromium'),
        Gio.SubprocessFlags.STDOUT_PIPE);
    // Keep draining the helper's output after the card closes so it can finish and report installed packages.
    const [, stdout] = await io(process, 'communicate_async', 'communicate_finish', null, null);
    const output = new TextDecoder().decode(stdout.get_data());
    if (!output && process.get_if_exited() && [126, 127].includes(process.get_exit_status()))
        return CANCELLED;

    const lines = output.split('\n');
    const prefix = 'INSTALLED packages ';
    for (const line of lines) {
        if (!line.startsWith(prefix))
            continue;
        try {
            await recordInstalledPackages(line.slice(prefix.length).split(','));
        } catch (error) {
            console.error(`Could not record packages installed by Andromeda: ${error.message}`);
        }
    }
    const warning = output.match(/^WARN packages [^:\n]+: (.*)$/m);
    return {ok: process.get_successful() && lines.includes('OK packages'), cancelled: false, detail: warning?.[1] ?? ''};
}

async function flatpakCommand(argv, cancellable) {
    cancellable.set_error_if_cancelled();
    const process = Gio.Subprocess.new(argv, Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_PIPE);
    const cancelId = cancellable.connect(() => process.force_exit());
    try {
        // No cancellable here: a cancel stops Flatpak through force_exit(), and an install that already finished
        // still reports success so it gets recorded.
        const [, , stderr] = await io(process, 'communicate_utf8_async', 'communicate_utf8_finish', null, null);
        if (!process.get_successful())
            throw new Error(CHROMIUM_NETWORK_ERROR.test(stderr) ? 'No internet connection' : stderr.trim().split('\n').at(-1).trim());
    } finally {
        cancellable.disconnect(cancelId);
    }
}

async function installFlatpak(cancellable) {
    if (findFlatpakChromium({appId: CHROMIUM_FLATPAK_ID}))
        return;
    await flatpakCommand(['flatpak', 'remote-add', '--user', '--if-not-exists', 'flathub',
        'https://dl.flathub.org/repo/flathub.flatpakrepo'], cancellable);
    if (findFlatpakChromium({appId: CHROMIUM_FLATPAK_ID}))
        return;
    await flatpakCommand(['flatpak', 'install', '--user', '-y', '--noninteractive', 'flathub', CHROMIUM_FLATPAK_ID],
        cancellable);
    try {
        await recordInstalledFlatpaks([CHROMIUM_FLATPAK_ID]);
    } catch (error) {
        console.error(`Could not record Flatpaks installed by Andromeda: ${error.message}`);
    }
}

export async function installChromium(method, extensionPath, cancellable) {
    let cancelId = 0;
    try {
        cancellable.set_error_if_cancelled();
        if (method === 'packages') {
            const cancelled = new Promise(resolve => {
                cancelId = cancellable.connect(() => resolve(CANCELLED));
            });
            return await Promise.race([installPackages(extensionPath), cancelled]);
        }
        await installFlatpak(cancellable);
        return cancellable.is_cancelled() ? CANCELLED : {ok: true, cancelled: false, detail: ''};
    } catch (error) {
        return cancellable.is_cancelled() ? CANCELLED : {ok: false, cancelled: false, detail: error.message};
    } finally {
        if (cancelId)
            cancellable.disconnect(cancelId);
    }
}
