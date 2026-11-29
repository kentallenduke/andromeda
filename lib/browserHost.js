import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {io} from './appColors.js';
import {STASH_BUS_NAME} from './toteDownloads.js';

const CHROMIUM_ID = 'capgaddkbamplhgooopknikmbilgjdgd';
const FIREFOX_ID = 'andromeda-stash@kentallenduke.github.io';
const HOST_NAME = 'io.github.kentallenduke.andromeda_stash';
const HOST_FILE = 'andromeda-stash-host';
const DESCRIPTION = 'Andromeda Stash native messaging host';
const SANDBOX_MARKER = '# Andromeda Stash sandbox host';
const FLATPAK_ID = 'org.mozilla.firefox';
const SYSTEMCONFIG = `${FLATPAK_ID}.systemconfig`;
const POLICY_MARKER = '.andromeda-stash';
const POLICY_GROUP = 'Session Bus Policy';
const RESTART_HINT_MS = 10 * 60 * 1000;
const PRIORITY = GLib.PRIORITY_DEFAULT_IDLE;
const NOFOLLOW = Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS;
const VERSION = /^[0-9]+(?:\.[0-9]+){0,3}$/u;
const REF_PART = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;
const XPI_NAME = /^andromeda-stash-[0-9]+(?:\.[0-9]+){0,3}\.xpi$/u;
const CHROMIUM_DIRS = [
    ['Brave', 'BraveSoftware/Brave-Origin'],
    ['Brave', 'BraveSoftware/Brave-Browser'],
    ['Brave', 'BraveSoftware/Brave-Browser-Beta'],
    ['Brave', 'BraveSoftware/Brave-Browser-Nightly'],
    ['Chrome', 'google-chrome', 'google-chrome'],
    ['Chrome', 'google-chrome-beta', 'google-chrome'],
    ['Chrome', 'google-chrome-unstable', 'google-chrome'],
    ['Chromium', 'chromium'],
    ['Edge', 'microsoft-edge'],
    ['Vivaldi', 'vivaldi'],
];
const warnedPolicies = new Set();
const warnedSymlinks = new Set();
let pendingSync = Promise.resolve();

const fileAt = (root, relative) => Gio.File.new_for_path(root).resolve_relative_path(relative);
const isError = (error, code) => error.matches?.(Gio.IOErrorEnum, code);
const textBytes = text => new GLib.Bytes(new TextEncoder().encode(text));
const jsonBytes = value => textBytes(`${JSON.stringify(value, null, 2)}\n`);
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const checksum = bytes => GLib.compute_checksum_for_bytes(GLib.ChecksumType.SHA256, bytes);
const manifestFile = directory => directory.get_child(`${HOST_NAME}.json`);

async function resolveHome(home, cancellable) {
    let parts = home.get_path().split('/');
    let resolved = Gio.File.new_for_path('/');
    let remaining = 40;
    while (parts.length) {
        const part = parts.shift();
        if (!part || part === '.')
            continue;
        if (part === '..') {
            resolved = resolved.get_parent() ?? resolved;
            continue;
        }
        const child = resolved.get_child(part);
        try {
            const current = await io(child, 'query_info_async', 'query_info_finish',
                'standard::is-symlink,standard::symlink-target', NOFOLLOW, PRIORITY, cancellable);
            if (current.get_is_symlink()) {
                const target = current.get_symlink_target();
                if (remaining === 0)
                    throw new Error('Too many symlinks in the home directory path');
                remaining--;
                if (GLib.path_is_absolute(target))
                    resolved = Gio.File.new_for_path('/');
                parts = [...target.split('/'), ...parts];
                continue;
            }
        } catch (error) {
            if (!isError(error, Gio.IOErrorEnum.NOT_FOUND))
                throw error;
        }
        resolved = child;
    }
    return resolved;
}

async function paths(cancellable, systemRoot = '/') {
    const home = GLib.get_home_dir();
    const data = GLib.get_user_data_dir();
    const config = GLib.get_user_config_dir();
    const homeFile = Gio.File.new_for_path(home);
    const resolved = await resolveHome(homeFile, cancellable);
    const app = fileAt(home, `.var/app/${FLATPAK_ID}`);
    const sandbox = app.resolve_relative_path('config/mozilla/native-messaging-hosts');
    const browserData = fileAt(data, 'andromeda/browser');
    return {
        roots: {home: homeFile, resolved, xdg: [data, config].map(path => Gio.File.new_for_path(path))},
        system: relative => fileAt(systemRoot, relative),
        browserData, app, sandbox,
        sandboxHost: sandbox.get_child(HOST_FILE),
        sandboxBus: sandbox.get_child('stashbus.py'),
        sandboxManifests: [manifestFile(sandbox), manifestFile(app.resolve_relative_path('.mozilla/native-messaging-hosts'))],
        wrapper: browserData.get_child(HOST_FILE),
        chromium: CHROMIUM_DIRS.map(([label, profile, platform = 'chromium']) =>
            ({label, profile: fileAt(config, profile), platform})),
        firefox: [fileAt(home, '.mozilla'), fileAt(config, 'mozilla')],
        systemPolicy: fileAt(systemRoot, `var/lib/flatpak/extension/${SYSTEMCONFIG}`),
        policyBase: fileAt(data, `flatpak/extension/${SYSTEMCONFIG}`),
        override: fileAt(data, `flatpak/overrides/${FLATPAK_ID}`),
        journal: browserData.get_child('flatpak-firefox.json'),
    };
}

async function info(file, cancellable, flags = NOFOLLOW) {
    try {
        return await io(file, 'query_info_async', 'query_info_finish',
            'standard::type,unix::mode,etag::value', flags, PRIORITY, cancellable);
    } catch (error) {
        if (isError(error, Gio.IOErrorEnum.NOT_FOUND) || isError(error, Gio.IOErrorEnum.NOT_DIRECTORY))
            return null;
        throw error;
    }
}

function warnSymlink(file, current, onSymlink) {
    if (current?.get_file_type() !== Gio.FileType.SYMBOLIC_LINK)
        return;
    onSymlink?.();
    const path = file.get_path();
    if (!warnedSymlinks.has(path)) {
        warnedSymlinks.add(path);
        console.warn('Andromeda Stash: skipping a symlink in a managed browser path');
    }
}

async function directory(layout, file, cancellable, create = false, created = null, onSymlink = null) {
    const parent = file.get_parent();
    if (parent && !await directory(layout, parent, cancellable, create, created, onSymlink))
        return false;
    const {home, resolved, xdg} = layout.roots;
    const isHome = file.equal(home) || file.equal(resolved);
    const managed = !isHome && (file.has_prefix(home) || file.has_prefix(resolved) ||
        xdg.some(root => file.equal(root) || file.has_prefix(root)));
    const target = isHome ? resolved : file;
    const flags = managed ? NOFOLLOW : Gio.FileQueryInfoFlags.NONE;
    const current = await info(target, cancellable, flags);
    if (current) {
        if (managed)
            warnSymlink(file, current, onSymlink);
        return current.get_file_type() === Gio.FileType.DIRECTORY;
    }
    if (!create)
        return false;
    try {
        await io(target, 'make_directory_async', 'make_directory_finish', PRIORITY, cancellable);
        created?.push(file);
        return true;
    } catch (error) {
        if (isError(error, Gio.IOErrorEnum.EXISTS)) {
            const latest = await info(target, cancellable, flags);
            if (managed)
                warnSymlink(file, latest, onSymlink);
            return latest?.get_file_type() === Gio.FileType.DIRECTORY;
        }
        throw error;
    }
}

async function managedInfo(layout, file, cancellable, onSymlink = null) {
    if (!await directory(layout, file.get_parent(), cancellable, false, null, onSymlink))
        return null;
    const current = await info(file, cancellable);
    warnSymlink(file, current, onSymlink);
    return current;
}

async function read(layout, file, cancellable, managedPath = true, onSymlink = null) {
    const current = await (managedPath ? managedInfo(layout, file, cancellable, onSymlink) : info(file, cancellable));
    if (!current)
        return null;
    if (current.get_file_type() !== Gio.FileType.REGULAR)
        return {};
    try {
        const [bytes, etag] = await io(file, 'load_bytes_async', 'load_bytes_finish', cancellable);
        return {bytes, etag, mode: current.get_attribute_uint32('unix::mode') & 0o777};
    } catch (error) {
        if (isError(error, Gio.IOErrorEnum.NOT_FOUND))
            return null;
        throw error;
    }
}

function asText(current) {
    try {
        return current?.bytes ?
            new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(current.bytes.get_data()) : null;
    } catch {
        return null;
    }
}

function asJson(current) {
    try {
        return JSON.parse(asText(current));
    } catch {
        return null;
    }
}

async function remove(layout, file, current, cancellable) {
    if (!await directory(layout, file.get_parent(), cancellable))
        return;
    const latest = await info(file, cancellable);
    if (!latest)
        return;
    if (current && (latest.get_file_type() !== Gio.FileType.REGULAR || latest.get_etag() !== current.etag))
        throw new Error(`Browser setup file changed: ${file.get_path()}`);
    try {
        await io(file, 'delete_async', 'delete_finish', PRIORITY, cancellable);
    } catch (error) {
        if (!isError(error, Gio.IOErrorEnum.NOT_FOUND))
            throw error;
    }
}

async function removeEmpty(layout, file) {
    if (!await directory(layout, file, null))
        return;
    try {
        await remove(layout, file, null, null);
    } catch (error) {
        if (!isError(error, Gio.IOErrorEnum.NOT_EMPTY))
            throw error;
    }
}

async function write(layout, file, current, bytes, mode, cancellable, created = null) {
    if (current?.bytes?.equal(bytes) && current.mode === mode)
        return true;
    const parent = file.get_parent();
    if (!await directory(layout, parent, cancellable, true, created) || cancellable?.is_cancelled())
        return false;
    const target = current ? file : parent.get_child(`.andromeda-stash-${GLib.uuid_string_random()}`);
    try {
        if (!current?.bytes?.equal(bytes))
            await io(target, 'replace_contents_bytes_async', 'replace_contents_finish', bytes,
                current?.etag ?? null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, cancellable);
        const updated = await info(target, cancellable);
        if (!updated || updated.get_file_type() !== Gio.FileType.REGULAR)
            throw new Error(`Browser setup file changed: ${file.get_path()}`);
        if ((updated.get_attribute_uint32('unix::mode') & 0o777) !== mode) {
            const attrs = new Gio.FileInfo();
            attrs.set_attribute_uint32('unix::mode', mode);
            await io(target, 'set_attributes_async', 'set_attributes_finish', attrs, NOFOLLOW, PRIORITY, cancellable);
        }
        if (!current)
            await io(target, 'move_async', 'move_finish', file, Gio.FileCopyFlags.NONE, PRIORITY, cancellable, null);
        return true;
    } finally {
        if (!current)
            await remove(layout, target, null, null);
    }
}

function hostManifest(firefox, hostPath) {
    return {
        name: HOST_NAME,
        description: DESCRIPTION,
        path: hostPath,
        type: 'stdio',
        ...(firefox ? {allowed_extensions: [FIREFOX_ID]} : {allowed_origins: [`chrome-extension://${CHROMIUM_ID}/`]}),
    };
}

function ownsManifest(current, firefox, hostPath) {
    const manifest = asJson(current);
    const expected = hostManifest(firefox, hostPath);
    return isObject(manifest) && Object.entries(expected).every(([key, value]) =>
        JSON.stringify(manifest[key]) === JSON.stringify(value));
}

const ownsWrapper = current => asText(current)?.split('\n')[1] === `# ${DESCRIPTION}`;
const ownsSandboxHost = current => asText(current)?.split('\n')[1] === SANDBOX_MARKER;
const ownsSandboxBus = current => asText(current)?.split('\n')[0] === SANDBOX_MARKER;

async function syncOwned(layout, file, owns, bytes, mode, cancellable) {
    const current = await read(layout, file, cancellable);
    if (current && !owns(current))
        return false;
    if (bytes)
        return write(layout, file, current, bytes, mode, cancellable);
    if (current)
        await remove(layout, file, current, cancellable);
    return true;
}

async function syncFolderHosts(layout, extensionPath, cancellable) {
    const wrapperPath = layout.wrapper.get_path();
    const wrapper = extensionPath && textBytes(`#!/bin/sh\n# ${DESCRIPTION}\n` +
        `exec gjs -m ${GLib.shell_quote(GLib.build_filenamev([extensionPath, 'stash-browser-host.js']))} "$@"\n`);
    const profiles = [
        ...layout.chromium.map(({profile}) => [profile, false]),
        ...layout.firefox.map(profile => [profile, true]),
    ];
    let ready = false;
    for (const [profile, firefox] of profiles) {
        if (!await directory(layout, profile, cancellable))
            continue;
        const manifest = manifestFile(profile.get_child(firefox ? 'native-messaging-hosts' : 'NativeMessagingHosts'));
        const owns = current => ownsManifest(current, firefox, wrapperPath);
        if (wrapper && !ready) {
            const existing = await read(layout, manifest, cancellable);
            if (existing && !owns(existing))
                continue;
            ready = await syncOwned(layout, layout.wrapper, ownsWrapper, wrapper, 0o755, cancellable);
            if (!ready)
                return;
        }
        await syncOwned(layout, manifest, owns, wrapper && jsonBytes(hostManifest(firefox, wrapperPath)), 0o644, cancellable);
    }
    if (!wrapper)
        await syncOwned(layout, layout.wrapper, ownsWrapper, null, 0o755, cancellable);
}

async function detectFlatpakFirefox(cancellable) {
    let process;
    try {
        process = Gio.Subprocess.new(['flatpak', 'info', '--show-ref', FLATPAK_ID],
            Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
        const [, output] = await io(process, 'communicate_utf8_async', 'communicate_utf8_finish', null, cancellable);
        const [kind, id, arch, branch, extra] = output.trim().split('/');
        if (process.get_successful() && kind === 'app' && id === FLATPAK_ID &&
            !extra && REF_PART.test(arch ?? '') && REF_PART.test(branch ?? ''))
            return {arch, branch};
    } catch (error) {
        if (cancellable.is_cancelled()) {
            process?.force_exit();
            throw error;
        }
        if (!error.matches?.(GLib.SpawnError, GLib.SpawnError.NOENT) &&
            !isError(error, Gio.IOErrorEnum.NOT_FOUND))
            throw error;
    }
    return null;
}

async function syncSandbox(layout, source, cancellable) {
    const host = (await read(layout, source.get_child('stash-sandbox-host.py'), cancellable, false))?.bytes;
    const bus = asText(await read(layout, source.get_child('stashbus.py'), cancellable, false));
    if (!host || bus === null)
        return false;
    const client = textBytes(`${SANDBOX_MARKER}\n${bus}`);
    const hostCurrent = await read(layout, layout.sandboxHost, cancellable);
    const busCurrent = await read(layout, layout.sandboxBus, cancellable);
    if ((hostCurrent && !ownsSandboxHost(hostCurrent)) || (busCurrent && !ownsSandboxBus(busCurrent)))
        return false;
    if (!await write(layout, layout.sandboxBus, busCurrent, client, 0o644, cancellable) ||
        !await write(layout, layout.sandboxHost, hostCurrent, host, 0o755, cancellable))
        return false;
    const hostPath = layout.sandboxHost.get_path();
    let ready = false;
    for (const manifest of layout.sandboxManifests) {
        const installed = await syncOwned(layout, manifest, current => ownsManifest(current, true, hostPath),
            jsonBytes(hostManifest(true, hostPath)), 0o644, cancellable);
        if (manifest.equal(layout.sandboxManifests[0]))
            ready = installed;
    }
    return ready;
}

function policyEntry(name) {
    return {installation_mode: 'normal_installed', install_url: `file:///app/etc/firefox/${name}`};
}

function matchesPolicy(entry, name) {
    const expected = policyEntry(name);
    return isObject(entry) && Object.keys(entry).length === Object.keys(expected).length &&
        Object.entries(expected).every(([key, value]) => entry[key] === value);
}

function markerState(current) {
    const state = asJson(current);
    if (!isObject(state) || state.owner !== DESCRIPTION || !isObject(state.archives) ||
        typeof state.createdPolicy !== 'boolean' || typeof state.createdPolicies !== 'boolean' ||
        typeof state.createdSettings !== 'boolean' || !Number.isFinite(state.installedAt) ||
        ('createdParents' in state && (!Array.isArray(state.createdParents) ||
            state.createdParents.some(name => !['extension', 'flatpak'].includes(name)))) ||
        !Object.entries(state.archives).every(([name, digest]) =>
            XPI_NAME.test(name) && typeof digest === 'string' && /^[a-f0-9]{64}$/u.test(digest)))
        return null;
    return state;
}

async function children(layout, file, cancellable) {
    if (!await directory(layout, file, cancellable))
        return [];
    const list = await io(file, 'enumerate_children_async', 'enumerate_children_finish',
        'standard::name', NOFOLLOW, PRIORITY, cancellable);
    const files = [];
    try {
        let batch;
        while ((batch = await io(list, 'next_files_async', 'next_files_finish', 32, PRIORITY, cancellable)).length)
            files.push(...batch.map(entry => file.get_child(entry.get_name())));
    } finally {
        await io(list, 'close_async', 'close_finish', PRIORITY, null);
    }
    return files;
}

async function ownedPolicies(layout, cancellable) {
    const policies = [];
    for (const arch of await children(layout, layout.policyBase, cancellable)) {
        for (const branch of await children(layout, arch, cancellable)) {
            const policy = await ownedPolicy(layout, branch, cancellable);
            if (policy)
                policies.push(policy);
        }
    }
    return policies;
}

async function ownedPolicy(layout, branch, cancellable) {
    const marker = branch.get_child(POLICY_MARKER);
    const saved = await read(layout, marker, cancellable);
    const state = markerState(saved);
    return state ? {branch, marker, saved, state} : null;
}

async function onlyOwnedPolicyFiles(layout, {branch, marker, state}, cancellable) {
    const policies = branch.get_child('policies');
    for (const file of await children(layout, branch, cancellable)) {
        if (file.equal(marker))
            continue;
        if (file.equal(policies)) {
            if (!await directory(layout, policies, cancellable))
                return false;
            for (const child of await children(layout, policies, cancellable)) {
                if (child.get_basename() !== 'policies.json' || !state.createdPolicy ||
                    !state.createdPolicies || !state.createdSettings)
                    return false;
                const policy = asJson(await read(layout, child, cancellable));
                const settings = policy?.policies?.ExtensionSettings;
                if (!isObject(policy) || Object.keys(policy).length !== 1 ||
                    !isObject(policy.policies) || Object.keys(policy.policies).length !== 1 ||
                    !isObject(settings) || Object.keys(settings).length !== 1 ||
                    !Object.keys(state.archives).some(name => matchesPolicy(settings[FIREFOX_ID], name)))
                    return false;
            }
        } else {
            const digest = state.archives[file.get_basename()];
            const current = digest && await read(layout, file, cancellable);
            if (!current?.bytes || checksum(current.bytes) !== digest)
                return false;
        }
    }
    return true;
}

// A user systemconfig shadows the system extension as a whole, including other branches.
async function onlyOwnedPolicies(layout, cancellable) {
    const base = await managedInfo(layout, layout.policyBase, cancellable);
    if (!base)
        return [];
    if (base.get_file_type() !== Gio.FileType.DIRECTORY)
        return null;
    const arches = await children(layout, layout.policyBase, cancellable);
    if (!arches.length)
        return null;
    const policies = [];
    for (const arch of arches) {
        const branches = await children(layout, arch, cancellable);
        if (!branches.length)
            return null;
        for (const branch of branches) {
            const policy = await ownedPolicy(layout, branch, cancellable);
            if (!policy || !await onlyOwnedPolicyFiles(layout, policy, cancellable))
                return null;
            policies.push(policy);
        }
    }
    return policies;
}

function warnPolicy(layout, reason) {
    const path = layout.policyBase.get_path();
    if (!warnedPolicies.has(path)) {
        warnedPolicies.add(path);
        console.warn(`Andromeda Stash: skipping the Firefox add-on policy because ${reason}`);
    }
}

async function syncPolicy(layout, ref, source, cancellable, now) {
    const xpi = (await read(layout, source.get_child('andromeda-stash.xpi'), cancellable, false))?.bytes;
    if (!xpi)
        return;
    const version = asJson(await read(layout, source.get_child('manifest.firefox.json'), cancellable, false))?.version;
    if (typeof version !== 'string' || !VERSION.test(version))
        throw new Error('Invalid Andromeda Stash Firefox add-on version');
    const branch = layout.policyBase.resolve_relative_path(`${ref.arch}/${ref.branch}`);
    const marker = branch.get_child(POLICY_MARKER);
    let saved = await read(layout, marker, cancellable);
    const owned = markerState(saved);
    if (!owned && await managedInfo(layout, layout.policyBase, cancellable) &&
        (await managedInfo(layout, branch, cancellable) || !(await ownedPolicies(layout, cancellable)).length)) {
        warnPolicy(layout, 'a per-user Firefox policy extension already exists');
        return;
    }
    const policyFile = branch.resolve_relative_path('policies/policies.json');
    const current = await read(layout, policyFile, cancellable);
    const policy = current ? asJson(current) : {};
    if (!isObject(policy) || ('policies' in policy && !isObject(policy.policies)) ||
        (policy.policies && 'ExtensionSettings' in policy.policies && !isObject(policy.policies.ExtensionSettings)))
        return;
    const state = owned ?? {owner: DESCRIPTION, archives: {}, installedAt: 0, createdPolicy: !current,
        createdPolicies: !policy.policies, createdSettings: !policy.policies?.ExtensionSettings};
    policy.policies ??= {};
    policy.policies.ExtensionSettings ??= {};
    const settings = policy.policies.ExtensionSettings;
    const entry = settings[FIREFOX_ID];
    if (Object.hasOwn(settings, FIREFOX_ID) && !Object.keys(state.archives).some(name => matchesPolicy(entry, name)))
        return;
    const name = `andromeda-stash-${version}.xpi`;
    const archive = branch.get_child(name);
    const existing = await read(layout, archive, cancellable);
    const digest = checksum(xpi);
    if (existing && (!existing.bytes || state.archives[name] !== checksum(existing.bytes) ||
        state.archives[name] !== digest))
        return;
    if (cancellable.is_cancelled())
        return;
    const created = [];
    const writes = [];
    const put = async (file, before, bytes, mode, signal) => {
        if (before?.bytes?.equal(bytes) && before.mode === mode)
            return;
        writes.push({file, before, bytes});
        if (!await write(layout, file, before, bytes, mode, signal, created))
            throw new Error('Firefox policy directory changed during setup');
    };
    state.archives[name] = digest;
    try {
        // Claim a new branch before creating the policies directory or copying the add-on.
        if (!owned) {
            if (!await directory(layout, branch, null, true, created))
                throw new Error('Firefox policy directory changed during setup');
            const extension = layout.policyBase.get_parent();
            state.createdParents = [extension, extension.get_parent()]
                .filter(parent => created.some(file => file.equal(parent)))
                .map(parent => parent.get_basename());
        }
        await put(marker, saved, jsonBytes(state), 0o644, owned ? cancellable : null);
        await put(archive, existing, xpi, 0o644, cancellable);
        if (!matchesPolicy(entry, name)) {
            settings[FIREFOX_ID] = policyEntry(name);
            await put(policyFile, current, jsonBytes(policy), current?.mode ?? 0o644, cancellable);
        }
        if (!state.installedAt) {
            saved = await read(layout, marker, cancellable);
            state.installedAt = now();
            await put(marker, saved, jsonBytes(state), 0o644, cancellable);
        }
    } catch (error) {
        for (const {file, before, bytes} of writes.reverse()) {
            const latest = await read(layout, file, null);
            if (!latest?.bytes?.equal(bytes))
                continue;
            if (before)
                await write(layout, file, latest, before.bytes, before.mode, null);
            else
                await remove(layout, file, latest, null);
        }
        for (const file of created.reverse())
            await removeEmpty(layout, file);
        throw error;
    }
    const oldNames = Object.keys(state.archives).filter(old => old !== name);
    if (!oldNames.length)
        return;
    saved = await read(layout, marker, cancellable);
    for (const old of oldNames) {
        const oldFile = branch.get_child(old);
        const oldArchive = await read(layout, oldFile, cancellable);
        if (oldArchive?.bytes && checksum(oldArchive.bytes) === state.archives[old])
            await remove(layout, oldFile, oldArchive, cancellable);
        delete state.archives[old];
    }
    await write(layout, marker, saved, jsonBytes(state), 0o644, cancellable);
}

async function removePolicies(layout, policies) {
    for (const policy of policies)
        await removePolicy(layout, policy);
    const createdParents = new Set(policies.flatMap(({state}) => state.createdParents ?? []));
    const extension = layout.policyBase.get_parent();
    for (const parent of [extension, extension.get_parent()]) {
        if (createdParents.has(parent.get_basename()))
            await removeEmpty(layout, parent);
    }
}

async function removePolicy(layout, {branch, marker, saved, state}) {
    const file = branch.resolve_relative_path('policies/policies.json');
    const current = await read(layout, file, null);
    const policy = asJson(current);
    const settings = policy?.policies?.ExtensionSettings;
    if (Object.keys(state.archives).some(name => matchesPolicy(settings?.[FIREFOX_ID], name))) {
        delete settings[FIREFOX_ID];
        if (state.createdSettings && !Object.keys(settings).length)
            delete policy.policies.ExtensionSettings;
        if (state.createdPolicies && !Object.keys(policy.policies).length)
            delete policy.policies;
        if (state.createdPolicy && !Object.keys(policy).length)
            await remove(layout, file, current, null);
        else
            await write(layout, file, current, jsonBytes(policy), current.mode, null);
    }
    for (const [name, digest] of Object.entries(state.archives)) {
        const archive = branch.get_child(name);
        const currentArchive = await read(layout, archive, null);
        if (currentArchive?.bytes && checksum(currentArchive.bytes) === digest)
            await remove(layout, archive, currentArchive, null);
    }
    await remove(layout, marker, saved, null);
    await removeEmpty(layout, file.get_parent());
    await removeEmpty(layout, branch);
    await removeEmpty(layout, branch.get_parent());
    await removeEmpty(layout, branch.get_parent().get_parent());
}

function overrideKeyFile(text) {
    const keyFile = new GLib.KeyFile();
    if (text)
        keyFile.load_from_data(text, textBytes(text).get_size(), GLib.KeyFileFlags.KEEP_COMMENTS);
    return keyFile;
}

function busPolicy(keyFile) {
    if (keyFile.has_group(POLICY_GROUP) && keyFile.get_keys(POLICY_GROUP)[0].includes(STASH_BUS_NAME))
        return keyFile.get_value(POLICY_GROUP, STASH_BUS_NAME);
    return null;
}

function overrideText(text, adding, removeGroup = false) {
    // KeyFile validates the input. Edit the original lines to retain its formatting.
    const lines = text.match(/[^\n]*\n|[^\n]+$/gu) ?? [];
    let inGroup = false;
    const groups = [];
    const keys = [];
    for (const [index, line] of lines.entries()) {
        const group = line.trim().match(/^\[([^\]]+)\]$/u);
        if (group) {
            inGroup = group[1] === POLICY_GROUP;
            if (inGroup)
                groups.push(index);
        } else if (inGroup && line.includes('=') && line.split('=', 1)[0].trim() === STASH_BUS_NAME) {
            keys.push(index);
        }
    }
    if (adding) {
        const at = groups.at(-1);
        const entry = `${STASH_BUS_NAME}=talk\n`;
        if (at === undefined)
            return `${text}${text && !text.endsWith('\n') ? '\n' : ''}[${POLICY_GROUP}]\n${entry}`;
        if (!lines[at].endsWith('\n'))
            lines[at] += '\n';
        lines.splice(at + 1, 0, entry);
    } else {
        for (const index of [...keys, ...(removeGroup ? groups : [])].sort((a, b) => b - a))
            lines.splice(index, 1);
    }
    return lines.join('');
}

function overrideState(saved) {
    const state = asJson(saved);
    if (typeof state?.createdFile !== 'boolean' || typeof state.createdGroup !== 'boolean' ||
        (state.original !== null && typeof state.original !== 'string') || typeof state.applied !== 'string' ||
        state.createdFile !== (state.original === null) || state.applied !== overrideText(state.original ?? '', true) ||
        (Object.hasOwn(state, 'status') && !['pending', 'applied'].includes(state.status)))
        return null;
    return state;
}

async function syncOverride(layout, cancellable) {
    let saved = await read(layout, layout.journal, cancellable);
    let state = overrideState(saved);
    // Treat older journals as applied to preserve an intentional removal.
    if (saved && state?.status !== 'pending')
        return;
    const current = await read(layout, layout.override, cancellable);
    const original = asText(current);
    if (current && original === null)
        return;
    const keyFile = overrideKeyFile(original);
    const permission = busPolicy(keyFile);
    if (permission === null) {
        if (!await directory(layout, layout.override.get_parent(), cancellable, true))
            return;
        // Capture any edits made since a previous attempt before retrying the keyfile write.
        state = {createdFile: !current, createdGroup: !keyFile.has_group(POLICY_GROUP), original,
            applied: overrideText(original ?? '', true), status: 'pending'};
        const pending = jsonBytes(state);
        if (!await write(layout, layout.journal, saved, pending, 0o600, cancellable))
            return;
        saved = await read(layout, layout.journal, cancellable);
        if (!saved?.bytes?.equal(pending))
            return;
        const contents = textBytes(state.applied);
        if (cancellable.is_cancelled() ||
            !await write(layout, layout.override, current, contents, current?.mode ?? 0o644, cancellable))
            return;
    } else if (!state || permission !== 'talk') {
        return;
    }
    await write(layout, layout.journal, saved, jsonBytes({...state, status: 'applied'}), 0o600, cancellable);
}

async function removeOverride(layout) {
    const saved = await read(layout, layout.journal, null);
    const state = overrideState(saved);
    if (!state)
        return;
    const current = await read(layout, layout.override, null);
    const text = asText(current);
    if (text !== null) {
        const config = overrideKeyFile(text);
        if (busPolicy(config) === 'talk') {
            const onlyKey = config.get_keys(POLICY_GROUP)[0].length === 1;
            const rest = text === state.applied ? state.original :
                overrideText(text, false, state.createdGroup && onlyKey);
            if (rest === null || (state.createdFile && !rest.trim()))
                await remove(layout, layout.override, current, null);
            else
                await write(layout, layout.override, current, textBytes(rest), current.mode, null);
        }
    }
    await remove(layout, layout.journal, saved, null);
}

function packageInstalled(layout, cancellable) {
    return read(layout, layout.system(`usr/libexec/andromeda/${HOST_FILE}`), cancellable, false).then(ownsWrapper);
}

async function writeBrowserHosts(extensionPath, cancellable, {systemRoot, flatpakInfo, now}) {
    if (cancellable.is_cancelled())
        return;
    warnedSymlinks.clear();
    const layout = await paths(cancellable, systemRoot);
    if (cancellable.is_cancelled())
        return;
    const browser = fileAt(extensionPath, 'browser');
    const results = await Promise.allSettled([
        (async () => {
            const packaged = await packageInstalled(layout, cancellable);
            await syncFolderHosts(layout, packaged ? null : extensionPath, cancellable);
        })(),
        (async () => {
            const ref = await flatpakInfo(cancellable) ??
                (await directory(layout, layout.app, cancellable) ? {arch: 'x86_64', branch: 'stable'} : null);
            const systemPolicy = await info(layout.systemPolicy, cancellable);
            if (systemPolicy) {
                if (ref)
                    warnPolicy(layout, 'a system-wide Firefox policy extension exists');
                const policies = await onlyOwnedPolicies(layout, cancellable);
                if (policies && !cancellable.is_cancelled())
                    await removePolicies(layout, policies);
            }
            if (ref && await syncSandbox(layout, browser, cancellable)) {
                await syncOverride(layout, cancellable);
                if (!systemPolicy)
                    await syncPolicy(layout, ref, browser, cancellable, now);
            }
        })(),
    ]);
    const failure = results.find(result => result.status === 'rejected');
    if (failure)
        throw failure.reason;
}

export function syncBrowserHosts(extensionPath, cancellable = new Gio.Cancellable(),
    {systemRoot = '/', flatpakInfo = detectFlatpakFirefox, now = Date.now} = {}) {
    // A fast disable and re-enable can overlap an async write from the old feature.
    const sync = pendingSync.then(() => writeBrowserHosts(extensionPath, cancellable, {systemRoot, flatpakInfo, now}))
        .catch(error => {
            if (!cancellable.is_cancelled())
                throw error;
        });
    pendingSync = sync.catch(() => {});
    return sync;
}

export async function uninstallBrowserHosts() {
    await pendingSync;
    const layout = await paths(null);
    await syncFolderHosts(layout, null, null);
    const hostPath = layout.sandboxHost.get_path();
    for (const manifest of layout.sandboxManifests)
        await syncOwned(layout, manifest, current => ownsManifest(current, true, hostPath), null, 0o644, null);
    await syncOwned(layout, layout.sandboxHost, ownsSandboxHost, null, 0o755, null);
    await syncOwned(layout, layout.sandboxBus, ownsSandboxBus, null, 0o644, null);
    await removePolicies(layout, await ownedPolicies(layout, null));
    await removeOverride(layout);
    await removeEmpty(layout, layout.browserData);
}

function browserList(browsers) {
    return new Intl.ListFormat('en-US').format([...browsers]);
}

export async function browserHostStatus(extensionPath, cancellable = new Gio.Cancellable(),
    {systemRoot = '/', flatpakInfo = detectFlatpakFirefox, now = Date.now, onRestartUntil = () => {}} = {}) {
    const layout = await paths(cancellable, systemRoot);
    const installed = new Set();
    const needsSetup = new Set();
    const blocked = new Map();
    const uncheckedHelper = "the helper file couldn't be checked";
    const messages = [];
    const packaged = await packageInstalled(layout, cancellable);
    const wrapper = await read(layout, layout.wrapper, cancellable);
    const userWrapper = ownsWrapper(wrapper) && (wrapper.mode & 0o111) !== 0;
    const chromiumInstalls = new Map();
    for (const {label, profile, platform} of layout.chromium) {
        if (!await directory(layout, profile, cancellable))
            continue;
        const manifest = await read(layout, manifestFile(profile.get_child('NativeMessagingHosts')), cancellable,
            true, () => blocked.set(label, uncheckedHelper));
        if (blocked.get(label) === uncheckedHelper)
            continue;
        if (manifest && (!userWrapper || !ownsManifest(manifest, false, layout.wrapper.get_path()))) {
            blocked.set(label, 'an old helper file is in the way');
            continue;
        }
        if (!chromiumInstalls.has(platform)) {
            const external = asJson(await read(layout, layout.system(`usr/share/${platform}/extensions/${CHROMIUM_ID}.json`),
                cancellable, false));
            const crx = external?.external_crx;
            chromiumInstalls.set(platform, (crx === '/var/lib/andromeda/browser/andromeda-stash.crx' ||
                crx === '/usr/share/andromeda/browser/andromeda-stash.crx') &&
                Boolean((await read(layout, layout.system(crx.slice(1)), cancellable, false))?.bytes));
        }
        if (chromiumInstalls.get(platform) && (packaged || manifest))
            installed.add(label);
        else
            needsSetup.add(label);
    }
    for (const [label, reason] of blocked) {
        installed.delete(label);
        needsSetup.delete(label);
        messages.push(`${label}: ${reason}`);
    }
    for (const label of installed)
        needsSetup.delete(label);
    if (needsSetup.size)
        messages.push(`${[...needsSetup].join(', ')}: install Andromeda's package or run the login screen setup`);
    const ref = await flatpakInfo(cancellable);
    if (ref || await directory(layout, layout.app, cancellable)) {
        const browser = fileAt(extensionPath, 'browser');
        const xpi = (await read(layout, browser.get_child('andromeda-stash.xpi'), cancellable, false))?.bytes;
        const systemPolicy = await info(layout.systemPolicy, cancellable);
        if (systemPolicy && !await onlyOwnedPolicies(layout, cancellable)) {
            messages.push('Firefox: another policy is in the way');
        } else if (!xpi) {
            messages.push('Firefox: waiting for the add-on to be signed');
        } else if (systemPolicy) {
            messages.push('Firefox: setup incomplete');
        } else {
            const {arch, branch} = ref ?? {arch: 'x86_64', branch: 'stable'};
            const current = layout.policyBase.resolve_relative_path(`${arch}/${branch}`);
            const marker = markerState(await read(layout, current.get_child(POLICY_MARKER), cancellable));
            const policy = asJson(await read(layout, current.resolve_relative_path('policies/policies.json'), cancellable));
            const entry = policy?.policies?.ExtensionSettings?.[FIREFOX_ID];
            const override = asText(await read(layout, layout.override, cancellable));
            const archive = marker && Object.keys(marker.archives).find(name => matchesPolicy(entry, name));
            const installedXpi = archive && (await read(layout, current.get_child(archive), cancellable))?.bytes;
            const ready = marker?.installedAt && installedXpi && checksum(installedXpi) === marker.archives[archive] &&
                ownsSandboxHost(await read(layout, layout.sandboxHost, cancellable)) &&
                ownsSandboxBus(await read(layout, layout.sandboxBus, cancellable)) &&
                ownsManifest(await read(layout, layout.sandboxManifests[0], cancellable), true, layout.sandboxHost.get_path()) &&
                busPolicy(overrideKeyFile(override)) === 'talk';
            if (!ready)
                messages.push('Firefox: setup incomplete');
            else if (now() < marker.installedAt + RESTART_HINT_MS) {
                messages.push('Firefox: restart Firefox to finish');
                onRestartUntil(marker.installedAt + RESTART_HINT_MS);
            } else {
                installed.add('Firefox');
            }
        }
    }
    if (packaged && !installed.has('Firefox') && !messages.some(message => message.startsWith('Firefox:')) &&
        (await Promise.all(layout.firefox.map(profile => directory(layout, profile, cancellable)))).some(Boolean) &&
        (await read(layout, layout.system(`usr/share/mozilla/extensions/{ec8030f7-c20a-464f-9b0e-13a3a9e97384}/${FIREFOX_ID}.xpi`),
            cancellable, false))?.bytes)
        installed.add('Firefox');
    if (installed.size)
        messages.unshift(`Installed in ${browserList(installed)}`);
    return messages.join('\n') || 'No supported browsers set up';
}
