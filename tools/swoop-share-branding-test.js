import Gio from 'gi://Gio';

const excludedDirectories = new Set(['connect', 'data/firewalld', 'docs', 'helper', 'tools', 'node_modules', 'build', 'wt']);
const sourceFile = /(?:\.(?:js|py|css|xml|json|desktop|service|sh|in|conf|spec|md)$|^meson\.(?:build|options)$)/u;
const oldName = /\bquick\s+share\b/iu;
const compatibility = 'Works with Quick Share on Android phones and Windows PCs, and with LocalSend on iPhone.';
const allowedLines = {
    // Peer instructions, compatibility, and attribution.
    'features/quickSharePanel.js': [
        "const body = label('It only accepts files from its contacts. On the phone, open Quick Share and choose Everyone.',",
    ],
    'lib/quickShare.js': [
        "export const QUICK_SHARE_HINT = 'Make sure the other device is on the same Wi-Fi or network and has Quick Share open and visible to everyone.';",
        "export const QUICK_SHARE_COMPUTER_HINT = 'Computers need Quick Share open, for example Packet or Quick Share for Windows.';",
    ],
    'README.md': [
        'nearby devices. It works with Quick Share on Android phones and Windows PCs, and with LocalSend on iPhone.',
        "Andromeda's own code is GPL-3.0-or-later. The combined distribution with the Quick Share protocol",
    ],
    'NOTICE.md': [
        'Quick Share is a trademark of its respective owners; Swoop Share is not affiliated with or endorsed by Google or Samsung.',
        "Andromeda's own code is GPL-3.0-or-later. The Quick Share protocol port is GPL-3.0-only,",
    ],
    'lib/settingsIndex.js': [
        `subtitle: '${compatibility}',`,
        "const quickShareKeywords = ['quick share', 'nearby share', 'quickshare', 'swoop'];",
    ],
    'prefsPages.js': [
        `'${compatibility}',`,
        'console.warn(`Andromeda: reconciling Quick Share user units: ${error.message}`);',
    ],
    'setup/setupDialog.js': [`body: '${compatibility}',`],
    'lib/tipsCatalog.js': [`body: '${compatibility}',`],
    'tools/andromeda-test/setupDialog.js': [`'${compatibility}', true],`],
    'features/quickShare.js': [
        "console.warn('Unable to install Quick Share in Files: a file with the same name already exists');",
        "console.warn('Unable to update Quick Share in Files');",
        'return; // No hostnamed: keep the Quick Share icon.',
    ],
    'lib/quickShareSounds.js': ['console.warn(`andromeda: unable to play Quick Share sound: ${error.message}`);'],
    // Service and setup diagnostics use separate copy from the UI.
    'lib/quickShareService.js': ["console.warn(`Andromeda Quick Share: ${error.message}\\n${error.stack ?? ''}`);"],
    'extension.js': ["throw new Error('Could not clear pending Quick Share visibility');"],
    // Filename of a retired Nautilus script, used to remove old copies.
    'lib/toteScripts.js': ["['Share with Quick Share', 'nautilus-quick-share.sh'],"],
};

const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const decoder = new TextDecoder();
const failures = [];
function scanFile(file, path) {
    const source = decoder.decode(file.load_contents(null)[1]);
    for (const [index, line] of source.split('\n').entries()) {
        if (!oldName.test(line))
            continue;
        const trimmed = line.trim();
        const comment = /\.(?:js|css)$/u.test(path) && /^(?:\/\/|\/\*|\*\/?(?:\s|$))/u.test(trimmed) ||
            /\.(?:py|sh)$/u.test(path) && trimmed.startsWith('#');
        if (!comment && !allowedLines[path]?.includes(trimmed))
            failures.push(`${path}:${index + 1}: ${trimmed}`);
    }
}

function scan(directory) {
    const children = directory.enumerate_children('standard::name,standard::type', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
    try {
        for (let info; (info = children.next_file(null));) {
            const name = info.get_name();
            const child = directory.get_child(name);
            const path = root.get_relative_path(child);
            if (name.startsWith('.'))
                continue;
            if (info.get_file_type() === Gio.FileType.DIRECTORY && !excludedDirectories.has(path))
                scan(child);
            else if (info.get_file_type() === Gio.FileType.REGULAR && sourceFile.test(name) && path !== 'AGENTS.md')
                scanFile(child, path);
        }
    } finally {
        children.close(null);
    }
}
scan(root);
scan(root.resolve_relative_path('tools/andromeda-test'));
scanFile(root.resolve_relative_path('tools/install-connect.sh'), 'tools/install-connect.sh');
if (failures.length)
    throw new Error(`Unexpected Quick Share copy:\n${failures.sort().join('\n')}`);
print('Swoop Share branding: PASS');
