# 55 — Top bar overflow

User request (2026-11-13): "if the right side top menu items get too close to the workspace
button, three dots should appear, center aligned, to show that items are truncated". The user
chose the options below: the dots sit **just left of the items**, and clicking them **opens
the hidden items**.

## Today

Stock `Panel.vfunc_allocate` (Shell 51) gives each side at most half the bar
(`sideWidth = (width - centerNatural) / 2`); the right box gets `min(sideWidth, natural)`. Past
that the right box's BoxLayout squeezes its children to their minimum widths: labels collapse
to "…", icons overlap, and the far-right items (Quick Settings) can be pushed off screen.
Nothing tells the user that anything is missing, and the space between the workspace button
and the half-way point stays empty. Measured in a 760 px nested shell with four dummy
indicators: left box 0–207, right box clamped to 380–760 with a natural width of 743.

## Behavior

```
 3:42 PM  [Desk 1 v]          ⋯  [⎘] [✦] [🔔] [● ● ●]
                              ^ dots right before the first visible item
```

1. **More room first.** The right items may use the whole bar up to the left box (clock,
   weather, workspace button) plus the center box when it has children, keeping a **16 px**
   gap. Their natural widths are used; nothing is squeezed to its minimum any more.
2. **Overflow.** When the items still don't fit, whole items hide, starting with the one
   **nearest the workspace button** (leftmost in LTR) and moving toward the screen edge, until
   the rest plus the dots fit. **Quick Settings never hides.** Items come back as soon as they
   fit again (window resize, monitor change, an item hiding itself, a shorter media title).
   The decision only uses natural widths, so it is stable and never flickers.
3. **The dots.** A compact panel button, the same size, padding, ink, hover/press pill and
   focus ring as the neighboring icon buttons (24 dp chip in the 36 dp bar), showing a
   three-dot glyph (`icons/andromeda-more-horiz-symbolic.svg`, an original drawing: three
   3.5 px dots in a 16 px square; Material's `more_horiz` was too faint at this size) at the
   shared system-status-icon size, **centered vertically** in the bar. It sits immediately left of
   the first visible right item, with the right box's normal spacing. It exists only while
   something is hidden. Accessible name: "N hidden top bar items", role button.
4. **The popup.** Clicking the dots (or Enter/Space on it) opens a popup anchored under the
   dots like other top bar menus: the opaque surfaceContainer surface, radius 24, the shared
   soft shadow (`lib/softShadow.js`), unified-menu styling and motion. It holds one row of
   the hidden items, in their bar order, each a **40 dp tall pill as wide as the item** (at
   least 40, at most 280 dp, so a media chip keeps its title readable) showing that item's
   own bar look (a `Clutter.Clone` of the item, so media chip text, badges and state stay
   live). Hover/press 8 %/12 % state layers, visible focus, arrow keys move between targets,
   Escape closes. Tooltips/accessible names come from the item's own accessible name.
5. **Opening a hidden item.** Activating a target closes the dots popup and does what a click
   on that item in the bar would do: open its menu if it has one (anchored to the dots,
   because hidden items are allocated in the dots' box, see below), otherwise run its primary
   click. Keyboard opening focuses the item's menu as usual. When the menu closes, focus goes
   back to the dots.
6. **RTL** mirrors everything: the right box is on the left, items hide from the one nearest
   the workspace button, the dots sit just right of the remaining items.
7. **Scope.** The primary top bar (`Main.panel`) in the user session only. The lock screen
   and GDM bars have few right items and are unchanged.

## Implementation notes

- New `features/panelOverflow.js` (`PanelOverflowFeature`), feature table entry
  `['panel-overflow', ['panelOverflow.js', 'PanelOverflowFeature'], ['user']]`. Schema key
  `panel-overflow-enabled` (default true) with **no** preferences row: add it to the Top Bar
  list in `docs/specs/README.md` "Simpler preferences".
- Stock `Panel.vfunc_allocate` is a GJS vfunc and can't be patched after registration. Instead
  give `Main.panel._rightBox` a layout manager that is a **`Clutter.BoxLayout` subclass**
  (St.BoxLayout's style code casts its manager to ClutterBoxLayout to set spacing and
  orientation) and keep the original to restore on disable. Its `vfunc_allocate` lays the
  children out from the box's outer edge using natural widths and may place them outside the
  right box's own box (to the left in LTR), down to the left box's allocated end + 16 px.
  Read `Main.panel._leftBox.allocation` / `_centerBox.allocation` (the panel allocates the left
  and center boxes before the right one); never call `get_allocation_box()`.
- Hidden items are still visible actors, so every one gets a box (the stage-views lesson of
  `features/notifications.js` NotificationListLayout): allocate each hidden item at its natural
  size inside the dots' box, centered on it, so its BoxPointer menu points at the dots.
  Their opacity 0, `reactive = false` and `can_focus = false` are applied **outside
  allocation** (a `Meta.later_add(BEFORE_REDRAW)` queued only when the hidden set changes) and
  restored when the item fits again or on disable (restore only what you set; if someone else
  changed the value meanwhile, leave theirs). The dots are painted and picked above them.
- `vfunc_get_preferred_width` keeps reporting the full natural width (Panel uses it only for
  `min(sideWidth, natural)`).
- Never size or restyle from `notify::width`/allocation; never poll. Updating the dots'
  accessible name and the popup's targets happens in the same later.
- A pure helper in `lib/panelOverflow.js`: given item widths (outer edge first), spacing, dots
  width, available width and the index of the item that never hides, return the hidden set.
  Unit-test it (`tools/panel-overflow-test.js`): everything fits, one hidden, several hidden,
  Quick Settings alone wider than the space, zero-width (invisible) items ignored, RTL uses the
  same order.
- `disable()`: restore the original layout manager, every opacity/reactive/can_focus it set,
  destroy the dots, popup and clones, remove laters and signals.

## Testing

- Unit: `gjs -m tools/panel-overflow-test.js`, `tools/lint.sh`.
- Nested (Claude): `NESTED_HEADLESS=760x600 tools/nested.sh --tray-samples`, add dummy
  indicators to the right box through Eval until they overflow; check the dots appear just
  left of the visible items, 16 px clear of the workspace button, Quick Settings stays, the
  popup lists the hidden items and opens their menus pointing at the dots, items come back
  when dummies are removed, RTL, and no "Can't update stage views" lines in the shell log.
  No probe runs (user rule); add a probe step for the overnight sweep.

## Rev 2026-12-09: a recording chip never collapses

User 12-09: "keep the recording chip visible like ChromeOS". ChromeOS keeps its stop-recording tray button visible
when the status area is short of room. Here, the status area is ranked (spec 06 Rev 2026-12-09) with the recording
chips innermost, so they were the first items to collapse into the dots.

- Never hidden, like Quick Settings: Andromeda's recording chip (`statusArea['andromeda-capture-recording']`) and the
  stock `screenRecording` and `screenSharing` indicators, while they are visible. They stay visible and in their ranked
  slot. Collapsing passes over them and hides the next item outward instead.
- The helper in `lib/panelOverflow.js` takes a set of never-hide indices in place of the single index. If the
  never-hide items alone are wider than the space, they stay visible and every other item hides. That is the same
  rule as for Quick Settings alone.
- The dots keep their place at the inner end of the visible items, which puts them just left of a visible recording
  chip in LTR (mirrored in RTL). The popup lists only hidden items.
- Nothing else changes: order, arrivals and the dots' look.

Testing: `tools/panel-overflow-test.js` covers a never-hide item at the inner end with others collapsing past it,
several never-hide items, and never-hide items alone over the width. A probe step for the overnight sweep is optional.

## Rev 2026-12-22: popup items use the popup's ink

User 12-22, from a light-mode screenshot with white text on the pale popup: "Update the overflow menu items so that
they're legible on light and dark mode." The popup shows clones of the bar items, which kept the bar's ink. The bar
picks its ink from the wallpaper and the popup picks its surface from the light/dark style, so either could be
light on light (light style, dark wallpaper) or dark on dark (dark style, light wallpaper).

- While an item is hidden behind the dots, its labels and symbolic icons use the popup's text color: dark on the
  light popup, light on the dark one, whatever ink the bar has. This holds for Dynamic Color and the static palettes, for
  Andromeda's, stock and third-party indicators, and follows a live light/dark or wallpaper change.
- The item is styled at its source (a class on the hidden item, which is transparent in the bar); the clone follows. It gets
  the bar's ink back when it returns to the bar, when the feature is disabled, and never shows the popup's ink in the bar.
- Parts with their own fill keep their own colors: the media chip, the Swoop Share chip, full-color app icons.
  The bell's unread dot and the Focus ring use the popup palette's version, so they stay visible on both surfaces.
- Known limit: a third-party indicator that sets its own color on a label or icon, inline or in its stylesheet, keeps it;
  such colors often carry a status.
- Known limit: when the wallpaper flips the bar's ink while an icon is hidden, the icon can show the popup's ink for a
  moment as it returns, until St has loaded its texture in the new color.
- Known limit: the popup is a single row. With well over a dozen hidden items it is wider than the screen and the
  innermost ones can't be reached.

Testing: the `panelOverflow` probe step compares a hidden label's and icon's theme color with the popup's text color
for every style (light, dark) and bar ink (light, dark), and with the bar's ink after the item returns.
