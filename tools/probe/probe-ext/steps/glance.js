import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GWeather from 'gi://GWeather';
import Pango from 'gi://Pango';
import St from 'gi://St';
import System from 'system';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {allocatedBounds, driver, featureReady, paintFrame, shot, wait, waitForCheck} from '../common.js';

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

function hasDangerClass(actor) {
    return actor.has_style_class_name('chromeos-glance-danger');
}

function spec121TextFits(label, surface, allowEllipsis = false) {
    const text = label instanceof Clutter.Text ? label : label.clutter_text;
    if (!text.mapped || !text.has_allocation() || !surface.has_allocation())
        return false;
    const layout = text.get_layout();
    const [, logical] = layout.get_pixel_extents();
    const scale = text.get_resource_scale();
    const bounds = allocatedBounds(text), outer = allocatedBounds(surface);
    return (allowEllipsis || !layout.is_ellipsized()) && bounds.width > 0 &&
        logical.x + logical.width <= text.allocation.get_width() * scale + 1 &&
        logical.y + logical.height <= text.allocation.get_height() * scale + 1 &&
        bounds.x >= outer.x - 1 && bounds.right <= outer.right + 1 &&
        bounds.y >= outer.y - 1 && bounds.bottom <= outer.bottom + 1;
}

function spec121TextKeeps(label, surface, required) {
    if (!spec121TextFits(label, surface, true))
        return false;
    const offset = label.text.indexOf(required);
    if (offset < 0)
        return false;
    const encoder = new TextEncoder();
    const start = encoder.encode(label.text.slice(0, offset)).length;
    const end = start + encoder.encode(required).length;
    const iter = label.clutter_text.get_layout().get_iter();
    do {
        const run = iter.get_run_readonly();
        if (run && (run.item.analysis.flags & Pango.ANALYSIS_FLAG_IS_ELLIPSIS) &&
            run.item.offset < end && run.item.offset + run.item.length > start)
            return false;
    } while (iter.next_run());
    return true;
}

function spec121Luminance({red, green, blue}) {
    const [r, g, b] = [red, green, blue].map(value => value / 255)
        .map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function spec121Icon(icon, name) {
    if (icon?.gicon instanceof Gio.FileIcon)
        return icon.gicon.get_file().get_basename() === `${name}.svg`;
    return icon?.gicon?.get_names?.().includes(name) || icon?.icon_name === name;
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
    const settings = ext.stateObj._settings;
    const travel = settings.get_user_value('glance-travel');
    const {TravelFetch} = await import(`file://${ext.path}/lib/travelFetch.js`);
    const fetch = TravelFetch.prototype.get;
    let requests = 0;
    try {
        TravelFetch.prototype.get = () => {
            requests++;
            throw new Error('Travel requests are disabled on gdm');
        };
        await paintFrame();
        const clock = ext.stateObj._features.get('clock-left')?._clockBox;
        const curtain = ext.stateObj._features.get('login-screen')?._curtain;
        check('spec121: login clock has no glance badge', !!clock && !spec121Badge(clock));
        const {retainGlanceSource} = await import(`file://${ext.path}/lib/glanceShell.js`);
        check('spec121: login curtain has no glance line and login starts no shared source',
            !spec121Badge(curtain?.dateRow) && !curtain?.secondLine && retainGlanceSource(ext.stateObj._settings) === null);
        events = [{id: 'spec121-flight', date: new Date(now + 60_000),
            end: new Date(now + 9_000_000), summary: 'Flight to Denver (UA 1234)'}];
        source.emit('changed');
        await paintFrame();
        check('spec121: flights show no badge on either login surface',
            !!clock && !spec121Badge(clock) && !spec121Badge(curtain?.dateRow));
        settings.set_boolean('glance-travel', true);
        events = [{id: 'spec121-leave', date: new Date(now + 120 * 60_000),
            end: new Date(now + 150 * 60_000), summary: 'Dentist', location: '214 Oak St'}];
        source.emit('changed');
        await paintFrame();
        check('spec121: enabling Time to leave starts no service or badge on gdm',
            !requests && retainGlanceSource(settings) === null && !spec121Badge(clock) &&
            !spec121Badge(curtain?.dateRow) && !curtain?.secondLine);
    } finally {
        if (travel)
            settings.set_value('glance-travel', travel);
        else
            settings.reset('glance-travel');
        restore();
        TravelFetch.prototype.get = fetch;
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
            tall._footerDate.text === tall._day.text && tall._footerEvent.text === 'Workshop' &&
            tall._footerEventTime.text === spec121Time(other.date) &&
            Math.abs(allocatedBounds(tall._footerDate).x - allocatedBounds(tall._headline).x) <= 1);
        const joins = [calendar._glanceControls.actionButton, compact._pillControls.actionButton, tall._headlineControls.actionButton];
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
            }) && allocatedBounds(compact._pillControls.actionButton).height >= 32 * scale - 1,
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
            const close = calendar._glanceControls.close;
            check('spec121: calendar Tab moves from the event to Close and then Join',
                card.navigate_focus(calendar._glanceOpen, tab, false) && global.stage.get_key_focus() === close &&
                card.navigate_focus(close, tab, false) && global.stage.get_key_focus() === calendar._glanceControls.actionButton);
            for (const button of joins)
                button.emit('clicked', Clutter.BUTTON_PRIMARY);
            check('spec121: Join launches only the link',
                launched.length === 3 && launched.every(uri => uri === url) && !stockTaps && !opened.length,
                {launched, stockTaps, opened: opened.length});
            check('spec121: both widget layouts place Close and Join after the event in the focus chain',
                [[compact, compact._glancePill, compact._pillControls], [tall, tall._headlineButton, tall._headlineControls]]
                    .every(([widget, eventButton, {close, actionButton}]) =>
                        widget.navigate_focus(eventButton, tab, false) && global.stage.get_key_focus() === close &&
                        widget.navigate_focus(close, tab, false) && global.stage.get_key_focus() === actionButton));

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
            tall._headline.text === `Flight to Denver at ${time}` && tall._headlineDetail.text.startsWith('UA 1234 · Boards about ') &&
            leads.every(({accent, ring, flight}) => !accent.visible && !ring.visible && flight.mapped && spec121Icon(flight, takeoff)));
        await checkFlightStatus(time);
        check('spec121: the flight has no duplicate Day row and no Join button',
            !hasRow(flight.summary) && joins.every(button => !button.visible) && !source.current.action);
        await hideFlight('departure', `at ${time}`, beforeDeparture,
            'Hide event details removes the flight name and plane from the clock', () =>
                !clock.accessible_name.includes('Denver') &&
                leads.every(({flight}) => flight.mapped && spec121Icon(flight, takeoff)));
        settings.set_boolean('glance-hide-details', false);

        const meeting = fixtureEvent('spec121-meeting', 'Stand-up', Date.now() + 570_000, Date.now() + 2_970_000);
        // Just before midnight the flight is tomorrow's, so today's list has no row for it.
        const flightToday = flight.date.toDateString() === new Date().toDateString();
        meetingLinks.set(meeting.id, url);
        setEvents([flight, meeting, other]);
        await until('a meeting about to start replaces the departing flight and brings Join back on every surface', () =>
            shows(clock, 'Stand-up · in 10 min') && spec121Icon(icon, calendarIcon) && source.current.lockLine.text === 'Stand-up in 10 min' &&
            calendar._glanceTitle.text === 'Stand-up' && compact._pillTitle.text === 'Stand-up' && tall._headline.text === 'Stand-up in 10 min' &&
            leads.every(({accent, flight}) => accent.visible && !flight.visible) &&
            joins.every(button => button.mapped && button.accessible_name === 'Join Stand-up') &&
            hasRow(flight.summary) === flightToday && !hasRow(meeting.summary));
        setEvents([{...meeting, date: new Date(Date.now() - 1000)}, flight, other]);
        await until('the flight returns on every surface once the meeting starts', () =>
            shows(clock, `Denver · departs ${time}`) && spec121Icon(icon, takeoff) &&
            source.current.lockLine.text === `Flight to Denver departs ${time}` &&
            [calendar._glanceTitle, compact._pillTitle].every(label => label.text === 'Flight to Denver') &&
            tall._headline.text === `Flight to Denver at ${time}` &&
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
                _dateButton: date, _weatherButton: weather, _glancePill: action, _glancePillRow: pill, _pillControls: {actionButton: join},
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
                const eventNeed = Math.ceil(natural(pill) - natural(compact._pillTitle.get_parent()) + natural(status));
                const standard = textScale === 1 && !withJoin;
                const fullGap = Math.min(gap, Math.max(0, width - fullDate - eventMin) / 4);
                // Large Text can leave no room for the weather: then it is gone, never half of it, and the date may use its space.
                const dropped = withJoin && !weather.visible;
                const shortDate = Math.ceil(natural(shortDay));
                const shortGap = Math.min(gap, Math.max(0, width - shortDate - eventMin) / 4);
                const expectedFull = dropped ? fullDate + gap + eventNeed <= width
                    : fullDate + weatherNeed + eventNeed + 2 * fullGap <= width;
                const joinBox = withJoin ? allocatedBounds(join) : null;
                const checks = {date: full === expectedFull && shown.opacity === 255 && spare.opacity === 0 &&
                    whole(shown, dateBox) && spare.mapped && Object.keys(fullBox).every(key => fullBox[key] === shortBox[key]),
                temperature: dropped ? shortDate + weatherNeed + eventNeed + 2 * shortGap > width
                    : withWeather ? whole(temperature, weatherBox) : temperature.mapped && !weatherIcon.mapped &&
                    inside(allocatedBounds(temperature), weatherBox) && widths[1] >= weatherNeed - 1,
                event: withJoin ? join.child.text === 'Join' && inside(joinBox, pillBox) && whole(join.child, joinBox)
                    : inside(actionBox, pillBox) && whole(status, actionBox),
                widths: !standard || widths.every((value, i) => Math.abs(value - oldWidths[i]) <= 1)};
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
            tall._headline.text === 'Focus · 20 min left' && !spec121Badge(clock)?.visible);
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
    const { _lookup: lookupDetails, _weather: glanceWeather, _watchPasses: watchPasses } = glanceSource;
    const meetingLinks = new Map();
    const shield = Main.screenShield;
    const dateMenu = Main.panel.statusArea.dateMenu;
    const {WeatherBadge} = await import(`file://${ext.path}/lib/weather.js`);
    const syncWeather = WeatherBadge.prototype._sync;
    const weatherFixture = {available: true, hasLocation: true, connectObject() {}, disconnectObject() {}, update() {}, info: {
        is_valid: () => true, get_value_temp: () => [true, 18], get_sky: () => 'Clear',
        get_conditions: () => '', get_location: () => null, get_forecast_list: () => [],
        get_value_temp_min: () => [false, 0], get_value_temp_max: () => [false, 0],
        get_value_conditions: () => [false, 0, 0],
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
        glanceSource._weather = weatherFixture;
        glanceSource._watchPasses = () => () => {};
        glanceSource._lookup = async id => {
            const link = await meetingLinks.get(id);
            return link ? {link, location: ''} : null;
        };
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
        const [, label, , status] = badge.get_children();
        check('spec121: clock uses the calendar icon and ellipsizes only the title',
            spec121Icon(badge.get_first_child(), 'x-office-calendar-symbolic') &&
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
        const meetingStart = new Date(now + 570_000);
        const meetingTime = spec121Time(meetingStart);
        const flightEnd = new Date(now + 30 * 60_000);
        const connectionStart = new Date(now + 60 * 60_000);
        setEvents([
            {id: 'spec121', date: meetingStart, end: new Date(now + 3_600_000), summary: 'Spec 121 meeting'},
            {id: 'spec121-locked-flight', date: new Date(now - 30 * 60_000), end: flightEnd, summary: 'Flight to Denver (UA 1234)'},
            {id: 'spec121-connection', date: connectionStart, end: new Date(now + 14_400_000), summary: 'Flight to Seattle (AS 124)'},
        ]);
        const hasJoin = actor => actor.has_style_class_name?.('chromeos-glance-join') || actor.get_children().some(hasJoin);
        await until('event is available before lock', () =>
            shows(clock, `Spec 121 meeting · overlaps at ${meetingTime}`) && !!glanceSource.current.action);
        check('spec121: the top bar has no Join even when the event has a link', !hasJoin(clock));
        shield.lock(false);
        const lock = () => lockFeature._locks.get(shield._dialog);
        await until('unlock-dialog replaces the curtain weather', () => Main.sessionMode.currentMode === 'unlock-dialog' &&
            shows(lock()?.date.get_parent(), `Spec 121 meeting overlaps at ${meetingTime}`) &&
            lock().large.accessible_name.includes(`Spec 121 meeting overlaps at ${meetingTime}`));
        check('spec121: lock clears the link and keeps Join off the curtain and clock',
            !glanceSource.current.action && !hasJoin(clock) && !hasJoin(lock().date.get_parent()));
        notifications.set_boolean('show-in-lock-screen', false);
        await until('lock notification privacy redacts the curtain and top bar', () =>
            shows(lock()?.date.get_parent(), `Event at ${meetingTime}`) && lock().large.accessible_name.includes(`Event at ${meetingTime}`) &&
            shows(clock, `at ${meetingTime}`) && !clock.accessible_name.includes('Spec 121 meeting'));

        // Advance the retained snapshot past the meeting and then the first flight's landing.
        const lockRow = lock().date.get_parent();
        const lockIcon = spec121Badge(lockRow).get_first_child();
        const clockIcon = badge.get_first_child();
        notifications.set_boolean('show-in-lock-screen', true);
        const landing = new Date(+flightEnd - 2 * 60_000);
        glanceSource._sync(landing);
        check('spec121: the lock curtain and clock show the landing countdown and icon',
            shows(lockRow, 'Flight to Denver lands in 2 min') && spec121Icon(lockIcon, 'andromeda-flight-land-symbolic') &&
            lock().large.accessible_name.includes('Flight to Denver lands in 2 min') &&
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
        glanceSource._lookup = lookupDetails;
        glanceSource._weather = glanceWeather;
        glanceSource._watchPasses = watchPasses;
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


async function spec121Revisions(ext, check) {
    const calendar = await featureReady(ext, 'calendar');
    const lockFeature = await featureReady(ext, 'lock-screen');
    const clockFeature = await featureReady(ext, 'clock-left');
    const {GlanceWidget} = await import(`file://${ext.path}/lib/widgets/dashboard.js`);
    const {WeatherBadge} = await import(`file://${ext.path}/lib/weather.js`);
    const source = calendar._glance.source;
    const {stateObj: {_settings: settings}} = ext;
    const dateMenu = Main.panel.statusArea.dateMenu;
    const {menu} = dateMenu;
    const clock = clockFeature._clockBox;
    const shield = Main.screenShield;
    const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
    const until = (message, predicate) => waitForCheck(`spec121: ${message}`, predicate, check);
    const sample = new Date();
    sample.setHours(12, 0, 0, 0);
    const at = offset => new Date(+sample + offset * 60_000);
    const event = (id, summary, start, end) => ({id, summary, date: at(start), end: at(end)});
    const address = event('revisions-address', 'Dentist', 45, 90);
    const review = event('revisions-review', 'Design review', 15, 45);
    const overlap = event('revisions-overlap', 'Budget', 72, 125);
    const flight = event('revisions-flight', 'Flight to Denver (UA 1234)', 360, 490);
    const early = event('revisions-early', 'Breakfast', 1170, 1200);
    const late = event('revisions-late', 'Standup', 1230, 1260);
    const running = event('revisions-running', 'Running', -40, 8);
    const details = new Map([
        [address.id, {place: '214 Oak St', location: '214 Oak St, Springfield', address: true}],
        [review.id, {place: 'Room 4B', location: 'Room 4B', link: 'https://meet.google.com/abc-defg-hij'}],
        [flight.id, {location: '', boarding: {time: '17:35', gate: 'A4'}}],
    ]);
    const notifications = new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'});
    const saved = [[settings, 'glance-hide-details'], [settings, 'glance-dismissed'], [settings, 'glance-travel-asked'],
        [settings, 'clock-left-weather'], [settings, 'focus-phase-duration'], [settings, 'focus-phase'],
        [settings, 'focus-end-time'], [notifications, 'show-in-lock-screen']]
        .map(([object, key]) => [object, key, object.get_user_value(key)]);
    const previous = {_now: source._now, _weather: source._weather, _lookup: source._lookup,
        _watchPasses: source._watchPasses, _passApp: source._passApp};
    const weatherSync = WeatherBadge.prototype._sync;
    const launchUri = Gio.AppInfo.launch_default_for_uri_async;
    const mapsHandler = Gio.AppInfo.get_default_for_uri_scheme;
    const passHandler = Gio.AppInfo.get_default_for_type;
    const pointer = global.stage.context.get_backend().get_default_seat()
        .create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const savedPointer = global.get_pointer().slice(0, 2);
    const move = (x, y) => pointer.notify_absolute_motion(GLib.get_monotonic_time(), Math.round(x), Math.round(y));
    const hover = async actor => {
        const {x, y, width, height} = allocatedBounds(actor);
        move(x + width / 2, y + height / 2);
        await paintFrame();
    };
    const click = async actor => {
        await hover(actor);
        pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
        pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
        await paintFrame();
    };
    // As in GWeather, an icon is the weather of the hour that ends at its time.
    const forecast = (icon, time) => ({is_valid: () => true, is_daytime: () => true, get_icon_name: () => icon,
        get_symbolic_icon_name: () => `${icon}-symbolic`, get_value_update: () => [true, +time / 1000],
        get_value_temp: () => [true, 8], get_value_conditions: () => [false, 0, 0]});
    const weather = {available: true, hasLocation: true, connectObject() {}, disconnectObject() {}, update() {}, info: {
        ...forecast('weather-clear', sample), get_sky: () => 'Clear', get_conditions: () => '',
        get_location: () => null, get_forecast_list: () => [],
        get_value_temp_min: () => [false, 0], get_value_temp_max: () => [false, 0],
    }};
    const wet = () => {
        weather.info.get_forecast_list = () => [forecast('weather-clear', sample), forecast('weather-clear', at(60)),
            forecast('weather-showers', at(120)), forecast('weather-clear', at(180))];
    };
    const dry = () => { weather.info.get_forecast_list = () => []; };
    const badge = spec121Badge(clock);
    const text = actor => actor.visible ? spec121BadgeText(actor) : '';
    const board = new St.Widget({layout_manager: new Clutter.FixedLayout(), width: 752 * scale, height: 270 * scale});
    board.add_accessible_state(Atk.StateType.HORIZONTAL);
    const card = calendar._glanceCard;
    const main = card.get_first_child();
    const second = calendar._glanceSecond;
    const secondChildrenHaveSize = () => second.get_children().every(child => !child.visible ||
        child.has_allocation() && child.allocation.get_width() > 0 && child.allocation.get_height() > 0);
    const launched = [];
    const passes = [];
    let events = [], restoreEvents, now = sample, mapsApp = false, compact, tall;
    const fit = (label, surface = card) => spec121TextFits(label, surface);
    const pillStatusFits = () => fit(compact._pillStatus, compact._glancePillRow) &&
        (!compact._weatherButton.visible || fit(compact._temperature, compact._weatherButton) &&
            compact._icon.has_allocation() && compact._icon.allocation.get_width() >=
                compact._icon.get_preferred_width(-1)[0]);
    const expectedHour = start => spec121Time(at(start)).replace(':00 ', ' ');
    const rain = `Rain at ${expectedHour(60)}`;
    const set = async (offset, entries) => {
        now = at(offset);
        events = entries;
        dateMenu._eventSource.emit('changed');
        await paintFrame();
    };
    const curtain = () => lockFeature._locks.get(shield._dialog);
    try {
        source._now = () => now;
        source._weather = weather;
        source._lookup = async id => details.get(id) ?? null;
        source._watchPasses = (flights, changed) => {
            passes.push({flights, changed});
            return () => {};
        };
        source._passApp = () => true;
        WeatherBadge.prototype._sync = function () {
            const original = this._client;
            this._client = weather;
            try {
                weatherSync.call(this);
            } finally {
                this._client = original;
            }
        };
        Gio.AppInfo.launch_default_for_uri_async = uri => launched.push(uri);
        Gio.AppInfo.get_default_for_uri_scheme = scheme => scheme === 'maps' && mapsApp;
        Gio.AppInfo.get_default_for_type = (mime, uri) => mime === 'application/vnd.apple.pkpass'
            ? {launch: files => launched.push(files[0].get_uri())} : passHandler(mime, uri);
        settings.set_boolean('glance-hide-details', false);
        settings.set_strv('glance-dismissed', []);
        settings.set_boolean('glance-travel-asked', true);
        settings.set_boolean('clock-left-weather', false);
        settings.set_boolean('clock-left-weather', true);
        settings.set_int('focus-phase-duration', 0);
        notifications.set_boolean('show-in-lock-screen', true);
        await until('revision stock calendar watch is ready', () => !!source._releaseEvents);
        restoreEvents = spec121Events(dateMenu._eventSource, () => events);
        Main.uiGroup.add_child(board);
        board.set_position(8 * scale, Math.max(72 * scale, global.stage.height - 285 * scale));
        [compact, tall] = [[4, 1, 0], [8, 2, 90]].map(([w, h, y]) => {
            const widget = new GlanceWidget({settings, client: weather, noteItem: {w, h}, saveConfig() {}});
            widget.set_position(0, y * scale);
            widget.set_size((w * 96 - 16) * scale, (h * 96 - 16) * scale);
            board.add_child(widget);
            return widget;
        });

        menu.open({animate: false});
        calendar._calendar.setDate(sample);
        await set(0, [address]);
        await until('address lead displays on the clock, Day view and both widget sizes', () =>
            text(badge) === 'Dentist · 214 Oak St · in 45 min' &&
            calendar._glanceStatus.text === 'In 45 min · 214 Oak St' &&
            compact._pillStatus.text === 'In 45 min' && tall._headlineDetail.text.startsWith('214 Oak St · '));
        await until('the address countdown fits the 4x1 pill and the card title and status fit the card', () =>
            pillStatusFits() && fit(calendar._glanceTitle) && spec121TextFits(calendar._glanceStatus, main, true));
        const map = calendar._glanceControls.actionButton;
        check('spec121: Map stays local until pressed and is a separate button', map.label === 'Map' && !launched.length);
        map.emit('clicked', Clutter.BUTTON_PRIMARY);
        mapsApp = true;
        compact._pillControls.actionButton.emit('clicked', Clutter.BUTTON_PRIMARY);
        check('spec121: Map uses the browser fallback and the maps handler on press',
            launched[0] === 'https://www.openstreetmap.org/search?query=214%20Oak%20St%2C%20Springfield' &&
            launched[1] === 'maps:q=214%20Oak%20St%2C%20Springfield');
        menu.open({animate: false});

        await set(0, [review]);
        await until('place and Join share the card and both widgets', () => text(badge) === 'Design review · Room 4B · in 15 min' &&
            [map, compact._pillControls.actionButton, tall._headlineControls.actionButton].every(button => button.label === 'Join'));
        const baseline = allocatedBounds(calendar._eventsScroll).height;
        const joinBounds = allocatedBounds(map);
        wet();
        await set(0, [review]);
        await until('a forecast runner-up shows second in the Day view and first in the large widget footer', () =>
            calendar._glanceSecond.mapped && calendar._glanceSecondTitle.text === rain &&
            tall._footerSecondText.text === rain && !tall._footerWeatherButton.visible &&
            text(badge).startsWith('Design review') && compact._pillTitle.text === 'Design review');
        await paintFrame();
        await until('the weather title fits the second row before its detail takes any space', () =>
            secondChildrenHaveSize() && fit(calendar._glanceSecondTitle, second) &&
            (calendar._glanceSecondDetail.opacity === 0 || fit(calendar._glanceSecondDetail, second)));
        check('spec121: the 34 px second row and separator come from the event list',
            Math.abs((baseline - allocatedBounds(calendar._eventsScroll).height) / scale - 35) <= 1 &&
            Math.abs(menu.box.height / scale - 340) <= 1);

        const close = calendar._glanceControls.close;
        global.stage.set_key_focus(menu.actor);
        move(global.stage.width - 1, global.stage.height - 1);
        await paintFrame();
        check('spec121: the close control rests hidden', close.opacity === 0 && close.can_focus);
        await hover(calendar._glanceOpen);
        check('spec121: hover shows Close without moving Join', close.opacity === 255 && close.reactive &&
            Math.abs(allocatedBounds(map).x - joinBounds.x) <= 1);
        await click(close);
        await until('close promotes the forecast and keeps the calendar menu open', () => menu.isOpen &&
            text(badge) === rain && calendar._glanceTitle.text === rain && compact._pillTitle.text === 'Rain' &&
            tall._headline.text === rain && calendar._glanceSnackbar?._button.has_allocation());
        check('spec121: dismissal restores the hidden event to the calendar list',
            calendar._eventRows.some(([title]) => title === review.summary) &&
            settings.get_strv('glance-dismissed').every(key => /^[0-9a-f]{64}:\d+$/u.test(key)));
        const bottomGap = (allocatedBounds(calendar._right).bottom - allocatedBounds(calendar._glanceSnackbar).bottom) / scale;
        check('spec121: the snackbar sits within 16 px of the Day pane bottom', bottomGap >= 0 && bottomGap <= 16, {bottomGap});
        await click(calendar._glanceSnackbar._button);
        await until('Undo restores the event everywhere and leaves the sheet open', () =>
            menu.isOpen && text(badge).includes('Design review') && compact._pillTitle.text === 'Design review' &&
            tall._headline.text.startsWith('Design review') && calendar._glanceTitle.text === 'Design review');
        menu.close({animate: false});
        for (const [widget, controls] of [[compact, compact._pillControls], [tall, tall._headlineControls]]) {
            controls.close.grab_key_focus();
            check('spec121: keyboard focus reveals widget Close and excludes it from drag',
                controls.close.opacity === 255 && widget.containsInput(controls.close) &&
                widget.blocksWidgetDrag(controls.close) && widget.hasTabStops());
            controls.close.emit('clicked', Clutter.BUTTON_PRIMARY);
            const bar = widget._glanceSnackbar;
            check('spec121: widget close dismisses the shared card', source.current.state.kind === 'weather');
            bar._button.emit('clicked', Clutter.BUTTON_PRIMARY);
            await until('widget Undo restores the meeting', () => source.current.state.kind === 'event-soon');
        }
        dry();

        menu.open({animate: false});
        const after = event('revisions-after', 'Next meeting', 16, 62);
        const first = event('revisions-first', 'Earlier meeting', -60, -20);
        details.set(after.id, {link: 'https://meet.google.com/abc-defg-hij', location: ''});
        await set(0, [first, running, after]);
        await until('the last ten minutes show the handoff on each unlocked surface', () =>
            text(badge) === `Next meeting · next at ${spec121Time(at(16))}` &&
            calendar._glanceTitle.text === after.summary && compact._pillTitle.text === after.summary &&
            tall._headline.text.startsWith('Next meeting · next at '));
        await until('the handoff time fits the 4x1 pill and the running meeting fits the card’s second line', () =>
            compact._pillStatus.text === spec121Time(after.date) && pillStatusFits() &&
            compact._glancePill.accessible_name.includes(`Next at ${spec121Time(after.date)}`) &&
            fit(calendar._glanceTitle) && calendar._glanceSecondTitle.text === running.summary &&
            calendar._glanceSecondDetail.text === 'Ends in 8 min' &&
            calendar._glanceSecondDetail.opacity > 0 &&
            fit(calendar._glanceSecondTitle, second) && fit(calendar._glanceSecondDetail, second) &&
            tall._footerSecondText.text === running.summary && tall._footerSecondDetail.text === '· Ends in 8 min' &&
            !tall._footerEventButton.visible);
        check('spec121: the Day list shows the running meeting and leaves the next one to the card',
            calendar._eventRows.some(([title]) => title === running.summary) &&
            !calendar._eventRows.some(([title]) => title === after.summary));
        compact.hide();
        await set(0, []);
        await until('the source clears while the 4x1 widget is unmapped', () => !compact.mapped && !source.current.state);
        compact.show();
        await until('the 4x1 widget remaps with its calendar watch and empty state', () =>
            compact.mapped && compact._eventButton.mapped && !compact._glancePillRow.visible && compact._releases.length === 1);
        await set(45, [review, overlap, {...address, date: at(28), end: at(90)}]);
        await until('overlap appears in the badge, card, both widgets and today’s event list', () =>
            text(badge) === `Budget · overlaps at ${spec121Time(overlap.date)}` &&
            calendar._glanceStatus.text === `Overlaps at ${spec121Time(overlap.date)}` &&
            compact._pillStatus.text === spec121Time(overlap.date) && tall._headline.text.startsWith('Budget overlaps at ') &&
            calendar._eventRows.some(([title, time]) => title === address.summary && time.endsWith(' · overlaps')));

        await set(-30, [flight]);
        await until('flight day stays beside top-bar weather and shows the earlier departure on the widgets and card', () =>
            text(badge) === spec121Time(flight.date) && clock.get_children().some(actor =>
                actor !== badge && actor.has_style_class_name?.('chromeos-clock-weather') && actor.visible) &&
            compact._pillStatus.text === spec121Time(flight.date) && calendar._glanceTitle.text === 'Flight to Denver' &&
            tall._headline.text === `Flight to Denver at ${spec121Time(flight.date)}`);
        const passFile = Gio.File.new_for_path('/tmp/spec121-probe.pkpass');
        passes.at(-1).changed(new Map([[flight.id, {file: passFile, boarding: {time: at(335), gate: 'B12', seat: '14C', group: '3'}}]]));
        weather.info.get_forecast_list = () => [forecast('weather-clear', at(300)), forecast('weather-clear', at(360)),
            forecast('weather-showers', at(420)), forecast('weather-clear', at(480))];
        await set(320, [flight]);
        await until('boarding uses the tertiary look and Pass on all three actionable surfaces', () =>
            text(badge) === 'Gate B12 · boards in 15 min' &&
            [badge, card, compact._glancePillRow, tall._glanceLeads[1].slot, tall._headlineRow].every(actor =>
                actor.has_style_class_name('chromeos-glance-urgent') && !hasDangerClass(actor)) &&
            [map, compact._pillControls.actionButton, tall._headlineControls.actionButton].every(button => button.label === 'Pass'));
        await until('the boarding card fits the countdown and detail and keeps the full accessible name', () =>
            calendar._glanceTitle.text === 'Boards in 15 min' && calendar._glanceStatus.text === 'Gate B12 · Seat 14C' &&
            fit(calendar._glanceTitle, main) && fit(calendar._glanceStatus, main) &&
            calendar._glanceOpen.accessible_name === `Gate B12 · boards in 15 min, Seat 14C · Departs ${spec121Time(flight.date)}`);
        await until('the 4x1 boarding title and status fit with Pass', () => compact._pillTitle.text === 'Gate B12' &&
            fit(compact._pillTitle, compact._glancePillRow) && pillStatusFits());
        await until('the boarding status fits in the main row above a fully allocated second row', () => {
            const status = calendar._glanceStatus;
            if (!status.has_allocation() || !main.has_allocation() || !second.has_allocation() ||
                !secondChildrenHaveSize() || calendar._glanceSecondTitle.text !== `Rain at ${expectedHour(360)}` ||
                !fit(calendar._glanceSecondTitle, second))
                return false;
            const statusBottom = allocatedBounds(status).bottom;
            const layoutText = status.clutter_text;
            const [, logical] = layoutText.get_layout().get_pixel_extents();
            return statusBottom <= Math.min(allocatedBounds(main).bottom, allocatedBounds(second).y) &&
                logical.y + logical.height <= status.allocation.get_height() * layoutText.get_resource_scale() + 1;
        });
        const ink = spec121Luminance(calendar._glanceTitle.get_theme_node().get_foreground_color());
        const fill = spec121Luminance(card.get_theme_node().get_background_color());
        const contrast = (Math.max(ink, fill) + 0.05) / (Math.min(ink, fill) + 0.05);
        check('spec121: the boarding title contrasts with the card', contrast >= 3, {ink, fill, contrast});
        compact._pillControls.actionButton.emit('clicked', Clutter.BUTTON_PRIMARY);
        check('spec121: Pass hands only the matching local file to its handler', launched.at(-1) === passFile.get_uri());
        await set(336, [flight]);
        await until('the boarding time flips the state text on all unlocked surfaces', () =>
            text(badge) === 'Boarding · Gate B12' && calendar._glanceTitle.text === 'Boarding · Gate B12' &&
            compact._pillStatus.text === 'Gate B12' && tall._headline.text === 'Boarding · Gate B12');
        await until('active boarding fits the card and the 4x1 pill', () =>
            fit(calendar._glanceTitle) && fit(calendar._glanceStatus) &&
            fit(compact._pillTitle, compact._glancePillRow) && pillStatusFits());

        dry();
        await set(510, [late]);
        await until('late tomorrow shows in the Day card and widgets and leaves clock weather visible', () =>
            !badge.visible && calendar._glanceTitle.text === `Standup tomorrow at ${spec121Time(late.date)}` &&
            compact._pillStatus.text === spec121Time(late.date) && tall._headline.text.startsWith('Standup tomorrow at '));
        weather.info.get_forecast_list = () => [forecast('weather-clear', at(480)), forecast('weather-clear', at(540)),
            forecast('weather-showers', at(600)), forecast('weather-clear', at(660))];
        await set(510, [late]);
        await until('tomorrow’s second row gives its full width to the title before truncating it', () =>
            calendar._glanceSecondTitle.text === `Standup tomorrow at ${spec121Time(late.date)}` &&
            secondChildrenHaveSize() &&
            (calendar._glanceSecondDetail.opacity === 0 ||
                fit(calendar._glanceSecondTitle, second) && fit(calendar._glanceSecondDetail, second)));
        dry();
        await set(510, [early, late]);
        await until('early tomorrow replaces the clock weather', () => text(badge) === `Breakfast · ${spec121Time(early.date)}`);

        // While locked the production source uses its retained snapshot. Feed the same
        // fixture objects through that snapshot to check both lock lines at each edge.
        menu.close({animate: false});
        shield.lock(false);
        await until('the lock curtain is ready for the revision states', () => curtain()?._glanceBelow.actor.visible);
        const lockAt = (offset, entries) => {
            now = at(offset);
            source._events = entries;
            for (const item of entries) {
                if (details.has(item.id))
                    source._details.set(item, {info: details.get(item.id), request: null});
            }
            source._sync(now);
        };
        const lock = curtain();
        check('spec121: tomorrow keeps weather above it on the lock screen',
            lock._weather.actor.visible && text(lock._glanceBelow.actor) === `Breakfast tomorrow at ${spec121Time(early.date)}`);
        lockAt(-30, [flight]);
        check('spec121: flight day sits beneath the lock date and weather',
            lock._weather.actor.visible && text(lock._glanceBelow.actor) === `Flight to Denver departs ${spec121Time(flight.date)}`);
        settings.set_boolean('glance-hide-details', true);
        check('spec121: flight day vanishes from both lock clock placements under Hide details',
            lock._weather.actor.visible && !lock._glanceBelow.actor.visible && !badge.visible);
        settings.set_boolean('glance-hide-details', false);
        wet();
        lockAt(0, [review]);
        check('spec121: lock shows meeting place and the public weather runner-up',
            text(lock._glance.actor) === 'Design review · Room 4B in 15 min' &&
            text(lock._glanceBelow.actor) === rain && lock.large.accessible_name.includes(rain));
        notifications.set_boolean('show-in-lock-screen', false);
        check('spec121: lock notification privacy hides place on the first line and keeps weather on the second',
            text(lock._glance.actor) === 'Event in 15 min' && text(lock._glanceBelow.actor) === rain &&
            !lock.large.accessible_name.includes('Room 4B'));
        notifications.set_boolean('show-in-lock-screen', true);
        lockAt(16, [review]);
        check('spec121: a meeting in progress shows now and keeps its known place on the lock screen',
            text(lock._glance.actor) === 'Design review · Room 4B now');
        lockAt(0, []);
        check('spec121: a weather alert can take over the lock weather line', text(lock._glance.actor) === rain &&
            !lock._weather.actor.visible);
        dry();
        lockAt(0, [address]);
        check('spec121: the address lead reaches the lock screen',
            text(lock._glance.actor) === 'Dentist · 214 Oak St in 45 min');
        lockAt(0, [first, running, after]);
        check('spec121: the handoff and running meeting get distinct lock lines',
            text(lock._glance.actor) === `Next meeting next at ${spec121Time(after.date)}` &&
            text(lock._glanceBelow.actor) === `${running.summary} ends in 8 min`);
        lockAt(45, [overlap, {...address, date: at(28), end: at(90)}]);
        check('spec121: an overlap reaches the lock screen',
            text(lock._glance.actor) === `Budget overlaps at ${spec121Time(overlap.date)}`);
        lockAt(0, []);
        const focusStart = +now;
        settings.set_string('focus-phase', 'focus');
        settings.set_int64('focus-end-time', (focusStart + 600_000) * 1000);
        settings.set_int('focus-phase-duration', 25);
        check('spec121: Focus leaves the lock date and weather alone',
            lock._weather.actor.visible && !lock._glance.actor.visible && !lock._glanceBelow.actor.visible && !badge.visible);
        settings.set_int('focus-phase-duration', 0);
        lockAt(323, [flight]);
        check('spec121: boarding reaches the lock screen with the gate and tertiary look',
            text(lock._glance.actor) === 'Gate A4 · boards in 12 min' &&
            lock._glance.actor.has_style_class_name('chromeos-glance-urgent') && !hasDangerClass(lock._glance.actor) &&
            !source.current.action);
        settings.set_boolean('glance-hide-details', true);
        check('spec121: private boarding publishes only the departure time and calendar icon',
            text(lock._glance.actor) === `Event at ${spec121Time(flight.date)}` &&
            spec121Icon(lock._glance.actor.get_first_child(), 'x-office-calendar-symbolic') &&
            !lock._glance.actor.has_style_class_name('chromeos-glance-urgent'));
    } finally {
        menu.close({animate: false});
        if (shield.locked)
            shield.deactivate(false);
        restoreEvents?.();
        Object.assign(source, previous);
        WeatherBadge.prototype._sync = weatherSync;
        Gio.AppInfo.launch_default_for_uri_async = launchUri;
        Gio.AppInfo.get_default_for_uri_scheme = mapsHandler;
        Gio.AppInfo.get_default_for_type = passHandler;
        for (const [object, key, value] of saved) {
            if (value)
                object.set_value(key, value);
            else
                object.reset(key);
        }
        board.destroy();
        move(...savedPointer);
        dateMenu._weatherItem._weatherClient.emit('changed');
        await until('user session restored after revision checks', () => !shield.locked && Main.sessionMode.currentMode === 'user');
    }
}

async function spec121MoreSources(ext, check) {
    const calendar = await featureReady(ext, 'calendar');
    await featureReady(ext, 'desktop');
    const clock = await featureReady(ext, 'clock-left');
    const {GlanceWidget} = await import(`file://${ext.path}/lib/widgets/dashboard.js`);
    const {stateObj: {_settings: settings}} = ext;
    const {source} = calendar._glance;
    const dateMenu = Main.panel.statusArea.dateMenu;
    const badge = spec121Badge(clock._clockBox);
    const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
    const sample = new Date();
    const at = offset => new Date(sample.getFullYear(), sample.getMonth(), sample.getDate(), 12, offset);
    const event = (id, summary, start, end) => ({id, summary, date: at(start), end: at(end)});
    const restaurant = event('rev8-table', 'Reservation at The Oak', 110, 165);
    const timedStay = event('rev8-hotel', 'Stay at Oak Lodge', 180, 1320);
    const allDayStay = event('rev8-all-day', 'Stay at Oak Lodge', -2160, 720);
    const previous = {_now: source._now, _weather: source._weather, _lookup: source._lookup};
    const saved = ['glance-hide-details', 'glance-dismissed', 'glance-travel-asked', 'focus-phase-duration', 'phone-enabled',
        'desktop-widgets-enabled'].map(key => [key, settings.get_user_value(key)]);
    const until = (label, predicate) => waitForCheck(`spec121: ${label}`, predicate, check);
    const board = new St.Widget({layout_manager: new Clutter.FixedLayout(), width: 368 * scale, height: 270 * scale});
    board.add_accessible_state(Atk.StateType.HORIZONTAL);
    const weather = {available: true, hasLocation: true, connectObject() {}, disconnectObject() {}, update() {}, info: {
        is_valid: () => true, get_value_temp: () => [true, 18], get_sky: () => 'Clear',
        get_conditions: () => '', get_location: () => null, get_forecast_list: () => [],
        get_value_temp_min: () => [false, 0], get_value_temp_max: () => [false, 0],
        get_value_conditions: () => [false, 0, 0],
        get_icon_name: () => 'weather-clear', get_symbolic_icon_name: () => 'weather-clear-symbolic',
    }};
    let now = at(0), events = [], restoreEvents, restorePhone, compact, tall;
    const set = (offset, entries = []) => {
        now = at(offset);
        events = entries;
        dateMenu._eventSource.emit('changed');
    };
    // Keep the sample clocks alongside live store updates, entirely in the Glance source.
    const setClocks = source.setClocks.bind(source);
    let liveClocks, fixtureClocks = [], clocksChanged = 0;
    const syncClocks = () => setClocks(settings.get_boolean('desktop-widgets-enabled') ? [...liveClocks, ...fixtureClocks] : []);
    const publishClocks = (...clocks) => {
        fixtureClocks = clocks;
        syncClocks();
    };
    const visibleLabels = actor => !actor.mapped || !actor.opacity ? []
        : actor instanceof St.Label ? [actor] : actor.get_children().flatMap(visibleLabels);
    const legible = (label, footer) => {
        if (!spec121TextFits(label, footer, true))
            return false;
        const layout = label.clutter_text.get_layout();
        if (!layout.is_ellipsized())
            return true;
        let chars = 0;
        const iter = layout.get_iter();
        do {
            const run = iter.get_run_readonly();
            if (run && !(run.item.analysis.flags & Pango.ANALYSIS_FLAG_IS_ELLIPSIS))
                chars += run.item.num_chars;
        } while (iter.next_run());
        return chars >= 3;
    };
    const nonOverlapping = actors => {
        if (!actors.every(actor => actor.has_allocation()))
            return false;
        const bounds = actors.map(allocatedBounds).sort((a, b) => a.x - b.x);
        return bounds.every((box, i) => box.width > 0 && (!i || bounds[i - 1].right <= box.x + 1));
    };
    const fits = (label, actor) => spec121TextFits(label, actor);
    const show = (kind, cardTitle, pillStatus, detail) => until(`${kind} shows in the Day pane and both widget sizes`, () =>
        source.current.state?.kind === kind && calendar._glanceCard.mapped &&
        calendar._glanceTitle.text === cardTitle && compact._glancePill.mapped &&
        compact._pillStatus.text === pillStatus && tall._headlineLayout.mapped &&
        tall._headlineDetail.text === detail &&
        (!pillStatus || fits(compact._pillStatus, compact._glancePillRow)));
    try {
        source._now = () => now;
        source._weather = null;
        source._lookup = async () => ({address: true, place: '214 Oak St', location: '214 Oak St'});
        settings.set_boolean('glance-hide-details', false);
        settings.set_strv('glance-dismissed', []);
        settings.set_boolean('glance-travel-asked', true);
        settings.set_int('focus-phase-duration', 0);
        settings.set_boolean('desktop-widgets-enabled', true);
        settings.set_boolean('phone-enabled', true);
        liveClocks = source._clocks;
        source.setClocks = list => {
            liveClocks = list;
            syncClocks();
        };
        clocksChanged = settings.connect_after('changed::desktop-widgets-enabled', syncClocks);
        await until('more sources calendar watch is ready', () => !!source._releaseEvents);
        restoreEvents = spec121Events(dateMenu._eventSource, () => events);
        Main.uiGroup.add_child(board);
        board.set_position(8 * scale, Math.max(72 * scale, global.stage.height - 285 * scale));
        [compact, tall] = [1, 2].map(h => {
            const widget = new GlanceWidget({settings, client: weather, now: () => now, noteItem: {w: 4, h}, saveConfig() {}});
            widget.set_position(0, h === 1 ? 0 : 90 * scale);
            widget.set_size(368 * scale, (h * 96 - 16) * scale);
            board.add_child(widget);
            return widget;
        });
        dateMenu.menu.open({animate: false});
        const timer = offset => ({kind: 'clock-timer', config: {state: {deadline: +at(offset)}}});
        const alarm = {kind: 'clock-alarm', config: {alarm: {enabled: true, hour: 7, minute: 0, repeat: 'daily'}}};
        publishClocks(timer(5));
        await show('timer', 'Timer · 5 min left', '5 min left', `Ends at ${spec121Time(at(5))}`);
        await until('timer badge, close control and passive card', () => spec121BadgeText(badge) === 'Timer · 5 min' &&
            fits(calendar._glanceTitle, calendar._glanceCard) && calendar._glanceControls.close.can_focus &&
            !calendar._glanceOpen.reactive && !compact._glancePill.reactive && !tall._headlineButton.reactive);
        calendar._glanceControls.close.emit('clicked', Clutter.BUTTON_PRIMARY);
        check('spec121: Close dismisses a timer and shows Undo', !source.current.state && !!calendar._glanceSnackbar);
        calendar._glanceSnackbar._button.emit('clicked', Clutter.BUTTON_PRIMARY);
        await show('timer', 'Timer · 5 min left', '5 min left', `Ends at ${spec121Time(at(5))}`);
        settings.set_boolean('desktop-widgets-enabled', false);
        await until('desktop widgets off removes the timer', () => !source.current.state && !calendar._glanceCard.visible);
        settings.set_boolean('desktop-widgets-enabled', true);
        const later = event('rev8-next', 'Later appointment with the planning committee', 500, 540);
        set(360, [later]);
        publishClocks(timer(365), alarm);
        const ring = spec121Time(at(1140));
        await until('an alarm fills the second row and footer beside a timer', () =>
            calendar._glanceSecondDetail.text === `At ${ring}` && tall._footerSecondDetail.text === `· At ${ring}` &&
            tall._footerEvent.text === later.summary && tall._footerEventTime.text === spec121Time(later.date) &&
            fits(calendar._glanceSecondDetail, calendar._glanceSecond) && fits(tall._footerSecondDetail, tall._footerSecond));
        const footer = tall._footerSecond.get_parent();
        await until('the timer footer has legible, non-overlapping items and a whole event time if shown', () => {
            const items = footer.get_children().filter(actor => actor.mapped && actor.opacity > 0);
            const labels = visibleLabels(footer);
            return items.includes(tall._footerSecond) && labels.every(label => legible(label, footer)) &&
                nonOverlapping(items) && nonOverlapping(labels) &&
                (!tall._footerEventButton.mapped || fits(tall._footerEventTime, tall._footerEventButton));
        });
        await until('the timer footer omits the date', () => !tall._footerDateButton.visible);
        await paintFrame();
        System.gc();
        publishClocks(alarm);
        set(360);
        await show('alarm', `Alarm at ${ring}`, `At ${ring}`, 'Tomorrow · Daily');
        await paintFrame();
        await until('date and weather return with an opaque footer separator after collection', () => {
            const dots = footer.get_children().filter(actor => actor.mapped && actor instanceof St.Label);
            return tall._footerDateButton.mapped && tall._footerWeatherButton.mapped &&
                dots.length === 1 && dots[0] === footer.get_child_at_index(3) && dots[0].opacity === 255;
        });
        check('spec121: alarm stays off the badge and leaves its card passive', !badge.visible &&
            !calendar._glanceOpen.reactive && !source.current.lockLine.text);
        settings.set_boolean('desktop-widgets-enabled', false);
        await until('desktop widgets off removes the alarm', () => !source.current.state);

        const phone = await featureReady(ext, 'phone');
        const devices = phone.devices;
        const pixel = {id: 'probe-low-phone', name: 'Pixel', type: 'phone', connected: true, paired: true,
            battery: {level: 15, charging: false, iconName: 'battery-low-symbolic'},
            actions: {ring: true, mount: false}, connectivityReport: null};
        Object.defineProperty(devices, 'list', {configurable: true, value: [pixel]});
        restorePhone = () => {
            delete devices.list;
            if (phone.devices === devices)
                phone.emit('changed');
        };
        phone.emit('changed');
        set(0, [restaurant]);
        await show('phone-low', 'Phone at 15%', 'At 15%', 'Table at The Oak in 110 min');
        settings.set_boolean('glance-hide-details', true);
        await show('phone-low', 'Phone at 15%', 'At 15%', 'Event in 110 min');
        check('spec121: the clock keeps the public battery percentage', spec121BadgeText(badge) === 'Phone at 15%');
        restorePhone();
        restorePhone = null;
        settings.set_boolean('phone-enabled', false);
        await until('Phone Link off removes the battery warning', () => !source.current.state);

        settings.set_boolean('glance-hide-details', false);
        set(60, [restaurant]);
        await show('event-ahead', 'Table at The Oak', 'In 50 min', `214 Oak St · ${spec121Time(at(110))} – ${spec121Time(at(165))}`);
        check('spec121: restaurant has its own icon and Map button',
            spec121Icon(calendar._glanceFlight, 'andromeda-restaurant-symbolic') &&
            calendar._glanceControls.actionButton.label === 'Map' && compact._pillControls.actionButton.visible);
        set(0, [timedStay]);
        const from = `From ${spec121Time(at(180))}`;
        await show('hotel-in', 'Check in at Oak Lodge', from, `${from} · Oak Lodge`);
        await until('check-in leads with its time on the card, has Map and sits on the second lock line', () =>
            calendar._glanceStatus.text === `${from} · 1 night · 214 Oak St` &&
            compact._pillTitle.text === 'Check in' && tall._headline.text === 'Check in' &&
            source.current.action?.label === 'Map' && source.current.lockBelow.title === 'Check in at Oak Lodge');
        set(1110, [allDayStay]);
        await show('hotel-out', 'Check out of Oak Lodge', 'Oak Lodge', 'Oak Lodge');
        await until('the checkout pill shows its full title and hotel name, and the card keeps Map', () =>
            compact._pillTitle.text === 'Check out' && fits(compact._pillTitle, compact._glancePillRow) &&
            tall._headline.text === 'Check out' && calendar._glanceStatus.text === '214 Oak St' &&
            source.current.action?.label === 'Map' && source.current.lockBelow.status === '');
    } finally {
        dateMenu.menu.close({animate: false});
        restorePhone?.();
        board.destroy();
        Object.assign(source, previous);
        restoreEvents?.();
        if (clocksChanged) {
            settings.disconnect(clocksChanged);
            delete source.setClocks;
            source.setClocks(liveClocks);
        }
        for (const [key, value] of saved) {
            if (value)
                settings.set_value(key, value);
            else
                settings.reset(key);
        }
    }
}

async function spec121Leave(ext, check) {
    const {stateObj: {_settings: settings}} = ext;
    const {TravelFetch} = await import(`file://${ext.path}/lib/travelFetch.js`);
    const {askTravelConsent} = await import(`file://${ext.path}/lib/travelConsent.js`);
    const {GlanceWidget} = await import(`file://${ext.path}/lib/widgets/dashboard.js`);
    const calendar = await featureReady(ext, 'calendar');
    const lockFeature = await featureReady(ext, 'lock-screen');
    const clock = (await featureReady(ext, 'clock-left'))._clockBox;
    const {source} = calendar._glance;
    const {menu, _eventSource: eventSource} = Main.panel.statusArea.dateMenu;
    const shield = Main.screenShield;
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const notifications = new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'});
    const saved = [[settings, 'glance-hide-details'], [settings, 'glance-dismissed'], [settings, 'glance-travel'],
        [settings, 'glance-travel-asked'], [settings, 'tips-used'], [settings, 'focus-phase-duration'], [notifications, 'show-in-lock-screen']]
        .map(([object, key]) => [object, key, object.get_user_value(key)]);
    const sample = new Date();
    sample.setHours(12, 0, 0, 0);
    const at = minutes => new Date(+sample + minutes * 60_000);
    const event = {id: 'spec121-leave', date: at(120), end: at(150),
        summary: 'Dentist appointment with a deliberately long title for the narrow pill'};
    const place = '214 Oak Street, Springfield';
    const details = {address: true, place, location: `${place}, Suite 5`};
    const plan = {leaveBy: at(90), minutes: 20, mode: 'car'};
    const undo = {};
    let now = sample, events = [], restoreEvents, active = false, offer = true, travel = null;
    let pending = null, presses = 0, undos = 0, realRequests = 0, realFixes = 0;
    const fixtureStart = {lat: 37.779, lon: -122.418};
    const stub = {
        locate: () => fixtureStart,
        setActive(value) { active = value; },
        setEvents() {},
        nextEdge: () => Infinity,
        travel: () => travel ?? (active && offer ? {offer: true} : null),
        busy: () => !!pending,
        press: () => new Promise(resolve => {
            presses++;
            pending = resolve;
            source._sync(now);
        }),
        undo(token) {
            if (token !== undo)
                return false;
            undos++;
            offer = true;
            travel = null;
            source._sync(now);
            return true;
        },
    };
    const previous = {_travel: source._travel, _lookup: source._lookup, _now: source._now, _weather: source._weather};
    const restoreFetch = TravelFetch.prototype.get;
    const restoreLocate = previous._travel._locate;
    const finish = (reply, found = null) => {
        const resolve = pending;
        pending = null;
        if (found && stub.locate()) {
            travel = found;
            offer = false;
        } else if (reply.match || reply.kind === 'no-address') {
            offer = false;
        }
        source._sync(now);
        resolve?.(reply);
    };
    const theme = St.ThemeContext.get_for_stage(global.stage);
    const scale = theme.scale_factor;
    const textScale = iface.get_double('text-scaling-factor');
    const textScaleValue = iface.get_user_value('text-scaling-factor');
    const normalDpi = theme.get_resolution() / textScale;
    const atTextScale = factor => Math.abs(theme.get_resolution() - normalDpi * factor) < 0.1;
    let textScaleChanged = false;
    const restoreTextScale = () => {
        if (!textScaleChanged)
            return;
        if (textScaleValue)
            iface.set_value('text-scaling-factor', textScaleValue);
        else
            iface.reset('text-scaling-factor');
        textScaleChanged = false;
    };
    const board = new St.Widget({layout_manager: new Clutter.FixedLayout(), width: 752 * scale, height: 270 * scale});
    board.add_accessible_state(Atk.StateType.HORIZONTAL);
    const badge = spec121Badge(clock);
    const card = calendar._glanceCard;
    const lock = () => lockFeature._locks.get(shield._dialog)?._glance.actor;
    const urgent = actor => actor.has_style_class_name('chromeos-glance-urgent');
    const bars = parent => parent?.get_children().filter(actor => actor instanceof St.Widget && actor.has_style_class_name('andromeda-desktop-snackbar')) ?? [];
    const bar = parent => bars(parent).at(-1);
    const noBars = () => !bar(calendar._right) && !bar(Main.uiGroup);
    const dialog = () => Main.layoutManager.modalDialogGroup.get_children().find(actor =>
        actor.dialogLayout?._dialog.has_style_class_name('andromeda-travel-consent'));
    const unanswered = () => !settings.get_boolean('glance-travel') && !settings.get_boolean('glance-travel-asked') &&
        !presses && !active;
    const until = (message, predicate) => waitForCheck(`spec121 leave: ${message}`, predicate, check, () => ({scale, textScale}));
    const showTime = spec121Time(event.date), leaveTime = spec121Time(plan.leaveBy);
    const stages = [
        [45, `Leave by ${leaveTime}`, `leave by ${leaveTime}`, 'leave-ahead', false],
        [80, 'Leave in 10 min', 'leave in 10 min', 'leave', false],
        [90, 'Leave now', 'leave now', 'leave', true],
    ];
    let compact, tall;
    const set = minutes => {
        now = at(minutes);
        source._sync(now);
    };
    const press = async button => {
        await until('the Travel time button is ready', () => button.mapped && button.reactive && button.label === 'Travel time');
        const count = presses;
        button.emit('clicked', Clutter.BUTTON_PRIMARY);
        await until('press enters the stub', () => !!pending && presses === count + 1);
    };
    const expectBar = async (parent, text, withUndo) => {
        await until(`reply shows ${text}`, () => bar(parent)?.get_first_child().text === text && !!bar(parent)._button === withUndo);
        return bar(parent);
    };
    try {
        TravelFetch.prototype.get = () => {
            realRequests++;
            throw new Error('Travel requests are disabled in this probe');
        };
        previous._travel._locate = async () => {
            realFixes++;
            return fixtureStart;
        };
        previous._travel.setActive(false);
        Object.assign(source, {_travel: stub, _lookup: async () => details, _now: () => now, _weather: null});
        settings.set_boolean('glance-hide-details', false);
        settings.set_strv('glance-dismissed', []);
        settings.set_int('focus-phase-duration', 0);
        notifications.set_boolean('show-in-lock-screen', true);
        settings.set_boolean('glance-travel', false);
        settings.set_boolean('glance-travel-asked', false);
        await until('calendar watch is ready', () => !!source._releaseEvents);
        restoreEvents = spec121Events(eventSource, () => events);
        Main.uiGroup.add_child(board);
        board.set_position(8 * scale, Math.max(72 * scale, global.stage.height - 285 * scale));
        const weather = {available: false, hasLocation: false, connectObject() {}, disconnectObject() {}, update() {}};
        [compact, tall] = [[4, 1, 0], [8, 2, 90]].map(([w, h, y]) => {
            const widget = new GlanceWidget({settings, client: weather, now: () => now, noteItem: {w, h}, saveConfig() {}});
            widget.set_position(0, y * scale);
            widget.set_size((w * 96 - 16) * scale, (h * 96 - 16) * scale);
            board.add_child(widget);
            return widget;
        });
        const buttons = [calendar._glanceControls, compact._pillControls, tall._headlineControls].map(controls => controls.actionButton);
        const [cardButton, pillButton, largeButton] = buttons;
        menu.open({animate: false});
        calendar._calendar.setDate(sample);
        events = [event];
        eventSource.emit('changed');
        const offerFits = () => source.current.state?.kind === 'travel-offer' && !badge.visible && !source.current.lockLine.text &&
            calendar._glanceTitle.text === event.summary && calendar._glanceStatus.text === `${showTime} · ${place}` &&
            compact._pillTitle.text === event.summary && compact._pillStatus.text === `At ${showTime}` &&
            tall._headlineDetail.text === `At ${showTime} · ${place}` &&
            spec121TextKeeps(calendar._glanceStatus, card, showTime) && spec121TextKeeps(tall._headlineDetail, tall._headlineLayout, showTime) &&
            spec121TextFits(compact._pillStatus, compact._glancePillRow) && compact._pillTitle.has_allocation() &&
            compact._pillTitle.clutter_text.get_layout().is_ellipsized() &&
            buttons.every(button => button.label === 'Travel time' && button.accessible_name === `Find the travel time to ${place}` &&
                spec121TextFits(button.child, button));
        await until('the offer fits on the calendar and both widgets while Time to leave is off', () => offerFits() && unanswered());
        if (GLib.getenv('GSETTINGS_BACKEND') === 'keyfile') {
            for (const factor of [1.25, 1.5]) {
                textScaleChanged = true;
                iface.set_double('text-scaling-factor', factor);
                await until(`the offer keeps the 4×1 time and button whole at text scale ${factor}`,
                    () => atTextScale(factor) && offerFits());
            }
            restoreTextScale();
            await until('the offer fits again at the original text scale', () => atTextScale(textScale) && offerFits());
        }
        settings.set_boolean('glance-hide-details', true);
        await until('privacy keeps the offer on the calendar and widgets only', offerFits);
        settings.set_boolean('glance-hide-details', false);

        const openConsent = async button => {
            await until('the unanswered Travel time button is ready', () => button.mapped && button.reactive && button.label === 'Travel time');
            button.emit('clicked', Clutter.BUTTON_PRIMARY);
            await until('consent closes the calendar and focuses No thanks without activating travel', () => {
                const decline = dialog()?.buttonLayout.get_first_child();
                return decline?.mapped && decline.label === 'No thanks' && global.stage.get_key_focus() === decline &&
                    !menu.isOpen && unanswered();
            });
        };
        const dialogFits = () => {
            const prompt = dialog();
            if (!prompt)
                return false;
            const surface = prompt.dialogLayout._dialog;
            const [title, body, hint] = prompt.contentLayout.get_children();
            const [decline, accept] = prompt.buttonLayout.get_children();
            return title.text === 'Know when to leave?' &&
                body.text === "To show travel times, Andromeda sends this event's address to OpenStreetMap, and your rounded location to a routing service. It checks the route again before events at places you've looked up. These services see your IP address and may keep logs for a few days." &&
                hint.text === 'You can change this in Settings, under Top Bar.' &&
                decline.label === 'No thanks' && accept.label === 'Turn on' &&
                [title, body, hint, decline.child, accept.child].every(label => spec121TextFits(label, surface)) &&
                body.clutter_text.get_layout().get_line_count() > 1;
        };
        await openConsent(cardButton);
        await until('the consent text and buttons fit', dialogFits);
        if (GLib.getenv('GSETTINGS_BACKEND') === 'keyfile') {
            for (const factor of [1.25, 1.5]) {
                textScaleChanged = true;
                iface.set_double('text-scaling-factor', factor);
                await until(`the consent text and buttons fit at text scale ${factor}`, () => atTextScale(factor) && dialogFits());
            }
            restoreTextScale();
            await until('the consent dialog fits at the original text scale', () => atTextScale(textScale) && dialogFits());
        }
        const keyboard = global.stage.context.get_backend().get_default_seat().create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
        keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Escape, Clutter.KeyState.PRESSED);
        keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Escape, Clutter.KeyState.RELEASED);
        await until('Escape closes consent without an answer', () => !dialog() && unanswered());

        await openConsent(pillButton);
        settings.set_boolean('glance-travel-asked', true);
        await until('an external answer closes the dialog without continuing the press', () => !dialog() && !presses &&
            !settings.get_boolean('glance-travel') && !source.current.action);
        settings.set_boolean('glance-travel-asked', false);

        set(65);
        await openConsent(largeButton);
        dialog()?.buttonLayout.get_first_child().emit('clicked', Clutter.BUTTON_PRIMARY);
        await until('No thanks records the answer without activating travel', () => !dialog() &&
            settings.get_boolean('glance-travel-asked') && !settings.get_boolean('glance-travel') && !presses && !active);
        menu.open({animate: false});
        await until('No thanks brings back Map on every surface', () => buttons.every(button => button.label === 'Map'));
        set(0);
        await until('the answered prompt stays away at the early lead', () => !source.current.action && !source.current.state);

        settings.set_boolean('glance-travel-asked', false);
        await until('the calendar offer is ready for Turn on', offerFits);
        const monitor = Main.layoutManager.findIndexForActor(cardButton);
        await openConsent(cardButton);
        dialog()?.buttonLayout.get_last_child().emit('clicked', Clutter.BUTTON_PRIMARY);
        await until('Turn on records the answer and continues the same press', () => !dialog() && !menu.isOpen &&
            settings.get_boolean('glance-travel-asked') && settings.get_boolean('glance-travel') && active && presses === 1 && !!pending);
        finish({kind: 'no-route'});
        const consentBar = await expectBar(Main.uiGroup, "Couldn't find a route", false);
        await until('the continued press replies on the monitor of the calendar button', () =>
            consentBar?.has_allocation() && Main.layoutManager.findIndexForActor(consentBar) === monitor);
        consentBar?.destroy();
        menu.open({animate: false});
        await until('the enabled offer fits on every surface', offerFits);

        const widths = buttons.map(button => button.allocation.get_width());
        await press(cardButton);
        await until('all offer buttons stay the same width while insensitive', () => menu.isOpen &&
            buttons.every((button, i) => button.has_allocation() && !button.reactive && !button.can_focus &&
                button.allocation.get_width() === widths[i]));
        finish({kind: 'estimate', match: '214 Oak Street, Springfield', minutes: 20, mode: 'car', undo}, plan);
        const estimate = await expectBar(calendar._right, '214 Oak Street, Springfield · about 20 min by car', true);
        estimate?._button.emit('clicked', Clutter.BUTTON_PRIMARY);
        await until('Undo forgets the place and brings back the offer everywhere', () => undos === 1 && offerFits());

        await press(cardButton);
        menu.close({animate: false});
        finish({kind: 'saved', match: '214 Oak Street, Springfield', undo});
        const savedBar = await expectBar(Main.uiGroup, '214 Oak Street, Springfield saved', true);
        savedBar?._button.emit('clicked', Clutter.BUTTON_PRIMARY);
        await until('the desktop Undo also brings back the offer', () => undos === 2 && source.current.state?.kind === 'travel-offer');
        await press(pillButton);
        finish({kind: 'no-start', match: place, undo});
        const noStartBar = await expectBar(Main.uiGroup, `${place} saved. Set a starting address in Settings to see travel times`, true);
        noStartBar?._button.emit('clicked', Clutter.BUTTON_PRIMARY);
        await until('Undo forgets the match found without a start', () => undos === 3 && source.current.state?.kind === 'travel-offer');
        await press(pillButton);
        finish({kind: 'no-address'});
        (await expectBar(Main.uiGroup, "Couldn't find this address", false))?.destroy();
        set(65);
        await until('an address miss brings back Map at the ordinary lead time', () => source.current.action?.label === 'Map');
        offer = true;
        set(0);
        menu.open({animate: false});
        for (const [kind, message] of [
            ['no-route', "Couldn't find a route"], ['no-start', 'Set a starting address in Settings to see travel times'],
            ['offline', "You're offline"], ['unavailable', "Travel times aren't available right now"],
        ]) {
            await press(largeButton);
            finish({kind});
            (await expectBar(calendar._right, message, false))?.destroy();
        }

        await press(cardButton);
        settings.set_boolean('glance-travel', false);
        finish({kind: 'unavailable'});
        await paintFrame();
        check('spec121 leave: switching off drops the offer and its late reply', !active && !source.current.action && noBars());
        settings.set_boolean('glance-travel', true);

        offer = false;
        travel = plan;
        tall._context.noteItem.w = 4;
        tall.width = 368 * scale;
        for (const [minute, headline, status, kind, tertiary] of stages) {
            set(minute);
            const short = 'Dentist appointment wit…';
            const wrapped = headline.replace(leaveTime, leaveTime.replaceAll(' ', '\u00a0'));
            const duration = `${short} · about 20 min by car`;
            const visual = () => source.current.state?.kind === kind && calendar._glanceTitle.text === wrapped &&
                calendar._glanceStatus.text === duration && compact._pillStatus.text === headline && tall._headline.text === wrapped &&
                tall._travelDetail.text === duration && [card, compact._glancePillRow, tall._glanceLeads[1].slot, badge]
                    .every(actor => urgent(actor) === tertiary) &&
                [badge.get_first_child(), calendar._glanceFlight, ...[compact, tall].map((widget, i) => widget._glanceLeads[i].flight)]
                    .every(icon => spec121Icon(icon, 'mark-location-symbolic')) &&
                [[calendar._glanceTitle, card], [calendar._glanceStatus, card], [compact._pillStatus, compact._glancePillRow],
                    [tall._headline, tall._headlineLayout], [badge.get_last_child(), badge]]
                    .every(([label, actor]) => spec121TextFits(label, actor)) &&
                spec121TextKeeps(tall._travelDetail, tall._headlineLayout, 'about 20 min by car');
            await until(`${headline} keeps the visible time and minutes whole`, () => visual() && spec121BadgeText(badge) === `${event.summary} · ${status}`);
            settings.set_boolean('glance-hide-details', true);
            await until(`${headline} hides the title in the clock only`, () => visual() && spec121BadgeText(badge) === status);
            settings.set_boolean('glance-hide-details', false);
        }
        settings.set_boolean('glance-travel', false);
        await until('switching off restores the ordinary calendar presentation', () => source.current.state?.kind === 'event-soon' &&
            buttons.every(button => button.label === 'Map') && !urgent(badge));
        settings.set_boolean('glance-travel', true);

        travel = null;
        offer = true;
        set(0);
        await press(pillButton);
        compact.destroy();
        finish({kind: 'unavailable'});
        await paintFrame();
        check('spec121 leave: destroying a widget drops its late reply', noBars());

        await press(cardButton);
        // Locking rebuilds the calendar, so the open question and the late reply share this lock.
        settings.set_boolean('glance-travel-asked', false);
        let answer;
        askTravelConsent(source, settings, menu).then(value => { answer = value; });
        await until('the question is open before the lock', () => dialog()?.mapped && !menu.isOpen);
        shield.lock(false);
        await until('locking closes the question without an answer', () => !dialog() && answer === null &&
            !settings.get_boolean('glance-travel-asked'));
        await until('lock curtain is ready and the service is paused', () => !!lock() && !active);
        finish({kind: 'saved', match: place, undo});
        await paintFrame();
        check('spec121 leave: the offer, buttons and late reply are absent while locked',
            !lock()?.visible && !badge.visible && !source.current.action && noBars());
        offer = false;
        travel = plan;
        for (const [minute, headline, status, , tertiary] of stages) {
            set(minute);
            const visual = () => lock()?.visible && urgent(lock()) === tertiary && !source.current.action &&
                spec121Icon(lock().get_first_child(), 'mark-location-symbolic') && spec121TextFits(lock().get_last_child(), lock());
            await until(`${headline} fits on the lock curtain`, () => visual() && spec121BadgeText(lock()) === `${event.summary} ${status}`);
            notifications.set_boolean('show-in-lock-screen', false);
            await until(`${headline} stays whole with private lock details`, () => visual() && spec121BadgeText(lock()) === headline &&
                badge.visible && spec121BadgeText(badge) === status);
            notifications.set_boolean('show-in-lock-screen', true);
        }
        check('spec121 leave: no real route or location lookup ran', !realRequests && !realFixes);
    } finally {
        try {
            pending?.({kind: 'cancelled'});
            dialog()?.close();
            restoreTextScale();
            menu.close({animate: false});
            if (shield.locked)
                shield.deactivate(false);
            board.destroy();
            restoreEvents?.();
            for (const [object, key, value] of saved) {
                if (value)
                    object.set_value(key, value);
                else
                    object.reset(key);
            }
            await until('user session restored', () => !shield.locked && Main.sessionMode.currentMode === 'user');
        } finally {
            Object.assign(source, previous);
            previous._travel._locate = restoreLocate;
            TravelFetch.prototype.get = restoreFetch;
            source._sync(source._now());
        }
    }
}

async function spec163Sky(ext, check) {
    const {ShaderScene} = await import(`file://${ext.path}/lib/screenSaver/shaderScene.js`);
    const {skyForIcon} = await import(`file://${ext.path}/lib/screenSaver/sceneData.js`);
    const {width, height, x, y} = Main.layoutManager.primaryMonitor;
    const scale = global.display.get_monitor_scale(Main.layoutManager.primaryIndex);
    const data = {};
    // At noon the moon is below the horizon. Use a local texture even on a fresh profile.
    const sky = new ShaderScene({id: 'sky', width, height, data, extension: ext,
        pixelWidth: Math.round(width * scale), pixelHeight: Math.round(height * scale),
        scenePath: () => `${ext.path}/tools/probe/fixtures/app-override.png`});
    try {
        await sky.load(new Gio.Cancellable());
        sky.actor.set_position(x, y);
        Main.uiGroup.add_child(sky.actor);
        for (const [name, icon] of [['drizzle', 'weather-drizzle'], ['rain', 'weather-showers'],
            ['heavy', 'weather-showers-heavy']]) {
            data.sky = skyForIcon(icon);
            sky.resize(1, 40, 12, true);
            sky.tick(40, 12);
            await paintFrame();
            await shot(`spec163-sky-${name}`, sky.actor, 0);
        }
        check('spec163: Sky runs at 20 fps', ShaderScene.fps.sky === 20);
    } finally {
        sky.destroy();
    }
}

async function spec163Alerts(ext, check) {
    const {retainGlanceSource} = await import(`file://${ext.path}/lib/glanceShell.js`);
    const settings = ext.stateObj._settings;
    const clock = ext.stateObj._features.get('clock-left')?._clockBox;
    if (Main.sessionMode.isGreeter) {
        const curtain = ext.stateObj._features.get('login-screen')?._curtain;
        check('spec163: no warnings or shared source on gdm', retainGlanceSource(settings) === null &&
            !spec121Badge(clock) && !spec121Badge(curtain?.dateRow) && !curtain?.secondLine);
        return;
    }
    const {WeatherAlertService} = await import(`file://${ext.path}/lib/weatherAlertService.js`);
    const {WeatherBadge} = await import(`file://${ext.path}/lib/weather.js`);
    const {GlanceWidget} = await import(`file://${ext.path}/lib/widgets/dashboard.js`);
    const calendar = await featureReady(ext, 'calendar');
    const lockFeature = await featureReady(ext, 'lock-screen');
    const {source} = calendar._glance;
    const {menu, _eventSource: eventSource} = Main.panel.statusArea.dateMenu;
    const shield = Main.screenShield;
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const saved = [[settings, 'glance-weather-alerts'], [settings, 'glance-hide-details'], [settings, 'clock-left-weather'],
        [settings, 'glance-dismissed'], [settings, 'focus-phase-duration'], [iface, 'text-scaling-factor']]
        .map(([object, key]) => [object, key, object.get_user_value(key)]);
    const previous = {_now: source._now, _weather: source._weather, _alerts: source._alerts, _rain: source._rain,
        _lookup: source._lookup, _watchPasses: source._watchPasses};
    const syncWeather = WeatherBadge.prototype._sync;
    const launch = Gio.AppInfo.launch_default_for_uri_async;
    const opened = [];
    const until = (label, predicate) => waitForCheck(`spec163: ${label}`, predicate, check);
    const theme = St.ThemeContext.get_for_stage(global.stage);
    const scale = theme.scale_factor;
    const dpi = theme.get_resolution() / iface.get_double('text-scaling-factor');
    const board = new St.Widget({layout_manager: new Clutter.FixedLayout(), width: 768 * scale, height: 288 * scale});
    board.add_accessible_state(Atk.StateType.HORIZONTAL);
    const now = Math.floor(Date.now() / 1000) * 1000;
    let time = now, event = '', requests = 0, restoreEvents;
    const events = [];
    const what = '<b>Flooding</b> & high water. '.repeat(8).trim();
    const todo = 'Move to higher ground. '.repeat(10).trim();
    const shortWhat = "One to two feet of water above ground level in low areas near shorelines and tidal waterways. Roads flood along the water and some can't be used.";
    const shortTodo = "Be ready for rising water and protect your property. Don't drive through flood water: it may be deeper than it looks.";
    const alerts = new WeatherAlertService({
        session: () => Main.sessionMode, network: () => ({online: true, metered: false}),
        now: () => time, powerSaver: () => false, random: () => 0,
        fetch: {async get() {
            requests++;
            return {status: 200, json: {'@graph': event ? [{event, status: 'Actual', messageType: 'Alert',
                onset: new Date(time).toISOString(), ends: new Date(time + 7200000).toISOString(),
                description: event === 'Coastal Flood Warning' ? shortWhat : what,
                instruction: event === 'Coastal Flood Warning' ? shortTodo : todo}] : []}};
        }, abort() {}},
    });
    const client = {available: true, hasLocation: true, connectObject() {}, disconnectObject() {}, update() {}, info: {
        is_valid: () => true, get_value_temp: () => [true, 18], get_sky: () => 'Clear', get_conditions: () => '',
        get_icon_name: () => 'weather-clear', get_value_conditions: () => [false, 0, 0], get_forecast_list: () => [],
        get_value_temp_min: () => [false, 0], get_value_temp_max: () => [false, 0],
        get_location: () => ({has_coords: () => true, get_coords: () => [39.123, -74.567], get_country: () => 'US',
            get_city_name: () => 'Testville'}),
    }};
    const badge = spec121Badge(clock);
    const weather = () => clock.get_children().find(actor => actor.has_style_class_name('chromeos-clock-weather') && actor !== badge);
    const urgent = actor => actor.has_style_class_name('chromeos-glance-urgent');
    const show = async name => {
        event = name;
        time += 360000;
        source.tick(new Date(time));
        await until(name, () => source.current.alert?.event === name && calendar._glanceTitle.text === name);
    };
    const details = calendar._glanceControls.actionButton;
    const click = actor => actor.emit('clicked', Clutter.BUTTON_PRIMARY);
    try {
        alerts.changed = () => source._sync(new Date(time));
        Object.assign(source, {_now: () => new Date(time), _weather: client, _alerts: alerts, _rain: null});
        restoreEvents = spec121Events(eventSource, () => events);
        WeatherBadge.prototype._sync = function () {
            const original = this._client;
            this._client = client;
            try {
                syncWeather.call(this);
            } finally {
                this._client = original;
            }
        };
        Gio.AppInfo.launch_default_for_uri_async = uri => opened.push(uri);
        settings.set_int('focus-phase-duration', 0);
        settings.set_strv('glance-dismissed', []);
        settings.set_boolean('glance-hide-details', true);
        settings.set_boolean('clock-left-weather', false);
        settings.set_boolean('clock-left-weather', true);
        settings.set_boolean('glance-weather-alerts', false);
        settings.set_boolean('glance-weather-alerts', true);
        if (GLib.getenv('GSETTINGS_BACKEND') === 'keyfile') {
            iface.set_double('text-scaling-factor', 1);
            await until('normal text size', () => Math.abs(theme.get_resolution() - dpi) < 0.1);
        }
        Main.uiGroup.add_child(board);
        board.set_position(global.stage.width - board.width, global.stage.height - board.height - 80 * scale);
        const [small, large] = [[4, 1, 0], [8, 2, 96]].map(([w, h, y]) => {
            const widget = new GlanceWidget({settings, client, noteItem: {w, h}, saveConfig() {}});
            widget.set_position(0, y * scale);
            widget.set_size((w * 96 - 16) * scale, (h * 96 - 16) * scale);
            board.add_child(widget);
            return widget;
        });
        const largeDetails = large._headlineControls.actionButton;
        const scroll = calendar._alertScroll;
        const panel = calendar._panel;
        const card = calendar._glanceCard;
        const surfaces = [card, small._glancePillRow, large._glanceLeads[1].slot, large._headlineRow, badge];
        menu.open({animate: false});
        for (const [name, kind] of [['Dense Fog Advisory', 'alert-notice'], ['Coastal Flood Warning', 'alert-new'],
            ['Tornado Warning', 'alert-danger']]) {
            await show(name);
            const danger = kind === 'alert-danger';
            const {widgetStatus, widgetDetail, clockLine} = source.current;
            const icon = danger ? 'weather-tornado-symbolic' : 'weather-severe-alert';
            await until(`${name} on the calendar and both widgets`, () => [details, largeDetails].every(button => button.mapped &&
                button.label === 'Details' && button.accessible_name === `Details for ${name}`) &&
                small._glancePill.mapped && small._glancePill.reactive && !small._pillControls.actionButton.visible &&
                small._pillTitle.text === name.replace(/ Warning$/u, '') && small._pillStatus.text === widgetStatus &&
                large._headline.text === name && large._headlineDetail.text === widgetDetail);
            check(`spec163: ${kind} icons and urgency`, source.current.kind === kind &&
                [calendar._glanceFlight, small._glanceLeads[0].flight, large._glanceLeads[1].flight]
                    .every(actor => spec121Icon(actor, icon)) &&
                surfaces.every(actor => urgent(actor) === danger && hasDangerClass(actor) === danger));
            check(`spec163: ${kind} in the top bar`, weather().visible === (kind === 'alert-notice') &&
                (kind === 'alert-notice' ? !badge.visible : spec121BadgeText(badge) === clockLine.text &&
                    spec121Icon(badge.get_first_child(), icon) && urgent(badge) === danger));
            menu.close(false);
            await shot(`spec163-bar-${kind}`, clock);
            await shot(`spec163-widgets-${kind}`, board);
            menu.open({animate: false});
            await shot(`spec163-card-${kind}`, panel);
            if (kind === 'alert-new') {
                if (Math.abs(theme.get_resolution() - dpi) < 0.1) {
                    await until('the small pill shows the full name', () => spec121TextFits(small._pillTitle, small._glancePillRow));
                    click(details);
                    await until('the short alert is laid out', () => scroll.mapped && card.has_allocation() &&
                        calendar._fullAlert.has_allocation() && calendar._alertTodo.has_allocation());
                    const body = scroll.child;
                    const content = card.get_first_child().get_preferred_height(card.width)[1] +
                        body.get_preferred_height(body.width)[1];
                    check('spec163: the short card fits its text without scrolling', calendar._alertWhat.text === shortWhat &&
                        calendar._alertTodo.text === `What to do. ${shortTodo}` && Math.abs(card.height - content) <= 1 &&
                        scroll.vadjustment.upper <= scroll.vadjustment.page_size, {height: card.height, content});
                    await shot('spec163-open', panel);
                    click(calendar._glanceOpen);
                }
                time += 31 * 60000;
                source.tick(new Date(time));
                await until('older warning beside the weather', () => weather().visible && badge.visible &&
                    spec121BadgeText(badge) === `until ${source.current.alert.when}`);
                menu.close(false);
                await shot('spec163-bar-alert', clock);
                menu.open({animate: false});
            }
        }
        for (const button of [details, calendar._glanceOpen, small._glancePill, largeDetails]) {
            if (button !== details && button !== calendar._glanceOpen)
                menu.close(false);
            click(button);
            await until('the card opens in place', () => menu.isOpen && scroll.mapped &&
                calendar._fullAlert.has_key_focus() && !calendar._eventsScroll.visible);
            check('spec163: literal text and time without the hint', calendar._alertWhat.text === what &&
                !calendar._alertWhat.clutter_text.use_markup && calendar._alertTodo.text === `What to do. ${todo}` &&
                calendar._glanceStatus.text === source.current.widgetStatus && !opened.length);
            click(calendar._glanceOpen);
            check('spec163: focus returns to Details', details.has_key_focus() && !scroll.visible);
        }
        if (GLib.getenv('GSETTINGS_BACKEND') === 'keyfile') {
            iface.set_double('text-scaling-factor', 1.5);
            await until('Large Text', () => Math.abs(theme.get_resolution() - dpi * 1.5) < 0.1);
        }
        click(details);
        await until('long alert scrolls', () => scroll.vadjustment.upper > scroll.vadjustment.page_size &&
            calendar._alertTodo.has_allocation() && calendar._fullAlert.has_allocation());
        for (const light of [false, true]) {
            if (light)
                panel.add_style_class_name('chromeos-calendar-light');
            else
                panel.remove_style_class_name('chromeos-calendar-light');
            await paintFrame();
            check('spec163: the full text fits the scroll content', [calendar._alertWhat, calendar._alertTodo]
                .every(label => spec121TextFits(label, label)));
            await shot(`spec163-details-${light ? 'light' : 'dark'}`, panel);
        }
        calendar._syncStyle();
        scroll.vadjustment.value = scroll.vadjustment.upper - scroll.vadjustment.page_size;
        await paintFrame();
        const footer = calendar._fullAlert.get_parent();
        const service = footer.get_first_child();
        const rtl = footer.text_direction === Clutter.TextDirection.RTL;
        await until('the source and the full button share the last row', () => spec121TextFits(calendar._fullAlert.child, scroll) &&
            spec121TextFits(service, scroll, true) && service.text === 'National Weather Service' &&
            (rtl ? calendar._fullAlert.allocation.x2 <= service.allocation.x1
                : service.allocation.x2 <= calendar._fullAlert.allocation.x1));
        click(calendar._fullAlert);
        check('spec163: only Full alert opens the rounded place', opened.length === 1 &&
            opened[0] === 'https://forecast.weather.gov/MapClick.php?lat=39.12&lon=-74.57');
        menu.open({animate: false});
        click(details);
        await show('Coastal Flood Warning');
        check('spec163: another alert closes Details', !scroll.visible);
        settings.set_boolean('glance-hide-details', false);
        source._watchPasses = () => () => {};
        source._lookup = async () => ({boarding: {time: new Date(time + 600000), gate: 'B12'}});
        events.push({id: 'spec163-flight', summary: 'Flight to Denver (UA 1234)',
            date: new Date(time + 3600000), end: new Date(time + 7200000)});
        eventSource.emit('changed');
        await until('boarding keeps the urgent look without danger', () => source.current.kind === 'boarding' &&
            surfaces.every(actor => urgent(actor) && !hasDangerClass(actor)));
        events.length = 0;
        eventSource.emit('changed');
        settings.set_boolean('glance-hide-details', true);
        await until('the warning returns', () => source.current.alert?.event === 'Coastal Flood Warning');
        menu.close(false);
        board.hide();
        shield.lock(false);
        const locked = () => lockFeature._locks.get(shield._dialog);
        await until('warning below the lock weather', () => locked()?._glanceBelow.actor.visible &&
            locked()._weather.actor.visible && spec121BadgeText(locked()._glanceBelow.actor) === source.current.lockBelow.text);
        check('spec163: the lock warning uses the ordinary badge', !hasDangerClass(locked()._glanceBelow.actor));
        await wait(1500);
        await shot('spec163-lock-warning', global.stage, 0);
        const count = requests;
        const warning = source.current.state.alert;
        time += 31 * 60000;
        alerts.changed();
        check('spec163: the older warning stays below weather', source.current.kind === 'alert' &&
            locked()._glanceBelow.actor.visible && locked()._weather.actor.visible);
        alerts._alerts = [{...warning, level: 'notice', event: 'Dense Fog Advisory'}];
        alerts.changed();
        check('spec163: a notice stays off the lock screen', !locked()._glanceBelow.actor.visible &&
            !locked()._glance.actor.visible && locked()._weather.actor.visible);
        const danger = {...warning, level: 'danger', event: 'Tornado Warning'};
        alerts._alerts = [danger];
        alerts.changed();
        await until('danger replaces the lock weather', () => urgent(locked()._glance.actor) && hasDangerClass(locked()._glance.actor) &&
            !locked()._weather.actor.visible && spec121BadgeText(locked()._glance.actor) === source.current.lockLine.text);
        await wait(1500);
        await shot('spec163-lock-danger', global.stage, 0);
        check('spec163: no requests or actions on the lock screen', requests === count && !source.current.action);
        shield.deactivate(false);
        await until('unlocked', () => !shield.locked && Main.sessionMode.currentMode === 'user');
        settings.set_boolean('glance-weather-alerts', false);
        time = now + 30 * 60000;
        const rain = GWeather.ConditionPhenomenon.RAIN;
        const forecast = (offset, phenomenon) => ({...client.info, is_daytime: () => true,
            get_icon_name: () => 'weather-showers', get_value_update: () => [true, now / 1000 + offset * 3600],
            get_value_conditions: () => [true, phenomenon, GWeather.ConditionQualifier.NONE]});
        client.info.get_forecast_list = () => [forecast(0, rain), forecast(1, GWeather.ConditionPhenomenon.DRIZZLE),
            forecast(2, rain), forecast(3, rain)];
        source._rain = {update: () => new Map([[now + 7200000, 5]]), destroy() {}};
        source._sync(new Date(time));
        check('spec163: the first stronger hour is reflected at a glance', source.current.widgetTitle === 'Rain' &&
            source.current.widgetDetail.startsWith('Heavy from about '));
        await spec163Sky(ext, check);
    } finally {
        if (shield.locked)
            shield.deactivate(false);
        menu.close(false);
        board.destroy();
        calendar._panel?.remove_style_class_name('chromeos-calendar-light');
        Gio.AppInfo.launch_default_for_uri_async = launch;
        WeatherBadge.prototype._sync = syncWeather;
        alerts.destroy();
        Object.assign(source, previous);
        restoreEvents?.();
        for (const [object, key, value] of saved) {
            if (value)
                object.set_value(key, value);
            else
                object.reset(key);
        }
        Main.panel.statusArea.dateMenu._weatherItem._weatherClient.emit('changed');
    }
}

export {spec121Glance, spec121Greeter, spec121Leave, spec121MoreSources, spec121Revisions, spec163Alerts};
