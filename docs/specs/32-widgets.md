# 32 Desktop widgets and the widget picker

## Rev 31 (2026-12-12): a finished timer shows full-size digits

Running digits are small because +1m sits beside them. When the timer reached zero, the card kept painting "00:00"
at that small size, although +1m was gone: the face was painted before the new allocation and nothing painted it
again. A new allocation that moves or resizes the digits or the label now repaints the face. A finished timer's
digits are as large as a paused one's.

## Rev 30 (2026-11-13): timer and alarm sounds follow the sound theme (Ocean)

User: "Use Ocean theme for the timer/widgets/clock/alarms as well." The user's sound theme is KDE's Ocean
(`org.gnome.desktop.sound theme-name` = `ocean`). Timer and Alarm already ring `alarm-clock-elapsed` by name, which
resolves to Ocean's; fix the two flaws:
- A shared helper `lib/soundTheme.js`: `themeSound(name, fallback)` returns `name` if the **current** theme (or
  freedesktop, the universal fallback) has `sounds/<theme>/stereo/<name>.{oga,ogg,wav}` in the user or system
  data dirs, else `fallback`; cached per (theme, name), cleared on `changed::theme-name`. Focus (spec 54) uses it
  too. `lib/widgets/ringing.js` stops hard-coding the freedesktop folder.
- The ring repeats **after** each play instead of every 5 s: Ocean's alarm is 6.1 s, so 5 s overlapped. Repeat
  every 7 s (the 60 s limit stays), so Ocean's and freedesktop's 6.1 s alarms play back to back without overlap.
- No sounds are added to the Clock or Stopwatch widgets (they have none).

## Rev 29 (2026-11-13): left-aligned contact chooser rows

Contact chooser rows fill the width and align with the title's left edge; names are vertically
centered on their 40 px avatars. Selection uses a 16 px check icon in a fixed trailing slot,
reserved while unchecked so names never shift. Selected rows announce "name, selected" to
assistive technology. The four-contact limit and dialog behavior stay the same (user, 2026-11-13).

## Rev 28 (2026-11-13): border-only selection halo

The light selection ring's 1 px white contrast line is a separate border-only halo actor,
1 dp outside the dark 2 dp ring with concentric 33/32 dp corners. A box-shadow on the
transparent frame filled the whole widget white, found in a nested shell on 2026-11-13.
The halo has no border in dark mode; resize handles keep their existing paint and geometry.

User request 2026-11-10 (with spec 31). The desktop picker uses an opaque
panel at secondary tone **80 / 20** in light/dark. Behavior reference:
"Get started with your Googlebook" 0:56–1:06 (picker, Clock widgets, the clock face
chooser and the placed widget with its resize frame), about 0.94 px/dp.

Files: `lib/desktopWidgets.js` (registry, from spec 31), new `lib/widgets/clock.js`,
`lib/widgets/battery.js`, `lib/widgets/calendar.js`, `lib/widgets/weather.js`, new
`features/widgetPicker.js` (modal picker), `features/desktop.js` (`openWidgetPicker()` opens it;
"Change face" item), `stylesheet.css`, `features/dynamicColor.js`, probe.

Draw widget faces with Cairo/St and use Material 3 roles from dynamicColor.
Use licensed category glyphs per NOTICE and installed fonts.

## Widgets (registry entries)
Every widget is a rounded surface the size of its cells minus 8 dp inset on each side, colors
from the current scheme, redrawn on scheme change, and updates on its data source signal. Digital clocks/calendar share one
`GnomeDesktop.WallClock`; mapped, visible analog faces additionally tick on whole seconds (Rev 2).

| kind | app | title | spans (min–max) | content |
|---|---|---|---|---|
| `clock-analog` | Clock | Analog | 2×2 (1×1–4×4, square) | analog clock; three faces (below) |
| `clock-digital` | Clock | Digital | 2×2 (2×1–4×4) | rounded rect radius 50% of the short side, `surfaceContainerLowest` (dark: near black as the video); "Sun, Oct 4" 14 px, time 64 px light weight (scales with size), next alarm line omitted |
| `clock-stacked` | Clock | Stacked | 2×2 (2×2–3×4) | pill-shaped (radius 50% of width), "Sun, Oct 4" 14 px, hours over minutes, 72 px |
| `digital-clock` | Clock | Simple | 2×1 (2×1–4×2) | spec 31's widget, kept for existing layouts |
| `battery` | Battery | Battery | 2×2 (2×1–4×2) | one ring per UPower device that reports a percentage (laptop first, then peripherals, max 4): ring 6 dp `primary` arc over `surfaceVariant`, device icon in the middle, percentage under it 14 px; charging adds a bolt. Uses `lib/batteryModel.js` |
| `calendar` | Calendar | Today | 2×2 (2×2–4×4) | weekday 14 px `primary`, day number 48 px, then up to 3 of today's events (time 12 px + title 14 px) from the stock date menu's event source (`Main.panel.statusArea.dateMenu` `_eventSource`; no events → "No events today") |
| `weather` | Weather | Weather | 2×1 (2×1–4×2) | GNOME Shell's `misc/weather.js` `WeatherClient`: icon 40, temperature 32 px, location 14 px; unavailable previews remain in the picker with a disabled "Set a location" hint |

### Analog faces
Chosen when the widget is added (a face chooser, below) and later from the widget menu
("Change face"). Stored in the item's `config.face`.
- **Scallop**: a 12-lobe "cookie" outline (lobe depth 6% of the radius), filled
  `surfaceContainerLowest` (dark) / `surfaceContainerHigh` (light); short date "Sun 4" at the top
  inside (14 px, `onSurface`); hour hand thick (12% of radius, round caps, `outline` color),
  minute hand (10%, `primaryContainer`), a `tertiaryContainer` seconds dot.
- **Numerical** (saved as `numbers`): circle, big 12/3/6/9 numerals (28% of radius, heavy weight, `primaryContainer`),
  hands as Scallop plus a thin seconds hand from the center.
- **Day** (saved as `minimal`): circle, hour hand as an outlined capsule, minute hand a thin `tertiary` line, an
  hour marker pill at 3 o'clock, plus a thin seconds hand.
The chooser is a small modal card (radius 28, `surfaceContainer`, title "Select a clock face"
18 px) with the three faces at 160 dp and their names under them; click one to add.

## Picker (`features/widgetPicker.js`)
- A modal card centered on the primary monitor: **600 × 420 dp** (clamped to the work area
  minus 48 dp on each side), radius **28**, fill = panel color (secondary tone 80 light /
  20 dark, same role as the QS panel), soft shadow as menus, opaque. Title **"Widgets"** 24 px
  500 centered, 24 dp from the top; close button (`window-close-symbolic`, 40 dp circle) at the
  top end. Escape or a click outside closes. Dialog motion follows Rev 2 below (separate opacity and translation timings).
- Two panes: horizontal padding **14 dp**, pane spacing **16 dp**.
- **Left pane** (37% of the inner width minus the 16 dp pane gap): a search field (`customColorSurfaceEffect1` → our tile color,
  radius 26, min height 52, padding 8 16, search icon, placeholder "Search", filters widgets by
  title, app and description); 16 dp under it the app list: rows 80 dp, radius 24 for a standalone row
  (top/bottom rows of a block radius 24 on the outer corners, 4 inside, 2 dp between rows, as
  `WidgetAppsListDimensions`), app icon 48 dp through `IconPlate` for installed apps, or a category container, title 16 px `onSurface`,
  subtitle "N widgets" 14 px; selected row `secondaryContainer`. First row **Featured** (widget glyph in
  an `onPrimary` circle, `primary` glyph): Analog clock, Battery, Today, Weather, Note.
  Apps: Battery, Calendar, Clock, Notes, Weather. Weather stays listed while unavailable. The
  52 dp Create chip below search adds a note.
- **Right pane**: `customColorSurfaceEffect2` → a tile layer one step lighter than the panel,
  radius **28**, padding 16, a flow grid of previews: min item width 100 dp, horizontal cell
  padding 4, row spacing 12. Each preview is the live widget at its default span with a
  96 dp cell, scaled to fit at most 240 dp, then its title 14 px, "W × H" 14 px
  `onSurfaceVariant`, optional description 12 px. The bounded viewport reports its scaled preferred size and clips the live widget. A separate
  details box follows it (8 dp top gap, 4 dp horizontal padding), then a reserved Add row.
  Hover or focus on a preview shows the
  **Add** pill under it (radius 50, padding 11 8, `primary` fill, `onPrimary` text 14 px 500,
  `list-add-symbolic` 18 px + "Add"), as in the video. Clicking Add or the preview adds it.
- Adding: closes the picker, then (analog clock: after the face chooser) places and animates the widget at
  the first free spot of its span scanning rows from the top left (spec 31), selects it after animation (resize
  frame), and saves. No free spot: a toast-like notification "No room on the desktop".
- The picker must not block the shell: build previews lazily for the selected app only.

## Widget menu additions (spec 31's item menu)
Remove, Resize, and for `clock-analog` **Change face** (opens the chooser, replaces in place).

## Probe (`PROBE_STEPS=widgets`)
Open the picker from the desktop menu, check size 600 × 420 dp (or clamped), radius 28, the
two panes, select Clock (four previews), add Analog via the chooser (Scallop), add Battery, Today and Notes, verify the add animation and Notes edit/save/disable flush, resize the clock to 3×3 with a handle, move it, change its face, remove Battery, reload
the feature (disable/enable) and check the layout persisted; screenshots `widgets-picker.png`,
`widgets-desktop.png`, `widgets-faces.png`. Journal: no CRITICALs.

## Implementation notes (2026-11-10, manager)
- Clock widgets show the time without AM/PM in 12-hour mode ("9:30", as the Googlebook does);
  this also keeps the 2×1 Simple clock from truncating.
- UPower devices are enumerated with a connection call, not the shared proxy (a canceled proxy
  call ran `call_finish` on a disposed proxy).
- Historical validation before Rev 6: dragging a widget's resize handle was unverified with
  real input and the headless 3×3 check failed. Rev 6 replaces that check; its new probe still
  needs to be run in a shell.

## Rev 2 (2026-11-10): compact picker, live clocks and Notes
- Weather uses `notify::mapped` and schedules its shared client's update only when mapped;
  an idle checks that it is still mapped before updating. ClutterActor has no `map` signal in
  GNOME Shell 51; the old connection threw while constructing available weather previews and
  prevented Browse widgets from opening. Destroy removes the idle and client subscription.
- Registry entries carry `fallbackIcon` beside `icon`. Missing apps use symbolic fallback
  containers so they do not produce broken-image glyphs: Clock
  `alarm-symbolic`, Calendar `x-office-calendar-symbolic`, Weather `weather-few-clouds-symbolic`,
  Battery `battery-symbolic`.
- `tools/widgets-test.js` covers available weather construction, map/unmap notifications,
  deferred-update cleanup, and the registry-to-picker fallback icons. No shell or probe was
  run for this revision in this worktree.

### Picker dimensions and motion

The compact target is **600 × 420 dp**, with a **48 dp** work-area margin and clamp.
The large-sheet reference has a **1040 × 800 dp** maximum. The earlier **1020 × 690 dp**
implementation used the large layout. The single-pane search bottom margin is **16 dp**.
Apply Shell theme scaling once.

| Element | Value |
|---|---|
| Panes | **.37/.63** weights, **14 dp** side padding, **16 dp** pane/search gap, **28 dp** right radius. Left width is `(cardWidth − 28) × .37 − 16`; right gets the remainder. |
| App rows | **2 dp** row gap, **24 dp** outer and **4 dp** inner radius, **80 dp** header height, **16 dp** side padding and icon/text gap. Title **16 sp**, subtitle **14 sp**. |
| Icons | **48 dp** with **1 dp** bitmap shadow elevation. Use `IconPlate` for installed `org.gnome.clocks`, `org.gnome.Calendar` and `org.gnome.Weather`. Battery uses a white bolt on **#4a90e2** in a **24-unit** viewport. Notes uses a white glyph on **#0b57d0** in a **960-unit** viewport at **translate(144,144), scale(.7)**. Featured uses onPrimary behind a primary widget glyph. App fallbacks use secondaryContainer/onSecondaryContainer. |
| Search and Create | **52 dp** minimum height, **8 dp** vertical and **16 dp** horizontal padding, **20 sp** search text. Create adds a local note. |
| Grid | **100 dp** minimum preview, **4 dp** cell side padding, **12 dp** row gap and **16 dp** vertical inset. At compact width show **2** columns. Scale the live **96 dp/cell** widget into the available viewport, at most **240 dp** wide. |
| Details | **4 dp** horizontal padding, **8 dp** multiline top gap, **18 dp** focus radius and **3 dp** focus stroke reserved in the card request. Single-line details measure **72 dp**. Multiline details and the reserved Add row grow in vertical flow. Title/size **14 sp**, description **12 sp**. |
| Add | **11 dp** vertical / **8 dp** horizontal padding, **50 dp** pill radius, **8 dp** gap, **14 sp** label and **18 dp** icon. Hover/focus changes opacity within the reserved height. |
| Entry | Linear alpha **0→1** over **100 ms**. Y **+20→0 dp** over **300 ms**, emphasized deceleration **(.05,.7,.1,1)**. |
| Exit | Linear alpha **1→0** over **50 ms**. Y **0→−20 dp** over **150 ms**, standard acceleration **(.3,0,1,1)**. Keep the grab through exit. Destroy before placing the widget or opening the next chooser. Disable cancels the callback. |
| Widget drop | **500 − 200 = 300 ms**, position/scale/alpha with `1−(1−t)^3` / EASE_OUT_CUBIC. Capture preview bounds before close and animate to the first free cell. Start from an owned BEFORE_REDRAW later after nonzero stored allocation. Show the selection/resize frame on completion. With no picker bounds, scale **.8→1** about the center. |
| Other add motion | The staggered reference uses **450 ms** with **85 ms** between items and **1.3** overshoot. The picked-widget drop uses the cubic above. |
| Remove | Save the model immediately. Retain the visual for a **200 ms** linear fade. |

All new transitions have **0 ms** duration with `St.Settings.enable_animations = false`.
Cancellation, hiding, actor replacement, new drag and disable remove owned laters/transitions
and retained removal actors. Synchronous reduced-motion completion is supported.

### Seconds and Notes

- All three analog faces, desktop/picker/chooser alike, use a one-shot GLib timeout aligned
  to the next wall-clock second: `1000 - floor(real_time_us/1000) % 1000` ms. Repaint and
  rearm only while **mapped and visible**; unmap, hide and destroy remove the source.
  Scallop/Numerical have a moving seconds dot, Numerical also has a thin seconds hand,
  and Day has a thin seconds hand. Minute/hour positions include elapsed seconds. This is
  a ticking design, with no frame-rate sweep timer. Digital clocks stay minute-only.
- **Notes**, kind **`note`**, is Featured: default **2×2**, min **2×1**, max **4×4**. Surface is
  `surfaceContainer`, radius **28 dp**, with a `St.ScrollView` and multiline `St.Entry`.
  Placeholder **Take a note…**; ClutterText `single_line_mode=false`, `line_wrap=true`,
  `activatable=false`. It stays noneditable until input focus. Escape, outside click and
  focus-out end editing; desktop selection/drag/key shortcuts do not steal editor input.
- Store text in the item's **`config.text`**, preserving other config. Debounce **500 ms**,
  flush on edit-end/unmap/destroy, and let desktop disable flush the store after destroying
  widgets. Saving text updates the store directly without rebuilding the focused actor.
  Picker previews have no save callback and cannot edit. No new feature toggle/schema key.
- Weather's `available()` still requires a client and a location. The picker includes its
  row/Featured preview regardless, with a disabled **Set a location** hint and no Add action
  when unavailable. Shared-client changes rebuild the hint/live preview in place.

Validation covers registry/spans, compact/source dimensions, two-column preview requests at
1/1.667/2 scale, details/Add flow, real icon plates and category glyphs, seconds lifecycle,
Notes focus/debounce/flush, after-placement 300 ms drops and 200 ms removal, cancellation and
reduced motion. The widget probe additionally checks actual allocation separation, Notes
persistence/disable flush and the live add transition. It was extended but **not run**;
no GNOME Shell session was started in this worktree. Changes remain uncommitted.

Results: `gjs -m tools/widgets-test.js` **243** checks and `gjs -m tools/desktop-test.js`
**914** checks pass, along with the import checker, strict schema dry-run and diff whitespace
check. `tools/lint.sh` cannot reach npm (`EAI_AGAIN`); cached ESLint **9.17.0** passes
with the script's complete default file list. No probe or GNOME Shell session was run.

## Rev 3 (2026-11-11): picker no longer cropped
User: "the widgets menu looks cropped". Nested shell at 1280×800 showed three causes:
- The preview grid was an `St.Viewport` with a `FlowLayout`. St.Viewport scrolls to its child's
  **minimum** height, and FlowLayout's minimum is one row, so the grid was allocated 302 px of an
  846 px natural height: three of the five Featured previews could not be scrolled to. The grid is
  now a vertical box of row boxes (`andromeda-widget-grid`, 12 dp row gap; rows 8 dp column gap).
- Live previews kept the desktop's 8 dp `.andromeda-widget` cell margin, which shifted the scaled
  widget 8 dp right/down inside its clipped frame (Battery lost its right edge). Previews add
  `andromeda-widget-in-preview` (margin 0).
- 600 × 420 dp showed 2.5 app rows and two previews. The card is now **900 × 720 dp**, still
  clamped to the work area minus 48 dp each side (TitledFloatingSheet's maximum is 1040 × 800).
  The right pane uses three columns when a preview can be ≥ 140 dp, else two.
- Both scroll views fade their cut edge (`vfade`, `-st-vfade-offset: 32px`; the right pane color is on a
  wrapper `St.Bin`, because the fade also fades a ScrollView's own background) so a clamped card
  reads as scrollable.
- Descriptions wrap without ellipsis (the scrolled grid hands out minimum heights; an ellipsizing
  label's minimum is one line). Preview contents align to the top of their row.
- Unavailable Weather shows a rounded placeholder with the weather glyph in the 2 × 1 frame;
  the "Set a location" pill stays below.

## Rev 4 (2026-11-11): design pass against the video and launcher colors
Nested shell at 1280×800, scale 1.667, dark and light, compared with "Get started with your
Googlebook" 0:59 / 1:01 at full resolution.
- **App rows are transparent** unless selected. The 2 dp-gapped 24/4 dp block of filled
  rows is gone; every row has 24 dp corners so the selected one is a full rounded rectangle
  (`secondaryContainer`), hover/focus an 8% `onSurface` layer. Icon and names **start** at the
  row's 16 dp padding, as in the video; they were centered in the row.
- **Search and New note share one row** (8 dp gap; search expands), as the video's Search and
  Create. All six app rows now fit at 900 × 720 without scrolling. A left pane under 260 dp
  (clamped card) stacks them as before.
- **Previews in a grid row share a bottom edge**, so titles, sizes and descriptions line up
  (the video's Digital / Stacked row); a shorter preview (Weather 2 × 1 next to Note 2 × 2) gets a
  top margin, set through its inline style because St restyling resets `margin_top` set from JS.
- **Light mode right pane** is the panel tinted with neutral 98 at 30% (static fallback
  `#dcd4e6`) instead of the icon-container layer: that layer was the widgets' own surface tone
  (`surfaceContainer`), so Battery, Today, Note and the Scallop face disappeared into the pane.
  Dark mode is unchanged.
Screenshots: `picker-dark-after.png`, `picker-light-final.png`, `picker-dark-clock.png` in the
design pass scratch directory. `gjs -m tools/widgets-test.js` 255 checks (two new: row bottom
alignment, search row).

## Rev 5 (2026-11-11): drop outline follows the widget; resize animates
User report: dragging a newly added calendar showed its drop outline offset from the widget, so it
was hard to drop where intended; resizing a widget jumped with no animation.
- **Cause of the offset**: `_cellAt` picked the cell as if the pointer were at the center of the
  item's top-left cell. Stock DND keeps the drag actor at the source's position plus the grab
  offset, so a 2 × 2+ widget grabbed by its middle outlined one or more cells down and right of
  where it was drawn.
- **Drag cell from the drawn position** (Launcher3 `Workspace.onDragOver` uses the drag view's
  visual position, `dragObject.getVisualCenter`, not the touch point). On drag-begin, remember
  the offset from the press point (`_draggable._dragStartX/Y`, set before `drag-begin`) to the
  source's stage position, mirroring stock DND: the source's position if the press was inside it,
  otherwise centered on the press. During motion the dragged item's top-left is pointer + offset;
  the cell is the nearest whole-cell origin to it, clamped into the grid. The "pointer must be
  over the desktop area" check still uses the pointer. Applies to every desktop item, icons
  included (≤ half a cell difference for 1 × 1), so folder targeting uses the same cell. External
  file drops (Nautilus) keep pointer-based cells.
- **Resize commit animates**: on release, the widget eases from its old bounds (x, y, width,
  height) to the new cell bounds over **200 ms, bezier (0.2, 0, 0, 1)**, the desktop's existing
  drop snap; a left or top edge resize moves and grows together. Googlebook's Compose resize
  frame has no explicit duration to copy.
- **Resize outline glides**: while a handle is dragged, the outline eases between candidate
  bounds over **150 ms, EASE_OUT_CUBIC**; it appears in place (no ease) when it was hidden.
  The body-drag outline is unchanged.
- A render while the resize ease runs re-targets or stops it rather than letting the old
  transition overwrite new geometry; a new drag, resize, removal, disable or the actor's
  destruction removes it. `enable_animations = false` gives 0 ms.

## Rev 6 (2026-11-11): resize frame follows the pointer; content snaps with transforms

Supersedes Rev 5's resize items. Its body-drag/drop-outline positioning remains in effect.
User at 2560×1600 / fractional scale 1.667: "the animation when resizing widgets is really
janky and doesn't follow the cursor". Keep the frame attached to the pointer during resizing.

- During a handle drag, the selection frame and all four handles follow the dragged edge
  continuously, 1:1 with pointer motion. No cell rounding or easing on this frame. Clamp to
  min/max spans and the grid edges, including the other axis's limits for `keepAspect`.
  Aspect-locked frames retain their initial pixel aspect while moving; the landing candidate
  retains the registry's span ratio. This handles unequal horizontal/vertical cell pitches.
- The frame temporarily lives in the desktop layer, with its handles as children. Only its
  translation and size change during motion. Widget content stays at its current allocation.
  Geometry uses `_geometry()`'s pixel values directly, with fractional pitches intact; apply
  no extra scale factor and round only the candidate's cell spans.
- The existing outline still shows the valid snapped candidate, gliding between cells over
  **150 ms** with the existing motion helper. Overlap or invalid grid bounds hide it; they
  do not prevent the selection frame from following the pointer within its geometric limits.
- On release, allocate the widget at the final cell size once, with its origin at the final
  cell. Scale and translate it to draw at its old rect, then animate those transforms to
  identity. This is cheaper than easing width/height: calendar grids, clock faces and Notes
  text avoid a content layout on every animation frame. The independent selection frame snaps
  from its pointer rect to the final cell rect. Both start in the same owned BEFORE_REDRAW
  callback, over **motionTime(200)** using `easeActor`'s **STANDARD (0.2,0,0,1)** curve.
  Wait for stored final allocation without forcing layout. The original pending/settled
  guard remains: an early render seeing old spans preserves the pending commit; a render
  seeing the landed spans can consume it before the drop promise settles.
- Escape animates only the frame back to the widget's current rect. An unchanged/invalid
  release also snaps the frame back. Grab revocation, disable, hiding, removal, replacement
  or a new interaction immediately restore ownership and remove transitions and owned laters.
  Source destruction destroys the detached frame without touching disposed content. Reduced
  motion supports synchronous completion with 0 ms duration.

Validation: `tools/widgets-test.js` covers all registry widgets, four edges, min/max/grid
constraints, aspect locking and fractional geometry at 1/1.667/2. `tools/desktop-test.js`
covers independent frame motion, transform-only release, both animations' shared curve/time,
early/late render versus drop settlement, cancellation before and after the animation later,
Escape and reduced motion.

Claude should run **`PROBE_STEPS=widgets tools/probe/runprobe.sh /tmp/probe-widget-resize-rev6`**.
The `widgets` step now parks fixtures outside the reserved 3×3 target, presses the right
handle with its virtual pointer, and drives seven steps including sub-cell motion and both
clamps. `widgets: resize pointer tracking step …` requires the frame edge within **1 px** of
the clamped pointer. Allocation checks require unchanged content during the drag and **at
most two size changes** across drag plus release. Final checks require both widget and frame
on the cell rect, the clock saved as 3×3, and no retained resize state. The runner's journal
checks must report no **CRITICAL / JS ERROR**. This probe was written but not run here;
no probe, nested shell or user dconf test writes are allowed in this worktree session.

Static results: `gjs -m tools/widgets-test.js` **747** checks and
`gjs -m tools/desktop-test.js` **2466** checks pass, as do `tools/check-imports.py`, the strict
schema dry-run and `git diff --check`. `tools/lint.sh` cannot resolve npm (`EAI_AGAIN`;
offline retry `ENOTCACHED`); cached ESLint **9.17.0** passes with the script's full file list.
## Rev 7 (2026-11-11): Notes shared with Quick Settings

The first Notes widget in desktop-store order shares its text with Quick note (specs 01/02).
`NoteWidget` remains the only editor. Actual desktop/QS editors publish text immediately to
`DesktopStore` and use its single 500 ms save debounce; previews stay read-only. Remote text
updates keep the actor, input focus and cursor/selection. Extra Notes widgets remain independent.
Escape, focus-out, unmap and destroy flush the store. With no Notes widget, `desktop.json` keeps
`quickNote`; the next widget adopts it, and removing the last widget copies its current text back.

## Rev 8 (2026-11-11): Clock and Weather layouts

Supersedes the original widget artwork, colors, three-face list and provider sizes.
The resize, picker, Notes and host behavior in earlier revisions remains applicable.
Worktree `widgets-source`; changes are uncommitted. No probe or nested Shell was run.

### Clock faces and colors

Cairo draws the dial contours in **380/182-unit** viewports. Fit **Montserrat Heavy**
numerals to their ink bounds. Other faces use installed **Montserrat**, normally
regular or medium. The reference timer type used weight **300/450**, roundness
**100** and width **70**. Center fallback text with Pango ink extents so dates fit.

| Element | Value and resulting behavior |
|---|---|
| Face order and saved IDs | Four faces, in order SCALLOP, NUMERAL, DAY, CLOVER. Stored ids remain `scallop`, `numbers`, `minimal`, new `clover`. Alias `numeral`/`numerical` → `numbers`, `day` → `minimal`; unknown ids → Scallop. Chooser shows all four. |
| Scallop dial | 380-unit rounded 12-lobe outline, 1-unit outline stroke. Replaces the shallow sinusoidal cookie. |
| Scallop hands | Broad rounded hands: hour inset L/R 45%, top 25%, bottom 45%; minute L/R 45%, top 15%, bottom 45%. Their 38-unit cutouts contain 32-unit capsule widths. Seconds is a filled 36/38-unit disk in the top 5–15% of the full dial, at 40% of diameter from center. |
| Scallop date | Scallop date `EEE d`, size 10% of diameter, medium weight; circular path radius **14/19 of dial radius**, letter spacing −.02. Drawn as curved Pango glyphs carried around the dial by seconds. GNOME places it opposite the disk to keep the requested date visible while retaining both indicators. The reference dates and seconds indicators differ in orientation by **180°**. |
| Numeral dial | Circle, large 12/3/6/9. 12 ink bounds: x 55.1–126.5, y 16.4–69.7 in a 182-unit dial. Other numerals about 40×56 units, centered at (150.15,94.5), (91.2,144.5), (31.6,94.5). Heavy fallback is fitted to those bounds, not a percentage of radius. **No date in this layout.** |
| Numeral hands | Simple filled capsule hour; minute L/R 48.95%, top 4.4%, bottom 48.9%, 4×85 cutout. Second L/R 48.27%, top 3.85%, bottom 48.35%, 6×87 cutout with a **fixed center pivot disk** and .934-unit rod. No orbiting circle. |
| Day dial | Day number `d`, middle right: 182-unit dial window x136–172, y79–103, corner radius 8. Filled numeral-color window with contrasting day-text color. Hour is an outlined 18×69 capsule, stroke 3; simple minute/second as Numeral. The old pale accent pill is removed. |
| Day text fit | Date container 22%×15% of diameter, start margin 34.5%, padding 1.8%; text auto-fits. Our date ink stays inside the drawable's visible window, using 10%-of-diameter text. |
| Clover dial | 182-unit four broad corner lobes with concave side centers; filled simple hour, thin minute and second. **No date in this layout.** Backing circle ratios .933333 Scallop / 1 Numeral+Day / .881188 Clover are for hidden backing surfaces. |
| Dynamic light/dark colors | Face fill: **secondary95 / secondary20**. Numeral/window: **primary30 / primary80**. Day text: **primary95 / primary30**. Hour: **secondary30 / secondary60**. Minute: **primary50 / primary90**. Seconds: **tertiary50 / tertiary90**. Digital time: **primary40 / primary90**. Stacked hours: **secondary40 / secondary90**. Labels: **neutral10 / neutral95**. Values before/after slash are light/dark. |
| Scallop date ink | `onSurface` for the curved Scallop date. |

Expose the light/dark tones above as `-widget-*` colors in
`features/dynamicColor.js` and keep the same relationships in fallback CSS.
Seconds use the mapped-and-visible one-shot from Rev 2. Date visibility checks
apply to Scallop and Day.

### Clock sizes and controls

| Widget | Reference size and Andromeda behavior |
|---|---|
| Analog | Target **2×2**, default 110×110 dp, minResize 0×0, horizontal+vertical resize → `clock-analog` 2×2, min 1×1, retained host max 4×4, square. |
| Digital | Target **2×2**, default 150×100 dp, minResize 85×0 → `clock-digital` 2×2, min 1×1. Stadium fill, date above time. Preview 180×130, time 58 dp, labels 10 dp. Time uses primary40/90. |
| Digital stacked | Target **2×2**, default 180×140 dp, minResize 85×0 → `clock-stacked` 2×2, min 1×1. Background intrinsic 338×464; preview 130×180, 55 dp hours/minutes, 10 dp date. Hours secondary40/90, minutes primary40/90. |
| Digital cities | Target **5×2**, default 300×120 dp, minResize 85×0 → new `clock-cities` 5×2, min 1×1. Day/night city tiles, name/time/weekday; preview tiles 150×150, gap 7, labels 12 dp, time 47 dp; runtime tiles 82/166 dp. GNOME tiles adapt to available space. |
| City tile colors and data | City name, clock, weekday; day fill secondary95 (dark neutralVariant40), night primary80 (dark secondary20). Our night text adapts to the fill in light mode for contrast. Reads `org.gnome.clocks world-clocks` serialized GWeather locations without writing; missing schema/cities displays Local time. Updates on city-settings changes and shared WallClock. |
| Stopwatch | Target **2×2**; default150, min110, max250 dp → new `clock-stopwatch` 2×2, min2×2/max3×3, square content capped at250dp. Start/pause bottom left, Lap/Reset top right, lap count bottom. 48 dp play/pause at ≤160dp, otherwise60; chrono auto-size10–64dp. Displays `mm:ss`, then `hh:mm:ss`, hours may grow to three digits. |
| Clock catalog | Analog, Digital, Digital stacked, Digital cities and Stopwatch are standalone reference widgets. Timer takes its layout cues from the Clock app’s in-app card. |
| Timer | Timer card has label16sp, auto-sized countdown80sp, primary play/pause, secondary action/reset, track omitted in compact/small; compact play/pause is 3:2 and 48dp tall. GNOME adaptation `clock-timer`: default2×2/min2×2/max4×4 rounded card, large countdown, start/pause/reset/+1 minute, completion notification and themed `complete` sound using Shell's existing SoundPlayer path. No new sound asset. |
| Timer presets | Actual setup presets **5, 10, 30, 45 minutes**, replacing the initial **1/5/10** list. Compact GNOME card includes those four presets and remembers its last duration. Countdown rounds up; elapsed stopwatch rounds down. |

The host caps the Digital, Digital stacked and Digital cities widgets at **6×6**. Their 85dp minimum rounds to one nominal 96dp cell; actual
desktop pitches include spacing. GNOME Clocks supplies the city list and does not expose a shared next-alarm feed. Legacy `digital-clock` Simple remains 2×1, min2×1,
max4×2 for saved layouts. App picker now has seven Clock entries including Simple.

Stopwatch/Timer store serializable state in `config.state` on every action, preserving other
config. Epoch timestamps allow time to advance across hide/re-render/restart without
periodic persistence. Stopwatch has **no timer while hidden/unmapped**. Timer has an aligned
mapped repaint tick and **one deadline alarm** even when hidden, so another workspace can
receive completion. Destroy removes both sources and any owned notification source. Expiry
is persisted before notification, so rebuilding a finished timer cannot notify twice.
Previews cannot operate controls or schedule alarms. Desktop click/drag/key handling excludes
widget controls as it already excludes the Notes editor; controls remain keyboard accessible.

Runtime follow-up: `St.Button::clicked` takes an integer button number on Shell 51;
the probe's argument-free emissions stopped at Stopwatch. The source-provider checks now
use virtual pointer clicks, resolve each button again after saves, and verify that a normal
host render preserves both content identity and keyboard focus. Live config remains outside
the host's content key. Stopwatch lap/pause/reset and Timer presets/start/pause/+1m/reset/
completion are covered. Provider failures include message and stack and are reported after
Weather and the source galleries, so a failed control cannot hide those shots.

Chooser samples retain secondary95/20 face fills inside contrasting containers using the
picker preview backdrop. This keeps the Scallop and Clover silhouettes visible when the
chooser card has a similar tone. The probe also checks and captures the chooser in light
and dark modes; the display-free palette checks cover warm/cool seeds and three styles.
`tools/widgets-test.js` only writes its optional Cairo galleries when `WIDGETS_TEST_OUT`
names an output directory; it no longer writes them to `/tmp`.

### Forecast and Freeform Weather

The later weather audit below refines these layouts, including live/picker typography
and surface colors.

| Layout | Reference size and Andromeda behavior |
|---|---|
| Forecast bounds | Target **4×2**, with a **2**-column reference variant. Default minimum **290×180 dp**, resize minimum **160×50 dp**, maximum **700×300 dp**, update period **5,400,000 ms**. Andromeda uses **4×2**, min **2×1**, max **8×4**. |
| Freeform bounds | Target **2×2**, default **160×140 dp**, resize minimum **160×50 dp**, maximum **750×750 dp**. Andromeda uses **2×2**, min **2×1**, max **8×8**. Maxima round up to nominal **96 dp** cells and are limited by the grid. |
| Forecast medium and daily | Location **16 sp**, condition **20 sp** at top right. Current **52 sp** on left, high/low **18 sp**. Live view has **4** hourly temperature/icon/hour columns. Picker has **3** and uses **50 dp** current text. Daily rows use **18 sp** labels and **30 dp** icons. |
| Forecast mini and square | Current-only square **182 dp**. Mini **140×95 dp** with **30 dp** icon, **46 sp** current and **14 sp** high/low. The medium view adds location, condition and hourly forecasts. At **270 dp** tall, show up to **3** daily rows using available data. |
| Freeform square and picker | **182 dp** diagonal stadium, **78-unit** end caps at **(78,104)/(104,78)**. Live temperature **70 dp**, icon **60 dp**, with no location or condition label. Picker temperature **62 sp**. Draw the stadium and weather glyphs independently. |
| Freeform wide and mini | Wide pill has current, icon and high/low below. The **180×60 dp** mini uses **45 sp** current and a **32 dp** icon. All sizes can be resized. |
| Initial colors | The initial surface mapping used neutralVariant **98/6** (Android **31** and **34+** reference variants). Primary ink **40/90** and secondary neutralVariant **50/60** use separate palette roles. The weather audit below updates the surface. |

Weather retains Shell's shared WeatherClient and GNOME Weather location/units. It requests
an update from a mapped-only idle, disconnects its subscription and cancels that idle on
destroy. High/low uses provider values or dated forecast samples; unavailable/missing
forecasts use dashes or empty columns. Placed widgets show Weather unavailable for failed forecasts, and Set a location when unconfigured;
both picker views remain visible with disabled Set a location actions. Probe-only client
injection supplies deterministic data without altering the user's Weather settings.

### Validation and handoff

`tools/widgets-test.js` extends registry/spans/aliases, real actor clock lifecycles,
Stopwatch/Timer transitions and persistence with a fake clock, hidden scheduling and
single completion notification/sound. It renders Cairo/Pango at1.667 without a Shell and
checks numeral/date ink boxes and contrast≥4.5 for both schemes, three palette styles and
two seeds. Optional headless samples go only to the directory named by `WIDGETS_TEST_OUT`.

The `widgets` probe now adds every Clock/Weather provider through the desktop, tests
Stopwatch replacement and Timer notification, switches the monitor to1.667 with restoration,
and captures **widgets-faces-light.png**, **widgets-faces-dark.png**, **widgets-clocks.png**,
**widgets-weather.png** (and an enlarged **widgets-weather-daily.png**). Face checks use the
actual theme colors and painted date bounds. Monitor scale, scheme, actors and fixtures are
restored in finally blocks. Use a **2560×1600** headless output; unavailable1.667 is reported
as a failed requested-scale check and an explicit gallery skip. Claude runs/comparisons
remain required; none of these runtime results are claimed here.

Final static results: **1,223 widget checks**, **2,673 desktop checks**, import checker,
strict schema dry-run and diff whitespace check pass. `tools/lint.sh` was attempted online
(`EAI_AGAIN`) and offline (`ENOTCACHED`); its exact full file list passes with the existing
cached **ESLint 9.17.0**, with no warnings. No files in `.git` were written.

Claude handoff: `MONITOR=2560x1600 PROBE_MODE=shots PROBE_STEPS=widgets tools/probe/runprobe.sh /tmp/probe-widgets-source`.
Compare the four required gallery PNGs and inspect the log/journal for runtime errors,
critical messages, unavailable scale, actual allocation clipping and real input behavior.

### Follow-up 2: card containment and painted bounds

Inspected five widget galleries and the accompanying `shell.log` from a local probe run.
The four dated-face failures were probe errors: `get_surface_size()` was called outside
`repaint`, triggering `st_drawing_area_get_surface_size: assertion 'priv->in_repaint' failed`.
The labels are visibly present in both screenshots. The probe now uses the saved painted
dial radius, and Scallop records the union of its actual rotated glyph corners instead of
a whole-orbit placeholder. Day ink auto-fits inside the 36×24/182 date window with its
1.8%-of-diameter padding. No dial clipping or offscreen behavior needed changing.

Stopwatch and Timer now share each card's logical layout between Cairo and child allocation.
Stopwatch uses 48 dp toolbar targets, shared 24dp-radius toolbar, 48/60dp play
button, 12dp chrono padding scaled from 150dp, and 250dp content cap. Inset the corner capsules along the dial's chord for circular containment.
Above 180 dp, the padding remains 12 dp;
smaller cards keep a 4dp clearance. The chrono fits the remaining central band and the lap
count stays centered in the bottom band, falling back to the count when the label cannot fit.

Timer uses the card scenes' 6% spacers, 48dp action targets, 8dp gaps, 3:2 compact actions,
90% bottom guide, and the desktop portrait's 70% divider/24dp action gap/112dp maximum.
DeskClock's compact/small thresholds are 150/250dp; compact selection accounts for the
additional setup row and needs enough width for all actions. The presets occupy a bounded
row, with equal widths and 8dp gaps. Narrow cards use the small scene's countdown left,
reset below, play at bottom right and +1m above it. Text shrinks uniformly to its remaining
region; control sizes remain native rather than growing with the dial.

All four faces' hand dimensions were rechecked against the inset wrappers and cutout
viewports. Small rounded approximations were replaced with their exact ratios. The simple
seconds rod reaches 45.6373% of diameter from the pivot and leaves 4.3627% of diameter
inside Numeral/Day's circle; it does not overshoot that circle. Clover uses the same source
hands, whose tips can pass its concave waist while staying within the full dial diameter.

The supplied `widgets-weather-daily.png` already differs from the hourly gallery: it shows
Thu/Fri/Sat with icons and high/low values. This shows the larger variant, so the shot
is retained. New checks verify actual painted hourly/daily rows at medium/large sizes,
including the weekday and both daily temperatures, rather than only checking provider data.

Validation adds real Cairo/Pango card painting plus child allocation at every allowed span,
unequal desktop pitches and scales 1/1.667/2 in idle/running/paused states. Checks cover
rounded control containment, text/control collisions, rotated date glyph bounds, the Day
window, and all faces' hand extents at all 60 seconds. The Shell probe also checks actual
control allocations after every action. Optional Cairo galleries were inspected locally;
they are layout previews, not a fresh Shell probe. No new nested Shell was run in Codex.

Follow-up validation: **5,107 widget checks**, **2,673 desktop checks**, strict schema
dry-run, import checker and whitespace checks pass. `tools/lint.sh` passes with the cached
ESLint **9.17.0** package temporarily exposed as local `node_modules` (removed afterwards),
avoiding npm's unavailable registry metadata. Changes remain uncommitted.

## Rev 9 (2026-11-11): Battery rows, Calendar and local Notes (part A)

This revision supersedes the old Battery rings and single plain Notes design.
The Clock family from Rev 8 stays applicable.

### Widget sizes and behavior

Use the **96 dp** nominal cell and **8 dp** widget inset, with actual pitches
including gutters. The host cap is **8×8** for widgets with no smaller limit.
Resize in both axes through the existing add, move, resize, remove and
persistence paths.

| Widget | Dimensions and behavior |
|---|---|
| Battery `battery` | Target **4×2**, default180×48 dp, minResize110×48, no maximum → default4×2/min2×1/max8×8. Vertical stack of horizontal charge rows; 10 dp outer inset from the initial layout, **2 dp** row gaps, **22 dp** device and charging icons, **14 sp medium** name, **16 sp medium** percentage, 10 dp icon start/8 dp name gap/14 dp end inset. Equal-height rounded rows use percentage-width fills. The 2×1 adaptation displays the host row; taller cards expose more devices, retaining a 32 dp minimum row. Host first, then actual UPower peripheral reports (including BlueZ-backed UPower devices), with no invented earbud/case telemetry. Main fill primaryContainer, accessory fill tertiaryContainer, remainder surfaceVariant, onSurface ink, outer surfaceContainer. Both fill and remainder meet 4.5:1. |
| Calendar schedule `calendar-schedule` | Target **2×2**, default/minResize110×110, no maximum → default/min2×2/max8×8. **56 dp** header; **16 sp bold** heading/date dividers; event title/time **14 sp**. Scrollable dated chips start with Today, then days containing events during the next 14 civil days. Chip text inset10 dp; primaryContainer/onPrimaryContainer gives event chips a legible local calendar color. Vertical expansion exposes more rows without rebuilding from allocation. Empty Today remains visible. EDS date-menu events only; no task claims. |
| Calendar month `calendar-month` | Target **4×4**, default/minResize250×250, no maximum → default4×4/min3×3/max8×8. **56 dp** header, title **16 sp bold**, **22 dp** title start and **12 dp** grid inset. Six locale-ordered weeks (42 real date buttons), real month arithmetic, highlighted today, dots for dates with events, previous/next controls. The **48 dp** navigation targets narrow to **40×48 dp** so the 3-cell minimum retains its month label. Month view uses primary/onPrimary for today and onSurface/surfaceContainer elsewhere. Use the requested dots on dates with events. |
| Forecast `weather` | Retains default**4×2**/min2×1/max8×4, with reference default **290×180 dp**, resize minimum **160×50 dp** and maximum **700×300 dp**. **the medium preview has three hourly columns; the live medium has four**. Retain the live four, current52 sp, location16 sp, condition20 sp, icons30 dp, hourly16/12 sp. High/low uses **18 sp**. Mini and large daily views remain size-specific. Long city/condition/temperature/hour strings fit bounded text areas. |
| Freeform Weather `weather-freeform` | Retains default**2×2**/min2×1/max8×8, default160×140/minResize160×50/max750×750 dp. Uses the **182-unit** diagonal stadium,70 dp temperature and60 dp icon proportions, no city/condition label; wide pill includes high/low. Weather uses Shell's existing WeatherClient and GWeather, including genuine unavailable states. At this revision, primary text uses **40/90** and the fill uses neutralVariant **98/6**. Small secondary text uses neutralVariant **40/60** in place of **50/60** to meet **4.5:1**. |
| Single note `note` | Target**4×3**, default210×210/minResize110×110, no maximum → default4×3/min2×2/max8×8. Title**20 sp medium**, body14 sp, checklist items**16 sp**. Scrollable body/checklist, open-note action48 dp,20 dp end/bottom inset; the footer reserves64 dp, based on a **65 dp** reference bottom allowance. Choose a note through its title, edit title/body through Open note, and toggle checklist items in place. Text-note inline editing and Quick Settings use the same `NoteWidget`. |
| Note collection `note-collection` | Target**4×3**, default210×210/minResize110×110, no maximum → default4×3/min2×2/max8×8. Weighted scrolled notes column and a separate right toolbar; title**18 sp medium**, body**14 sp**, up to three excerpt lines. Cards use surfaceVariant/onSurface; the outer card uses surfaceContainer. Lists local records newest-first; opens the selected note. Toolbar has a48 dp preferred column,24 dp glyphs and compact hit targets that fit the2×2 adaptation. |
| Quick capture `note-capture` | Target**4×1**, minResize140×48, resize both/no maximum → default4×1/min2×1/max8×8. **12 dp** outer padding, **8 dp** gaps, five equal-weight actions, primary pill and four secondary containers,24 dp icons. Local actions: New note, New checklist, Paste into a new note, Find a note, Quick note. These intentionally replace Keep's unsupported dictation/drawing/camera actions. Primary/onPrimary and surfaceVariant/onSurface map its primary/secondary toolbar roles. |

Calendar chips and dates open GNOME Calendar at their real date. Calendar's
[`--date` implementation](https://github.com/GNOME/gnome-calendar/blob/main/src/gui/gcal-application.c)
uses Evolution's locale date parser, so the argument uses `%x %H:%M`, with
shell-quoted argv; a Shell event id is not assumed to be Calendar's source/UID/RID.
Month, schedule and legacy Today share requested ranges with the stock date menu;
the last release restores the original method, and retained wrappers fall through.

### Storage, picker and lifecycle

Local notes are records `{id,title,text,checklist,updated}` in the existing
`~/.local/share/andromeda/desktop.json` file's `notes` array, using its serialized
500 ms writer and synchronous disable flush. This deliberately extends the existing
store instead of introducing an independently raced notes file. `config.noteId`
pins a record; **`config.text` remains a compatible mirror**. Each legacy note's text
migrates once, preserving other config and independent extra notes. The first pinned
note remains Quick Settings' Quick note; without a widget its record/`quickNoteId`
survives, and a new first widget adopts it. Plain Quick note edits preserve matching
checklist ids/completion. Conversion, deletion, reload and pin changes repair links.
Legacy2×1 Notes grows to the new2×2 minimum through the normal arrangement path;
old Battery items retain their saved size/position and gain `presentation: rows`.
No new feature toggle or schema key; no Keep sync.

The picker has three Calendar entries (including legacy Today), three Notes entries,
and Battery under its existing app. Notes previews observe the local store but cannot
edit, create records, open dialogs or read the clipboard. Preview data uses the same
actors; Clock/Weather behavior stays from Rev 8. Andromeda icons use `Gio.FileIcon`
from `icons/andromeda-*-symbolic.svg`; no icon-theme replacement helper is used.

Battery subscribes to UPower only while mapped and visible; Calendar views similarly
release the shared clock/source/range while hidden. Notes has no polling. Weather
cancels a queued update when unmapped. Custom allocations only allocate owned children;
they do not resize/restyle actors or force layout. Owned dialogs, store subscriptions,
GLib sources and source-method overrides are released on teardown. Editors stay
noneditable until IM focus; hidden editors do not update cursor/selection.

### Validation and screenshot handoff

`tools/widgets-test.js` covers registry defaults/min/max, old Battery/Notes migration,
real JSON round trips, Quick note linkage, checklist conversion/toggling/deletion,
month/leap-year/DST/end-exclusive event arithmetic, shared EDS ranges, mapped-only
subscriptions, and real Cairo/Pango Battery/Month ink plus native child bounds at
every allowed span and scales1/1.667/2. Generated theme roles are checked at4.5:1
across light/dark, warm/cool seeds and three palette styles.

The `widgets` probe now adds every new provider through the desktop host and runs
`tools/probe/widgetsMore.js`: deterministic UPower, EDS and local note fixtures,
real pointer clicks for dates/events/checklist/capture, text contrast and card-bound
checks, teardown checks, and fractional-scale galleries. Expected images:
`widgets-{battery,calendar,notes}-{light,dark}.png`, plus the unsuffixed dark aliases
`widgets-battery.png`, `widgets-calendar.png`, `widgets-notes.png`. Use the same
2560×1600 monitor configuration as Rev 8 for the1.667 gallery. The probe restores
note records and Quick note links along with the layout/settings fixtures.

No probe or nested Shell was run in this worktree. Claude must run the `widgets`
step and review the screenshots; runtime layout and launch behavior remain to be
verified there. Changes stay uncommitted.

Final display-free validation: `gjs -m tools/widgets-test.js` **6,061 checks**;
`gjs -m tools/desktop-test.js` **2,673 checks**; `tools/lint.sh`,
`python3 tools/check-imports.py`, strict schema dry-run and `git diff --check` pass.
Lint used cached ESLint **9.17.0** through a temporary local `node_modules` symlink,
removed after the run. No Shell probe or screenshot result is claimed.

## Rev 10 (2026-11-11): local Googlebook widgets, part B

Continues Rev 9 in the same `widgets-more` worktree; all part A work stays.
Use original artwork and GNOME glyphs without the `symbolicIcon` helper.

### Catalog and dimensions

All nine entries have a live picker preview, ordinary desktop add/remove/resize,
saved config and scheme colors. Featured adds Up next; Browse adds Files, Contacts,
Photos, Up next and At a Glance. Contacts entries appear only after EDS supplies a
usable address-book view, and disappear when none is available. A saved contact
widget remains an honest setup/empty state if its address book later disappears.

| Entry | Default; min; max cells | Layout and actions |
|---|---|---|
| `up-next` | **3×4; 3×4; 4×5** | Reference size range **220×340 to 340×466 dp**. Show scrolled sections with up to **3** EDS events, **2** recent notes and **2** recent files. |
| `recent-files` | **2×2; 2×2; 8×8** | Reference **2×2**, minimum **142×100 dp**, with **52×32 dp** search/upload pills and **3** preview slots. Use a **56 dp** header, **16 sp** title, scrolled file rows and a **40 dp** search control at **2×2**. Upload becomes Open Files at the end of the scrolled content. Rows show actual local recents, never Drive recommendation claims. |
| `file-actions` | **4×1; 4×1; 8×8** | Reference **4×1** with **142×48 dp** resize minimum and a responsive search/upload/scan/create toolbar. Four local actions replace the unsupported cloud/scanner actions: New folder in Home, Open Files, Open Downloads, Search files. Primary/onPrimary first action and surfaceVariant/onSurface secondary actions,12dp inset/8dp gaps. A **4**-cell minimum keeps the actions usable. |
| `file-collections` | **3×3; 3×3; 8×8** | Matches two columns,88dp thumbnail requests,56dp header,16sp title,56dp drilled file rows and14/12sp row text. Use rounded thumbnails. Pictures, Downloads, Documents by MIME type and Recent images from Downloads are deterministic local groups; a chosen folder is added first. Files sort by modification time, folders first. The reference bounds are **120×120 to 330×760 dp**. The local two-column layout uses a **3**-cell minimum and **8×8** cap. No semantic clustering. |
| `contacts-favorites` | **4×1; 4×1; 8×8** | The reference portrait tiles are **76 dp**. Use **48 dp** avatars, **12 sp** names and an end chooser in the **80 dp** visible **4×1** card. Uses Folks' exposed `X-FOLKS-FAVOURITE` flag until the user picks up to four contacts. The explicit selection, including an empty selection, overrides favorites. |
| `contact` | **2×2; 2×2; 8×8** | Reference default **136×120 dp**, resize minimum **20×20 dp**, unbounded maximum. Keeps photo fill,16sp name,112dp bottom scrim and48dp communication controls; avatar fallback when no photo exists. Email replaces Android messaging; Call appears only with a telephone number and installed `tel:` handler. Use an **88%** black scrim for caption contrast. |
| `photos` | **2×2; 2×2; 8×8** | Resizable **2×2** local folder slideshow. Default folder is Pictures. |
| `photos-on-this-day` | **2×2; 2×2; 8×8** | Reference **2×2**, minimum **60×100 dp**. Use a full-bleed crop, **80 dp** caption area and **88%** black scrim. Selects the same local month/day in earlier years using file modification dates (creation date only if modification is absent), explicitly captioned “File date.” No EXIF, memory ranking, face/pet AI or cloud account. |
| `at-a-glance` | **4×1; 4×1; 8×2** | Reference **4×1**, minimum **240×50 dp**, with date and optional weather. A compact horizontal date/weather/next-event composition shares the existing WallClock, WeatherClient and EDS source. Minimum4 cells keeps the three local sections usable. No flight/package/commute cards. |

Unbounded Android maxima use the existing8×8 GNOME catalog cap, except the compact
Glance strip; finite Up next dimensions round up at nominal96dp cells. The real
desktop grid further clamps every resize. No feature toggle or schema key is added.

### Data, actions and lifecycle

`localFiles.js` loads `~/.local/share/recently-used.xbel` with Gio and
`GLib.BookmarkFile`, omits private/non-native/deleted/non-regular entries, sorts by
visit time and validates metadata in batches of eight. No Gtk.RecentManager or Gtk
import enters Shell. A200ms debounce responds to file monitor events; there is no
periodic file polling. Folder enumeration is asynchronous, skips hidden files and
symlinks, caps examined entries at1,500 and returns at most120 rows. Photo scans
descend up to three album levels, retain at most500 images and bound file sizes to40MiB.
Album monitors are capped at48 and all Gio operations use cancellables/generation
checks. Shared sources are acquired on map/visibility and released on unmap/hide;
last release cancels pending IO, debounce sources and monitors and drops the cache.

GNOME Shell51's [TextureCache API](https://gnome.pages.gitlab.gnome.org/gnome-shell/st/class.TextureCache.html)
loads image files but does not generate file thumbnails. Gio supplies valid
freedesktop `thumbnail::path` values; `St.TextureCache.load_file_async` loads those
asynchronously, falling back to an icon or a bounded local-image decode. Photos
use an aspect-preserving crop with bounded rounded clipping. A30-second mapped-only
timeout advances the slideshow; a successful next decode starts a1,600ms cross-fade
on an owned wrapper (TextureCache itself sets its image actor's opacity). Hiding
settles transitions and cancels rotation, folder watches and the optional day clock.
Reduced motion uses an immediate image switch. Missing or unreadable folders and
no matching historical photos have distinct empty states.

Folder selection is a Shell-native path dialog with a Pictures shortcut for
photos; it accepts existing native folders and saves `config.folder`. New folder
validates a single basename, creates asynchronously in Home and opens it in Files.
Search files calls the existing drawer's `openWithQuery('')`; URI launches are Gio
async operations. No Google upload, scan or generated-document action is promised.

`contactsData.js` dynamically imports optional EDS libraries when referenced,
constructs an asynchronous source registry and subscribes to book views with
added/modified/removed signals. Registry changes rebuild the owned views. Stable
`book:uid` ids go in `config.contactIds`; no address book is edited. Embedded/local
avatars are accepted, with no remote avatar fetch. `mailto:`/`tel:` actions require
both data and an installed handler; unavailable actions are absent. Last release
cancels startup, stops views, disconnects signals and discards contacts. Live picker
previews can show source data but cannot open dialogs, change selections or launch apps.

Up next and Glance coordinate seven-day ranges with Today, Schedule, Month and the
stock date menu. They release EDS subscriptions, range overrides and clock watches
while hidden. The last range consumer restores stock's original method; retained
wrappers fall through. Up next uses the existing local NotesModel/store and owned
NoteEditor, with setup actions for an absent calendar or empty notes and a recent-file
empty state. No EDS task-list backend is verified, so task rows are omitted. Glance
adds a mapped-only WeatherClient update idle, canceled when hidden. Weather location,
forecast failure, no events and missing calendars stay explicit. All owned modal
dialogs are destroyed with their widget. Actor allocation only allocates owned
children; it does not resize/restyle actors or force an allocation getter.

### Skipped catalog entries

Skip Play Store/Cubes (disabled/service-dependent), Finance (no selected market
feed), Gemini toolbar (no supported assistant integration), YourWidget (stub, no
generation backend), Paint Chips (developer Easter egg), Android Home screen tips,
Chrome bookmarks/Dino (no explicit browser data source), and Screen time until real
GNOME daily usage data is verified. Also omit hidden duplicate contacts/search
providers, Google memory/face/pet selection, semantic file clustering and Google's
personalized At a Glance cards. Local equivalents above do not assert those services.

### Validation and Claude probe handoff

`tools/widgets-test.js` adds real GLib XBEL and EDS vCard parsing, local Gio scans,
deleted/hidden/symlink filtering, type/recency grouping, leap-day/photo-date selection,
handler-gated actions, EDS view availability/removal/cancellation, preview inactivity,
folder drill-down, decode-before-fade behavior, mapped-only sources and full teardown.
Owned child bounds are checked at every supported span at scales1/1.667/2. Existing
part A tests and palette-role checks remain. Desktop host tests cover the shared
placement, resize and persistence paths.

`tools/probe/widgetsLocal.js` follows the part A gallery in `PROBE_STEPS=widgets`.
It adds/removes each provider through the desktop host, then uses deterministic
file, EDS, contact, note, weather and original landscape-image fixtures. Real pointer
checks cover file opening/search, collection/nested-folder drill-down, email and
event launch callbacks; galleries check visible text contrast≥4.5 and allocation
overflow, including cropped image and scroll view boundaries. It checks photo
decode/rotation/hide behavior and source teardown. All layout/scheme/monitor fixtures
are restored. Required outputs are **widgets-files.png**, **widgets-contacts.png**,
**widgets-photos.png**, **widgets-glance.png**, **widgets-upnext.png**, plus each
`-light.png` and `-dark.png` variant. Unsuffixed files are the dark variants.

Claude must run and inspect these shots and the journal:

```sh
MONITOR=2560x1600 PROBE_MODE=shots PROBE_STEPS=widgets tools/probe/runprobe.sh /tmp/probe-widgets-local
```

No probe, nested Shell or commit was performed here. Runtime
visuals, actual EDS service integration and installed-app launches remain for Claude's
probe/user-session verification; display-free tests do not claim those results.

Final display-free results: **7,503 widget checks** and **2,673 desktop checks**
pass. `tools/lint.sh` passes with cached **ESLint9.17.0** (temporary local dependency
symlink removed afterwards); its initial online attempt failed with npm `EAI_AGAIN`.
`python3 tools/check-imports.py`, strict schema dry-run and `git diff --check` pass.
All part A and B changes remain uncommitted.

## Rev 11 (2026-11-12): note newlines, Keep colors and rich text

The desktop single note, collection/capture dialogs and Quick Settings editor share
`NoteWidget`. Return, KP Enter and Shift+Return insert LF. Mutter's ClutterText has a
Return activation binding; its ordinary character path rejects control characters,
including LF. `activatable=false` alone therefore does not make a multiline editor.
Keep the activation signal enabled and insert the newline there, after native IM
filtering; handle Shift+Return as an editor key as well. The desktop item already
propagates keys when an input inside the widget owns focus. Dialog Done is no longer
a default Return action. Editing/cursor writes require input focus; unfocused text
actors stay noneditable.

### Note palette and formatting controls

Show the palette in the order below, from left to right across **2** rows of **6**.

| Label / persisted id | Light | Dark |
|---|---|---|
| Default / `default` | Andromeda dynamic card | Andromeda dynamic card |
| Coral / `coral` | `#faafa8` | `#77172e` |
| Peach / `peach` | `#f39f76` | `#692b17` |
| Sand / `sand` | `#fff8b8` | `#7c4a03` |
| Mint / `mint` | `#e2f6d3` | `#264d3b` |
| Sage / `sage` | `#b4ddd3` | `#0c625d` |
| Fog / `fog` | `#d4e4ed` | `#256377` |
| Storm / `storm` | `#aeccdc` | `#284255` |
| Dusk / `dusk` | `#d3bfdb` | `#472e5b` |
| Blossom / `blossom` | `#f6e2dd` | `#6c394f` |
| Clay / `clay` | `#e9e3d4` | `#4b443a` |
| Chalk / `chalk` | `#efeff1` | `#232427` |

Custom colors use `#202124` ink in light mode and `#ffffff` in dark mode. All 22
fill/ink pairs exceed 4.5:1 in the unit test. Default leaves the dynamic surface and
ink in place. The single card, collection excerpts, note dialog, QS editor and QS
tile subtitle use the same record's color. Selected palette dots carry a check
and an accessible selected label.

Show H1, H2, Normal, Bold, Italic, Underline, Clear formatting and Hide formatting
in that order. The editing-only A button reads Show formatting while the row is
closed. Use original SVG glyphs loaded with Gio.FileIcon.
H1/H2 render in bold at **1.5/1.25** times the base body font.

An editing-only A button opens a horizontally scrollable style row; a palette
button opens two rows of six dots. The two panels are mutually exclusive. The
single note's open-note footer hides during inline editing to keep the controls
inside the 2×2 minimum. Ctrl+B/I/U toggle inline styles; Ctrl+Shift+8 toggles bullets
on the selected lines. Bullet markers are ordinary `• ` text. Enter continues a
bullet, Enter on an empty bullet removes its marker, and Backspace immediately
after its marker removes it. Native clipboard insertion and IM composition remain
in the text buffer. Existing checklists still use stable item ids and checked flags;
Enter can create an empty unchecked item.

### Persistence, synchronization and regression coverage

Records now add `color` (default `default`) and `spans` (default `[]`) to the Rev 9
shape. A span is `{start,end,style}` with Unicode-character offsets and exclusive
end; styles are `bold`, `italic`, `underline`, `h1`, `h2`. Old text is preserved,
unknown colors fall back to Default, and invalid/empty spans are discarded.
`config.text` remains the plain-text mirror. No markup goes into the buffer.
`notesRender.js` converts offsets to UTF-8 bytes for Pango.AttrList, reapplied after
St entry restyling. Native buffer insert/delete positions shift spans, including
ambiguous repeated-text edits and paste; text-only legacy writes use a bounded
prefix/suffix diff. A live edit carries its operation to other views so their
cursor and selection can follow the edit without losing focus.

NotesModel updates are idempotent. Store notification dispatch snapshots listeners
and suppresses recursive dispatch: iterating a live Set can otherwise run forever
when a rendering callback removes and re-adds a subscription. `tools/notes-test.js`
reproduces that specific infinite-dispatch hazard and checks nested/no-op writes,
Unicode edits, span splitting, headings, list editing, old-note migration, color
round trips, UTF-8 Pango indices and every palette pair's contrast. The actor tests
exercise activation, KP/Shift Enter, Ctrl+B and composition guards with IM-safe
focus and teardown. Store tests retain current Rev 9 records and Quick note mirrors.

`tools/probe/widgetsMore.js` now uses a retained virtual keyboard to type
`a + Return + b`, KP Enter and Shift+Return in the actual desktop note and open QS
Quick note, checking stored `a\nb`. It requests
`widgets-notes-rich-desktop-{light,dark}.png` and
`widgets-notes-rich-qs-{light,dark}.png`, with a colored formatted note and the QS
style row open. Claude must run the probe and inspect allocation, contrast and the
journal. The original widgets3 stall is **not yet attributed conclusively**: the
bounded-notification regression proves a real loop hazard, but the supplied GC
log contains no stack showing that it caused this shell stall. Claude's subsequent
`widgets4` log reached note mapping and IM focus, then stalled before the first
keyboard assertion at 00:40:06. The notification changes have **not cleared the
blocker**. Capture a native backtrace from a stuck shell to identify that path.
Do not treat display-free tests as runtime clearance for merging.


## Rev 12 (2026-11-12): note pin, lock, menu colors and inline title

Single notes gain **Pin on top / Unpin**, **Lock / Unlock**, **Color** and
**Rename** in their existing Googlebook desktop context menu. Pin/lock flags live
in `item.config.pinned` / `item.config.locked` and round trip in `desktop.json`.
Pin reuses the existing Andromeda pin icon; lock/unlock use filled 16-unit SVGs
loaded with `Gio.FileIcon`.

Pinned item actors move into a fixed-layout layer immediately above
`global.window_group` in `Main.layoutManager.uiGroup`, below Shell overlays. Its
origin and size match the desktop grid. Only pinned items are tracked as chrome,
so application windows receive input outside their bounds. Grid occupancy, drag,
group drag, resize and outlines retain their desktop coordinates. Unpin restores
the desktop parent. The layer and its items hide during overview, unlock-dialog
and GDM; disable and actor rebuilds remove chrome tracking and destroy the layer
or replaced actors. No note text is copied into overview clones.

Lock ends editing and blocks text focus, IM editing, formatting shortcuts,
checklist toggles, note switching and rename. A small header lock glyph shows the
state. The shared Quick note editor becomes read-only immediately and unlocks
with its desktop note. Move, resize and remove remain available.

This revision supersedes Rev 11's editing toolbar and color dots: there is no
editing toolbar. Color expands in place into two rows of six Keep swatches in
`NOTE_COLORS` order, with the palette labels as accessible names. Each fill is a
plain 24px St circle with a 12px radius, using the current light/dark palette;
Default follows the dynamic card surface. A 2px menu-ink ring with a 2px gap marks
the current color. Hover and keyboard focus use menu surface colors. Selection
updates `note.color`, synchronizes shared views and closes the menu. Formatting
remains available through the existing keyboard shortcuts on unlocked notes.

Rename overlays the header title with an entry. It stays noneditable until it
receives input focus. Enter or focus-out commits `store.updateNote(id, {title})`,
Escape cancels, and an empty title displays **Note**. Locking cancels an active
rename and hides the menu action.

Validation is unit tests and static checks only, per the user's no-probe request.
`tools/desktop-test.js` covers menu labels/icons, config serialization, palette,
reparent/unpin/disable, input tracking and session/overview visibility.
`tools/widgets-test.js` covers desktop/QS lock, editNote/checklist guards, toolbar
removal, inline title focus/commit/cancel and config round trips. Runtime layout
and fractional-scale appearance have not been verified in a live Shell.

## Rev 13 (2026-11-12): long-press widget dragging

Holding any widget still for **400 ms**, within `St.Settings.drag_threshold`,
lifts it into the existing desktop DnD path with a **1.05×** scale cue over
100 ms through `lib/motion.js`. Mouse and touch work over editors and buttons,
including pinned and locked notes. Movement then retains group drag, snapping,
drop targets, Stash and the drag outline. Releasing without moving leaves the
widget selected with its resize frame.

Content receives ordinary clicks and quick text-selection/scroll drags unchanged.
The native `Clutter.LongPressGesture` owns the timer and movement cancellation;
content presses defer `St.DndStartGesture` in manual mode until recognition.
Recognition ends note editing and text selection; native gesture cancellation
and DnD's modal grab release content button, selection and scroll grabs. Surface
drags remain immediate, resize handles keep their own gestures, and secondary
clicks keep their menus. Release/cancel restores automatic DnD; actor destruction
(including disable) removes the native gesture and its timer.

Validation: desktop gesture handoff tests cover mouse/touch, note focus, quick
movement, hold selection, lift motion, interactive widget kinds, pinned/locked
notes, resize exclusion and cleanup. Widgets/notes tests and static checks only;
no probes or live Shell validation, per the user's request.

## Rev 14 (2026-11-12): stable picker panes

User report: the left side shifted when selecting another category. The right
ScrollView requests its previews' width even with horizontal scrolling set to
NEVER, while the left pane inherited horizontal expansion from its children.
BoxLayout therefore shared a category-dependent amount of spare width between
the panes. Both outer panes now have fixed widths and explicitly disable
horizontal expansion; the right uses the remainder after the existing left
width, padding and gap. Previews use that same right width for the unchanged
column/size calculation. Styles and automatic vertical scrolling stay as before.
Validation: widget unit tests and lint only; no probes or live Shell validation,
per the user's request.

## Rev (2026-11-12): weather audit

User request: “double check the weather widget — they don't look accurate to the source
material.” This revision updates the Weather colors and gives the live and picker
layouts distinct typography. Reference dimensions are dp unless marked sp. Andromeda
dimensions are logical px, scaled once with the Shell theme scale.

| Shared element | Reference | Before | Revised behavior |
|---|---|---|---|
| Forecast dimensions | Preferred4×2; default minimum290×180; minResize160×50; max700×300; live **364×210** | Forecast4×2, min2×1, max8×4; drawn at host cell size (normally368×176 after inset) | **Kept:** host grid spans and 8 dp desktop inset; actual pixel size follows desktop pitch, not Android dp bounds. Live reference size is **364×210**. |
| Freeform dimensions | Preferred2×2; min160×140; minResize160×50; max750×750 | Freeform2×2, min2×1, max8×8, both axes resizable | **Kept:** existing saved sizes and nominal96 dp host rounding/grid limits; no new provider or toggle. |
| Background | **secondary95/20** | `weatherFill` neutralVariant98/6; CSS `#fdf8ff` / `#151218` | **Fixed:** dynamic secondary95/20; fallback `#f6edff` / `#332d41`. This replaces neutralVariant **98/6**. |
| Primary ink | **primary40/90** | Dynamic primary40/90; fallback `#6750a4` / `#eaddff` | **Kept:** used for location, condition, current, current high, daily day name. |
| Secondary ink | **neutralVariant50/60** | Dynamic neutralVariant40/60; fallback `#625d67` / `#938f99` | **Fixed:** light50, dark60; fallback `#79747e` / `#938f99`. Low and all hourly labels use this role. Tests check the specified tones. The secondary role can fall below **4.5:1**. |
| Fonts and weight | `google-sans` regular400; `google-sans-medium`500 for current and condition; provider footer uses Google Sans Text italic | Shared Cairo/Pango helper uses Montserrat400/500; no Google fonts bundled | **Kept:** existing Montserrat replacement and weights; provider footer remains regular. Different glyph widths, ascenders and Google Sans italic remain visible differences. Fit uses measured ink and1.2×size line boxes; use those line boxes in Pango. |
| Outer corners | **24** with a **28** fallback before Android **31** | Cairo radius28; old unused CSS weather rules suggested32 px current text | **Fixed:** rectangular live/preview surfaces radius24; removed unused `.andromeda-widget-{weather,temperature,location}` declarations. No browser CSS layout is involved. |
| Temperature and range | Preview examples `71°`, `77°`, `68°`; high precedes low; no H:/L:, slash or unit letter | Rounded integers with `°`; separate primary high and outline low; missing values `–` | **Kept:** numeric readings honor GWeather `TemperatureUnit.DEFAULT` (GNOME Weather units); append one degree sign, including zero/negative values. No fabricated range when provider and dated forecast values are absent. |
| Conditions | Separate condition label, e.g. “Sunny” | `get_conditions()`, then `get_sky()`; source-specific translations may differ (`Clear` versus `Sunny`) | **Kept:** GNOME's real localized condition, without substituting Google strings or joining it to high/low. Missing condition stays `–`. |
| Date/hour data | Provider populates local weather times/day names; preview hours `8AM`, `9AM`, `10AM` | Forecast timestamps converted in desktop local time; daily icon taken from first (often overnight) sample | **Fixed:** selected GWeather location's time zone, falling back to system local; daily icon from available sample nearest local noon. Min/max still aggregate the actual dated samples. Missing hours/days are not interpolated. |
| Clock format and freshness | Preview has compact12-hour strings; live layout has dynamic labels | Shared `timeFormat()` could remain at its24-hour default when no Clock widget subscribed; hourly selection only changed with weather | **Fixed:** subscribe/release shared WallClock/settings; resample on its change, compact `%-I%p` for12h or `%H` for24h. **Kept:** GNOME hour-format preference and localized abbreviated weekdays (`%a`). |
| Data and lifecycle | Reference location refresh every **5,400,000 ms** | Shell's shared WeatherClient, mapped-only update idle, client subscription, GNOME setup hint | **Kept:** GNOME location/refresh service, no Google account/API or location-permission imitation. Clock/client subscriptions and idle are released on destroy. Failed readings remain unavailable; picker location hint/Add gating stays in place. |

| Rectangular view | Reference | Before | Revised behavior |
|---|---|---|---|
| Mini frame | **140×95**, padding/margin0; no city, condition, hourly or daily data | Short **or any width<260** selected mini, including square cards | **Fixed:** mini only when short; narrow but sufficiently tall cards use the missing square composition. Host selection thresholds remain adaptations: below150 tall is mini (170 if a wide card needs a20 dp attribution footer); square below290 wide; large at270 tall, or290 with footer. These thresholds are for the desktop host. |
| Mini icon and alignment | **30×30**, start margin12, vertically centered |30×30 at x16, vertically centered | **Fixed:** x12 at reference size; layout uniformly shrinks if shorter than95 or narrower than140. |
| Mini current |46 dp medium; column starts **10 after icon** (x52); top margin**7**, text box height**50**; end margin10 |46 capped by46% of height; centered at56% width /40% height | **Fixed:** start-aligned x52, reference line center y32, size46; remaining width leaves10 at end. |
| Mini range |14 dp regular; **6 vertical gap** after current box; high/low spacer**6**; range container20 high, labels16 high |14 capped by16% height; independent x44%/72%, y79% | **Fixed:** reference y71, contiguous high then low with6 gap; same shrink as mini current. |
| Square frame and fields | **182×182**, inherited padding**16**; icon, location, current, high, low; **no condition or forecasts** | No square mode; used mini | **Fixed:** use the square with the fields and 16 dp padding shown here. |
| Square header |Icon30 at top/start; city16 dp regular at end; city starts after icon + container padding**8**, single-line/end ellipsis |Mini omitted city; other modes centered header | **Fixed:** icon(16,16), city ends at w−16; available city width w−86. Long city uses Pango ellipsis, replacing arbitrary28-character slicing. |
| Square current/range |Current52 dp medium at start, directly above bottom-aligned high18; low18 after high with marginStart**8** |Mini46/14, proportional anchors | **Fixed:**52/18, x16, range at bottom inset16, low follows measured high +8. |
| Medium frame |Default**364×210**, inherited padding16; current icon30 top/start |Host368×176, icon30 at(16,16) | **Kept:** icon/padding; host resizes content to its cells. Use the alignment below within those bounds. |
| Medium top/end labels |City**16 dp** regular, condition**20 dp** medium directly below; both gravity/end, single line/ellipsis; city marginStart8 after icon |16/20, both centered around65% width at y24/52; sliced city, scaled condition | **Fixed:** right edge w−16; city first, condition directly below using their line boxes; both ellipsize. |
| Medium current |**52 dp**, medium, start-aligned directly above high |52, centered at20% width /53% height | **Fixed:** x16, anchored above range. Long signed numbers scale to fit rather than acquire an ellipsis. |
| Medium high/low |**18 dp** regular; high primary, low outline; low marginStart**8** |18, independent x13%/30%, range at h−24 | **Fixed:** contiguous measured high +8+ low, aligned with forecast bottom (or panel above/below relationships at large size). |
| Hourly layout |**Four** wrap-content columns; each **temperature → icon → hour**, centered; invisible divider **10 wide** between columns; group end-aligned |Four columns in54% width from x42%; same field order | **Fixed:** measure wrap-content widths,10 gap, end-align at w−16, bounded to available width; **kept** four real samples and field order. Empty slots do not invent data. |
| Hourly text/icon sizes |Live **18 sp /30 dp /14 sp**, regular outline ink |**16 /30 /12**, accidentally preview typography | **Fixed:** live18/30/14. Unit tests distinguish live and picker values. |
| Large layout |Medium top section; daily container below current/hourly, **marginTop8**, **paddingTop/Bottom8**, **paddingStart/End12**; below it optional provider footer |Daily rows positioned from h−111 with no containing surface; current/hourly fixed y106/116/146/158 | **Fixed:** panel determines top-section bottom,8 gap above,8/12 inner padding; up to three actual future days. **Kept:** three-day host cap; the host shows up to **3** rows. |
| Daily panel |Radius**20**; **secondary90/40** |No panel/background role | **Fixed:** distinct dynamic `weatherForecast`, secondary90/40; fallback light`#e8def8`, dark`#625b71`. |
| Daily row |Day**18 dp** regular/start+vertical-center, icon**30**, high then low**18** regular/outline/center; remaining width weights **9:2:2** after icon; invisible vertical divider **5 high** |Day x18%, icon x48%, high69%, low87%;30 pitch and no5 gap | **Fixed:** day starts at panel x+12, weights9:2:2,30-high rows on35 pitch. Use outline ink for high and low. |
| Provider field |Bottom-centered **10 dp**, outline, paddingTop**8**; provider format `Source: %1$s` |Omitted | **Fixed when available:** plain text of actual GWeather attribution, with markup removed and entities decoded by Pango;20 dp reserved below forecasts. No Google provider name is fabricated. Unsupported HTML entities/missing attribution leave footer absent; non-Google wording and regular replacement font are **kept** adaptations. |

| Freeform, picker and icons | Reference | Before | Revised behavior |
|---|---|---|---|
| Stadium surface |**182×182**, padding/margin0; diagonal stadium with78-unit end caps, centers(78,104)/(104,78); temperature and icon only |Reconstructed diagonal stadium; no extra field in square aspect | **Kept:** analytic rounded capsule rotated−45°, no copied vector path; center/fit in the allocated short side. The reference uses an **8 dp** inset launch surface. |
| Stadium current |**70 dp** medium; top margin**18**; label extends from icon's start (x37) to parent end, centered in that region |Size min(70,38.5% short side); center x=w/2+7% side, y=h/2−18% side | **Fixed:** reference center x109.5, line center y60, size70; scale complete composition from182. No high/low, city or condition text. |
| Stadium icon |**60×60**, start/bottom margins **37** →(37,85) |Allocation near60 at(37,85), but **St.Icon icon_size30** limited the actual texture; .33 rather than60/182 | **Fixed:** actual60 texture and exact reference rectangle; owned wrapper scales the texture with the composition. No icon-size/style writes during allocation. |
| Freeform mini |**180×60**, horizontal stadium, padding/margin0; temperature**45 dp**, start**74**, vertically centered; icon**32**, start**15**, vertically centered; no range |Short wide freeform used large pill/current with high/low | **Fixed:** dedicated short view below95 high, **45/32**, x74/15; scale down if needed. |
| Freeform pill |Horizontal stadium (drawable1400×700/radius700); current70 and degree text, high/low18 below; high/low spacer6 plus low marginStart8 = **14**; icon60, **37** start/bottom |Horizontal stadium above1.7 aspect; current up to70, icon52% height; high/low separately at58%/77% width | **Fixed:**60 reference icon,70/18, measured14 range gap. **Kept adaptation:** aspect>1.7 selects pill; scale down below140 tall, position temperature group near63% width, icon37 from start/bottom at reference scale. The temperature position is defined by the desktop layout. Range centers below the numeric portion of current, excluding the degree sign. |
| Forecast picker |Fill available width, height**180**; padding16, icon30; city**14**, condition**18**, current**50**, high/low**16**; **three** hourly columns**16/30/12**, gap10; same alignments as medium |Reused default4×2 (384×192) live widget and four columns; city16/condition20/current52/range18 | **Fixed:** registry `previewSize:[364,180]` (364 is the live reference width), renderer's preview flag uses14/18/50/16 and three16/30/12 columns. Picker honors optional pixel dimensions independently of Add spans. |
| Freeform picker |**150×150**, padding/margin0, background transparent outside stadium; current**62 sp**, top15, centered from icon start25 to stadium end; icon**60**, start/bottom**25** →(25,65) |Default2×2 (192×192) live70-current approximation; scaled icon fraction | **Fixed:** registry150×150, separate62-current preview, **25/65/60** rectangle and the temperature region above. Same original stadium drawing. |
| Picker data examples |Examples: San Francisco / Sunny, **71°/77°/68°**, **8AM–10AM**, **72°–74°** hourly; Freeform **71°** and a clear icon |Live GNOME Weather data, disabled location hint when unconfigured | **Kept:** user-requested real-data boundary. Preview typography/composition matches without presenting Google's sample city/readings as local data. No fake forecasts or Google account setup. |
| Icon drawing style |Preview artwork on a **48×48** canvas: colored filled, rounded/scalloped sun, soft gradients, layered cloud; no dark outline or drop shadow; drawn in30/32/60 layout boxes |Yr outline icons plus Meteocons strokes; mixed100/101/102/512 canvases, gray cloud outlines, pointed sun, gradients and blur filters | **Fixed:** redraw all13 `icons/weather/` files as original48-unit filled colored SVGs with rounded8-lobed sun, layered cool clouds, blue rain/snow, periwinkle moon, amber thunder/alert. Remove outlines/blur; specified icon boxes and actual texture scaling. NOTICE records original drawings. |
| Icon condition coverage |Google has distinct mostly-clear/partly-cloudy/mostly-cloudy drawings and light/dark-qualified assets |GWeather icon-name mapping plus themed-symbolic fallback | **Kept:** use the real GWeather condition/day-night name and existing fallback. Our geometry, gradient colors, moon, rain marks and cloud proportions are original, not pixel copies; no finer condition or theme asset is invented when GWeather lacks it. Shared weather badges also receive these revised files. |

Implementation is limited to the weather renderer, its original icon set/NOTICE, weather
palette and obsolete CSS, optional preview dimensions in the registry/picker, and widget
tests. The palette and preview host changes are necessary to make the updated color roles
and distinct previews visible; unrelated widgets retain their existing size path.

Validation includes real Cairo/Pango ink, all nine live/preview variants at1/1.667/2 scale,
icon allocation/texture scaling, specified text sizes and gaps, real SVG parsing/rendering at
30/32/60, selected-city time zones, nearest-noon daily icons, attribution, missing values
and clock/client/idle teardown. `WIDGETS_TEST_OUT` optionally writes
`widgets-weather-audit.png` to the caller's directory for display-free inspection. No probe,
GNOME Shell session, dconf write, install or commit was performed for this revision.

Final checks: `gjs -m tools/widgets-test.js` **7,969**, `gjs -m tools/desktop-test.js`
**2,941**, and the existing calendar, desks-windows, lock-login, performance, qs-edit,
quick-settings, screen-capture and setup GJS suites pass; `node tools/media-test.js` passes
(it is an existing CommonJS test). Import checking, strict schema dry-run and diff whitespace
checks pass. `tools/lint.sh` was run but npm DNS failed (`EAI_AGAIN`); cached **ESLint9.17.0**
passes the script's complete default file list and the final changed JS files. The widget
suite reports its existing sandbox restriction on native raster decoding and uses its raw
pixel fixture fallback; weather SVGs are rendered directly with Rsvg. The optional weather
gallery was rendered and inspected; live Shell appearance remains unverified by request.

## Rev 15 (2026-11-12): weather previews never empty; long-press drag from the picker

User: "The weather widget previews are empty, this should be fixed. Also, allow long pressing to
drag the widget out of the card and onto the desktop."

### Weather previews show sample data

Picker previews (`context.preview`) of both weather kinds (`weather`, `weather-freeform`) and At
a Glance's weather line render **live data when the client has it, otherwise fixed sample data**,
never the "Weather unavailable" / "Set a location" placeholder and never an empty card. Launcher
widget pickers do the same: a preview is a static sample layout.
- Sample, in the user's units (follow the same unit setting the live path uses): location
  **"Your city"**, **21°**, **"Partly cloudy"**, high **24°**, low **15°**; hourly: now 21° partly
  cloudy, +1 h 22° clear, +2 h 22° clear, +3 h 20° cloudy (labels from the real clock, formatted
  as the live hourly labels are); daily: today, tomorrow and the day after (real weekday names),
  24°/15° partly cloudy, 23°/14° rain, 25°/16° clear. Icons from the same `weatherGicon` mapping
  the live widget uses (pass sample entries the mapping accepts, or map the sample conditions to
  the same icon names).
- No attribution line in previews. Accessible name says "Sample weather" so screen readers don't
  announce made-up conditions as real.
- The picker's "Add" button keeps its current availability rule (no location → "Set a location",
  not addable); only the preview content changes. A widget on the desktop keeps showing
  "unavailable"/"Set a location" exactly as now: sample data is for previews only.
- The definition's `available()` must no longer swap the preview for the gray placeholder
  (`andromeda-widget-unavailable`) for weather kinds; other kinds keep their current rule.

### Long-press a preview to drag it onto the desktop (Launcher3 WidgetsFullSheet +
PendingItemDragHelper)

- **Start**: holding a picker preview card (the frame, title or Add button area) still for
  **400 ms** within `St.Settings.drag_threshold`, mouse or touch, as Rev 13 does on the desktop
  (`Clutter.LongPressGesture`; ordinary click still adds to the first free cell as today; a quick
  drag still scrolls the preview list). Kinds that can't be added now (`available()` false) don't
  lift.
- **Lift**: the card scales 1 → **1.05** over 100 ms (lib/motion.js, as Rev 13). Then the picker
  closes with its existing close animation, and a **drag actor** takes over: a fresh preview
  instance of that widget (`preview: true`, same config as click-add), at the widget's real
  desktop size (its default spans × the desktop cell size at the current scale), starting at
  the card frame's stage bounds (scaled to fit them) and easing to scale 1 over **250 ms**
  EMPHASIZED_DECELERATE while it follows the pointer. The grab offset is the press point's
  relative position in the frame, scaled with the actor, so the widget stays under the finger.
  The drag actor sits above the desktop, below the top bar menus; it takes no input.
- **Over the desktop**: the target cell comes from the drag actor's drawn top-left (Rev 6:
  visual position, not the pointer), snapped to the grid; show the existing widget drop outline
  for the widget's spans at that cell, gliding between cells as Rev 6 does. If the spans don't
  fit there, the outline shows the nearest free placement the existing widget-move code would
  pick (reuse it; don't write a second placement search). Over the taskbar, the top bar, another
  monitor without a desktop grid, or with no room anywhere: no outline.
- **Drop**: releasing with an outline adds the widget at the outlined cell (extend `addWidget`
  with an optional explicit cell, validated against the grid and occupancy) and animates the drag
  actor into it with the existing Workspace.animateWidgetDrop path (300 ms, DECELERATE_1_5),
  then shows the selection/resize frame as click-add does. `clock-analog` then opens the face
  chooser for the placed widget, as click-add does.
- **Cancel**: Escape, a secondary button, release with no outline, or the desktop feature being
  disabled mid-drag: nothing is added; the drag actor fades out over 150 ms and is destroyed.
  No reopening of the picker.
- Lifecycle: the drag owns a modal grab only while dragging (Main.pushModal, released on every
  end path), no stage event filters left behind, no laters/timers after cancel/disable, and the
  preview instance is destroyed with the drag actor. Disable mid-drag cleans up synchronously.
- Keyboard users keep the Add button and Enter; no keyboard drag.

### Checks
`tools/widgets-test.js`: sample data shape, units, weekday labels, accessible name, desktop
widgets unaffected. A drag unit test (no Shell) for: long-press timing vs click vs scroll drag,
grab-offset scaling, cell from drawn top-left, explicit-cell `addWidget` validation, cancel paths
and cleanup. Probe step (for the overnight run, not run now): picker → long-press Forecast →
drag to a free cell → widget lands there; repeat with Escape → nothing added; repeat dropping on
the taskbar → nothing added.

## Rev 16 (2026-11-12): no focus ring on pointer-selected widgets

User report: a permanent border remained around a widget after clicking or resizing it.
Pointer clicks took key focus, showing the keyboard focus ring.
Widgets now show the ring only for keyboard focus; the selection frame and handles are the pointer indicator.

## Rev 17 (2026-11-12): a single click opens the widget's app (user request)

User: "Single clicking on the weather widget, calendar, clock, etc should open their respective apps."

- Each widget definition in `lib/desktopWidgets.js` lists `opens` (desktop ids, first installed
  wins): clocks (all faces, stopwatch, timer) → `org.gnome.clocks`, weather (both) →
  `org.gnome.Weather`, Today / schedule / month → `org.gnome.Calendar`, battery →
  `gnome-power-panel` (Settings › Power), the three Files widgets → `org.gnome.Nautilus`, contacts
  → `org.gnome.Contacts`. Notes, Up next, Photos and At a Glance have no `opens`: they hold their
  own items and keep selecting on click.
- A primary click on such a widget (no Ctrl/Shift) activates the app instead of selecting it; a
  press on the widget's own `St.Button` controls (calendar days, stopwatch buttons, contact
  actions) keeps that control's action. Enter does the same as the click. The widget menu gains
  **Open <app>** above Remove and Resize; **Resize** (and long press) still select it for resizing.
- If none of the listed apps is installed, the click selects the widget as before.
- Nested check: clock, weather and calendar clicks call `app.activate()`; a nested shell's
  D-Bus-activated Flatpaks open on the parent display, so check the windows in a real session.

## Rev 18 (2026-11-13): custom timer by typing the time (user choice)

User: "allow them to have a custom timer" (chose "tap the time to type" over steppers or a dialog).
Today the Timer only has 5/10/30/45 m presets and +1m while running.

- **Digits are a control while the timer is set up** (not running, full duration showing, presets
  visible): an `St.Button` over the digits rect, accessible name "Set timer, <h:mm:ss>". It is an
  own control, so the Rev 17 click-to-open-Clocks doesn't fire there. While running, paused or
  at "Time’s up" the digits are not a control and a click opens Clocks as before.
- **Click → edit.** The digits become an entry styled like the digits (same size, weight, ink,
  centred), showing `00h 00m 00s` with typed digits filling from the right (Google Clock keypad
  entry): typing 1, 3, 0 gives `00h 01m 30s`; Backspace removes the last digit; at most 6
  digits; non-digits are ignored. The entry is `editable = false` until it has key focus
  (AGENTS.md IM rule). The presets row stays; Start stays.
- **Commit:** Enter, Start, clicking outside the widget, or focus leaving it. Fields normalise
  (90 s → 1m 30s, 75 m → 1h 15m), capped at 99h 59m 59s. Zero or empty keeps the previous
  duration. Commit calls `state.setDuration()` and persists `config.state` as presets do;
  Start on commit also starts it. **Escape** cancels and restores the previous duration.
- Presets and +1m are unchanged. The duration typed last is what Reset returns to.
- **The timer rings (user, 2026-11-13: "I saw the timer go to 0 but no sounds. That test is a
  fail").** At zero it rings like the Alarm (Rev 19): `alarm-clock-elapsed` (fallback
  `complete`) every 5 s until **Stop** (notification action or the widget's Stop button, which
  replaces Start while ringing), the notification is dismissed, Start is pressed, or 1 minute
  passes. The notification keeps its CRITICAL urgency and gains the Stop action. The
  accessible name reads "Timer, Time’s up" while finished, not "paused".
- Tests: display-free digit entry (fill from right, Backspace, 6-digit cap, normalisation,
  cap, zero keeps previous, Escape), commit persists, digits are an own control only while
  set up. Nested (`tools/widget-use.js`-style check): click digits, type 3, Enter → 3 s timer,
  Start, it reaches zero by itself: "Time’s up", one "Timer finished" notification, the
  `complete` sound. **A timer that doesn't go off is a test failure.**

## Rev 19 (2026-11-13): Alarm widget (user request)

User: "if the timer/alarm can't go off, the test is a fail" and chose "Add an Alarm widget".
Alarms are our own (GNOME Clocks' alarms aren't readable from the Shell); this widget rings
from the Shell even when Clocks isn't running.

- **Entry:** `clock-alarm`, app Clock, title "Alarm", description "Set an alarm that rings on
  this computer", spans 2×2 (min 2×2, max 4×4), `opens: ['org.gnome.clocks.desktop']`, after
  Timer in the Clock group. Live picker preview shows 7:00 AM, off.
- **Look:** the timer card's surface, radius and ink roles. Big time (the timer's digit size
  and weight; 12/24 h from `org.gnome.desktop.interface clock-format`, AM/PM as a smaller
  suffix), under it the label "Alarm" and the repeat ("Once", "Every day", or "Weekdays"),
  and the next ring as "Tomorrow" / "Today" / "In 3 h 20 min" when on. Bottom row: an on/off
  switch (stock `PopupMenu.Switch` look in our colours, accessible "Alarm on"/"Alarm off") and
  a repeat button cycling Once → Every day → Weekdays. Off dims the time to `onSurfaceVariant`.
- **Set the time:** click the time (own control, like Rev 18) → entry filling from the right
  as `hh:mm` (4 digits; 24 h input when clock-format is 24h, else 12 h plus an AM/PM toggle
  button beside it). Enter/outside click commits and turns the alarm **on**; Escape cancels.
  Invalid times (25:00, 12:61) keep the previous time.
- **Ringing:** one GLib timeout to the next ring computed from wall-clock local time
  (`GLib.DateTime.new_now_local()`), never a per-second tick. Recompute on the shared
  `WallClock` `notify::clock` (minute changes, so suspend/resume, timezone and DST changes
  correct it), on config change and on enable. Rings even when the widget is unmapped or on
  another desk, as the timer does (the source lives with the widget; destroy removes it).
  At ring time: a CRITICAL notification from a "Clock" source, title "Alarm", body the time
  and label, actions **Snooze** (10 min) and **Stop**; the `alarm-clock-elapsed` theme sound
  (fallback `complete`) every 5 s until Stop, Snooze, the notification is dismissed, or 1
  minute passes. The widget shows "Ringing" with a Stop button meanwhile. Once → turns off
  after ringing; Every day / Weekdays → schedules the next one. Snooze rings again 10 min
  later. A ring missed while the session was off or suspended for more than 1 minute isn't
  replayed (shows "Missed 7:00 AM" until the next ring or a click).
- **Persistence:** `config.alarm = {hour, minute, enabled, repeat, snoozeUntil}` in the
  desktop store; survives shell restart and logout. No new GSettings key.
- **Lock screen:** the CRITICAL notification shows over the lock screen as stock banners do;
  sound plays. No unlock needed to Stop (notification action).
- Tests: display-free next-ring computation (later today, tomorrow, weekdays over a weekend,
  DST spring-forward 02:30 → next valid time, timezone change), entry parsing (12/24 h, AM/PM,
  invalid), once turns off, daily reschedules, snooze, missed ring, sound repeat stops on
  Stop/Snooze/dismiss/1 min, teardown removes every source. Nested: set the alarm to the
  next minute through the UI and let it ring by itself (notification, sound, "Ringing", Stop
  works); also pull the deadline in to 2 s for a quick ring. **An alarm that doesn't go off is
  a test failure.**

## Rev 20 (2026-11-13): fixes from the nested widget test

User: "Make sure all of the widgets are interactable. If they are not, that is a failed test."
Found by driving every widget with a virtual pointer in a nested shell (`tools/nested.sh
--user-apps --sample-data`); each item below failed there.

1. **Choose a note / Find a note do nothing.** `NoteChooser` (`lib/widgets/noteViews.js:74`)
   throws `button.child.clutter_text is undefined`: a labelled `St.Button`'s child has no
   `clutter_text` in GNOME 51. Give each row an explicit `St.Label` child (ellipsized, start
   aligned). The chooser must open from the Single note header, Note collection and Quick
   capture, list every note and pick one.
2. **A click on a scrolled widget's empty space does nothing.** In Calendar schedule, Recent
   files, File collections, Favorite contacts and Individual contact most of the card is an
   `St.ScrollView`; a primary click there never reaches the desktop item's `ClickGesture`, so
   Rev 17's "click opens the app" fails. Clicks on any non-control area of every widget
   (scroll views and their empty space included) must open the widget's app; scrolling
   (wheel, touchpad, scrollbar drag) must keep working. Check every widget that has a
   `St.ScrollView`, not only these five.
3. **New note / New checklist leave no cursor.** Quick capture's New note and New checklist
   (and Note collection's) put a note on the desktop, but key focus stays `null`, so typing
   goes nowhere until the user clicks into it. The new note's text entry (New note) or its
   new-item entry (New checklist) gets key focus, editable, ready to type, as
   `editNote` intends. Verify New checklist really creates a checklist note: Return on a
   typed item adds it to `checklist` and keeps the new-item entry focused; ticking an item
   persists.
4. **NaN translation on a note's long-press lift.** The probe logs two GLib-GObject CRITICALs
   (`value "nan" ... 'translation-x'/'translation-y'`) when a note is long-pressed and lifted
   (`widgets: long press lifts the note`); find the NaN source (drag start/snap/DND) and guard it.
5. **Note body allocation outside its card** in `tools/probe/widgetsMore.js` gallery at 1.667:
   `NoteWidget` 176×176 inside a 206×66 card. Decide whether the note body overflows a short
   card (fix the widget) or the check reads a stale allocation (fix the check).

Tests: display-free cases for 1-3 in `tools/widgets-test.js` / `tools/desktop-test.js`
(chooser builds rows with labels; a press on a scroll view's empty space inside a widget
opens its app while scroll events still scroll; New note/New checklist focus). The nested
test re-runs all widgets three times; any widget that can't be interacted with fails.

## Rev 21 (2026-11-13): widgets that look broken (nested visual review)

User: "When you're doing the widget test, look if it looks broken ... If it does, the test
failed and you need to fix it" and "Those contact widgets look really broken." Seen in nested
screenshots at scale 1, dark, with `--sample-data` contacts (no photos) and files.

1. **Individual contact (2×2), no photo:** the 76 dp avatar fallback stretches into a tall pale
   capsule running the card's height, the 112 dp bottom scrim cuts the person glyph in half,
   and the Choose contacts (+) button crowds the top-right corner. Without a photo: a centred
   avatar circle (≥ 64 dp, ≤ 40% of the short side) in the upper area, fully above the scrim;
   name and action buttons in the caption area; the + button inside the card padding (12 dp),
   never overlapping the avatar. With a photo: unchanged full-bleed fill.
2. **Favorite contacts (4×1):** avatars touch the card's top edge, names sit on the bottom
   edge, tiles are unevenly spaced, the + button floats top-right out of line. Avatar + name
   vertically centred as one group inside the card padding, tiles evenly distributed across
   the width left of the + button, + vertically centred on the row. 1 to 4 contacts all look
   balanced; names ellipsize.
3. **Contact actions dialog:** the name label hangs off the bottom-left of its avatar card.
   Avatar centred, name centred under it inside the card with the card's padding; buttons
   in one row below.
4. **Analog clock date reads upside down** along the bottom of the Scallop face ("Fri 13"
   rotated 180°). Text on the lower half of the dial must read upright, left to right
   (flip the arc direction for the lower half), on every face that draws a date.
5. **Weather says "Unknown"** under the location (night, London sample location). Never show
   GWeather's "Unknown"/empty condition: fall back to the sky summary, then to nothing.
6. **Digital cities (5×2) with no cities** is a small "Local time" box in an empty wide card.
   With no Clocks cities the local clock fills the card (like Digital), or the widget shows
   a centred "Add cities in Clocks" hint beside it; never a lone box in empty space.
7. **File collections counts:** Downloads and Recent images say "0 items" while
   `~/Downloads` holds 3 files including a PNG (Pictures, 7 items, is right). Fix the scan/count
   for those collections.

8. **Note formatting vanishes when editing ends.** Bold, italic and underline spans are stored
   (`spans` has all three) and show while editing, but the settled single-note card draws
   plain text. The settled card, compact card, collection excerpt and QS tile render the
   stored spans (same `noteAttributes` path as the editor).
9. **Formatting leaks forward.** After Shift+Home, Ctrl+I on one line, End, Return, the next
   lines typed are italic (and after Ctrl+U on the next, italic + underline), down to the
   bullets. A style toggled on a selection applies to that selection only; text typed after a
   line break starts plain. (Typing straight after toggling a style with no selection keeps
   that style, as Keep does.)
10. **"# " doesn't make a heading.** Typing `#` then space at the start of a line (virtual
   keyboard, one keyval each) leaves "# Weekend" as text with no `h1` span; `##` + space
   likewise for `h2`. The shortcut must fire on typed input and drop the marker.

7b. **Root cause found by Claude for item 7:** `specialFolder('Downloads')` in
   `lib/widgets/localFiles.js` builds `GLib.UserDirectory['DIRECTORY_DOWNLOADS']`, but the
   enum value is `DIRECTORY_DOWNLOAD` (singular); `undefined` coerces to 0 = DESKTOP, so File
   actions' "Open Downloads" opens `~/Desktop` and the Downloads / Recent images collections
   scan the Desktop. Map names to the real enum values explicitly and test every caller.
5b. **At a Glance also says "Unknown"** in its weather section ("34°, Unknown, London"); use the
   same condition fallback as item 5.
11. **Alarm keypad AM/PM toggle** is a tall capsule the card's height beside the time while
   typing. It is a compact pill (the preset size, 32 dp high) vertically centred on the
   digits' baseline area, like the settled "AM" suffix position.
12. **Typed timer entry is half size.** While typing, "00h 00m 00s" is about half the digits'
   size. Rev 18 says the entry matches the digits (size, weight, ink); fit `00h 00m 00s` to
   the digits rect, shrinking only as far as needed to fit the width.

Each fix gets a screenshot check in the nested test (dark and light) and a display-free test
where the geometry can be computed (contact layout boxes, upright arc text angles, weather
label fallback, collection counts, settled-note attributes, style not continuing past a
line break, heading shortcut, AM/PM pill box, entry font fit).

## Rev 22 (2026-11-13): the clock date is readable at every size

User (watching the nested test): "The date (Fri, Nov 13) needs to be much bigger, when the widget
is at its smallest i can barely read it." In `lib/widgets/clock.js` the Digital, Digital
stacked and Simple faces draw the date at `10 * s` with `s = min(w/180, h/130)` (stacked
130×180, Simple 180×80), so at the 1×1 / 2×1 minimum it is about 5-6 px. The analog date arc
uses `d * 0.1` (about 9 px at 1×1).

- **Digital, stacked, Simple:** the date is at least **13 dp** (St px × scale factor) and about
  **0.32 × the time's size** above that (today 10/58 ≈ 0.17), medium weight, `label` ink. When
  the card can't fit both at those sizes, shrink the **time** first (down to 1.6 × the date
  size), then shift the date/time vertical positions so neither overlaps or clips; the date
  never drops below 13 dp and is never ellipsized away. Same rule at every span from minimum to
  maximum; at large spans the date keeps scaling with the time.
- **Analog faces** that draw the date: at least **12 dp** along the arc (keep the upright
  lower-arc rule from Rev 21 item 4); widen the arc spacing rather than overlap glyphs.
- **Digital cities** local card, **At a Glance** date and the **Today** calendar weekday line
  follow the same 13 dp floor.
- Tests: display-free layout check at every supported span and scales 1 / 1.667 / 2: date
  font ≥ 13 dp (12 dp analog), date and time boxes inside the card and not overlapping.
  Nested: screenshots of each clock at its minimum size, light and dark.

## Rev 23 (2026-11-13): resize review (every widget at its min and max span)

User: "the resize corners are not aligned. Test failed, redo" and "the profile picture is not
masked correctly". Found in nested screenshots of every widget resized with its handles to
its minimum and maximum span (scale 1, dark).

1. **Selection/resize frame layers don't line up.** On a selected or resizing widget three
   layers disagree: the white selection ring, a light-blue outline (resize/drop outline) and
   the translucent cell surface. The blue arc shows outside the white ring at the bottom
   corners, the translucent surface is offset toward the top-left/bottom-right, and the card's
   corner sits inside a ring of a different radius (visible double corners). All layers use
   the same rect (the item's cell rect minus the same inset) and concentric radii (ring radius
   = card radius + ring gap) at every span, at rest, during a handle drag, during the snap
   ease and after it. Check `features/desktop.js` frame/handles/outline and
   `_queueResizeEase` / `_easeResizeFrame`.
2. **Contact picture fallback isn't masked.** The person glyph's shoulders spill below the
   avatar circle in Favorite contacts, Individual contact and the actions dialog. The glyph
   is clipped to the circle (or drawn inside it, shoulders cut by the circle edge as Android
   does), in every avatar() use including the chooser rows.
3. **Timer at max span:** Reset sits on top of Start (overlapping). Controls never overlap;
   at large spans they keep their row (Reset left, Start right) and scale up with the card.
4. **Alarm at max span:** "AM" floats far to the right of the time and the controls stay
   small at the bottom of a mostly empty card. The time + AM/PM is one centred group, and the
   label, next-ring line and controls scale with the card like the timer.
5. **Single note at its 1×1 minimum:** the "Note" title is huge, the body is cut to "Ta…" and
   a light-blue scrollbar chunk sits on the right edge. At small spans the title and body use
   the normal note sizes (title may hide below 2 rows), no visible scrollbar unless scrolling.
6. **Content doesn't grow with the card** at large spans: Battery (row text stays 14 px in a
   400 px tall bar), Today, Calendar schedule, Weather (empty top half), Weather freeform (the
   moon drifts to the bottom-left corner), Up next. Text and icons scale with the card:
   factor = min(spanW / defaultW, spanH / defaultH), clamped 1.0-2.0, applied to font sizes,
   icon sizes and paddings; content stays one composed group (Weather freeform keeps icon and
   temperature together), never stranded in a corner.

7. **Photo corners (Local photos, On this day):** the dark caption scrim has a smaller
   corner radius than the card, so the photo shows as coloured slivers at both bottom corners
   (user screenshots of Beach.jpg and Picnic 2025.jpg). Photo and caption are clipped together
   by one rounded clip with the card's radius; no photo pixel outside the caption's corners,
   at every span and during resize.

Tests: display-free layout checks per widget at min, default and max spans (no overlapping
control boxes, groups inside the card, font scale within 1.0-2.0); desktop-test geometry for
item 1 (ring/outline/surface rects and radii agree at rest and at each ease frame); the
nested test screenshots every widget at min and max and during a handle drag.

## Rev 24 (2026-11-13): journal warnings and failures from the nested widget runs

User: "take note of warnings and failures". From the run-1 shell log (`--user-apps
--sample-data`, every widget used and resized with the pointer):

1. **3,951 Clutter warnings** `clutter_actor_event: runtime check failed: (retval ==
   CLUTTER_EVENT_PROPAGATE)` during handle drags. Each resize handle's `event` handler returns
   `resizeEvent()`, which returns `EVENT_STOP` for every event during a resize, including
   ENTER/LEAVE crossings, which Clutter requires to propagate. Crossing events (and anything
   the resize doesn't consume) return `EVENT_PROPAGATE`. Grep the desktop and widget code for
   other `event`/`captured-event` handlers that stop crossing events.
2. **JS ERROR at shell start** `TypeError: can't access property "height", monitor is
   undefined` at `features/desksOverview.js:1543` `_thumbnailRaise` (via
   `_updateThumbnailsBox` on the overview's startup `onComplete`), with Mutter CRITICALs
   `meta_monitor_manager_get_logical_monitor_from_number` / `meta_workspace_get_work_area_for_monitor`.
   Guard missing monitors (the list can be empty at startup) and skip until monitors exist.
3. **DesktopSnackbar** logs "Spurious clutter_actor_allocate called ... which isn't a
   descendent of the stage" (6×): it is allocated while unparented. Don't allocate or measure
   it off-stage.
4. **Deprecation** "Gio.DesktopAppInfo has been moved to a separate platform-specific library":
   use `GioUnix.DesktopAppInfo` (`gi://GioUnix`) everywhere (calendarViews.js openCalendar,
   dashboard.js, and any other use).
5. **At a Glance "No upcoming events"** is a reactive button that now does nothing (it opened
   Calendar before Rev 21). With no event it opens Calendar at today, like the date button.
6. **Snooze on a "Once" alarm never rings again:** the ring turns a Once alarm off, then
   Snooze sets `snoozeUntil` but the disabled alarm has no deadline (`deadline === null`).
   Snooze keeps the alarm armed for the snooze ring (and a Once alarm turns off only after
   the final ring is stopped or dismissed).

7. **Weather freeform temperature spills out** (user: "The temperature spilled out of the
   widget. Test failed"). On the 2×2 freeform blob the temperature runs over the blob's edge
   onto the card surface for every value, and "-20°" and "104°" run past the card. Fit the
   temperature (and icon) inside the blob shape: measure the text and shrink it until its box
   lies inside the blob's inscribed area at every span; 3-character and negative values
   included. Same check for Forecast and At a Glance temperature boxes.

8. **Today and Calendar schedule never show events that arrive after they're added.** With
   sample events today, both keep "No events today" (20 s and more), while Month (dots), Up
   next and At a Glance show them; the schedule lists them only after a resize re-renders it.
   Both re-render when the event source changes (the Shell calendar server delivers events a
   few seconds after the widget is added).
9. **Event times lose AM/PM** under a 12-hour clock: Up next and Calendar schedule show
   "1:54", "3:54". Format with the user's clock-format (12h: "1:54 AM"), like the top bar.

10. **Empty pinned-notes layer blocks clicks into notes.** After a note is pinned and
   unpinned, the `andromeda-pinned-notes` St_Widget (uiGroup child above window_group, Rev 12)
   stays visible at full work-area size with no children. Over a desktop note,
   `get_actor_at_pos(REACTIVE)` then returns the stage; hiding that layer makes the same pick
   return the note's ScrollView/entry. Clicking into a note no longer gives it the cursor, so
   typing goes nowhere (nested run s1: focused=false, editable=false). The layer exists only
   while at least one item is pinned (create on first pin, destroy or hide + untrack on last
   unpin, on disable and on desktop rebuild) and never takes part in picking outside its
   pinned children.

11. **Checklist rows are spread over the whole card** (user screenshot: "why is there so much
   spacing"). In a 4×3 single note with two items, "Eggs" and "Bread" sit ~180 px apart and the
   "List item" new-item row floats lower still, indented differently from the items. Rows are
   packed from the top under the title with the normal item spacing (each row its natural
   height, ~32 dp, 4 dp gap; no y_expand/homogeneous distribution), the new-item row directly
   below the last item, its hint text aligned with item text (an empty checkbox or + glyph in
   the checkbox column). Same in the QS Quick note editor and Note collection excerpts. Likely
   introduced with Rev 20's note body layout change (removed competing box layout).

12. **Note collection looks broken** (user screenshot: "this looks bad, including the note
   search and the note icon"). The action column (New note, New checklist, Paste, Find, Quick
   note) is five flattened 80×40 pills spread down the whole card height with large gaps;
   their glyphs are different sizes (+ large, search medium, Quick note tiny); and a note's
   one-line excerpt ("o") is drawn in near-black ink on the dark row, unreadable. Buttons are
   equal 40 dp circles (the Quick capture widget's icon-button look), packed top-down with an
   8 dp gap (no vertical distribution), all glyphs the same 20 dp optical size; excerpts use
   the row's onSurfaceVariant ink (custom note colours: that colour's ink), ≥ 4.5:1 contrast.

Tests: display-free cases for 1 (crossing events propagate during a resize), 2 (no monitors),
5, 6, 8 (events arriving after the widget mapped re-render it), 9, 12 (button boxes equal,
packed; glyph sizes equal; excerpt contrast), 11 (row y positions packed
at 1, 2 and 8 items, new-item row under the last item, text x aligned), 10 (pin then unpin leaves no
layer; an unpinned note under the old layer area is pickable and takes focus on click), 7 (temperature box inside the blob for 7°, 72°, -20°, 104°, -40° at every span); the nested runs' journal has no JS ERROR/CRITICAL and no Clutter retval warnings.

## Rev 25 (2026-11-13): only the wide contacts widget stays

User: "Remove all of the contacts widgets except the wide one." The Contacts app in the picker
offers only **Favorite contacts** (`contacts-favorites`, 4×1). **Individual contact**
(`contact`, 2×2) is removed:

- Its `WIDGETS` entry in `lib/desktopWidgets.js`, its picker preview, the single-contact
  render path in `lib/widgets/contacts.js` (portrait, scrim, caption, inline Email/Call row,
  single-choice chooser branch) and its CSS. Favorite contacts keeps its tiles, the
  Close/Email/Call actions dialog and the up-to-four chooser.
- Saved `contact` items in `desktop.json` are dropped when the store loads (one-time
  cleanup, logged once), so they leave no ghost cell; nothing else in the file changes.
- Tests: picker lists one Contacts entry; a desktop.json with a `contact` item loads without
  it; favorites tests unchanged. Remove the `contact` cases from tools/widgets-test.js and
  tools/desktop-test.js.

**At a Glance temperature** (user screenshot: "the weather text should be a lot bigger"): the
temperature is ~14 px beside a ~36 px moon icon and the 20 px date. The temperature uses the
date line's size and weight ("Fri, Nov 13" style, scaled with the card as in Rev 23), the icon
matches that text height (about 1.3× the font size) and sits vertically centred with it; the
weather group stays centred in its section and never overlaps the date or the event.

**Timer and stopwatch Reset icon** (user screenshot: "the refresh button's icon needs to be
fixed"): the Reset glyph is a thin, light-grey open ring with a small arrowhead, lighter in
weight than the Play/Pause glyphs beside it and low in contrast on its lavender button. Redraw
`andromeda-reset-symbolic.svg` as a solid Material-style "replay" glyph (counter-clockwise
arrow, same stroke weight and optical size as Play/Pause, arrowhead clearly visible), centred,
in the button's on-colour ink (onSecondaryContainer) at ≥ 4.5:1. Same icon everywhere Reset
appears (timer, stopwatch). Our own SVG, loaded with Gio.FileIcon (no icon-theme lookup).

**Stopwatch layout** (user: "the stopwatch buttons look bad too"). Nested screenshots at
default 2×2, max 3×3 and min: the Lap/Reset pill touches the top of the digits; the Start/
Pause button sits bottom-left over the digits' lower edge, off-centre; at the minimum the
digits run past the dark dial onto the card surface; at the maximum the dial stays capped at
250 px in a mostly empty card; Lap and Reset glyphs are thin and faint. Fix in
`chronographLayout` (stopwatch branch) and the icons:
- The dial fills the card (diameter = the card's shorter side minus the card padding; no 250
  px cap). Digits are fitted to the dial's inscribed width at the middle band (shrink to fit,
  never past the dial).
- Lap/Reset pill centred horizontally above the digits, Start/Pause button centred below
  them, each with at least 8 dp clear gap to the digits box; nothing overlaps at any span.
  Sizes scale with the dial (buttons 48 dp at 2×2, up to 72 dp at 3×3).
- Lap glyph (`icons/andromeda-lap-symbolic.svg`) redrawn solid at the same weight and optical
  size as Play/Pause and the new Reset glyph; on-colour ink ≥ 4.5:1 on the pill.
- Tests: display-free layout at every stopwatch span and scales 1/1.667/2: digits box inside
  the dial, controls' boxes inside the dial and not overlapping the digits or each other,
  centred horizontally.

## Rev 26 (2026-11-13): ghost widget after a resize, timer label, lap icon contrast

From the counted nested run on master 373d49fa (scale 1.667, 12×5 grid):

1. **Ghost widget after a resize; nothing maps afterwards.** The harness resized the timer
   with its handles to its maximum (4×4), then dragged to shrink it; that drag left the spans
   at 4×4 (sometimes a handle drag doesn't take, see 2). The harness then removed every widget
   (`feature.remove(item)`): the store held no widget, but a 4×4 timer stayed drawn at 0,0 for
   the rest of the run, and every widget added afterwards had an actor that never mapped
   (`_actors` had it, `mapped=false`), so nothing could be clicked. Rev 23 moved the resize
   frame/handles out of the widget into a detached frame during resize; a resize that ends
   without a span change (or is followed by removal before the snap ease ends) must restore or
   destroy that detached frame and the widget actor, and `remove()` must destroy any detached
   resize frame of the item. Reproduce in desktop-test: begin a resize, release with no span
   change, remove the item; assert no detached frame/actor remains and a new widget's actor
   maps (is parented to the visible layer).
2. **A handle drag sometimes doesn't change the size** (same run: timer min wanted 2×2, stayed
   4×4; an earlier fresh shell: three drags in a row ignored, while a second identical
   sequence worked). Find the race (e.g. a drag beginning while the previous snap ease or
   `_pendingResize` is still active, or a press landing on the old handle actor that the snap
   is replacing) and make a drag that starts after the previous resize always take.
3. **Timer label over the presets.** At 4×4 and back at 2×2 after a resize, the "Timer" label
   is drawn over the preset row ("Timer" across the 10m pill). The label and the preset row
   never overlap at any span.
4. **Stopwatch Lap glyph contrast.** After the Rev 25 layout the Lap glyph is dark on the dark
   pill (barely visible); the Reset glyph beside it is light. Both use the pill's on-colour
   ink, ≥ 4.5:1, in light and dark.

## Rev 27 (2026-11-13): overnight visual QA findings (headless 2560×1600 @1.667, dark and light)

From the coordinator's visual-QA agent on master 049b9e8d (shots in
qa-2026-11-13/shots/{dark,light}/w-*.png); checked against the code.

1. **Note collection 2×2:** the overlay scrollbar thumb paints over the + button and the
   action column is cut at the bottom (search half visible). The action column fits its card
   (shrink gaps/buttons down to 32 dp at 2×2, or show the first buttons and an overflow), and
   the list's scrollbar lives inside the list area, never over the column.
2. **Battery host row colour:** `battery.js` fills every row with `tertiaryContainer`; the
   Rev 9 table says the host ("This device", UPower Type 2) fill is `primaryContainer` and
   accessories `tertiaryContainer` (both ≥ 4.5:1 with their ink).
3. **Battery with one device at 4×2 and larger:** the single row grows to the card height (a
   300 px stadium at 6×4). Row height is capped (≤ 56 dp at factor 1, scaled by Rev 23's
   factor), rows stack from the top in a vertically centred group.
4. **Scroll lists cut a row mid-line at the card edge with no fade** (Calendar schedule
   `calendarViews.js` ~74, Up next, Recent files `localWidget.js` ~106): give these
   ScrollViews a style class with `-st-vfade-offset` (32 px, as the calendar popup's 'vfade'
   in ecf480d9) and a bottom padding so the last row clears the edge.
5. **Today (calendar 2×2), light:** the last event sits on the card's bottom edge (0 padding):
   keep the card's inner padding below the last event.
6. Low: single note 1×1 reads "Tak…" (hide the hint or let it wrap at 1×1); Recent files image
   thumbnails fill only the top of their rounded tile (cover-crop the image to the tile);
   Weather 8×4 and At a Glance 8×2 leave large empty areas (centre and scale the composed
   group per Rev 23); Month widget day numbers match the calendar popup's style.
7. **Selection ring contrast in light** (design critic, light/w-01-defaults-a.png): the white
   selection ring and its handle dots around a selected widget are nearly invisible on a pale
   light wallpaper. In light the ring and dots use the scheme's dark ring colour (onSurface or
   primary) with a thin light halo, so they read at ≥ 3:1 against both light and dark
   wallpapers; dark theme unchanged. Light rules come from dynamicColor CSS.
8. Low (design critic): the stopwatch Play disc is 1.14:1 against its dial in light (use the
   primary/onPrimary pair, ≥ 3:1 for the disc and 4.5:1 for the glyph); Recent files and Up next
   file-icon plates are tall rounded rectangles (~64×90 px) while other rows use square or round
   plates (square plates, the row height); the 1×1 analog clock's arc date is spaced unevenly
   ("Fr i 13"): space glyphs by their measured advance along the arc at small radii.
9. **Snooze on a Once alarm still fails** (counted headless run 2 on 049b9e8d): the alarm rang
   in real time, Stop worked and the Once alarm turned off. Re-enabled and rung again, the
   notification's Snooze action left the ring active and no deadline set
   (`deadline === null`). Snooze stops the ring and arms a ring 10 min later for every repeat
   mode including Once; a Once alarm retires only after Stop/dismiss of its final ring.
   Test the notification action path itself (the action's callback as MessageTray calls it).
10. **Alarm card has no plain area** (Rev 17): its time button and controls cover the card,
   so a click can never open Clocks. Leave the label/next-ring area as plain card space
   (not a control) that opens Clocks, like the other clock widgets.

## Rev 28 (2026-11-14): Individual contact returns, Pixel look

User, with a Pixel screenshot of the "Individual contact, 2 × 2, View details and reach out to
a specific contact" widget (reference image kept at `../contact-widget/reference.png`
outside the repo): "lets add back the 2x2 individual contact again, this time it should look
like this. When clicked on, it should open the Contacts app to that contact". Supersedes
Rev 25 for this widget only (Favorite contacts unchanged).

**Picker entry.** `contact`, title **Individual contact**, description **View details and
reach out to a specific contact**, spans 2×2 (min 2×2, max 2×2, keepAspect true), app
Contacts, same availability as Favorite contacts. The picker preview uses the sample
contact data as other previews do. Rev 25's one-time desktop.json cleanup that drops
`contact` items is removed (items saved from now on must survive reloads).

**Look (reference image).**
- Card: the contact's photo full-bleed, cover-cropped (center), card corner radius as other
  2×2 widgets (28 dp), clipped with the existing rounded clip effects. No card fill visible
  behind a photo.
- Name: top-left, 16 dp inset, white, ~22 sp, weight 600, one line, ellipsized, over a
  subtle top scrim (black gradient ~35% → 0 over the top ~40% of the card) so white text
  reads on bright photos.
- Birthday chip (only when the contact's BDAY month/day is today, local time): a pill
  above the buttons, left-aligned with the name, fill = the button fill below, cake emoji
  "🎂" then **Today**, ~14 sp weight 500, height 40 dp, 16 dp horizontal padding.
- Two round buttons bottom-left (16 dp inset, 8 dp apart), 56 dp diameter, fill
  `primaryFixed`-like light tonal from the dynamic palette (reference: pale yellow
  `#fcefc0`-ish on a yellow seed; use the same role the widgets use for tonal buttons in
  light, and its dark counterpart in dark), glyph 24 dp in `onPrimaryFixedVariant`:
  **Call** (`call` glyph, `tel:` URI) and **Message** (`chat`/speech-bubble glyph, `sms:`
  URI to the phone number). Show each only if the contact has a phone number and a handler
  for that scheme exists (`contactActions` style check). With no phone but an email, show one
  **Email** button (`mailto:`). No buttons if none apply.
- No photo: card fill `primaryContainer` (dynamic), a large centered initial/monogram or
  avatar glyph in `onPrimaryContainer` in the upper area, the name in `onPrimaryContainer`
  (no scrim), chip and buttons as above. Must not look broken (Rev 23 item 1 rules: avatar
  ≥ 64 dp, ≤ 40% of the short side, fully above the buttons).
- No contact chosen yet: the existing "choose a contact" state (single-choice chooser, the
  pre-Rev 25 single-choice branch), opened from the widget's menu "Choose contact" too.

**Click.** Clicking the card anywhere except the buttons opens GNOME Contacts on that
contact: `org.gnome.Contacts` with `--individual <id>`, where `<id>` is folks' individual
id for the EDS persona. Expected formula (verify against the folks source, Edsf.Persona
`build_iid`, `Folks.Persona.build_uid` and `Individual._update_id`): SHA-1 hex of
`build_uid("eds", <source-uid>, iid)` with `iid = "<source-uid>:<contact-uid>"`, each
component escaped the folks way (`\` → `\\`, `:` → `\:`) and joined with `:`. Confirm on a
real address book contact in the nested check before relying on it. If that id may not match
(linked individuals), fall back to `--email <address>` when the contact has an email, else
just activate Contacts. Launch through the app's desktop file / `Gio.DesktopAppInfo` with
the command-line arguments (Flatpak: `flatpak run org.gnome.Contacts --individual ID`
equivalent via the exported desktop file's Exec, or `org.gtk.Application.CommandLine`
isn't available; use a spawn of the desktop-file's Flatpak command if needed), never
blocking the Shell.

**Data.** `contactRecord` gains `birthday` (`{month, day}` from `BDAY`, vCard
`YYYY-MM-DD`/`--MM-DD`/`YYYYMMDD`) and `individualId` (as above), plus `sourceUid` /
`contactUid`. Birthday "today" re-evaluates at local midnight via the existing day-change
signal the clock/calendar widgets use (no polling).

**Tests.** widgets-test: picker lists Individual contact again; layout positions (name,
chip, buttons) at 1 and 1.667; chip only on the birthday; buttons by available
phone/email/handlers; click → Contacts launch with the individual id; fallback to email.
contactsData: BDAY parsing variants, individual id formula against a known folks example.
desktop-test: a saved `contact` item now survives a reload.

## Rev 29 (2026-11-14): Up next, Googlebook look

User request: "the up next widget needs to look something like this". The reference
stacks a centered header and scalloped countdown above an event, a next-task pill,
recent-file pills and three round action buttons.

This replaces the "Coming up", "Your notes" and "Recent files" body. Kind, spans
(**3×4**, min **3×4**, max **4×5**), picker entry and `noteStore` wiring remain.
Layout measurements are approximate (**±2 dp**) at the **3×4** default.

### Layout (top to bottom, centered column, 16 dp side inset)

1. **Header**: "Up next" centered (title-small, onSurfaceVariant). A 40 dp round refresh icon
   button sits at the top-right (`view-refresh-symbolic`, accessible name "Refresh"). The current
   header calendar button goes away.
2. **Countdown badge**: a 9-lobe "cookie" scallop, about 46% of the card width, primary fill,
   no outline. Draw it with Cairo in an St.DrawingArea (as the clock's scallop face is drawn in
   `lib/widgets/clock.js`; repaint only on size or value change). Radius as a function of angle:
   `r(θ) = R · (1 − 0.08 · (1 − cos 9θ) / 2)`, smooth, with one lobe pointing straight up.
   Inside it, centered: the **number** (display, bold, onPrimary, about 30% of the badge height)
   and the **unit** under it (title-medium, onPrimary).
3. **Event**: the next event's title (title-medium, onSurface, one line, ellipsized), then its time
   (body-small, onSurfaceVariant): "10:00 PM" in the 12/24-hour clock setting, or "All day".
   The countdown already shows the day, so the time has no weekday.
4. **Next task pill**: full-width, fully rounded (height 48 dp), tonal fill (secondaryContainer
   at the card's tone, the same token the old event rows used). A 32 dp primary circle with a
   check icon in onPrimary sits on the left, then "Next task: <text>" (body-medium, onSurface,
   one line, ellipsized).
5. **"Recent"** label, centered (label-medium, onSurfaceVariant).
6. **Two recent file pills**: same pill as the task. The leading 32 dp primary circle shows the
   file's symbolic content-type icon in onPrimary (keep `fileRow`'s data, not its look). Clicking
   opens the file as today.
7. **Action row**: three 56 dp round tonal buttons, centered, 16 dp apart:
   **New event** (`x-office-calendar-symbolic` with a plus; use Adwaita
   `appointment-new-symbolic` when the theme has it), **New task** (`checkbox-checked-symbolic` +
   plus, or `object-select-symbolic`), **New document** (`document-new-symbolic`). Accessible
   names are the labels.

Gaps: 8 dp between pills, 12 dp before and after the badge, 12 dp above the action row. When
the card is resized (up to 4×5) everything scales with `widgetContentBox` as the other local
widgets do. At the 3×4 minimum the second file pill is dropped first, then the "Recent" label and
first pill, before anything else is clipped.

### Countdown rules (to the next event's start, local time)

| Situation | Number | Unit |
|---|---|---|
| Starts on a later calendar day | calendar days between today and its day | "day" / "days" |
| Later today, ≥ 60 min away | whole hours, rounded down | "hr" / "hrs" |
| Later today, < 60 min away | whole minutes, at least 1 | "min" |
| Started and not ended (incl. all-day today) | none: a single "Now" in the number style | — |

**No event in the next 7 days**: the badge shows a 48 dp calendar icon in onPrimary. The title
reads "No upcoming events" (or "Set up a calendar" / "Loading events…", as today) and the time
line hides. Updates ride the existing `watchNextEvents` minute clock, with no new timers.

### Sources and actions

- **Next task**: the first unchecked checklist item from Andromeda's own notes (`NotesModel`),
  taking checklist notes by most recently updated first. Clicking the pill opens that note in
  `editNote`. With no unchecked items, the pill reads "No tasks" and clicking it creates a
  checklist note. (Why notes: GNOME has no default task app, and the notes are already local
  and synced to this widget. EDS task lists could be added later.)
- **New event**: opens Calendar on today (`openCalendar(now)`). GNOME Calendar has no
  new-event entry point.
- **New task**: creates an empty checklist note and opens it in `editNote` (same as
  `createNote` with `{checklist: []}`).
- **New document**: if installed, opens a new LibreOffice Writer document
  (`libreoffice-writer.desktop` or Flatpak `org.libreoffice.LibreOffice.desktop` with
  `--writer`); otherwise a new Text Editor window (`org.gnome.TextEditor.desktop`, its
  new-window action). If neither is installed, the button hides.
- **Refresh**: re-requests the calendar range from the event source, calls the recent files
  source's `refresh()`, and spins the icon once (300 ms, `adjustAnimationTime`). Nothing
  refreshes on a timer.
- Preview (picker) mode keeps every control inactive, as now, and shows the sample state:
  "2 days", "Team lunch", "12:30 PM", "Next task: Reply to Sam", and two sample files.

### Colors

The card keeps the local widget surface. Badge and pill circles use primary/onPrimary; pills and
action buttons use secondaryContainer/onSecondaryContainer. All come from `features/dynamicColor.js`
like the other widgets, in both light and dark. Glyph contrast on primary ≥ 4.5:1 (Rev 27 rule).

### Tests

Pure helpers with gjs tests: `countdown(event, now)` for every row of the table (including DST
and midnight edges, 1 day vs 2 days across midnight, all-day events), `nextTask(notes)`, and the
row-dropping decision for small sizes. Update tools that render Up next in preview.

## Rev 30 (2026-11-14): Up next action icons

User, with a crop of the action row (`docs/specs/images/32-up-next-action-icons-before.png`):
"the line weights are not right". The New event glyph is heavy and reads as a clock. The New
task glyph is thin. The plus signs differ.

Redraw all three as Andromeda's own symbolic SVGs drawn as one set (not copied from any icon
font). The reference photo's set is the target look: a calendar with a plus, a checked circle
with a plus, a page with a plus.

- `icons/andromeda-event-new-symbolic.svg`: a **calendar** (rounded rect body, two binding
  tabs, a header line), with a plus at the bottom right that cuts a clear gap out of the body.
- `icons/andromeda-task-new-symbolic.svg`: a check inside an open circle, with the same plus at
  the bottom right.
- `icons/andromeda-document-new-symbolic.svg` (new; replaces `document-new-symbolic` on the
  New document button): a page with a folded corner, with the same plus.
- **One weight for all**: a 24×24 viewBox, every line 2 units wide (outline strokes converted
  to filled paths so St recolors them like the other `andromeda-*` icons, fill `#bebebe`),
  round caps and joins, corner radius 2. The plus is 8×8 with 2-unit arms, centered at
  (18, 18), with a 2-unit clear gap to the glyph behind it. Identical plus geometry in all three.
- Shown at 24 px in the 56 dp buttons, color onSecondaryContainer (unchanged).
- Check: a nested screenshot of the action row at 1× and 1.667×: the three glyphs have the same
  visual weight, match the refresh icon's weight in the header, and none reads as a clock.

## Rev 31 (2026-11-14): At most 5 of each widget
User: "Add a guard where you can have 5 duplicate widgets at a time."

- **Limit.** At most **5** desktop widgets of the same kind (`item.type === 'widget'`, same `kind`)
  at a time. Each kind counts on its own: five notes and five analog clocks are fine together.
  Third-party and provider widgets count by their own kind. A desktop that already holds more (from
  before this rev, or an imported `desktop.json`) keeps them; only adding is refused. One constant,
  `MAX_WIDGET_COPIES = 5`, and one helper on the desktop feature, `widgetCount(kind)`.
- **Guard.** `addWidget()` in `features/desktop.js` returns `false` when the kind is at the limit,
  before looking for a cell, and shows `Main.notify('You can have up to 5 of each widget')` (same
  style as "No room on the desktop"). This covers clicks, drags and the analog clock's face chooser.
- **Picker.** A kind at the limit stays listed with its live preview, but its preview button is
  dimmed (opacity 97, like M3's disabled 38 %), not reactive, can't be dragged or focused for adding,
  and the line under its title reads "5 on desktop". Accessible name: "<App> <Title>: 5 already on
  the desktop". The app row's count is unchanged. Removing a widget while the picker is open
  re-enables that kind on the next refresh (the picker already refreshes on store changes; if it
  doesn't, refreshing on reopen is enough).
- Tests: `tools/widgets-test.js`: the sixth add of a kind is refused with the notice and no store
  change; other kinds still add; a store with 7 notes loads all 7; the picker preview at the limit is
  non-reactive with the "5 on desktop" text, and becomes addable after one is removed.

## Rev 33 (2026-11-14): Up next defaults to 4×5 (was numbered Rev 31 on its branch)

With spec 31 Rev 25's 104 dp pitch, a 3×4 Up next is 304×408 dp and drops its Recent rows (seen
in a nested shell). The reference photo's proportions (about 0.8) match 4×5 (408×512 dp). The
default span for new Up next widgets, from the picker and from the Rev 24 seed, becomes **4×5**.
Minimum stays 3×4, and maximum becomes **4×6** so it can still grow. Existing placed widgets keep
their spans. Check at 4×5 that everything in Rev 29 shows, with both Recent rows, and that the
layout doesn't look stretched (the middle block stays centered per the Rev 29 fix).

## Rev 34 (2026-11-14): Larger Up next badge, tighter spacing

The nested review found a 98 dp badge at the 4×5 default (392×496 dp content), only about 25%
of the width. Target about **37%**, at least **140 dp**, with both Recent rows shown.

- Header and refresh button: **32 dp**. Outer inset: **12 dp**.
- Badge-to-event gap: **8 dp**. Event block: **36 dp**.
- Task and Recent pills: **44 dp**, with **6 dp** vertical padding, **8 dp** horizontal
  padding and the existing **32 dp** leading circles. Pill gaps: **6 dp**.
- Action buttons remain **56 dp**, 16 dp apart. Keep at least **8 dp** clearance above the
  action row and below the header; share spare space equally to center the middle block.
- Badge target: 37% of the width, with a preferred minimum of **120 dp**. It may shrink
  toward 120 dp before dropping the second Recent row, then the label and first row.
  Number and unit scale with the badge (about 30% and 15% of its height).

Tests cover the full default layout at 1× and 1.667×, centered groups, 32 dp refresh,
44 dp pills, 56 dp actions, and row-dropping boundaries on smaller cards.

## Rev 35 (2026-11-16): The 5-copies limit holds on every path

User: "remove the number of flies feature from fly and put a guard so a maximum of 5 duplicate
widgets can be set." Fly now has one fly per widget (spec 49 Rev 8).

- **Shared guard.** One `MAX_WIDGET_COPIES = 5` constant and the same count check serve new adds,
  removal Undo and layout loading. Count only widgets, by `kind`, including missing, third-party
  and provider kinds. Picker clicks, drags and the clock face chooser use `addWidget()`; generic
  drops also guard an incoming widget. Moving an existing widget is still allowed at the limit.
  Stash/paste and the desktop D-Bus entry point add files or places; widget installation and provider
  updates do not insert desktop items.
- **Undo.** Restore widget snapshots in original store order only while their kind has fewer than
  five copies. Skip over-limit snapshots, continue restoring other items, and show
  `Main.notify('You can have up to 5 of each widget')` once if any were skipped. Removing one of
  five, adding another and undoing the removal must leave five.
- **Load migration.** Unlike Rev 31, loading `desktop.json` keeps the first five widgets of each
  kind in store order and drops later copies, then saves the trimmed layout. Never trim the
  note family (`note`, `note-collection`, `note-capture`) or widgets holding saved user text,
  including nested text and provider configuration. Keep these existing copies and block new ones.
- **Tests.** `tools/desktop-test.js` covers Undo after adding a replacement, partial batch restores,
  one notice for several skipped widgets, and generic drops versus existing moves.
  `tools/widgets-test.js` covers ordered trimming, missing/third-party/provider kinds, all note
  kinds and other saved text, persistence and a second load without further migration.

## Rev 36 (2026-11-16): Up next keeps Recent across the overview

Overview hide/clone/show unmaps Up next; the last file-source release discarded records, collapsing Recent until IO finished.
Stopped file sources retain data per key and seed restarts; Up next keeps its rows through an empty loading state.
The shared calendar watch likewise retains events during reloads; unmap still releases IO, monitors, clocks and timers.

## Rev 37 (2026-11-18): Widget text follows Large Text

The 11-18 probe sweep found that widget text keeps its size under Large Text (`text-scaling-factor`):
every widget font is a CSS `px` size, and St does not apply the text scale to `px` fonts, only to
`pt`/`em`. The setup dialog had the same bug (29 Rev 4, fixed with `pt`).

- **Units.** Every widget label font follows the text scale: `.andromeda-widget-*` and `.andromeda-focus-*`
  rules in `stylesheet.css`, inline styles set from widget code (Disk space rows, Sleepy cat speech
  labels), the widget picker, its search entry and preview/detail pages. Convert `N px` to `0.75 × N pt`
  (St maps 1 pt to 4/3 px at text scale 1, so the look at text 1 is unchanged, to the pixel).
- **Drawn display text stays fitted to the card.** Clock faces, world clocks, the weather
  temperature, alarm/timer/stopwatch digits and other text drawn with Cairo/Pango and sized from the
  card's geometry keep their card-relative size, like Android's auto-sized widget text.
- **Cards do not grow.** A widget's grid size is the user's choice, so Large Text never changes a
  card's size. Inside it, text must not overflow the card or clip mid-glyph: single-line labels
  ellipsize, multi-line labels end with an ellipsis after their last whole line, and optional rows
  drop when they do not fit (as Disk space already drops its path row, 49 Rev 5). Rows in the picker
  and the detail pages, which scroll, grow from the label's preferred height instead.
- **Line heights.** Any Pango line-height set from JS on widget text keeps the rule from 29 Rev 4:
  derive it from the font after the restyle and the buffer scale, never a fixed px value.
- **Tests.** The widget probe steps check, at `PROBE_TEXT_SCALE=1.5`, that every mapped label in each
  placed widget lies inside its card at the default and the smallest size, and that a widget label's
  font is larger than at text 1. Nested check at 2560x1600 @1.667, text 1 / 1.25 / 1.5: the look at
  text 1 is unchanged.
- **Amendment (nested check, 2026-11-18).** At text 1.5 the 2×2 Disk space ring showed "6.9…" /
  "free of …" and At a Glance showed "Wed, N…". Two more rules:
  - Readouts inside a drawn graphic (the Disk space ring's amount and total, the System monitor
    ring values) are display text: they keep their text-1 size and shrink to fit the graphic if
    needed, never ellipsize.
  - At a Glance's date is its main content: it keeps its natural width and the weather and event
    columns shrink or ellipsize first. The date ellipsizes only if it alone is wider than the card's
    usable width (inside its 12 dp side insets, which it never takes).
- **Open (low, review 3, 2026-11-18).** Third-party SDK edge cases left for a follow-up: nested
  `display` labels inside padded containers can still clip at text 1.5 in a 2×1 card (first-line
  fitting covers root labels only); picker search matches raw manifest names, so a name with a line
  break shown as one line isn't found by that line; first-line fitting ignores the top ink overhang
  of stacked combining accents.

## Rev 38 (2026-11-18): No New note chip in the picker

At the user's request the "New note" chip next to the picker's search field is gone. Search has the
first row of the left pane to itself at every pane width. Notes are still added from the Notes row
(or Featured) like any other widget.

## Rev 39 (2026-11-18): All-day events in Up next and At a Glance

User, looking at Up next in a nested session with sample events: "There should be something in the
upcoming events". GNOME 51's `CalendarEvent` has no `allDay` flag, so an all-day event (EDS gives
local midnight to a later midnight) showed as "Now · 12:00 AM" and hid a meeting an hour away; At a
Glance showed future all-day events as "Thu 12:00 AM".

- `isAllDay(event)` (`lib/widgets/upNextData.js`): the flag when present, else a start and end at
  local midnight with the end later.
- Up next shows `upNextEvent(events, now)`: an all-day event already under way yields to the first
  timed event that has not ended and starts before tomorrow; otherwise the first event. The badge,
  title, time and Open Calendar all use that event. All-day events read "All day".
- At a Glance's `eventTime` uses `isAllDay` too.
- Tests: `tools/up-next-test.js` covers `isAllDay` (flagged, midnight spans, zero-length and
  half-day spans) and `upNextEvent` (timed later today, timed in progress, nothing timed left, an
  all-day event not yet started, no events).

## Rev 40 (2026-11-18): Up next refresh weight and tooltips

User, on a light Up next card: "the refresh icon is too thick, and the bottom buttons and refresh
should have tooltips on mouse hover".

- `icons/andromeda-refresh-symbolic.svg` is redrawn on a 24-unit grid: ring radius 7 centered on
  (12, 12), stroke 2, the same 2 px at 24 px as the New event / task / document glyphs (the old
  16-unit glyph drew a 3 px ring at 24 px). The gap (-70 to -20 deg) and the centered spin stay.
- `hoverTooltips(owner, targets)` (`lib/widgets/localWidget.js`): after 500 ms of hover a label with
  the control's accessible name ("Refresh", "New event", "New task", "New document") appears 8 dp
  below it, centered and clamped to the monitor, flipped above near the bottom edge. It lives in
  `uiGroup` because the card clips and sits below windows; it hides on leave, click and unmap and
  is destroyed with the card. Interactive cards only, not picker previews.
- Style `.andromeda-widget-tooltip`: the inverse surface, as the tray tooltip (light label on a dark
  card, dark label on a light card), 9pt so it follows Large Text.
- Tests: `tools/widgets-test.js` checks the hidden label, the hover delay, text and position, hide on
  click, and that leaving before the delay cancels the timer.

## Rev 41 (2026-11-18): A new Up next refresh glyph

User, after Rev 40: "We need a new refresh icon altogether". Of four drawn candidates (chevron head,
corner bracket, twin sync arrows, light solid head) the user chose the corner bracket.

- `icons/andromeda-refresh-symbolic.svg`: an open ring (radius 8, stroke 2, centered on (12, 12))
  running clockwise from 20 deg into a square corner bracket at 330 deg (legs 4.5 left and up),
  round caps, the 2 px weight of the New event / task / document glyphs. The spin still turns about
  the ring's center.
- Built only from filled paths: St's symbolic recoloring fills paths, so a stroked glyph would stay
  `#bebebe` gray.

## Rev 42 (2026-11-18): the widget focus ring follows keyboard use only (focus-visible)

User report with a screenshot of Up next: "the widget gets stuck in the blue outline when clicking on it."
The outline is the keyboard focus ring (`andromeda-desktop-focus-ring`, 2 px primary). Rev 16 hides it
for the widget's own click and long-press, but `key-focus-in` from any other source turns it on:
GrabHelper and ModalDialog hand key focus back to the widget when a menu, popup or dialog opened from
it closes, `surfaceClick`'s secondary-button path calls `grab_key_focus()` without the pointer flag,
and so on. Every one of those leaves the ring stuck after a pointer interaction.

Behavior (widgets only; icons and folders keep their ring as now):
- On `key-focus-in`, the ring shows only when the event being processed is a key event
  (`Clutter.get_current_event()` of type KEY_PRESS or KEY_RELEASE), like a browser's `:focus-visible`.
  Focus that arrives during a pointer or touch event, or with no current event (focus restored from an
  idle or a later, a GrabHelper ungrab after a click), leaves the ring hidden.
- The Rev 16 pointer flag stays as a cheap explicit override (pointer focus never shows the ring).
- Once shown by keyboard focus, the ring stays until focus leaves or a pointer click on the widget hides
  it, as now.
- Keyboard navigation onto a widget (Tab, arrows in the desktop grid, focus returned after a menu
  closed with Escape) still shows the ring.

Checks (`tools/desktop-test.js`): the existing ring checks keep passing with an explicit key event as
the current event where they mean keyboard focus; new checks: focus returned with a pointer event
current (menu closed by a click) → ring hidden; with no current event → hidden; with a key event
current → shown; `surfaceClick` secondary button → hidden.

**Fix (2026-12-01).** Quick Note and note views use the widget definition lookup from
`lib/widgetDefinitions.js`, keeping Clipboard and Media out of the greeter's static import graph.
Desktop supplies the full registry and re-exports the lookup. Quick Note can still restore the
single-cat copy limit before Desktop loads.

## Rev — Up Next allocation warnings (2026-12-07)

At fractional scale, St could replace an Up Next icon's cached texture while Clutter was updating
stage views, leaving a new child without an allocation in that pass. Up Next uses the shared
deferred icon refresh so St replaces the texture in an idle. Recent rows clip to their new bounds
during layout and update pointer and keyboard input before a subsequent redraw.

## Rev — Recent rows and taskbar texture allocation (2026-12-07)

Clutter text can invalidate its allocation during a scale change, including in clipped Recent rows
that were still mapped. Up Next updates content and visibility from an idle. Layout clips rows
that no longer fit to empty allocations until the idle hides them and removes their input targets.
The taskbar launcher, Phone Link, desk controls, and shared app plates also defer scale-driven
texture replacement so layout can allocate new textures before the stage-view update.
The widgets probe waits for a new widget to finish placement before it reads the note.

## Rev — App-like icons and remaining scale refreshes (2026-12-07)

App plates keep Shell's live icon binding when the app has an icon property. Drawer providers
and other app-like objects can supply their own texture, with scale refreshes deferred for St icons.
The drawer can then finish building its results when a dictionary lookup returns.
Panel, icon chip, and desktop menu icons defer texture swaps until after the stage-view pass.
The desktop probe waits for a fixture mount's icon to appear or disappear and checks that the
toggle leaves the saved layout intact.

## Rev 43 (2026-12-16): Choose the shape of the Up next badge

User: "for the Up next widget, allow the user to change the shape of the NOW", meaning the Material 3
Expressive shapes. Right-click Up next > **Change shape** opens "Select a shape", built like the clock's
"Select a clock face": one press saves the shape and closes it. The badge keeps that shape in every state.

- Saved per widget as `config.shape`. Missing or unknown values use `cookie9`.
- 18 shapes in rows of six: circle, square, slanted, arch, pentagon, gem, pill, ghostish, 4, 6, 7, 9 and
  12-sided cookies, 4 and 8-leaf clovers, sunny, very sunny, soft burst. Samples are 76 dp with "Now".
- The outlines are generated from Compose's `MaterialShapes.kt` by `tools/generate-badge-shapes.js` into
  `lib/widgets/badgeShapes.js`. The default badge is now Material's own 9-sided cookie instead of the Rev 29
  approximation, with the same nine lobes, one pointing up.
- The other 17 Material shapes are left out. Triangle, arrow, heart, boom, soft boom, bun and pixel triangle
  cut into the countdown text; the rest (fan, semicircle, oval, diamond, clamshell, burst, flower, puffy,
  puffy diamond, pixel circle) are narrow, tight around the text or close to a shape already offered.
- The chooser card is 760 x 492 dp, clamped to the work area. Six columns at full size; a narrow card drops to three
  or two. Its rows scroll on short screens and with Large Text.
- Known limit: an app that goes fullscreen while the chooser is open leaves the chooser above it until it is closed.

Tests: every outline stays in the badge and clears the number, unit and "Now" boxes; the chooser marks the
saved shape, keeps other config and calls back once.

## Rev 44 (2026-12-16): Up next without events

User: "For F, look at how the Googlebook does it. Approving B" (mockups: B "Today's date", F "All clear").

| State | Badge | Title | Second line | Press |
|---|---|---|---|---|
| No calendar connected (B) | day number over short weekday ("16", "Wed") | Nothing coming up | Connect a calendar to see events | Settings > Online Accounts |
| Connected, nothing in 7 days (F) | a picture cut to the chosen shape | No events | for the next 7 days | Calendar at today |
| Accounts or events not read yet | calendar icon | Loading events… | none | Calendar at today |

- F is the Googlebook's own state (Desktop Tips app, 12-03 image): the same two lines, and a picture cut to the cookie
  in place of the countdown. Its picture is Google's artwork, so `lib/widgets/emptyBadge.js` draws our own: a parasol
  on a beach, in the widget's colors, with the same tones in light and dark.
- "Connected" means any enabled calendar besides GNOME's built-in Personal and Birthdays calendars, so online accounts,
  web calendars and extra local ones all count. The calendar server's `HasCalendars` can't tell: Personal always exists.
  `lib/widgets/calendarAccounts.js` watches Evolution Data Server's registry, shared with Contacts, so connecting
  an account updates the widget at once.
- The Shell never says that an empty calendar read finished, and reports no calendars until its service is up. A newly
  found calendar (sign-in, or an account just added) therefore shows "Loading events…" for 5 s before "No events".
- An event in the built-in calendar still shows normally without an account.
- The task pill, Recent and the action buttons are the same in every state. At a Glance is unchanged.
- Known limit: someone who uses only the built-in Personal calendar sees "Connect a calendar" in an empty week.
- Known limits, each corrects itself within seconds: an event shows late when the Shell's calendar service starts more
  than 5 s after the accounts are known ("No events" first), or for a Personal-only user at sign-in ("Nothing coming
  up" first); a second calendar added in an empty week gets no loading text; hiding the widget during the 5 s restarts them.
- Known limit of the probe: its no-scrolling check for the shape chooser assumes the six-column layout (work area 856 dp or wider).

## Rev 45 (2026-12-19): Calendar schedule keeps its normal size

User (screenshot of a tall schedule card): "It's way too big, also fix the scrollbar".

- Replaces Rev 23 item 6 for Calendar schedule only: the schedule no longer zooms with the card. At every span the
  header, heading, date dividers and chips keep their 2×2 sizes (56 dp header, 16 sp dividers, 14 sp chip text,
  12 dp side insets); a taller card shows more rows and a wider one wider chips, as line 514 says. The month view
  already worked this way. Today and the other widgets still scale per Rev 23.
- Scrollbars in widget lists (`.andromeda-widget-list-scroll`: Calendar schedule, Today, Recent files) use the card
  pill instead of the shared spread-shadow thumb: an 8 px bar with a 4 px track and a 6 px thumb with round ends
  and no shadow, 4 px clear of the rows and 4 px from the top and bottom of the list. The thumb is at least
  24 px long (not the shared 52 px), so a short Today list under Large Text can still be dragged.

## Rev 46 (2026-12-20): No boxes in the Notes list

User screenshot: a Notes list row read `Work - MIDS■4:30 PM■■ry) No tasks■■(…`. The excerpt (3 lines) uses soft line breaks
(U+2028) so Pango ellipsizes across the whole note. When a note has more lines than the excerpt shows, Pango merges the
rest into the last line and draws each U+2028 there with the font's box glyph (reproduced with Pango in gjs). Any typed
note longer than 3 lines showed it, not only Glint notes.
- The excerpt is cut the way checklist previews already are (`previewText()` in `lib/widgets/localWidget.js`, before:
  `checklistPreviewText`, now with a line count): lay the text out at the excerpt's width, keep the first two lines, end
  the third at its wrap boundary with `…`. It recuts from an idle on width, resource scale and style changes.
- Rich-text spans keep their offsets: only text after the cut is removed.
- Probe: a note with 8 short lines shows 3 lines in the Notes list, ends in `…`, and holds no U+2028 after the second
  line break, in the widgets lanes (1.667 and Large Text). Native ellipsizing is off for the excerpt: lines past
  the third are clipped, and `previewText()` shortens the last line until `…` fits, so a heading line can't merge lines.
- The cut removes whole graphemes (`Intl.Segmenter`), so a flag emoji or a conjunct is never split, and measures each
  candidate with its own spans. Known limit: in a very narrow excerpt with large CJK text, `…` can still wrap onto a
  clipped fourth line.
  In an excerpt narrower than about 100 px with Large Text, the cut text can reflow onto two lines (also before this rev).

## Rev 47 (2026-12-20): Notes list scrollbar above the rows

User (nested test): "the scrollbar is underneath the cards". `St.ScrollView` adds its content after its scrollbars, so
the opaque Notes list rows painted over the overlay scrollbar. `fadeNoteScroll()` (`lib/widgets/note.js`) raises the
bar above the content while it shows and back below when it fades (800 ms), so the invisible bar never takes clicks
meant for the rows; it is also non-reactive while hidden, so a click in the gap between rows can't page the list. Applies to the Notes list and the note body. Probe: with 6 filler notes the list scrolls; the bar is
last while shown, not last and transparent after 1 s.

## Rev 48 (2026-12-20): Widget polish from the user's nested look

Fixes and polish of existing widgets (no new feature; freeze holds).

1. **Picker "Set a location" works.** An unavailable Weather preview (Forecast, Weather) keeps its
   "Set a location" button, now reactive and focusable. Clicking it (or the preview card) closes the picker
   and opens GNOME Weather (`org.gnome.Weather.desktop`), where the user picks a location. If Weather isn't
   installed the button stays the disabled hint it was. It never adds the widget, never starts a drag on a
   hold, and the copy limit doesn't disable it. Accessible name "Weather: Set a location in Weather".
   Known limit: Weather installed while the picker is open shows the old disabled hint until the picker
   reopens (the preview cache keys on availability only). Supersedes the "disabled Set a location hint" wording above.
2. **Individual contact, no contact chosen.** The prompt reads "Choose a contact" in full: when no
   contact is set, the name label wraps to at most three lines (two at normal text size, no ellipsis), and the layout takes its
   height from the label's preferred height as today. A chosen contact's name stays one line with ellipsis.
3. **Favorite contacts, nothing chosen.** No scroll area and no scrollbar in the empty 4×1 card. The
   message ("Choose contacts to show here", "Loading contacts…" or "No address book available") shows as
   the card's title, one line with ellipsis, next to the existing add button, with the header centered
   vertically in the card; the add button opens the chooser as before.
4. **File collections: remove a collection.** The "Choose a folder" dialog lists one "Remove <name>"
   button per collection shown (the chosen folder and the four defaults). Removing the chosen folder clears
   `folder`; removing a default adds its id to the widget's `hidden` config list. When a default is hidden
   the dialog also offers "Restore default collections", which clears `hidden`. With every
   collection removed the card says "No collections. Choose a folder to add one." The chosen folder's
   button reads "Remove chosen folder <name>", so a chosen ~/Documents differs from the default Documents.
   `hidden` is a disposable setting for the copy-limit text check (`lib/desktopStore.js`).
   Item counts read "1 item" and "<n> items".
5. **Choose toggles dialog: checkboxes centered.** The check sits centered on its row and at the row's
   right padding (16 dp). Cause: the dialog-wide `.check-box { min-height: 48px }` rule and the empty
   label with 16 px spacing. The chooser's check sets `min-height: 0` inline and hides its empty label.

## Rev 49 (2026-12-20): A scrolled Notes list keeps its place

Any relayout of the Notes list widget (a note edit, delete or Undo rebuilding the rows, an image note
finishing loading) scrolled the list back to the top. Cause: the list's St.Widget used Clutter's
FixedLayout, which allocated the ScrollView at its natural height (page = whole list, so the value
clamped to 0) before `_allocateCollection` gave it its real box. The list container now uses
`CollectionLayout` (a FixedLayout subclass in `lib/widgets/noteViews.js`) whose `allocate` runs
`_allocateCollection` only, so the ScrollView is allocated once. Preferred sizes are unchanged. A
shorter list after a delete still clamps the value to the new end, as St does.
Probe: `widgets: a scrolled Notes list keeps its place when a note changes` (widgetsMore).
Known limit: an image note above the visible rows that finishes decoding while the list is scrolled
grows its row by the 96 dp strip, so the rows being read shift down once. It needs a scroll during
the decode (well under a second); reserving the strip while decoding would fix it if it is ever seen.

## Rev 50 (2026-12-22): Bigger resize handles

User, on a 4K monitor: "these drag handles needs to be bigger as they're hard to see". Of five drawn sizes
the user picked B, a 16 dp dot. This replaces the 8 dp size in spec 31 and the "existing paint" note for dark mode above.

- **Dot:** 16 dp circle, centered on the ring line at the middle of each edge, as before.
- **Outline:** 2 dp around the dot. Light: `onSurface` dot, white outline. Dark (and the stylesheet default):
  white dot, `#1b1c22` outline, so it shows on a pale wallpaper. The selection ring and its halo don't change.
- **Grab area:** 24 dp, centered on the dot. The handle actor is the transparent 24 dp target; the dot is its
  non-reactive child (`andromeda-desktop-resize-dot`). The handle keeps its class, edge class and signals.
- The dot and outline reach 6 dp past the widget's cell, inside the 8 dp card inset of a neighbor, so they
  never cover a neighbor's card. A neighbor stacked above may take the outermost 8 dp of the grab area.
- Applies at every scale through `unit()` for the allocation and CSS px for the paint.
- Checks: `tools/desktop-test.js` handle geometry (24 dp target, centered on the ring edge); probe `widgetHandles`
  at `PROBE_SCALE=1|1.6666667|2`: sizes, centers and picking for all four handles, then a press beside the dot that
  widens the clock by one column. The `widgets` step's own handle drag runs at the shell's current scale (1 when it runs alone).

## Rev 51 (2026-12-22): Removing a widget while its menu opens

A widget removed in the frame its menu opens logged `Gjs-CRITICAL ... already disposed` and a spurious allocation:
destroying the still-parented item laid it out again after its children were disposed (`_render` ->
`DesktopItem.vfunc_allocate`). `_render` already detaches items first on a scale or monitor change; every other place
that destroys a `DesktopItem` on its own now does the same: items no longer placed, items whose content changed,
`_changed(item)`, and finished or cleared removals. Disabling the feature destroys the whole layer and is unchanged.
Probe: `widgetRemoval` removes a widget through each path, with keyboard focus and while its menu opens.

## Rev 52 (2026-12-22): Widget probe timing

Three checks of the `widgets` step failed now and then on a busy machine. Each was reproduced; none is a widget bug:
- **Timer Reset** and the preset checks after it: the shell stalled between the probe's press and release, past the
  400 ms long press, so the click became a drag. The step now waits for a quiet main loop after the "Timer finished" banner.
- **Checklist Return:** checked before the key arrived. The item was saved right after. The step now polls.
- **Choose toggles checks:** measured before the rows had a layout, one frame early. The step now waits for their allocation.

Known limit: a real tap on a widget button also becomes a drag if the shell stalls for 400 ms while the button is held.

## Rev 53 (2026-12-22): Picker probe timing

Two more checks of the `widgets` step failed once each, in the same slow run:
- **Long press lifts Forecast:** the probe allowed 4 s. A forced 4.5 s stall during the lift gives the same failure, and
  the preview lifts within 0.6 s after the stall. Without a forced stall, 40 of 40 holds in fresh shells lifted in under 1 s.
  The original run did not record its stalls, so this is the likely cause, not a proven one. The step now allows 15 s and
  records whether the drag had started, which tells a refused drag from a slow one.
- **Opposite arrow returns to the first preview:** took 3.3 s against a 1 s limit. Both arrow checks now allow 5 s.
