import GLib from 'gi://GLib';

import * as Config from 'resource:///org/gnome/shell/misc/config.js';

const TYPELIB_DIRS = [
    '/usr/lib64/girepository-1.0',
    '/usr/lib/girepository-1.0',
    '/usr/lib/x86_64-linux-gnu/girepository-1.0',
];

function hasTypelib(name) {
    return TYPELIB_DIRS.some(directory =>
        GLib.file_test(`${directory}/${name}.typelib`, GLib.FileTest.IS_REGULAR));
}

function readOsRelease() {
    try {
        const [ok, contents] = GLib.file_get_contents('/etc/os-release');
        if (!ok)
            return {};
        const values = {};
        for (const line of new TextDecoder().decode(contents).split('\n')) {
            const match = line.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/);
            if (!match)
                continue;
            let value = match[2].trim();
            if (value.startsWith('"') && value.endsWith('"'))
                value = value.slice(1, -1).replace(/\\(["\\$`])/g, '$1');
            else if (value.startsWith("'") && value.endsWith("'"))
                value = value.slice(1, -1);
            else
                value = value.replace(/\\(.)/g, '$1');
            values[match[1]] = value;
        }
        return values;
    } catch (_error) {
        return {};
    }
}

export function runChecks(pretend) {
    const version = pretend.requirements ? '50' : Config.PACKAGE_VERSION.split('.')[0];
    const atomic = pretend.distro === 'atomic' || GLib.file_test('/run/ostree-booted', GLib.FileTest.EXISTS);
    let distro = readOsRelease();
    if (pretend.distro === 'ubuntu')
        distro = {ID: 'ubuntu', ID_LIKE: 'debian', NAME: 'Ubuntu', VERSION_ID: '26.10'};
    else if (pretend.distro === 'other')
        distro = {ID: 'arch', ID_LIKE: '', NAME: 'Arch Linux'};
    else if (pretend.distro === 'atomic')
        distro = {ID: 'fedora', ID_LIKE: '', NAME: 'Fedora Linux', VERSION_ID: '45'};
    const required = [
        ['gtk4', hasTypelib('Gtk-4.0')],
        ['libadwaita', hasTypelib('Adw-1')],
        ['python3', Boolean(GLib.find_program_in_path('python3'))],
        ['polkit', Boolean(GLib.find_program_in_path('pkexec'))],
        ['dconf', !pretend.requirements && Boolean(GLib.find_program_in_path('dconf'))],
    ];
    const missing = required.filter(([, installed]) => !installed).map(([name]) => name);
    const webkit = hasTypelib('WebKit-6.0');
    const plymouth = Boolean(GLib.find_program_in_path('plymouth-set-default-theme')) &&
        GLib.file_test('/usr/share/plymouth/themes/spinner', GLib.FileTest.IS_DIR) &&
        ['/usr/lib64/plymouth/two-step.so', '/usr/lib/plymouth/two-step.so'].some(path =>
            GLib.file_test(path, GLib.FileTest.IS_REGULAR));
    const blocked = {gnome: !/^\d+$/.test(version) || Number(version) < 51, packages: missing.length > 0, displayManager: false};
    const ubuntu = distro.ID === 'ubuntu' || (distro.ID_LIKE ?? '').split(/\s+/).includes('ubuntu');
    const magicAvailable = !ubuntu && webkit;
    const magicReason = ubuntu ? 'Not available on Ubuntu, which blocks the sandbox it needs'
        : webkit ? 'WebKitGTK is installed' : 'Needs webkitgtk6.0';
    const loginAvailable = !atomic;
    const loginReason = atomic ? 'Not available on atomic systems' : null;
    const packagesAvailable = !atomic && ['dnf', 'pacman', 'apt-get'].some(program =>
        Boolean(GLib.find_program_in_path(program)));
    const bootAvailable = !atomic && distro.ID === 'fedora' && plymouth;
    const bootReason = atomic ? 'Not available on atomic systems'
        : distro.ID !== 'fedora' ? 'Only available on Fedora'
            : plymouth ? 'Plymouth is installed' : 'Needs plymouth';
    const fedora45 = distro.ID === 'fedora' && distro.VERSION_ID === '45';
    const works = ['ubuntu', 'cachyos', 'arch'].includes(distro.ID);
    const rows = [
        {state: blocked.gnome ? 'error' : 'ok', title: `GNOME ${version}`,
            subtitle: blocked.gnome ? 'Needs GNOME 51 or later' : 'Supported'},
        {state: !atomic && (fedora45 || works) ? 'ok' : 'warn',
            title: [distro.NAME, distro.VERSION_ID].filter(Boolean).join(' ') || 'Unknown distribution',
            subtitle: atomic ? "Atomic systems aren't fully supported. Login screen, boot animation and package changes are off. Sounds still install per user."
                : fedora45 ? 'Fully supported'
                    : works ? 'Works. Fedora 45 gets the most testing'
                        : "This distribution hasn't been tested"},
        {state: missing.length ? 'error' : 'ok', title: 'Required packages',
            subtitle: missing.length ? `Missing: ${missing.join(', ')}`
                : 'GTK 4, Libadwaita, Python 3, Polkit and dconf are installed'},
        {state: magicAvailable ? 'ok' : 'warn', title: 'Glint', subtitle: magicReason},
        {state: bootAvailable ? 'ok' : 'warn', title: 'Boot animation', subtitle: bootReason},
    ];
    return {rows, blocked, magicAvailable, magicReason, loginAvailable, loginReason,
        bootAvailable, bootReason, packagesAvailable};
}
