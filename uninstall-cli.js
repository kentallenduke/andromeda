import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';
import GLibUnix from 'gi://GLibUnix';
import System from 'system';

import {io} from './lib/appColors.js';
import {requestRestart, restoredExtensionsNote, run as uninstall, uninstallFinishBody} from './lib/uninstall.js';

const CLEAR_LINE = '\r\x1b[K';

function terminalWidth() {
    let columns;
    try {
        const launcher = new Gio.SubprocessLauncher({
            flags: Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE,
        });
        launcher.set_stdin_file_path('/dev/tty');
        const process = launcher.spawnv(['stty', 'size']);
        const [, size] = process.communicate_utf8(null, null);
        if (process.get_successful())
            columns = size.trim().split(/\s+/)[1];
    } catch {
        // The controlling terminal or stty may be unavailable.
    }
    for (const width of [columns, GLib.getenv('COLUMNS')]) {
        if (/^[1-9]\d*$/.test(width))
            return Number(width);
    }
    return 80;
}

export function createThrobber(write, width = terminalWidth()) {
    const locale = GLib.getenv('LC_ALL') || GLib.getenv('LC_CTYPE') || GLib.getenv('LANG') || '';
    const frames = /utf-?8/i.test(locale) ? '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏' : '|/-\\';
    let label;
    let started;
    let frame = 0;
    let timer = 0;

    const draw = () => {
        const elapsed = Math.floor((GLib.get_monotonic_time() - started) / GLib.USEC_PER_SEC);
        const time = `${Math.floor(elapsed / 60)}:${String(elapsed % 60).padStart(2, '0')}`;
        const labelWidth = width - time.length - 4;
        if (labelWidth >= 0)
            write(`${CLEAR_LINE}${frames[frame]} ${[...label].slice(0, labelWidth).join('')} ${time}`);
        else
            write(CLEAR_LINE);
        frame = (frame + 1) % frames.length;
    };
    const resume = () => {
        if (label === undefined)
            return;
        write('\x1b[?25l');
        timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 100, () => {
            draw();
            return GLib.SOURCE_CONTINUE;
        });
        draw();
    };
    const pause = () => {
        if (!timer)
            return;
        GLib.source_remove(timer);
        timer = 0;
        write(`${CLEAR_LINE}\x1b[?25h`);
    };
    return {
        update(nextLabel) {
            if (nextLabel === label)
                return;
            if (label !== undefined)
                write(`${CLEAR_LINE}${label}\n`);
            label = nextLabel;
            started = GLib.get_monotonic_time();
            frame = 0;
            if (timer)
                draw();
            else
                resume();
        },
        pause,
        resume,
        finish() {
            pause();
            if (label !== undefined)
                write(`${label}\n`);
        },
    };
}

export async function main({settings, path, readLine, write, writePrompt = write, throbber = null, run = uninstall,
    promptRestart, restart = requestRestart}) {
    let previousLabel;
    const onProgress = (_fraction, label) => {
        if (throbber) {
            throbber.update(label);
            return;
        }
        if (label === previousLabel)
            return;
        previousLabel = label;
        write(`${label}\n`);
    };
    const chooseAccounts = async names => {
        throbber?.pause();
        try {
            writePrompt(`${names.join(', ')} still use Andromeda on this computer.\n`);
            while (true) {
                writePrompt('Keep it installed for them (k), remove it for everyone (r), or cancel (c)? [K/r/c] ');
                const answer = await readLine();
                switch (answer?.trim().toLowerCase()) {
                case '':
                case 'k':
                    return 'account';
                case 'r':
                    return 'machine';
                case 'c':
                case undefined:
                    return 'cancel';
                }
            }
        } finally {
            throbber?.resume();
        }
    };

    let result;
    try {
        result = await run({settings, path, onProgress, chooseAccounts});
    } catch (error) {
        result = {failures: [error.message]};
    } finally {
        throbber?.finish();
    }
    if (result.canceled) {
        write('Uninstall canceled.\n');
        return 1;
    }
    if (result.failures.length) {
        write(`Uninstall could not finish. These steps failed:\n${result.failures.join('\n')}\nYou can run the uninstall again.${restoredExtensionsNote(result.restoredExtensions)}\n`);
        return 1;
    }
    const heading = result.eraseError ? 'Uninstall could not finish'
        : result.removeCommand === 'rpm-ostree' ? 'Finish uninstalling Andromeda' : 'Andromeda is uninstalled';
    write(`${heading}\n\n${uninstallFinishBody(result)}\n`);
    if (result.restart && promptRestart) {
        const question = 'Restart now? Unsaved work in open apps will be lost. [y/N] ';
        const answer = (await promptRestart(question, writePrompt))?.toLowerCase();
        if ((answer === 'y' || answer === 'yes') && await restart() === false)
            write("Restart canceled or unavailable; restart from the system menu when you're ready.\n");
    }
    return result.eraseError ? 1 : 0;
}

function stdinStty(...args) {
    const process = Gio.Subprocess.new(['stty', ...args], Gio.SubprocessFlags.STDIN_INHERIT |
        Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
    const [, output] = process.communicate_utf8(null, null);
    return process.get_successful() ? output.trim() : null;
}

async function promptTerminal(input, readLine, write, question) {
    try {
        const mode = stdinStty('-g');
        if (!mode || stdinStty('-icanon', 'min', '0', 'time', '0') === null)
            return null;
        let restored;
        try {
            // Discard read-ahead from the account prompt and partial lines still in the terminal.
            input.skip(input.get_available(), null);
            const stream = input.get_base_stream();
            while (stream.is_readable() && stream.read_bytes(4096, null).get_size())
                continue;
        } finally {
            restored = stdinStty(mode) !== null;
        }
        if (restored) {
            write(question);
            return await readLine();
        }
    } catch {
        // The terminal may have closed before the prompt was answered.
    }
    return null;
}

function hasShell() {
    if (!GLib.getenv('DBUS_SESSION_BUS_ADDRESS'))
        return false;
    try {
        const reply = Gio.DBus.session.call_sync('org.freedesktop.DBus', '/org/freedesktop/DBus',
            'org.freedesktop.DBus', 'NameHasOwner', new GLib.Variant('(s)', ['org.gnome.Shell']),
            new GLib.VariantType('(b)'), Gio.DBusCallFlags.NONE, 5000, null);
        return reply.deep_unpack()[0];
    } catch {
        return false;
    }
}

async function runFromTerminal(extension, animate) {
    if (new Gio.Credentials().get_unix_user() === 0) {
        printerr('Run the installer as your regular desktop user.');
        return 1;
    }
    if (!hasShell()) {
        printerr('Run the uninstall from a terminal in your GNOME session.');
        return 1;
    }

    const path = extension.get_path();
    const [, contents] = extension.get_child('metadata.json').load_contents(null);
    const metadata = JSON.parse(new TextDecoder().decode(contents));
    const schemas = Gio.SettingsSchemaSource.get_default();
    const source = GLib.file_test(`${path}/schemas/gschemas.compiled`, GLib.FileTest.EXISTS)
        ? Gio.SettingsSchemaSource.new_from_directory(`${path}/schemas`, schemas, false)
        : schemas;
    const schemaId = metadata['settings-schema'];
    const schema = source?.lookup(schemaId, true);
    if (!schema)
        throw new Error(`Could not find the Andromeda settings schema (${schemaId}).`);
    const settings = new Gio.Settings({settings_schema: schema});

    const input = new Gio.DataInputStream({base_stream: new GioUnix.InputStream({fd: 0, close_fd: false})});
    const output = new GioUnix.OutputStream({fd: 1, close_fd: false});
    const encoder = new TextEncoder();
    const write = text => output.write_all(encoder.encode(text), null);
    const writePrompt = text => {
        let terminal;
        try {
            terminal = Gio.File.new_for_path('/dev/tty').append_to(Gio.FileCreateFlags.NONE, null);
        } catch {
            write(text);
            return;
        }
        try {
            terminal.write_all(encoder.encode(text), null);
        } finally {
            terminal.close(null);
        }
    };
    const throbber = animate ? createThrobber(write) : null;
    const readLine = async () => (await io(input, 'read_line_async', 'read_line_finish_utf8',
        GLib.PRIORITY_DEFAULT, null))[0];
    const promptRestart = (question, writeQuestion) => promptTerminal(input, readLine, writeQuestion, question);
    // g_unix_signal_add is exposed through GLibUnix in GJS.
    const signals = throbber ? [2, 15].map(signal => GLibUnix.signal_add(GLib.PRIORITY_DEFAULT, signal, () => {
        try {
            throbber.pause();
        } finally {
            System.exit(128 + signal);
        }
    })) : [];
    try {
        return await main({settings, path, readLine, write, writePrompt, throbber, promptRestart});
    } finally {
        for (const signal of signals)
            GLib.source_remove(signal);
    }
}

const script = Gio.File.new_for_uri(import.meta.url);
if (System.programPath && Gio.File.new_for_path(System.programPath).equal(script)) {
    const loop = new GLib.MainLoop(null, false);
    let status = 1;
    runFromTerminal(script.get_parent(), ARGV.includes('--throbber')).then(code => {
        status = code;
    }, error => {
        printerr(error.message);
    }).finally(() => loop.quit());
    loop.run();
    System.exit(status);
}
