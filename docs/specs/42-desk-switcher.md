# 42 Desk switcher popup (Googlebook style)

User, 2026-11-12: "Can we redesign the workspace switcher popup to match the Googlebook
aesthetics?" Three directions went on the mockups canvas; the user chose **B** ("do B").
Board: `WsRedesignB` (row "Desk switcher popup — Googlebook style"; `WsNow` shows today's popup).

Googlebook animates the desk change without showing a desk switcher indicator. Andromeda's
indicator looks like its own OSDs (`.chromeos-osd`) and the overview's desk cards.

## Today
GNOME 51's `ui/workspaceSwitcherPopup.js`: `WindowManager._showWorkspaceSwitcher` creates a
`WorkspaceSwitcherPopup` (one `MonitorWorkspaceSwitcherPopup` per monitor, or the primary only
with workspaces-only-on-primary) and calls `display(index)` on every switch outside the overview.
`redisplay(index)` rebuilds `this._list` (`St.BoxLayout.workspace-switcher`) with one
`St.Bin.ws-switcher-indicator` dot per workspace, the active one `:active`. `display()` fades in
over `ANIMATION_TIME` (100 ms) and arms a 600 ms timeout that fades out and destroys the popup.
Spec 24 Rev 12 only lifts it: `.andromeda-taskbar-bottom .workspace-switcher { margin-bottom: 68px; }`.

## Design (board WsRedesignB, sizes in px = dp)
- **Sheet:** one rounded sheet, bottom-centre where the stock pill is now (keep the class
  `workspace-switcher` on `_list` so the spec 24 margin still applies; add
  `andromeda-desk-switcher` for our look). Radius 28, padding 12 (sides and top) and 10 (bottom),
  spacing 12 between desks. Fill, ink and blur/shadow treatment exactly as `.chromeos-osd`
  (same palette roles from `features/dynamicColor.js`, same soft shadow helper and blur path the
  OSDs use, so Blur UI off and power saver behave the same). Override the stock theme's
  `.workspace-switcher` fill, border, radius and padding.
- **One item per workspace**, left to right in workspace order, each a column with 6 px gap:
  - **Card:** 136 × (136 / monitor aspect) (85 at 16:10), radius 16, clipped. Shows that desk:
    the desktop wallpaper scaled to fill, and its windows as live `Clutter.Clone`s of their
    window actors at their scaled positions and stacking order (skip minimized, skip-taskbar
    and sticky/on-all-workspaces windows the overview also leaves out). No texture snapshots,
    no per-frame work while hidden; reuse whatever the overview's desk cards (spec 12) already
    use for wallpaper and window clones if it fits, rather than a second implementation.
  - **Current desk:** a 3 px ring in the palette's `primary` (the OSD segment's checked color)
    drawn outside the card (a bordered ring actor, not a blurred `box-shadow`).
  - **Name** under the card: the desk's name from `org.gnome.desktop.wm.preferences
    workspace-names`, falling back to `Desk N` (same rule as `features/desks.js` `getName`;
    share one helper). 12 px, weight 500; the current desk's name is weight 600 on a 22 px
    pill (radius 11, padding 0 10) in the OSD segment's rest color. Ellipsize to the card width.
- **Which workspaces:** the same set the overview's desk strip shows (if it hides GNOME's
  trailing empty dynamic workspace, hide it here too).
- **Many desks:** cards shrink uniformly so the sheet fits the monitor's work area minus 24 px
  on each side, down to 72 px wide. If that still doesn't fit, the row is clipped by the sheet
  and translated so the current desk is fully visible (centered when possible).
- **Motion** (durations through `lib/motion.js`, so the animation-speed setting and
  `enable-animations` apply): first show fades in as stock (100 ms). Switching again while it is
  visible moves the ring and the name pill from the old card to the new one (200 ms, the
  `EMPHASIZED_DECELERATE` from `lib/motion.js`, times `motionTime`) instead of rebuilding with a jump.
  Hide stays stock: 600 ms after the last switch, fade out 100 ms, destroy.
- **Light and dark:** both from the palette, like the OSDs. The mockup is the olive light theme.

## Implementation
- New `features/deskSwitcher.js`, registered in `extension.js` for `['user']`, key
  `desk-switcher-enabled` (bool, default true) in the schema with **no prefs row** (add it to the
  always-on list under "Simpler preferences" in `docs/specs/README.md`).
- Patch the stock classes' prototypes with `InjectionManager`: `MonitorWorkspaceSwitcherPopup.
  prototype.redisplay` builds our content (or updates it in place for the ring move) and
  `WorkspaceSwitcherPopup.prototype.display`/`_onTimeout` only if timing needs it. Every override
  falls back to the original once the feature is off (stock binds nothing here, but a popup can
  outlive disable). `disable()` destroys a live popup (`Main.wm._workspaceSwitcherPopup`) so the
  next switch builds a stock one.
- Window clones and signals are owned by the popup and released on its `destroy`; nothing stays
  connected between popups. Don't size actors from `notify::width`/allocation.
- Leave `workspaceWall.js` (edge bump calls `_showWorkspaceSwitcher`) and the switch animation
  (spec 12 Revs 28–32) alone.

## Checks
- Unit test (node, like `tools/desks-animation-test.js`): item count and order, names with the
  fallback, current index, card size from the monitor aspect, the shrink/clip rule (2, 4, 9,
  20 desks at 1536 px), ring move without rebuild, fallback after disable.
- Probe step `desk-switcher` in `tools/probe/probe-ext/extension.js`: switch with the keybinding
  path; the popup has `andromeda-desk-switcher`, one card per shown workspace, ring on the
  active one, sheet inside the monitor and its bottom at least 12 px above the bottom taskbar's
  top; switch again while visible and check the ring moved and no card was rebuilt; after the
  timeout the popup is gone and no clones remain; key off: next switch shows the stock dots.

## Rev — Name centered in its pill (user, 2026-11-13)
Each name label is sized to its measured text height (after the active style is applied) and
centered in the 22 px pill slot at whole pixels; a 22 px St.Label drew its text at the top,
about 3 px high.

## Rev 2 — Same look as the desk label menu (user, 2026-11-21)
User: the Ctrl+Alt+Arrow switcher sheet should look like the top bar desk label's drop-down
(spec 69). Geometry, ring, soft shadow, motion and layout stay as they are; only color roles move
from the OSD's to the desk menu's, in light and dark and in both stylesheet orders:
- **Sheet:** fill `surfaceContainer` and neutral menu ink (`ink.text`), like
  `.andromeda-desk-label-menu`, instead of the OSD `panel` fill. Static fallback `#211f26` /
  `#e6e1e5`, light (`.andromeda-menus-light`) `#f3edf7` / `#1f1f1f`.
- **Current name pill:** `secondaryContainer` in dark, secondary tone 80 in light (as the menu),
  fallback `#45472f` / light `#c8cba6`. Current name ink `onSecondaryContainer`, fallback
  `#e4e7c9` / light `#45472f`, weight 600. Other names keep inherited ink and weight 500.
- The sheet keeps the `chromeos-osd` class (fullscreen guard and shared OSD code), so the
  switcher rules must outrank every `.chromeos-osd` / `.osd-window` rule, static and generated.

## Rev 3 — Shade panel like every top-bar popup (user, 2026-11-26)
Spec 69's 2026-11-26 Rev moves the desk label menu to the shade `panel` fill; the switcher sheet follows it so the
two still match. Sheet: `panel` + `ink.text` (static fallback `#30331d` / `#E3E3E3`, light `#c8cba6` / `#1F1F1F`).
Current name pill: light `tile` with `ink.text`, dark `secondaryContainer` with `onSecondaryContainer`, weight 600
(static light `#e4e7c9` / `#1F1F1F`, dark unchanged). Rev 2's rule that the switcher outranks every `.chromeos-osd`
/ `.osd-window` rule still holds. Geometry, ring, shadow and motion are unchanged.

## Rev 4 — No seam between the ring and the current card (user, 2026-11-30)
At fractional scale (1.5 on the desktop's AW2725Q, 1.667 on the laptop) a 1-physical-px line of the sheet showed
between the ring and the top edge of the current desk's preview, at rest and while switching. The card height
(77 dp at 136 dp wide) lands on a half physical px. The card paints through its offscreen `RoundedBoxClip`, which
snaps its texture to whole pixels, while the ring's St border doesn't, so the two edges can round apart.
- The ring keeps its 3 px outside the card and overlaps the card's edge by 1 px: `border: 4px` with
  `border-radius: 19px` on the same `-3 / +6` geometry. The inner corner (15 px from an inset of 1 px) stays concentric with
  the card's 16 px clip, so the overlap is an even 1 px band all around and hides any half-pixel snap.
- Applies to every ring that uses `.andromeda-desk-switcher-ring`: the switcher sheet, the desk label menu and
  the editable sheet. No JS geometry changes.
- Verify: probe at `PROBE_SCALE=1.5` and `1.6666667` (`MONITOR=2560x1600`) and at 1 and 2; no sheet-colored row
  between ring and card on any edge.

## Rev 5 — Larger name gap, equal padding, popup and OSD identical (user via 4f, 2026-12-05; ships in 1.0 Beta 5.0.1)
User screenshots (taskbar desk pill popup, Ctrl+Alt+Arrow OSD at 1.667): the name sits almost on the preview, and the
sheet's top padding is visibly smaller than its bottom padding. Both sheets must look the same. All values in dp
(× `scale_factor` in JS, whole px), measured on what is painted:
- **Name gap:** 8 dp from the outer bottom edge of the current-desk ring (card bottom + 3 dp) to the top of the name
  row (the 22 dp name pill / label box). So the card-bottom → name-row offset (`NAME_GAP`) becomes 3 + 8 = **11 dp**
  (was 6, which left ~3 dp visible). Same offset for the label, the current-desk pill, the rename entry and the edit
  controls that sit on the name row.
- **Equal padding:** sheet top edge → ring outer top edge = name row bottom edge → sheet bottom edge = **16 dp**. The
  side padding (sheet edge → ring outer side edge of the first/last card, or the `+` button's outer edge) is also
  16 dp, so all four sides match.
- **Applies to every sheet built by `features/deskSwitcher.js`:** the Ctrl+Alt+Arrow switcher OSD (replaces the
  Design section's padding 12/12/10, which put the ring 9 dp from the top), the desk menu opened from the taskbar desk
  pill (spec 108) and from the top bar desk label (spec 69), in both the plain and the editable (rename / `+` / scroll
  arrows) variants. The OSD and the taskbar popup have the same name gap and padding. Card sizing stays per surface as before (the
  OSD fits the monitor aspect and shrinks for many desks; the menu keeps 136 × 85 and scrolls); at 16:10 with a few
  desks both show the same cards.
- **Large Text:** the name row keeps growing with the label's preferred height; the 8 dp gap and 16 dp paddings stay.
- Ring, card size, spacing between desks (12 dp), colors, shadow, motion and scroll behavior are unchanged. While the
  editable menu's row is scrolled mid-way, a partly visible preview is clipped at the scroll viewport edge (inside the
  16 dp gutter, as before); the 16 dp sides apply at rest at either end of the row.
- **Probe:** a geometry check in the desk switcher OSD step and the taskbar desk pill / desk label menu step measures,
  from allocations: ring bottom → name row top = 8 dp ±1 px, top padding = bottom padding = side padding = 16 dp ±1 px,
  at s1, s1667, s2 and Large Text.

## Rev 6 — Same outline weight on all three desk previews (user, 2026-12-06)
User screenshot (Ctrl+Alt+Arrow OSD at 1.5): the current-desk outline looks heavy and not clean next to the overview's.
The three current-desk outlines (Ctrl+Alt+Arrow OSD, desk menu from the taskbar desk pill / top bar desk label, and the
overview's desk strip) now share one weight: **3 px**.
- `.andromeda-desk-switcher-ring`: `border: 3px`, `border-radius: 18px`, extending **2 dp** outside the card
  (`RING_OUTSET = 2`) so its inner 1 px still overlaps the card's edge (Rev 4); the inner corner (15 px from an inset
  of 1 px) stays concentric with the card's 16 px clip.
- Rev 5's spacing is measured from the ring, so it keeps its values: name gap 8 dp from the ring (`NAME_GAP` = 2 + 8 =
  10 dp), 16 dp sheet padding. CSS: OSD padding `18px 18px 16px`; desk menu `16px 14px 14px 16px` (RTL
  `16px 16px 14px 14px`), editable `9px 7px 7px 9px` (RTL `9px 9px 7px 7px`).
- Overview desk strip current-desk indicator: `border: 3px` (was 2), `border-radius: 11px` (thumbnail 8 + 3). The
  overview card hover/focus ring is already 3 px.
