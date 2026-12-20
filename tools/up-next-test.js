// Display-free helpers, including real local DST arithmetic.
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import {BADGE_SHAPES, badgeShape, traceBadge} from '../lib/widgets/badgeShapes.js';
import {countdown, isAllDay, nextTask, upNextEvent, upNextLayout} from '../lib/widgets/upNextData.js';
import {flightInfo} from '../lib/flightEvent.js';
import {NotesModel} from '../lib/notesModel.js';
import {singleLineText} from '../lib/widgets/text.js';

GLib.setenv('TZ', 'America/New_York', true);
let checks = 0;
function assert(value, message) {
    if (!value) throw new Error(message);
    checks++;
}
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const event = (start, end, allDay = false) => ({date: new Date(start), end: new Date(end), allDay});
assert(new Date('2026-03-08T00:00:00-05:00').getHours() === 0, 'DST fixtures use America/New_York local time');
for (const [start, end, now, expected, allDay = false] of [
    ['2026-11-15T10:00:00', '2026-11-15T11:00:00', '2026-11-14T10:00:00', {number: '1', unit: 'day'}],
    ['2026-11-16T10:00:00', '2026-11-16T11:00:00', '2026-11-14T23:59:00', {number: '2', unit: 'days'}],
    ['2026-11-15T00:01:00', '2026-11-15T01:00:00', '2026-11-14T23:59:00', {number: '1', unit: 'day'}],
    ['2026-11-14T11:00:00', '2026-11-14T12:00:00', '2026-11-14T10:00:00', {number: '1', unit: 'hr'}],
    ['2026-11-14T11:59:59', '2026-11-14T12:30:00', '2026-11-14T10:00:00', {number: '1', unit: 'hr'}],
    ['2026-11-14T12:59:59', '2026-11-14T14:00:00', '2026-11-14T10:00:00', {number: '2', unit: 'hrs'}],
    ['2026-11-14T10:59:59', '2026-11-14T12:00:00', '2026-11-14T10:00:00', {number: '1', unit: 'hr'}],
    ['2026-11-14T10:01:59', '2026-11-14T12:00:00', '2026-11-14T10:00:00', {number: '2', unit: 'min'}],
    ['2026-11-14T10:10:00', '2026-11-14T12:00:00', '2026-11-14T10:00:20', {number: '10', unit: 'min'}],
    ['2026-11-14T10:00:01', '2026-11-14T12:00:00', '2026-11-14T10:00:00', {number: '1', unit: 'min'}],
    ['2026-11-14T10:00:00', '2026-11-14T11:00:00', '2026-11-14T10:00:00', {number: 'Now', unit: ''}],
    ['2026-11-14T09:00:00', '2026-11-14T11:00:00', '2026-11-14T10:00:00', {number: 'Now', unit: ''}],
    ['2026-11-14T00:00:00', '2026-11-15T00:00:00', '2026-11-14T23:59:59', {number: 'Now', unit: ''}, true],
    ['2026-11-15T00:00:00', '2026-11-16T00:00:00', '2026-11-14T23:59:59', {number: '1', unit: 'day'}, true],
    ['2026-11-16T00:00:00', '2026-11-17T00:00:00', '2026-11-14T23:59:59', {number: '2', unit: 'days'}, true],
    ['2026-03-09T00:00:00-04:00', '2026-03-10T00:00:00-04:00', '2026-03-08T00:00:00-05:00', {number: '1', unit: 'day'}, true],
    ['2026-11-02T00:00:00-05:00', '2026-11-03T00:00:00-05:00', '2026-11-01T00:00:00-04:00', {number: '1', unit: 'day'}, true],
    ['2026-03-08T03:30:00-04:00', '2026-03-08T04:30:00-04:00', '2026-03-08T01:30:00-05:00', {number: '1', unit: 'hr'}],
    ['2026-11-01T01:30:00-05:00', '2026-11-01T02:30:00-05:00', '2026-11-01T01:30:00-04:00', {number: '1', unit: 'hr'}],
    ['2027-01-01T00:00:00', '2027-01-02T00:00:00', '2026-12-31T23:59:59', {number: '1', unit: 'day'}],
    ['2028-03-01T00:00:00', '2028-03-02T00:00:00', '2028-02-28T23:59:59', {number: '2', unit: 'days'}],
]) {
    assert(equal(countdown(event(start, end, allDay), new Date(now)), expected), `${start} from ${now}: ${JSON.stringify(expected)}`);
}
assert(countdown(null, new Date()) === null, 'no event uses the calendar badge');
// GNOME 51 events carry no allDay flag; EDS all-day events are midnight to midnight.
const shellEvent = (start, end) => ({date: new Date(start), end: new Date(end)});
const birthday = shellEvent('2026-11-14T00:00:00', '2026-11-15T00:00:00');
const offsite = shellEvent('2026-11-15T00:00:00', '2026-11-17T00:00:00');
const standup = shellEvent('2026-11-14T11:00:00', '2026-11-14T11:30:00');
const review = shellEvent('2026-11-14T09:30:00', '2026-11-14T10:30:00');
const gym = shellEvent('2026-11-15T09:00:00', '2026-11-15T10:00:00');
assert(isAllDay(birthday) && isAllDay(offsite) && isAllDay(event('2026-11-14T08:00:00', '2026-11-14T09:00:00', true)),
    'midnight-to-midnight events and flagged events are all day');
assert(!isAllDay(standup) && !isAllDay(shellEvent('2026-11-14T00:00:00', '2026-11-14T00:00:00')) &&
    !isAllDay(shellEvent('2026-11-14T00:00:00', '2026-11-14T12:00:00')) && !isAllDay(null), 'timed and empty events are not all day');
const at = time => new Date(`2026-11-14T${time}`);
assert(upNextEvent([birthday, standup, gym], at('10:00:00')) === standup, 'a timed event later today wins over a running all-day event');
assert(upNextEvent([birthday, review, standup], at('10:00:00')) === review, 'a timed event in progress wins over a running all-day event');
assert(upNextEvent([birthday, gym], at('10:00:00')) === birthday, 'with nothing timed left today the all-day event shows');
assert(upNextEvent([offsite, gym], at('10:00:00')) === offsite, 'an all-day event that has not started keeps its place');
assert(upNextEvent([standup, gym], at('10:00:00')) === standup && upNextEvent([], at('10:00:00')) === null, 'otherwise the first event');
let time = 0, serial = 0;
const model = new NotesModel([], () => ++time, () => `note-${++serial}`);
const older = model.create({checklist: [{text: 'Older task'}]});
const newer = model.create({checklist: [{text: 'Checked', checked: true}, {text: 'Reply to Sam'}, {text: 'Later'}]});
model.create({text: 'Plain notes are skipped'});
model.create({checklist: [{text: '   '}, {text: 'Done', checked: true}]});
const before = JSON.stringify(model.notes);
assert(equal(nextTask(model.notes), {noteId: newer.id, text: 'Reply to Sam'}), 'first unchecked item in the most recently updated actionable checklist');
assert(before === JSON.stringify(model.notes), 'task selection never sorts or edits the model in place');
model.toggle(newer.id, newer.checklist[1].id);
assert(nextTask(model.notes).text === 'Later', 'checking an item exposes the next unchecked item');
model.update(older.id, {title: 'Updated'});
assert(nextTask(model.notes).noteId === older.id, 'updating an older checklist moves it ahead');
assert(nextTask([]) === null && nextTask([{updated: 1, checklist: []}]) === null, 'no actionable checklist yields No tasks');
for (const [height, expected] of [[600, 2], [500, 2], [496, 2], [466, 2], [465, 1],
    [450, 1], [416, 1], [415, 0], [408, 0], [392, 0], [368, 0], [340, 0]]) {
    const layout = upNextLayout(320, height);
    assert(layout.rows.length === expected && (layout.recent.height > 0) === (expected > 0), 'drop second file, then Recent and first file');
    assert(Math.abs(layout.badge.height - Math.min(120, height - 222 - (expected ? 24 + expected * 50 : 0))) < 1e-6,
        'badge uses the remaining height after retained rows and fixed gaps');
}
const near = (a, b) => Math.abs(a - b) < 1e-6;
for (const width of [272, 320, 368]) {
    for (const height of [368, 460, 496, 624, 800]) {
        for (const files of [0, 1, 2]) {
            for (const actions of [2, 3]) {
                const layout = upNextLayout(width, height, files, actions);
                const boxes = [layout.header, layout.badge, layout.event, layout.task, layout.recent, ...layout.rows, ...layout.actions];
                assert(boxes.every(b => b.x >= 0 && b.y >= 0 && b.x + b.width <= width + 1e-6 && b.y + b.height <= height + 1e-6),
                    'all content stays within the card at compact and generous sizes');
                const overlap = (a, b) => a.width && a.height && b.width && b.height && a.x < b.x + b.width &&
                    b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
                assert(boxes.every((a, i) => boxes.slice(i + 1).every(b => !overlap(a, b))), 'rows, badge and actions never overlap');
                assert(layout.header.y === 12 && layout.actions.every(b => b.y + b.height === height - 12),
                    'header and actions stay pinned to their 12dp insets');
                const last = layout.rows.at(-1) ?? layout.task;
                const above = layout.badge.y - layout.header.y - layout.header.height;
                const below = layout.actions[0].y - last.y - last.height;
                assert(near(above, below) && above >= 8 - 1e-6,
                    'the middle block is centered between header and actions with at least 8dp clearance');
                assert(near(layout.event.y - layout.badge.y - layout.badge.height, 8) &&
                    near(layout.task.y - layout.event.y - layout.event.height, 6) && (!layout.rows.length ||
                        near(layout.recent.y - layout.task.y - layout.task.height, 6) &&
                        near(layout.rows[0].y - layout.recent.y - layout.recent.height, 6)) &&
                    layout.rows.slice(1).every((b, i) => near(b.y - layout.rows[i].y - layout.rows[i].height, 6)),
                'centering preserves every gap within the middle block');
            }
        }
    }
}
// Rev 32: both live-card content and outer 4x5 dimensions retain every row.
for (const [width, height] of [[392, 496], [408, 512]]) {
    const layout = upNextLayout(width, height);
    assert(layout.rows.length === 2 && layout.rows.every(box => box.height === 44) && layout.recent.height === 18,
        '4x5 shows both Recent pills with 44dp hit targets');
    assert(layout.badge.height >= 140 && near(layout.badge.height / width, 0.37) &&
        layout.header.height === 32 && layout.event.height === 36 && layout.task.height === 44 &&
        layout.actions.every(box => box.height === 56), 'default composition reserves a 37% badge and the revised control sizes');
    const last = layout.rows.at(-1);
    assert(near(layout.badge.y - layout.header.y - layout.header.height,
        layout.actions[0].y - last.y - last.height), '4x5 centers the complete middle block');
    assert(layout.actions.every(box => box.y + box.height === height - 12), '4x5 keeps the action row pinned');
}
// Test launch selection and argv handling without launching any application.
const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const source = new TextDecoder().decode(root.resolve_relative_path('lib/widgets/dashboard.js').load_contents(null)[1]);
const renderUpNext = new Function('upNextEvent', 'flightInfo', 'countdown', 'singleLineText', 'isAllDay', 'dateTime', 'timeFormat', 'nextTask',
    `return ({${source.match(/^    _render\(\) \{[\s\S]*?^    \}/mu)[0]}})._render;`)(
    upNextEvent, flightInfo, countdown, singleLineText, isAllDay,
    value => GLib.DateTime.new_from_unix_local(value / 1000), () => '%H:%M', nextTask);
const widget = {_alive: true, mapped: true, visible: true, _context: {}, _badge: {queue_repaint() {}}, _badgeIcon: {},
    _recent: {}, _fileButtons: [], _visibleFileRows: 0, _accounts: {connected: true, settled: true}, _eventTitle: {}, _eventTime: {}, _eventButton: {},
    _taskText: {}, _taskButton: {}, queue_relayout() {}};
const flight = {...shellEvent('2026-11-14T22:00:00', '2026-11-15T00:45:00'), summary: 'Flight to Denver (UA 1234)'};
for (const [instant, number, unit, line] of [
    ['2026-11-14T21:55:20', '5', 'min', '22:00'],
    ['2026-11-14T22:00:00', '2', 'hrs', 'Until landing'],
    ['2026-11-14T23:00:00', '1', 'hr', 'Until landing'],
    ['2026-11-14T23:59:20', '46', 'min', 'Until landing'],
    ['2026-11-15T00:30:20', '15', 'min', 'Until landing'],
    ['2026-11-15T00:44:59', '1', 'min', 'Until landing'],
    ['2026-11-15T00:45:00', null, null, 'for the next 7 days'],
]) {
    const now = new Date(instant);
    widget._state = {events: [flight].filter(event => event.end > now), now, available: true};
    renderUpNext.call(widget);
    const expected = number ? {number, unit} : null;
    assert(equal(widget._countdown, expected) && widget._eventTime.text === line && widget._eventTime.visible === !!line,
        `Up next flight at ${instant} shows ${JSON.stringify(expected)} and ${JSON.stringify(line)}`);
}
assert(countdown(flight, flight.end, true) === null, 'the landing countdown expires at the arrival instant');

const launches = [];
const documentApp = new Function('Gio', 'GLib', 'global',
    source.match(/export function newDocumentApp[\s\S]*?\n\}/u)[0].replace('export ', '') + '; return newDocumentApp;')({
    AppInfoCreateFlags: {NONE: 0}, AppInfo: {create_from_commandline(command, name) {
        return {launch: () => launches.push({argv: GLib.shell_parse_argv(command)[1], name})};
    }},
}, GLib, {create_app_launch_context: () => ({})});
for (const flatpak of [false, true]) {
    const id = flatpak ? 'org.libreoffice.LibreOffice.desktop' : 'libreoffice-writer.desktop';
    const exec = flatpak ? 'flatpak run --file-forwarding org.libreoffice.LibreOffice @@u %U @@' : 'libreoffice --writer %U';
    const launch = documentApp(app => app === id ? {get_string: () => exec} : null);
    launch();
    assert(equal(launches.at(-1).argv, flatpak ? ['flatpak', 'run', '--file-forwarding', 'org.libreoffice.LibreOffice', '--writer']
        : ['libreoffice', '--writer']), 'Writer preserves native/Flatpak Exec arguments and adds --writer exactly once');
}
const editor = documentApp(id => id === 'org.gnome.TextEditor.desktop' ? {
    list_actions: () => ['new-window'], launch_action: action => launches.push({action}),
} : null);
editor();
assert(launches.at(-1).action === 'new-window', 'Text Editor fallback uses its new-window action');
assert(documentApp(() => null) === null,
    'missing document apps hide the button');
assert(documentApp(id => id === 'org.gnome.TextEditor.desktop' ? {list_actions: () => []} : null) === null,
    'an editor without a new-window action is unavailable');
// Every shape stays in its unit square, starts where it ends, and clears the text it carries.
{
    assert(badgeShape().id === 'cookie9' && badgeShape({shape: 'gone'}).id === 'cookie9' && badgeShape({shape: 'arch'}).id === 'arch',
        'missing and unknown badge shapes fall back to the 9-sided cookie');
    assert(new Set(BADGE_SHAPES.map(shape => shape.id)).size === 18 && new Set(BADGE_SHAPES.map(shape => shape.name)).size === 18,
        'badge shape ids and names are unique');
    const contains = (points, x, y) => points.reduce((inside, [ax, ay], i) => {
        const [bx, by] = points.at(i - 1);
        return ay > y !== by > y && x < (bx - ax) * (y - ay) / (by - ay) + ax ? !inside : inside;
    }, false);
    // Centered text boxes in badge fractions: 'Now', then a two-digit number over its unit.
    const boxes = [[0, 0, 0.66, 0.22], [0, -0.07, 0.42, 0.22], [0, 0.2, 0.34, 0.14]];
    for (const shape of BADGE_SHAPES) {
        const points = [];
        let point;
        traceBadge({moveTo: (...to) => { point = to; }, closePath() {}, curveTo(x1, y1, x2, y2, x, y) {
            for (let i = 1; i <= 12; i++) {
                const t = i / 12, u = 1 - t;
                points.push([0, 1].map(k => u ** 3 * point[k] + 3 * u * u * t * [x1, y1][k] + 3 * u * t * t * [x2, y2][k] + t ** 3 * [x, y][k]));
            }
            point = [x, y];
        }}, shape, 0, 0, 1);
        assert(points.flat().every(value => Math.abs(value) <= 0.5001), `${shape.id}: the outline stays in the badge`);
        for (const [x, y, w, h] of boxes) {
            for (let i = 0; i <= 10; i++) {
                const dx = w * (i / 10 - 0.5), dy = h * (i / 10 - 0.5);
                assert([[dx, -h / 2], [dx, h / 2], [-w / 2, dy], [w / 2, dy]].every(([px, py]) => contains(points, x + px, y + py)),
                    `${shape.id}: the countdown text stays inside the shape`);
            }
        }
    }
}
print(`up-next: ${checks} checks passed`);
