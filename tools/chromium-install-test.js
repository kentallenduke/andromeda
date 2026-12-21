import {chromiumInstallMethod, CHROMIUM_NETWORK_ERROR} from '../lib/chromiumInstall.js';

const fedora = {ID: 'fedora'};
const ubuntu = {ID: 'ubuntu'};
const cases = [
    ['Fedora', fedora, false, 'dnf', true, 'packages'],
    ['Fedora Atomic with Flatpak', fedora, true, 'dnf', true, 'flatpak'],
    ['Fedora Atomic without Flatpak', fedora, true, 'dnf', false, null],
    ['Ubuntu with Flatpak', ubuntu, false, 'apt-get', true, 'flatpak'],
    ['Ubuntu without Flatpak', ubuntu, false, 'apt-get', false, null],
    ['Ubuntu derivative', {ID: 'derivative', ID_LIKE: 'debian ubuntu'}, false, 'apt-get', true, 'flatpak'],
    ['Arch', {ID: 'arch'}, false, 'pacman', false, 'packages'],
    ['No package manager with Flatpak', {}, false, null, true, 'flatpak'],
    ['No package manager or Flatpak', {}, false, null, false, null],
];
for (const [name, distro, atomic, manager, flatpak, expected] of cases) {
    const actual = chromiumInstallMethod({distro, atomic, manager, flatpak});
    if (actual !== expected)
        throw new Error(`${name}: got ${actual}, expected ${expected}`);
}

for (const [message, expected] of [
    ['Could not resolve host: dl.flathub.org', true],
    ['Network is unreachable', true],
    ['No remote refs found', false],
]) {
    if (CHROMIUM_NETWORK_ERROR.test(message) !== expected)
        throw new Error(`Unexpected network error match for ${message}`);
}

print('Chromium install method and network errors PASS');
