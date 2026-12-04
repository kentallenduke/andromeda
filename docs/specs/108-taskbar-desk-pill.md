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
