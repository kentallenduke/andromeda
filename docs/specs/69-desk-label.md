# 69: Desk label in the top bar

> **Removed 2026-12-15 (spec 108 Rev 5):** the label in the top bar and its setting are gone. Only the desk menu (Rev 1, Rev 6 and the
> later menu revisions) remains, opened from the taskbar pill.

User request (2026-11-16), after the "Desk button" boards on the mockup canvas (page "Desk button",
boards **DeskTopBarOptions** option A and **DeskTopBarPopup**): ChromeOS's shelf desk button (the
current desk's name with previous/next arrows; clicking the name lists every desk), placed on the
top bar after the clock instead of on the taskbar. "Lets try it with an easy ability to revert. Add a
toggle to enable GNOME default or label."

Why the top bar (decided with the user): top-bar buttons span the bar to the screen edge, so the
pointer can be thrown at them; the left side holds only the clock, while the taskbar already fills
up and overflows; it replaces GNOME's own desk indicator (the Activities dots) next to the hot corner
that opens the overview; it stays visible when the taskbar hides or sits on a side.

## Setting
- New key `desk-label-enabled` (b, default `true`) in `schemas/`, row **Desk label** in Top Bar >
  Bar, right after Clock on the left, subtitle "The current desk's name with arrows, instead of
  GNOME's desk dots". Works live both ways.
- The label needs Desks (`desks-enabled`): with Desks off the row is insensitive (subtitle unchanged)
  and the top bar shows GNOME's Activities button, as with the key off.
- **Off = stock, exactly**: the Activities button with its workspace dots is back where it was, with its
  click, hot-corner and keyboard behavior, and none of our actors remain.

## Feature
`features/deskLabel.js`, `DeskLabelFeature`, registered in `extension.js` as `desk-label`, modes
`['user']` only. Lock and login screens keep whatever they show today.

### Placement
- Hide `Main.panel.statusArea.activities` (`container.visible = false`; restore on disable) and add
  our `PanelMenu.Button` (`andromeda-desk-label`) to `Main.panel._leftBox` at the Activities
  container's index, so with Clock on the left (spec 05/clockPosition, index 0) it reads
  `9:30 Mon, Nov 16 · Work`. Clock on the left off: it sits where Activities was. Re-place it on the
  panel's session-mode `updated`, as `clockPosition.js` does, without fighting it.
- The hot corner, Super and the overview are unchanged (they don't depend on the Activities button).
- Primary monitor's top bar only (that is the only top bar).

### Look (board DeskTopBarOptions, option A)
- A panel button, so it gets the bar's 36 dp height with the 6 px transparent top/bottom borders and
  paints a **24 dp pill** (spec 06 Rev 12g), radius 12. Fill `onSurface`-on-bar at 14 % over a dark
  bar (`#ffffff` 0.14), 8 % black over the light status bar (`.chromeos-status-bar-light`, the
  existing class); text white or black to match the bar, 12 px, weight 600 (Large Text scales it).
- Open (menu shown): the existing pressed-pill rules (`chromeos-pressed-pill`, `:checked`) fill it
  with `primary`/`onPrimary`, like the clock and Quick Settings. Add no new rule if those already match
  a `.panel-button:checked`.
- **Name**: the current desk's shown name (Desks' `getName`, `Desk N` default), one line, ellipsized
  at **120 px** (logical, scaled as CSS px), 8 px side padding at rest.
- **Arrows on hover**: while the pointer is over the button (`track_hover`/`hover`), a previous
  arrow before the name and a next arrow after it appear (14 px chevrons, `pan-start-symbolic` /
  `pan-end-symbolic` flipped in RTL, inside 20 px circles, 2 px pill padding, name padding 4 px);
  they fade in over 150 ms and out over 100 ms. The pill's width changes at once, without animating.
  The arrow toward a missing desk (first/last) is at 38 % opacity and does nothing. A hovered arrow gets a
  `#ffffff` 0.18 / black 0.10 circle. While the menu is open the arrows stay hidden.
- Tooltip on a hovered arrow after 500 ms (the shell's usual): "Switch to <name>". The full name
  as the tooltip on the name only when it is ellipsized.

### Behavior
- **Arrows**: switch one desk with Desks' `switchDesk(±1)` (Rev 28 motion, bounce at the ends is NOT
  played from here: a disabled arrow does nothing). Mirrored in RTL (the left arrow is "next").
- **Hit areas span the whole bar height**: a press anywhere in the button's 36 dp column, the 6 px
  borders and the top screen edge included, goes to the arrow whose x-range it falls in (each
  arrow's x-range is its circle plus half of the 2 px gap), else to the name. Route by x in the
  button's own `event` handler, not by nested reactive children only.
- **Scroll** on the button switches one desk per notch: discrete UP/LEFT = previous, DOWN/RIGHT =
  next (mirrored in RTL for LEFT/RIGHT); smooth scroll accumulates its deltas and switches at each
  whole 1.0, resetting on scroll stop. No bounce at the ends.
- **Name click / Enter / Space**: opens the menu. **Keyboard**: the button is focusable in the panel's
  keynav order; Left/Right on the focused (closed) button switch desks like the arrows.
- Accessible name `"<name>, desk <i> of <n>"`, updated with the label.
- Updates (name, arrows' enabled state, accessible name) on `active-workspace-changed`,
  `workspace-added/removed`, `workspaces-reordered`, `changed::workspace-names`, and `notify::n-workspaces`.
  Coalesce these into one idle. Nothing polls, and nothing is sized from allocation signals.

### Menu (board DeskTopBarPopup)
- The PanelMenu's menu opens **below** the chip, start-aligned with it, and holds one row of
  **desk cards**: reuse spec 42's `DeskSheet` from `features/deskSwitcher.js` (export it or move it to
  `lib/` and import it from both; the desk switcher must keep working unchanged). Each card is a live
  desk thumbnail at 136 x 85 dp, radius 16, with its name pill under it. The current desk gets the
  3 px `primary` ring and the filled name pill, as in the switcher sheet.
- After the last desk, a **New desk** card of the same size: `primaryContainer` fill, 24 px
  `list-add-symbolic` in `onPrimaryContainer`, label "New desk" under it. Click: Desks' `addDesk()`,
  then switch to it and close the menu. Insensitive (38 %) at 16 desks (spec 12 Rev 20), with the tooltip
  "16 desks is the limit".
- The sheet uses the menu look of the other top-bar popups (Andromeda's card menus: `surfaceContainer`,
  radius 28, padding 12/12/10, shared card shadow via the existing helpers), not a new style.
- Click a desk card: switch to it (Rev 28 motion) and close the menu. Keyboard: Left/Right move
  focus between cards (and New desk), Enter/Space activate, Escape closes and returns focus to the chip.
- More desks than fit in the monitor's width minus 16 dp on each side: the row scrolls horizontally
  (an `St.ScrollView`, no scrollbars, wheel scrolls it), and the current desk is scrolled into view on open.
- Thumbnails are built when the menu opens and destroyed when it closes. While it is closed,
  nothing of the sheet exists.

### Display scale
Holds at 1, 1.667 (2560x1600) and 2 and with Large Text: CSS px for every size, the card size from
the existing DeskSheet math, the 120 px cap in CSS (`max-width`), never a JS constant without
`scale_factor`.

## Cleanup (disable / key off / desks off)
Destroy the button (menu, sheet, tooltip, idle source), disconnect everything, show the Activities
container again at its original index. Toggling the key or `desks-enabled` while the menu is open
closes it first.

## Testing
Probe step `deskLabel` (`tools/probe/probe-ext/extension.js`, whitelisted for PROBE_STEPS):
1. Key on, Desks on, 3 desks named A, B, C, active B: Activities hidden; our button in the left box
   right after the date menu; label "B"; accessible name "B, desk 2 of 3".
2. Hover: both arrows visible. Click next: active C, label "C", next arrow insensitive. A press at
   y = 0 (top edge) over the previous arrow's x switches back to B.
3. Scroll down once: next desk. Smooth scroll of +0.5 twice: one switch.
4. Click the name: menu open, 3 desk cards + New desk, the current one has the ring. Click card A:
   active A, menu closed. Open again, New desk: 4 desks, active desk 4.
5. Rename desk 1 via `workspace-names`: the label follows within one idle.
6. Key off: Activities visible at its original index, no `andromeda-desk-label` actor anywhere. Key on
   again: back. `desks-enabled` off: the same as key off.
7. A 40-character name: the label's width is at most 120 * scale + paddings.
8. No JS ERROR / CRITICAL / "Can't update stage views"; no GLib source left after disable.
Run at PROBE_SCALE=1, 1.6666667 (MONITOR=2560x1600) and 2, dark and light, and once with
text-scaling-factor 1.5 (PROBE_STEPS=largeText style). Screenshots: `desk-label-rest.png`,
`desk-label-hover.png`, `desk-label-menu.png`, compared against the boards.

## *Rev 1* The popup edits desks: drag to reorder, rename, combine, close; ChromeOS New desk pill (user request 2026-11-16)
User: "For the virtual desk popup, allow dragging and moving the desks, along with renaming and
combining. For new virtual desk, use the ChromeOS styling" — their image is ChromeOS's expanded desk
bar button: a tall pill as high as the desk previews, filled with the accent, a white `+` centered.

These interactions belong to the desk label's popup only. Spec 42's switcher sheet (the transient popup
on a desk switch) stays display-only: make them opt-in on the shared `DeskSheet` (e.g. an `editable`
option), off by default.

### New desk pill (replaces the New desk card above)
- One `St.Button` after the last card, as tall as a card (85 dp), **40 dp** wide, radius 20 (a full
  pill), fill `primary`, a 24 px `list-add-symbolic` in `onPrimary`, no label under it; hover and
  pressed layers `onPrimary` at 8 % / 12 %; keyboard focus ring as the cards'. Vertically aligned with
  the cards (not with the name pills). Accessible name and tooltip "New desk".
- **Dynamic color** (user, 2026-11-16: "the new virtual desk button should be dynamic themed as well"):
  `primary`, `onPrimary` and the state layers come from `features/dynamicColor.js` (the wallpaper
  palette, both schemes, updated live on a wallpaper or scheme change) with a rule like the strip's
  close and merge. `stylesheet.css` holds only the static fallback (`#596400` / white), and the dynamic
  rule must win over it (stylesheet order, see the dynamic-color test). Add the class to
  `tools/dynamic-color-test.js`.
- Click: `addDesk()`, the new card appears at the end (fades in 150 ms), the menu stays open and the new
  desk's name field opens empty for typing (spec 12's New desk rename flow); Enter or focus loss
  commits (empty = default `Desk N`). It does not switch desks. At 16 desks the pill is insensitive (38 %),
  with the tooltip "16 desks is the limit".

### Hover buttons (same as the overview strip, spec 63 Rev 1)
- On the hovered card, top-right corner, 4 dp inside: the **close** (20 dp `primary` circle, white
  12 px `window-close-symbolic`, "Close desk and windows", `removeDesk(index)`) and the **merge** 4 dp
  before it (`desk-merge-symbolic`, "Combine with <neighbor name>", `combineDesk(index)`, only when the desk
  has windows). Neither shows with one desk. Mirrored in RTL. Same fades (300 ms in, 133 ms out).
- After a merge or close, the card leaves (0.75 scale and fade, 160 ms) and the others slide together
  (200 ms). The menu stays open. If the active desk went away, the ring moves to the new active desk.

### Rename
- Click a card's name pill: it turns into an inline field in place (radius 8, 2 dp `primary` border,
  the full name, cursor at the end). Enter or focus loss commits through Desks' `renameDesk`, Escape
  reverts, empty = the default name, max one line. F2 on a focused card does the same. While a field is
  open, typing never reaches anything else, and the menu doesn't close on Enter/Escape (Escape cancels the
  rename first, a second Escape closes the menu).
- Follow AGENTS.md: keep the entry `editable = false` until it has key focus.

### Drag to reorder (spec 63 Rev 1's rules, in the popup's row)
- Press on a card (not on its name, close or merge, nor on the New desk pill) and move past the drag
  threshold (`St.Settings.get().drag_threshold` times the scale factor, as spec 63) to start a drag; a
  press and release without passing it still switches to that desk and closes the menu.
- Lift: the card scales to 1.08 around its center in 150 ms and is drawn above the others; its name rides
  with it; hover buttons hide; the current-desk ring stays on its card.
- It follows the pointer horizontally only, clamped between the first and last card centers, with a
  direct `translation_x` per motion event. A neighbor slides into the gap when the dragged card's center
  crosses the neighbor's center (200 ms, retargeted from its current position, never restarted).
- Drop: the card eases into the gap (200 ms, scale back to 1), then the desk moves with Desks'
  `reorderDesk(from, to)` (names travel, spec 63). No desk switch; the active desk stays active. The
  sheet's rebuild after `workspaces-reordered` must not jump: keep the cards in place (FLIP from where they
  are drawn) or reorder the existing card actors instead of rebuilding them.
- Cancel (Escape, a second button, the menu closing, the desk count changing, a desk switch): everything
  eases back (200 ms), nothing is committed.
- The drag holds its own `global.stage.grab` on the row for its lifetime. The menu must not close while
  the pointer is outside it during the drag, and a release outside the menu still drops.
- The row scrolls (more desks than fit): while the dragged card touches an end of the visible row and
  more desks lie beyond, the row scrolls one card per 300 ms (200 ms ease), as spec 12 Rev 21. It stops as
  soon as the card moves off the end.
- Keyboard: Ctrl+Left / Ctrl+Right on a focused card moves its desk one place (mirrored in RTL), focus
  stays on it.

### Motion
The overview's cubic-bezier(0.2, 0, 0, 1) for every ease. With animations off or reduced motion every step is
instant.

### Testing (adds to the deskLabel probe step)
9. Open the popup: the New desk pill is 40 x 85 dp (times scale) and `primary`; no New desk label. Click it:
   4 desks, the menu still open, the new card's name field focused and empty; type "Z" and Enter: desk 4 is "Z";
   active desk unchanged.
10. Hover card C (with a window): merge + close visible; merge → 2 desks... (as spec 63 Rev 1 test 2), the
    menu stays open.
11. Click B's name, type "Bee", Enter: the label and `workspace-names` read "Bee".
12. Drag A past B's center: B slides; drop: order B, A, C; names travel; no desk switch; the menu stays open.
    Escape mid-drag: nothing changes, scale back to 1.
13. A plain click on a card still switches and closes the menu. Spec 42's switcher sheet shows no hover
    buttons and doesn't drag.

## *Rev 2* Match board DeskTopBarOptions A (user report 2026-11-16)
User: "the desk button doesn't look like the mockup", then chose to keep the top bar and match board A.
Seen in a nested shell at 2560x1600 x 1.667, dark and light, against boards DeskTopBarOptions (A) and
DeskTopBarPopup:
- **Chip at rest is too narrow.** Board A: the chip has 4 px padding and the name 8 px, so the name sits
  **12 px** from each end. Today: 0 + 8 = 8 px. Give the rest state 4 px chip padding (`-natural-hpadding`
  / `-minimum-hpadding: 4px` on `.andromeda-desk-label`, or the content's padding). The hover state stays
  as drawn (2 px chip padding, 4 px name padding, 20 px arrows), so the name's ends move by 8 px when the
  arrows appear, as on the board.
- **Chip while the popup is open:** board DeskTopBarPopup draws it with **12 px** padding each side
  (`primary`/`onPrimary`), the same width as at rest. Keep the rest width when the menu opens (no width
  jump), only the fill changes.
- **Current desk's name pill in the popup:** the board fills it (`#45472f` dark on `#2a2b20` panel,
  `#e4e7c9` light on `#c8cba6`) and sets it in **600** weight; the others 500 on no fill. Today, in dark,
  the fill is almost the same as the menu background (it uses the switcher OSD's `tile` color) and the
  weight doesn't visibly change. In the desk label menu, the current name pill uses `secondaryContainer`
  with `onSecondaryContainer` text (dynamic color, both schemes; in light the secondary palette's tone 80 instead, since tone-90 secondaryContainer is only ~1.1:1 against the menu; static fallback `#45472f` dark, `#c8cba6` light), and
  weight 600 must take effect (check that the `:active` rule actually matches the label that is shown, and
  that no later rule resets `font-weight`). Spec 42's switcher sheet keeps its own look.
- Nothing else changes (hover arrows, behavior, menu geometry).
- **Probe:** at rest the name label's x-offset inside the chip is 12 px x scale (+-1); opening the menu
  doesn't change the chip's width (+-1 px); in the menu, the current desk's name pill background differs from
  the menu background by a contrast ratio >= 1.25 in both schemes (the pill is a `tile`, like the Quick Settings tiles, ~1.3:1), and its font weight is 600 (theme node).
  Scales 1, 1.667, 2, dark and light.

## *Rev 3* ChromeOS's desk button layout (user report 2026-11-17)
User, with a screenshot of the hovered chip (`‹ Desk 1 ›`): "look at ChromeOS again and match it, this
doesn't look quite right". Read from Chromium `main` (BSD; values only): `ash/wm/desks/desk_button/`
(`desk_button_container.cc`, `desk_button.cc`, `desk_switch_button.cc`) and `ash/wm/desks/desks_constants.h`.

**What ChromeOS draws** (shelf, horizontal, no avatar): a container pill (`kCrosSysSystemOnBase`, radius 36,
4 dp inset, 36 dp tall) holding, left to right, the **name pill** (its own fill `kCrosSysSystemOnBase1`,
fully round, 28 dp tall, 10 dp side padding, width clamped 28..128, Google Sans **13 px medium**,
`kCrosSysOnSurface`), 4 dp gap, then the **previous** and **next** switch buttons (20 x 28 dp each, 2 dp
apart, `kChevronSmallLeft/Right`, `kColorMenuIcon`). The arrows are **always shown, both after the name**,
never on hover around it. Previous is hidden on the first desk; next is shown but disabled
(`kCrosSysDisabled`) on the last desk; with one desk neither shows. A hovered enabled arrow gets
`kCrosSysHoverOnSubtle` shaped as half of a split pill: previous rounded on its left (radius 28) and 4 dp on
its right, next the mirror, so the pair reads `‹|›`. While the desk bar is open only the name pill changes,
to `kCrosSysSystemPrimaryContainer` with `kCrosSysSystemOnPrimaryContainer` text; the arrows stay.

**Andromeda, scaled to the 24 dp top-bar chip** (the panel button keeps the 36 dp column and 6 px borders):
- Container = the chip as today: 24 dp pill, radius 12, same fills (`#ffffff` 0.14 over the dark bar, black
  0.08 over `.chromeos-status-bar-light`), **2 px padding** in every state (drop the Rev 2 rest/hover padding
  switch and the `andromeda-desk-label-hover` padding rules).
- Name pill: 20 px tall, radius 10, **8 px** side padding, its own fill on top of the chip (`#ffffff` 0.10
  dark, black 0.06 light), max width still 120 px with ellipsis, **13 px, weight 500** (Large Text scales it).
- Arrows: after the name with a **3 px** gap, each **16 x 20 px**, **2 px** apart, 14 px chevrons
  (`pan-start-symbolic` previous, `pan-end-symbolic` next). Always visible, no fade; previous hidden on the
  first desk (the chip shrinks, no animation), next at 38 % opacity and inert on the last desk, none with one
  desk. Hovered enabled arrow: `#ffffff` 0.10 dark / black 0.06 light, radii previous `10px 3px 3px 10px`,
  next `3px 10px 10px 3px`. RTL reverses the order (next, previous, name) and mirrors the radii; the chevrons
  follow the text direction as today.
- Open (menu shown): only the name pill fills with `primaryContainer` / `onPrimaryContainer` (dynamic color,
  static fallback `#4c5800` / `#e0eba0` dark, `#d7e88a` / `#171e00` light); the chip and the arrows keep their
  look, and the arrows stay usable. The chip no longer gets the generic pressed-pill fill.
- Hit areas still span the bar's height: each arrow's x-range is its own width plus half of each gap next to
  it; the rest of the button opens the menu. Tooltips, scroll, keyboard, accessible name and updates are
  unchanged. Rev 2's popup pill rules (current desk's pill in the menu) stay.
- **Probe** (`deskLabel` step, scales 1 / 1.667 / 2, dark and light, Large Text 1.25): with 3 desks on
  desk 2 both arrows are visible after the name (arrow x > name x + name width), each 16 x 20 x scale (±1),
  2 px x scale apart, name pill 20 x scale tall with its fill different from the chip's; on desk 1 previous
  is hidden and the chip is narrower; on desk 3 next is visible at opacity 97 (±2) and a press on it doesn't
  switch; one desk shows no arrows; opening the menu changes only the name pill's background and keeps the
  chip width (±1). Shots `desk-label-rest`, `-hover-arrow`, `-last`, `-open` in both schemes.

## *Rev 4* One desk shows one bubble (user report 2026-11-18)

- With one desk, `andromeda-desk-label-single` on the chip makes the name pill transparent on both bars.
  The chip keeps its size, padding, and fill. With two or more desks the name pill uses its Rev 3 fill.
  Opening the menu still gives the name pill the `primaryContainer` fill.
- **Probe** (`deskLabel` step) checks the single-desk class and zero name-fill alpha with one desk,
  then checks that the class is gone and the name fill returns when three desks are restored.

## *Rev 5* The name pill has a hover state (user report 2026-11-18)
"There is no hover state for hovering the cursor over the desk button." Rev 3 gives only the arrows a
hover fill; the name pill, the part that opens the menu, shows nothing. ChromeOS's desk button highlights it
on hover (ink drop, `kCrosSysHoverOnSubtle`).

- While the pointer is over the name part of the chip (`_pointed === 0`, the same hit area that opens the
  menu, spanning the bar's height), the name pill gets `:hover`: its fill gains a 10 % hover layer, i.e.
  `#ffffff` 0.20 over the dark bar and black 0.12 over `.chromeos-status-bar-light`. With one desk
  (`-single`, transparent name) it shows `#ffffff` 0.10 / black 0.06. Only one part is ever hovered: name or
  one arrow.
- Open (menu shown): the `:checked` `primaryContainer` fill wins; no hover change on top of it.
- Keyboard focus keeps its ring; hover doesn't add one.
- No motion; the fill changes immediately, as the arrows do.
- **Probe** (`deskLabel` step): hovering the name adds `hover` to the name pill and changes its background
  alpha (dark and light); moving onto an arrow moves the hover to that arrow; leaving the chip clears both.

## *Rev 6* Scroll arrows when the desks don't fit (user report 2026-11-18)
"Going above a certain number of desks causes it to overflow past the screen." With 10 desks on the user's
2560x1600 at 1.667 the row is wider than the popup's cap (monitor width − 2 × 16 dp margins), so it scrolls (the
spec's original rule), but on open at Desk 1 the row is cut at the right edge, New desk is out of sight, and
nothing says more is there. ChromeOS's desk bar handles this with scroll arrows and edge fades. Values from
Chromium `main` (`ash/wm/desks/scroll_arrow_button.cc`, `desk_bar_view_base.cc`, `desk_bar_view.cc`,
`desks_constants.h`; values only).

**ChromeOS:** `ScrollArrowButton`s overlay the scroll view's two ends, `kDeskBarScrollButtonWidth` 36 dp wide and
the bar's full height, no fill, the `kOverflowShelfLeft/RightIcon` chevrons in `kIconColorPrimary`, centered on
the desk previews (not the names), not keyboard-focusable. The start arrow shows only when the row is scrolled
away from its start, the end arrow only when there's more past the end. A 40 dp (`kDeskBarGradientZoneLength`)
alpha fade masks each edge that has more content. A click scrolls one page (the visible width), snapped so a
desk starts at the edge, animated 250 ms (`kDeskBarScrollDuration`, `ACCEL_20_DECEL_60`); press-and-hold repeats
every 1 s, and dragging a desk over an arrow scrolls the same way. Wheel scrolls horizontally; the bar scrolls
the active desk into view on open and the New desk button into view after adding a desk.

**Andromeda (the desk label popup only; spec 42's switcher sheet is unchanged):**
- When the row overflows its viewport, add two arrow buttons over the viewport's ends inside the popup:
  36 px wide, the row's full height, transparent, `pan-start-symbolic` / `pan-end-symbolic` at 20 px in
  `onSurface` of the menu (the menu's text color), vertically centered on the thumbnails. Reactive, not
  focusable (`can_focus: false`), accessible names "Scroll left" / "Scroll right". Hover: a 36 px circle
  behind the chevron, centered with it, `onSurface` at 8 % (ChromeOS has no hover paint; we need some feedback
  on a desktop pointer). Pressed 12 %.
- Visibility: start arrow only while `hadjustment.value > lower`, end arrow only while `value < upper −
  page_size` (1 px tolerance). Neither when the row fits. Update on `notify::value` and on the adjustment's
  `changed`, never from allocation.
- Fades: the viewport fades 40 px at each edge that has more content. `St.ScrollView`'s `-st-hfade-offset:
  40px` does exactly that (it fades an edge only while there is content past it); use it if it renders well
  over the popup's surface, otherwise a gradient overlay.
- Click: ease the adjustment by one page (`page_size`) toward that end, snapped so a card's left edge lands
  at the viewport's start (end arrow) or a card's right edge at the viewport's end (start arrow), clamped
  to the range, 250 ms `cubic-bezier(0.2, 0, 0.4, 1)` (respect the shell's animation settings as the other
  eases in this file do). Press and hold: the first page on press, then one more every 1 s until release or
  leave. During a desk drag (Rev 1), hovering an arrow scrolls one page every 1 s.
- Keep: wheel scrolling, Left/Right focus moving and scrolling the focused card into view, the active desk
  scrolled into view on open, the row scrolled to New desk after adding one. RTL mirrors which end is
  "start".
- Scale: CSS px; any JS geometry from the actors' own sizes or × `scale_factor`.
- **Tests:** unit test for the page-snap math (card width, spacing, value, page, rtl) and the visibility rule.
  Probe `deskLabel` step: with 12 desks on desk 1 the end arrow is visible and the start hidden; clicking end
  moves the value by about a page and a card edge sits at the viewport start; at the end, the end arrow hides
  and New desk is fully visible; with 3 desks no arrows.

## Rev — Top-bar popups share one surface (user, 2026-11-26)
User: the top bar mixed two popup tones (the calendar, Quick Settings, notifications, Stash and Phone Link on the
darker tinted panel; the desk menu, system tray and overflow menus on the light `surfaceContainer`). One rule now:
**every popup that drops from the top bar, and every OSD, uses the shade panel** (`bubbleColors().panel`: secondary
tone 80 light / 20 dark, Android's shade `surfaceEffect0` fallback, as in AOSP SystemUI), with raised items on
`tile`. `surfaceContainer` stays for the desktop plane (widgets) and for menus that aren't top-bar popups (desktop,
taskbar app and window menus) or that open on top of a panel (Drop-in's more menu, capture stop). Reasons: a light
popup over the light desktop widgets only separates by its shadow, and `tile` cards are ~1.05:1 against
`surfaceContainer` but ~1.3:1 against the panel. Color only; geometry, motion and behavior don't change.
- **Desk label menu** (`.andromeda-desk-label-menu`) and **desk switcher** (spec 42 Rev 3): fill `panel`, ink
  `ink.text`, in both schemes and both stylesheet orders. Static fallback dark `#30331d` / `#E3E3E3`, light
  (`.andromeda-menus-light`) `#c8cba6` / `#1F1F1F` (the OSD fallback).
- **Current desk's name pill** in both: light `tile`, name ink `ink.text`; dark `secondaryContainer` with
  `onSecondaryContainer` ink (dark `tile` is nearly invisible on the dark panel, see the earlier Rev). Weight 600;
  other names 500 on no fill. Static fallback dark `#45472f` / `#e4e7c9` (unchanged), light `#e4e7c9` / `#1F1F1F`.
- **System tray** and **top-bar overflow** menus (`.andromeda-system-tray`, `.andromeda-panel-overflow`): fill
  `panel`, ink `ink.text`; same static fallbacks as the desk menu. Item hover/press layers are unchanged.
- New desk button, current-desk ring and focus borders keep `primary`.
- **Tests:** `tools/dynamic-color-test.js` checks that the desk menu, desk switcher, system tray and overflow
  backgrounds equal the calendar/Quick Settings panel color in light and dark, and the pill colors above.
  Probe: the desk label menu's background equals the Quick Settings panel's.

## Rev — Wallpaper colors off: same surfaces in neutral gray (user, 2026-11-26)
User: with **Wallpaper colors** off (`dynamic-color-enabled` false, so no generated sheet loads), popups still didn't
match: Quick Settings and the calendar took stock GNOME's #36363a / #fafafb, Stash, the OSD and the desk menu took the
olive mockup fallback, notifications and Stash were light-only olive (light islands in dark), and a few menus kept
an old purple-gray. Off-mode now uses **the same roles as the previous Rev at chroma 0**, with GNOME's accent
(`-st-accent-color` / `-st-accent-fg-color`) as primary. Stock light would not work: its #fafafb panel with #ffffff
cards is 1.04:1, so tiles vanish.

| Role | Dark | Light |
|---|---|---|
| panel (neutral T20 / T80) | #303030 | #c6c6c6 |
| tile (N6 / N98 at 54 % over panel) | #202020 | #e2e2e2 |
| tile hover / pressed | #373737 / #3f3f3f | #d2d2d2 / #cbcbcb |
| dual-tile icon container | #3d3d3d | #ebebeb |
| current-desk pill / ink | #474747 / #E3E3E3 | #e2e2e2 / #1F1F1F |
| ink text / variant | #E3E3E3 / #C4C4C4 | #1F1F1F / #474747 |
| divider | rgba(255,255,255,0.16) | rgba(0,0,0,0.14) |
| primary / on primary | accent / accent fg | same |
| primary hover / pressed | `st-mix(accent, accent-fg, 8 %)` / 12 % | same |

(Dark hover is 12 %/16 %: 8 % of the formula lands exactly on the panel.)
- **Off-mode class.** `stylesheet.css` loads as an extension sheet, which St ranks above the theme's default sheet
  (where the generated QS/calendar/notification rules live) regardless of specificity, so unscoped static colors on
  stock selectors would beat wallpaper colors. `UnifiedMenus` sets exactly one of `andromeda-static-dark` /
  `andromeda-static-light` on `Main.uiGroup` while no generated palette is installed (or high contrast is on),
  neither otherwise; new static rules on stock selectors are scoped under those classes. Restored in `disable()`.
- **Every top-bar popup and OSD** (QS, calendar, notifications, Stash/clipboard, tray, overflow, desk menu, desk
  switcher, OSD, power menu) shares the panel; QS tiles, notification cards, Stash/clipboard rows and
  `.popup-sub-menu` use tile; checked QS tiles use the accent. Foreign extensions' menus keep stock (they never get
  `.andromeda-unified-menu`).
- Exceptions keep their own looks as in the previous Rev (media pill, app menu, Drop-in more menu, desktop menus,
  capture stop).
- Not in this Rev (follow-up): QS edit mode, Focus, Phone Link and Quick Share inner surfaces; ink on stock-explicit
  rows; the dark tile hover that equals the panel with wallpaper colors on.
- **Tests:** unit — under each static class, all popup/OSD backgrounds above are equal and tiles equal tile, values
  derived from a chroma-0 palette; with no static class `stylesheet.css` gives the QS box and `.quick-toggle` no
  background (guard against leaking into on-mode). Probe — a step with `dynamic-color-enabled=false` in dark and
  light compares each popup's and the OSD's background, then turns the feature back on and checks the QS panel is the
  generated panel again.

## Rev — Wallpaper colors off: the remaining surfaces (user, 2026-11-26)
Completes the previous Rev's follow-up list. With Wallpaper colors off, Quick Settings edit mode, Focus, Phone Link
and Quick Share inner surfaces (panels, cards, tiles, chips, segments, avatars) still used the olive mockup colors.
They now use the same neutral palette: each chromatic static hex becomes the gray of the same lightness (CIE L*), state
layers follow the previous Rev's table (dark tile hover/pressed 12 %/16 %, light 8 %/12 %), and primary fills become
the GNOME accent (`-st-accent-color`, ink `-st-accent-fg-color`, hover/pressed `st-mix(accent, accent-fg, 92 %/88 %)`;
`st-mix(a, b, p)` gives p of a). Rules on stock selectors are scoped under `.andromeda-static-dark/-light`;
Andromeda-owned selectors already overridden by a generated rule are swapped in place. Wallpaper colors on doesn't
change. Tests: unit — under each static class these surfaces contain no chromatic color (saturation 0 or the accent).

## Rev — Dark current-desk pill is secondary tone 35 (2026-11-26)
The 2025 color spec (spec 20 Rev 3) moved dark `secondaryContainer` close to the tone-20 panel, and the current desk's
pill fell to ~1.17:1 (sweep, seed #6750a4-like purple: #453649 on #392c3d). In dark the pill (desk label menu and
desk switcher) is now secondary tone 35 with secondary tone 90 ink (~1.7:1 against the panel for any seed); light
stays `tile` with `ink.text`. Weight 600 unchanged.

## Rev — Light off-mode icons and desk pill (2026-11-26)

Light Quick Settings uses neutral ink for inactive glyphs, toolbar and slider controls, detail rows and tile
editing. Checked tiles retain GNOME's accent foreground. GNOME Shell loads new symbolic textures asynchronously
and keeps the previous texture until the replacement is ready. Quick Settings starts loading the new glyphs
when the static scheme changes while the shade is closed. Focus, Phone Link and Quick Share controls use light
on-surface ink on their neutral surfaces.

In both static schemes, the top-bar desk name pill uses GNOME's accent fill and foreground while its menu is open,
including on secondary displays. The wallpaper palette still supplies the checked colors when enabled.

The static popup probe checks the mapped Quick Settings glyphs for 3:1 contrast against their painted surfaces
and the open desk pill for a neutral or accent fill in both schemes.

## Rev — Desk menu names get the overview's field states (2026-12-07)

Spec 12 Rev 68 turns overview desk names into card-width fields. The desk button's menu sits on its own opaque
panel, so its names keep their resting look (plain names, ring, pill and weight 600 on the active desk); only
interaction changes, so a menu name reads as the same editable field:
- `.andromeda-desk-label-name-button` (`features/deskSwitcher.js`, already card width by name height): `track_hover:
  true`; `:hover` radius 8 with `rgba(ink.text, 0.08)`, `:active` 0.12 (`popupInk(scheme).text`, in the desk-label rules
  of `features/dynamicColor.js`, with static fallbacks in `stylesheet.css` for both menu schemes).
- Text cursor: `set_cursor_type(Clutter.CursorType.TEXT)` on the name button; tooltip `Rename ${name}` through
  `this.menu.tooltip(button, ...)` on hover, cleared on click and while renaming.
- Rename: `.andromeda-desk-label-entry` (already card width, radius 8, 2 px primary border) gets the `tile` fill from
  `bubbleColors` instead of transparent, so it is the same field as the overview's. Static fallbacks as spec 12 Rev 68.
- The keyboard switcher popup (spec 42, not editable) and the top-bar button itself don't change.

_Superseded by spec 12 Rev 70 (2026-12-07): menu names keep the pill look; hover grows the pill around a pencil._
