# Spec 33 motion audit

The first audit describes Rev 1. Rev 2, including its preference, timing audit and handoff,
is appended below and supersedes the exclusions stated in the historical audit.

All times below are milliseconds unless stated otherwise. Motion source comments identify public
upstream implementations and the intended behavior. `motionTime()` rounds the base durations to
**1.2×** (1 since spec 33 Rev 5) at the ease or clock boundary. Existing animation-off/reduced-motion checks and
`adjustAnimationTime()` remain responsible for accessibility and Shell's slowdown factor.
There is no new setting.

Curve names refer to `lib/motion.js`: STANDARD (0.2, 0, 0, 1), STANDARD_DECELERATE
(0, 0, 0, 1), STANDARD_ACCELERATE (0.3, 0, 1, 1), EMPHASIZED_DECELERATE
(0.05, 0.7, 0.1, 1), EMPHASIZED_ACCELERATE (0.3, 0, 0.8, 0.15).
Unqualified enum names below mean `Clutter.AnimationMode` values.

## Runtime files

Also scaled after merging master (folder removal, widget resize, resize outline): folder removal circle 200→240 EASE_OUT_QUAD/EASE_IN_OUT_SINE→STANDARD_ACCELERATE, removal visuals 200/400→240/480 EASE_IN_OUT_SINE→STANDARD, widget resize 200→240 (STANDARD kept), resize outline 150→180 EASE_OUT_CUBIC→STANDARD. Home settings and template section springs use the scaled `popupSpring` and a 1200 ms clock.

| File | Scaled motion and curve changes (old → new) | Deliberately retained |
|---|---|---|
| `lib/motion.js` | New shared scale, rounded time conversion, five curve tokens, actor/adjustment ease helpers, and `scaleStiffness(k) = k / 1.44`. Helpers apply beziers to every eased property and preserve callbacks; synchronous completion skips access to potentially destroyed actors. | No independent reduced-motion or slowdown adjustment; stock ease still owns that policy. No resources or lifecycle hooks. |
| `features/appDrawer.js` | Scrollbar track/thumb 150→180: EASE_IN_OUT_QUAD→STANDARD. Popup label fades 200/150→240/180: implicit easing→STANDARD_DECELERATE/ACCELERATE. Drawer open/close 300/100→360/120, velocity-derived release bounds scale too. Release EASE_OUT_CUBIC→EMPHASIZED_DECELERATE/ACCELERATE. Search 300→360: power-3.4 interpolation→STANDARD. | Existing emphasized open/close path, current-value interruption, direct swipe/scroll/handle tracking, input velocity sample windows, search debounce, drag threshold. |
| `features/calendar.js` | Month crossfades 150→180: EASE_OUT_QUAD→STANDARD_ACCELERATE out, STANDARD_DECELERATE in. | Date/clock changes, stock calendar navigation and data operations. |
| `features/desksAnimation.js` | **No changes.** | All desk-switch slide durations, delays, springs and curves are excluded. |
| `features/desksOverview.js` | Overview open/close 450/350→540/420; vertical fling 500→600. Card/thumbnail entry and delay 200/100→240/120, removal 160→192, addition/removal reflow 350→420. Strip scrolling 200→240: EASE_OUT_CUBIC→STANDARD. Chrome/fill 100→120: implicit easing→STANDARD_DECELERATE/ACCELERATE. Add-button fades use the same tokens. Hover fades 300/133→360/160. | **Active-desk `_scroll.ease` patch remains exactly 550 ms with its existing bezier; workspace gesture durations and curves are unchanged.** Addition/removal reflow changes layout, rather than activating a card. Existing explicit M3 beziers, finger tracking, 100 ms clip-rest/paint guards and 500 ms tooltip dwell stay. |
| `features/desktop.js` | Snap 200→240 and folder panel 250→300 keep their explicit STANDARD beziers. Widget drop 300→360: EASE_OUT_CUBIC→EMPHASIZED_DECELERATE; removal 200→240: LINEAR→STANDARD_ACCELERATE. Folder accept/rest 100→120: EASE_IN_OUT_SINE→STANDARD. Preview rearrangement 350/400→420/480: EASE_IN_OUT_SINE→STANDARD; dropped icon EASE_OUT_QUART→EMPHASIZED_DECELERATE. | Direct icon/widget drag tracking, folder creation dwell, allocation/placement deferral, model and file operations. Edits are confined to imports and animation sites. |
| `features/desktopSnackbar.js` | (Merged from master after Rev 1.) Entry/exit 200/100→240/120. Opacity LINEAR→STANDARD_DECELERATE in / STANDARD_ACCELERATE out. | Source FastOutSlowIn scale curve; auto-dismiss timer. |
| `features/desktopMenu.js` | Popup scale 200/200/233→240/240/280; short fade 83→100 and exit delay 150→180. Expansion/carousel spring stiffness divided by 1.44, cap 1000→1200. | All existing popup beziers, including overshoot settle. Short companion fades stay LINEAR. Spring displacement **and current physical velocity** are carried across reversal. Functional delays and menu contents unchanged. |
| `features/iconChip.js` | Appearance/disappearance 500→600; every frame-based phase duration/delay and bell swing segment scaled. Long source-icon/content fades: linear→STANDARD_ACCELERATE/DECELERATE by direction. | Existing width beziers and damped bell's sinusoidal shape. Short companion fades (≤100 ms after scaling) stay linear. 1000 ms hold stays. Shared battery constants are not modified. |
| `features/lockScreen.js` | Notification reflow 250→300: EASE_OUT_QUAD→STANDARD. Clock movement 350→420: EASE_IN_OUT_CUBIC→STANDARD. Curtain timing scales in `lib/lockCurtain.js`. | Finger-driven curtain progress and progress-derived scene choreography, authentication, stock lock/screen-shield effects. |
| `features/loginScreen.js` | User/prompt/footer fades 150→180: EASE_OUT_QUAD→STANDARD_DECELERATE/ACCELERATE. Persona enter/exit 200→240: EASE_OUT_QUAD→EMPHASIZED_DECELERATE/ACCELERATE. User adjustment scroll 250→300: EASE_OUT_QUAD→STANDARD. Sign-in content fade 150→180: raw linear→STANDARD_ACCELERATE; unblur 400→480 retains its existing bezier. | Authentication/session handoff still waits for animation completion and a painted plain wallpaper. Curtain uses the shared adjustment, not a separate fixed timer. No second login sound; direct swipe tracking stays. |
| `features/magicPointerOverlay.js` | Initial scrim 100→120: EASE_OUT_QUAD→STANDARD_DECELERATE. Hint 150→180 and hover fades 300→360: LINEAR→STANDARD_DECELERATE/ACCELERATE. Hover animation's internal fade delay 300→360. Thumbnail/chip/prompt/fan/exit eases and their stagger delays scale through `pointerEase`. | 6000 ms shared repaint/energy clock and shader loop time; pointer/fan/selection rectangle tracking; hover selection delay, wiggle suppression and all service/vision/query deadlines. |
| `features/magicPointerSetup.js` | Setup surface fades 150→180: LINEAR→STANDARD_DECELERATE in / STANDARD_ACCELERATE out. | Wiggle detector timing and looping scene illustrations. |
| `features/media.js` | Play bump 250→300, pill fades 150→180: EASE_OUT_QUAD→STANDARD_DECELERATE/ACCELERATE. Seek-wave amplitude spring stiffness divided by 1.44, retaining velocity on target changes. | Existing bump bezier; seek wave period, ripple lifespan/period and ripple curves; playback position, player polling and focus/key timers. |
| `features/notifications.js` | Action-bin scale ease uses the shared scaled helper: EASE_OUT_QUAD→STANDARD. Chevron/height/removal timings scale through shared notification/popup motion; bell segments through `IconChip`. | Stock banner timing, direct swipe/pull tracking, unread-clock updates and retry delays. |
| `features/osd.js` | Surface fades and fill 100→120. EASE_OUT_QUAD→STANDARD_DECELERATE in, STANDARD_ACCELERATE out, STANDARD for fill movement. | 1500 ms OSD hold and functional D-Bus/property updates. |
| `features/passwordShapes.js` | Finite character pop/hold/swell/settle 67/33/33/283→80/40/40/340. Slot/deletion/clear/stagger 250/200/450/33→300/240/540/40. LINEAR morph expansion→STANDARD. | Existing bespoke pop/settle and Material slot/delete/clear beziers. The repeating 1000 ms timeline is only a repaint clock; animation age comes from monotonic time. Password input/selection is unchanged. |
| `features/qsDetails.js` | `detailsDuration()` scales every finite page/grid/alternate-view fade, translation and panel-height transition before existing reduced-motion/slowdown handling. | Existing explicit beziers, current-value/reversal behavior, 2000 ms scanning loop, scan pulse, loading delay, feedback and device age timers. |
| `features/qsEdit.js` | Placement 300→360 and page/height crossfade 350→420 through `_duration()`. | Existing M3/fade-through beziers and retarget behavior; drag tracking, long press, persistence debounce, deferred layout. |
| `features/quickInsert.js` | Surface entry 150→180: EASE_OUT_CUBIC→EMPHASIZED_DECELERATE; close fade 100→120: implicit easing→STANDARD_ACCELERATE. | Search debounce, tooltip dwell, provider timeouts and stock menu behavior. |
| `features/quickSettings.js` | Initial slider click/keyboard fill 250→300: EASE_OUT_CUBIC→STANDARD. Panel/details movement scales in shared drivers. | **Pointer-following 80 ms fill smoothing keeps its original time and EASE_OUT_CUBIC curve.** Motion recording timeout and service/stream updates stay. |
| `features/quickSwitch.js` | Open/close clock 500/333→600/400. Its normalized frame mapping uses rounded internal fades/delay 83→100 and movement phases 333/500→400/600. | Existing emphasized/accelerate/decelerate beziers; short linear companion fades, 150 ms popup dwell and input handling. |
| `features/statusBarFeature.js` | Background scrim 200→240: LINEAR→STANDARD_DECELERATE/ACCELERATE by target opacity. | Wallpaper/color sampling and direct geometry changes. |
| `features/swipeDismiss.js` | Velocity-derived escape duration and caps scale through helper (base default/max 200/400→240/480); snap-back 350→420. EASE_OUT_CUBIC dismiss→STANDARD_ACCELERATE; non-overshooting snap-back fade→STANDARD. | Existing spring-like overshoot bezier on translation; direct swipe displacement/opacity, velocity recognition and thresholds. |
| `features/taskbar.js` | App/slot/divider add/remove 250/200→300/240; re-centering EASE_OUT/IN_CUBIC→STANDARD, appearing growth→EMPHASIZED_DECELERATE, small exits→STANDARD_ACCELERATE. Stash 300→360: EASE_OUT/IN_CUBIC→EMPHASIZED_DECELERATE/ACCELERATE. Tooltip movement/fades scale with matching entry/exit tokens. Bounce spring phases/time and stiffness scale together; pull release 400→480 with scaled stiffness. Minimize 250/200→300/240, companion fade 100→120; LINEAR scale/fade→STANDARD_ACCELERATE. | Existing minimize position beziers; raw fraction remains only as a clock remapped separately into physical position, scale and opacity curves. Base spring-duration search stays unscaled, then its result is scaled exactly once with the corresponding stiffness. Pointer pull/drag, label dwell, hide delay and stock window-manager animations stay. |
| `features/taskbarPreviews.js` | Movement/switch 200→240, open/hide fade 120→144, content fade 150→180, close-button fade 100→120. EASE_OUT_CUBIC→EMPHASIZED_DECELERATE on entry / STANDARD for reflow; EASE_IN_CUBIC→EMPHASIZED_ACCELERATE; opacity EASE_OUT_QUAD→STANDARD_DECELERATE/ACCELERATE. | 200 ms hover hide delay, looping title pan, thumbnail/geometry tracking. |
| `features/tote.js` | All tray preview width/position/bounce timelines and stagger delays scale in `_animate()` (250→300 segments, 150→180 bounce delay, 50→60 stagger). | Existing explicit Chromium beziers, 900 ms glow hold, save debounce, recent-item expiry, drag tracking. |
| `features/widgetPicker.js` | Enter opacity/movement 100/300→120/360; exit opacity/movement 50/150→60/180. Enter opacity LINEAR→STANDARD_DECELERATE. | Movement's explicit emphasized-entry/standard-accelerate beziers; short 60 ms linear exit fade alongside movement. Grab/focus/placement behavior. |
| `features/workspaceWall.js` | **No changes.** | Entire desk-switch/swipe/rubber-band/bump implementation excluded. |
| `features/battery.js` | **No changes.** | Charging choreography and its sound share source phase timings, including the 500 ms entry/exit and hold compensation. Its exported values remain original; unrelated `IconChip` consumers scale at their own boundary. |
| `lib/energyState.js` | Entry envelopes 560/320/280/180→672/384/336/216, exit 240→288 and first-entry animation delay 180→216. EaseOutCubic→STANDARD_DECELERATE on entry; LINEAR→STANDARD_ACCELERATE on exit. | Functional selection dwell lives in the overlay and is unchanged. Loop/comet speeds and directly tracked drag lighting stay. |
| `lib/greeterCover.js` | Cover fade 150→180: EASE_OUT_QUAD→STANDARD_ACCELERATE. | Readiness/paint gate, 4000 ms readiness fallback and 50 ms poll interval. |
| `lib/lockCurtain.js` | Curtain adjustment duration scales; existing explicit (0.4, 0, 0.2, 1) bezier retained. | All curtain visuals and completion callbacks use the same adjustment value; no independent stock clock needs to remain at the old duration. Finger/predictive-back mapping is unchanged. Stock screen-shield/unlock animations that Andromeda does not time remain stock. |
| `lib/magicPointerWidgets.js` | `pointerEase` delegates to `easeActor`, scaling every supplied duration/delay and applying its supplied curve to every eased property. | Existing CROS (0.4, 0, 0, 0.97) and STANDARD curves; drawing/capture behavior. |
| `lib/notificationMotion.js` | Height/chevron EASE_OUT_QUAD→STANDARD; long child fades→STANDARD_DECELERATE/ACCELERATE. Ease durations scale once at helper call; removal timelines consume the already-scaled popup duration. Completion fallback 1000→1200, extended by Shell slowdown when needed. | Stock notification bookkeeping/callbacks and readiness signals. `notificationDuration()` returns a base ease duration, avoiding a second scale. |
| `lib/popupResize.js` | Height clock 400→480 before `adjustAnimationTime`. | Existing (0, 0, 0.2, 1) bezier, current-height retarget, allocation deferral. Transition factory consumes an already-scaled duration. |
| `lib/shadeReveal.js` | Timed reveal 300→360 (partial distance scales too). Release spring cap 1200→1440, stiffness 380→380/1.44; initial physical release velocity and kernel use the same scaled stiffness. | Existing reveal bezier and displacement-domain spring mapping are unchanged, preserving finger tracking and shape. No scaling of direct pull/stretch. |
| `lib/slider.js` | Icon fades 75→90: EASE_OUT/IN_QUAD→STANDARD_DECELERATE/ACCELERATE. | Existing reduced-motion check and icon placement. |
| `lib/startupChrome.js` | Panel entrance 400→480: EASE_OUT_CUBIC→EMPHASIZED_DECELERATE. Shared taskbar entrance parameter scales only at taskbar's ease. | Calm/readiness sampling interval and paint gate. |
| `lib/touchSwipe.js` | Andromeda-selected overview release duration scales before handing it to overview; the custom desks-overview vertical policy can replace it with its own scaled time. | Finger displacement, velocity/distance samples, gesture recognition, stock transitions not selected by this driver. |
| `lib/sessionExit.js` | **No changes.** | Entire sound-coordinated logout sequence: 150 ms client-close, sound start, 300 ms bar withdrawal, 100 ms fade start, 120 ms cover fade, and completion guards. This keeps the original window/bar/sound ordering and timing. |
| `lib/setupIllustration.js` | **No changes.** | Repeating demonstration scenes and their internal paths/periods, pause/play and detection hold. These are looping instructional indicators. |
| `lib/titlePan.js` | **No changes.** | Repeating auto-reversing title pan, period and initial delay. |
| `lib/spring.js` | **No changes.** | Shared spring and inverse spring mathematics; only selected callers scale stiffness. Desk switching keeps the original functions and constants. |
| `lib/desktopStartup.js` | **No changes.** | Startup suppression intentionally sets duration/delay to zero. |
| `lib/wallpaperBlur.js` | **No changes.** | Wallpaper slideshow refresh uses the external slideshow's duration; this is a content deadline, not an owned transition. |
| `lib/a11y.js` | **No changes.** | The word “duration” describes an accessibility-state lifetime; there is no animation. |
| `lib/windowResize.js` | **No changes.** | Configure/geometry acknowledgement guards and stock Mutter/Shell resize effects; no owned animation duration. The 1000 ms guards remain longer than the stock effects. |
| `lib/desktopActions.js` | **No changes.** | File/application actions and D-Bus timeouts contain no animation; keeps this concurrently edited file untouched. |
| `setup/setupDialog.js` | Wave amplitude entry/exit 500→600, retaining existing M3 curves. | 1000 ms repeating repaint clock and wave phase speed, actual progress and controls. |
| `setup/setupGate.js` | Step-completion interpolation 300→360: LINEAR→STANDARD. Its completion wait derives from that time plus one 17 ms frame (377 total), so it stays longer than the animation. | Repeating repaint clock, real helper progress estimates/step weights, dry-run work delays, notification/restart delays and service polling. |

Other files under `features/`, `lib/` and `setup/` have no owned ease, transition, timeline,
spring or finite monotonic-time animation. Functional timers were also checked separately:
long presses, hover/dwell, debounces, clock updates, service retries, polling, configure waits,
OSD holds and detector windows remain unchanged. No schemas, preferences or metadata changed.

## Checks

| File | Timing/check update |
|---|---|
| `tools/probe/probe-ext/extension.js` | Exact scaled widget/Drop-in/greeter/Glint/taskbar/overview durations; minimize frames now compare against M3 scale and position curves. Shade timing window shifts 60 ms with the same absolute tolerance, quarter-time sample moves 75→90. Notification/QS samples follow scaled clocks. Active-desk 550 ms and workspace-gesture checks, stock window effects, loop periods and functional waits retain their expectations. |
| `tools/desktop-test.js` | Exact scaled drop/removal/folder/menu timings, scaled spring sample instants, M3 mode and explicit bezier assertions; existing reversal-velocity and zero-duration disposal checks retained. |
| `tools/calendar-test.js` | Crossfade exactly 180 ms; native-transition query added to the test actor. |
| `tools/lock-login-test.js` | User fades exactly 180 ms with bezier mode; wallpaper unblur exactly 480 ms; mocks expose transitions. Existing curtain callback test injects a base-duration stub, so its 500 ms argument check remains base time. |
| `tools/widgets-test.js` | Exact picker enter 120/360 and exit 60/180; reduced-motion zero-duration checks retained. |
| `tools/qs-edit-test.js` | Placement exactly 360 and height/crossfade exactly 420; existing bezier checks retained. |
| `tools/shade-reveal-test.js` | Reveal exactly 360; spring cap exactly 1440 and analytic samples use scaled stiffness/time with the original numerical tolerance. |
| `tools/panel-state-test.js` | Source-isolated slider tests bind the real motion helper and expose mock transitions. |
| `tools/performance-test.js` | Source-isolated notification completion test binds the actual motion timing helper and existing animation-time adapter; completion/cancellation/fallback checks still pass. |
| `tools/setup-test.js` | Source-isolated runner binds real scaled timing; functional waits/cancellation checks retained. |
| `tools/motion-test-utils.js` | Loads the actual motion module into display-free GJS source tests; only Clutter mode and native bezier setter are stubbed. |
| `tools/motion-test.js` | New display-free checks for exact scale/rounding, token coordinates, all property transitions, explicit curves, adjustment timing, callback semantics/disposal, spring position/velocity/inverse-time invariants, finite password phase times, energy timing, reversal velocity and slowdown-safe guards. |

Validation: `tools/lint.sh` passes using the already-cached **ESLint 9.17.0** executable
(the normal npx registry lookup is unavailable in this sandbox); `python3 tools/check-imports.py`,
strict schema dry-run, `git diff --check`, motion/shade Node tests, and the desktop, widget,
QS-edit, lock/login, panel-state, Quick Settings, Drop-in, energy, performance and lifecycle GJS tests pass.
The lifecycle suite includes calendar and setup tests. No gsettings writes were used.

The headless Shell probe was not run because it requires D-Bus outside this sandbox.
`tools/review.sh` was attempted with instructions to review the uncommitted diff; its Codex
client could not initialize on the read-only filesystem, so independent review was unavailable.
The remaining uncertainty is live Shell rendering and interruption behavior, especially the
shared lock/login curtain and resize paths; the source-based checks do not replace that probe.
All changes remain uncommitted, as requested.

## Rev 2 — Global animation speed and timing audit

The new preference drives Shell's `slow_down_factor = 1 / snappedSpeed`. `MOTION_SCALE`
remains 1.2 (1 since spec 33 Rev 5), and `motionTime()` still only applies that constant. This extends speed control
to stock window animations, overview and desk switching without another multiplier.

### Changed clocks (Part A)

| Files | Change |
|---|---|
| `extension.js`, new `lib/animationScale.js` | Always-on owner in user/unlock-dialog/gdm, also before setup completes. Save factor, apply snapped speed on enable/key change, disconnect and conditionally restore on disable. No factor-notify listener. Shared snapping code is safe to import in GTK preferences. |
| `prefsPages.js`, `schemas/org.gnome.shell.extensions.andromeda.gschema.xml` | Double key and Appearance > Animations: Animations switch (GNOME enable-animations) and a snapping quarter-step duration-scale row (0.25 fastest, like Android), shown inverted as Slower → Faster with no numbers. |
| `lib/motion.js` | Spring stiffness includes Shell's factor squared; `motionTime` and ease helpers keep their existing single scale. `animationElapsed` converts real deltas to animation age; `AnimationClock` accumulates deltas so changing speed never rescales previously accumulated age. |
| `lib/shadeReveal.js` | Scale release-spring cap and minimum settling age with `adjustAnimationTime`; stiffness follows the shared helper. Velocity threshold follows speed; physical release velocity remains physical. Timed reveal already used adjusted duration. |
| `features/desktopMenu.js` | Scale carousel/expanded-section spring caps; normalize velocity settling thresholds to the same factor. Spring position and reversal velocity keep the same mathematics. |
| `features/media.js` | Scale play-button bump timeline. Seek spring uses shared stiffness and a speed-relative settling threshold. Wave phase and ripple age use scaled deltas. Playback timestamps remain real time. |
| `features/taskbar.js` | Scale both bounce phase durations and pull-release cap; shared stiffness scales their physics. Explicit minimize transition was already adjusted. |
| `features/tote.js` | Scale raw timeline durations and stagger delays once. |
| `features/iconChip.js` | Scale swing segments and appearance/disappearance clocks, internal phase lengths/delays and the content-reveal threshold once. |
| `features/loginScreen.js` | Scale raw sign-in content fade and wallpaper-unblur clocks; session handoff still waits for completion and a painted plain wallpaper. |
| `features/passwordShapes.js` | Use accumulated scaled animation age for character envelopes and clear stagger; the repeating timeline remains only a repaint clock. |
| `features/magicPointerOverlay.js` | Use accumulated scaled animation age for finite energy envelopes, hint/hover fades and shader loop phase. Pointer positions still track input directly. |
| `lib/setupIllustration.js` | Scale instructional demo frame deltas, retaining a positive repaint clock even when created with animations off. No Rev 1 1.2 multiplier is added to these loops. |
| `setup/setupDialog.js` | Scale repaint-clock deltas for wave entry/exit and phase. |
| `setup/setupGate.js` | Scale completion interpolation and its completion wait together; keep the extra 17 ms paint allowance. |

### Audited paths deliberately retained

Every `motionTime(`, raw `Clutter.Timeline`/transition, monotonic animation clock and
`GLib.timeout_add` under `features/`, `lib/` and `setup/` was checked.

- Implicit `actor.ease`, `ease_property`, adjustment eases and `easeActor`/`easeAdjustment`
  already apply Shell's factor. This covers desktop/folders/widgets, OSD fill, popup fades,
  title panning, taskbar slots/tooltips and stock effects. No extra factor was added.
- Drawer normal/gesture/search timelines, Quick Switch's normalized subphases,
  QS details/edit transitions and scan loop, popup resize and notification completion
  already use `adjustAnimationTime` (or a duration derived from it).
- `desksAnimation.js` already multiplies timeline duration by Shell's factor and normalizes
  elapsed spring time. `workspaceWall.js` already scales its transition durations. Overview
  and desk-card eases already use stock easing. Rev 1's 1.2 exclusion for changing desks
  remains; Rev 2's user speed now affects them through Shell's factor.
- `lib/notificationMotion.js` already keeps its fallback at least as long as the adjusted
  animation guard. No duplicate scaling was added.
- Raw repeating timelines in password shapes, Glint energy, media and setup meters/waves
  are repaint sources; only their visual age/delta needs scaling. QS scanning already
  retimes its visible loop. Instructional demos advance their visible frames using scaled
  deltas, independently of their repeating repaint timeline.
- Charging animation/sound synchronization (`features/battery.js`) and the raw logout cover
  clock (`lib/sessionExit.js`) retain their real-time durations. Charging compensation/hold
  and logout sound deadlines stay unscaled. Logout's implicit window/bar eases still follow
  the global Shell factor automatically; no inverse override was introduced.
- Functional timers stay unscaled: search/save/color debounces; hover, tooltip, long-press,
  folder-create, auto-hide, glow/chip/OSD holds; clock/weather/expiry updates; network scan
  pulse/loading/feedback windows; notification retries; provider/browser/vision deadlines;
  input/gesture velocity windows; media playback/polling/shortcut focus delays; wallpaper
  slideshow deadlines; configure/client-close acknowledgement deadlines; setup helper progress
  estimates, dry-run operations and startup readiness/paint fallback guards. In particular,
  windowResize's 1000 ms guards wait for client geometry acknowledgements, and desk removal's
  close deadline waits for unmanage/refusal, rather than timing a visible animation.
- Pointer/finger tracking and drag positions remain 1:1. Only their release motion scales.

### Part A files for a separate commit

- `extension.js`
- `lib/animationScale.js` (new), `lib/motion.js`, `lib/shadeReveal.js`, `lib/setupIllustration.js`
- `features/desktopMenu.js`, `features/iconChip.js`, `features/loginScreen.js`,
  `features/magicPointerOverlay.js`, `features/media.js`, `features/passwordShapes.js`,
  `features/taskbar.js`, `features/tote.js`
- `prefsPages.js`, `schemas/org.gnome.shell.extensions.andromeda.gschema.xml`
- `setup/setupDialog.js`, `setup/setupGate.js`
- `tools/motion-test.js`, `tools/motion-test-utils.js`, `tools/shade-reveal-test.js`,
  `tools/setup-test.js`
- `docs/specs/33-motion.md`, `docs/specs/README.md`, `docs/motion-audit.md`
- Shared `tools/probe/probe-ext/extension.js`: only `animationScale()` and its dispatch/default/
  GDM step registrations belong to A.

### Part B files for a separate commit

- `features/appDrawer.js`: 250 ms close base, acceleration token, after-paint/BEFORE_REDRAW
  start for both directions. Open curve/duration and gesture settling stay as before.
- `tools/app-drawer-test.js` (new): real animation/close/open methods exercised with a fake
  frame clock, including preserved partial state and cancellation during both pending stages.
- `docs/specs/10-taskbar-and-drawer.md`: Rev 28 supersedes the audit's 100 ms close.
- Shared `tools/probe/probe-ext/extension.js`: `appDrawerClose()`, its call in `appDrawer()`,
  completion-based launcher close wait and pending-close disable checks belong to B.

### Validation and exact Claude handoff

No commit was made and no probe was run here: the sandbox has no D-Bus. No `gsettings`
command was run. Claude must run these from the worktree outside the sandbox:

```sh
PROBE_MODE=animation-scale tools/probe/runprobe.sh /tmp/andromeda-speed-user
SESSION_MODE=gdm PROBE_MODE=animation-scale tools/probe/runprobe.sh /tmp/andromeda-speed-gdm
PROBE_MODE=drawer-search MONITOR=2560x1600 tools/probe/runprobe.sh /tmp/andromeda-drawer-close
PROBE_MODE=motion tools/probe/runprobe.sh /tmp/andromeda-motion-speed
PROBE_MODE=desks tools/probe/runprobe.sh /tmp/andromeda-speed-desks
```

The first two check 2→0.5, 0.25→4, off-step snapping and 1→1; stock ease scaling exactly
once; the lock-session owner; whole-extension disable restoration, listener cleanup and
external-factor ownership. The drawer run checks both scales (1 and 1.667), actual painted
close frames (<25% first travel), exact new duration, scrim coupling, pending reopen/instant
close/disable, launcher/Super/Escape/outside/launch and unchanged gestures. Motion checks
existing factor-4/factor-10 paths, shade/QS/taskbar/overview; desksAnimation checks desk
switching under factors 1/2/4/10. Every run must finish with `DONE`, no ERROR checks, and
no JS ERROR/CRITICAL lines in shell.log. Do not update the installed GDM copy while the
specs README's hold remains in place.

Static validation completed in this worktree: `tools/lint.sh` (cached ESLint 9.17.0 through
an external `/tmp` npx shim; registry lookup failed with EAI_AGAIN),
`python3 tools/check-imports.py`, `glib-compile-schemas --strict --dry-run schemas/` and
`git diff --check` pass. Touched runnable tests pass: Node `motion-test.js`,
`app-drawer-test.js`, `shade-reveal-test.js`; GJS `setup-test.js`. Regression suites
`desktop-test.js` (2376 checks), `lock-login-test.js` and `lifecycle-test.js` (including
calendar/setup) pass; these also exercise the updated `motion-test-utils.js` bindings.
The setup suite's simulated package download failure emits its expected warning.
