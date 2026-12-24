# 75. Live Lock Screen compatibility

**2026-12-24.** At the user's request, Andromeda dropped support for Live Lock Screen.
The extension is blocked under [spec 77](77-extension-guard.md). The hidden player tracking
and live background handling were removed. WallShader uses the desktop and overview backgrounds
and leaves the unlock dialog alone. `isHelperWindow` stays because Andromeda still needs to
recognize its own Stash and desktop drag surfaces. The original spec follows for history.

User request 2026-11-20: Andromeda should work with the third-party Live Lock Screen extension
(`live-lockscreen@nick-redwill`, v17 / 5.1.1, EGO), which plays an mpv video behind the lock
screen. Andromeda must not import, call or patch that extension. It detects the situation
from what the Shell scene shows, so any extension that does the same thing also works.

## How Live Lock Screen works (read from its source)

- Session modes `["unlock-dialog"]`: it is enabled when the screen locks and disabled when the
  Shell pops `unlock-dialog`. That happens inside stock `ScreenShield._continueDeactivate`, which
  Andromeda's unlock animation (`lib/unlockAnimation.js`) runs **after** `_start()`. So the
  player is still alive during the whole unlock animation.
- It launches `mpv --geometry=50%` (app id `mpv`, a NORMAL Wayland window on the active
  workspace), waits for its window, then **moves the window actor out of `global.window_group`
  to `global.stage` itself**, below every sibling, with `opacity = 0`
  (`core/video_renderer.js` `_attachWindow`). On disable it hides the actor, puts it back into
  `global.window_group` and kills mpv; the window unmanages a moment later, after unlock.
- It instance-patches `dialog._createBackground` and, per monitor, adds a plain
  `Clutter.Actor` wrapper holding a `Clutter.Clone` of the mpv actor to the **top** of
  `dialog._backgroundGroup`, with its own effects named `lockscreen-extension-blur` and
  `lockscreen-extension-desaturate`. It fades the wrapper in from opacity 0. It can arrive
  seconds after the lock, and `_updateBackgrounds()` destroys and recreates the wrappers.
- It instance-patches `_showPrompt` / `_showClock` / `_ensureAuthPrompt` (calling the original,
  which is Andromeda's prototype override) and listens to `_swipeTracker` `end`. These chain
  correctly with Andromeda today. Leave them alone.

## Problems today

1. **Password page hides the video.** `syncCurtainBackdrop` (`lib/lockCurtain.js`) adds the
   `chromeos-blur` `WallpaperBlurEffect` to the scrim, and the bouncer card uses one too
   (`lib/bouncer.js`, `syncBouncerCard`). Both paint a pre-blurred copy of the **still wallpaper
   image** over the scene. On the password page the video disappears behind a blurred photo.
2. **Clock color comes from the still wallpaper.** `queueSample()` picks dark or light clock
   text from the wallpaper pixbuf, not from what is on screen.
3. **Wrong unlock animation.** `UnlockAnimation._hasWindows()` counts the hidden mpv window,
   so an empty desk gets the windows animation instead of the home-screen rings.
4. **The player window leaks into Andromeda's window lists** while it exists: taskbar items
   (including `unlockItems()` during the unlock animation), session restore snapshots
   (`features/sessionRestore.js`; a snapshot taken while locked would offer to restore mpv at
   the next sign-in), sign-out window closing and the blocked list (`lib/sessionExit.js`,
   `features/endSessionDialog.js`), window tiling, desks and desk overview, Magic Pointer
   overlay, Tote, Quick Share, status bar, screen capture, media, widgets that react to windows.

## Behavior

### A. Hidden player windows (`lib/hiddenWindows.js`, new)

- `isHiddenPlayerWindow(window)`: true when `window.get_compositor_private()` exists and its
  parent is `global.stage` itself. Stock Shell never parents a window actor directly to the
  stage; Andromeda's own lifted drag helpers go into a lift group inside `Main.uiGroup`
  (`lib/toteDragSurface.js`), so they are not matched. Never cache the answer: the actor is
  reparented after `window-created` and moved back before it unmanages.
- Every Andromeda path that lists, counts, tracks, saves, closes, tiles or animates user
  windows skips these windows. Audit every `get_window_actors(`, `list_all_windows(`,
  `get_windows(` (workspace and app), `window-created` / `window-added` handler and app
  `get_windows()` / running-app count in `features/` and `lib/`, and filter where the window is
  a user window. Paths that already exclude non-NORMAL windows still need the check, because the
  player window is NORMAL.
- Where a window was accepted on `window-created` and later becomes hidden (reparented), the
  consumer must drop it. Watch the actor's `parent-set` signal (Clutter actors have no `parent` property) with `connectObject(..., this)` only
  where a consumer keeps per-window state (taskbar, desks, tiling, session restore); others
  re-check at use time. Disconnect it in that consumer's existing per-window cleanup.
- Taskbar: an app whose only windows are hidden player windows is not running (no dot, not in
  `unlockItems()`, not in Manage Windows). Pinned `mpv` still shows as pinned.
- Session restore never writes a hidden player window into a snapshot.
- Sign-out never waits on, closes or lists a hidden player window; it is killed with its
  extension.

### B. Live background on the lock screen (`features/lockScreen.js`)

- `liveBackground`: true while `dialog._backgroundGroup` has a visible child that is not a
  stock background. Stock Shell 51 `_createBackground(monitorIndex)` adds one
  `St.Widget({style_class: 'screen-shield-background', effect: Shell.BlurEffect({name: 'blur'})})`
  per monitor (its `BackgroundManager` puts the `Meta.BackgroundActor` inside that widget), and
  `_updateBackgrounds()` calls `destroy_all_children()` then recreates them. So a child without
  the `screen-shield-background` style class (any non-`St.Widget` counts as foreign) is a
  live background. Recompute on the group's `child-added` /
  `child-removed` (`connectObject`, disconnected in the lock's `destroy`). Defer the restyle
  that follows to an idle or Meta later (never restyle inside the signal; AGENTS.md).
- While `liveBackground`:
  - `_noBlur` is true, so the scrim and card use their existing no-blur paths (the same ones
    Power Saver and `popup-blur-enabled = false` use today). The bouncer card uses its no-blur
    style (`bouncerCardStyle(palette, false)`). The video stays visible under the 32% scrim on
    the password page. If the user turned on Live Lock Screen's own prompt blur, its effect
    blurs the video; Andromeda never adds, removes or changes effects on actors it didn't
    create.
  - The clock skips wallpaper sampling and uses the "no picture to sample" colors (light text,
    `chromeos-lock-light` removed).
- When it turns false again (the extension's wrapper destroyed, e.g. after `_updateBackgrounds`
  before the new wrapper arrives), wallpaper blur and sampling come back. A recreate that
  removes and re-adds within one idle must not flicker: compute once in the deferred handler.
- `syncBlur()` keeps disabling only stock's effect named `blur`. Don't touch other effects.

### C. Unlock animation (`lib/unlockAnimation.js`)

- `_hasWindows()` and every window the animation clones, hides, reveals or animates skip
  hidden player windows (via A), so an empty desk plays the home rings.
- `showSurfaces()` reveals `global.window_group` only; the player actor is on the stage and is
  hidden by its owner. Don't touch it.

### Not in scope

- The login screen (GDM greeter, `features/loginScreen.js`, `SESSION_MODE=gdm`): user decision
  2026-11-20, lock screen only. Live Lock Screen runs in `unlock-dialog` only anyway. Don't
  change login-screen code or behavior.
- No setting, key or prefs row: this is compatibility, always on.
- No change to Andromeda's 15 s lock blank (`lib/lockBlank.js`). Live Lock Screen pauses or
  stops mpv on blank through its own watcher.
- No sampling of video frames for the clock color.

## Checks

- Unit/node tests for `isHiddenPlayerWindow` and the taskbar running-state rule, matching the
  existing `tools/*-test.js` style.
- Targeted probe step (`tools/probe/`), Claude runs it: lock the probe shell, then
  1. add a plain `Clutter.Actor` (monitor-sized, colored) to the top of
     `Main.screenShield._dialog._backgroundGroup`; show the prompt; assert the scrim and card have
     no active `chromeos-blur` paint (effect opacity 0 or absent), the clock lacks
     `chromeos-lock-light`; remove the actor, assert blur and sampling come back;
  2. open a test client window, move its actor to `global.stage` (as Live Lock Screen does),
     unlock with an empty desk otherwise, and assert the unlock animation took the home path and
     the taskbar shows no running item for that app; no new CRITICAL or JS error in the journal.
  Run at scale 1 and 2.
- User check on the real session after logout: enable Live Lock Screen, lock, wait for the video,
  open the password page (video visible, dimmed), unlock on an empty desk (home rings), check
  the taskbar has no mpv item and Settings > restore doesn't offer mpv at next sign-in.

### Known limits

- Right after unlock with Live Lock Screen, the hidden mpv window can hold keyboard focus until it
  unmanages (a moment), and the first shortcut press (seen with Super+V) can do nothing for about a
  second after that; no binding fires. Pressing again works. Andromeda runs no player of its own.
  Found 2026-12-20 with the `liveLockscreen` probe fixture before `clipboardSuperV`; the probe now
  waits for the fixture to exit, and `clipboardSuperV` presses up to three times.
