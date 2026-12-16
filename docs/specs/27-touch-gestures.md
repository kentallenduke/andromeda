# 27 One-finger touch gestures

The Googlebook is in gestural nav mode (`config_navBarInteractionMode` 2), so one finger up from the bottom goes to Overview (launcher `OtherActivityInputConsumer`), and mouse drags are ignored (`ignoreNonTrackpadMouseEvent`). Touch only, so pointer and touchpad are unchanged.

- Up from a bottom taskbar opens the overview, following the finger (Rev 3; Rev 2 opened the app drawer). Inward from a side taskbar still opens the drawer (spec 38). Claimed past 16 px, mostly vertical; icons still tap, long-press and drag.
- Down in the window picker exits the overview, following the finger. `PortraitStatesTouchController` doesn't do this on the Googlebook: added on user request.
- Down on the open drawer, when scrolled to the top, closes it.
- Release: past half, or a flick, commits. Velocity from the last 100 ms.

`lib/touchSwipe.js` uses a `Clutter.PanGesture` and a tracker shim through `Overview._gestureBegin/_gestureUpdate/_gestureEnd`, so `desksOverview.js`'s patches stay in the path. One progress update per frame. An enabled on-screen keyboard keeps the bottom 20 px.

## Long press and pull down on the taskbar (user request 2026-11-06)

"Long pressing the taskbar with my finger should be like right-clicking it. Also, if I swipe down on the taskbar with my finger, it should move down, but then go back into its position." Touch only. Pointer and touchpad don't change.

### Long press
Mouse right-click already works on both. The taskbar has no long press at all, though the drawer's icons do (`features/appDrawer.js`, `new Clutter.LongPressGesture()`). Use the default duration and cancel threshold.
- `TaskbarAppButton`: a long press calls `this.popupMenu()`, next to the existing `rightClick`. The same class serves overflow rows, so they get it too.
- `Taskbar`, for empty space, dividers, the launcher and the overflow button: one gesture on the bar. `should-handle-sequence` returns false when the event's actor is inside an app button (`this._appAt(global.stage.get_event_actor(event))`), so an icon opens the app menu and never both. It remembers `event.get_coords()[0]`, a stage x, and `recognize` calls `this.popupMenu(x)` with it, as the right-click path does.
- Both are touch only: `should-handle-sequence` returns false unless `event.type() === Clutter.EventType.TOUCH_BEGIN`, so holding the mouse button does nothing new.
- A recognized long press cancels the tap, so the launcher doesn't open the drawer and an icon doesn't activate. A drag started before the timeout still drags (`timeoutThreshold` 200 < the long press); a swipe past 16 px still wins, because its pan recognizes first and cancels the press.

### Pull down
A one-finger drag down on the bar, while the overview is closed, moves the bar down with resistance. On release it springs back. Nothing else happens.
- Extend the existing swipe rather than adding a second `TouchSwipe` on the stage: two would both write `manual_mode` on the same DnD gesture. `TouchOverviewSwipe._prepare` adds `pullDown: true, bar` to the non-overview context. `TouchSwipe._vertical` accepts that context's downward motion too, under the same ratio test. Other contexts don't change: the overview's own "down exits" and the drawer's close keep their single direction. A vertical drag down from an icon is now the pull, not a DnD; sideways still drags.
- `begin` in `TouchOverviewSwipe`: if the finger is below its start (`event.get_coords()[1] > this._swipe._y`), set `context.stretch = true`, `context.origin` to that distance, return true, and never call `Main.overview._gestureBegin`. Upward takes today's path unchanged.
- `update`: when stretching, `context.bar.pullTo(Math.max(0, dy - context.origin))`. `origin` stops the bar jumping by the 16 px threshold when the gesture is recognized. `canContinue`: `_available()` and the bar still visible and not `_hidden`. `_end`: when stretching, `context.bar.releasePull()` and return before any overview code.
- `Taskbar.pullTo(distance)`: `t = max * distance / (distance + max)` with `max = BAR_HEIGHT * scale`, set as `translation_y` on **`this._background` and `this.row`**, never on the bar itself. LayoutManager measures transformed chrome for struts (see the comment in `_setShown`), so moving the bar would relayout every window each frame. Those two hold everything visible: surface, seam, inverted corners, launcher, icons. Input and struts stay put. With animations off or reduced motion, `pullTo` does nothing and the gesture still ends cleanly.
- `Taskbar.releasePull()`: one `Clutter.Timeline` from the current `t` to 0 with `spring(380, 0.9, seconds)[0]`, 400 ms, finishing at exactly 0. Starting a new pull stops it and continues from the current position, so `distance` maps from there without a jump. No property easing, as JS progress functions are dropped in GNOME 51.
- Teardown: the bar's `destroy` handler stops the timeline. `_finishAppAnimations` doesn't touch it. Writes only translation, so no relayout.

Unverified in a shell (no probes while prototyping).


## *Rev 2* Up from the taskbar opens the app drawer (user request 2026-11-08)
"Adjust the gesture where swiping up from the taskbar with your finger opens the app drawer instead of the overview." Touch only. The touchpad and pointer don't change; the pull down, long press, "down exits the overview" and the drawer's own touch close stay as they are.

- `lib/touchSwipe.js`, `TouchOverviewSwipe` `begin`: for the taskbar context (`context.bar`, finger above its start), first try the drawer: `drawer = this._taskbar._drawer()`; if `drawer?.beginGesture(context.bar._monitor.index)` returns true, set `context.drawer = drawer`, `context.origin = this._swipe._y - event y` (the threshold already traveled, so the sheet doesn't jump), return true and never call `Main.overview._gestureBegin`. If the drawer is off or refuses (`beginGesture` false), keep today's overview path, so the gesture still does something.
- `update`: `drawer.updateGesture(Math.max(0, -dy - context.origin) / travel)`, where `travel` is the drawer's `_gesture.travel`. Add a public getter `gestureTravel` on the drawer rather than reading `_gesture` from another file.
- `canContinue` for a drawer context: the drawer still tracking (`drawer.isGestureTracking`, a new getter), `Main.sessionMode.currentMode === 'user'`, the bar still visible. Not `_available()`: it returns false while the drawer tracks, which would cancel the gesture on its first frame.
- `_end`: for a drawer context call a new public `drawer.settleGesture(velocity / scale, cancelled)` (wraps `_settleGesture`; the drawer's velocity is logical px/ms, negative opens, flick at 0.4) and return before any overview code. A cancel (grab lost, `cancel()`) settles back closed.
- The drawer's `beginGesture` already refuses while open, animating, in the overview, modal or not in the user session.
- Disable mid-gesture: the drawer feature's own disable ends its gesture; the swipe's `disable` must not call into a disabled drawer (check `context.drawer` is still the live feature and tracking).

Unverified in a shell (no probes while prototyping).

## *Rev 3* Up from the taskbar opens the overview again (user request 2026-12-13)
"Swiping up from the taskbar should open overview mode instead of the app drawer. It should be progressive: swiping up but still holding your finger should animate the overview mode, and letting go should finish the overview mode animation and transition." Replaces Rev 2 for the bottom bar.

Touch only. Unchanged: a side bar's inward swipe (opens the drawer, spec 38), pull down, long press, "down exits the overview", the drawer's own close gesture, and the two-finger touchpad scroll that opens the drawer (spec 10).

In `lib/touchSwipe.js`, `TouchOverviewSwipe`, for the opening context (`context.bar` on a bottom bar, finger above its start):
- **Never try the drawer.** The drawer branch in `begin` is for `context.axis === 'x'` only.
- **Travel** is half the height of the bar's monitor, not stock's `global.screen_height`, which spans stacked monitors and would need half a screen of finger travel just to pass the middle. Progress is `clamp((upward distance - origin) / travel, 0, 1)`; `origin` is the distance already covered at recognition, so the first frame doesn't jump by the threshold.
- **The overview starts at the first progress above 0**, not at recognition. `begin` only records the origin. The first such update calls `Main.overview._gestureBegin(this)`, then `_gestureUpdate`; if the swipe isn't confirmed, it cancels. A finger that lifts or is cancelled before that has not touched the overview, so there is nothing to undo (a stock begin that never shows leaves `_leavingOverview` set). If something else opens the overview in between, or another overview gesture begins (a three-finger touchpad swipe), the swipe cancels.
- **While held**, the overview stays at the finger's progress, in both directions, with no timeout.
- **Release finishes the opening**: it opens from 20% progress, or on an upward flick (0.6 px/ms) at any progress. It closes below 20%, or on a downward flick. Cancel returns to the closed desktop, as today. The ease is the one `desksOverview.js` already applies in `gestureEnd`.

Checks: `tools/touch-swipe-test.js` (pure logic) and probe step `taskbar-swipe` (virtual touchscreen): held at a partial progress, following back down, release past 20%, release below 20%, upward flick, lift right after recognition followed by a normal open, and the drawer staying closed throughout.

### Cases
- **The drawer by touch**: tap the launcher, on the desktop or with the overview open (then the overview closes and the drawer opens on the desktop, as before). There is no second swipe: up from the taskbar does nothing while the overview is open. Not requested, and not checked against the Googlebook.
- **Stops or reverses**: the overview holds at the finger's progress for as long as the finger is down and follows it back. Returning to the start keeps the gesture alive one pixel of travel above 0 (stock `_gestureUpdate` ignores 0, which would freeze the overview at its last position), and moving up again continues. The release rule then decides from the last position and the last 100 ms of movement.
- **Fullscreen window**: the taskbar on that monitor is hidden, so there is no swipe to start. Another monitor's taskbar still works. If the bar's monitor enters fullscreen before the overview has started, the swipe cancels; after that the overview owns the screen.
- **On an app icon**: a tap, a long press and a sideways drag behave as before. Only a mostly upward move past 16 px (1.5 times the sideways distance) becomes the swipe, and it cancels the tap.
- **Two monitors**: a swipe on either bar opens the overview on both, as every other way in does. Travel comes from the monitor of the bar under the finger.
- **Reduce Motion or animations off**: the overview still follows the finger, since the movement is the user's own. After release it uses the same setting-aware ease as the touchpad gesture.
