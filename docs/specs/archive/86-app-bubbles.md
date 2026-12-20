# 86 App bubbles

**Status: removed (2026-11-27).** Merged as cf9cec71 and reverted the same day at the user's request: the
feature cost too much across the taskbar, Quick Switch, desks, session restore and sign-out for what it added over
minimize and Quick Switch. Historical design below. The prototype branch `bubbles-prototype` and `86-app-bubbles` keep the code.

User request 2026-11-27: Android 17-style app bubbles for every app, as a productivity feature, plus Glint
(Magic Pointer) answers opening as a bubble. Mockups: https://claude.ai/artifact/4aJNtT1u6smQjLAGGF11sp (boards
**StackExpanded** and **StackFlows** are this spec; v1 and v2 boards are superseded). A prototype
(branch `bubbles-prototype`) was tried by the user in a nested shell: "This is good", then asked for a movable stack, the
trailing pile and "Open as bubble" from the right-click menu; all three are in this spec.

Precedent (public sources):
- **Android 17 app bubbles** (Pixel Help "Multitask between apps with bubbles"; android.com "Effortless Multitasking With App
  Bubbles"; Android Developers Blog "Android 17 is here"): any app can be opened as a bubble from its icon's long-press
  menu ("Bubble"); bubbles "group in a neat stack on the side of your display"; tapping the stack reveals the active
  bubbles to switch between; up to five at once; tapping outside collapses the active bubble; the bubble bar / stack can
  be dragged to another place; a bubble is dismissed by dragging it onto Close at the bottom of the screen.
- Chat-head trailing (the pile following the dragged bubble) is Android's long-standing bubble drag behavior.

Not a Stage Manager clone: nothing is arranged automatically, and no live thumbnails (a minimized Wayland window stops
painting). Keyboard/automatic tiling stays declined.

## Behavior

### What a bubble is
A bubble is a real `Meta.Window`, at most one per app entry in the stack (one window, not the whole app).
- **Collapsed:** the window is minimized.
- **Expanded (shown):** the window is unminimized, `stick()`, `make_above()`, `hide_from_window_list()`, placed under the
  row. At most one bubble is shown at a time.
- State is derived from `window.minimized`; there is no separate "expanded" flag. Any outside unminimize or activation of
  a collapsed bubble (taskbar click on a single-instance app, a notification's default action, the app presenting itself)
  expands it: collapse any other shown bubble and place this one under the row.
- Eligible windows: `NORMAL`, not transient, not override-redirect, has a compositor actor, `can_minimize()` before
  bubbling. Dialogs of a bubble follow their parent (a minimized ancestor hides its transients).
- Bubbling a tiled or maximized window untiles it first (`WindowTilingFeature.untile()`) and unmaximizes it.
- The window's above, sticky and frame (rect + desk) before bubbling are saved in its entry.

### The stack (collapsed)
- One stack, on the primary monitor's work area. 48 dp disc for the newest bubble's app icon (36 dp icon), with up to two
  more discs peeking behind it, offset 5 dp toward the screen center and up.
- Default spot: right side, 8 dp inside the work-area edge, top at 30% of the work-area height.
- Hidden while there are no bubbles, while a bubble is shown, in the overview, on a fullscreen monitor (top chrome
  `trackFullscreen: true`), and while locked.
- Accessible name "Bubbles (N)".

### The row (expanded)
- Clicking the stack (press and release without passing the drag threshold) fans it out into a row: a pill (panel color,
  radius 28, padding 4, gap 4) of 48 dp buttons, one per bubble, newest at the stack's side, selected button highlighted
  (primaryContainer circle). Row top 16 dp below the work-area top; on the stack's side, 8 dp inside the work-area edge.
- The shown window's top is 10 dp below the row; its edge on the stack's side aligns with the row's. Clamped to the work
  area. The size is requested once with `move_resize_frame` (default 420×640 dp, or the remembered size for the app);
  afterwards the window is only re-positioned from the frame the client actually took (never resized from `size-changed`).
- Clicking another row button switches: the shown window collapses and the other one shows at the same anchor. Clicking
  the selected button collapses everything.
- Hovering a row button shows a small × that **unbubbles** that window (see "Unbubble"); it never closes the app.
- Keyboard: `Main.ctrlAltTabManager.addGroup` registers the row (name "Bubbles"); arrow keys move between buttons as in
  any St box. Row button accessible names are the app names.

### Collapse rules
The shown bubble collapses (and the stack comes back) when:
- focus moves (`global.display` `notify::focus-window`) to a window that is neither the shown bubble, nor in its
  `get_transient_for()` chain, nor accepted by the bubble's **companion** predicate (Glint, below). A null focus (shell
  menus) is ignored. A focus change during a grab op is not ignored forever: re-run the check on `grab-op-end`.
  Under sloppy or mouse focus mode the focus rule is off (only explicit collapses apply);
- the overview starts showing;
- its monitor goes fullscreen with **another** window. If the fullscreen window is the shown bubble itself (a video in a
  bubble), only the chrome hides; when it leaves fullscreen it is placed under the row again;
- the user clicks the selected row button, uses the window's own minimize (`Minimize` in the window menu also collapses),
  or presses the toggle shortcut.
Locking the screen does **not** collapse: the row and stack hide behind the shield and the shown window stays as it is;
the chrome comes back on unlock.

### Moving the stack
- Press on the stack and move past the drag threshold → drag, with a stage grab (`global.stage.grab`, cancelled on
  `notify::revoked`, released on every end path: release, Escape, disable(), lock, overview).
- The front disc follows the pointer 1:1 from the press offset, clamped to the work area. On release it eases (250 ms,
  decelerate) to the nearer side (8 dp inset) at the drop height, clamped. With the stack on the left the row is
  left-aligned and the window's left edge aligns with the row's; the pile peeks toward the screen center (mirrored).
- **Trail:** while dragging and snapping, each peeking disc eases toward the disc in front of it (a chain):
  `pos += (target − pos) × (1 − e^(−dt/τ))`, τ = 60 ms, dt clamped to 32 ms, driven by one `Clutter.Timeline` on the
  stage's frame clock (no GLib timer, no polling). Discs move by `translation_x/y` only during drag and snap; the stack's
  position and size are committed once, at settle. The timeline stops when every follower is within 0.5 px of its
  target, including while the pointer is held still mid-drag, and restarts on the next motion. With animations off
  (`St.Settings.get().enable_animations` false) followers jump to their targets.
- Not draggable while a bubble is shown (the stack is hidden then).

### Unbubble, eviction, close
- **Unbubble** (row ×, window menu "Unbubble", the app menu while that app is bubbled): `show_in_window_list()`, restore the
  saved above and sticky values, restore the saved pre-bubble frame (clamped to the current work area), unminimize and
  activate.
- **Eviction:** a sixth bubble unbubbles the oldest, but leaves it minimized where it is (no window pops up); it is back in
  the taskbar and Alt+Tab.
- **Close:** a bubbled window that unmanages is dropped at once with every reference.

### Entry points
- **Window menu** (`features/windowMenu.js`): "Bubble" / "Unbubble" row next to "Show on all desks", icon `chat-bubble`,
  shown for eligible windows while the feature is enabled.
- **App icon menu** (taskbar and app drawer, `TaskbarAppMenu`): "Open as bubble" under "New Window". If the app has an
  eligible window on the current desk, bubble its most recently used one. Otherwise register a one-shot pending bubble for
  the app id (10 s timeout, removed on success, timeout and disable), launch the app (`activate()` when not running,
  `newAppWindow()` when running), and bubble its first new eligible window. Apply the bubble frame **before** the window
  maps (as `WebWindowPlacement` does for Glint) and the flags after its map effect finishes, so the window doesn't jump.
  A splash or start window that unmanages within 2 s re-arms the watch for the rest of the 10 s.
- **Shortcut:** `bubbles-toggle-shortcut` (as, default `['<Super>b']`, no preferences row), `Shell.ActionMode.NORMAL` only:
  expands the newest bubble when collapsed, collapses when one is shown.

### Glint (Magic Pointer) answers open as a bubble
Builds on spec 13 Rev AF (`_watchWebWindow`, `features/magicPointerOverlay.js`). Applies when `bubbles-enabled` and
`magic-pointer-bubble` are both true and Glint's monitor is the bubbles monitor; otherwise Rev AF is unchanged.
- **Adopt:** where `_watchWebWindow` now activates the provider window, call
  `bubbles.adopt(window, {gicon, name, sizeKey, size, restoreFrame, companion})`. `adopt` goes through the same "mapped and
  map effect finished" gate as the launch watcher. Pass `bubbles.frameFor(size)` as the `WebWindowPlacement` rect so the
  window maps where it will live. If `adopt` returns false, fall back to Rev AF.
  - `gicon`: `magic-pointer-symbolic` on a disc tinted with the provider's `palette[0]` (`lib/assistants.js`); `name`:
    "Gemini — Glint" etc. No third-party logos are shipped.
  - `size`: the Rev AF size from `_webWindowRect` (about 593×783 on 2560×1600 at 1.667), capped to the space under the
    row; `sizeKey`: `glint:<provider>`.
  - `restoreFrame`: the Rev AF rect, used by Unbubble.
  - `companion(window)`: true for other top-level windows of the provider's browser process (sign-in popups). Never used
    for ordinary apps: Firefox, Files and Terminal windows share a pid and must still collapse.
- **Later hand-offs** to a provider that has a bubble: `bubbles.expand(window)` before sending, then
  `bubbles.hold(window)` until the helper reports `sent` or `failed` (at most 20 s), so clicking back into the document
  while the answer is being prepared doesn't minimize (and, after 3 s, suspend: Mutter's `SUSPEND_HIDDEN_TIMEOUT_S`) the
  page. If `expand` is refused (fullscreen, overview), `release()` the bubble and use Rev AF.
- While a companion window has focus it is `make_above()` so it isn't opened behind the bubble; undone when it loses focus
  or the bubble collapses.
- `signIn: true` requests (Glint setup) never adopt; they use the Rev AF window.
- A provider window the user unbubbles stays a normal window for its lifetime; later hand-offs activate it as in Rev AF.

## Settings
- `bubbles-enabled` (b, default **true**): row "App bubbles" in Preferences > Appearance > Desktop layout, subtitle "Keep
  apps in a stack on the edge of the screen". Off releases every bubble (as disable() below) and hides the menu items.
  Add it to `lib/settingsIndex.js`.
- `magic-pointer-bubble` (b, default true): switch "Open answers in a bubble" in the Glint expander, sensitive only while
  `bubbles-enabled` is on. Add it to `lib/settingsIndex.js`.
- Hidden keys (no row): `bubbles-toggle-shortcut` (as), `bubbles-stack-position` ((sd): side `'left'|'right'` and top as a
  fraction of the work-area height; written on drag end only), `bubbles-sizes` (a{s(ii)}: logical px ÷ `scale_factor` per app
  id or `glint:<provider>`; written on collapse only when changed; at most 32 entries, oldest dropped; clamped to the work
  area on use).
- Bubbles themselves don't persist across logout or a disable/enable cycle.

## Invariants (each one has crashed or lost data in the prototype or its review)
1. **Minimize workaround.** Mutter refuses `minimize()` on skip-taskbar windows (`has_minimize_func`, window.c
   `recalc_features`), so collapsing calls `show_in_window_list()`, `minimize()`, `hide_from_window_list()` in one pass.
   Never wrap it in `freeze_notify()`/`thaw_notify()` and never let the two skip-taskbar changes coalesce: ShellApp
   counts each notify, and a coalesced pair segfaulted the Shell in `shell_app_compare` (from
   `shell_app_system_get_running`) once the windows were gone. Every window operation (minimize, unminimize, move/resize,
   flags) runs from the one BEFORE_REDRAW later, never synchronously inside a window signal handler.
2. **Sign-out.** `lib/sessionExit.js` treats a skip-taskbar NORMAL window as a background helper that can't hold up the
   exit. Add `lib/bubbleWindows.js` (same pattern as `lib/hiddenWindows.js`: `trackBubbleWindows(owner)`,
   `isBubbleWindow(window)`) and check it there before the skip-taskbar rule, so a bubbled editor with unsaved work blocks
   sign-out like any window.
3. **Session restore.** `recordWindowAllowed` (`lib/deskLauncher.js`) drops skip-taskbar and sticky windows; record a
   bubbled window as an ordinary window with its saved pre-bubble frame and desk.
4. **Taskbar.** The taskbar's minimize ease targets the stack for bubbled windows (`bubbles.has(window)`, not
   `skip_taskbar`), and its icon-geometry sync never nulls a bubble's geometry.
5. `Main.wm._mapping` is a private stock field: access it with `?.`.
6. **disable()**: release every bubble with `show_in_window_list()` and the saved above/sticky values, but leave collapsed
   windows minimized (no windows pop up on an extension reload or at logout); disconnect everything, remove the later, the
   timeline, the launch timeout and the grab; destroy the actors.
7. Session modes `['user', 'unlock-dialog']`: with `user` only, every lock would release every bubble. `toggle`, `adopt`
   and the shortcut are refused outside `user` mode.

## Known side effects
- While an app's only window is bubbled, ShellApp reports it as not running: `focus-app` is null while the bubble has
  focus, and an unpinned app has no taskbar button. Intended.
- Activating a single-instance app from the taskbar or the drawer expands its bubble (the unminimize rule).

## Probe (`bubbles` step; run at `PROBE_SCALE=1|1.6666667|2`, `MONITOR=2560x1600`)
Keep the prototype's checks (41) and add:
- exactly two `skip-taskbar` notifies per collapse; closing the last bubbled window then calling
  `Shell.AppSystem.get_default().get_running()` doesn't crash;
- an outside `unminimize()`/`activate()` of a collapsed bubble expands it;
- the shown bubble going fullscreen hides the chrome without minimizing it; leaving fullscreen re-places it;
- lock (`Main.screenShield.lock(false)` or the probe's lock helper) with a bubble shown: chrome hidden, window unchanged;
  unlock: chrome back;
- Unbubble restores the pre-bubble frame; eviction leaves the oldest minimized and back in `appWindows()`;
- the toggle shortcut's handler expands and collapses;
- `isBubbleWindow()` true while bubbled; sessionExit's closable/non-blocking split puts a bubbled window in the blocking set;
- `bubbles-stack-position` written on drag end and applied on enable; `bubbles-sizes` written on collapse;
- the trail timeline stops when followers settle with the pointer held still;
- Glint: with a fixture provider window (the existing Magic Pointer web probe fixtures), adopt bubbles it at the Rev AF
  size; a second hand-off expands and holds it while a focus change to another window happens; a same-pid companion
  window doesn't collapse it; `magic-pointer-bubble` false restores Rev AF.

## Rev 2 (2026-11-27, user: "Do both rev 1 and rev 2")

Ships on the same branch after part 2 (Glint), merged together with parts 1 and 2. Everything above still holds; the earlier "Deferred" list and ship order are replaced by this section.

### Unread badges
- Move spec 85's notification counting out of `features/taskbar.js` into `lib/appNotificationCounts.js`: one shared watcher
  (message tray sources → app id → counted notifications, spec 85's counting rules, its Do Not Disturb / Focus
  suppression and its `taskbar-notification-dots` switch), reference-counted by its users (taskbar, bubbles), with a
  `changed` signal coalesced to one idle per burst. The taskbar keeps its exact spec 85 behavior on top of it.
- Each row button shows spec 85's dot for its app: same color roles, outline, show/hide scale animation (300 ms,
  ease-in-out-sine) and accessible name ("{app} has N notifications"). Dot diameter round(0.30 × 36) = 11 dp (spec 85 Rev 1; was 0.228, 8 dp), offset
  +0.325/−0.325 × 36 from the icon center, clamped inside the button. No negative CSS margins; place it in a
  `Clutter.BinLayout` overlay or with translation × `scale_factor`.
- The collapsed stack's front disc shows the dot when **any** bubbled app has counted notifications; its accessible name
  becomes "Bubbles (N), M with notifications".
- Clicking a bubbled app's notification expands its bubble through the existing "outside unminimize expands" rule; no
  notification code beyond a probe check.
- A bubbled unpinned app has no taskbar button, so its dot shows only on the stack/row.

### Drag an app icon onto the stack
- While an app icon is dragged (taskbar, app drawer, desktop shortcut: Shell DND with a `Shell.App` source), a 48 dp
  target disc appears at the stack's resting spot (the default spot when there are no bubbles), above windows, with a
  `chat-bubble` glyph; it grows to 56 dp while the drag is over it. It's a DND delegate on top chrome
  (`_delegate.handleDragOver` returns `DND.DragMotionResult.COPY_DROP`, `acceptDrop` calls `openAppAsBubble(app)`), so it
  wins over the desktop shortcut drop by pick order only where it is; `features/desktop.js` `_appDragOver` and the outer
  desktop column are not changed.
- Shown only in `user` mode, not on a fullscreen monitor, not in the overview. Hidden again on drag end or cancel.
- Find the drag begin/end notifications the existing app drags already emit (`Main.overview` `item-drag-begin` /
  `item-drag-end`, or Andromeda's own); don't add a stage event filter.

### Drag the stack to another monitor
- The drag already follows the pointer; it may now cross monitors. On release, the stack snaps to the nearer side of
  the **monitor under the pointer** (its work area). The row and windows expand on that monitor.
- Hidden key `bubbles-stack-monitor` (s): the monitor's connector (`Meta.MonitorManager` / `global.backend
  .get_monitor_manager()` logical monitor → connector), written on drag end. On enable and on `monitors-changed`, use that
  monitor if it's connected, else the primary. A monitor that goes away moves the stack (and a shown bubble) to the
  primary.
- The fullscreen and overview rules apply to the stack's monitor.

### Drag to dismiss
- While the stack is dragged (or a row button is dragged out of the row past the drag threshold), a 64 dp dismiss
  target (× on a dark circle, `andromeda` panel ink) eases in at the bottom center of the stack's monitor, 24 dp above
  the work area's bottom (so above a bottom taskbar, never on it). It grows to 72 dp while the dragged disc is over it.
- Dropping the **stack** on it unbubbles every bubble and leaves them minimized (back in the taskbar and Alt+Tab, same as
  eviction). Dropping a **row button** unbubbles that one bubble, also left minimized. Nothing is closed.
- Dragging a row button anywhere else and releasing puts it back (no reordering in this rev).

### Touch
- The stack and row buttons accept touch: a touch press + move past the drag threshold drags the stack (or a row button
  for dismiss) exactly like the pointer path, through the same grab (`TOUCH_BEGIN/UPDATE/END/CANCEL` of the grabbed
  sequence); a tap expands/selects (St.Button already handles taps).

### Probe additions
- Badges: a fake notification source for a bubbled fixture app → row button dot shown, stack dot shown; removing it hides
  both; Do Not Disturb hides them; the taskbar's spec 85 checks still pass (run the `taskbarDots` step too).
- App icon drag: start a DND drag of a taskbar app icon with the virtual pointer, check the target disc appears, drop on
  it → that app's window becomes the shown bubble (or the launch path, skipping like the pin when the app system hasn't
  loaded the fixture's desktop file).
- Multi-monitor (`MONITOR=2560x1600 MONITOR2=1920x1080`, a separate run): drag the stack to the second monitor →
  snaps to its edge, `bubbles-stack-monitor` written, expanding places the window on that monitor; unplugging the
  second monitor (if the probe can) moves it to the primary.
- Dismiss: drag the stack onto the target → all unbubbled and minimized; drag one row button onto it → that one only.
- Touch: a virtual touchscreen drag moves the stack.

### Fixes from the part 1 review
- **Window menu:** while a window is bubbled, hide its "Show on all desks" and "Always on top" rows (the bubble owns
  both; unticking "Show on all desks" tied a shown bubble to one desk).
- **Pre-bubble state, not just the rect:** save whether the window was maximized (and how) or tiled (side/quarter, from
  `WindowTilingFeature`) before untiling/unmaximizing, plus its floating frame. Unbubble restores that state (re-maximize
  or re-tile; otherwise the floating frame). Session restore records the same state (`maximized` / tiled / `normal` with
  the floating frame), never the full-area rect as a normal window.

## Rev 2b (2026-11-27, branch review): bubbles stay in the window list
Supersedes the skip-taskbar mechanics above (spec-checker + Codex review; decision by Fable).

**Why:** Mutter always advertises the minimize capability to Wayland clients but refuses `minimize()` for skip-taskbar
windows, so a bubble's own minimize button, Super+H and the titlebar minimize action silently failed (with a g_warning per
click). The skip-taskbar toggles were also the source of the ShellApp crash class (invariant 1).

**Now:**
- Bubbling never calls `hide_from_window_list()`. Collapse is a plain `minimize()` (from the BEFORE_REDRAW later); a native
  minimize (client button, Super+H, titlebar action) collapses through the existing `notify::minimized` handler and eases
  to the stack.
- Andromeda filters bubbled windows itself with `lib/bubbleWindows.js` `isBubbleWindow()`: `appWindows()`
  (`lib/appMenuActions.js`), quickSwitch (Alt+Tab), the window menu's app windows, taskbar overlap and running state
  (`hasOnlyBubbleWindows(app)` next to `hasOnlyHiddenPlayerWindows`), the status bar touch test, the desks overview
  window patches and snap-assist candidates. `lib/bubbleWindows.js` emits a change notification (bubble, unbubble,
  untrack) that the taskbar, its previews and session restore subscribe to, since no Mutter signal fires.
- Taskbar click on a pinned app whose only windows are bubbles: prefer a non-bubble window; else open a new window if the
  app can; else `activate()` (expands the bubble).
- Invariant 1 becomes: never toggle skip-taskbar on a bubbled window; window operations still only from the single
  BEFORE_REDRAW later. Invariant 2's `lib/sessionExit.js` special case is removed (a bubble is an ordinary listed window).
  Invariant 3 (session restore of the pre-bubble frame; bubbles are sticky) stays.
- **Known side effects (replace the earlier list):** a bubbled app counts as running (Quit in its menu, `focus-app` set,
  the drawer's running dot); activating it from the drawer or search expands its bubble, including multi-instance apps
  ("New Window" still opens a new one). Stock surfaces Andromeda doesn't replace (Alt+Esc, Alt+`, stock Alt+Tab when
  quick-switch is off, the stock overview when the desks overview is off) list bubbles; activating one expands it.

**Review fixes in the same pass:** Glint's monitor gate uses the bubbles feature's current monitor for eligibility and the
placement descriptor; a Glint bubble shows no badge from the browser's own app id; `_sync` shows chrome before positioning
it; the Ctrl+Alt+Tab group gets a `focusCallback` that refuses when disabled/unmapped; a launch or untile cancelled before
claim restores the window's saved frame and maximize/tile state; the saved sticky state uses
`on_all_workspaces_requested` (secondary monitors are implicitly sticky when workspaces are primary-only) and release
undoes only the `stick()` bubbles added; re-tiling on Unbubble uses the saved tile monitor when connected; the launch path
records the monitor of its initial configure so a client's larger minimum size isn't treated as a monitor move.
