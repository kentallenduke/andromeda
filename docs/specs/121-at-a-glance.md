# 121 At a Glance

Android's At a Glance, on the top bar clock, in the calendar, on the desktop widgets and on
the lock screen: when something is about to happen, it replaces the weather for a while.
Mockups (screenshots of a prototype in a real session, 2560x1600 at 1.667, dark and light):
https://claude.ai/artifact/VNnvBS8AX2Zd5iom5gnXht. User decisions 2026-12-09.

Rev 1 builds the model, the four surfaces and the Hide details setting with two states,
**event soon/now** and **Focus**. Flights, time to leave and packages are later revisions
(listed at the end) and are not part of Rev 1.

## Model: one winner (`lib/glance.js`, pure)

`glanceState({now, events, focus})` returns `null` or one state, and `nextGlanceChange(...)`
returns the next time the answer can change (a `Date`), or `null`. The module imports no GI and no
Shell modules, so `tools/glance-test.js` can run it under plain `gjs -m`.

- **events**: what the stock event source returns, `{id, date, end, summary, allDay?}`.
  Skip all-day events (`isAllDay` from `lib/widgets/upNextData.js`) and events longer than 24 h.
- **Event soon**: from 30 min before the start until the start. `{kind: 'event-soon', event,
  minutes}`, with minutes rounded up (29 min 10 s shows 30), never below 1.
- **Event now**: from the start until the earlier of start + 10 min and the end.
  `{kind: 'event-now', event}`. A later event's "soon" window outranks an earlier event's "now".
- **Focus**: while a session runs (`focus-phase-duration` > 0 and `focus-end-time` in the
  future). `{kind: 'focus', phase, endTime, fraction}`, where the phase is `focus`, `short` or
  `long`, and the fraction is the part of the phase left, from `focus-phase-duration`.
- **Priority**: event soon › Focus › event now. When two events qualify for the same kind, the one
  that starts first wins.
- **No polling.** One owner (below) arms a single one-shot `GLib.timeout_add_seconds` for
  `nextGlanceChange` and re-evaluates when it fires, when the event source emits `changed`, and when a
  `focus-*` key changes. The minute count follows the shell's wall clock (`notify::clock`, already
  connected in `lib/clockFormat.js`); no second timer.

### Owner

A small shared source (`lib/glanceSource.js`, refcounted like `weatherClient()`). It reads
events through the existing next-event coordinator in `lib/widgets/dashboard.js`, which already shares
the stock source's range with the widgets; export that coordinator or move it into a small `lib/` module.
The source emits `changed` only when the winner or its visible text changes. It holds no timer once its
last user releases it. The source runs in the `user` and `unlock-dialog` modes and **never in `gdm`**.
`lib/clockFormat.js` already hides the weather on the greeter; the glance follows that rule.

### Text (one template string per sentence; see AGENTS.md)

| State | Details shown | Hide details |
|---|---|---|
| Event soon | `${title} · in ${n} min` | `in ${n} min` |
| Event now | `${title} · now` | `now` |
| Lock screen line, event soon | `${title} in ${n} min` | `Event in ${n} min` |
| Lock screen line, event now | `${title} now` | `Event now` |

An empty title counts as "Event".

## Setting

`glance-hide-details` (b, default **false**). Row **"Hide event details"** in the same group as
"Weather in top bar" in `prefsPages.js`, with the subtitle "Show only the time in the top bar and on the lock
screen". It changes the **top bar** (all clock views, including spec 84's secondary bars) and the **lock
screen**. The calendar and the desktop widgets keep their titles, as they already show event titles today.
With GNOME's lock-screen notifications off (`org.gnome.desktop.notifications show-in-lock-screen`
false), the lock-screen line always uses the "Hide details" text.

## Surfaces

### 1. Top-bar clock (`lib/clockFormat.js`, every view)
- While an **event** state wins, the weather badge is hidden and a glance badge sits in its slot: the
  `x-office-calendar-symbolic` icon at the weather icon's size and the text from the table. The badge shows even
  when `clock-left-weather` is off.
- Focus never shows here: spec 54 already pins its ring to the top bar.
- Only the title is ellipsized at the end (its own label, `max-width: 12em`); the countdown (`· in 12 min`, `· now`)
  sits in a second label that never ellipsizes, so the time always shows. Widths come from the labels' preferred
  sizes and the cap is in em, so Large Text and spec 120 grow it. No px constants.
- The text changes at state changes and minute ticks only. The width snaps and the content doesn't animate (no
  relayout per frame).
- The box's `accessible_name` reads the time, the date and the glance text.

### 2. Calendar Day view (`features/calendar.js`)
- A card is built once in `_buildDay`, between the header divider and the "Today" label. It is a
  `chromeos-calendar-row` button, 52 px tall (min-height in CSS), radius 16, margin-bottom 8, padding 0 8 0 12,
  with spacing 12:
  - **Lead (28 px)**: the event's 4×28 accent bar (`chromeos-calendar-event-accent`), or for Focus a 22 px ring
    showing the part of the phase left (primary arc on a 28 % track, drawn like `lib/focusProgress.js`).
  - **Text**: a title (`chromeos-calendar-event-title`) over a status (`chromeos-calendar-event-time`):
    - Event soon: `${title}` over `In ${n} min · ${start}`.
    - Event now: `${title}` over `Now · until ${end}`.
    - Focus: `Focus · ${n} min left` (a break: `Break · ${n} min left`) over `Ends at ${time}`.
- **Fill**: the secondaryContainer and onSecondaryContainer roles (see "Color roles" in the README). They follow
  dynamic color, light and dark.
- While the card shows an event, that event is left out of the list on any selected day (an event just after
  midnight is on tomorrow's list). It never shows twice.
- **Click**: an event does what an event row does (`_activate(this._dateMenu._eventsItem)`). Focus does what the
  Focus widget's dial does ("Show Focus settings").
- **Performance** (perf3, 2026-12-09):
  - Set the card's labels and visibility only when the source emits `changed`. Never in the open handler
    or on every sync.
  - The card is never the first child of its box, so hiding it doesn't change `:first-child` or
    `:last-child` for its neighbors.
- The sheet keeps its fixed 672×340 size; the events list loses the card's 60 px.

### 3. At a Glance widget (`GlanceWidget`, `lib/widgets/dashboard.js`)
- The date and weather sections stay. The weather stays on the widget (user, 2026-12-09).
- **One row (4×1 up to 8×1)**: the event section shows the state. A tinted pill fills the section
  (secondaryContainer, radius 18). Inside it: a lead (accent bar or Focus ring, 20 px), then a title over a status
  (`In ${n} min`, `Now`, or `20 min left`). The tap does the same as in the calendar.
- **Two rows (h ≥ 2)**: a headline layout:
  - A 48 px circle (secondaryContainer) with the lead.
  - A headline (19.5 pt) such as `${title} in ${n} min` or `Focus · ${n} min left`, over a detail line (10.5 pt
    onSurfaceVariant): the event's time range, or for Focus `Ends at ${time}`.
  - Below them, a line starting at the headline's left edge: date · weather icon and temperature · the next other
    event with its accent bar and start time.
  - With no state, the widget keeps today's layout: the date, weather and event row, with Rev 4's rule for what gives way.
- Titles always show here. Hide details doesn't apply.

### 4. Up next widget
Its countdown already follows the next event ("10 min", "Now"). Rev 1 only makes it round minutes up like the glance, so both read the same (an event at 4:56 seen at 4:46:20 is "10 min" on both; it used to round down and read one minute behind the clock). Hours still round down, never below 1. Later revisions make it follow
time to leave and flights.

### 5. Lock screen (`features/lockScreen.js`, `lib/lockCurtain.js`)
- In `unlock-dialog` mode, while an event state wins, the date row's weather badge is hidden. In its place goes an
  icon (20 px) plus the lock-screen text from the table, in the `chromeos-lock-date chromeos-lock-weather` style.
- The top-bar clock on the lock screen follows surface 1, with the lock screen's hide rule: with `show-in-lock-screen` off it drops the title too.
- On the lock-screen line, too, only the title is ellipsized (`max-width: 18em`); the countdown always shows.
- Focus doesn't appear on the lock screen in Rev 1.
- The curtain clock's `accessible_name` includes the line.
- Nothing appears on the **login screen** (`gdm`).

## enable() / disable()
- Every surface releases the glance source in `disable()`/`destroy`.
- The source removes its timeout and disconnects the event source and settings when its last user is released.
- The clock, calendar, widget and lock screen restore their weather badge when the glance goes away.

## Tests and probe
- `tools/glance-test.js` (in `tools/run-unit-tests.sh`) covers the 30 min window, rounding up, the 10 min "now"
  window and the event end, all-day and >24 h events skipped, priority (soon › Focus › now, and a later soon over an
  earlier now), `nextGlanceChange` at each edge, Focus phases and the fraction, and every text in both
  Hide details modes.
- **Probe steps** (`spec121:` in `tools/probe/probe-ext/extension.js`, added to `tools/probe/coverage.json`), with
  fake events on `dateMenu._eventSource` as the prototype did:
  - The clock badge replaces the weather and its text matches.
  - Hide details switches the text.
  - The calendar card shows, the event list excludes the card's winner, and the card hides after the event window.
  - The 4×1 and 8×2 widget states.
  - The lock-screen date row in `unlock-dialog`.
  - No badge in `gdm`.
- Check at scales 1, 1.667 and 2, with text scaling 1.25 and 1.5.

## Later revisions (not Rev 1)
- **Rev 3, flights**: built, see Rev 3 below.
- **Rev 4, time to leave** (opt-in; it sends your location and the destination to an outside service):
  - GeoClue location, Transitous for transit, OpenRouteService or OSRM for driving. "About" durations, with no
    live traffic.
  - One route request about 90 min before the event, for events with a physical location only.
  - The state shows from leave-by − 30 min, then "Leave now" in the tertiary container until the start.
  - "Open in Maps" opens GNOME Maps, or the browser when Maps isn't installed.
  - Up next counts down to leave-by.
  - Priority is leave by › event soon › flight before departure.
- **Rev 5, packages** (opt-in; Gmail over IMAP with the Online Accounts token, parsed in a separate helper
  process, schema.org markup only).
  - Popup and widgets only, never the top bar. Lowest priority.
- **Not planned**: commute between home and work.

## *Rev 2 (2026-12-10)* Join button (user-approved plan, 2026-12-09)
(Flights, time to leave and packages above are renumbered to Rev 3, 4 and 5.)

When the event At a Glance shows has an online meeting, a **Join** button opens it.

- **Where:** on the Calendar Day view's card and on the At a Glance widget (both layouts), at the end of the row. Not in the top bar clock, which is one button that opens the
  calendar, and never on the lock or login screen.
- **When:** as long as the event state shows: from 30 min before the start until 10 min after it. No meeting link, no button, and the surface looks exactly as it does today.
- **Button:** a filled pill labeled "Join", 32 tall (or taller with Large Text), radius half its height, primary fill with onPrimary text so it stands out on the secondaryContainer
  card. It never shrinks or ellipsizes; the title does. Accessible name "Join ${title}" ("Join meeting" for an untitled event). Pressing it closes the menu it is in and opens the
  link in the default handler. It doesn't also activate the card or pill behind it: the two are separate stops for the pointer, Tab and screen readers.
- The button changes only when the source emits `changed`, so opening the calendar does no extra work.

### The link
- The stock event source has only `{id, date, end, summary}`, and its id is `source UID, event UID, recurrence id` joined by newlines. When an event becomes the winner, the
  glance source looks that one event up in Evolution Data Server, asynchronously (`ECal.Client`, loaded with a dynamic `import()` as `contactsData.js` does), and keeps the link
  until a different event wins. A changed event is looked up again. No typelib, no such event or any error means no button, and nothing above a warning in the log. No
  polling; canceled when the event stops being the winner, when the session locks and when the last user releases the source.
- `lib/meetingLink.js` (pure) takes the event's iCalendar text, unfolds and unescapes it, and returns one URL or null. It looks at `X-GOOGLE-CONFERENCE`, `CONFERENCE`, `URL`,
  `LOCATION`, then `DESCRIPTION`, in that order, and returns the first accepted link.
- **Accepted links only.** Anyone can send an invitation, so a link counts only when it is `https`, has no user name, password or port, and its host and path match:
  `meet.google.com/<code>`; `zoom.us` or a subdomain of it, and `zoomgov.com` likewise, with `/j/`, `/my/`, `/w/` or `/s/`; `teams.microsoft.com/l/meetup-join/` or `/meet/`,
  `teams.live.com/meet/`, `teams.cloud.microsoft/meet/` or `/l/meetup-join/`; `webex.com` or a subdomain with `/meet/`, `/join/`, `/wbxmjs/`, `/j.php` or `/m/`. The host
  comparison is exact or ends in a dot plus the name, so `zoom.us.example.com` and `notzoom.us` don't count. HTML in descriptions: the link ends at a quote, angle bracket
  or whitespace, `&amp;` becomes `&`, and trailing punctuation goes.

### Checks
- `tools/meeting-link-test.js`: each service, folded lines, escaped commas, HTML, precedence, and every rejected form above.
- `tools/glance-test.js` or a sibling: the lookup runs once per winner, cancels on a new winner and on release, and a late reply for an old winner is ignored.
- Probe, extending the `spec121:` steps with a fake link on the source: the button shows in the card and in both widget layouts, activating it opens the link through a stub and leaves the card
  alone, no link hides it, none of it on the lock screen, and Large Text and 4×1 keep the label whole.

## *Rev 3 (2026-12-11)* Flights (user, 2026-12-11)
A flight in your calendar shows from 3 hours before it departs until it lands. No mail access and no network: it only reads events
the calendar already has. Gmail adds these to Google Calendar as "Flight to Denver (UA 1234)"; an event you type the same way works too.

### Which events are flights (`lib/flightEvent.js`, pure)
- `flightInfo(event)` returns `{city, number}` or `null`. The trimmed summary must match, ignoring case in "Flight to", the whole of
  `Flight to <city> (<airline> <number>)`: the airline is 2 characters A–Z or 0–9 with at least one letter, the number 1–4 digits with an optional
  letter, and the space between them is optional. `number` is always written `UA 1234`.
- All-day events and events longer than 24 h are never flights (the same rule as for events). Anything that doesn't match stays an ordinary event.
- **A flight never also counts as an event:** it can't win as event soon or event now.

### Model (`lib/glance.js`)
- **Flight departs**: from 3 h before the start until the start. `{kind: 'flight-departs', event, flight}`.
- **Flight lands**: from the start until the end. `{kind: 'flight-lands', event, flight, minutes}`, minutes left rounded up, never below 1.
- **Priority** is event soon › flight departs › Focus › event now › flight lands. Decided by the user 2026-12-12.
  A meeting takes over in the 30 minutes before it starts, and the flight stays in the calendar's event list while the meeting shows.
  At the meeting's start, the departing flight returns to At a Glance if it still qualifies. A second meeting that starts within 30 minutes
  goes first, so back-to-back meetings don't flash the flight in between. Up next keeps its own rule: whatever starts first.
- **Connections**: while one flight is in the air, a later flight's "departs" doesn't show. It starts when the first one lands.
  For two flights of the same kind, the one that starts first wins.
- `nextGlanceChange` also counts each flight's 3 h mark, departure and landing. Waking at one of these without a change of winner is fine; missing a change isn't.
- `sameGlanceWinner` already compares the kind and the event, so departure is a change of winner.

### Text
Departure is a clock time, because that is how people think of a flight and it doesn't change every minute for 3 hours. Landing is the time
**left**, not the arrival time: the calendar source gives times in the computer's time zone, so "Lands 7:10 PM" would be wrong at the destination.
(Decided 2026-12-11; this replaces "Lands ${time}" in the older sketch.) `${left}` is `45 min`, `2 hr` or `2 hr 10 min`.

| Text | Flight departs | Flight lands |
|---|---|---|
| Top bar clock | `${city}` + `· departs ${time}` | `${city}` + `· lands in ${left}` |
| Top bar clock, Hide details | `at ${time}` | `until ${end}` |
| Lock screen line | `Flight to ${city}` + `departs ${time}` | `Flight to ${city}` + `lands in ${left}` |
| Lock screen line, Hide details | `Event at ${time}` | `Event until ${end}` |
| Calendar card title / status | `Flight to ${city}` / `${number} · Departs ${time}` | `Flight to ${city}` / `${number} · Lands in ${left}` |
| Widget, one row: title / status | `Flight to ${city}` / `${time}` (accessible: `Departs ${time}`) | `Flight to ${city}` / `${short} left` (accessible: `Lands in ${left}`) |
| Widget, two rows: headline / detail | `Flight to ${city}` / `${number} · Departs ${time}` | `Flight to ${city}` / `${number} · Lands in ${left}` |

With details hidden, nothing says it is a flight: that tells a passer-by you are away. The icon follows the same rule.
When the icon changes, the old one goes away at once, even if the new one is still loading, so the plane never stays next to hidden text.

The flight icon already says departs or lands, so the one-row widget's status is only the time: "9:38 PM", or `${short} left` with `${short}` as `45 min`, `2h` or `2h 10m`.
It stays on one line. (Wrapping to a second line was tried and dropped: it needs 72 px in a 70 px row at text scale 1.5.)

### One-row widget: no cut-off numbers (Rev 4)
"-3…" or "2h 1…" reads as a different number, so in the row of date, weather and event (4×1, and every other size that shows it) the temperature and the event time or status are never ellipsized up to text scale 1.5. On master at 1.5, "-30°" and
"100°" were cut beside any date, and "2h 10m left" beside a wide one ("Wed, Sep 30"). The row decides from the labels' preferred widths, never from the text scale:
1. The usual shares stay when everything fits; nothing moves at text scale 1.
2. If the temperature or the time needs more than its share, it takes it from the other's spare width, then from the spare width around the date. The event title gives way first.
3. If both can't fit beside the full date, the date drops the weekday ("Sep 30") and takes only its own width. The accessible name keeps the full date, and the weekday is back
   as soon as there is room. If it still misses by a few px, the two gaps shrink, down to half.
4. If that still isn't enough (a status beside Join at 1.5), the gaps stay at half, Join and then the temperature stay whole, and the status is ellipsized in everything left.
   The gaps go below half only beside a Join pill so wide that under 16 px is left after the date, where the Join rule from Rev 1 still applies.

The split is clamps plus one switch, the weekday, so a 1 px longer text never makes another section jump. A test sweeps the rules over a grid of widths.

"Set Weather location" and "Weather unavailable" are words, not numbers: they need only their usual share beside the full date, and may be ellipsized in it.

Accepted: Up next refreshes on the minute, so a flight ending at 14:45:30 would show its last minute for up to 30 s more. Calendar times are whole minutes.

### Icons
- `icons/andromeda-flight-takeoff-symbolic.svg` and `icons/andromeda-flight-land-symbolic.svg` (our airplane over a runway line; done).
- `glanceTexts` also returns `clockIcon` and `lockIcon`: the flight icon for a flight with details shown, otherwise `x-office-calendar-symbolic`
  (`''` when that surface shows nothing). `GlanceBadge` sets its icon from them, and only when the name changes.
- Calendar card and both widget layouts: the flight icon replaces the accent bar in the lead. Sizes: 22 px in the calendar, 20 px in the one-row widget,
  26 px in the two-row circle, set in CSS. Color: primary, as the accent bar and Focus ring.
  The lead actors are built once; a state change only shows one of the three and sets the icon name.

### Other surfaces
- **Join** never shows for a flight, and the source doesn't look one up in Evolution Data Server.
- **Click** does what an event's click does. The flight is left out of the calendar's event list while the card shows it, as for events.
- **Up next** widget: before departure nothing changes (it counts down to the start). In the air the badge counts down to landing in
  `min`/`hr`/`hrs` with the widget's usual rounding, never in days and never "Now", and the line under the title reads "Until landing".
- Nothing appears on the login screen.

### Checks
- `tools/flight-event-test.js` (add it to `tools/run-unit-tests.sh`): `UA 1234`, `UA1234`, `B6 12`, `9W 5A`, lower-case "flight to", a city with its own
  parentheses, surrounding spaces; rejected: no number, `(12 34)`, 5 digits, `Flight to Denver`, `Train to Denver (UA 1234)`, text after the number, null or empty summary.
- `tools/glance-test.js`: both edges of each window, every priority pair, connections (the second flight can show as the first lands), and `nextGlanceChange` at each edge.
  This includes the meeting's 30-minute mark while a flight shows, the meeting's start when the flight returns, and a departure while a meeting shows.
  It also covers a meeting during a flight, back-to-back meetings before a flight, an all-day event beside a flight, a landing hidden behind Focus or an event, no event state for a flight, all-day and >24 h flights, every text in the table with details shown and hidden,
  `${left}` at 45, 60, 61, 120 and 130 min, and the icon names.
- `tools/glance-source-test.js` checks that flights skip meeting lookups, a meeting about to start begins its lookup while a flight is due to depart,
  and the returning flight cancels the pending lookup at the meeting's start.
- The Up next test: in the air under and over an hour, across midnight, and at landing.
- Probe, extending the `spec121:` steps with a fake flight: top bar icon and text with details shown and hidden, the calendar card and both widget layouts with the flight icon visible and
  the accent bar and ring hidden, Join hidden, back to an ordinary event restores the accent bar and calendar icon, the lock-screen line, and nothing in `gdm`.

## *Rev 5 to 8 (2026-12-23)* More capable, smarter (user, 2026-12-23)
The user approved all 11 boards of https://claude.ai/artifact/Ao4gV78pLAzv5SfjiBTQJr ("Make them all") and lifted the feature freeze **for these only**.
The boards give the look; this text wins where they differ. No model or assistant decides anything: fixed rules only.

| Rev | Boards | Part |
|---|---|---|
| 5 | 1 weather, 2 place, 3 whole meeting, 4 tomorrow, 5 lead times, 10 flight day, 11 boarding | A: pure modules and tests. B: source and surfaces |
| 6 | 6 dismiss, 7 second line | B, with the surfaces |
| 7 | 8 time to leave (opt-in) | C, at the end of this file. Held out of version 73; the user said yes on 2026-12-23 |
| 8 | 9 timers, alarms, phone battery, hotel, restaurant | D, specified before it is built |

### Model: a ranked list (`lib/glance.js`, still pure)
`glanceCandidates(input)` returns every state that applies now, best first. `glanceState(input)` becomes `{primary, secondary, clock, lock}`, each a state or `null`:
- `primary` is the first candidate, `secondary` the next one about a different event or subject.
- `clock` and `lock` are the first candidate allowed there. A state has `clock: 'replace' | 'beside' | null` (beside keeps the weather) and `lock` likewise.
- `input` is `{now, events, details, weather, focus, dismissed}`. `details` maps an event id to `{place, address, link, boarding}`; a missing entry means "not known yet".
- `nextGlanceChange(input)` returns the next edge of **any** candidate, dismissed ones included. Waking for nothing is fine; missing an edge isn't. Still one one-shot timer and the shell's minute tick; no polling.

Order, best first:
1. `boarding`: from 15 min before boarding until departure
2. `event-soon`: 30 min or less before the start, inside the event's lead time
3. `flight-departs`: from 3 h before departure (its text switches to boarding, below)
4. `focus` (never on the clock or the lock screen, as before)
5. `event-now`: the first 10 min
6. `event-ending`: the last 10 min of an event of 30 min or longer
7. `flight-lands`
8. `event-ahead`: more than 30 min before the start, inside the lead time
9. `weather`
10. `flight-today`
11. `tomorrow`

A flight is still never an ordinary event, and a later flight stays hidden while one is in the air (Rev 3).

### Lead times (board 5)
| Event | Lead |
|---|---|
| Meeting link and no place | 10 min |
| A room, no place, or details not known yet | 30 min |
| An address | 60 min |
| The day's first timed event | at least 60 min, whatever its kind |

Above 30 min the state is `event-ahead` and shows the clock time (`at ${time}`), except an address, which counts down (`in 60 min`).
A lead that shrinks when details arrive may hide the state again; that is accepted.

### Place (board 2, `lib/eventDetails.js`, pure)
- `eventDetails(ical)` reads the event's iCalendar text once and returns `{place, address, link, boarding}`. It shares one unfold/unescape parser with `meetingLink`, whose rules don't change.
- `place` is the first line of `LOCATION`, one line, at most 60 characters. A `LOCATION` that is only a URL or only an accepted meeting link is no place.
- `address` is true when the place has a street number beside a word (`214 Oak St`, `Hauptstr. 12`), or a comma followed by more text that isn't a room word (room, floor, building, suite, conference, desk). `Room 4B, Building 2` is a room.
- The place sits between title and status. When space is short the place ellipsizes first, then the title, never the time. So the badge has three labels.

### Whole meeting (board 3)
- Another timed event starting within 10 min after this one ends: `${next} · next at ${time}` plus its place. Otherwise `${title} · ends in ${n} min`.
- The 4×1 widget shows the handoff time alone beneath the title. Its accessible name still says `Next at ${time}`.
- When the next event is on the first line and its running meeting is on the second, the running meeting reads `ends in ${n} min`. Dismissing the handoff brings that running meeting back to the first line.
- `event-soon` for an event that starts before the running one ends reads `overlaps at ${time}` instead of the countdown. In the calendar list, two timed events today that overlap each get ` · overlaps` after their time.

### Weather (board 1, `lib/glanceWeather.js`, pure)
- Input `{now, wetNow, hours: [{time, wet: '' | 'rain' | 'snow' | 'storm'}]}`; the source maps `GWeather` forecast entries by icon name.
- Dry now, and wet within 2 h: `Rain at ${hour}`, `Snow at ${hour}` or `Storm at ${hour}`; detail `Until about ${hour}` when the end is within the forecast.
- Wet now, and dry for at least 2 h starting within 45 min: `Dry by ${hour}`.
- Hourly steps only: a gap over 90 min between entries, or a stale or missing forecast, means no state. No amounts: GNOME's data has none.

### Tomorrow (board 4)
- From 6 PM, once no timed event is left today, and only when tomorrow has a timed event or a flight. `${title} tomorrow at ${time}`, detail `First of ${n} events · done by ${time}`, or the time range for a single event.
- On the clock only when it starts before 8 AM (`${title} · ${time}`, beside nothing: it replaces the weather). On the lock screen as a second line under the date and weather.

### Flight day and boarding (boards 10 and 11)
- `flight-today`: from midnight on the day of departure until 3 h before. On the clock it is **beside** the weather, as an icon and `${time}` only, and on the lock screen as a second line, `Flight to ${city} departs ${time}` (user asked for the time much earlier in the day, 2026-12-23). A meeting still goes first. After midnight and before 5 AM the same rule holds.
- From 2 h before departure a known boarding time replaces the departure text: `${city} · boards ${time}`. From 15 min before boarding: `Gate ${gate} · boards in ${n} min`, then `Boarding · Gate ${gate}` in the tertiary container until departure. Without a gate the city takes its place.
- Before boarding, the calendar card shows `Boards in ${n} min` above `Gate ${gate} · Seat ${seat}`, omitting unknown parts and using the flight number when both are unknown. During boarding it shows `Boarding · Gate ${gate}` above `Seat ${seat} · Departs ${time}`, with the city and flight number as fallbacks for the gate and seat.
- **Boarding time**, best source first:
  1. A boarding pass file (`.pkpass`) in Downloads with this flight number and date.
  2. The event's notes: `Boarding 5:35 PM`, `Boards at 17:35`, `Gate B12`, `Seat 14C`, one of each at most.
  3. Neither: an estimate, 40 min before departure, always worded `Boards about ${time}`. It shows only in the large widget's detail line and never starts the `boarding` state.
- Gate and time are as fresh as the pass. No online lookup, no live gate changes.

**The pass file** (`lib/boardingPass.js`): a download is untrusted input. Read asynchronously, at most 5 MB; find `pass.json` through the zip's central directory; inflate it with `Gio.ZlibDecompressor`
(raw) and stop at 256 KB; accept only a `boardingPass` for air. The day comes from the semantic departure date, else from `relevantDate`. Read the standard semantic tags first, then fields keyed or labeled gate, seat, group or boarding. Values are plain text of at most 12 characters; times must fall
in the 6 h before departure. Links and images in it are ignored. Anything odd means "no pass", without a log line above debug. Downloads is listed and watched only from midnight on the day of a flight until it departs.
A **Pass** button opens the file, and shows only when an app is installed that opens such files.

### Hide event details
Place, gate, seat, boarding and the words flight, hotel or table are details. Hidden, boarding reads `at ${time}` with the calendar icon, and `flight-today` shows no plane: the clock keeps only the weather. Weather is not private and always shows.

### Dismiss (board 6)
- A close button on the calendar card and the widget (both layouts), visible while the pointer or keyboard focus is on them, before Join, Pass or Map. Its space is reserved while Join shows, so nothing moves on hover.
- It hides the displayed event, or that spell of weather, on every surface, and the next candidate moves up. On a handoff, Dismiss hides the next event and Undo restores it. An event whose start or end changes shows again. A dismissed flight comes back at its next stage, including a flight dismissed from a handoff.
- `DesktopSnackbar`: `${title} hidden` with Undo. The calendar menu stays open.
- Key `glance-dismissed` (as, no row): `checksum:expiry`, with the expiry in Unix seconds. Event keys use the kind group, event ID, start and end. Each expires at the event's end, including when the calendar reloads or is unavailable.
- Weather keys use the kind alone. The original `Until about` time, or the last forecast hour when the end is unknown, is the expiry. For `Dry by`, the displayed time is the expiry. A change to the forecast's start time keeps the spell dismissed through the saved expiry.
- Malformed entries are ignored. Expired entries stop applying on the lock screen and are removed from settings after unlock. Focus has no close button.

### Second line (board 7)
`secondary` shows in the calendar card as a 34 px row under a hairline, in the large widget's footer (first, in place of the temperature when it is weather), and on the lock screen as a second line. Each line compares the event it displays, so a handoff and its next event never appear together. The top bar and the small widget show one thing. The calendar list loses the row's 35 px. Wrapped boarding text can take more room from the list, and the sheet keeps its size.

### Map button
An event with an address and no meeting link gets **Map** where Join would be, in the calendar and the widget. It opens the place in GNOME Maps (`maps:q=`), or a search on openstreetmap.org in the browser when no app handles `maps:`.
Only a press opens it; Andromeda sends nothing itself.

### Source (`lib/glanceSource.js`)
- Looks up details for the winner, the runner-up and timed events starting in the next 90 min, one lookup per event object, results kept until the event changes or leaves the list. Never while locked: the lock screen uses what is already known.
- Uses the existing shared weather client; it never asks for an extra forecast update.
- Emits `changed` only when a visible text, icon or button changes. All work stays out of the menu's open path.

### Checks
- Pure tests import the modules: every window edge, each neighboring pair in the order, lead times with and without details, dismissal and its return per flight stage, `nextGlanceChange` against a minute-by-minute scan of a whole day, DST days, all texts shown and hidden, address and room samples, notes parsing, and pass files that are truncated, oversized, not zips, for another flight, or with a lying size field.
- The existing `spec121:` probe steps keep passing; new steps cover each state on each surface, the hover close button and Undo, and nothing in `gdm`. Scales 1, 1.667 and 2, text 1.25 and 1.5.

### Known limits
- A weather dismissal expires at the time calculated from the forecast available when it was dismissed. Later forecasts can shift the end of the spell.
- If Downloads cannot be monitored, the source uses any pass found in the initial scan. It tries watching again when the flight window changes or the session unlocks.

## Rev 8 (2026-12-23): more sources
Board 9. Status: built 2026-12-23. Every source is local, adds candidates to the same ranked list, and has no request, poll or prefs row of its own.

| Source | Window | Clock | Lock | Rank |
|---|---|---|---|---|
| `timer` | last 5 min of a running Timer widget | replace | none | after `event-soon` |
| `alarm` | from 6 PM until it rings, when that is before noon the next day | none | none | after `tomorrow` |
| `phone-low` | see below | replace | none | after `event-ahead` |
| `hotel-in` | check-in day, noon to 9 PM | replace | second line | after `weather` |
| `hotel-out` | last morning, 6 AM to noon | replace | second line | after `weather` |
| restaurant | an ordinary event with its own words | as the event | as the event | as the event |

### Timers and alarms (`lib/clockGlance.js`, pure)
- Read from the saved state of the desktop's Timer and Alarm widgets (`item.config.state`, `item.config.alarm`). `DesktopFeature` hands the source a list of plain objects when the store changes; the source never imports the desktop, and unregisters with it.
- Timer: the running one that ends first. Clock `Timer · ${n} min`, card `Timer · ${n} min left`, detail `Ends at ${time}`. Minutes round up. A paused or finished timer shows nothing; ringing stays with the widget.
- **No Cancel button.** The board had one; the Timer widget already resets, and two owners of one saved state could lose a write. Pressing the card does what it does today.
- Alarm: the next ring from `nextAlarmRing`. `Alarm at ${time}`, detail `Tomorrow · ${repeat}`, or `Today` after midnight. Calendar and widgets only.
- With desktop widgets turned off there are no timers or alarms to show.

### Large widget footer

The footer reads in this order: second source, date, weather, next event. When space is tight,
it reserves room in this order: second source, next event, date, weather. Date and weather
show at their full width if they fit. The second source can shorten its title. The next event
can shorten its title if at least 48 logical px of title space remain. Times and numbers stay
whole. The footer draws separators only between shown items. Omitted items take no space,
receive no focus or presses, and are hidden from accessibility. The order mirrors in RTL.

### Phone battery (`lib/phoneGlance.js`, pure)
- A paired, connected phone at 20% or less, not charging, and a timed event with an address starting in the next 2 h. `Phone at ${level}%`, detail `${title} in ${n} min`; the lowest phone if there are several.
- `PhoneFeature` hands over the list on its existing `changed` signal. Phone Link off or no phone: nothing. The event title follows Hide event details; the battery level is not private.

### Hotels and restaurants (`lib/bookingEvent.js`, pure)
- Gmail puts bookings in the calendar, but Google doesn't document the titles. **Unconfirmed:** the rules below use `Stay at ${name}` and `Reservation at ${name}`, English only. Any other title stays an ordinary event, so a wrong guess costs the special wording and nothing else.
- Hotel: `Stay at ` and an event that covers at least one night. All-day stays end on the check-out day (the iCalendar end is exclusive, so a one-day all-day event is not a stay).
  - The 4×1 pill and large widget use `Check in` or `Check out`. The pill shows `From ${time}` or `By ${time}` for a timed stay and the hotel name for an all-day stay. The pill's accessible status includes the hotel name and the time when available.
  - The large widget shows `${status} · ${hotel}` for a timed stay, `${hotel} · ${n} nights` for all-day check-in, and `${hotel}` for all-day checkout. Its detail ellipsizes at the end to keep the time at the start.
  - The calendar card titles are `Check in at ${hotel}` and `Check out of ${hotel}`. Timed check-in leads with `From ${time} · ${n} nights` and all-day check-in with `${n} nights`. Timed checkout leads with `By ${time}`. The place follows when available, and it is the sole status for all-day checkout. The status uses one line and ellipsizes at the end.
  - The clock uses `Check in · ${hotel}` or `Check out · ${hotel}`. The lock line uses the calendar title and shows the time status for timed stays. Hidden details show the time when available and `Event today` for all-day stays.
  - A timed stay is excluded from the ordinary event states, the way a flight is.
- Restaurant: `Reservation at ` and a timed event. Title `Table at ${name}` with the restaurant icon; the lead time and Map button come from its address. No party size: nothing reliable carries it.

### Dismiss
Hotels and restaurants use the event key, one per hotel stage. A timer is keyed by its deadline, an alarm by its ring time, a phone by its id and the event it is for.

### Checks
Pure tests cover each window edge, two timers, snoozed and weekday alarms, DST nights, stays over a month end, all-day and timed hotel text, and near-miss titles (`Stay at home`, an all-day event of one day). The probe checks each source on the calendar card and widgets, that the timer and alarm footer entries stay legible and clear of the later event, that the 4×1 checkout pill shows its full title and hotel name, and that turning desktop widgets or Phone Link off removes their sources.

### Known limits (Rev 5, 6 and 8)
- At 150% text on a four-column large widget, a long headline loses its first letters ("… er · 5 min left"). The number always stays whole.
- Bookings are recognized only by the two English titles above, which are unconfirmed against real Gmail events.
- A timer's countdown changes with the clock's minute, so it can read up to a minute high.

## Rev 7 (2026-12-23): time to leave
Board 8. Status: built 2026-12-23. The user approved the board, and on 2026-12-23 said yes to building it after reading the limits below: the services' terms, the public
repo's issues page as the contact in requests, and one press per place. Off by default. **This is the only part of At a Glance that sends anything.**

### Services
| For | Service | Sent | When |
|---|---|---|---|
| Finding an address | `nominatim.openstreetmap.org/search` | the event's address, and a box rounded to whole degrees | only when **Travel time** is pressed, or a starting address is saved in Settings |
| Driving | `routing.openstreetmap.de/routed-car/route/v1/driving/` | two coordinates | see Requests |
| Public transit | `api.transitous.org/api/v6/plan` | two coordinates, the event's start | see Requests |

- Request shapes were checked against the real services with public landmarks on 2026-12-23. OSRM: `lon,lat;lon,lat?overview=false`, `code === 'Ok'`, `routes[0].duration` in seconds. MOTIS: `fromPlace=lat,lon&toPlace=lat,lon&time=<UTC ISO>&arriveBy=true&detailedLegs=false&maxTravelTime=120`,
  `itineraries[]` with `startTime`, `endTime`, `duration` in seconds. Nominatim: `q`, `format=jsonv2`, `limit=1`, `accept-language`, `viewbox=west,north,east,south` (never `bounded`); `lat` and `lon` are strings.
- User-Agent on every request: `Andromeda/<version> (GNOME Shell extension; +https://github.com/kentallenduke/andromeda/issues)`. HTTPS only, no cookies, no cache, no redirects to another host, 10 s timeout, replies up to 1 MB.
- **Rules for every request:** one at a time, at least 2 s apart, at most 12 routes and 6 address searches a day, counted in the saved file so that a restart doesn't reset it. A failure waits 15 min, then 1 h, 6 h and 24 h, or longer if `Retry-After` says so. 403, 410, 418 or 451 turns that service off for
  7 days, so an operator can stop Andromeda from their side. A press skips the backoff wait but never the daily limit or the 7 days.
- Never request anything when the setting is off, the screen is locked, on the login screen, offline, or for an event that is a flight, a hotel stay, all-day, has a meeting link, or is dismissed.
- No request, address, place or coordinate is ever logged, also not in an error.

### Requests
1. An event with an address and an unsaved place shows a **Travel time** button where Map would be. Pressing it searches for the address, saves the place, then does step 2 at once.
2. For a saved place: one route when the event is 3 h away, or at the first allowed moment after that.
3. One more, 60 min before the leave-by time, only when the start is the current location and it has moved more than 1 km. If the first request failed, it is tried once more after the service's wait instead. At most two per event.
- Under 1.2 km in a straight line: walking, worked out here with no request (1.3 × the straight line at 4.5 km/h).
- Car durations are kept for 30 days per place and start, since there is no live traffic. Transit is per event and only in memory.
- A route under 1 min or over 120 min counts as none. No route: the ordinary Rev 5 card, never an error on a surface. Transit without a connection doesn't fall back to driving.

### Address search (`lib/travelPlaces.js`, pure)
- `eventDetails` also returns `location`: every line of `LOCATION` joined with `, `, at most 200 characters, `''` for a URL. `place` stays as it is. Map also opens `location`, so a long address isn't cut.
- At most three searches per press, stopping at the first match: the whole text; without its first comma part, when a later part has a street number; without parts that name a suite, floor, room, unit or apartment.
- A match counts only at street level or finer (`place_rank` 26 or more) with finite coordinates in range, and within 150 km when the start is known.
- Places are keyed by the lowercased text with single spaces.

### Where the start comes from
- **Start from** in Settings: *Current location* (default) or *An address*. The address is searched for once, when the user applies it in Settings; the row then shows the match it found, or "Couldn't find this address". With an address set, the location service is never asked.
- Current location: GeoClue (`Geoclue.Simple`, `org.gnome.Shell`, street level), only after reading that GNOME's own Location Services switch is on, only at steps 1 to 3, then released. A fix worse than 1000 m isn't used. Requests carry three decimals (about 110 m).
- GeoClue is loaded with a dynamic import. Missing, off, denied or too rough all mean "no start".

### Leave-by
- Car: start − travel − the larger of 5 min and 10% of the travel, rounded down to 5 min. Walking: start − travel − 5 min, rounded down to 5 min.
- Transit: the latest itinerary that arrives by the start; its own departure − 2 min, not rounded.
- The event's `details` entry gets `travel: {leaveBy: Date, minutes, mode: 'car' | 'transit' | 'walk'}`, or `offer: true` when Travel time can be pressed. The model stays pure.

### Model
| Kind | Window | Clock | Lock | Rank |
|---|---|---|---|---|
| `leave` | from 15 min before leave-by until the start | replace | replace | after `boarding`, before `event-soon` |
| `leave-ahead` | from 60 to 15 min before leave-by | replace | replace | just before `event-ahead` |
| `travel-offer` | from 3 h before the start until the event's ordinary lead time, while `offer` is set | none | none | after `hotel-out` |

- With `travel` set, the event's own `event-ahead` and `event-soon` don't show. From the start on it is an ordinary event. The handoff ("next at") stays.
- `leave` and `leave-ahead` share the event's dismissal, which hides the event as before. `travel-offer` has its own key and expires at the start, so hiding the offer doesn't hide the event.
- `${mode}` is `by car`, `by transit` or `on foot`. The minutes are rounded up to 5 above 10 min for a car, and are never shown without "about".

| Surface | More than 15 min | 15 min or less | At or after leave-by |
|---|---|---|---|
| Top bar | `${title} · leave by ${time}` | `${title} · leave in ${n} min` | `${title} · leave now`, tertiary container |
| Top bar, Hide details | `leave by ${time}` | `leave in ${n} min` | `leave now` |
| Lock screen | `${title}` + `leave by ${time}` | `leave in ${n} min` | `leave now` |
| Lock screen, Hide details | `Leave by ${time}` | `Leave in ${n} min` | `Leave now` |
| Calendar card | `Leave by ${time}` / `${title} · about ${m} min ${mode}` | `Leave in ${n} min` / same | `Leave now` / same, tertiary |
| Small widget | `${title}` / `Leave by ${time}` | `Leave in ${n} min` | `Leave now`, tertiary |
| Large widget | the card's title / `${title} · about ${m} min ${mode}` | same | same, tertiary |

`travel-offer` reads `${title}` / `At ${time} · ${place}` like `event-ahead`, without "At" in the calendar card, where Large Text would cut the time. In the calendar card's and large widget's detail, a title over 24 characters is cut with "…" so the minutes stay visible; screen readers get all of it in the calendar. The wrapping headlines never break inside a time. Icon: `mark-location-symbolic`, the pin on the board, also with details hidden, since the text already says you are leaving; `travel-offer` keeps the calendar's look. The small widget differs from the board, which had "Leave now" over "Dentist 3:00":
a long title would have cut the time.

### Buttons and replies
- **Travel time** takes Map's place only while `offer` is set, on the calendar card and both widgets, never on the lock screen. While its search runs it is insensitive and keeps its width. Accessible name `Find the travel time to ${place}`.
- Reply in `DesktopSnackbar` (the calendar's own area when the menu is open):
  `${match} · about ${m} min ${mode}` or `${match} saved` with Undo, which forgets the place; `${match}` is the first two parts of the service's name for it, with a house number joined to its street.
  Otherwise, without Undo: `Couldn't find this address`, `Couldn't find a route`, `Set a starting address in Settings to see travel times` (no usable location; after a new match it starts with `${match} saved. ` and has Undo), `You're offline`, or `Travel times aren't available right now`.
- An address that wasn't found stops offering the button for 30 days, and Map comes back.
- A location problem doesn't remember anything as failed; the place stays saved.

### Settings (Top Bar page, a new group "Time to leave" after "Bar")
- Group description, one sentence per string: "When you press Travel time on an event, its address goes to OpenStreetMap Nominatim. So does a starting address you enter here. Before events at places you've looked up, your rounded location and the place go to routing.openstreetmap.de for driving or to Transitous for public transit. These services see your IP address and may keep logs for a few days. Nothing is sent while this is off or the screen is locked."
- `Time to leave` switch, subtitle "Sends your location and the event's address to a routing service". The other rows show only while it is on:
  `Travel by` (Car, Public transit), `Start from` (Current location, An address), `Starting address` (an entry with an apply button, only for An address), `Clear saved places`.
- Links row: "© OpenStreetMap contributors" (openstreetmap.org/copyright), "Fix the map" (openstreetmap.org/fixthemap), "Transit data sources" (transitous.org/sources).
- Keys: `glance-travel` (b, false), `glance-travel-mode` (`car` | `transit`), `glance-travel-start` (`location` | `address`), `glance-travel-start-address` (s), `glance-travel-start-place` ((sdd): matched name, lat, lon; empty name = none), `glance-travel-cleared` (x, no row).
- Saved places, durations, the daily counts and the services' waits are in `travel.json` (mode 0600) in Andromeda's data folder, never in dconf and never in a log or copied report. Uninstall removes it with the other data.
- Turning it off drops every pending request at once and keeps the file.

### Checks
- Pure tests with the saved replies in `tools/fixtures/travel/`: request URLs, each parser with truncated, wrong-typed and oversized replies, the address fallbacks, leave-by rounding, backoff, daily limits across a restart, DST days, `nextGlanceEdge` against a minute-by-minute scan, every text shown and hidden.
- Source tests with a stub service: never a request while locked, off, offline or before the press; at most two routes per event; turning off mid-request; a late reply for a changed event; Undo.
- Probe `spec121Leave` with a stub in place of the network (no real request from a probe): the three stages on every surface, the offer and its replies, nothing on `gdm`. Scales 1, 1.667 and 2, text 1.25 and 1.5, dark.
- By hand, once: a real address on a laptop and on a desktop.

### Known limits
- Durations have no live traffic. Moving far in the last hour before leave-by isn't noticed.
- Many computers get only a rough, internet-based location; they need a starting address.
- Finding the location at street level makes GeoClue send nearby Wi-Fi networks to BeaconDB, under GNOME's own Location Services switch. A starting address avoids it.
- The driving service's full German terms couldn't be read (blocked for automated readers). The limits above follow the excerpt on its about page: attribution, a "fix the map" link, a valid User-Agent, one request a second, no heavy use.
- At text size 1.5, the 4×1 widget shows Travel time and the event's time whole and cuts the date to a few letters.
- At text size 1.5, a four-column large widget cuts most of a long event name in the detail line ("…t wit… · about 20 min by car"). The minutes always stay whole.
- No manual travel minutes and no remote off switch: refusals by the services are honored instead.

## Rev 9 (2026-12-23): Travel time asks first
User 12-23: time to leave stays off by default, but nothing in At a Glance said it existed. The offer now also shows while it is off, and the first press explains what is sent and asks. Nothing is sent before **Turn on**.

- Key `glance-travel-asked` (b, false, no row, kept by Reset like `drawer-web-suggestions-asked`): the question has been answered. Turning `glance-travel` on anywhere, including in Settings, also sets it, so turning it off later doesn't bring the offer back.
- While `glance-travel` and `glance-travel-asked` are both off, an event gets the `travel-offer` state and the **Travel time** button under the same rules as in Rev 7: timed, an address, no meeting link, no flight or hotel, within 3 h before its start, not dismissed. The event's own details are read from the calendar 3 h ahead for this, which is local. The travel service stays inactive: it loads and saves nothing, asks for no location and sends no request. Never on the lock or login screen.
- Until it is answered the offer ranks last, after `alarm`, so a question never pushes out a flight, tomorrow's first event or the next alarm. After Turn on it has its Rev 7 rank.
- The button's accessible name stays `Find the travel time to ${place}`.
- A press opens a modal dialog and changes nothing by itself:
  - Title: `Know when to leave?`
  - Body: `To show travel times, Andromeda sends this event's address to OpenStreetMap, and your rounded location to a routing service. It checks the route again before events at places you've looked up. These services see your IP address and may keep logs for a few days.`
  - Second line: `You can change this in Settings, under Top Bar.`
  - Buttons: `No thanks` and `Turn on`. The keyboard focus starts on `No thanks`.
- **Turn on** sets both keys and carries on with the same press, so the reply of Rev 7 follows without a second press. If the event is gone by then, it only turns on.
- **No thanks** sets `glance-travel-asked`. The offer goes away on every surface at once and Map comes back. Settings still has the switch.
- Escape, locking the screen, or the source going away closes the dialog without an answer; the next press asks again. Only one dialog is open at a time, and it closes if `glance-travel` or `glance-travel-asked` changes elsewhere.
- The × on the offer hides it for that event only, as before.

### Checks
- Pure and source tests: no offer once asked; the offer's window and exclusions while off; no call on the travel service before Turn on; both answers; Settings turning it on sets `glance-travel-asked`.
- Probe `spec121Leave`: the offer while off on the calendar card and both widgets, the dialog's text fits at 1.667 and 2 and at text 1.25 and 1.5, Escape, No thanks, Turn on with the reply following, locking closes it.

### Known limits (Rev 9)
- If the widget whose button was pressed goes away while the question is open (for example widgets turned off by another program), the question stays and its answer still counts. The reply isn't shown then.
- Searching Explore finds the tip by its fixed text, not by the sentence about being off, as with Dictation.
