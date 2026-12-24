import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';

import {dateFromDay, fittingReminderRows, nextOccurrence, reminderView, remindersModel, setTaskCompletion,
    taskIcal, taskOccurrence, taskRecord} from '../lib/widgets/remindersData.js';
import {RemindersSource} from '../lib/widgets/remindersSource.js';
import {breakState, chartParts, dayTotals, dialTextScale, fitRows, screenTimeState, screenTimeView,
    sideBySideBreaks} from '../lib/widgets/screenTimeData.js';

import {HTTP_LIMIT, HttpFetch, webUri} from '../lib/httpFetch.js';
import {Wikipedia} from '../lib/wikipedia.js';
import {decodeNewsFeed, fittingNewsRows, googleNewsAddress, newsConfig, newsView, parseNewsFeed, relativeAge} from '../lib/widgets/newsData.js';
import {NewsSource} from '../lib/widgets/newsSource.js';
import {CLOSED_REFRESH, financeAddress, fittingStockRows, layoutStockTile, MINUTE, OPEN_REFRESH,
    searchStocks, stockAddress, stockChange, StockCredits, stockError, stockQuote, stockRecord, stockSeries,
    stockSession, stockStatus, stocksConfig, stocksView} from '../lib/widgets/stocksData.js';
import {StocksSource} from '../lib/widgets/stocksSource.js';
import {buildScheme} from '../lib/greeterScheme.js';

let checks = 0;
function equal(actual, expected, message) {
    if (JSON.stringify(actual) !== JSON.stringify(expected))
        throw new Error(`${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    checks++;
}

const utc = GLib.TimeZone.new_utc(), eastern = GLib.TimeZone.new_identifier('America/New_York');
const ts = value => Date.parse(value) / 1000;
const enter = value => ({oldState: 0, newState: 1, wallTimeSecs: ts(value)});
const leave = value => ({oldState: 1, newState: 0, wallTimeSecs: ts(value)});
const totals = (history, now, timezone = utc) => dayTotals(history, ts(now), timezone).map(day => day.seconds / 3600);

const midnight = [enter('2026-12-21T22:00:00Z'), leave('2026-12-22T02:00:00Z')];
equal(totals(midnight, '2026-12-22T10:00:00Z'), [0, 0, 0, 0, 0, 2, 2], 'split at local midnight');
equal(totals(midnight, '2026-12-22T10:00:00Z', eastern), [0, 0, 0, 0, 0, 4, 0], 'midnight follows the supplied timezone');
equal(totals([enter('2026-03-08T00:00:00-05:00'), leave('2026-03-09T00:00:00-04:00')],
    '2026-03-09T11:00:00Z', eastern), [0, 0, 0, 0, 0, 23, 0], 'spring DST day has 23 hours');
equal(totals([enter('2026-11-01T00:00:00-04:00'), leave('2026-11-02T00:00:00-05:00')],
    '2026-11-02T11:00:00Z', eastern), [0, 0, 0, 0, 0, 25, 0], 'fall DST day has 25 hours');
equal(totals([enter('2026-12-20T20:00:00Z')], '2026-12-22T03:00:00Z'),
    [0, 0, 0, 0, 4, 24, 3], 'open stretch counts up to now and can fill a 24-hour day');
equal(totals([enter('2026-12-22T08:00:00Z'), leave('2026-12-22T07:00:00Z'),
    enter('2026-12-22T09:00:00Z'), leave('2026-12-22T10:00:00Z')], '2026-12-22T12:00:00Z'),
[0, 0, 0, 0, 0, 0, 1], 'a backwards clock cannot subtract from another stretch');
equal(totals([enter('2026-12-22T10:00:00Z')], '2026-12-22T09:00:00Z'),
    [0, 0, 0, 0, 0, 0, 0], 'open stretches also tolerate a backwards clock');
equal(totals([], '2026-12-22T12:00:00Z'), [0, 0, 0, 0, 0, 0, 0], 'empty history');
equal(totals([enter('2026-12-22T08:00:00Z'), leave('2026-12-22T11:00:00Z'),
    enter('2026-12-22T09:00:00Z'), leave('2026-12-22T12:00:00Z')], '2026-12-22T13:00:00Z'),
[0, 0, 0, 0, 0, 0, 4], 'overlapping stretches after a clock change count once');

const input = {transitions: midnight, historyEnabled: true, limitEnabled: true, limitSeconds: 7200,
    now: ts('2026-12-22T12:00:00Z'), timezone: utc};
const reached = screenTimeState(input);
equal([reached.time, reached.fraction, reached.reached, reached.left, reached.compactLeft, reached.limitLabel],
    ['2:00', 1, true, 'Limit reached', 'Limit reached', '2 hr limit'], 'limit reached at equality');
const under = screenTimeState({...input, limitSeconds: 28800});
equal([under.scale, under.left, under.compactLeft, under.ofLimit, under.averageLabel],
    [28800, '6 hr left', '6:00 left', 'of 8 hr', 'Daily average 2 hr'], 'limit scale, remaining time, and nonzero-day average');
const unlimited = screenTimeState({...input, limitEnabled: false});
equal([unlimited.limit, unlimited.scale, unlimited.left, unlimited.fraction],
    [null, 7200, '', null], 'no limit uses the longest day');
const longDay = screenTimeState({...input, transitions: [enter('2026-12-21T00:00:00Z'), leave('2026-12-22T00:00:00Z')]});
equal([longDay.scale, longDay.averageLabel], [86400, 'Daily average 24 hr'], 'a full day can exceed the chart limit');
const empty = screenTimeState({...input, transitions: [], limitEnabled: false});
equal([empty.scale, empty.averageLabel], [0, ''], 'empty history has no chart maximum or average');
equal(screenTimeState({...input, historyEnabled: false}).action, 'Turn on', 'history disabled');
equal(screenTimeState({...input, transitions: undefined}).message, "Screen time isn't available", 'missing stock data');

const breaks = breakState(['movement', 'unsupported', 'eyesight'], {
    eyesight: {due: 60, interval: 1800, taking: true},
    movement: {due: 1320, interval: 2640},
}, 60);
equal(breaks.rows.map(({type, fraction, text, pillText}) => [type, fraction, text, pillText]),
    [['eyesight', 0, 'On break', 'On break'], ['movement', 1260 / 2640, '21 min', 'In 21 min']],
    'each selected break uses its own timer');
equal(breakState([], {}, 0).action, 'Set up', 'breaks disabled');
equal(breakState(['movement'], {}, 0).rows, [], 'break timing missing');

equal(screenTimeView({w: 2, h: 2}, 3600), 'ring', 'compact limit ring');
equal(screenTimeView({w: 2, h: 2}, null), 'week', 'compact week without a limit');
equal(screenTimeView({w: 4, h: 2}, null), 'wide', 'wide chart');
equal(screenTimeView({w: 4, h: 3}, 3600), 'detail', 'tall chart and pills');
const title = {width: 90, height: 30}, tooWide = {width: 160, height: 20}, row = {width: 100, height: 24};
equal(fitRows([title, tooWide, row, row], 144, 70, 10), [title, row], 'drop rows by measured height and width');
equal(dialTextScale([title, row], 148), 1, 'dial text fits inside the ring');
equal(dialTextScale([tooWide, row], 148) < 0.8, true, 'oversize ring text needs another layout');
equal(chartParts({view: 'detail', days: Array(7).fill({width: 24, height: 16}), limit: {width: 100, height: 18},
    width: 330, height: 140, scale: 1}), {dayNames: true, dayHeight: 16, limitLabel: true, barHeight: 100},
'the tall chart reserves measured space for day names and the limit label');
equal(sideBySideBreaks({w: 3}, [tooWide, row], 260, 60, 12), false, 'break rows stack when wide text needs more space');

const now = GLib.DateTime.new(eastern, 2026, 12, 23, 12, 0, 0);
const date = dateFromDay('20261223');
equal(dateFromDay('20260230'), null, 'a day must exist on the calendar');
equal(reminderView({w: 2, h: 2}), 'today', 'compact reminders view');
equal(reminderView({w: 4, h: 2}), 'wide', 'wide reminders view');
equal(reminderView({w: 3, h: 3}), 'grouped', 'grouped reminders view');
equal(fittingReminderRows([36, 42, 36], 90, 6), 2, 'fit only whole rows at their measured heights');
equal(fittingReminderRows([42, 42, 36], 89, 6), 1, 'drop a row that grows with text');
const titleText = 'Collect <parcel>, then; bring a \\bag\nEND:VTODO';
const allDayIcal = taskIcal({title: titleText, date}, {uid: '123', now});
equal(allDayIcal.includes('DUE;VALUE=DATE:20261223'), true, 'an all-day task uses a floating date');
equal(allDayIcal.includes('SUMMARY:Collect <parcel>\\, then\\; bring a \\\\bag\\nEND:VTODO'), true, 'escape new task text');
const timedIcal = taskIcal({title: 'Collect parcel', date, time: {hour: 14, minute: 5}}, {uid: '123', now});
equal(timedIcal.includes('DUE:20261223T190500Z'), true, 'new task time is converted to UTC');
equal(timedIcal.includes('ACTION:DISPLAY\r\nTRIGGER;VALUE=DATE-TIME:20261223T190500Z'), true, 'alarm fires at the due time');

let ICal, ECal;
try {
    ({default: ICal} = await import('gi://ICalGLib?version=3.0'));
    ({default: ECal} = await import('gi://ECal?version=2.0'));
} catch { print('daily-widgets-test: skipping libical fixtures because optional EDS typelibs are absent'); }

if (ICal && ECal) {
    const component = (uid, ...props) => ICal.Component.new_from_string(
        ['BEGIN:VTODO', `UID:${uid}`, `SUMMARY:${uid}`, ...props, 'END:VTODO', ''].join('\r\n'));
    const due = component('floating date', 'DUE;VALUE=DATE:20261223');
    const zoned = component('zoned', 'DUE;TZID=Asia/Tokyo:20261224T100000');
    const records = [
        due, zoned, component('late', 'DUE:20261223T020000Z'),
        component('floating time', 'DUE:20261223T133000'), component('past time', 'DUE:20261223T093000'),
        component('tomorrow', 'DUE;VALUE=DATE:20261224'),
        component('later', 'DUE;VALUE=DATE:20261228'),
        component('no date'), component('done yesterday', 'STATUS:COMPLETED', 'COMPLETED:20261223T025000Z'),
        component('done today', 'STATUS:COMPLETED', 'COMPLETED:20261223T050000Z', 'DUE;VALUE=DATE:20261223'),
    ].map(task => taskRecord(task, 'test', ICal));
    const model = remindersModel(records, now);
    equal(model.rows.map(({title, group}) => [title, group]), [
        ['late', 'Overdue'], ['past time', 'Overdue'], ['done today', 'Today'], ['floating date', 'Today'], ['floating time', 'Today'],
        ['zoned', 'Today'], ['tomorrow', 'Tomorrow'], ['later', 'Mon, Dec 28'], ['no date', 'No date'],
    ], 'group dates in local time and show only today’s completions');
    equal([model.dueCount, model.doneCount, model.nextLabel], [5, 1, 'Next one tomorrow'], 'badge, done count and next day');
    const oldTasks = Array.from({length: 600}, (_, i) => ({...records.at(-1), id: String(i), completed: {day: '20261222'}}));
    equal(remindersModel([...records, ...oldTasks], now).rows.length, model.rows.length,
        'historic completions never enter the row model');
    equal(remindersModel(records, now.add_days(1)).doneCount, 0, 'completed tasks expire at local midnight');
    equal(remindersModel(records, now.to_timezone(utc)).rows.find(item => item.title === 'zoned').day, '20261224',
        'a timed due date switches days with the display zone');
    equal(remindersModel(records, now.to_timezone(GLib.TimeZone.new_identifier('America/Los_Angeles')))
        .rows.find(item => item.title === 'floating date').day, '20261223', 'DATE keeps its calendar day west of UTC');
    equal(remindersModel(records, now.to_timezone(GLib.TimeZone.new_identifier('Asia/Tokyo')))
        .rows.find(item => item.title === 'floating date').day, '20261223', 'DATE keeps its calendar day east of UTC');
    equal(ICal.Component.new_from_string(allDayIcal).get_summary(), titleText, 'escaped title round trips as plain text');

    const recurring = component('series', 'DTSTART;VALUE=DATE:20261223', 'DUE;VALUE=DATE:20261224', 'RRULE:FREQ=DAILY;COUNT=4',
        'EXDATE;VALUE=DATE:20261224', 'X-FIXTURE-PROPERTY:keep me', 'BEGIN:VALARM', 'TRIGGER:-PT5M', 'ACTION:DISPLAY',
        'DESCRIPTION:Keep this alarm', 'END:VALARM');
    const occurrence = nextOccurrence(recurring, ICal, new Set(['20261223']));
    equal(occurrence.as_ical_string(), '20261225', 'detached and excluded recurrences are skipped');
    const instance = taskOccurrence(recurring, occurrence, ICal);
    equal(ECal.util_component_get_recurid_as_string(instance), '20261225', 'single occurrence gets a recurrence ID');
    equal(instance.get_due().as_ical_string(), '20261226', 'recurrence keeps the offset between DTSTART and DUE');
    setTaskCompletion(instance, true, now, ICal);
    const changed = instance.as_ical_string();
    equal(['RRULE:FREQ=DAILY;COUNT=4', 'X-FIXTURE-PROPERTY:keep me', 'BEGIN:VALARM', 'STATUS:COMPLETED',
        'COMPLETED:20261223T170000Z', 'PERCENT-COMPLETE:100'].every(line => changed.includes(line)), true,
    'completion preserves recurrence, alarms and unknown properties');
    setTaskCompletion(instance, false, now, ICal);
    equal([taskRecord(instance, 'test', ICal).done, instance.as_ical_string().includes('COMPLETED:')], [false, false],
        'reopening removes completion and resets status');
    equal(ECal.util_component_get_recurid_as_string(recurring), null, 'the master remains untouched');

    class Signals {
        constructor() { this.handlers = new Map(); }
        connect(name, cb) {
            const id = Symbol(name);
            this.handlers.set(id, [name, cb]);
            return id;
        }
        disconnect(id) { this.handlers.delete(id); }
        emit(name, ...args) {
            for (const [signal, cb] of this.handlers.values()) {
                if (signal === name)
                    cb(this, ...args);
            }
        }
    }
    const waitFor = async predicate => {
        for (let i = 0; i < 50 && !predicate(); i++) {
            await new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 2, () => {
                resolve();
                return GLib.SOURCE_REMOVE;
            }));
        }
        return predicate();
    };
    const view = new Signals(), client = new Signals(), registry = new Signals();
    const savedTasks = new Map();
    let stopped = 0, disposed = 0, writes = 0, failures = 0, finishWrite;
    view.start = () => {
        view.emit('objects-added', [due, recurring]);
        view.emit('complete', null);
    };
    view.stop = () => { stopped++; };
    view.run_dispose = client.run_dispose = () => { disposed++; };
    client.is_readonly = () => false;
    client.get_view = (_query, _cancel, cb) => cb(client, view);
    client.get_view_finish = result => [true, result];
    client.get_object = (_uid, rid, _cancel, cb) => cb(client, savedTasks.get(rid) ?? due);
    client.get_object_finish = result => [true, result];
    client.get_objects_for_uid = (_uid, _cancel, cb) => cb(client, [{get_icalcomponent: () => recurring}]);
    client.get_objects_for_uid_finish = result => [true, result];
    client.modify_object = (task, mode, _flags, _cancel, cb) => {
        writes++;
        equal(mode, ECal.ObjModType.THIS, 'write only this occurrence');
        finishWrite = success => {
            if (success) {
                savedTasks.set(ECal.util_component_get_recurid_as_string(task), task);
                view.emit('objects-modified', [task]);
            }
            cb(client, {task, success});
        };
    };
    client.modify_object_finish = result => result.success;
    const local = {uid: 'system-task-list', display_name: 'Personal',
        get_extension: () => ({get_backend_name: () => 'local'})};
    registry.list_enabled = () => [local];
    const source = new RemindersSource({registry: async () => registry, now: () => now,
        load: async () => [{default: {SOURCE_EXTENSION_TASK_LIST: 'Task List'}},
            {default: {util_component_get_recurid_as_string: ECal.util_component_get_recurid_as_string,
                util_component_has_recurrences: ECal.util_component_has_recurrences, ObjModType: ECal.ObjModType,
                OperationFlags: ECal.OperationFlags, ClientSourceType: ECal.ClientSourceType,
                Client: {connect: (_source, _type, _wait, _cancel, cb) => cb(null, client), connect_finish: result => result}}},
            {default: ICal}]});
    const releaseDead = source.ref(() => {});
    equal(await waitFor(() => source.lists.length > 0), true, 'a list opens before its service fails');
    client.emit('backend-died');
    equal(await waitFor(() => source.lists.length === 0), true, 'a failed list leaves the widget');
    registry.emit('source-changed', local);
    equal(source._session.lists.get(local.uid).closed, true, 'an account change does not reopen a failed list early');
    source._minute(source._session);
    equal(await waitFor(() => source.lists.length > 0), true, 'a failed list comes back while the widget stays visible');
    equal(source._session.lists.get(local.uid).tries, 0, 'a list that loads again starts over');
    client.emit('backend-died');
    equal(await waitFor(() => source.lists.length === 0), true, 'it can fail again');
    releaseDead();
    equal([registry.handlers.size, client.handlers.size, view.handlers.size, source._session], [0, 0, 0, null],
        'cleanup still finishes after a list failed');
    stopped = disposed = 0;
    const release = source.ref(() => {});
    try {
        equal(await waitFor(() => source.lists.length > 0), true, 'fixture view becomes available');
        equal(source.lists[0].name, 'On this computer', 'the built-in list has the widget’s local name');
        const row = () => source.records.find(item => item.uid === 'series');
        const failed = () => { failures++; };
        const write = source.toggle(row().id, failed);
        const second = source.toggle(row().id, failed);
        equal([row().done, row().writable], [true, false], 'first click changes the row and gates a second click');
        equal(await waitFor(() => writes === 1), true, 'one write started');
        finishWrite(false);
        await Promise.all([write, second]);
        equal([row().done, row().writable, writes, failures], [false, true, 1, 1], 'failed write rolls back and notifies once');
        const originalId = row().id;
        const success = source.toggle(originalId, failed);
        equal(await waitFor(() => writes === 2), true, 'write can be retried');
        finishWrite(true);
        await success;
        const detached = source.records.find(item => item.id === originalId);
        equal([detached.done, detached.rid, [...savedTasks.keys()]], [true, '20261223', ['20261223']],
            'a series write saves only the chosen occurrence');
        equal(source.records.some(item => item.rid === '20261225' && !item.done), true,
            'the next occurrence remains open');
        const reopen = source.toggle(detached.id, failed);
        equal(await waitFor(() => writes === 3), true, 'detached task can be reopened');
        finishWrite(true);
        await reopen;
        equal(source.records.find(item => item.id === originalId).done, false, 'reopen updates the same occurrence');
        const late = source.toggle(originalId, failed);
        equal(await waitFor(() => writes === 4), true, 'another write can start before unmap');
        release();
        equal([stopped, view.handlers.size, client.handlers.size, registry.handlers.size, disposed], [1, 0, 0, 0, 1],
            'stop and disconnect immediately while a write is outstanding');
        finishWrite(false);
        await late;
        equal([source.records.length, disposed, failures], [0, 2, 1], 'late result closes the client and leaves the stopped source alone');
    } finally {
        release();
    }
}

const rssItem = `<item><title>Orchards &amp; gardens &#x1F33F; &#33; - Hill Weekly</title>
    <link>https://example.test/article?a=1&amp;b=2</link><guid isPermaLink="false">fixture</guid>
    <pubDate>Wed, 23 Dec 2026 11:35:07 GMT</pubDate><description>&lt;p&gt;Ignore this&lt;/p&gt;</description>
    <source url="https://example.test">Hill Weekly</source></item>`;
const rss = `<?xml version="1.0"?><rss version="2.0"><channel><title>Fixture Daily</title>${rssItem}</channel></rss>`;
const atom = `<a:feed xmlns:a="http://www.w3.org/2005/Atom" xml:base="https://example.test/edition/">
    <a:title>Fixture Dispatch</a:title><a:author><a:name>Staff</a:name></a:author>
    <a:entry xml:base="../stories/"><a:title type="html">&lt;i&gt;Winter&lt;/i&gt; &amp;mdash; a walk&#8238;</a:title>
        <a:link rel="self" href="entry.xml"/><a:link href='today?a=1&amp;b=2'/>
        <a:updated>2026-12-23T13:24:00Z</a:updated>
        <a:published>2026-12-23T13:00:00Z</a:published><a:source><a:title>Forest Desk</a:title></a:source>
    </a:entry>
    <!-- <a:entry><a:title>Comment</a:title></a:entry> -->
    <a:entry><a:title><![CDATA[<b>Clear skies</b> &amp; calm&#x2067;]]></a:title>
        <a:link href="http://other.example/sky"/><a:updated>2026-12-23T13:24:00Z</a:updated></a:entry>
</a:feed>`;
const address = 'https://example.test/feed';
const resolve = (value, base) => value ? webUri(value, base)?.to_string() : null;
const parse = (xml, base = address) => parseNewsFeed(xml, base, resolve);
equal(parse(rss), [{title: 'Orchards & gardens 🌿 !', publisher: 'Hill Weekly',
    link: 'https://example.test/article?a=1&b=2', date: Date.parse('2026-12-23T11:35:07Z')}],
'Google RSS source, suffix, link, entities and timestamp');
equal(parse(atom), [
    {title: 'Winter — a walk', publisher: 'Forest Desk', link: 'https://example.test/stories/today?a=1&b=2',
        date: Date.parse('2026-12-23T13:00:00Z')},
    {title: 'Clear skies & calm', publisher: 'Fixture Dispatch', link: 'http://other.example/sky',
        date: Date.parse('2026-12-23T13:24:00Z')},
], 'Atom alternate links, inherited base, published date, HTML and CDATA');
const utf16 = Uint8Array.from([0xfe, 0xff, ...[...'<rss/>'].flatMap(char => [0, char.charCodeAt(0)])]);
equal(decodeNewsFeed(utf16), '<rss/>', 'XML UTF-16 byte order mark');
const latin = new Uint8Array([...new TextEncoder().encode('<?xml version="1.0" encoding="ISO-8859-1"?><rss>Caf'),
    0xe9, ...new TextEncoder().encode('</rss>')]);
equal(decodeNewsFeed(latin).endsWith('<rss>Café</rss>'), true, 'XML encoding declaration');
equal(parse(rss.replace('<source ', '<media:title>Ignore this</media:title><source ')), parse(rss),
    'a media extension title does not replace the RSS headline');
equal(parse(rss.replace('https://example.test/article?a=1&amp;b=2', 'javascript:alert(1)')), [], 'non-web links are discarded');
equal(parse(rss.replace('https://example.test/article?a=1&amp;b=2', '')), [], 'empty links are discarded');
equal(parse(rss.replace(rssItem, rssItem.repeat(4))).length, 1, 'duplicate links are dropped');
equal(parse(rss.replace(rssItem, Array.from({length: 120}, (_, i) =>
    rssItem.replace('/article?', `/article-${i}?`)).join(''))).length, 32, 'feed keeps a bounded number of distinct items');
equal(parse(rss + '<'.repeat(HTTP_LIMIT)), null, 'oversized parser input');
equal(parse('<html>Unavailable</html>'), null, 'an HTML error page is not a feed');
equal(parse('<!DOCTYPE rss SYSTEM "https://example.test/private"><rss/>'), null, 'DTD is refused');
equal(parse(rss.replace('</channel></rss>', '<'.repeat(130_000) + ' junk')).length, 1,
    'many unterminated tags preserve the earlier item');
equal(parse(rss.replace('</channel>', '<item><title>unfinished')), parse(rss),
    'an incomplete trailing item is dropped');
equal(googleNewsAddress('top', '', ['C']), 'https://news.google.com/rss?hl=en-US&gl=US&ceid=US:en', 'default edition');
equal(googleNewsAddress('TECHNOLOGY', '', ['pt_BR.UTF-8', 'pt', 'C']),
    'https://news.google.com/rss/headlines/section/topic/TECHNOLOGY?hl=pt-BR&gl=BR&ceid=BR:pt', 'system edition and topic');
equal(googleNewsAddress('local', 'A & B/#', ['en_GB']),
    'https://news.google.com/rss/headlines/section/geo/A%20%26%20B%2F%23?hl=en-GB&gl=GB&ceid=GB:en', 'encode the local place as one segment');
equal(googleNewsAddress('local', '..', ['en_GB']), '', 'a place cannot rewrite the feed path');
equal(newsConfig({topics: ['SCIENCE', 'bad', 'top', 'top'], topic: 'top'}).topics,
    ['SCIENCE', 'top'], 'config keeps selection order and drops unknown and duplicate topics');
equal([newsView({w: 2, h: 2}).limit, newsView({w: 4, h: 2}).limit, newsView({w: 2, h: 4}).list,
    newsView({w: 2, h: 4}).chips, newsView({w: 4, h: 4}).chips], [1, 2, true, false, true], 'News layouts by span');
equal(fittingNewsRows([54, 51, 32], 112, 8), 1, 'only whole measured stories fit');
equal([relativeAge(null, 0), relativeAge(60_000, 0), relativeAge(0, 60_000), relativeAge(0, 1440 * 60_000)],
    ['', 'Just now', '1 min ago', '1 d ago'], 'ages handle missing dates, clock skew, minutes and days');

const calls = [];
let answerHttp;
const http = new HttpFetch({request: async (session, message, operation) => {
    calls.push(message.get_uri().to_string());
    equal([session.timeout, session.user_agent], [10, 'Andromeda-GNOME-Shell'], 'Soup session timeout and user agent');
    equal([session.has_feature(Soup.CookieJar.$gtype), session.has_feature(Soup.Cache.$gtype)], [false, false], 'no cookies or cache');
    equal(!!(message.get_flags() & Soup.MessageFlags.NO_REDIRECT), true, 'Soup does not follow redirects itself');
    equal(message.get_request_headers().get_one('Cache-Control'), 'no-store', 'response must not be stored');
    const {status = 200, location, data = new Uint8Array()} = answerHttp(message.get_uri(), operation, message);
    const headers = new Soup.MessageHeaders(Soup.MessageHeadersType.RESPONSE);
    if (location) headers.append('Location', location);
    const stream = Gio.MemoryInputStream.new_from_bytes(new GLib.Bytes(data));
    return {stream, status, headers};
}});
const cancel = new Gio.Cancellable();
const bytes = value => new TextEncoder().encode(value);
try {
    answerHttp = uri => uri.get_path() === '/feed' ? {status: 302, location: '/updated'} : {data: bytes(rss)};
    const reply = await http.get(address, cancel);
    equal([reply.url, parse(new TextDecoder().decode(reply.data)).length], ['https://example.test/updated', 1],
        'relative HTTPS redirect with an in-memory GIO stream');
    calls.length = 0;
    answerHttp = () => ({status: 302, location: 'http://example.test/unsafe'});
    equal(await http.get(address, cancel), null, 'reject HTTP redirects');
    equal(calls, [address], 'never contact the downgraded address');
    equal(await http.get('http://example.test/feed', cancel), null, 'reject a direct HTTP request');
    equal(await http.get('https://user@example.test/feed', cancel), null, 'reject URI credentials');
    calls.length = 0;
    answerHttp = () => ({status: 302, location: '/next'});
    equal(await http.get(address, cancel), null, 'stop following redirects');
    equal(calls.length, 6, 'five redirects at most');
    calls.length = 0;
    const stockUri = 'https://api.twelvedata.com/quote?symbol=AAPL&mic_code=XNGS';
    const requestOptions = {authorization: 'apikey test_key', followRedirects: false, reportStatus: true};
    answerHttp = (_uri, _operation, message) => {
        equal(message.get_request_headers().get_one('Authorization'), 'apikey test_key', 'send the key as an Authorization header');
        return {status: 302, location: '/a-same-origin-redirect'};
    };
    equal(await http.get(stockUri, cancel, requestOptions), null, 'reject even a same-origin redirect');
    equal(calls, [stockUri], 'only the original uncredentialed URL was requested');
    answerHttp = () => ({status: 429, data: bytes('private error message')});
    equal(await http.get(stockUri, cancel, requestOptions), {status: 429}, 'return HTTP errors without their bodies');
    answerHttp = () => ({data: new Uint8Array(HTTP_LIMIT)});
    equal((await http.get(address, cancel)).data.length, HTTP_LIMIT, 'allow a body at the size limit');
    answerHttp = () => ({data: new Uint8Array(HTTP_LIMIT + 1)});
    equal(await http.get(address, cancel), null, 'reject a streamed body over the limit without Content-Length');
    answerHttp = (_uri, operation) => {
        cancel.cancel();
        equal(operation.is_cancelled(), true, 'caller cancellation reaches the operation');
        return {data: bytes(rss)};
    };
    equal(await http.get(address, cancel), null, 'a canceled request drops the response');
    const wiki = new Wikipedia(http);
    const wikiCancel = new Gio.Cancellable();
    answerHttp = uri => {
        const path = uri.get_path();
        if (path === '/w/api.php')
            return {data: bytes(JSON.stringify({query: {pages: [{title: 'Birch'}]}}))};
        if (path === '/api/rest_v1/page/summary/Birch')
            return {data: bytes(JSON.stringify({type: 'standard', title: 'Birch', extract: 'A deciduous tree.',
                content_urls: {desktop: {page: 'https://en.wikipedia.org/wiki/Birch'}}}))};
        return {status: 302, location: 'https://example.test/image'};
    };
    equal((await wiki.search('Birch', wikiCancel)).title, 'Birch', 'Wikipedia search uses the same bounded transport');
    equal(await wiki.thumbnail('https://upload.wikimedia.org/fixture', wikiCancel), null,
        'Wikipedia keeps its host restriction through redirects');
    equal(calls.at(-1), 'https://upload.wikimedia.org/fixture', 'the disallowed host is never contacted');
    wiki.destroy();
} finally {
    http.destroy();
}

let newsNow = Date.parse('2026-12-23T12:00:00Z'), elapsed = 0, networkChanged;
const requests = [];
const network = {
    online: true,
    get_network_available() { return this.online; },
    connect(_name, update) { networkChanged = update; return 1; },
    disconnect() { networkChanged = null; },
};
const news = new NewsSource({network: () => network, now: () => newsNow, monotonic: () => elapsed,
    http: {get: (url, cancellable) => new Promise(resolve => requests.push({url, cancellable, resolve})), destroy() {}}});
let first, second, other;
const waitResult = async data => {
    const request = requests.at(-1);
    request.resolve(data === null ? null : {url: request.url, data: bytes(data)});
    await Promise.resolve();
};
equal(requests.length, 0, 'the source is inert before it has an on-screen subscriber');
const releaseFirst = news.ref(address, state => { first = state; });
const releaseSecond = news.ref(address, state => { second = state; });
try {
    equal(requests.length, 1, 'two visible widgets share one request');
    releaseFirst();
    equal(requests[0].cancellable.is_cancelled(), false, 'a second widget still needs the request');
    await waitResult(rss);
    equal([first.items.length, second.items.length], [0, 1], 'only the live subscriber receives the result');
    network.online = false;
    networkChanged();
    equal([second.status, second.items.length], ['offline', 1], 'offline state retains headlines');
    const halfHour = 30 * 60_000;
    elapsed += halfHour;
    newsNow += halfHour;
    news.refresh();
    equal(requests.length, 1, 'offline refresh sends nothing');
    network.online = true;
    networkChanged();
    await waitResult(null);
    equal([requests.length, second.status, second.items.length], [2, 'failed', 1], 'failure retains the last good headlines');
    for (const [wait, name] of [[2 * 60_000, 'two minutes'], [halfHour, 'half an hour'], [4 * halfHour, 'two hours']]) {
        const sent = requests.length;
        elapsed += wait - 1;
        news.refresh();
        equal(requests.length, sent, `no retry before ${name}`);
        elapsed += 1;
        news.refresh();
        equal(requests.length, sent + 1, `retry after ${name}`);
        if (wait !== 4 * halfHour)
            await waitResult(null);
    }
    equal(requests.length, 5, 'one request for each retry');
    releaseSecond();
    equal([requests.at(-1).cancellable.is_cancelled(), news._timer, networkChanged], [true, 0, null],
        'the last subscriber cancels the request, timer and network watch');
    const releaseOther = news.ref('https://example.test/other', state => { other = state; });
    try {
        requests[4].resolve({url: address, data: bytes(atom)});
        await Promise.resolve();
        equal([second.items.length, other.items.length, other.status], [1, 0, 'loading'],
            'a late result for the previous topic changes neither subscription');
        await waitResult(atom);
        equal(other.items.length, 2, 'the new address has its own result');
    } finally {
        releaseOther();
    }
    const quick = 'https://example.test/quick';
    news.ref(quick, () => {})();
    const hidden = requests.at(-1);
    let shown;
    const releaseShown = news.ref(quick, state => { shown = state; });
    try {
        hidden.resolve(null);
        await Promise.resolve();
        await Promise.resolve();
        equal([requests.at(-1) !== hidden, requests.at(-1).url], [true, quick], 'hiding during a load does not cost half an hour');
        await waitResult(rss);
        equal([shown.items.length, shown.status], [1, 'ready'], 'the restarted load arrives');
    } finally {
        releaseShown();
    }
    const flaky = 'https://example.test/flaky';
    const releaseFlaky = news.ref(flaky, () => {});
    await waitResult(null);
    elapsed += 2 * 60_000;
    news.refresh();
    const interrupted = requests.at(-1);
    releaseFlaky();
    let back;
    const releaseBack = news.ref(flaky, state => { back = state; });
    try {
        interrupted.resolve(null);
        await Promise.resolve();
        await Promise.resolve();
        equal([requests.at(-1) !== interrupted, requests.at(-1).url], [true, flaky], 'hiding during a retry does not cost half an hour');
        await waitResult(null);
        const sent = requests.length;
        elapsed += 2 * 60_000;
        news.refresh();
        equal([back.status, requests.length], ['failed', sent], 'an interrupted retry keeps the failure count');
    } finally {
        releaseBack();
    }
} finally {
    releaseFirst();
    releaseSecond();
}

const market = 'America/New_York';
const aapl = {symbol: 'AAPL', mic_code: 'XNGS', name: 'Apple', exchange: 'NASDAQ', zone: market, currency: 'USD'};
const arca = {...aapl, exchange: 'NYSE Arca', mic_code: 'ARCX'};
const tsx = {...aapl, exchange: 'TSX', mic_code: 'XTSE'};
const nowMarket = Date.parse('2026-12-23T15:04:00Z');
const isoTime = value => new Date(value).toISOString().slice(0, 19).replace('T', ' ');
const bar = (time, close, open = '100.25') =>
    ({datetime: typeof time === 'number' ? isoTime(time) : time, open, high: '103.2', low: '99', close, volume: '1300'});
const seriesReply = (stock, values) => ({
    meta: {symbol: stock.symbol, mic_code: stock.mic_code, exchange: stock.exchange, currency: 'USD',
        exchange_timezone: stock.zone, interval: '5min', type: 'Common Stock'},
    values,
});
const quoteReply = (stock, now, isOpen = true) => ({symbol: stock.symbol, name: stock.name, exchange: stock.exchange,
    mic_code: stock.mic_code, currency: 'USD', datetime: '2026-12-23', timestamp: String(ts('2026-12-23T14:30:00Z')),
    last_quote_at: String(now / 1000), open: '100.25', high: '103.2', low: '99', close: '101.90',
    previous_close: '100.50', change: '1.40', percent_change: '1.39', is_market_open: isOpen});
const searchReply = (...stocks) => ({status: 'ok', data: stocks.map(stock => ({
    symbol: stock.symbol, instrument_name: stock.name, exchange: stock.exchange, mic_code: stock.mic_code,
    exchange_timezone: stock.zone, instrument_type: 'Common Stock', country: 'United States', currency: stock.currency,
}))});

equal(stocksConfig({symbols: [aapl, aapl, arca, tsx, {...aapl, mic_code: 'bad'}], key: 'discard'}),
    {symbols: [aapl, arca, tsx]}, 'store distinct MICs with symbols and drop credentials and malformed listings');
equal(stocksConfig({symbols: Array.from({length: 8}, (_, i) => ({...aapl, symbol: `A${i}`}))}).symbols.length, 6,
    'six symbol cap');
equal(searchStocks(searchReply(aapl, arca)), [aapl, arca], 'real search keys and two listings with the same ticker');
equal(stockAddress('quote', aapl), 'https://api.twelvedata.com/quote?symbol=AAPL&mic_code=XNGS&interval=1day',
    'quote selects one listing and the previous daily close');
equal(stockAddress('time_series', arca),
    'https://api.twelvedata.com/time_series?symbol=AAPL&mic_code=ARCX&interval=5min&outputsize=160&timezone=UTC',
    'time series requests 5-minute UTC bars by MIC');
equal(stockAddress('symbol_search', 'A & B'), 'https://api.twelvedata.com/symbol_search?symbol=A%20%26%20B&outputsize=12',
    'encode text search as a query parameter');
equal([financeAddress(aapl), financeAddress(arca), financeAddress(tsx), financeAddress({...aapl, exchange: '', mic_code: 'ZZZZ'})],
    ['https://www.google.com/finance/quote/AAPL:NASDAQ', 'https://www.google.com/finance/quote/AAPL:NYSEARCA',
        'https://www.google.com/finance/quote/AAPL:TSE', 'https://www.google.com/search?q=Apple'], 'finance address mapping and search fallback');
equal(stockError({code: '401', message: 'private', status: 'error'}), 401, 'detect an API error in HTTP 200');
const data = seriesReply(aapl, [bar('2026-12-23 14:55:00', '101.25'), bar('2026-12-23 14:40:00', '100.50'),
    bar('2026-12-23 14:35:00', 'bad'), bar('2026-12-23 14:30:00', '100.25'),
    bar('2026-12-22 20:55:00', '100.00'), bar('2026-12-23 09:10:00', '4'), bar('2026-02-30 10:00:00', '7')]);
const quote = stockQuote(aapl, quoteReply(aapl, Date.parse('2026-12-23T14:58:00Z')));
const batched = {AAPL: data, NVDA: {code: 403, status: 'error', message: 'private'}};
const series = stockSeries(aapl, batched);
equal(series.bars.map(({price}) => price), [100, 4, 100.25, 100.50, 101.25], 'sort valid string-priced UTC bars');
equal(stockSeries({...aapl, symbol: 'NVDA'}, batched), {error: 403}, 'a batch failure has no effect on its other symbols');
equal(stockSeries(arca, data), {error: 500}, 'reject prices belonging to a different exchange');
const model = stockRecord(aapl, quote, series, nowMarket);
equal([model.price, model.direction, model.status, model.chart.parts.length], [101.25, 'up', 'ready', 3],
    'chart filters out prior days and premarket data and leaves gaps at missing bars');
equal([model.chart.open, model.chart.close, model.chart.parts[0][0][0], model.chart.parts.at(-1).at(-1)[0]],
    [Date.parse('2026-12-23T14:30:00Z'), Date.parse('2026-12-23T21:00:00Z'), 0, 30 / 390],
    'UTC bars share an axis across the entire exchange-local session');
equal(stockRecord(aapl, quote, series, nowMarket + 30 * MINUTE).status, 'stale', 'a halt does not imply market close or extend the chart');
equal(stockRecord(aapl, quote, series, Date.parse('2026-12-26T16:00:00Z')).status, 'closed', 'the weekend retains the latest trading session');
const halfDayTime = Date.parse('2026-11-27T17:51:00Z');
const halfSeries = stockSeries(aapl, seriesReply(aapl, [bar('2026-11-27 17:55:00', '101.5'), bar('2026-11-27 14:30:00', '101')]));
const halfSession = stockSession(aapl, halfDayTime);
equal([halfSession.phase, halfSession.close, stockSession(aapl, halfSession.close).phase],
    ['open', Date.parse('2026-11-27T18:00:00Z'), 'after'], 'Friday after Thanksgiving closes at 1 PM Eastern');
equal(stockRecord(aapl, null, halfSeries, halfSession.close).chart.parts.at(-1).at(-1)[0], 1,
    'the final five-minute bar fills the shortened session');
equal(stockSession(aapl, Date.parse('2026-07-13T14:00:00Z')).open, Date.parse('2026-07-13T13:30:00Z'),
    'trading hours follow exchange DST');
equal(stockSession(aapl, Date.parse('2026-12-25T17:00:00Z')).phase, 'closed', 'holiday does not start a new US session');
equal(stockRecord(aapl, quote, null, nowMarket).price, 101.9, 'quote is retained when intraday is unavailable');
equal(stockRecord(aapl, quote, null, nowMarket).chart, null, 'no synthetic chart for a quote only');
equal(stockChange(3, 0), {amount: 3, percent: null, direction: 'up'}, 'zero previous close cannot produce a percent');
equal(stockChange(null, 3), {amount: null, percent: null, direction: 'flat'}, 'missing close does not produce a change');
equal(stockQuote(aapl, {...quoteReply(aapl, nowMarket), close: '', previous_close: 'NaN'}).previous, null,
    'ignore invalid close values');
equal(stockStatus('bad-key', null, () => ''), "This key doesn't work", 'bad key state');
equal(stockStatus('no-key', null, () => ''), 'Add a free key', 'missing key state');
equal(stockStatus('ready', {...model, status: 'stale'}, () => '10:32 AM'), 'Last updated 10:32 AM', 'cached price status');
equal([{w: 2, h: 2}, {w: 4, h: 2}, {w: 4, h: 4}].map(spans => stocksView(spans).kind),
    ['compact', 'rows', 'large'], 'stock sizes choose the three layouts');
equal(fittingStockRows([52, 52, 52], 155), 2, 'show whole rows only');
const metrics = {symbol: {w: 65, h: 24}, name: {w: 80, h: 20}, price: {w: 75, h: 32}, change: {w: 70, h: 20},
    time: {w: 80, h: 20}, open: {w: 70, h: 20}, close: {w: 70, h: 20}, chart: true};
const compactTile = layoutStockTile('compact', 152, 116, 1, metrics);
equal(Object.entries(compactTile).every(([, [x, y, w, h]]) => x >= 0 && y >= 0 && x + w <= 152 && y + h <= 116),
    true, 'large compact text stays inside its allocation');
equal(compactTile.price[1] + compactTile.price[3] <= compactTile.change[1], true, 'stack price and change if they cannot fit side by side');

const [surfaceStyles] = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent()
    .get_child('stylesheet.css').load_contents(null).slice(1);
const css = new TextDecoder().decode(surfaceStyles);
const channels = hex => [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16) / 255);
const luminance = rgb => rgb.map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
    .reduce((sum, value, i) => sum + value * [0.2126, 0.7152, 0.0722][i], 0);
function contrast(a, b) {
    const values = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (values[0] + 0.05) / (values[1] + 0.05);
}
const color = value => channels(value.toString(16).slice(-6));
for (const dark of [false, true]) {
    const rules = [...css.matchAll(/\.andromeda-widget-stocks\s*\{\s*-widget-up: #([0-9a-f]{6});\s*-widget-down: #([0-9a-f]{6});/gu)];
    const [, up, down] = rules[dark ? 0 : 1];
    const surface = channels(dark ? '211f26' : 'f3edf7');
    for (const ink of [up, down]) {
        equal(contrast(channels(ink), surface) >= 4.5, true, `stock ink on ${dark ? 'dark' : 'light'} default surface`);
        for (const seed of [0xff4285f4, 0xffea4335, 0xff34a853, 0xff777777]) {
            for (const level of ['standard', 'medium', 'high']) {
                const {roles: scheme} = buildScheme(seed, dark, 'standard', level);
                const background = color(scheme.surfaceContainer), foreground = color(scheme.onSurface);
                const hover = background.map((value, i) => value * 0.88 + foreground[i] * 0.12);
                equal(contrast(channels(ink), background) >= 4.5 && contrast(channels(ink), hover) >= 4.5,
                    true, `stock ink on generated surface and hover (${dark}, ${level})`);
            }
        }
    }
}

let stockElapsed = 0;
const credit = new StockCredits(() => stockElapsed, () => nowMarket + stockElapsed);
equal(Array.from({length: 9}, () => credit.take()), [true, true, true, true, true, true, true, true, false],
    'eight shared credits include requests that will be canceled');
stockElapsed += MINUTE - 1;
equal(credit.take(), false, 'the credit window is rolling');
stockElapsed++;
equal(credit.take(), true, 'credits are released exactly after one minute');
stockElapsed += 1500;
credit.reply(429);
equal(credit.delay(), MINUTE - 1500, 'a 429 pauses until the next wall-clock minute');
stockElapsed += credit.delay();
equal(credit.take(), true, 'retry once at the new minute');
credit.reply(429);
equal(credit.delay(), 2 * MINUTE, 'consecutive limits back off across the shared source');

let elapsedStock = 0, wallStock = nowMarket, key = 'fixture_key', holdSeries = true;
const stockRequests = [];
let httpClosed = 0;
let releaseSeries;
const stocks = new StocksSource({
    now: () => wallStock, monotonic: () => elapsedStock,
    keyring: {async read() { return key; }, async write(value) { key = value; }},
    http: {destroy() { httpClosed++; }, async get(uri, cancel, options) {
        const address = GLib.Uri.parse(uri, GLib.UriFlags.NONE);
        equal([options.authorization, options.followRedirects, options.allow(address),
            options.allow(GLib.Uri.parse('https://example.test/quote', GLib.UriFlags.NONE))],
        [`apikey ${key}`, false, true, false], 'only Twelve Data receives the key in the header');
        equal(uri.includes(key), false, 'key does not appear in a request address');
        const path = address.get_path();
        stockRequests.push({path, cancel});
        if (path === '/time_series' && holdSeries)
            await new Promise(resolve => { releaseSeries = resolve; });
        const result = path === '/quote' ? quoteReply(aapl, wallStock) :
            path === '/symbol_search' ? searchReply(aapl, arca) : data;
        return {status: 200, data: bytes(JSON.stringify(result))};
    }},
});
const stockDrain = async () => {
    for (let i = 0; i < 24; i++)
        await Promise.resolve();
};
let stockState, secondState;
let stopStock = stocks.ref([aapl], state => { stockState = state; });
try {
    await stockDrain();
    equal(stockRequests.map(({path}) => path), ['/quote', '/time_series'], 'start with the daily quote and an intraday request');
    const firstCancel = stockRequests.at(-1).cancel;
    stopStock();
    equal([firstCancel.is_cancelled(), stocks._timer], [true, 0], 'hide cancels the request and timer');
    holdSeries = false;
    releaseSeries();
    await stockDrain();
    stopStock = stocks.ref([aapl], state => { stockState = state; });
    await stockDrain();
    equal(stockRequests.map(({path}) => path), ['/quote', '/time_series', '/time_series'],
        'hiding cancels the request without starting the refresh interval');
    const stopSecond = stocks.ref([aapl], state => { secondState = state; });
    await stockDrain();
    equal([stockRequests.length, stockState.records[0].price, secondState.records[0].price], [3, 101.9, 101.9],
        'both cards reuse the same fresh quote and chart');
    stopSecond();
    const result = await stocks.search('apple', key, new Gio.Cancellable());
    equal([result.symbols.length, stocks._credits._spent.length], [2, 4], 'search spends from the same queue as both cards');
    elapsedStock += OPEN_REFRESH - 1;
    wallStock += OPEN_REFRESH - 1;
    stocks.refresh();
    equal(stockRequests.length, 4, 'no early refresh during trading');
    elapsedStock++;
    wallStock++;
    stocks.refresh();
    await stockDrain();
    equal(stockRequests.at(-1).path, '/time_series', 'intraday refresh at ten minutes');
    wallStock = Date.parse('2026-12-23T21:00:00Z');
    elapsedStock += 6 * CLOSED_REFRESH;
    stocks.refresh();
    await stockDrain();
    equal(stockRequests.slice(-2).map(({path}) => path), ['/quote', '/time_series'], 'one post-close quote and hourly series');
    const count = stockRequests.length;
    elapsedStock += CLOSED_REFRESH - 1;
    wallStock += CLOSED_REFRESH - 1;
    stocks.refresh();
    equal(stockRequests.length, count, 'no additional quote or early series after close');
    await stocks.saveKey('', new Gio.Cancellable());
    equal([key, stockState.status], ['', 'no-key'], 'clearing the dialog key removes it from the shared keyring');
} finally {
    stopStock();
    releaseSeries?.();
}
equal(httpClosed, 2, 'the connection is released each time the last card leaves');

let waitElapsed = 0, limitedCalls = 0;
const limitedSource = new StocksSource({now: () => nowMarket + waitElapsed, monotonic: () => waitElapsed,
    keyring: {read: async () => 'fixture_key'}, http: {destroy() {}, async get() {
        limitedCalls++;
        if (limitedCalls === 1)
            return {status: 200, data: bytes(JSON.stringify({code: 429, status: 'error', message: 'private'}))};
        return {status: 401};
    }}});
let limitedState;
const stopLimited = limitedSource.ref([aapl, arca], state => { limitedState = state; });
try {
    await stockDrain();
    equal(limitedCalls, 1, 'an HTTP 200 rate error stops every pending symbol');
    waitElapsed = MINUTE - 1;
    limitedSource.refresh();
    equal(limitedCalls, 1, 'the scheduler does not retry before the minute boundary');
    waitElapsed++;
    limitedSource.refresh();
    await stockDrain();
    equal([limitedCalls, limitedState.status, limitedSource._timer], [2, 'bad-key', 0],
        'one retry at the new minute and no more requests after a rejected key');
} finally {
    stopLimited();
}

let downElapsed = 0, downCalls = 0, down = true, downState;
const downSource = new StocksSource({now: () => nowMarket + downElapsed, monotonic: () => downElapsed,
    keyring: {read: async () => 'fixture_key'}, http: {destroy() {}, async get(uri) {
        downCalls++;
        return down ? null : {status: 200, data: bytes(JSON.stringify(uri.includes('/quote?') ? quoteReply(aapl, nowMarket) : data))};
    }}});
const stopDown = downSource.ref([aapl], state => { downState = state; });
try {
    await stockDrain();
    equal([downCalls, downState.status, downState.records[0].status], [1, 'ready', 'unavailable'],
        'no connection asks once and says the price is unavailable');
    downElapsed = 2 * MINUTE - 1;
    downSource.refresh();
    equal(downCalls, 1, 'no request before the first retry');
    downElapsed++;
    downSource.refresh();
    await stockDrain();
    downElapsed += OPEN_REFRESH - 1;
    downSource.refresh();
    equal(downCalls, 2, 'the second retry waits longer');
    down = false;
    downElapsed++;
    downSource.refresh();
    await stockDrain();
    equal([downCalls, downState.records[0].price, downState.records[0].name.length > 0], [4, 101.9, true],
        'the quote and the chart both load once the connection is back');
} finally {
    stopDown();
}

print(`daily-widgets-test: ${checks} checks passed`);
