# 12 Googlebook desks and overview

Replaces the earlier ChromeOS placeholder (user request 2026-11-02: "desks/overview from
Googlebook"). The overview follows the desktop workspace and window-preview behavior
described below. Public reference: [Launcher3 Quickstep views](https://android.googlesource.com/platform/packages/apps/Launcher3/+/master/quickstep/src/com/android/quickstep/views/).

Built in four commits, in order: **part 1** desks model and shortcuts, **part 2** overview
look (backdrop, desk cards, add/close desk, Clear all), **part 3** window arrangement and
preview headers, **part 4** desk switch animation. Keep the existing workspace edge bounce
(`features/workspaceWall.js`) and rounded cards (`features/workspaceCorners.js`) working with
each part. GNOME's overview code changes each release: keep overrides small (patch prototypes
or instance methods, restore every one in disable()) and check that each patched method exists
before patching (skip that override, logging once, if it doesn't).

## What the Googlebook does (reference)

- **Desks** are screen-shaped cards in Overview's carousel, one per desk, in stable creation
  order, each showing all of that desk's windows (minimized ones included) packed into rows.
  An **Add desk** button (56 circle) follows the last desk. A desk's close button (hover)
  removes the desk **and closes its windows**; the last desk can't be removed. No desk names.
- **Limit**: 4 desks, across all displays; at the limit
  the Add button turns invisible (keeps its slot).
- **Shortcuts**: Super+Ctrl+[ / ] previous/next desk; Super+Shift+[ / ] move the focused
  window to the previous/next desk and follow it. No wrap at the ends. Ignored while Overview
  is open. Overview itself: Super+Tab, the taskbar's recents button, a 3-finger swipe up.
- **Overview**: the taskbar stays visible (autohide suspended). Clicking a desk card
  activates that desk; clicking a window activates the desk and that window (unminimizing
  it). Clicking empty background leaves Overview to the desktop. Clear all, at the start of
  the carousel, closes every window and removes all desks but one. Fullscreen (non-desktop)
  Android apps get a separate small-card grid: GNOME has no such tasks, so skip it.

## Decisions for GNOME (2026-11-02, while the user was away; revisit if they disagree)

- Desks = GNOME workspaces. Overview = GNOME's overview (window picker state), restyled, not
  replaced. Its entry points stay GNOME's (touchpad gesture, Super+S, the hot corner if
  enabled); **Super+Tab is not rebound** (spec 10 keeps it GNOME's app switcher).
- GNOME shows one workspace strip per primary monitor (workspaces span monitors unless
  `workspaces-only-on-primary`); Andromeda follows GNOME there: the 4-desk limit counts GNOME
  workspaces.
- Overview search: GNOME's overview search stays reachable (type to search), but the entry is
  hidden like the Googlebook (search lives in the app drawer); typing still starts a search.
- The Googlebook's spring physics are kept only for the desk switch (part 4), as the user asked
  for the Googlebook desks; everything else uses the timings below or GNOME's defaults.

## Part 1: desks model and shortcuts

- Feature `desks` in `extension.js`, modes `['user']`, file `features/desks.js`. Keys:
  - `desks-enabled` (b, default false): "Googlebook desks and overview". Prefs row in the
    "Desktop layout" group.
  - `desks-switch-previous` (as, `['<Super><Control>bracketleft']`), `desks-switch-next`
    (`['<Super><Control>bracketright']`), `desks-move-previous`
    (`['<Super><Shift>bracketleft']`), `desks-move-next` (`['<Super><Shift>bracketright']`):
    `Main.wm.addKeybinding`, `Shell.ActionMode.NORMAL`, removed in disable(). Before adding,
    check GNOME's own bindings (`org.gnome.desktop.wm.keybindings`, `org.gnome.shell.keybindings`,
    `org.gnome.mutter.keybindings`) for the same accelerators and log a conflict once (don't
    change GNOME's).
  - `desks-saved-dynamic` (s, default '') and `desks-saved-count` (i, default 0): internal.
- **Static workspaces while enabled**: in enable(), if `desks-saved-dynamic` is '' save
  `org.gnome.mutter dynamic-workspaces` ('true'/'false') and
  `org.gnome.desktop.wm.preferences num-workspaces` there, then set `dynamic-workspaces` false
  and `num-workspaces` to the current workspace count clamped to 1..4 — but never below the
  index of the last workspace that has a window + 1 (never strand windows: a user who had more
  than 4 non-empty workspaces keeps them; Add stays hidden until the count is under 4). In
  disable(), restore and clear the saved keys **only when the user turned it off**
  (`desks-enabled` false or `extension.disablingExtension`, exactly as spec 11 does for the
  title bar layout); a lock never touches them.
- **Desk operations** (methods used by parts 2 and the shortcuts):
  - `addDesk()`: if count < 4, `num-workspaces` + 1 (the new desk is appended; don't switch to it).
  - `removeDesk(index)`: refused when it's the only desk. Close every window on it
    (`window.delete(global.get_current_time())` for each NORMAL/DIALOG window whose workspace
    is that one, skipping on-all-workspaces windows), then wait until they're gone (unmanaged)
    or 5 s pass. If windows remain (apps that asked to save), leave the desk in place and stop.
    Otherwise remove the workspace (`workspaceManager.remove_workspace(ws, time)`; with static
    workspaces, then set `num-workspaces` to the new count) so later desks shift down, and
    activate the neighbor (the previous one, or the next if it was the first) if it was active.
  - `switchDesk(delta)`: activate the neighbor of the active workspace; no wrap; no-op while
    the overview is visible.
  - `moveWindow(delta)`: move the focus window (NORMAL, not on all workspaces) to the
    neighbor and activate it with that window focused (`activate_with_focus`); no wrap.
- Edge bounce (`workspaceWall.js`) already plays at the ends; the shortcuts at an end should
  trigger it the same way GNOME's own switch-to-workspace-left/right does at the end, if that
  hook is exposed; otherwise do nothing.

## Part 2: overview look

All sizes logical px. Colors from `dynamicColor.js` (add rules there, sizes in stylesheet.css,
class prefix `andromeda-desks`). `bubbleColors()` already computes the two surfaces:
`panel` = surfaceEffect0's solid fallback, `tile` = surfaceEffect1.

- **Backdrop**: the overview background is the `panel` color, opaque (the Googlebook's
  no-blur fallback `customColorSurfaceEffect0Fallback`), instead of GNOME's dimmed wallpaper.
  Fade it in/out with the overview's own progress (follow `Main.overview._overview.controls`
  state adjustment, as GNOME's background dim does), so gestures stay smooth.
- **Hidden**: the search entry (keep type-to-search working: hide the entry's actor, not the
  search controller), the workspace thumbnails (`ThumbnailsBox`; make sure GNOME no longer
  reserves space for them), and the dash (already hidden by the taskbar; hide it here too when
  the taskbar is off). The taskbar stays visible during the overview (it already does).
- **Desk cards** (GNOME's workspaces in the window picker):
  - Size: the display's aspect ratio, scale `min(0.7, availW / monitorW, availH / monitorH)`,
    centered in the available box, where the available box is the monitor's work area minus a
    side margin of **64** on each side (`overview_grid_side_margin`). Spacing between
    neighboring cards **44** (`overview_page_spacing`, sw720dp). Do this by overriding the
    workspaces box / per-workspace scale in GNOME's allocation code (look at
    `overviewControls.js` `_computeWorkspacesBoxForState` and `workspacesView.js`
    `WorkspacesView` layout); neighbors stay side by side horizontally as GNOME already
    shows them, scrolled with the active one centered.
  - Look: radius **28**, background `tile` color, no wallpaper inside (hide the
    WorkspaceBackground's wallpaper in the picker, keep it for the app-grid strip if GNOME
    still uses one). Update `workspaceCorners.js` so the window-picker corners use 28 and the
    `panel` backdrop color for its corner quads.
  - States: hover: 3px border in primary, drawn 2 outside the card (`task_hover_focus_*`);
    keyboard focus: 3px border in outline, 2 outside. Fade 300 ms in, 133 ms out,
    cubic-bezier(0.05, 0.7, 0.1, 1). No separate "active desk" ring (the centered card is
    the active one).
  - Click on the card's empty area: activate that desk and leave the overview. Click on a
    window: GNOME's behavior (activates its workspace and the window).
  - **Close button**: shown on card hover (fade 300/133 ms, same curve), a 24 circle icon button
    (`window-close-symbolic`, 16 icon, background surfaceContainerHigh, icon onSurface) at the
    card's top-right, 8 inside the corner. Hidden when only one desk exists. Click →
    `removeDesk(index)`. Delete/BackSpace on a keyboard-focused card does the same.
- **Add desk**: a **56×56** circle (radius 28, padding 10) after the last card, vertically
  centered on the cards, 44 after the last card's edge; background `surfaceBright`, icon
  onSurface (draw our own `icons/desk-add-symbolic.svg`: two overlapping rounded rects with a
  plus at the lower right, fill-only geometry like spec 11's icons). Accessible name and
  tooltip "New desk" (spec 11's tooltip look). Click → `addDesk()`; the new card slides in
  beside it, the view stays on the current desk. At 4 desks: invisible but keeps its slot
  (opacity 0, not reactive). Fade its content 50 ms on show/hide.
- **Clear all**: a pill button before the first card, vertically centered: 14px, weight 600,
  padding 4 16, max height 48, radius 28, background `surfaceBright`, text onSurface, label
  "Clear all". Click → close every window on every desk, then remove all desks but the first
  (same 5 s / save-prompt rule as removeDesk; desks that still have windows stay).
- Keep GNOME's overview open/close animations (README: no spring motion), and the existing
  workspace corner rounding in both directions.

## Part 3: window arrangement and preview headers

Replace GNOME's window-picker layout strategy (`workspace.js` `UnalignedLayoutStrategy`
`computeLayout`/`computeWindowSlots`, or whatever GNOME 51 uses; patch the prototype, restore
it in disable()) with the packing in `lib/deskLayout.js`. For public background on the fit-and-balance
approach, see [Chromium's overview grid](https://chromium.googlesource.com/chromium/src/+/8146efb2e33a99921ee3c7c744f081acb785626f/ash/wm/overview/overview_grid.cc).

The packer takes frame dimensions and a header height. It finds integer row heights,
subtracts the header height before calculating each preview's width, and uses the full
right inset with gaps between cards. The original reference used a trailing 24 dp gap.
Use the rest of the sizing rules below:

- Input: each window's frame rect, in **stacking order** (GNOME gives them sorted; keep the
  order GNOME passes; the Googlebook doesn't sort spatially). Minimized windows are included
  (GNOME already shows them in the picker).
- Work in the monitor's coordinates (layout before scaling into the card), with the gaps and
  margins divided by the card scale so they come out at their logical size on the card.
- Margins of the effective bounds: one window: **72** on every side. Several windows in one
  row: **24** left/right, **72** top/bottom. Several rows: **24** left/right, **72** top,
  **24** bottom. Gaps: **24** horizontal and vertical. Minimum window width **72**.
  At most **5** rows.
- Packing at a common row height H: every window gets width `floor(w × (H − headerHeight) / h)`; place left to
  right with the 24 gap; when `x + width > right`, start a new row (y += H + gap; stop
  if `y + H + gap > bottom`); unplaced windows are hidden (GNOME: give them no slot / opacity 0).
- Height search: lower = max(gap, floor((effH − 5·gap) / 6 + 1)) when that numerator is
  positive (else gap), raised to max(gap, max over windows (floor(72 × h / w) + headerHeight)); upper =
  max(lower, effH + 1). Binary search integer H: raise lower while everything fits, lower
  upper when it doesn't; stop when the midpoint truncates to lower.
- Width balancing at that H: shrink the right edge to (longest row end − 1) while all windows
  still fit and (longest − shortest row end) doesn't grow; on failure widen by one and repack.
- Try the one-row margins first; if the result has several rows, redo with the multi-row
  margins. If only some fit, repack just those. Center each row horizontally and the block
  vertically; round outward to integers.
- Closing a window inside a desk in the overview: GNOME re-runs the layout; that's fine.
- **Preview header**, **26 dp** high, always visible above each window preview
  instead of GNOME's hover-only title: app icon **18**, title (12px, one line, ellipsized),
  and a **20** close button (48 hit area) at the end; padding 6 12, gap 8, radius 16, background
  surfaceContainerHigh, text onSurface. It sits on top of the preview's
  top edge, inside the window slot (the slot's height includes it). GNOME's own title label
  and close button on the preview are hidden. Window hover/focus borders: hover primary,
  keyboard focus secondary, 3 px, 2 outside.

Superseded by spec 83 B3 (2026-11-25).

## Part 4: desk switch animation

Replace GNOME's workspace switch
slide (full monitor width) **for keyboard/programmatic switches only**; touchpad swipes keep
GNOME's gesture tracking (with the existing edge bounce).

- Outgoing and incoming desks move horizontally in the switch direction by **25%** of the
  monitor width (outgoing 0 → ∓25%, incoming ±25% → 0), spring stiffness **800**, damping
  ratio **1.0**, initial velocity 0.
- Outgoing windows fade 1 → 0 with a spring of stiffness **3800**, damping **1.0**, starting
  when the translation reaches **10%** of its progress; incoming windows fade 0 → 1 with
  stiffness **800**, damping **1.0**, starting at **40%**. Stop a spring when the change is
  below 1/256 (opacity) or 0.5 px.
- Model the springs analytically and drive them from a Clutter.Timeline new-frame (as spec 10
  rev 4 does), never `set_progress_func`. The wallpaper doesn't move.
- Hook: GNOME 51's `WorkspaceAnimationController` / `windowManager.js` `_switchWorkspace`
  (read the stock source first); keep the patch minimal, restore it in disable(), and fall back
  to GNOME's animation for any case not covered (gestures, multiple monitors with
  workspaces-only-on-primary off… check both).
- Animations off: instant switch, like GNOME.

## Testing

- Part 1 probe (keyfile settings only; never gsettings): enabling sets static workspaces and
  saves the originals; disabling via the toggle restores them, a feature disable from
  locking doesn't. addDesk stops at 4; removeDesk closes the desk's windows (the probe's GTK
  window) and shifts later desks down; the last desk can't be removed; a window that refuses
  to close keeps its desk. Each shortcut handler: switch/move with no wrap, move follows the
  window, no-op in the overview.
- Part 2 probe: in the overview, the search entry, thumbnails and dash are hidden and take no
  space; desk cards have the display aspect, scale ≤ 0.7, 44 apart, radius 28; the Add button
  exists after the last card and becomes invisible at 4; the close button appears on hover and
  removes the desk; Clear all closes the test windows and leaves one desk; backdrop color is
  the panel color. `PROBE_MODE=shots`: `desks-overview.png` (3 desks, windows on two),
  `desks-overview-dark.png`, `desks-overview-full.png` (4 desks, Add invisible).
- Part 3 probe: feed the layout function fixed rect sets (1 window; 3 same-size; 6 mixed
  aspect; 12 small) and check margins, gaps, row count ≤ 5, aspect preserved within 1 px,
  rows centered; plus a live overview with two windows. Shot `desks-layout.png`.
- Part 4 probe: switch with the shortcut and sample the outgoing/incoming actors' translation
  and opacity at a few frames; a touchpad-style switch still uses GNOME's animation.
- Every part: `state=1`, `DONE`, no new `JS ERROR`/`CRITICAL`/"Can't update stage views", and
  disable() leaves the overview exactly stock.

## *Rev 2* ChromeOS desk bar, unlimited desks, blurred wallpaper (user request 2026-11-02)

The user rejected the 4-desk limit and the desk-card carousel. They asked for: workspaces
"infinite like GNOME", the **ChromeOS virtual desk bar** at the top of Overview (named desk
previews, rename in place, New desk), Overview's wallpaper **blurred like the Googlebook**
(video: Mishaal Rahman’s “Tip 6: Improve your multitasking with virtual desktops”), dragging a window onto another desk to move
it, no jump of windows when Overview opens, and no swipe-up into GNOME's app grid while this
feature is on. Below the bar Overview shows **only the current desk's windows** (user choice).
This rev replaces part 1's 4-desk limit and all of part 2's carousel items (desk cards,
Add-desk circle, card close button, Clear all, opaque `panel` backdrop). Parts 3 (window
packing, preview headers) and 4 (desk switch animation) stay.

Public Chromium references: [desk bar and previews](https://chromium.googlesource.com/chromium/src/+/main/ash/wm/desks/)
and [overview grid](https://chromium.googlesource.com/chromium/src/+/8146efb2e33a99921ee3c7c744f081acb785626f/ash/wm/overview/overview_grid.cc).
Read them for details left open in this section. Draw original icons.

### Part 5: desks model

- **No limit.** Desks stay GNOME workspaces with dynamic workspaces off while the feature is
  on (part 1's save/restore of `dynamic-workspaces`/`num-workspaces` stays; drop the clamp to
  4, keep "never strand windows"). Desks are explicit like ChromeOS: created by New desk,
  removed by the desk's close actions; an empty desk is never removed by itself.
  "Infinite like GNOME": Super+Shift+] (move window to next desk) on the last desk creates a
  new desk and moves the window there (GNOME always has an empty workspace to move to);
  dropping a window on New desk does the same. Super+Ctrl+] on the last desk still bounces.
- **Names**: stored in `org.gnome.desktop.wm.preferences workspace-names` (GNOME's own key,
  so other tools see them). An empty entry shows the default `Desk N` (N = 1-based position,
  renumbering as desks shift, like ChromeOS's unnamed desks). Trim whitespace; max 300 chars
  (`DeskTextfield::kMaxLength`), elide with … in the label. Adding/removing a desk shifts the
  names array with the workspaces. Disabling the feature leaves the names.
- **Remove** (ChromeOS `DeskCloseType`): *Combine* moves the desk's windows to the neighbor
  (the previous desk, or the next if it's the first; `GetCombineDesksTargetName`) and removes
  the desk; *Close desk and windows* is part 1's `removeDesk` (5 s wait, a refusing window
  keeps the desk). The last remaining desk can't be removed.

### Part 6: Overview layout and the desk bar

- **Backdrop**: blur the wallpaper by **30 dp**. Apply a
  `Shell.BlurEffect` (mode ACTOR) to the overview's background actor(s) on each monitor, with
  its radius following the overview state adjustment (0 on the desktop → full at the window
  picker), so gestures stay smooth. Map Android's blur radius to Shell's: Android sigma ≈
  0.57735·r + 0.5 ≈ 17.8 px; set Shell's `radius` to the value giving that sigma (read
  `shell-blur-effect.c`'s conversion; GNOME 51 uses `radius` in px). No tint or dim on the
  wallpaper (GNOME's overview vignette/dim off while the feature is on). Brightness unchanged.
  Check frames ~4.6 s and ~7.0 s of the video. Keep it cheap: one blur per monitor, no blur
  repaint when nothing changes.
- **Windows area**: only the active desk's windows, laid out with part 3's packing in the
  box from the desk bar's bottom to the work area's bottom (taskbar excluded). No card:
  no tile background, no corners, no neighbor desks (GNOME's other workspaces in the picker
  get opacity 0 and no input; the active one fills the box at scale 1, not ≤ 0.7). Clicking
  empty space still leaves Overview. `workspaceCorners.js` must not draw window-picker
  corners while this feature is on. Window previews keep part 3's headers.
- **Desk bar** (ChromeOS `OverviewDeskBarView`), a full-width bar at the top of each
  monitor's work area inside Overview, above the windows area:
  - Background: `panel` color at 80% (ChromeOS `kColorAshShieldAndBase80`) over the blurred
    wallpaper; no corners (`kDeskBarCornerRadiusOverview` = 0). Slides down from above with
    Overview: expanded bar **350 ms**, zero-state bar **250 ms**, ACCEL_20_DECEL_100 =
    cubic-bezier(0.2, 0, 0, 1); follows the overview progress during gestures.
  - **Zero state** (one desk and no window drag in progress): height **40**; centered row,
    spacing 8, y 6: a "Desk 1" button (the desk's name, pill, height 28) and a "New desk"
    button (`+` icon, 28×28 circle). Clicking either expands the bar (New desk also creates
    the desk); see `desk_icon_button.cc` for both.
  - **Expanded** (two or more desks, or a drag in progress): height = previewH + **64**
    (`kExpandedDeskBarHeight`). previewH = clamp(monitor height / 12, **48**, **140**), or
    / 8 when the monitor width ≤ 600; preview width = previewH × monitor aspect. Mini views
    start at y **16**, **12** apart, centered as a group; when they don't fit, the row
    scrolls horizontally with scroll buttons **36** wide at the ends, fade gradients **40**,
    scroll animation **250 ms**, minimum side padding **32**.
  - **Mini view** = preview + **8** + name. Preview: the desk's wallpaper (unblurred) and its
    windows scaled (reuse GNOME's `WorkspaceThumbnail` from `workspaceThumbnail.js` for the
    content if it fits; it already clones windows and accepts window drops), radius **8**.
    The active desk has a **2 px primary** ring drawn 2 outside (`kDeskBarDeskPreviewViewFocusRingThicknessAndPadding` = 4
    total); keyboard focus ring the same in `outline`. Hover: preview gets an onSurface 8%
    overlay. Click: activate that desk and leave Overview.
  - **Name** under the preview: a single-line `St.Entry`/`Clutter.Text`, min width 56,
    centered, 14 px; shows the elided name. Click → edit in place: a rounded field (radius 8)
    with a 2 px primary border (the user's screenshot), text not elided, cursor at end.
    Enter or focus loss commits (empty → back to the default), Escape reverts, Tab moves on.
    Typing in it must not start GNOME's overview search.
  - **Hover actions** (`DeskActionView`), top-right of the preview, **4** margin: a combine
    button (only when the desk has windows; tooltip "Combine with <neighbor name>") and a
    close button (tooltip "Close desk and windows"), 24 circles, surfaceContainerHigh with an
    onSurface 16 icon, our own SVGs. Hidden with one desk. Right-click / Shift+F10 on a mini
    view opens a small menu with the same two items.
  - **New desk** button after the last mini view, same size as a preview, radius 8,
    background surfaceContainer, a 20 `+` icon centered, label "New desk" below like a name.
    Click: append a desk (don't switch), then focus its name field empty for typing (the
    user's screenshot); if left empty it becomes `Desk N`.
  - **Animations** (`desk_mini_view_animations.cc`): add — the new mini view scales from
    0.6 and fades in (scale 150 ms, fade 100 ms after a 100 ms delay), the others shift 200 ms;
    remove — the mini view fades out 200 ms, the others shift 150 ms; all
    ACCEL_20_DECEL_100. Zero → expanded: 150 ms. Animations off: instant.
- **Swipe up**: while the feature is on, the overview gesture stops at the window picker:
  a 3/4-finger swipe up from the desktop opens Overview and a further swipe up does nothing
  (patch the overview controls' gesture so its snap points exclude APP_GRID; GNOME's own app
  grid stays reachable only if the user turns the feature off). Super+A and the taskbar's
  app drawer keep their current behavior. (2026-12-16: Super+A does nothing while the app drawer is on; spec 10.)

### Part 7: drag a window to another desk

- Window previews in Overview are already GNOME DND sources. Each mini view and the New desk
  button are drop targets (`_delegate` with `handleDragOver`/`acceptDrop`; `WorkspaceThumbnail`
  already has them). While a window is dragged over a mini view: the preview gets a primary
  30% overlay (`kHighlightTransparency` 0.3 × `kColorCrosSystemHighlight`). Drop on a desk:
  `window.change_workspace_by_index(index, false)`; the window leaves the current desk's
  grid (GNOME re-lays out) and appears in that mini view; the active desk doesn't change;
  Overview stays open. Drop on New desk: create a desk and move the window there. Dropping
  on the current desk or outside: GNOME's normal cancel.
- Starting a window drag in zero state expands the bar so the targets exist; it stays
  expanded after the drop if there are now two desks, else collapses.
- Windows on all desks (sticky) can't be dropped onto a desk (refuse the drop, like ChromeOS's
  toast; no toast needed).

### Part 8: windows must not jump when Overview opens

The user sees windows jump/reshuffle while Overview opens. Find the cause with
`PROBE_MODE=motion` filmstrips of opening Overview with 2, 3 and 5 windows (the debug motion
trace tool, `tools/motion`): every preview must move monotonically from its desktop position
straight to its final slot, with no slot reassignment, no size snap and no second layout
pass mid-transition. Likely suspects: the part 3 packing running with different inputs on
the first frames (header height or card scale not yet known, `Meta.Window` frame rects
read before/after allocation, stacking order changing as the overview takes focus), GNOME
re-running `computeLayout` when our headers allocate, or the part 2 per-workspace scale
override changing mid-transition. Fix it so the final layout is known at the first frame
and stays fixed for the whole transition (and the same on close).

### Testing (rev 2)

- Probe: add 6 desks (no limit), rename one via the name field, remove one by Combine (its
  window ends on the neighbor) and one by Close; `workspace-names` follows the shifts;
  Super+Shift+] on the last desk creates a desk and moves the window.
- Overview: blur effect present and its radius ≈ full at the picker, 0 at the desktop;
  bar height = previewH + 64 (or 40 in zero state); mini views 12 apart; only the active
  desk's windows visible; GNOME's other workspaces hidden and unreactive; no search entry,
  thumbnails or dash.
- Drag: simulate a DND drop of the test window's preview onto mini view 2 (call the
  target's `acceptDrop` with the preview as source) → window on workspace 2, Overview still
  open; onto New desk → a new last desk holding it.
- Swipe: drive the overview swipe tracker past the picker; state never exceeds 1.
- Jump: the motion filmstrip check from part 8 passes.
- `PROBE_MODE=shots`: `desks-bar-zero.png`, `desks-bar.png` (3 desks, one renamed, the
  window picker below over the blurred wallpaper), `desks-bar-rename.png`,
  `desks-bar-drag.png` (drag over a mini view), dark variants of the second.
- Every part: `state=1`, `DONE`, no new `JS ERROR`/`CRITICAL`/"Can't update stage views";
  disable() restores the overview exactly (blur removed, gesture snap points stock).

## *Rev 3* Googlebook overview with GNOME's workspace thumbnails (user request 2026-11-03)

The user: the overview is "so glitchy"; use the **Googlebook overview layout instead of the
ChromeOS one**, with **GNOME's own workspace thumbnails ("squares") as the previews at the
top** instead of the ChromeOS desk bar, and **follow the Googlebook motion** in the video
Mishaal Rahman’s “Tip 6: Improve your multitasking with virtual desktops”
(2880×1800 at 2×: 1 video px = 0.5 logical px; it is VFR, so read times from
`ffprobe -show_entries frame=pts_time`, not frame counts).

This rev **removes the ChromeOS desk bar** (part 6's bar, mini views, zero state, rename
field, scroll buttons, mini-view animations; part 7's custom drop targets) and **brings back
the desk cards** of part 2, changed as below. It keeps: part 5's model (no desk limit, names
in `workspace-names`, Combine / Close desk and windows, Super+Shift+] creating a desk), part
6's blurred wallpaper backdrop and the swipe-up stop at the window picker, part 3's packing
(now inside each card), part 4's keyboard switch animation, and part 8 (no jump).

The shape of the Googlebook overview is GNOME's own overview shape: the active workspace big
in the middle, its neighbors beside it horizontally, a thumbnail strip above. So build this
by **restyling GNOME's overview, not by replacing it**: stock `WorkspacesView` /
`WorkspaceBackground` / `ThumbnailsBox` stay in charge of layout, scrolling, DND and the
open/close transitions; we change sizes, colors, timings and add a few children. Every
patch is a small prototype/instance override restored in disable(), checked to exist first.
Read the stock 51 sources first (`overviewControls.js`, `workspacesView.js`, `workspace.js`,
`workspaceThumbnail.js`, `overview.js`, `layout.js`; carve them from libshell as in the
"stock shell source" recipe) and cite the method you override in a comment.

### What the video shows (measured, logical px on a 1440×900 display)

- **Card** (one per desk = GNOME's `WorkspaceBackground` in the picker): 1008×630 for
  1440×900, i.e. **scale 0.7** of the monitor, centered horizontally, vertically centered in
  the work area (top bar to taskbar). Radius **28**. Fill: a neutral translucent surface over
  the blurred wallpaper (looks like ~#9aa0a6 at ~70% over the light wallpaper): use the
  `tile` color from `bubbleColors()` (surfaceEffect1) and tune its alpha against the frames
  at 4.4 s and 6.5 s with `PROBE_MODE=shots`. No wallpaper inside the card.
- **Neighbor cards** peek at the screen edges, **44** apart (part 2's value; the stock
  WorkspacesView already places neighbors: change the spacing, not the mechanism).
- **Desk chip** at the card's top-left, **10** inside: pill height **30**, radius 15,
  padding 0 12 0 8, background surfaceBright, text onSurface 14 px; a 16 px desk icon
  (our `icons/desk-add-symbolic.svg` family: draw a plain `desk-symbolic.svg`), the desk
  name (`Desk N` default, elided past 200 px), and a 16 px chevron-down. Click opens a menu
  (spec 11's popup look) with **Rename**, **Combine with <neighbor>** (only when the desk
  has windows and another desk exists), **Close desk and windows** (not on the last desk).
  Rename turns the label into an in-place entry (keep part 6's rules: Enter/focus-out
  commits, Escape reverts, empty → default, typing must not start overview search;
  `editable` false until focused, AGENTS.md).
- **Hover**: a **3 px primary** ring drawn **2 outside** the card (fade 300 ms in / 133 ms out,
  cubic-bezier(0.05, 0.7, 0.1, 1)) and a **close button** at the card's top-right, **10**
  inside: 20×20 circle, background primary, `window-close-symbolic` 12 px in onPrimary
  (hidden when only one desk). Click → Close desk and windows. Keyboard focus: same ring in
  `outline`.
- **New desk button**: a **48** circle, background surfaceContainerHigh, our desk-add icon
  20 px onSurface, centered vertically on the cards, **44** right of the **active** card's
  edge on the overview layer (it rides along when the cards scroll and fades out 100 ms
  while a scroll runs, in at the end). Tooltip "New desk": the taskbar tooltip's look without
  its arrow (radius 28, padding 8 16, 14 px, surfaceContainer with onSurface, no min-height),
  centered over the button, 8 above it, on whole pixels, kept on the button's monitor. Click →
  add a desk at the end and scroll to it (the video does this: the new empty card slides in and becomes active).
- **Window previews** inside the card: part 3 packing in the card's box. The header (video
  4.4 s) is a **title strip flush with the window's top edge**, the same width as the window,
  not a floating pill: height **26**, top corners radius 10 (the window's bottom corners
  radius 10 too), background primaryContainer at ~60% over white (light) / surfaceContainerHigh
  (dark), app icon 14 left at padding 8, title 13 px onSurface, gap 6, close X 14 px at the
  right with padding 8 (48 hit area). Replace the current pill header with this.
- **Thumbnails**: GNOME's stock `ThumbnailsBox` at the top, stock size and behavior (click
  switches desk, drop a window to move it), shown whenever the feature is on, even with one
  desk (override its should-show logic). Restyle only: thumbnail radius 8, the active
  indicator 2 px primary. It must sit in the top bar → card gap without pushing the cards
  below 0.7 scale; if it doesn't fit at 0.7, shrink the card scale (min 0.6), never overlap.

### Animations (copy the video)

Times measured from the frames (start = first changed frame):

1. **Open** (desktop → overview, video 1.70–2.18 s): one motion of **~450 ms**,
   slow start / fast middle / soft end → use cubic-bezier(0.2, 0, 0, 1) at **450 ms**.
   Windows move from their desktop positions straight to their slots while the workspace
   shrinks to the card; the card fill fades **0 → 1 between 30% and 70%** of the progress
   (it's invisible at the start, so the wallpaper never shows a hard card edge); the
   wallpaper blur ramps 0 → full with the progress; neighbor cards and thumbnails slide in
   with the same progress. **After** the motion ends, the window headers, chip and close
   affordances fade in **100 ms** (video 2.27–2.43 s; headers are not visible while moving).
2. **Close into a desk** (overview → desktop, video 7.10–7.45 s, **~350 ms**, same curve):
   the chip, headers, close button, New desk button and the card fill fade out in the
   **first 100 ms**; the active workspace grows to full screen (neighbors slide off the
   edges, which stock already does); the blur ramps to 0 over the full 350 ms.
3. **Scroll between desks in the overview** (clicking a thumbnail / New desk / keyboard,
   video 5.41–6.0 s): cards slide horizontally **~550 ms**, cubic-bezier(0.2, 0, 0, 1).
   The hover ring follows the card under the pointer.
4. Gestures (3/4-finger swipe) keep tracking the finger; only the timed animations use the
   durations above. Animations off: instant, like stock.

Implement the durations by overriding the duration/mode that GNOME passes when it eases the
overview state adjustment and the workspaces scroll adjustment (find the exact call sites:
`OverviewControls` `animateToOverview`/`animateFromOverview` and `WorkspacesView`/
`WorkspacesDisplay` scroll easing in 51). Prefer wrapping the adjustment's `ease()` on the
instance over copying stock methods. `Overview.ANIMATION_TIME` is used by other stock code
(the overview shade, search): those must stay in sync with the new open/close duration, so
check every stock user of it and handle each (list them in the commit message).

### Robustness (the "glitchy" part)

Before changing code, record what is glitchy now: `PROBE_MODE=motion` filmstrips of open,
close, switching desk inside the overview, and adding/removing a desk, with 0, 1, 3 and 6
windows and 1 vs 3 desks; list each glitch you see (jumps, a frame at the wrong size, blur
popping, headers allocated late, flicker of hidden stock actors, stage-view warnings) in the
commit message, and make each a probe check. The rewrite must:
- never size/restyle actors from allocation or `notify::*size` (AGENTS.md); compute card and
  header geometry from the monitor/work-area geometry, which is known before the first frame;
- give the packing its final inputs at the first frame (header height is a constant 26, not
  measured), so no second layout pass happens mid-transition (part 8);
- keep one blur effect per monitor and only change its radius when the rounded value changes;
- not hide/show stock actors per frame (set styles once on enable, restore on disable).

### Removed code

Delete the desk bar from `features/desksOverview.js` (or replace the file) and its CSS
(`.andromeda-desks-bar*`, `-mini*`, `-name`, `-preview`, `-new`, `-scroll-button`,
`-highlight`, zero-state rules) and probe steps; keep what still applies (blur, swipe stop,
model hooks). Don't leave dead code paths behind a flag.

### Testing (rev 3)

- Probe: with 3 desks (windows on two), in the picker: active card size = 0.7 × monitor
  (or the fallback scale if thumbnails don't fit), radius 28, neighbors 44 apart, no
  wallpaper inside cards; thumbnails visible with 1 desk too; chip shows the desk name and
  its menu items follow the rules above (Rename commits to `workspace-names`; Combine and
  Close behave as part 5); New desk adds a desk and the active desk becomes it; close button
  hidden with one desk; a simulated drop on a thumbnail moves the window (stock).
- Timings: sample the state adjustment during a non-gesture open: it reaches 1 at
  450 ± 1 frame ms; close 350 ± 1 frame ms; headers' opacity is 0 until the open completes;
  card fill opacity is 0 at progress ≤ 0.3.
- Motion: the part 8 monotonic-move check passes for 1, 3 and 6 windows, open and close.
- `PROBE_MODE=shots`: `desks-overview.png` (3 desks, windows on two, pointer hovering the
  active card), `desks-overview-dark.png`, `desks-overview-one.png` (1 desk), and a
  3-frame strip of the open (`desks-open-{25,50,75}.png`) to compare with the video frames
  at 1.85, 1.93 and 2.02 s.
- `state=1`, `DONE`, no new `JS ERROR`/`CRITICAL`/"Can't update stage views"; disable()
  leaves the overview stock (durations, thumbnails' should-show, styles, blur).

## *Rev 4* No typing in the window overview (user request 2026-11-03)
"Prevent users from typing while in overview mode." In the desks/window overview, printable
keys must not start the (hidden) stock search or reach any text: drop the stage input
interceptor (`_searchController._text.set_input_interceptor`) while the overview is shown
and make the patched `SearchController._onStageKeyPress` swallow printable input (return
`Clutter.EVENT_STOP` without starting a search) instead of calling the original. Keep:
Escape/Super close the overview, arrow/Tab keyboard navigation between cards, Enter
activates, desk rename entries still take text while focused (`_editing`), and the app
drawer (spec 10) keeps its own search typing if it relies on the overview search. Probe:
typing "abc" in the overview leaves `searchActive` false and no text anywhere; rename still
types; Escape still leaves.

## *Rev 5* Overview opening without jank (user report 2026-11-03)
"Huge jank/lag when entering overview mode with multiple windows." Measured headless at
2560x1600 @ 1.667 with 3 desks x 6 windows (`PROBE_MODE=overview-perf`): `Main.overview.show()`
blocks 100-120 ms (357 ms the first time), mostly stock `_updateWorkspacesViews` (~90 ms incl.
our `_attachCard`/`_attachPreview` ~40 ms); the state transition is already running during
that work, so the first open jumps 0 -> 0.77 and later opens have a 50-80 ms frame right after
the motion starts (0.08 -> 0.48). `desks._windows._syncOpacity` runs ~100x per transition
(~40 ms), `cardGeometry`/`getWorkAreaForMonitor` 200-500x.
Targets (same probe): every frame of the open motion within 2x the median frame time
(no jump > 0.15 in progress between consecutive frames; replaced by Rev 63), motion starts at its first value
(no skipped head), sync `show()` cost of our code < 15 ms, per-transition calls coalesced to at
most one per frame. Close stays as is (its 200 ms teardown frame comes after the motion).

**Rev 5 status (2026-11-03, merged as a partial win):** same probe at 2560x1600 @ 1.667, two runs
vs master: sync `show()` ~60 ms (master ~110), first open no longer jumps (master 0.71), median
jump ~0.36 (master ~0.53). Still open: one paint-bound frame (update <10 ms, paint 50-150 ms
headless/software) while the thumbnail strip expands at p ~0.07, which can still jump 0.6.
The "2x median" and "< 15 ms" targets only log `FAIL` in the probe until this is met.

**Rev 5 update (2026-11-03 evening):** the jump on later opens was the JS GC of the previous
overview landing in the second frame (A/B with PERF_EXP: blur, mipmaps, thumbnail clips and the
strip slide ruled out; forced GC removed it). Fixed by collecting at idle after close (canceled by
a reopen). Opens 2+ at 2560x1600 @ 1.667: worst frame 25-28 ms, no jump > 0.15. Still open: the
first open after the shell starts has one ~80-100 ms paint frame around p 0.46 (not GC: a
held-frame collection doesn't remove it); likely first-time GPU work (blur downscale buffers).

## Rev (2026-11-04)

Spec 10 (2026-12-16) supersedes the stock dock, app grid and Rev 12 GNOME search behavior.

- **Stock dock with Googlebook overview:** `taskbar-enabled` off keeps the backdrop, cards,
  headers and workspace thumbnails, with GNOME's stock dash at the bottom. Its visibility,
  preferred height, icon sizing and Show Apps behavior stay stock. Card geometry reserves
  its preferred height, capped at GNOME's 16% limit, on the primary monitor. Turning the
  taskbar back on hides and collapses the dash again. Desks and taskbar can enable/disable
  in either order without retaining the other's height override.
- **App grid and search:** Show Apps and Super+A reach the stock APP_GRID state while the app drawer is off (spec 10). With the
  stock dock, overview swipes also retain the app-grid snap point. Picker typing remains
  blocked and its search entry hidden (rev 4); in the app grid the entry, stage input
  interceptor and typing/search work as stock. Picker-to-grid transitions and grid
  open/close use GNOME's timings; card controls hide when leaving the picker. When the
  taskbar is on, upward swipes from the picker still stop there.
- **Bigger workspace previews:** each stock ThumbnailsBox's maximum scale is multiplied by
  **1.8** (Shell 51: 0.05 → 0.09), including secondary monitors. Both its internal size
  calculations and the card/thumbnail height caches use that cap. Disable restores each
  surviving box's previous cap and queues relayout. Click, DND and the stock width limit
  still apply. Keep the card scale clamp **0.6–0.7**; the floor is unchanged.
- **Probe:** cover both enable/disable orders with the overview closed; taskbar off with
  drawer preference on; allocated, visible dock with card bottom above dock top; Super,
  Show Apps, Super+A, app-grid typing/Escape and swipe; taskbar back on; strip height about
  1.8× stock and scale restoration. Run `PROBE_MODE=desks-input` at `MONITOR=1920x1080`
  and at `MONITOR=2560x1600 PROBE_SCALE=1.6666667` (logical 1536×960; the probe logs whether
  the headless output supports that fractional scale). Shots add `desks-overview-stock-dock.png`.

## *Rev 6* Three-finger swipe up = Googlebook's (user request 2026-11-05)

A 3-finger upward fling settles in Overview over **500 ms**. A slow release opens
Overview after passing the motion-pause threshold, or returns to the windows over
**350 ms**. A downward swipe is available to dismiss the picker. In desktop mode,
**4-finger** vertical swipes are ignored.

- With the taskbar on (the Googlebook setup; with it off the 2026-11-04 stock-dock rule keeps
  the app-grid snap point): a 3-finger swipe up from the desktop opens the overview window
  picker following the fingers (GNOME's tracking) and never continues to the app grid, even
  in one long swipe; a further swipe up from the picker does nothing; a 3-finger swipe down
  in the picker closes it following the fingers. Check `_gesturePickerOnly` really holds for
  all of these (it is decided at gestureBegin from the adjustment value).
- Release: open if the release velocity is an upward fling (GNOME's swipe tracker velocity
  threshold) or progress ≥ 0.5; otherwise snap back. Settle open over **500 ms** after a
  fling, else the existing open timing; snap-back **350 ms**; curve cubic-bezier(0.2,0,0,1).
- With the taskbar on, 4-finger vertical swipes do nothing (workspace switching with
  horizontal swipes stays stock).
- First verify in the probe what a synthetic 3-finger swipe does today (state reached,
  app grid ever shown) and record it in the commit message.

## *Rev 7* Card hover, close button, no shadow, plus button only after the last desk (user report 2026-11-05)

Reference: Mishaal Rahman’s “Tip 6: Improve your multitasking with virtual desktops” (2880×1800, scale 2), overview from 2.0 s.

The code already creates the ring and the close button (`features/desksOverview.js`, `_syncHover`), yet on
the user's machine the card never highlights and no close button appears. **Find out why before changing
anything**: drive a real pointer (virtual pointer, see probe tricks) onto a card in the probe, and log
`data.hover`, `chrome.opacity`, `_chrome.value`, ring opacity and the ring's border color. Suspects:
`MotionController` on the stock `Workspace` not receiving enter/leave (reactivity, or window previews and
other children taking the pointer: leaving a card onto a preview must not count as leaving); `chrome`
opacity stuck low because `_settleChrome` didn't run; `set_style_pseudo_class` and CSS rule order. Fix the
root cause and say what it was.

1. **Hover ring on the whole card**, as in the video (3.0 s, 6.3 s): pointer anywhere over the card,
   including over its window previews, chip and close button, shows the 3 px `primary` ring 2 outside the
   card, radius following the card (fade 300 ms in, 133 ms out, bezier (0.05, 0.7, 0.1, 1); values already in
   Rev 3). Only the card under the pointer. Moving to the plus button or wallpaper fades it out.
2. **Close button**: 20×20 circle, `primary`, 12 px `window-close-symbolic` in `onPrimary`, top right, 10
   inside (video 6.3 s), with the ring. Hidden when one desk exists. Click closes the desk and its windows, as
   the existing handler does.
3. **No drop shadow on cards**: the video's cards have no shadow at all. Stock's `.workspace-background` has
   a blurred `box-shadow`, and the user's screenshot shows a soft band beside the plus button. Set
   `box-shadow: none` for workspace backgrounds while desks is on, scoped so the feature off restores stock
   (check for any other shadow source, including soft shadow helpers and neighbor cards). It also drops
   a CPU Cairo blur on a resized actor (AGENTS.md).
4. **Plus button only after the last desk**: shown beside the active card only when that card is the last
   desk (no desk after it). Video: with one desk it shows; after adding a second, it moves with the new last
   card. If the active desk isn't the last: no plus button on any card, and it takes no input and no key
   focus. It stays 48 circle, 44 right of the card, fading out 100 ms during scrolls and in at the end
   (Rev 3). Re-evaluate on desk added, removed and reordered, and on active-desk change. A neighbor's plus
   must never show. Keyboard: unfocusable while hidden.
5. Probe with real pointer motion, scale 1 and 1.667: hover over empty card area and over a window preview →
   ring opacity 255 with `primary` border, close visible only with ≥ 2 desks; leave → 0. One desk: plus
   visible, close hidden. Two desks, on the 1st: no plus anywhere. On the 2nd: plus visible; click it → 3 desks and
   the plus follows. Remove the last desk while on the one before → plus returns. `box-shadow` of the
   background node is none with the feature on, and stock with it off. No JS ERROR or CRITICAL.
   `PROBE_MODE=shots`: `desks-hover.png`, `desks-last.png`, `desks-not-last.png`. Compare against
   `desk/x.png`-style crops of the video for ring and close button placement.

## *Rev 8* Thumbnails never read as dark mode (user report 2026-11-05)
Empty or uncovered thumbnail area paints stock's `.workspace-thumbnail` background, which the dynamic-colour stylesheet
keeps dark on purpose (`KEPT_DARK_SELECTOR` in `features/dynamicColor.js`), so previews are dark brown in light mode.
Under `.andromeda-desks-thumbnails`, give it a translucent light wash, **white at 35%**, in both schemes, with
enough selector specificity to beat the dynamic sheet. Windows, the 8 radius and the active indicator are unchanged.
Probe: sample an empty thumbnail's pixels against the blurred wallpaper in light and dark; it is lighter than the wallpaper beneath it.

## *Rev 9* Minimized windows fly to the taskbar in the overview (user report 2026-11-06)
Entering and leaving the overview with a minimized window, its preview travels to and from the work area's top left: `WindowPreview.vfunc_allocate` in `features/desksWindows.js` uses `[area.x, area.y, 0, 0]` as the desktop rect of a window that isn't showing.
- Use the window's real taskbar icon: `metaWindow.get_icon_geometry()` (Andromeda's taskbar already publishes it in `_syncIconGeometry`), stage coordinates. Interpolate between that rect and the slot exactly as visible windows do, both on open and close, on gesture and timed transitions, and scrubbing. Keep the existing opacity rule: fades in with progress as it leaves the icon. Keep the aspect ratio: fit the preview inside the icon rect, centered on it, rather than stretching to 40 × 40.
- No geometry (taskbar off, app in overflow, no published rect): shrink to the center of the window's own slot, never a corner. Also fix the `else` branch and `_syncOpacity`'s `boundingBox` check where a 0-size rect is assumed. Read the rect once per transition at most, not per frame per window (cache in the preview's data, cleared when the transition settles). Other monitors and non-active desks use the same rule with that bar's rect.
- Probe: a minimized fixture in `desks`: at progress 0.25 and 0.75, on open and close, the preview's center lies on the straight line between the icon's center and the slot's center, and at progress ≈ 0 it lies on the icon; never at the work area's corner. Taskbar off gives slot center. Restoring from the overview still works. No JS ERROR or CRITICAL.

## *Rev 10* Overview motion no longer draws through per-window buffers (user report 2026-11-06)
User report: swiping into the overview with many windows lags badly. Measured with `PROBE_MODE=overview-perf`, 14 maximized windows, 2560×1600 @ 1.667, software rendering, opens and closes 1–4: with `RoundedClip` on each `window_container` the worst stall is 524 ms (405 ms on open) and 30 moving frames; without it, 53 ms (25 ms on open) and 92 moving frames. `RoundedClip` is a `Clutter.ShaderEffect`, an offscreen effect, so each preview renders through its own window-sized buffer every frame. The wallpaper blur is already a prepared static layer and isn't the cause.
- `features/desksWindows.js`: the preview `-window-clip` effect and `features/desksOverview.js`: the `-thumbnail-clip` effect are disabled (`effect.enabled = false`, kept attached) whenever the overview isn't settled: from the first frame of any gesture, timed open or close, or desk scroll until it settles. New previews and thumbnails start disabled.
- When settled at the window picker, enable them in batches: start 100 ms after settling, at most **2 effects per frame**, active desk first. Any new motion cancels the batch and disables them all at once, in the same frame as that motion's start, before it paints. All timers and laters are removed on close and disable.
- Radius, `bottomOnly` and uniforms don't change. Square bottom corners during motion and the pop to round at rest are accepted, for the ~500 ms of motion only. Quick Switch and the taskbar's clones keep their clips.
- Disabling leaves nothing behind: disable() still removes the effects.
- Probe: during open, close and a scripted gesture all these effects are disabled at every sampled frame, then all enabled within 1 s of settling, never more than 2 newly enabled per frame. Add a check in `overview-perf` honoring `PERF_DESKS` and `PERF_WINDOWS` (pass both through `tools/probe/runprobe.sh`), maximizing the fixtures with a `PERF_MAXIMIZE=1` option: maximum motion gap under 60 ms at 14 maximized windows on opens and closes after the first, logged as a measurement and failing above that. Existing desks checks stay green; a preview's rounded bottom corners still appear at rest in `desks-overview.png`.

## *Rev 10* Square desks while switching (user request 2026-11-06)
Workspaces sliding past each other on the desktop have no rounded corners, for performance: no corner mask on the switch's workspace groups. Overview cards and the screen's own corners don't change.

## *Rev 11* No jump at the end of leaving the overview (user report 2026-11-06)
User report: leaving the overview into a maximized window, the window shifts a little at the very end; seen at scale 1.667. From the sources for mutter and gnome-shell 51.1, not measured: stock `_hideDone` runs from the state adjustment's `onStopped`, which happens during the frame's timeline step. It shows the real window on the frame after the last painted clone. So the last clone ever painted is the frame before, at progress above 0: with EASE_OUT_QUAD over 250 ms at 60 Hz, p is about 0.004, which is 2 logical px on a large card, and off the physical pixel grid, so linearly filtered. A clone at progress exactly 0 lands on the real window's position: a Wayland window's surface container rounds to physical pixels in `apply_transform`, which also runs inside a clone. So it matches the real window.
Fix: paint progress 0 once before handing over. Patch `Overview._hideDone` so that it runs after the stage's next `after-paint` (then a Meta later BEFORE_REDRAW, not inside paint), with a timeout of about 100 ms in case no frame comes. It covers both the click and gesture paths. Calls during the wait must keep stock's semantics: `animationInProgress` stays true, a `show()` in the wait is honored by `_hideDone`'s `_shown` branch, and it runs once. Once the feature is off, a pending call runs immediately and the override falls back to the original.

## *Rev 12* GNOME search when the drawer is disabled (2026-11-06)

With `taskbar-enabled` off (GNOME dock mode) or `app-drawer-enabled` off, desks and
their overview stay enabled, and typing in the window picker starts stock GNOME search
through its input interceptor, including the first character. The idle picker keeps the
entry hidden at zero height; active search or the app grid restores its height and opacity.
Stock results replace the picker and fade its workspaces and thumbnails; desk controls,
tooltips and clip batches stay inactive during search. Escape clears a picker search back
to desks; arrows and Tab retain stock navigation. Desk rename and other focused text entries
keep their input without starting search. Both settings update this behavior live, clearing
a picker search when returning to drawer mode. With both enabled, type-to-search still opens
the drawer when its preference is on and swallows picker typing when off. Touchpad overview
gestures retain stock search reset; `TouchOverviewSwipe` already cancels and blocks on search.
Disable restores stock input, entry sizing, opacity and offscreen redirection.


## *Rev 13* Swiping again right after a swipe (user report 2026-11-06)

User report (screencast): scrolling desks on the touchpad janks. Measured per frame from the
recording at 2560x1600: in six swipes the card shrinks in place, its center pinned, for up to
150 ms, then jumps up to 1270 px in one frame. Scale said up to 0.44 of a desk of progress while
position said 0. Every one of those swipes started within 250 ms of the previous end ease finishing,
and each freeze ended within a frame of that 250 ms running out; swipes started later were clean.

Cause, in stock. `WorkspacesView.endTouchGesture` calls `_scrollToActive`, a 250 ms ease of the
scroll adjustment to the desk it is already on, and `WorkspacesDisplay._endTouchGesture` then
clears `_gestureActive`. `_switchWorkspaceBegin` only removes the running transition
`if (this._gestureActive)`, so a swipe in that window leaves it running, and the timeline writes
the integer back before each layout. `_onScrollAdjustmentChanged` applies scale at once from the
finger's value, returns early on the timeline's write (`has_allocation()` is false once a relayout
is queued), and allocation reads the integer. Shortcut and thumbnail eases (550 ms here) have the
same hole.

Fix: when the overview's swipe tracker begins and stock confirmed the swipe (`tracker._state` is
SCROLLING, which is not so for a secondary monitor under workspaces-only-on-primary), remove the
`value` transition from the scroll adjustment. Stock has already read the value for
`confirmSwipe`, so the cards continue from where they are. A skipped `onComplete` only leaves the
view's `_animating` set, and the new gesture's end restarts that ease.

Unverified in a shell (no probes while prototyping). To check: swipe to a desk and swipe again as
soon as it lands, in both directions; the card must follow the fingers from the first frame.

## *Rev 14* Closing a desk animates, and the thumbnail strip stops jumping (user report 2026-11-06)

User report (screencast 19-11-03): "jank up on the workspace as well when closing virtual desks" and "no close
animation when closing a virtual desk". Measured per frame from the recording, in physical px at scale 1.667:

- **Strip jump.** Stock runs two stages, 200 ms slide-out then 200 ms collapse, and the ring rests on an empty slot
  in between. At the end of the collapse the ring snaps back 21 px (3 to 2 desks, 268 to 247) and 15 px (2 to 1 desk,
  363 to 348). Causes in stock `ThumbnailsBox.vfunc_allocate`: `extraWidth` multiplies by the integer
  `_thumbnails.length`, which only drops when the thumbnail is destroyed; the natural width keeps a collapsed
  thumbnail's spacing; and the thumbnail after a collapsed first one keeps its leading spacing.
- **No card animation.** Stock `WorkspacesView._updateWorkspaces` destroys the removed card at once. The remaining
  cards jump because the shifted index is read against the old scroll value. Deleting the active middle desk puts the
  right neighbor in the center for a frame.

Motion, all on the overview's cubic-bezier(0.2, 0, 0, 1):

1. **Exit, 160 ms.** Starts once the desk has no windows, so a window refusing to close keeps the desk on screen. The
   card shrinks to 0.9 of its current scale and fades to 0, with its chip and close button. Its thumbnail runs stock's
   `slide-position` to 1 (0.75 scale, opacity 0) in the same 160 ms. The ring stays where it is.
2. **Remove.** `manager.remove_workspace` runs at the end of the exit, when nothing of the desk is visible, so its card
   and thumbnail are destroyed at once with no stock state machine.
3. **Close the gap, 350 ms.** Everything that survives slides from where it was on screen to its final place, using
   FLIP: stock lays out the final positions, a `translation_x` makes up the difference and eases to 0. Translation is
   additive and stock never writes it, so a swipe during the glide keeps working.

The strip: with signed pitch `p` (distance between adjacent thumbnails, negative in RTL), a surviving thumbnail left of
the removed one starts at `-p/2`, one right of it at `+p/2`. The strip is centered, so the final positions are exactly
half a pitch away. The ring starts at `-((a' - v) * p + p/2)`, with `v` the scroll value before removal and `a'` the new
active index.

The cards: with signed pitch `P` and a card's old and new indices `i`, `i'`, it starts at `(i - v - i' + a') * P`. Scroll
is set straight to `a'`, replacing the ease stock started. A card whose stock scale changes (0.94 to 1 for the new
active card) eases from the old scale to the new one in the same 350 ms; a scroll value change cancels that scale ease so
stock's scale takes over again. An in-flight translation carries over, so closing a second desk during a glide is
continuous.

Combine runs the same stages. Animations off, the overview hidden, or a removal not started by Desks: stock, unchanged.
Refused removal or disable during an exit puts the card and thumbnail back. Unverified in a shell (no probes while
prototyping). To check: close the first, a middle, the last, an inactive peeking desk and the second-to-last desk; close
one with a window that takes a moment to quit; close two quickly; each with no jump in the strip or the cards.

## *Rev 15* Adding a desk gets the same motion (user request 2026-11-06)

Same screencast, adding a second desk, physical px at scale 1.667. Stock takes about 1.04 s in three stages: the existing
thumbnail jumps 20 px right in one frame (348 to 368, the integer `extraWidth` from rev 14); the ring travels 450 ms to an
empty slot while nothing else moves (`_updateStates` waits for `_animatingIndicator`); the strip then re-centres (368 to 251)
and only then does the new thumbnail fade in, inside the ring. The new card appears fully opaque at the neighbor slot.

The reverse of rev 14, on the same curve, everything starting in the same frame:

- **Strip, 350 ms.** Stock lays out the final positions at once. All existing thumbnails, the new one and the ring start at
  `carried + p/2` and ease `translation_x` to 0, so the strip re-centres as one piece. `p` is signed `thumbnail.width + spacing`
  (negative in RTL), since a single thumbnail has no neighbor to measure. In-flight translations carry over.
- **New thumbnail.** No stock state machine: `collapse_fraction` 0 and state NORMAL from the start, then `slide-position` eases
  1 to 0 (0.75 to full scale, transparent to opaque) over 200 ms after a 100 ms delay, so it lands as the ring arrives.
- **Ring.** Follows the scroll adjustment as it does for any switch, with the translation above added on top.
- **New card.** Fades from 0 to 255 in 200 ms while the normal 550 ms desk scroll carries it to the center. No scale ease: stock
  rewrites card scale on every scroll change, and it already grows from 0.94 to 1.

Total is the 550 ms desk scroll, down from about 1.04 s. Animations off, the overview hidden (moving a window to a new desk from
the desktop) or a desk not added by Desks: stock, unchanged. Disable or the overview hiding mid-way: everything ends at its final
state at once. Unverified in a shell (no probes while prototyping). To check: add from one desk and from several; add twice
quickly; add right after closing a desk; each with no jump in the strip and no empty ring.


## *Rev 16* Desk chip highlight, desk names under the thumbnails (user request 2026-11-06)

"If I hover my cursor over the desk 1 chip and select, highlight it (in both states). There should be the name of the desk underneath the workspace previews, bring the previews up higher so text can be underneath. Allow changing the text by hovering your cursor and clicking."

The chip has no hover or open look today: no `track_hover`, no state rules.

### Chip
- `track_hover: true` on `chrome.chip` in `_attachCard`. The menu's `open-state-changed` sets `chrome.chip.checked = open`; St.Button turns that into `:checked`. Connect it on the menu, which `_destroyCard` destroys.
- `features/dynamicColor.js`, `desksRules`, using `hex(layer(...))` as the launcher does. With `chip = c.surfaceBright`, text stays `onSurface`: `:hover` is `layer(chip, c.onSurface, 0.08)`, `:active` is `layer(chip, c.onSurface, 0.12)`. `:checked` is `c.primary` with `c.onPrimary` text, like the launcher while the drawer is open; `:checked:hover` and `:checked:active` are `layer(c.primary, c.onPrimary, 0.08)` and `0.12`. Selectors in the existing doubled-class form, so they outrank the fallback sheet. Both color schemes come through `c`.
- `stylesheet.css`, fallbacks beside `.andromeda-desks-chip`: hover `#eeefd9`, active `#e8e9d4`, checked `#596400` with white text. The icons and label inherit `color`.

### Names under the thumbnails
One `St.Button` per thumbnail on every `ThumbnailsBox`, primary and secondary, class `andromeda-desks-name`, holding a label. Pill: radius 10, padding `0 8px`, 12 px text, ellipsized, the same background and text as the chip, because the blurred wallpaper behind it can be bright. Hover and active layers as the chip; `:focus` adds `box-shadow: inset 0 0 0 1.5px primary` with zero blur. `track_hover: true`, `can_focus: true`, `accessible_name` `Rename <name>`.

Constants `NAME_GAP = 4`, `NAME_HEIGHT = 20`, times `unit()`.

- Lifetime: `_syncNames(box)` creates what's missing for `box._thumbnails`, in a `Map` from thumbnail to `{thumbnail, button, label, entry: null, workspace: thumbnail}`. Call it from `_styleThumbnails` and at the end of the `addThumbnails` patch, on every return path. The thumbnail's `destroy` destroys the button and drops the map entry; if it was `_editing`, set `_editing = null` without committing. Don't call methods on actors disposed with their parent (AGENTS.md). In `disable()` destroy all of them before restoring the boxes.
- Stock destroys and recreates thumbnails on every overview open, so keep this cheap: **the entry is created on first rename**, not with the name. No `set_size`, style or text writes per frame or from allocation.
- Allocation: `this._patch(ThumbnailsBox.prototype, 'vfunc_allocate', original => function (box) {...})`. `_patch` goes through the InjectionManager, as the `WorkspaceLayout` vfuncs already do. Call the original, then for each thumbnail with a name: `{x1, x2, y2} = thumbnail.allocation`, width `min(natural width, x2 - x1)`, centered in `x1..x2`, top `y2 + NAME_GAP`, height `NAME_HEIGHT`. It sits outside the box's own allocation, as `CardChrome` does with `add`. Stock's `_thumbnails.length === 0` return means nothing to allocate.
- Motion follows the thumbnail: `thumbnail.bind_property('translation-x', button, 'translation-x', SYNC_CREATE)`, for the rev 14 and 15 glides. `notify::slide-position` sets `button.opacity = 255 * (1 - slide)`, since stock fades the thumbnail by that value. Opening, closing and app grid fades arrive through the box's own opacity and translation.
- Text: `_refresh()` also updates every name from `_feature.getName(index)`, so `changed::workspace-names` and reorders reach them. A name being edited keeps its entry text.

### Moving the previews up
Thumbnail size doesn't change. Today on 2560x1600 at 1.667 the primary strip's thumbnails end about 83 px below the work area's top and the card's hover ring starts about 95, so a name doesn't fit.
- `_thumbnailRaise(index)`: 0 on secondary monitors. On primary, stock's own offset: `Math.round(Math.round((monitor.height - (area.y - monitor.y)) * 0.02) * 0.6)`, about 11 px here. The box then starts flush with the work area and its 6 px padding is the gap under the top bar.
- `_getThumbnailsBoxParams` patch: translation becomes `-raise` when held, otherwise `-raise - (thumbnailHeight + 24 * s) * (1 - p)`. On the `_appGridActive()` path take the original's array and subtract `raise` from its translation, so nothing jumps between the window picker and the grid.
- `_computeCardGeometry`: `top` is primary `thumbnailHeight + 24 * s`, secondary `round(area.height * 0.1) + thumbnailHeight + 24 * s`. When `thumbnailHeight` is 0 (workspaces only on primary) keep today's formula. About 102 here, so the card moves down about 2 px, scale stays 0.7.

### Rename by clicking
Clicking a name, or Enter when it's focused, renames in place. The chip menu's Rename stays.
- `_beginRename(data)` works for either object: its fields are `entry`, `label`, `workspace`, and `_workspaceIndex` already reads `workspace.metaWorkspace`. Exiting is `data.exiting || this._deskExits.has(data.workspace.metaWorkspace)`. Create a name's entry here, class `andromeda-desks-name-entry`, `editable = false` until it has key focus (AGENTS.md), same `max_length` and single-line mode, with the same `key-focus-in`, `key-focus-out`, `activate` and Escape handling as the card's. Factor that out rather than copying it. Afterwards focus returns to the name's button, or to the chip for a card.
- Name in edit mode: label hidden, entry shown, class `andromeda-desks-name-editing` (the focus ring in primary). Entry: `width: 120px; height: 20px; min-height: 0; padding: 0; border: 0; font-size: 12px; color: inherit; background-color: transparent; box-shadow: none`, also under `:focus`, since stock entries set their own. Allocation clamps it to the thumbnail.
- `_finishRename` calls a name's refresh instead of `_refreshCard`. `_editing` stays one value, so one rename at a time and the search interceptor logic keep working.
- A click on a name must not switch desks. Stock's `ClickGesture` on the box finds the thumbnail by x alone in `_activateThumbnailAtPoint`. Patch it to return when `y` is below `this._thumbnails[0]?.allocation.y2`. Then a click on the empty space beside a pill doesn't switch either. Keep DND untouched.

Unverified in a shell (no probes while prototyping). To check: the chip in hover, pressed and menu-open, in both themes; names at 1, 2 and many desks; adding, closing and reordering desks with names following; a click on a name renames and doesn't switch; a click on a thumbnail still switches; Enter and Escape; a window dragged onto a thumbnail.

## *Rev 17* Previews and names a little higher (user request 2026-11-07)
"Raise the workspace preview and labels in overview mode a tiny bit up." New constant `THUMBNAIL_EXTRA_RAISE = 3`, times `unit()`, added to the primary monitor's `_thumbnailRaise`. Thumbnails and names move together, as the names are the box's children, and the app grid path uses the same raise, so nothing jumps between it and the window picker. The gap under the top bar goes from the box's 6 px padding to 3, and the current desk's 2 px indicator still clears the bar. Cards don't move. Secondary monitors keep a raise of 0.

## *Rev 18* Thumbnail strip: wider gaps, close on hover, New desk button (user request 2026-11-10)
"Add some spacing between virtual desks and a close button to the virtual desk previews on hover. Also a button next to the previews that adds desks, like the one on the overview."
- **Spacing.** `.andromeda-desks-thumbnails` sets `spacing: 16px` (stock 6). Stock reads it in preferred width and allocation, so thumbnails, names, the ring and the rev 14/15 glides follow.
- **Close.** One `St.Button` per thumbnail, class `andromeda-desks-thumbnail-close`, the card close's look (20 px circle, primary, white 12 px `window-close-symbolic`), created with the name in `_syncNames`, kept in the name's data as `close`, destroyed with it and in `disable()`. Allocated 4 px inside the thumbnail's top-right corner; `translation-x` bound to the thumbnail. Thumbnails aren't reactive, so the box's `motion-event` finds the thumbnail under the pointer by allocation, and `leave-event` (unless the pointer went to a child of the box) clears it. Shown (300 ms in, 133 ms out, the card's curve) and reactive only on the hovered thumbnail while more than one desk exists. Click: `removeDesk(index)`, same as the card's close.
- **New desk.** One 40 px round `St.Button` per box, class `andromeda-desks-thumbnail-add`, the overview add's colors and `desk-add-symbolic` at 18 px, focusable, the same tooltip. Allocated 16 px after the last thumbnail (before the first in RTL), centered on the thumbnails; the box's end padding is 62 px (6 + 16 + 40) so the whole row stays centered. Click: `addDesk()` and activate it, as the overview's.
- The `_activateThumbnailAtPoint` patch also returns when the point is on a reactive close or the add button, so neither switches desks.

Verified in a nested shell at scale 1: gaps 16 px; hovering desk 2 shows its close only; close removed desk 2 without switching; New desk appended and switched to it; a thumbnail click still switches; leaving hides the close; disable leaves a stock strip (spacing 6, no Andromeda children).

## *Rev 19* Strip polish: tonal New desk, lift, true centering (user request 2026-11-10)
- "The add button's background is gray": the strip's buttons get dynamic color. New desk is tonal, `primaryContainer` with `onPrimaryContainer`, hover and active layers at 0.08 and 0.12, `:focus` an inset 2 px `primary` ring; the thumbnail close is `primary`/`onPrimary` like the card's. Static fallback `#dde98a` on `#1a1e00`.
- "Raise the previews a bit, but not the names": `THUMBNAIL_LIFT = 4` (times `unit()`) joins `_thumbnailRaise` on the primary monitor, and the names' gap grows by the same amount there, so they stay put. Secondary monitors unchanged.
- "Not quite centered": Rev 18's right-only padding shifted the desks 28 px left, because stock centers them in the content box. The strip now pads both ends 62 px, so the desks center and the button stays inside the box. Hanging it outside the allocation lost clicks on its outer part.

Verified in a nested shell at scale 1: desks centered to 1 px with 4 and 6 desks; thumbnails 4 px higher, names unchanged; clicks on both edges of New desk add and switch.

## *Rev 20* 16-desk limit; the strip fits and centers at any count (user request 2026-11-10)
"Do 16" (ChromeOS's `kDesksUpperLimit`; GNOME saves `num-workspaces` only up to 36, so desks past 36 were lost at the next login).
- `MAX_DESKS = 16` in desks.js; `canAddDesk` is `_enabled && count < 16`, and `addDesk()` returns null past it. Moving a window right from the last desk then bounces. Stock's drag-to-create needs dynamic workspaces, which desks turn off.
- At the limit both New desk buttons (the card's beside the last desk, the strip's) stay in place at 38% opacity (`DISABLED_OPACITY = 97`), non-reactive and unfocusable; the tooltip hides.
- Strip overflow (existed before this rev at about 14 desks, 18 in stock): stock's allocation offsets the thumbnails by half of what max-scale thumbnails would need, so once they shrink to fit the width the row slides right off the screen. `_centreThumbnails` runs after the stock allocation and moves the thumbnails, indicator and drop placeholder back to the center of the content box, and, when they're shorter than full size, down to the middle of the full-size band (names, close and New desk follow, since they're placed from the thumbnails).
- A `vfunc_get_preferred_height` patch keeps the strip at its full-size height, so the centered thumbnails stay inside the box and clickable. Card geometry already used the full-size height.

Verified in a nested shell at 1280x800, scale 1: 4 desks unchanged (95 x 57, center 640); 15 and 16 desks centered to 1 px, 62 and 57 px wide, vertical center within 0.5 px of 4 desks', box 69 px tall; at 16 both buttons dim, a click and `addDesk()` add nothing; clicks on a shrunk thumbnail (including 3 px from its bottom) switch desks. Names from Desk 10 ellipsize at this width.

## *Rev 21* Strip scroll buttons when the desks don't fit (user request 2026-11-10)
"Test low resolutions where all desks need scrolling" → a scrollbar was tried and reverted ("instead add a button that scrolls").
- `THUMBNAIL_MIN_WIDTH = 72`: below it the strip stops shrinking. `_stripOverflows(index)` (work area width less 2 × 62 px padding, against n × 72 + (n − 1) × 16) decides; RTL keeps the old shrink-to-fit.
- Overflowing, the `vfunc_allocate` patch gives stock a box wide enough for minimum-width thumbnails, restores the real allocation, and `_scrollStrip` shifts them by the scroll offset through a viewport: the content box less 40 px (32 px button + 8 px gap) at the end. `_clipStrip` clips thumbnails, the ring, names and closes to the viewport widened by the ring's 2 px outset (`set_clip`, works under the RoundedClip offscreen effect; zero width hides).
- Buttons (`andromeda-desks-strip-arrow`, 32 px round, the name pills' colors, `go-previous`/`go-next-symbolic` 16 px): ‹ in the start padding, › 8 px after the viewport, before New desk, each shown only when desks are hidden on its side (opacity and reactive only, set in allocation, never visibility). A click eases (200 ms, ease-out cubic) by the desks that fit less one.
- The current desk scrolls into view on overview open, desk switch and count change. Wheel and touchpad scroll over the strip move it too (emulated smooth events ignored) and don't switch desks; clicks outside the viewport don't activate hidden thumbnails. Names are placed on whole pixels.
- Cards don't move.

Verified in a nested shell at 1024x600 and 1280x800: 16 desks show 10 (1024) with ›; one click to desks 7–16 with ‹; back; switching to desk 14 or 16 reveals it; a wheel notch moves one desk; 4 desks unchanged (centered, no buttons, no clips); ring whole at both ends; disable leaves a stock strip. The Cogl `set_viewport` CRITICAL on enable with the overview open is on master too.

## *Rev 22* Strip corners and outline color (user report 2026-11-11)
"If a window is maximized, it shows sharp corners on the virtual desk preview. With a wallpaper like mine it's hard to see the outline. Use the color of the button that adds desks next to the overview cards; the add button next to the preview should match, and window and desk outlines should be that color too."

- **Corners.** The thumbnail's `RoundedClip` (8 px × `unit()`) rounds the OffscreenEffect's texture, which is padded about 1.5 px past the thumbnail on each side (`offscreenGeometry` in `lib/roundedClip.js`), so its rounding sits outside the thumbnail and a 2–3 px square tip of any window reaching a corner pokes past the current-desk ring (probe at 2560x1600 × 1.667, maximized Brave: beige and black pixels outside the ring at all four corners). The desk thumbnail's clip now rounds the thumbnail's own box inside that padding, as `RevealClip` does with `revealSize`/`revealOffset`. Opt-in, so the drawer, card window, taskbar preview and Quick Switch clips are unchanged. The uniforms change only when the thumbnail's size changes, never every frame, and nothing reads geometry in a way that forces a relayout.
- **Color.** One color for the strip and the outlines: the card-side New desk button's fill, `surfaceContainerHigh` (static fallback `#e8e9d6`).
  - Strip New desk (`andromeda-desks-thumbnail-add`): `surfaceContainerHigh` with `onSurface`, hover and active layers of `onSurface` at 0.08 and 0.12 (replaces Rev 19's tonal `primaryContainer`). The `:focus` inset ring stays `primary`.
  - Current-desk ring (`.workspace-thumbnail-indicator`), desk card ring (`andromeda-desks-card-ring` `:hover` and `:focus`) and window ring (`andromeda-desks-window-ring` `:hover` and `:focus`): `surfaceContainerHigh`. Widths and radii unchanged.
  - Closes, chips, name pills and the rename border keep their colors.

## *Rev 23* Swipe exits, overview state races and missing desk previews (2026-11-11)

User report: “my virtual desks previews are missing now at the top, not sure what happened”.
The live session logged `Invalid overview shown transition from HIDDEN to HIDING`, then,
after dock/lock/unlock, repeated unallocated New desk button warnings and later NaN translations.
The existing `desks rev3: one desk still has stock thumbnail` failure is part of this bug.
The related swipe report has windows shifting right on overview exit at 2560×1600,
scale 1.667, with a maximized and a floating window. The `overview-shift` patch and
this worktree's state/thumbnail changes are reconciled here as one revision, retaining
master's Material icons, menu work and 1054b7e's empty-thumbnail-box allocation fallback.

**Confirmed causes, checked against the installed Shell 51 sources in `libshell-51.so`:**

- Strip scroll/reveal handlers used the `ThumbnailsBox` as their `connectObject` owner.
  `_destroyStrip` called `Main.overview.disconnectObject(actor)`, also disconnecting stock's
  `showing → _createThumbnails` and `hidden → _destroyThumbnails` handlers. Disabling desks
  on lock or toggling the feature permanently broke that surviving primary box's lifecycle.
  Re-enabling added strip handlers but never restored stock's. This explains both the unlock
  report and the one-desk failure after the probe toggles desks. Each strip now uses its own
  `TransientSignalHolder`, destroyed with that box or explicitly on feature disable.
- Stock's bound gesture end requests HIDING even when a gesture is canceled before its
  first nonzero update, while the overview is still HIDDEN. A state-machine harness using
  the installed stock methods reproduces the exact journal error. Treat that cancellation
  as already hidden; repeated requests for the current state emit no duplicate signal.
- A second swipe during a released exit ease can also request HIDING while already HIDING,
  particularly when its updates have reached zero (stock ignores zero overview updates).
  The exception occurs before ControlsManager clears its gesture state. Suppress duplicate
  state requests while allowing stock's gesture end and its completion to run. A swipe out
  of SHOWN marks the exit as animating, so hide/grab bookkeeping agrees with a timed exit.
- Andromeda's final-frame `_hideDone` deferral had no transition ownership. A new gesture
  could enter SHOWING before the old callback requested HIDDEN. The same harness reproduces
  that illegal transition. A queued ordinary `show()` alone is supported by stock's hide
  completion; the gesture hand-off makes the extra deferral unsafe.
- With Andromeda overlays enabled, stock `hideOverlay`/`_restack` is suppressed. Removing
  a preview can leave another preview's `_stackAbove` pointing at that disposed actor.
  The supplied log's disposed-preview and sibling-parent assertion stack is in stock
  `hideOverlay` called by `DesksWindows.disable`. Before restoring stock overlays, rebuild
  all tracked preview links from the live children of their own layout containers.

**One vertical gesture owner:**

- Shell locks touchpad orientation at 16px. Sideways drift alone must not drive both
  trackers. A released horizontal swipe, however, resets its tracker while leaving a
  scroll ease and its old desk-activation callback alive. A subsequent vertical swipe
  rebuilds the views against fractional horizontal scroll; a timed 550ms desk scroll can
  overlap in the same way. At vertical gesture begin, cancel that ease before ending the
  horizontal display gesture, settle the shared adjustment to the active desk's integer,
  and interrupt any still-scrolling tracker with that desk as its cancellation target.
- Block the horizontal tracker's dynamic `_beginGesture` entry through vertical release
  easing and the final-frame hand-off. Scroll eases requested by stock construction or
  `endTouchGesture` complete immediately at the active desk, retaining their bookkeeping.
  A completed snap-back/replacement state ease releases the lock; exits release it at
  hidden. A timed hide completed inside gesture preparation retains the new owner's lock.
- Three-finger picker gestures keep Rev 6's snap points, release times and curve. With the
  taskbar off, three/four fingers use stock overview tracking, including the app-grid path.
  With the taskbar on, four-finger vertical swipes remain suppressed by the event filter
  (and routed to the top-bar pull handler); they do not exit the picker. The one-finger
  touch shim in spec 27 still uses the same overview/control methods through the taskbar.
- Keep the existing preview allocation correction. No real window is moved to compensate
  for an exit. All overrides retain their disabled-feature fallback and restore on disable.

**Lifecycle and recovery:**

- Finish a pending hide synchronously before show, hide or gesture preparation. A hide
  timeline stopped inside gesture preparation completes synchronously there, before the
  new workspaces are prepared. Deferred paint/later/timeout callbacks carry an identity;
  retired callbacks cannot complete a later transition or clear its source IDs. Only a
  current HIDING state may complete a hide; stale show completions are ignored. The
  taskbar touch-swipe hide wrapper resolves the prototype dynamically, so it reaches the
  current desks guard after either feature is toggled. Held-open callbacks likewise check
  their transition identity. Disable/destroy removes all owned sources and signal holders.
- Distinguish gesture preparation from gesture end: only a hide interrupted *inside
  preparation* bypasses the final paint hold. A stock four-finger release can have duration
  zero, and its completion runs synchronously while the gesture wrapper is still active.
  Defer that hide until the zero-progress clone has painted, just as for a timed exit.
- Before timed-open preparation returns, on gesture preparation/showing, and when updating
  a visible picker, verify every primary/secondary thumbnail box against the current
  workspace objects and count. Rebuild missing or mismatched thumbnails using stock's
  `_destroyThumbnails`/`_createThumbnails`, and retain the always-visible one-desk strip.
  A recursion guard prevents visibility notifications from re-entering recovery.
- Monitor changes release the held frame/old hand-off and check newly rebuilt secondary
  boxes in BEFORE_REDRAW after the stock monitor handlers. Hidden boxes are populated on
  their next preparation. No allocation handler creates actors or changes style/size.
  Keep 1054b7e's empty-box allocation of New desk as an additional fallback.

**Finite geometry:** zero or nonfinite thumbnail/card pitch cannot start a desk glide.
Workspace-wall gesture wrappers previously passed `delta / distance` straight through:
`WorkspacesDisplay` confirms its current width as the distance, which can be zero before
allocation or during a rebuild, and stock does not validate it. Reject nonfinite progress
before it reaches stock adjustments and ultimately card/strip geometry. Rubber-band padding
and offsets reject zero/nonfinite geometry too. Taskbar icon phase alignment validates monitor
indices, scale and bounds before dividing. The installed Mutter invalid-index fallback returns
scale 1, so the taskbar zero-scale guard is defensive; the live NaN line has no stack and its
exact originating actor remains unconfirmed. Confidence is high for signal ownership and the
two reproduced state failures, moderate for which race produced the live transition error,
and lower for attributing that later NaN specifically to gesture geometry.

**Verification:** new `overviewStateRace` step, also available through
`PROBE_MODE=overview-state tools/probe/runprobe.sh <out>` (then `desksRev3` and
`overviewExitShift`). It checks stock
thumbnail creation/destruction with desks disabled, repeated show/hide/swipe/cancel sequences
on the exact deferred-hide stack, interruption of a running hide, typing into the drawer,
Super/toggle spam, lock/unlock during the hand-off, visible-box recovery without a showing
signal, and monitor rebuilds while hidden and visible. Every showing/paint checks thumbnail
count and workspace identity, legal state flags and allocated strip descendants; the log
window rejects JS errors, CRITICALs, allocation warnings and NaN translations. Degenerate
gesture-distance/padding and monitor-scale fixtures check finite arithmetic. The existing
one-desk assertion stays intact.

`overviewExitShift` shares Rev 3's synthetic touchpad driver, honors natural scrolling,
and sends propagated events to the horizontal recognizer too. Its 384 cases cover Escape,
Super, real clicks on both previews, pure vertical and 10/30/60% drift in both directions,
flicks, slow drags, exact endpoints, reversals, second swipes during exit/snap-back eases,
and horizontal swipes during exit. Run both stackings on one desk and the first/middle/last
of three desks, with three-finger/taskbar, four-finger/stock dock and suppressed
four-finger/taskbar paths. On three desks, also interrupt released horizontal return/switch
eases and timed desk scrolling in both available directions.

The trace resolves live previews every frame (gesture begin rebuilds stock views), records
stage/clone rectangles, packing bounds, parent transforms, all horizontal adjustments,
recognizer signals and input deltas/times. Checks require integer active-desk scroll,
x following progress/reversals with no overshoot (1px), the final preview/clone meeting the
real frame/actor (1px), unchanged real frames/actor positions, and a painted zero endpoint.
`overview-exit-shift.json` is saved even on assertion failure. After taskbar toggles, wait
on the desktop for mapped, idle clients and the maximized frame to match its current work
area exactly, with no pending strut-region update. Check exact geometry again after picker
entry before taking the exit baseline: three supplied failures compared frames across a
56px taskbar-strut resize. Do not require `windowMotionDone()` in the picker: stock
`LayoutManager._updateVisibility()` hides `global.window_group`, so the real actors are
unmapped while their previews paint. This made all 197 preconditions in the supplied
2560x1600 / 1.667 batch time out despite frames changing correctly between
`[0,32,1536,872]` (taskbar) and `[0,32,1536,928]` (stock dock). The check keeps exact equality;
failure details and traces include both rectangles, mapping/motion state and taskbar state.
The resulting ten-second waits consumed the whole 2400-second shell timeout before
`desksRev3` could start. A `PROBE_STEPS` batch containing these three overview steps now
runs in its listed order; the default overview-state mode runs the exit matrix last.
Step START/END markers distinguish a timeout from a selection skip. `PROBE_LIMIT` limits
the whole shell, not each step.
Visible disable with an explicitly disposed stacking peer and a runtime-log check cover
the overlay restoration regression without relying on the state race to trigger it.

**Evidence and remaining validation:** the supplied runs reported master at 1094 passes /
35 errors (aborted early), and the horizontal fix at 2395 / 231. All 1074 three-finger checks
passed with that fix; every remaining failed case check involved four fingers, with the
duplicate-HIDING exception leaving later cases stuck. These are results for the earlier
patch, not a runtime pass for this reconciled worktree. The isolated installed-Shell-method
harness checks zero-duration four-finger release, second exit/reversal, transition identity,
horizontal takeover and live sibling restoration. Run the complete shell matrix externally;
the editing sandbox cannot run it. Include `desksRev3`, taskbar and app-drawer regressions.

```sh
PROBE_CONTINUE=1 PROBE_LIMIT=1800 PROBE_STEPS=overviewStateRace,desksRev3,overviewExitShift MONITOR=2560x1600 PROBE_SCALE=1.667 tools/probe/runprobe.sh /tmp/probe-overview-state-1667
PROBE_CONTINUE=1 PROBE_LIMIT=1800 PROBE_STEPS=overviewStateRace,desksRev3,overviewExitShift MONITOR=2560x1600 PROBE_SCALE=1 tools/probe/runprobe.sh /tmp/probe-overview-state-1
```

## *Rev 24* Bigger preview header, close hover, no seam (user request 2026-11-11)
(Rev 23 is taken by two parallel branches: overview-shift and overview-state.)
User, with a screenshot of a Files preview in the overview: "Make this titlebar bigger, have hover
states for the close button, and make it so we're not showing the weird gap between titlebar and
app (possibly by lowering the titlebar over the app)". Today (part 3 / Rev 3) the PreviewHeader
(features/desksWindows.js) is a 26 dp strip bound 26 dp above `preview.window_container`, square
bottom corners, while the window clone is clipped by RoundedClip(10 dp): the wallpaper shows in
the two top-corner wedges and along the seam. The reference header is 26 dp; the user
wants it bigger, so this departs from the Googlebook value on purpose.
- Header height 36 dp (one constant, used everywhere the 26 is hard-coded today: preferred
  height, packing in DeskLayoutStrategy (`header` in computeLayout / slot math), the Y bind,
  `data.header.height`, the focus/hover ring binds -31/36, any probe/test constants).
- The header overlaps the window by 10 dp (= the window clip radius): bind Y at -(36 - 10) dp so
  its bottom 10 dp covers the window's rounded top corners; packing reserves only the visible
  26 dp above the window (36 - 10) so previews don't overlap each other more than today. The
  header's top corners stay radius 10, bottom square, background opaque (same color roles as
  now), drawn above the clone. The window's content under those 10 dp is covered (acceptable:
  that's the app's own headerbar area).
- Contents: app icon 20 dp, title 14 px (weight as today), padding 0 12px, spacing 8px; close
  button: a 28 dp circle (visible state layer) centered in the 48 dp hit target, icon 18 dp;
  hover: onSurface at 8% (M3 state layer), pressed 12%, keyboard focus ring like other
  Andromeda buttons; light and dark (and dynamic color if the header is themed there). CSS
  only for the state layer: put the circle on an inner St.Bin inside the 48 dp St.Button and
  style `.andromeda-desks-header-close:hover .andromeda-desks-header-close-circle` etc.
- The hover ring / focus ring geometry follows the new header (ring top = header top - 5 dp).
- Keep: header opacity follows the overview chrome adjustment; close only when count > 1 rules
  unchanged; no relayout from allocation (AGENTS.md); title ellipsizes.

## *Rev 25* Header back to the Googlebook size (user request 2026-11-11)
After seeing Rev 24 in the nested shell the user said: "Ok change it back to the Googlebook
titlebar size". The header is 26 dp again, with Rev 3's contents (icon 14 dp,
title 13 px, close icon 14 dp, padding 0 8px, spacing 6px). Rev 24's fixes stay: the strip still
overlaps the window's top 10 dp (the client's own rounded corners caused the seam; our clip
already rounds only the bottom), so 16 dp shows above the window; the close button keeps its
hover/pressed/focus state layer, now a 20 dp circle.

## *Rev 26* Close button lines up with the window's own (user request 2026-11-11)
User, with a zoomed screenshot of Files in the overview: "move the close button on the overview more
to the right to line up with the close window on nautilus". Measured there: our circle center 30
screen px from the header's right edge, Files' 28 px, at a clone scale of ~0.73 (1.667 display).
libadwaita's close button center sits ~23 window px from the frame's right edge (6 px headerbar
padding + window-control spacing + half the 24 px button). The header's close circle center is
now `max(circle radius, 23 * cloneScale)` from the header's right edge, cloneScale = header
(= clone) width / frame width, so it lines up with libadwaita apps at every preview size and never
crosses the edge. Windows without a frame rect keep the padded position. Title stops a gap before it.

## *Rev 27* Wallpaper parallax across desks (user request 2026-11-12, test)
User: "test a parallax effect when switching workspaces via trackpad". Chosen variant: Android
launcher style. The wallpaper is one wide layer behind all desks: it is zoomed by `ZOOM = 1.1`
about the monitor center, and pans across its spare width as the desk index goes from first to
last. Windows still move one full screen per desk; the wallpaper moves only
`margin * 2 / (n - 1)` per desk, so it reads as far behind them.

- **Pan:** `margin = monitor.width * (ZOOM - 1) / 2`. For a fractional desk position `p` (0 =
  first desk) and `n` desks, `t = n > 1 ? p / (n - 1) : 0.5` and the wallpaper's
  `translation_x = margin * (1 - 2t)` (desk 1 shows the wallpaper's left edge, the last desk its
  right edge, one desk shows the center). Mirror the sign for RTL. Vertical workspace layouts
  (`layout_rows === -1`) keep the stock wallpaper (no zoom, no pan).
- **At rest:** the desktop wallpaper (`Main.layoutManager._bgManagers[i].backgroundActor`) sits
  zoomed and panned for the active desk. Re-apply when the active desk or the desk count
  changes (the real wallpaper is hidden under the switch groups then, so a jump is fine), when a
  manager swaps its actor (`changed`), and when the managers are rebuilt (`monitors-changed`).
  The zoom must not paint onto another monitor: with more than one monitor, leave every
  wallpaper unzoomed (prototype limit; say so in a comment).
- **Trackpad swipe** (stock gesture path and `workspaceWall`'s long swipes, rubber band and
  bump): after `_prepareWorkspaceSwitch`, each MonitorGroup gets one shared wallpaper (its own
  `Meta.BackgroundGroup` + `BackgroundManager({controlPosition: false})`, owned by the group so
  stock teardown destroys it) inserted below `_container`, zoomed the same way, and following
  the group's `progress` (map progress to a desk index through the snap points, as stock's
  `_workspacesAdjustment` binding does). Hide only the wallpaper (`Meta.BackgroundGroup`) inside
  each workspace group's `_background`; its desktop windows and the desktop icon clone
  (`features/desktop.js` `_createBackground` injection) keep moving with their desk at full
  speed. Add `_container`'s `translation_x` to the wallpaper's, so the edge pull and bump still
  reveal the black edge instead of sliding over wallpaper. The 100 px gap between desks now
  shows the wallpaper, not black. Release, redirect and cancel need nothing extra: they ease
  `progress`.
- **Keyboard switch** (`features/desksAnimation.js`): its own `WorkspaceBackground` gets the
  same zoom, with the pan going from `from` to `to` by the same `translation` it uses for the
  workspace adjustment, so a shortcut doesn't flash an unzoomed wallpaper.
- **Off switch:** settings key `wallpaper-parallax` (bool, default true while testing), with a
  row on the Desks preferences page next to the other desk options. Off restores every
  wallpaper actor's scale, pivot and translation; the feature is user-session only and lives in
  `features/wallpaperParallax.js` (registered in `extension.js`, enabled after `workspace-wall`
  and desks). Restore everything in `disable()`; never leave a zoomed wallpaper behind.
- **Known gaps (prototype):** the overview's own wallpapers (desk cards, backdrop) and any
  other feature that draws its own copy of the wallpaper to line up with the desktop
  (`grep -l "BackgroundManager\|backgroundActor"`: desksOverview, statusBarFeature, desktop,
  appDrawer, sessionExit, desktopDrop) stay unzoomed; list which ones visibly mismatch in the
  commit message rather than fixing them all now.

## *Rev 28* Shortcut and click switches move like the swipe (user report 2026-11-12)
User: "When changing virtual desks using the keyboard shortcut or clicking on an active app, the
desktop has a swipe effect to switch virtual desks, which looks strange especially if the gesture
moves the desks. Fix this so it's congruent with the swipe animation." Part 4's Googlebook switch
(windows slide 25 % and cross-fade over a still wallpaper) is replaced for horizontal layouts.

- Every programmatic switch (Super+Ctrl+[ / ], Super+Page Up/Down, GNOME's workspace shortcuts,
  activating a window on another desk from the taskbar, drawer, overview exit, `Meta.Workspace.activate`)
  animates exactly like a released trackpad swipe: `_prepareWorkspaceSwitch()` with **all** desks
  laid out (no index list, as the gesture does), then each MonitorGroup's `progress` eases from
  the `from` desk to the `to` desk over workspaceWall's `SWITCH_TIME` (700 ms × slow-down) with
  its `DECELERATE` curve. A jump of several desks slides past the ones in between, as a long
  swipe would. Same full-screen distance, same 100 px gap, no fade, no 25 % travel.
- Rev 27's parallax wallpaper rides on `progress`, so it pans the same way here with no separate
  keyboard path; drop the desksAnimation-only wallpaper code if nothing else uses it.
- Keep what stock and workspaceWall already do for this path: `movingWindow` (move-window-and-follow)
  stays in the sticky group and holds still while the desks slide under it; the swipe tracker is
  disabled for the switch and re-enabled on completion; `cancelSwitchAnimation`/kill-switch-workspace,
  `_redirect` (a swipe or shortcut during the ease retargets the same groups), the edge bump and
  `_carry` keep working; `enable-animations` off or slow-down 0 switches instantly.
- Vertical layouts and diagonal directions keep stock's two-desk `animateSwitch`.

## *Rev 29* Card parallax replaces the panned wallpaper (user report 2026-11-12)
User, trying Rev 27-28 in a nested shell: "This looks really broken, the card barely moves."
Measured: the desks slid the full 1636 px but the shared wallpaper panned 51 px (4 desks), and on
a near-empty desk the wallpaper is most of the screen, so the switch read as a stall. Rev 27's
zoomed, panned shared wallpaper is dropped; Rev 28's switch motion stays.

- Each desk slides as a whole card at full speed, as stock and Rev 28 do (its own wallpaper back,
  no shared wallpaper, no zoom, nothing changed at rest; the desktop wallpaper is untouched).
- Inside each card the wallpaper lags: for a workspace group whose on-screen offset from the
  monitor is `d` px (`group.x + _container.x + _container.translation_x`, so the edge pull and
  bump count too), its wallpaper (`_background`'s first child, the `Meta.BackgroundGroup`) gets
  `translation_x = -LAG * d` with `LAG = 0.35`. The group already clips to its allocation, and
  for `0 <= LAG <= 1` the shifted image always covers the card's visible part, so no zoom is
  needed. At rest `d = 0`, so the card matches the desktop exactly at both ends.
- The desktop icon clone and desktop windows in `_background` don't lag; they move with the card.
- Update on the MonitorGroup's `notify::progress` and `_container`'s `notify::translation-x`;
  vertical layouts use `y`/`translation_y` the same way. Multi-monitor is fine now (nothing
  paints outside its group), so drop that limit.
- Key and row stay (`wallpaper-parallax`), described as "Wallpaper lags behind desks while
  switching". Off leaves every wallpaper translation at 0.

## *Rev 30* Subtler card parallax (user request 2026-11-12)
User, after trying Rev 29: "the parallax effect looks good but make it more subtle."
- `LAG` drops from 0.35 to 0.18 (about half the wallpaper shift). Nothing else changes.

## *Rev 31* Card parallax at 0.1 (user request 2026-11-12)
User, after seeing Rev 30 in a nested shell: "Make it 0.1."
- `LAG` drops from 0.18 to 0.1. Nothing else changes; Rev 28's switch motion stays.

## *Rev 32* Stronger lag on the wall (user request 2026-11-12)
User asked how the parallax looks on the wall animation; at 0.1 the edge pull (~50 px) and bump
(~77 px at 1536 logical px) lag only 5-8 px, so the card reads as a solid slab. Seen in a nested
shell: "This is good."
- Split the card offset: `slide = workspace.x + _container.x` (the switch) and
  `wall = _container.translation_x` (only workspaceWall moves it: edge pull, bump, carry).
  Lag = `LAG * slide + WALL_LAG * wall` with `LAG = 0.1`, `WALL_LAG = 0.4`; vertical layouts
  use `y`/`translation_y`.
- Clamp the lag to between 0 and the card offset `d = slide + wall` (same sign), so a carry pulling
  against the slide never lags past the card's edge or ahead of it and no black shows inside a card.

## *Rev 33* Desk switches interrupt the overview opening; more depth (user report 2026-11-12)
User: "When entering the overview animation, I'm unable to interrupt it, causing a delay when
trying to switch virtual desks. Fix this while also making it not janky. Also there should be
more depth between the window and virtual desk when entering overview mode."

**Cause (read from the code):** `gestureBegin` calls `_lockWorkspaceScroll()`, and the lock is
only released when `gestureEnd`'s ease completes, i.e. `motionTime(450)` ≈ 540 ms after the
fingers lift. While locked, `display._swipeTracker._beginGesture` drops horizontal swipes, and
`this._scroll.ease` runs with `duration: 0`, so a desk shortcut snaps the cards (jank). Check the
Super-key/hot-corner open too: nothing there may drop or defer a desk switch either (first-frame
hold, `_deferSetup`, chrome setup).

- **Opening (vertical gesture released toward the overview, target ≥ 1):** release the lock when
  the fingers lift, not when the ease ends. Exits (target 0) keep Rev 23's rule: locked through
  the final painted frame, so swipe exits still never shift windows.
- **During any opening ease** (gesture release, Super, hot corner, Activities): a horizontal
  swipe or a desk shortcut starts at once. The workspace scroll eases with the usual timed
  550 ms Bezier from its *current* value while the opening ease keeps running: the opening is
  neither restarted nor canceled, and nothing snaps. The desk strip highlight, card clips and
  previews follow the scroll as they do once the overview is shown.
- A desk switch while the fingers are still down on the vertical gesture stays ignored (that is
  the lock's real job).
- **Depth while opening** (scaled by the overview progress 0→1 so it grows with the open and
  follows a gesture):
  - Each window preview gets an elevation shadow: `0 8px 24px rgba(0,0,0,0.30)` at progress 1,
    drawn with `lib/softShadow.js` (never a blurred `box-shadow`: previews resize every frame),
    fading in with progress and out on exit. Under the preview's header too, as one silhouette.
  - The desk behind the windows recedes: the current desk card's wallpaper (and the shown
    backdrop behind the cards) darkens to 85 % brightness at progress 1 (a cheap color/brightness
    effect or a black overlay at 0.15 opacity; no offscreen per window) and the card scales from
    1.0 to its slot with the windows arriving at theirs slightly later in the curve, so windows
    read as lifting off the desk. Keep this subtle; no change at rest on the desktop.
  - Both off with `enable-animations` off are applied at their end values; power saver and Blur
    UI off keep the shadow (it isn't blur).
- **Probe:** extend the `overview exit shift` step (or add `overview entry interrupt`): open by
  gesture, then within 100 ms of the release press the next-desk shortcut, and separately begin a
  horizontal swipe; open by Super and do the same. Check the active desk changes immediately, a
  timed scroll transition runs from the old value (no zero-duration jump, no frame where the
  scroll value jumps by more than one frame's share), the overview still reaches SHOWN, and the
  existing exit-shift checks stay green. Check the shadow and dim are 0 on the desktop and at
  full strength when shown.

## *Rev 34* Googlebook's overview scrim replaces the depth; dark top bar on light backdrops (user request 2026-11-12)

The user asked to remove Rev 33's darkening. Blur and zoom the wallpaper (blur **30 dp**)
and paint a scrim behind the task views, below the cards. Use **0.16** alpha in both
themes, neutral tone **95** in light and **#212121** in dark. The desktop snackbar uses
the same color mapping in `features/dynamicColor.js`.

- **Remove Rev 33's depth entirely.** Remove the window-preview soft shadow (and with it the
  b185b0dc sizing fix), the black 0.15 dim on each desk card's wallpaper (`data.dim`), and the
  windows' delayed "lift" curve (`progress - 0.12·progress·(1 − progress)`), going back to plain
  `progress`. Keep everything else in Rev 33: the opening interrupt and scroll lock, and the
  preview geometry relative to the card's real parent.
- **Backdrop scrim.** The overview backdrop's dim layer (`${PREFIX}-backdrop-dim`) becomes
  Googlebook's scrim: neutral tone 95 in light and `#212121` in dark, at opacity `0.16 · p`,
  where p is the clamped overview progress. The color comes from the dynamic-colour sheet (a
  rule for the dim's class, following the snackbar rule, with stylesheet.css fallbacks of a
  light neutral and `#212121`). The scrim covers the backdrop only, never the cards. It stays at
  0 on the desktop. It doesn't depend on the blur switch or power saver (it isn't blur).
- **Top bar in the overview.** Use the wallpaper contrast hint as on the desktop. While the desks
  overview shows its wallpaper backdrop, the overview's top bar gets dark (black) icons and text
  whenever the wallpaper supports dark text: `chromeos-status-bar-light` is set when the overview
  is visible and either the light-overview class is set (as today) or the status bar's
  wallpaper sample (`_darkText`) is true. With the desks feature off, keep today's rule.
- **Probe:** the `overview entry interrupt` step's dim/shadow checks become: the backdrop scrim
  is 0 on the desktop and 0.16 at SHOWN, there are no preview shadow actors, and no card dim exists.

## *Rev 35* Outlines contrast with the theme; no desk outline over a window (user report 2026-11-15)

User: "the overview card outline, including the app, is incorrect in dark mode, it should be light
outline in dark theme and dark outline in light theme. Also, if my cursor is hovering over an
application, the workspace card shouldn't have an outline." Their screenshot (dark, 1.667 scale)
shows both the desk card's ring and the window's ring dark, around a window that is hovered.

- **Color.** The current-desk ring (`.workspace-thumbnail-indicator`), the desk card ring
  (`andromeda-desks-card-ring` `:hover`/`:focus`) and the window ring
  (`andromeda-desks-window-ring` `:hover`/`:focus`) become `onSurface` instead of Rev 22's
  `surfaceContainerHigh`: light (tone 90) in dark, dark (tone 10) in light. Static fallback
  `#1b1c15`, the fallback palette's `onSurface`. Widths and radii unchanged. The strip's
  New desk button keeps Rev 22's `surfaceContainerHigh`; closes, chips and names keep theirs.
- **No desk outline over a window.** While the pointer is over a window preview on a desk card
  (the preview or any descendant, including its header and close), that card's ring is hidden (it
  fades out like an unhover). It returns when the pointer moves back onto the card's empty
  area. The window keeps its own ring. Only the ring changes: the card's close button and its
  hover state behave as today. Keyboard focus on the card still shows its ring when no window on
  it has the pointer. Event-driven: no timers or polling, nothing sized or restyled from
  allocation; follow the existing `_sampleHover`/`_queueHover` flow.
- **The header counts as the window.** The preview header (Part 3) sits above the preview's own box
  and is non-reactive, so today the pointer over it is not over the window: the window ring doesn't
  show there and the card ring does (probe at 2560x1600 x 1.667, both themes). Pointer over the
  header now counts as over that window for hover (window ring shown, card ring hidden), and a
  click or drag starting on it does what it does on the preview body (activate the window / drag
  it). The header's close button keeps its own click.
- **Ancestor-aware pointer state.** GNOME 51's WindowPreview is an St.Widget; enable its
  `track_hover` while desks owns it and use `hover` / `notify::hover` throughout the desks code.
  St tests whether the pointer device actor is the preview or a descendant. Clutter's
  `has-pointer` only marks the deepest actor, so it misses both the raised header and reactive
  actors inside the body. Restore the previous hover tracking and any manual hover on disable.
- **Probe:** wait for stock window-allocation transitions to finish before taking a preview's
  center. Check the device actor's ancestry independently of St hover over the body, header and
  close; log named actor paths to distinguish a preview descendant from `Workspace._container`.

## *Rev 36* A window dragged toward the strip stays opaque and shrinks as it nears it (user request 2026-11-16)
User: "When dragging windows up to the virtual desk preview, their window shouldn't go transparent,
and it should resize when moving it up to the preview, just like ChromeOS."

Stock (`windowPreview.js`) makes a dragged overview window 100/255 opaque and shrinks it to 256 px
(`WINDOW_DND_SIZE`) the moment the drag starts. ChromeOS's `OverviewWindowDragController` keeps
the window opaque at its overview size and shrinks it as the pointer gets closer to the desks bar.

- **Opaque.** While desks is enabled, a window preview dragged from a desk card keeps full opacity
  for the whole drag (no `dragActorOpacity`). Its header, close and ring stay hidden as stock does.
- **No jump at drag start.** The 256 px cap is off: the window lifts at the size it had on the card.
- **Shrinks toward the strip.** On every drag motion, with `startY` the pointer's y at drag start
  and `stripY` the bottom edge of the desk thumbnails (thumbnails' stored allocation in stage
  coordinates, read once at drag start), progress `f = clamp((startY - y) / (startY - stripY), 0, 1)`.
  The window's scale is `lerp(1, target, f)`. `target` makes it fit inside a strip thumbnail (both
  its width and height at most the thumbnail's, aspect kept, never larger than 1). Once the
  pointer is over the strip, it stays at `target`. Dragging back down regrows it the same way. Below
  `startY` it stays at 1. If the strip is below the start point (a secondary monitor whose strip is
  elsewhere), use the distance to the nearest thumbnail edge instead.
- **Stays under the pointer.** Scale around the grab point: the spot of the window that was under
  the pointer at drag start stays under it at every scale (stock DND's `_dragOffsetX/Y`, updated
  the way its `_updateActorPosition` does). Set the scale directly per motion event, without an ease. Round the
  position to whole px.
- **Drop and cancel:** unchanged. A drop on a thumbnail or card moves the window there (stock),
  and a cancel snaps back to the card from the current scale (stock snap-back).
- Only overview window previews on desk cards. Dash and taskbar app drags, thumbnail clones (no
  longer draggable, spec 63) and Xdnd are unchanged.
- **Implementation:** per `WindowPreview._draggable`, clear `_dragActorOpacity` and
  `_dragActorMaxSize` while enabled, for previews that already exist and new ones. Restore the stock
  values in `disable()`, and fall back to them in any patched path once the feature is off. Track the drag with
  `DND.addDragMonitor({dragMotion})` added on the preview's `drag-begin` and removed on `drag-end` /
  `drag-cancelled` and in `disable()`. No timers and no polling. Never read `get_allocation_box()`
  in the monitor.
- **Probe:** drag a window preview up from a card to above the strip in 10 steps. Its opacity stays
  255 throughout, its scale decreases monotonically to the thumbnail fit, and the pointer's spot
  on the window stays within 1 px. Drop it on desk 2's thumbnail: the window is on desk 2. Repeat
  with Escape: the window stays on its desk and the preview is back at scale 1. Run at 1, 1.667
  and 2.

## *Rev 37* The strip's New desk becomes ChromeOS's tall pill, in the wallpaper's colors (user request 2026-11-16)
User, with an image of ChromeOS's expanded desk bar button (a tall accent pill as high as the desk
previews, a white `+`): "For new virtual desk, use the ChromeOS styling … change this for the virtual
desk preview as well", and "the new virtual desk button should be dynamic themed as well".

Replaces Rev 18/19's 40 dp round New desk button in the thumbnail strip (`andromeda-desks-thumbnail-add`).
The large overview's add-desk circle after the cards is unchanged.
- **Shape:** as tall as the strip's thumbnails (their scaled height, from the stored allocation the box's
  allocate already reads), width `round(height x 0.47)` (40 dp beside an 85 dp thumbnail), a full pill
  (`border-radius: 999px` in CSS: St shrinks radii that overflow the box, so it draws as a pill at
  any width. Check the ends at 1.667 and 2). Its top lines up with the thumbnails' top.
  Allocated in the box's allocate patch like today (no `set_size`, no restyle per frame).
- **Fill:** `primary` with a 24 px `list-add-symbolic` in `onPrimary`; hover and pressed layers
  `onPrimary` at 8 % / 12 %; `:focus` a 2 px `onSurface` ring 2 outside (as the cards'). Rev 19's
  `primaryContainer` look is gone.
- **Dynamic color:** these come from `features/dynamicColor.js`'s desks rules (wallpaper palette, both
  schemes, live), replacing Rev 19's add rule. `stylesheet.css` keeps only the static fallback (`#596400` /
  white). Update `tools/dynamic-color-test.js`.
- **Spacing:** 16 dp after the last thumbnail as now; the strip's end padding follows the pill's width
  (6 + 16 + width) on both ends so the row stays centered (Rev 19), computed with the width, not the old 40.
  The scrolling strip (Rev 21) places it after the right arrow as now.
- Tooltip, accessible name ("New desk"), click (`addDesk()` and activate it) and the 16-desk insensitive
  state are unchanged.
- **Probe:** the strip's New desk is as tall as a thumbnail (+-1 px) and `round(h x 0.47)` wide at scale 1,
  1.667 and 2; its fill equals the palette's `primary` for the current wallpaper in both schemes; the
  desks still center to 1 px with 2, 4 and 6 desks.

## *Rev 38* Desk cards keep one size; the current one doesn't grow (user report 2026-11-16)
User: "overview's virtual desktop card on GNOME grows if it's the selected workspace. This is not the
behavior on Googlebook. Make it so the cards don't grow."

Stock `WorkspacesView._updateWorkspacesState` scales every card by
`lerp(WORKSPACE_INACTIVE_SCALE = 0.94, 1, 1 - clamp(|scroll - index|, 0, 1))`, so the current desk is 1.0,
its neighbors 0.94, and a card grows while it scrolls into the middle (swipe, Rev 28 switch, a click on a
neighbor card or a thumbnail).
- While desks is enabled, every desk card's scale is **1** at every scroll position, on every monitor's
  view (`WorkspacesView` and the secondary monitors' views). The card you're looking at keeps today's
  size, the neighbors are drawn at that size too, and a switch only slides the cards.
- Patch `_updateWorkspacesState` through the existing `_patch`/InjectionManager: call the original (it
  also drives `stateAdjustment`), then set each workspace's scale to 1 unless an Andromeda transition
  owns that card's scale (Rev 14/15 exit and entry glides, the removal FLIP at the
  `card.set_scale` near `_removalGlides`). Those keep working, and their formulas now use 1 instead of the
  0.94 lerp wherever they reproduced stock's resting scale. Fall back to the original when the feature is off.
- Neighbor spacing: check that the gap between the current card and its neighbors at rest still
  matches today's visible gap (the 0.94 scale used to add ~3 % per side). If the neighbors now crowd or
  overlap the current card, keep the visible gap by widening the view's card spacing by the same amount. Do it
  in the layout, never per frame.
- The thumbnail strip and the overview open/close (HIDDEN ↔ WINDOW_PICKER) motion are unchanged.
- **Probe:** with 3 desks, at rest and at scroll positions 0.25 / 0.5 / 0.75 during a switch (drive the
  scroll adjustment), every card's `scale_x` and `scale_y` are 1 (±0.001) on the primary and a second monitor;
  the visible gap between neighbors' transformed extents is unchanged from 96a1b91e (±1 px); a removal glide
  and an add glide still end at scale 1. Run at 1, 1.667 and 2.

## *Rev 39* The New desk pill's `+` is smaller and lighter (user report 2026-11-16)
User, with a screenshot of the strip's pill at 2560x1600 x 1.667: "this button doesn't look quite right".
The strip's thumbnails there are 66 dp tall, not the 85 dp Rev 37 assumed, so the pill is 31 dp wide and
Rev 37's 24 px `+` fills ~70 % of it: heavy and cramped. User chose a smaller, lighter `+` and the same pill.
- The strip's New desk icon (`andromeda-desks-thumbnail-add`) is **18 px** `list-add-symbolic` (was 24), set
  in CSS (`icon-size: 18px` on a child style class, e.g. `andromeda-desks-thumbnail-add-icon`), not as a JS
  `icon_size`, so it scales with the theme like other CSS px. Same colors (`onPrimary` on `primary`).
- Spec 69 Rev 1's popup New desk pill uses the same 18 px `+` (one shared look).
- The pill's height, `round(h x 0.47)` width, radius, colors, placement and behavior are unchanged.
- **Probe:** the icon's allocated width is 18 px x scale (+-1) at 1, 1.667 and 2, centered in the pill
  (+-1 px each axis), in the strip and in the desk label popup.

## *Rev 40* Desk strip tooltips stay on screen (user report 2026-11-18)

A desk strip tooltip appears 8 px above its button. If there is no room above the button
within the monitor's work area, the tooltip appears 8 px below it. Its vertical position
is clamped to the work area.

## *Rev 41* Rename fields stay flat while hovered (user report 2026-11-18)

User, renaming a desk under its overview thumbnail: "this doesn't look good, fix the desk rename
bubble at the bottom". The name pill showed a lighter, shorter pill inside its ring: stock
`StEntry:hover` (element + pseudo class) outranks the one-class `.andromeda-desks-name-entry` rule
and paints `#525256`, cut off at the entry's 120 px width. The field is always hovered right after
the click that opens it.

- `.andromeda-desks-name-entry:hover` and `.andromeda-desks-rename:hover` keep the transparent
  background and inherited color. The same gap is closed for the desk label menu's
  `.andromeda-desk-label-entry` and the app folder name field (`.andromeda-desktop-folder-name`).

## *Rev 42* Card parallax at 0.2 (user request 2026-11-18)
User: "Change LAG constant from 0.1 to 0.2".
- `LAG` rises from 0.1 to 0.2: the wallpaper trails a sliding desk by 20% of its offset (about
  307 px at the start of a switch at 1536 logical px). `WALL_LAG` stays 0.4 and the clamp to the
  card's edge stays. The parallax row is gone from preferences (Preferences cleanup 3); the key
  stays on.

## *Rev 43* Card parallax back to 0.1 (user request 2026-11-19)
User: "revert the parallax back to 0.1".
- `LAG` returns from 0.2 to 0.1 (Rev 31's value): the wallpaper trails a sliding desk by 10% of
  its offset. `WALL_LAG` stays 0.4 and the clamp to the card's edge stays. Reverts Rev 42.

## *Rev 44* Overview outlines use the New desk accent (user request 2026-11-19)
User: "change the overview outlines again to match the accent color used for the new virtual desk button".
The strip's New desk pill (Rev 37) fills with the palette's `primary`. Rev 35 made the outlines `onSurface`.
- The desk card ring (`andromeda-desks-card-ring` `:hover`/`:focus`), the window ring
  (`andromeda-desks-window-ring` `:hover`/`:focus`) and the strip's current-desk indicator
  (`.andromeda-desks-thumbnails .workspace-thumbnail-indicator`) use **`primary`**, the New desk pill's fill,
  in light and dark schemes. The static fallbacks in `stylesheet.css` use `#596400`, the pill's static fill.
- Widths, radii, fades and Rev 35's rule hiding the card ring while a window is hovered are unchanged. The New desk
  pill's own `onSurface` focus ring is unchanged, so it still shows against the pill's `primary` fill.
- **Probe:** a hovered card ring's border color equals the current-desk indicator's, and both equal the
  New desk pill's background color.

## *Rev 45* Close button keeps a margin on small cards (user request 2026-11-19)
User, with a screenshot of two small overview cards (Gmail in Chrome, Brave) whose close × sits
against the header's right edge: "move the close buttons a little more to the left". On small
cards the clone-scaled libadwaita inset can fall below the circle radius. The close center follows
the 23 logical window px inset multiplied by the St factor and the clone scale. It rounds to the
nearest stage pixel, clamped to an inset of at least 16 dp or the circle radius, whichever is larger.
On narrow headers the inset shrinks toward the radius just enough to leave a gap after the app icon.
If the gap still cannot fit, the icon gets an empty allocation. The title stops a gap before the
circle, with its width clamped at zero.

## *Rev 46* Overview and desk switches are a little faster (user request 2026-11-19)
User: "lets slightly increase the overview mode and virtual desk change speed". Every duration
below is about 15% shorter; curves, springs, delays relative to them, and what scales with the
animation-speed preference (spec 33) are unchanged.
- Overview open 450 → **380 ms**, close 350 → **300 ms** (`desksOverview.js` timed adjustment ease,
  `motionTime`). Gesture releases in `gestureEnd`: close 350 → **300**, open 450 → **380**,
  fling 500 → **425** ms.
- Desk switch on the desktop: `workspaceWall.js` `SWITCH_TIME` 700 → **600 ms** (keyboard switch,
  swipe release, redirect, carried pull, and `desksAnimation.js`'s slide, which imports it).
  Update the DECELERATE comment's milestones to match (halfway ~110 ms, 90% ~275 ms).
- Desk scroll inside the overview (desk card / shortcut): 550 → **470 ms**, and anything documented
  as riding "the normal 550 ms desk scroll" follows it.
Edge rubber band, bump and spring-back (300/150 ms) stay as they are.

## *Rev 47* Clear all at the left end; New desk rides the scroll (user request 2026-11-19)
User: "Googlebook has a 'clear all' button when swinging the virtual desk to the furthest left,
which clears all windows. The new virtual desk button comes up much faster on the googlebook as well
when swung all the way to the right." User chose Googlebook's scope: Clear all closes every window
and removes every desk but one.

Both buttons slide with the cards. Clear all alpha follows the scroll position
(`scrollAlpha = (clearAllScroll + spacing - scroll) / spacing`). It is clickable at
alpha **1**. The buttons update while scrolling. Clear all is a text button with
surfaceBright fill, **28 dp** corners, **48 dp** height, **14 sp** text, “Clear all”
label and **2 dp** outline focus ring.

### Why New desk is slow today
`_syncAddButtons()` hides the card's New desk while `scrolling` (desk-scroll transition, removal
glides or an active gesture) and fades it in for 100 ms only after the 470 ms scroll ends, so it
appears ~570 ms after the move starts.

### 1. Scroll-driven opacity for the card buttons
- The card's New desk (`chrome.add`) no longer hides during scrolls, glides or gestures. Its opacity
  follows the overview's desk scroll (`this._scroll.value`, desk index units), updated from the
  existing `notify::value` handler: on the last desk's card, `t = clamp(1 - |value - lastIndex|, 0, 1)`
  and opacity `round(255 * t * this._chrome.value)` (at the desk limit, scaled to
  `DISABLED_OPACITY` instead of 255). It rides the card, so it slides in with it. No ease on top of
  the scroll-driven value; keep the 100 ms ease only for discrete changes (desk added/removed, chrome
  shown/hidden), and don't start an ease every `notify::value`.
- A neighbor's New desk still never shows: only the last desk's card has one with `t > 0`.
- Reactive and focusable only when `t === 1` (scroll settled on the last desk), `canAddDesk`, and
  `this._chrome.value === 1`, as Googlebook's "clickable at alpha 1". Hide its tooltip when `t < 1`;
  move key focus off it when it becomes unfocusable, as now.
- Setting opacity per scroll frame is fine; it must not restyle, relayout or call
  `get_allocation_box()` (AGENTS.md).

### 2. Clear all on desk 1's card
- New `chrome.clearAll`: `St.Button`, style class `${PREFIX}-clear-all`, child `St.Label` "Clear all",
  `accessible_name: 'Clear all desks and windows'`, `track_hover`, created with `chrome.add` on every
  card, but only desk 1's card (index 0) ever shows it.
- Look: same tonal colors as `.andromeda-desks-add` (static CSS background `#e8e9d6`, text `#1b1c15`; in
  `features/dynamicColor.js` add the twin of the `${prefix}-add${prefix}-add` rule for
  `${prefix}-clear-all${prefix}-clear-all`: `surfaceContainerHigh` / `onSurface`), `min-height: 48px`, `padding: 0 20px`, `border-radius: 24px`,
  `font-size: 10.5pt`, `font-weight: 500`, hover/active/focus states matching the strip's New desk
  states in tone (hover +8% on-color overlay, active +12%, focus `box-shadow: 0 0 0 2px` outline
  color, no blur).
- Placement, in `CardChrome.vfunc_allocate`: mirror of New desk. Width and height come from
  `clearAll.get_preferred_width/height` (Large Text grows it; height at least 48 * s); right edge
  `44 * s` left of the card's left edge; vertically centered on the card. Round x/y to whole px (also
  round New desk's `(h - 48 * s) / 2` while there).
- Opacity: `t = clamp(1 - value, 0, 1)` (desk 1 is index 0), times `this._chrome.value`, same rules as
  New desk: no ease per frame, reactive/focusable only at `t === 1` and `this._chrome.value === 1`.
- Hidden (opacity 0, unreactive) when there is nothing to clear: one desk and no window from
  `_closableWindows()`. It rides the left-edge rubber band with the card.
- Keyboard: focusable as above; Enter/Space click it. Tab order: Clear all before desk 1's chip.

### 3. What Clear all does (`DesksFeature.clearAll()` in `features/desks.js`)
1. Snapshot every window in `_closableWindows()` (all desks, including windows on all workspaces;
   the drag-helper exemptions stay) and every desk.
2. Remove desks from the highest index down to index 1 with the existing `removeDesk(index)` (it
   resolves the workspace at call time, closes its windows, waits up to `CLOSE_TIMEOUT_MS`, and plays
   the Rev 14 close animation); calling from the top down keeps every index valid at call time. Close
   desk 1's windows and the windows on all workspaces with `window.delete(time)`.
3. Desk 1 survives and becomes a fresh desk: clear its custom name (`renameDesk(0, '')`) once every
   removal has resolved. If a window refused (unsaved changes dialog, timeout), its desk stays with
   its name, nothing else is undone.
4. When everything resolved and no closable window is left: activate desk 1 and leave the overview
   (`Main.overview.hide()`), as Googlebook goes home after Clear all. Otherwise stay in the overview
   on desk 1 so the user sees what's left.
5. Re-entrancy: while a Clear all runs, Clear all is unreactive; a second click is ignored; disable()
   cancels it the same way it cancels pending removals.
- No confirmation dialog (Googlebook has none).

### 4. Tests
- Unit tests (`tools/desks-overview-test.js`, and `tools/desks-windows-test.js` or a new `tools/desks-clear-all-test.js` for clearAll): the opacity function for New desk and Clear all at values 0, 0.3, 1, n-1.4,
  n-1, and with chrome 0.5; Clear all hidden with one empty desk; clearAll() call order (top-down
  indices) with fake desks, the name reset after all resolve, and no name reset of a refusing desk.
- Targeted probe (`PROBE_MODE=desks`, scale 1 and `PROBE_SCALE=1.6666667 MONITOR=2560x1600`): 3 desks
  with windows; in the overview scroll from desk 3 to desk 1 and sample Clear all opacity mid-scroll
  (> 0 before the scroll ends) and New desk opacity on the way back (> 0 mid-scroll, 255 at rest);
  click Clear all → 1 desk, 0 closable windows, overview hidden, desk 1 unnamed. No JS ERROR or
  CRITICAL. `PROBE_MODE=shots`: `desks-clear-all.png` (desk 1 in the overview).

## *Rev 48* Clear all hides behind desk 1 and is pulled out from the left wall; New desk fades in as soon as it's on screen (user request 2026-11-19)
User, trying Rev 47 in a nested shell: "change the left wall in overview mode to expose clear all. On the
first workspace, if you swipe to the left, Clear all should fade in quick and move the workspace. Then if
you keep swiping left, it'll have the wall animation. On the right side, the add workspace should fade in
the moment it's able to show on screen." Like Android's recents, where Clear all is its own scroll stop
past the last task.

Replaces Rev 47 §1's scroll-proportional opacity for both buttons and §2's Clear all opacity rule.
Everything else in Rev 47 (look, placement beside desk 1, what Clear all does, RTL mirroring, desk
creation blocked while it runs) stays.

### 1. The left end: a Clear all stop before the wall
- At rest on desk 1 Clear all is **hidden** (opacity 0, unreactive, unfocusable).
- **Reveal distance** `R` = Clear all's preferred width + `44 * s` (the pill plus its gap), in px along
  the strip; the matching progress is `R / pitch` where pitch is one desk's length in the strip
  (`workspaceWall.js` `_viewLength`).
- **Swiping past desk 1** (the overview's workspace swipe going below progress 0, handled where
  `features/workspaceWall.js` `_updateView` rubber-bands today): the first `R` of travel moves the strip
  **1:1 with the fingers, no resistance**, translating the views (as `_updateView` already does with
  `translation_x`, RTL mirrored) so desk 1 slides toward the right and Clear all comes into the gap it leaves.
  Past `R`, the existing rubber band applies **on top of `R`** (same `_rubberBand(stretch - R/pitch,
  EDGE_PADDING_RATIO)`, same friction and padding), so the wall feels exactly as today, just further out.
- **Clear all opacity during the pull**: a quick fade tied to the pull, full by a third of the way:
  `opacity = 255 * clamp(pull / (R / 3), 0, 1)`, times the chrome value. No ease per frame.
- **Release** (`_endView` / `_releaseEdge` path):
  - pulled `>= R / 2`, or a fling toward the left end → settle at the **Clear all stop**: translation
    exactly `R` (rubber-band excess springs back to `R` over the existing 300 ms FAST_OUT_SLOW_IN);
  - otherwise spring back to 0 as today, Clear all fading out with it.
- **At the Clear all stop**: Clear all opaque, reactive and focusable (key focus moves to it if focus
  was on desk 1's card); desk 1 stays the active desk. Leaving the stop:
  - swipe back toward desk 1 (1:1 from `R` toward 0; past 0 the normal desk scroll continues),
  - scroll wheel / smooth scroll toward desk 1, `Right`/`Ctrl+Alt+Right` (`Left` in RTL), clicking desk 1's
    card, or a desk switch from anywhere → ease the translation to 0 over `DESK_SCROLL_TIME` (470 ms) with the
    desk-scroll curve, Clear all fading out over 100 ms;
  - closing the overview resets it (no animation needed; the strip hides).
- **Mouse and keyboard reach it too**: on desk 1 at rest, a scroll toward the left end, or
  `Left`/`Ctrl+Alt+Left` (mirrored in RTL), eases to the Clear all stop over 470 ms instead of the
  wall's bump; the bump happens only when already at the stop. The thumbnail strip doesn't move.
- The stop is a translation of the stock views, not a stock workspace or adjustment value: never set
  `this._scroll.value` below 0. Clear the translation and the stop state on desk add/remove/reorder,
  overview hide, monitor change and disable().
- Keep the stop working with one desk (it's the only way to reach Clear all then), and keep Clear all
  hidden when there's nothing to clear (Rev 47 rule); then the left end is just the wall, as today.

### 2. New desk: fade in the moment it can show
- Replace `t = clamp(1 - |value - lastIndex|)` with on-screen detection: from the stored geometry (card
  allocation + the strip's current scroll offset/translation; `actor.allocation`, never
  `get_allocation_box()` or `get_transformed_*` from the `notify::value` handler), compute whether any part of the
  last desk's New desk button lies inside the monitor's visible area.
- When it becomes on screen: ease opacity to 255 (or `DISABLED_OPACITY` at the limit) over **150 ms**,
  STANDARD_DECELERATE; when it leaves the screen: ease to 0 over 100 ms. Start an ease only on the
  on/off-screen transition, not per frame.
- Reactive and focusable only when the scroll has settled on the last desk and the chrome is fully shown (as
  in Rev 47).
- The right end keeps today's wall (no stop there).

### 3. Tests
- Unit tests (`tools/desks-overview-test.js`, and `workspaceWall`'s own test if there is one): pull
  mapping (1:1 up to R, then rubber band from R; RTL mirrored), Clear all opacity ramp (0 at rest, 255
  by R/3), release threshold (R/2, fling), stop exit paths, reset on hide/desk changes/disable, New desk
  on-screen transitions start one ease each, none per frame.
- Probe `PROBE_MODE=desks` step `desksClearAll` (scales 1 and 1.6666667 with `MONITOR=2560x1600`):
  on desk 1 Clear all opacity is 0; a simulated swipe past desk 1 by R/2+ and release → views translated by
  R, Clear all 255 and reactive, pointer picks it; click → Rev 47 result. A short pull (< R/2) springs back
  to 0. Scrolling toward the last desk: New desk opacity starts rising before the scroll ends. No JS ERROR or
  CRITICAL.

### Rev 48 amendment: match Googlebook exactly (user: "basically follow googlebook behavior")
- **Clear all opacity**: Use `scrollAlpha = (clearAllScroll + spacing - scroll) / spacing`. The extra and regular
  page spacing together give a **64 dp** ramp on a large screen. So opacity is 0 until the
  pull reaches `R - 64 * s` and rises linearly to 255 at the stop `R` (times the chrome value). This replaces
  the "full by R/3" ramp in §1.
- **New desk**: no fade tied to scrolling and no on-screen ease. It is simply opaque (255, or
  `DISABLED_OPACITY` at the limit, times the chrome value) on the last desk's card whenever the overview chrome
  is shown, and slides in with the card, so it's visible the moment it reaches the screen. This replaces §2's
  on-screen detection and 150 ms ease. Reactivity stays as in §2.
- Everything else in Rev 48 (the Clear all stop at `R`, 1:1 travel, the wall beyond `R`, release at `R/2`,
  mouse/keyboard reach) stays; Googlebook's paged scroll snaps to the Clear all page the same way.

## *Rev 50* Snap from the overview (ChromeOS) and desktop Snap Assist (Windows 11) (user request 2026-11-20)

User decisions (2026-11-20): build ChromeOS's drag-to-edge snap in the overview, keep the overview
open after the first snap instead of ChromeOS's half-screen overview, ship all ten agreed
improvements together, and add Windows-style Snap Assist on the desktop. Right-click on an overview
window keeps opening it (ChromeOS; the Googlebook-style Rev 49 was dropped). Design reviewed by
fable-solver; open product calls were taken on the recommended side (user away, auto-accept).

**References.** ChromeOS ash `overview_window_drag_controller.cc` (main, 2026-11-20): snap region =
work area inset by `0.10 * width + 12 dp` (`kHighlightScreenEdgePaddingDp`); a snap needs 96 dp of
x travel toward the edge (`kMinimumDragToSnapDistanceDp`) unless within 16 dp of it
(`kDistanceFromEdgeDp`); the highlight is white at 0.25 and the opposite one shrinks to 3%; a window
that can't snap gets a toast on drop (`IDS_ASH_SPLIT_VIEW_CANNOT_SNAP`). Windows 11: Task View has
Snap left/right in its menu; after a snap on the desktop, Snap Assist offers the other windows in the
empty region.

**Stock facts this relies on (GNOME 51).** `dnd.js`: drag monitors run before targets; a monitor
`dragDrop` returning SUCCESS/FAILURE returns early with no `drag-end`, no `_dragComplete()` and the
modal still held, so **never return SUCCESS/FAILURE from a monitor**. A real target whose `acceptDrop`
takes the actor (parent no longer `uiGroup`) and returns true ends the drag cleanly
(`dnd.js:431-441`, contract `dnd.js:634`). The DND grab is `pushModal` with `ActionMode.NONE`, so
Mutter bindings and SwipeTrackers are already refused during a drag. A neighbor `Workspace`'s
`acceptDrop` moves the window to that desk. Mutter bindings fire in the overview when registered
for `ActionMode.OVERVIEW`. `Meta.Window.get_min_size()` exists (used in `lib/splitDivider.js:34`).
`Clutter.Gesture` has `may-recognize`.

New keys: `window-tiling-overview-snap` (b, default true, **no row**, Simpler preferences) and
`window-tiling-snap-assist` (b, default true, row **Snap Assist** "Show your other windows in the empty
space after you snap a window", in the window tiling group right after Layout picker; add to
`lib/settingsIndex.js` like other switch rows).

### Part 1. Drag to snap in the overview

1. **Zones** (pure `lib/overviewSnap.js`: `snapZoneAt`, `covered`, `visibleTiles`; tests in
   `tools/overview-snap-test.js`). On the monitor under the pointer, with `wa` its work area and `s` the
   `scale_factor`: side zone width `inset = round(0.10 * wa.width) + 12*s` from each side edge;
   vertical span from `max(wa.y, thumbnailStripBottom + 8*s)` to the work-area bottom (the strip owns
   the top by geometry). Inside a side zone, the top/bottom `max(96*s, span/6)` is the corner zone
   (`top-left`, `bottom-left`, ...), the same extents as spec 21's `cornerAt`. No top-edge maximize.
   Arming: pointer within `16*s` of the work-area edge, or `|x - startX| >= 96*s` toward that edge;
   the 96 dp rule is waived when the drag started on another monitor. Only windows on the active desk
   arm a zone. At logical 1536x960 the inset is 166 against a 230 gutter, so a zone never reaches the
   active desk card (card scale <= 0.7).
2. **Hints and preview.** At drag-begin, two hint bands (inset `12*s`, 10% of the width, white at 0.25,
   whole px) fade in on both sides. When a zone arms, that band eases to the exact
   `windowTiling._tileGeometry` rect (half or quarter, at the inherited split) and the other shrinks to
   3%; the drag actor fades to 0 and a `Clutter.Clone` of the window actor is shown stretched to the
   target (`sx = rect.w / frame.w`, `sy = rect.h / frame.h`, offset by `(frame - buffer) * scale`).
   Leaving the zone reverses both. No box-shadow or blur on these large actors (AGENTS.md).
3. **Claiming the drop.** Zone state lives in the existing drag monitor (`desksOverview.js`
   `_beginWindowDrag` / `drag.monitor`): `dragMotion` returns `MOVE_DROP` while armed, else `CONTINUE`;
   a new `dragDrop` recomputes the zone at the release point, stores `drag.dropZone` and always returns
   `CONTINUE`. The drop target is a new `SnapZoneLayer` (plain `St.Widget` in `Main.uiGroup`, placed just
   below `event.dragActor` at the first motion) with transparent catch strips exactly over the zone
   rects and `_delegate = {acceptDrop}`. Its `acceptDrop` (only with `drag.dropZone` set) marks the
   window snapped, takes the actor back (`uiGroup.remove_child`, re-add to
   `draggable._dragOrigParent`, restore `_dragOrigScale`, `fixed_position_set = false`,
   `set_size(-1, -1)`, opacity 0), invalidates the `desksWindows` layout and returns true. The tile
   itself runs in a `BEFORE_REDRAW` Meta later, never inside the DND handler.
4. **Neighbor desks.** Patch `Workspace.prototype.handleDragOver` / `acceptDrop` (in `desksOverview.js`,
   restored in disable, falling back to the original when off): when `source.metaWindow &&
   this.metaWorkspace && !this.metaWorkspace.active`, return `CONTINUE` / `false`. Moving to another desk
   is through the thumbnail strip. Another monitor's active card keeps stock move-to-monitor.
5. **Locks.** Stock already blocks bindings and swipes during the drag. Also: `canSwitchDesk` returns
   false while `Main.overview._inWindowDrag`, and `_filterSwipe` stops every `TOUCHPAD_SWIPE` then. A
   drag can't start during a desk swipe: connect `may-recognize` on `preview._draggable.startGesture`
   and return false while a desk gesture, `_adjustment.gestureInProgress`, `display._gestureActive`, a
   `_scroll` value transition or `_workspaceScrollLocked` is active.
6. **Snapping.** New `windowTiling.snap(window, target, monitor, split)` that never toggles (`tile()`
   untiles when called again on the same side, `windowTiling.js:1291`) and a public `untile(window)`.
   Halves and quarters. The split comes from the desk's existing pair (spec 73 inheritance).
7. **Can't snap.** `tiling.canSnap(window, target, monitor)` = `canTileQuarter(window)` and the
   window's minimum frame size (generalize `lib/splitDivider.js:33` to width and height, move it to
   `lib/windowResize.js`) fits the target rect. A window that can't snap gets the hint bands but no
   preview; a drop in a zone opens `DesktopSnackbar` "This app can't be split" on that monitor and the
   drag cancels normally (the window flies back).
8. **Leaving the grid.** Session-snapped windows (`DesksOverview._snapped: Map<MetaWindow, {target,
   monitor, done}>`, cleared on overview `hidden`) are filtered out of `windows`/`inputs` in the
   `_createBestLayout` patch (`desksWindows.js:235`); the existing "omitted from packing" allocate path
   then hides them and fades them in at their tile rect when the overview closes. Never use stock
   `_doRemoveWindow` (re-adding leaks a `notify::skip-taskbar` handler). Pre-existing tiles stay in the
   grid.
9. **Closing.** The desk counts as covered when `(left or (top-left and bottom-left)) and (right or
   (top-right and bottom-right))` over session snaps plus unobscured pre-existing tiles
   (`visibleTiles`). When covered: wait for the pending tile promises, `raise()` the members, then
   `Main.activateWindow(last)` (hides the overview; stock close animation lands them). Esc leaves the
   overview with tiles kept.

### Part 2. Snapped-window cards, undo, replace, keyboard

10. **`SnapCard`** (`GObject.registerClass`, button-like, focusable): app icon 32 dp
    over a centered title (at most 2 lines, ellipsized, `text-align: center` in CSS), `surfaceContainer`
    fill, radius 15, no box-shadow. Parent: a new `chrome.snapCards` child of that desk's `CardChrome`
    (it rides, scales and fades with its desk card). Allocated in `CardChrome`'s allocate: `x = 12*s`
    (left) or `w - 12*s - cw` (right), y from `48*s` to `h - 12*s`; quarters take the top or bottom half
    of that span with an `8*s` gap. `cw = clamp(label natural + 24*s, 88*s, 136*s)`; heights from
    preferred sizes; icon only when icon + label don't fit (Large Text). The window packing bounds
    (`desksWindows.js:132`) shrink by `cw + 12*s` on that side so no preview sits under a card.
11. **Undo** by dragging a card back into the grid: the card is a draggable with `metaWindow`; the active
    Workspace's patched `acceptDrop` awaits `record.done`, calls `tiling.untile()` (floating frame
    restored), deletes the record and invalidates the layout. Keyboard: Delete or Super+Down on a focused
    card. Enter on a card activates that window (leaves the overview).
12. **Replace** by dropping onto a taken side or quarter: every session card whose tile overlaps the new
    rect is untiled and returns to the grid; the new window gets the replaced one's `getSplit()`.
13. **Click to fill.** While exactly one region of the desk is empty after a session snap, activating
    a grid preview (click, tap, Enter; the `_onCloneSelected` patch) snaps it there instead of opening
    it (ChromeOS's split-view overview behavior).
14. **Keyboard snap.** Register `TILE_BINDINGS` for `NORMAL | OVERVIEW`; in the overview the target is
    `global.stage.key_focus` when it's a `WindowPreview`, else no-op. After a snap, focus moves to the
    next preview and the card announces "Snapped left. Choose a window for the right side." (right
    likewise; pattern in `features/focus.js:430`).
15. **Reverts.** Window `unmanaged`, or `getTile()` going null while not `changing`: drop the record and
    the card. `workspace-changed`: re-sync. A tile promise that resolves false: revert and show the
    can't-split notice. Snap at `window.activate()` time so the tiled window is on top after Esc (verify
    stage key focus isn't disturbed under the overview modal; if it is, raise instead).

### Part 3. Desktop Snap Assist

16. **Trigger.** New `tiling.tileFromUser()` used by the Super+Left/Right handlers and the window menu
    (`windowMenu.js:357,626`), and `_drop` (edge drag and layout picker). Offer after the tile promise
    resolves true. Never from session restore (`deskLauncher`), paired moves or overview snaps.
17. **Region.** First the empty sibling quarter, else the opposite half (or its empty quarter), from
    `visibleTiles`. After a pick, chain to the next empty region; stop when covered.
18. **Candidates.** `get_tab_list(NORMAL, activeWorkspace)` minus visible tiles, hidden player windows
    (spec 75) and `!canSnap`; minimized windows included. None: show nothing. Not shown when the region
    already has a partner or the monitor is `inFullscreen`.
19. **Actor.** The desktop Snap Assist panel, owned by the window tiling feature, child of `global.window_group`
    (as the divider), re-stacked on `restacked` (AGENTS.md). A panel at the region rect, `surfaceContainer`
    at about 0.92, radius 15, no shadow or blur; `SnapCard`s (icons + titles) in a centered flow inside an
    `St.ScrollView`, 176*s columns, 12*s gaps, heights from preferred sizes.
20. **Input (modal).** `Main.pushModal(assist, {actionMode: Shell.ActionMode.POPUP})` with the
    `is_revoked` / `notify::revoked` pattern (`taskbarPreviews.js:130`); pushModal holds unredirect while
    shown. An outside press dismisses and is consumed. Tab/arrows move between cards, Enter picks, Esc or
    any other key dismisses. Dismiss also on `notify::focus-window`, `active-workspace-changed`, overview
    `showing`, `in-fullscreen-changed`, `monitors-changed`, the tiled window losing its tile or
    unmanaging, and `disable()`.
21. **Pick.** Dismiss first, then `tiling.tile(w, side, monitor, null, split)`; the divider fades in as
    today. The panel announces "Choose a window for the right side" when it opens.

### Checks
- Unit: `tools/overview-snap-test.js` (zones at scale 1/1.667/2, arming rules, corners, `covered`),
  `canSnap` with a min-size double, Snap Assist region choice and candidate filter.
- Probes (targeted, `MONITOR=2560x1600`, scales 1, 1.6666667 and 2; P2 also with
  `PROBE_TEXT_SCALE=1.5`):
  - `overviewSnap` (P1): drag to the left edge → `getTile === 'left'`, overview visible,
    `Main.modalCount === 1`, preview back in its container at opacity 0; a drop on a neighbor peek leaves
    the window's desk unchanged; a second drag to the right → overview hidden, divider present; a
    min-size fixture → notice shown, no tile; no stuck modal, no "already disposed".
  - `overviewSnapCards` (P2): card inside the desk card, no overlap with previews; drag-back restores the
    floating frame within 1 px; Super+Left on a focused preview then Enter on another forms a pair.
  - `snapAssist` (P3): panel rect equals the opposite `_tileGeometry`; a card click forms a pair with
    `modalCount` back to 0; Esc dismisses; nothing shown with no candidates, an existing partner or a
    fullscreen monitor.

## *Rev 51* Half-screen split overview, as ChromeOS (user request 2026-11-21)

User, after trying Rev 50: "it's very clunky. Let's just copy ChromeOS. Split screen in overview."
User decisions (2026-11-21): ChromeOS's split-view overview replaces Rev 50's full-size overview with
slim cards; desktop snaps open the same half overview, replacing the Windows-style Snap Assist panel;
no corner (quarter) drops in the overview (spec 21 desktop quarter dragging is unchanged). Design by
fable-solver; the small product calls were taken on the ChromeOS side. Rev 50 text above is history
where this section contradicts it.

**Behavior.** Dropping an overview window on the left or right edge snaps it there at once; it shows
as the live window on its half and the other windows of that desk re-lay out into the opposite half.
Clicking (or Enter on) one of them snaps it to that half with the same split, the overview closes and
the spec 73 pair forms. Esc, a click on empty space, a click on the snapped window or the overview
toggle closes the overview with the first window still snapped. A desktop half snap opens the overview
straight into the same half state.

### Part 1. The half session (overview side)

1. **Session.** `DesksOverview._half = {window, side, monitor, workspace, split, clone} | null` replaces
   `_snapped` (one session at a time, only on the snap's monitor; other monitors show their normal
   overview with snap zones off). Start conditions: the monitor is not `inFullscreen`, at least one other
   snappable-or-not window is on that desk and monitor, and the opposite half is not already covered by a
   visible tile (`visibleTiles` / coverage test). If they fail: an overview drop snaps and the overview
   closes; a desktop snap just tiles.
2. **Geometry: a bare window grid, the card stays put.** `_computeCardGeometry` and the box/aspect/spacing
   patches are unchanged. `snapCardInsets` (`desksWindows.js`) becomes a pack-bounds hook
   `packBounds(workspace)`: in a half session on that workspace it returns the opposite
   `windowTiling._tileGeometry` rect (with the session's split and the spec 73 gap) inset by `24*s`,
   converted to the card's work-area coordinates (`(stageRect - cardOrigin) / scale`); otherwise the
   normal bounds. Slots may land outside the card box. The thumbnail scale cap stays the card scale.
3. **Hidden for the session** (that monitor only): card chrome and background, neighbor peeks, the
   thumbnail strip and New desk pill, at opacity 0 and hidden from pick (`queue_relayout()`
   when pickability changes, AGENTS.md). Taskbar, top bar, blur and scrim are unchanged and stay
   full-monitor.
4. **The snapped window** is a 1:1 `Clutter.Clone` of its window actor at `get_buffer_rect()`, following
   the window's `position-changed` / `size-changed`, as the top child of `Main.layoutManager.overviewGroup`
   (above the controls, so other previews fly under it). Its preview is out of the grid (existing filter
   at `desksWindows.js` `_createBestLayout`). The clone is reactive: a click hides the overview and
   activates the window (the click is not passed to the app). Never show `global.window_group`. No extra
   unredirect hold (stock holds one while the overview shows).
5. **Full → half** (overview drop or Super+Left/Right on a focused preview): set the session and
   `_invalidate` the desk's layout; stock eases previews to their new slots (200 ms). Chrome/strip/peeks
   fade out over 200 ms, opacity only. The stretched drag clone eases to the tile rect and is swapped for
   the 1:1 clone once the tile promise resolves true. A refused tile clears the session, invalidates again
   (stock animates back) and shows the existing "This app can't be split" snackbar.
6. **Pick.** Activating a grid preview in a half session (the `_onCloneSelected` patch: click, tap,
   Enter): `snap()` it to the opposite half with the session split, then `Main.activateWindow` on it;
   the overview closes and the pair forms. A window that `!canSnap` is just activated (no toast).
7. **Exits.** Esc, empty-space click, clone click, overview toggle → `Main.overview.hide()`; the window
   stays snapped. On overview `hidden`: destroy the clone, clear the session, restore opacities/pick.
   **Revert to the normal full overview** (same invalidate path) when the active workspace changes from
   outside, or the snapped window is unmanaged, untiled or minimized. **Hide the overview** on
   `monitors-changed`, a work-area change, or `in-fullscreen-changed` on that monitor.
8. **Blocked during a session:** desk switch gestures and keys (the `_workspaceScrollLocked` gate),
   search typing, the app grid state, and dragging previews (drag gestures refuse to start). Drop to
   replace and divider drag during the session are out of scope (later).
9. **Delete:** SnapCard column, `snapCardInsets` widths, undo (drag back, Delete, Super+Down on a card),
   replace, the `preceding` queue, corner zones (`lib/overviewSnap.js` corner extents and their use),
   `singleEmptyRegion`, click-to-fill as written, `_navigateSnapWorkspace`. **Keep:** side zones and
   thresholds, hint bands (both sides, the armed one easing to the half rect), the stretched drag clone,
   `snap` / `canSnap` / `snapGeometry` / `getSnapMonitor`, the coverage check, the snackbar, the stage key
   hook for Super+Left/Right. Keep `halfSessionRegion` and `snapAssistCandidates` in `lib/overviewSnap.js`
   as pure functions.

### Part 2. Desktop entry

10. `windowTiling.tileFromUser()` to `left` or `right` (Super+Left/Right, window menu, title-bar edge
    drop, layout picker halves), after the tile promise resolves true and when
    `window-tiling-snap-assist` is on and the start conditions hold: ask the desks overview to start a
    half session for that window, then `Main.overview.show()`. The session and clone exist before the
    show, chrome is hidden from frame 0, and the normal 380 ms open runs. Top, bottom and quarter tiles
    open nothing. With the desks feature off, a desktop snap just tiles. Never from session restore,
    paired moves or overview snaps.
11. Delete the old Snap Assist panel and card modules, their CSS and dynamicColor rules; update
    `tools/window-tiling-test.js`.
12. Keys unchanged (no migration). `window-tiling-snap-assist` row: title **Window suggestions**,
    subtitle "After you snap a window to one side, pick another window for the other side" (prefs and
    `lib/settingsIndex.js`).

### Checks
- Unit: `tools/overview-snap-test.js` (side zones at 1/1.667/2, arming, no corners, `packBounds`
  conversion, region and candidates), `tools/window-tiling-test.js`.
- Probes (targeted, `MONITOR=2560x1600`, scales 1, 1.6666667, 2; also `PROBE_TEXT_SCALE=1.5`):
  - `overviewSnap`: drop on the left edge → `getTile === 'left'`, overview visible, every grid preview's
    allocation inside the right half, strip/peeks at opacity 0 and unpickable, clone at the buffer rect;
    click a preview → overview hidden, pair + divider present, `Main.modalCount === 0`; Esc instead →
    tile kept; min-size fixture → snackbar, full grid back; hover/click/keyboard focus work on previews
    outside the card box.
  - `snapAssist` (renamed meaning): Super+Left on the desktop → overview shown in half state on that
    monitor; Enter on a preview forms the pair; nothing opens with no other window, an existing partner,
    a fullscreen monitor or the key off.
  - No "already disposed", no CRITICAL, no stuck modal.

## *Rev 52* Edge-only overview snap, drop on neighbor desks, no stretched drag preview, start lag (user feedback 2026-11-21)

User, after trying Rev 51 live: (1) "the trigger to split the window is way too sensitive, you should
hit your cursor against the side for the split assist to work"; (2) "you should be able to drag the
window and drop into the workspace to the left or right to put it in the workspace"; (3) "There should
be no preview when dragging window to the left or right during overview" (clarified: keep the
half-screen outline as on the desktop, remove the clone that stretches to fill the half); (4) "there
is massive lag when the snap assist starts". User decisions (2026-11-21): a subtle ring highlight on a
neighbor peek under a dragged window; if the trace confirms the desktop glide costs over 300 ms, the
picker opens at once (item 10). Design by fable-solver. Rev 51 text stays where this section doesn't
contradict it. Spec 41 (hold at the desktop edge to move desks) stays reverted: this is only a drop on a
peek inside the overview.

### Part 1. Edge-only trigger and desk drops

1. **Edge strip.** Each snap zone becomes a strip `16*s` wide (ash `kDistanceFromEdgeDp`, `s` =
   `scale_factor`) inside the left and right edges of the work area; the vertical span stays
   `max(area.y, stripBottom + 8*s)` to the work-area bottom. `lib/overviewSnap.js`: `snapZoneRects`
   uses `16*scale`; `snapZoneAt` becomes a plain hit test; delete the 96 dp travel rule and the
   `startX` / `crossMonitor` options (a preview can't start within 16 px of the edge). Drop
   `startMonitor` from `_windowSnapAt` and `_beginSnapPreview` (`features/desksOverview.js`).
   Multi-monitor inner edges keep a strip on each side of the boundary, no dwell.
2. **Peeks accept drops again.** Delete the Rev 50 `handleDragOver` / `acceptDrop` denial patch on the
   neighbor Workspace (`features/desksOverview.js` ~463-469, from 3de58e3d). Stock
   `Workspace.acceptDrop` moves the window to that desk; the overview stays on the current desk. The
   strip wins at the edge, the rest of the peek is the desk target. First/last desk: only the strip
   snaps; a drop in the empty gutter cancels as today. Secondary monitors keep stock move-to-monitor.
3. **Peek highlight.** While a dragged window preview is over a neighbor peek (and not in the strip),
   that peek's card ring shows its hover/focus color (`.andromeda-desks-card-ring` border, the same
   color as `:hover`, themed by dynamicColor like it); it clears when the pointer leaves the peek,
   enters the strip, or the drag ends/cancels. One style change per enter/leave only, never per
   motion event (AGENTS.md restyle cost), driven from a drag monitor or the peek's `handleDragOver`
   plus a leave test, not from crossing-event filtering. If a peek has no ring actor, add an inert one
   with the same class. No ease beyond the existing ring transition.

### Part 2. No stretched drag preview

4. **Outline only.** `lib/overviewSnapLayer.js`: delete `_preview`, `_clone`, `_placePreview`,
   `takePreview` and both hint bands. Add one inert `St.Widget({style_class: 'tile-preview'})` (the
   desktop edge drag's class, `stylesheet.css` ~4886, themed in `features/dynamicColor.js` ~1063) at
   the exact `snapGeometry().rect`, whole px; opacity only, 0→255 in 150 ms on arm and back on disarm;
   no size or position ease. Provide `takeOutline()` in place of `takePreview()`.
5. **Drag look stays stock.** `_moveSnapPreview`: drop `previewing` and the drag-actor opacity ease;
   `_endSnapPreview`: drop the opacity restore. `!canSnap` windows get no outline; a drop in the strip
   shows the existing snackbar.
6. **On drop.** `_acceptWindowSnap` stores `takeOutline()` as `action.outline` (plumbed through
   `_applySnapAction` and `_cancelPendingSnap` as `action.transition` is today). The thumbnail returns
   to its preview, already out of the grid at opacity 0. The outline moves to
   `Main.layoutManager.overviewGroup` and holds the half while the tile is pending. When `snap()`
   resolves true, `_showHalfClone` creates the 1:1 clone at opacity 0 and fades it in over 150 ms while
   the outline fades out and is destroyed. The other previews ease to the far half as now. A refused
   tile destroys the outline, clears the session and shows the snackbar. Every outline path is
   destroyed in `disable()` and on overview hide.

### Part 3. Start lag

7. **Rounded clips off while the grid repacks.** `_setHalfSession` and `_clearHalfSession` call
   `_stopClips()`; add a `_halfSettling` term to `_clipsAtRest()`, cleared by a GLib timeout 200 ms
   later (removed in `disable()` and on session clear), then `_syncClips()`.
8. **Trace marks.** Arm a `MotionTrace` (`lib/motionTrace.js`) in desksOverview from the existing
   `debug-motion-trace` key (pattern at `features/quickSettings.js` ~293). Marks: overview drop
   `snap.release`, `half.set`, `tile.request`, `tile.acked`, `half.clone`, `half.settled`; desktop
   `tile.user`, `tile.acked`, `tile.done`, `overview.show`, `overview.firstFrame`, `overview.shown`.
   Hooks: `DesksWindows._invalidate`, `_syncSearch`, `_stopClips`, `_syncClips`, `_syncDividers`.
   Watches: half clone, outline, two grid previews. Zero cost with the key off.
9. **Measure** (manager, after parts 1-3 land): `PROBE_MODE=motion PROBE_STEPS=overviewSnap,snapAssist
   MONITOR=2560x1600 PROBE_SCALE=1.6666667`, 3 and 12 fixture windows, one
   `tools/probe/slow-resize-window.js` client, A/B with clips forced off. Report release→`half.set`,
   `tile.request`→`tile.acked`, max frame gap and frames over 1.5x refresh until settled, and desktop
   release→`overview.shown`. The headless shell understates client ack time; a live trace from the
   user's session follows (`tools/motion/analyze.py`).
10. **Desktop entry order (only if item 9 shows `tile.user`→`overview.shown` glide cost over 300 ms).**
    `tileFromUser` starts the half session and `Main.overview.show()` at `tile.acked` instead of after
    `move()`'s 250 ms size animation (`animation.done`); the window appears in its half as the picker
    opens. Separate commit.

### Checks
- Unit: `tools/overview-snap-test.js` (16*s strips at 1/1.667/2, plain hit test, no travel rule),
  `tools/desks-overview-test.js` (reverse the "peek refuses drops" cases ~1850-1861), clip settling.
- Probes (targeted, `MONITOR=2560x1600`, scales 1, 1.6666667, 2; also `PROBE_TEXT_SCALE=1.5`):
  - `overviewSnap`: release 15*s from the edge snaps, 17*s does not; the drag actor keeps its original
    opacity and size while armed; outline at the tile rect, then clone visible and outline gone; a drop
    on a neighbor peek moves the window to that desk (replaces the "desk unchanged" check) and the
    overview stays open on the current desk; the peek ring shows the hover color while over it and
    clears after; Rev 51's half-session checks still pass.
  - `snapAssist`: Rev 51 checks still pass.
  - No "already disposed", no CRITICAL, no stuck modal, no leftover outline after hide or disable.

**Rev 52 outcome (2026-11-21).** Items 1-8 merged 4ccad638 with three review-fix rounds (peek pick and drop by
card geometry, since the active Workspace covers the peek in the pick; windows on all desks snap back from peeks;
clip hold released on the first settled paint). Probes overviewSnap + snapAssist clean at 1.667 and 2. Item 9
(headless, 1.667, `PROBE_MOTION_TRACE=1`): overview drop release→`half.set` 20 ms, `tile.request`→`tile.acked`
173 ms, `half.clone` 211 ms, one 115 ms frame gap after the tile request; desktop entry `tile.acked`→`tile.done`
262 ms (`tile.user`→`overview.show` 294 ms), a 90 ms frame gap at the show, `overview.shown` 887 ms. The glide is
under the 300 ms threshold, so item 10 is not applied. Follow-ups: the two frame gaps, and a live trace from the
user's session with real apps (`debug-motion-trace`, `tools/motion/analyze.py`).

## *Rev 53* Snap Assist reacts at once, and a "Choose a window for this side" pill (user request 2026-11-22)

User, after Rev 52: (1) "after snapping the window to the left, the other windows should group up like it does today,
but immediately instead of waiting for the animation to finish playing"; (2) a message "Choose a window for this side"
as on ChromeOS (screenshot: a pill under the window suggestions with a Dismiss button, and a round settings button
beside it); (3) "When you click on the second window to complete the split, it should resize immediately to that
corner instead of finishing the animation (closing the grouping/expo animation) and then resizing." Clarified: "Ours
just needs to react instantly instead of closing the expo/grouping animation first, and then resizing." Our own
tile animation may stay; what goes is anything that runs *before* the response. References: the user's
`Snap-Groups-Feature.mp4` (ChromeOS with animations off: the snapped window and the half overview appear in the same
~100 ms; picking the second window shows the final pair at once) and ash `split_view_setup_view.cc`,
`overview_grid.cc`. Rev 51/52 text stays where this section doesn't contradict it. Supersedes Rev 52 item 10.

### Part 1. Desktop entry opens the picker at the tile request

1. `windowTiling.tileFromUser()` for `left`/`right` (Super+Left/Right, window menu, title-bar edge drop, layout picker
   halves): when `window-tiling-snap-assist` is on, the desks overview is enabled, no overview/modal is up, and the
   **pre-checks** hold, start the half session and call `Main.overview.show()` in the **same frame as the tile request**
   (`move()` is called right after, not awaited first). Pre-checks: the request is not the toggle-off case (`tile()`
   untiles a window already tiled on that side: no session then), `canSnap(window, side, monitor, split)` is true, and
   `_newHalfSession`'s start conditions hold (computed from the target geometry, not from `getTile()`).
   `startHalfSession` gains a `pending` mode for this: it no longer requires `getTile(window) === side`.
2. **Pending tile.** While the tile promise is unresolved, `half.pending = true`: `syncOverviewSnap`'s untile/monitor
   revert is skipped for that window, and the half clone is placed at the **target** buffer rect from frame 0: the
   snap geometry frame rect grown by the window's current buffer−frame margins (client shadows), whole px, so the old
   buffer shows scaled into the half until the client acks; from the first `size-changed`/`position-changed` that
   matches the target frame (±1 px) it follows `get_buffer_rect()` 1:1 as today. No stock size-change effect runs on
   the hidden actor for this move (pass no `source`; the overview hides `global.window_group`).
3. **Resolve.** True → `half.pending = false`, nothing else changes. False or throws → clear the session and
   `Main.overview.hide()` (no snackbar: `canSnap` already passed, so this is a client refusal or a race). If the window
   is unmanaged/minimized/moved off the desk meanwhile, the existing revert paths apply. The existing
   `_pendingHalfOverview` cancel logic (focus change, desk change, unmanaging) still cancels; when it fires after the
   overview opened, hide the overview.
4. The open is the normal timed open (other windows group into the far half exactly as today); it just starts at the
   request. Trace marks: `tile.user` → `overview.show` must now be the same frame; keep `tile.acked`/`tile.done`.

### Part 2. Picking the second window responds at once

5. `_pickHalfWindow` (click, tap, Enter on a grid preview in a half session), when `canSnap` is true:
   in the same handler, (a) start `tiling.snap(window, side, monitor, split, identity)` (no BEFORE_REDRAW later, no
   await before the next steps), (b) end the overview **immediately**: no close animation (adjustment straight to 0 /
   duration 0 for this exit only; previews don't fly back), focus goes to the picked window, (c) the picked window
   plays the normal desktop tile animation (`WindowResize.move` with a source) from **its preview's on-screen rect**
   (the preview's transformed extents at the click, stage coords, whole px) to the half, so it visibly grows from the
   thumbnail into place. The first window is already at its real place (its clone was 1:1), so the screen goes
   straight to the final pair.
6. Implement the instant exit through the existing overview hide path (the `_finishHide` / pending-hide hand-off and
   the adjustment ease at `features/desksOverview.js` ~1806), so `hidden` is still emitted once, grabs/modal are
   released, the half session clears on `hidden`, and the Rev 52 clip/settle state is reset. Reduced motion or
   animations off: same flow (already instant).
7. Pair formation (spec 73 divider, ratio) and `Main.activateWindow` semantics are unchanged; only their timing moves.
   If `snap()` resolves false after the overview has gone: the window stays where the user can see it (no half
   session to revert to) and the existing "This app can't be split" snackbar shows on the desktop (`DesktopSnackbar`
   on that monitor's work area). `!canSnap` windows keep the Rev 51 behavior (just activated, normal close).

### Part 3. "Choose a window for this side" pill

8. **Actor.** While a half session is up and the overview is visible (or opening), an inert-until-hovered row is a
   child of `Main.layoutManager.overviewGroup` above the controls (below the half clone and outline): a pill
   (`St.BoxLayout`, classes reusing the desktop snackbar look: `andromeda-desktop-snackbar` background/radius/shadow
   rules, or a new `andromeda-snap-setup` class that copies them, themed by dynamicColor the same way) holding an
   `St.Label` **"Choose a window for this side"** and an `St.Button` **"Dismiss"** (the snackbar action style, accent
   text), then 8 px (logical, St CSS) apart a round `St.Button` with a settings symbolic icon (reuse the icon the
   phone panel's settings button uses) of the same height as the pill, `accessible_name` "Window suggestions settings".
   Label typography: the snackbar label's. Sizes come from preferred sizes (Large Text grows the pill; ash allows two
   lines at max width 512 px: wrap the label with a max width of `min(512*s, halfWidth - 2*24*s - gear - 8*s)` px).
9. **Placement** (ash `overview_grid.cc`): horizontally centered on the half rect (`half.rect`), whole px. Vertically:
   `y = min(lowestSlotBottom + 40*s, half.rect bottom − 8*s − pillHeight)`, where `lowestSlotBottom` is the bottom of
   the lowest **computed layout slot** of the picker grid in stage coords (from the layout's result, never from an
   allocation read; recompute in a later after the layout changes, not in allocate/notify::width). `packBounds()`
   reserves `pillHeight + 40*s` at the bottom of the half so slots never sit under the pill. With no slot yet, center
   it vertically in the half.
10. **Motion.** Fades in with the overview open (opacity follows the open/close like the other half chrome, or a 150 ms
    fade starting at the session start), out with the close; removed on `hidden`, session clear, `disable()`, and
    monitor/work-area changes (same paths as the half clone). With the Part 2 instant exit it disappears in that frame.
    Hidden on monitors in fullscreen (it only exists in a half session, which already refuses fullscreen monitors).
11. **Behavior.** Dismiss → `Main.overview.hide()` (window stays snapped; same as Esc). Gear → hide the overview, set
    `prefs-initial-search` to "Window suggestions" (the pattern in `features/quickShare.js` ~87-95) and
    `this._extension.openPreferences()`. Both buttons keyboard focusable (Tab from the last preview reaches Dismiss then
    the gear; `_navigateHalfWorkspace` / the half focus chain must not trap focus away from them). Screen reader: the
    Rev 51 announcement stays; the pill's label is the accessible name of the row.
12. American English. No new settings key; the pill shows whenever the half session does.

### Checks
- Unit: `tools/window-tiling-test.js` (tileFromUser starts the session before the move resolves; toggle-off case
  starts nothing; refused tile hides the overview), `tools/desks-overview-test.js` (pending half survives
  `syncOverviewSnap`; pick calls snap and the instant hide in one handler; pill placement math incl. clamp and the
  `packBounds` reservation), `tools/overview-snap-test.js` as needed.
- Probes (targeted, `MONITOR=2560x1600`, scales 1.6666667 and 2, plus `PROBE_TEXT_SCALE=1.5`):
  - `snapAssist`: Super+Left → `Main.overview.visibleTarget` is true before the tile promise resolves (same frame as the
    request), half state on, the half clone is at the target half rect from the first frame; after the ack the window
    is tiled left. Pill present, text "Choose a window for this side", centered on the right half, below every grid
    preview and inside the work area; Dismiss hides the overview with the tile kept; gear hides it and sets
    `prefs-initial-search` (stub `openPreferences` in the probe; never open real prefs, never gsettings).
  - `overviewSnap` / pick: Enter on a preview → in the same frame `Main.overview.visibleTarget` is false and the overview
    is hidden within 2 frames (no 300 ms close), `Main.modalCount === 0`; the picked window ends tiled on the opposite
    side, pair + divider present; Rev 51/52 checks still pass.
  - No "already disposed", no CRITICAL, no stuck modal, no leftover pill/clone after hide or disable.

### Rev 53 follow-up: the picked window moves at the click (user screencast 2026-11-22 18:39)

In a nested shell the pick ended the overview at once, but the picked window then sat at its **old floating
position and size for ~500 ms** (until the client acked the configure; the machine was under probe load), and
only then the grow-from-thumbnail effect started; it held at the thumbnail rect ~4 frames and jumped to the half
(the slow first frame ate the timeline, see the Quick Settings `_holdFirstFrame` fix in `features/playfulMotion.js`).

13. **Motion starts at the click, not at the ack.** In the pick path, in the same handler as the instant exit: the
    window's snapshot (the content `_prepareAnimationInfo` captures; `WindowResize.prepare(..., fromPreview)`) is shown
    at the preview's on-screen rect and the real window actor is hidden at once (opacity 0, restored on every path),
    so the stale window is never seen at its old place. The snapshot eases to the target tile rect over the normal
    tile duration and curve right away.
14. **First frame.** Start that ease on the stage's first `after-paint` after the exit (warm frame first, as
    `_holdFirstFrame` does), so intermediate frames show even when the exit frame is slow.
15. **Hand-off at the ack.** When the frame matches the target (the existing `queue()` geometry check): show the real
    actor at its final geometry under the snapshot and fade the snapshot out over `max(remaining ease, 100 ms)`; if the
    ack comes after the ease ended, the snapshot holds at the target rect (stretched old content) until then and
    crossfades 100 ms. Don't run the stock `_sizeChangedWindow` scale effect on top for this move.
16. **Failure/timeouts.** The existing 1000 ms wait, `unmanaged`, `kill-window-effects`, a refused snap
    (`snap()` false → frame back to the original) and disable() all restore the actor's opacity/transform and destroy
    the snapshot. Reduced motion/animations off: no snapshot, actor shown at the ack.
17. Checks: unit test for the opacity/transform restore on every path; probe `overviewSnap` pick: in the frame after the
    click the real actor's opacity is 0 or it is already at the target, the snapshot's position changes on at least 3
    painted frames before the ack (use a client that delays its ack, e.g. `tools/probe/slow-resize-window.js`), and the
    actor ends at opacity 255 with scale 1 and no translation.
18. **Smooth growth** (user 2026-11-22: "when snapping the last window, it doesn't animate smoothly"). (a) The live
    actor stays hidden until the snapshot's growth has finished, even when the client acks earlier; only then (both at
    the target rect) the snapshot crossfades out over 100 ms. Never show the full-size live window under a still-small
    snapshot. (b) Animate the snapshot with `scale_x/scale_y` + `translation_x/y` (pivot 0,0) from the source rect to a
    fixed allocation at the target rect, not `set_position`/`set_size` per frame: a per-frame size change re-lays out
    `Main.uiGroup` and its chrome. Translations in whole px. (c) The probe logs the stage frame intervals from the click
    to the end of the crossfade and fails on any interval over 2x the refresh interval after the first (warm) frame,
    and checks the snapshot's painted rect grows monotonically.
19. **Top bar black from the split's start** (user 2026-11-22: "When the split starts ... the top panel should turn
    black"). Today the status bar is transparent over the wallpaper during the half picker (`statusBarFeature._sync`
    forces `_opaque = false` while the overview is visible) and turns black only when the pair forms, a visible change at
    the end. During a half session on the primary monitor (desktop entry or overview drop), the opaque top bar fades in
    over 200 ms from the session start and stays opaque through the pick and the pair (no flicker at the instant exit).
    The rest of the overview keeps today's transparent bar.
20. **Taskbar concave corners** (user: "the taskbar should curve concave to match the window corners"). Windows that
    Andromeda tiles keep their rounded client corners (Mutter doesn't send them a tiled state), so a small wallpaper
    gap shows between each rounded bottom corner and the straight taskbar edge. Fill it: the taskbar draws an inverted
    (concave) fillet in its own surface color, rising from its inner edge into that gap, at each corner of a window
    that is half- or quarter-tiled by `windowTiling` (`getTile`) and whose edge lies on the taskbar's inner edge
    (±1 px), on that monitor's active desk; also at the snapped window's corners during a half session (picker), so the
    look is already final when the split starts. Not for maximized or fullscreen windows (their corners are square),
    not at corners the spec 73 divider already flares into (the pair's inner corners).
    - Radius: the libadwaita CSD window radius (libadwaita 1.10 installed: read it from its stylesheet; expected 15
      logical px), times `scale_factor`; whole px.
    - Shape: an r×r square of the surface color minus a quarter circle, drawn once per size/color with Cairo
      (`St.DrawingArea`), colored from the surface's theme node (`.andromeda-taskbar-surface`, light/dark and
      dynamicColor), redrawn on theme/color changes only; inert (not reactive, hidden from pick) and outside input
      regions/struts. Bottom, left and right taskbar positions (fillet on the bar's inner edge).
    - Updates from window `position-changed`/`size-changed`, tile changes, minimize, workspace switch, monitors-changed:
      coalesced in one Meta later, never in allocation (AGENTS.md). Shown/hidden with the bar (fullscreen guard,
      autohide/tuck): fillets follow the bar's translation.
    - During the pick animation (items 13-18) the fillet for the picked window appears when the live window is shown,
      not under the moving snapshot.
21. Checks: unit tests for the fillet placement (which corners, divider skip, side bars, scale 1/1.667/2) and the status
    bar opaque state during a half session; probe `snapAssist`: during the picker, check for the opaque top bar and
    fillets at the snapped window's outer bottom corners; after the pair forms, check for fillets at both outer corners
    and none at the divider.

## *Rev 54* No big flash on an edge drop; a snap from the overview without a picker moves during the exit (user 2026-11-22)

User: (1) "when dragging one window to the left to start split screen, the window gets big very briefly before being
resized to the corner"; (2) "when there's only one window, entering overview mode and then snapping the window to the
left or right causes the window to glitch out for a second. It closes the overview first, and then resizes the window
to the left side ... It should resize to the left immediately as overview mode is closing." Rev 53 stays in force
where this section doesn't contradict it.

### Part 1. Title-bar edge drop never shows the restored floating frame

Cause: on release Mutter performs its own edge tile (the window ends `VERTICAL`-maximized at Mutter's half rect).
`windowTiling._applyTile()` then calls `WindowResize.unmaximize()`, which thaws the actor at the restore configure's
`size-changed`, so the client's full floating-size buffer paints for a frame or more before `move()` resizes it to our
half. Same in the Snap Assist pending path (`pendingGeometry`) and the plain animated path (Snap Assist off, divider on).

1. When `_applyTile` unmaximizes a window only to move it to a tile rect (any `wasMaximized` path that goes on to
   `move()`, not `side === 'full'`), the actor stays **frozen from before `unmaximize()` until the move's target frame
   is acked** (the frame matches the tile rect within the move's tolerance), or the move fails/times out. The last
   painted buffer (Mutter's half, or the maximized frame) stays on screen through the intermediate restore; the
   restored floating frame is never painted.
2. Where `move()` animates (a `source` is given), the stock size-change effect must still start from the held content
   and run as today: thaw at the ack, before `Main.wm._sizeChangedWindow` runs, so its accounting sees the real actor.
   The existing windowTiling probe checks (one quarter animation, one clone, scale advances) keep passing.
3. Every exit path thaws exactly once: success, refused/failed snap, the 1000 ms waits, `unmanaged`, actor `destroy`
   (no thaw on a disposed actor), `kill-window-effects`, `_cancelDrag`, a newer tile request (serial bump), disable().
   Mutter's freeze is counted, so never thaw more than was frozen.
4. Checks: a unit test for the hold/thaw accounting on every path; probe `windowTiling` (edge drop on the left half, Snap
   Assist off with the divider on) and `snapAssist` (edge drop with Snap Assist on, one candidate): on every painted
   frame from the release to the settled tile, the window actor's painted size is never larger than
   max(dropped frame, target tile) + 2 px in either dimension, and the frame ends at the tile rect, unfrozen, scale 1, no
   translation. Use `tools/probe/slow-resize-window.js` (delayed ack) for at least one drop, so the restore and the move
   are acked on different frames.

### Part 2. Overview snap with no picker: the window moves to its half while the overview closes

Cause: `desksOverview._applySnapAction()` with no half session (`_newHalfSession` returns null: only one window, or no
candidate for the other side) awaits `tiling.snap()` with the overview still up and only then calls
`Main.activateWindow()`, so the overview closes first and the resize shows after it.

5. In that no-picker case, at the request (the same handler/later that requests the tile): request the tile and start
   the overview exit (`Main.activateWindow(window)` → normal animated hide) in the **same frame**; never await the tile
   before the exit.
6. The snapped window travels from its overview thumbnail straight to its half rect during the exit, with the normal tile
   duration and curve, reusing the Rev 53 pick motion (`tiling.snap(..., {source, reveal})`: snapshot from the preview's
   on-screen rect, live actor hidden until the growth ends and the client acked, 100 ms crossfade). It must stay
   visible above the overview while the overview animates out, and the window's own overview preview is not shown
   moving to the old frame at the same time (no doubled window, no stop at the old floating spot). The rest of the
   overview exit (other monitors, wallpaper, panel, workspace) animates as a normal hide.
7. Refused snap (`snap()` false): the window ends at its original frame and the existing "can't snap" notice behavior
   applies; the overview still closes. Minimized source windows unminimize as today. Reduced motion/animations off: no
   snapshot; tile requested and overview hidden in the same frame.
8. Checks: probe `overviewSnap` with a single window on the desk, for the keyboard snap and the drag-to-edge drop: the tile
   is requested before or in the same frame as `Main.overview.hide()`/`hiding` (both marked in the frame log); on every
   painted frame after the request the snapped window (snapshot or live actor) is visible and its painted rect moves
   monotonically from the thumbnail rect toward the half rect (never at the old floating frame); the overview is fully
   hidden after the tile settles, never more than 150 ms before it (the window must not still be resizing after the overview is gone; the stock hide may end later than the tile); it ends tiled at the half, opacity 255, scale 1, no translation, no
   snapshot left. Run it at scale 1 and 1.667 (2560x1600).

## Rev 55 (2026-11-25): overview containers never take :focus
Measured (fable-solver, master 9a250172, desksWindowDrag + DNDSTATS, 2560x1600 at 1.667; local probe logs): stock key focus
toggles St's `:focus` on WorkspacesDisplay (pushModal `set_key_focus(dndActor)` at drag start, popModal restore at drag end)
and on ControlsManager (`_update` → `grab_key_focus()` at the end of every overview open, then handed to the display). Each
flip restyles every mapped descendant, and a theme node is keyed on its parent node, so each first flip per configuration
re-matches every not-yet-interned node (~2.5-4 ms each). Master: overview open-end 197 ms (reopen 62+19), first drag start
114 ms / end 44 ms, second 60 / 41 ms. Nothing reads these two `:focus` states: no rule in stock dark/light/high-contrast CSS
or `stylesheet.css`, no stock JS.
1. While the desks overview feature is enabled, `WorkspacesDisplay.prototype.vfunc_key_focus_in` doesn't chain up (no
   `:focus`), and `ControlsManager.prototype.vfunc_key_focus_in` only does stock's `navigate_focus(null, TAB_FORWARD, false)`
   without chaining up. Both via the feature's existing `_patch` (original when disabled). Key focus, keynav and the
   `key-focus-in` signal are unchanged; stock `key_focus_out` still drops a `:focus` set earlier.
   On enable, clear `:focus` from either container already holding key focus and leave key focus in place.
2. `disable()`: after the injections are restored, the controls and display get `:focus` back if one of them holds key focus.
Prototype result: open-end 0.5 ms (reopen 0.3+0.5), first drag start 24 ms (7 new nodes: the dragged preview's hover loss),
end 1.4 ms, later drags ~1 ms; scale 1 and 2 similar.
Rejected: sentinel/constant `:focus` (stock key_focus_out removes it; another focus holder changes keynav groups); idle
pre-warm of both chains (overview is mapped while warming; variant space can't be enumerated).
Known limit: a third-party theme styling `.controls-manager:focus` loses that style.
Probe acceptance (desksWindowDrag at 1, 1.667, 2): display pseudo class identical across `_grabEvents`/`_ungrabEvents` and
without `focus` while it holds key focus; END 0 new nodes and ≤ 5 ms; START from the 2nd drag 0 new nodes and ≤ 5 ms; first
START ≤ 8 new nodes; `controls.grab_key_focus` ≤ 5 ms; after feature disable the display takes `:focus` again.

## Rev 56 (2026-11-25): the first preview hover is pre-styled at idle
Measured (2026-11-25, temporary perfHover step at 1.667): the first hover over a desks-overview window preview interns 11 new
theme nodes (3.5-17 ms frame depending on load; `_syncPreview` 0.35-5.3 ms), the first leave 3 more; later hovers 0 nodes,
1-2 ms. Cause: `preview.track_hover = true` makes St put `:hover` on the preview, restyling its whole subtree the first time.
Previews with the same structure share theme nodes, so styling one preview's hover state once caches them for all.
(A first design tracked hover from crossing events instead; three review rounds kept finding focus and enter/leave races,
so it was dropped. Stock `track_hover` stays.)
1. After the desks overview has finished opening (the state the existing open-end code reaches; never inside the open
   animation, a map/unmap or an allocation), queue one idle at `GLib.PRIORITY_LOW` to pick one mapped, allocated, unhovered
   preview with a built header per St parent theme node, call `add_style_pseudo_class('hover')` and `ensure_style()` on the
   preview and each mapped descendant St widget (the header, close button, ring), then `remove_style_pseudo_class('hover')`
   and `ensure_style()` again, all in the same callback (no paint in between, so nothing flashes). Skip if a preview is
   hovered or focused already, or the overview is closing.
   Queue after `_syncOpacity()` applies final chrome opacity and reactivity, and check both again in the idle.
2. Record each warmed St parent theme node in a set, and clear it on St theme change
   (`St.ThemeContext` `changed`) and on disable. Remove the idle in disable() and when the overview hides.
   Block warming during window DND, skip previews still dragging or outside their workspace container, and retry at drag end.
3. Probe `desksPreviewHover` (tools/probe/probe-ext): open the desks overview with the pointer parked off the previews, wait
   for idle, then move onto a preview, onto its close button (use the existing pick helper, `on(header.close)`), and off,
   twice. Checks: the hover look (header/ring) shows on enter, stays on the close button, goes on leave (St `hover` is the
   truth again); first enter ≤ 2 new theme nodes on the preview subtree; first-hover frame ≤ 12 ms at 1.667 (8 until 2026-12-27: one frame varies from 5.5 to 10.8 ms on the laptop's slow cores); no CRITICALs.
   `overviewSnap`'s "hover works outside the card box" reads St `candidate.hover` as before.
Known limits (accepted 2026-11-25 after the final review; the cost is only today's first-hover restyle): a parent whose only
preview has a disabled close button (modal dialog attached) isn't warmed; a theme change while a preview is hovered or
focused can leave other monitors' previews cold until the next overview open.

## *Rev 55* Card parallax at 0.15, wall lag at 0.3 (user request 2026-11-25)
User: "Change LAG to 0.15 and WALL_LAG to 0.3".
- `LAG` rises from 0.1 to 0.15: the wallpaper trails a sliding desk by 15% of its offset.
- `WALL_LAG` drops from 0.4 to 0.3: the edge pull, bump and carry lag by 30% of `_container`'s
  translation. The clamp to the card's edge stays; nothing else changes.

## *Rev 57* Wider gap between desks while switching (user request 2026-11-26)
User: "When switching workspaces with the gesture, the gap between desks should be larger (the black bar)".
- The black gap between neighboring desks during a swipe, a long swipe, a release, a shortcut or
  click switch (Rev 28) grows from stock's `WORKSPACE_SPACING` (100 logical px) to **200 logical px**,
  times `scale_factor` as stock does. Only the gap changes: each desk still fills its monitor, and
  the edge pull and bump keep their screen-relative distances (`EDGE_PADDING_RATIO`, `BUMP_RATIO`).
- `features/workspaceWall.js` owns it: while the feature is enabled, `MonitorGroup.prototype.baseDistance`
  (a getter in stock `workspaceAnimation.js`) returns monitor length + `DESK_SPACING * scale_factor`.
  Stock builds each group's desk positions, `progress`, snap points and the gesture distance
  (`confirmSwipe`) from that getter, so the swipe, the keyboard path (`desksAnimation.js`) and the
  parallax (`wallpaperParallax.js`, which reads positions, not the spacing) follow with no other change.
- A group keeps the spacing it was built with for its whole life, so disabling mid-switch can't
  move desks under the fingers; groups built while the feature is off get stock's spacing.
  `disable()` restores the original getter.
- Vertical layouts (`layout_rows === -1`) keep stock's spacing; Andromeda only lays desks out
  horizontally.

## *Rev 58* Grabbing cursor while dragging a window in the overview (user request 2026-11-27)
User: "when dragging windows in overview mode, the cursor has a cross next to it, showing that it's not a
valid drop." GNOME 51's `dnd.js` shows `Clutter.CursorType.NO_DROP` at drag start and whenever no drop
target claims the pointer, so a window drag shows the theme's `not-allowed` cursor for most of its path.
Letting go there isn't an error (the window goes back), so the cursor must not say it is.
- While the feature is enabled, an overview window drag (a `WindowPreview` tracked by `_trackWindowDrag`)
  shows **`Clutter.CursorType.GRABBING`** (closed hand) from drag start to drop, in place of stock's
  fallback `NO_DROP` and in place of `MOVE` (the theme's four-way `move` arrow) over a valid desk card or
  snap zone. The card highlight and snap preview already show where the drop goes.
- A real refusal keeps `NO_DROP`: a window on all desks over another desk's card (the drag monitor's
  `peek && sticky` path, and the patched `Workspace.handleDragOver` for a sticky window). Only these
  refusals set it; stock's fallback never does.
- `COPY` and `DEFAULT` (drop, cancel, end) pass through unchanged.
- The override is per draggable and falls back to the stock method once the feature is off; disable()
  removes it. Other Shell drags (app icons, taskbar, desktop, Files) keep stock cursors.

## *Rev 59* Fillets only at screen-edge corners, and no wallpaper fringe on their arc (user 2026-11-28)
User (two screenshots at 1.667): "the bottom left and right corners of the screen should be cleaned up a bit, it's a
little jaggy. Also, on the bottom left side on a half split, there's a white area that shouldn't be there."
1. **Open corners get no taskbar fillet.** Rev 53 item 20 put a concave taskbar fillet at every bottom corner of a half-
   or quarter-tiled window on the bar's edge. Where the window's side faces wallpaper (a lone right half's bottom-left,
   the snapped window's inner corner during the half picker, a quarter's inner corner), the fillet is a light square
   foot standing in the open next to the window. A taskbar fillet is drawn only where the corner's *other* edge lies on
   the work area's edge (±1 px): for a bottom bar, bottom-left needs `frame.x` on `area.x` and bottom-right needs the
   frame's right edge on the area's right edge; for a side bar, the top corner needs `frame.y` on `area.y` and the
   bottom corner needs the frame's bottom on the area's bottom. Elsewhere the client's own rounded corner shows over the
   wallpaper, as on a floating window. The divider skip (`dividerSide`) stays. This matches the spec 73 top/bottom bar
   fillets (`filletCorners`), which already require both edges on the work area.
2. **No wallpaper fringe.** The fillet's quarter-circle cutout coincides with the client's rounded corner, and both are
   antialiased: in each edge pixel the wallpaper behind the window shows through both partial coverages (up to 25 %,
   a purple fringe in the user's screenshot, e.g. (146,142,173) where a lavender/dark mix is (133,131,138)). The
   fillet's cutout radius is the client radius plus an overshoot of `2 × scale_factor` px, still tangent to the same two
   edges (the r'×r' square sits at the same corner), so its antialiased arc lies over the window's solid interior along
   most of the curve (modeled worst-case wallpaper weight 5 % at 1.667). Applies to the taskbar fillets and to the
   spec 73 `WindowFillets` (top bar corners and their copies during a desk switch), so both shapes stay identical at a
   handoff. The split divider's flares are unchanged.
3. Checks: `tools/taskbar-geometry-test.js` and `tools/window-tiling-test.js` cover the open-corner rule (lone left
   half: bottom-left only; lone right half: bottom-right only; quarters: outer corner only; side bars: top corner only
   on the area's top, bottom only on its bottom) and the overshoot size and arc at scales 1, 1.667 and 2.

## *Rev 60* Drag the snapped window out to end Snap Assist (user request 2026-11-29)
User: "when initiating a snap assist, you should be able to drag the snapped window out of its snapped state to end
the split assist." Until now the snapped window in the half overview only took a click (Rev 51 item 7): to move it
away the user had to click, wait for the overview to close and then drag its title bar. ChromeOS and Windows 11 both
let the snapped window be pulled away while the picker is open; the picker ends and the window follows the pointer.

**Behavior.** While the half overview is open (desktop Snap Assist or a snap made inside the overview), pressing the
snapped window and dragging 8 dp ends the session at once: the overview closes with no animation, the other windows
are back at their real places, and the snapped window is in an ordinary window move under the same press. From there
everything is the desktop drag of a half-tiled window (spec 21 / `windowTiling._grabBegin`): after 8 dp more it leaves
its tile and takes its floating size with the title bar under the pointer; edge and corner snap zones work; a drop on
an edge half opens Snap Assist again; Esc during the move puts it back on its half with no picker. The drag starts
anywhere on the snapped window, not only on its title bar (the clone has no title bar of its own, and overview windows
drag from anywhere). A press released without 8 dp of movement is still a click and closes the overview with the
window snapped. Mouse buttons other than primary do nothing. A touch drag ends the session and starts the same
window move, and then gets exactly what a touch drag of a half-tiled window's title bar gets on the desktop today
(`windowTiling._grabBegin` leaves touchscreen moves to Mutter: no floating-size restore and no Andromeda snap zones);
changing that is out of scope here.

1. **Gesture.** `_showHalfClone` adds a `Clutter.PanGesture` to the clone beside the existing `ClickGesture`:
   `required_button: BUTTON_PRIMARY`, one point, `begin_threshold` = `8 × scale_factor` (stage px, as
   `windowTiling`'s 8 dp), connected with `connectObject(..., clone)`. `may-recognize` returns false unless
   `this._half === half`, `!half.pending`, `!this._snapAction`, `half.clone` exists and `Main.overview.visibleTarget`.
   Recognition cancels the click, as in `lib/swipeDismiss.js`.
2. **Hand-off.** On `recognize`, don't tear anything down inside the gesture's emission: queue one
   `Meta.LaterType.BEFORE_REDRAW` later stored as `half.dragLater` (removed in `_clearHalfSession`). The later runs
   `_dragHalfWindowOut(half, pan)`:
   - return if `this._half !== half`, the gesture is no longer recognizing (released or cancelled within that frame),
     the window has no compositor actor or the overview is already on its way out (`!visibleTarget`);
   - read the gesture's **first** point event (a second finger can join before the later runs), its sprite
     (`backend.get_sprite(global.stage, event)`, as stock `panel.js` `_onWindowDragGestureRecognize`), its time and
     its stage coordinates;
   - for a pointer sprite, return if primary is no longer down (`global.get_pointer()` mask): another held button
     keeps the sequence alive after primary is released, and a move started then has no release to end it;
   - `this._instantHalfExit = true; Main.activateWindow(window, time);` (the `_pickHalfWindow` reveal path: instant
     exit, window focused and raised). This clears the session and destroys the clone through `hidden`;
   - if the overview is still visible after that call, reset `_instantHalfExit` only if the overview isn't hiding, and
     stop (no move; the window stays snapped, as after a click);
   - otherwise `window.begin_grab_op(Meta.GrabOp.MOVING, sprite, time, new Graphene.Point({x, y}))`. A false return
     needs nothing more: the window stays snapped on the desktop.
   No Andromeda state is kept past this point; `windowTiling` sees `grab-op-begin` and owns the rest.
3. **No tile change by us.** `_dragHalfWindowOut` never calls `untile`, `move_resize_frame` or changes
   `state.tile`. The tile is released by `windowTiling._updatePointer` exactly as for a title-bar drag, so the
   restore size, the anchor under the pointer, Esc and re-snapping can't diverge from the desktop.
4. **Lifecycle.** `_clearHalfSession` removes `half.dragLater`; the gesture goes with the clone. Nothing new in
   `disable()` beyond that. The fullscreen and display-change exits (`_hideHalfForDisplayChange`) are unchanged.
5. **Checks** (probe step `snapAssist`, scales 1, 1.667 and 2; pointer through the virtual device, never warps
   that skip motion):
   - Desktop Snap Assist open on the right half, accepted (`!half.pending`): press the clone's center and move 4 dp:
     still in the session (`_half` set, overview visible). Move to 24 dp from the press: within 500 ms the overview is
     hidden, `_half` is null, `Main.modalCount` is 0, no clone is left in `overviewGroup`, and `grab-op-begin` fired
     once for that window with `Meta.GrabOp.MOVING`.
   - Move 120 dp more toward the middle of the work area: the window's frame has its floating size (not the half
     rect), `tiling.getTile(window)` is null, and the frame followed the pointer (title bar under it: frame top within
     48 dp above the pointer, pointer x inside the frame).
   - Release in the middle: `grab-op-end` fired, the window floats there, no Snap Assist, no divider, no snap
     preview, no modal; the other windows' frames equal their frames from before the snap.
   - A second run that drags the clone and releases on the left edge zone ends with the window on the left half and
     Snap Assist open again for the right half.
   - Press and release on the clone with no movement still closes the overview with the window snapped (existing).
   - No JS ERROR, CRITICAL or "already disposed" lines; `disable()` during an open session with a queued later leaves
     no later behind.

## *Rev 61* Dragging the snapped window out plays the back-to-desktop animation (user request 2026-11-29)
User: "there should be a back-to-desktop animation after refusing a snap assist. As it is now, if there are two
windows open and I snap one to the right and the snap assist kicks in, dragging the snapped window out should make the
back-to-desktop animation, just like if i clicked on the snapped window." Rev 60 ended the session with the instant
exit, so the other windows jumped back to their places. Supersedes the "closes with no animation" part of Rev 60's
behavior paragraph and its item 2 hand-off steps 4–6; everything else in Rev 60 stays.

**Behavior.** Dragging the snapped window 8 dp ends the session with the same timed close a click on it plays: the
other windows fly back to their places and the overview chrome fades. The window move starts in that same frame, under
the same press, so the snapped window follows the pointer during the whole close: it is drawn by the half clone, which
already tracks the window's buffer rect, and after 8 dp more it takes its floating size with the title bar under the
pointer (spec 21, as in Rev 60). At `hidden` the real window shows exactly where the clone was, with no jump. With
animations off, reduced motion or slow-down 0 the close is instant, as for a click. Mutter accepts the grab while the
overview's modal is still held during the close (checked 2026-11-29: `begin_grab_op` returned true with
`animationInProgress` and `modalCount === 1`), and the window drag's grab sits above the modal.

1. **Hand-off.** In `_dragHalfWindowOut`, after the existing guards: don't set `_instantHalfExit`. Call
   `Main.activateWindow(window, time)`. If `Main.overview.visibleTarget` is still true, the hide was refused: stop.
   Otherwise set `half.dragOut = true` and call `window.begin_grab_op(...)` as in Rev 60, whether or not the overview
   is still visible. A false return sets `half.dragOut = false` and needs nothing more: the close finishes like a click
   and the window stays snapped. `_pickHalfWindow` keeps its instant exit (Rev 53).
2. **The session lasts until `hidden`.** While `half.dragOut` is set, `syncOverviewSnap` doesn't clear the session
   when the window leaves its tile or changes monitor: clearing it there would destroy the clone and restore the hidden
   cards' opacity mid-close, so the dragged window would vanish until `hidden` (window actors are hidden while the
   overview is visible). The `unmanaged`, `minimized` and `workspace-changed` reverts in `_watchHalfWindow` still
   apply. The session clears on `hidden` through the existing path.
3. **The clone stays the dragged window.** During the close the half clone keeps opacity 255, no ease or transform from
   the close animation, its place on top of `overviewGroup` below the cover pane (`_syncHalfChrome`), and its
   `position-changed`/`size-changed` tracking (`_placeHalfClone`). No new actors.
   The anchor's own workspace preview stays at opacity 0 during a drag-out close (the clone covers it after a click,
   and it would show as a second copy after a drag).
4. **No `windowTiling` changes.** The move is the desktop move from its `grab-op-begin` on. The layout picker (in
   `uiGroup`) appears with the move, during the close, as on the desktop; snap previews that live in hidden window
   groups show from `hidden` on. A release before `hidden` is an ordinary drop. A
   drop on an edge half before `hidden` tiles the window but doesn't reopen Snap Assist (the overview is still up when
   `tileFromUser` runs). That case needs a fast flick across the screen, so it is out of scope.
5. **Lifecycle.** `half.dragOut` lives on the half object and goes with it. Nothing new in `disable()`.
6. **Checks.** Unit tests (`tools/desks-overview-test.js`): the drag hand-off leaves `_instantHalfExit` false, begins
   the grab while the overview is hiding, and a refused grab clears `dragOut`; `syncOverviewSnap` with `dragOut` set
   and the window untiled keeps the session; it still clears it without `dragOut`. Probe step `snapAssist` at scales
   1, 1.667 and 2, in the "drag to float" run: at 24 dp, `grab-op-begin` (MOVING) fires while
   `Main.overview.animationInProgress` is true and `_instantHalfExit` is false. On every frame from then until
   `hidden`, `_half` is set, its clone is mapped at opacity 255, and the clone's position equals the window's
   `get_buffer_rect()` origin within 1 px. After the 120 dp move, the clone's size follows the floating size if the
   close is still running. After `hidden`, there is no clone and `Main.modalCount` is 0, and the Rev 60 checks
   (floating size, frame under the pointer, other windows' frames, left-edge re-snap, click, no errors, disable with a
   queued later) still pass. The close takes ≤ 500 ms, so the existing 500 ms wait for `hidden` holds; raise it only if
   the probe shows otherwise.

## *Rev 62* Desk thumbnails stay round while switching desks (user report 2026-11-30)
User report (screencast, 10:42): in the overview, the desk bar thumbnails go square every time you switch between
desk 1 and desk 2, then pop back to round once the ring stops. Cause: Rev 10 disables every `-thumbnail-clip` along with
the `-window-clip` effects on any motion, including a desk scroll. Rev 10 measured the cost on window-sized preview
buffers (14 maximized windows, open and close). The thumbnails are small and don't move during a desk scroll (only the
ring and the cards do), so their clip costs next to nothing there.
- `features/desksOverview.js`: an already enabled `-thumbnail-clip` stays enabled while the overview is moving only
  because of a desk switch: the workspace scroll adjustment easing or off an integer, or the desk swipe
  (`_workspacesDisplay._gestureActive`, the display swipe tracker's `begin`, the `_switchWorkspaceBegin` patch). Every
  other condition in `_clipsAtRest()` still turns all clips off at once, in the same frame, as in Rev 10: overview
  open, close, an overview gesture, half settling, GNOME search, removal glides and held transitions. Window clips go
  off on a desk switch as before.
- A thumbnail clip that was still disabled when the switch began (the batch hadn't reached it) stays disabled until rest
  and comes back through the batch. New clips still start disabled. The batch rules (100 ms, two per frame, active desk
  first) are unchanged; they only re-enable what is off.
- A full stop (open, close, hidden, disable) must also turn off thumbnail clips kept on during a switch, even though the
  clip state is no longer "settled" at that point.
- Probe: the Rev 10 clip monitor allows an enabled thumbnail clip on a frame that is moving only because of a desk
  switch, and still fails any enabled window clip on a moving frame and any enabled clip on other motion. A new check in
  the desks step: settled at the window picker with 2 desks, all clips enabled, switch desks by activating the other desk
  (and back): on every sampled frame of the switch every thumbnail clip is enabled and every window clip is disabled;
  all clips are enabled within 1 s of rest.

## *Rev 63* Overview open smoothness check measures skipped frames (sweep follow-up 2026-12-02)
The probe check `perf: open N no progress jump > 0.15` failed in every lane (max 0.16-0.17) since
Rev 46 cut the open from 450 to 380 ms. No frame is skipped: the s1667 warm open samples
0.02, 0.11, 0.28, 0.44, 0.54, 0.63, 0.70, 0.75, 0.80, which is the STANDARD curve (0.2, 0, 0, 1)
over 380 ms at exact 16.67 ms steps. One 60 Hz frame of that curve moves up to 0.172 (0.147 at
450 ms), so the 0.15 bound could no longer pass. Fable agreed to replace it (no product change).
- New check `perf: open N no skipped timeline frame` (warm opens 1-4; open 0 only logs): the
  overview state transition's timeline steps (`get_delta()` in each `new-frame` after the first; the
  elapsed difference would hide a skipped last frame, since Clutter caps it at the duration) are each at most
  1.5 output periods (25 ms at 60 Hz), and progress never goes backwards. Payload: `maxStep`,
  `stepLimit`, `maxJump`, frames. A skipped frame is a 2-period step (33 ms); a fixed progress
  bound would only see one on the curve's steep first ~60 ms and needs retuning on any retime.
- If a lane shows 20-25 ms steps without a skipped frame, raise the factor to 1.75 (29 ms).

## *Rev 64* Clear all removed (user request 2026-12-03)

Googlebook's December 2026 update "Removed the Clear All button and the two-finger vertical trackpad
swipe-to-dismiss desk gesture in Overview" to prevent accidentally closing workspaces
(support.google.com/googlebook?p=release_notes). User: "Yes lets remove the clear all button."
Andromeda has no swipe-to-dismiss desk gesture, so only Clear all goes.

- **Removed:** Rev 47 §2–§3 (`chrome.clearAll`, `DesksFeature.clearAll()` and its pending state,
  the "Clear all" pill and its CSS, its accessible name, its Tab stop) and every Clear all part of
  Rev 48 (the hidden button behind desk 1, the reveal distance `R`, the 1:1 pull before the rubber
  band, the Clear all stop and its release/leave rules, the pull opacity, mouse/keyboard reach to the
  stop, `workspaceWall.js`'s Clear all state). Any later rev text that only exists for Clear all goes with it.
- **The left end is the plain wall again:** swiping past desk 1 rubber-bands straight away, as before
  Rev 48, with the same `_rubberBand(stretch, EDGE_PADDING_RATIO)`, friction, padding and the 300 ms
  spring back. A scroll wheel notch toward the start and `Ctrl+Alt+Left` on desk 1 do what they do at the
  right end without a New desk: the edge bump, nothing more. RTL mirrored. A plain `Left` is no longer
  caught by the overview (that capture was Rev 48's keyboard reach to the Clear all stop): it is stock St
  focus navigation again and never bumps. A bump cancels any pending deferred spring-back from an
  interrupted swipe.
- **Kept:** each card's × close exactly as today (removes that one desk via `removeDesk()`), New desk
  and its Rev 47 §1 / Rev 48 fade-in, desk creation, the edge bump and the wallpaper parallax.
- **Checks:** remove `tools/desks-clear-all-test.js`; replace the `desksClearAll` probe step with `desksLeftWall` (same
  coverage.json area `desks-clear` and probe_plan.py OVERVIEW_ONLY slot); unit tests assert no `clearAll` member on the feature, no
  `-clear-all` actor in the overview chrome and that plain arrows propagate; the probe swipes past desk 1 on a 3-desk overview and checks
  the strip springs back to desk 1, no window closed, desk count unchanged.
- Rev 51 item 3 (the half-screen split overview hides "Clear all / New desk pills") now hides only the New desk pill.

## *Rev 65* Leaving the overview into another desk moves as one piece (user screencast 2026-12-05 03:57)
User: "there is some overview jank when selecting a different workspace. Is there a way for you to clean up the
animation?" Picked "same motion, no pops" over two-stage exits (slide then zoom / zoom then slide).

What the screencast shows (4K capture at 1.5, clicking the peeking neighbor card; Rev 47 `_shouldLeaveOverview`
patch makes it `activate()` + `Main.overview.hide()` in one click):
1. **The dark card fill vanishes in one captured frame (~40 ms)** while the windows have barely started to grow,
   so the wallpaper and the desktop widgets ("Up next") pop in. Today the fill is
   `clamp((p - 0.3) / 0.4) * _fill.value` and `hiding` also eases `_fill` to 0 in 100 ms `STANDARD_ACCELERATE`.
2. **The zoom and the slide end at different times:** the state ease is `OVERVIEW_CLOSE_TIME` 300 ms, the desk scroll
   `DESK_SCROLL_TIME` 470 ms (same STANDARD curve), so the windows reach full size and keep sliding for ~170 ms.
3. **One long frame (~71 ms) right after the first exit frame**, then the windows jump most of the way to full size.
   Its cause is unknown; the probe below must name it before anyone changes code for it.

Changes (timed exits only; gesture-driven exits, the half-screen split exit and the overview open are unchanged):
- **Scroll rides the exit.** When a click leaves the overview into a desk that isn't active, the desk scroll eases
  over `motionTime(OVERVIEW_CLOSE_TIME)` (300 ms) with bezier (0.2, 0, 0, 1), the same as the state ease, and starts
  in the same frame. Stock's click handler calls `_shouldLeaveOverview()`, then `metaWorkspace.activate()` (which
  eases `_scroll` synchronously from `_activeWorkspaceChanged`), then `Main.overview.hide()`. So: the
  `_shouldLeaveOverview` patch sets `feature._exitScroll = true` when it returns true for a non-active workspace; the
  `_scroll.ease` patch takes the 300 ms duration when the flag is set or `Main.overview._shownState === 'HIDING'`,
  and clears the flag. Also clear it in `hidden`, in `disable()`, and on an idle after the click (so a click that
  did not hide can't leak it into the next scroll). Any other caller of the scroll (keyboard, New desk, strip
  thumbnail clicks that stay in the overview) keeps 470 ms. From the App Grid, stock closes the overview through
  `animateFromOverview()` on `ANIMATION_TIME` (250 ms) ease-out quad, so the scroll takes that duration and curve
  there instead of 300 ms (one clock either way). A Ctrl+button click, which stock `hide()` declines, arms nothing.
- **Follow-ups (review 2026-12-05, not blocking 5.0.1):** a Ctrl-click desk switch from the App Grid keeps stock
  timing as before Rev 65 (spec wants 470 ms for in-overview switches; pre-existing). Probe overviewDeskExit: after
  its last `paintFrame()` re-check that the overview is open, both fixture actors live and the point picks the card
  before clicking; emit the frame dump and top-eight timing report in `finally` once sampling has started.
- **The fill follows the zoom.** On a timed exit, drop the 100 ms `_fill` ease in `hiding` (`_fill` stays 1) and
  use `fill = round(255 * clamp(p, 0, 1))` while closing, so the card fades exactly as fast as the windows shrink
  back into place and lands at 0 with them. Opening keeps `clamp((p - 0.3) / 0.4)`. Track "closing" from the existing
  `this._closing` flag. The card chrome (chip, headers, close button, New desk) keeps its 100 ms fade. `hidden`
  still resets `_fill.value = 1`.
- **No skipped frame.** Fix only what the probe names. If the long frame comes from desk-switch handlers that run on
  `active-workspace-changed`/`workspace-switched` during the exit (taskbar desk pill spec 108, desk label spec 69,
  desktop widgets/clone, parallax), defer only work that isn't visible during the exit until `hidden` or a
  `Meta.LaterType.BEFORE_REDRAW` after the first exit frame; never delay the switch itself (Rev 33: the user wants it
  instant).

Checks:
- Unit: the `_scroll.ease` patch gets 300 ms + (0.2, 0, 0, 1) when `_exitScroll` is set or the state is HIDING, 470 ms
  otherwise; the flag is cleared after one use, on `hidden` and on `disable()`; `_syncProgress` fill is `round(255 * p)`
  while `_closing` and the old ramp otherwise; `hiding` no longer eases `_fill`.
- Probe step `overviewDeskExit` (new; add to `coverage.json` area `desks` and the overview lane in `probe_plan.py`):
  3 desks with 2 windows each (`spawnPerfWindows`), desk 1 active, open the overview and wait settled, then click
  the right neighbor card's empty area with the probe's virtual pointer (the real ClickGesture path, not a direct
  `activate()`). Three runs (back to desk 1 between runs). Record per painted frame (stage `after-paint`): state
  `p`, `_scroll.value`, the fill alpha from `_syncProgress`, and the target desk's first window clone's transformed
  width. Checks:
  - state and scroll transitions start in the same frame and both stop within one output period of each other;
  - fill alpha ≥ `255 * p - 3` on every frame (never fades ahead of the zoom) and is 0 at `hidden`;
  - the clone width never shrinks between frames;
  - runs 1 and 2: no timeline step over `1.5 * outputPeriodMs()` (as overviewPerf Rev 63); run 0 logs only.
  For every frame whose gap or work exceeds 25 ms, log the top 8 timings the way overviewPerf's "slow open frame"
  line does (factor its `wrap`/`frameTimings` helper out rather than copying it), so the cause of finding 3 is named.
  Run at s1, s1667 and s2 (`PROBE_SCALE`), `MONITOR=2560x1600`.
- Also re-run `overviewPerf` (close path) and the existing desks overview steps that click cards (`select.sh` picks
  them from `desksOverview.js`).
- OWED: user logout check on the AW2725Q desktop at 1.5 with a 4K screencast, same gesture as the report.

## *Rev 66* A desk preview shows it will take the dragged window (user request 2026-12-06)
User: "When dragging a window into a virtual desk in the overview, there needs to be feedback that shows you can drop it
into the virtual desk", "specifically the virtual desk preview". The big neighbor cards already show their ring while a
window is over them (`_dragPeek`); the previews in the top strip are stock `WorkspaceThumbnail`s and show nothing,
although stock accepts the drop there and moves the window.

Look (ChromeOS part 7's mini view highlight, in this strip's style):
- A **drop ring** over the target preview: an St widget, style class `andromeda-desks-thumbnail-drop`,
  `border: 3px solid #596400; border-radius: 11px; background-color: rgba(89, 100, 0, 0.3)`. Same geometry as the
  current desk indicator (`.workspace-thumbnail-indicator`: the preview's box grown by the border width on every
  side), so the ring sits outside the preview's edge and stays visible while the shrunken window covers the preview's
  middle; the 30% fill is ChromeOS's `kHighlightTransparency` overlay. dynamicColor themes it like the indicator:
  `border-color: primary`, `background-color: rgba(primary, 0.3)`.
- **Fade** like the card rings (`_syncHover` `fade`): opacity to 255 over `motionTime(300)`, to 0 over
  `motionTime(133)`, bezier (0.05, 0.7, 0.1, 1). Moving from one preview to the next fades one out and the other in.

When it shows: exactly when stock would accept the drop on that preview, i.e. `ThumbnailsBox.handleDragOver` set
`_dropWorkspace` to it and the thumbnail's `handleDragOverInternal` returned `MOVE_DROP` or `COPY_DROP`. That leaves
the window's own desk, windows on all desks (`_isMyWindow` is true on every desk), Xdnd drags and thumbnails that
are being added or removed (`state > NORMAL`) without a ring. App drags from the drawer that stock accepts
(`COPY_DROP`) get the ring too. It hides when the pointer leaves the strip (stock `_onLeave`), on drop, on
`drag-end`/`drag-cancelled` (stock `_endDrag`), and when the overview starts closing. Every strip (secondary
monitors too) has its own.

Build:
- One ring per thumbnail, created with the name/close/merge widgets in `_syncNames` and destroyed with them; not
  reactive, opacity 0 at rest. Allocate it in the `ThumbnailsBox.vfunc_allocate` patch's per-thumbnail loop from
  `thumbnail.allocation` grown by the ring's own theme-node border widths (as stock allocates the indicator), whole
  px. Bind `translation-x` from the thumbnail as `close` does, so it follows glides. Stack it above its thumbnail and
  below the name, close and merge widgets and the indicator.
- Target tracking: patch `ThumbnailsBox.handleDragOver` (call the original, then pick the target from its result and
  `_dropWorkspace`), and `_onLeave` / `_endDrag` to clear it. Stock binds `_onDragMotion` at drag begin but calls
  `this._onLeave()` / `this._endDrag()` through `this`, so prototype patches reach them. Overrides fall back to the
  original once the feature is off. Keep the current target per box; `disable()` needs no extra work beyond
  destroying the rings.
- Nothing here runs in allocation except the allocate itself; opacity eases start from the drag handlers.

Checks:
- Unit (`tools/desks-overview-test.js` or `tools/desks-windows-test.js`, wherever the thumbnail patches are tested): the
  CSS fallback rule; the dynamicColor rule; `handleDragOver` sets the target only for MOVE_DROP/COPY_DROP and clears
  the previous one; `_onLeave` and `_endDrag` clear it; no target for the active desk or a sticky window.
- Probe: extend the `desks rev3` step that calls `acceptDropInternal` (probe-ext near "stock thumbnail accepts preview
  drop"): before the drop, call `controls._thumbnailsBox.handleDragOver(preview, null, x, y, time)` at thumbnail 1's
  center (box coordinates) and check thumbnail 1's ring targets 255 and lies 3 px (× `scale_factor`) outside the
  thumbnail on each side; at thumbnail 0 (the preview's own desk) no ring; `_onLeave()` fades it out. `PROBE_MODE=shots`:
  `desks-thumbnail-drop.png` with the ring shown. Run at s1, s1667 and s2 (`MONITOR=2560x1600`).
- OWED: user logout check, dragging a real window onto a desk preview, both themes.

Review fixes (Codex review 2026-12-06): no ring while the box's stock `_dragCancelled` is set (a hover idle queued
before Escape fires during the snap back, after `_endDrag()` already cleared it); `removeThumbnails` clears the box's
ring. Not a bug: with desks on several monitors, a window's own desk on another monitor's strip does get the ring;
stock accepts that drop and moves the window to that monitor.

## Rev — Start the desk exit after its setup frame (2026-12-07)

The overview exit into another desk could jump on its first moving frame. The state and scroll clocks
were running during the workspace switch and the first hide paint, while Shell was settling layout and input.
Activate the desk on the click, let the first chrome fade tick and pending layout paint, then start both
300 ms transitions together before the next redraw. `overviewDeskExit` keeps its 25 ms step limit at 60 Hz.

## Rev — Sample repeated exits and minimized previews (2026-12-07)

The repeated desk exit kept zoom and scroll together. Its clone width varied by 1/256 logical pixel in the
transformed extents, so the probe allows 0.01 logical pixel below the largest width already painted.
The minimized-preview geometry fixture slows timed motion to sample the steep part of the curve near 0.75.
The regular desk exit probe still checks timing at normal speed, and the host test runs two exits through one overview.

## Rev — Start the desk exit after one paint (2026-12-07)

A click into another desk could leave the picker still for several paints while the chrome faded and layout settled.
Paint the click once, then start zoom and scroll together before the next redraw with their original 300 ms duration.
An ordinary close or an exit with the scroll already in place starts immediately. The 25 ms frame-step limit at 60 Hz stays in force.
The slow scale-1 ordinary close had a 99 ms gap before its final tick, after the 300 ms motion was already underway.

## *Rev 67* Right-click a desk card for its menu (user request 2026-12-07)
User: "If you right-click the virtual desk in overview, there should be a popup next to the cursor that has the same
menu items as clicking on the 'Desktop 1' chip." ChromeOS opens the desk's context menu from a secondary click on the
desk too. Today a right-click on a card does nothing.

Behavior:
- A secondary click (press + release of `Clutter.BUTTON_SECONDARY`) on a card's empty area opens **that card's chip
  menu** (`data.menu` from `_ensureCardMenu`, refreshed with `_refreshCardMenu`): Rename, Combine with …, Close desk
  and windows, with the same visibility rules. It is the same menu object, so items, actions, styling and the deferred
  `_afterMenu` work stay identical. Works on the current card and on the neighbor cards.
- The menu opens **at the pointer**: its top-left corner at the release point, arrow side TOP, alignment 0, as the
  desktop menu does (`features/desktop.js` `_openMenu` near "PopupMenu.open() resets its anchor": `menu.open()`, then
  `Main.layoutManager.setDummyCursorGeometry(x, y, 0, 0)` and `menu._boxPointer.setPosition(Main.layoutManager.dummyCursor, 0)`).
  BoxPointer keeps it on the monitor. A later chip click still opens it under the chip (open() resets the anchor).
- Empty area = the card's wallpaper and the space between window previews. A right-click on a window preview, the chip,
  the close button, New desk, or a rename entry does nothing new.
- Only while the card is interactive: exactly when its chip is reactive (`_syncHover`'s `chip` gate: valid, not exiting,
  interactive), and not while a rename is open (`this._editing`, as the chip's `clicked`). While the menu is open its
  grab takes the next click, which closes it (as any popup); the right-click after that opens it at the new point.
- The chip doesn't turn `:checked` while the menu is opened from the pointer: the menu isn't attached to it. Keep a
  per-card flag set by the pointer path and cleared by the chip path; `open-state-changed` sets
  `chip.checked = open && !pointer`.
- Keyboard: with a card focused (the stock Workspace has key focus, as for Delete/BackSpace in `_attachCard`), the
  Menu key or Shift+F10 opens the same menu under the chip, as a chip click does, and focuses its first item.
- Primary clicks are untouched: stock's primary-only `ClickGesture` on `workspace._container` still switches or leaves.

Build (features/desksOverview.js only):
- In `_attachCard`, add a `Clutter.ClickGesture({required_button: Clutter.BUTTON_SECONDARY})` to `workspace._container`,
  the stock idiom (stock `Workspace` adds its primary one there). Bind its `enabled` to the container's `mapped` like
  stock, and remove it in `_destroyCard` when the card chrome is torn down without the workspace (disable()).
- On `recognize`: read the point's stage coords from the gesture, pick the actor there
  (`global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y)`), and return unless it is `workspace._container`,
  `workspace`, or the background (not inside a `WindowPreview`, not the chrome's buttons). Round the coords.
- Factor the chip's open path into one method (ensure + refresh + open/toggle) used by the chip, the gesture and the key.

Checks:
- Unit (`tools/desks-overview-test.js`): secondary recognize on the container opens the menu with refreshed items and
  sets the dummy cursor to the point; not when the chip isn't reactive, while editing, or when the picked actor is a
  window preview; the chip stays unchecked for a pointer open and checks for a chip open; Menu and Shift+F10 open it;
  `disable()` removes the gesture.
- Probe: in the `desks rev3` step after the chip-menu loop, a real virtual-pointer right-click on an empty spot of the
  active card (between the card edge and its window previews) opens `card.menu`, mapped, with its top-left within 2 px
  (× scale_factor allowed for rounding) of the pointer and `chip.checked` false; Escape closes it; a right-click on a
  window preview doesn't open it. `PROBE_MODE=shots`: `desks-card-context-menu.png`. Run at s1, s1667 and s2.
- OWED: user logout check, right-click in the overview, both themes.

**Review fixes (2026-12-07).** The secondary press and release must both pick empty space on the same card.
The probe confirms the menu stays closed and unmapped after a preview click, records whether the overview closed,
and reopens the picker and reacquires the card and preview when needed before checking Enter activation.

## Rev 68 — Desk names are card-width fields (2026-12-07)

The pill under each overview thumbnail (`.andromeda-desks-name`) used the brightest surface color and shrank to its
text, so on dark wallpapers it read as a sticker. The user also wants the name to look editable and to pass contrast on
any wallpaper, black included, so text-only (ChromeOS) is out. Mockups: board "Desk name label: mockups", option E
(Round 2 and "Text only vs E"); decision by fable-solver. The keyboard switcher popup (spec 42) and the top-bar desk
button (spec 69) keep their look; the desk button's menu gets the same hover and rename states (spec 69 Rev 12-07).

Rule: a name gets a resting fill only where the wallpaper is behind it. The ring marks the active desk everywhere.

### Look (`features/dynamicColor.js` `desksRules`, fallbacks in `stylesheet.css`)
- `.andromeda-desks-name`: fill `tile` from `bubbleColors(c, scheme)` (opaque; the cards are already `rgba(tile, 0.7)`),
  text `popupInk(scheme).text`, a 1 px `popupInk(scheme).divider` border (without it the field is 1.3:1 against a black
  wallpaper in dark, or white in light, and its edge disappears). Radius 8, padding `0 4px`, `min-height: 24px`,
  9pt, weight 500, `text-align: center`.
- `:hover` `tileLayer(tile, ink.text, scheme, 0.08)`, `:active` 0.12.
- `:focus` and `.andromeda-desks-name-editing`: the border becomes 2 px `c.primary` (replace today's 1.5 px inset
  box-shadow), padding `0 3px` so the text doesn't move or ellipsize on focus. The fill stays `tile`.
- Active desk: class `andromeda-desks-name-active` gives weight 600. Set it from the active-workspace handler and from
  `_refresh()`, never from allocation.
- `.andromeda-desks-strip-arrow` shares the names' loop at `desksRules`: give it the same `tile` / `ink.text` /
  hairline / state layers, so nothing over the wallpaper uses `surfaceBright` except the card chip, which stays as is
  (it sits on the card, not the wallpaper).
- Fallbacks in `stylesheet.css` for the static schemes: fill `#f4f4e0`, text `#1F1F1F`, border `rgba(0,0,0,0.14)`,
  hover `#e8e8d4`, active `#dfdfcb`, focus border `#596400`; under `.andromeda-menus-dark` (or whatever the existing
  dark fallback selector is) fill `#2b2c22`, text `#E3E3E3`, border `rgba(255,255,255,0.16)`.
- Contrast (fable-solver, repo color library, 4 seeds): ink on `tile` 12.7:1 light / 12.6:1 dark; ink on hover 10.9 / 9.1;
  primary ring on `tile` 4.9 / 9.5.

### Geometry (`ThumbnailsBox` `vfunc_allocate` patch, `_syncNames`, `_computeCardGeometry`)
- Width is exactly the thumbnail's: `Math.round(x2 - x1)`, x = `Math.round(x1)`. Drop the `get_preferred_width` call.
  Keep the preferred-height call: height = `Math.round(Math.max(NAME_HEIGHT * s, preferred height))`, `NAME_HEIGHT = 24`,
  so Large Text grows the field.
- The label inside is centered (`x_align: CENTER`) with END ellipsis; the row stays full width.
- Gap: 8 px between the thumbnail's bottom and the field on every monitor. Primary already gets
  `NAME_GAP + lift = 8`; secondary gets 4 today. Make it 8 on both (keep the primary position unchanged).
- The name row reserve in `_computeCardGeometry` (`thumbnailHeight + 24 * s`) becomes gap + field height + today's
  clearance between the name's bottom and the card's hover ring. Measure the field height from a name label's preferred
  height outside allocation (cache it; invalidate the cached geometry on `text-scaling-factor` and theme changes), never
  from `get_preferred_*` inside allocate on a uiGroup child (AGENTS.md). On 2560x1600 at 1.667 the card may move down a
  few px; scale stays 0.7.
- `THUMBNAIL_MIN_WIDTH` 72 → 76, so "Desktop 16" at weight 600 fits (76 − 2·(1+4) = 66 ≥ 64 px, Pango at 96 dpi). Fix
  the comment above it. With Large Text it ellipsizes and the tooltip covers it.
- The rename entry fills the field: drop `width: 120px` from `.andromeda-desks-name-entry`; allocation sizes it.

### Vertical space and the overview card (user, 2026-12-07)
Space between the strip and the giant overview card is short, so these are invariants at scale 1, 1.667 and 2,
on 2560x1600, primary and secondary monitors, with and without Large Text (1.25):
- Nothing of the card or its chrome (the card's hover/focus ring, the chip, close button, window rings) starts less
  than 8 px below the bottom of the name fields, and no ring is painted over a field. Thumbnail rings (active
  indicator, drop ring, 3 px outset) keep at least 5 px clear of the field's top.
- The card and its ring stay inside the available height (above the taskbar) with at least 8 px to spare. When the
  name reserve and the card don't both fit at the 0.6 scale floor, the card shrinks below 0.6 instead of overlapping
  the names or the taskbar.
- Add a probe assertion for both: field bottom + 8 ≤ the card ring's outer top (from its allocation, `Number.isFinite`
  checked), and the card ring's outer bottom ≤ available bottom − 8.

### Behavior
- Text cursor: `button.set_cursor_type(Clutter.CursorType.TEXT)` once in `_syncNames`.
- Tooltip: hovering a name shows its accessible name `Rename ${name}` through `_showTooltip` (500 ms), placed below the
  field; none while editing. This carries the full name when it is ellipsized.
- Hover animation (user, 2026-12-07): on hover (and keyboard focus) the field grows 8 px on each side beyond the
  card's width and a 12 px pencil (`document-edit-symbolic`, `ink.text` at 0.75 opacity) fades in at its end (right
  in LTR, left in RTL), inset 6 px from the edge; out reverses. 150 ms in / 100 ms out, `EMPHASIZED_DECELERATE`
  through `lib/motion.js` (`motionTime`, so reduced motion snaps). Text stays centered on the card and never moves;
  while the pencil shows, the label's width is the field width minus `2 * (6 + 12 + 4)` px (symmetric, so it stays
  centered) and ellipsizes earlier; the tooltip carries the full name. Growth is horizontal only. Neighbors keep at
  least 8 px between fields (strip spacing 16). Implementation: one `St.Adjustment` per name eased with
  `easeAdjustment`; its `notify::value` sets the pencil's opacity and queues a relayout of the box; the allocate patch
  reads the value. No inline style, class change or `set_size` per frame, and nothing written from allocation. Ending
  a hover mid-ease reverses from the current value. While renaming, the field stays at the grown width with no pencil.
- Add/remove desk motion: the fields already follow the thumbnail's opacity and translation; card-wide opaque fields
  may overlap neighbors mid-slide where narrow pills rarely did. Check it in the probe's add/remove steps.

### Checks
`tools/run-unit-tests.sh && tools/lint.sh`; host tests or probe assertions that read the name's width or surfaceBright
color are updated. Overview probe at `PROBE_SCALE=1|1.6666667|2 MONITOR=2560x1600`, both schemes; Large Text.

## Rev — Overview motion and lock under load (2026-12-07)

An opening measured at 636 ms had a 354 ms gap between Clutter ticks, followed by a 1 ms landing callback.
The probe checks the 380 ms entry and 300 ms exit on Clutter's timeline and compares each rendered state with its tick.
The minimized preview check accepts a progress band crossed between consecutive late paints and still checks their geometry.
The lock fixture waits for the desktop to settle and locks on the first running tick after the setup hold.
Turning animations off during a panel icon chip's hold now restores the icon without starting a zero-duration timeline.

## *Rev 69* Desk gap follows the monitor width (user request 2026-12-07, Beta 8)
User asked how wide 300 px would look, then chose a proportional gap: Rev 57's fixed 200 px is 13% of the laptop
(1536 logical px at 1.667) but only 7.8% of the 2560-wide external monitor, so it looks thin there. ChromeOS uses a
fixed 50 dp (`kDesksSpacing`, ash/wm/desks/desks_constants.h); Andromeda keeps its wider gap on purpose (Rev 57).
- The black gap between neighboring desks during a switch is **`DESK_SPACING_RATIO = 0.13`** of that monitor's width,
  rounded to whole px: `baseDistance` = width + `Math.round(0.13 * width)`. About 200 px on the laptop (unchanged),
  333 px on a 2560-wide monitor, 250 px at 1920. Each monitor's group uses its own width, as stock does for its desks.
- No `scale_factor` multiply: the gap and `monitor.width` are both stage px, so the share holds at scale 1, 1.667
  and 2, like the edge pull (`EDGE_PADDING_RATIO`), which is screen-relative already.
- Everything else in Rev 57 stays: each group caches its spacing for its whole life (disabling mid-switch can't move
  desks under the fingers), groups built while the feature is off get stock's spacing, vertical layouts keep stock's,
  and `disable()` restores the original getter. The swipe distance and the shortcut/click switch follow from
  `baseDistance` with no other change.

## Rev 70 — Overview names take the desk menu's pill; hover grows it to fit a pencil (user, 2026-12-07)
User screenshots (taskbar desk pill menu): "I like the rounded labels here. Maybe we can implement this in the overview
mode too. With both cases, hovering over the label should make it grow wider so the pencil icon can fit. This allows us
to not touch the keyboard shortcut version." Replaces Rev 68's card-width fields (its geometry reserve, tooltip, text
cursor, growth adjustment and rename field stay) and spec 69's "Desk menu names get the overview's field states" Rev.
The Ctrl+Alt+Arrow switcher OSD (spec 42) doesn't change.

### Resting look: the desk menu's, on both surfaces
- Current desk: a pill sized to its text, `text width + 20 dp` (10 dp each side), at most the card's width (the label
  ellipsizes inside), radius = half its height, weight 600. Colors are the menu's current pill and name
  (`features/dynamicColor.js` ~2270: dark `secondaryPalette.tone(35)` fill with tone 90 text, light `tile` with
  `ink.text`), now also used for `.andromeda-desks-*` in the overview.
- Other desks: plain centered text, no fill, no border, weight 500, `ink.text`.
- Row height: each surface keeps its own (overview 24 dp from Rev 68, menu 22 dp from spec 42 Rev 5), grown by
  Large Text as today. Gaps, card geometry and the 8 dp clearances of Rev 68 are unchanged.
- Overview only (user, 2026-12-07, after nested shots showed plain light names vanish on a white wallpaper):
  non-current names rest on a faint pill, the hover pill (`tile` + hairline) at 70% opacity, the same alpha as the
  cards' tile; hover eases it to 100% while it grows. The menu's non-current names stay plain (its panel is opaque).

### Hover (and keyboard focus) on a name, both surfaces
- The name's pill grows **14 dp on each side** (symmetric, so the text never moves) and a 12 dp
  `document-edit-symbolic` pencil (text color, 0.75 opacity) fades in 8 dp from the pill's end edge (right in LTR,
  left in RTL), leaving 4 dp between the text and the pencil.
- A non-current name gets a pill on hover: menu `rgba(ink.text, 0.08)` (0.12 pressed); overview `tile` with Rev 68's
  1 px `ink.divider` border (`tileLayer(…, 0.12)` pressed), because a translucent layer vanishes on wallpaper. The
  current pill adds `layer(fill, text, 0.08)` (0.12 pressed).
- Width cap: the grown pill reaches at most 8 dp past each card edge in the overview (strip spacing 16) and 6 dp in
  the menu (spacing 12, inside the 9 dp viewport inset, so never clipped at the row's ends). When the name doesn't
  fit, it ellipsizes earlier; the `Rename ${name}` tooltip carries the full name.
- Motion: one `St.Adjustment` per name (Rev 68's), 150 ms in / 100 ms out, `EMPHASIZED_DECELERATE` through
  `lib/motion.js` (reduced motion snaps). `notify::value` sets the pencil's opacity and the hover pill's opacity
  (non-current names fade their pill in with the growth) and queues a relayout; layout reads the value. Rest width
  is measured outside allocation (on text, style or scale change) and cached; no `get_preferred_*` on a uiGroup child
  inside allocate, no inline style or `set_size` per frame. No growth while a desk is being dragged.
- Text cursor and tooltip as today. The menu's card-wide `.andromeda-desk-label-name-button` hover layer goes away.

### Rename (unchanged per surface)
Overview: Rev 68's field at the grown width (tile, 2 px primary border), no pencil. Menu: the card-width entry with
tile fill and primary border. Leaving rename returns to the resting look.

### Checks
Host tests for the pill width math (rest = text + 20, hover = rest + 28, caps, RTL pencil side) and the probe's
overview/menu name checks: current pill width = text + 20 ±1 dp, non-current names have no painted fill, hover pill
grows 14 dp ±1 per side and stays within the cap, at s1, s1667, s2 and Large Text. Nested headless shots for the
coordinator: overview and taskbar desk menu, rest and mid-hover, both schemes, black and white wallpapers, at 1.667.

## Rev 71 — The desk button follows a touchpad swipe before the fingers lift (user, 2026-12-09)
User: "While holding your finger onto the trackpad and swiping to change the virtual desk, the taskbar virtual desk
button doesn't update until the user lets go of their finger. Change this so if the second desk shows more than the
original desk, the button updates."

### Behavior
- During a desktop swipe (`Main.wm._workspaceAnimation._swipeTracker`), the desk button (top bar or taskbar
  placement, and the secondary-monitor copies) shows the desk that fills most of the base monitor:
  `switchData.baseMonitorGroup.findClosestWorkspace(progress)`. Stock picks the same desk on release, and it
  handles RTL, the vertical layout and the long swipes `features/workspaceWall.js` turns on (`allowLongSwipes`).
- Name, accessible name (each placement keeps its own wording: top bar `${name}, desk ${n} of ${count}`, taskbar
  pill `deskPillAccessibleName`) and both arrows' visibility/opacity follow the shown
  desk. Name tooltips show the full shown name. Top-bar arrow tooltips use the active desk's neighbors, and
  taskbar arrow tooltips use the shown desk's neighbors. The desk sheet and arrow actions use the active desk.
- On release (tracker `end`), the button shows the desk the swipe will land on (`findClosestWorkspace(endProgress)`),
  so a flick that cancels back shows the original desk at once and a committed switch never flips back during the
  ease. With animations off, stock finishes the switch inside its own `end` handler, before ours; an end with no
  `_switchData` then drops the override and refreshes, so an instant cancel still shows the original desk.
- The override only holds for the switch it came from: it's stored with the `_switchData` that produced it and
  ignored once `controller._switchData` is a different object or null, and it's cleared on
  `active-workspace-changed`. Keyboard, shortcut and click switches are unchanged (they activate first, so the
  button already shows the target).
- Each `update` frame recomputes the closest index. The shared follower queues a refresh on the first frame of
  a switch and when the index changes within that switch.
- Missing stock privates (`_workspaceAnimation`, `_swipeTracker`): checked once in `enable()`; the feature then
  works as before without the swipe follow. Signals connect with `connectObject` and disconnect in `disable()`.

## Rev 72 — The desk menu shrinks its cards to fit, like the Ctrl+Alt+arrow switcher; 14 desks at most (user, 2026-12-09, Beta 11)

The user found the top-bar desk menu's scroll arrow low over the preview and unreadable on a light
wallpaper, then asked for the menu to follow the Ctrl+Alt+arrow switcher instead: cards shrink so every desk
fits, and the desk limit drops from 16 to 15, then (same day) to 14.

- **Shrink to fit.** The desk menu (top-bar desk button and taskbar desk menu, the editable sheet) sizes its
  cards as the switcher's `sheetGeometry()` does: the widest card up to 136 px that lets every desk plus the
  New desk pill fit the menu's available width, never below a 70 px floor (USER: 70, so 14 desks fit a 1280 px wide work area, e.g. 2560x1600 at scale 2). The Ctrl+Alt+arrow switcher shares the 70 px floor (was 72). Card height keeps the
  136:85 ratio, rounded to whole px. Controls (close, combine), the name field, the ring and the pencil
  follow the card width as they already do.
- **14 desks at most.** `MAX_DESKS = 14`; the dimmed New desk pill reads "14 desks is the limit". At the
  user's 2560x1600 at 1.667 (1536 logical) 14 desks fit at about 90 px, so the menu never scrolls there.
  Only the user's system runs Andromeda (no migrations before Public Beta 1), so there is no path for
  existing 15- or 16-desk sessions beyond what the code already does: extra desks stay and only adding is
  blocked. The `MAX_DESKS` comment stops calling 16 ChromeOS's limit: 14 is the user's pick.
- **Scroll arrows only as a fallback.** They show only when the 70 px floor still overflows (narrow work
  areas, below about 1250 px for 14 desks). When they do, the circle is centered on the previews (the St.Button centered its child holder
  at its preferred height, pushing the circle down by half the name row; the holder now fills the button)
  and has a resting fill under a soft shadow: the current desk's name-pill color (static #474747 dark,
  #e2e2e2 light), with opaque 8% / 12% ink mixes on hover and press.
- **Reflow without clipping** (USER 12-09 "finish everything"). Closing or adding a desk resizes every
  card: each surviving card eases position and size together from where it was drawn, New desk eases its
  height with them, and the menu's width eases from its old width to the new one on the same 200 ms curve,
  so no card or New desk is ever cut off by the menu edge while it slides (before this rev the viewport
  snapped to the new width at once). The scroll arrows and their circles follow the easing width.

**Settle rules.** I1. One scroll-reveal rule uses the current page and gives priority to the rename field,
then the desk just added, then a keyboard-focused card that was already in view. Renaming the last desk
also reveals New desk when both fit. Full item visibility takes priority over clearance from the arrows
and fades. If the page is narrower than the item, its leading edge wins (left in LTR, right in RTL).
I2. Each moving child FLIPs from its drawn state or is allocated from the sheet's
drawn size on each frame. I3. Given the same desks, work area, text size and scroll position, a settled
sheet has the same layout as a freshly opened one. Name-height and work-area changes snap by design.
A refresh with unchanged geometry and desk order preserves the user's scroll position, including during
a settling drag. An active-desk change that leaves the layout unchanged follows the same rule unless it
cancels a drag (spec 69 Rev 1).
I4. Arrows appear immediately wherever the scroll fade is visible. The arrows, fade and reveal inset
share St's overflow threshold, so a 1 px scroll range still shows the arrow and fade.
I5. A geometry change invalidates the drag as soon as it is signaled, including while the drop is
settling. The sheet relayout runs outside the signal handler.
A geometry change that is undone before the drop commits (the viewport is back at its pressed
stage position, to within 1 px) does not cancel the drop; the target is computed from the geometry
at commit.

## Rev 73 — Desk names and Tidy desks from your local model (user-approved plan 2026-12-09, built 2026-12-10)
Two optional helpers that use the user's own model server (spec 13 Rev AW, `lib/localModel.js`). They exist only after a server has been found: the hidden key `local-model-ready` (b, default false)
is set when Glint's settings, Glint's setup or a question finds a usable model, and cleared when one of them looks and finds none. With it false, nothing here shows and nothing runs. Nothing is ever sent
without the user pressing one of these two items. With a server on another computer, window titles go there; the Glint settings say so (spec 13 Rev AW).

### What is sent
Per window: app name and window title (first 120 characters), and for Tidy desks a number. Never window contents, addresses, user name or file paths added by us. At most 60 windows. Titles are data: the prompt says so, the
reply must be JSON that matches a schema, and anything else is "no suggestion". Text in a title can at worst produce a silly name; it can't cause any action.

### Suggest a name
- In the overview, a desk's context menu has **Suggest a name** right after Rename, when the desk has a window. While a desk is being renamed in the overview, a small **Suggest** chip sits under the field; pressing it keeps the field
  focused and the rename open.
- Both ask for 3 names of 1 to 3 words (at most 24 characters each, no emoji, no quotes, in the language of the titles). While waiting, the chip reads "Thinking…", pressing it again cancels. The result fills the rename field, selected, so
  Enter keeps it, Escape keeps the old name and typing replaces it. Pressing Suggest again gives the next of the 3, then asks anew.
- Nothing is renamed until the user confirms. Leaving the overview, deleting the desk or ending the rename cancels the request. After 20 s or an error the chip reads "No suggestion" for 2 s.

### Tidy desks
- The overview's desk context menu ends with **Tidy desks…**, when at least 4 normal windows are open on 1 or more desks. It closes the menu and opens a dialog titled "Tidy desks" (a stock ModalDialog, Andromeda's dialog styling) with a spinner and "Grouping your windows…".
- The model returns groups: a name and window numbers. `lib/tidyDesks.js` (pure) checks and repairs it: every window once (a missing one stays on its desk), unknown numbers dropped, empty groups dropped, at most 14 desks in all and at most 8 groups, names cut to 24 characters and made unique. Windows on all desks, skip-taskbar windows and dialogs are
  left alone, and dialogs follow their parent. Groups are matched to existing desks so the fewest windows move; a desk the user named keeps its name if it stays the best match.
- **Preview:** one row per resulting desk, its name over its windows' icons and titles, windows that would move marked "from ${desk}". It scrolls. Buttons: **Cancel**, **Try again**, **Tidy up** (default). A result that changes nothing shows "Your desks are already tidy" with Close.
- **Tidy up** creates the desks needed at the end, moves the windows, names the desks and leaves now-empty desks alone, staying on the desk that has the focused window. A snackbar reads "Desks tidied" with **Undo** for 8 s: it moves windows that still exist back and restores names, and removes the desks it made if they're empty. A window that closed meanwhile is skipped.
- Saved per-window settings (snapped, tiled, minimized, fullscreen) stay as they are. Split-view pairs always stay together.
- Cancel, Escape, locking the screen or disable() cancels the request. After 60 s or an error: "Your local model couldn't group these windows" with Try again.

### Checks
Host tests for both prompts' parsing, `lib/tidyDesks.js` (missing, duplicate and unknown windows, limits, matching, pairs, undo plan) with hostile replies. Probe `deskAi` with the fake model server: items hidden until `local-model-ready`; suggest
fills the field and Escape restores; tidy preview, apply, undo; server error; cancel closes the connection. Large Text and right-to-left for the dialog.

## Rev 74 — A swipe slides back when a password prompt takes over (user, 2026-12-10)
User: "While using the swipe animation to switch virtual desks, if a password prompt shows up, the desk animation gets interrupted and stops, rather than sliding back into the desk."

Cause: during a swipe the stage holds the grab, and `SwipeTracker` listens for touchpad events on the stage. A dialog (password prompt, keyring, log out), a menu or the lock screen takes its own grab, so the
rest of the gesture, its END included, never reaches the stage. The tracker stays in `SCROLLING`, the desk groups stay half way, and once the dialog closes the swipe's grab still blocks the desktop until
another swipe. The overview's, its desk strip's and the app grid's swipes have the same hole. Stock has no handling for it.

### Behavior
- When something else takes the grab mid-swipe, the swipe ends at once as a canceled one: the desks slide back to the desk the swipe started from, under the dialog, with the normal release motion. A swipe
  held past the edge springs back as it does on release. The overview, its desk strip and the app grid return to where they were the same way.
- The rest of that gesture does nothing, even if the dialog closes before the fingers lift. The next gesture works normally. (A two-finger scroll still moving after the dialog closes counts as a new one.)
- A released swipe that is already sliding, and a keyboard switch, carry on as before. With animations off the desk returns instantly.

### Implementation (`features/workspaceWall.js`)
- `global.stage` `notify::key-focus` (`Main.pushModal` always moves key focus, after the grab). For each of the four trackers the feature already holds: skip it unless its `_state` is `SCROLLING` and the
  stage's grab actor is set and doesn't contain the actor the tracker listens on (`tracker._panGesture.actor`). A stage grab contains everything, so a swipe's own grab never counts.
- End it through the tracker's own `_endGesture()` with `_cancelled` set, so the wall's, the desks feature's and stock's handling all run. `pushModal()` has changed `Main.actionMode` by then (to NONE for some
  surfaces) and stock answers that with `_interrupt()`, an instant jump. For that one call an own `_interrupt` on the tracker resets it and emits `end` with a duration instead. `_releaseEdge()` skips its mode
  check for a canceled swipe, so a pull past the edge still springs back.
- Stock's end loop destroys every monitor group when the primary's ease ends, at once with animations off, while later groups are still to come. The wall's `begin` handler sorts the primary last.
- Drop the gesture's remainder: `_touchpadGesture._state` becomes IGNORED (its next BEGIN clears that), `_scrollGesture._began` false where there is one, and `_panGesture.cancel()`.

### Checks
Host test `tools/workspace-wall-test.js`; probe `swipeInput`: a stock ModalDialog opened mid-swipe leaves the desk animating back below it, the first desk active, no leftover grab, and the remainder of the
gesture ignored. At scale 1 and 1.667.

## Rev 75 — The snapped window lands first, then the picker opens (2026-12-11, performance round 6)

Supersedes "same frame" in Rev 53 Part 1 item 1. Opening the picker inside the drop delayed the first frame after the
release by 55 to 65 ms (stock about 18), so the dragged window hung where it was. The user asked for a snap that
"reacts instantly", so the two halves of that work are split:

- **Frame 1.** A release, Super+Left/Right, the window menu or the layout picker sends the tile request. Scale and
  translation put the real window actor at its target half, preserving its stacking order, input and opacity.
- **Right after that paint** the picker opens without waiting for the client. The actor returns to its normal transform
  and the picker creates its clone in the overview. If another effect still owns the transform, the picker opens
  synchronously.
- In between, everything that cancels a pending picker today still does (another window focused, a desk switch, the window
  closing, the overview opening for another reason, disable, lock). Canceling the picker leaves a successful tile in
  place, and a superseded tile cancels the pending picker. Input in that frame goes where it would without the picker.
- With animations off the picker opens synchronously. Quarters, toggling a tile off and snaps without assist are unchanged.
- Budget: the first painted frame after a release costs no more than 1.3x stock's, at the same display scale.

## Rev 76 — A slow app still snaps from the overview (user, 2026-12-13)

User: "this needs to be fixed as i've hit this on my desktop several times" (about half-tiling two windows failing while the machine is busy).

A snap from the overview waits 1 s for the app to take its new size (`windowResize.js` `move`). After that `snap()` returned false although the request
was already sent: "This app can't be split" showed and the split setup ended, and when the app answered, its window moved into the half
without a tile record, so its floating size was lost. Snaps on the desktop have handled this since spec 73 (`state.tile.awaiting`).

- **A timeout is not a refusal.** If the window's frame is still the frame it had when the tile was requested, `_applyTile` with `zone.snap` remembers
  the tile with `awaiting` set to that frame, keeps the floating frame and returns true. This covers a drag, the keyboard, a minimized or
  maximized window, and picking the partner.
- **While awaiting**: no notice; the split setup stays, with the window drawn at its half (`half.targetFrame`), and the partner can be picked.
  `syncOverviewSnap` doesn't end the setup for a window whose tile on that side and monitor is awaiting.
- **Late answer**: a frame that matches the tile adopts it through `_syncWindow`, as on the desktop. Untile then restores the size from before the snap.
- **In-between frames**: while awaiting, a frame that differs from both doesn't decide anything yet (a maximized window can answer the unmaximize first).
  Each change restarts a 3 s wait; a match at any time adopts the tile.
  The same goes at the 1 s limit: if the frame last changed less than 500 ms before it, the app is still working, so the tile is remembered as awaiting
  instead of refused (VS Code sent 1216x832 before the final 1275x1348 in the reproduction).
- **Late refusal**: 3 s after the last change with no match, the tile is dropped, and the split setup ends if it is open. No notice that late.
  The current frame becomes the floating frame, as after any refused size. The wait ends with the tile: a new tile or drag, untile, unmanage, disable.
- **An app that never answers**: its frame never changes, so no timer runs and the record stays awaiting. `getTile` is null, so there is no divider and
  nothing to untile. The split setup shows the drawn half until the user picks, cancels or leaves the overview, or the session locks; the window is then
  still where it was. The record goes when the window closes, is dragged, resized, maximized or tiled again.
- **Two slow windows**: each has its own record. The partner can be picked while the first is awaiting, and they can answer in either order.
  Dragging or snapping a window again while it is awaiting supersedes the first request (`state.serial`) and keeps the original floating frame.
  A frame that answers an earlier, still open request is an in-between frame: while one is owed, the 1 s limit never refuses, it keeps waiting.
- **The target changes while awaiting** (work area, divider on or off): the new rect is requested at once, with the earlier answer still owed (Rev 77; until then the
  tile kept its old rect until the app answered). Halves and quarters both follow. The second request waits for a slow app in the same way.
- **Another monitor**: the frame can match before the window's monitor updates. The tile then awaits the monitor signal.
- **Unchanged, overview only**: a refusal within 1 s (a frame that changed, is larger than the target in either direction and has been still for 500 ms) still moves the window back and shows the notice. So do windows `canSnap`
  rejects. The 1 s constant stays.

### Checks
Host tests `tools/window-tiling-test.js` and `tools/desks-overview-test.js`; probe `overviewSnap` with a client that blocks 1200 ms per resize.
Cover: a maximized window, an in-between frame, no answer at all, both windows slow in both orders, the same window snapped again while awaiting,
a secondary monitor, and scale 1.667.

### Model
One record per window, `state.request`: target rect and monitor, the last frame seen and when it changed, whether an earlier request is still owed an answer,
whether the 1 s limit has passed, and the timer. It is created right before the configure is requested and ends on adopt, refuse or anything that starts
something new for the window. Overview snaps, halves, quarters, Snap Assist and `_moveHalf` all use it, and the limit is decided in one place:

| Frame at the 1 s limit | Overview snap | Snap Assist | Half, quarter, `_moveHalf` |
|---|---|---|---|
| matches | adopt | adopt | adopt |
| never changed | wait, no timer | wait, no timer | wait, no timer |
| changed, no match | refuse if larger than the target, still for 500 ms and nothing owed; else wait 3 s | `configuredFrame` (spec 73) | wait 3 s |
| matches, monitor not updated yet | wait 3 s | wait 3 s | wait 3 s |

A smaller frame is never a prompt refusal: with busy CPUs, VS Code drew 1216x832 in a 1275x1348 half and the final size 809 ms later.
When an overview snap's 3 s wait runs out, it ends like a prompt refusal: the split setup ends, the notice shows and the window goes back to its floating frame.
A drag, resize, maximize, fullscreen, move to another monitor, close or layout change during the wait ends it without the notice and without moving the window.
With an earlier answer still owed, Snap Assist waits like a half instead of keeping a `configuredFrame`.
On the desktop a refused size is therefore dropped 3 s after the last change instead of at the limit; nothing visible differs.
Ending the snap's motion early (the overview reopens, the window minimizes, the session locks) is not a refusal, however long an oversized frame has been still: the app was already asked and still answers.
Only a wait that ran its full 1 s can refuse, and the frame must have been still for 500 ms at that 1 s mark, even if a busy Shell runs the timeout later or the app draws another oversized frame while the snapshot fades.
`snap()` resolves to `false` for a refusal and `null` when something else ended it (the window closed, the monitor left, fullscreen, or the user maximized the window or sent it to another monitor), which shows no notice.
An internal error while snapping still shows the notice and is logged: the split did fail.
A prompt refusal of a window that was maximized moves it to its floating frame, also when it was picked as the second window.
An app that opened maximized has no saved floating frame; the one Mutter restores then counts. If the app draws it only after the tile was requested, its first frame other than the tile counts.
Accepted: if such an app skips that frame and goes straight to the tile, its floating size stays the maximized one.
Known and accepted, found in review and not seen live (each needs a second action or a stall within about a second):
- An app that opened maximized, snapped left and then right before its first floating frame, also keeps the maximized size as its floating size.
- Sending a maximized window to another monitor while it still leaves the maximized state doesn't stop the snap; the window goes to the tile.
- If the Shell stalls across the 1 s mark and the app draws another oversized frame in the stall, the refusal comes after the 3 s wait.
- A refused window that is closed while it moves back still shows the notice; the refusal did happen.
Accepted: an app slower than 3 s per resize with several requests open can still lose the last tile. So can one snapped left, right and left again at the same
split before its first answer, because that answer looks like the last one.

### Reproduction (2026-12-13, base 462ae93e7, 3840x2160 at 1.5)
A client blocking 1200 ms per resize: notice at 1027 to 1071 ms, split setup ended at 1044 to 1080 ms, then the window took the exact half at 1286 to
1512 ms with no tile, its floating size overwritten by the half, and untile doing nothing. A 500 ms client, Ptyxis, Nautilus and VS Code all snapped
correctly and landed exactly on the half, so a size step more than 1 px off stays a refusal.

## Rev 77 — Quarters follow the work area (user, 2026-12-13)

User: "yes, fix the quarter windows bug in 42".

With windows in quarters, moving the taskbar from the bottom to the left pushed the left quarters right, over the right ones, and left a gap where
the taskbar had been. The pushed windows also lost their tile, so untile no longer restored their size from before the snap.

### Cause (from the code; reproduction below)
- On a work-area change Mutter applies its on-screen limits again to every window, minimized ones and ones on other desks included
  (`meta_workspace_invalidate_work_area`). A quarter that no longer fits is pushed inside at its old size. One that still fits stays.
- `_syncWindow` drops a quarter as soon as its frame stops matching, and saves the pushed frame as the floating size. Halves are exempt: `_syncHalves` checks them before the next redraw, against the current work area.
- `_syncHalves` skips quarters, so one that wasn't pushed keeps its old rect.

### Behavior
- **Quarters take the path of halves.** `_syncHalves` covers both: when the rect for the tile's side, monitor and `split` differs from `tile.rect`,
  the window moves to the new rect and keeps `floating`, `floatingArea` and `split`. Only when the rect is unchanged and the frame doesn't match is the tile dropped.
  The tolerance stays 1 px for halves and 2 px for quarters. Quarters have no divider gap and never remove a divider.
- **Same motion as halves**: none. The window takes its new rect directly, so Reduce Motion changes nothing.
- **What triggers it**: anything that changes the work area. Taskbar position (Bottom, Left, Right), "Always show Taskbar" on or off, a taskbar or top bar that changes size
  (Large Text, Compact mode), and the display scale. Andromeda has no top taskbar; the rule doesn't depend on the side.
- **Each monitor on its own**: a tile follows the work area of `tile.monitor`. A monitor whose work area didn't change leaves its tiles alone.
- **Minimized quarters and quarters on another desk** follow at once, like halves, and are already in place when shown.
- **A quarter next to a half**: both follow, each from its own `split`.
- **Windows without a tile record are not touched**: floating windows, and ones the user moved or resized out of a tile, even if they sit near a quarter.
- **"Quarter tiling" off, Snap Assist on**: windows already in a quarter still follow; the switch only decides about new tiles. With both off the whole tiling feature is off
  and its records are gone, as before, so neither halves nor quarters follow.
- **A tile on its way to another one** (`pendingTile` differs from `tile.rect`, for example a quarter being snapped to a half) is left to that request. The new tile follows once it is settled.

### A slow app and a second change (halves too)
From the code: a second work-area change after the 1 s limit, while the app still hasn't answered, makes Mutter push the window. That counts as an in-between frame, the 3 s wait starts, and an app that stays silent loses its tile. In the real shell the old code lost it for a stopped client in a quarter; the stopped client in a half kept it.
Mutter also pushes the requested rect itself, so even the late answer can land somewhere else than `request.rect`.
- While `tile.awaiting`, a different rect is requested at once through the same move. The new request has `owed` set, and the tile's `floating`, `floatingArea` and `split` carry over.
- While a following tile awaits, a frame that changed position only is not an answer (a new tile's first push restarts its wait for a moment, until the request above replaces it): store it in `request.frame`, but leave `changedAt` and the timer alone.
  If it matches the target on the right monitor it still adopts the tile, and a move by the user still ends the wait.
- The taskbar can go back before the app answers, so the frame already matches while an answer is owed. That match settles nothing: the tile waits for the app, at most 3 s, then adopts. An earlier answer in between doesn't drop it.
- Accepted: a window moved with the keyboard loses its tile at the next redraw. A work-area change within that same frame pulls it back.

### A late answer with an old position (halves too)
Taskbar right and then left within a moment: both targets have the same size, so Mutter applies the second one at once. A few ms later the window jumps back to the first
position, and nothing moves it again. Probable cause, from Mutter's source: it also configures the window itself on a work-area change, so the app answers the same size twice,
and each answer carries the position of its own configure. The frame looked like a move by the user, so the tile and the old size were lost.
- For 3 s after the latest following move, a frame that is exactly a rect from an earlier request, with the size of the current target, is put back at the target before the next redraw. At most twice per move.
- Any other frame is a real move and drops the tile as before. A grab on the window, another monitor, maximize, fullscreen, a new tile or untile ends the rule.
- A frame that only has the wrong position never becomes `configuredFrame`.
- An app that opened maximized and answers an earlier tile request first: that frame is a tile, never the floating size.
  Accepted: if that app was silent for over 3 s through two changes and then also never answers the latest request, its tile is dropped and that frame becomes the floating size. The size saved before was only the maximized one.
- Accepted: with a keyboard move open, a slow app is asked to follow the taskbar, and an arrow key moves it before it answers. Its late answer still puts it at the tile, because Mutter applies it. The tile stays; the next arrow key ends it.

### Two monitors: ask for the new size before Mutter moves the window (halves too)
Taskbar left and then bottom: the half is now taller than the work area. When Mutter re-constrains windows it looks for the region where the most of the window's size fits, and a second monitor
that is tall enough wins. Both halves jumped there and lost their tile and old size. An older bug: the code before Rev 77 does it too. It depends on whether Andromeda's redraw step or Mutter's pass runs first.
- Right after the Shell sets its struts (`Main.layoutManager._updateRegions`), tiles whose rect changed are requested at their new rect. A window that was just moved is no longer in Mutter's queue, so it never jumps.
- Only the following part of `_syncTiles` runs there. Dropping a tile and putting a window back stay at the redraw.
- The rule never looks at another monitor, so a bar on one monitor only and monitors of different heights need nothing extra.
- Nothing pulls a window back to a monitor. When a monitor is unplugged, Mutter's move stays.
- Accepted: monitor and display scale changes run in Mutter's own order, as before.

### A window that can't get that small (halves too)
Following is not the user's choice, so it must not cost the tile.
- **Known minimum** (`minFrameSize`): where the minimum is larger than the new rect, the window grows toward the middle of the work area and keeps its outer edges.
  `tile.rect` is the exact rect, `tile.configuredFrame` and the request's rect are the grown one.
- **Unknown minimum**: when the 3 s run out after a size that doesn't match, the tile stays with `configuredFrame` set to the current frame. It is never set at the 1 s limit: a busy app draws a smaller frame first (Rev 76).
- Untile then still restores the size from before the snap, and the next work-area change starts again from the exact rect.
- This covers moves that follow the work area or the divider switch (`_moveHalf`). New tiles and overview snaps keep Rev 76's rules.
- **Accepted**: the window overlaps its neighbor by what it can't give up. A pair of halves stays a pair, and the divider stays at the split.

### Checks
Host tests (`tools/window-tiling-test.js`), with a fake Mutter push (same size, moved inside, before `workareas-changed`):
- all four quarters through bottom, left, right and back, and a thicker bar: exact rects with no gap or overlap, tile and floating kept, untile exact;
- one monitor changes and the other doesn't; a quarter beside a half with `split` 0.6; minimized, other desk;
- an answer after 1.2 s; two changes before the first answer, with answers to both or only the last; a silent app pushed twice still has its tile after 3 s; the same three for a half;
- a known minimum in a right and a bottom quarter; a refusal with no known minimum; the next change after each;
- a quarter moved by the user, then a work-area change: not touched. A tile changing to another side during a change.
- `testTileLimit`'s `_moveHalf` rows expect `configuredFrame` after the 3 s, and `testSlowWorkAreaMove` expects the second request at once.

Probe step `quarterWorkArea`, at scale 1, 1.6666667 and 2 with a second monitor: four real windows in quarters, taskbar bottom, left, right and bottom again.
At each stop: four exact rects, `getTile` unchanged. At the end: untile restores all four sizes. Plus one quarter minimized and one on another desk during a move,
two changes 0 to 400 ms apart (quarters and halves), a drag right after a change that stays where it was dropped, a client that blocks 1200 ms, a client stopped with SIGSTOP through two changes 1.5 s apart (quarter and half), a client with a minimum size, and lock and unlock without any quarter moving.

### Reproduction
2026-12-13, base 691cd79bd, probe `quarterWorkArea`, 2560x1600 at 1.667 with 1920x1080 as second monitor, floating size 360x260:

| Taskbar left, primary monitor | Frame (x, y, w, h) | Wanted | Tile | Floating size |
|---|---|---|---|---|
| top-left | 56, 36, 768, 434 | 56, 36, 740, 462 | lost | 768x434 |
| top-right | 768, 36, 768, 434 | 796, 36, 740, 462 | kept | kept |
| bottom-left | 56, 470, 768, 434 | 56, 498, 740, 462 | lost | 768x434 |
| bottom-right | 768, 470, 768, 434 | 796, 498, 740, 462 | kept | kept |

Left covers right by 56 px. Back at the bottom all four frames look right again, but untile leaves the two left windows at quarter size.
On the second monitor the same happens to the right quarters with the taskbar on the right. With "Always show Taskbar" off no quarter grows.
Minimized quarters and ones on another desk fail the same way; the half beside two quarters follows and they don't.
A quarter in a client that blocks 1200 ms loses its tile. A left half in that client keeps it, also with two changes 300 ms apart, because both fall inside the 1 s limit.
Lock and unlock move nothing.

First version of the fix (f8cf3b3ff), two quick changes, trace of the bottom-right quarter, times from the first request: +8 ms at x 740 as requested, +10 ms the second request and x 796, +18 ms back at x 740, +48 ms tile dropped.

### Results (2026-12-13, real shell, two monitors as above)
| `quarterWorkArea` | Scale | Runs | Pass | Fail |
|---|---|---|---|---|
| Before (eae51d32b) | 1.667 | 1 | 594 | 143, quarters and halves |
| Put-back only (5fedce486) | 1.667 | 1 | 519 | 18, all halves on the second monitor |
| With the resize before Mutter's pass | 1.667 | 4 | 555 in three runs, 546 in one | 0; in the 546 run one test window took over 5 s to open |
| | 1 and 2 | 1 each | 555 | 0 |

`overviewSnapSlow` passes 58 of 58 in each of its three runs. The hook costs about 1.4 µs with 40 windows and no tile (the loop's first check, measured in plain gjs).

## Rev 78 — A desk preview fades as one picture (user, 2026-12-13)
User: "for the virtual desk preview, why is the terminal fading in the preview and showing Brave when entering and exiting overview mode?"

Cause: the strip's opacity follows the overview's progress, and Clutter applies a container's opacity to each child separately. Two maximized windows on a desk then blend in its preview: at half way
the top one lets half of the one behind through.

- While the strip fades, each desk's preview shows what it shows at rest: the top window covers the ones behind it. Primary and secondary strips, opening, closing, and a swipe held part way.
- `_syncFlattening` sets `offscreen_redirect = AUTOMATIC_FOR_OPACITY` on each `WorkspaceThumbnail`, so the offscreen image exists only below full opacity. Disable puts back stock's 0. The preview at rest,
  its rounded corners and the strip's motion don't change.
- The held first frame (opacity 1/255) stays unflattened. Flattened, the first opening of a session moved its one long frame (about 0.4 s, 18 maximized windows) from before the motion to just after it.

### Checks
Host test `tools/desks-overview-test.js`. Probe `desksPreviewFade` at 1, 1.667 and 2, and with a second monitor: in a held swipe, hiding the window behind doesn't change the preview's pixels and hiding
the front one does. It also covers a swipe that takes over the held frame, a desk added mid-fade and animations off. `PROBE_MODE=overview-perf PERF_DESKS=6 PERF_MAXIMIZE=1` against the base: no slower first or longest frame,
and in the first opening no frame over 50 ms after the motion.

## Rev 79 — A desk switch ends once with animations off (2026-12-24, bug fix)
In the user's session on 12-23, two desk swipes each logged `Unmatched call to unblockWorkspaceUpdates()`, `Called enable_unredirect_for_display while unredirection is enabled` and a disposed `MonitorGroup`.
With animations off (Power Saver turns them off too) an ease ends inside the call that starts it, which stock's switch code doesn't expect:

- **Finished twice:** a released swipe's ease activates the new desk before it finishes the switch. `_redirect()` answers that activation and finished the same switch first.
- **Finished too early:** the primary monitor's ease destroys every monitor's group, so stock's loop went on with destroyed groups when another monitor came after it. Rev 74 sorted the primary last for swipes
  only, not for a shortcut with Desks off. `_redirect()` had the same problem when the swipe began on another monitor.

`workspaceWall.js` now sorts the primary last whenever a switch is prepared, ignores a finish for a switch that has already ended, and lets `_redirect()` finish on its last monitor.

Checks: probe `deskSwitchFinish` with a second monitor (shortcut, swipe from each monitor, a release exactly on the desk, another desk as animations turn off mid-slide,
the Workspace Wall feature off and on mid-slide; with Desks on and off).

## Rev 80 — The first swipe after login opens the overview properly (user, 2026-12-27, bug fix)
The user saw window cards too close to the desk previews the first time the overview opened after login.
Closing it once fixed the spacing for the rest of the session.

GNOME starts the overview adjustment at 1 (open). When Andromeda skips GNOME's startup animation, the hidden overview keeps that value.
The first swipe starts at 1, so the overview jumps open and the strip misses its 18 px raise. That leaves 2 px below the desk names instead of 20 px.

`desktopStartup.js` now sets the adjustment to 0 after hiding the overview.

Checks with probe `overviewFirstSwipe` cover finger tracking and the strip raise, including after a simulated skipped startup.
With the Andromeda Outline wallpaper set through `PROBE_KEYS`, the headless shell starts in the same order as a real login.

## Rev 81 — A new user starts with one desk (2026-12-31, bug fix)
New installs started with one or two desks by chance. The first time Desks turns on, it keeps the current workspace count, and GNOME's dynamic workspaces may or may not have added their empty spare by then.

On that first run only (nothing saved yet, dynamic workspaces on), Desks leaves out the last workspace unless it is active or has a window. Everyone else keeps their desks, empty ones too.

Checks: `desks-settings-test.js`, and probe `firstDeskCount` with one and two starting workspaces, an active second one, and an existing user's empty desks.

## Rev 82 — The desk strip sits centered above the card (user, 2027-01-01, bug fix)
The desk previews and names sat right under the top bar with the spare space below them (about 5 px above, 15 px below at 2560x1600, scale 1.667).
The cause was a fixed raise (`THUMBNAIL_EXTRA_RAISE` + `THUMBNAIL_LIFT`, Rev 17 and 19) that ignored where the card is.

On the primary monitor the strip now rests where these two gaps are equal (within 1 px):
- above: from the bottom of the top bar's highlights (the pills, centered in the bar) to the top of the active thumbnail's ring;
- below: from the bottom of the names to the top of the card's ring (`CARD_RING_OUTSET` above the card).

The card doesn't move: its geometry keeps the old raise as its tightest case. At least 8 px stays between names and card ring (Rev 68).
Shrunk thumbnails (many desks) are already centered in the full-size band, so the gaps stay equal. Secondary monitors are unchanged.
Known limit: when the card is at its highest allowed place, the 8 px below the names wins over equal gaps. With the compact bar at scale 2 on 2560x1600 that leaves 13 px above and 16 px below.
The slide-in and the app grid path use the same raise, so nothing jumps between states.
The probe checks both gaps at scale 1, 1.667 and 2 and with Large Text.
