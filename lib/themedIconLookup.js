import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {enumerate} from './desktopStore.js';

// Tiny, shipped data: read once, never on an IconPlate construction path.
const aliasFile = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent()
    .resolve_relative_path('data/themed-icon-aliases.json');
const aliases = JSON.parse(new TextDecoder().decode(aliasFile.load_contents(null)[1]));
const directory = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent()
    .resolve_relative_path('icons/themed');

export function isWebApp({startupWMClass = '', exec = ''}) {
    return startupWMClass.startsWith('crx_') || /(?:^|\s)--app-id=/.test(exec);
}

function webIconNames({name = '', startupWMClass = '', exec = ''}) {
    const names = [];
    if (isWebApp({startupWMClass, exec})) {
        const slug = name.toLowerCase().replace(/\s*\(pwa\)\s*$/, '')
            .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
        if (slug) {
            names.push(`${slug}-symbolic`);
            if (!slug.startsWith('google-'))
                names.push(`google-${slug}-symbolic`);
            names.push(...(aliases[slug] ?? []));
        }
    }
    return names;
}

// Our drawn glyphs win over theme and generated ones: web apps by name slug, other apps
// (Flatpaks such as org.telegram.desktop) by their icon name or desktop id.
export function shippedThemedIcon(desktop) {
    for (const name of themedIconNames(desktop)) {
        const file = name.endsWith('-symbolic') && !name.includes('/') ? directory.get_child(`${name}.svg`) : null;
        if (file?.query_exists(null))
            return {name, file};
    }
    return null;
}

export function themedIconNames({iconNames = [], id = '', ...desktop}) {
    const names = webIconNames(desktop);
    const icon = iconNames[0];
    names.push(...[icon, id.replace(/\.desktop$/, ''), icon?.toLowerCase()]
        .filter(candidate => candidate && !candidate.includes('/') &&
            !['application-x-executable', 'application-x-executable-symbolic'].includes(candidate))
        .map(candidate => `${candidate}-symbolic`));
    return [...new Set(names)];
}

const browserConfigs = {
    'brave-origin': 'BraveSoftware/Brave-Origin',
    brave: 'BraveSoftware/Brave-Browser',
    'brave-browser': 'BraveSoftware/Brave-Browser',
    'brave-browser-beta': 'BraveSoftware/Brave-Browser-Beta',
    'brave-browser-nightly': 'BraveSoftware/Brave-Browser-Nightly',
    'google-chrome': 'google-chrome',
    'google-chrome-stable': 'google-chrome',
    chromium: 'chromium',
    'chromium-browser': 'chromium',
    'microsoft-edge': 'microsoft-edge',
};

// Pure Exec-to-directory resolution: no filesystem checks or browser invocation.
export function chromiumMonochromeDirectory(exec, configDir) {
    try {
        const [, argv] = GLib.shell_parse_argv(exec);
        const config = browserConfigs[GLib.path_get_basename(argv[0])];
        const option = key => {
            const index = argv.findIndex(arg => arg === key || arg.startsWith(`${key}=`));
            return index < 0 ? null : argv[index] === key ? argv[index + 1] : argv[index].slice(key.length + 1);
        };
        const appId = option('--app-id'), profile = option('--profile-directory') ?? 'Default';
        if (!config || !/^[a-zA-Z0-9_-]+$/.test(appId ?? '') ||
            !profile || ['.', '..'].includes(profile) || /[/\x00]/.test(profile))
            return null;
        return GLib.build_filenamev([configDir, config, profile, 'Web Applications',
            'Manifest Resources', appId, 'Icons Monochrome']);
    } catch {
        return null;
    }
}

export async function findChromiumMonochrome(exec, configDir, cancellable) {
    const path = chromiumMonochromeDirectory(exec, configDir);
    if (!path)
        return null;
    try {
        const directory = Gio.File.new_for_path(path);
        const entries = await enumerate(directory, 'standard::name,standard::type', cancellable);
        const names = entries.filter(info => info.get_file_type() === Gio.FileType.REGULAR)
            .map(info => info.get_name()).filter(name => /^\d+\.png$/i.test(name))
            .sort((a, b) => Number.parseInt(b) - Number.parseInt(a));
        return names.length ? directory.get_child(names[0]) : null;
    } catch {
        // Missing manifests are normal; cancellation is handled by the caller.
        return null;
    }
}
