// Run with gjs -m tools/low-space-action-test.js.
import {isLowSpaceWarning, lowSpaceMount} from '../lib/lowSpaceAction.js';

function equal(actual, expected, label) {
    if (actual !== expected)
        throw new Error(`${label}: expected ${expected}, got ${actual}`);
}

const housekeeping = ':1.42';
const hints = {category: 'device', urgency: 2, transient: true, 'image-path': 'drive-harddisk-symbolic'};
const baobab = {...hints, 'desktop-entry': 'org.gnome.baobab'};
const ignore = ['ignore', 'Ignore'];
const actions = ['examine', 'Examine', 'empty-trash', 'Empty Trash', ...ignore];

equal(isLowSpaceWarning(housekeeping, housekeeping, actions, baobab), true, 'GSD with Baobab and trash');
equal(isLowSpaceWarning(housekeeping, housekeeping, ignore, hints), true, 'GSD with neither optional action');
equal(isLowSpaceWarning(housekeeping, housekeeping, ['ignore', 'Ignorer'], hints), true, 'localized label');
equal(isLowSpaceWarning(':1.43', housekeeping, actions, baobab), false, 'unrelated sender with the same shape');
equal(isLowSpaceWarning(housekeeping, null, ignore, hints), false, 'housekeeping owner is not known');
equal(isLowSpaceWarning(housekeeping, housekeeping, ['donate', 'Donate'], {'desktop-entry': 'gnome-about-panel'}),
    false, 'GSD donation reminder');
equal(isLowSpaceWarning(housekeeping, housekeeping, ignore, {...hints, category: 'device.added'}), false,
    'different device notification');
equal(isLowSpaceWarning(housekeeping, housekeeping, ['custom', 'ignore'], hints), false, 'action label is not an ID');
equal(isLowSpaceWarning(housekeeping, housekeeping, actions, hints), false, 'Examine without the Baobab hint');

const mounts = [{name: 'Filesystem root', path: '/'}, {name: 'Work Backup', path: '/run/media/alex/Work Backup'}];
const summary = 'Low Disk Space on “Work Backup”';
const body = 'The volume “Work Backup” has only 850 MB disk space remaining.';
equal(lowSpaceMount(summary, body, mounts), mounts[1].path, 'resolve GSD volume name');
equal(lowSpaceMount('Espace disque faible sur «Work Backup»', 'Le volume «Work Backup» est presque plein.', mounts),
    mounts[1].path, 'localized title and body');
equal(lowSpaceMount('Espace disque faible sur « Work Backup »', '', mounts, 'Espace disque faible sur « %s »'),
    mounts[1].path, 'installed translation with padded quotes');
equal(lowSpaceMount(summary, body, [{name: 'Work Backup', path: '/mnt/duplicate'}, ...mounts]), '/',
    'duplicate label falls back to root');
equal(lowSpaceMount(summary, body, mounts.slice(0, 1)), '/', 'unmounted volume falls back to root');
equal(lowSpaceMount('Low Disk Space', 'This computer has only 850 MB disk space remaining.', mounts), '/',
    'system warning falls back to root');
equal(lowSpaceMount('Low Disk Space', 'Open /run/media/alex/Work Backup', mounts), '/', 'arbitrary body path is ignored');

print('PASS low-space notification match and mount resolution');
