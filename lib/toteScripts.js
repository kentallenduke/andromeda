import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

Gio._promisify(Gio.File.prototype, 'enumerate_children_async');
Gio._promisify(Gio.File.prototype, 'query_info_async');
Gio._promisify(Gio.FileEnumerator.prototype, 'next_files_async');
Gio._promisify(Gio.FileEnumerator.prototype, 'close_async');

const LEGACY_SCRIPTS = [
    ['Pin to Stash', 'nautilus-pin-to-tote.sh', true],
    ['Pin to Tote', 'nautilus-pin-to-tote.sh', true],
    ['Unpin from Stash', 'nautilus-unpin-from-tote.sh', true],
    ['Unpin from Tote', 'nautilus-unpin-from-tote.sh', true],
    ['Add to home screen', 'nautilus-add-to-desktop.sh'],
    ['Add to Desktop', 'nautilus-add-to-desktop.sh'],
    ['Share with Quick Share', 'nautilus-quick-share.sh'],
];
// SHA-256 of the shipped scripts before they carried the ownership marker.
const LEGACY_CHECKSUMS = {
    'nautilus-pin-to-tote.sh': [
        'b803c5762b52396f15913a10fd883a9cc109e84b67ed1f4dd8a2a138a2e0c643', // 093cd9fe
        '99ab826c3c29366c68a02b2d5685d98aeec0336517a552072aace03fee38c8b7', // 1bdac70f
        '20e7da225145b432faa3579391adc78c6f341ed0793b2b1ce68f2ce6792479cb', // 7b1c8695
        '65be79087a257a292fce766e9d2faa266f8a72a5d8db74090a38fbb1f5e6891e', // standalone Tote
    ],
    'nautilus-unpin-from-tote.sh': [
        '4e43da3dcadcf207e7151b9af62af438215c6ee90bed7462e29b0bf8152babe3', // 113d265c
        '2593cc4ffbb62f76b6b82dc0c0199d2cf626a80e26abd415a3d0fc903db72f8e', // standalone Tote
    ],
    'tote.py': [
        '868ad063965311b0076491714a62eefc055a9932eab8d4c2085e40d390f16d69', // standalone Tote
    ],
    'nautilus-add-to-desktop.sh': [
        '0d877602f7ed783ff40582d2767a6b5cc63438b160f8a949d8c5cfe888a6625f', // 4bfe46c3
    ],
};
export const LEGACY_SCRIPT_NAMES = LEGACY_SCRIPTS.map(([name]) => name);
// The standalone Tote extension from before Andromeda pinned files to ~/.local/share/tote/pins.json,
// which Stash never reads; its Files menu provider is replaced by Stash's.
const STANDALONE_TOTE_PROVIDER = 'tote.py';
const STASH_EXTENSION_NAME = 'andromeda-stash.py';
const QUICK_SHARE_EXTENSION_NAME = 'andromeda-quick-share.py';
const HOME_EXTENSION_NAME = 'andromeda-home-screen.py';
const FILES_COMPUTER_EXTENSION_NAME = 'andromeda-files-computer.py';
export const EXTENSION_NAMES = [
    STASH_EXTENSION_NAME, QUICK_SHARE_EXTENSION_NAME, HOME_EXTENSION_NAME, FILES_COMPUTER_EXTENSION_NAME,
];
const NOFOLLOW = Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS;

function dataFile(relative) {
    return Gio.File.new_for_path(GLib.get_user_data_dir()).resolve_relative_path(relative);
}

function provider(name) {
    return dataFile(`nautilus-python/extensions/${name}`);
}

function stashOptInFile() {
    return dataFile('andromeda/stash-files-opt-in');
}

function targetContents(target) {
    const directory = target.get_parent();
    if ([directory, directory.get_parent()].some(parent => parent.get_path() !== GLib.get_user_data_dir() &&
        parent.query_file_type(NOFOLLOW, null) === Gio.FileType.SYMBOLIC_LINK))
        return {};
    const type = target.query_file_type(NOFOLLOW, null);
    if (type === Gio.FileType.UNKNOWN)
        return null;
    if (type !== Gio.FileType.REGULAR)
        return {};
    try {
        const [bytes, etag] = target.load_bytes(null);
        return {bytes, etag};
    } catch (error) {
        if (error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
            return null;
        throw error;
    }
}

function ours(bytes, marker) {
    if (!bytes)
        return false;
    const text = new TextDecoder().decode(bytes.get_data());
    return text.split('\n').includes(`# Andromeda managed: ${marker}`) ||
        Boolean(LEGACY_CHECKSUMS[marker]?.includes(GLib.compute_checksum_for_bytes(GLib.ChecksumType.SHA256, bytes)));
}

function ensureParent(target) {
    try {
        target.get_parent().make_directory_with_parents(null);
    } catch (error) {
        if (!error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.EXISTS))
            throw error;
    }
}

function remove(target) {
    try {
        target.delete(null);
    } catch (error) {
        if (!error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
            throw error;
    }
}

function ownedScripts() {
    return LEGACY_SCRIPTS.map(([name, marker, stash]) => ({target: dataFile(`nautilus/scripts/${name}`), marker, stash}))
        .filter(({target, marker}) => ours(targetContents(target)?.bytes, marker));
}

function standaloneToteProvider() {
    return ours(targetContents(provider(STANDALONE_TOTE_PROVIDER))?.bytes, STANDALONE_TOTE_PROVIDER);
}

function rememberStashOptIn() {
    const target = stashOptInFile();
    const current = targetContents(target);
    if (current?.bytes)
        return;
    if (current)
        throw new Error('Unable to save the Stash opt-in for Files');
    ensureParent(target);
    try {
        target.create(Gio.FileCreateFlags.PRIVATE, null).close(null);
    } catch (error) {
        if (!error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.EXISTS) || !targetContents(target)?.bytes)
            throw error;
    }
}

function forgetStashOptIn() {
    const target = stashOptInFile();
    if (targetContents(target)?.bytes)
        remove(target);
}

function removeLegacyScripts(rememberStash) {
    const scripts = ownedScripts();
    // Another feature may migrate the scripts before Stash starts or before Python is available.
    if (rememberStash && (standaloneToteProvider() || scripts.some(({stash}) => stash)))
        rememberStashOptIn();
    for (const {target, marker} of scripts) {
        if (ours(targetContents(target)?.bytes, marker))
            remove(target);
    }
    removeProvider(STANDALONE_TOTE_PROVIDER);
}

export function uninstallLegacyScripts() {
    removeLegacyScripts(false);
}

const libraryDirectories = [['/usr', /^lib/], ['/usr/lib', /-linux-/]];

function nautilusPythonLibrary(parent, name) {
    return parent.resolve_relative_path(`${name}/nautilus/extensions-4/libnautilus-python.so`);
}

function hasNautilusPythonIn(path, matchLibrary) {
    const parent = Gio.File.new_for_path(path);
    const children = parent.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
    try {
        for (let info; (info = children.next_file(null));) {
            const name = info.get_name();
            if (matchLibrary.test(name) && nautilusPythonLibrary(parent, name).query_exists(null))
                return true;
        }
        return false;
    } finally {
        children.close(null);
    }
}

export function hasNautilusPython() {
    return libraryDirectories.some(([path, match]) => hasNautilusPythonIn(path, match));
}

export async function hasNautilusPythonAsync(cancellable) {
    const priority = GLib.PRIORITY_DEFAULT_IDLE;
    for (const [path, match] of libraryDirectories) {
        const parent = Gio.File.new_for_path(path);
        const children = await parent.enumerate_children_async('standard::name', Gio.FileQueryInfoFlags.NONE,
            priority, cancellable);
        try {
            let batch;
            while ((batch = await children.next_files_async(32, priority, cancellable)).length) {
                for (const info of batch) {
                    const name = info.get_name();
                    if (!match.test(name))
                        continue;
                    try {
                        await nautilusPythonLibrary(parent, name).query_info_async('standard::type',
                            Gio.FileQueryInfoFlags.NONE, priority, cancellable);
                        return true;
                    } catch (error) {
                        if (cancellable.is_cancelled())
                            throw error;
                    }
                }
            }
        } finally {
            await children.close_async(priority, null);
        }
    }
    return false;
}

function installProvider(path, name) {
    const target = provider(name);
    const current = targetContents(target);
    if (current && !ours(current.bytes, name))
        return false;
    const source = Gio.File.new_for_path(GLib.build_filenamev([path, 'nautilus', name]));
    const [shipped] = source.load_bytes(null);
    if (!current) {
        ensureParent(target);
        source.copy(target, Gio.FileCopyFlags.NONE, null, null);
    } else if (!current.bytes.equal(shipped)) {
        target.replace_contents(shipped.get_data(), current.etag, false, Gio.FileCreateFlags.REPLACE_DESTINATION, null);
    }
    return true;
}

function removeProviderCache(target, name) {
    const cache = target.get_parent().get_child('__pycache__');
    if (cache.query_file_type(NOFOLLOW, null) !== Gio.FileType.DIRECTORY)
        return;
    const prefix = `${name.slice(0, -3)}.`;
    const children = cache.enumerate_children('standard::name,standard::type', NOFOLLOW, null);
    try {
        for (let info; (info = children.next_file(null));) {
            const file = info.get_name();
            if (info.get_file_type() === Gio.FileType.REGULAR && file.startsWith(prefix) &&
                /^[^.]+(?:\.opt-[^.]+)?\.pyc$/.test(file.slice(prefix.length)))
                remove(cache.get_child(file));
        }
    } finally {
        children.close(null);
    }
    try {
        remove(cache);
    } catch (error) {
        if (!error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_EMPTY))
            throw error;
    }
}

function removeProvider(name, removeOrphanedCache = false) {
    const target = provider(name);
    const current = targetContents(target);
    if (current ? !ours(current.bytes, name) : !removeOrphanedCache)
        return;
    removeProviderCache(target, name);
    if (current)
        remove(target);
}

function syncProvider(path, name, enabled, python) {
    removeLegacyScripts(true);
    if (enabled)
        return !(python ?? hasNautilusPython()) || installProvider(path, name);
    removeProvider(name);
    return true;
}

function stashOptedIn() {
    return ours(targetContents(provider(STASH_EXTENSION_NAME))?.bytes, STASH_EXTENSION_NAME) ||
        Boolean(targetContents(stashOptInFile())?.bytes);
}

export function stashInstalled() {
    return stashOptedIn() || standaloneToteProvider() || ownedScripts().some(({stash}) => stash);
}

function installStashProvider(path, python) {
    if (!(python ?? hasNautilusPython()))
        return true;
    if (!installProvider(path, STASH_EXTENSION_NAME))
        return false;
    forgetStashOptIn();
    return true;
}

export function installStash(path, python) {
    removeLegacyScripts(true);
    return installStashProvider(path, python);
}

export function refreshStash(path, python) {
    removeLegacyScripts(true);
    return stashOptedIn() && installStashProvider(path, python);
}

export function uninstallStash() {
    uninstallLegacyScripts();
    forgetStashOptIn();
    removeProvider(STASH_EXTENSION_NAME);
}

export function uninstallExtensions() {
    for (const name of EXTENSION_NAMES)
        removeProvider(name, true);
}

export function syncQuickShare(path, enabled, python) {
    return syncProvider(path, QUICK_SHARE_EXTENSION_NAME, enabled, python);
}

export function syncDesktop(path, enabled, python) {
    return syncProvider(path, HOME_EXTENSION_NAME, enabled, python);
}

export function syncFilesComputer(path, enabled, python) {
    return syncProvider(path, FILES_COMPUTER_EXTENSION_NAME, enabled, python);
}
