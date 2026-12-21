# 36 — Screen capture

Status: Rev 2026-12-16b (Markup before the shot) built on 36-markup for v47; probed at s1, s1667, s2 and Large Text, unseen in a real session. Rev 19 (shelf slides off the screen on dismiss) 2026-11-29. Rev 18 (swipe off the monitor becomes a file drag) 2026-11-26: probed s1667 + s2 PASS, real multi-monitor drag unchecked. Rev 17 (trackpad swipe + wall) merged to master 2026-11-20 (539c4adf), probed at 1.667 (shelf PASS), real trackpad unchecked. Implemented on master through Rev 12; **Rev 13 (selectable text) + Rev 14 (toolbar fade), 2026-11-12**, merged to master (1,410 checks), unprobed and unseen in a real shell.
Rev 12 merged to master 2026-11-12, unprobed and unseen in a real shell.

**Rev 19 — the shelf slides off the screen when it dismisses (2026-11-29, user request):** "the
screenshot toolbar at the bottom left vanishes rather than dismisses, fix that animation." Spec 83 B4
ended the dismissal where the shelf's *leading* edge met the monitor edge. The shelf rests about
12-24 px from that edge, so it traveled that far in about 10 ms at 1.5 px/ms and seemed to blink out.
Public AOSP `ScreenshotAnimationController.getSwipeDismissAnimation` (frameworks/base main, Apache-2.0)
ends at the translation where "the visible UI is fully off the screen": `endX = -actionContainer.right`
when moving left, `screenWidth - actionContainer.left` when moving right. This revision supersedes
B4's endpoint, and everything else in B4 stays.
- **Endpoint.** Use the box frozen at release (unchanged). With `dir < 0`, the end translation is
  `monitor.x - box.x2`. With `dir > 0`, it is `monitor.x + monitor.width - box.x1`. So the *trailing*
  edge reaches the capture monitor's edge and the whole shelf is past it. The distance is
  `end - currentTranslation`. If `d * dir <= 0` the dismissal still finishes at once.
- **Unchanged.** Velocity (`shelfAdjustedVelocity`, minimum 1.5 px/ms), duration `|d / velocity|`,
  the accelerate-decelerate fraction, `alpha = 1 - fraction`, no monitor clip, and the shadow
  overhanging while it fades all stay as before. The timeout, the close button, a swipe release past
  the threshold, Delete and app launches all use this path. A 300 px shelf that rests 24 px from the
  edge now travels about 324 px in about 216 ms and is visibly moving off screen while it fades.
- **Tests.** Move the endpoint math into a pure `shelfDismissalDistance(box, offset, monitor, dir)` in
  `lib/screenCapture.js`, and call it from `dismiss()`. In `tools/screen-capture-test.js`, a box
  `{x1: 24, x2: 324}` on monitor `{x: 0, width: 1536}`:
  - dir -1, offset 0 gives -324,
  - dir -1, offset -50 gives -274,
  - dir 1 gives 1512,
  - a second monitor at x 1536 gives `1536 - box.x2` for dir -1,
  - an offset already past the endpoint gives `d * dir <= 0`.

**Rev 18 — drag the screenshot to another monitor (2026-11-26, user request):** "when connected
via multi monitor, i'm able to drag photos from stash into the secondary monitor. However, I can't
do this with the screenshot toolbar … Make it so dragging the screenshot from the toolbar will
bring it to the secondary monitor." Cause: Rev 11 decides once past the threshold, and a quick
horizontal drag is a swipe (Rev 17: 1:1 toward the dismiss edge, rubber-banded wall the other
way), so a sideways drag toward a side monitor never becomes a file drag. **Andromeda decision:**
while a helper swipe is held, the moment the pointer leaves the shelf's monitor (strictly outside
its rect) the gesture becomes a saved-file drag, exactly as if it had been chosen at the
threshold: same content, icon, half opacity, missing-file refusal. The shelf eases back to
`translation_x = 0` over **300 ms** FAST_OUT_SLOW_IN when the drag begins and the release no
longer dismisses. A single monitor never changes behavior (the pointer can't leave it). Shell
sends the monitor rect relative to the helper surface with each arm; the GTK helper does the test
with a pure `shelfOutsideMonitor(x, y, bounds)` in `lib/screenCapture.js`. Shell-only pans
(helper not armed) are unchanged.

**Rev 17 — trackpad swipe and a wall on the far side (2026-11-20, user request):** "allow the
person to swipe on the trackpad to dismiss it. Also … the bar is able to move to the right if
dragged. Stop that from happening and put the wall animation similar to virtual desks if it is
being dragged or swiped to the right." Every value here is an **Andromeda decision**; it
overrides the bidirectional parts of the Drag dismiss row and of the swipe paragraph below.

- **One dismiss direction.** The shelf leaves only toward the screen edge it sits on: `dir = −1`
  when its centre is on the left half of its work area (LTR bottom-start), `+1` otherwise (RTL).
  The same rule already picks the timeout/Close direction in `shelfAdjustedVelocity`.
- **Wall.** Movement against `dir` is rubber-banded exactly like the desk wall
  (`features/workspaceWall.js` `_rubberBand`): `offset = sign(x) · P · (1 − 1/(|x|·0.55/P + 1))`
  with **P = 48 dp**, so the shelf gives a little and stiffens, never passing 48 dp. Movement
  along `dir` stays 1:1. Move the rubber-band math into a pure exported
  `rubberBand(stretch, padding)` plus `RUBBER_BAND_FRICTION = 0.55` in `lib/easing.js` (no gi
  imports there, so the unit tests load it); `features/workspaceWall.js` imports both, its
  `_rubberBand` calls `rubberBand` and its other FRICTION use reads the constant, unchanged in
  behavior (`tools/workspace-wall-test.js` strips imports and evaluates the source, so keep it
  passing). Add pure
  `shelfSwipeTranslation(dx, dir, padding = 48)` (dp in, dp out) in `lib/screenCapture.js`.
- **Every drag source uses it:** the Shell `PanGesture` on the thumbnail, the GTK helper's
  `pan-update` (Rev 11), and the new trackpad swipe. Each keeps the raw finger offset and sets
  `translation_x = shelfSwipeTranslation(raw / s, dir) · s`.
- **Release.** `shelfDismisses(distance, velocity, dir)` becomes directional: dismiss when
  `distance·dir > 80` dp **or** `velocity·dir > 0.8` dp/ms (strict, as before). Anything else,
  including any fling toward the wall, springs back to 0 over **300 ms** FAST_OUT_SLOW_IN (the
  desk wall's kContinuousAnimationDuration and the existing cancel). A dismissal passes its
  velocity to the dismissal only when its sign is `dir`, else `null` (default edge velocity).
- **Trackpad swipe.** A two-finger horizontal scroll anywhere on the shelf moves it with the
  fingers, through the same wall, and releases by the same rule. Only touchpad scrolls count:
  Clutter `ScrollSource.FINGER` smooth scrolls in Shell, GDK `ScrollUnit.SURFACE` in the helper.
  Mouse wheels and tilt wheels do nothing. Deltas become finger travel: Clutter smooth deltas
  × **10** px (GNOME SwipeTracker's SCROLL_MULTIPLIER), GTK surface deltas as is; negate when
  the event is natural-scroll (`Clutter.ScrollFlags.INVERTED`, GDK
  `get_relative_direction() === INVERTED`) so the shelf follows the fingers either way.
  Decide the axis once, when the summed travel reaches the drag threshold: horizontal-dominant
  is a swipe, otherwise the sequence is ignored to its end. The swipe ends on the scroll stop
  (Clutter `get_scroll_finish_flags()` with HORIZONTAL; GTK `scroll-end`), or, if none arrives,
  **150 ms** after the last scroll event (one-shot timeout reset per event, removed on end and
  dispose; no polling). Release velocity is finger travel over the last ≤100 ms of samples, 0 if
  the newest sample is older than 150 ms, like the helper's pan.
  - Over the thumbnail the armed GTK helper gets the scroll: in `--capture-surface` mode it
    reports `scroll` `{dx, dy, unit, inverted}` and `scroll-end`; the shelf accepts them for its
    URI without the arm-sequence check (Stash does the same). Elsewhere (close button, action
    row, margins) the shelf handles `SCROLL` in its existing `captured-event` handler.
  - Not while entering, dismissing, or with the Share chooser open (like the pan). The action
    row keeps a scroll that starts over it while its `hadjustment` can still move that way
    (the Drag dismiss row's "scrollable action row wins"); at three chips it never overflows.
  - While swiping: pause the 6 s timeout and keep the helper surface where it is, as during a
    pan (no disarm or re-place until the swipe ends); a swipe in progress blocks a new pan and
    vice versa. Both helper and Shell paths share one swipe state in `CaptureShelf`.
- Tests in `tools/screen-capture-test.js`: `rubberBand` (0 at 0, odd, below P, monotonic),
  `shelfSwipeTranslation` both dirs, directional `shelfDismisses` (wall-side distance/fling never
  dismisses, thresholds stay strict), and the scroll delta → finger travel conversion (put it in
  a pure helper so it is testable). `tools/workspace-wall*` tests, if any, still pass.

**Rev 16 — screenshot sound is Ocean's completion-rotation (2026-11-14, user request):** the user
dislikes GNOME's shutter (`screen-capture.oga`). After listening to AOSP `camera_click`, synthesized
shutters and Ocean sounds, they chose Ocean's **`completion-rotation`** for screenshots. Stock plays the
shutter from JS in two places, both as `global.display.get_sound_player().play_from_file(
Gio.File.new_for_path(`${global.datadir}/sounds/screen-capture.oga`), _('Screenshot taken'), null)`:
`captureScreenshot()` in screenshot.js (screenshot UI) and `ScreenshotService._flashAsync` (D-Bus API with
flash). While the feature is enabled, a call to `play_from_file` whose file is exactly that stock
`screen-capture.oga` path plays `play_from_theme(themeSound('completion-rotation', …), 'Screenshot taken',
cancellable)` instead (lib/soundTheme.js; with no `completion-rotation` in the theme or freedesktop it
falls back to the stock file). Every other call passes straight through. After disable the override
falls back to the original (stock binds nothing here, but the rule stands). No settings key: spec 57's
switches are untouched. Screen recording keeps no sound for now (start/stop sounds are still being
chosen by the user).

**Rev 15 — toolbar stays opaque over a selection (2026-11-13, user request):** "when capturing the
capture bar, it stays transparent because the selection of the screenshot is underneath, which
makes it hard to see". Drop the idle collision dim: when the region selection intersects the
toolbar and nothing is being dragged, the toolbar stays at opacity **1** (was **0.15**). Hiding it
(**0**) during a region drag stays, and Rev 14's text-drag fade is unchanged.
`collisionOpacity(region, toolbar, dragging)` in `lib/screenCapture.js` returns 0 while dragging,
otherwise 1; update `tools/screen-capture-test.js` ('idle collision' now expects 1). Andromeda
decision, overrides the Collision row below.

**Rev 14 — toolbar fades during a text drag near it (2026-11-12, user request):** while a
Text-mode drag (word or handle) has its pointer inside the toolbar or within **48 dp** of it,
the toolbar viewport (with its capsule shadow) eases to opacity **0** over **150 ms**; moving
away or releasing eases it back to **255**. Hovering without a drag never hides it. Pure
`textToolbarOpacity(point, toolbar, margin)` in `lib/screenCapture.js`. Entering Text resets
any region collision opacity. `tools/text-paste-demo/run.sh` drags along a title under the
toolbar and checks the fade. Andromeda decision (region mode keeps the Googlebook collision rule).

**Rev 13 — Text mode selects text on the screen (2026-11-12, user request: "I should be
able to drag and select text, not capture as a screenshot"):** replaces Rev 12's
capture-then-copy flow. Checking Text recognizes the frozen screen once, then the user
drags across words like in a document; the selection is painted over the recognized
words and copied with the shutter, Return or Ctrl+C. Region and window choice go away in
Text mode. Rev 12's engine, availability, toolbar button, T key, clean-up, snackbars,
packaging and lifetime rules stay unless “Text selection (Rev 13)” below says otherwise.
Every value is an **Andromeda decision** (no Googlebook source).

**Rev 12 — Text mode: copy the text in a region, window or screen (2026-11-12, user
request):** a third capture type, **Text**, after Record and Screenshot. With Text
checked the shutter reads “Copy text from …”; pressing it (or Return/Space/Ctrl+C)
captures the chosen pixels without the pointer, closes the UI, recognizes the text
locally with Tesseract and puts it on the clipboard as plain text, then shows a
snackbar. No file, no image on the clipboard, no sound, no shelf, no notification.
Googlebook has no text capture in this build, so every value here is an **Andromeda
decision**. Full rules in “Text capture (Rev 12)” below.

**Rev 11,
2026-11-12**. Round 11 changes are uncommitted. No probes or nested shell were run
in this round.

**Rev 11 — corner dismiss and drag into apps (2026-11-12, user request):** expand
the close overlay so GNOME 51 BinLayout honors its top-end alignment (top-left in
RTL), overlapping the preview corner within a 12 dp shelf top inset. Keep the
border and flying image aligned. Reuse Stash's hidden GTK drag surface, armed
before the press because Wayland cannot transfer a held Shell press. Decide once
past the pan threshold: vertical movement or a 300 ms hold starts a saved-file
drag; horizontal movement keeps swipe-dismiss and a click still edits. Pause
inactivity while pressed/dragging, fade to half opacity during file drag, and
retain the shelf with a fresh timeout after drop/cancel. Missing files never
start a file drag. Share the map interceptor with Stash and stop the shelf's
helper and signals at teardown. Runtime rendering and app drops remain untested
here, as requested; no probes.
Validation: `tools/lint.sh` with cached ESLint 9.17.0 and
`gjs -m tools/screen-capture-test.js` (**614 checks**); lifecycle and performance
unit suites also pass.

**Rev 10 — shelf above the taskbar (2026-11-12, user request):** keep the shelf's
bottom edge **12 dp** above the shown taskbar on its capture monitor, following
the bar's stored stage allocation and autohide translation. With no shown bar,
leave **12 dp** at the work-area bottom; retain the **12 dp** start margin (right
in RTL). Observe bar visibility/geometry without holding it open or hiding it;
defer repositioning out of notifications, keeping Share and the flying preview
attached to the updated shelf destination.

**Rev 9 — second interactive capture / demo paint boundary:** the supplied nested
log stops after reopening and immediately emitting the second shutter, about 22 ms
after `screenshot open`. The demo's `_paint()` resolved from `after-paint`, allowing
promise continuations to capture/change actors on the compositor's paint stack.
Resume from a tracked GLib idle instead, wait for the stock opening opacity
transition, explicitly set the second region, and press/release the visible shutter
with the virtual pointer after verifying allocation, geometry, stage content and
the actual hit target. Observe both a new `screenshot-taken` file and stock close;
match the shelf to that file before Edit. Press the Edit chip with the pointer,
wait for its normal app window (Loupe in this profile), save `09b-edit-opened`, and
close it before the area/fullscreen recordings. Recordings also use the visible
shutter and explicitly set the area. Per-step recovery still continues on failure.

The mock replay runs the actual feature `enable()`/`_prepare()` wrappers and shelf
Share/close/pan/dispose methods: first capture → Share chooser → swipe → reopen →
second capture saves/copies once per capture and produces two distinct shelves.
The same constructor shutter connection and one feature result handler survive;
save/stream/pending-shelf/notification markers clear after each result. No feature
lifecycle failure reproduces, so the runtime feature is unchanged. A separate
regression requires the demo to leave `after-paint` before continuing; demo helper
coverage verifies pointer dispatch, explicit region, exact-file Edit, editor frame
and close, plus covered/unmapped shutter and empty-region failures. This identifies
a demo reentrancy defect, but mocks cannot establish the cause of the native hang
or guarantee a successful compositor/encoder rerun. Validation: `tools/lint.sh`
with cached ESLint 9.17.0 and `gjs -m tools/screen-capture-test.js` (**424 checks**).

**Rev 8 — actor lifetime, capsule shadows and editor fallback:** destroy connections
drop stock actor snapshots, patches, saved parent/child/label references and tooltip
closures. Keep these connections until deferred restoration finishes; skip native
disposal even without a destroy signal. Delayed hover, idle, layout, animation and
recording callbacks check their actor/UI lifetime and enable generation. The dimensions
pill uses a separate capsule surface around its label; its shadow follows height/2.
Shadow audit: toolbar, dimensions and shelf action surfaces use current capsule radii;
preview border **16 dp**, settings **20 dp**, chooser and Stop surface **28 dp**.
Shutter, recording chip and individual action chips have no independent soft shadow.
Edit uses installed `EDITOR_IDS`, then a non-browser PNG default, then the first
non-browser PNG handler; HTTP/HTTPS types or `WebBrowser` categories exclude browsers.
If none exists, show “No image editor installed” in an Andromeda snackbar and retain
the shelf. Successful app launches still dismiss it.
The demo uses its first capture for Share/swipe, a second capture for Edit, and closes
the app before recording. Per-step exceptions log SKIP/reason and continue, including
from a failed area recording to fullscreen. Static validation is recorded below;
zero runtime CRITICALs and corrected shadow rendering still need a compositor rerun.

**Rev 7 — recording rectangles and runtime guards:** supersedes Rev 6's explicit
interior paint resets. Hide and retain stock's visual children; add four plain
`St.Widget` outside rectangles and a separate square 2 dp primary bordered actor
under its existing stage indicator. Only the rectangles paint surface at 54%; no
interior fill, pixel clearing, shader or offscreen effect. Stock's stage parent,
visibility binding, geometry updates and capture exclusion remain in place; disable
destroys owned furniture and restores each original child's visibility. Validate
capture/shelf monitor indices before work-area queries, fall back to a valid primary,
and skip queries while no monitor is available. The supplied disposal stacks identify
the notifications feature's bound banner timeout: guard tray/bin disposal before
hover or stock calls, and fall back to stock after disable. Guard held notification
release, native timer restoration and accessibility-state release after disposal.
`tools/lint.sh` (cached ESLint 9.17.0) and `gjs -m tools/screen-capture-test.js`
(**325 checks**) pass; shared accessibility checks in `tools/lock-login-test.js`
and `tools/qs-edit-test.js` pass. Rendering and encoded-video exclusion still require
an explicitly requested compositor run.

**Rev 6 — recording cutout and shelf clipping:** keep Google's surface-at-54%
outside scrim, including light in light theme. Stock already uses four disjoint
shade actors; no second overlay was found. Explicitly clear background color,
image and shadow on both the stage-sized recording indicator and its selection;
the square 2 dp primary boundary is the selection's only paint. Keep stock stage
parentage/capture exclusion. Clip shelf children and their shadows to its own
allocation from the first entry frame until the action pill lands; then release
the clip for resting elevation. Resolve the capture monitor's current work area
at placement and follow deferred strut updates, including during preview flight.
Keep `07a`–`07e` and the uncropped `12-area-recording` demo frame; add a clean
`11a-area-before-recording` reference and resolved theme-node fill/shadow checks.
`tools/lint.sh` (cached ESLint) and `gjs -m tools/screen-capture-test.js`
(**272 checks**) pass. Corrected rendering/encoded-video exclusion remains unverified
without a compositor run.

**Rev 5 — shelf motion, elevation and toolbar tooltips:** use separate per-frame
234 ms X/scale and 500 ms Y timelines for a centre-pivot capture-texture clone;
the action pill rises in parallel. Hold the first painted frame before starting
clocks. Only fullscreen captures flash (133 ms in, 217 ms out); preview/actions
start with flash-out. Reveal the fixed-size border/background after landing.
Dismiss the whole shelf as in spec 83 B4 (superseding the earlier spring).
Restore bidirectional swipe thresholds and nearest-edge timeout velocity. Use a
lighter bounded elevation-4 soft shadow outside the action scroller, with no St
button shadow. One shared toolbar tooltip capsule uses the styling and delay below,
sits below the toolbar centered on the hovered button, and disappears immediately
on exit. Suppress stock open/close/show while enabled and restore on disable.
The demo adds the virtual-pointer hover frame and entry samples `07a`–`07e` at
source ages approximately 0/120/234/400/600 ms, stretched by spec 33 motion scaling.

**Rev 4:** restore the recording area's **surface 54%** outside scrim and **2 dp
primary** boundary using stock's capture-excluded indicator, with a clear interior.
Apply these values to the stock indicator while recording. The pre-capture controls
close when recording starts.

**Rev 3 — screenshot shelf restored at the user's request:** “implement the slide
to the left implementation that allows you to share and edit. Reference the googlebook”.
Restore the classic shelf from `4973cc2f`, with the entry and dismissal values below,
Share → Edit → Delete chips, desktop share chooser, preferred image editor and Trash/Undo.
Only interactive screenshots get the shelf. Recording keeps stock results and the
owned timer/Stop chip. The Stop popup now has intrinsic width and spec 30's 28 dp
surface/6 dp padding beneath the timer. Region shutter placement avoids the toolbar
plus 16 dp on every side, including center/fallback placements; stock capture stays
unchanged. The demo explicitly enters Screenshot/Window mode, logs steps/skips,
requires a new recording path, and lists nested Screencasts files with sizes.

Rev 2's window snapshot repair, desks exclusion,
single timer, connected-group corners and scrollbar suppression remain in force.
Rev 3 supersedes Rev 2's request to remove the screenshot shelf; the recording shelf
remains outside scope.

User request: “redesign the screenshot tool to look like Googlebook/Android”. Replace
the stock toolbar's arrangement and add the missing selection furniture. Keep GNOME
Shell 51's capture, save, clipboard, notification and screencast machinery. This is more than the existing screenshot recoloring in
`features/dynamicColor.js`; the Quick Settings tile already opens the right stock UI.

## Capture and recording dimensions

Use logical pixels for dp and apply GNOME's theme scale once. Scale sp with text
settings. Follow the capture path to convert stage coordinates to PNG output pixels.

The tables include reference behavior where the desktop integration below specifies
a different interaction. Public references: [AOSP screenshot shelf controller](https://android.googlesource.com/platform/frameworks/base.git/+/967e668d781b9de2f00a2126618c194d94e3cf24/packages/SystemUI/src/com/android/systemui/screenshot/ScreenshotController.java)
and [GNOME Shell ScreenshotUI](https://github.com/GNOME/gnome-shell/blob/main/js/ui/screenshot.js).

### Pre-capture toolbar and capture action

The actual order is **Settings → Window / Partial / Fullscreen → Record / Screenshot
→ Close**. The shutter is a separate contextual primary button, not a circular button
inside that toolbar. Recording support conditions parts of this arrangement.

| Element | Value / behavior |
|---|---|
| Placement | Top-centered; intrinsic width; top padding **36 dp**. Snackbar goes **12 dp** below toolbar. |
| Toolbar surface | Height **64 dp**, full capsule, hence **32 dp** radius at that height; content padding **8 dp** leading/trailing. No fixed width. |
| Color | Explicit **surfaceBright**, inherited **onSurface** content; no wallpaper blur specified. |
| Elevation | Expanded elevation **2 dp**; this is Android elevation, not a blur/offset/alpha recipe. |
| Leading controls | Settings when recording is supported; **8 dp** gap; region group in **Window, Partial, Fullscreen** order. |
| Trailing controls | **16 dp** gap, then **Record, Screenshot** group when recording is supported; Close is separate trailing content of the floating toolbar. |
| Partial availability | The reference offers Partial for screenshots only. Settings and the type group require recording support. |
| Unchecked / checked | **secondaryContainer / onSecondaryContainer**; checked **secondary / onSecondary**. |
| Connected group | Gap **2 dp**; outer ends full; idle inner corners **8 dp**, pressed inner corners **4 dp**; checked item independently full capsule. |
| Group button sizing | Minimum height **36 dp** in PrecisionPointer sizing, **40 dp** otherwise; horizontal padding **16 dp** each side; vertical **8 dp** precision / **10 dp** otherwise. Actual allocation can grow for text/touch minimums. |
| Group content | Icons **20 dp**; region items icon-only; type items labeled **Record**, **Screenshot**. |
| Type typography | Inherited **labelLarge**: baseline **14 sp**, line-height **20 sp**, weight **500**, tracking **0.1 sp**. Platform theme can override family. |
| Settings / Close | Small icon-button container **40×40 dp**, icon **24 dp**, radius **12 dp**. Library touch minimum is separate. |
| Collision | (Rev 15: idle stays **1**.) Toolbar opacity **0** during region drag, **0.15** when idle region intersects toolbar, **1** otherwise. Uses remembered bounds. |
| Fullscreen shutter | Separate primary action at fullscreen layer center; camera/record icon; starts capture. |
| Shutter appearance | **primary / onPrimary**, full pill; icon **20 dp**, icon-label gap **5 dp**, default padding **16 dp horizontal / 8 dp vertical**, baseline labelLarge. |

Use these accessible names and tooltips. The region and shutter labels follow the
capture mode.

| Control or state | English text |
|---|---|
| Type controls | Record / Screenshot |
| Settings | Screen capture settings |
| Window | Take screenshot of window / Record window |
| Partial and its shutter | Take screenshot of selected area / Record selected area |
| Fullscreen and its shutter | Take screenshot of entire screen / Record entire screen |
| Close | Close |
| Settings state | Menu expanded / Menu collapsed |
| Radio action | select |

Tooltips use **tertiaryFixed / onTertiaryFixed**, effective capsule radius (literal
**360 dp**), **8 dp** padding, centered single-line **labelLarge**, **200 ms** hover
delay and immediate dismissal on pointer exit.

Entry/exit use top-center transform origin **(0.5, 0)**, scale **0→1 / 1→0**, and
vertical slide **−height/2→0 / 0→−height/2**. The spring is **stiffness 400**, damping
ratio **1.0**; the separate selection/scrim layer fades **0↔1** with the same spring.
The spring determines the duration.

### Region selection

| Element | Value / behavior |
|---|---|
| Scrim | **surface at 54% alpha**, clear rectangular cutout. Not a fixed black overlay. |
| Border | **2 dp primary**, square rectangle; selection box focusable. |
| Visible handles | Four **L strokes**, **20 dp** arms, **6 dp** stroke, round caps/joins, **primary**. No visible edge handles. |
| Handle targets | **48×48 dp** focusable targets, circular ripple; rotations TL/TR/BR/BL = **0°/90°/180°/270°**. Targets centered **1 dp** inside corners: TL top-left **(−23,−23) dp**, analogous offsets at other corners. |
| Visibility | Handles only at drag mode **NONE**. Selection border/capture action remain placed. |
| Minimum | **48×48 dp**, converted to physical pixels using current density. |
| Resize hit bands | Full band **24 dp** for Mouse/Touchpad/Stylus, **48 dp** for Touchscreen/**Other**; extends half-band each side of boundary. Corners tested first, then Left/Top/Right/Bottom. |
| Drag choice | In resize band → RESIZING; interior away from band → MOVING; elsewhere/no box → DRAWING. |
| Drawing / moving | Drawing clamps endpoint to display and uses min/max with start. Moving preserves size and clamps top-left to display minus rectangle size. Pointer changes consumed. |
| Resizing | Active sides clamp to display and opposite side ± minimum; no side crossing/flipping. Finish normalizes minimum/bounds and resets drag mode/zone. |
| Stored bounds | Round each rectangle side to integer physical pixels. |
| Initial rectangle | Reuse saved region if wholly inside display. Otherwise center **50% display width × 50% height**, using integer quarter insets. Existing non-null region short-circuits initialization. |
| Cursors | Hand over shutter; move inside box; horizontal/vertical/diagonal resize over zones; crosshair outside. |
| Keyboard | Enter/Space keydown captures with region; Escape dismisses. Existing rectangle requests focus. |
| Corner keyboard | Focused corner arrows resize by **10 dp** converted to pixels; no explicit Ctrl/Shift branch. Focus order TL→TR→BR→BL→capture. Handle descriptions include “Use arrow keys to resize”. |

The dimensions pill has intrinsic width/height; do not invent a fixed height.

| Pill property | Value |
|---|---|
| Surface | **surfaceBright**, **onSurface**, 50%-rounded capsule, shadow elevation **4 dp**, default tonal elevation 0. |
| Typography | **16 sp**, medium weight, with natural line height. |
| Padding / text | **16 dp horizontal / 12 dp vertical**; `%1$d x %2$d`, literal ASCII `x`, rounded **physical pixel** width/height, no suffix. |
| Placement | Horizontally centered below region, **16 dp** gap; clamp upward to keep pill bottom **16 dp** above display bottom. No horizontal clamp in helper. |
| Visibility | Only **DRAWING / RESIZING**; hidden while MOVING or idle. |

The region shutter in `lib/screenCapture.js` measures its content. Use a **16 dp**
gap and keep that clearance from the work-area edges and the toolbar. If both region
dimensions are strictly larger than the button and the center fits, use the center.
Otherwise try **Top → Bottom → Right → Left**, centering on the other axis. Offsets
from the region are top `−buttonHeight−16`, bottom `regionHeight+pillHeight+16`,
right `regionWidth+16`, left `−buttonWidth−16`. If none fit, clamp the center and
each candidate to the work area and try the free sides of the toolbar. Check the
clamped positions for clearance again. Hide the shutter if none fit. Use the primary
button labels and styles above.

Superseded by spec 83 B4 (2026-11-25).

### Window selection reference

| Element | Value / behavior |
|---|---|
| Background / highlight | Same **surface 54%** full-display scrim; hovered/focused task gets **primary 32%** fill, **16 dp** radius, no explicit border. |
| Occlusion | Repaint overlapping visible tasks above target with scrim, using same **16 dp** radius. |
| Hit targets | Focusable rounded **16 dp** boxes at original task coordinates/sizes, converted to dp; first gets focus requester. No visible title/app label/icon composed. |
| Hover / focus | One selection model, not distinct hover and checked colors. Focus selects task; focus loss clears current selection. Pointer chooses first running task containing pointer, or clears it. |
| Keyboard / click | Focused Enter or Space begins capture. The desktop keeps GNOME’s window click behavior described below. |

### Capture settings reference

The reference recording menu has two switches in order, **Device audio** then
**Microphone**. Both are disabled in screenshot mode. The switches allow neither
source, microphone only, device audio only or both. The Andromeda menu below uses
GNOME's supported options.

| Property | Value |
|---|---|
| Menu / row shape | **20 dp** corners; anchor offset **(0, 16 dp)**; outer vertical modifier padding **4 dp**. |
| Surface / elevation | Inherited **surfaceContainer**, tonal elevation **0 dp**, shadow elevation **3 dp**. |
| Defaults | Menu vertical padding **8 dp**; row minimum height **48 dp**, horizontal padding **12 dp**, width min **112 dp**, max **280 dp**, labelLarge. |
| Settings open state | Uses the checked icon-toggle palette while open. |

Show taps is a recording parameter.

### Recording timer and Stop

| Element | Value / behavior |
|---|---|
| Pre-capture departure | Dismiss the floating toolbar when the recording starts. |
| Countdown | Default delayed recording start **3 seconds**. |
| In-progress indicator | On recorded display only; Starting numeric countdown, horizontal padding **12 dp**, description “Start recording”; Started movie icon plus running chronometer, “Recording screen”. |
| Chip content | Icon **20 dp**, labelLarge; generic chip defaults icon-side padding **4 dp**, timer trailing **8 dp**. |
| Stop popup | Capsule **surface**, explicit **24 dp tonal elevation**, default **0 shadow elevation**. Row **64 dp** high, horizontal padding **12 dp**. |
| Stop button | **40 dp** high, **error / onError**, stop icon, text **Stop**, horizontal padding **14 dp**, icon-label gap **4 dp**. |

Keep the popup at **0 dp** shadow elevation.

### Classic Android screenshot preview

Place the thumbnail above a bottom-start action pill.

| Element | Value / behavior |
|---|---|
| Anchor | Preview start margin **12 dp**; preview above action background with **8 dp** gap. Actions bottom to guideline **0 dp**, plus system-bar/navigation/cutout/waterfall insets. No universal extra bottom inset. |
| Thumbnail | Image width **80 dp**, aspect-preserving height, end-aligned. Border **4 dp**, inner radius **12 dp**, outer **16 dp**, **surfaceBright**, elevation **4 dp**. Derived outer width **88 dp**. |
| Action surface | **surfaceBright** pill, radius literal **10000 dp**, elevation **4 dp**; background inset **12 dp** left/right; scroll viewport margins horizontal **8 dp**, vertical **8 dp**; divider gap **12 dp**. Horizontal scroll, no scrollbars. |
| Chips | Capsule **secondary / onSecondary**, vertical padding **12 dp**; literal ripple **#1f000000** (black 31/255), focus ring. No separately verified desktop hover alpha. |
| Icon / label | Icon **24 sp**, text **14 sp**. Use the platform text style. |
| Content padding | Icon-only **12 dp** each side → **48 dp** chip at baseline text scale; labeled icon-start **12 dp**, icon-label **8 dp**, text-end **16 dp**. Null label means icon-only. |
| Optional badge | Initially hidden **56×56 dp**, elevation **5 dp**, bottom-end of thumbnail border. Android work/private profile feature. |
| Input region | Extend preview/action/message hit region **12 dp**; remainder of full-screen root passes input through. No full-screen modal shelf scrim; long-press disabled. |

| Order / condition | Accessible text / behavior |
|---|---|
| **1**, always | “Share screenshot”, with a PNG-stream chooser. |
| **2**, large screen | “Copy screenshot to clipboard”. |
| **2**, phone | “Edit screenshot”. |
| **3**, large screen with a file-manager handler | “View screenshot in Files”. |
| Conditional | Reminder, smart actions and quick-share depend on results and profile. |
| Last, large screen | “Delete screenshot”. Confirm with “Delete this screenshot?” and a permanent-deletion explanation, then show “Screenshot deleted” and Undo. |

Large-screen actions are icon-only. The thumbnail reads “Edit screenshot”, or
“View screenshot” in the viewer variant. Queue actions until the saved result exists.
“Capture more” requires Android scroll capture. The desktop actions are specified below.

| Timing / gesture | Value |
|---|---|
| Timeout | **6000 ms inactivity**, extended by accessibility `getRecommendedTimeoutMillis(6000,4)` (controls). Reset on interaction/hover/touch/accessibility; cancel on dismissal. |
| Drag dismiss | Horizontal translation follows raw pointer delta. Dismiss on **abs(distance)>80 dp OR abs(velocity)>0.8 dp/ms**; equality does not dismiss. Scrollable action row wins while it can scroll. |
| Cancel | Animate translation back to **0** with the platform default animation. |
| Default dismissal | (spec 83 B4: animate translation to fully off the capture monitor in `dir`, clipped to that monitor, `alpha = 1 − fraction`, duration `|distance / velocity|` ms, accelerate-decelerate; velocity `dir × max(1.5, v × dir)` px/ms). |
| Velocity adjustment | If abs(v)≥**0.005**, use sign(v)×max(**1.5**, abs(v)); otherwise ±**1.5 px/ms** toward nearest display edge. Duration is remaining distance/velocity (spec 83 B4). |
| Preview X / scale | Start at capture center with independent `capture.width / preview.width` and `capture.height / preview.height` scales. Center X and both scales lerp to the final preview over **234 ms**. |
| Preview Y | Independently lerp center Y over **500 ms**; set top to `animatedCenterY - preview.height / 2`. X/scale finish while Y keeps falling. End listener snaps X/Y/scales exactly. |
| Action rise | Translation Y starts at **shelfHeight − actionContainer.top**, lerps to 0 over **500 ms**, **parallel with preview**, with no entry alpha fade. Zero-duration callback at **200 ms** resets the interaction timeout. |
| Border / background reveal | Fade the preview border and optional badge in from **0** after preview motion, with platform defaults. Keep the action surface visible during the rise. |
| Optional flash | Fullscreen white alpha 0→1 **133 ms**, then 1→0 **217 ms**; preview hidden during flash-in, preview/actions start together with flash-out. Hide flash at flash-out end. |

**Rev 3 desktop adaptations.** (*Rev 2026-12-21* below replaces Share and its sheet.) Main chips are icon-only **Share → Edit → Delete**,
using the requested desktop editor. Share
opens an owned rounded **28 dp** sheet above the shelf, clamped to the capture
monitor work area: up to four columns of **80 dp** app targets, **40 dp** icons,
8 dp gaps and 16 dp sheet padding. Enumerate visible image/png handlers
with `Gio.AppInfo.get_all_for_type('image/png')`, followed by **Copy** and
**Show in Files**. Launch only after a click. Escape/outside press closes the sheet;
apps launch the exact saved URI with Gio. Copy sets image/png bytes, and Files uses
FileManager1.ShowItems. Edit chooses the first installed desktop ID in order:
`com.github.PintaProject.Pinta`, `pinta`, `org.mypaint.MyPaint`, `mypaint`
(Pinta and MyPaint first at the user's request, 2026-11-12), `org.gnome.Drawing`,
`com.github.maoschanz.drawing`, `org.kde.kolourpaint`, `org.gimp.GIMP`, then the non-browser default PNG
handler, then the first non-browser PNG handler. Exclude apps advertising
`x-scheme-handler/http`, `x-scheme-handler/https` or desktop category `WebBrowser`.
Without a suitable handler, show “No image editor installed” in an Andromeda
snackbar. Thumbnail activation also edits. Successful app launches dismiss the shelf.
Delete moves the file to Trash; `DesktopSnackbar` offers Undo using the matching
`trash::orig-path` entry, newest deletion first, restoring without overwrite.

Entry starts with the image at the exact capture rectangle, with independent X/Y
scales and a center pivot. Use a clone of the loaded capture texture; never scale
the thumbnail's border or shadow. Two explicit frame timelines drive X/scale
(**234 ms**) and Y (**500 ms**), producing the curved fall into the bottom-start
corner. The action pill's translation from below runs on the Y timeline in
parallel, fully opaque. Its offset is `shelfHeight - actionContainer.top`, which
is the action viewport height in the bottom-anchored Andromeda layout. Hold the
pill and its shadow inside the shelf's own bounds throughout the rise. Resolve
the monitor's current work area so the shelf body stays above panel/taskbar struts;
release entry clipping only once the pill lands, preserving resting elevation.
Hold the initial frame through paint and begin clocks from an idle after paint. Inner
corner radius **0→12 dp** follows X/scale (**Andromeda choice**, retained from
Rev 3). At arrival, replace the clone with the cached image at its exact end
coordinates/scale, then fade in only the fixed border/background (and its shadow).
The border fade retains **300 ms** and uses fast_out_slow_in for consistency with
the rest of the entrance.

Preview, actions and flash use fast-out-slow-in, cubic Bézier **(0.4, 0, 0.2, 1)**.

Only the thumbnail owns the swipe, leaving the action scroller usable. Translation
follows the raw horizontal delta in either direction. Dismiss at **abs(distance) >
80 dp OR abs(velocity) > 0.8 dp/ms**, strictly; equality cancels. Cancellation returns
to zero in **300 ms** (desktop timing). Dismissal follows spec 83 B4 (spec 83 B4: animate translation to fully off the capture monitor in `dir`, clipped to that monitor, `alpha = 1 − fraction`, duration `|distance / velocity|` ms, accelerate-decelerate; velocity `dir × max(1.5, v × dir)` px/ms).
`getAdjustedVelocity` preserves the sign when **abs(v) ≥ 0.005**, with a minimum
**1.5 dp/ms**; null/tiny velocity defaults to **−1.5** on the left half of the display,
**+1.5** otherwise. Timeout and Close take this same default spring. A close
affordance appears on hover or keyboard focus. Pause the **6000 ms** inactivity timer
during entry, hover, focus, dragging, share chooser and pending actions; restart it
after interaction and cancel on dismissal. GNOME has no Android accessibility
timeout API; keyboard focus keeps the shelf open. Load images through
**St.TextureCache.load_file_async** (St 51), never GdkPixbuf/glycin. Round the small
image with `RoundedClip`, no CPU pixel edits or full-monitor offscreen effect.
No post-recording thumbnail is added.

## GNOME 51 mapping and Andromeda decisions

### Keep the stock engine and adapt its actors

All entries below refer to `GNOME`. CSS can change colors, padding, border/radius and
icon sizes; it cannot reorder nested actors, change layouts, create a popup, or add
selection/pixel-label logic.

| Element | Stock actor / method | Required implementation |
|---|---|---|
| Root / opening | `ScreenshotUI._init:1506`, `open:1999`, `_openingCoroutineInProgress`, stage BindConstraint, GrabHelper POPUP | Preserve frozen-stage capture, grab/action mode, `system-modal-opened`, stack order, coroutine guard and modal close semantics. Add an `andromeda-screen-capture` scope class. |
| Toolbar | `_primaryMonitorBin:1609`, `_panel:1617`, currently vertical and bottom-aligned | New horizontal container/layout at primary monitor top+36 dp; reparent stock controls into the order above. Preserve panel offscreen redirect AUTOMATIC_FOR_OPACITY. CSS alone cannot do this. |
| Capture type | `_shotCastContainer:1731`, `_shotButton:1738`, `_castButton:1753`; `_onShotButtonToggled:2243`, `_onCastButtonToggled:2259` | Reuse checked binding/signals; new icon+label children and connected-group CSS. Keep capability gating and stock cast/window-mode interaction. |
| Region modes | `_typeButtonContainer:1674`; `_selectionButton:1683`, `_screenButton:1698`, `_windowButton:1713`; `IconLabelButton` | Reorder Window/Partial/Fullscreen, visually hide old labels while preserving accessible names, replace icon children only as necessary. Keep `_onSelectionButtonToggled:2152`, `_onScreenButtonToggled:2183`, `_onWindowButtonToggled:2213`. |
| Shutter | `_captureButton:1772`; `_onCaptureButtonClicked:2313`, `_saveScreenshot:2327`, `_startScreencast:2393` | Reparent same button into contextual region/fullscreen action; replace circle child with icon+text, retain its single clicked handler. In window mode use selected clone + existing stock capture path; no invented Googlebook click timing. |
| Settings / pointer | `_showPointerButton:1795`, existing checked callback updates `_cursor` and window cursors | New settings button/popup; hide original pointer button visually and mirror its checked state in a “Show Pointer” row. **P continues to work**. Pointer state remains stock-owned. |
| Close | `_closeButton:1626`, panel-related position/align constraints, `_refreshButtonLayout:1920` | Reparent into trailing toolbar content; save/neutralise old constraints. Narrow guarded `_refreshButtonLayout` adapter while active; restore Meta button-layout behavior when off. Existing close callback remains. |
| Tooltips | Exported `Tooltip:74` | One shared owned tooltip capsule with 200 ms delay and the styling above, immediate exit dismissal, centered below the hovered button and below the full toolbar; convert stage to layer coordinates. Suppress stock open/close/show. Stock has 300 ms delay, 150 ms in/100 ms out EASE_OUT_QUAD; do not leave both tooltip sets active. Track/disconnect every connection and restore stock labels/tooltip state. |
| Region scrim/border | `_areaSelector:1604`; `UIAreaSelector._areaIndicator`; `UIAreaIndicator._topRect/_bottomRect/_leftRect/_rightRect/_selectionRect:145–252` | CSS gives surface 54% strips and primary 2 dp square border. Keep four-strip cutout; no full-monitor offscreen effect or blur. |
| Region furniture | `_topLeftHandle/_topRightHandle/_bottomLeftHandle/_bottomRightHandle:269–275`; `_updateSelectionRect:537` | Four new nonreactive small drawing actors for L strokes, new pill, contextual action. Observe stock drag state and cached `getGeometry()`; schedule visual sync outside allocation. |
| Window highlight | `_windowSelectors[]`, `_rebuildMonitorBins:1935`; `UIWindowSelector.capture:1186`; `UIWindowSelectorWindowContent._border:970`; `UIWindowSelectorWindow:1109` | Preserve stock arranged window clones, capture content, bounding/buffer-scale/cursor metadata, focus and selection. Add rounded 16 dp primary 32% fill within hovered/focused/checked clone bounds; no new visible title label. Keep accessible window/app names. |
| Fullscreen | `_screenSelectors[]:1963`, stock monitor constraint/selection logic | “Entire screen” means selected monitor. Preserve keyboard monitor navigation and primary initial selection; center contextual action on that monitor. |
| Screenshot shelf | Interactive `_saveScreenshot`, `screenshot-taken(Gio.File)` and `closed` | Guard the save context/generation; show the exact file only after close/unmap. Direct shortcuts keep stock results. |
| In-progress recording | `_screencastAreaIndicator:1570`, `notify::screencast-in-progress`, `stopScreencast:2465` | Retain stock area-indicator geometry and native stop indicator. Add owned timer/Stop chip described below; it calls the original stop endpoint, never owns a recorder. |

**Andromeda layout decisions.** Use the 64 dp top toolbar, group order and
contextual shutter. Desktop group buttons use 36 dp visual minimum, expanding with
text scaling, with 48 dp minimum input height where it fits inside 64 dp. Preserve
GNOME **partial recording**, despite Googlebook hiding Partial in recording mode;
keep Window disabled/unavailable for recording because stock `_startScreencast`
returns TODO for windows. Honor `_syncCastButton:1901` (service support,
SCREENSHOT_ONLY, session permission) and `_syncWindowButtonSensitivity:1910`.

The shutter tries center, then Top/Bottom/Right/Left placement, with both axes
clamped inside the selected monitor work area at 16 dp inset. Keep it reachable for
very small regions; if no exterior side fits, project onto a free side of the toolbar and clamp again.
Reject every candidate intersecting the toolbar expanded by **16 dp**, including the
inside candidate and clamped fallbacks. If the monitor has no space for the action,
hide its furniture (keyboard capture remains stock). Place area shutters directly
so an interpolation cannot cross the toolbar.
Fullscreen is the stock selected monitor, not a merged desktop image. Toolbar
collision opacity follows the toolbar rules above; during pointer drag its furniture must not steal
input. Global overlay keyboard bindings remain available.

**Andromeda input decisions.** Preserve stock area-selector hit zones, side crossing,
small selections, reset/preserved bounds and keyboard modifiers. Android's 48 dp
minimum, 24/48 dp resize bands and 50% initial rectangle are reference values, not new
GNOME capture restrictions. Stock resetArea uses primary-monitor middle quarter
(3/8..5/8), `resetArea:322–367`; a click expands 20×themeScale each side into 41×41
stage pixels at scale 1 (`stopDrag:600–632`). Stock CSS handle width feeds
`_handleSize` and `_computeCursorType:550–590`, which also uses 10×themeScale exterior
edge threshold. **Do not resize those stock input actors to 48 dp to draw the new
handles**: leave them transparent and draw nonreactive brackets separately. No new
visible edge handles.

Show pill only during stock DRAWING/RESIZING, not MOVING, using drag state/cursor
direction and `drag-started`/`drag-ended`; hide brackets during drag. Preserve pill
16×12 dp padding, 16 px Medium text and ASCII-x format. Add horizontal work-area
clamping as a desktop accessibility adaptation. Its numbers must match actual PNG
dimensions from the stock compositor. `_getSelectedGeometry(true):2287` applies
`_scale` before `captureScreenshot:2802` passes geometry **and scale** to
`Shell.Screenshot.composite_to_stream`; verify output rounding at fractional/mixed
scale instead of multiplying monitor scale independently.

Window selection deliberately keeps GNOME's spread clone layout. Original-position
Android task hit boxes/occlusion logic would require a separate window-picker
rewrite; CSS cannot supply them. Use the 16 dp/32% visual treatment on clones and
retain a visible stock focus outline/check where needed for accessibility; that
additional checked indication is an Andromeda adaptation. No app/title text metrics
exist in AppWindowBox to reproduce.

### Color, states, motion and icons

Map the named Material roles through `features/dynamicColor.js`, rather than
substituting the shade panel color for every surface. Its `ROLES` list includes
surfaceBright, error/onError and tertiaryFixed/onTertiaryFixed. The vendored
`lib/material-color-utilities/dynamiccolor/dynamic_scheme.js` provides their getters. Toolbar/pill/shelf/share sheet are surfaceBright; settings surfaceContainer;
scrim surface at 54%; group idle secondaryContainer/onSecondaryContainer, selected
secondary/onSecondary; shutter primary/onPrimary; window fill primary 32%; tooltip
tertiaryFixed/onTertiaryFixed; recording Stop error/onError. Retain neutral theme
fallback rules in `stylesheet.css` when dynamic color is disabled; geometry and
contrast must remain usable in both theme variants.

**Andromeda state decision.** Use the project’s **8% current-ink hover / 12% current-ink pressed**
layers, visible focus ring and insensitive appearance. Settings uses
secondary/onSecondary while its menu is open. Preserve connected inner-corner 8→4 pressed and full selected shape.
Settings/Close use onSurface 8%/12% state layers. Each button owns its fill and shape; the group itself has no slab background.

**Rev 2 St geometry:** assign first/middle/last/checked classes to individual
buttons, using physical left/right ends in RTL as well. At the 36 dp visual height,
outer radii are **18 dp**, inner radii **8 dp** (pressed **4 dp**); checked items
keep a full capsule even while pressed. Do not mix a 1000 dp outer radius with
8 dp inner corners: St scales all four radii together and flattens the inner ones.
Settings/Close stay centered at 40×40 dp within the toolbar, with 24 dp icons and
12 dp corners. The viewport uses horizontal `St.PolicyType.EXTERNAL` to retain
narrow-screen scrolling without painting the stock scrollbar handle under Settings.
Stock region-handle paint is fully transparent without changing its input dimensions;
owned DrawingAreas draw round-capped/joined L strokes and repaint on size/colour change.

Android elevation does not specify a CSS shadow. **Andromeda shadow decision:** use
`lib/softShadow.js` on bounded surfaces, with these explicit proposed layers
`{x, y, blur, alpha}`: toolbar `{0, 2, 6, 0.20}`, settings `{0, 3, 8, 0.20}`,
dimensions pill `{0, 4, 10, 0.20}`; screenshot thumbnail border, action pill and Share
chooser `{0, 4, 16, 0.18}`. Apply the action shadow to the scroll viewport so its
tail is not clipped. Shelf chips and thumbnail button explicitly clear inherited
St box shadows. Keep selector, scrim and window highlights free of blurred shadows
and backdrop blur. Use surfaceContainerHigh for the Stop popup with zero shadow.

Use `lib/spring.js` with `lib/motion.js` scaling/clocks for the 400/1 pre-capture spring.
Preserve stock root grab/open/close timing. Keep decoration motion out of the
recording and capture path. Ease the fullscreen shutter over **150 ms** with STANDARD
from `lib/motion.js`. Move the region shutter immediately to keep it clear of the
toolbar. Keep GNOME's sound once and use only the bounded flash for interactive shelf
entry. Respect `animation-scale`, GNOME enable-animations and power-saver inhibition
(spec 33).

Material icons were reverted on master. Use the original or themed assets below and
keep icon changes local to capture.

| Use | Material Symbols semantic name | Andromeda runtime choice / missing asset |
|---|---|---|
| Settings | `settings` | Existing `andromeda-settings-symbolic.svg` |
| Close | `close` | Existing `andromeda-cancel-symbolic.svg` or Adwaita `window-close-symbolic` |
| Screenshot | `photo_camera` filled/outlined | Adwaita `camera-photo-symbolic`; draw own `andromeda-capture-camera-symbolic.svg` only if filled/outline distinction needed |
| Record | `videocam` | Adwaita `camera-web-symbolic` or `media-record-symbolic` |
| Window | `desktop_windows` | **Draw** `andromeda-capture-window-symbolic.svg` |
| Partial | `screenshot_region` | **Draw** `andromeda-capture-region-symbolic.svg`; stock `screenshot-ui-area-symbolic` is fallback |
| Fullscreen | `fullscreen` | Adwaita `view-fullscreen-symbolic` |
| Device audio / mic | `volume_up`, `mic` | No active audio controls in GNOME adaptation; Adwaita audio/microphone icons if explanatory UI later needed |
| Stop | `stop` | Adwaita `media-playback-stop-symbolic` |

New SVGs are drawn independently from Material Symbols, following existing
Andromeda symbolic assets and the attribution already in `NOTICE`. L handles are
small programmatically drawn strokes, not copied assets. Do not add speculative
artwork beyond these required controls.

### Desktop settings, recording and capture results

**Settings decision:** new 20 dp-radius menu contains **Show Pointer**, bound to stock
`_showPointerButton.checked`; accessible name remains truthful, and **P** toggles the
same value. Keep settings available in screenshot-only mode because pointer capture
is still supported. Use the menu spacing, row minimum and anchor offset above. Omit Device audio
and Microphone: GNOME's calls expose `draw-cursor`, not audio capture. No custom
destination chooser. Existing stock Pictures/Screenshots and service video locations
remain authoritative; do not add a misleading save-path selector. Show Pointer is
the native GNOME capture option.

**Recording decision (Rev 4):** retain GNOME's immediate startup/service
behavior and area boundary; do not fake Android's 3-second countdown. Hide the stock
timer's container while the feature is enabled, keeping its timer/stop machinery
running so disable restores it with current state. Under the stock area indicator,
use four owned plain outside rectangles at surface 54% and a separate 2 dp primary
border; do not paint or clear the interior. Keep its stage parent, constraints,
visibility binding and capture exclusion intact. Hide and retain its original visual
children, restoring their visibility on disable. Pre-capture selection uses the same scrim values.
Add an owned top-bar timer chip in the user session, immediately before Quick
Settings. Proposed desktop geometry, because source chip radius/height was not
resolved: **40 dp height, 20 dp radius, 12 dp horizontal padding**, 20 dp icon and labelLarge
timer; secondary/onSecondary. GNOME's panel is on the primary monitor, so this chip
does not claim Android's per-recorded-display placement. Its popup follows **spec 30**: intrinsic width, centered beneath the timer chip,
**28 dp** surface corners, **6 dp** padding and one **48 dp** row. Override stock
menu minimum width on the popup and its content; no trailing empty pill. Retain
the **40 dp** error Stop button, **14 dp** horizontal padding and **4 dp** icon gap. Click
Stop calls `Main.screenshotUI.stopScreencast()` once. Native stop becomes visible if
the feature is disabled. Timer is monotonic elapsed service-progress time, not a
promise of frame-accurate encoded duration.

**Post-capture decision (Rev 4):** wrap interactive `_saveScreenshot` to
remember its capture rectangle/work area and generation. Observe `screenshot-taken`
for the exact saved file and queue owned shelf creation until stock close/unmap is
finished. Never show a shelf for a missing file, save failure, clipboard-only
lockdown or direct shortcut. Keep GNOME's save, clipboard and sound exactly once.
Tag each composite stream's bytes handoff to the synchronous lexical `_storeScreenshot`
so only that interactive result's notification is held, even with a concurrent direct
capture. Discard it when the shelf is created; otherwise release it through the original
source method (including clipboard-only, canceled/failed shelf and disable). Restore
all wrappers and unfinished stream methods on disable. New opens dispose owned results; async callbacks check
lifetime/cancellation. Do not wrap `_startScreencast`, `stopScreencast` or
`_showNotification` for a recording shelf. Timer/Stop keeps its stock endpoint.

### Stock behavior that must survive

| Flow | Invariant / source |
|---|---|
| Global bindings | Print opens UI, Shift+Print captures directly, Alt+Print captures window directly, Ctrl+Shift+Alt+R opens recording UI/stops active recording. Respect user-customised bindings; register no replacements. `ScreenshotUI._init:1833–1889`; installed `org.gnome.shell.gschema.xml:291–304` defaults. |
| Overlay keyboard | Return/Space/Ctrl+C capture; S partial, C monitor, W window when reactive, V type toggle when recording reactive, P pointer, R reset. Preserve arrow monitor/window navigation and Ctrl/Shift/Alt arrow resize/move combinations, stock 1 px Ctrl/5 px ordinary increments and Shift monitor-sized increments. Escape/ungrab closes. `ScreenshotUI` binding pool `1253–1503`, `_getIncrement:2580`, `UIAreaSelector` keyboard handlers. |
| Saving / clipboard | `_saveScreenshot:2327` → `captureScreenshot:2802` → lexical `_storeScreenshot:2630`. Clipboard image/png happens first, including when disk saving is disabled/fails. Keep XDG Pictures (or home fallback), localized Screenshots directory, localized timestamp names, collision suffixes, directory creation, no overwrite and recent-file update. Default English path is `~/Pictures/Screenshots`. Honor `org.gnome.desktop.lockdown disable-save-to-disk`. |
| Notification / sound | Direct shortcuts and results without a shelf keep stock Screen Capture source/screenshooter-symbolic, “Screenshot Captured”, clipboard body, Show in Files and default viewer activation. Interactive screenshots show only the shelf. Preserve capture sound and clipboard copy once. `_storeScreenshot`, `getScreenshotNotificationSource:36`, `captureScreenshot:2802`. |
| Screencast | Preserve ScreencastAsync/ScreencastAreaAsync, draw-cursor, capability gates, max-two startup retries, progress/property ordering, area-boundary geometry and `close(true)` before frames. The owned chip replaces the native timer's visible container while enabled; stock's capture-excluded outside shade uses RegionBox values. Keep localized `Screencasts/Screencast From %d %t` template and the service-returned paths. `_startScreencast:2393`, `stopScreencast:2465`, `_screencastFailed:2490`, `_showNotification:2522`. |
| Portal / modes | `ScreenshotService.InteractiveScreenshotAsync:3089` connects saved-file URI and closed/cancelled, then opens SCREENSHOT_ONLY. Preserve signal ordering, service permissions and result/cancel flow. Do not add capture permissions on lock/GDM. |
| Quick Settings | `features/quickSettings.js:522–551` closes menu without animation, then `Main.screenshotUI.open()`, hidden locked/greeter. Keep this route; no second capture tool. |

### Text capture (Rev 12)

Andromeda decision, user-chosen 2026-11-12 over selectable on-screen text and a shelf
chip; **superseded in part by Rev 13** (the user then asked for selectable text). Andromeda adds OCR to the capture workflow.

| Item | Rule |
|---|---|
| Engine | `tesseract` CLI, found once per `enable()` with `GLib.find_program_in_path('tesseract')`. Run `['tesseract', 'stdin', 'stdout']` (default page segmentation and language, English here) through `Gio.Subprocess` with `STDIN_PIPE \| STDOUT_PIPE \| STDERR_SILENCE`, feeding the PNG bytes from `communicate_async`. No temporary files; nothing leaves the machine. |
| Availability | Text button exists only when Tesseract was found **and** the UI was not opened as `SCREENSHOT_ONLY` (`ui._currentMode !== 2`, the portal flow, which must return a file). Missing Tesseract hides the button; it never shows an error. |
| Toolbar | Order **Record · Screenshot · Text** in the connected type group. Text is an owned `St.Button` toggle with the `andromeda-capture-toggle` style, icon + label **Text**, accessible name and tooltip **Copy text**. When screencasts are unsupported, the group still shows **Screenshot · Text** (Record hidden), so the user can switch back; first/middle/last classes follow the visible buttons. With Text unavailable the group behaves exactly as before. |
| State | Feature-owned `textMode`, reset to off on every `open()`. Checking Text keeps stock `_shotButton.checked = true` underneath (stock is in screenshot type) and paints Screenshot unchecked, Text checked. Clicking Screenshot or Record, or stock `V` turning recording on, clears it. **T** (no modifier) toggles Text while the overlay is open and Text is available; it must not shadow any stock binding (stock uses S C W V P R, Return, Space, Ctrl+C). |
| Region names | With Text checked, region buttons are named **Copy text from window / Copy text from selected area / Copy text from entire screen**, and the shutter shows the same text with the `edit-copy-symbolic` icon. Window mode is allowed (stock window texture). |
| Icon | Draw `icons/andromeda-capture-text-symbolic.svg` independently (semantic Material `text_fields` / `document_scanner`: a T inside four corner brackets), 16×16 symbolic like the other capture glyphs; Adwaita `insert-text-symbolic` is the fallback if drawing is skipped. |
| Capture | Wrap the instance's `_onCaptureButtonClicked` (both the shutter and stock `_activate` call it through `this`). With Text on: take texture/geometry/scale exactly as stock `_saveScreenshot` (selection/screen: `_stageScreenshot` content, `_getSelectedGeometry(true)`, `_scale`; window: checked window's `windowContent`, `null` geometry, `bufferScale`) with **no cursor**, and call the **unpatched** `Shell.Screenshot.composite_to_stream` into a `Gio.MemoryOutputStream`, so the feature's stream/notification/shelf tagging never sees it. Then `ui.close()`. Never call `captureScreenshot`, `_saveScreenshot` or emit `screenshot-taken`. Text off: the original method, unchanged. |
| Recognition | Starts after close. One job at a time: a new text capture or `disable()` cancels the previous job's `Gio.Cancellable` and `force_exit()`s its process. Timeout **15 s** (tracked GLib source) → treated as failure. All callbacks check the feature generation before touching the clipboard or UI. |
| Text clean-up | Pure `cleanOcrText(text)` in `lib/screenCapture.js`: drop form feeds and `\r`, trim each line's trailing spaces, drop lines with no letter or digit (`/[\p{L}\p{N}]/u`), collapse 3+ newlines to one blank line, trim the whole. |
| Result | Non-empty → `St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, text)` and snackbar **Text copied**. Empty → **No text found**. Process error, non-zero exit or timeout → **Couldn't read text** (log the error once). Snackbar via existing `showCaptureSnackbar(feature, text, area)` with no action, on the capture monitor's work area. |
| Limits | Tesseract reads UI text on solid backgrounds well (desktop widget, top bar and window text verified from real screenshots at 1.667); light text over busy photos often comes back empty. Accept that; no image preprocessing in the Shell process. |
| Packaging | `packaging/andromeda.spec`: `Recommends: tesseract tesseract-langpack-eng` (not Requires). |
| Lifetime | Feature is user-mode only, so lock disables it and cancels any job before the clipboard is written. Restore the `_onCaptureButtonClicked` patch, Text button, key handler and model state on disable like the other wrappers. |

Tests: `tools/screen-capture-test.js` covers `toolbarModel` with the Text item
(available/unavailable, recording unsupported, portal mode, names per region),
`cleanOcrText`, and the capture path with a stub subprocess (copied, empty, error,
timeout, canceled by disable, no `screenshot-taken`/sound/notification).

### Text selection (Rev 13)

Supersedes the Rev 12 rows **Region names**, **Capture**, **Recognition** and **Result**.
Model: Android/Lens text selection on a frozen screenshot. Andromeda decision.

| Item | Rule |
|---|---|
| Entering Text | Checking Text (button or **T**) hides the stock region selectors (window/partial/fullscreen group), the selection rectangle, its handles, the size pill, window selectors and the shutter placement next to the region, and shows the **text layer** over every monitor's part of `ui._stageScreenshot`. Unchecking restores the previous region mode exactly (checked button, selection geometry). The stock shade over the whole frozen screen stays at its normal opacity; nothing is un-dimmed. |
| Recognition | Once per `open()`, on first entering Text, per monitor: composite that monitor's rect of `_stageScreenshot` (no cursor, `_scale`, the unpatched `composite_to_stream`, as Rev 12) and run `['tesseract', 'stdin', 'stdout', 'tsv']` (one process at a time, monitors in index order, each with Rev 12's 15 s timeout). Results are cached for this open; toggling Text off/on reuses them. `close()`, `disable()`, a new `open()` or the generation changing cancels the job (`Gio.Cancellable` + `force_exit`) and drops the cache. |
| Parsing | Pure `parseOcrTsv(tsv, scale, originX, originY)` in `lib/screenCapture.js`: keep level-5 rows with non-empty trimmed text and `conf >= 0`; convert boxes from physical texture pixels to stage logical coordinates (divide by scale, add monitor origin). Return words in TSV order with `{text, x, y, width, height, block, par, line}` where `line` is a key unique across blocks (`block.par.line`). Reading order = TSV order, monitors in index order. |
| Busy state | While a monitor is being read, the shutter is insensitive and reads **Finding text…** with `view-refresh-symbolic` turning once per 1.1 s (linear, repeating; static under reduced motion). **No scan line or other overlay** over the screen: a scan beam was built and removed at the user's request (2026-11-12). Selection works on a monitor as soon as its words are in. |
| Word wash | When a monitor's words arrive, every word box gets a faint wash (white at 14% in dark, primary at 12% in light; box padded 2 dp, radius 3 dp) fading in over 180 ms, so the user sees what can be selected. No words on any monitor → snackbar-style inline message **No text found** in place of the shutter label; the shutter stays insensitive. Errors → **Couldn't read text** (log once). |
| Pointer | Over a word box (padded 4 dp) the cursor is the text I-beam (`Meta.Cursor.TEXT`), elsewhere the stock default. **Press** on or within 24 dp of a word sets anchor = nearest word (distance to padded box; ties → earlier word); press farther from any word clears the selection. **Drag**: focus = the word nearest the pointer, with line preference: if the pointer is inside a line's vertical band (its words' union box) pick the nearest word on that line, else the nearest word overall. Selection = all words between anchor and focus in reading order, inclusive. Selection updates on motion, at most once per frame (coalesce in a Meta later). **Double-click** selects the word's line; **triple-click** its paragraph (same `block.par`). **Click** without drag on a word selects that word. |
| Paint | Selected words on the same `line` are painted as one rounded rect from the first to the last selected word's box on that line (radius 4 dp, vertical padding 2 dp), primary at 40% (dark) / primary at 30% (light), over the frozen screen under the toolbar. Two small round handles (12 dp, primary, solid) sit at the start's bottom-left and the end's bottom-right; dragging a handle moves that end (same nearest-word rule). Use plain St widgets or one `St.DrawingArea` per monitor redrawn only when the selection changes; no `box-shadow` (AGENTS.md CPU blur). |
| Shutter | Label **Copy text** with `edit-copy-symbolic`; with no selection it reads **Copy all text** and copies every word. Return, Space, Ctrl+C and the shutter do the same. **Ctrl+A** selects all words. Text is assembled from the chosen words: space-joined within a line, `\n` between lines, a blank line between paragraphs/blocks and between monitors, then `cleanOcrText`. Copying closes the UI and shows snackbar **Text copied** on the work area of the monitor that holds the selection's first word (or the primary monitor for Copy all). |
| Keys | Escape: clears a non-empty selection first; with none, stock close. **T** toggles Text as in Rev 12. Arrow keys do nothing in Text mode (stock moves the selection rect; block them while Text is on). |
| Leaving | Switching to Screenshot or Record (button, S/V, stock keys) hides the text layer and keeps the cache; stock region mode returns as it was. |
| Never | No file, no `screenshot-taken`, no sound, no shelf, no notification, no image on the clipboard; no text leaves the machine. Window mode does not exist in Text. |
| Lifetime | The text layer is a feature-owned actor added to `ui` above `_stageScreenshot` and below the toolbar/panel, created on first entering Text and destroyed on `close()` and `disable()`. All signals via `connectObject`; Meta laters and GLib sources tracked and removed. Never relayout from allocation signals. |

Tests (`tools/screen-capture-test.js`): `parseOcrTsv` (scale 1, 1.667, 2; negative monitor
origin; empty words, conf -1 rows dropped; line keys across blocks), the selection model
as a pure function (`selectWords(words, anchor, focus)`, nearest-word with line
preference, double/triple click, Ctrl+A, handle drag), text assembly (lines, paragraphs,
monitors), the toolbar model in Text (region group hidden, labels Copy text / Copy all
text / Finding text…), the job lifecycle with a stub subprocess (cached across Text
toggles, canceled by close/disable/new open, timeout, error, no text), and Escape
clearing selection before closing. Remove the Rev 12 capture-then-copy tests that no
longer apply.

Nested check (user rule, 2026-11-12): `tools/text-paste-demo/run.sh [OUTDIR]` makes three
different selections with the real pointer and keyboard (drag + Ctrl+C, triple click + Copy
text, double click + Return), pastes each with Ctrl+V into one of two GTK documents and
compares both documents with the expected text; exit status 0 only when both match.

## Implementation

The adapter is implemented in these files; Rev 3 restores the interactive screenshot shelf.

| File | Responsibility |
|---|---|
| `features/screenCapture.js` | `ScreenCaptureFeature` adapter; registered custom GObject widgets for toolbar furniture, L handles/pill, settings menu and timer chip. Own all signals, sources, asynchronous work and wrappers. Constructors only store state; work begins in enable. |
| `features/screenCaptureShelf.js` | Restored classic shelf, TextureCache thumbnail, bounded flash/entry, bidirectional swipe, hover close, paused timeout, Share grid, Edit, Trash and DesktopSnackbar Undo. Own all actors, async calls, timers, focus groups and filters; dispose with the feature. |
| `lib/screenCapture.js` | Pure placement/collision, editor selection and dismissal policy; unit tests include toolbar obstacles, negative monitor origins and scaled geometry. |
| `extension.js` | Register feature id `screen-capture`, class `ScreenCaptureFeature`, modes **`['user']`**. Add `_featureKey` special case mapping to **`screen-capture-redesign`**: current default `${name}-enabled` is wrong for this requested key. Retire decoration on lock; native recording/stop continues. |
| `schemas/org.gnome.shell.extensions.andromeda.gschema.xml` | Add **`screen-capture-redesign`**, type **b**, default **true**, summary “Googlebook screen capture”. This is an always-on design feature with a debug key; **no preferences row**, explicitly following this request and README simpler-preferences policy. |
| `stylesheet.css` | Scoped static geometry, connected group shapes, focus/disabled treatment and neutral fallbacks. No global screenshot-selector changes that survive feature disable. |
| `features/dynamicColor.js` | Add tertiaryFixed/onTertiaryFixed to extracted roles (vendored scheme getters already exist), scoped screenshot role rules and neutral theme fallbacks in stylesheet.css. Prevent stock shutter hover/circle rules and kept-dark recoloring from fighting the new surface roles. Existing `KEPT_DARK_SELECTOR`/`lightSurfaceRules:744–856` stay as fallback for the stock UI when this feature is off. Do not remove unrelated rules. |
| `features/quickSettings.js` | Keep existing open path; only touch if an integration fix is demonstrated. No independent screenshot/save command. |
| `icons/andromeda-capture-*-symbolic.svg`, `NOTICE` if needed | Independently drawn missing Window/Partial glyphs and optional camera variants; preserve attribution. No global Material theme or recovery art. |
| `tools/probe/probe-ext/screenCapture.js` | Screen-capture steps, visual assertions, stock-result checks, success/failure fixtures and screenshots; routed by the probe extension. |
| `tools/capture-demo/` / `tools/nested.sh` | Explicit isolated walkthrough, sample window and safe scheduled `Main.screenshotUI.open()` call. Reuse existing private bus/settings setup; wait for painted frames between steps. |

Keep metadata UUID `andromeda@kent`, Shell 51 support, schema id and existing extension
session modes unchanged. The feature itself is user-only because this design must
not expand screenshot capability on lock/login. No `prefs.js`/`prefsPages.js` row.

### Lifetime and St constraints

Before adapting, record exact original parents and child indices, child actors,
inline styles/classes, visibility/alignment/orientation/constraints, accessible label
state and every patched method. Structural work waits until the stock UI/popup is
closed and unmapped, using a tracked Meta later/GLib idle; never reparent stock actors
inside map/unmap or during popup unmapping. Make open/close/disable interleavings
idempotent and guard async generations.

Every override first checks feature enabled; if off, call the saved original with
the original receiver/arguments. Stock construction binds callbacks, so restoring
the property alone does not neutralize a previously bound override. Calls while off
must work. Keep a single stock capture/close handler; never connect duplicate saves.

Disable marks off first, disconnects `connectObject`/tracked signals, cancels every
GLib source, Meta later and transition, closes owned menus,
restores stock methods and all reparented actors **before destroying owned parents**,
then destroys only owned actors. Never call methods on children disposed with a
parent; never destroy stock actors. Remove timer chip without stopping a recording.
Restore tooltip behavior, close-button constraints and original color treatment.

Use GJS ES modules and GNOME APIs, `GLib.timeout_add`/idle and Gio, never browser
timers/fetch. Custom widgets use `GObject.registerClass`. St CSS has no grid/flex/
variables and takes one unquoted font family or inherit; use inherited shell font.
`St.BoxLayout` takes `orientation`, not `vertical`; use plain St.Widget for a custom
layout_manager. Apply margins through matching CSS/inline set_style, not fragile JS
margin assignments. Allocation/notify::width handlers must not size/restyle actors;
cache geometry and defer work, never force relayout with get_allocation_box in a
later. Hidden inert containers get persistent Atk.HORIZONTAL state. If event filters
are needed, `Clutter.Event.add_filter(null, ...)`, never global.stage. Do not set
`-arrow-background-color` on BoxPointer. These constraints come from `AGENTS.md`.

## Validation and nested demo

Rev 4 checks (prior round): `tools/lint.sh`, `gjs -m tools/screen-capture-test.js`,
`gjs -m tools/desks-windows-test.js` and schema strict validation all passed
(cached ESLint 9.17, **212 capture / 109 desks-windows checks**). No probes are to
be run for this revision. Rev 5 checks passed: `tools/lint.sh` (cached ESLint
9.17.0), `gjs -m tools/screen-capture-test.js` (**261 checks**); tests cover independent axes/action rise,
first-frame hold and motion scaling, flash/reduced motion, border reveal,
spring velocity/alpha, and rapid tooltip hover changes. Rev 6 checks passed:
`tools/lint.sh` (cached ESLint) and `gjs -m tools/screen-capture-test.js`
(**272 checks**), including first-frame/rise clipping, live taskbar struts, RTL
placement and the recording cutout's paint channels. Rev 7 checks pass:
`tools/lint.sh` (cached ESLint 9.17.0), `gjs -m tools/screen-capture-test.js`
(**325 checks**), `gjs -m tools/lock-login-test.js` and `gjs -m tools/qs-edit-test.js`.
New coverage includes disjoint recording shades, geometry updates and stock-child
restoration, invalid/absent monitor indices, disposed tray/bin timeout callbacks and
bound callback fallback after disable. No probes or nested shell were run.
Rev 8 checks pass: `tools/lint.sh` with cached ESLint 9.17.0 and
`gjs -m tools/screen-capture-test.js` (**388 checks**), including destroyed stock
actors/labels/parents, stale hover/idle callbacks, current capsule radius across
text/scale changes, browser filtering, missing-editor snackbar, successful/failed
app launches, and per-step demo recovery. No probes or nested shell were run.
`node tools/shade-reveal-test.js` also passes after the shared shadow geometry change.
The existing probe/demo are updated for future explicit
compositor testing; their presence does not establish runtime success. The supplied
nested-shell screenshot establishes the visual defects, not the corrected result.
Future probe success requires `extension: state=1 error=`, every step, `DONE`, no
`JS ERROR` or `CRITICAL`.

| Test group | Required evidence |
|---|---|
| Geometry / theme | Light/dark, dynamic color off/on, scale 1/fractional/2, text scaling; control order, top 36/height 64, selected/hover/press/focus/disabled, contextual shutter, tooltip 200 ms and settings 20 dp. Include narrow monitor and RTL. |
| Region | Draw, move, each corner/edge, crossed sides, very small region, bounds, reset, saved bounds. Confirm stock hit zones unchanged, L geometry, pill only draw/resize, monitor clamps, actual saved PNG dimensions matching pill at mixed/fractional scales. |
| Window / monitor | Multiple windows, different buffer scales, cursor on/off, keyboard selection; preserve clone layout and captured content. Every monitor/fullscreen choice and topology change must keep stock close/reset behavior. |
| Keyboard / routes | Print, Shift+Print, Alt+Print, recording shortcut, overlay S/C/W/V/P/R, Enter/Space/Ctrl+C/Escape, all arrow modifiers. Quick Settings and interactive SCREENSHOT_ONLY service flow; unsupported recording/window states stay gated. |
| Screenshot result | Exactly one stock PNG/save/clipboard copy/sound; interactive shelf replaces its notification. Clipboard-only lockdown with isolated settings; save/shelf failure and disable restore stock notification; no overlay chrome in PNG. Direct shortcuts retain stock results, including concurrent saves. |
| Recording | Screen/area start, pointer state, stop from native and new chip, repeated hotkey, stock success notification and exact saved path. Surface 54% outside shade and clear interior must stay out of the encoded video. Require a new path for each demo recording and list actual parent directories/files/sizes. Keep native startup retries/failure, service crash/out-of-space and Stop failure handling. No new audio claims or fake countdown. |
| Lifetime | Repeated opens/closes; disable/reenable while open, dragging, tooltip/menu open, closing and recording. Confirm original parent/order/constraints/styles/methods restored, no stale actor/source/signal, native recording stop still works. Lock and GDM create no new capture UI. |

Use the probe's isolated settings/memory fixtures; **never run gsettings for the test
shell** or write the user's dconf. Use screenshots for region idle/drag/pill,
fullscreen/window, settings, each button state, recording chip/Stop and stock capture results, shelf entry/actions, Share grid and left swipe dismissal.
Future compositor commands (not run for Rev 5):

```sh
PROBE_MODE=screen-capture tools/probe/runprobe.sh /tmp/andromeda-screen-capture
tools/nested.sh --plain --light
tools/nested.sh --plain --dark
```

For the nested demonstration, start the existing isolated shell, open sample windows,
hide overview and wait for its grab to release. From a one-shot GLib idle in the
probe/demo extension after readiness, run `Main.screenshotUI.open().catch(logError)`.
Demonstrate partial draw/resize/move, fullscreen and window selection, settings,
hover a toolbar button for 300 ms with the virtual pointer and save
`01a-toolbar-tooltip.png`. Capture a region with only the shelf, save entry frames
`07a`–`07e` at approximately 0/120/234/400/600 source ms and the settled action pill,
open/screenshot Share, then drag the thumbnail left and screenshot the
dismissal. Take a second region screenshot and test Edit last: wait for a new app
window, screenshot it, check shelf dismissal, then close the app. Log a SKIP with
the reason for each failed step and continue with the remaining steps. Make brief
area/fullscreen recordings even after earlier step failures, requiring a NEW path different
from the preceding recording before checking the file. List the actual saved-path directories
with byte sizes at completion or failure. Every demo step logs its start/completion
and every skipped screenshot logs a reason; force Screenshot mode before Window and
require `02-window.png` with valid captured content. Every step waits for a painted frame. Add no permanent
host setting or automatic real capture on extension enable. Clean up fixture windows and timers.
The user tests the actual Wayland session by logging out and in; never suggest
Alt+F 2→r. README's GDM-install hold remains in force; do not run/suggest GDM configure.

## Implementation gates

Use GNOME's window-picker input behavior and the work-area and toolbar clearance
rules above. Toolbar width comes from the controls' preferred sizes. Use the desktop
hover/pressed layers, shadows and tooltip sizing specified above.

Before implementation is accepted, verify the pill/output-pixel conversion with the
actual GNOME 51 compositor, menu/tooltip grab handoff, stock bound-method fallbacks
and stock screenshot/recording results. Post-recording shelves, audio capture, arbitrary
destination, tab/window recording, scroll capture, the native Android Sharesheet/editor/Pearl and Android live-position window picking are outside
this implementation. The nearest supported desktop behaviors are specified above.

## Key decisions

- Use the top capsule/order and separate contextual primary shutter;
  reproduce Material roles, connected shapes, region L grips and transient pill.
- Retain GNOME input/keyboard/capture machinery, small regions, spread window picker,
  area recording, saving paths and initial clipboard copy; retain notifications for results without a shelf.
- Settings exposes the real GNOME pointer toggle; audio/destination controls are not
  offered. Recording keeps native startup/stop and notifications, adding a timer/Stop
  surface.
- Rev 3 restores the interactive screenshot shelf at the user’s request: capture-rect
  entry to bottom-start, Share/Edit/Delete, left swipe and 6-second paused timeout.
  Direct shortcuts and recording retain stock results. Save/clipboard continue through
  GNOME; Rev 4 suppresses the interactive notification exactly when its shelf is shown.
- Add user-only `screen-capture-redesign` boolean default true with no prefs row;
  restore every stock actor/method/state on disable and use bounded soft shadows.

Rev 7 note (2026-11-12, user): the recording timer chip is the first (left-most) item of the
panel's right box, away from the battery ("on the right side of the top bar, but the very last one
(not on the battery side)"). The right box is anchored to the screen edge, so its appearing or
disappearing never moves the other status icons.

Rev 14 note (2026-11-13, user): "let's clean up the end recording button". The Stop popup's
frame was uneven (6 dp at the sides, 10 dp above and below, since the 48 dp row was taller than
the 40 dp button) and carried a soft shadow. The user chose the Stop popup dimensions above: the surface is a 64 dp capsule (radius 32) with an even 12 dp ring around the 40 dp
Stop button (row 40 dp, content padding 12), and no shadow (24 dp tonal elevation only, never a
CSS or soft shadow). Colors are unchanged (surfaceContainerHigh around error/onError).

Rev 18 note (2026-11-21, user): "when activating screenshot UI through the keyboard, if you're
trying to screen record any of the top bar menus, the drop down ... gets dismissed. They should
stay open." Stock `ScreenshotUI.open()` emits `Main.layoutManager` `system-modal-opened`, and every
open `PopupMenu` closes on it. Now:
- Opening the screenshot UI (any keybinding or caller: Print, Shift+Print, the screencast
  shortcut) while a top-bar menu is open (`Main.panel.menuManager.activeMenu`: Quick Settings, the
  notification tray, system tray menus, the desk label drop-down and the rest) leaves that menu
  open. Other system modals (end-session dialog, polkit, etc.) still close menus, and other
  `system-modal-opened` listeners (quick switch, startup chrome) still get the signal.
- The screenshot UI stays above the menu and owns input while it is up (Escape closes the
  screenshot UI only). When it closes (cancel, a screenshot, or a recording starting) the menu is
  still open and works again: pointer, keyboard focus inside it, Escape closes it.
- While recording, the open menu stays live and recordable; it closes the usual ways (outside
  click, Escape, the bar's stop chip). Nothing changes when no menu is open.
- disable() restores everything; a menu opened after the feature is off closes as stock does.
- Probe: open Quick Settings and the notification tray in turn, open the screenshot UI in
  screenshot and screencast modes, check the menu `isOpen` while it is up and after it closes,
  then Escape closes the menu; with the end-session dialog the menu still closes.

## Rev — Close the screenshot shelf safely before its first frame (2026-12-07)

Measuring the shelf or Share chooser directly allowed a move or restyle to queue duplicate shallow
relayouts. Disabling immediately could leave Mutter allocating the destroyed shelf offstage.
Placement now measures through the layout manager and theme node. Disposal clears focus, hides both
actors and drains queued layout while they still belong to the stage.

## Rev — Edit opens Gradia (2026-12-15, user request)

Edit and the thumbnail open the first installed `EDITOR_IDS` app. Those were general paint apps; with none installed,
Edit opened an image viewer, which can't draw. The user approved adding Gradia (GNOME Circle, made for screenshots).
- **Order.** `be.alexandervanhee.gradia` comes first, before Pinta. The rest of the order and the fallbacks stay.
- **Launch.** Gradia 1.14.0 is D-Bus activatable, but its `do_open()` throws and no window opens (its issues 382 and
  406, open fix 385). `launchInfo()` in `lib/gradia.js` copies its desktop entry with `DBusActivatable=false`, so Gio
  runs the Exec line, which works in Flatpak for files inside and outside its sandbox (tested 2026-12-15). Edit and
  the Share chooser both launch through it. Remove it once a fixed Gradia is released.
- **Offer.** When Edit finds no app or only an image viewer (`Viewer` in its categories), a snackbar says “Install Gradia
  to draw on screenshots” with **Open store** (`appstream://be.alexandervanhee.gradia`). It shows once ever (key
  `capture-gradia-offered`, no prefs row) and only if an app handles `appstream:` links. The viewer still opens. With no
  app at all, it replaces “No image editor installed” that one time.
- The offer hides in fullscreen. While the screenshot's monitor is in fullscreen it isn't shown or counted as shown.
- `DesktopSnackbar` takes an `actionLabel` (default “Undo”) and `wrap`: the text wraps and the bar grows with Large Text
  (always on for persistent bars). The offer uses it.
- Opening the screenshot UI removes any capture snackbar first, so it can't appear in the next screenshot. A queued
  shelf action does nothing once the shelf is gone.
- Andromeda never installs Gradia, and Gradia's own look and save behavior are left alone.

## Rev — Glint in the capture toolbar (2026-12-15, user request)

"Glint should be a clickable item in the screen capture mode." Supersedes spec 13 Rev L's removal of the button from GNOME's
old screenshot bar.
- **Button.** A **Glint** pill between the Record / Screenshot / Text group and Close. It is an action, not a capture type, so
  it has its own group (`andromeda-capture-group glint`, 8 px before it), is never checked, and is always a full capsule.
  Icon `magic-pointer-cursor-symbolic.svg` (the top bar's) at 20 px, label "Glint", accessible name and tooltip "Open Glint".
  Colors and states are `andromeda-capture-toggle`'s.
- **Click.** The capture UI closes with its normal fade and takes no screenshot. Glint opens on `closed`, because it captures
  the stage and would otherwise capture the toolbar. Opening the capture UI again during the fade,
  or a forced close (lock, display change), cancels it. Enter and Space work on the focused button in Text mode too.
- **Hidden** while Glint is off, when an app asked for the screenshot (`SCREENSHOT_ONLY`), and while the primary monitor is in
  fullscreen, where Glint doesn't open.
- The selected area or window isn't passed on, because GNOME always preselects an area. Glint opens as it does from the top bar,
  with a saved draft if there is one.
- **Known limits (2026-12-15).** Moving the pointer onto another monitor that is in fullscreen during the 200 ms fade closes
  the capture UI without opening Glint. If Glint is turned off or an app goes fullscreen while the capture UI is already open,
  the button stays until the toolbar's next update, and clicking it then only closes the capture UI.
  Tab doesn't reach the button: like GNOME's, the capture UI has no Tab navigation, and Glint has its own shortcut. The gap
  isn't mirrored in right-to-left layouts, and the capsule's corners can look off at very large text. The probe assumes that
  Glint and animations are on, and its Text mode case repeats the Screenshot one without Tesseract.

## *Rev 2026-12-16* Window screenshots keep the window's position
The preview of a window screenshot computed its size and entry from nothing: spreading a `Mtk.Rectangle` gives an empty object, so each
window save logged CRITICALs about NaN sizes (since 2026-11-12). The four values are now copied by name.

## *Rev 2026-12-16b* Markup before the shot (user picked mockup A)
Mark up a screenshot while the capture UI is open, then take it. The file, the clipboard, the shelf preview and Edit (Gradia) all get the
marked picture. Mockup A: https://claude.ai/artifact/JqZXTSQk4MqKUJMt15hd3e. The save path was measured in a spike
(`spike/36-markup-save-path`, never merged). No settings key: Markup is part of the capture UI.

**Scope.** Pen, arrow, box, redact, four colors, undo. Not included: text, highlighter, blur, moving or resizing a mark, redo, crop.
Screenshots only: there is no Markup for Record or Text.

### Markup button
- An `andromeda-capture-toggle` in `_layer`, with radius 18 px on all corners (class `markup`), icon `document-edit-symbolic` 20 px, label and
  accessible name `Markup`, and a tooltip through `_tooltip()`.
- It sits 8 px right of the shutter. Place both as one block: pass `{width: shutter.width + 8 * s + markup.width, height: the larger}` to
  `shutterPlacement` / `windowShutterPlacement` / the screen-mode `clampPosition`. The shutter goes to the block's x, Markup to
  `x + shutter.width + 8 * s`. Both move with the same ease or jump.
- Visible exactly when the shutter is placed and Screenshot is the type: not in Text, Record, during an area drag or with no window selected.
  It also shows when an app asked for the screenshot (`_currentMode === 2`), because that uses the same save path.

### Markup mode (`_markup` true)
- The toolbar shows, in order: Back, tools, colors, Undo, shutter. Settings, region, type, Glint and Close are hidden. No motion on the
  swap, as in Text mode. The Markup button and size pill hide, and so does a tooltip that is open. Back, the tools, the colors and Undo have tooltips through
  `_tooltip()`, hidden during a stroke; the selection border and grips stay as they were.
- **Back** `andromeda-capture-icon-button`, own glyph 24 px, name `Back to capture modes`.
- **Tools** group (`andromeda-capture-group markup-tools`, margin-left 8 px): icon-only `andromeda-capture-toggle`s `Pen`, `Arrow`, `Box`, `Redact`, 20 px
  icons, joined by `_syncGroups()` like the others. Exactly one is checked.
- **Colors** (margin-left 12 px): four 36x36 px buttons. Inside each, a ring 28x28 px outside (24 px content, 2 px border, radius 14 px, on-surface color when
  checked, else transparent) with an 18x18 px dot (radius 9 px, 1 px inset border `rgba(128,128,128,0.6)`). `Red` #e53935, `Yellow` #fdd835,
  `Blue` #1e88e5, `White` #ffffff. While Redact is the tool the colors are insensitive at 0.38 opacity (`dimWhenInsensitive`).
- **Undo** `andromeda-capture-icon-button` (margin-left 8 px), `edit-undo-symbolic` 20 px, removes the newest mark of the current target; insensitive at 0.38
  with none. If it had key focus when it became insensitive, focus moves to the checked tool.
- **Shutter** the stock capture button, moved into the toolbar (margin-left 16 px) as Text mode does, label and name `Take screenshot`.
- Defaults: Arrow and Red. The last tool and color stay for later captures until the extension is disabled.
- Icons are new files in `icons/`, 24x24 viewBox, fill `#bebebe`, even-odd:
  `andromeda-markup-arrow-symbolic` `M7 5h12v12h-2V8.4L6.4 19 5 17.6 15.6 7H7z`;
  `andromeda-markup-box-symbolic` `M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zm0 2v12h14V6z`;
  `andromeda-markup-redact-symbolic` `M3 4h18v2H3zM3 9h18v6H3zM3 18h11v2H3z`;
  `andromeda-markup-back-symbolic` `M20 11H7.8l5.6-5.6L12 4l-8 8 8 8 1.4-1.4L7.8 13H20z`.

### Targets and marks
- A mark is `{tool, color, points, target}`. `points` are stage coordinates (logical px). `target` is `null` for the frozen screen, shared by
  Area and Entire screen, or the stock window selector actor for a window.
- **Region** that can be drawn on: the area selection; the selected monitor; or, for a window, the on-stage box of the selected window's
  `child.get_first_child()` (transformed position and size), the picture the picker shows.
- A press has to start inside the region. Later points are clamped to it. What is shown is also clipped to it.
- Back keeps the marks: they stay visible, clipped to the current region, and are saved whichever shutter takes the shot. What is on
  screen is what is saved. Marks of another target are hidden, not saved and not undone. They return when that target does.
- Marks, strokes and the mode are dropped on `closed`, on a new `open`, on `monitors-changed` and on disable. Not at the start of the
  closing fade, so the bar doesn't change while it fades. Input is ignored during that fade. If a window target is destroyed, its
  marks are dropped and markup mode ends. Switching to Record or Text by any path ends the mode first; marks stay, hidden.
- The layer is a stage-sized actor just below `_layer` (where the text layer goes), reactive only in markup mode, so nothing under it gets the
  pointer. Cursor: crosshair inside the region, default elsewhere.

### Drawing
- Primary button, pen or one touch sequence; a second touch or button during a stroke is ignored. Grab the stage for the stroke
  (`global.stage.grab`), and release it on end, cancel, mode exit and disable.
- While a stroke is in progress the toolbar fades exactly as for a text drag (`textToolbarOpacity`, 48 px margin, 150 ms), so marks can pass under it.
- Stroke width 4 px, round caps and joins, full opacity. Arrow: shaft plus two wings, each `min(20, 0.6 * length)` px long at 0.5 rad from the shaft.
  Box: 4 px stroke centered on the dragged rectangle, square corners. Redact: filled black #000000, whatever the color.
- Pen: a point is added when it is at least 2 px from the last one. The path is smoothed with quadratic curves through the midpoints (as
  in the mockup) and flattened to segments of about 4 px. A press without motion is a dot.
- On release drop an arrow shorter than 8 px, and a box or redact with either side under 4 px.
- **Live actors** must stay cheap at 5K. Box and redact are plain `Clutter.Actor`s with `background_color` (a box is four strips). Pen and
  arrow are polylines cut greedily from the start into chunks whose padded bounding box is at most 256 px a side, one small `St.DrawingArea`
  per chunk. Split any longer straight segment. While a pen stroke grows, only chunks that changed are repainted. Never one stage-sized canvas.
- Whole-px positions and sizes for every live actor.

### Saving
- `_saveScreenshot` puts `{marks, x, y, scale}` for the current target on its `saving` object before it calls stock, and only if there are marks.
  Texture px = (stage px - origin) * scale. Frozen screen: origin 0, 0 and `ui._scale`. Window: origin = the region's x, y and scale = the texture width of
  `windowContent` / the region's width.
- The existing `composite_to_stream` patch draws them into the texture just before it calls stock. No new stock patch.
- `lib/captureMarkup.js` holds the GPU drawing (`drawMarks`), from the spike: whole-px solid rectangles for box and redact, redact rounded outward to whole stage px first, as
  in the live view, then to whole texture px, so the file never shows a pixel the live view covered,
  one capsule shader for pen and arrow. Pure geometry (smoothing, arrow wings, chunks, clamping, dropping small marks) goes in a separate pure
  module, `lib/markupGeometry.js`, used by both the live view and the save, so both show the same shape.
- **If drawing fails, nothing is saved.** The error propagates, stock logs it and stores no file or clipboard picture, and the user sees
  `Main.notifyError('Screenshot not saved', 'The markup could not be added to it.')`. A redacted picture must never be saved without its redaction.

### Keys
- `M` (no modifiers) enters markup mode when the Markup button is visible. It is handled in the event filter and the `key-press-event` path that
  Text mode's `T` uses, and doesn't depend on Tesseract being installed.
- In markup mode: `Escape` cancels the stroke, else goes Back (a second one closes the UI as today). `Ctrl+Z` undoes. `P`, `A`, `B`, `R` pick the tools.
  `Return`, `Space` and `Ctrl+C` take the screenshot, except that `Return` and `Space` act on a focused toolbar button. Tab moves the focus. Every arrow key and every
  other stock capture letter (`S C W V T M`) is swallowed, so the selection can't move under the marks. During a stroke all keys but Escape are swallowed.
- Entering from the keyboard, or with the Markup button focused, focuses the checked tool. Back returns focus to the Markup button if a toolbar button had it.

### Checks
- Pure tests in `tools/capture-markup-test.js` for `lib/markupGeometry.js`, wired into the unit test runner.
- Probe step `captureMarkup` (mode `capture-markup`, `coverage.json` entry covering both new lib files, `features/screenCapture.js` and the new icons): draws each tool
  with a virtual pointer in an area, the full screen and a window, and checks in the saved PNG that mark pixels are there within 1 px (window 2 px), that the
  clipboard equals the file, that redact covers every pixel of its rectangle in pure black, that undo, Back, Escape, the key list and the target
  rules hold, that a throwing `drawMarks` leaves no file, and that disable restores stock. Closing the UI and locking the
  screen with unsaved marks leaves no marks, grab or moved stock actor behind. Screenshots of the markup bar, light and dark. Scales 1, 1.6666667, 2 and Large Text.

### Known limits
- A visible pointer is drawn above the marks in the file, below them on screen.
- Not measured: HDR and rotated monitors. At 5K a save stalls the Shell 80 to 90 ms with or without marks; marks add 3 to 4 ms (measured in the spike; the
  finished version also copies the texture on the GPU first, and that copy wasn't timed at 5K).
- A window shot can be off by up to 2 px in the file, because the picker shows windows smaller than they are.
- If a graphics driver rejects the line shader, pen and arrow marks can be missing from the file. Redact and box don't use that shader.
- Using a mouse while a stylus is still drawing ends the stylus stroke at its last point. The short mark is visible before the save.

## *Rev 2026-12-16c* A flick dismisses the capture thumbnail
- `Clutter.PanGesture.get_velocity_abs()` returns a `Graphene.Vec2`, which has no `.x` in GJS. The thumbnail's release speed was `undefined`, so a flick shorter
  than 80 dp sprang back, and a longer swipe got a dismissal that never finished. It now reads `get_x()`, in px/ms like stock's swipe tracker.
- `tools/screen-capture-test.js` mocks the vector the way GJS returns it.

## *Rev 2026-12-21* Copy and Swoop Share replace Share screenshot
User request 2026-12-21. The user lifted the feature freeze for the Swoop Share button only; Copy, the tooltips and the removal are polish.
- The shelf pill holds **Copy → Swoop Share → Edit → Save to note → Delete**, all icon-only chips from the same `action()` helper.
- Share screenshot and its sheet are gone, with the sheet's app list and Show in Files (user's choice).
- **Copy** (`edit-copy-symbolic`, "Copy screenshot") puts the PNG on the clipboard, dismisses the shelf and shows "Screenshot copied".
- **Swoop Share** (`andromeda-quick-share-symbolic`, "Send with Swoop Share") hands the file to `shareWithQuickShare()`, as Stash and the desktop
  do. It shows only in the unlocked user session while Swoop Share is on and the primary monitor isn't in fullscreen. The shelf dismisses once the send panel is on its way. When Swoop Share
  refuses (overview, another send open), the shelf stays and the snackbar says "Swoop Share can't send this right now".
- Every chip has a tooltip with its accessible name, above the chip. Moving between chips morphs it, as in the top bar.
- Probe `screenCapture`: order with and without Swoop Share, each tooltip's text and place, the clipboard bytes, the file Swoop Share gets
  (through a fake entry) and the refusal.

- Both snackbars hide over fullscreen (`trackFullscreen: true`).

Known limits:
- The send panel opens on the primary monitor, also for a screenshot taken on another one.
- On a work area around 1024 px wide the refusal snackbar can cover Delete until it times out.
- Dismissing the shelf in the instant after clicking Swoop Share doesn't stop the panel from opening.
- Turning Swoop Share off while a shelf is open leaves the button until the shelf closes; clicking it shows the refusal.
- Another monitor entering or leaving fullscreen while a shelf is open doesn't update the Swoop Share button until the next shelf; clicking it over fullscreen shows the refusal.
