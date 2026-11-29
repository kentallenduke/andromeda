Screen capture walkthrough (GNOME Shell 51)

```sh
CAPTURE_DEMO_OUT=/tmp/capture-demo tools/nested.sh --plain --with-ext tools/capture-demo
```

Use `--light` or `--dark` for the theme. The helper loads only when explicitly
requested and needs `CAPTURE_DEMO_OUT` to start. The nested shell has a throwaway
home and private keyfile settings. The only persistent output is the named PNG
directory. It opens a sample client, centers the pointer before making a virtual
pointer, hides overview and waits for its grab, then opens the stock screenshot UI
from an idle. PNGs show drawing/pill, toolbar, resizing, window, fullscreen, recording
mode, settings, and an actual region capture with the Rev 5 screenshot shelf replacing its notification. The walkthrough saves a toolbar-button hover capsule after a real virtual-pointer move
and 300 ms hover, then shelf entry frames `07a`–`07e` at approximately
0/120/234/400/600 source ms. It holds the first painted entry frame for `07a`
before releasing the clocks; later samples use absolute deadlines stretched by
MOTION_SCALE and Shell slowdown. With reduced motion it saves the settled shelf
for all five samples. It also saves Share/Edit/Delete
chips, the Share chooser grid, a thumbnail drag left and its dismissal on the first
capture. It waits for reopening to finish, explicitly sets the second region and
presses the visible shutter using the virtual pointer after checking its actual
hit target. A new saved-file signal and stock close must both arrive; the shelf
must belong to that exact file. It presses Edit on that second shelf, waits for its
app window (Loupe in this profile), saves `09b-edit-opened.png`, checks that launching
the app dismisses the shelf, then closes the window before recording. Edit
skips browser PNG defaults/handlers; without an editor/viewer it shows the Andromeda
“No image editor installed” snackbar and logs a SKIP for the window step.
Each walkthrough step catches failures, logs SKIP with a reason and continues;
input presses, chooser/entry hooks and each recording are cleaned up between steps.
If the native
recorder supports it, final steps make brief area and fullscreen recordings and show
each timer and Stop popup. Every step
waits for a painted frame and resumes from a tracked GLib idle outside the
compositor's paint callback; Shell.Screenshot saves full-frame PNGs without close-up
crops. Completion and disable release input, timers and the sample client; native recording errors are
reported in the nested shell log. Recording/window steps obey stock capabilities.
The second fix round checks that window previews contain stock snapshots and only
the owned timer is visible. Recording uses the surface-at-54% outside scrim and
2 dp primary boundary. The indicator parent and selection explicitly clear every
fill/shadow channel; stock stage parentage keeps them outside the recording.
The uncropped `11a-area-before-recording` reference and `12-area-recording` frame
allow the same interior wallpaper/client pixels to be compared. The area step
also checks the resolved parent/selection theme nodes for background paint and
shadow. Shelf entry clips the rising pill and its shadow to the shelf until it
lands, and placement follows the capture monitor's current work area/struts.
Disabling restores the native timer and shade.

Round 10 reproduces the capture → Share → swipe → second capture lifecycle with
mocks and finds no surviving feature busy/notification flag or disconnected shutter
handler. It fixes a demo reentrancy defect: resolving `_paint()` inside `after-paint`
could immediately dispatch that second capture on the compositor's paint stack.
Both screenshots and recordings now use actual pointer presses on the visible
shutter; area recording also sets its region explicitly. The native second-capture
hang and corrected walkthrough still need a compositor rerun; **no probe or nested
shell was run in this round**.
Static/unit checks do not establish actual fractional/mixed-scale PNG rounding, grab handoff,
rendering or recorder-service behavior. The dedicated probe is ready for a later
run outside the Codex sandbox:

```sh
PROBE_MODE=screen-capture tools/probe/runprobe.sh /tmp/capture-probe
MONITOR=2560x1600 PROBE_SCALE=1.6666667 PROBE_MODE=screen-capture tools/probe/runprobe.sh /tmp/capture-fractional
MONITOR=3840x2160 PROBE_SCALE=2 PROBE_MODE=screen-capture tools/probe/runprobe.sh /tmp/capture-hidpi
```

The probe exercises both themes/dynamic-color states, text scale, real pointer
draw/resize/move, actual saved PNG versus the pill conversion, pointer settings,
window/fullscreen/recording states, SCREENSHOT_ONLY and lockdown, scoped interactive shelf hook and stock
recording result methods, stock Stop success/failure fixtures and stock actor restoration (including an old bound callback). It saves `capture-*.png`.
These are tests to run, not evidence already obtained. Recorder fixtures deliberately
do not claim a real encoder/service run. Real screen/area recording and service
crash/out-of-space/Stop failure, custom keyboard/shortcut/portal routes, narrow/RTL
and mixed-monitor geometry, tooltip timing, lock transitions and the full lifetime matrix in spec 36 still need compositor
validation. All capture routes retain stock save, clipboard and notification behavior. Direct
shortcuts and recordings have no screenshot shelf.

The new Window and Partial SVGs are original simple #bebebe paths. Surface roles
come from dynamicColor; the neutral light/dark fallback palette and the specified
Andromeda shadow/state/motion adaptations make no claim to be recovered artwork
or unresolved Googlebook values. There is no preference row for the debug key
`screen-capture-redesign`.

Rev 3 diagnostics: every step logs STEP/WAIT/OK; unsaved screenshots get a SKIP line
with a reason on completion/failure. The demo forces Screenshot mode before Window
and checks captured content for `02-window.png`; failure skips that step and still
attempts the remaining capture actions and both recordings. Each recording waits for
`_screencastPath` to differ from the previous path, with startup finished, before
checking a nonempty file. Final logs list the directories of the actual saved paths and
byte sizes, including when a later step fails. No host settings or user dconf writes.
The Stop popup has intrinsic width and spec 30 geometry; area shutter candidates
avoid the toolbar plus 16 dp, and region drag/idle collision sets 0/0.15 opacity.
