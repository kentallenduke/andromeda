import {desktopComputerIcon} from '../lib/desktopComputerIcon.js';

const laptopPath = '/extension/icons/andromeda-laptop.svg';
const hasIcon = name => name !== 'missing';
let checks = 0;
function check(chassis, iconName, bundled, expected) {
    const actual = desktopComputerIcon(chassis, iconName, bundled, hasIcon);
    if (actual !== expected)
        throw new Error(`${chassis}/${iconName}: expected ${expected}, got ${actual}`);
    checks++;
}

for (const chassis of ['laptop', 'convertible', 'tablet', 'handset']) {
    check(chassis, 'computer-desktop', laptopPath, laptopPath);
    check(chassis, 'computer-desktop', null, 'computer');
}
for (const chassis of ['desktop', 'server', 'vm', '', null]) {
    check(chassis, 'computer-desktop', laptopPath, 'computer-desktop');
    for (const name of ['', null, 'missing', 'computer-symbolic', 'computer-symbolic-ltr', 'computer-symbolic-rtl'])
        check(chassis, name, laptopPath, 'computer');
}

print(`desktop-computer-icon: ${checks} checks passed`);
