# 132 — Launch feedback on the taskbar

User (2026-12-13): "there needs to be some feedback when launching apps through a keyboard shortcut (super + 1/2/3/etc)",
then "clicking on the apps on the shelf normally should also follow this behavior", a mix of mockups A and C, "keep in
mind of uncombined taskbar items", and "All at once, and would like tail". Always on: no key, no settings row.

Mockup: https://claude.ai/artifact/BtpXsSYuUoDVGbkNardMTJ ("A + C", ring Tail).

Today a closed pinned app shows nothing until its window maps: `TaskbarAppButton.sync()` skips the bounce for pins.

## What counts
| Action | Feedback |
|---|---|
| Super+N, click: app has no window on any desk | **Launch:** hop, then ring and card after 350 ms |
| Middle click, New Window in the app menu, Super+Ctrl+N | **Launch** for that app, even if it has windows |
| Super+N, click: app has a window that isn't focused | Hop only. The switch itself stays stock |
| Super+N: the app is already focused | Dip only (scale 0.88 and back, 260 ms) |
| Click: the app is already focused | Unchanged: minimizes, or opens the previews with several windows |

- "Has a window" uses `appWindows(app)` (all desks, hidden player windows left out).
- **Not brought back:** the restore effect and raise fade scrapped on 2026-12-09. Unminimize stays stock, a raise stays a cut.

## Part A — Shared launch matching (`lib/pendingLaunches.js`)
Move the record/forget/pid/timeout/match logic out of `features/desktop.js` (`_recordLaunch` … `_mapLaunch`) into a class
used by the desktop and the taskbar, each with its own instance. The desktop's behavior, its 8 s timeout, the Files
properties key and the About this computer exception don't change; its tests keep passing.
- A taskbar launch is keyed by app id and matched in this order: WindowTracker app id, then the launch context's pid.
- The taskbar registers its own client with `acquireWindowEffects()`.
- When a window matches both clients, both records end. The first client to claim the map owns the animation.
- One launch per app. A second request for the same app while one is pending hops again and keeps the first record's clock.

## Part B — Hop and ring
**Hop** (icon, plate, shadow, dot, glow and number badge together, the same actors as `_startBounce`; never the running line):
scale 1 → 0.86 (77 ms) → 1.05 and up by `(thickness − iconPlate) / 2` (8 dp, compact 4 dp) at 211 ms → down 1.5 dp past
rest at 346 ms → rest at 480 ms. A click has already dipped (`addPressSquish`), so it starts from the current press scale
and skips the dip. Side bars move toward the work area, along x. One timeline owns the actors: a hop replaces a running bounce, and
`sync()` starts no bounce of its own while a hop runs.

**Ring** "Tail", shown 350 ms after the launch if no window has mapped, and never before the icon has landed from its hop (346 ms into it;
a new slot and a restored app hop later than they launch):
- Outer diameter plate + 10 dp, stroke 2.5 dp; compact: plate + 4 dp, stroke 1.75 dp. A round head, and a tail that fades from
  100% to 0 over the full turn.
- Draw it once per size, color and resource scale into an `St.DrawingArea`, then turn the actor with `rotation_angle_z`:
  1100 ms a turn, linear, clockwise. No repaint and no restyle per frame. Release it when hidden.
- In a `Clutter.FixedLayout` layer like the number badge's, **below** the plate layer, hidden from picking.
- Color, from CSS (`.andromeda-taskbar-launch-ring`, light and dark, and the dynamic color rule): the running line's. With
  window titles on it is the focused window's line color for the whole launch; it never changes while the ring shows.
- In: opacity 0 → 1 and scale 0.8 → 1 over 220 ms. Out when a window mapped
  (user, 2026-12-13: "make it a full fill and then shrink behind the icon and fade"): the ring keeps turning while the line fills
  from the head back along the tail to a full circle, 260 ms, `cubic-bezier(.4,0,.2,1)`; then it shrinks to 0.76, behind the
  plate, over 260 ms, `EMPHASIZED_ACCELERATE`, and fades only in the last 30%. It never restarts or changes center. The running
  line grows from its center, scale-x 0 → 1, over 260 ms, starting 300 ms after the fill starts. Out for any other reason: a
  150 ms fade.
- While it shows, the icon is at 0.9 in compact mode, for every shape but `circle`, and with icon backgrounds off; their
  corners would cross the ring.
- One timeline per ring. It stops when the button is unmapped and restarts if the launch is still pending.

**Which button:** on every bar, `windowIconTarget()` for a window, else the app's button. With window titles on:
- A closed app is an icon-only button; hop and ring go there, and the titled button takes over when the window maps. The ring
  finishes its exit on the titled button's icon.
- A switch hops only the button of the window that comes forward: `app.get_windows()[0]`, as `Shell.App.activate()` picks.
- A new window from a window button puts the ring on that button, where it also finishes; the new button only grows its line; from the menu or keyboard, on the app's most recent window.
- A labeled ↔ combined change, a rebuild or a reorder while a launch is pending moves the ring to the new target, without
  replaying its entrance.
- In the overflow, the overflow button hops and carries the ring.

**Hidden bar:** a pending launch from this bar or the keyboard counts as `forced` in `syncVisibility()` until it ends.
On a monitor in fullscreen nothing shows, and the bar is not revealed.

**Reduced motion or animations off:** no hop, no growth, no card. The ring shows as a still 270° arc and goes at once.

## Part C — The window grows out of the icon
When a launch's window maps and no card is up, run `WindowIconMotion.start(..., 'map', plateRect, stock)` from the button's
plate rect (`iconGeometry(button, true)`), as the desktop does. It falls back to stock where `start()` returns false.

## Part D — The card
New `lib/launchCard.js`; placement math in a pure `lib/launchPlacement.js`. Design: fable-solver, 2026-12-13.

**Shown** 350 ms after the launch with the ring, at most one at a time: a newer launch fades an older waiting card in 150 ms,
and that app keeps its ring. A card already gliding into a window continues until its glide ends or the new card appears.
Never a second card for the same launch. It is hidden from picking and takes no focus or input.

**Look:** the window background Andromeda gives apps, light or dark (an app that ignores the desktop's scheme isn't detected),
the app's icon at 104 dp centered, radius 16, `WINDOW`-like soft shadow. Three siblings in one container:
the shadow (`lib/softShadow.js`, atlas prepared before the first frame), the face (CSS background and radius, no
box-shadow) and the icon. The shadow fades in over 50 ms once both dimensions reach twice the radius.
No `offscreen_redirect` on the card. CSS classes for light and dark, plus the dynamic color rule.

**Known limit:** the card doesn't know an app's own color scheme. A dark-only app (a terminal, VS Code) on a light desktop starts
from a light card and fades to dark, and the other way around. Reading the app's real color means reading its pixels back from the
GPU, which can stutter. The user can decide later whether it matters.

**Growth:** 420 ms, `EMPHASIZED_DECELERATE`, from the icon plate's rect to the card's rect. The container is really resized
each frame (rounded `set_position` / `set_size`), never scaled, so corners stay true; nothing is restyled. The icon scales
uniformly from the taskbar icon's size to 1, then breathes 1 ↔ 1.07 every 1.8 s from 2 s on. One transition, one `new-frame` handler.

**Size and place:**
- Size: the app's last one, else 760 × 520, clamped to the work area. Remembered when a NORMAL window is unmanaged: frame size
  and a maximized flag per app id, in `~/.local/state/andromeda/window-sizes.json`, at most 200 apps, written
  asynchronously and debounced. Disabling the taskbar starts any pending save, and the next enable reads after it finishes.
- Monitor: `global.display.get_current_monitor()` when the card shows (Mutter puts a first-time window on the pointer's).
- Place: centered in the work area, with the centered branch of Mutter 51's `find_next_cascade` (`place.c`) fed with
  the showing windows of the active desk. If `center-new-windows` is off, plain center. The card is the work area for an app
  remembered as maximized, and when `auto-maximize` would maximize it (over 80% of the work area).
- The real window is never moved to the card.

**Stacking:** a child of `global.window_group`, put there by one `restack()` on creation, on the match and on `global.display`
`restacked`. Before the match it sits above the topmost NORMAL-layer window actor (NORMAL, DIALOG or MODAL_DIALOG) that
is still a child of `window_group`; after it, above the matched actor, so the window's dialogs stay on top. With none, above
the background group. Check the anchor's parent first, and do nothing when the nearest window actor below the card is
already the anchor, or the card and `windowTiling`'s fillets would keep swapping.

**Reveal when the window maps:** `WindowIconMotion.start()` also takes the card, with its own x and y scale. One 400 ms
`EMPHASIZED_DECELERATE` transition drives both, so the window's frame equals the card's rect on every frame. It starts from the
card's current rect, also while the card still grows.
- The window's opacity goes 0 → 255 in 100 ms, and the card's shadow 1 → 0 in the same 100 ms.
- The face and icon fade from 60 ms to 380 ms. The squeeze is over before the window shows through.
- Use `dx · sx` and `dy · sy` for the buffer margin; today one scale serves both.
- Read the target frame when the transition is installed, and again on the window's `size-changed` / `position-changed`,
  without restarting. `kill-window-effects` finishes the window at once and fades the card where it is in 120 ms.
- `disable_unredirect()` and `begin_work()` are held for the glide only, never for a waiting card.

| Case | Card |
|---|---|
| The launch ends without a window | Shrinks back into the icon, 250 ms, `EMPHASIZED_ACCELERATE` |
| X11 splash screen; an existing window takes focus | Fades in place, 150 ms; stock map |
| The window opens on another desk | Fades in place, 150 ms, as soon as the window is ready. The ring closes as for a map, and Shell handles showing the window later |
| The window opens maximized, tiled or on another monitor | Glides to its frame, no special case |
| The window opens in fullscreen, or the card's monitor goes fullscreen | Destroyed at once |
| Another app's window takes focus, including a utility window | A waiting card fades, 150 ms. The ring stays, and the window later grows from the icon. A card already gliding continues |
| The overview opens or the desk changes | The card fades, 150 ms, and any glide ends at once. The ring stays for a waiting launch |
| `monitors-changed`, lock, leaving the user session, `disable()` | Destroyed at once |
| Menus (Shell or app) | Nothing; they stack above |

Every path out (done, killed, destroyed, fullscreen, an exception) goes through one `finish()`, and the client only returns true
from `map` once its setup has succeeded.

## Part E — Apps that aren't pinned (user, 2026-12-13: yes, as in the mockup)
- **Launches from the app drawer and its search** use the same feedback as the taskbar, for pinned and unpinned apps alike: hop,
  ring, card. An app that is already running gets what a taskbar click gives it.
- An app with no icon in the taskbar takes its place at the end of the app row at once, the way a started app does today; its
  neighbors slide 250 ms. Then it hops. With window titles on it takes its icon slot, and the titled button replaces that slot
  when the window maps. If the row is full it goes to the overflow, which hops and shows the ring.
- The icon stays while its launch record lives and shows no running line. When the window maps it simply becomes the running app's icon,
  without moving. If no window opens, the ring fades, the card shrinks into the icon, and only then the icon leaves.
- Pinning it, or a taskbar rebuild, in that time neither doubles nor drops it. The bar's dot, menu and drag treat it as an
  app that isn't running.
- The card waits for the slot's final position, also while neighbors still slide.

## Part F — Apps restored after sign-in (spec 64; user, 2026-12-13: "open when ready")
- Each restored app gets its place in the taskbar, a hop and its ring. The hops start 60 ms apart in taskbar order; the launches
  themselves are not delayed.
- **No cards**, and no window grows from its icon: each window opens with the stock animation once its app is ready, because
  `lib/deskLauncher.js` then moves it to its saved place.
- An app whose window belongs on another desk gets the same hop and ring; they end when its window is ready.
- "Stop" in the notification ends the rings and removes the icons of apps that haven't started. The 15 s limit applies per app.
- Reduced motion: still arc, no hop, as everywhere.
- An app that is already running is skipped by the restore and gets no hop or ring. One that shows its own password window first ends its
  ring with that window; behind a system password prompt the ring ends with the app's window or after 15 s, whichever is first.
- The feedback never delays the restore.
- Shell drops the keyboard focus when an app with a startup notification launches. If its window opens on another desk, no window has the
  focus afterwards. That is stock behavior, with or without a restore, and stays.

## The end of a launch
- **A matching normal window or dialog maps, or is ready on another desk:** done.
- **A splash window or another window that is not `isIconMotionWindow()`:** the card fades, the ring stays for the real window.
- **An existing window of the app takes focus instead:** done.
- **The app quits** (STOPPED after it was starting, and 3 s later its process is gone), or **15 s** pass: the ring fades. STOPPED alone isn't
  enough: GTK completes the startup notification on activation, which can be seconds before the first window. An app started over
  D-Bus has no known process, so only the 15 s apply.
- `disable()`, lock and leaving the user session end every launch at once.

## Keyboard
`Main.wm.setCustomKeybindingHandler()` for `switch-to-application-1…9` and `open-new-window-application-1…9`, in
`NORMAL | OVERVIEW` like stock. The handler calls stock's bound method and adds the feedback around it, so the favorites rule,
`Main.overview.hide()` and parental controls stay stock. For Super+N on an app with only hidden player windows, the handler
uses the same filtered favorite, hides the overview, and opens a new window if the app supports it. It restores stock handlers
in `disable()` and falls back to them if called later (see `features/quickSwitch.js`).

## Tests
- `tools/pending-launches-test.js`, `tools/launch-feedback-test.js` (what counts, the state machine, targets in both taskbar
  modes, every end above, reduced motion) and the existing desktop, window-effects and taskbar tests.
- Probe step `launchCard`: a client with a settable start delay (100, 340, 360, 600, 2000 ms); closing 50 to 200 ms after its map,
  20 times; maximizing during the glide; a launch over a tiled pair; a menu and Alt+Tab while the card waits; launches from
  the overflow and a hidden bar. No `effect_completed`, `enable_unredirect`, `end_work`, `stage views` or `-nan` in the log.
- Probe step `launchUnpinned`: an unpinned app from the drawer, from search, with titles on, into a full row (overflow), pinned while it
  waits, and one that never opens (icon gone after the ring). A restore of three apps, one on another desk, and "Stop"; a restore
  with one app already running and one whose first window is a small password dialog.
- Probe step `restoreTiming`: three apps that complete their startup notification, one on the other desk, already running so their
  start isn't measured; 24 restores each with the feedback off and on in one shell. Median at most 1 frame later (2026-12-13, scale 2:
  315.9 ms off, 316.5 ms on).
- Timing: about 20 launches alternating card on and off inside one shell, from activation to `first-frame`. Median at
  most 1 frame later, p90 at most 2.
- Probe step `launchFeedback` at 1, 1.667 and 2, bottom and side, titles on and off: hop and ring frames, the ring gone after
  the map, a fast app with no ring, an app that never maps, and no CRITICAL. A/B of activation to first window frame
  inside one shell, feedback on and off.
