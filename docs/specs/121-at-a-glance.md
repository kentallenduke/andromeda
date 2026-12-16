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
