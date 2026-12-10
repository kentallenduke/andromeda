# 54 Focus (from ChromeOS Focus mode)

Focus takes its interaction cues from ChromeOS Focus Mode. The user asked on 2026-11-13 for
Focus to be pinned to the top bar by default, with a "Pin to the top bar" toggle in its
ChromeOS-style Quick Settings panel. Starting Focus turns on Do Not Disturb and changes the bell
to its Do Not Disturb icon. Critical notifications such as battery warnings and alarms still show.

The public references for behavior, values and short UI strings are Chromium's
`ash/system/focus_mode/` and `ash/ash_strings.grd` (main, 2026-11-13).
The lamp glyph comes from Chromium's `ash/resources/vector_icons/focus_mode_lamp.icon` and
is credited in [NOTICE.md](../../NOTICE.md#third-party-components). Google Tasks and
Focus sounds / YouTube Music are outside the scope of this spec.

## Rev 2 (2026-11-13, user): Material 3 progress and Pomodoro

User: "The progress meter for focus isn't using material you progress bar. Fix this." and "Furthermore, it
should also function as a pomodoro timer".

**Progress (M3, 2024 gap + stop indicator, flat):** linear = 8 dp rounded active indicator (primary), 4 dp gap,
rounded track (secondaryContainer), 4 dp primary stop dot at the track's end; the top-bar ring = M3 circular
indicator (primary arc from 12 o'clock, secondaryContainer track, 4 dp gaps, round caps, 2 dp stroke).

**Pomodoro** (Claude's defaults, told to the user): a **"Pomodoro"** switch row on the Focus page (below the timer,
above Do Not Disturb), key `focus-pomodoro` (bool, false). When on, a session is a cycle:
- **Focus rounds** use the timer duration (default 25 min). After each round a **short break of 5 min**; after
  every **4th** round a **long break of 15 min**; then the cycle continues with round 1 until the user finishes.
  Keys `focus-short-break` (int, 5), `focus-long-break` (int, 15), `focus-rounds` (int, 4), no prefs rows; the
  page shows them as a secondary line under the switch ("25 min focus · 5 min break · 15 min every 4") and,
  while the switch is on, the two break lengths get their own −/+ steppers (1–60 min, step 1 below 5 then 5).
- **Transitions are automatic** (classic Pomodoro apps): when a round ends, the ending sound plays, the chip
  pulses, and the break starts at once; when a break ends, the next round starts. Each transition shows the
  top-bar popup for 6 s (then closes by itself, no reset) with the new phase: "Time for a break" / "Back to
  focus", the body "Round 2 of 4 · 5 min break" etc., and buttons **Skip** (jump to the next phase) and
  **Stop** (end the whole session). Closing that popup does nothing else (unlike the plain ending moment).
- **DND** is held (owned, as before) during focus rounds and released during breaks, then re-taken for the next
  round, following `focus-dnd`.
- **Display:** the countdown view shows the phase ("Focus · Round 2 of 4" / "Short break" / "Long break") above
  the time; the bar/ring show the current phase's progress; during breaks the active indicator uses
  **tertiary** instead of primary. QS sub-label "Break · 4 min left" / "Round 2 · 18 min left". Accessible names
  follow. +10 min extends the current phase. Finish/Stop ends everything (and restores DND if owned).
- Persistence: `focus-end-time` is the current phase's end, plus `focus-phase` (string: focus/short/long) and
  `focus-round` (int), so lock, suspend and restart resume the cycle; a phase that ended while the screen was
  off advances (possibly several phases) to where the wall clock is.
- With the switch off, behavior is exactly Rev 1 (single session + ending moment).

**Chimes from the sound theme** (user: "For Focus mode's chime, see if Ocean theme has it covered"; the user's
`org.gnome.desktop.sound theme-name` is `ocean`, KDE's Ocean theme, installed in /usr/share/sounds/ocean):
- **Every Focus chime is `outcome-success`** (Ocean: 1.4 s; user, after listening: "outcome-success is the one"):
  session end (ending moment), a focus round ending (break starts) and a break ending (back to focus).
- Played by name with `global.display.get_sound_player().play_from_theme(name, description, cancellable)`, so they
  follow whatever sound theme is set. If the current theme has no file for the name (check
  `<data dir>/sounds/<theme-name>/stereo/<name>.{oga,ogg,wav}` across the user and system data dirs, cached per
  theme and refreshed on `changed::theme-name` of org.gnome.desktop.sound), fall back to the freedesktop `complete`. Nothing is shipped: Ocean's sounds are CC-BY-SA-4.0 and stay in the theme.
- Still silent while the screen is locked; the existing DND rule for the Focus end chime is unchanged (Focus releases
  its own DND, so its chime is not blocked by Focus itself).

## Rev 5 (2026-11-14, user): the top-bar popup never changes content while it closes

User: "when clicking 'finish' on Focus, the quick settings pops up for a split second on the right side
of the screen before closing."

Cause (nested shell, animations 8x slower): the top-bar popup holds the full page (`_page`, shown while
inactive) and the compact bubble (`_bubble`, shown during a session). `finish()` starts the popup's close
animation and then `_changed()` swaps the two at once, so the popup grows from 208 px to 522 px and spends
its whole close animation showing the full Focus settings page, which reads as Quick Settings.

Rule: from the moment the top-bar popup starts closing until it is actually hidden, its content stays as
it was: the same view (page or bubble) and, inside the bubble, the same sub-view (countdown, ending moment
or Pomodoro transition) and size. The new state is applied once the popup is hidden, so the next open shows
it. This covers every way it closes: Finish, Done, Stop, Escape or a click outside in the ending moment,
and the automatic transition close. The QS detail page is unaffected (it doesn't close on Finish).

## Session model (`lib/focusModel.js`, pure and unit-tested)

- Duration: default **25 min**, clamped to **1–300 min**.
- **−/+ step** (ChromeOS `GetDurationDelta`). Up: below 5 → +1; below 60 → up to the next multiple of 5
  (on a multiple, +5); 60 and above → up to the next multiple of 15 (on a multiple, +15). Down: ≤ 5 → −1;
  ≤ 60 → down to a multiple of 5 (on a multiple, −5); above 60 → down to a multiple of 15 (on a multiple,
  −15). So 25→30 and 25→20, 60→75, 300→285. "+" is disabled at 300 and "−" at 1.
- **+10 min** extends the running session's end by 10 min; the total is capped at 300 min, and the button is
  disabled once the session duration reaches 300.
- State: `inactive` → `active` (end time known) → `ending` (the timer ran out) → `inactive`. The end
  time is wall-clock based (`GLib.get_real_time`), so lock, suspend and a Shell restart keep counting.
- **Persisted** keys (schema, no prefs rows; the toggles live in Quick Settings):
  `focus-duration` (int, 25), `focus-dnd` (bool, true: "Do Not Disturb while in Focus"),
  `focus-pinned` (bool, **true**: "Pin to the top bar"), `focus-used` (bool, false: whether a session has
  ever started), `focus-end-time` (int64 µs realtime, 0 = none), `focus-dnd-owned` (bool, false).
  As in ChromeOS, the duration and DND choice are written when a session starts, not while editing.
  On enable(), a saved `focus-end-time` in the future resumes the session. A past one goes straight to
  the ending moment if it ended under 9 s ago, otherwise it resets quietly (and restores DND if owned).
- One 1 s `GLib.timeout_add_seconds` runs **only while a session is active** and something shows the
  countdown (the QS page or the top-bar popup open) or the session end is under 60 s away. Otherwise one
  timeout fires at the next whole minute (for the "min left" text) and at the end time. No timer runs while
  inactive (see the no-polling rule).

## Do Not Disturb

- Start: if `focus-dnd` is on and `org.gnome.desktop.notifications show-banners` is true, set it to false
  and set `focus-dnd-owned` = true. A DND that was already on isn't claimed.
- If the user turns DND off (show-banners → true) during the session, Focus gives up ownership
  (`focus-dnd-owned` = false) and doesn't turn it back on, except when extending from the ending moment
  (ChromeOS re-enables then).
- End: 9 s into the ending moment, or at once on Finish/Done, set show-banners back to true **only if**
  Focus still owns it, then clear `focus-dnd-owned`.
- **Bell:** the top bar's notification bell already shows `bell-off` while show-banners is false
  (features/notifications.js `_syncDnd`). Check that it switches the moment Focus starts and ends.
- **Critical notifications still show** while Focus holds DND: banners with urgency CRITICAL, plus
  anything from gsd-power (battery low/critical, its app id/source), Andromeda's alarms and timers
  (lib/widgets/ringing.js, already CRITICAL) and GNOME Clocks alarms. Check whether stock 51
  MessageTray already lets CRITICAL banners through with show-banners false. If not, or if the battery ones
  aren't CRITICAL, add the narrowest allow-list in features/notifications.js. Everything else still goes
  to the notification list silently, as stock DND does.

## Quick Settings tile (looks like ChromeOS)

- Tile label **"Focus"**, our own drawn icon (see Icon). It's checked/highlighted while in session.
- It's a split tile like ChromeOS's: the **icon area toggles** a session (start with the saved duration, or
  Finish), and the **label area with a drill-in chevron** opens the Focus page in our QS detail pages
  (features/qsDetails.js, as Wi-Fi and Bluetooth do). First-use rule: until `focus-used`, the icon
  doesn't toggle, and clicking anywhere opens the page.
- Sub-label: inactive → the duration ("25 min", "1 hr, 30 min" over 60); active → "24 min left",
  "1 hr, 4 min left", under a minute "30 sec left"; first use → no sub-label.
- Accessible names / tooltips: icon inactive "Start Focus. Timer set to 25 minutes.", active "Finish
  Focus. 24 minutes left."; label "Show Focus settings. Timer set to …" / "Show Focus settings. Focus
  is on, … left."; first use "Show Focus settings".
- Shown in user sessions only (not on lock or login).

## Focus page (QS detail page and the top-bar popup share one view, `features/focus/panel.js`)

Top to bottom, in our QS detail page style (rounded containers like the other detail pages):
1. Title row "Focus".
2. **Toggle row** (64 dp tall, 24 dp side insets; it's the top half of a joined pair with the timer, so only
   its top corners are rounded): the label "Focus" (inactive) or "Focus is on" (active), with a sub-label
   (first use "Set a timer, task, and music" becomes, without tasks or music, **"Set a timer to get in the
   flow"**; active "Until 3:45 PM" in the user's 12/24 h format). On the right, a filled pill button **"Start"**
   or **"Finish"**.
3. **Timer** container (bottom corners rounded, 2 dp below the toggle row): the header "Timer"
   (onSurfaceVariant).
   - Inactive: a minutes field (an St.Entry of 32 dp height, 8 dp corner radius, large display text,
     centered, digits only, max 3 characters; Enter/Tab commits, Escape drops focus, empty restores the
     last value) next to the word "minutes"/"minute". Under it "Until 3:45 PM" (secondary). On the right,
     two 63×36 dp pill chevron buttons, **down** then **up**, with the step rules above. Accessible names:
     "Edit timer. 25 minutes.", "Reduce 5 minutes", "Add 5 minutes" (they follow the current step).
   - Active: the remaining time in digital form ("24:35", "1:04:30", display size), an 8 dp tall
     progress bar with 4 dp radius (primary on a surface track), and below it elapsed (left) and total
     (right) in digital form, secondary color. On the right, a **"+10 min"** tonal pill (accessible
     "Add 10 minutes"). After extending, announce "10 minutes added. 24 minutes left."
4. **"Do Not Disturb while in Focus"** row (64 dp, a DND icon, a switch on the right, accessible "Enable Do
   Not Disturb while in Focus"), hidden during a session. This writes `focus-dnd` when a session starts.
5. **Our addition: "Pin to the top bar"** row, the same row style with a switch bound to
   `focus-pinned`. It's always visible, inactive or active.

## Top bar

- A Focus chip in the status area, just left of Stash (spec 06 Rev 2026-12-09; it was just left of the
  notification bell before), in the same 24 dp chip style as the other status chips (spec 06 Rev 12g).
- **Visible** when `focus-pinned` is true (the default), or during a session or ending moment even when
  unpinned (then it behaves like ChromeOS's tray). Hidden on lock and login screens.
- Inactive: the Focus icon only. Active: the icon inside a 2 dp progress ring (primary) showing the
  elapsed fraction, which updates on the same minute/second schedule as above. No countdown text. In
  the ending moment: a full ring with a gentle pulse, 3 cycles then still (no endless animation).
- **Click:** a popup menu (our standard popup style) under the chip. Inactive → the same Focus page as
  QS (toggle row, timer, DND, Pin). Active → a compact bubble: the countdown view with **Finish** (filled)
  above **+10 min** (tonal), 16 dp padding and 8 dp spacing. Ending → the ending view.
- Accessible name: inactive "Focus"; active "Focus is on, 24 minutes left"; ending = the ending title.
- Starting a session from the QS page closes Quick Settings.

## Ending moment

- When the timer reaches the end: the state becomes `ending`, the 1 s timer stops, a "complete" sound
  plays from the sound theme after 200 ms (`global.display.get_sound_player().play_from_theme('complete',
  …)`), the top-bar chip pulses, and DND is released after 9 s (if owned).
- Whether pinned or not, the chip's popup opens by itself showing: a random title from **"Great job! 🎉",
  "You did it! 🌟", "You're on a roll! 🎉", "Way to go! ⚡", "Keep it up! 🎈", "Done and done! ☑️"**, the body
  **"You can add more time, or end your focus session"**, and the buttons **Done** (filled) and **+10 min**
  (tonal), stacked. Done resets; +10 min returns to active (re-enabling DND if `focus-dnd`).
  Closing the popup any other way (Escape, a click outside) also resets, as in ChromeOS. Announce
  "<title> You've just focused for 25 minutes. Open Quick settings to focus again."
- If the screen is locked when it ends, the popup opens after unlock; the session stays in `ending`.
- No confetti (ChromeOS's Lottie asset is theirs).

## Icon

An original symbolic SVG in `icons/` (e.g. `andromeda-focus-symbolic.svg`, 16×16 viewBox, the same stroke
weight as our other symbolic icons): a crescent moon over a small dot, or a target of two
concentric rings; pick one, keep it simple and legible at 16 px, and never trace the ChromeOS lamp. The
DND row uses the same bell-off icon the notification bell uses.

## Files

New: `features/focus.js` (feature: model wiring, DND, top-bar chip, ending), `features/focus/panel.js`
(the shared page/bubble views), `lib/focusModel.js`, `icons/andromeda-focus-symbolic.svg`,
`tools/focus-test.js`. Edited: `extension.js` (feature list, modes `['user', 'unlock-dialog']` so a session
survives lock, chip hidden there), `schemas/*.gschema.xml` (the six keys), `features/quickSettings.js` /
`features/qsDetails.js` (the tile and page), `features/notifications.js` (only if the critical allow-list is
needed), `stylesheet.css` and `features/dynamicColor.js` (Focus styles following the existing QS detail
and chip rules). Check `glib-compile-schemas --strict --dry-run schemas/`. No prefs rows (Simpler
preferences); mention the keys in the README section that lists always-on features if one exists.

## Tests

`tools/focus-test.js`: step rules (every boundary), the clamp, the extend cap, the state machine with a fake
clock, resuming from the persisted end time (future / just ended / long past), DND ownership in all
cases (already on, user turns it off mid-session, extend re-enables, Done/Finish/9 s restore), the timer
schedule (no source while inactive, 1 s only when visible or in the last 60 s), sub-label and accessible strings,
the first-use rule, pin visibility rules, and cleanup on disable. Add the suite wherever the others are listed.

## Rev 6 — Pomodoro row text centered (user, 2026-11-14)

User, with a screenshot of the Focus page's Pomodoro row (`docs/specs/images/54-pomodoro-row-before.png`,
dark, summary wrapped to two lines): "pomodoro's text isn't quite middle aligned, lets fix this".

Measured in the screenshot: about 32 px from the row's top edge to the title, about 8 px from the
second summary line to the bottom edge, while the icon and switch sit on the row's center. Likely
cause: a height-for-width mismatch. The row's height is computed for a one-line summary, then the
labels column is allocated narrower and wraps to two lines, which overflow downward. Confirm the
cause before fixing it.

- The labels column (title + summary) must be vertically centered on the row: equal space above
  the title and below the last summary line (±1 px), with the row growing to fit the wrapped
  summary. This holds for every switch row (Pomodoro, Do Not Disturb while in Focus, Pin to the
  top bar) and the break rows, in both widths (compact and full Focus page), both themes, at 1×
  and 1.667×.
- Fix it in layout, not with padding tweaks. Give the labels column `x_expand` so it gets the
  same width for preferred height and allocation, or measure with the real width. Never size
  from `notify::width`/allocation (AGENTS.md).
- Test: a gjs test that lays out the row at a width that wraps the summary and checks the
  column's top and bottom insets are equal, if the existing focus tests can host St. Otherwise
  a pure check of the allocation math.

## Rev 7 — the tile's hover layer covers the whole tile (user, 2026-11-28)

User, with a screenshot (`docs/specs/images/54-tile-hover-before.png`, dark, wallpaper colors on):
"hovering my cursor over focus causes the tile to glitch". The wide Focus tile's label button
(`.andromeda-focus-tile-settings`, between the round icon and the arrow) paints its own square
hover/focus/press fill, so a hard-edged rectangle appears in the middle of the rounded tile.

- The label and the arrow both open the Focus menu, so they share one state layer, painted on the
  whole tile (`.andromeda-focus-tile`, its own border radius, 28 px or 18 px when checked):
  - hover over the label or the arrow → hover layer (same color as the label's current hover);
  - keyboard focus on the label → the same layer as hover (as now);
  - press on the label or the arrow → press layer (same color as the label's current press).
- The label button and the arrow paint no fill of their own in any state.
- The icon button keeps its own round state layers; hovering only the icon doesn't tint the tile.
- Small tiles (label and arrow hidden) never show the tile layer.
- Holds in static dark/light, menus-light, and with wallpaper colors (dynamicColor.js) on.

## Rev 8 (2026-12-08, user): Googlebook look with a cookie dial, and a tomato for Pomodoro

User, with a screenshot of the top-bar popup (`docs/specs/images/54-r8-before.png`, light): "Focus looks a
little out of place compared to the other components, it looks more ChromeOS instead of Googlebook style."
From three mockups the user picked **A, the cookie dial** (`images/54-r8-panel-light.png`,
`images/54-r8-panel-dark.png`; canvas https://claude.ai/artifact/EWjeiLq9zJftpvyeJEnvni). Then: "Should the
pomodoro be an icon of a tomato instead of a refresh". Yes: Pomodoro is Italian for tomato.

What changes is the look of the Focus page (QS detail page and the top-bar popup while inactive) and of the
compact bubble (the top-bar popup during a session, the ending moment and the Pomodoro transition). The
session model, keys, DND rules, tick schedule, chip, tile and every string not named here stay as they are.
Rev 5 (the popup never changes content while it closes) and Rev 6 (row labels centered) still hold.

### What goes

The joined toggle row + timer container, the "Timer" header, the outlined minutes box, the outlined chevron
step buttons, the linear progress bar and the elapsed/total line. Nothing in the page uses
`linearProgressGeometry` any more; delete it if nothing else does.

### Page, top to bottom (8 px between blocks)

1. **Heading** (only where the page has its own heading, the top-bar popup): "Focus" inactive, "Focus is on"
   active, centered, the existing heading style. The QS detail page keeps the header it has.
2. **Dial row.** Inactive: a 48 px round tonal **−** button, the dial, a 48 px round tonal **+** button, 16 px
   apart, centered vertically on the dial. Same step rules and accessible names as now ("Reduce 5 minutes",
   "Add 5 minutes", following the current step), disabled at the limits. Active: the dial alone, centered.
3. **"Until 2:47 PM"** centered, secondary, 13 px: inactive the preview end (`focus.until(now + draft)`),
   active the real end time. It replaces both the old toggle-row sub-label and the old preview label.
4. **Buttons.** Inactive: one full-width filled pill **Start** with a play icon (48 px tall, radius 24, 18 px
   icon, 8 px gap). Active: two pills of equal width, 8 px apart: **+10 min** tonal (accessible "Add 10
   minutes", disabled at 300 as now) and **Finish** filled with a stop icon. Labels never ellipsize; under
   Large Text the pills grow taller rather than clip.
5. **Option rows**, 4 px apart: pill rows (min-height 56 px, radius 28, padding 8 px 14 px 8 px 8 px, 12 px
   spacing) in the current row/tile color: a 40 px circle holding the 20 px icon (circle color: the QS tile
   icon-container color for the current scheme), the labels column (title 14.5 px medium, optional summary
   secondary 12.5 px, wrapping as Rev 6 requires) and the switch at the end.
   - **Pomodoro**, icon `icons/andromeda-pomodoro-symbolic.svg` (new, below). Summary: inactive as now
     ("25 min focus · 5 min break · 15 min every 4"); active, a new pure `pomodoroNextText(model)` in
     `lib/focusModel.js`: in a focus round "Then a 5 min break" / "Then a 15 min break" (whichever comes next),
     in a break "Then round 3 of 4". The row stays non-reactive while active, as now.
   - **Short break / Long break** (only while Pomodoro is on, inactive): the same pill row, the labels column
     with the value ("5 min"), and two 36 px round tonal −/+ buttons in place of the switch, with today's step
     rules and accessible names.
   - **Do Not Disturb while in Focus** (bell-off icon, hidden while active, as now).
   - **Pin to the top bar**, icon changed from the lamp to `icons/andromeda-pin-symbolic.svg`.

### The dial (`lib/focusDial.js`, `FocusDial`, also used by Rev 9's widget)

One St actor: a `St.DrawingArea` painting the shapes, with a vertical box of labels centered over it.
- **Geometry is pure and unit-tested in `lib/focusProgress.js`:** `cookiePoints(radius, lobes = 9, depth = 0.08)`
  with exactly the formula of Up next's badge (`lib/widgets/dashboard.js` `_paintBadge`; make the badge
  call the new helper so the two shapes can never drift), and `wavyArcPoints(radius, start, end, amplitude,
  wavelength, taper)` (angles clockwise from 12 o'clock; the radius swings by `amplitude * sin(2π s /
  wavelength)`, `s` measured along the arc, the swing easing from 0 to full over `taper` px at both ends).
- **Size** grows from a base diameter `D` of 200 px on the page or 168 px in the bubble to fit the centered
  labels with 36 px above and below, up to 1.5 × the base diameter or the width its parent gives it,
  whichever is smaller, and the labels may extend past the inner cookie at either limit. While active,
  measure the widest time the current phase can show (`0:00:00` style once the phase is an hour or longer),
  so the dial doesn't change size as the countdown ticks past 1:00:00. Multiply by `scale_factor`; round to
  whole px.
- **Inactive:** a cookie of radius 0.42 D filled with the accent (`-st-accent-color`), the minutes number in
  accent-fg (48 pt, semibold, tabular figures) with "min" under it (15 pt). The number **is the editable
  minutes entry**: same rules as today's field (digits only, max 3 characters, Enter/Tab commits, Escape drops
  focus, empty restores, `editable` only while it has key focus, accessible "Edit timer. 25 minutes."),
  drawn without a box; key focus shows a 2 px accent-fg ring of radius 12 around the number. The word follows
  the value ("min" for every value; it is a unit).
- **Active:** a track ring and an active wavy arc at radius 0.47 D, stroke 5 px, round caps. The active arc
  runs clockwise from 12 o'clock over `model.progress` of the circle in the accent color (in a break: the
  tertiary color, replacing today's gray `andromeda-focus-break` rule); the track runs from 8 px after its end
  to 8 px before 12 o'clock in the row/tile color (8 px between stroke centers, so about 3 px of visible
  gap past the round caps, as in the mockup). Wave: amplitude 2.5 px, wavelength 22 px, taper 10 px.
  Inside, a cookie of radius 0.37 D in the row/tile color holding: the phase line (secondary 10 pt: "Round 2
  of 4" / "Short break" / "Long break", hidden without Pomodoro), the remaining time (33 pt, 28 pt in the bubble, semibold, tabular:
  "10:35", "1:04:30") and "of 25:00" (secondary 10 pt, the phase's total). Accessible name as `_countdown` has
  today.
- **Ending:** the full wavy ring (no track), the inner cookie, a 48 px check icon in the accent color.
- The wave is **static**: no phase animation (no-polling rule). The dial repaints only when the existing
  tick schedule calls `sync()` or the style changes. All lengths above are logical px × `scale_factor`.

### Bubble (top-bar popup during a session)

16 px padding, 8 px between blocks, content as wide as the two pills need (about 232 px at scale 1):
- **Countdown:** the 168 px dial, then **+10 min** (tonal) and **Finish** (filled) side by side.
- **Ending moment:** the ending dial, the title (22 px semibold, centered), the body (secondary, wrapping,
  centered), then **+10 min** (tonal) and **Done** (filled) side by side. Same actions as now.
- **Pomodoro transition:** the dial in its new phase (break colors for a break), the title and body from
  `transitionStrings()`, then **Skip** (tonal) and **Stop** (filled) side by side.
The top-bar chip keeps its flat 2 px ring: at 24 px a wave is noise.

### Tomato icon

`icons/andromeda-pomodoro-symbolic.svg`, original (no NOTICE entry), 24 × 24 viewBox, one fill
`#bebebe` like the other symbolic icons:

```svg
<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path fill="#bebebe" fill-rule="evenodd" d="M12 7.6C10.6 6.7 8.9 6.5 7.3 6.9 4.6 7.6 2.6 10 2.6 13.3 2.6 17.8 6.8 21 12 21s9.4-3.2 9.4-7.7c0-3.3-2-5.7-4.7-6.4-1.6-.4-3.3-.2-4.7.7zM12.00 13.07 L11.06 10.40 L6.67 10.67 L10.48 9.29 L8.71 6.79 L12.00 8.61 L15.29 6.79 L13.52 9.29 L17.33 10.67 L12.94 10.40Z"/><path fill="#bebebe" d="M11.1 7.2V3.6a.9.9 0 0 1 1.8 0v3.6z"/></svg>
```

### Colors

Static dark, static light / menus-light and wallpaper colors (`features/dynamicColor.js`): rows and tonal
buttons use the existing Focus row colors, circles the QS tile icon-container color, fills the accent, the
break arc `tertiary` where dynamic color has it (static: keep today's break grays). No new hard-coded hex
beyond the static fallbacks next to the existing ones.

### Tests and checks

`tools/focus-test.js`: `pomodoroNextText` for every phase and round; `cookiePoints` stays within
[r × (1 − depth), r] and touches both; `wavyArcPoints` stays within r ± amplitude, equals r at both ends,
covers exactly the requested angle; the track gap; the dial diameter grows when the label height grows.
Manager: probe the QS page, the popup, the bubble, ending and transition at scale 1, 1.667 and 2, Large
Text, dark, light and wallpaper colors, and compare with the mockups.

## Rev 9 (2026-12-08, user): a Focus desktop widget

User: "let's create a new widget for Focus". Mockups: `images/54-r9-widget-light.png`,
`images/54-r9-widget-dark.png` (same canvas as Rev 8). Build after Rev 8: it reuses `FocusDial`.

### Registry (`lib/desktopWidgets.js`)

`{kind: 'focus', app: 'Focus', icon: 'andromeda-focus-symbolic', fallbackIcon: 'andromeda-focus-symbolic',
title: 'Focus', description: 'Start a focus session and see the time left', spans: [2, 2], minSpans: [2, 2],
maxSpans: [4, 2], keepAspect: false}` with a preview size matching the 2 × 2 picker previews. Available
whenever the Focus feature is enabled (`extension._features.get('focus')`, as `qsIconMotion.js` reads it);
otherwise it is left out of the picker and an existing one shows the ready layout with its buttons
insensitive. New file `lib/widgets/focus.js`, following spec 61's "Rules for every widget" (card, colors,
`widgetScale()`, lifecycle, previews, accessibility, no GSettings writes of its own).

### Layouts

- **Square (narrower than 4 cells):** the dial fills the card (diameter = the shorter content side), with one
  44 px round button in the bottom-right corner, 12 px in from the card's edges:
  ready → filled **play** ("Start Focus"); running → tonal **stop** ("Finish Focus"); break → tonal **stop**
  ("Stop Focus"); ending → tonal **+** ("Add 10 minutes"). A click on the dial opens the Focus page
  (the top-bar popup if the chip is shown, else Quick Settings' Focus page); in the ending moment a click on
  the dial is **Done**.
- **Wide (4 cells):** the dial on the left (diameter = content height), then a column (12 px gaps): title 18 px
  semibold + a secondary line, an optional tomato line (16 px tomato icon + secondary text), then the buttons:
  - ready: "Focus" / "Until 2:47 PM"; round −/+ (44 px, tonal); **Start** (filled pill with play icon);
  - running: "Focus is on" / "Until 2:47 PM"; with Pomodoro "Round 2 of 4 · break next"; **+10 min** (tonal)
    and **Finish** (filled);
  - break: "Short break" or "Long break" / "Back to focus at 2:52 PM"; "Round 3 of 4 next"; **Skip** (tonal)
    and **Stop** (filled);
  - ending: the ending title ("Great job! 🎉" etc., the same random title the popup shows) / "You can add more
    time, or end your focus session"; **+10 min** (tonal) and **Done** (filled).
  The secondary line wraps to two lines at most; the column never clips (Large Text grows the needed height:
  if it can't fit, drop the tomato line first).
- Text sizes scale with the dial diameter (as Up next's badge does) and `widgetScale()`.

### Behavior and cost

- Every button calls the feature (`start()`, `finish()`, `extend()`, `skip()`, `editDuration(stepDuration(…))`),
  so the widget, chip, tile and popup always agree. Starting from the widget doesn't open anything.
- The widget registers as a Focus view (`addView` / `removeView`) and gets `sync()` from `_changed()`. The
  feature's per-second tick today runs while some view's `_countdown` is mapped; for the widget, "visible"
  means `watchOnScreen()` says it is on screen. Give views a `countdownVisible()` the feature asks instead of
  reading `_countdown.mapped`. Idle cost: nothing while inactive; one wake per minute during a session while
  the widget is off screen; once a second only while a session runs **and** the widget is on screen.
- Preview: the ready layout with "25" and no live state.
- Accessible name: "Focus, 25 minutes" / "Focus is on, 10 minutes left" / "Short break, 3 minutes left" /
  the ending title.

### Tests and checks

Host test for the layout choice (square vs wide by span), the button set and accessible names per state,
and the visibility rule (no per-second tick while off screen). Manager: nested shell, add the widget at 2 × 2
and 4 × 2, run a short session and a Pomodoro transition, compare with the mockups at scale 1, 1.667, 2 and
Large Text, dark and light.

## Rev 10 (2026-12-08, user): the top bar ring sits on an accent disc

The user found the running chip's ring hard to see: a 2 px #474747 track on a dark purple bar. Of the
mockups (Focus canvas, "Top bar Focus ring" boards: A soft circle, B accent circle + track, C accent disc,
D tonal disc, E lighter track) the user picked **C**.

- While a session runs (the ring is visible), the ring's 24 px circle is filled with the accent at
  **26 % alpha** on the dark bar and **18 %** on the light bar (`#panel.chromeos-status-bar-light`).
  The fill reaches the ring's outer edge (radius = half the ring's size).
- **No track.** The disc's edge stands in for it; only the active arc is drawn (accent, 2 px, round caps;
  gray in a Pomodoro break as today). At fraction 1 the arc closes the circle as today.
- Dynamic color: the fill is the bar's own primary (`dark.primary` on `#panel`, `light.primary` on
  `#panel.chromeos-status-bar-light`) at the same alphas.
- The icon, the chip's hover/pressed highlight (a 24 px circle since the top bar Googlebook change) and the
  pulse are unchanged. An inactive chip (pinned, no session) shows no disc, as the ring is hidden.

### Tests and checks
Host test: `_paint` fills the disc before the arc and draws no track at 0 < fraction < 1. Probe: the focus
step's running state at scale 1, 1.667 and 2, dark and light bar.

## Rev 11 (2026-12-09, user): the top bar chip grows with Large Text
The user saw the Focus chip stay the same size under Large Text while the other top bar icons grew. The icon had a
fixed 16px size from JS, overriding the `em` size the other status icons take from the stylesheet, and the chip content
and ring were a fixed 24px. The icon now takes its size from CSS at `1.091em` like Glint's (16px at the default text
size). The chip content prefers the icon's natural size plus 8 logical px (24px at the default text size).
The 2px ring follows the button highlight's outline as a circle at the default text size and as a stadium when the
bubble widens.
