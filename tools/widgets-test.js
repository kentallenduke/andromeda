import Cairo from 'cairo';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {NotesModel, migrateWidgetItems} from '../lib/notesModel.js';
import {noteSurface, NOTE_COLORS} from '../lib/noteColors.js';
import {noteAttributes} from '../lib/notesRender.js';
import {DesktopStore} from '../lib/desktopStore.js';
import {deleteTree} from '../lib/desktopActions.js';
import {greeterDimensionsFit} from '../lib/greeterTheme.js';
import {addDays, dayStart, eventsOnDay, monthCells, sameDay} from '../lib/widgets/calendarData.js';
import {elapsedText, StopwatchState, TimerState, TimeDigits} from '../lib/widgets/clockState.js';
import {LocalFilesSource, fileRule, filesSource, localFolder, onThisDay, parseRecents} from '../lib/widgets/localFiles.js';
import {contactActions, contactLayout, contactRecord, contactTileLayout} from '../lib/widgets/contactsData.js';
import * as contactsData from '../lib/widgets/contactsData.js';
import {decodeImage, imagePixels} from '../lib/widgets/imageData.js';
import {pixbufFromImage} from '../lib/widgets/imagePixbuf.js';
import {BADGE_SHAPES} from '../lib/widgets/badgeShapes.js';
import {drawOpenWeek} from '../lib/widgets/emptyBadge.js';
import {CalendarAccounts, hasAddedCalendar} from '../lib/widgets/calendarAccounts.js';
import {coverRangeCrop, sampleDimensions} from '../lib/widgets/imageSizing.js';
import {writeArtFixture, writeMediaArtFixtures} from './probe/probe-ext/mediaArtFixture.js';
import {AlarmState, nextAlarmRing} from '../lib/widgets/alarmState.js';
import {singleLineText} from '../lib/widgets/text.js';

let checks = 0;
function assert(value, message) {
    if (!value)
        throw new Error(message);
    checks++;
}
for (const separator of ['\r\n', '\r', '\n', '\v', '\f', '\u0085', '\u2028', '\u2029']) {
    assert(singleLineText(`First \t${separator}\u00a0Second  line`) === 'First Second  line',
        `single-line display flattens ${JSON.stringify(separator)} and adjacent whitespace`);
}
assert(singleLineText('One\r\n \n\u2029\tTwo') === 'One Two', 'consecutive breaks produce one space');
assert(singleLineText('  Already on\t one line  ') === '  Already on\t one line  ' && singleLineText('') === '',
    'single-line display preserves horizontal spacing and empty strings');

{
    const ball = {type: 'widget', kind: 'bouncy-ball', w: 2, h: 2, col: 3, row: 2,
        config: {ballSize: 'large', ballColor: 'blue', extra: true}};
    const config = ball.config;
    assert(migrateWidgetItems([ball]) && ball.w === 1 && ball.h === 1 && ball.col === 3 && ball.row === 2 &&
        ball.config === config, 'restored ball cards become 1×1 without changing position or saved ball settings');
    assert(!migrateWidgetItems([ball]), 'fixed ball-card migration is idempotent');
}

// Rev 18/19: keypad models and wall-clock recurrence use real GLib timezone data.
{
    const digits = new TimeDigits();
    for (const key of ['1', '3', '0']) digits.key(key);
    assert(digits.timerText === '00h 01m 30s' && digits.duration(1) === 90000, 'timer digits fill from the right');
    digits.key('Backspace');
    assert(digits.timerText === '00h 00m 13s', 'Backspace removes the last keypad digit');
    for (const key of ['x', ':', '4', '5', '6', '7', '8']) digits.key(key);
    assert(digits.digits === '134567', 'non-digits are ignored and timer input stops at six digits');
    for (const [input, expected] of [['90', 90000], ['7500', 4500000], ['999999', 359999000], ['', 60000], ['0', 60000]]) {
        const entry = new TimeDigits();
        [...input].forEach(key => entry.key(key));
        assert(entry.duration(60000) === expected, `${input}: timer normalises, caps, or retains the previous duration`);
    }
    for (const [input, twelve, pm, expected] of [['2359', false, false, {hour: 23, minute: 59}],
        ['1230', true, false, {hour: 0, minute: 30}], ['1230', true, true, {hour: 12, minute: 30}],
        ['730', true, true, {hour: 19, minute: 30}], ['2500', false, false, null],
        ['1261', true, true, null], ['0', true, false, null], ['', false, false, null], ['0', false, false, {hour: 0, minute: 0}]]) {
        const entry = new TimeDigits(4);
        [...input].forEach(key => entry.key(key));
        assert(JSON.stringify(entry.alarm(twelve, pm)) === JSON.stringify(expected), `${input}/${twelve}/${pm}: alarm entry parses valid 12/24-hour time`);
    }
    const alarmDigits = new TimeDigits(4);
    [...'12345'].forEach(key => alarmDigits.key(key));
    assert(alarmDigits.alarmText === '12:34', 'alarm input caps at four digits and formats hh:mm');

    const ny = GLib.TimeZone.new_identifier('America/New_York'), la = GLib.TimeZone.new_identifier('America/Los_Angeles');
    const epoch = iso => GLib.DateTime.new_from_iso8601(iso, null).to_unix() * 1000;
    let now = epoch('2026-11-13T06:00:00-05:00'), zone = ny;
    const saved = {hour: 7, minute: 0, enabled: true, repeat: 'once', snoozeUntil: 0};
    let alarm = new AlarmState(saved, () => now, () => zone);
    assert(alarm.deadline === epoch('2026-11-13T07:00:00-05:00'), 'alarm schedules later today');
    assert(nextAlarmRing(saved, epoch('2026-11-13T08:00:00-05:00'), ny) === epoch('2026-11-14T07:00:00-05:00'),
        'a newly set past time schedules tomorrow');
    assert(nextAlarmRing({...saved, repeat: 'weekdays'}, epoch('2026-11-13T08:00:00-05:00'), ny) === epoch('2026-11-16T07:00:00-05:00'),
        'weekdays skip the weekend');
    assert(nextAlarmRing({...saved, hour: 2, minute: 30}, epoch('2027-03-14T00:00:00-05:00'), ny) === epoch('2027-03-14T03:00:00-04:00'),
        'spring-forward 02:30 moves to the next valid local time');
    zone = la; alarm.recompute();
    assert(alarm.deadline === epoch('2026-11-13T07:00:00-08:00'), 'timezone changes preserve the local alarm time');
    zone = ny; alarm.recompute(); now = alarm.deadline;
    assert(alarm.check() === 'ring' && alarm.enabled && alarm.ringing && alarm.deadline === null && alarm.check() === null,
        'once stays armed while ringing without scheduling a second ring');
    alarm.snooze();
    assert(alarm.enabled && alarm.deadline === now + 600000 && alarm.snapshot().snoozeUntil === now + 600000,
        'snooze persists an absolute ten-minute deadline');
    alarm = new AlarmState(alarm.snapshot(), () => now, () => zone);
    now = alarm.deadline;
    assert(alarm.check() === 'ring' && alarm.enabled && !alarm.snoozeUntil, 'snooze survives reconstruction and stays armed until stopped');
    alarm = new AlarmState({...saved, repeat: 'daily'}, () => now, () => zone);
    now = alarm.deadline;
    assert(alarm.check() === 'ring' && alarm.enabled && alarm.deadline === now + 86400000, 'daily alarm schedules the next local day');
    now = alarm.deadline + 60001;
    assert(alarm.check() === 'missed' && alarm.missed === now - 60001 && alarm.deadline > now,
        'a ring missed by more than one minute is not replayed');
    now = epoch('2027-03-13T07:00:00-05:00');
    alarm = new AlarmState({...saved, repeat: 'daily'}, () => now, () => zone);
    assert(alarm.deadline - now === 23 * 3600000, 'daily recurrence follows the local day across DST');
    now = epoch('2026-11-13T07:01:01-05:00');
    alarm = new AlarmState(saved, () => now, () => zone, epoch('2026-11-13T07:00:00-05:00'));
    assert(alarm.check() === 'missed' && !alarm.enabled, 'persisted pending deadline detects a one-shot missed during logout');
}

// Rev 9: migrate real small JSON stores, including the no-widget Quick note path.
{
    const directory = Gio.File.new_for_path(GLib.dir_make_tmp('andromeda-widget-notes-XXXXXX'));
    const file = directory.get_child('desktop.json');
    const legacy = {version: 1, items: [
        {id: 'battery-old', type: 'widget', kind: 'battery', col: 3, row: 2, w: 2, h: 2, config: {extra: true}},
        {id: 'note-old', type: 'widget', kind: 'note', col: 0, row: 0, w: 2, h: 1, config: {text: 'Original\nSecond line', extra: 7}},
        {id: 'note-extra', type: 'widget', kind: 'note', col: 5, row: 0, w: 2, h: 2, config: {text: 'Independent'}},
    ]};
    file.replace_contents(JSON.stringify(legacy), null, false, Gio.FileCreateFlags.NONE, null);
    const store = new DesktopStore(file);
    await store.load();
    const [battery, first, second] = store.items;
    assert(battery.config.presentation === 'rows' && battery.config.extra && battery.w === 2 && battery.h === 2 &&
        battery.col === 3 && battery.row === 2, 'ring migration retains its span, position and other config');
    assert(first.h === 2 && first.config.extra === 7 && store.noteText(first) === 'Original\nSecond line' &&
        first.config.noteId !== second.config.noteId, 'old note text migrates to independent records with other config intact');
    assert(!migrateWidgetItems(store.items), 'widget migration is idempotent');
    let notifications = 0;
    const unwatch = store.watchNotes(() => notifications++);
    store.updateNoteForItem({text: 'From Quick Settings'});
    assert(first.config.text === 'From Quick Settings' && store.noteText(second) === 'Independent' && notifications === 1,
        'Quick note still edits the first pinned note, without rebuilding the host or touching extra notes');
    const list = store.createNote(true);
    store.updateNote(list.id, {title: 'Shopping', text: 'Apples\n☑ Bread'});
    const [apple, bread] = list.checklist;
    assert(apple.text === 'Apples' && !apple.checked && bread.checked && store.notes.text(list.id) === '☐ Apples\n☑ Bread',
        'checklist parses text and serializes its real completion state');
    store.toggleNoteItem(list.id, apple.id);
    store.pinNote(first, list.id);
    assert(store.noteText() === '☑ Apples\n☑ Bread' && first.config.text === store.noteText(),
        'pinning a checklist updates the linked Quick note and config.text mirror');
    store.updateNoteForItem({text: 'Apples\nBread\nMilk'});
    assert(list.checklist[0].id === apple.id && list.checklist[0].checked && list.checklist[1].id === bread.id &&
        !list.checklist[2].checked, 'plain Quick note edits retain matching checklist ids and checks');
    store.updateNote(list.id, {isChecklist: false});
    assert(list.checklist === null && list.text === 'Apples\nBread\nMilk', 'converting a checklist preserves its content');
    store.items = [];
    store.changed();
    assert(store.noteText() === list.text, 'removing the last pinned widget keeps its Quick note record');
    const next = {id: 'new-widget', type: 'widget', kind: 'note', config: {pinned: true, locked: true}};
    store.items.push(next);
    store.changed();
    assert(next.config.noteId === list.id && store.noteText(next) === list.text, 'a new first widget adopts the retained Quick note');
    store.flush();
    const before = JSON.stringify(store.notes.notes);
    const restored = new DesktopStore(file);
    await restored.load();
    assert(JSON.stringify(restored.notes.notes) === before && restored.items[0].config.noteId === list.id &&
        restored.noteText() === list.text && restored.items[0].config.pinned && restored.items[0].config.locked,
        'ids, titles, bodies, lists, pin/lock and the Quick note link round trip without duplicate migration');
    restored.deleteNote(list.id);
    assert(!restored.notes.get(list.id) && restored.items[0].config.noteId !== list.id,
        'deleting a record repairs pinned and Quick note references');
    restored.flush(); store.flush(); unwatch();
    file.delete(null); directory.delete(null);
    const model = new NotesModel([{id: 'one', text: 'A'}, {id: 'one', text: 'B'}, null, {text: 'No id'}]);
    assert(model.notes.length === 1 && model.text('one') === 'A' && !model.remove('missing'),
        'malformed and duplicate records cannot overwrite an existing note');
}

// Civil month arithmetic and event boundaries, including leap years and DST.
{
    const leap = monthCells(new Date(2024, 1, 10), 1);
    assert(leap.length === 42 && leap[0].getDay() === 1 && leap.filter(date => date.getMonth() === 1).length === 29,
        'month grid has six complete locale-ordered weeks including leap day');
    assert(monthCells(new Date(2026, 10, 1), 0)[0].getDate() === 1, 'Sunday-start months have no spurious leading week');
    const start = dayStart(new Date(2026, 2, 8, 16));
    assert(addDays(start, 1).getHours() === 0 && addDays(start, 1).getDate() === 9 && sameDay(start, new Date(2026, 2, 8, 3)),
        'civil day addition retains midnight across DST');
    const events = [{summary: 'All day', allDay: true, date: start, end: addDays(start, 1)},
        {summary: 'Ends at midnight', date: addDays(start, -1), end: start},
        {summary: 'Spans midnight', date: new Date(2026, 2, 8, 23), end: new Date(2026, 2, 9, 2)}];
    assert(eventsOnDay(events, start).map(event => event.summary).join() === 'All day,Spans midnight' &&
        eventsOnDay(events, addDays(start, 1)).map(event => event.summary).join() === 'Spans midnight',
        'exclusive end dates put all-day and multi-day dots on the correct days');
}

// Rev 24: a Once alarm remains armed through repeated snoozes and retires only
// when its final ring is stopped; missed alarms still retire immediately.
{
    let now = 1000;
    const alarm = new AlarmState({hour: 7, minute: 0, enabled: true, repeat: 'once'},
        () => now, () => GLib.TimeZone.new_utc(), now);
    for (let ring = 0; ring < 3; ring++) {
        assert(alarm.check() === 'ring' && alarm.enabled && alarm.ringing && alarm.deadline === null,
            'Once has one active ring and stays armed for Snooze');
        assert(alarm.check() === null, 'clock updates cannot start another notification during a ring');
        if (ring < 2) {
            alarm.snooze();
            assert(alarm.enabled && !alarm.ringing && alarm.deadline === now + 600000, 'Snooze arms a ten-minute deadline');
            now = alarm.deadline;
        }
    }
    alarm.stop();
    assert(!alarm.enabled && !alarm.ringing && alarm.deadline === null && !alarm.snapshot().enabled,
        'Stop or notification dismissal retires the final Once ring');
}

{
    const excerpt = noteAttributes('Groceries', [{start: 0, end: 40, style: 'bold'}]).get_attributes()[0];
    assert(excerpt.start_index === 0 && excerpt.end_index === 9,
        'collection and QS excerpts clip a stored span at the displayed text boundary');
}

// State survives a fresh actor without persisting or scheduling on every tick.
{
    let now = 1000000;
    const clock = () => now;
    let sw = new StopwatchState({}, clock);
    sw.lap();
    assert(!sw.running && sw.value() === 0 && !sw.laps.length, 'idle stopwatch ignores lap');
    sw.toggle(); now += 1250; sw.lap(); now += 2750;
    assert(sw.value() === 4000 && sw.laps[0] === 1250, 'running stopwatch records elapsed lap');
    sw = new StopwatchState(JSON.parse(JSON.stringify(sw.snapshot())), clock);
    now += 2000;
    assert(sw.value() === 6000, 'stopwatch restoration includes time hidden or between actors');
    sw.toggle(); now += 10000;
    assert(!sw.running && sw.value() === 6000, 'pause freezes stopwatch');
    sw.toggle(); now += 4000; sw.toggle();
    assert(sw.value() === 10000, 'resume retains elapsed time');
    sw.reset();
    assert(sw.value() === 0 && !sw.running && !sw.laps.length, 'reset clears stopwatch and laps');
    let timer = new TimerState({}, clock);
    timer.setDuration(60000); timer.toggle(); now += 12000; timer.toggle();
    assert(!timer.running && timer.value() === 48000, 'timer pause keeps remaining duration');
    now += 5000; timer.toggle(); now += 8000;
    timer = new TimerState(JSON.parse(JSON.stringify(timer.snapshot())), clock);
    assert(timer.running && timer.value() === 40000, 'timer restoration retains its deadline');
    now += 50000;
    assert(timer.value() === 0 && timer.finish() && !timer.finish(), 'overdue timer finishes exactly once');
    timer = new TimerState(timer.snapshot(), clock);
    assert(timer.finished && !timer.finish(), 'restoration cannot repeat completion');
    timer.toggle();
    assert(timer.running && timer.value() === 60000, 'start after completion repeats last duration');
    timer.reset(); timer.setDuration(NaN);
    assert(timer.duration === 60000 && !timer.running, 'invalid duration keeps last duration');
    assert(elapsedText(999) === '00:00' && elapsedText(999, true) === '00:01' &&
        elapsedText(3600000) === '01:00:00' && elapsedText(360000000) === '100:00:00',
    'source chronometer formats mm:ss then hh:mm:ss; countdown rounds up');
}

{
    const luminance = value => {
        const channels = value.slice(1).match(/../g).slice(0, 3).map(v => parseInt(v, 16) / 255)
            .map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
        return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
    };
    const contrast = (a, b) => (Math.max(luminance(a), luminance(b)) + 0.05) /
        (Math.min(luminance(a), luminance(b)) + 0.05);
    for (const dark of [false, true]) {
        for (const color of NOTE_COLORS.filter(color => color.light)) {
            const surface = noteSurface(color.id, !dark);
            const fill = surface.match(/background-color: (#[\da-f]+);/)[1];
            const ink = surface.match(/ color: (#[\da-f]+);/)[1];
            assert(contrast(ink, fill) >= 4.5, `${color.id}/${dark}: custom note excerpt contrast is at least 4.5`);
        }
    }
}

{
    for (const count of [1, 2, 3, 4]) {
        for (const [width, height] of [[368, 80], [498.11, 80], [752, 176]]) {
            const l = contactLayout(width, height, count);
            assert(l.header.y + l.header.height / 2 === height / 2 && l.tiles.every((tile, i) =>
                tile.width === l.tiles[0].width && tile.y === 12 && tile.height === height - 24 &&
                tile.x + tile.width <= l.header.x - 12 + 1e-6 && (!i || Math.abs(tile.x - l.tiles[i - 1].x - tile.width - 8) < 1e-6)),
            `${count}: favorites have equal tiles and a centered chooser inside the padding`);
            for (const tile of l.tiles) {
                const person = contactTileLayout(tile.width, tile.height);
                assert(person.avatar.y >= 0 && person.name.y + person.name.height <= tile.height &&
                    Math.abs(person.avatar.y - (tile.height - person.name.y - person.name.height)) < 1e-6 &&
                    person.avatar.y + person.avatar.height + 4 === person.name.y,
                'each avatar/name pair is centered together with a four-pixel gap');
            }
        }
    }
}

{
    assert(!hasAddedCalendar(['birthdays', 'system-calendar'].map(uid => ({get_uid: () => uid}))) &&
        hasAddedCalendar([{get_uid: () => 'system-calendar'}, {get_uid: () => 'work'}]),
    'the calendars GNOME always has do not count as connected');
    const failing = new CalendarAccounts(() => Promise.reject(new Error('no EDS')));
    let notified = 0;
    const release = failing.ref(() => notified++);
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    assert(failing.connected === false && notified === 1, 'a missing Evolution Data Server counts as not connected');
    release();
    assert(!failing._settleId && !failing.settled, 'no settle timer runs without a calendar');
    let finish;
    const early = new CalendarAccounts(() => new Promise(resolve => { finish = resolve; }));
    early.ref(() => {})();
    let registries = 0;
    finish({default: {SourceRegistry: {new() { registries++; }}}});
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    assert(!registries && early.connected === null, 'a watcher released during the import never starts the registry');
    early.ref(() => notified++); early._set(true);
    assert(early._settleId && !early.settled, 'a found calendar starts one settle timer');
    early._stop();
    assert(!early._settleId && early.connected === true, 'release cancels the settle timer and keeps the answer');
}

{
    for (const light of [true, false]) {
        for (const shape of BADGE_SHAPES) {
            const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, 120, 100), cr = new Cairo.Context(surface);
            drawOpenWeek(cr, shape, 120, 100, light, () => cr.setSourceRGBA(0, 0, 0, 1));
            const [x1, , x2] = cr.clipExtents();
            assert(x1 >= -0.02 && x2 <= 1.02, `${shape.name}: the picture stays inside the badge`);
            cr.$dispose();
        }
    }
}

// Real GLib XBEL and EDS vCards without a contacts service.
{
    const bookmarks = new GLib.BookmarkFile();
    const visited = GLib.DateTime.new_from_iso8601('2026-11-11T09:00:00Z', null);
    for (const [uri, privateEntry, timestamp] of [['file:///one.txt', false, visited],
        ['file:///two.txt', false, visited.add_hours(1)], ['file:///private.txt', true, visited.add_hours(2)],
        ['https://example.com/remote.txt', false, visited.add_hours(3)]]) {
        bookmarks.set_mime_type(uri, 'text/plain');
        bookmarks.set_is_private(uri, privateEntry);
        bookmarks.set_visited_date_time(uri, timestamp);
        bookmarks.add_application(uri, 'andromeda-test', 'true %u');
    }
    assert(parseRecents(bookmarks.to_data()).map(entry => entry.uri).join() === 'file:///two.txt,file:///one.txt',
        'XBEL recents are local, non-private and ordered by visit time');
    assert(parseRecents('<xbel version="1.0"/>').length === 0, 'an empty XBEL file has a clear empty result');
    assert(localFolder('~/Pictures').get_path() === `${GLib.get_home_dir()}/Pictures` && localFolder('file:///home/test').get_path() === '/home/test',
        'folder configuration normalizes tilde and native file URIs');
    const records = [
        {name: 'Photo', mime: 'image/jpeg', modified: 10, date: +new Date(2024, 10, 11) / 1000},
        {name: 'PDF', mime: 'application/pdf', modified: 20, date: +new Date(2025, 10, 10) / 1000},
        {name: 'Folder', mime: 'inode/directory', directory: true, modified: 2, date: +new Date(2026, 10, 11) / 1000},
        {name: 'Leap day', mime: 'image/png', modified: 30, date: +new Date(2024, 1, 29) / 1000},
    ];
    assert(fileRule(records, 'images').map(record => record.name).join() === 'Folder,Leap day,Photo',
        'image rules preserve folder drill-down and order files by recency');
    assert(fileRule(records, 'documents').map(record => record.name).join() === 'Folder,PDF', 'document rules use MIME types');
    assert(onThisDay(records, new Date(2026, 10, 11)).map(record => record.name).join() === 'Photo',
        'On this day requires the same local month/day and an earlier year');
    assert(onThisDay(records, new Date(2028, 1, 29))[0].name === 'Leap day' && !onThisDay(records, new Date(2027, 1, 28)).length,
        'leap-day photos do not appear on February 28');
    const {default: EBookContacts} = await import('gi://EBookContacts?version=1.2');
    const card = EBookContacts.Contact.new_from_vcard('BEGIN:VCARD\nVERSION:3.0\nUID:person-1\nFN:Alex Rivera\n' +
        'EMAIL:alex@example.com\nTEL:+1 (555) 123-4567\nX-FOLKS-FAVOURITE:true\nPHOTO;ENCODING=b;TYPE=PNG:aGVsbG8=\nEND:VCARD');
    const contact = contactRecord(card, 'book-1');
    assert(contact.id === 'book-1:person-1' && contact.name === 'Alex Rivera' && contact.favorite && contact.avatar instanceof Gio.BytesIcon,
        'real EDS vCard extracts stable per-book identity, Folks favorite and embedded avatar');
    assert(contactActions(contact, () => null).length === 0, 'no contact actions appear without installed handlers');
    assert(contactActions(contact, scheme => scheme === 'mailto').map(action => action.uri).join() === 'mailto:alex%40example.com',
        'email action is escaped and requires a mailto handler');
    assert(contactActions(contact, () => true)[1].uri === 'tel:+15551234567', 'call action sanitizes a telephone number');
    const empty = contactRecord(EBookContacts.Contact.new_from_vcard('BEGIN:VCARD\nVERSION:3.0\nUID:x\nFN:Empty\nEND:VCARD'), 'b');
    assert(!empty.avatar && !empty.favorite && !contactActions(empty, () => true).length, 'missing avatar/addresses get honest fallback state');

    // Rev 28: real vCard birthdays and Folks-compatible stable identities.
    {
        for (const value of ['1990-11-14', '--11-14', '19901114']) {
            const parsed = contactRecord(EBookContacts.Contact.new_from_vcard(
                `BEGIN:VCARD\nVERSION:3.0\nUID:person-1\nFN:Jamie\nBDAY:${value}\nEND:VCARD`), 'book-1');
            assert(JSON.stringify(parsed.birthday) === JSON.stringify({month: 11, day: 14}), `${value}: BDAY month and day survive EDS parsing`);
            assert(parsed.sourceUid === 'book-1' && parsed.contactUid === 'person-1' &&
                parsed.individualId === 'db1f662f09b5ae4bf164ce3d3e9427f87b282a28',
            'known Folks EDS persona UID eds:book-1:person-1 hashes to its individual id');
        }
        assert(contactsData.contactIndividualId('book:one\\two', 'person:three\\four') === 'f1e4535d4ff21b1eeb029b693659ac968f3836b9',
            'Folks UID escaping doubles backslashes and escapes component colons before SHA-1');
        for (const invalid of ['', '2026-02-29', '1900-02-29', '2026-04-31', '--02-30', '--00-14', '--11-00',
            '--13-01', '0000-01-01', '20261132', '2026-1-14', '2026-11-14T12:00:00Z'])
            assert(contactsData.contactBirthday(invalid) === null, `${invalid}: malformed or impossible birthday is ignored`);
        for (const leap of ['2000-02-29', '--02-29', '20240229'])
            assert(contactsData.contactBirthday(leap).day === 29, 'valid leap birthdays retain February 29');
        const person = {phone: '+1 (555) #*123', email: 'a@example.com'};
        const actions = contactsData.individualContactActions;
        assert(actions(person, () => true).map(action => action.name).join() === 'Call,Message' &&
            actions(person, () => true)[1].uri === 'sms:+1555%23*123', 'phone contacts prefer call/message, sanitizing and escaping the same number');
        for (const scheme of ['tel', 'sms', 'mailto'])
            assert(actions(person, candidate => candidate === scheme).map(action => action.name).join() ===
                ({tel: 'Call', sms: 'Message', mailto: ''})[scheme], `${scheme}: phone actions require their own scheme handlers`);
        assert(actions({email: 'a@example.com'}, () => true)[0].uri === 'mailto:a%40example.com' &&
            !actions({email: 'a@example.com'}, () => false).length && !actions({}, () => true).length,
        'email-only contacts get one handled Email action; missing data or handlers get none');
        assert(contactActions(person, () => true).map(action => action.name).join() === 'Email,Call',
            'Favorite contacts retains its original Email/Call actions');
    }
}

{
    const directory = Gio.File.new_for_path(GLib.dir_make_tmp('andromeda-widget-files-XXXXXX'));
    const xbel = directory.get_child('recents.xbel');
    const textFile = directory.get_child('report.txt'), imageFile = directory.get_child('photo.png');
    const hiddenFile = directory.get_child('.private.txt'), alias = directory.get_child('linked.png'), album = directory.get_child('Album');
    try {
        textFile.replace_contents('Report', null, false, Gio.FileCreateFlags.NONE, null);
        imageFile.replace_contents('fake png; metadata only', null, false, Gio.FileCreateFlags.NONE, null);
        hiddenFile.replace_contents('hidden', null, false, Gio.FileCreateFlags.NONE, null);
        alias.make_symbolic_link(imageFile.get_path(), null);
        album.make_directory(null);
        const inside = album.get_child('inside.png');
        inside.replace_contents('another image metadata fixture', null, false, Gio.FileCreateFlags.NONE, null);
        const complete = source => new Promise((resolve, reject) => {
            const timeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 5000, () => { reject(new Error('file source timed out')); return GLib.SOURCE_REMOVE; });
            let release;
            const changed = () => {
                if (source.loading) return;
                GLib.source_remove(timeout);
                resolve(() => release());
            };
            release = source.ref(changed);
        });
        const source = new LocalFilesSource(directory.get_path());
        assert(!source._monitors.length && !source._cancellable, 'file source constructor performs no IO');
        const release = await complete(source);
        assert(source.records.length === 3 && source.records[0].directory && !source.records.some(record => record.name.startsWith('.') || record.name === 'linked.png'),
            'Gio directory enumeration excludes hidden/symlink files and preserves folders');
        // GIO only hands out inotify monitors while the user has inotify instances left;
        // on a machine that has run out (many nested shells) it polls or fails instead.
        let inotify = false;
        try {
            const probe = directory.monitor_directory(Gio.FileMonitorFlags.NONE, null);
            inotify = probe.constructor.$gtype.name === 'GInotifyFileMonitor';
            probe.cancel();
        } catch { /* no local file monitor type: inotify exhausted */ }
        if (inotify)
            assert(source._monitors.length === 2 && !source.error, 'a mapped source watches its folder and parent without polling');
        else
            print('widgets: SKIP folder-monitor check, inotify is exhausted on this machine (not a widget failure)');
        release(); release();
        assert(!source._monitors.length && !source._cancellable && !source._idle, 'last release cancels monitors/IO and is idempotent');
        const photos = new LocalFilesSource(directory.get_path(), {photos: true});
        const releasePhotos = await complete(photos);
        assert(photos.records.map(record => record.name).sort().join() === 'inside.png,photo.png', 'photo source reads nested local albums, with no symlink traversal');
        releasePhotos();
        const recent = new LocalFilesSource();
        const local = new GLib.BookmarkFile();
        for (const file of [textFile, directory.get_child('deleted.txt')]) {
            local.set_mime_type(file.get_uri(), 'text/plain'); local.add_application(file.get_uri(), 'test', 'true %u');
        }
        xbel.replace_contents(local.to_data(), null, false, Gio.FileCreateFlags.NONE, null);
        recent._start = function () { this._file = xbel; this.refresh(); };
        const releaseRecent = await complete(recent);
        assert(recent.records.length === 1 && recent.records[0].uri === textFile.get_uri(), 'real XBEL loading drops deleted entries after async metadata validation');
        releaseRecent();
        const recentRecords = recent.records, recentCallbacks = [];
        const unrefRecent = recent.ref(() => recentCallbacks.push([...recent.records]));
        assert(recent.records.length === 1 && recent.records === recentRecords && recentCallbacks[0]?.length === 1,
            'a stopped Recent source immediately reuses its records and its first callback is non-empty');
        const finishRecent = await complete(recent);
        finishRecent(); unrefRecent();
        xbel.replace_contents('<xbel version="1.0"/>', null, false, Gio.FileCreateFlags.NONE, null);
        const clearRecent = await complete(recent);
        assert(!recent.records.length, 'a completed empty Recent scan replaces the retained records');
        clearRecent();
        xbel.delete(null);
        const cancelled = new LocalFilesSource(directory.get_path());
        let changes = 0;
        const stop = cancelled.ref(() => changes++); stop();
        const before = changes;
        await new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 20, () => { resolve(); return GLib.SOURCE_REMOVE; }));
        assert(changes === before && !cancelled.records.length, 'late Gio completion cannot publish into an unmapped source');
        assert(filesSource(directory.get_path()) === filesSource(directory.get_path()), 'mapped consumers share the same folder source');
        const cached = filesSource(directory.get_path());
        const unref = await complete(cached), retained = cached.records;
        unref();
        assert(!cached._monitors.length && !cached._cancellable && !cached._idle && cached.records === retained,
            'last shared release retains only file data while stopping monitors, IO and debounce timers');
        textFile.delete(null);
        const restarted = filesSource(directory.get_path()), callbacks = [];
        assert(restarted !== cached && restarted.records.length === 3 && restarted.records === retained,
            'a new shared source is seeded with the last stopped records before it is referenced');
        const unrefRestarted = restarted.ref(() => callbacks.push([...restarted.records]));
        assert(restarted.loading && restarted.records === retained && callbacks[0]?.length === 3,
            'the first callback during a shared restart retains all records while the new scan loads');
        const finishRestarted = await complete(restarted);
        assert(restarted.records.length === 2 && !restarted.records.some(record => record.uri === textFile.get_uri()),
            'the completed background scan replaces cached files and removes deleted entries');
        finishRestarted(); unrefRestarted();
        assert(!filesSource(directory.get_path(), {photos: true}).records.length && !filesSource(album.get_path()).records.length,
            'stopped file records are isolated by folder and source options');
    } finally {
        await deleteTree(directory, null);
    }
}

{
    for (const [width, height, rect, outHeight] of [
        [5120, 2560, [0, 0, 5120, 2560], 200],
        [3000, 3000, [0, 513, 3000, 1974], 263],
        [30000, 400, [14600, 0, 800, 400], 200],
    ]) {
        const [crop, w, h] = coverRangeCrop(width, height, 304, 400, 200);
        assert(crop.join() === rect.join() && w === 400 && h === outHeight,
            `the ${width}×${height} source crops to ${rect} at 400×${outHeight}`);
    }
}

// Exercise the real image helper with temporary image fixtures.
{
    const directory = Gio.File.new_for_path(GLib.dir_make_tmp('andromeda-widget-image-XXXXXX'));
    try {
        const firstPixel = image => GLib.Bytes.new_from_bytes(image.bytes, 0, 3).get_data();
        const startsRed = image => {
            const [red, green] = firstPixel(image);
            return red === 255 && green === 0;
        };
        // Some builds route even XPM through glycin, which needs D-Bus outside this sandbox.
        const file = directory.get_child('photo.xpm');
        file.replace_contents(`/* XPM */\nstatic char *photo[] = {"40 20 1 1", "a c #ff0000",\n${
            Array.from({length: 20}, () => `"${'a'.repeat(40)}"`).join(',\n')}};`, null, false, Gio.FileCreateFlags.NONE, null);
        let nativeImage;
        try { nativeImage = await decodeImage(file, 8, new Gio.Cancellable()); } catch (error) {
            if (!/D-Bus error:.*Operation not permitted/su.test(error.message)) throw error;
            print('widgets: native image decode unavailable (glycin requires D-Bus access outside this sandbox)');
        }
        if (nativeImage)
            assert(nativeImage.width === 8 && nativeImage.height === 4 && startsRed(nativeImage),
                'real helper decodes a local image into bounded aspect-preserving raw pixels');
        const assertSize = (image, width, height) => assert(image.width === width && image.height === height,
            `expected ${width}×${height}, got ${image.width}×${image.height}`);
        const pixelBytes = (image, x, y) => {
            const offset = y * image.stride + x * (image.alpha ? 4 : 3);
            return GLib.Bytes.new_from_bytes(image.bytes, offset, 3).get_data();
        };
        const pixel = (image, x, y) => pixelBytes(image, x, y).join();
        const wideArt = directory.get_child('wide-art.png');
        const squareArt = directory.get_child('square-art.png');
        const regularArt = directory.get_child('regular-art.png');
        writeMediaArtFixtures(wideArt.get_path(), squareArt.get_path());
        writeArtFixture(regularArt.get_path(), 1280, 720, [
            [0, 0, 1280, 720, 0x000000ff],
            [0, 0, 16, 16, 0xff0000ff],
            [1264, 0, 16, 16, 0x00ff00ff],
            [0, 704, 16, 16, 0x0000ffff],
            [1264, 704, 16, 16, 0xffff00ff],
        ]);
        const red = '255,0,0', green = '0,255,0', blue = '0,0,255', yellow = '255,255,0';
        const assertPixels = (image, samples) => {
            for (const [x, y, color] of samples)
                assert(pixel(image, x, y) === color, `expected ${color} at ${x},${y}, got ${pixel(image, x, y)}`);
        };

        const tallArt = directory.get_child('tall-art.png');
        writeArtFixture(tallArt.get_path(), 1000, 5000, [
            [0, 0, 1000, 5000, 0xff0000ff],
            [0, 2187, 1000, 313, 0x00ff00ff],
            [0, 2500, 1000, 312, 0x0000ffff],
        ]);
        const checkTallCover = image => {
            assertSize(image, 2560, 1600);
            assertPixels(image, [[0, 0, green], [1280, 400, green], [1280, 1200, blue], [2559, 1599, blue]]);
        };
        const fixtureCases = [
            [wideArt, 400, 200, 304, 200, image => {
                assertPixels(image, [[2, 100, green], [45, 100, green], [51, 100, blue], [200, 100, blue],
                    [348, 100, blue], [354, 100, yellow], [397, 100, yellow], [200, 2, '255,255,255'], [200, 197, '0,0,0']]);
                assert(pixel(image, 0, 100) !== red && pixel(image, 399, 100) !== red, 'wide crop excludes red columns');
            }],
            ...[[668, 334, 507, 80], [800, 400, 608, 96]].map(([width, height, minWidth, edge]) =>
                [wideArt, width, height, minWidth, height, image =>
                    assertPixels(image, [[edge - 1, height / 2, green], [edge + 1, height / 2, blue],
                        [width - edge - 2, height / 2, blue], [width - edge + 1, height / 2, yellow]])]),
            [squareArt, 400, 200, 304, 263, image => {
                assertPixels(image, [[200, 2, green], [200, 28, green], [200, 35, blue], [200, 228, blue],
                    [200, 235, yellow], [200, 260, yellow]]);
                assert(pixel(image, 200, 0) !== red && pixel(image, 200, 262) !== red, 'square crop excludes red rows');
            }],
            [regularArt, 400, 200, 304, 225, image =>
                assertPixels(image, [[0, 0, red], [399, 0, green], [0, 224, blue], [399, 224, yellow]])],
        ];
        let nativeMedia = true;
        for (const [source, width, height, minWidth, outHeight, checkPixels] of fixtureCases) {
            const native = await decodeImage(source, width, new Gio.Cancellable(), {mode: 'cover-crop', height, minWidth})
                .catch(error => {
                    if (!/D-Bus error:.*Operation not permitted/su.test(error.message)) throw error;
                    return null;
                });
            if (!native) {
                nativeMedia = false;
                break;
            }
            assertSize(native, width, outHeight);
            checkPixels(native);
        }
        print(nativeMedia ? 'widgets: native media crop fixtures PASS'
            : 'widgets: native media crop fixtures unavailable (glycin requires D-Bus access outside this sandbox)');
        if (nativeMedia)
            checkTallCover(await decodeImage(tallArt, 2560, new Gio.Cancellable(), {mode: 'cover', height: 1600}));

        const largeSquare = directory.get_child('large-square.png');
        // A one-bit surface makes a 36 Mpx PNG with contrasting bands in a few KiB.
        const square = new Cairo.ImageSurface(Cairo.Format.A1, 6000, 6000);
        const cr = new Cairo.Context(square);
        cr.rectangle(0, 0, 6000, 1200);
        cr.rectangle(0, 4800, 6000, 1200);
        cr.fill();
        cr.$dispose();
        square.writeToPNG(largeSquare.get_path());
        const squareBytes = largeSquare.query_info('standard::size', Gio.FileQueryInfoFlags.NONE, null).get_size();
        assert(squareBytes < 8 * 1024 * 1024 && !greeterDimensionsFit(6000, 6000),
            'the large square fits in a media snapshot and exceeds greeter dimensions');
        const squareHasEdgeBands = image =>
            pixelBytes(image, 0, 0)[0] > 200 && pixelBytes(image, 0, 131)[0] < 20 && pixelBytes(image, 0, 262)[0] > 200;
        const nativeSquare = await decodeImage(largeSquare, 400, new Gio.Cancellable(), {mode: 'cover-crop', height: 200, minWidth: 304})
            .catch(error => {
                if (!/D-Bus error:.*Operation not permitted/su.test(error.message)) throw error;
                print('widgets: native 6000×6000 media crop unavailable (glycin requires D-Bus access outside this sandbox)');
                return null;
            });
        if (nativeSquare) {
            assertSize(nativeSquare, 400, 263);
            assert(squareHasEdgeBands(nativeSquare), 'the native square crop retains both edge bands');
            print('widgets: native 6000×6000 media crop PASS');
        }
        if (nativeImage) {
            const shrink = {shrink: true};
            const nativeSmall = await decodeImage(file, 80, new Gio.Cancellable(), shrink);
            const nativeLarge = await decodeImage(file, 8, new Gio.Cancellable(), shrink);
            assert(nativeSmall.width === 40 && nativeSmall.height === 20 && nativeLarge.width === 8 && nativeLarge.height === 4,
                'the real helper preserves small images and scales large ones in shrink mode');
            const metadata = await decodeImage(file, 1, new Gio.Cancellable(), {mode: 'info'});
            assert(metadata.recognized && metadata.width === 40 && metadata.height === 20,
                'the real helper reports the encoded image dimensions');
            const cover = await decodeImage(file, 1920, new Gio.Cancellable(), {mode: 'cover', height: 1080});
            assert(cover.width === 2160 && cover.height === 1080, 'the real helper scales a 2:1 source to cover 1920×1080');
            const rawCover = await decodeImage(file, 1920, new Gio.Cancellable(), {mode: 'cover', height: 1080, orient: false});
            assert(rawCover.width === cover.width && rawCover.height === cover.height && rawCover.bytes.equal(cover.bytes),
                'normal greeter covers keep the original uncropped raster and exact pixels');
            const png = await decodeImage(file, 1, new Gio.Cancellable(), {mode: 'png'});
            const roundTrip = await decodeImage(png, 40, new Gio.Cancellable(), {mode: 'box', height: -1, orient: false});
            assert(roundTrip.width === 40 && roundTrip.height === 20 &&
                startsRed(roundTrip), 'the real helper preserves the full-size image in its PNG reply');
        }
        const [sampleWidth, sampleHeight] = sampleDimensions(160, 90, 112);
        const exif = Gio.File.new_for_uri(import.meta.url).get_parent().resolve_relative_path('fixtures/exif-orientation-6.jpg');
        const exifDecode = (size, options) => decodeImage(exif, size, new Gio.Cancellable(), options);
        const exifBox = await exifDecode(400, {mode: 'box', height: 200}).catch(error => {
            if (!/D-Bus error:.*Operation not permitted/su.test(error.message)) throw error;
            return null;
        });
        if (exifBox) {
            assert(Math.abs(exifBox.width - 112.5) <= 1 && exifBox.height === 200,
                'an EXIF 90° JPEG fits the intended bounding box after rotation');
            const exifCover = await exifDecode(400, {mode: 'cover', height: 200});
            assert(exifCover.width === 400 && Math.abs(exifCover.height - 711) <= 1,
                'an EXIF 90° JPEG covers both target dimensions after rotation');
            const output = Gio.MemoryOutputStream.new_resizable();
            pixbufFromImage(exifCover).save_to_streamv(output, 'jpeg', ['quality'], ['92'], null);
            output.close(null);
            const {jpeg} = await exifDecode(400, {mode: 'cover-jpeg', height: 200});
            assert(jpeg.equal(output.steal_as_bytes()), 'the helper JPEG matches the former quality-92 export byte for byte');
            const exifCrop = await exifDecode(400, {mode: 'cover-crop', height: 200});
            assert(exifCrop.width === 400 && exifCrop.height === 200 &&
                pixelBytes(exifCrop, 0, 0)[0] > 200 && pixelBytes(exifCrop, 0, 199)[2] > 200,
            'the EXIF fixture is rotated and center-cropped');
            assertSize(await exifDecode(400), 225, 400);
            assertSize(await exifDecode(80, {mode: 'shrink'}), 45, 80);
            assertSize(await exifDecode(112, {mode: 'sample'}), sampleHeight, sampleWidth);
            assertSize(await exifDecode(1, {mode: 'info'}), 160, 90);
            const png = await exifDecode(1, {mode: 'png'});
            assertSize(await decodeImage(png, 160, new Gio.Cancellable(), {mode: 'box', height: -1, orient: false}), 160, 90);
        }
        let failed = false;
        try { imagePixels(new TextEncoder().encode('{"width":999999,"height":1,"stride":4,"alpha":true}\nxxxx')); } catch (_) { failed = true; }
        assert(failed, 'the Shell-side image transport rejects invalid pixel bounds');
        const bad = directory.get_child('bad.png');
        bad.replace_contents('not an image', null, false, Gio.FileCreateFlags.NONE, null);
        failed = false;
        try { await decodeImage(bad, 8, new Gio.Cancellable()); } catch (_) { failed = true; }
        assert(failed, 'corrupt images fail without returning content');
    } finally {
        await deleteTree(directory, null);
    }
}

print(`widgets: ${checks} checks passed`);
