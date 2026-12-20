import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {allocatedBounds, driver, featureReady, paintFrame, waitForCheck} from '../common.js';

function spec121Events(source, events) {
    const fixture = {
        hasCalendars: true,
        isLoading: false,
        getEvents: (begin, end) => events().filter(event => event.date < end && event.end > begin),
        hasEvents: () => events().length > 0,
        requestRange(begin, end) {
            this._curRequestBegin = begin;
            this._curRequestEnd = end;
        },
    };
    const keys = [...Object.keys(fixture), '_curRequestBegin', '_curRequestEnd'];
    const saved = keys.map(key => [key, Object.getOwnPropertyDescriptor(source, key)]);
    for (const [key, value] of Object.entries(fixture))
        Object.defineProperty(source, key, {configurable: true, writable: true, value});
    source.emit('changed');
    return () => {
        for (const [key, descriptor] of saved) {
            if (descriptor)
                Object.defineProperty(source, key, descriptor);
            else
                delete source[key];
        }
        if (Main.panel.statusArea.dateMenu._eventSource === source)
            source.emit('changed');
    };
}

function spec121Badge(box) {
    return box?.get_children().find(actor => actor.has_style_class_name('chromeos-glance-badge'));
}

function spec121BadgeText(badge) {
    return badge.get_children().slice(1).filter(label => label.visible).map(label => label.text).join(' ');
}

function spec121Icon(icon, name) {
    if (icon?.gicon instanceof Gio.FileIcon)
        return icon.gicon.get_file().get_basename() === `${name}.svg`;
    return icon?.icon_name === name;
}

function spec121Time(date) {
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const format = iface.get_string('clock-format') === '12h' ? '%-I:%M %p' : '%H:%M';
    return GLib.DateTime.new_from_unix_local(Math.floor(date / 1000)).format(format);
}

async function spec121Greeter(ext, check) {
    const now = Date.now();
    const source = Main.panel.statusArea.dateMenu._eventSource;
    let events = [{id: 'spec121', date: new Date(now + 60_000),
        end: new Date(now + 600_000), summary: 'Greeter fixture'}];
    const restore = spec121Events(source, () => events);
    try {
        await paintFrame();
        const clock = ext.stateObj._features.get('clock-left')?._clockBox;
        const curtain = ext.stateObj._features.get('login-screen')?._curtain;
        check('spec121: login clock has no glance badge', !!clock && !spec121Badge(clock));
        check('spec121: login curtain has no glance badge', !spec121Badge(curtain?.dateRow));
        events = [{id: 'spec121-flight', date: new Date(now + 60_000),
            end: new Date(now + 9_000_000), summary: 'Flight to Denver (UA 1234)'}];
        source.emit('changed');
        await paintFrame();
        check('spec121: flights show no badge on either login surface',
            !!clock && !spec121Badge(clock) && !spec121Badge(curtain?.dateRow));
    } finally {
        restore();
    }
}

async function spec121Surfaces(ext, {dateMenu, settings, client, meetingLinks, setEvents, clock, shows, until, check}) {
    const calendar = await featureReady(ext, 'calendar');
    const {GlanceWidget} = await import(`file://${ext.path}/lib/widgets/dashboard.js`);
    const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
    const board = new St.Widget({layout_manager: new Clutter.FixedLayout(), width: 768 * scale, height: 288 * scale});
    board.add_accessible_state(Atk.StateType.HORIZONTAL);
    const card = calendar._glanceCard;
    const source = calendar._glance.source;
    const menu = dateMenu.menu;
    const hasRow = title => calendar._events.get_children().some(row =>
        row.child.get_children()[1]?.get_first_child().text === title);
    const fixtureEvent = (id, summary, start, end) => ({id, summary, date: new Date(start), end: new Date(end)});
    const opened = [];
    try {
        setEvents([]);
        Main.uiGroup.add_child(board);
        const [compact, tall] = [[4, 1, 0], [8, 2, 96]].map(([w, h, y]) => {
            const widget = new GlanceWidget({settings, client, noteItem: {w, h}, saveConfig() {},
                openCalendar: date => opened.push(date)});
            widget.set_position(0, y * scale);
            widget.set_size((w * 96 - 16) * scale, (h * 96 - 16) * scale);
            board.add_child(widget);
            return widget;
        });
        menu.open({animate: false});
        calendar._calendar.setDate(new Date());
        await paintFrame();
        const baseline = allocatedBounds(calendar._eventsScroll).height;
        const now = Date.now();
        const soon = fixtureEvent('spec121-soon', 'Review', now + 870_000, now + 1_800_000);
        const other = fixtureEvent('spec121-other', 'Workshop', now + 3_600_000, now + 5_400_000);
        const url = 'https://meet.google.com/abc-defg-hij';
        let resolveLink;
        meetingLinks.set(soon.id, new Promise(resolve => { resolveLink = resolve; }));
        setEvents([soon, other]);
        await until('calendar, 4×1 pill and 8×2 headline show the upcoming event', () =>
            card.visible && calendar._glanceTitle.text === 'Review' && calendar._glanceStatus.text.startsWith('In 15 min · ') &&
            compact._glancePill.visible && compact._pillTitle.text === 'Review' && compact._pillStatus.text === 'In 15 min' &&
            tall._headlineLayout.visible && tall._headline.text === 'Review in 15 min' && tall._headlineDetail.text.includes(' – '));
        await paintFrame();
        check('spec121: calendar card sits below the divider and takes 60 px from the fixed sheet',
            calendar._views.day.get_child_at_index(2) === card && Math.abs(menu.box.width / scale - 672) <= 1 &&
            Math.abs(menu.box.height / scale - 340) <= 1 && Math.abs((baseline - allocatedBounds(calendar._eventsScroll).height) / scale - 60) <= 1);
        check('spec121: weather stays in both widget layouts and the footer shows the next other event',
            compact._weatherButton.mapped && compact._icon.mapped && tall._footerWeatherButton.mapped && tall._footerIcon.mapped &&
            tall._footerDate.text === tall._day.text && tall._footerEvent.text.startsWith('Workshop ') &&
            Math.abs(allocatedBounds(tall._footerDate).x - allocatedBounds(tall._headline).x) <= 1);
        const joins = [calendar._glanceJoin, compact._pillJoin, tall._headlineJoin];
        check('spec121: all three event surfaces render while Join is pending', joins.every(button => !button.visible));
        resolveLink(url);
        await until('Join appears in the Day card and both widget layouts', () =>
            joins.every(button => button.mapped && button.can_focus && button.accessible_name === 'Join Review'));
        await paintFrame();
        const textScale = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'}).get_double('text-scaling-factor');
        check('spec121: all Join labels fit at the configured text scale, including 4×1',
            joins.every(button => {
                const label = button.child;
                const bounds = allocatedBounds(label);
                return label.text === 'Join' && label.ellipsize === Pango.EllipsizeMode.NONE &&
                    bounds.width + 1 >= label.get_preferred_width(-1)[1] &&
                    bounds.height + 1 >= label.get_preferred_height(-1)[1];
            }) && allocatedBounds(compact._pillJoin).height >= 32 * scale - 1,
        {textScale, scale});
        // Count the stock events item's activation instead of launching a calendar app.
        const eventsItem = dateMenu._eventsItem;
        const reactive = eventsItem.reactive;
        let stockTaps = 0;
        eventsItem.vfunc_clicked = () => stockTaps++;
        eventsItem.reactive = true;
        const openUri = Gio.AppInfo.launch_default_for_uri_async;
        const launched = [];
        Gio.AppInfo.launch_default_for_uri_async = uri => launched.push(uri);
        try {
            const tab = St.DirectionType.TAB_FORWARD;
            check('spec121: calendar Tab moves from the event to the separate Join button',
                card.navigate_focus(calendar._glanceOpen, tab, false) && global.stage.get_key_focus() === calendar._glanceJoin);
            for (const button of joins)
                button.emit('clicked', Clutter.BUTTON_PRIMARY);
            check('spec121: Join launches only the link',
                launched.length === 3 && launched.every(uri => uri === url) && !stockTaps && !opened.length,
                {launched, stockTaps, opened: opened.length});
            check('spec121: both widget layouts place Join next in the focus chain',
                [[compact, compact._glancePill, compact._pillJoin], [tall, tall._headlineButton, tall._headlineJoin]]
                    .every(([widget, eventButton, join]) =>
                        widget.navigate_focus(eventButton, tab, false) && global.stage.get_key_focus() === join));
            for (const control of [compact._glancePill, tall._headlineButton])
                control.emit('clicked', Clutter.BUTTON_PRIMARY);
        } finally {
            Gio.AppInfo.launch_default_for_uri_async = openUri;
            delete eventsItem.vfunc_clicked;
            eventsItem.reactive = reactive;
        }
        check('spec121: both widgets do what the calendar card does', stockTaps === 2 && !opened.length);
        await until('Join closes the calendar menu', () => !menu.isOpen);
        menu.open({animate: false});
        settings.set_boolean('glance-hide-details', true);
        check('spec121: calendar and widget titles stay visible with Hide event details',
            calendar._glanceTitle.text === 'Review' && compact._pillTitle.text === 'Review' && tall._headline.text === 'Review in 15 min');
        settings.set_boolean('glance-hide-details', false);

        const current = fixtureEvent('spec121-current', 'Current event', Date.now() - 60_000, Date.now() + 1_000_000);
        setEvents([current, other]);
        await until('event in progress shows once in the Day view and reads Now in both widgets', () =>
            card.visible && calendar._glanceTitle.text === current.summary && calendar._glanceStatus.text.startsWith('Now · until ') &&
            calendar._selectedDay.text === 'Today' && !hasRow(current.summary) &&
            compact._pillStatus.text === 'Now' && tall._headline.text === 'Current event now');
        check('spec121: switching to an event without a link hides Join in all three surfaces',
            joins.every(button => !button.visible));

        const flight = fixtureEvent('spec121-flight', 'Flight to Denver (UA 1234)', Date.now() + 900_000, Date.now() + 9_000_000);
        const takeoff = 'andromeda-flight-takeoff-symbolic', landing = 'andromeda-flight-land-symbolic';
        const calendarIcon = 'x-office-calendar-symbolic';
        const badge = spec121Badge(clock);
        const icon = badge.get_first_child();
        const paintedIcon = () => {
            const child = icon.get_first_child();
            return child?.mapped && child.content && child.get_paint_opacity() > 0 ? child : null;
        };
        const hideFlight = async (phase, redacted, previousIcon, message, verify = () => true) => {
            let plane;
            await until(`the clock paints the ${phase} icon before redaction`, () => {
                plane = paintedIcon();
                return !!plane && plane !== previousIcon;
            });
            let redactedFrames = 0, planeFrames = 0, calendarPainted = false;
            // St can keep painting the old child after its gicon property changes.
            const paintId = global.stage.connect('after-paint', () => {
                if (!badge.mapped || spec121BadgeText(badge) !== redacted)
                    return;
                redactedFrames++;
                const child = paintedIcon();
                const hasPlane = !!child && (child === plane || spec121Icon(icon, takeoff) || spec121Icon(icon, landing));
                planeFrames += Number(hasPlane);
                calendarPainted ||= !!child && !hasPlane && spec121Icon(icon, calendarIcon);
            });
            try {
                settings.set_boolean('glance-hide-details', true);
                const detail = () => ({redacted, redactedFrames, planeFrames, calendarPainted});
                await waitForCheck(`spec121: ${message}`, () => calendarPainted && shows(clock, redacted) &&
                    spec121Icon(icon, calendarIcon) && verify(), check, detail);
                check(`spec121: no clock frame shows the ${phase} icon with redacted text`,
                    redactedFrames > 0 && planeFrames === 0, detail());
            } finally {
                global.stage.disconnect(paintId);
            }
        };
        const checkFlightStatus = async expected => {
            await paintFrame();
            const label = compact._pillStatus;
            const text = label.clutter_text;
            const layout = text.get_layout();
            const [textWidth, textHeight] = layout.get_pixel_size();
            const resourceScale = text.get_resource_scale();
            const width = Math.round(text.allocation.get_width() * resourceScale);
            const height = Math.round(text.allocation.get_height() * resourceScale);
            const lines = layout.get_line_count(), ellipsized = layout.is_ellipsized();
            const [textBounds, status, action, pill, widget] =
                [text, label, compact._glancePill, compact._glancePillRow, compact].map(allocatedBounds);
            const inside = (inner, outer) => inner.x > outer.x - 1 && inner.y > outer.y - 1 &&
                inner.right < outer.right + 1 && inner.bottom < outer.bottom + 1;
            check(`spec121: 4×1 flight status fits (${expected})`, label.mapped && label.text === expected &&
                !ellipsized && lines === 1 && textWidth <= width && textHeight <= height &&
                inside(textBounds, status) && inside(status, action) && inside(action, pill) && inside(pill, widget),
            {textScale, scale, resourceScale, text: label.text, lines, ellipsized, textWidth, textHeight,
                width, height, textBounds, status, action, pill, widget});
        };
        const time = spec121Time(flight.date);
        const leads = [{accent: calendar._glanceAccent, ring: calendar._glanceRing, flight: calendar._glanceFlight},
            compact._glanceLeads[0], tall._glanceLeads[1]];
        meetingLinks.set(flight.id, url);
        const beforeDeparture = paintedIcon();
        setEvents([flight, other]);
        await until('flight departure shows in the top bar, Day card and both widget layouts', () =>
            shows(clock, `Denver · departs ${time}`) && spec121Icon(icon, takeoff) &&
            calendar._glanceTitle.text === 'Flight to Denver' && calendar._glanceStatus.text === `UA 1234 · Departs ${time}` &&
            compact._pillTitle.text === 'Flight to Denver' && compact._pillStatus.text === time &&
            tall._headline.text === 'Flight to Denver' && tall._headlineDetail.text === `UA 1234 · Departs ${time}` &&
            leads.every(({accent, ring, flight}) => !accent.visible && !ring.visible && flight.mapped && spec121Icon(flight, takeoff)));
        await checkFlightStatus(time);
        check('spec121: the flight has no duplicate Day row and no Join button',
            !hasRow(flight.summary) && joins.every(button => !button.visible) && !source.current.meetingLink);
        await hideFlight('departure', `at ${time}`, beforeDeparture,
            'Hide event details removes the flight name and plane from the clock', () =>
                !clock.accessible_name.includes('Denver') &&
                leads.every(({flight}) => flight.mapped && spec121Icon(flight, takeoff)));
        settings.set_boolean('glance-hide-details', false);

        const meeting = fixtureEvent('spec121-meeting', 'Stand-up', Date.now() + 1_170_000, Date.now() + 2_970_000);
        // Just before midnight the flight is tomorrow's, so today's list has no row for it.
        const flightToday = flight.date.toDateString() === new Date().toDateString();
        meetingLinks.set(meeting.id, url);
        setEvents([flight, meeting, other]);
        await until('a meeting about to start replaces the departing flight and brings Join back on every surface', () =>
            shows(clock, 'Stand-up · in 20 min') && spec121Icon(icon, calendarIcon) && source.current.lock === 'Stand-up in 20 min' &&
            calendar._glanceTitle.text === 'Stand-up' && compact._pillTitle.text === 'Stand-up' && tall._headline.text === 'Stand-up in 20 min' &&
            leads.every(({accent, flight}) => accent.visible && !flight.visible) &&
            joins.every(button => button.mapped && button.accessible_name === 'Join Stand-up') &&
            hasRow(flight.summary) === flightToday && !hasRow(meeting.summary));
        setEvents([{...meeting, date: new Date(Date.now() - 1000)}, flight, other]);
        await until('the flight returns on every surface once the meeting starts', () =>
            shows(clock, `Denver · departs ${time}`) && spec121Icon(icon, takeoff) &&
            source.current.lock === `Flight to Denver departs ${time}` &&
            [calendar._glanceTitle, compact._pillTitle, tall._headline].every(label => label.text === 'Flight to Denver') &&
            leads.every(({accent, flight}) => !accent.visible && flight.mapped && spec121Icon(flight, takeoff)) &&
            joins.every(button => !button.visible) && !hasRow(flight.summary) && hasRow(meeting.summary));

        const airborne = {...flight, date: new Date(Date.now() - 60_000), end: new Date(Date.now() + 44 * 60_000 + 50_000)};
        const beforeLanding = paintedIcon();
        setEvents([airborne, other]);
        await until('landing countdown replaces departure text and icons in every unlocked layout', () =>
            shows(clock, 'Denver · lands in 45 min') && spec121Icon(icon, landing) &&
            calendar._glanceStatus.text === 'UA 1234 · Lands in 45 min' && compact._pillStatus.text === '45 min left' &&
            tall._headlineDetail.text === 'UA 1234 · Lands in 45 min' &&
            leads.every(({accent, ring, flight}) => !accent.visible && !ring.visible && flight.mapped && spec121Icon(flight, landing)) &&
            joins.every(button => !button.visible));
        await checkFlightStatus('45 min left');
        await hideFlight('landing', `until ${spec121Time(airborne.end)}`, beforeLanding,
            'Hide event details shows the calendar icon and end time during landing');
        settings.set_boolean('glance-hide-details', false);

        setEvents([{...airborne, end: new Date(Date.now() + 130 * 60_000 - 5000)}, other]);
        await until('the 4×1 pill shows a landing in 2 hr 10 min', () => compact._pillStatus.text === '2h 10m left');
        await checkFlightStatus('2h 10m left');
        {
            const {_day: day, _shortDay: shortDay, _temperature: temperature, _pillStatus: status,
                _dateButton: date, _weatherButton: weather, _glancePill: action, _glancePillRow: pill, _pillJoin: join,
                _icon: weatherIcon} = compact;
            const labels = [day, shortDay, temperature, status];
            const savedTexts = labels.map(label => label.text), savedJoin = join.visible, savedIcon = weatherIcon.visible;
            const inside = (inner, outer) => inner.x >= outer.x - 1 && inner.y >= outer.y - 1 &&
                inner.right <= outer.right + 1 && inner.bottom <= outer.bottom + 1;
            const whole = (label, section) => {
                const text = label.clutter_text ?? label;
                if (!label.mapped || !text.mapped || !inside(allocatedBounds(label), section))
                    return false;
                const layout = text.get_layout(), [w, h] = layout.get_pixel_size();
                const resourceScale = text.get_resource_scale();
                return !layout.is_ellipsized() && layout.get_line_count() === 1 &&
                    w <= Math.round(text.allocation.get_width() * resourceScale) &&
                    h <= Math.round(text.allocation.get_height() * resourceScale) && inside(allocatedBounds(text), allocatedBounds(label));
            };
            const natural = actor => actor.get_preferred_width(-1)[1];
            const rowCase = async (texts, {withJoin = false, withWeather = true} = {}) => {
                // A clock tick or weather update can restore live text before this frame paints.
                const ready = () => join.visible === withJoin && weatherIcon.visible === withWeather &&
                    labels.every((label, i) => label.text === texts[i]);
                for (let attempt = 0; attempt < 4; attempt++) {
                    join.visible = withJoin;
                    weatherIcon.visible = withWeather;
                    labels.forEach((label, i) => { label.text = texts[i]; });
                    await paintFrame();
                    await paintFrame();
                    if (ready())
                        break;
                }
                if (!ready())
                    return {texts, actual: labels.map(label => label.text), join: join.visible, icon: weatherIcon.visible};
                const [dateBox, weatherBox, pillBox, actionBox] = [date, weather, pill, action].map(allocatedBounds);
                const [fullBox, shortBox] = [day, shortDay].map(allocatedBounds);
                const full = day.opacity === 255;
                const [shown, spare] = full ? [day, shortDay] : [shortDay, day];
                const width = compact.allocation.get_width() - 24 * scale, gap = 8 * scale;
                const eventMin = withJoin ? Math.min(width, Math.ceil(pill.get_preferred_width(-1)[0])) : 0;
                const fullDate = Math.ceil(natural(date));
                const oldDate = Math.min(width - eventMin, Math.max(fullDate, (width - gap * 2) * 0.32));
                const remaining = width - oldDate - 2 * Math.min(gap, (width - oldDate - eventMin) / 4);
                const oldWeather = Math.min(remaining - eventMin, remaining * 23 / 68);
                const oldWidths = [oldDate, oldWeather, remaining - oldWeather];
                const widths = [date, weather, pill].map(actor => actor.allocation.get_width());
                const weatherNeed = withWeather ? Math.ceil(natural(weather)) : oldWeather;
                const eventNeed = Math.ceil(natural(pill) - natural(status.get_parent()) + natural(status));
                const standard = textScale === 1 && !withJoin;
                const fullGap = Math.min(gap, Math.max(0, width - fullDate - eventMin) / 4);
                const expectedFull = fullDate + weatherNeed + eventNeed + 2 * fullGap <= width;
                const joinBox = withJoin ? allocatedBounds(join) : null;
                const checks = {date: full === expectedFull && shown.opacity === 255 && spare.opacity === 0 &&
                    whole(shown, dateBox) && spare.mapped && Object.keys(fullBox).every(key => fullBox[key] === shortBox[key]),
                temperature: withWeather ? whole(temperature, weatherBox) : temperature.mapped && !weatherIcon.mapped &&
                    inside(allocatedBounds(temperature), weatherBox) && widths[1] >= weatherNeed - 0.01,
                event: withJoin ? join.child.text === 'Join' && inside(joinBox, pillBox) && whole(join.child, joinBox)
                    : inside(actionBox, pillBox) && whole(status, actionBox),
                widths: !standard || widths.every((value, i) => Math.abs(value - oldWidths[i]) < 0.01)};
                return Object.values(checks).every(Boolean) ? null :
                    {texts, checks, full, expectedFull, dateOpacities: [day.opacity, shortDay.opacity],
                        widths, oldWidths, fullDate, fullGap, weatherNeed, eventNeed};
            };
            try {
                for (const [full, short] of [['Fri, Dec 11', 'Dec 11'], ['Wed, Sep 30', 'Sep 30'], ['Wed, May 27', 'May 27']]) {
                    const failures = [];
                    for (const temp of ['18°', '-30°', '100°']) {
                        for (const time of ['2h 10m left', 'In 12 min', '12:38 PM']) {
                            const failure = await rowCase([full, short, temp, time]);
                            if (failure)
                                failures.push(failure);
                        }
                    }
                    check(`spec121: 4×1 date, temperature and status fit for ${full}`, !failures.length, {textScale, scale, failures});
                }
                const failure = await rowCase(['Wed, Sep 30', 'Sep 30', '-30°', '2h 10m left'], {withJoin: true});
                check('spec121: 4×1 temperature and Join fit together', !failure, {textScale, scale, failure});
                const placeholderFailure = await rowCase(['Wed, Sep 30', 'Sep 30', 'Weather unavailable', '9h 45m left'],
                    {withWeather: false});
                check('spec121: 4×1 weather placeholder keeps its share beside a long status', !placeholderFailure,
                    {textScale, scale, failure: placeholderFailure});
            } finally {
                labels.forEach((label, i) => { label.text = savedTexts[i]; });
                join.visible = savedJoin;
                weatherIcon.visible = savedIcon;
            }
        }

        const longFlightNow = Date.now();
        const longFlight = fixtureEvent(flight.id, flight.summary, longFlightNow - 60_000,
            longFlightNow + (9 * 60 + 45) * 60_000 - 5000);
        setEvents([longFlight, other]);
        await until('the 4×1 pill shows a landing in 9 hr 45 min', () => compact._pillStatus.text === '9h 45m left');
        await checkFlightStatus('9h 45m left');

        setEvents([current, other]);
        await until('returning to an ordinary event restores the calendar icon and all three accent bars', () =>
            shows(clock, 'Current event · now') && spec121Icon(icon, 'x-office-calendar-symbolic') &&
            leads.every(({accent, ring, flight}) => accent.mapped && !ring.visible && !flight.visible));
        const expired = {...current, date: new Date(Date.now() - 11 * 60_000)};
        setEvents([expired, other]);
        await until('calendar restores the event row after its glance window and both widgets restore their usual layout', () =>
            !card.visible && hasRow(current.summary) &&
            [compact, tall].every(widget => widget._eventButton.visible && widget._weatherButton.visible));
        let changes = 0;
        const id = source.connect('changed', () => changes++);
        try {
            source.tick(new Date(Date.now() + 60_000));
            check('spec121: a minute without a countdown emits no change', changes === 0);
        } finally {
            source.disconnect(id);
        }

        const focusStart = Date.now();
        settings.set_string('focus-phase', 'focus');
        settings.set_int64('focus-end-time', (focusStart + 20 * 60_000 - 5000) * 1000);
        settings.set_int('focus-phase-duration', 25);
        await until('Focus shows a ring in the calendar and both widgets', () => calendar._glanceRing.mapped &&
            calendar._glanceTitle.text === 'Focus · 20 min left' && compact._glanceLeads[0].ring.mapped &&
            tall._glanceLeads[1].ring.mapped && compact._pillStatus.text === '20 min left' &&
            tall._headline.text === 'Focus · 20 min left');
        changes = 0;
        const focusId = source.connect('changed', () => changes++);
        try {
            source.tick(new Date(focusStart + 60_000));
            source.tick(new Date(focusStart + 60_020));
            check('spec121: a Focus minute emits once and refreshes all three texts',
                changes === 1 && calendar._glanceTitle.text === 'Focus · 19 min left' &&
                compact._pillStatus.text === '19 min left' && tall._headline.text === 'Focus · 19 min left');
        } finally {
            source.disconnect(focusId);
        }
        compact._context.noteItem.h = 2;
        compact.set_height((192 - 16) * scale);
        await until('resizing switches a live widget to the headline layout', () =>
            compact._headlineLayout.mapped && !compact._glancePill.visible && compact._footerWeatherButton.mapped);
    } finally {
        settings.set_int('focus-phase-duration', 0);
        menu.close({animate: false});
        board.destroy();
    }
}

async function spec121Glance(ext, check) {
    const settings = ext.stateObj._settings;
    const notifications = new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'});
    const saved = [[settings, 'clock-left-weather'], [settings, 'glance-hide-details'],
        [settings, 'focus-phase-duration'], [settings, 'focus-phase'], [settings, 'focus-end-time'],
        [notifications, 'show-in-lock-screen']]
        .map(([object, key]) => [object, key, object.get_user_value(key)]);
    const clockFeature = await featureReady(ext, 'clock-left');
    const lockFeature = await featureReady(ext, 'lock-screen');
    const clock = clockFeature._clockBox;
    const glanceSource = lockFeature._glance.source;
    const lookupMeetingLink = glanceSource._lookupMeetingLink;
    const meetingLinks = new Map();
    const shield = Main.screenShield;
    const dateMenu = Main.panel.statusArea.dateMenu;
    const {WeatherBadge} = await import(`file://${ext.path}/lib/weather.js`);
    const syncWeather = WeatherBadge.prototype._sync;
    const weatherFixture = {available: true, hasLocation: true, connectObject() {}, disconnectObject() {}, update() {}, info: {
        is_valid: () => true, get_value_temp: () => [true, 18], get_sky: () => 'Clear',
        get_conditions: () => '', get_location: () => null, get_forecast_list: () => [],
        get_value_temp_min: () => [false, 0], get_value_temp_max: () => [false, 0],
        get_icon_name: () => 'weather-clear', get_symbolic_icon_name: () => 'weather-clear-symbolic',
    }};
    const weather = box => box.get_children().find(actor => !actor.has_style_class_name('chromeos-glance-badge') &&
        (actor.has_style_class_name('chromeos-clock-weather') || actor.has_style_class_name('chromeos-lock-weather')));
    const shows = (box, text) => {
        const badge = spec121Badge(box);
        return badge?.visible && spec121BadgeText(badge) === text && !weather(box)?.visible;
    };
    const until = (message, predicate) => waitForCheck(`spec121: ${message}`, predicate, check);
    const calendarReady = () => {
        const source = dateMenu._eventSource;
        return (!('_initialized' in source) || source._initialized) &&
            !driver._pendingProxyCalls?.get(source._dbusProxy);
    };
    let restoreEvents;
    try {
        glanceSource._lookupMeetingLink = async id => meetingLinks.get(id) ?? null;
        await until('stock calendar watch ready', () => glanceSource._releaseEvents && calendarReady());
        const source = dateMenu._eventSource;
        let events = [];
        restoreEvents = spec121Events(source, () => events);
        const setEvents = next => {
            events = next;
            source.emit('changed');
        };
        const showEvent = (summary, begin, end) => {
            const now = Date.now();
            setEvents([{id: 'spec121', date: new Date(now + begin), end: new Date(now + end), summary}]);
        };
        WeatherBadge.prototype._sync = function () {
            const client = this._client;
            this._client = weatherFixture;
            try {
                syncWeather.call(this);
            } finally {
                this._client = client;
            }
        };
        settings.set_int('focus-phase-duration', 0);
        settings.set_boolean('glance-hide-details', false);
        settings.set_boolean('clock-left-weather', false);
        settings.set_boolean('clock-left-weather', true);
        notifications.set_boolean('show-in-lock-screen', true);
        await until('clock starts with weather', () => weather(clock)?.visible && !spec121Badge(clock)?.visible);

        const longTitle = 'Spec 121 calendar fixture with a title long enough to be ellipsized in the clock';
        showEvent(longTitle, 870_000, 3_600_000);
        const clockText = `${longTitle} · in 15 min`;
        await until('clock replaces weather and reads the event', () => shows(clock, clockText) &&
            clock.accessible_name.endsWith(clockText));
        const secondary = ext.stateObj._features.get('secondary-top-bar');
        if (secondary?._bars.size) {
            check('spec121: secondary clocks share the event text', [...secondary._bars.values()].every(bar =>
                shows(bar.clockButton.child, clockText) && bar.clockButton.child.accessible_name.endsWith(clockText)));
        }
        await paintFrame();
        const badge = spec121Badge(clock);
        const [, label, status] = badge.get_children();
        check('spec121: clock uses the calendar icon and ellipsizes only the title',
            badge.get_first_child().icon_name === 'x-office-calendar-symbolic' &&
            label.clutter_text.ellipsize === Pango.EllipsizeMode.END && label.clutter_text.get_layout().is_ellipsized() &&
            status.clutter_text.ellipsize === Pango.EllipsizeMode.NONE &&
            !status.clutter_text.get_layout().is_ellipsized() && status.text === '· in 15 min' &&
            status.width + 0.5 >= status.get_preferred_width(-1)[1]);
        dateMenu._weatherItem._weatherClient.emit('changed');
        check('spec121: weather refresh respects suppression', shows(clock, clockText));

        settings.set_boolean('glance-hide-details', true);
        await until('Hide event details redacts the clock', () => shows(clock, 'in 15 min') &&
            !clock.accessible_name.includes(longTitle));
        settings.set_boolean('clock-left-weather', false);
        check('spec121: glance shows with weather disabled', shows(clock, 'in 15 min') && !weather(clock));
        settings.set_boolean('clock-left-weather', true);
        settings.set_boolean('glance-hide-details', false);

        await spec121Surfaces(ext, {dateMenu, settings, client: weatherFixture, meetingLinks, setEvents, clock, shows, until, check});

        const card = ext.stateObj._features.get('calendar')._glanceCard;
        showEvent('Short event', -60_000, 1500);
        await until('clock and Day card show a short event in progress', () => shows(clock, 'Short event · now') && card.visible);
        await until('weather returns and the Day card hides when the event ends', () =>
            weather(clock)?.visible && !badge.visible && !card.visible);

        meetingLinks.set('spec121', 'https://zoom.us/j/123456789');
        const now = Date.now();
        const flightEnd = new Date(now + 30 * 60_000);
        const connectionStart = new Date(now + 60 * 60_000);
        setEvents([
            {id: 'spec121', date: new Date(now + 870_000), end: new Date(now + 3_600_000), summary: 'Spec 121 meeting'},
            {id: 'spec121-locked-flight', date: new Date(now - 30 * 60_000), end: flightEnd, summary: 'Flight to Denver (UA 1234)'},
            {id: 'spec121-connection', date: connectionStart, end: new Date(now + 14_400_000), summary: 'Flight to Seattle (AS 124)'},
        ]);
        const hasJoin = actor => actor.has_style_class_name?.('chromeos-glance-join') || actor.get_children().some(hasJoin);
        await until('event is available before lock', () =>
            shows(clock, 'Spec 121 meeting · in 15 min') && !!glanceSource.current.meetingLink);
        check('spec121: the top bar has no Join even when the event has a link', !hasJoin(clock));
        shield.lock(false);
        const lock = () => lockFeature._locks.get(shield._dialog);
        await until('unlock-dialog replaces the curtain weather', () => Main.sessionMode.currentMode === 'unlock-dialog' &&
            shows(lock()?.date.get_parent(), 'Spec 121 meeting in 15 min') &&
            lock().large.accessible_name.endsWith('Spec 121 meeting in 15 min'));
        check('spec121: lock clears the link and keeps Join off the curtain and clock',
            !glanceSource.current.meetingLink && !hasJoin(clock) && !hasJoin(lock().date.get_parent()));
        notifications.set_boolean('show-in-lock-screen', false);
        await until('lock notification privacy redacts the curtain and top bar', () =>
            shows(lock()?.date.get_parent(), 'Event in 15 min') && lock().large.accessible_name.endsWith('Event in 15 min') &&
            shows(clock, 'in 15 min') && !clock.accessible_name.includes('Spec 121 meeting'));

        // Advance the retained snapshot past the meeting and then the first flight's landing.
        const lockRow = lock().date.get_parent();
        const lockIcon = spec121Badge(lockRow).get_first_child();
        const clockIcon = badge.get_first_child();
        notifications.set_boolean('show-in-lock-screen', true);
        const landing = new Date(+flightEnd - 2 * 60_000);
        glanceSource._sync(landing);
        check('spec121: the lock curtain and clock show the landing countdown and icon',
            shows(lockRow, 'Flight to Denver lands in 2 min') && spec121Icon(lockIcon, 'andromeda-flight-land-symbolic') &&
            lock().large.accessible_name.endsWith('Flight to Denver lands in 2 min') &&
            shows(clock, 'Denver · lands in 2 min') && spec121Icon(clockIcon, 'andromeda-flight-land-symbolic'));
        notifications.set_boolean('show-in-lock-screen', false);
        glanceSource._sync(landing);
        check('spec121: lock notification privacy hides the flight and plane in both lock surfaces',
            shows(lockRow, `Event until ${spec121Time(flightEnd)}`) && spec121Icon(lockIcon, 'x-office-calendar-symbolic') &&
            shows(clock, `until ${spec121Time(flightEnd)}`) && spec121Icon(clockIcon, 'x-office-calendar-symbolic') &&
            !lock().large.accessible_name.includes('Denver') && !clock.accessible_name.includes('Denver'));
        notifications.set_boolean('show-in-lock-screen', true);
        glanceSource._sync(flightEnd);
        const time = spec121Time(connectionStart);
        check('spec121: the connection shows its departure and takeoff icon on the lock curtain',
            shows(lockRow, `Flight to Seattle departs ${time}`) && spec121Icon(lockIcon, 'andromeda-flight-takeoff-symbolic') &&
            lock().large.accessible_name.endsWith(`Flight to Seattle departs ${time}`));
        settings.set_boolean('glance-hide-details', true);
        glanceSource._sync(flightEnd);
        check('spec121: Hide event details hides the departure in both lock surfaces',
            shows(lockRow, `Event at ${time}`) && spec121Icon(lockIcon, 'x-office-calendar-symbolic') &&
            shows(clock, `at ${time}`) && spec121Icon(clockIcon, 'x-office-calendar-symbolic') &&
            !lock().large.accessible_name.includes('Seattle') && !clock.accessible_name.includes('Seattle'));
    } finally {
        glanceSource._lookupMeetingLink = lookupMeetingLink;
        restoreEvents?.();
        WeatherBadge.prototype._sync = syncWeather;
        const wasLocked = shield.locked;
        if (wasLocked)
            shield.deactivate(false);
        for (const [object, key, value] of saved) {
            if (value)
                object.set_value(key, value);
            else
                object.reset(key);
        }
        dateMenu._weatherItem._weatherClient.emit('changed');
        if (wasLocked) {
            await until('user session restored', () => !shield.locked && Main.sessionMode.currentMode === 'user');
            await until('stock calendar restored', calendarReady);
        }
    }
}

export {spec121Glance, spec121Greeter};
