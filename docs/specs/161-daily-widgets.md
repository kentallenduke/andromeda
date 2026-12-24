# 161 Screen time, Reminders, News and Stocks widgets

User, 2026-12-23: asked for these widgets, saw the mockups, then "free key is fine, lift the freeze and build them".
The feature freeze is lifted for these four only.
**Dev only** (user, 2026-12-23, through the release session): the public beta is held until the user says so.

The `widgets-next` design packet has light and dark mockups in `png/` and their HTML in `preview/`. They are drawn at 1.5
(2×2 = 176 logical px, 4×2 = 368 × 176, 4×4 = 368 × 368). Match their layout, sizes and wording; colors come from the
existing `-widget-*` roles, never from the mockup's hex values. The names, numbers and headlines in them are examples.

Rules for all four:
- Registry entries in `lib/desktopWidgets.js`; data parsing and layout choices in pure `lib/widgets/*Data.js` modules with
  real-import unit tests. Draw and size like the newest widgets (Focus, Sun, System monitor), Large Text included: text
  sizes in pt, heights from preferred sizes, rows dropped when they don't fit, never clipped.
- Data is watched, and timers and requests run, only while a widget is on screen (`watchOnScreen`). Nothing runs in the
  picker, which shows built-in sample data. All instances of a kind share one source.
- Set up through the existing Customize item (`content.configure()`), in a `ModalDialog` like `PathDialog`.
- Every request goes through one helper (`lib/httpFetch.js`): https only, no cookies or cache, 10 s timeout, 1 MB limit (Wikipedia pictures keep their 2 MB),
  the generic `Andromeda-GNOME-Shell` user agent, cancelable. `lib/wikipedia.js` moves its bounded read there.
  Errors never log an address, a key or a headline.

## A. Screen time and Breaks (app "Wellbeing", icon `org.gnome.Settings-wellbeing-symbolic`)

`screen-time` 2×2 (2×2 to 4×4), `breaks` 2×2 (2×2 to 4×2). A click opens `gnome-wellbeing-panel.desktop`.

- Source: `Main.timeLimitsManager`. Its transitions (`_stateTransitions`, `{oldState, newState, wallTimeSecs}`, 14 weeks) are
  the live record; GNOME's file is written late, so don't read it. Day totals split at local midnight (DST safe), and an
  open active stretch counts up to now. Tolerate a missing manager or field: the widget says "Screen time isn't available".
- GNOME counts time signed in and unlocked, not time at the keyboard, so a computer left unlocked can read 24 hours.
  Chart scale: the larger of the limit and the longest day.
- Limit: `daily-limit-enabled` and `daily-limit-seconds` in `org.gnome.desktop.screen-time-limits`.
  With a limit, 2×2 is a ring with "Screen time", the time and what is left; "Limit reached" when it is used up. Without
  one, 2×2 is the time over seven small bars.
- 4×2: ring (or the time, without a limit) beside the week's bars. From 4×3: the time large, "Daily average" of the six days before
  today that have any time, bars with day names and the dashed limit line, then a pill per selected break.
- `history-enabled` off: "Screen time is off" and a Turn on button that sets it.
- Breaks: `selected-breaks` of `org.gnome.desktop.break-reminders`, times from `Main.breakManager` for each selected type,
  updated on its signals and once a minute. Rings show how much of the interval is left. None selected: "Breaks are off" and
  a Set up button that opens the panel. The panel's own names: eyesight is "Eyes", movement is "Move".

## B. Reminders (app "Reminders", a bundled symbolic check-list icon)

`reminders` 2×2 (2×2 to 6×6).

- Source: every enabled Evolution Data Server task list (Google Tasks through GNOME's online accounts, and the built-in
  "Personal" list, shown as "On this computer"). `ECal.Client` with a live view, opened while on screen; the registry comes from
  `sourceRegistry` in `contactsData.js` and follows its lifetime rule (never disposed from a GC).
- Order: Overdue, Today, Tomorrow, then dates, then No date. Done items show struck through until midnight of the day they were done.
- Ticking writes STATUS, COMPLETED and PERCENT-COMPLETE and leaves every other property alone; ticking again reopens it.
  The row changes at once and goes back, with a notification, if the write fails. Recurring tasks change only that occurrence.
- "+" opens New reminder: text, Today / Tomorrow / Pick a date (Today preselected), list, and a time for lists on this
  computer. Google Tasks stores only dates (its API drops the time), so Time is off for a Google list and says why.
- A timed reminder gets a DISPLAY alarm at its due time. GNOME's own reminder watcher (`gnome-shell-calendar-server`) shows it; Andromeda has no scheduler.
- 2×2 and taller: Today with up to what fits and "N done". 4×2: a count badge (the Up next badge) and the next rows. From 3×3: the grouped list, scrolling.
- Nothing left today: "All done" and when the next one is. No list that works: "Reminders aren't available".
- Customize: which lists to show, and which one new reminders go to.
- A task list that fails to open or whose service stops is tried again after 1 minute, then 5, then every 30, while a widget shows.

Known limits: single-occurrence edits require a valid DTSTART. Today's done count requires a completion date.

## C. News (app "News", a bundled symbolic newspaper icon)

`news` 4×2 (2×2 to 6×6).

- Source: Google News RSS (`https://news.google.com/rss` and `/rss/headlines/section/topic/<TOPIC>`, `/rss/headlines/section/geo/<place>`,
  with `hl`, `gl` and `ceid` from the system language and region, else US English). Its terms allow a personal feed reader for
  non-commercial use: the widget fetches on the user's computer, shows headlines as Google sends them, names each
  publisher, says "From Google News" and doesn't use Google's logo. Or one RSS 2.0 or Atom address of the user's own.
- Every 30 minutes at most (a load cut short by hiding the widget starts again when it is back), only while on screen and online (`Gio.NetworkMonitor`); after a failure retry in 2 minutes, then 30, then every 2 hours.
- A bounded, tolerant parser with no DOM: title, link, publisher, date; drop the " - Publisher" suffix; decode entities; no
  markup reaches a label; only http and https links open, in the browser.
- 2×2 one headline, 4×2 two, 2×4 and larger a list. At 4×4 topic chips switch the list; the choice is saved. Smaller sizes show the first chosen topic.
- Offline or failed: the last headlines with "Offline" or "Couldn't update" and how old they are. They live in memory only.
- Customize: Google News or your own feed, topics (Top stories, World, Business, Technology, Science, Sports, Health, Local) and, for Local, a place you type.

## D. Stocks (app "Stocks", a bundled symbolic trend icon)

`stocks` 4×2 (2×2 to 4×6).

- Source: Twelve Data with the user's own free key (8 requests a minute, 800 a day, non-commercial). Yahoo's and Google
  Finance's terms forbid this use. Up to 6 symbols.
- The key is stored in the keyring (libsecret, imported only when needed), never in dconf, the desktop layout, a log or an address. It is
  sent as `Authorization: apikey …` to `https://api.twelvedata.com` only, and redirects are refused.
- `time_series` (5min, 1 credit a symbol) every 10 minutes while on screen and the market is open, hourly otherwise. `quote` (1 credit) once a
  trading day per symbol for its name, exchange and previous close, and once after the close. One shared queue keeps to 8 credits a minute; a 429 waits for the next minute,
  and each further one in a row waits longer (1, 2, 4 … up to 64 minutes more).
- The line runs from the exchange's open to its close in the exchange's time zone, against a dotted previous close. Up and down differ by arrow and color, with
  new theme-aware roles that reach 4.5:1 on the widget surface in light and dark.
- 2×2 the first symbol, 4×2 three rows, from 4×4 the first symbol large and rows below. A click on a symbol opens its Google Finance page.
- States: "Market closed"; "Last updated 10:32 AM"; "This key doesn't work"; no key yet: "Add a free key" and a Set up button.
- Customize: the key with a "Get a free key" link, the symbols in order (move, remove), and Add a symbol using `symbol_search`.

The free plan does not include the exchange calendar endpoint. The widget uses regular hours for known
exchanges and recurring US cash-market holidays and early closes. Exceptional closures and non-US
holiday schedules can differ. An unrecognized exchange can show quote prices without a session chart.

## Docs
`docs/privacy.md` and the FAQ list the two new services: what is sent (topics and place, or symbols and key), and that nothing is sent until the widget is added.

## Checks
`gjs -m tools/daily-widgets-test.js`; probe step `daily-widgets` (all kinds and sizes, light and dark, scale 1, 1.667 and 2, Large
Text, states from fixtures, no network, no real accounts, disable and enable).
Owed to the user: one real try with their Google Tasks and their own Twelve Data key.
