import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

export function visionCommand(path, settings, helloOnly = false) {
    const command = [settings.get_string('magic-pointer-vision-python') || 'python3',
        `${path}/magic-pointer-vision.py`, '--device', settings.get_string('magic-pointer-vision-device')];
    if (helloOnly)
        command.push('--hello-only');
    return command;
}

export function visionStatusFile() {
    return Gio.File.new_for_path(`${GLib.get_user_runtime_dir()}/andromeda/vision-status.json`);
}

function io(object, method, finish, ...args) {
    return new Promise((resolve, reject) => object[method](...args, (source, result) => {
        try {
            resolve(source[finish](result));
        } catch (error) {
            reject(error);
        }
    }));
}

export async function prepareVisionDirectory(cancellable) {
    const directory = visionStatusFile().get_parent();
    try {
        await io(directory, 'make_directory_async', 'make_directory_finish', GLib.PRIORITY_LOW, cancellable);
    } catch (error) {
        if (!error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.EXISTS))
            throw error;
    }
    const permissions = new Gio.FileInfo();
    permissions.set_attribute_uint32('unix::mode', 0o700);
    await io(directory, 'set_attributes_async', 'set_attributes_finish', permissions,
        Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_LOW, cancellable);
    return directory;
}

let statusWrite = Promise.resolve();

export function saveVisionStatus(settings, hello, cancellable) {
    // Snapshot before queueing: a slow older hello must never overwrite the next
    // device's status or acquire its settings. All filesystem work runs in GIO.
    const contents = new GLib.Bytes(new TextEncoder().encode(JSON.stringify({hello,
        python: settings.get_string('magic-pointer-vision-python'),
        requested: settings.get_string('magic-pointer-vision-device')})));
    statusWrite = statusWrite.then(async () => {
        if (cancellable?.is_cancelled())
            return;
        const directory = await prepareVisionDirectory(cancellable);
        await io(directory.get_child('vision-status.json'), 'replace_contents_bytes_async', 'replace_contents_finish',
            contents, null, false, Gio.FileCreateFlags.PRIVATE, cancellable);
    }).catch(() => {
        // Device reporting must never prevent local selection.
    });
    return statusWrite;
}

export function visionSubtitle(hello, requested) {
    if (requested === 'off')
        return 'On-device vision is off';
    if (!hello.ready) {
        if (hello.reason?.includes('OpenVINO not installed'))
            return 'OpenVINO not installed';
        return hello.reason || 'On-device vision unavailable';
    }
    const device = hello.device?.startsWith('NPU') ? 'Intel NPU'
        : hello.device?.startsWith('GPU') ? 'GPU' : 'CPU';
    return hello.fallback && hello.reason ? `${hello.reason}. Using ${device}`
        : `${hello.detected ? 'Detected' : 'Using'} ${device}`;
}

function isVisionHello(hello) {
    return typeof hello?.ready === 'boolean' &&
        (hello.reason === undefined || typeof hello.reason === 'string') &&
        (hello.device === undefined || typeof hello.device === 'string') &&
        (hello.fallback === undefined || typeof hello.fallback === 'boolean') &&
        (hello.detected === undefined || typeof hello.detected === 'boolean');
}

export function visionRowSubtitle(saved, fresh, requested, python) {
    if (requested === 'off')
        return visionSubtitle({}, 'off');
    if (!isVisionHello(saved?.hello))
        saved = null;
    if (!isVisionHello(fresh))
        fresh = null;
    if (fresh && !fresh.ready)
        return visionSubtitle(fresh, requested);
    if (saved?.requested === requested && (saved.python ?? '') === python) {
        if (fresh && !saved.hello.ready && saved.hello.reason?.startsWith('OpenVINO not installed'))
            return visionSubtitle(fresh, requested);
        return visionSubtitle(saved.hello, requested);
    }
    if (fresh)
        return visionSubtitle(fresh, requested);
    return saved ? 'Applies the next time Glint opens' : 'For debugging. Auto tries NPU, then GPU, then CPU';
}
