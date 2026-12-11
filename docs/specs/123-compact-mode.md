# 123 Compact mode (smaller bars for small screens)

## Goal

On a 1280×800 or 1366×768 screen, Andromeda's two bars take 92 dp (36 dp top bar + 56 dp taskbar), 11.5% of the
height. The user asked for a compact mode "similar to Windows 10 compact style" (Windows 10's "Use small taskbar
buttons" takes its taskbar from 40 to 30 px and its icons from 24 to 16 px), then picked option **A** on
2026-12-09: keep the Googlebook layout and tighten it. Option B (one Windows-style bar, no top bar) was **cut**;
don't build it.

Compact mode is a 28 dp top bar and a 36 dp taskbar: 64 dp together, 28 dp more height for windows than today.

Mockups (canvas "Andromeda compact mode"): https://claude.ai/artifact/Kix2SnkHrqV4DFdtXPHyvN, boards
**Smaller still · light** and **Smaller still · dark**. The 12-08 boards on the same canvas (32 dp top bar, 48 dp
taskbar) are superseded by this spec. The crowded "nine windows" close-up on the boards predates the decision
below: under spec 38 Rev 4's fit rule that row drops to icons only. Where the boards and this spec differ, the spec
wins.

The window labels shown on the boards are the existing **Show window titles** setting (spec 38 Rev 4 C, Rev 5,
Rev 6; key `taskbar-window-titles`, default false). The user confirmed it stays a separate toggle, **off by
default**. This spec only gives labeled buttons their compact sizes.

## Decision: no automatic shrink when the taskbar fills (2026-12-09)

The user asked whether the taskbar should drop to compact on its own when it fills. **No.** Compact follows the
screen and the setting only. When the row fills, the existing cascade stays: window titles drop to one icon per app
(spec 38 Rev 4 C, with its hysteresis), then the overflow button takes the rest.

Why:
- **Shrinking the bar changes the work area.** Every maximized, snapped and tiled window would resize, desktop
  widgets and icons would move, and apps would reflow their content, all because a window opened. Closing that
  window would undo it. Today's cascade changes only what is inside the bar.
- **It would flip back and forth.** A compact row has room again, so the bar wants to grow back. Holding it needs a
  second hysteresis on top of the labeled/combined one, and the bar would still change size during normal use.
- **Compact is one mode for both bars.** Shrinking the top bar because the taskbar is full makes no sense, and a
  half-compact desktop (a compact taskbar under a full top bar) is a look nobody picked.
- **Windows and ChromeOS don't do it either.** Windows 10 keeps its button size and overflows; the ChromeOS shelf
  scrolls.
- **There's a better way to fit more icons.** Someone who keeps the taskbar full can pick Compact in the Bar size
  row. Its 36 dp pitch fits 78% more icons than the 64 dp pitch.

## When it is on

- New key `bar-size` (s, choices `auto`, `normal`, `compact`, default `auto`). Summary "Bar size"; description
  "Compact makes the top bar and taskbar shorter. Automatic uses compact on screens 800 pixels tall or less."
- **Automatic** is decided **per monitor** from the monitor's logical height (`monitor.height`, already in
  logical px): compact when it is **800 or less**. Use the monitor's height, never the work area, which depends on
  the bar size. Examples: 1280×800 at 1 and 1920×1080 at 1.5 (720) are compact; 2560×1600 at 2 (800) is compact;
  2560×1600 at 1.667 (960, the user's laptop) and 1920×1080 at 1 are normal.
- **Normal** and **Compact** apply to every monitor.
- Put the rule in a pure helper, e.g. `barSizeFor(setting, monitor)` → `'normal' | 'compact'` in a new
  `lib/barSize.js`, with a unit test covering the examples above.
- Changing the key, `monitors-changed` and `notify::scale-factor` re-decide the size and rebuild the bars through
  the taskbar's existing `_rebuild()` path. No new rebuild path, and no stale laters or handlers survive. An open
  drawer, menu or preview closes first, as on a `taskbar-position` change.
- No migration (no installs other than the user's before Public Beta 1).

## Sizes

All values are dp (logical px) at text scale 1. "Today" is unchanged; compact is new.

| Part | Today | Compact |
|---|---|---|
| Top bar minimum height | 36 | **28** |
| Top bar highlight (pill) | 24 (1.636em, 6 px borders) | **20** (4 px borders) |
| Top bar text | panel font (11pt) | **13px** |
| Top bar status icons | 16 | 16 (unchanged) |
| Taskbar thickness (`BAR_HEIGHT`) | 56 | **36** |
| App button | 48 | **32** |
| App icon plate | 40 | **28** |
| App pitch (`APP_PITCH`, drop gap) | 64 | **36** |
| Launcher pill | 68 × 40 | **48 × 28** |
| Phone pill | 48 × 40 | **32 × 28** |
| Divider | 3 × 21 | **2 × 16** |
| Side-bar launcher pill (derived like today's 36 × 62) | 36 × 62 | **26 × 46** |
| Window-title button (labels on) | 48 tall, padding 0 16 0 4, 10 gap, 14px | **32** tall, padding 0 12 0 2, **6** gap, **13px** |
| Window-title max width | ~160 dp at default text (em) | same em rule at 13px |
| Running line | 12 × 2, 2 dp above the bar edge | same |
| Plate position in the button | centered | at the button's inner end (2 dp from the bar's inner edge) |

## Behavior

### A. Size plumbing (no visible change)
- Replace the fixed taskbar constants (`BAR_HEIGHT` in `lib/taskbarGeometry.js`; `APP_ICON_SIZE`,
  `APP_BUTTON_SIZE`, `APP_PITCH`, `ROW_START`, `SIDE_LAUNCHER_HEIGHT`, the divider widths and any other size in
  `features/taskbar.js`) with a per-bar size table: two frozen objects in `lib/taskbarGeometry.js`, `NORMAL` with
  today's values and `COMPACT` with the table above. Each bar reads its monitor's table once when it's built.
- Every user of these values goes through the bar's table: thickness, struts and work area, `barRestingRect`,
  `edgeHitZones`, overflow capacity (`_rowBudget()`), drop gaps, icon bounds and minimize targets,
  `taskbarDotGeometry`, `taskbarNumberGeometry`, notification dot and glow, the plate's shadow radius,
  auto-hide and fullscreen slides, the drawer's bottom anchor and the previews' and menus' offsets from the bar.
  Nothing else may hard-code 56, 48, 40 or 64 for the taskbar. Grep for them.
- Sizes the taskbar already sets inline are built from the bar's table, so the table is the single source for
  them. Sizes that live in stylesheet.css get compact values under an `.andromeda-taskbar-compact` class on the bar,
  set at build time. One property comes from one place, never both. Sizes set from JS stay multiplied by
  `scale_factor` (AGENTS.md); write CSS sizes in logical px.
- Part A lands with only `NORMAL` in use. Unit tests (tools/taskbar-*-test.js) pass unchanged; add a test that
  each geometry helper gives today's numbers for `NORMAL`.

### B. Compact top bar
- On a compact monitor, add `andromeda-compact` to that monitor's top bar: `#panel` on the primary,
  `.andromeda-secondary-bar` on the others (spec 84). Lock screen (unlock-dialog) follows the same setting and rule.
  The login screen (gdm) uses Automatic, since it can't read the user's choice.
- Compact rules: bar `min-height: 28px`; highlights `min-height: 1.538em` (20 px at 13px) with 4 px top and bottom
  borders instead of 6; panel text `font-size: 13px`; status icons stay 16 px (`icon-size` in em at 13px); the
  status pills' highlight 28 × 20 instead of 34 × 24; the media pill 40 × 20.
- Spec 120 still holds: the highlight is in em, so Large Text grows the highlight and the bar
  (text scale 1.25 → 20 × 1.25 + 8 = 33 dp). Everything placed from the bar's height already follows it (spec 120
  item 3); check it again at 28.
- The clock, date, weather and desk pill keep their order and spacing rules; only the sizes above change.

### C. Compact taskbar
- On a compact monitor, the taskbar uses `COMPACT` and `.andromeda-taskbar-compact`: the table above for bottom
  and side bars. On a side bar the thickness is 36 and the launcher and phone pills turn as they do today.
- Hover/pressed fills, focus rings, the icon-shape plates (spec 102), notification dots (spec 85), shortcut
  numbers (spec 110), the desk pill (spec 108, 28 tall like the launcher pill) and the overflow button all take the
  compact sizes. A ring or badge drawn around the plate scales with the plate.
- Window titles on (spec 38 Rev 4–6): same model, order, fit rule, hysteresis, drag squeeze and desk scope; only
  the sizes in the table change. Rev 5 still holds: the running line sits as far from the bar edge as on an
  icon-only button, clear of the 28 dp plate. A centered 28 dp plate in a 32 dp button on a 36 dp bar would end
  exactly where the line starts, so in compact the plate sits at the button's inner end (toward the top on a bottom
  bar, away from the screen edge on a side bar): 2 dp of clearance. Minimize targets, dots, glow, rings and the
  drop ghost follow the plate. Rev 6's active and inactive styles are unchanged.
- Fill: unchanged (see Decision). The bar never changes size because of how many apps or windows it holds.

### D. Preferences and checks
- Prefs: a combo row **Bar size** (Automatic / Normal / Compact) in the Home screen page's Taskbar group, after
  Taskbar position. Subtitle: "Compact makes the top bar and taskbar shorter. Automatic uses it on screens 800
  pixels tall or less." `lib/settingsIndex.js` entry with keywords `compact, small, size, height, taskbar, top
  bar, dense`. Not in the taskbar's right-click menu.
- Schema: the new key in `schemas/org.gnome.shell.extensions.andromeda.gschema.xml`; check with
  `glib-compile-schemas --strict --dry-run schemas/`.
- Probe steps (add to `tools/probe/coverage.json`):
  - `PROBE_SCALE=1 MONITOR=1280x800`: Automatic gives a 28 dp top bar and a 36 dp taskbar; a maximized window's top
    edge equals the top bar's bottom and its bottom edge equals the taskbar's top.
  - `PROBE_SCALE=1.6666667 MONITOR=2560x1600`: Automatic gives normal bars, pixel-identical to master. Compact
    forced gives compact bars. `PROBE_SCALE=2 MONITOR=2560x1600`: Automatic gives compact (800).
  - Flip `bar-size` normal → compact → auto at runtime with the drawer open: it closes, the bars rebuild, and there
    are no CRITICALs, no "Can't update stage views" and no leaked handlers.
  - Window titles on, compact: 3 labeled windows, then enough to combine, then overflow; the running line gap
    matches icon-only (±1 px); minimize targets on the 28 dp plate.
  - Side bars left and right in compact; RTL bottom bar; Large Text 1.25 and 1.5; lock (unlock-dialog) mode.
- Shots compared against the boards Smaller still · light and · dark (icons only and with window labels).

## Parts

One commit each: **A** size plumbing (no visible change), **B** the `bar-size` key, `lib/barSize.js` and the
compact top bar, **C** compact taskbar, **D** prefs row, settings search entry and probes. The key lands in B so
B and C are checked with the real setting.

## Not in this spec

- Automatic compact because the taskbar is full (decided against, above).
- Option B, a single Windows-style bar (cut by the user).
- Changing the window-title fit rule, or turning window titles on by default.
