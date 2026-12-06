// No display, D-Bus, Desktop directory or dconf: gjs -m tools/desktop-app-files-test.js
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';

import {appLauncherName, planAppFiles} from '../lib/desktopAppFiles.js';

let checks = 0;
function assert(value, message) {
    if (!value)
        throw new Error(message);
    checks++;
}
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// appLauncherName: cleanup, fallbacks, and collision suffixes.
assert(appLauncherName('Files', 'org.gnome.Nautilus.desktop', new Set()) === 'Files.desktop',
    'normal display name appends .desktop');
assert(appLauncherName('Audio/Video', 'org.example.Media.desktop', new Set()) === 'Audio-Video.desktop',
    'slashes become hyphens');
assert(appLauncherName('A/B/C', 'org.example.ABC.desktop') === 'A-B-C.desktop',
    'multiple slashes are replaced and taken is optional');
assert(appLauncherName('.hidden', 'org.example.Hidden.desktop', new Set()) === 'hidden.desktop',
    'a leading dot is stripped');
assert(appLauncherName('...dots', 'org.example.Dots.desktop', new Set()) === 'dots.desktop',
    'multiple leading dots are stripped');
assert(appLauncherName('  .. . Trimmed  ', 'org.example.Trim.desktop', new Set()) === 'Trimmed.desktop',
    'leading dots and surrounding whitespace are stripped');
assert(appLauncherName('', 'org.gnome.Nautilus.desktop', new Set()) === 'org.gnome.Nautilus.desktop',
    'empty display name falls back to the app id itself');
assert(appLauncherName('   ', 'org.gnome.Nautilus.desktop', new Set()) === 'org.gnome.Nautilus.desktop',
    'whitespace-only display name falls back to the app id');
assert(appLauncherName('...', 'org.gnome.Nautilus.desktop', new Set()) === 'org.gnome.Nautilus.desktop',
    'dot-only display name falls back to the app id');
assert(appLauncherName(null, 'org.example.App', new Set()) === 'org.example.App.desktop',
    'fallback id without .desktop still gets a .desktop suffix');
assert(appLauncherName('Files', 'org.gnome.Nautilus.desktop', new Set(['Files.desktop'])) === 'Files 2.desktop',
    'first collision adds " 2" before .desktop');
assert(appLauncherName('Files', 'org.gnome.Nautilus.desktop',
    new Set(['Files.desktop', 'Files 2.desktop'])) === 'Files 3.desktop',
'second collision adds " 3" before .desktop');
assert(appLauncherName('Files', 'org.gnome.Nautilus.desktop', ['files.desktop']) === 'Files.desktop',
    'collision checks are case-sensitive and accept any iterable');
assert(appLauncherName('', 'org.gnome.Nautilus.desktop',
    new Set(['org.gnome.Nautilus.desktop'])) === 'org.gnome.Nautilus 2.desktop',
'fallback app id collides with " 2" before .desktop');

// appLauncherName: 200-byte UTF-8 stem cap (ASCII and multi-byte) before collision suffixes.
{
    const encoder = new TextEncoder();
    const decoder = new TextDecoder('utf-8', {fatal: true});
    const byteLength = text => encoder.encode(text).length;

    const exactAscii = 'a'.repeat(200);
    assert(appLauncherName(exactAscii, 'org.example.Ascii.desktop', new Set()) === `${exactAscii}.desktop`,
        'a 200-byte ASCII stem is preserved verbatim');
    const longAscii = appLauncherName('a'.repeat(250), 'org.example.Ascii.desktop', new Set());
    assert(longAscii === `${exactAscii}.desktop` && byteLength(longAscii) === 208,
        'an overlong ASCII stem is capped at 200 bytes before .desktop');
    assert(appLauncherName('a'.repeat(250), 'org.example.Ascii.desktop', new Set([longAscii])) === `${exactAscii} 2.desktop`,
        'collision suffix is added after capping the stem to 200 bytes');
    assert(appLauncherName('', `${'b'.repeat(250)}.desktop`, new Set()) === `${'b'.repeat(200)}.desktop`,
        'an overlong fallback app id stem is also capped at 200 bytes');

    const twoByte = appLauncherName('é'.repeat(120), 'org.example.TwoByte.desktop', new Set());
    assert(twoByte === `${'é'.repeat(100)}.desktop` && byteLength(twoByte.slice(0, -'.desktop'.length)) === 200,
        '2-byte UTF-8 stem caps cleanly at 200 bytes');
    const twoByteOdd = appLauncherName(`a${'é'.repeat(100)}`, 'org.example.TwoByteOdd.desktop', new Set());
    assert(twoByteOdd === `a${'é'.repeat(99)}.desktop` && byteLength(twoByteOdd.slice(0, -'.desktop'.length)) === 199,
        '2-byte UTF-8 stem cuts on a character boundary without exceeding 200 bytes');

    const threeByte = appLauncherName('あ'.repeat(70), 'org.example.ThreeByte.desktop', new Set());
    assert(threeByte === `${'あ'.repeat(66)}.desktop` && byteLength(threeByte.slice(0, -'.desktop'.length)) === 198,
        '3-byte UTF-8 stem cuts on a character boundary at 198 bytes');
    assert(appLauncherName('あ'.repeat(70), 'org.example.ThreeByte.desktop', new Set([threeByte])) === `${'あ'.repeat(66)} 2.desktop`,
        'multi-byte capped stem still collides with " 2" before .desktop');

    const fourByte = appLauncherName('😀'.repeat(55), 'org.example.FourByte.desktop', new Set());
    assert(fourByte === `${'😀'.repeat(50)}.desktop` && byteLength(fourByte.slice(0, -'.desktop'.length)) === 200,
        '4-byte UTF-8 stem caps cleanly at 200 bytes without splitting surrogate pairs');
    const fourByteOffset = appLauncherName(`a${'😀'.repeat(50)}`, 'org.example.FourByteOffset.desktop', new Set());
    assert(fourByteOffset === `a${'😀'.repeat(49)}.desktop` &&
        byteLength(fourByteOffset.slice(0, -'.desktop'.length)) === 197 &&
        decoder.decode(encoder.encode(fourByteOffset)) === fourByteOffset,
    '4-byte UTF-8 stem with leading ASCII cuts on a full code-point boundary');
}

// planAppFiles: steady state.
assert(equal(planAppFiles({
    desktopIds: new Set(['a.desktop']),
    records: {'a.desktop': 'A.desktop'},
    backing: new Map([['a.desktop', ['A.desktop']]]),
    held: new Set(),
}), {write: [], forget: [], remove: [], adopt: [], rename: []}),
'matching desktop id, record, and backing file is a no-op');

// Rule 1: on desktop, backing file present -> rename record if different.
assert(equal(planAppFiles({
    desktopIds: ['a.desktop', 'b.desktop', 'c.desktop'],
    records: {'a.desktop': 'Old.desktop', 'c.desktop': 'Second.desktop'},
    backing: {
        'a.desktop': ['Renamed.desktop'],
        'b.desktop': ['Existing.desktop'],
        'c.desktop': ['Second.desktop', 'First.desktop'],
    },
    held: [],
}), {
    write: [],
    forget: [],
    remove: [],
    adopt: [],
    rename: [
        {id: 'a.desktop', name: 'Renamed.desktop'},
        {id: 'b.desktop', name: 'Existing.desktop'},
        {id: 'c.desktop', name: 'First.desktop'},
    ],
}), 'rule 1 renames records on disk rename, adopts unrecorded backing files, and picks first name in sort order');

// Rule 2: on desktop, no backing file, no record -> write (also migration).
assert(equal(planAppFiles({
    desktopIds: ['org.gnome.Andromeda.Settings.desktop', 'firefox.desktop'],
    records: {},
    backing: new Map(),
    held: new Set(),
}), {
    write: ['org.gnome.Andromeda.Settings.desktop', 'firefox.desktop'],
    forget: [],
    remove: [],
    adopt: [],
    rename: [],
}), 'rule 2 writes backing files for every unrecorded desktop app');

// Rule 3: on desktop, no backing file, record present before scan -> remove and forget.
assert(equal(planAppFiles({
    desktopIds: ['a.desktop'],
    records: {'a.desktop': 'A.desktop'},
    backing: new Map(),
    held: new Set(),
    scanRecords: {'a.desktop': 'A.desktop'},
}), {
    write: [],
    forget: ['a.desktop'],
    remove: ['a.desktop'],
    adopt: [],
    rename: [],
}), 'rule 3 removes the desktop icon and forgets the record when a pre-scan recorded file vanishes');

// Pre-scan snapshot: record added or changed mid-scan is never read as a deletion or rewritten.
assert(equal(planAppFiles({
    desktopIds: ['mid-write.desktop', 'mid-rename.desktop', 'deleted.desktop'],
    records: {
        'mid-write.desktop': 'MidWrite.desktop',
        'mid-rename.desktop': 'NewName.desktop',
        'deleted.desktop': 'Deleted.desktop',
    },
    backing: new Map(),
    held: new Set(),
    scanRecords: {
        'mid-rename.desktop': 'OldName.desktop',
        'deleted.desktop': 'Deleted.desktop',
    },
}), {
    write: [],
    forget: ['deleted.desktop'],
    remove: ['deleted.desktop'],
    adopt: [],
    rename: [],
}), 'pre-scan snapshot prevents mid-scan writes from triggering rule 3 or duplicate rule 2 writes');

// Rule 4: not on desktop, backing file present -> adopt (first in sort order).
assert(equal(planAppFiles({
    desktopIds: [],
    records: {'restored.desktop': 'Restored.desktop'},
    backing: new Map([
        ['restored.desktop', ['Restored.desktop']],
        ['copied.desktop', ['Copied 2.desktop', 'Copied.desktop']],
    ]),
    held: new Set(),
}), {
    write: [],
    forget: [],
    remove: [],
    adopt: [
        {id: 'restored.desktop', name: 'Restored.desktop'},
        {id: 'copied.desktop', name: 'Copied 2.desktop'},
    ],
    rename: [],
}), 'rule 4 adopts backing files not on the desktop, picking the first sorted name');

// Rule 5: not on desktop, no backing file, record present -> forget.
assert(equal(planAppFiles({
    desktopIds: [],
    records: {'gone.desktop': 'Gone.desktop'},
    backing: new Map(),
    held: new Set(),
}), {
    write: [],
    forget: ['gone.desktop'],
    remove: [],
    adopt: [],
    rename: [],
}), 'rule 5 forgets stale records for apps no longer on the desktop or on disk');

// Held names and ids are skipped by every rule.
assert(equal(planAppFiles({
    desktopIds: ['held-write.desktop', 'held-rename.desktop', 'held-remove.desktop'],
    records: {
        'held-rename.desktop': 'Old.desktop',
        'held-remove.desktop': 'Removing.desktop',
        'held-forget.desktop': 'Trashing.desktop',
    },
    backing: new Map([
        ['held-rename.desktop', ['New.desktop']],
        ['held-adopt-by-file.desktop', ['Restoring.desktop']],
        ['held-adopt-by-id.desktop', ['Writing.desktop']],
        ['held-multi.desktop', ['Alpha.desktop', 'HeldSecond.desktop']],
    ]),
    held: new Set([
        'held-write.desktop',
        'New.desktop',
        'Removing.desktop',
        'Trashing.desktop',
        'Restoring.desktop',
        'held-adopt-by-id.desktop',
        'HeldSecond.desktop',
    ]),
}), {write: [], forget: [], remove: [], adopt: [], rename: []}),
'held ids and filenames are skipped across every rule');

// Combined pass with immutability check.
{
    const desktopIds = new Set(['same.desktop', 'renamed.desktop', 'new.desktop', 'deleted.desktop', 'mid.desktop', 'busy.desktop']);
    const records = {
        'same.desktop': 'Same.desktop',
        'renamed.desktop': 'Before.desktop',
        'deleted.desktop': 'Deleted.desktop',
        'mid.desktop': 'Mid.desktop',
        'stale.desktop': 'Stale.desktop',
    };
    const scanRecords = {
        'same.desktop': 'Same.desktop',
        'renamed.desktop': 'Before.desktop',
        'deleted.desktop': 'Deleted.desktop',
        'stale.desktop': 'Stale.desktop',
    };
    const backing = new Map([
        ['same.desktop', ['Same.desktop']],
        ['renamed.desktop', ['After.desktop']],
        ['adopted.desktop', ['Adopted.desktop']],
    ]);
    const held = new Set(['busy.desktop']);
    const before = JSON.stringify({desktopIds: [...desktopIds], records, scanRecords, backing: [...backing], held: [...held]});
    const plan = planAppFiles({desktopIds, records, backing, held, scanRecords});
    assert(equal(plan, {
        write: ['new.desktop'],
        forget: ['deleted.desktop', 'stale.desktop'],
        remove: ['deleted.desktop'],
        adopt: [{id: 'adopted.desktop', name: 'Adopted.desktop'}],
        rename: [{id: 'renamed.desktop', name: 'After.desktop'}],
    }), 'combined pass produces all five rule actions cleanly');
    assert(JSON.stringify({desktopIds: [...desktopIds], records, scanRecords, backing: [...backing], held: [...held]}) === before,
        'planAppFiles does not mutate its inputs');
}

// KeyFile round-trip: preserve comments/translations and attach X-Andromeda-App-Id.
const fixture = Gio.File.new_for_path(GLib.dir_make_tmp('andromeda-app-files-test-XXXXXX'));
const source = fixture.get_child('source.desktop');
try {
    const original = '# App comment\n[Desktop Entry]\nType=Application\nName=Files\nName[fr]=Fichiers\nExec=nautilus\n';
    source.replace_contents(original, null, false, Gio.FileCreateFlags.NONE, null);
    const [, raw] = source.load_contents(null);
    const keyfile = new GLib.KeyFile();
    keyfile.load_from_data(new TextDecoder().decode(raw), raw.length,
        GLib.KeyFileFlags.KEEP_COMMENTS | GLib.KeyFileFlags.KEEP_TRANSLATIONS);
    keyfile.set_string('Desktop Entry', 'X-Andromeda-App-Id', 'org.gnome.Nautilus.desktop');
    const [text] = keyfile.to_data();
    assert(text.includes('# App comment') && text.includes('Name[fr]=Fichiers'),
        'backing keyfile preserves comments and translations');
    const parsed = new GLib.KeyFile();
    const encoded = new TextEncoder().encode(text);
    parsed.load_from_data(text, encoded.length, GLib.KeyFileFlags.NONE);
    const appInfo = GioUnix.DesktopAppInfo.new_from_keyfile(parsed);
    assert(appInfo.get_string('X-Andromeda-App-Id') === 'org.gnome.Nautilus.desktop',
        'backing DesktopAppInfo exposes X-Andromeda-App-Id');
} finally {
    if (source.query_exists(null))
        source.delete(null);
    if (fixture.query_exists(null))
        fixture.delete(null);
}

print(`desktop-app-files: ${checks} checks passed`);
