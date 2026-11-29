# 47 Layout picker (user request 2026-11-13)

User: "https://github.com/ubuntu/Tiling-Assistant I'd like something like this integrated in
Andromeda. Because our top bar is transparent without windows, it needs to slide from the very
top, on top of the top bar. This also needs to handle apps with exclusive full screen to
prevent performance drops." Scope chosen by the user: **the layout picker only** (no snap
assist popup, no tile groups, no keyboard tiling; keyboard/auto tiling stays declined, see
spec 21's history). Fast track: no probes; unit tests, lint, imports, schema only.

Reference behavior: Tiling Assistant v56 `src/extension/layoutPicker.js` +
`moveHandler.js` (installed locally at
`~/.local/share/gnome-shell/extensions/tiling-assistant@leleat-on-github`). Behavior only:
it is GPL-2.0, so write our own code and draw our own glyphs; copy no code or SVGs.

## What it is
While the user drags a window by its title bar (pointer move grab), a small sheet peeks down
from the very top edge of the pointer's monitor, **over the top bar**. Moving the pointer onto
it slides it fully into view. It holds four targets; dropping the window on one tiles it:

| Target (left to right) | Split by pointer position inside the target | Result |
|---|---|---|
| Side by side | left half / right half | left or right half of the work area |
| Stacked | top half / bottom half | top or bottom half of the work area |
| Quarters | the four quadrants | that quarter |
| Full | whole target | maximize |

The hovered part of the target is filled (`primary`) and the rest outlined, and the stock tile
preview shows the resulting rect on the screen. Leaving the sheet returns to the peek state and
to normal behavior (spec 21 corners, Mutter's edge half tiling and top-edge maximize).

## Placement and motion
- Parent: `Main.layoutManager.uiGroup`, kept directly above `Main.layoutManager.panelBox`
  (re-stack on each show), so it paints over the top bar and the windows. It is NOT chrome
  (`addChrome`/`addTopChrome`): it never affects struts, input regions or fullscreen tracking.
- Horizontally centered on the pointer's monitor (`Main.layoutManager.monitors[i]`), its top at
  `monitor.y`; it moves with `translation_y`. Hidden: fully above the monitor. Peek: the
  bottom 10 px showing. Shown: fully visible with a 12 px gap below the monitor's top edge.
- Ease between states with `easeActor` (`lib/motion.js`), 250 ms `EMPHASIZED_DECELERATE` in,
  200 ms out; honor `enable_animations` / reduced motion (jump to the state).
- Shown zone: the pointer is within the sheet's width and between the monitor's top edge
  (where a drag pushes the pointer) and the shown sheet's bottom (computed from our own stored
  geometry, not from `get_transformed_position()` or `get_allocation_box()`); while shown,
  hovered-target hit tests use the target actors' `allocation` boxes plus the sheet's stored
  position.

## Look (Andromeda, Material 3)
- Sheet: the same surface family as the desk switcher (spec 42) / OSD: radius 28, padding 8,
  spacing 8, opaque `surfaceContainer` fill from `dynamicColor.js` (light/dark/dynamic), one
  `lib/softShadow.js` shadow (no blurred `box-shadow`, AGENTS.md), no blur (spec 40 Rev 2).
- Targets: 56 × 40 px, radius 12, `surfaceContainerHigh` idle, `surfaceContainerHighest`
  hover. Each target draws its own layout glyph (a 36 × 24 rounded frame split into the panes
  above): an `St.Widget` with child pane widgets (CSS borders/fills), no SVG files needed.
  Panes: 2 px `onSurfaceVariant` outline idle, the hovered pane filled `primary`.
- Classes prefixed `andromeda-layout-picker`.

## Exclusive fullscreen (performance)
Nothing of the picker may exist in the scene graph when it isn't needed, so Mutter can keep
unredirecting / direct-scanning-out fullscreen games:
- The actor is created lazily on the first qualifying drag and is `visible = false` (not just
  opacity 0) whenever no drag shows it; after the hide transition ends set `visible = false`.
- Never show it (not even peek) when the pointer's monitor `inFullscreen` is true, or when the
  dragged window is fullscreen. If the monitor becomes fullscreen mid-drag, hide immediately.
- No signals, laters, timeouts or pointer tracking outside a move grab; the per-drag pointer
  tracking is spec 21's existing one (`_queuePointer`/`_updatePointer`), not a second tracker.
  Disconnect everything at `grab-op-end`.

## Integration with spec 21 (`features/windowTiling.js`)
Same feature, same move-grab qualification (pointer `Meta.GrabOp.MOVING`, normal resizable
window), same pointer tracking, preview and drop path:
- In `_updatePointer`: if the picker is shown and a target part is hovered, that rect wins over
  the corner zones and over Mutter's half/maximize previews (extend the existing
  `_showTilePreview` override); otherwise current spec 21 behavior.
- On `grab-op-end` with a picker target: as for quarters, remember the floating rect, let Mutter
  finish, then in a `BEFORE_REDRAW` later untile/unmaximize and apply the rect with the existing
  300 ms resize animation. Left/right halves: use Mutter's own half tiling if a clean API exists
  (as the window menu's tile buttons do, spec 40), else the rect path. Maximize:
  `window.maximize()`. Top/bottom halves and quarters: the rect path, tracked like quarters so
  dragging out restores the floating size (spec 21 "Dragging a quarter-tiled window out").
- Generalize the existing quarter rect helper to halves (right/bottom take the odd pixel).

## Setting
`window-tiling-layout-picker` (b, default true), **no prefs row** ("Simpler preferences":
Quarter tiling has no row either). When false, none of this runs.

## enable()/disable()
Destroy the picker actor, cancel its transitions, and leave no handlers; patched methods fall
back to the original once off (AGENTS.md). Feature modes stay `['user']`.

## Tests (no probe)
Extend the window-tiling unit test (or add `tools/layout-picker-test.js`, node or gjs like its
neighbors) for: target/part hit testing → rect (each of the 9 results, odd pixel), states
hidden/peek/shown from pointer y, never shown on a fullscreen monitor or for a fullscreen
window, `visible=false` after hide, no handlers outside a grab, setting false = inert, and
cleanup on disable. Lint, `tools/check-imports.py`, schema dry-run.

## Rev 1 (2026-11-13): float under the top bar, bigger, shadow fades out
User: "make the bar float lower, underneath the top. The bar also needs to be bigger. After I
let go of the window and the bar goes up, the shadow blips out of existence instead of
smoothing out. Make the shadow fade out." and "Float lower when the window is close enough".
- **Peek is unchanged**: bottom 10 px showing at the monitor's very top, over the top bar.
- **Shown floats under the top bar**: when the dragged window's pointer is close enough (the
  existing shown zone: within the sheet's width, from the monitor top down to the shown
  sheet's bottom), the sheet slides down to rest 8 px below the monitor's top inset.
  The inset is `Main.layoutManager.getWorkAreaForMonitor(i).y - monitor.y` (the top bar's
  height on the primary monitor, 0 on others), passed into `pickerGeometry(monitor, scale,
  topInset)`; `shownY = monitor.y + topInset + 8 * scale`. Still stacked above `panelBox`
  (it slides over the bar on the way down), origin and hidden/peek positions as before.
- **Bigger** (about 1.5×): sheet 386 × 80 (padding 10, spacing 10, radius 40), targets 84 × 60
  radius 18, glyph 54 × 36 with panes 25 wide / 16 tall and a 4 px gap (offsets 29 / 20),
  pane border stays 2 px. All × scale as before.
- **Shadow fades**: the soft shadow sits below the sheet, so after the hide slide the sheet is
  gone but its shadow showed until `visible = false` cut it. Ease `opacity` together with
  `translation_y`: hidden → 0, peek/shown → 255, same duration and curve; entering from hidden
  starts at opacity 0. Immediate/reduced-motion sets both directly. (`SoftShadowEffect`
  multiplies by `get_paint_opacity()`, so the shadow fades with the sheet.)

## Rev 2 (2026-11-14): a preferences row to turn it off
User: "Add a toggle to disable the tiling assistant popup". This supersedes "no prefs row" in
Setting above; the key, its default (`true`) and the code that reads it stay as they are.
- `prefsPages.js`, Appearance page, "Desktop layout" group: a new first row
  `this._switch(settings, 'window-tiling-layout-picker', 'Layout picker',
  'Drop a dragged window on a layout at the top of the screen')`, before Web search engine.
- No `extension.js` change: the feature already rereads the key on every pointer update of a
  move grab, so turning it off mid-drag hides the sheet and turning it on takes effect from the
  next drag. Quarter tiling keeps no row, so the feature (gated on `window-tiling-quarters`)
  stays on and the picker follows its own key.
- Static checks only: lint, `tools/check-imports.py`, schema dry-run, and a headless prefs check
  on a memory backend if one already covers the Appearance page.
