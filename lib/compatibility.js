import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const TYPELIB_DIRS = [
    '/usr/lib64/girepository-1.0',
    '/usr/lib/girepository-1.0',
    '/usr/lib/x86_64-linux-gnu/girepository-1.0',
];
const BROWSERS = [
    ['google-chrome-stable', 'Google Chrome'],
    ['google-chrome', 'Google Chrome'],
    ['chromium-browser', 'Chromium'],
    ['chromium', 'Chromium'],
    ['brave-origin-stable', 'Brave Origin'],
    ['brave-browser', 'Brave'],
    ['brave', 'Brave'],
    ['microsoft-edge-stable', 'Microsoft Edge'],
    ['vivaldi-stable', 'Vivaldi'],
];
export const CHROMIUM_FLATPAK_ID = 'org.chromium.Chromium';
export const FLATPAK_BROWSERS = [
    ['com.google.Chrome', 'Google Chrome'],
    [CHROMIUM_FLATPAK_ID, 'Chromium'],
    ['com.brave.Browser', 'Brave'],
    ['com.microsoft.Edge', 'Microsoft Edge'],
    ['com.vivaldi.Vivaldi', 'Vivaldi'],
    ['io.github.ungoogled_software.ungoogled_chromium', 'Chromium'],
];

function readExecutableHeader(channel, executable) {
    channel.set_encoding(null);
    try {
        const [, bytes] = channel.read_chars(4096);
        return new TextDecoder().decode(bytes);
    } catch (error) {
        if (!error.message.includes('not introspectable'))
            throw error;
        // Some GJS versions cannot marshal read_chars' caller-allocated buffer.
        const bytes = GLib.MappedFile.new(executable, false).get_bytes();
        const header = GLib.Bytes.new_from_bytes(bytes, 0, Math.min(bytes.get_size(), 4096));
        return new TextDecoder().decode(header.get_data());
    }
}

export function nativeExecutable(command) {
    if (!command || /(?:^|[\s/])(flatpak|snap)(?:[\s/]|$)/.test(command))
        return null;
    const executable = GLib.find_program_in_path(command);
    if (!executable || /\/(snap|flatpak)\//.test(executable))
        return null;
    // Ubuntu's chromium-browser can be a launcher for Snap, rather than a browser.
    let channel;
    try {
        channel = GLib.IOChannel.new_file(executable, 'r');
        const header = readExecutableHeader(channel, executable);
        if (header.startsWith('#!') && /(?:^|\n)\s*(?:exec\s+)?(?:[^\s]*\/)?(?:snap|flatpak)(?:\s|\/)/.test(header))
            return null;
    } catch {
        return null;
    } finally {
        channel?.shutdown(false);
    }
    return executable;
}

export function findFlatpakChromium({appId, userDir = GLib.getenv('FLATPAK_USER_DIR') || `${GLib.get_user_data_dir()}/flatpak`,
    systemDir = '/var/lib/flatpak'} = {}) {
    for (const directory of [userDir, systemDir]) {
        for (const [flatpak, name] of FLATPAK_BROWSERS) {
            if (appId && appId !== flatpak)
                continue;
            const executable = `${directory}/exports/bin/${flatpak}`;
            if (GLib.file_test(executable, GLib.FileTest.IS_EXECUTABLE) &&
                GLib.file_test(executable, GLib.FileTest.IS_REGULAR))
                return {executable, name, flatpak};
        }
    }
    return null;
}

export function findInstalledChromium(pretend = parsePretend()) {
    if (pretend.noChromium)
        return null;
    for (const [command, name] of BROWSERS) {
        const executable = nativeExecutable(command);
        if (executable)
            return {executable, name};
    }
    return findFlatpakChromium();
}

function hasTypelib(name) {
    return TYPELIB_DIRS.some(directory =>
        GLib.file_test(`${directory}/${name}.typelib`, GLib.FileTest.IS_REGULAR));
}

export function readOsRelease() {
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

export function webkitUsable(distro = readOsRelease()) {
    const ubuntu = distro.ID === 'ubuntu' || (distro.ID_LIKE ?? '').split(/\s+/).includes('ubuntu');
    return !ubuntu && hasTypelib('WebKit-6.0');
}

export function isAtomic() {
    return GLib.file_test('/run/ostree-booted', GLib.FileTest.EXISTS);
}

// The same order as helper/andromeda-admin.
export function packageManager(findProgram = GLib.find_program_in_path) {
    return ['dnf', 'pacman', 'apt-get'].find(program => findProgram(program));
}

export function isLayered() {
    return isAtomic() && GLib.file_test('/usr/share/andromeda/packaged-rpm', GLib.FileTest.IS_REGULAR);
}

export function canInstallWithDnf() {
    return readOsRelease().ID === 'fedora' && !isAtomic();
}

export function canInstallChromiumWithDnf() {
    return canInstallWithDnf();
}

// The wheels in data/rambler-requirements.txt are built for these versions on x86_64.
export const RAMBLER_PYTHONS = ['python3.12', 'python3.13', 'python3.14', 'python3.15'];

function supportsDictation(archPath, python) {
    try {
        const [ok, arch] = GLib.file_get_contents(archPath);
        if (!ok || new TextDecoder().decode(arch).trim() !== 'x86_64')
            return false;
        // Bound the chain by Linux's symlink traversal limit.
        for (let links = 0; links <= 40; links++) {
            if (!GLib.file_test(python, GLib.FileTest.IS_SYMLINK)) {
                return RAMBLER_PYTHONS.includes(GLib.path_get_basename(python)) &&
                    GLib.file_test(python, GLib.FileTest.IS_REGULAR);
            }
            const target = GLib.file_read_link(python);
            python = GLib.path_is_absolute(target) ? target : GLib.build_filenamev([GLib.path_get_dirname(python), target]);
        }
    } catch {
        return false;
    }
    return false;
}

export function phoneFirewallHint(distro = readOsRelease()) {
    // Fedora desktops and spins use FedoraWorkstation's broad high-port range.
    return distro.ID !== 'fedora' || distro.VARIANT_ID === 'server';
}

// nested.sh passes a worktree binary into its private session. A stale override
// is ignored, so ordinary packaged/developer discovery still works.
export function findConnectd(exists = path => GLib.file_test(path, GLib.FileTest.IS_REGULAR) &&
    GLib.file_test(path, GLib.FileTest.IS_EXECUTABLE), override = GLib.getenv('ANDROMEDA_CONNECTD'),
    home = GLib.get_home_dir()) {
    return [override, '/usr/libexec/andromeda-connectd', `${home}/.local/libexec/andromeda-connectd`]
        .find(path => path && GLib.path_is_absolute(path) && exists(path)) ?? null;
}

export function phoneLinkStatus(findBinary = findConnectd) {
    const available = Boolean(findBinary());
    return {available, reason: available ? 'Ready to connect a phone' : 'Phone Link needs the Andromeda Connect service',
        missing: available ? [] : ['andromeda-connectd'], soft: []};
}

export const FIREWALL_FEATURES = {phone: 'Phone Link', share: 'Swoop Share'};

export function firewallStatus() {
    const lines = path => {
        try {
            if (!GLib.file_test(path, GLib.FileTest.IS_REGULAR))
                return [];
            const [ok, contents] = GLib.file_get_contents(path);
            return ok ? new TextDecoder().decode(contents).split(/\r?\n/) : [];
        } catch {
            return [];
        }
    };
    const enabledIn = (path, setting) => {
        let enabled = false;
        for (const line of lines(path)) {
            const match = line.match(setting);
            if (match)
                enabled = /^(['"]?)yes\1\s*(?:#.*)?$/i.test(match[1]);
        }
        return enabled;
    };
    const enabled = enabledIn('/etc/ufw/ufw.conf', /^\s*ENABLED\s*=\s*(.*)$/i);
    const active = enabled && !isAtomic() && Boolean(GLib.find_program_in_path('ufw') ||
        ['/usr/sbin/ufw', '/usr/bin/ufw'].some(path => GLib.file_test(path, GLib.FileTest.IS_REGULAR) &&
            GLib.file_test(path, GLib.FileTest.IS_EXECUTABLE)));
    const ipv6 = GLib.file_test('/proc/sys/net/ipv6', GLib.FileTest.IS_DIR) &&
        enabledIn('/etc/default/ufw', /^\s*IPV6\s*=\s*(.*)$/i);
    const profile = '/etc/ufw/applications.d/andromeda';
    const sections = new Map();
    let section = '';
    if (!GLib.file_test(profile, GLib.FileTest.IS_SYMLINK)) {
        for (const line of lines(profile).map(line => line.trim())) {
            if (line.startsWith('[') && line.endsWith(']')) {
                section = line;
                sections.set(section, ['ipv4']);
            } else if (section && line.startsWith('# andromeda-allowed=')) {
                sections.set(section, line.slice('# andromeda-allowed='.length).split(','));
            }
        }
    }
    const allowed = new Set(Object.keys(FIREWALL_FEATURES).filter(key => {
        const families = sections.get(`[Andromeda ${FIREWALL_FEATURES[key]}]`);
        return families?.includes('ipv4') && (!ipv6 || families.includes('ipv6'));
    }));
    return {active, allowed};
}

export function andromedaSoundThemeInstalled(roots = GLib.get_system_data_dirs(), {packagedOnly = false} = {}) {
    return roots.some(root => {
        const theme = GLib.build_filenamev([root, 'sounds', 'andromeda-os']);
        return GLib.file_test(`${theme}/index.theme`, GLib.FileTest.IS_REGULAR) &&
            (!packagedOnly || !GLib.file_test(`${theme}/.andromeda-managed`, GLib.FileTest.EXISTS | GLib.FileTest.IS_SYMLINK));
    });
}

export function soundThemePath(name, roots = [GLib.get_user_data_dir(), ...GLib.get_system_data_dirs()]) {
    return roots
        .map(root => GLib.build_filenamev([root, 'sounds', name, 'stereo/desktop-logout.oga']))
        .find(path => GLib.file_test(path, GLib.FileTest.IS_REGULAR)) ?? null;
}

export function andromedaSoundPath(roots) {
    return soundThemePath('andromeda-os', roots);
}

export function gdmRunning() {
    try {
        const reply = Gio.DBus.system.call_sync('org.gnome.DisplayManager', '/org/gnome/DisplayManager/Manager',
            'org.freedesktop.DBus.Properties', 'Get', new GLib.Variant('(ss)', ['org.gnome.DisplayManager.Manager', 'Version']),
            new GLib.VariantType('(v)'), Gio.DBusCallFlags.NO_AUTO_START, 2000, null);
        const [version] = reply.deep_unpack();
        const [major, minor, micro] = version.deep_unpack().split('.').map(part => parseInt(part, 10));
        return major > 3 || (major === 3 && (minor > 5 || (minor === 5 && micro >= 91)));
    } catch {
        return false;
    }
}

export function parsePretend(value = GLib.getenv('ANDROMEDA_PRETEND') ?? '') {
    const pretend = {requirements: false, distro: null, noGdm: false, noDictation: false, noChromium: false};
    for (const flag of value.split(',').map(part => part.trim())) {
        if (flag === 'requirements')
            pretend.requirements = true;
        else if (flag === 'no-gdm')
            pretend.noGdm = true;
        else if (flag === 'no-dictation')
            pretend.noDictation = true;
        else if (flag === 'no-chromium')
            pretend.noChromium = true;
        else if (['ubuntu', 'other', 'atomic'].includes(flag))
            pretend.distro = flag;
    }
    return pretend;
}

export function hardRequirementsMet(result) {
    return !result.blocked.gnome && !result.blocked.packages && !result.blocked.displayManager;
}

export async function readSetupPower(cancellable) {
    const name = 'org.freedesktop.UPower';
    const path = '/org/freedesktop/UPower';
    const read = (object, method, args, type) => new Promise((resolve, reject) => {
        Gio.DBus.system.call(name, path + object, 'org.freedesktop.DBus.Properties',
            method, args, new GLib.VariantType(type), Gio.DBusCallFlags.NO_AUTO_START, 2000,
            cancellable, (bus, result) => {
                try {
                    resolve(bus.call_finish(result).recursiveUnpack()[0]);
                } catch (error) {
                    reject(error);
                }
            });
    });
    try {
        const [onBattery, device] = await Promise.all([
            read('', 'Get', new GLib.Variant('(ss)', [name, 'OnBattery']), '(v)'),
            read('/devices/DisplayDevice', 'GetAll', new GLib.Variant('(s)', [`${name}.Device`]), '(a{sv})'),
        ]);
        if (onBattery && device.IsPresent && Number.isFinite(device.Percentage) && device.Percentage >= 0)
            return Math.round(device.Percentage);
    } catch {
        // A missing UPower service cannot block setup.
    }
    return null;
}

export function bootAnimationStatus(distro = readOsRelease(), atomic = isAtomic()) {
    if (atomic)
        return {available: false, reason: 'Not available on atomic systems'};
    const ubuntu = distro.ID === 'ubuntu';
    if (!['fedora', 'cachyos'].includes(distro.ID) && !ubuntu)
        return {available: false, reason: 'Only available on Fedora, Ubuntu and CachyOS'};
    const hasProgram = name => GLib.find_program_in_path(name) ||
        [`/usr/sbin/${name}`, `/usr/bin/${name}`].some(path =>
            GLib.file_test(path, GLib.FileTest.IS_REGULAR) && GLib.file_test(path, GLib.FileTest.IS_EXECUTABLE));
    const selector = ubuntu ? hasProgram('update-alternatives') && hasProgram('update-initramfs')
        : hasProgram('plymouth-set-default-theme');
    const pluginDirs = ubuntu ? ['/usr/lib/x86_64-linux-gnu/plymouth', '/usr/lib/aarch64-linux-gnu/plymouth']
        : ['/usr/lib64/plymouth', '/usr/lib/plymouth'];
    const available = Boolean(selector) &&
        GLib.file_test('/usr/share/plymouth/themes/spinner', GLib.FileTest.IS_DIR) &&
        pluginDirs.some(path => GLib.file_test(`${path}/two-step.so`, GLib.FileTest.IS_REGULAR));
    return {available, reason: available ? 'Plymouth is installed' : 'Needs plymouth'};
}

export function runChecks({shellVersion, pretend = parsePretend(), checkGdm = gdmRunning, sessionMode,
    archPath = '/proc/sys/kernel/arch', findPython = () => GLib.find_program_in_path('python3')}) {
    const version = pretend.requirements ? '50' : shellVersion?.split('.')[0] || 'unknown';
    const atomic = pretend.distro === 'atomic' || isAtomic();
    const layered = atomic && isLayered();
    let distro = readOsRelease();
    if (pretend.distro === 'ubuntu')
        distro = {ID: 'ubuntu', ID_LIKE: 'debian', NAME: 'Ubuntu', VERSION_ID: '26.10'};
    else if (pretend.distro === 'other')
        distro = {ID: 'arch', ID_LIKE: '', NAME: 'Arch Linux'};
    else if (pretend.distro === 'atomic')
        distro = {ID: 'fedora', ID_LIKE: '', NAME: 'Fedora Linux', VERSION_ID: '45'};
    const python = findPython();
    const dictationAvailable = !pretend.noDictation && Boolean(python) && supportsDictation(archPath, python);
    const required = [
        ['gtk4', hasTypelib('Gtk-4.0')],
        ['libadwaita', hasTypelib('Adw-1')],
        ['python3', Boolean(python)],
        ['polkit', Boolean(GLib.find_program_in_path('pkexec'))],
        ['dconf', !pretend.requirements && Boolean(GLib.find_program_in_path('dconf'))],
    ];
    const missing = required.filter(([, installed]) => !installed).map(([name]) => name);
    const webkit = hasTypelib('WebKit-6.0');
    const blocked = {gnome: !/^\d+$/.test(version) || Number(version) < 51, packages: missing.length > 0,
        displayManager: sessionMode !== 'gdm' && (pretend.noGdm || !checkGdm())};
    const browser = findInstalledChromium(pretend);
    const ubuntu = distro.ID === 'ubuntu' || (distro.ID_LIKE ?? '').split(/\s+/).includes('ubuntu');
    const packagesAvailable = !atomic && Boolean(packageManager());
    const packagesReason = atomic ? 'Not available on atomic systems'
        : packagesAvailable ? null : 'No supported package manager';
    const chromiumAvailable = packagesAvailable && !ubuntu && !browser;
    const flatpakChromiumAvailable = !browser && !chromiumAvailable && Boolean(GLib.find_program_in_path('flatpak'));
    const magicAvailable = Boolean(browser) || webkitUsable(distro);
    const magicReason = browser ? `Uses ${browser.name}`
        : chromiumAvailable || flatpakChromiumAvailable ? 'Setup can install Chromium for it'
            : ubuntu ? 'Install Google Chrome or get Chromium from Flathub'
                : webkit ? 'Works best with a Chromium browser' : 'Needs a Chromium browser or webkitgtk6.0';
    const loginAvailable = !atomic || layered;
    const loginReason = loginAvailable ? null : 'Not available on atomic systems';
    const {available: bootAvailable, reason: bootReason} = bootAnimationStatus(distro, atomic);
    const phone = phoneLinkStatus();
    // Spec 29 Rev 12-20: the systems the README names as working.
    const fedora45 = distro.ID === 'fedora' && distro.VERSION_ID === '45';
    const works = layered ? distro.ID === 'fedora' : !atomic && ['ubuntu', 'cachyos', 'arch'].includes(distro.ID);
    const rows = [
        {state: blocked.gnome ? 'error' : 'ok', title: `GNOME ${version}`,
            subtitle: blocked.gnome ? 'Needs GNOME 51 or later' : 'Supported'},
        {state: (!atomic && fedora45) || works ? 'ok' : 'warn',
            title: [distro.NAME, distro.VERSION_ID].filter(Boolean).join(' ') || 'Unknown distribution',
            subtitle: works ? 'Works. Fedora 45 gets the most testing'
                : atomic ? "Atomic systems aren't fully supported. Login, boot and package changes are off"
                : fedora45 ? 'Fully supported'
                    : "This distribution hasn't been tested"},
        {state: missing.length ? 'error' : 'ok', title: 'Required packages',
            subtitle: missing.length ? `Missing: ${missing.join(', ')}`
                : 'GTK 4, Libadwaita, Python 3, Polkit and dconf are installed'},
        {state: blocked.displayManager ? 'error' : 'ok', title: 'Login manager',
            subtitle: blocked.displayManager ? "GDM isn't the login manager" : 'GDM'},
        {state: magicAvailable || chromiumAvailable || flatpakChromiumAvailable ? 'ok' : 'warn', title: 'Glint', subtitle: magicReason},
        {state: phone.available && !phone.soft.length ? 'ok' : 'warn', title: 'Phone Link', subtitle: phone.reason},
        {state: bootAvailable ? 'ok' : 'warn', title: 'Boot animation', subtitle: bootReason},
    ];
    return {rows, blocked, missing, atomic, layered, distro, magicAvailable, magicReason, loginAvailable, loginReason,
        bootAvailable, bootReason, packagesAvailable, packagesReason, chromiumAvailable, flatpakChromiumAvailable,
        phone, firewall: firewallStatus(), dictationAvailable};
}
