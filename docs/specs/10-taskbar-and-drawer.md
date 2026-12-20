# 10 Taskbar and app drawer

Behavior reference: "Get started with your Googlebook" (0:35, 3:05). Both features are
optional (setup step "Desktop layout"). The stock option restores GNOME exactly.

**Revised 2026-11-01 (second revision, user decision): match the Googlebook one to one.** This
replaces the floating blurred pill and the mockup-based drawer. Modifications come later, on
top of this. Google's marks stay out: the launcher shows our own glyph instead of the "G", and
the search pill shows a search icon instead of the "G".

**Revised 2026-11-01 (fifth revision, user decisions):** *Rev 5* sections below override
everything before them: the taskbar loses its curved top corners (a flat 56 bar), the drawer
gets the Googlebook's dimming scrim and loses its shadow, and the app icon menu becomes GNOME's
stock app menu (desktop actions such as Brave's "New Incognito Window").

**Revised 2026-11-01 (sixth revision, user report on 2a5e40f):** see "*Rev 6* fixes" at the
end; it overrides anything above it.

**Revised 2026-11-01 (third revision, user decisions on top of the one-to-one version):**
blurred background, curved top corners, an "Always show Taskbar" switch with intelligent
autohide, and a taller drawer. The sections marked *Rev 3* below override the one-to-one text.

Token names below are Material roles from features/dynamicColor.js for the current scheme.
`panel` and `tile` are bubbleColors() (the QS panel and tile colors).

## Rev (2026-11-04)

- **No taskbar blur.** Remove the wallpaper clone, its background manager and blur effect.
  Keep the existing `surface` tint at **56%**, dynamic/light/dark colors, and the opaque
  `surfaceContainerLowest` surface when always-show is on and a window on that monitor is
  maximized. The existing flat 56 px shape stays (user confirmed); do not add corners.
  This overrides Rev 3's blurred background. Shared lock/login-screen blur stays unchanged.
- **App additions and removals animate their slots.** Pinning or a new running app grows its
  full 64 px slot from 0 while the button scales **0.6 → 1** and fades **0 → 255** over
  **250 ms, EASE_OUT_CUBIC**. Unpinning a stopped app or closing an unpinned app's last window
  reverses those values over **200 ms, EASE_IN_CUBIC**, then destroys the slot. Neighbors
  move with the slot width.
  A re-added app reverses its exit using the same actor. First build/startup, monitor/scale
  rebuilds, disabled animations and hidden/unmapped bars apply the final state immediately.
  Leaving the mapped state or disabling animations settles pending transitions; rebuild and
  disable stop transitions before destroying their actors. Drag reorder and running-state
  indicators keep their existing behavior.
- **Probe coverage:** recursively reject every taskbar `Shell.BlurEffect`; sample pin/unpin
  width, scale and opacity during motion, verify zero-width destruction and re-pin reuse,
  and verify immediate pin/unpin with animations off. Keep the Shell log checks for CRITICALs.

## Taskbar (persistent taskbar; replaces the dash)
- One bar per monitor, full width, flush with the bottom edge, **56 dp tall**. No margin, outline or shadow.
  With "Always show Taskbar" on (the default): `addChrome(bar, {affectsStruts: true,
  trackFullscreen: true})` as in part 1 (abcd0ad), so maximized windows end at the bar's top.
  Hidden in fullscreen; lock/unlock behavior as part 1 (geometry and struts stay, input off).
- *Rev 3* **Curved top corners**: TaskbarBackgroundRenderer draws two *inverted* (concave)
  corners of radius **16** (`persistent_taskbar_corner_radius`) sitting on the bar's top edge
  at the monitor's left and right ends: each is the 16×16 square directly above the bar's
  top-left (top-right) corner minus a circle of radius 16 centered on that square's
  top-inner corner, i.e. the bar's color sweeps up into the screen edge, so the area above
  the bar reads as a rounded rectangle. They are painted with the same background as the bar
  (blur + tint below, continuous with it), take **no input** (the input region and struts stay
  the 56-tall bar), and move/hide with the bar.
- *Rev 5* **No curved corners** (user decision, replaces the *Rev 3* corners above): the bar is
  a plain 56-tall full-width rectangle. Delete the two corner actors, TaskbarCornerEffect and
  its shared snippet, and CORNER_RADIUS. Everything that counted the 16 corner band now uses
  the bar alone: the autohide slide distance is the bar height (56), and the overlap rect is
  the bar's 56-tall rect (not "the bottom 72").
- *Rev 3* **Background, back to front**: (1) the wallpaper, blurred (sigma 30, BLUR_SIGMA in
  lib/roundedBlur.js), lined up with the wallpaper behind the bar; (2) a tint of `surface` at
  **72%** (neutral tone 6 in dark and 98 in light), following light/dark and dynamic color. Both are clipped to
  the bar + corner shape (no square blur behind the corners).
  **Blur cost rule** (as in the floating-pill revision, a6e35cd): blur the wallpaper only,
  never live stage content. Struts keep maximized windows out from behind the bar, so it looks
  right nearly all the time. Compute it once (Meta.BackgroundActor clone + Shell.BlurEffect in
  ACTOR mode, as a6e35cd did; reuse its SDF-mask idea for the corner shape, with shared
  Cogl snippets) and redo it only when the wallpaper, the monitors or the scale change. The
  probe must show 0 stage frames over 2 s idle with the bar up and no "Over 50 separate
  programs" warning. While autohide reveals the bar over a window, it still shows blurred
  wallpaper (accepted).
- *Rev 3* **Taskbar menu**: right-clicking (or pressing the menu key on) the bar anywhere
  except an app icon — its empty area, the divider or the launcher — opens a grouped menu
  (the app menu's style: `andromeda-desktop-menu` + addGroupedMenuShadow/roundMenuGroup),
  opening upward from the pointer's x at the bar's top, with one row: a switch
  **"Always show Taskbar"**
  bound to the new key `taskbar-always-show` (b, default true). Prefs gets the same row under
  "Googlebook taskbar". Only one taskbar menu (app or bar) is open at a time.
- *Rev 3* **Intelligent autohide** (switch off): the bar reserves **no struts** (maximized
  windows reach the bottom) and hides only when it would cover a window:
  - *Overlap*: a window on that monitor and the active workspace, shown (not minimized,
    `showing_on_its_workspace()`), not skip-taskbar, of type NORMAL, DIALOG or MODAL_DIALOG,
    whose frame rect intersects the bar's rect including the 16 corner band (the bottom 72).
    Re-check coalesced (one 100 ms timeout, not per signal) on window created/unmanaged,
    position/size changes, minimize, workspace switch, restack and monitor changes.
  - *Shown* when nothing overlaps, and always while: the overview or the app drawer is open, a
    taskbar menu or tooltip is open, a taskbar drag is in progress, the pointer is over the bar,
    or the bar has keyboard focus.
  - *Reveal*: pushing the pointer to the monitor's bottom edge shows it at once (a 1-px
    reactive edge strip per monitor, chrome, present only while that bar is hidden, hidden in
    fullscreen). *Hide*: 400 ms after the pointer leaves the bar (and nothing above keeps it),
    if a window overlaps.
  - Slide: the bar (with its corners) slides down by its full height + 16 and back up,
    **300 ms** (TASKBAR_STASH_DURATION), ease-out-cubic in, ease-in-cubic out. When hidden it
    takes no input: register it with `trackFullscreen: false` in this mode and own its
    visibility (visible = false after the slide out; stays hidden on a fullscreen monitor).
  - Flipping the switch rebuilds the bars (the struts change); no stale timeouts, edge strips
    or signal handlers survive a rebuild or disable().
  - Lock/unlock: unchanged (input off; the shield covers the bar).
  - Known, accepted (review of a6d706a): with monitors stacked vertically, the upper bar shows
    on the lower monitor during its 300 ms slide (nothing clips it to its monitor). A clip
    would also have to keep the corners; not worth it for a 300 ms glimpse.
- Row centered horizontally on the monitor, vertically centered:
  launcher · divider · app icons.
- **Launcher (all-apps button)**: slot 68×48. Inside it a 62×36 pill, radius 18, centered,
  filled `surfaceContainerHighest`; while the drawer is open ("activated") filled `primary`.
  Centered 24×24 glyph in `onSurfaceVariant`, `onPrimary` while open. The Googlebook glyph is
  Google's G; ours stays our own mark (the current ring, scaled to fit the 24 box).
  Hover/pressed: `onSurface` at 8/12% layered over the pill's fill.
- **Divider**: a vertical line 3 wide × 21 tall with round caps and `outline` fill. Measured spacing: the launcher pill's right edge to the
  line's center is 24; the line's center to the first app icon's visible left edge is 28.
- **App icons**: icon drawn at 40 (44 × 0.92) inside a 48×48 button. Side margins are 8 dp each (12 − (48 − 40) / 2), for 64 dp
  between centers. ~~Hover/pressed uses `onSurface` at 8/12% on the 48×48 button, radius 8.~~ No fill since spec 130.
- **Running indicator**: a line 12×2, radius 1, centered, 4 below the icon's bottom edge,
  `tertiary`. An app whose windows are all minimized shows a 6×2 line in `outline` instead.
  There is no separate focused-app style (drop part 1's 12-wide focused dot).
- **Hover tooltip**: background `surfaceContainer`, text `onSurface`
  14px, padding 8 top/bottom and 16 left/right, fully rounded (radius 28), with a 10×10 arrow pointing down at the icon's center. The
  arrow's tip sits 4 above the bar's top edge. Fades in over 15 ms.
- Drag-to-reorder, click/middle-click behavior: unchanged from part 1.
- *Rev 5* **App icon menu = GNOME's app menu** (user request: right-clicking Brave must offer
  its "New Window" / "New Incognito Window" like stock GNOME). Replace part 1's hand-built
  New window / Pin / Close menu with the stock `AppMenu` (resource:///org/gnome/shell/ui/
  appMenu.js), created the way the dash's AppIcon.popupMenu() does: `new AppMenu(button,
  St.Side.BOTTOM, {favoritesSection: true, showSingleWindows: true})`, `setApp(app)`, added to
  `Main.uiGroup` and the bar's menuManager. So it lists, as stock: open windows, New Window,
  the .desktop actions, the GPU launch item, Pin/Unpin, App Details, Quit, each with stock
  visibility rules. Our only text change: "Pin to Dash" reads **"Pin to Taskbar"** (subclass
  and override `_updateFavoriteItem`, call super, then fix the label; "Unpin" stays).
  Keep our look: `andromeda-desktop-menu` + `andromeda-taskbar-menu`, addGroupedMenuShadow,
  width **248** (the desktop menu's), and the grouped cards: every run of visible items
  between visible separators (items inside PopupMenuSections count as part of the run,
  flattened in order) is one roundMenuGroup, separated from the previous group by the 8 gap;
  separators themselves draw nothing (the desktop menu's `andromeda-desktop-menu-separator`).
  Regroup on every open and whenever the windows section or item visibility changes while
  open. Keep the existing behavior around it: the tooltip hides, only one taskbar menu is
  open at a time, the bar stays shown while it is open (`menuOpen`), menus close on rebuild,
  drag and disable, and the menu is destroyed with its button.
- *Rev 4* **Minimize goes to the taskbar** (user request 2026-11-01): GNOME's minimize effect
  (windowManager.js `_minimizeWindow`/`_unminimizeWindow`) flies a window to
  `meta_window.get_icon_geometry()` and only falls back to the monitor's top-left corner when
  none is set. Give every taskbar app's windows an icon geometry: the app button's 48×48 rect
  in stage coordinates on the bar of the monitor the window is on (falling back to the primary
  monitor's bar), via `window.set_icon_geometry(Mtk.Rectangle)`. With autohide, use the bar's
  shown (resting) position even while it is hidden. Keep it current ahead of time, not at
  minimize time: after app sync, bar rebuild, row re-centering, window moves between monitors
  and new windows, coalesced into one Meta later (never from allocation signals). Windows of
  apps without a button keep GNOME's default. On disable/rebuild, clear the geometry
  (`set_icon_geometry(null)`) for windows we set it on. Unminimizing then also grows from the
  icon (stock behavior once the geometry exists).
- *Rev 4* **App bounce** (TaskbarRunningAppStateAnimationController.startAppBounceAnimation;
  dimens taskbar_app_translate_y_spring 4, taskbar_line_indicator_width_spring 20). Runs when
  an app goes running → minimized (all its windows minimized), minimized → running, and when a
  non-pinned app's icon first appears running. Direction: **down 4** toward minimized, **up 4**
  otherwise. The icon (and its line) translate; the button's hover fill does not move.
  - Phase 1, SPRING_NO_BOUNCY (stiffness 3800, damping ratio 1): translation 0 → ±4. Going to
    minimized, the line also widens from its current width to 20.
  - Phase 2, SPRING_MEDIUM_BOUNCY (stiffness 400, damping ratio 0.5): translation ±4 → 0 with
    the spring's overshoot; line width from (20 when minimizing, else the current width) to the
    new state's width (6 minimized, 12 running). The line color moves to the new state's color
    (tertiary / outline) with SPRING_NO_BOUNCY.
  - Model the springs analytically (unit mass; ω0 = √stiffness; critically damped for phase 1,
    underdamped for phase 2) and play them as a Clutter.KeyframeTransition sampled at ~16 ms,
    or a Clutter.Timeline whose new-frame sets the values. Never `set_progress_func` (GNOME 51
    ignores its result). End each phase when |x − target| < 0.5 px and velocity is small.
  - A new state change cancels a running bounce and applies the end state at once, then starts
    the new one (Android's updateRunningState). Other running-state changes keep the existing
    instant line update. With autohide hidden, the bounce still runs (it's what the user sees
    when the bar is revealed). Time the minimize bounce to start when the state flips (GNOME's
    minimize effect is 250 ms; the icon dips as the window lands).
- Hide GNOME's dash in the overview while enabled (unchanged).

## App drawer (replaces the app grid on Super)
Public Launcher3 references for the [slide-in drawer](https://android.googlesource.com/platform/packages/apps/Launcher3/+/b028f58a39d8d045a794f5fbd10db734586df43e/quickstep/src/com/android/launcher3/taskbar/allapps/TaskbarAllAppsSlideInView.java)
and [apps container](https://android.googlesource.com/platform/packages/apps/Launcher3/+/4c0995867129533dc163222fad4982ed6d37a25e/src/com/android/launcher3/allapps/ActivityAllAppsContainerView.java).

### Rev (2026-11-04): card-edge Material scrollbar

- The grid/results scroll view spans the sheet's full width with overlay scrollbars. Move
  the 24 px horizontal padding from the sheet to the scrolled content; keep the search pill
  28 px from each side and all grid/result positions and widths unchanged.
- Thumb: **4 px** wide, **2 px** radius (fully rounded), minimum height **48 px**, no
  trough. Color: dynamic **onSurfaceVariant at 38%** idle, **60%** on hover/drag. These are
  **M3 defaults**, using the user-specified fallback.
- The thumb's right edge is **4 px** inside the card. Scrollbar padding adds 4 px at each
  vertical end; the existing 24 px sheet bottom padding keeps it inside the 28 px corners.
  Only the drawer and Quick Insert results opt into `.andromeda-card-scroll`. GNOME 51's
  thumb/trough selectors are `StScrollBar > .vhandle` / `StBin#trough`; its thumb minimum
  uses the scrollbar's `min-size` property, rather than the thumb's CSS minimum height.
- Probe both grid and search results after a painted frame: overlay mode, scrollbar within
  6 px of the card's right edge, 4 px thumb/inset and 48 px minimum, and unchanged content x
  and width when the automatic scrollbar appears (original content inset remains 24 px).

- **Floating sheet**: center horizontally on the monitor. Anchor its bottom **8 dp**
  above the taskbar, **64 dp** above the monitor bottom.
- Width **684** = 24 + 6 × 96 + 5 × 12 + 24 (6 columns, cell 96, gutter 12, side padding 24).
- Height is min(**1280 dp**, **¾** of monitor height), with **8 dp** clearance below the
  work area's top. Rev 3 raises the reference **⅔** ratio at the user's request. With
  autohide the bottom anchor stays **64 dp** above the monitor bottom. The grid scrolls
  on overflow and leaves free space below the last row when it fits.

- Corners: radius 28 on all four. Use the Quick Settings `panel` color
  (secondary tone 80 in light, 20 in dark for the flat drawer reference).
- *Rev 5* **No shadow** (replaces "keep the popups' soft shadow"): remove addSoftShadow from the
  sheet. Checked in the 4K "first impressions" clip: the wallpaper is flat right up to the
  sheet's edge.
- *Rev 5* **Scrim.** Use **black 32%** (#52000000) in light and **black 64%**
  (#a3000000) in dark. In the clip, everything behind the sheet is multiplied by ~0.68
  and stays sharp. The sheet is one flat color. The taskbar stays undimmed.
  - A plain St.Widget in the drawer's actor, below the sheet, covering the drawer's monitor
    except the taskbar's rect on that monitor (when the taskbar feature is on; the bar is
    forced shown while the drawer is open). Top bar and windows are dimmed; other monitors
    are not. Color by light/dark from the same `_syncStyle` switch as the sheet.
  - Its opacity follows the open/close animation (0 → 1 over the 300 ms open, 1 → 0 over the
    250 ms close, same timeline and curve as the sheet; instant when animations are off).
  - Clicking it closes the drawer like any click outside the sheet does now. No blur effect:
    nothing that repaints per frame, so 0 idle stage frames while the drawer is open.
- **Search pill**: 52 tall (search_box_height), fully rounded, fill `tile`
  (qsbFillColorThemedAllApps = customColorSurfaceEffect1), 28 from the sheet's left and right
  edges, its top 40 below the sheet's top (measured). A 48×48 icon slot 4 from the pill's left
  edge holds a 24 search icon in `onSurfaceVariant` (Googlebook: the G). Text 20px
  (search_input_text_size), placeholder **"Search web and more"** (allapps_toast_hint) in
  `onSurfaceVariant`, typed text `onSurface`. No microphone.
- **Grid**: first row starts 28 below the search pill. 6 columns, cell 96 wide, column gutter
  12, side padding 24; rows 110 apart (measured). Each cell: icon 48, drawn as-is (no chip or
  circle behind it), label 4 below the icon, 12px, weight 500, `onSurface`, centered, at most
  2 lines, ellipsized. All installed apps, alphabetical. Hover/pressed/focus: unchanged from
  part 2.
- Opens by sliding up from just below its resting place while fading in, 300 ms; closes the
  reverse in 250 ms (config_allAppsOpenDurationDesktop / CloseDurationDesktop).
- Typing switches the sheet's body to results grouped like the launcher (unchanged from part
  2: section titles 13 bold; rows 64 for apps/files, 56 for actions; outer 20 / inner 4, gap 1):
  Apps, Settings, Files, "Search in" (Search the web → default browser;
  Search in Files; Search in Settings). GNOME's own search providers. No web suggestions.
- **Search matching** (DefaultAppSearchAlgorithm + StringMatcherUtility; the part-2 version
  used GNOME's AppSystem search, which also matches keywords, descriptions and executables,
  so "f" listed Weather, Tweaks, Contacts and every Settings panel):
  - Apps match on their **display name only**, at the start of a word: position 0, after a
    space or punctuation, at a lower→upper camelCase step, or at a letter↔digit step.
    Case- and accent-insensitive (collator strength PRIMARY: fold with
    `GLib.utf8_normalize(s, -1, GLib.NormalizeMode.ALL)`, strip combining marks, lowercase).
    For a Han-script query, match anywhere in the name.
  - At most **5** apps (the launcher's cap). Order: exact name, then name starts with the
    query, then another word starts with it; ties alphabetical.
  - Ours, not the launcher's: when the query is 3+ characters and fewer than 5 apps matched
    by name, fill the remaining slots with keyword/generic-name matches, ranked after them.
  - Settings panels are their own section "Settings" (not mixed into Apps), same name
    matching, at most 3; panel keywords count only for 3+ character queries.
  - Files: at most 3 rows (already the case in part 2).
- **Results never squash**: each row keeps its height (64 apps/files/settings, 56 actions).
  The results body scrolls inside the fixed-height sheet, with the search pill pinned above it.
- Super opens/closes it; the overview stays reachable by the touchpad gesture and Super+S.
  Super+Tab stays GNOME's app switcher (not rebound).

## *Rev 6* fixes (user report 2026-11-01 on 2a5e40f)

1. **Running apps keep their place.** `Shell.AppSystem.get_running()` sorts by "has a
   non-minimized window" and then by last user time, so minimizing (or just focusing) a window
   moved a non-pinned running app along the bar. The taskbar keeps its own order instead:
   pinned apps in favorites order, then running non-pinned apps in the order they started
   running (first seen running by the feature; at enable/rebuild, seed from `get_running()`
   once). An app that stops running leaves the list; if it starts again it goes to the end.
   Taskbar, launcher and Files pinning, unpinning and reordering update the stored `favorite-apps` list
   in one write. Missing apps and apps hidden by parental controls keep their stored pins.
   A pin goes directly before the next visible favorite or directly after the last one.
   Undo applies to the current list, preserving other entries and restoring an unpinned app to its
   original slot when its neighbors are still there. Minimize, unminimize, focus and workspace
   switches never change the order.
2. **Lighter drawer scrim.** The user asked to reduce the earlier **64%** dark / **32%**
   light scrim. Use **black 32%** in dark and **black 20%** in light.
3. **No overview at login when the taskbar is on.** GNOME 51 opens the overview after login
   because `layoutManager._prepareStartupAnimation`/`_startupAnimationSession` check
   `Main.sessionMode.hasOverview`. When the taskbar feature is enabled while
   `Main.layoutManager._startingUp` is true: save `Main.sessionMode.hasOverview`, set it to
   false, and restore the saved value on the layout manager's `startup-complete` (and in
   disable() if startup never completed). GNOME then plays its plain desktop startup (the UI
   zooms in from 0.75 and fades in) and lands on the desktop. Do nothing when enabled after
   startup.
4. **Taskbar slides up at login and down at logout** (300 ms, the autohide slide's
   distance, curves and TASKBAR_STASH_DURATION; instant when animations are off):
   - *Login*: bars created while `_startingUp` start slid out (translation = stash distance,
     no input) and slide up when `startup-complete` fires, into whatever state autohide
     wants (with autohide on and a window overlapping, they stay hidden). Struts are
     unaffected (always-show bars reserve their space from the start).
   - *Logout/shutdown/restart*: when the end-session dialog confirms (patch the instance
     method `Main.endSessionDialog._confirm`, call the original, restore it in disable(); the
     auto-confirm timer goes through the same method), every bar slides down and stays down
     (no reveal edge, autohide stops re-showing it). If the dialog is canceled after a
     confirm is impossible in stock, so no undo path is needed beyond disable()/rebuild,
     which restore normal behavior.
5. **Two-finger swipe opens the drawer, following the fingers.** With the pointer over the
   desktop (the background, not a window) or over a taskbar, a two-finger touchpad scroll
   upward pulls the drawer open in step with the fingers; releasing settles it open or
   closed.
   - Input: `scroll-event`s with direction SMOOTH and scroll source FINGER (or a touchpad
     device), as GNOME's ScrollGesture (ui/swipeTracker.js) reads them. Do **not**
     instantiate SwipeTracker: it also installs a stage-wide 3-finger TouchpadSwipeGesture
     and a PanGesture that would fight GNOME's overview and workspace gestures. Listen on
     each taskbar and on the desktop background (find which actor receives scroll events
     over the bare desktop with the probe; e.g. the background actors in
     `Main.layoutManager._backgroundGroup` or that group itself).
   - Direction is the fingers' direction regardless of natural scrolling: finger dy = the
     event's dy, negated when `event.get_scroll_flags() & Clutter.ScrollFlags.INVERTED`;
     fingers up = finger dy < 0. A gesture begins only if its first non-zero deltas are
     upward and mostly vertical (|dy| > |dx|); otherwise the whole scroll sequence is
     ignored (propagated) until its finish event (dx = dy = 0, or
     `get_scroll_finish_flags()` set).
   - Only when the drawer is closed and not animating, the overview is hidden, the session
     mode is `user`, `Main.actionMode` is NORMAL and there is no modal grab.
   - Progress p ∈ [0, 1] follows the fingers 1:1 in logical px, with the sheet's travel as
     the distance: travel = sheet height + 64 (the sheet's bottom margin). Fingers moving
     back down lower p (clamped at 0).
   - Look while tracking: the sheet starts fully below its resting place and rises:
     `translation_y = (1 − p) × travel`; sheet opacity 255 (no fade while tracking); scrim
     opacity = p × 255; the sheet is clipped so nothing of it draws over the taskbar (below
     the bar's top on that monitor) while it is below its resting place. The search entry
     gets no focus and there is no modal grab during tracking: pushModal would redirect the
     scroll events away from the actor that is tracking them.
   - Release (the finish event): open if p > 0.5 or the last ~100 ms of finger motion is an
     upward flick faster than 0.4 px/ms; close if it is a downward flick of the same speed;
     otherwise by p. Settle from the current position with ease-out-cubic over
     `remaining fraction × 300 ms` (open) or `× 250 ms` (close), min 100 ms. On settling
     open, run the normal open path's side effects (pushModal, launcher expanded, entry
     focus, search reset, tooltip/menus closed, overview hidden) without restarting the
     animation; on settling closed, hide the actor as close(false) does. Remove the clip
     when settled.
   - Opens on the monitor the gesture happened on. Any open()/close()/disable()/monitor
     change during tracking or settling cancels the gesture cleanly (no stale timeline,
     clip or half-visible sheet).
   - The click/Super open and close animations are unchanged.
6. **App icon menu groups.** GNOME 51's AppMenu puts a separator between Pin/Unpin, App
   Details and Quit, so the *Rev 5* rule made five single-item pills (screenshot
   2026-11-01), and the 50 no-icon indent left every label floating right with no icons in
   the menu. Instead:
   - Ignore the stock separators for grouping. Three groups, each skipped when empty:
     (a) the open windows section, (b) New Window, the .desktop actions and the GPU item,
     (c) Pin/Unpin (or "Pin to Taskbar"), App Details, Quit and any item another extension
     adds after them. Inside a group: gap 2, corners 20 on the group's outer ends and 4
     between items. Between groups: gap 8. Separators draw nothing.
   - Indent: when no visible item in the menu has an icon, items use padding 0 20 with no
     50 indent; when any visible item has an icon, keep the current rule (icons 24 box,
     icon-less items indented 50 so labels line up).
   - Regroup triggers are unchanged (every open, windows-section rebuilds, visibility
     changes while open).

## *Rev 7* fixes (user report 2026-11-01 on 15056ad)

1. **The overview still opens at login.** Rev 6 item 3 only works when Andromeda's enable()
   runs before `layoutManager._prepareStartupAnimation()` reads `sessionMode.hasOverview`.
   On the user's machine it doesn't: the extension manager imports every installed extension
   before it enables any, and the background loads first, so by the time the taskbar enables,
   `Main.overview.runStartupAnimation()` may already be running (journal of 15:43 on 15056ad:
   the overview came up). Keep the Rev 6 hasOverview override (it still covers the early
   case) and add:
   - In enable(), while `Main.layoutManager._startingUp`: if the overview is already showing
     (`Main.overview.visibleTarget`, i.e. `runStartupAnimation()` has set it), call
     `Main.overview.hide()` right away. overview.js `runStartupAnimation()` returns early when
     the state is no longer SHOWING, and `_hideDone()` resets the panel style it set.
   - Also on the overview's `showing` signal while `_startingUp` (enable() landed between
     `_prepareStartupAnimation()` and `_startupAnimationSession()`): hide it the same way.
     Disconnect that handler on `startup-complete` and in disable().
   - Do nothing when enabled after startup, and never hide an overview the user opened
     (after `startup-complete` the user is the only one who can open it).
   - Probe: a late-enable check. With `PROBE_LATE_ENABLE=1`, runprobe.sh leaves andromeda
     out of `enabled-extensions`, and the probe extension enables it
     (`Main.extensionManager.enableExtension('andromeda@kent')`) from the overview's first
     `showing` during startup. After `startup-complete` the checks are: the overview is
     hidden (`!Main.overview.visible`), `Main.sessionMode.hasOverview` is restored to true,
     `Main.panel.style` is null, and Super+S still opens the overview. The normal run must
     also still land on the desktop.
2. **Two-finger swipe down closes the drawer, following the fingers** (the inverse of Rev 6
   item 5; the Googlebook launcher sheet closes the same way):
   - While the drawer is open and settled (not animating, not tracking), a two-finger touchpad
     scroll sequence (same input rules as Rev 6 item 5) whose first non-zero deltas are
     downward (finger dy > 0) and mostly vertical begins a close gesture if the pointer is
     over the scrim (outside the sheet) or over the sheet while the scroller under it is
     at its top (`vadjustment.value <= 0`; the apps list, or the search results when a
     query is shown). Otherwise the sequence goes to the scroller unchanged, as now. Catch it
     before the St.ScrollView sees it: `captured-event` on the drawer actor, scroll events
     only. Scroll events reach the drawer through its modal grab even over the taskbar.
   - Tracking: p starts at 1 and falls as the fingers move down, 1:1 in logical px over the
     same travel (sheet height + 64), clamped to [0, 1]; fingers moving back up raise it.
     Same look as opening (`translation_y = (1 − p) × travel`, scrim opacity p × 255, the
     taskbar clip). The modal grab and key focus stay while tracking.
   - Release: close if p < 0.5 or the last ~100 ms is a downward flick faster than
     0.4 px/ms; stay open on an upward flick of that speed; otherwise by p. Settle with
     ease-out-cubic over `remaining × 250 ms` (close) / `× 300 ms` (open), min 100 ms.
     Settling closed runs close(false)'s side effects (pop the modal, launcher collapsed,
     search canceled, actor hidden); settling open leaves the drawer exactly as before the
     gesture (focus, search text, scroll position). Remove the clip when settled.
   - The open gesture's cancellation rules apply: open()/close()/disable()/monitor change
     during tracking or settling cancel it cleanly.
   - Probe: synthesize the downward sequence (as the open-swipe checks do) and check the
     drawer closes past half, snaps back open below half, that a downward sequence over a
     scrolled-down apps list scrolls the list instead, and no stale clip/timeline remains.

## *Rev 8* Googlebook minimize effect (user request 2026-11-02)

Replace GNOME's minimize animation (400 ms EASE_OUT_EXPO fly-and-fade into the icon geometry)
with a minimize effect that targets the top center of the taskbar icon. Apply it
while the taskbar is enabled and animations are on (`St.Settings.enable_animations`
and reduced motion is off). In other cases use the stock effect. Unminimize keeps
GNOME's animation from the icon geometry set by Rev 4.

- **Toward the taskbar icon** (the window has the icon geometry rev 4 set; any NORMAL,
  DIALOG or MODAL_DIALOG window, maximized ones included): full opacity throughout,
  **250 ms**. Pivot (0, 0). Scale 1 → **0.2**, linear in time (Android interpolates the scale
  with the raw animated fraction). Position (the actor's x, y) from its current top-left to
  `(P.x − 0.2·w/2, P.y − 0.2·h − 10)`, where P = (icon geometry center x, icon geometry top)
  and w, h the actor's size: the shrunken window's bottom-center ends 10 above the icon's top
  edge. Position curve **EMPHASIZED_ACCELERATE** = cubic-bezier(0.3, 0, 0.8, 0.15) (use
  `Clutter.PropertyTransition` + `set_cubic_bezier_progress`; never `set_progress_func`).
- **No icon** (a window of an app without a taskbar button, while the taskbar is enabled):
  Use **200 ms**, scale 1 → **0.97** linear,
  position to `(x + 0.03·w/2, y + 0.03·h/2 + 12)` with STANDARD_ACCELERATE =
  cubic-bezier(0.3, 0, 1, 1), and opacity 255 → 0 over the first **100 ms**, linear.
- **Hook**: the stock handler is connected with a bound function
  (`this._shellwm.connect('minimize', this._minimizeWindow.bind(this))`), so patching the
  method does nothing. In enable(): find that handler on `global.window_manager`
  (`GObject.signal_handler_find(..., {signalId: 'minimize'})`, the first match is the
  stock one; check the id is non-zero), `GObject.signal_handler_block` it and connect our own
  `minimize` handler; in disable(): disconnect ours, unblock the stock one. Our handler runs
  the stock `Main.wm._minimizeWindow(shellwm, actor)` for every case we don't animate. For
  ours, mirror the stock bookkeeping so kill-window-effects, destroy and unminimize still
  work: `Main.wm._shouldAnimateActor(actor, types)` gate (else `completed_minimize`),
  `actor.set_scale(1, 1)`, `Main.wm._minimizing.add(actor)`, run the transitions, and finish
  through `Main.wm._minimizeWindowDone(shellwm, actor)` (it removes transitions and resets
  scale, opacity and pivot) exactly once, when the longest transition stops (completed or
  removed).
- The rev 4 app bounce still starts when the running state flips; with 250 ms it lands as the
  window reaches the icon.
- Probe: minimize the libadwaita test window with the taskbar on; sample the actor at ~125 ms
  (scale between 0.5 and 0.7, opacity 255, moving toward the icon) and after 300 ms
  (`completed_minimize` happened, actor scale reset to 1); with a window whose app has no
  button, opacity is 0 by ~110 ms; with the taskbar disabled, the stock handler runs. After
  disable(), the stock handler is unblocked (minimize again: stock 400 ms effect).

## *Rev 9* Minimize follows the Googlebook path (user report 2026-11-02)

The user says rev 8 "takes the wrong path / is too fast" compared with the Googlebook. The
minimize duration is **250 ms**. Keep full opacity, offset **−10 dp**, scale **0.2**
and EMPHASIZED_ACCELERATE for position `(P.x − 0.2·w/2, P.y − 0.2·h − 10)`.
Scale uses the raw fraction.

- **w, h and the start point are the window's frame rect** (the leash on Android is the window
  bounds, no shadow). A GNOME window actor is larger than its frame (client-side shadows,
  invisible borders): compute the path for the frame rect and convert it to actor
  coordinates (actor position = frame position − (frame − buffer) offset, scaled with the
  same 0.2 about the actor's own origin), so the *visible* window's bottom-center lands 10
  above the icon top. Check maximized and floating libadwaita windows and an X11/SSD one.
- **The icon branch must actually run**: log (debug only) which branch ran and why. Confirm
  `get_icon_geometry()` is set for every window with a taskbar button (pinned and unpinned
  apps, several windows of one app, windows on another monitor) at the moment `minimize`
  fires. If it's missing, the 200 ms fade (no-icon) branch runs and looks "too fast" — that
  is the likely bug. Make the rev 4 geometry update happen before minimize (e.g. refresh it
  for the window in our handler from the button's current allocation if stale).
- Duration scaling: 250 ms is in GNOME's time base; don't apply `St.Settings.slow_down_factor`
  twice, and don't start the transition before the actor has painted its last frame (start
  on the next `after-paint` if the first frame would otherwise be skipped; see the
  first-frame skip note in AGENTS/memory).
- Probe: record `PROBE_MODE=motion` filmstrips of minimizing a floating and a maximized test
  window; at each frame the visible frame rect's bottom-center lies on the straight-line path
  eased by EMPHASIZED_ACCELERATE toward (icon center x, icon top − 10), scale = 1 − 0.8·t,
  opacity 255, ending at 250 ms ± one frame. Assert the icon branch ran for a window with a
  button (pinned and unpinned).

## Rev (2026-11-04)

The Googlebook app drawer requires both `app-drawer-enabled` and `taskbar-enabled`.
Turning the taskbar off leaves the drawer preference saved but disables its feature and
makes its preferences row insensitive. Super, Show Apps and Super+A use GNOME's overview
and app grid. Googlebook desks/overview remains independently available (spec 12).

## *Rev 10* Drawer geometry and motion (user report 2026-11-05)

The user asked to revisit how the app drawer opens, scrolls and closes. The table records
this revision's behavior. Later revisions update the geometry, search rows and motion.

| Area | Behavior |
|---|---|
| Sheet | Bottom-centered on the opening monitor, **64 dp** above its bottom (**56 dp** taskbar plus **8 dp** gap). Height is the minimum of **1280 dp**, **3/4** of monitor height and available work area with **8 dp** top clearance. Reference height is **2/3** of the display, capped at **1280 dp**. Use a **28 dp** corner radius (reference fallback **26 dp**) and the dynamic panel color. |
| Grid width | **6** columns, **8** at **2400 dp**. Use **96 dp** nominal cells, **12 dp** gutter and **24 dp** side padding less half a gutter per side. Sheet widths are **672 / 888 dp**. Distribute **636 / 852 dp** evenly across cells of **106 / 106.5 dp**. Row pitch is **108 dp** including the vertical gutter. |
| Grid content | Alphabetical, with NoDisplay and parental-control filtering. Center each **48 dp** icon and its reserved **2-line** label block, with **4 dp** separation and **7 dp** horizontal text padding. Use **12 sp**, weight **500**, onSurface and ellipsis with the installed font and app icons. |
| Opening and closing | **300 ms** open, **100 ms** ordinary close. The emphasized path's two cubics meet at **(1/6, 0.4)**. Translate the opaque sheet by one monitor height, clipped at rest. Scrim alpha tracks `1 − translationShift` and dims only the opening monitor above the taskbar, **20%** light / **32%** dark. Start opening after the first paint. |
| Two-finger gestures | Keep open/close tracking and use sheet height plus **64 dp** as the travel distance. Settle with **300 / 250 ms** bases and a **100 ms** minimum. The gesture clip replaces the resting clip during motion. |
| Search pill | **63 dp** slot starting **36 dp** from the top, painted from **42 dp** with a **51 dp** height and **6 dp** top/bottom insets. Side inset is side padding plus half the difference between a cell and normalized **48 dp** icon width, about **49 dp** on the six-column scale-1 sheet. Use tile fill, **20 sp** onSurface text and onSurfaceVariant hint. A **24 dp** search glyph sits in a **48 dp** target at **4 dp** start inset. The focusable clear action uses a **52 dp** target, clears the query and refocuses search. |
| Scroll | Grid starts at **135 dp** (slot bottom **99 dp** plus **36 dp**), with **0 dp** extra bottom padding. The search area is pinned and opaque. The grid uses alphabetical fast scrolling with a **52 dp** thumb, **6 / 8 dp** track and **8 / 10 dp** thumb at rest/active. Use primary for the thumb and onSurface at **30/255** for the track. Thumb right inset is **4 dp** at rest and **3 dp** active. Reference touch target is **58 dp** with **−26 dp** end margin. Width changes over **150 ms**. Letter popup is **58×48 dp**, with **24 sp** text, **10 dp** horizontal padding and **200 / 150 ms** fade in/out. Search results scroll with the fast scroller hidden. |
| Search results | Apps fill one row of normal icon cells, up to **5**. Section titles are **18 sp** medium, with **12 / 2 / 4 dp** top/bottom/start padding. Small results use **64 dp** rows, **40 dp** icons, **8 dp** inset and gap, and **16 / 14 sp** inline text. Group radii are **20 / 4 dp**, with **1 dp** separation. Provider actions use **56 dp** rows. Collapse/reveal over **300 ms** with deceleration factor **1.7**, staggered rows and delayed grid alpha over **0.8 to 1** progress. |
| Matching | Dispatch local app search on every edit. Keep **150 ms** remote-provider debounce/cancellation, accent/case folding and exact/prefix/word-start ranking. Keyword/generic fill begins at **3** characters. Show up to **5** apps, **3** Settings and **3** Files results. |
| Keyboard and dismissal | Focus search on open. Enter in empty search does nothing, Enter with a query activates the first result, and Enter on an app launches it. Escape clears first, then closes. Down enters results and can leave the app row. Up from search stays there. Tab/Shift+Tab cycle through results and the clear control. Grid arrows honor RTL and stop at the ends. Click outside or press Super to close. The drawer keeps the Andromeda ring glyph and requires the taskbar. |
| Launcher pill | **68×40 dp** pill with **20 dp** radius in a **68×48 dp** slot, with **4 dp** top/bottom inset. Use surfaceContainerHighest at rest and primary while open. The **40 dp** divider slot keeps **24 dp** from the pill edge to divider center and **28 dp** from the center to the first icon edge. See spec 24 for later revisions. |

The revision's offline checks covered grid and sheet geometry, opaque slides, scrim
progress, **300/100 ms** motion, search transition and alpha, Escape/Tab/empty Enter,
and touch fast-scroll selection/grab release. ESLint **9.17.0**, import checking,
the St stylesheet parse and strict schema dry-run passed. Taskbar CSS checks covered
both themes, **8%** tint, **0.94** alpha, tinted solid color and the unlifted launcher fill.
Shell checks remaining at the time were painting, baselines, grabs, search transitions,
fast scrolling, monitor and scale changes, frame timings and enable/disable logs.

## *Rev 11* Scrollbar stays on the card; every icon on a white circle (user report 2026-11-05)
Reference: "Get started with your Googlebook" video at 38 s.
- **Fast scroller** (`DrawerFastScroller.configure`): today the track runs to the sheet's bottom and through its radius
  28 corner, and its right edge is about 5 px from the card edge. The whole track and thumb, active (widened) state
  included, must stay on the card's straight right edge: bottom ends **28** above the sheet's bottom, top stays at 14,
  the thumb's right edge is **8** inside the card. The letter popup moves with it. Touch target unchanged.
- **Icon circles**: shared rules in spec 24 Rev 6. Drawer circle **44** (48 × 0.92, the normalized size already used for
  the search inset) centered in the existing 48 slot, in the grid, search results and drag actor. Label positions
  don't move.

## *Rev 12* Right-click menu and strict alphabetical order (user request 2026-11-06)
- **Right click**: secondary click, long press where stock has it, and the Menu key or Shift+F10 on a drawer app (grid and search results) opens GNOME's stock app menu, the same one the taskbar uses (`TaskbarAppMenu` from `features/taskbar.js` built on `ui/appMenu.js`, `favoritesSection: true`, `showSingleWindows: true`, same style classes and shadow; export and share it rather than copying it). Anchored to the app button, side chosen by the menu's own logic, above the drawer's sheet and scrim.
  The drawer stays open while the menu is open: a click outside the menu closes only the menu, Esc closes only the menu. Activating an item that launches or focuses an app, or opens a window, closes the drawer afterwards; Pin/Unpin leaves it open and the taskbar updates. Menu destroyed after the next paint, as taskbar menus are (`destroyMenuAfterPaint`), with the button or at drawer teardown. Opening a menu cancels a press-drag; a drag can't start while it is open; a left click still launches. Close any open menu when the drawer closes.
- **Sorting**: `GLib.utf8_collate` ignores spaces, giving "File Roller, Files, File Shredder" and "Eyedropper, Eye of GNOME" on this machine. Sort by whole words, case-insensitively: `a.get_name().localeCompare(b.get_name(), undefined, {sensitivity: 'base', numeric: true})`, ties by app id, in a shared comparator used by the grid, the search's alphabetical tie-break and the scroller's sections. Expected here: "Eye of GNOME, Eyedropper", "File Roller, File Shredder, Files". The order is always this, with no other source.
- Probe: fixtures with those names sort as listed, "mpv" sorts with M and "toolBLEx" with T; secondary click opens the menu with stock items and Pin; Esc closes only it; launching closes the drawer; Menu key opens it; disable with a menu open is clean; no JS ERROR or CRITICAL.

## *Rev 13* Search results match the Googlebook (user request 2026-11-06)

Reference: "Get started with your Googlebook" 5:49–5:52
(sheet 684 dp = 624 video px, so 1 dp = 0.912 px).
Its faults: symbolic icons fill the 40 box with no circle, end-aligned subtitles, 20 outer radius, cramped headers, big gap under the pill, a backspace glyph.

All values dp, light and dark, fractional scales included:
- **Pill**: exactly 52 tall, 28 from the sheet's left and right, top unchanged. Hint and typed text start at the same x. Search glyph 24 in the 48 slot, `onSurfaceVariant`. Clear button: plain `window-close-symbolic` 24 in a 48 slot, `onSurfaceVariant`, only while there is text.
- **Scroll area** starts 12 below the pill; content scrolls under nothing and clips there. 8 padding at the end of the content.
- **Section header**: 48 tall row with a margin-top of 16, text 14, weight 500, `onSurface`, vertically centered, x = 33 from the sheet's left edge. So the first header's text center is 40 below the pill. No St padding hacks that change on scale.
- **Groups**: 18 from the sheet's left and right. Rows 64 tall for every list kind, 2 apart, outer radius 28, inner radius 4. Actions are 64 too, so `.andromeda-drawer-action`'s 56 goes.
- **Row content**: icon at x 16, 40 box; text starts 12 after it. Title 16 `onSurface`; an optional subtitle goes inline after the title as ` • subtitle` at 14 `onSurfaceVariant`, ellipsizing the title first. Nothing is end-aligned.
- **Icon box**: symbolic results (Settings panels, web query, generic files) get a 40 circle, fill `onSurface` at 8% over the row, with a **24** symbolic glyph in `onSurfaceVariant`. App-backed rows use `IconPlate` at 40. Thumbnails/mime icons stay in the 40 box, radius 8.
- **Sections, in order**: Apps (unchanged icon cells, columns aligned to the grid's), **Web Search**, Settings, Files, other provider results as now, **Search in Apps**.
- **Web Search**: header carries a 20 `go-next-symbolic` at its right end, center 45 from the sheet's right edge; the header row is a button that runs the web search (focusable, accessible name "Web Search"). One row: search glyph + the typed query. No network suggestions (privacy decision stands), no fill-in arrow since there is nothing to fill in.
- **Search in Apps** replaces "Search in": "Search on Google" (web search; the default browser's app icon in a plate; fall back to `web-browser-symbolic` in the circle) then "Search on <app name>" with that app's icon in a plate for every loaded provider with `canLaunchSearch`, Files and Settings first, at most 6 rows.
- **Search transition**: keep 300 ms, the decelerating curve and one reversible progress value. On exit, app results and their header fade out while the grid fades in over progress 0.45–1; non-app rows fade as whole pills over 0–0.4, collapsing by translation without squashing. Measure the laid-out sections and row offsets once before starting; grid travel stays fixed through replies and reversals. Hold newly shown content transparent through an `after-paint` and an idle before starting the clock. The fast scroller shares the grid's opacity and accepts input only once the grid is settled. This deliberately departs from the launcher's opaque app row, separate content/background fades and late grid reveal: drawer result icons usually do not coincide with the first grid row, so those timings produce overlapping icons and empty pills here.
- The other behaviors stay: first-result Enter, keyboard order follows visual order (add the header button), scroll fades, drawer rows' `key-focus-in`, hover/focus states.
- Row reuse keys in `_renderResults` must not return a stale icon or subtitle.

Probe: results after a painted frame at 1 and 1.667: pill height, header x, group inset, row heights and gap, circle size and glyph size, radii, section order, chevron activation, keyboard order. `PROBE_MODE=shots`: `drawer-search-dark.png`, `drawer-search-light.png`.

## *Rev 14* Dark icon plates (user request 2026-11-06)

The white circle stays in light theme. In dark theme the `IconPlate` plate becomes `surfaceContainerHighest` (fallback `#36343b` when dynamic color is off), the glyph `onSurface` (fallback `#e6e1e5`). This departs from the Googlebook on purpose: the user asked for it. `full` icons draw no plate, unchanged. It covers every plate: taskbar, overflow, drawer grid, search, drag actors (which have no themed ancestor, so don't key it off a parent class). It follows live scheme and palette changes without rebuilding icons, and teardown disconnects whatever watches them. Probe: plate color in dark and light via the theme node, and after switching scheme with a plate already mapped.

## *Rev 15* Icon circles follow the Googlebook (user request 2026-11-06)
Replaces Rev 14. The plate is white with a `#1f1f1f` glyph in both themes, no dark variant: Googlebook icons show their adaptive background unchanged in dark theme.

## *Rev 16* Web suggestions, opt-in (user request 2026-11-06)
Replaces the "no network suggestions" line in Rev 13. New key `drawer-web-suggestions` (b, default false), with a prefs row on Appearance > Desktop layout. New key `drawer-web-suggestions-asked` (b, default false) records that the prompt was answered. While the setting is off and unanswered, the Web Search section ends with one prompt row, "Get web suggestions? What you type is sent to Google", with Turn on and No thanks.
When on, query `https://suggestqueries.google.com/complete/search?client=firefox&q=<encoded>` through Soup 3 for queries of 2+ characters, on the existing search debounce, with a 3 s timeout. At most 5 rows after the typed-query row, deduplicated against it and case-insensitively. Each row is the search glyph, the suggestion and a trailing 20 px fill-in arrow button (accessible name "Fill in search"): the row searches, the arrow puts the suggestion in the entry. Stale replies are dropped, requests are canceled on new input, close and disable, and failures show nothing. Nothing is sent when the key is off, and turning it off cancels at once. No cookies, cache or logging of queries.

## *Rev 17* Scroller (user report 2026-11-06)
Track and thumb are centered on one line (x = 30: track 6 wide, thumb 8; pressed 8 and 10). The global `StScrollBar`
rules give every St scroll view a 6 px neutral track (`rgba(128,128,128,.24)`) and an accent thumb sized to the visible
fraction of the content, with a 52 px minimum. A no-blur 1 px spread paints the thumb 8 px wide because St gives the
trough and handle the same content box. The thumb is 10 px wide on hover and press. The drawer's letter fast scroller
sizes its thumb the same way (Rev of 2026-12-07). `.andromeda-card-scroll` bars end 8 px inside the card.

## *Rev 18* Tab and app menu (user report 2026-11-06)
Tab was moving focus all along: St doesn't paint an inset shadow on a transparent, borderless cell, so nothing showed. `:focus` also gets a 12% tint, and the focused cell scrolls fully into view. The right-click menu is anchored to the icon plate with a 4 px gap (taskbar menus keep 8).

## *Rev 19* Drawer button glyph (user choice 2026-11-06)
The launcher pill shows a 3×3 dot grid (`icons/apps-grid-symbolic.svg`, 24 px, our own) instead of the ring, colored like the ring was: onSurfaceVariant at rest, onPrimary when open.
Replaced on 2026-12-13 by three dots and a lens (`icons/apps-search-symbolic.svg`), spec 91 Rev 3.

## *Rev 20* Type in overview to search (user request 2026-11-06)

`overview-type-to-search` (b, default true), beside the drawer options in preferences:
**Type in overview to search**, subtitle **Typing in the overview searches in the app drawer**.
Requires the app drawer and taskbar to be enabled; otherwise existing overview behavior stays.
Changes take effect while the overview is open, including stock's input interceptor.

In either the window picker or the overview app grid, a printable, non-space key without
Ctrl, Alt or Super opens the drawer on the pointer's monitor and closes the overview, as
the launcher does. The first character comes from the event's Unicode value, preserving
Shift and keyboard layouts, including non-Latin text. Only this first character bypasses
the input method; subsequent keys go through the focused drawer entry's normal IM path.
Focus is restored synchronously if overview teardown resets it, preserving fast typing
without replaying or inserting an event twice.

Do not trigger with a text entry focused (including desk rename), an extra modal, a window
or item drag, an overview gesture in progress, or an overview that is hiding. Space, Tab,
arrows, Enter, Escape and Backspace retain their existing overview and thumbnail/desk
navigation behavior. Stock's search interceptor is absent in both overview states while
this option and its dependencies are enabled, so typing never starts GNOME search.

The drawer's first frame already shows the seeded query and local app results, with the
cursor at the end. Snap the grid-to-results progress to its finished state before painting;
its 300 ms transition must not overlap the drawer opening animation. Remote providers and
opt-in web suggestions keep their usual debounce. Closing or disabling disconnects the
focus handler, and retained overview overrides fall back to stock after disable.


## *Rev 20* DuckDuckGo is the default web search (user request 2026-11-06)

"For web searches when searching through the app drawer, do DuckDuckGo as the default, but allow the user to change it to Google through the extension settings."

Applies to both the Web Search rows and the suggestions. Whether suggestions are sent at all stays a separate switch, off until the user agrees.

- `schemas/`: string key `drawer-search-engine`, choices `duckduckgo` and `google`, default `'duckduckgo'`. `drawer-web-suggestions`'s summary stops naming Google.
- `lib/webSuggestions.js`: `export const SEARCH_ENGINES`, a table from key to `{name, searchUrl, suggestUrl}`, each URL ending in `q=`, so adding an engine is one row:
  - duckduckgo: `https://duckduckgo.com/?q=`, `https://duckduckgo.com/ac/?type=list&q=`. Checked 2026-11-06: `ac/?type=list` replies `["cat",["cat",...]]`, the same shape the parser reads, as `application/javascript; charset=UTF-8`.
  - google: `https://www.google.com/search?q=`, `https://suggestqueries.google.com/complete/search?client=firefox&q=`.
  - `search(query, cancellable, engine = 'duckduckgo')`. An unknown key falls back to duckduckgo. Everything else in the client stays: no cookies, no cache, 3 s timeout, generic user agent, silent errors.
- `features/appDrawer.js`: `_searchWeb` builds its URL from the table, and suggestions pass the current engine. Connect `changed::drawer-search-engine`: cancel the running request, clear `_webSuggestions`, `_queryChanged()`, as the suggestions switch does. A late reply can't show under the new engine. The prompt says `What you type is sent to <name>`, with the engine in its `reuse` key so it redraws when the engine changes.
- `prefsPages.js`, Appearance > Desktop layout: `_choice` row "Web search engine", subtitle "Used for web searches and suggestions in the app drawer", DuckDuckGo first, right after "Type in overview to search", `sensitive` bound to `app-drawer-enabled`. "Web suggestions in search" subtitle becomes "Sends what you type in the app drawer to your search engine".
- `tools/web-suggestions-test.js`: its existing checks run on the default. Add: the default request goes to `duckduckgo.com/ac/`, `google` goes to `suggestqueries.google.com`, an unknown key goes to duckduckgo, and both URLs still encode the query.

Existing users move to DuckDuckGo, since no one has set the key yet. Unverified in a shell (no probes while prototyping).

## *Rev 21* Blurred drawer and a drag handle (user request 2026-11-07)

"I'd still like some blur UI to the app drawer along with a 'handle' at the very top of the app drawer."
The reference desktop drawer has a flat surface and a hidden handle. This revision adds
blur and a top handle at the user's request. The drawer gets its own blur treatment.
Menus, Quick Settings and the taskbar stay opaque.

### Blur behind the drawer
- **What is blurred**: everything the scrim covers now (the drawer's monitor minus that
  monitor's taskbar rect, so the top bar and windows, not the taskbar or other monitors).
  Back to front: blurred backdrop → existing scrim (32% dark / 20% light, Rev 6, unchanged)
  → translucent sheet.
- **How**: a non-reactive `St.Widget` `_backdrop` in `_actor`, below `_scrim`, with the
  scrim's position and size and `clip_to_allocation`. It holds `Clutter.Clone`s of
  `global.window_group` (the desktop background is inside it) and
  `Main.layoutManager.panelBox`, each placed at its stage position minus the backdrop's
  origin so they line up with the real ones, and a `Shell.BlurEffect` in
  `Shell.BlurMode.ACTOR` with brightness 1 on `_backdrop`. ACTOR mode renders the clones
  offscreen and re-blurs only when their content changes, so a still desktop costs no frames
  and partial redraws can't leave the halo that BACKGROUND mode gets from reading an
  already-blurred framebuffer. Never blur live content in BACKGROUND mode here.
- **Radius**: **30 dp** at full progress. Use
  `radius = round(30 × progress × St theme scale_factor)` on the effect (stock's unlock
  dialog scales its blur radius by `themeContext.scale_factor` the same way), where progress is the
  drawer's open progress: the same value that drives the scrim (open 300 ms, close as now,
  the two-finger and touch gestures, settle). At 0 the effect is disabled and `_backdrop`
  hidden; animations off → 0 or full at once.
- **Lifetime**: create `_backdrop`, the clones and the effect once with the drawer actor;
  they're only painted while the drawer is shown. Geometry follows `_updateGeometry`
  (monitor, scale and taskbar changes). Destroying the clones never touches their sources.
  Don't restyle or resize them from allocation signals.
- **First frame**: the opening transition already waits for a painted frame; keep that, and
  make sure the first blurred frame isn't what pushes the slide's start (the backdrop is
  shown with radius 0 when the drawer is shown, and only the radius changes per frame).

### Translucent sheet

Layer the following foreground and background tones:
- dark: primary tone **20** at **32%** over neutral tone **4** at **32%**;
- light: primary tone **90** at **40%** over neutral tone **98** at **40%**.
Composite them into one rgba (alpha = 1 − (1 − a_fg)(1 − a_bg): 0.5376 dark, 0.64 light;
color = (c_fg·a_fg + c_bg·a_bg·(1 − a_fg)) / alpha) in `dynamicColor.js` and use it for
`.andromeda-app-drawer` only (the QS `panel` color stays). Static fallbacks in
`stylesheet.css` when dynamic color is off: `rgba(35, 34, 37, 0.54)` dark,
`rgba(239, 234, 238, 0.64)` light.
- The search pill and the search result groups (`.andromeda-drawer-search`,
  `.andromeda-drawer-result`) stop using the opaque layered `tile` and become neutral tone
  **6** (dark) / **98** (light) at **54%** as rgba, so they layer over the translucent sheet
  with the translucency above. Hover/focus tints, scroller, icon plates, text colors stay.
- The drag actor and right-click menus are unchanged (opaque).

### Handle
- Pill **32 × 4**, radius **2**, centered horizontally on the sheet, top edge **16** below
  the sheet's top. Use `onSurface`, with fallbacks `#e5e1e6` dark,
  `#222226` light. Shown in the grid and in search results. Nothing else moves: the search
  pill keeps its top at 40.
- It's part of the sheet: it slides, fades and is clipped with it.
- **Drag to close with the pointer**: a reactive band across the sheet's full width from its
  top edge to the search pill's top is the handle's hit area. Primary-button press then
  vertical motion beyond the drag threshold
  (`St.Settings.get().drag_threshold`) starts the Rev 7 close tracking
  (same travel, 1:1 in logical px, p clamped to [0, 1], same release rules, flick speeds,
  settle durations and clean-up), driven by the pointer instead of scroll deltas; it also
  drives the blur radius. Grab the pointer for the drag (`global.stage.grab(band)`), release
  it on button release, and treat a broken grab, open()/close()/disable() or a monitor change
  as a cancel, like the other gestures. A press without a drag does nothing. No drag starts
  while an app menu is open or another gesture is running.
- **Touch**: a one-finger drag that starts on the band closes the drawer through the existing
  `TouchSwipe` path even when the list is scrolled down (today `canBegin` needs the list at
  its top; the band is exempt from that check only).
- The handle isn't focusable and has no accessible name (keyboard: Esc closes, as now).

### Checks owed (no probes while prototyping; run in the bug-fix phase)
At scale 1 and 1.667, dark and light: the backdrop rect equals the scrim rect and lines up
with the windows behind (no offset at fractional scale); radius 0 when closed, 30 × scale
when open, and in between during open, close and each gesture; 0 stage frames over 2 s idle
with the drawer open and nothing changing behind it; a window updating behind the drawer
redraws without a halo; no "Over 50 separate programs" warning; sheet, pill and result rgba
match the formulas; handle size and position; pointer drag closes past half, snaps back below,
cancels cleanly; touch drag on the band with a scrolled list closes; disable with the drawer
open leaves no clone, effect or grab; no JS ERROR or CRITICAL.

## *Rev 22* Blur only under the sheet; handle at the top (user report 2026-11-08)

"The drag handle is in the wrong spot, it should be at the top of the app drawer. Also, the
wallpaper blurs now, it's supposed to be the card beneath it." Screenshot: the handle sits in
the middle of the sheet and everything outside the sheet is blurred.

### Handle
- Cause: `_handleBand` is a child of the `_panel` BinLayout with `y_align: START` but no
  `y_expand`; BinLayout only honors a child's align when the child expands in that direction,
  so the band (and its reactive hit area) is centered vertically over the grid.
- Fix: give `_handleBand` `y_expand: true` (keep `y_align: START`, `x_expand: true`), so it is
  allocated its set size (sheet width × `SEARCH_TOP`) at the sheet's top edge. Nothing else
  about the handle changes; the Rev 21 values (32 × 4, 16 below the sheet top) stand.

### Blur
Replaces Rev 21's "What is blurred" and the backdrop geometry; radius, lifetime, ACTOR mode and
first-frame rules stand.
- **What is blurred**: only what lies under the sheet (frosted card). Outside the sheet the
  desktop stays sharp under the unchanged Rev 6 scrim (32% dark / 20% light).
  Back to front: scrim → blurred backdrop (sheet rect, rounded) → translucent sheet.
- **Where**: move `_backdrop` from `_actor` into `_sheetClip`, below `_panel`, so the existing
  sheet clip (`_clipSheet`, removed during gestures) also clips it. `_scrim` stays in `_actor`
  below `_sheetClip`.
- **Geometry** (in `_updateGeometry`, next to `_panel.set_size/set_position`): `_backdrop` gets
  the panel's rest rect (same x, y, width, height). Each clone sits at its source's stage
  position minus the panel's rest position.
- **Following the sheet**: the panel moves only through `translation_y` (open/close timeline,
  gestures, handle drag). Mirror it with one `notify::translation-y` handler on `_panel`
  (connectObject, disconnected in disable): `_backdrop.translation_y = _panel.translation_y`
  and every clone's `translation_y = -_panel.translation_y`, so the blurred windows stay put
  while the card slides. Mirror `_panel.opacity` to `_backdrop.opacity` the same way
  (`notify::opacity`). Translation and opacity don't relayout, so this is allowed from a
  notify handler (no size or style changes there).
- **Rounded corners**: the backdrop must have the sheet's 28 px corners (CSS
  `.andromeda-app-drawer { border-radius: 28px }`). Add to `lib/roundedClip.js` a
  `SizedRoundedClip` (`Clutter.ShaderEffect`, its own module-wide shared snippet) whose radius
  and size are in the actor's own units, so it is exact at fractional scale:
  uniforms `clipRadius` (float) and `clipSize` (vec2), `setGeometry(width, height, radius)`;
  fragment: `p = uv * clipSize`, `q = abs(p - 0.5 * clipSize) - 0.5 * clipSize + clipRadius`,
  `d = length(max(q, 0)) + min(max(q.x, q.y), 0) - clipRadius`,
  `aa = max(fwidth(p.x), 1e-6)`, `coverage = clamp(0.5 - d / aa, 0, 1)`,
  `cogl_color_out = cogl_color_in * texture2D(tex, uv) * coverage`.
  `_updateGeometry` calls `setGeometry(width, height, 28 * scale)` (scale = St theme
  scale_factor); never from allocation signals.
- **Effect order on `_backdrop`** (first added is outermost): `RevealBounds`, then
  `SizedRoundedClip`, then the `Shell.BlurEffect`. The clip's offscreen then holds the blurred
  clones and masks them; its FBO is bounded by `RevealBounds`. Don't put the blur outside the
  clip (it would blur the mask edge and bleed transparency into the corners).
- Nothing changes for the scrim, the sheet colors, the handle drag or the touch close.

### Checks owed (bug-fix phase)
At 1 and 1.667: handle 16 below the sheet top and its band only covers the top
`SEARCH_TOP`; area outside the sheet is sharp; backdrop matches the sheet rect and corners
exactly (no square corner peeking out, no halo at the edge); blurred windows don't move while
the sheet slides on open, close, two-finger, touch and handle drag; disable with the drawer
open leaves no clone, effect or handler; no "Over 50 separate programs"; no JS ERROR or CRITICAL.

## *Rev 23* Drawer corners match the sheet; sheet a little less see-through (user report 2026-11-08)
User screenshot at 1.667: a brighter arc shows outside each of the sheet's rounded corners, thickest
at the top left. "The corners don't look quite right. Let's make the app drawer card slightly less
transparent."

### Corners (root cause, from the code)
The arc is unscrimmed blur showing outside the sheet's 28 px curve, so the backdrop's rounded clip is
larger than the sheet. `SizedRoundedClip` maps `uv` 0..1 onto `0..clipSize` (the actor size), but an
`OffscreenEffect` texture is padded even with `RevealBounds` before it: Mutter's
`_clutter_actor_box_enlarge_for_effects` gives a texture of `round(size) + 3` starting at
`ceil(size + 0.75) - (round(size) + 3)` (about −2 px). `RevealClip` already corrects for this
(`revealSize` / `revealOffset`); `SizedRoundedClip` doesn't, so its corners sit ~2 px out at the top
left and ~1 px at the bottom right. `clip_to_allocation` hides the straight edges, so only the curves show.

Fix, `lib/roundedClip.js` only: `SizedRoundedClip.setGeometry(width, height, radius)` keeps its
signature and also sets `clipTexSize` (= `round(v) + 3` per axis) and `clipTexOffset`
(= `ceil(v + 0.75) - clipTexSize`), the same formula as `RevealClip.setRect`. Fragment:
`p = uv * clipTexSize + clipTexOffset`, then the existing rounded-rect distance against
`clipSize` (`q = abs(p - 0.5 * clipSize) - 0.5 * clipSize + clipRadius`), `aa = fwidth(p.x)`.
Share the padding formula with `RevealClip` (one small function) rather than copying it.
If reading Mutter 51's `clutter-actor.c` / `clutter-offscreen-effect.c` shows the padding differs for
this effect chain, follow the source and say so in the commit message.

### Opacity
Dark: `drawerLayerAlpha` 0.32 → 0.40 (sheet alpha 0.54 → 0.64). Light: 0.40 → 0.48 (0.64 → 0.73).
In `features/dynamicColor.js` and the static fallbacks in `stylesheet.css`
(`.andromeda-app-drawer` 0.54 → 0.64, `.andromeda-drawer-light` 0.64 → 0.73). Scrim unchanged.

### Checks owed (bug-fix phase)
At 1 and 1.667, dark and light: no arc or halo at any corner; blur still visible through the sheet.

## *Rev 24* A late search result keeps an open menu (QA 2026-11-09)
Late provider results and web suggestions leave a search result's context menu open and its row mapped.
`_renderResults()` waits until that result's menu has finished closing (`menu-closed`), including
replies that arrive during the close animation: detaching reused rows unmaps the source, which makes
the stock PopupMenu close. After `menu-closed`, a tracked idle renders the latest results after
unmapping finishes; clearing results or disabling cancels the pending render.

## *Rev 25* No blur behind the drawer (user, 2026-11-10)
Spec 30 Rev 8 restores the opaque drawer surface, superseding Revs 21–23.
- The backdrop (`window_group` + `panelBox` clones, `RevealBounds`, `SizedRoundedClip`,
  `Shell.BlurEffect`), its sizing and its open-progress updates go, with the
  `changed::popup-blur-enabled` watch and `_syncBlur`.
- The sheet is opaque at its Googlebook color, as with Blur UI off today; the `.chromeos-blur`
  drawer rules go. The Rev 6 scrim, the Rev 21/22 handle and the Rev 23 corners stay.

## *Rev 26* Typing opens the drawer over the overview (user request 2026-11-11)
"When overview mode is opened and I type, it should launch the app drawer and type instead of
closing overview and opening the app drawer." Supersedes "and closes the overview" in Rev 20;
every other Rev 20 rule (trigger conditions, first character, seeded first frame) stays.
- The Rev 20 type-to-search path opens the drawer **on top of** the overview, which stays shown
  underneath in whatever state it was (window picker or app grid). `Main.overview.hide()` and
  the overview-teardown focus hand-over (`_overviewHiddenId`, `_queryFocusId`) are skipped on
  this path; the entry takes focus once, as on the desktop. Opening from the launcher, Super or
  a gesture is unchanged (the overview still closes first).
- While over the overview, push the drawer's modal with `Shell.ActionMode.OVERVIEW` (the
  desktop path keeps `NORMAL`). The drawer stays stacked above the overview and below the shield.
- Dismissing returns to the overview: Escape with an empty entry, a click or touch outside the
  sheet, Super, the launcher button and the close gestures close only the drawer. The overview
  is left as it was, keyboard focus goes back to it, and typing again reopens the drawer.
- Launching closes both: activating an app, a search result, the web search row or a web
  suggestion (every `_wireButton` activation with `close = true`, and Enter's first-result
  activation) closes the drawer, then hides the overview, as stock app icons do. The fill-in
  arrow and other `close = false` buttons do not hide it. Context-menu items already hide the
  overview through stock `AppMenu`.
- If the overview starts hiding while the drawer is open over it (hot corner, a gesture,
  Super+A, a window activation), the drawer closes too, without its animation.
- Disable and every close path clear the "over the overview" state.

Checks: in the window picker and in the app grid, type "fi" → drawer shows "fi" over the still
visible overview; Escape twice → overview, typing works again; type, Enter → app opens and the
overview is gone; type, click outside the sheet → overview; type, hot corner → both close;
no JS ERROR or CRITICAL.

## *Rev 27* Pointer drag closes the drawer again, from anywhere on the sheet (user report 2026-11-11)
"When I click and hold the touchpad on the app drawer, I'm unable to drag the app drawer to
close." Verified in a nested shell: a press on the Rev 21 handle band sets `_handleDrag`, but no
motion or release ever reaches `_handleEvent`, so the close never starts. Cause: those events
are routed through `global.stage`'s `captured-event`, and Clutter emits captured events only
from the grab actor down. The drawer is always under its own modal grab
(`Main.pushModal(this._actor)`) and, past the threshold, `global.stage.grab(this._handleBand)`,
so the stage handler never sees them.
Second cause, hidden behind the first: the threshold read `Clutter.Settings.get_default()`,
which doesn't exist in Shell 51 (TypeError on the first motion). Use
`St.Settings.get().drag_threshold`, as stock `dnd.js` does.

### Fix the routing
- Before the threshold, feed `_handleEvent` from `this._actor`'s `captured-event`
  (`_capturedEvent`, first thing while `_handleDrag` is set). After the threshold, the band's
  own grab is the grab actor, so also connect `captured-event` on `_handleBand` and route it
  there. Keep the stage handler for the scroll-sequence case only. No other change to the
  Rev 21 drag rules (threshold, travel, 1:1 tracking, release, flick, cancel cases).
- A motion that arrives with the primary button no longer held (`!(event.get_state() &
  Clutter.ModifierType.BUTTON1_MASK)`) cancels a pending or running drag like a release
  without a flick, so a lost release can never leave a stale drag behind.

### Drag from the rest of the sheet (as touch already does, and as Launcher3 does)
- A primary press that is not pointer-emulated, anywhere inside the sheet, can start the same
  drag when `_canCloseGesture()`, no touch close is running, and the list is at its top
  (`vadjustment.value <= lower`). The band is exempt from the top check (Rev 21).
- Outside the band the press is only **observed** in `_capturedEvent` and always propagates, so
  children keep their press: app icons and search rows (click, right-click, long press, and
  `DND.makeDraggable` drag to the taskbar), the search pill and clear button, chips, the fast
  scroller and scroll bars. A press whose event actor is inside the entry, the fast scroller, a
  scroll bar, or any St.Button (app icon, result row, chip) does not start a candidate at all:
  dragging an app icon stays the app DND drag (pin to taskbar, or add/move on the desktop
  per spec 31 Rev 20).
- For a body candidate the drag starts only if, when the motion first passes the threshold,
  it is downward and mostly vertical (`dy > threshold` and `dy > |dx|`); anything else drops
  the candidate for that press. The band keeps Rev 21 (any vertical motion past the threshold).
- When it starts, take the same `global.stage.grab(this._handleBand)` and run the same close
  tracking; the release does not click anything under the pointer.

Checks (nested shell, virtual pointer, scale 1 and 1.667): press on the handle, drag 300 px
down, release → closes; 60 px → snaps back open. Press on an empty area of the grid (between or
below icons) with the list at top, drag down → closes; with the list scrolled down → nothing,
the list doesn't move. Press on an app icon, hold, drag → the taskbar pin drag as today. Press
on the search pill and drag → nothing (text selection only). Horizontal drag on empty grid →
nothing. Click on an icon still launches; right-click menu still opens. A drag canceled by
disable(), a monitor change or Esc leaves no grab (a later click outside closes the drawer).
No JS ERROR or CRITICAL in the shell log.

## Rev 28 — Slower, paint-gated drawer close (2026-11-11)

User report: "the app drawer close animation is too fast and feels janky". This supersedes
Rev 10's **100 ms** ordinary close.

- Ordinary close uses a **250 ms base** duration: `motionTime(250)` is 300 ms at the
  default speed, then `adjustAnimationTime()` applies the global speed/accessibility policy.
- Close progress uses `EMPHASIZED_ACCELERATE` (0.3, 0, 0.8, 0.15), driving translation
  and every visual derived from open progress (including the scrim). Open keeps its existing
  300 ms base duration and two-part EMPHASIZED interpolation.
- As with open, close waits for the next after-paint, then starts its timeline in a
  BEFORE_REDRAW later. Heavy modal/focus/taskbar/search cleanup happens before the animation
  clock starts. While waiting, preserve the exact current sheet/progress/scrim state.
- Click, Super, Escape, outside-click and launch closes share this path. `_stopAnimation()`
  cancels both pending stages and a live timeline, including reopen, `close(false)` and
  disable. Gesture release/settling policy and its durations are unchanged.

Checks: `tools/app-drawer-test.js` covers exact duration/curve, partial-state preservation,
paint/later ordering, interruption at both pending stages and while running, reopen,
animations off/reduced motion and unchanged gesture settling. The appDrawer probe records
painted frames: the first moving close frame must travel less than 25%, starting from a
painted resting frame; duration is exactly `adjustAnimationTime(motionTime(250))`, and
scrim/progress follow translation. Reopen, instant close and disable cancel each pending
stage. The launcher close wait now waits for completion instead of the old 170 ms allowance.
## *Rev 29* Less overwhelming drawer on large monitors (user request 2026-11-11)

- Always use **6 columns**, overriding the implemented 8-column rule at monitor widths of
  at least 2400 logical dp. Keep `_columns` as the shared value for grid attachment,
  alphabetical sections/fast scrolling, app search cells and keyboard navigation.
- Cap the sheet at **800 dp** instead of 1280 dp. Keep the other limits: three quarters
  of the monitor height, and enough space to leave 8 dp below the work area's top.
  Horizontal centering and the bottom anchor 64 dp above the monitor bottom stay as before.
- On the Dell AW2725Q (3840×2160 at 1.5, 2560×1440 logical), the sheet is 672×800 dp,
  with about six visible app rows instead of an 8-wide sheet with about 8.5 rows. On the
  2560×1600 laptop at 1.667 (1536×960 logical), it remains exactly 672×720 dp, 6 columns.
- `tools/app-drawer-test.js` checks both sizes, integer UI scales, grid/search cell sizes,
  section row indices, fast-scroller dimensions, centering and the work-area height limit.
  The app-drawer probe uses the new expectations and checks both logical monitor sizes.
  Shell probes remain for Claude to run; no probe was run in this worktree.

## *Rev 30* Fast-scroll section app grows while selected (user request 2026-11-11)

While
dragging the fast scroller, activate the selected letter's **first app**, including when it
starts partway through a grid row. After the section scroll settles, scale its entire button
(icon and label together) from **1 → 1.15**, pivot at its center. Another letter selection
clears the previous app as soon as it starts; release/cancel clears the current app.

- Grow: **225 ms**, shrink: **275 ms**, through `motionTime` (**270/330 ms** at 1.2×).
  Both use accelerate-decelerate, `cubic-bezier(0.42, 0, 0.58, 1)`, through `easeActor`.
- Keep the existing immediate section scrolling; activate after its adjustment notifications
  settle in an idle, only if the same target and scroller grab are still current. Passing
  over a letter or releasing before that idle cannot leave a stale highlight.
- Scale only, with no cell sizing or grid relayout. Plain wheel, touchpad and list-drag
  scrolling never highlight. Drawer close, search, grid refresh and disable clear the state
  and pending activation; nonanimated close/disable reset immediately. Reduced motion or
  animations off snap to each scale without a transition.

`tools/app-drawer-test.js` checks two letters, target replacement, early release, ordinary
scrolling and exact motion timings/curve. The app-drawer probe drives two sections and release,
checks the scales, transition durations and center pivot, and verifies other apps stay at 1.
Shell probes remain for Claude to run; no probe was run in this worktree.

## *Rev 31* Paint the drawer before starting its clock (user report 2026-11-11)

"For the app drawer, the opening animation is laggy on a large display and it's not smooth."

This worktree starts at `4bf643d8`. **Rev 25 already removed the backdrop, clones,
Shell.BlurEffect and rounded backdrop effects.** Preserve the current opaque sheet;
Revs 21–23 are historical, not an instruction to restore blur. The scrim has a solid
background and opacity animation, no shadow or Cairo blur. Material icon replacements
remain reverted; use the existing St icons and IconPlate.

### Cost found in code and expected evidence

- The retained grid already builds in 4 ms / twelve-cell idle batches after enable, rather
  than being rebuilt on every open. But open translates the sheet by the **whole monitor
  height**, outside the fixed sheet clip. An after-paint at that position does not warm the
  visible icons, labels or a card texture. The first *visible* moving paint can still do all
  that work after the clock starts. Cold build batches could also continue during motion.
- `_position()` repeated every app's size and grid attachment writes, including a second
  queued position after `_prepareOpen()`'s direct position. Even unchanged metadata writes
  needlessly visit the entire grid. Size/attachment updates now belong to `_buildGrid()`;
  a direct position consumes the pending layout idle. The clip uses the remembered sheet
  rectangle, avoiding `actor.x` returning zero when allocation is pending.
- Merely adding a texture effect to the translating actor would still repaint its input:
  [Mutter 51's translation setter calls queue_redraw](https://raw.githubusercontent.com/GNOME/mutter/51.0/clutter/clutter/clutter-actor.c),
  which marks its effects ACTOR_DIRTY. Move a **plain parent** (`_sheetMotion`) instead.
  The effect stays on the stationary styled card, below that parent. Source paints should
  fall to zero on unchanged moving frames, while texture composites continue every frame.

These are code findings and testable predictions, **not measured frame-rate results**.
Compare the cold/warm trace's CPU layout/paint brackets, source paints, native grid allocation
calls and queue-relayout signals. Async icon loads, cursor blinking or a real content change
can legitimately invalidate a cached source; translation alone must not do so.

### Rendering and lifecycle

- `DrawerSurface` is a pass-through shader on the sheet. `RevealBounds` goes immediately
  before it, so the FBO includes only the card, not the long scroll grid or full-stage motion
  parent. Its actual texture dimensions are read for diagnostics. At equal UI/resource scale,
  672×800 dp on the Dell is only 11.1% more source area than the laptop's 672×720 dp.
- Before an ordinary open, enable the cache, put the motion parent at rest, and paint with
  **shader alpha 0** (actor opacity 0 would skip the paint). Keep the intended translation
  separately. After a completed paint and BEFORE_REDRAW later, restore that translation,
  change shader alpha to 1, and start the original timeline. Wait for cold grid build,
  positioning and fast-scroller synchronization to finish and paint before starting it.
- Close primes the same cache at its current visible state. Gesture open warms the same
  surface and preserves every finger update received during preparation; an early release
  waits for preparation before starting the settle clock. Gesture close uses the cache too.
  No size, clip or grid-attachment writes occur in the progress callbacks.
- Open remains **300 ms base → motionTime(300)=360 ms**, two-part EMPHASIZED; close remains
  **250 ms base → 300 ms**, EMPHASIZED_ACCELERATE. Global slowdown, reduced motion and
  animation-off behavior, gesture curves/durations, scrim, geometry and rounded card look
  stay as before. Resetting a previous search on open finishes before warming, rather than
  starting a concurrent search transition.
- Retain the actors/icons across closes. Release the surface redirect after motion so normal
  scrolling and search use their existing rendering. Defer installed-app refreshes requested
  during motion until it ends. Reopen, instant close, disable and gesture cancellation remove
  both pending paint/later stages, restore any warm translation and stop the clock. Destroy
  the actors/effects and tracing hooks during disable.

### Tracing and checks for Claude

`debug-motion-trace` now also records the drawer. With it off there is no drawer recorder,
layout signal connection or method wrapper. Every after-paint row includes timeline fraction,
open progress, intended and painted translation, opacity, frame gap, grid relayout/allocation
counts, styles, actual source paints, composites, dirty-effect flags and actual card FBO size.
Blur redraws are explicitly zero and the blur FBO is null. `paint_us` is CPU submission time
between stage signals; GPU completion/presentation timing is unavailable through these APIs.

`drawerOpenTrace` opens and closes five times through **each** real input path (virtual Super
and pointer click on the launcher): a newly enabled drawer then four warm reuses. "Cold"
means fresh drawer actors; shared St.TextureCache entries can already be warm from the taskbar.
It also drives gesture open and close. It checks monotonic progress, first moving step <20%,
no after-paint interval >1.5 refresh periods after that first moving frame, bounded FBOs and
no `Can't update stage views`, JS ERROR or CRITICAL. Preparation is reported as HOLD separately
from motion. At 144 Hz the gap limit is **10.417 ms**; at 120 Hz it is **12.5 ms**. Refresh is
read from DisplayConfig, never silently assumed by the probe. A headless run validates that
output's renderer, not the physical Dell/laptop presentation path.

Normal-speed runs (save outside `/tmp`, which is a small tmpfs on this machine):

```sh
MONITOR=3840x2160@144 PROBE_SCALE=1.5 PROBE_MODE=drawer-motion tools/probe/runprobe.sh "$HOME/drawer-perf-dell"
MONITOR=2560x1600@120 PROBE_SCALE=1.667 PROBE_MODE=drawer-motion tools/probe/runprobe.sh "$HOME/drawer-perf-laptop"
python3 tools/motion/analyze.py "$HOME/drawer-perf-dell" --shell-log "$HOME/drawer-perf-dell/shell.log"
python3 tools/motion/analyze.py "$HOME/drawer-perf-laptop" --shell-log "$HOME/drawer-perf-laptop/shell.log"
```

Filmstrips run separately, at 4× slowdown, after the normal-speed checks. Screenshots never
run during the cadence measurements. These commands restrict motion mode to this step:

```sh
MONITOR=3840x2160@144 PROBE_SCALE=1.5 PROBE_MODE=motion PROBE_STEPS=drawerOpenTrace tools/probe/runprobe.sh "$HOME/drawer-film-dell"
MONITOR=2560x1600@120 PROBE_SCALE=1.667 PROBE_MODE=motion PROBE_STEPS=drawerOpenTrace tools/probe/runprobe.sh "$HOME/drawer-film-laptop"
```

Keep `log.txt`, `shell.log`, JSONL, `motion-analysis.txt` and `film-drawer-{open,close}.png`.
For the existing input/geometry/lifecycle regression checks, use `PROBE_MODE=app-drawer`
with each monitor/scale pair above. `node tools/app-drawer-test.js` verifies warm/cold gating,
interruption at both deferred stages, exact durations/curves and early gesture release
without Shell/D-Bus. No Shell probe was run by Codex in this worktree.

## Rev 29 — Settings above Web Search (user, 2026-11-17)

- **Search sections, in order**: Apps, **Settings**, **Web Search**, Files, other provider results,
  Search in Apps. Only the Settings section moves (it holds Andromeda prefs rows, Quick Settings
  rows and GNOME Settings panels, spec 65); Files and other providers stay below Web Search.
- Keyboard order follows the new visual order; first-result Enter takes the first row shown (a
  Settings row when there are no app matches but a settings match).
- Update the probe check `app-drawer: Apps, Web Search, Settings, Files and Search in Apps sections`
  to `Apps,Settings,Web Search,Files,Search in Apps`, and any unit test that pins the order.

## Rev — Rebuilds keep the running order (2026-11-26)
A taskbar rebuild (edge, autohide/always-show, scale change) reseeded the running apps from Shell's
`get_running()`, which sorts by visible windows and recency, so running and per-window buttons could swap and an
icon (and the window's published icon geometry) jumped one slot. Rebuilds now keep the existing launch order for
apps and windows still running, drop the ones that stopped, and append new ones in Shell's order.

## Rev — Grid closer to the search pill, top fade (user, 2026-11-28)
User screenshot (1.667): scrolled grid icons were cut by a hard edge 41 px below the search pill.
- **Grid top**: the app grid's scroll area starts **16 px** below the pill (`CONTENT_TOP` = SEARCH_TOP +
  SEARCH_HEIGHT + 16 = 110, was 135). Results keep their 12 px gap (`RESULTS_TOP` unchanged).
- **Top fade**: a subtle **24 px** fade along the top edge of the drawer's scroll view, shown only while it is
  scrolled away from the top (`St.ScrollViewFade`, top margin only, `fade_edges` false, no bottom fade). At the top
  of the list nothing fades. It applies to search results too. Size from JS × `scale_factor`, updated on scale change.
- The fade is an offscreen effect on a tall scrolled actor, so bound it with a `RevealBounds` volume effect added just
  before it (AGENTS.md: an offscreen sizes its FBO from the effects before it). The CSS `-st-vfade-offset: 0` stays
  (St rewrites its own "fade" effect from CSS on every restyle; ours has its own name).
- Keyboard focus scrolling (`_scrollToButton`) keeps the focused row out of the fade: scroll so the row's top lands
  at least the fade height below the viewport top, unless that is the list top.

## Rev — Smooth wheel scrolling (user, 2026-11-28)
A mouse wheel notch jumps the drawer's scroll view at once (stock `st_adjustment_adjust_for_scroll_event`, about
page_size^(2/3) px per notch, ~85–90 px on a full drawer). Each notch now eases the same distance instead.
Touchpad scrolling stays 1:1 with the fingers, as now.
- **Helper**: `lib/smoothScroll.js`, `smoothWheelScroll(scrollView)` → returns `{stop(), destroy()}`. It connects
  `scroll-event` on the St.ScrollView (runs before St's class handler, so returning `EVENT_STOP` replaces the stock
  jump) and handles only **wheel** input on the vertical axis: source `WHEEL`, or a discrete UP/DOWN event. Everything
  else (FINGER/touchpad, CONTINUOUS, horizontal-only, Ctrl+wheel) propagates unchanged.
- **One notch counts once**: Mutter delivers each notch as both a smooth and a discrete event; drop the one flagged
  `Clutter.EventFlags.FLAG_POINTER_EMULATED` (as `desktopMenu.js` `_onScroll`). Smooth wheel deltas are in notches
  (high-resolution wheels send fractions of 1), and honor `ScrollFlags.INVERTED` the way St does (St doesn't invert
  wheels; keep whatever St does now so the direction doesn't change).
- **Distance**: the same as stock: `delta × page_size^(2/3)` px per notch. Speed doesn't change, only the motion.
- **Easing**: keep a target. Each notch adds its distance to the target (from the current target while an ease is
  running, so fast spinning adds up and doesn't restart from a lagging value), clamped to `[lower, upper − page_size]`,
  then eases `value` to the target over **200 ms** with `STANDARD_DECELERATE` (`easeAdjustment` from `lib/motion.js`,
  so the Animation speed pref and GNOME's slow-down apply once). With animations off the stock ease completes at once,
  so a notch jumps as before. When the target is already at the bound, the notch does nothing (no overshoot, no bounce).
- **Something else moves the list → the ease stops**: touchpad scroll, scrollbar drag, fast-scroller section jump,
  keyboard focus scroll (`_scrollToButton`), search reset to top, drawer open/close reset. The helper's `stop()`
  removes the `value` transition and forgets the target; the drawer calls it before each place it sets
  `vadjustment.value` itself. Also drop the target when the adjustment's `upper`/`page_size` change (content rebuilt,
  results changed) and re-clamp.
- **Where**: the drawer's `_scroll` (grid and search results). Created in the drawer's `enable`/construct path, destroyed
  with it (`disconnectObject`, transition removed). Not applied to other scroll views in this rev.
- **Not in this rev**: touchpad coasting after the fingers lift (fling deceleration) — possible follow-up; it must not
  start when a flick at the top of the list closes the drawer (`handleScroll`).
- **Tests**: unit test for the helper with a fake adjustment and fake events: one notch = stock distance; smooth +
  emulated discrete pair moves once; fractions add up; consecutive notches add to the target; clamping at both ends;
  touchpad/finger events propagate; `stop()` cancels. Probe step `drawerWheelScroll` (in `coverage.json` under
  `drawer`): open the drawer with enough apps to scroll, send one wheel notch with the virtual pointer, check the
  value is between start and target on an early frame and lands on start + page_size^(2/3) (±1 px), then a second
  notch mid-ease ends at start + 2 steps. Run at `PROBE_SCALE=1` and `1.6666667`.

## Rev — Taskbar drag without row jumps, press squish (user, 2026-11-29)
User: "When first initiating a drag of the icons in the taskbar, the whole bottom bar icons shift before going back
into place." "When dragging an icon in place of another, the app icon should smoothly move over to the side." And: the
app drawer pill, the Phone Link pill and the app icons should react while clicked and held.

### A. Drag start and cancel keep the row still
Cause: the first `handleDragOver` → `TaskbarBar._showDrop` sets the source button's slot length to 0 at once
(`original._slot[this._length] = 0`), then adds the drop gap at 0 and eases it to `APP_PITCH` over `APP_ADD_DURATION`.
The centered row loses one pitch for a frame and grows back, so every icon jumps half a pitch and slides back.
`clearDrop` does the reverse with unmatched timings (button 250 ms, gap 200 ms on another curve).
- **Same place → swap in one frame.** When the source's own button collapses for the first time and the gap goes
  where that button already is (the slot after `original._slot` is the gap's sibling, or the gap goes at the end and
  `original._slot` is the last app slot), put the gap right there at `original._slot`'s current length, with no ease,
  and collapse the original in the same call. The row's total length doesn't change, so nothing moves. This is the
  normal case: `_dropPosition` leaves out the dragged app, so a pointer over its own button gives that button's index.
- **Elsewhere → close and open together.** If the first gap opens somewhere else (e.g. a running app that isn't the
  first running one), ease the original's slot to 0 and the gap to one pitch with the same duration and curve
  (`APP_ADD_DURATION`, `EMPHASIZED_DECELERATE`). Keep the rule that a row that is exactly full never overflows mid-drag:
  `_syncOverflow` counts the closing original and the opening gap as one pitch, not two.
- **Cancel / leave the bar.** If the gap still sits next to the collapsed original, restore the original and remove the
  gap in one frame. Otherwise the original grows and the gap shrinks with one duration and curve.

### B. Moving the gap slides the icons aside
Today a position change moves the full-size gap with `set_child_below_sibling` at once, so the icons between the old
and new spot jump a whole pitch. Now:
- The old gap closes and a new gap opens at the new spot with the same duration and curve (`APP_ADD_DURATION`,
  `EMPHASIZED_DECELERATE`). The icons between them slide over smoothly, and the ones outside don't move.
- Fast pointer moves can leave several closing gaps at once. Keep them in a set, start the new gap at
  `APP_PITCH − Σ closing lengths` (at least 0) so the total starts at one pitch, and destroy each one when its ease
  completes, in `clearDrop` and in teardown (stop its transition first). A reversal back onto a gap that's still
  closing reuses that gap (it grows again from its current length) instead of adding another.
- **Criterion:** while a drag stays over the bar, the row's total length stays within 1 px of
  (visible app slots + 1 gap − collapsed original) × pitch, and each slot only moves one way during a single gap move
  (no teleport, no bounce back). An equivalent approach (e.g. FLIP translations from the pre-move positions) is fine
  if it meets this and doesn't size or restyle from allocation (AGENTS.md).
- Side bars use the same path through `this._length`.

### C. Press squish
While a pill or app icon is pressed, it shrinks a little and springs back on release. Click actions don't change.
The CSS `:active` tint stays.
- Helper `addPressSquish(button, target)` (in `features/taskbar.js` next to `PillIconMotion`) watches the button's
  `notify::pseudo-class` and follows `has_style_pseudo_class('active')`. That follows St's own pressed look, including
  letting go when the pointer slides off while held.
- `target.pivot_point = (0.5, 0.5)`. Press: scale 1 → **0.92** over **100 ms**, `STANDARD_DECELERATE`, via `easeActor`.
  Release: back to 1 with `spring(scaleStiffness(800), 0.6, t)` from `lib/spring.js` on a timeline, as `_startBounce`
  does (duration from `springDuration`, then `motionTime`/`adjustAnimationTime`). A release mid-press starts the spring
  from the current scale. With `enable_animations` off, set the scale at once.
- On destroy and on bar teardown, stop the ease/timeline and disconnect. On unmap, reset to scale 1 from an idle (never
  inside the unmap).
- Targets: the launcher pill (`this.launcher.child`), the Phone Link `phonePillStack` (so the glow shrinks with the pill),
  and each `TaskbarAppButton`'s `_iconPlate`, overflow-menu buttons included. The launch bounce moves the plate's
  children with `translation_*`, so the two compose. The notification dot, glow and icon shadow are inside the plate and
  scale with it (spec 85 Layering). The running indicator doesn't scale.
- **Drags:** stock `dnd.js` emits `drag-begin` before it reads `getDragActorSource()`'s transformed position and size,
  so the app button saves the current scale, resets the plate to 1 for sprite placement and snap-back, and makes the
  source transparent in the same frame. The sprite starts at the saved scale around its center and uses the release
  spring to reach 1. It starts at full size with animations off. Cancel, drop, or sprite destruction stops the spring
  so stock DND can take over. Drag end restores the source's opacity if drop-gap cleanup hasn't handled it.
- No restyles: scale is a transform, so it adds no St style matching during motion.

### Tests
- Unit test for `addPressSquish` with a fake button/target: press → target eases to 0.92, release → back to 1,
  animations off → immediate, destroy → no transition left.
- Probe steps under `taskbar` in `tools/probe/probe-ext/extension.js`, registered in `coverage.json`:
  - `taskbarDragStill`: start a drag on a pinned icon with the virtual pointer. For the first 300 ms, every other app
    slot's `allocation.x1` (`y1` on a side bar) stays within 1 px. Cancel with Escape: the same check holds during
    teardown.
  - `taskbarDragSlide`: during a drag, move from one icon to the next one over. Sample the slot passed over each frame:
    it moves monotonically by one pitch (±1 px), and the row's total length holds the criterion in B.
  - `taskbarPressSquish`: press and hold on the launcher, the phone pill and an app icon: scale < 1 while held, 1 within
    the spring time after release. A drag started after a 200 ms hold hides the source immediately, and the sprite
    reaches the plate's unscaled width within the spring time. The runner registers the pinned fixture before Shell
    starts. The probe waits for the bar rebuild before aiming, resolves the live targets for its samples, and waits for
    release dispatch before closing any panel that opened. It verifies that the grab clears before pressing again.
- Run at `PROBE_SCALE=1`, `1.6666667 MONITOR=2560x1600`, `2`, and with Large Text, on the bottom and a side bar.

## Rev — The drawer scrim leaves the taskbar's fillets and seam undimmed (user report, 2026-11-30)
User (screenshot, light theme, split windows): "when a window is split and the app drawer opens, the corners of the
taskbar become dark, which is incorrect."

**Cause.** The scrim covers the drawer monitor down to the bar's resting rect (`bar.y` on a bottom bar, the side clip on
a side bar). The taskbar paints two things just outside that rect, inside its `_background`: the 1 px seam overhang of
`.andromeda-taskbar-surface` (`y: -1`, `x: -1` on a right bar) and the concave tile fillets from spec 12 Rev 53/59. The
scrim dims both (light: 20% black, so `#eeecf4` reads `rgb(191,188,196)`) while the bar itself stays bright, so the
fillets look like dark corners and a darker line runs along the bar's inner edge.

**Behavior.** The taskbar looks the same with the drawer open as with it closed: its fillets and seam overhang keep the
bar's exact color, at every point of the open and close motion, a drag of the sheet included. Windows, wallpaper and the
top bar under the scrim are dimmed as before. The client's own rounded corner inside each fillet stays dimmed.

**How.** The scrim leaves the drawer root and becomes its own non-reactive `Main.uiGroup` child, stacked directly
below the drawer monitor's taskbar actor, so the bar (surface, seam overhang, fillets) paints once, above the dimming.
A repaint of the fillets above the scrim (a `Clutter.Clone`) was tried and rejected: the fillet's antialiased arc
pixels got the bar color twice, a light halo on every curve. The drawer root and its sheet stay where they are (just
below the shield), so the sheet and drawer menus stay above the bar, and the root's pick still gives the bars input.
Taskbar hover previews are top chrome above the root, as before. The scrim shows and hides with the root, keeps its
opacity progress and geometry (`_position`), and is restacked wherever the drawer already re-syncs against a rebuilt bar
(`syncStacking`). With no taskbar on that monitor it sits directly below the root, as today. On a side bar the rail sits
directly above its top bar, so the top bar stays under the scrim, as today. `disable()` destroys the scrim, which no
longer dies with the root.

**Checks.** Unit test in `tools/app-drawer-test.js`: the scrim is a uiGroup child directly below the drawer monitor's bar
(bottom and side), follows a rebuilt bar, falls back to directly below the root with no bar, shows and hides with the
root, and is destroyed on disable. Probe step
`drawerFilletsUndimmed` (drawer group in `coverage.json`): with a snapped left/right pair and an always-shown bottom
taskbar, open the drawer and compare a fillet pixel and a seam pixel against the bar's own color in a screenshot
(within 2 per channel), and a window pixel against its dimmed value. Scale 1, 1.6666667 at 2560x1600, and 2; no JS
ERROR or CRITICAL.

## Rev — Your own order, folders, Sort by name and recent apps (user, 2026-11-30)
User: "be able to sort both alphabetically and by your own. With by your own, you can move icons around and also
create folders. ... an option to show your most recently opened apps at the top, similar to how android does it."
User decisions: no Sort by color (ChromeOS has one; user said no, 2026-11-30). The **ChromeOS model** (your own order is the only order, "Sort by name" is a one-time action with
Undo) and a top row of the apps you **opened last**, newest first.

This replaces Rev 12's "The order is always this, with no other source". Rev 12's comparator (`compareApps`) stays:
search tie-breaks and Sort by name use it. Search is unchanged and flat: apps inside folders show as ordinary results.
Each part below is one commit, in order.

### A. Layout model (`lib/drawerLayout.js`, pure, no St/Clutter/Shell imports)
- A layout is an ordered array of entries: `{app: '<desktop id>'}` or `{folder: '<id>', name: '<text>', apps: [ids]}`.
  Folder ids are generated (`folder-<n>`, unique in the layout) and never shown.
- `parseLayout(json)` → entries; invalid JSON, unknown entry shapes, duplicate apps (keep the first) and folders with
  fewer than 2 apps (turn into a plain app entry, or drop when empty) are repaired, never thrown.
- `serializeLayout(entries)` → compact JSON string.
- `reconcile(entries, apps, compare)`: `apps` is the drawer's filtered app list (NoDisplay and parental filtering as
  now). Drop ids no longer in `apps`, including inside folders (then apply the 2-app rule). Add new ids: if the layout
  is currently **sorted** (`isSorted`), insert each one at its sorted position; otherwise put them at the **front**,
  sorted among themselves (ChromeOS; user, 2026-11-30). An empty or missing stored layout reconciles to the fully sorted list. Returns
  `{entries, changed}`.
- `sortByName(entries, nameOf, compare)`: folders sort by folder name with apps by app name, in one sequence, using
  the same locale rule as `compareApps` (whole words, `sensitivity: 'base'`, `numeric: true`, ties by id); the apps
  inside each folder are sorted too. A folder with an empty name sorts as "Unnamed" (ChromeOS
  `reorder_util.cc`). `features/appDrawer.js` imports `compareNames` from this module instead of keeping its own copy.
- `isSorted(entries, ...)`: true when the top level and every folder are in that order.
- Moves, all returning new arrays: `move(entries, id, toIndex)` (top level), `createFolder(entries, targetId, draggedId,
  name)` (the folder takes the target's index; default name `''` shows as "Unnamed" in the UI, as Launcher3 does),
  `addToFolder`, `removeFromFolder(entries, folderId, appId, toIndex)` (a folder left with one app becomes that app
  in the folder's place), `renameFolder`.
- Storage: new key `drawer-layout` (type `s`, default `''`), data only, no prefs row. Write it only when the layout
  actually changes (moves, folders, rename, sort, reconcile with `changed`), never per frame.
- Unit tests in `tools/app-drawer-layout-test.js` (registered with `tools/run-unit-tests.sh`): repairs, reconcile in
  sorted and unsorted layouts, the Rev 12 names ("Eye of GNOME, Eyedropper", "File Roller, File Shredder, Files"),
  folder create/add/remove/dissolve, move bounds, sort inside folders.

### B. Grid from the layout, Sort by name with Undo
- `_buildGrid` builds cells from the reconciled layout instead of sorting `_apps`; it writes back only if `changed`.
  The cell list becomes "entries" (an app cell or a folder cell); `_gridButtons` and keyboard navigation follow the
  layout order. Folder cells render in part E; until then a folder entry is laid out as its apps in order (part B
  must not lose folders read from the key).
- **Empty-space menu:** secondary click or long press on drawer space that isn't a cell, the search pill, the fast
  scroller or the handle opens a two-item menu, **Sort by name** then **Show recent apps** (part C), built like the
  drawer's app menu (same classes:
  `andromeda-desktop-menu andromeda-taskbar-menu andromeda-drawer-menu`, grouped shadow, light variant, menu manager,
  `destroyMenuAfterPaint`), anchored at the pointer. Menu key with focus on the grid background opens it too. Sort by
  name is insensitive when the layout is already sorted.
- **Sort by name** saves the previous layout, applies `sortByName`, and shows the existing `DesktopSnackbar`
  ("Apps are sorted by name", action **Undo**, plus a close button) at the bottom of the drawer's monitor work area,
  above the drawer. As in ChromeOS (`toast_container_view.cc`, `chrome_app_list_model_updater.cc`) it has **no
  timeout**: Undo restores the saved layout; the close button, the drawer closing, an app install, or any layout change
  by the user (move, folder create/add/remove/rename) dismisses it and forgets the saved layout. Add a no-timeout +
  close-button option to `DesktopSnackbar` without changing its desktop behavior; it fades out over 200 ms. Cells move to their new places with
  the Rev 17 order ease if one exists, else at once (no new animation is required here).
- **Fast scroller:** the letter popup and section jumps work only while `isSorted`; otherwise the scroller stays as a
  plain scrollbar thumb (drag scrolls, no letter popup, no section snapping).

### C. Recent apps row
- New keys: `drawer-show-recent` (`b`, default `true`, prefs row "Show recent apps" on the drawer's existing prefs
  page) and `drawer-recent-apps` (`as`, default `[]`, data only).
- **Menu toggle (user, 2026-11-30):** the empty-space menu (part B) has a second item below Sort by name, **Show
  recent apps**, a switch row bound to `drawer-show-recent` (same row type as the desktop menu's `ItemSwitch` in
  `features/desktop.js`, with a clock icon). Toggling it keeps the menu open and shows or hides the row at once (the
  grid moves up or down by the row height, eased 250 ms `STANDARD`, at once with animations off); it follows
  `changed::drawer-show-recent` so the prefs row and the menu stay in sync. Part B adds the item; part C wires it.
- Track launches in the drawer feature: `Shell.AppSystem` `app-state-changed` when an app goes from `STOPPED` to
  `STARTING` or `RUNNING`. Move its id to the front, keep at most 12 ids, and write only when the list changes. Ids of
  apps not in the drawer's app list are skipped. Turning the key off clears the list and stops tracking.
- The row sits between the search pill and the grid, one row of `this._columns` cells, same cell type and size as the
  grid, with a 1 px `outlineVariant` divider 8 dp below it (the grid moves down by the row height + 16 dp). It shows
  only when the key is on, the search is empty and the list has at least **4** apps (ChromeOS `kMinRecommendedApps`);
  otherwise no space is reserved.
  Apps also stay in their grid place (Android does the same). The row scrolls with the grid.
- Recent cells launch, open the app menu and drag to the taskbar like grid cells, but they are not reorder or folder
  targets and can't be moved within the drawer.

### D. Drag to reorder inside the drawer
- An app drag no longer closes the drawer on `drag-begin`. While the pointer is over the sheet, the drag reorders:
  - The target slot is the cell under the pointer's center, computed from the stored grid geometry (cell width,
    `ROW_HEIGHT`, columns, scroll offset), never from `get_allocation_box()`.
  - The target slot changes only after the pointer has rested on it for **120 ms** (ChromeOS `kReorderDelay`), so
    sweeping across the grid doesn't ripple every cell.
  - Cells between the source slot and the target slot ease one slot over with `translation_x/y` over **300 ms plus
    50 ms per row** of distance (ChromeOS cascade), curve `cubic-bezier(0.4, 0, 0, 1)` (ChromeOS
    `ACCEL_40_DECEL_100_3`), animations off → at once; the grid's attachments change only on drop. No sizes or styles
    change during motion.
  - Over the top or bottom **32 dp** of the scroll view the list auto-scrolls at **400 dp/s**, from a frame clock or
    timeline (not a GLib timeout loop); never while the pointer is more than 8 dp outside the scroll view (ChromeOS
    `scrollable_apps_grid_view.cc`).
  - The drag sprite grows to 1.2x over 200 ms when the drag starts (ChromeOS `app_list_item_view.cc`).
  - Drop on a slot: `move()` the entry, save, re-attach the cells, clear translations in the same frame.
- When the pointer leaves the sheet (and its blurred backdrop) the drawer closes as today and the drag continues to
  the taskbar and desktop targets. Cells snap back to rest. Coming back over the taskbar keeps today's pin drop.
- Escape or a cancel restores every cell to rest; snap-back still goes to the source plate.
- Rev 27's body drag (drag to close) still never starts from an app cell.
- Keyboard (ChromeOS `HandleKeyboardMove`): **Ctrl+Left/Right/Up/Down** moves the focused grid entry one slot
  (keeps focus on it, scrolls into view, saves). **Ctrl+Shift+arrow** moves a focused app into the neighbor in that
  direction (an app → new folder, which opens; a folder → joins it); inside an open folder it moves the app out to the
  grid, next to the folder. Not in the recent row or search results, and ignored during a pointer drag.

### E. Folders
- **Create/join:** while dragging an app, a pointer within **38 dp** of another app's or a folder's icon center
  (ChromeOS `folder_bubble_radius`, no delay) shows folder accept feedback at once: the
  `andromeda-desktop-folder-icon` circle behind the target, eased from the icon size to **1.27x** over **125 ms**,
  ease-in (ChromeOS 60 → 76 dp). Dropping then creates a folder (`createFolder`) or adds to it (`addToFolder`).
  Leaving that circle cancels the feedback and resumes slot reordering. A folder holds at most **48** apps; a full
  folder shows no feedback.
- **Folder cell:** same size as an app cell. The icon is the 48 dp `andromeda-desktop-folder-icon` circle with up to
  4 app icons placed by `folderPreview()` from `features/desktop.js` (move `folderPreview` and the folder constants to
  a small `lib/folderPreview.js` and import it from both features). Caption = folder name, or "Unnamed".
- **Open folder:** click, Enter or Space opens a folder panel (open/close **250 ms**, ChromeOS) centered over the
  drawer's grid area: the desktop
  folder's light/dark surface (radius 28 dp, `lib/softShadow.js`, no blurred `box-shadow`), the name as a flat
  inline-rename label at the top, then a grid of up to 4 columns with the same cells, scrolling past 4 rows. The grid
  under it dims to 40% and ignores input. Esc, a click outside the panel, or the drawer closing closes it.
- **Rename:** click the name (or right-click the folder cell → **Rename**) to edit inline. The entry stays
  `editable = false` until it has key focus (AGENTS.md); Enter or focus loss saves, Esc cancels. Runs of whitespace
  collapse, at most **28** characters (ChromeOS `folder_header_view.cc`). Empty → shown as "Unnamed".
- **Inside a folder:** apps launch and open their menu as in the grid. Dragging reorders within the folder; dragging
  out of the panel closes it and continues as a grid drag (drop in the grid → `removeFromFolder` at that slot; out of
  the sheet → taskbar/desktop as in D). A folder left with one app dissolves into that app at the folder's slot,
  with the desktop's dissolve motion (200 ms) if available. (ChromeOS keeps a one-app folder and deletes only empty
  ones; the user chose Android's and Andromeda's desktop behavior, 2026-11-30.)
- Folder cells take part in reorder (D) and Sort by name (B) like apps. A folder can't be dropped into another folder.
- Accessibility: folder cells have role button and accessible name "Folder: <name>"; the panel is a focus group.

### F. Tests and probe
- Unit: part A tests; recent-list update (front, dedupe, cap 12, skip unknown); `isSorted` gate for the scroller.
- Probe steps under `drawer` in `tools/probe/probe-ext/extension.js`, registered in `tools/probe/coverage.json`:
  `drawerSortByName` (fixture order shuffled → menu → sorted; Undo restores; item insensitive when sorted),
  `drawerRecentRow` (launch 2 fixture apps → row shows them newest first; key off → no row and empty list; hidden
  while searching), `drawerDragReorder` (virtual pointer drag one slot over → cells ease, drop saves, layout order
  changed; drag out of the sheet → drawer closes and the taskbar pin target still works; Escape restores),
  `drawerFolder` (app on app → folder with 2-item preview; add a third; rename; open/close; drag out → dissolves at
  one app; Sort by name sorts inside), plus disable with the drawer open, a folder panel open and a drag in progress:
  no JS ERROR or CRITICAL.
- Run at `PROBE_SCALE=1`, `1.6666667 MONITOR=2560x1600`, `2`, and with Large Text; bottom and side taskbar.

## Rev — Sort menu shows which order is on (user, 2026-11-30)
User: "we need to redesign this so it's clear if it's sorted alphabetically or by your own." The empty-space menu
showed one "Sort by name" row (insensitive when already sorted, no icon, out of line with the recent-apps row), so
the current order was invisible. Mockups https://claude.ai/artifact/XZx6hS4XRs6PveaBFH4w6T; user picked **A**.
- **Menu (top to bottom):** "Your own order" (6-dot drag-handle icon), "Name, A to Z" (A→Z sort icon), a separator,
  then "Show recent apps" (clock icon + switch, unchanged). Every row has a leading 20 px icon, so the labels line up.
  The row for the current order has a trailing check (`andromeda-check-symbolic`, accent color, the same check
  style the taskbar/desktop menus use if they have one). Current = **Name, A to Z** when `isSorted(layout)`, else
  **Your own order**. The check is also exposed to assistive tech (checked state on the row).
- **Name, A to Z** when the layout is unsorted: the existing Sort by name action (saves for Undo, sorts, snackbar
  "Apps are sorted by name" + Undo, unchanged). When already sorted: it just closes the menu.
- **Your own order** restores your last own arrangement: new key `drawer-layout-custom` (`s`, default `''`, data only,
  no prefs row). Every layout write whose result is unsorted also stores that layout there (moves, folders, rename,
  Undo, reconcile with `changed`). Picking it while sorted parses + reconciles the stored layout (as Undo does, same
  parental-controls guard), writes it as `drawer-layout`, dismisses a sort snackbar, and cells move with the order ease
  as Sort by name does. When already in your own order it just closes the menu. With nothing stored (never arranged
  by hand) the row is insensitive.
- Dragging an app while sorted switches to your own order as today (and stores it).
- New icons: add symbolic SVGs `icons/andromeda-drag-handle-symbolic.svg` (2×3 dots) and
  `icons/andromeda-sort-alpha-symbolic.svg` (A→Z), drawn on the 16 px grid like the other andromeda-*-symbolic icons.
- Light menu variant, Large Text and all scales as the existing drawer menu. Keyboard: menu key / arrows unchanged.
- Uninstall/reset: clear `drawer-layout-custom` wherever `drawer-layout` is cleared.
- Known limits (review 2026-12-01, accepted): an own order saved before this Rev is classified only against the apps
  the drawer currently shows (a parental-controls-hidden app can make it look sorted, so it isn't backed up); a
  hand-edited `[]`/invalid `drawer-layout-custom` blocks that one-time backup; a saved order whose apps were all
  uninstalled keeps "Your own order" enabled (picking it changes nothing).
- Probe (2026-12-01, Beta 4.1 LT sweep): `drawerDragReorder` and `drawerFolder` pointed 3 px above a cell's bottom edge.
  At Large Text 1.25 the icon sits 4 px higher, so that point was 36 px from the next row's icon center, inside the
  38 px folder radius, and the drawer (correctly) offered a folder instead of a slot. Probes now use
  `drawerSlotPoint()`: half a cell height below the icon center (half a row from each icon). No runtime change.

## Rev — "Your own order" says why it's off (user, 2026-12-05)
User: "why can't i select 'your own order'". Nothing was stored in `drawer-layout-custom` (sorted before the Rev that
backs it up), so the row was correctly insensitive, but it looked like every other row and gave no reason.
- **Disabled look:** while "Your own order" is insensitive, its label and its drag-handle icon use the M3 disabled ink:
  `rgba(230, 224, 233, 0.38)` on the dark menu, `rgba(29, 27, 32, 0.38)` on the light one
  (`.andromeda-drawer-sort-menu.andromeda-taskbar-light`). Scope the rule to `.andromeda-drawer-sort-menu` with
  `:insensitive`; other menus don't change. It doesn't react to hover (no hover fill; stock insensitive items are
  already non-reactive, keep it so).
- **Hint line:** under the label, a second line **"Drag apps to arrange them"**, shown only while the row is
  insensitive (nothing stored and the layout is sorted), hidden otherwise. Same left edge as the label, 2 px gap
  (inline style or CSS, never a JS margin), font-size 9pt, weight 400, color `#cac4d0` dark / `#49454f` light (full
  readable on-surface-variant, *not* dimmed: the hint must be legible). It wraps (`WORD_CHAR`, no ellipsis) like the
  label, so Large Text grows the row. Build it as a vertical `St.BoxLayout` (`orientation: VERTICAL`) holding the
  existing `item.label` and the hint `St.Label`, put where the label was; `x_expand` stays on that box so the trailing
  check stays at the end. `item.label_actor` stays the title label; the hint is announced by setting the item's
  `accessible_name` to "Your own order, Drag apps to arrange them" while shown and back to "Your own order" otherwise.
- `_syncGridMenuOrder()` drives both: it already runs on menu open and on `changed::drawer-layout-custom`, so the hint
  disappears as soon as a hand arrangement is stored.
- Nothing else changes: "Name, A to Z" row, check, Show recent apps, activation behavior.
- Probe: extend `drawerSortByName` (or the step that opens the sort menu with an empty `drawer-layout-custom` in the
  probe's own settings): with nothing stored and the layout sorted, the row is insensitive, the hint is visible with
  that exact text, the label's color alpha is 0.38 (±0.01); after an own order is stored, the hint is hidden and the row
  sensitive. Holds at s1, s1667, s2, lt.

## Rev — scrollbar thumb sized to the view (user, 2026-12-06)
> fix the scrollbar if there's only a little left to scroll. Currently the scrollbar size is fixed, so the scroll bar
> moves really fast.

Since Rev 17, `max-size: 52px` pinned every St scrollbar thumb to 52 px. Remove `max-size` and keep `min-size: 52px`
so the thumb follows the visible fraction of the content, capped at the track length. The drawer's letter fast scroller
keeps its fixed 52 px thumb.
- `cardScrollbar()` checks the proportional height within 2 px, including in a slightly overflowing view where the thumb must exceed 52 px, and reports the expected height and adjustment values.

## Rev — Touchpad scrolling follows the fingers and flings (user, 2026-12-06)
User: "We need to tune the app drawer on the touchpad. It's currently too sensitive, and when letting go, there is no
inertia." Two-finger scrolls reach St.ScrollView unchanged, so St moves the list `delta × page_size^(2/3)` per Clutter
unit (about 86 px for 10 px of finger travel on a 800 px page, so ~8× too fast) and stops dead on lift.

**Googlebook reference** (launcher dump, `com/android/launcher3/allapps/AllAppsRecyclerView.java`):
`onInterceptTouchEvent`/`onTouchEvent` hand trackpad events (`MotionEventsUtils.isTrackpadMotionEvent`, classification
3 two-finger swipe or 4 multi-finger) to RecyclerView as a finger drag; only mouse drags are cancelled. So the list
tracks the fingers 1:1 and flings on lift with Android's stock `OverScroller` spline. The launcher sets no friction of
its own; framework-res has the stock `config_scrollFriction` 0.015, `config_viewMinFlingVelocity` 50 dp and
`config_viewMaxFlingVelocity` 8000 dp. Android also stops a fling when fingers touch the touchpad (inputflinger
`GestureConverter`, fling tap-down).

Applies to the drawer grid / search results scroller and to every folder's scroller. Not to Quick Settings (its
horizontal `smoothWheelScroll` stays wheel-only) or any other scroller.

- **Input:** the scroller handles wheel and touchpad scrolls in `captured-event`, before its scrollbar can consume
  them. The stage's `handleScroll` gets first chance to accept events for the open/close gesture. Finger tracking
  uses SMOOTH scrolls with source FINGER or a touchpad device. Pointer-emulated touchpad events are consumed before
  any scroll state changes.
- **Tracking (1:1):** each event moves the adjustment by `dy × 10 × scale_factor` px (Clutter unit = 10 libinput px,
  as Shell's ScrollGesture `SCROLL_MULTIPLIER` and the drawer's own close gesture use). Same sign St uses (the
  delivered `dy`; natural scrolling already arrives in it). Clamp to `[lower, upper − page_size]`. Stop any wheel ease
  or fling first. Return `EVENT_STOP`. Horizontal `dx` is ignored.
- **Velocity on lift:** the sequence ends on an event with `get_scroll_finish_flags()` set or `dx = dy = 0`. Velocity
  = finger travel (unclamped, in stage px) over the samples in the last **100 ms** before that event, by event time.
  If the newest motion sample is more than **40 ms** older than the finish event, the fingers had stopped: velocity 0.
- **Fling:** in logical px/s (`v / scale_factor`), none below **50**, clamped to **8000**. Android's OverScroller spline
  with density 1 (1 dp = 1 logical px, ppi 160):
  - `coeff = 9.80665 × 39.37 × 160 × 0.84`, `friction = 0.015`, `INFLEXION = 0.35`,
    `DECEL = ln(0.78) / ln(0.9)`
  - `l = ln(INFLEXION × |v| / (friction × coeff))`
  - duration ms = `1000 × exp(l / (DECEL − 1))`; distance = `friction × coeff × exp(DECEL / (DECEL − 1) × l)`
    (2000 px/s ≈ 925 ms and 647 px)
  - position at time t is `distance × splinePosition(t / duration)`, from OverScroller's 100-sample `SPLINE_POSITION`
    table (START_TENSION 0.5, END_TENSION 1.0, P1 = 0.175, P2 = 0.35) with linear interpolation between samples.
  - Distance and the result are multiplied by `scale_factor` to stage px. Driven per frame by a `Clutter.Timeline`
    on the scroll view (frame clock, not a GLib timer). Positions are rounded to whole px.
  - The fling stops at `lower` or `upper − page_size` (no bounce, no stretch).
  - Physics, not a UI animation: the Animation speed pref and spec 33's motion scale don't change it. With
    animations off (`St.Settings.get().enable_animations` false) there is no fling: the list stays where the fingers
    left it.
- **Stopping a fling:** a new scroll event on the scroller after the emulated touchpad event check, a `TOUCHPAD_HOLD`
  begin over it (fingers rest on the touchpad), a button press or touch begin inside it, the existing `stop()`
  callers (fast scroller, drag auto-scroll, search, close), a change of `upper` or `page-size`, and `destroy()`.
- **Mouse wheel** is unchanged (the 200 ms STANDARD_DECELERATE ease per notch).
- Folders: the folder scroller gets the same helper (so its wheel ease matches the grid's too); it's destroyed with the
  folder panel, and every place that stops `_wheelScroll` during a drag also stops the folder's.
- Probe: extend `drawerWheelScroll` with a touchpad part on the grid (enough apps to scroll; start mid-list so no
  close gesture begins): continuous FINGER events of known `dy` move the adjustment `dy × 10 × scale` each (±1 px);
  a fast sequence then finish keeps moving for at least 300 ms after the finish, decelerates, stops, and travels
  within 10% of the spline distance for the measured velocity; a slow drag that pauses 60 ms before finish doesn't
  fling; a new scroll event during a fling stops it. Holds at s1, s1667, s2.

## Rev — drawer fast scroller thumb sized to the view (user, 2026-12-07)
> Like we did for the scrollbar in the notification tray, do the same for the app drawer

Supersedes "keeps its fixed 52 px thumb" in the 2026-12-06 Rev. `DrawerFastScroller`'s thumb follows the visible fraction
of the content like the St scrollbars: height = `round(track height × page_size / (upper − lower))`, at least
`52 × scale`, at most the track height. Width, x, colors, the 8/10 px press easing, the letter popup and the
fraction-to-section drag mapping are unchanged; travel stays `track height − thumb height`.
- The height is set in the idle sync that already places the thumb (`queueSync`, run on `notify::upper`,
  `notify::page-size`, `notify::value` and from `configure`), never from allocation. While a drag holds the grab the
  height stays put, like the position, so the grab offset stays valid; the sync after release applies the new height.
  A track height change from `configure()` during a drag ends the drag.
- Probe: the `app-drawer` "source scrollbar dimensions" check expects the proportional height (±1 px) and reports the
  expected height and the adjustment values. Holds at s1, s1667, s2.

## Rev — Drawer search finds open windows (user-approved plan, 2026-12-09; built 2026-12-10)
Typing in the drawer also finds windows you already have open, on any desk.

- A **Windows** section sits first among the results (after a dictionary card), above Apps, with up to **3** rows. It shows only when something matches.
- **Match:** case and accents folded; every typed word must appear in the window's title or its app's name. Order: titles that start with the query, then
  titles with a word that starts with it, then the rest; ties go to the most recently used window.
- **Which windows:** every normal window on every desk and monitor, minimized ones included. Not skip-taskbar windows, and not attached dialogs (their parent
  is found instead). User session only.
- **Row:** the same row as other results: the app's icon, the window title, and the app's name as the subtitle. When there is more than one desk, a pill at the
  row's end names the window's desk (the desk's own name, or "Desk 2"); a window on all desks says "All desks". The pill uses the secondary-container
  fill, 24 tall or taller with Large Text, radius half its height, and never shrinks; the title ellipsizes instead.
- The accessible name is the title, the app and the desk.
- **Activate:** the drawer closes, then the window's desk is shown and the window focused (`Main.activateWindow`). A window that closed meanwhile does nothing.
- **Enter:** still opens the first app when an app's name starts with what was typed; otherwise it takes the first result, which may be a window. So "fi" + Enter keeps
  opening Firefox the way it does today.
- **Cost:** windows are read once per query change. While results with windows show, a closed window's row goes away and a retitled one updates; those signals are
  connected only then. Nothing runs while the drawer is closed or the field is empty. No setting.
- Context menu, drag and drop: none on window rows.

### Checks
- `lib/windowSearch.js` (pure) with a host test: folding, every-word rule, order, cap, exclusions, desk label choice.
- Probe `drawerWindows`: windows on 3 desks, one minimized; searching a title shows the row and its desk pill; activating it switches desk and focuses the window; closing
  a window removes its row; an app-prefix query keeps the app as the Enter target; Large Text keeps the pill whole; right-to-left puts it on the left.

## Rev — Switching desks closes the drawer with its motion (user, 2026-12-16)
> opening the app drawer and then swiping to change virtual desks causes the app drawer to vanish. This should just close the app drawer

- A desk switch while the drawer is open (touchpad swipe, also one that returns to the same desk, or a keyboard shortcut) closes the drawer with its
  normal 250 ms close while the desks slide below it. Before, the switch's own modal grab revoked the drawer's and the sheet disappeared in one frame.
- A flick that ends before the drawer reacts closes it too. With animations off, a switch closes the drawer at once.
- Any other foreign grab still closes the drawer at once.
- Probe `drawerDeskSwitch`: a swipe, a canceled swipe, a flick and Super+Page Down each paint partial close frames, then leave no grab behind;
  Super+Page Down with animations off closes the drawer without them.
- Known limits, each needing a second action within about 300 ms: a drawer reopened while a released swipe still settles stays open if a shortcut then
  switches desks again; a system dialog that opens in that same moment closes it with the motion instead of at once; and a sheet let go partway through
  a drag still disappears at once if the desk changes before it settles.

## Rev — Swiping up to the overview closes the drawer with its motion (user, 2026-12-16)
> when the app drawer is open, three finger swipe [up] should close the app drawer using the standard animation, instead of cutting out

- When the overview starts showing while the drawer is open (touchpad swipe up, hot corner, Activities), the drawer closes with its normal 250 ms close above
  the overview, which keeps following the fingers. Before, the sheet disappeared in one frame.
- A sheet that is already closing finishes its motion. One held partway through its own drag, or still settling from it, disappears at once as before.
- Unchanged: with animations off or reduced the drawer closes at once, and so does a drawer opened over the overview when the overview hides (Rev 26).
- Probe `drawerDeskSwitch` covers a paced swipe up and a flick.
- Known limit, as in every animated close: a click on the sheet in the 250 ms while it slides away still reaches the drawer, not the overview below it.

## Rev — Touch flings the list; no handle (user, 2026-12-16)
> The app drawer doesn't react to finger flinging. Fix this. Also, remove the app drawer handle at the top

- **Cause:** on a touchscreen St's own `StScrollView pan` moves the list with the finger but drops the speed on lift. The 2026-12-06 Rev
  flings only two-finger touchpad scrolls.
- **Touch fling:** lifting a moving finger flings the grid, the search results and an open folder with the same Android spline, limits
  (50 to 8000 logical px/s), 100 ms velocity window and 40 ms lift pause as the touchpad. Motion before St recognizes the pan counts
  too, but only from the one finger that starts it. Touch and touchpad keep separate speeds. St still does the 1:1 panning.
  A mouse drag never flings, and with animations off nothing does.
- **Stopping it:** a touch on the coasting list stops it. That touch opens nothing (no app, no menu) and lifts no icon, but it can pan and fling again. The
  next tap works as usual. A pan also stops a running wheel ease.
- **Handle:** the 32 x 4 pill of Rev 21 is gone, with its light, dark and dynamic colors. The spacing doesn't change, and the strip above the
  search pill still closes the drawer when dragged down by mouse or touch.
- Probe `drawerWheelScroll` gets a virtual touchscreen part on app icons: coast after a flick, a three-event flick, no coast after a pause, a flick after resting, a tap and a hold
  that stops the list without opening an app, a second flick, and a normal tap. Holds at s1, s1667, s2.

## Rev — No shortcut opens GNOME's app grid (user, 2026-12-16)
> block shift + a or any keyboard shortcut that opens the stock GNOME app drawer

Read as Super+A, GNOME's "Show all apps" shortcut. Replaces "Super+A keeps its current behavior" (spec 12, part 6) while the drawer is on.
- **Super+A**, or whatever the user set "Show all apps" to, does nothing: on the desktop, in the overview and with the drawer open.
- **Super+Alt+Up** still goes from the desktop to the window picker. It stops there, also when pressed twice quickly.
- **Ctrl+Alt+Tab** in the overview no longer lists Apps, which opened the grid.
- Super still opens the drawer. With the drawer or the taskbar off, all three work as in GNOME again. No setting.
- Probe `drawerBlocksAppGrid`: real key presses for both shortcuts, then the same presses with the drawer off reach the grid.
- Not keyboard, so unchanged: the D-Bus call `ShowApplications`.
- Known limits: another extension's own handler for these two shortcuts becomes GNOME's when the drawer turns off; and a Ctrl+Alt+Tab switcher
  held open while the drawer is being turned on still lists Apps that one time.

## Rev — The drawer is always on and GNOME's app grid is emptied (user, 2026-12-16)
> Would it be possible to tear down the entire GNOME app drawer?
> Andromeda drawer should be permanently on if andromeda is enabled. Also yes

Replaces the 2026-11-04 Rev ("the drawer needs both switches") and extends "No shortcut opens GNOME's app grid" above. The grid's actor stays: stock
`ControlsManager` and its layout allocate, ease and focus `controls._appDisplay` directly, and `appDisplay.js` is shared with the dash and app search.

### Part 1: the drawer and the taskbar have no off state
- **Nothing reads `app-drawer-enabled` or `taskbar-enabled` anymore**, so a `false` saved by an older version stops counting. The taskbar is included because the
  drawer opens from it, stacks against it and gets `setLauncherHandler` from it. Neither has had a preferences row since 2026-11.
- **Both keys stay in the schema**, default `true`, summary "No longer used: the app drawer is always on" (taskbar likewise). Reading a key that is missing from the
  schema aborts the process, and after an update the old code keeps running in the Shell until the next sign-in. Nothing writes or resets them.
- `extension.js`: `_featureKey` returns null for `app-drawer`, `taskbar` and `quick-switch`; `_wantsFeature` drops its drawer-needs-taskbar line.
- Readers treat both as true and lose the off branch and the `changed::` handler: `desksOverview.js` (`_taskbarEnabled`, `_drawerEnabled`, `_useGnomeSearch`,
  `_gnomeSearchActive`, the stock-dock layout), `desksWindows.js`, `deskLabel.js`, `deskSwitcher.js`, `desktop.js`, `nudges.js`, `osd.js`, `rambler.js`,
  `screenCaptureShelf.js`, `taskbar.js`, `stockAppGrid.js`, `lib/tipsCatalog.js`. Behavior with both on does not change at all.
- `taskbar.js`: `_stockLauncher` goes. Until the drawer has set its handler, a launcher click does nothing.
- If the drawer fails to start, `stockAppGrid.js` gives the Apps button a handler that opens and closes GNOME's restored grid. The taskbar hides GNOME's dock, so
  the button is the only visible way to it. A drawer that starts later replaces the handler.
  Known limit: a click while that grid is still closing reopens the window picker instead; the next click opens the grid.
- `stockAppGrid.js` keeps its undo, used by `disable()` and when the drawer fails to start, and its retry on unlock.
- `_gesturePickerOnly` stays: a swipe that begins above the picker still uses stock's path.
- Spec 12's stock-dock rules (2026-11-04) end with this. README "Simpler preferences" moves both keys to a "no longer read" line.
- **Tests.** Steps about cleanup keep their checks through one probe helper that makes `_wantsFeature` answer false for a feature, runs `_syncFeatures(true)`, and puts it
  back in `finally`. Checks of the stock dock, GNOME search in the overview and the drawer-off half of `drawerBlocksAppGrid` go with the behavior. Lines that only
  set `true` go. `tools/nested.sh` and `tools/probe/runprobe.sh` stop writing the keys.
- Checks: the extension starts with both keys saved `false` and still has the taskbar, the drawer and an empty stock grid; changing either key while running does nothing.

### Part 2: `features/stockAppGrid.js`
Feature `stock-app-grid`, no key, modes `user` and `unlock-dialog`, so locking doesn't rebuild the grid. Its registry entry comes **before** `desks`: that
feature saves and restores `gestureBegin` and is off while locked, so it has to wrap this one, not the reverse.

`enable()`, with `grid = Main.overview._overview.controls._appDisplay`:
1. **Save guard first.** Own property `grid._savePages = () => {}`. Stock writes `app-picker-layout` from it, so an emptied grid could otherwise overwrite the
   user's GNOME layout. Andromeda never writes `app-picker-layout` or `org.gnome.desktop.app-folders`.
2. **Empty.** Own property `grid._loadApps`, which sets `_folderIcons = []` and `_appInfoList = []` and returns `[]`. Then one `grid._redisplay()`: stock's own path
   removes and destroys every icon and folder. Later refreshes (app installed, favorites, parental controls, folder settings) all reach `_loadApps` and
   find nothing to do.
3. **Startup.** `lib/desktopStartup.js` keeps queueing the grid's deferred work; it does nothing when this feature got there first.
4. **Every way in.**
   - The shortcut and Ctrl+Alt+Tab block moves here from `appDrawer.js`, unchanged.
   - `Main.overview.show(APP_GRID)`, which `showApps()`, `selectApp()` and the D-Bus calls `ShowApplications` and `FocusApp` use, opens the Andromeda drawer on the
     current monitor instead. Own properties on `Main.overview` for `show` and `selectApp`; any other state resolves the prototype's `show` at call time, as
     `lib/touchSwipe.js` does for `hide`, because desks patches the prototype. While locked it does nothing.
   - `controls.gestureBegin` hands stock a tracker whose `confirmSwipe` drops the snap point 2, so swipes stop at the picker with desks off too.
5. **If the drawer fails.** When `featureReady('app-drawer')` rejects because the drawer couldn't start, undo everything here, so the user still has an app list.
   A rejection because the extension is being disabled needs nothing.

`disable()`: remove the own properties, put back the handlers, the Ctrl+Alt+Tab entry and `gestureBegin`, then `Main.queueDeferredWork(grid._redisplayWorkId)`.
Stock rebuilds the grid when it is next shown or within 20 s, from the untouched saved layout. No rebuild inside `disable()`, which also runs at sign-out.

Known limits, each needing the drawer to start at that very moment: a GNOME folder being renamed while Andromeda is turned on can lose that rename; a D-Bus request
for the app list is dropped while the drawer is still loading; with desks off, a swipe begun before can settle on the empty grid.

### What it saves
Measured 2026-12-16 in a headless shell at 1.667, two runs, malloc in use after three GCs, 16 visible apps:
- Memory: about **1.3 MB** (166.0 MB full, 164.7 MB empty), roughly 80 KB an app. The user's desktop has 108 visible apps, so about 8 to 9 MB if it scales evenly
  (not measured). Emptying a grid that was already built frees heap but doesn't shrink the process; emptying it before its first build avoids it.
- Time: a full build took 10 to 13 ms and a refresh with nothing new 5 ms. Stock refreshes at once, not deferred, on every favorites change, so pinning an
  app to the taskbar pays for it each time; more with more apps.
- So the reason to do it is closing the second app list for good; the savings are a small extra.

### Checks
- Host test: registry order (`stock-app-grid` before `desks`), and no file outside the schema names either key.
- Probe `stockAppGrid`, scales 1, 1.667 and 2:
  - the grid has 0 items and 0 folders after startup, after a lock and unlock, and after a favorites change and an `installed-changed`;
  - a saved two-page `app-picker-layout` and a folder are byte-identical after all of that and after disabling the extension;
  - `showApps()`, `selectApp()` and both D-Bus handlers open the drawer and the overview state never passes 1;
  - a long three-finger swipe up stops at the picker, with desks on and off, and again after a lock;
  - disabling the extension brings back the same item and folder count, in the saved order, and Super+A opens the grid; enabling empties it again.
- `drawerBlocksAppGrid` keeps its blocked half; the extension-off check above covers the rest.
- No new CRITICAL or JS ERROR across three disable and enable rounds.

### Order and size
Part 2 first: it is small and stands alone. Part 1 is mostly deletion, but it touches about ten features and some 25 probe steps, so it gets its own branch and a full sweep.
