# 05 Calendar popup

Board: "Calendar popup + bell — Googlebook style". Files: `features/calendar.js`,
`features/clockPosition.js`, `stylesheet.css`.

The Googlebook opens a calendar popup from its date/time chip (overlay panel holding a
Material 3 date picker without title/headline). Keep the user's existing content (date,
weather, events, world clocks) and restyle it into that panel.

- Top-bar chip: time · date · weather icon + temperature. While the popup is open the chip
  fills with secondary, text onSecondary, pill (radius = half its height; St clamps a 999px
  radius), padding 0 10. (Amended 2026-10-31: the spec's radius 12 broke the pill.)
- Popup: panel (376, radius 36, padding 16, README popup shadow), anchored under the chip at the left.
  The shadow is drawn by `lib/softShadow.js` because St truncates `box-shadow` at the blur radius.
  Gap 8 between sections:
  1. Grouped pair (rows 72, radius 20 outside / 4 inside, gap 2): **date row** (weekday 13
     600 onSurfaceVariant over full date 22 500; click → today) and **weather row** (36px
     icon, condition 14 500, "54° · City" 13; click → Weather).
  2. **Month grid** card (tile color, radius 20, padding 8 8 12): header 48 tall with
     "Month YYYY ▾" (14 600) and previous/next 40 circle buttons; weekday initials row 36
     (13, onSurfaceVariant); 7 columns of 40 circular day cells (13); today = accent fill.
     Keep GNOME's calendar logic (`menu._calendar`), restyle only.
  3. **Events** as grouped rows (min 56): 4×32 accent bar, title 14 500, time 12.
  4. **World clocks** as grouped rows 48: city, time at the end.

### Height follows the selected day (fixed 2026-10-31)
GNOME's date menu wraps its content in a `FreezableBinLayout` (dateMenu.js:801) and sets
`frozen = !isToday(date)` on every `selected-date-changed` (dateMenu.js:904), so the stock
message list can't resize the popup while browsing days. Our panel must instead grow and
shrink with the chosen day's events: after the stock handler runs, set that layout's
`frozen` back to false (its setter calls `layout_changed()`). Nothing to restore in
`disable()`: stock re-freezes on its next date change. Probe: `spec05:
calendar-grows-with-events` / `calendar-shrinks-with-fewer-events`.

## Weather icons (user report 2026-11-06)
GNOME Weather's color icons were hard to read in light theme, and the top bar and lock screen used monochrome ones. All three now use `icons/weather/<GWeather icon name>.svg` through `weatherGicon()` in `lib/weather.js`, with the symbolic icon as fallback: Yr's outline set (CC BY 4.0, moon recolored) and Meteocons (MIT, recolored) for wind, tornado and alert, which Yr lacks. See `NOTICE.md`. Top bar 18 px, lock screen 20 px.

## Rev 2: wide sheet, details in the right column (user choice 2026-11-08)
"One problem with it currently is that the menu gets really long and close to the bottom of the screen." The stacked cards reach 816 px with 3 events and 2 clocks, on a 960 px screen with a taskbar. The user chose the hybrid (canvas board "Hybrid", `CalRedesignHybrid.dc.html`, beside "Stock GNOME 51"). **This rev replaces the popup layout in the list above and removes "Height follows the selected day".** Top-bar chip, weather icons and `menu._calendar` logic stay.

### Sheet
One continuous surface, spec 30's shape: outside 672 x 340, radius 28, padding 6, so 660 x 328 inside. The height never changes: no scrolling sheet, no `PopupHeightMotion`, no `_syncScrollHeight`, no unfreezing of stock's layout. No tiles and no 20/4 corners. Rows are transparent at rest; hover and focus an inset pill, radius 22, onSurface 8 %, active 12 %. Blur, shadow ring and translucency stay as spec 30 gives every panel. Group dividers are 1 px outlineVariant hairlines (`lib/hairline.js` if it fits), inset 12, 6 above and below (13 total).

Two columns, no gap: left 332, a 1 px vertical hairline with margin 12 0 6 (13 total, 6 each side), right 315.

### Left: the month (always visible)
`menu._calendar`, reparented as today. Header 48 ("November 2026" 14 600, previous/next 40 circles). Weekday row 32 (12, onSurfaceVariant). Six rows of 40 circles, 13. Cells keep 40 x 40 with 2 px left and right margins, so columns are 44 and the seven fill 308, centered in the 332 with 12 each side. Bottom padding 8. Today: primary fill, onPrimary text. The selected day when it isn't today: secondaryContainer fill, onSecondaryContainer text (this replaces "only today keeps its circle"). Stock's event dots and dim weekend and other-month days stay.

### Right: three views, one visible, same 328
Switching is a 150 ms opacity cross-fade (none with animations off). Selecting a day in the month while Weather or Clocks is showing returns to Day. Closing the menu resets to Day. If the opener had key focus, Back takes it, and Back returns it to the opener.

**Day**
- Row 64: date button (fills the width, padding 0 12): weekday 13 600 onSurfaceVariant over date 20 500, always *today*, `Shell.util_translate_time_string('%B %-d')`; click → today, as now. Weather button (padding 0 8 0 12, spacing 8): 30 px `weatherGicon`, temperature 16 500 over condition 12 onSurfaceVariant (ellipsized, 130 max), 16 px chevron at the end, mirrored in RTL; click → Weather view. Hidden in the existing cases.
- Hairline. Label 26, padding 0 12, 12 600 onSurfaceVariant: "Today", or `%A, %B %-d` of the selected day.
- Events: scroll view (overlay scrollbar, `y_expand`, 156 with clocks present). Rows 52, padding 0 12, spacing 12: 4 x 28 bar, title 14 500 ellipsized, time 12 onSurfaceVariant; click as now. No events: one "No events" row.
- Hairline and clocks row (56, one button, padding 0 8 0 12, radius 22): up to the first two locations in equal halves, city 12 onSurfaceVariant over time 14 500, and " +1 day"/" -1 day" 12 400 onSurfaceVariant when that place's date differs; 16 px chevron; click → Clocks view. No locations: the row and its hairline go and the events take the space.

**Weather**
- Back row 48: 40 circle back button (arrow), city 16 500.
- Row 68, padding 0 12, spacing 12: 44 px icon, temperature 32 400 over condition 13 onSurfaceVariant; at the end H and L, 13 onSurfaceVariant, right aligned: the max and min of today's entries in `info.get_forecast_list()`, the pair left out if there are none.
- Hairline. Hourly strip 92, six equal columns: "Now" from `info`, then five forecasts spaced at least one hour apart, as stock's `_findBestForecasts`. Each: time 12 onSurfaceVariant (12-hour: `%-l %p`; 24-hour: `%H:%M`, from `clock-format`), 26 px `weatherGicon`, temperature 13 500. Fewer forecasts leave columns empty; none hides the strip's content.
- Hairline. Facts 56, padding 0 12, three equal columns, label 12 onSurfaceVariant over value 14 500: "Feels like" (`get_value_apparent`, rounded), "Wind" (`get_wind()`, the part after " / " if there is one, ellipsized), "Humidity" (`get_humidity()`). An invalid value shows "–".
- "Open Weather" 38, padding 0 12, radius 19, 13 500 primary: the existing `_openWeather`.
- Updates on the client's `changed`.

**Clocks**
- Back row 48: back button, "World clocks" 16 500. Hairline.
- Scroll view, `y_expand`: every location, rows 56, padding 0 12: city 14 500 over offset 12 onSurfaceVariant, time 18 500 tabular at the end. Offset from local: "+8 h · Today", "-3 h · Yesterday", "+5.5 h · Tomorrow", "Same time · Today".
- "Open Clocks" 38, as Open Weather, pinned to the bottom, only with the Clocks app: `_activate(_clocksItem)`.
- Rows are rebuilt only when locations change; the clock tick updates their labels.

Everything here is non-reactive labels except what's named as a button. Hidden containers follow AGENTS.md's accessible-state rule.

## Rev 3: Googlebook top bar side padding (user request 2026-11-11)

"Move the clock/date/workspace more to the right, and the right-item top bar icons to the
left to match the Googlebook." This revision owns the shared top bar edge geometry in
`stylesheet.css`, `features/clockPosition.js` and `lib/panelEdges.js`; it also applies to spec 07's lock/login
bars. Status bar colors/scrim stay in `features/statusBarFeature.js` and
`features/statusBar.js`, and spec 06's order in `lib/panelOrder.js` stays unchanged.

### Desktop status bar dimensions

At **1536 × 960 dp** in landscape, the smallest width is **960 dp**. Use the
desktop dimensions below. Keep dp for geometry and sp for text-scaled sizes.

| Element | Value |
|---|---|
| Horizontal inset | **24 dp** from each outer chip/group edge at widths of **600 dp** and up. The narrow reference uses **0 dp** below 600 dp. |
| Bar height | **36 dp** in landscape and portrait. |
| Chip layout | **24 sp** high, **6 dp** internal gap, **6 dp** horizontal and **2 dp** vertical content padding. Elements are **12 dp** apart. |
| Icon heights | Standard **14 sp** (base **13 sp**), with embedded padding **16 sp** (base **15 sp**), VPN **9 sp** (base **8 sp**), Wi-Fi **13 sp** (base **12 sp**), battery **13 sp**. The icon gap is **6 sp**. |

Keep Andromeda's **10 px** clock pill padding and **12 px** right button padding on
each side, including the existing exceptions for individual buttons. Keep existing
icon sizes and spacing. Apply the 24 dp inset once, outside the chips.

### Legacy status bar dimensions for comparison

The desktop inset above applies independently of these older layouts. At the
reference display size, the **600 dp** and **720 dp** smallest-width variants apply.
The **1500 dp at 110 dpi** and **1900 dp at 90 dpi** variants are outside that size.

| Element | Legacy value |
|---|---|
| Bar padding | Start **4 dp**, end **0 dp** from 600 dp (base **4 dp**), top **0 dp**. |
| Clock | Left clock start **0 dp**, end **2 sp**. Standard start/end **4 dp** each. Text **14 sp**. |
| System icons padding | Start/end **3/4 dp**. Top/bottom **2 dp** each from 600 dp (base **0 dp**). |
| Shade header icons padding | Start/end/top/bottom **3/4/2/2 dp** from 600 dp (base **0 dp** each). |
| Battery gap | **6 dp** in the legacy row, **3 sp** in the newer row. |
| System icon spacing | Horizontal margin **1 sp** from 720 dp (base **0 sp**). Horizontal bar padding **2.5 sp**. System icon spacing **0 sp**. Roaming icon start margin **2 sp**. |
| Lock and user controls | Lock status icon area start margin **16 dp**, hidden-switcher expanded margin **16 dp**, user chip end margin **8 dp**. Lock system icon end margin follows the bar end padding. |
| Phone safe-area padding | On an uncut primary display, rounded-corner start padding **0 dp** and a **20 dp** end reserve with the privacy dot enabled. The no-rounded-corners fallback is **20 dp**. |

### Andromeda implementation and probe

Keep CSS `padding-left: 24px` on `#panelLeft` and `padding-right: 24px` on `#panelRight`,
scoped to `.andromeda-runtime #panel`. That runtime scope covers user, unlock-dialog and
gdm and is removed when Andromeda stops. `chromeos-status-bar` alone is insufficient: its
feature runs only in user mode. Box padding moves every present item together, including
tray chevrons and late-added status items, without changing individual hover pills.
Do not set JS margins. Android dp maps 1:1 to St CSS px; let the stage handle scaling.

**Clickable edges (follow-up 2026-11-11):** "I like the gap but I should be able to
swing the cursor to the top left and right, click, and still open their menus."
The visual gap is not dead space: the first left button owns the strip from the primary
monitor's left edge to its right edge, and the last right button owns the strip through
the monitor's right edge, over the entire bar height, including both top corner pixels.
Keep hover/active/checked pills at their padding-only positions and sizes. No new toggle.

`PanelEdges` runs with the shared runtime in user, unlock-dialog and gdm, independently
of the clock-left toggle. It attaches an unpainted reactive second child to each edge
`PanelMenu.ButtonBox`. Stock ButtonBox measures and allocates only its first child;
after stock panel allocation, allocate the second child through the outer gap using
the just-stored ancestor boxes. Content, preferred sizes, CSS borders and rounded
backgrounds are untouched. This avoids relying on asymmetric transparent borders to
preserve St 51's pill shape. The child belongs to the original button's subtree, so
stock pointer/touch gestures, hover and popup menu source checks apply directly.
Reactivity follows the button: the clock still cannot expose the private calendar on
lock/login screens; the right edge opens that mode's stock Quick Settings. When clock-left
is off, the first remaining left button gets the extension instead.

Child/visibility changes and session-mode reparenting defer edge updates to an idle;
reordering is detected during panel allocation and also schedules an idle. Never add,
remove or restyle stock actors in allocation or map/unmap handlers. Disable cancels the
idle, disconnects signals, removes the children and restores the allocation override;
any retained override falls through to stock once disabled. Only `Main.panel` is
patched, so other monitors keep their existing behavior.

**Hot corners:** spec 26 and `features/hotCorners.js` were removed on 2026-11-06.
GNOME 51's remaining `Layout.HotCorner` is not a reactive overlay above the panel: its
`Meta.Barrier` pressure events toggle the overview in NORMAL/OVERVIEW mode. Keep those
barriers and their once-until-leave pressure logic intact. The transparent button child
is picked at (0,0); pressure may open the overview on arrival, and the subsequent click
must still open the calendar. No hot-corner setting changes in runtime code.

The `topbarEdges` probe step is included in taskbar, shots, full and GDM runs. At the real
DisplayConfig scale requested by `PROBE_SCALE`, after a painted frame, measure the clock
pill's outer left edge and the last visible right container's outer right edge relative
to the primary monitor. Both must be **24 × St theme scale**, ±1 stage pixel. Check user,
unlock-dialog, and user again after panel reparenting/restyling; check gdm in its own run.
Also verify the clock pill retains equal left/right inner padding. Temporarily disable
only `PanelEdges` to record the previous 24dp layout's hover boxes, background paint boxes,
border widths and corner radii, then re-enable it. For each reactive edge, use a real
virtual pointer to click (relative to the primary monitor): `(0,5)`, `(width-1,5)`, both
24dp gap midpoints, the exact top corners, and the last bar row. Verify picking reaches
the original button, its hover turns on, the correct menu opens, and hover/active pill
geometry matches the padding-only baseline within 1 stage pixel. Tap each gap midpoint
with a virtual touchscreen too. Keep stock hot corners enabled throughout; do not hide
an overview opened by arrival until after checking the click. Unlock-dialog and gdm
check the right menu and the deliberately non-reactive clock. Always save
`topbar-edges.png`, `topbar-edges-unlock-dialog.png` and `topbar-edges-restored.png`
(GDM saves `topbar-edges.png`). Additional `topbar-edges*-hover-before.png`,
`topbar-edges*-hover.png` and `topbar-edges*-open.png` show the original and extended
hover/active pills and the opened menus.

In user mode, also disable/restore clock-left and check that the first remaining button
owns the left strip; add, reorder, hide and destroy a temporary right menu button and
check that ownership follows it and returns to QS. In custom multi-monitor runs, check
that secondary monitor corners are outside the panel subtree. Check for new JS errors,
criticals and allocation warnings through these transitions.

Run outside the Codex sandbox, with separate output directories:

```sh
MONITOR=2560x1600 PROBE_MODE=taskbar PROBE_STEPS=topbarEdges PROBE_SCALE=1 tools/probe/runprobe.sh /tmp/topbar-1
MONITOR=2560x1600 PROBE_MODE=taskbar PROBE_STEPS=topbarEdges PROBE_SCALE=1.667 tools/probe/runprobe.sh /tmp/topbar-1667
```

`PROBE_MODE=shots` includes the same step; optional `SESSION_MODE=gdm` checks the login
bar with either scale. The D-Bus headless shell cannot run inside this Codex sandbox;
run these commands outside it and compare the saved screenshots. Static checks:
`tools/lint.sh`, `python3 tools/check-imports.py`.

## Rev 3 reverted (user, 2026-11-12)

"Revert the change we did where we put gaps on the left side of the top bar and the right side of the top bar." Commit 40543380 is reverted: no 24 dp edge padding on `#panelLeft`/`#panelRight`, `lib/panelEdges.js` and the `topbarEdges` probe step are gone. The clock and the right-hand icons sit at the screen edges again as before Rev 3. The recovery-image notes above stay for reference.

## Rev 4: hover on the month arrows and days (user request 2026-11-19)

The month grid's previous/next arrows (`.calendar-month-header .pager-button`) and days
(`.calendar-day`) were transparent on hover and press, so only the focus ring showed that they
are buttons. They now use the rows' state layer from Rev 2: onSurface 8 % on hover, 12 % while
pressed, on their existing 40 x 40 circles (radius 20).

- Dark and high contrast: `rgba(227, 227, 227, 0.08)` hover, `rgba(227, 227, 227, 0.12)` pressed.
- Light (`.chromeos-calendar-light`): `rgba(31, 31, 31, 0.08)` hover, `rgba(31, 31, 31, 0.12)` pressed.
- The selected day keeps its secondaryContainer fill and today keeps the accent fill on hover
  and press; dimmed days from other months get the same hover as the rest.
- Day-of-week headings and week numbers aren't buttons and stay transparent.
- Focus is unchanged: the 2 px inset accent ring, no fill.

CSS only, in `stylesheet.css`: drop `.calendar-day:hover`, `.calendar-day:active`,
`.pager-button:hover` and `.pager-button:active` from the transparent reset block
(`/* Keep stock event dots and dimmed days ... */`), and add the new rules straight after that
block and before the `:selected` rules, dark first then light, so selected and today still win by
order or specificity.

## Rev 5: no flash when the calendar closes (user report 2026-11-28)

"There is a flash when deselecting the calendar. This is wrong." A screencast shows the clock
pill swelling to the full 36 dp bar height in light secondary with white text for ~4 frames as
the calendar closes, then fading to the closed look.

Cause: the open (`:active`/`:checked`) clock pill moves its 6 dp top/bottom transparent borders to
margins (commit a50d6104, so its solid `background-color` stays inside the bar), but the closed
pill keeps the borders. The label's allocation is 24 dp tall while open and 36 dp closed. On close,
St crossfades from the old (open) theme node painted in the new 36 dp box, and that node has no
borders, so the solid fill covers the whole bar while the text has already turned white.

Fix: the runtime clock pill has the same geometry in every state. Under `.andromeda-runtime`, the
top-bar and secondary-bar `.clock` uses `border-top-width: 0 !important; border-bottom-width: 0
!important; margin-top: 6px; margin-bottom: 6px` always (in `stylesheet.css`, next to its existing
`border-radius`/`padding` rule). The generated open-state rule in `features/dynamicColor.js` then
sets only colors (`color`, `background-color`, `box-shadow: none`), with no border or margin
declarations. The closed, hover and focus looks are unchanged: their inset box-shadows already
painted inside the 24 dp border box, which is now the whole allocation.

## Rev 6: Googlebook top bar side padding restored (user request 2026-12-03)

"Restore the googlebook padding for the top bar on the left and right side." Rev 3 comes back as
written above (commit 40543380, reverted by c0491b54): `git revert c0491b54`, then the changes below
for code that landed after 11-12. The desktop reference uses **24 dp** at each outer edge and
6 dp of leading spacing for the system icons.

- **Main bar, every mode:** scope the 24 px outer padding of `#panelLeft` and `#panelRight` to
  `.andromeda-runtime #panel`. `lib/panelEdges.js` makes each gap open the edge button's menu over
  the full bar height, including the corners. The pills keep their padding-only position and size.
  In RTL, the groups and their outer padding swap physical sides.
- **Side taskbar (spec 38 Rev 3) on the primary:** `Taskbar._syncPanelInset()` sets an inline
  `padding-<side>` on `Main.panel` and the edge box, which beats the CSS 24 px. The inline value
  becomes `bar._restingRect.width / scale + 24` px, so the clock (or status area) sits 24 dp from the
  bar's inner edge as it does from the screen edge without a side bar. The PanelEdges strip still
  runs from the monitor edge to the edge button. Spec 38 Rev 9 places the rail above the top bar,
  so its launcher owns the corner over the rail. The exposed 24 px gap opens the adjacent menu
  up to the inner edge of the rail. Check bar width plus 24 px in the spec 38 probe.
- **Secondary top bar (spec 84):** same look on every monitor. The bar's left and right content get
  a 24 px outer inset in CSS (`.andromeda-secondary-bar`), and `syncTaskbarInsets()` uses the same
  `width / scale + 24` rule on a side-bar side. The gaps there open the clock / status pill's action
  like the main bar's (the bar is ours: extend the edge buttons' reactive area through the gap with
  an unpainted child or the bar's own allocation; their hover pills don't grow).
- **Hot corners (spec 26 Rev 4, restored 12-02):** `features/hotCorners.js` is pressure barriers
  only, no reactive actor, so the strip at (0,0) still gets the click. Corner ripple and overview
  toggle on pressure stay as they are; a click after arrival must still open the calendar / QS.
- **Unchanged:** clock pill padding 10 px, right buttons' 12 px hpadding, spec 96's 6 px icon
  gaps, panel height, lock/login bar content.

**QS status icon spacing check (same request):** Googlebook's QS chip spaces its icons
`status_bar_composable_icon_spacing` = **6sp** box to box; the desktop icons are tight-cropped
(`status_bar_composable_icon_height` 14sp, Wi-Fi 13sp, VPN 9sp; only hotspot, work profile and
Do Not Disturb use the 16sp box with embedded padding), so the visible gap is ~6 sp. Spec 96's
6 px ink-to-ink gap matches: no change. Chip content padding is 6 dp horizontal, chip internal
spacing 6 dp. Only difference: sp grows with font scale and the 6 px gap doesn't with Large Text.

**Probe:** the restored `topbarEdges` step goes into `tools/probe/coverage.json` (feature files
`lib/panelEdges.js`, `features/clockPosition.js`, plus a secondary-bar lane with MONITOR2) and runs
through `select.sh`. Asserts as in Rev 3, plus: with a left side bar, the clock pill's outer left
edge = bar width + 24 dp (±1 stage px), and the gap's click opens the calendar; secondary bar outer
edges 24 dp in; scales 1, 1.667, 2, and Large Text 1.25 (the inset stays 24, not text-scaled).

## Rev 7: an empty left box has no edge item (spec 108 follow-up 2026-12-04)

Since spec 108 the desk switcher defaults to the taskbar (`desk-switcher-placement` = `taskbar`; with the
taskbar disabled it resolves to `top-bar`, `lib/desksSettings.js`), so with the taskbar on and clock-left off
nothing is visible in the top bar's left box (Activities stays hidden). The left 24 dp gap
then has no edge item: a click or tap there opens nothing, like any empty top bar area. `lib/panelEdges.js`
already follows the Desk label as it leaves (`container` removed and hidden: `child-removed` +
`notify::visible`) and returns (`child-added`), so no product change. With the effective placement
`top-bar` the Rev 6 rule holds: the Desk label owns the left strip and the gap opens its menu.

- **Probe (`topbarEdges`):** the Desk label checks set the placement and `taskbar-enabled` explicitly and
  restore them: taskbar on + default placement + clock-left off → no `andromeda-panel-edge-hit-area` under the left gap and a click opens no
  top bar menu; `top-bar` → the Desk label owns the strip, click and tap open its menu; back to `taskbar` →
  the strip is released.

## Rev — Calendar updates stop at Shell shutdown (2026-12-07)

GNOME can dispatch CalendarServer name-owner and property changes while it saves screen time
after destroying the date menu. The stock month grid and events list were still subscribed.
Session cleanup disconnects those event-source signals before the Shell destroys the menu.
On ordinary disable, the restored stock calendar continues to receive event updates.
