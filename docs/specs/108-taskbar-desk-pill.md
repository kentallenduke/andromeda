# 108 — Taskbar desk switcher pill, Desktop N names

User request (2026-12-03), from a Googlebook update preview and the user's GIF (`new-virtual-desk.gif`):
a collapsible desk switcher on the taskbar, desks numbered "Desktop 1, Desktop 2…" everywhere, windows
dragged between desks in the overview. Fable reviewed the design; the user said "Do everything that fable
suggested". Animated mockups: https://claude.ai/artifact/EnNLmh2qdrXwvVW4PtS7Tc (boards 1–5).

No Googlebook build available to us has this yet, so sizes and motion come from the GIF and from Andromeda's
launcher pill. Fable deferred two items, and they are
NOT part of this spec: the "desk" → "desktop" wording sweep (New desk, Close desk and windows, prefs strings), and
a dwell-to-scroll for overview drags (spec 12 Rev 52 chose no dwell).

## Part 1. Names (Codex)

1. **Default name "Desktop N".** One helper in `lib/desksSettings.js`:
   - `defaultDeskName(index)` returns `` `Desktop ${index + 1}` ``.
   - `isDefaultDeskName(name)` is true for `''` and for `/^Desk(top)? [0-9]+$/`.
   - `deskName(settings, index)` returns the stored name unless `isDefaultDeskName`, else `defaultDeskName(index)`.

   Replace every hard-coded `Desk ${…}` default and the `^Desk [0-9]+$` tests:
   - `features/desks.js` ~159 (`_shownNames`) and ~387 (combine's `custom`);
   - `features/desksOverview.js` ~4810;
   - `lib/windowMenu.js` ~3;
   - any other hit in `features/` and `lib/`. Grep `Desk \${` and `Desk [0-9]`.
2. **Default names are positional again** (reverses spec 63 "Names travel with their desks" for DEFAULT names only):
   - Reorder and drag-combine splice the RAW `workspace-names` strv (padded with `''` to the desk count). They no
     longer freeze shown names, so an unnamed desk renumbers by position.
   - A custom name still travels with its desk, and combine still keeps a custom name over a default one.
   - Stored `Desk N` / `Desktop N` entries read as unnamed (`isDefaultDeskName`), so nothing is rewritten in dconf.
   - Remove `_shownNames` if nothing else needs it.
   - Add a Rev note to spec 63 pointing here.
3. **Cap 28 code points** (was 300).
   - `features/desks.js` `renameDesk` slices to 28.
   - Every rename entry gets `max_length = 28`: `features/desksOverview.js` ~4720, `features/deskSwitcher.js` ~736,
     and any other `max_length = 300` for desk names.
   - Stored names over 28 are NEVER cut on load; they ellipsize as today.
   - A rename that commits text equal to the entry's initial (truncated) text writes nothing, so an unchanged
     Enter or focus-out keeps a long stored name whole.
4. **Names shown elsewhere are unchanged:**
   - the Overview chip (spec 12 ~404: icon + name + chevron, elided at 200 px) and its menu (Rename, Combine with
     <neighbor>, Close desk and windows);
   - the strip name pills, the DeskSheet cards and the window menu.

   They just get the new default text.

## Part 2. Placement setting (Codex)

1. **New key** `desk-switcher-placement` (s, default `'taskbar'`), with choices `taskbar | top-bar | gnome`.
   - Use `<choices>`, summary "Where the desk switcher shows".
   - Keep `desk-label-enabled` in the schema, with no row.
2. **Effective value:** `deskSwitcherPlacement(settings)` in `lib/desksSettings.js` returns:
   - the user value of `desk-switcher-placement` if it has one (`get_user_value` not null);
   - else `'gnome'` if `desk-label-enabled` has a user value of `false`;
   - else `'taskbar'`.

   Nothing writes dconf at enable. Then apply the fallback: `'taskbar'` while `taskbar-enabled` is false → `'top-bar'`.
   Export both the raw function and one that applies the fallback (`effectiveDeskSwitcherPlacement`).
3. **`features/deskLabel.js`** follows the effective value, live on `changed::desk-switcher-placement`,
   `changed::desk-label-enabled` and `changed::taskbar-enabled`:
   - `top-bar` — spec 69 exactly as today;
   - `gnome` — stock Activities exactly, as with today's key off;
   - `taskbar` — Activities hidden as today, and no label in the top bar.

   Spec 84 secondary labels show only in `top-bar`. Keep the feature's lifecycle (it still needs `desks-enabled`,
   `extension.js` ~599). Opening/closing between modes must not leave a menu open: close it first.
4. **Menu for the taskbar pill:** `DeskLabelFeature.openMenuFrom(anchorActor, monitorIndex)` opens the same desk-cards
   menu (spec 69 + Rev 1 + Rev 6), anchored to `anchorActor`.
   - In `taskbar` mode the menu owner exists but its panel button is hidden.
   - The menu opens on the side away from the screen edge the anchor sits on: above a bottom taskbar, beside a side
     taskbar.
   - Use `lib/popupAnchor.js` as `secondaryTopBar.js` does. Check `PopupAnchor` for arrow side / `_arrowSide` support
     and set the BoxPointer side.
   - Toggling: calling it while open closes it. Escape returns key focus to `anchorActor` when the menu was opened
     from the keyboard (the pill had key focus); after a pointer open it leaves focus alone, so the pill collapses.
   - `DeskLabelFeature.menuOpen` (getter) and a `'menu-open-changed'` callback list (or `connectObject` on the menu's
     `open-state-changed`) let the taskbar hold its pill open while the menu shows.
5. **Prefs** (`prefsPages.js` ~191): replace the "Desk label" switch with an `Adw.ComboRow` titled **Desk switcher**.
   - Subtitle: "Where the current desktop and its arrows show".
   - Options, in order: **Taskbar**, **Top bar**, **GNOME desk dots**.
   - It shows `deskSwitcherPlacement` (raw, without the taskbar fallback) and writes `desk-switcher-placement`.
   - Insensitive while `desks-enabled` is false, as today.
   - Update `lib/settingsIndex.js` (the `desk-label-enabled` entry → the new key, kind matching other combo entries,
     keywords add 'taskbar', 'desktop').
   - Check `glib-compile-schemas --strict --dry-run schemas/`.
6. **Probe:** existing steps that expect the top-bar label (`deskLabel`, secondary-bar desk label, any `workspace-names`
   / "Desk N" assertion, spec 63 name-travel asserts) set `desk-switcher-placement` = `'top-bar'` through the probe's
   private settings, and expect the new names (positional defaults, "Desktop N"). Update the asserts; don't weaken
   them.

## Part 3. Taskbar pill (Fable)

Files: `features/taskbar.js`, new `lib/deskPill.js` (pure layout + hit math) with a unit test, `stylesheet.css`,
`icons/desk-symbolic.svg` (our own drawing: two overlapping rounded rectangles, no Google asset), probe step
`taskbarDeskPill` + `tools/probe/coverage.json`. Units are logical dp; JS sizes × `scale_factor`.

1. **When:** effective placement is `taskbar` and the desk count ≥ 2.
   - On the primary monitor's taskbar always.
   - On secondary taskbars only when `org.gnome.mutter workspaces-only-on-primary` is false (deskLabel.js ~212 rule).
   - Every pill shows and switches the one global desk; each expands on its own hover.
   - Known difference: Googlebook has per-display desk sets, Mutter can't.
2. **Place:** a `deskSlot` (St.Bin, `min_width: 0`, `clip_to_allocation`) after `phoneSlot` and before
   `launcherMargin`, the pill end-aligned in it like phoneSlot. Add the slot to `_pickEdgeTargets` (taskbar.js
   ~2286–2289) so spec 24 Rev 26 lazy clicks at the screen edge reach it.
3. **Look, collapsed:**
   - Slot 84 × 48 (16 gap + 68). Pill 68 × 40, radius 20, the launcher-pill fill (`launcherPill` in
     `features/dynamicColor.js` ~1854; fallback #35343a dark, #e2e2e9 light).
   - Content centered: `desk-symbolic` 20 px, 4 gap, the position number (1–16) 14 px weight 500, ink onSurfaceVariant.
   - Hover 8 % / pressed 12 % layers as the launcher's.
   - Large Text: pill width = max(68, 12 + 20 + 4 + label natural + 12), measured in the sync idle, never from
     allocation. The label is the widest two-digit number up to 16 (a hidden sizer label in the number's style), so
     the pill has one width for every desk count and never moves between desk 9 and desk 10.
4. **Look, expanded:**
   - Track 164 × 40, radius 20, same fill; slot 180. Segments 48 | 68 | 48.
   - The center segment is a 68 × 40 `primary` pill with onPrimary glyph + number; its hover/pressed follow the
     launcher's `:checked` (onPrimary 8 % / 12 %).
   - Arrows: 20 px `pan-start-symbolic` (previous) / `pan-end-symbolic` (next), mirrored in RTL, onSurfaceVariant.
   - A hovered or pressed enabled arrow gets a 32 px circle, onSurface 8 % / 12 %.
   - The arrow toward a missing desk (first/last) is at 38 % with no circle and is inert. No wrap.
5. **Motion:** one `motionTimeline` with progress 0→1 (as the alignment slide, taskbar.js ~2374) drives everything:
   - `slot.width = 2 * round((84 * appear + 96 * progress) / 2) * scale` (even px, so the center never jitters; the
     gap and the track's extra length add up, so a change of direction never grows the slot past either end);
   - the active layer's opacity = progress;
   - the arrows' opacity over progress 0.2→1 (an arrow's segment clips its glyph, so a squeezed arrow never paints
     over the center segment).

   Expand and collapse are both 200 ms with the ease-out curve (0, 0, 0.58, 1) (`DESK_PILL_SLIDE_CURVE`). Measured
   from the Googlebook GIF (`new-virtual-desk.gif`, 33 ms frames, row width per frame): the row is 14 / 39 / 58 / 77 /
   92 / 99 / 100 % of the way on the frames after it starts, the same opening and closing. The center fill and the
   arrows follow the same progress.

   No CSS transition and no class swap for the fill (St cancels fades on restyle).
   - **Appear** (count 1 → 2), measured from the Googlebook GIF. Two motions (two timelines, constants in
     `lib/deskPill.js`):
     - the gap: slot 0 → 84 in 270 ms STANDARD (0.2, 0, 0, 1) (measured 3 / 20 / 64 / 81 / 88 / 92 / 95 / 97 / 99 /
       100 % per frame);
     - the pill: starts 67 ms later and takes 133 ms, ease-out (0, 0, 0.58, 1): opacity 0 → 255 and scale 0.2 → 1
       (it grows from a dot into the gap that is already mostly open).
   - **Disappear** (count → 1, or placement leaves `taskbar`), measured from the Googlebook GIF. From whatever state
     it is in:
     - the pill goes first: opacity → 0 and scale → 0.2 in 100 ms STANDARD_ACCELERATE (0.3, 0, 1, 1);
     - an open track collapses at the same time (the normal 200 ms collapse);
     - the gap starts 67 ms after the pill and closes in 270 ms STANDARD; then hide.
   - A change of direction mid-way starts both motions again from their current values; a track that was closing
     keeps closing. The pill's own gate (`_canAnimateDeskPill`) lets this run during an alignment slide.
   - The slot never steps away from where it will rest. The gap and the track can move in opposite directions (the
     pill comes back while its open track is still closing: the track loses width faster than the gap regains it,
     and their sum would go 78 → 70 → 84). While anything of the pill is in motion each frame's slot length is held
     between the previous one and the end state for the current shown/expanded target (`deskPillSlotStep`), so it
     waits where it is instead of dipping.
   - While nothing of the pill shows (the first 67 ms of the gap, and the gap closing behind it) the pill is not
     picked and not focusable: a press in the empty gap goes to the nearest item, as in any gap of the row. Between
     two items their zones already meet across the slot; when the slot is at an end of the row (or starts the
     group on a centered rail) the item beside it takes the whole slot (`edgeHitZones` `gaps`). A pill that holds
     key focus when it stops showing hands it to the item before it, else the one after it, else the bar.
   - The number changes instantly.
6. **Capacity:** whenever the pill is shown, `_rowBudget` (taskbar.js ~2797–2808) reserves the EXPANDED slot (180), so
   hover never changes overflow.
7. **Hover and input:**
   - `track_hover` on the one container; no reactive children.
   - Route presses by x from bounds recorded in our own allocate (spec 69's `hitTarget` pattern, math in
     `lib/deskPill.js`).
   - The arrow hover circle comes from motion events; the style class changes only when the zone changes.
   - Inert arrows are handled in the press handler, so pickability never changes.

   Timing:
   - Measured from the Googlebook GIF: the pill starts to open within two frames of the pointer arriving and starts
     to close within two frames of it leaving; there is no visible dwell or hold. Expand 30 ms after hover starts
     (`DESK_PILL_HOVER_DWELL`); keyboard focus expands at once. Collapse 30 ms after hover ends
     (`DESK_PILL_COLLAPSE_DELAY`): the delay only orders the leave before a neighbor's enter.
   - Only what protects a real click holds it open: a press that is down, the desk menu, key focus, the pointer over
     another taskbar item, and anything anchored to an item of this bar (its menu, preview, label, phone panel).
   - Arrow presses count only at progress = 1.
   - Touch: a tap expands; collapse 3 s after the last touch interaction.

   Actions:
   - Click the center: `openMenuFrom(pill, monitorIndex)` (Part 2.4).
   - Scroll on the pill: one desk per notch; smooth deltas accumulate to whole 1.0 (spec 69 rule).
   - Keyboard: focusable in the taskbar's keynav. Left/Right switch desks; Enter/Space open the menu.
   - Accessible name "<name>, desktop i of n".
   - Tooltips after 500 ms: center = the desk's name (custom or "Desktop N"); arrows = "Switch to <name>".
8. **Stability:**
   - In a centered row the slot grows symmetrically, so the center stays under a still pointer.
   - Start-aligned rows and side rails grow away from the start; the press rule above covers them.
   - **Pin on switch:** with window titles the row's content changes per desk (taskbar.js ~2999, 5413). While
     expanded, hold the pill's x with `_setAlignmentOffset` and release it through the existing alignment slide on
     collapse. Three `>` clicks must need no pointer move.
9. **Housekeeping:**
   - Call `feature.queueIconGeometry()` when a timeline completes, and hide taskbar tooltips during the slide.
   - Snap to collapsed on `notify::mapped` false, during app drags and outside user mode.
   - Stop timelines and remove timers in destroy/disable. No actor sits above windows, so the fullscreen guard is
     unchanged.
   - Updates on `active-workspace-changed`, `workspace-added/removed`, `workspaces-reordered`, `notify::n-workspaces`,
     `changed::workspace-names`, `changed::desk-switcher-placement`, `changed::desk-label-enabled`,
     `changed::taskbar-enabled`, and the mutter key, coalesced into one idle.

## Part 4. Side taskbar (Fable; spec 38 side bars)

- Collapsed: 36 × 62, radius 18, glyph over number.
- Expanded: 36 × 150 (segments 44 | 62 | 44), `pan-up-symbolic` previous on top, `pan-down-symbolic` next below.
- Slot thickness 56. The same timeline, rules and timings along the bar's length.

## Testing

- `tools/run-unit-tests.sh && tools/lint.sh`, plus the schema dry-run. Unit tests for `lib/deskPill.js` (layout, hit
  zones, even widths, RTL, side) and for the name helpers (positional defaults, cap, the migration matrix of
  `deskSwitcherPlacement`).
- Probe step `taskbarDeskPill` at PROBE_SCALE 1, 1.6666667 (MONITOR=2560x1600) and 2, plus Large Text 1.25:
  - with one desk there's no slot; at 2 desks the slot is 84 × scale;
  - hover → after the timeline, slot 180 × scale, and the center segment's x is unchanged (±1) in a centered row;
  - the overflow count is unchanged by hover;
  - a press at the screen-edge strip under `>` switches desk;
  - three `>` clicks at a fixed pointer with window titles on switch three times;
  - an inert `<` on desk 1 does nothing;
  - center click opens the menu above the pill and Escape closes it; the checks and the shot wait for the panel menu
    reveal to finish, then require the menu unclipped, opaque, on the monitor and painted: over a magenta probe
    backdrop placed right behind it, a pixel of its top padding has its surface color, and turns magenta once the
    menu has closed;
  - a renamed desk: the name is in the center tooltip, the neighbor's arrow tooltip ("Switch to <name>") and the
    accessible name; a name cut to 28 characters leaves the pill's width alone;
  - a desk moved or removed before the active one: the number and the shown "Desktop N" names follow position, the
    custom name stays with its desk;
  - the pill and its slot have the same size with 9, 10 and 16 desks;
  - 16 desks: "16" fits the collapsed pill and the center segment, a 17th desk is refused, `>` is inert on 16 and
    `<` on 1;
  - placement cycled twice, taskbar → `top-bar` (the spec 69 label) → `gnome` (Activities) → taskbar: the pill is
    gone before its gap has half closed (and then takes no pick and no key focus), the gap opens before the pill, the
    pill is back at rest and switches desks; a change back while the gap is closing (from the collapsed and from the
    expanded pill) turns around where it is: no snap, no step back, and from the turn the slot moves one way toward
    84 on every painted frame; a focused pill that leaves (bottom, left and right) holds no key focus while its
    empty slot is still mapped, the focus is on another taskbar item, and a pick in the empty slot gives a taskbar
    item (on a centered rail the slot starts the group, the row-end case), not the pill or the bar;
  - a left and a right side taskbar show the vertical pill; the up arrow is inert on desk 1; the menu opens beside
    the pill toward the screen with its arrow side on the bar's edge; "16" fits the 36 px pill;
  - no JS ERROR / CRITICAL / "Can't update stage views" (St's own icon swap on a scale restore aside), and no source
    left after a disable while the collapse timeline is running.
- Shots: `desk-pill-collapsed`, `desk-pill-expanded` dark and light; `desk-pill-menu-dark`,
  `desk-pill-{collapsed,expanded}-16-dark`; per side `desk-pill-side-{left,right}-{dark,light,expanded-dark,
  menu-dark,16-dark}`.

## Rev 1 (2026-12-04): taskbar menu toggles, desk name, stock menu motion

User request: "Have a toggle when right-clicking the taskbar that says 'Always show virtual desks' and 'Show virtual
desk name.' By default, copy the Googlebook behavior. Also, when clicking the virtual desk button, the animation is
incorrect because it uses the one from the top bar. Use the stock GNOME animation, just like Phone Link."

### A. Settings (schema only, no prefs rows: the taskbar's own toggles live in its right-click menu)

- `taskbar-desk-pill-always-show` (b, default `false`), summary "Always show virtual desks", description "Show the
  taskbar's desk switcher even when there is only one desk."
- `taskbar-desk-pill-show-name` (b, default `false`), summary "Show virtual desk name", description "Show the desk's
  name instead of its number on a bottom taskbar's desk switcher."
- Both defaults keep today's (Googlebook) behavior. Add both keys to the pill's coalesced update list (Part 3.9).

### B. Taskbar right-click menu (`popupMenu`, taskbar.js ~3589)

- Two switches made with `_addMenuSwitch`, exact labels: **"Always show virtual desks"** (icon `desks`) and
  **"Show virtual desk name"** (icon `window-titles`).
- They form their own group between the first group (Always show Taskbar / Show window titles / Center taskbar
  items) and the positions: `setGroups([[first group], [desk switches], positions])`.
- "Show virtual desk name" exists only on a bottom bar (side bars: `null`, like "Show window titles").
- Both items are visible only while the pill can exist on this bar: desks enabled, effective placement `taskbar`,
  and this bar's monitor qualifies (Part 3.1). Sync `visible` and the switch state each time the menu opens (the
  menu is built once and cached); if neither item is visible, the group is empty and GroupedMenu must show no
  stray separator.

### C. Always show

- `deskPillState().shown` becomes `(count >= 2 || always-show) && <the existing conditions>`.
- At one desk the pill shows the collapsed look with the current number (or name, D). It does **not** expand on hover
  or focus (both arrows would be inert): no timeline runs, only the 8 % / 12 % hover/pressed layers. Click / Enter /
  Space open the desk menu (where New desk is); scroll does nothing. Accessible name and tooltip unchanged.
- When a second desk appears while the pointer is already on the pill, it expands by the normal hover rule (start
  the 30 ms dwell on the count change if still hovered).
- With always-show on, 1 ↔ 2 desks is no longer an appear/disappear: the pill just stays. Turning the key on at one
  desk runs the Appear motion; turning it off at one desk runs Disappear (Part 3.5 timings, unchanged).

### D. Show name (bottom bar only; ignored on side bars)

- The center label shows `deskName(index)` (the custom name, else "Desktop N") instead of the number, in the
  number's style (14 px, weight 500). The glyph stays. Label ellipsizes at the end.
- Pill width W = max(68, 12 + 20 + 4 + L + 12), where L = min(widest natural width over ALL current desk names,
  measured with the hidden sizer exactly like the numbers today, 160 × text-scaling-factor) in logical px, rounded
  to whole px. Every desk shares one W, so switching desks never changes the pill's width (the "three `>` clicks
  without a pointer move" rule still holds). Re-measure in the sync idle on rename, add/remove/reorder, the toggle
  and Large Text; never from allocation. A W change snaps (no animation).
- Expanded: the center segment is W wide, the track is 48 + W + 48, the slot 16 + W + 96. Generalize the Part 3.5
  slot formula: `slot.width = 2 * round(((16 + W) * appear + 96 * progress) / 2) * scale`. With the number (toggle
  off), W stays what it is today (68, or the Large Text width), so nothing changes for existing users.
- Hit zones (`lib/deskPill.js`) take W from the metrics, not a constant; add unit tests for a wide W.
- The center tooltip still shows the full name (it may be ellipsized in the pill).

### E. Desk menu motion from the taskbar = stock BoxPointer

- Today `features/panelMenuReveal.js` `_hasPanelSource` (~119) accepts the desk label's menu
  (`statusArea['andromeda-desk-label'].menu`) always, so a menu opened from the taskbar pill gets the top bar's
  pull-down reveal.
- New rule: while that menu is anchored to a taskbar pill (`DeskLabelFeature._taskbarAnchor.anchor` is set; expose
  it as a getter, e.g. `deskLabel.taskbarAnchored`, reachable from panelMenuReveal), `_hasPanelSource` returns
  false for it, for open **and** close. The menu then runs stock `PopupMenu.open()` / `close()` with
  `BoxPointer.PopupAnimation.FULL` (fade + slide from the arrow side), exactly like the taskbar's Phone Link menu
  (`_phoneMenu.open()`, taskbar.js ~3567): the same duration, curve and direction, nothing of ours on top.
- The decision is made per open/close call; any reveal state cached for the menu from an earlier top-bar open must
  not leak into a taskbar open (no leftover clip, opacity override or shadow). Opens from the top bar label and the
  secondary top-bar labels keep the reveal.
- PopupAnchor already keeps the taskbar anchor through the close animation, so close sees the same answer as open.
- `animate: false` closes (placement change, disable) still close at once.

- **Motion = the Phone Link panel's, exactly** (correction after review): the Phone Link panel opens with
  `lib/popupMotion.js` (`openAnchoredPopup` / `closeAnchoredPopup`): opacity 0 ↔ 255 and scale 0.96 ↔ 1 around the
  bar-facing edge (pivot bottom-center for a bottom bar, left-center / right-center for side bars), stock
  `POPUP_ANIMATION_TIME`, `EASE_OUT_QUAD`, no slide; reduced motion → scale stays 1; animations off → instant. The
  desk menu from the pill must look the same: open the stock menu without its own BoxPointer animation and run
  the popupMotion ease on the visible BoxPointer (or reuse popupMotion's helpers), and close the same way before
  the stock close finishes. No `-arrow-rise` slide. The probe asserts an intermediate frame with 0 < opacity < 255
  and 0.96 ≤ scale < 1, translation 0, then 255 / 1 when settled; and the reverse on close.

### Testing (Rev 1)

- Unit: `lib/deskPill.js` metrics/hit zones with W = 68 and a wide W (e.g. 196), LTR and RTL.
- `tools/run-unit-tests.sh && tools/lint.sh` + `glib-compile-schemas --strict --dry-run schemas/`.
- Probe `taskbarDeskPill` (s1, s1.6666667 at 2560x1600, s2, Large Text 1.25), add:
  - right-click the bar: the two items with the exact labels, in their own group between the first group and the
    positions; on a side bar only "Always show virtual desks"; with placement `top-bar` neither shows;
  - always-show on, one desk: slot is (16 + W) × scale, hover for 300 ms does not expand (slot unchanged), center
    click opens the menu; add a desk from the menu → still shown, no disappear/appear; key off at one desk →
    Disappear and the slot reaches 0;
  - show-name on: the label text is "Desktop 1"; with desks named "A" and a 28-char name, W is the same on both
    desks, the label of the long one is ellipsized and the pill's width ≤ (12 + 20 + 4 + 160 + 12) × scale at
    text scale 1; expanded slot = 16 + W + 96 (±1 × scale);
  - menu motion: opened from the pill, the panelMenuReveal controller holds no running reveal for it, the
    BoxPointer runs the stock open animation (its opacity starts below 255 and reaches 255, translation along the
    arrow side returns to 0), and the existing "unclipped, opaque, on the monitor and painted" checks wait for
    `!pointer._boxPointer`-animation instead of the reveal; then switch placement to `top-bar`, open from the
    label: the reveal runs as before.

### F. One gap above the taskbar (user, 2026-12-04, screenshots)

The desk menu opened from the pill draws over the taskbar. The app drawer, the Phone Link panel and the desk menu
must all keep the **same 8 dp gap** from the taskbar's resting edge (the drawer's value: `bottom = monitor bottom −
64 × scale` for the 56 dp bar, `sideDrawerGeometry` `bar.x + bar.width + 8` / `bar.x − 8 − width`).

- **App drawer:** unchanged (8 dp). It is the reference.
- **Phone Link panel** (`features/phone/panel.js` `_position` ~675): `gap = 12 * scale` → `8 * scale`, for
  bottom and side bars. `maxHeight` keeps its formula with the new gap.
- **Desk menu from the pill:** the menu's outer box (the BoxPointer's visible sheet, not the pill) ends 8 dp from
  the bar's resting edge: bottom bar → menu bottom = bar top − 8 × scale; left bar → menu left = bar right + 8 ×
  scale; right bar → menu right = bar left − 8 × scale. Centered on the pill along the bar as today and clamped to
  the work area. Anchor it to the bar edge the way the bar's own right-click menu does (`_menuAnchor` at the bar's
  edge, moved to the pill's center along the bar, plus the `andromeda-taskbar-menu` 8 px `-boxpointer-gap`), or
  set the equivalent gap; the result must hold during the stock open/close slide (E) and at s1/s1.667/s2.
  The bar's own right-click menu and the app/phone right-click menus already sit at 8: leave them.
- Measure the gap from the bar's resting rect (allocation / `getBarRect`), never from a transformed position mid
  autohide or mid-reveal.
- Probe (`taskbarDeskPill` + the phone panel's existing probe step): for a bottom, a left and a right bar, after the
  open animation settles, |gap − 8 × scale| ≤ 1 for the desk menu and the phone panel, and the drawer's gap is
  unchanged; at s1, s1.6666667 (2560x1600), s2 and Large Text.

## Rev 2 (2026-12-05): taskbar menu labels never ellipsized

User report (screenshot): "Always show virtual des…" was cut off in the taskbar's right-click menu. The bar menu
kept spec 36 Rev 3's fixed 264 px width, fit to "Always show Taskbar" before Rev 1 added longer rows.
- `.andromeda-taskbar-bar-menu .popup-menu-content`: `width: auto; min-width: 264px; max-width: auto`, so the menu
  takes its longest row's natural width (label + icon + switch), at any text scale (the review measured "Always show virtual desks" at 428 dp at 3×, past a fixed cap). App icon and phone
  menus keep 216 px.
- Probe `taskbarDeskPill` (`barMenu`): no visible row label's Pango layout is ellipsized, on every edge.

## Rev 3 (2026-12-06): the desk menu fades out when the pill leaves

User report: closing the last extra desk from the desk menu opened on the taskbar pill hides the pill (Disappear
motion), but the menu vanishes at once. Cause: `_setShown(false)` leaves the menu open; when the pill's slot hides
(~337 ms later), the menu's anchor unmaps, `DeskLabelFeature._update()` sees the unmapped taskbar anchor and calls
`PopupAnchor.reset()`, which closes with `animate: false`.
- When a pill starts leaving with `animate` true (`_setShown(false, true)`) and the desk menu is anchored to it, the
  menu closes right away with its normal animated close (section E: `closeAnchoredPopup`, `POPUP_ANIMATION_TIME`,
  fade + 0.96 scale), the same as Escape. It finishes (150 ms) before the slot hides (67 + 270 ms).
- `DeskLabelFeature.closeMenuFrom(anchorActor, {animate})`: `animate` true and the menu open → `menu.close()`;
  otherwise `reset()` as today. A snap leave (`animate` false) closes the menu and releases its grab before the
  slot hides. `stop()`, placement changes and disable keep closing at once.
- If the pill unmaps during the fade, the menu keeps its stored placement and `PopupAnchor` releases the anchor
  after the BoxPointer hides.
- The closing sheet cancels pending layout updates and keeps its last layout through the fade when a desk is removed.
- The pill's own Disappear motion and its menu-closed glyph motion are unchanged (`_menuChanged(false)` already skips
  the M1 close glyph while the pill is not shown).

## Rev — Paint the desk menu before its open ease (2026-12-07)

Cold opens could paint the transparent starting pose and then jump to the fully open sheet.
The first warm paint could start the fade while initial card focus and scroll-arrow layout were still queued.
Wait for that work and the resulting paint on the menu's output, then start the same 150 ms fade and scale
before the next redraw. Closing or destroying the menu during setup cancels the pending start.

## Rev — Paint the desk menu before its close ease (2026-12-07)

The close could spend its fade on the frame that releases the popup grab and clears focus and checked styles.
Keep the cards in place through that paint, then start the 150 ms fade and scale from the taskbar-facing edge.
A deadline lets the close finish if the output stops painting. Reopening or hiding the pointer cancels the pending start.
An instant close still hides the sheet immediately.

## Rev 4 (2026-12-07): the pill collapses while an auto-hiding bar slides away; no pill in the overview

User: "when taskbar is set to autohide and the virtual desk button on the taskbar is highlighted, moving your cursor
above the taskbar stops the virtual desk button animation from playing. Also, on the Googlebook, if you enter overview
mode, the virtual desk button goes away. Let's mimick this behavior".

### A. Collapse during the auto-hide slide
- Today a bar that starts hiding sets `_hidden`, and the pill treats that as blocked: `_animates()` turns false and
  `queueSnap()` runs `finishMotion(true)`, so an expanded or half-collapsed pill jumps to collapsed as the bar starts its
  300 ms stash slide. This happens whenever the bar hides while the pill is still open or still collapsing: the 400 ms
  hide delay has already run out (the pointer left the bar earlier, for example while the desk menu held it up), or a
  hold such as the menu ends at the moment the bar hides.
- New rule: while the bar is still visible and mapped and sliding away, the pill collapses with its normal 200 ms
  collapse (`DESK_PILL_SLIDE_CURVE`), from wherever it is. Input stays off, and nothing re-expands it (`_usable()` stays
  false). An appear or disappear motion that is running keeps running too.
- The stash slide (300 ms) outlasts the collapse, so the pill normally lands collapsed before the bar leaves. When the
  slide finishes, the bar hides, and the existing snap on `notify::mapped` false ends any motion that is left. A hide with
  no animation (reduced motion, animations off, fullscreen, session end) still snaps as today.
- A desk pin held when the bar starts hiding is still released at once (the bar's hide finishes the alignment slide).
  This rule changes only the pill's own collapse.
- Side taskbars follow the same rule.

### B. No pill in the overview
- From the overview's `showing` to its `hiding`, `deskPillState().shown` is false on every bar, including with
  "Always show desk button" on. The pill runs its Disappear motion while the overview opens, and its Appear motion when
  the overview starts to hide. That includes gesture-driven overview: a swipe that is canceled emits `hiding` as well.
- Drive it from `Main.overview.visibleTarget`. Sync the pills directly in the `showing` and `hiding` handlers instead of
  through the idle, so the motion starts together with the overview's own motion.
- If the bar is stashed (auto-hide) when the overview starts showing, it slides in without the pill: the pill is
  already gone and must not play its Disappear motion on the incoming bar.
- An open desk menu closes with its normal animated close (Rev 3), as when the pill leaves for any other reason.
- `canShowDeskPill()` keeps its meaning. The taskbar's right-click toggles and the menu anchoring rules are unchanged.

### Testing (Rev 4)
- Probe `taskbarDeskPill`, with `taskbar-always-show` false and a window under the bar:
  - Hover the pill so it expands, then move the pointer above the bar while the hide delay has already run out (open
    the desk menu, move away, close it with Esc). Sample the pill's progress each frame while the bar slides: it falls
    through at least three in-between values, the bar's translation is still changing during those samples, and
    the pill ends collapsed and hidden with no CRITICAL.
  - The same case with `enable-animations` off snaps, as today.
- Overview: open the overview with the pill shown (two desks, and again with one desk and "Always show" on). Sample
  presence: it eases from 1 to 0 during the opening and the slot ends hidden. On hide it eases back to 1. Repeat with
  the bar stashed first: no presence frames between 0 and 1 while the bar slides in. Repeat on a side bar.
- At scale 1, 1.667 and 2.

### C. Desk-switch motion on an auto-hiding bar

User: "when taskbar is set to autohide, switching virtual desks will not play the animation for switching desks on the button".
Switching from the covered desk to the empty desk plays S1 next and shows the number roll as the bar slides in.
Switching from the empty desk to the covered desk plays S1 previous and shows the number roll as the bar slides away.
With the pointer holding the bar open, keyboard switches in both directions play S1 and show the number roll.

Rev 2026-12-10 — A stashed bar starts S1 and the number roll for the latest desk switch when its pill glyph maps.

## Rev — Overview timing with the taskbar present (2026-12-07)

The overview probe checks the rendered state against its Clutter tick and records wall time and late paints for diagnosis.
With the taskbar off and no icon geometry, consecutive paints jumped from 0.036 to 0.587 during a 146 ms frame gap.
That crossing satisfies the timed sample if both rendered previews still follow the expected fallback path.
Finger-driven samples still require their requested progress, and the desk pill keeps its specified motion.

## Rev 2026-12-10: the overview Disappear starts when the overview starts moving
The overview holds its opening clock through setup and its first paint, which took ~95 ms at 1.667 after a desk was
added (Beta 11 release confirmation, taskbarDeskPill "two desks in overview"). The pill started its 100 ms Disappear on
`showing`, so the whole fade fell inside that frame and the pill vanished in one step.
- `deskPillState().shown` still turns false on `showing` (Rev 4 B).
- On `showing`, the pill's appear and presence timelines start when the overview controls' state adjustment leaves
  `ControlsState.HIDDEN`, so the Disappear runs alongside the overview's own motion.
- Any other target (overview hiding, a reversal, a forced snap, teardown) drops the wait and runs as before.
- `tools/desk-pill-test.js` pins the order, reversal and forced snap.

## Rev 5 (2026-12-15): the taskbar is the only place for the desk switcher
User: "remove the ability to add button to the top bar", clarified as the setting that puts the desk name and desk switcher in the
top bar. Picked **Taskbar only**: both "Top bar" and "GNOME desk dots" go, and so does the setting. The overview does not change.
Supersedes Part 2 items 1-3 and 5 here, the top bar label of spec 69 and the secondary labels of spec 84.

- **Settings:** the "Desk switcher" row (Top Bar > Bar) and its search entry are removed. "Always show virtual desks" and "Show virtual
  desk name" in the taskbar's right-click menu stay. No migration: a stored `top-bar` or `gnome` is ignored, so those users get the taskbar pill.
- **Schema:** `desk-switcher-placement` and `desk-label-enabled` stay in the schema but nothing reads them. After an update the old
  code runs until sign-out, and an extension restart in that time loads the new schema: reading a missing key aborts the Shell.
- **Top bar:** Andromeda never adds a desk label, on any monitor. GNOME's Activities button is hidden while both
  `desks-enabled` and `taskbar-enabled` are true, and is stock otherwise (there is no pill then, so the top bar must keep a way into
  the overview). This follows both keys live.
- **Desk menu:** unchanged. `features/deskLabel.js` (feature id `desk-label`) now only owns the menu the taskbar pill opens:
  cards, rename, combine, close, New desk, keyboard, tooltips on the menu's own buttons, motion and focus return. Its
  `andromeda-desk-label-*` menu class names stay.
- **Pill eligibility:** `desks-enabled`, and the primary monitor or `workspaces-only-on-primary` off. No placement check.
- **Tips and nudge:** the Desks tip's first step reads "Add a desk from the overview, or from the desk switcher on the taskbar."
  The Desks nudge always points at the taskbar.
- **Known limit:** with `taskbar-enabled` false (no settings row turns it off), "Try it" on the Desks tip in Explore does nothing,
  because there is no pill to open. Its steps still name the overview.
- **Known limit (older than Rev 5):** with two or more desks and a centered taskbar, the pill returns while the overview closes and
  moves the icons by half its slot (42 px). A minimized window's preview still flies to the icon's place from before that; it is
  almost fully faded by then.
