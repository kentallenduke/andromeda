# 07 Lock screen and login screen (GDM)

Boards: "Lock screen + password screen", "Login screen (GDM)".
Files: `features/lockScreen.js`, `features/passwordShapes.js`, `features/clockPosition.js`,
`stylesheet.css`, `gdm-install.sh`.

## GDM copy (fixed in 8b04683)
`gdm-install.sh` now copies `lib/` and `sounds/` too. Re-run it after changes that the login
screen uses (`sudo ./gdm-install.sh configure`), then check the real login screen.

## Lock screen (keep the existing clock, lock icon and transitions)
- Top bar: status icons + a **"Sign out"** pill (24 tall, radius 12, white 18% fill, 12 600)
  that ends the session (GNOME's logout).
- Below the clock: **date and weather row**, 48 tall, 36 below the clock: "Thu, Oct 29 ·
  [weather icon] 54°" (18px). Reuse the calendar feature's weather client.
- Notifications in the right half, grouped style from spec 03, card background at 92%.
  Content stays hidden until unlock (GNOME's existing policy).
- **Expanding on the lock screen** (only rows GNOME shows in detail, `obj.detailed`; private
  rows keep the count-only pill and don't expand): the pill is an expand button like the
  tray's (count for groups + chevron 14, chevron alone for one notification). Tapping it
  toggles the card with spec 03's expand motion and must not lift the curtain or open the
  password prompt; a tap anywhere else on the card keeps stock behavior.
  - One unseen notification: full wrapped body.
  - Several unseen: header row 56 (app icon, app name, count pill with up chevron), then one
    child row per unseen notification, newest first (title · time, full wrapped body),
    separated by 2px lines, text at x 72, like the tray's expanded group.
  - No action buttons and no reply field while locked.
  - The expanded state survives row rebuilds (new notification, clock tick) but resets on
    each lock and when the row stops being detailed. The column never grows past the space
    below its top: the stock scroll view scrolls instead.

## Password screen (layout "beside user switcher")
- Background: wallpaper blurred + black 32%. No card around the content (decide with the
  user if the current translucent card should stay; default: remove it).
- Content area: 72% of the screen, clamped between 1280×720 and 1440×810, centered, two
  columns: left = 190 avatar circle + name pill (48 tall, radius 24, padding 0 24, 20px,
  white 18% fill, chevron opens user switching); right = "Enter password" (20px) over the
  password pill (300×56, radius 28, white 18% fill, existing animated shapes).
- Bottom row aligned to the content width, 48 from the bottom: **Back** (tonal) left,
  **Sign in** (filled, light accent) right; both 48 tall, radius 24, padding 0 24.

## Login screen (GDM greeter)
- Same background treatment. Top bar: time + date left, status icons + power right.
- **User list**: centered row, 48 apart, each a 190 avatar + name (20px) 16 below.
- Bottom center: **"Other user"** pill (GDM's "Not listed?"). Bottom left: 48 round
  **Accessibility** button opening GDM's accessibility menu. No guest / add-user.
- After choosing a user: the password screen above, plus a **Session** button (36 tall,
  transparent, monitor icon, "Session: [name] ▾") under the password field.
- Wallpaper/colors: the greeter runs as `gdm` and can't read the user's wallpaper; the GDM
  install step must copy the wallpaper and the computed palette (later: the admin helper,
  spec 09). A logout is enough to apply changes (the greeter restarts on logout).

## *Rev 2* Login screen build (2026-11-03, next in the build order)

The lock screen parts are done (`features/lockScreen.js`: Googlebook bouncer, cards). The
**login screen (GDM greeter) section above is not built**: no feature runs a login layout in
`gdm` mode. Build it now. **The GDM hold still applies**: never run `gdm-install.sh` or touch
`/usr/share/gnome-shell/extensions`; test only with `SESSION_MODE=gdm tools/probe/runprobe.sh`.

Board: `project/GDM.dc.html`. Olive is a placeholder for the live palette. Left half
shows user selection and right half shows the password step.

- New feature `login-screen` in `features/loginScreen.js`, modes `['gdm']` only, restyling
  stock `gdm/loginDialog.js` `LoginDialog` (read the stock 51 source first; patch the
  instance/prototype minimally, restore on disable). No new schema toggle is needed if the
  greeter has no prefs UI; if one is added for consistency, default on.
- **Background**: the greeter's wallpaper (see "Wallpaper and palette" below) with black 32%
  over it on the user list; on the password step, blurred like the lock screen's bouncer
  (reuse its blur code/values) + black 32%.
- **Top bar**: time + date at the left (`clock-left` already runs in gdm mode: check it
  shows the date too, 13 px, time 600 weight), status icons + power on the right (stock).
- **User list**: a centered horizontal row, 48 apart, top at 230 on an 800-tall board
  (≈ 29% of the monitor height), each item a 190 avatar circle (stock `UserWidget` avatar
  scaled, or a palette-coloured circle with the initial when the user has no picture) with
  the name 20 px 16 below; the row scrolls horizontally if it doesn't fit. Hover/focus: 3 px
  primary ring 2 outside the avatar. Stock keyboard navigation keeps working.
- **Other user**: pill bottom center, 48 from the bottom, 48 tall, padding 0 24, radius 24,
  white-tinted 18% fill (`rgba(228,231,201,0.18)` → use onSurface-of-dark 18%), 14 px 600;
  it is stock "Not listed?". **Accessibility**: 48 round button at left 32, bottom 48,
  opening stock's accessibility menu (the a11y status menu). No guest / add user.
- **Password step**: the same layout as the lock screen's bouncer in `lockScreen.js`
  (avatar + name pill left, "Enter password" + 300×56 password pill with the animated shapes
  from `passwordShapes.js` right, Back / Sign in row at the bottom, 922 wide content box);
  share code with lockScreen.js rather than copying it (move common builders into `lib/` if
  needed). Plus a **Session** button under the password pill: 36 tall, padding 0 16, radius 18,
  transparent, 13 px, monitor icon 16 + "Session: <name> ▾", opening stock's session menu
  (the stock session-list button's menu). Back = stock cancel; Sign in = stock next/submit.
- **Messages** (wrong password, fingerprint prompts, banners): stock text under the password
  pill, styled 14 px; keep every stock auth path working (smartcard, fingerprint, the
  "Not listed?" username prompt, which uses the same password-step layout with a username
  pill).
- **Wallpaper and palette**: the greeter runs as `gdm` and can't read the user's files. Read
  them from `/usr/share/andromeda/greeter/` if present: `wallpaper` (image file, any format
  GdkPixbuf reads) and `palette.json` (the colors dynamicColor.js computes; define the JSON
  as the minimal set this screen needs). If missing, use the stock greeter background and a
  built-in neutral dark palette. Extend `gdm-install.sh` (do not run it) with a step that
  copies the current user's wallpaper and writes `palette.json` from the extension's current
  palette (export it from the user session to `~/.cache/andromeda/greeter-palette.json`
  whenever the palette changes, in dynamicColor.js; the script copies that file).
- Probe (`SESSION_MODE=gdm`): the feature is enabled in gdm mode and not in user mode;
  with 2 fake users (if the probe can't create users, test the layout code with stub user
  objects): avatars 190, 48 apart, centered; Other user and Accessibility positions; selecting
  a user shows the password step with the Session button; Back returns; no JS ERROR/CRITICAL;
  disable restores the stock dialog. `PROBE_MODE=shots SESSION_MODE=gdm`: `gdm-users.png`,
  `gdm-password.png`, and the palette fallback when `/usr/share/andromeda/greeter/` is absent
  (it is absent in the probe; also test a fake dir by pointing the reader at a probe path
  through an env var used only by the probe).

## *Rev 3* Login looks like the lock screen; sign-in unblurs and jumps (2026-11-04)

User feedback on the installed greeter: the login screen should look very similar to the lock
screen; signing in must not fade to gray like stock GNOME; the session must not fade the
wallpaper in from black. See the GNOME Shell [greeter](https://github.com/GNOME/gnome-shell/tree/main/js/gdm)
and [Shell UI](https://github.com/GNOME/gnome-shell/tree/main/js/ui) for the stock login,
authentication, background, lock dialog and screen shield.

### Greeter = lock screen
- The greeter opens on the **lock screen's curtain**: the greeter wallpaper with the lock
  screen's dim, the lock screen's clock + date block (same font, size, weight, position and
  colors as `lockScreen.js`; no weather, no notifications, no media), and the same top bar
  (status icons and power at the right, no Sign out pill).
- Any key, click, tap or swipe up raises the curtain with the lock screen's motion into the
  **password step for the preselected user**, which is the lock screen's bouncer pixel for
  pixel (blurred wallpaper with the same blur and dim values, avatar + name pill left,
  "Enter password" + 300×56 password pill with the animated shapes right, Back / Sign in
  row), plus the existing Session button under the password pill. Preselect the first user of
  the stock user list (GDM sorts by last login). Escape / Back returns to the curtain, like
  the lock screen.
- **Switching users**: the name pill's chevron opens the existing user-list layout (rev 2: row
  of 190 avatars, Other user pill, Accessibility button) over the blurred wallpaper; choosing
  a user returns to the password step for that user. With GDM's `disable-user-list`, or no
  users, the curtain leads to the stock username prompt in the same bouncer layout.
- Share the clock/curtain/bouncer builders with `lockScreen.js` (move them into `lib/` where
  they are not already shared); never copy-paste them.

### Sign-in: unblur, then jump (greeter side)
- Replace stock `LoginDialog._startSession` (the `_bindOpacity` fade of every uiGroup child
  to 0, which shows the gray stage) while `login-screen` is enabled: on success, fade the
  bouncer content (avatar, pills, buttons, top bar text) out over **150 ms**, then ease the
  wallpaper blur radius to 0 and the dim to 0 over **400 ms** (emphasized decelerate,
  `cubic-bezier(0.05, 0.7, 0.1, 1)`), so the last greeter frame is the plain wallpaper; then
  call `call_start_session_when_ready(serviceName, true, null)`. No gray, black or opacity
  fade of the background at any point. The conflicting-session path uses the same method.
- `_loginScreenSessionActivated` (back to the greeter after user switching or logout of
  another session) restores the curtain with blur/dim and full opacity.
- Disabled feature or reduced motion: stock `_startSession` (reduced motion: skip the
  animation but still no gray fade).
- The greeter wallpaper is drawn the way the desktop draws it (`picture-options` 'zoom':
  cover the monitor, centered crop) so the unblurred last frame lines up with the desktop.

### Session start: no fade from black (user side)
- Remove `SessionStartup` (lib/sessionExit.js; its black cover that fades out after
  `startup-complete`) and its callers. Keep `SessionExit` (logout) unchanged.
- The session's first Andromeda frame is the finished desktop: when Andromeda enables while
  `Main.layoutManager._startingUp` in user mode, end the stock startup animation at once
  (no overview zoom, no uiGroup scale/opacity ease, no secondary-background fade): the
  overview is not shown at startup, uiGroup is at scale 1 / opacity 255, and
  `startup-complete` is still emitted exactly once by stock code. Do not leave
  `_coverPane` or `_systemBackground` behind. Check desks/taskbar startup paths
  (`taskbar.js` `_startupPending`, `desksOverview.js` runStartupAnimation patch) still work.

### Probe
- `SESSION_MODE=gdm`: curtain on start (clock geometry equal to the lock screen's at the same
  monitor size; compare with a user-mode lock probe's values), raise → bouncer for the first
  stub user, chevron → user list → choose user 2 → bouncer for user 2, Back → curtain.
  Simulated sign-in (stub `_greeter.call_start_session_when_ready` and drive `_startSession`):
  uiGroup children keep opacity 255 throughout, blur radius reaches 0 and dim 0 before the
  stub is called, the stub is called exactly once with the service name. No JS ERROR/CRITICAL.
- `PROBE_LATE_ENABLE=1` / user mode: no `andromeda-wallpaper-cover` actor ever exists at
  startup; overview not visible after startup-complete; uiGroup scale 1, opacity 255.
- `PROBE_MODE=shots SESSION_MODE=gdm`: `gdm-curtain.png`, `gdm-password.png`,
  `gdm-users.png`, `gdm-signin-unblurred.png` (frame just before the start-session call).

**Rev 3 done (2026-11-04).** The greeter and lock screen now share the curtain clock,
geometry, motion, backdrop and bouncer builders. The shared bouncer replaces the old lock
card; optional lock keypad and stock authentication paths remain. GDM waits for stock's idle
user-list load before preselecting its first user, supports the existing switcher and username
prompt, and returns to the curtain on Back/Escape. Sign-in fades content for 150 ms, unblurs
and undims for 400 ms with the specified bezier, paints the plain, centred-cover wallpaper,
and calls GDM once. Reduced motion skips the animation; disabling restores stock methods.
The dark palette export now includes optional clock colors, with backward-compatible defaults.

`SessionStartup` and its callers are removed; `SessionExit` is unchanged. A temporary startup
hook skips stock session animation and secondary-background fades, drains in-flight startup
eases on late enable, and leaves stock's `finally` block to destroy its temporary actors and
emit `startup-complete` once. Desks does not retime startup eases, and taskbar still receives
stock completion.

Probe coverage includes curtain → first user → chevron → second user → Back, disabled/empty
user lists, sign-in opacity/unblur/call ordering, reduced motion, activation and disable/reenable,
the four requested screenshots, and early/late startup completion/cleanup. User-mode probes
write `lock-clock-geometry.json`; set `ANDROMEDA_PROBE_LOCK_GEOMETRY` to that file for the GDM
probe to compare actual clock allocations at the same monitor size (fixed sample clock text).

Validation: `tools/lint.sh` (offline npm cache), strict schema validation and the St 51 CSS parse
check pass. Isolated transition checks also pass for timing, easing, cancellation, final-frame
ordering, single session call, and early/late stock startup completion. Limitation: headless
GDM/user/late-enable probes and screenshots cannot run inside this sandbox because they need
D-Bus; live PAM, compositor visuals and cross-session clock geometry remain unverified. No
GDM installation, system files, real dconf or commits were changed. No intended behavior was
omitted; runtime validation remains outstanding.

## *Rev 4* Bouncer polish on lock and login (user report 2026-11-05, screenshot of the bouncer)

Shared code: `lib/bouncer.js`, `features/lockScreen.js`, `features/loginScreen.js`,
`stylesheet.css`.

1. **No Sign in button** on either screen. Remove it from `bouncerActions` users and from
   `allocateBouncer`'s footer; Back stays at the bottom start. Everything that read
   `signInButton` (fades, sign-in animation actor lists, reactive sync) is updated.
2. **Submit arrow inside the password pill.** Restore the stock AuthPrompt `_nextButton` (we
   hide it today; it already submits and tracks reactivity) and style it as the pill's last
   trailing control, after the reveal (eye) icon: 40×40 circle, 8 from the pill's end,
   vertically centered, fill `secondaryContainer`, arrow icon 20 `onSecondaryContainer`
   (Googlebook's trailing filled IconButton colors), 38% opacity and not reactive while
   stock marks it insensitive (empty entry). Use a forward-arrow symbolic icon that exists in
   Adwaita (e.g. `go-next-symbolic`, mirrored in RTL). The entry text must not run under the
   eye or the arrow. Lock and greeter, both palettes.
3. **Name pill centered.** In the screenshot the name sits high and the chevron low inside the
   pill. Center the label vertically (St label y_align + clutter_text y_align) and center the
   name horizontally on the pill, with the chevron (16) pinned 16 from the pill's end,
   vertically centered, not pushing the name off-center; ellipsize a long name before it
   reaches the chevron. Pill keeps 48 tall, radius 24, the avatar column's width (190).
4. **Alt cycles focus.** On the lock screen's bouncer and on the greeter (password step and
   user list), tapping Alt alone (Alt_L/Alt_R pressed and released with no other key or
   button in between) moves key focus to the next focusable control, wrapping:
   password entry → reveal → submit arrow (when reactive) → name pill → Back → (greeter:
   Session button, then on the user list each avatar, Other user, Accessibility). Tab /
   Shift+Tab / arrows keep working. Focus is visible (the existing focus ring styles). Alt
   combinations (Alt+Tab etc.) and typing are unaffected; on the curtain an Alt tap only
   raises the curtain like any key does today.
5. **Transition jank.** "The animation doesn't play right" on both screens: the curtain →
   bouncer raise and Back/Escape → curtain (and the greeter's chevron → user list). Find
   anything that runs during those transitions that can skip or stall frames: restyling or
   re-allocating the bouncer on the first frame, `get_allocation_box`/preferred-size calls
   from laters, wallpaper blur setup, palette/theme work on session-mode change, first paint
   of the password shapes. Keep the transition's first frame cheap (warm up at opacity 1 and
   start after `after-paint`, as lockScreen.js already does for the prompt). List each
   suspect you changed and why in the commit message; Claude verifies with the motion probe.

## *Rev 5* Live login wallpaper; no gray on logout (user report 2026-11-05)

### Live wallpaper (root cause)
`/usr/share/andromeda/greeter/wallpaper` is copied once by `gdm-install.sh` and goes stale: the
installed copy matches neither of today's `tarka-l.jxl`/`tarka-d.jxl`, and `palette.json` is stale too.

- `helper/andromeda-admin` (`configure`) creates `/var/lib/andromeda/greeter`, owned by the
  installing user (`PKEXEC_UID`/`SUDO_UID`), mode
  0755; `/var/lib/andromeda` stays root-owned 0755. `remove` deletes it. No new polkit action: no
  root helper is involved in later updates. SELinux: `xdm_t` may read `var_lib_t` files (checked with
  sesearch against the live policy); it can't list the directory, so read files by exact path only.
- `features/dynamicColor.js`: in `_exportGreeterPalette`, in the `user` session only, after the
  existing export, if that directory is writable: write `wallpaper` (a byte copy of the resolved image,
  first image for slideshows), `cover.jpg` and `palette.json`, each to a temp name and renamed. Palette
  format equals the `/usr/share` one, with no paths. `cover.jpg`: decode async at a scale that covers
  the primary monitor in physical pixels, keeping aspect, JPEG quality 92, async save. Skip the image
  work when a `state` file (sha256 of URI + mtime + size + monitor size) is unchanged. A failure logs
  one warning and never blocks theming. Run at idle priority after the theme is applied
  (see theme-rebuild cost). Never write while a previous write is running; coalesce to the latest.
- `lib/greeterTheme.js` `greeterDirectory()`: the live directory when `wallpaper` and a valid
  `palette.json` exist there (regular files, not symlinks, `wallpaper` ≤ 128 MB), else
  `/usr/share/andromeda/greeter`, else the existing fallback. Decide once per shell. Probe overrides
  follow the existing `ANDROMEDA_PROBE_GREETER_DIR` pattern (add `ANDROMEDA_PROBE_GREETER_LIVE_DIR`).
- Second user on the machine: only the installing user's session writes. Documented, not solved here.

### Gray on logout (root cause, measured)
Stock paints `SystemBackground` (#282828, hard-coded in `ui/background.js`) from `stage.show()`, then
fades `LoginDialog` from opacity 0 over 1000 ms. Extensions enable only after that: on this machine's
last logout "Registering session with GDM" was 20.46, our first CSS load 21.25 and startup done 22.04,
and in a headless greeter `enable()` starts ~110 ms after "Registering session" with the system
background already visible, then blocks for ~650 ms. The gray stays on screen through that. No hook
runs earlier without patching the shell, which was rejected, so the job is to replace the gray as
early as an extension can and not block before doing so.

- New `lib/greeterCover.js`. **First statement of `Andromeda.enable()`**, only when the session mode
  is `gdm` and `Main.layoutManager._startingUp`: an `St.Widget` bound to the stage's size, inserted
  directly above `_systemBackground`, below `uiGroup`, non-reactive, with a persistent accessible
  state. Paint: `background-image: url(cover.jpg)` (`cover`, centered) from the chosen greeter
  directory, plus a `rgba(0,0,0,0.32)` scrim child so it equals the curtain's backdrop. No `cover.jpg`
  (`/usr/share` fallback): plain black. Never decode `wallpaper` here (JXL took 325 ms; the JPEG 38 ms).
- `_syncFeatures()`'s first run in that case waits for the cover's first presented frame
  (`after-paint` on the stage, then one idle), capped at 150 ms, so the cover reaches the screen before
  the blocking feature work. `featureReady()` must wait on this too (add it to the pending set, so it
  can't throw "Features failed to enable"), and `disable()` must cancel it. Every other mode is unchanged and synchronous.
- Remove the cover once the login dialog's opacity transition finished and its own wallpaper is
  showing, after 4 s at the latest, and on `disable()`. The dialog's fade over the identical cover
  fades in only the clock and controls.
- Login feature disabled or a failure before it enables: cover falls back to the same timeout.

### Probe
`SESSION_MODE=gdm`: cover exists before the first feature import and sits above `_systemBackground`;
gone after startup without changing what's painted (screenshot before and after removal: mean channel
difference ≤ 2); black with no assets; no CRITICAL; disable during the wait is safe; `featureReady()`
resolves. Live dir precedence, symlink rejected, invalid palette falls back. User mode: export writes
all files to a probe dir, second export with the same inputs does no image work, an unwritable
directory is silent. `tools/helper-test.sh`: `configure` creates the directory with owner and mode;
`remove` deletes it.

## *Rev 6* Reveal button beside submit (user report 2026-11-05)
On the live bouncer the eye sits about 48 logical px left of the submit arrow, measured from the user's
2560×1600 @ 1.667 screenshot, though the entry's right padding (56) implies 8. Find the extra space (St's
secondary-icon allocation, stock `StIcon.peek-password` padding or an invisible sibling) instead of adding a magic
number. Target, LTR and mirrored for RTL: the eye's **painted glyph** ends **8 logical px** before the submit button's
circle, at scale 1 and 1.667, and on lock and greeter (shared `lib/bouncer.js`). Its hit target stays at least 36 × 36.
The text area still ends before the eye. Probe: measure both actors' transformed boxes on both modes and both scales.

## *Rev 7* Nothing stock on screen at boot (user report 2026-11-06)

Reported: on boot, stock gray and stock button placement show for a split second, and the user's avatar appears at the top left for a split second before it's centered.

Facts: stock order in `main.js`: `extensionManager.init()` starts importing, then `stage.show()` paints `#282828`, `startup-prepared` runs `screenShield.showDialog()`. `lib/greeterCover.js` inserts the cover directly above `_systemBackground`, which is **below `uiGroup`**, so the stock dialog (and our half-dressed one) paints over it. Journal for this boot: stock UI finished by 16.695 s; the cover's first style resolve at 17.358 s (`Ignoring length property ... col 140` is `background-size: cover` in its inline style); features at 17.96 s; display registered at 18.51 s.

1. **Cover on top of everything.** Add it last on `global.stage` and keep it above all stage children until the greeter is really ready. It stays non-reactive and keyboard focus still reaches the dialog. Remove the `background-size: cover` warning source if St has an equivalent that doesn't warn.
2. **Readiness.** `_dialogReady()` also requires: login-screen feature enabled and dressed; the dialog allocated; if the user list is showing, every `_items` entry dressed and the first item's transformed center within 2 logical px of the monitor's center x; and one painted frame in that state. Then fade the cover out over 150 ms with `EASE_OUT_QUAD` (instantly with animations off) and destroy it. The 4 s timeout stays as the failsafe.
3. **Earlier cover.** Importing the module graph on a cold disk is most of the gap. In `gdm` mode nothing but `lib/greeterCover.js` and what it needs may load before the cover has painted: move `extension.js`'s heavy static imports (wallpaperBlur, batteryModel, sessionExit, powerSaver, sessionCleanup, desktopStartup, windowMenuAnchor, wallpaper) behind a dynamic import. User-mode enable must stay synchronous as today (DesktopStartup patches `hasOverview` during startup; a top-level `await import()` conditional on the mode does this). gdm enable finishes after the import, guarded by `_loadGeneration` against disable. `featureReady` and everything the probe reads keep working. Add one `console.log('Andromeda: greeter cover up')` when the cover is created, so the next real boot's journal gives the timing.
4. **Avatar at the top left.** Find the cause, don't only hide it behind the cover. Add a watcher to the gdm probe: on every stage `after-paint`, from before the login feature enables, through curtain → users → password → back, if `_userList` is mapped with paint opacity > 0 and any item's transformed center x is off the monitor center by more than 2 logical px (one user) log the frame and state as a failure. Run through the transitions. Fix what it finds: look at `_userSelectionBox`/`_selection` allocation before our layout is installed, `_dressItem` on late-added items, and `St.ScrollView` first allocation.

Limits to state plainly: the stock gray between `stage.show()` and our first paint can't reach zero without patching the shell, which the project rules out. It gets as short as this can make it.

Probe: `SESSION_MODE=gdm`, default and 1.667: watcher reports zero violations; cover is the stage's top child until ready, then gone; no stock dialog paint while it's up; keyboard works after; no JS ERROR/CRITICAL. User session unchanged.

## *Rev 8* No dynamic color on the password screen (user request 2026-11-06)
Text and controls on the lock and login password screens never follow the wallpaper. Fixed neutrals, in `NEUTRAL_GREETER_PALETTE`: onSurface `#ffffff`, onSurfaceVariant `#e0e0e0`, primary `#e0e0e0`, onPrimary `#2b2b2b`, secondaryContainer `#3c3c3c`, onSecondaryContainer `#ffffff`, surfaceContainerHigh `#2b2b2b`, error stays `#ffb4ab`. Covers prompt title, message, entry text, dots and border, reveal and submit buttons, spinner, user pill, Back, keypad, avatar fallback and user-list ring. The clock on the curtain keeps its exported color.

## *Rev 9* Login screen shell theme and curtain ghost (user report 2026-11-06)
The greeter's shell (Quick Settings, popups, panel surfaces) follows the session's dynamic theme, and its light or dark choice. The session adds `theme: {seed, style, contrast, light}` to the palette export. The greeter validates it (`lib/greeterTheme.js`, plus `Object.hasOwn` on the scheme and contrast tables) and rebuilds the CSS itself; it never loads CSS written by the session. Rev 8 stands: password-screen text and controls stay fixed neutrals. No export, or a failed write, leaves stock. The cover waits for the first theme attempt, bounded by its 4 s timeout. The power menu and desktop menu have opaque neutral fallbacks in `stylesheet.css` for when no generated theme exists.
Raising the curtain no longer runs stock's `cloneAndFadeOutActor` on the hidden user list. Its clone allocated the never-allocated box at natural size at (0,0), which showed half an avatar and "Other user" at the top left, and painted a `UserWidgetLabel` with no allocation.
A new export needs one login with this code, then `gdm-install.sh configure` for the system copy.

## *Rev 10* Top bar and taskbar entrance (user request 2026-11-06)
Rev 3's rule still holds for the wallpaper and windows: no startup zoom or fade. The two bars are held off screen from enable (`lib/startupChrome.js`) and slide in together, 400 ms EASE_OUT_CUBIC, translation only. Release needs `startup-complete`, all features settled, and a calm main loop: a 50 ms low-priority timer with 3 ticks in a row under 12 ms late, at least 300 ms after those two, at most 3 s, then one painted frame and an idle. `Main.panel` moves, not `panelBox`, and a stationary placeholder holds the taskbar's strut, so the work area never changes. Reduced motion, animations off or power saver: appears at release without the slide. Lock, overview, drawer or a modal during the hold: appears at once. These timings are our own, not from the Googlebook.

## *Rev 11* Avatar and name centered against the password field (user report 2026-11-06)
User report with a screenshot: "the profile picture and my name doesn't look centered when compared to the password field". Measured at scale 1.667: the avatar and name span y 286-722 (center 504, the prompt's center), the title and field span y 330-498 (center 414). Horizontally both columns are right. The cause: the input well also holds rows below the field that are mostly empty (lock's 48 px `_chromeosSessionSpace` or the login's session button, the `_message` label, the caps-lock placeholder and warning), so the well's center is not the visible group's center.

Fix in `lib/bouncer.js`, for lock and login alike: the title and field together are centered on the same line as the avatar and name, which is the prompt's vertical center. Insert a balance spacer as the input well's first child. Its preferred height is the summed preferred height of every visible child after `_mainBox`, excluding `_chromeosKeypad`; it is 0 while the keypad is visible, so the well with the keypad keeps today's layout and can't overflow the 576 px prompt. Use a small registered `St.Widget` subclass with `vfunc_get_preferred_height`, and call its `queue_relayout()` when those rows change, because Clutter caches a sibling's preferred size: `notify::text` on `_message`, `notify::visible` on each row below the field. Connect them with `connectObject`. Rows added after dressing (`_chromeosSessionSpace`, the login's session button, the keypad) must be seen, so read the children at measure time and connect from a helper the two features call, or connect `child-added`.

A message appearing or wrapping must not move the title and field. The caps lock warning stays out of the balance on purpose: stock eases its height with no signal to watch, and following it would relayout every frame on the lock screen. While Caps Lock is on, the title and field sit about 8 px high, as they did before this rev. Undress destroys the spacer **before** `prompt._inputWell.set_child_at_index(prompt._message, prompt._chromeosMessageIndex)`, since that index predates the spacer. Follow the AGENTS.md gotchas: nothing sizes from allocation, and the spacer gets `stable()`.

## *Rev 12* The top bar clock matches the user session's (user report 2026-11-06)
User report: "The left side clock and date is the wrong font on the login screen, it should match the left side clock on the user's session". Cause: `stylesheet.css` has `#panel.login-screen` rules from Rev 2 that set the time to 13 px weight 600 and the date to 13 px weight 400; the user session has no such rules. Both sessions already use Adwaita Sans. Supersedes "13 px, time 600 weight" under Top bar: remove both rules and the `andromeda-clock-time` and `andromeda-clock-date` classes, which nothing else uses. Needs `gdm-install.sh configure` for the system copy. Unverified on a real greeter.

## *Rev 13* The clock can't vanish after a full swipe down (user report 2026-11-06)
User report: "the login screen clock sometimes vanishes when swiping down during the password login". Cause: `showCurtain(true, duration)` warms the clock and lock icon at opacity 1, then eases progress to 0. A swipe that already reached 0 eases 0 to 0, `notify::value` never fires, `_syncProgress()` never runs, and the clock stays at opacity 1. That is why it is only sometimes: it takes a swipe that goes all the way.

Fix in `features/loginScreen.js`: when progress is already 0 after the paint, run `done` at once instead of easing; `done` always ends with `_syncProgress()`. The lock screen doesn't have this: its swipes never go through `showClock()`.


## *Rev 14* Choosing a user fades into the password step (user report 2026-11-06)
User report: "when clicking other users on the login screen and then clicking my name, there is no animation when bringing up the view to show my account and password field. My profile also shows up on the top left very briefly".

Two causes, both in `features/loginScreen.js`. Read from the code and stock source; not reproduced in a shell.
- The ghost is Rev 9's bug on a path Rev 9 didn't cover. `_onUserListActivated` skips stock's `cloneAndFadeOutActor` only while the list is hidden, so choosing from the visible list still runs it. It hides the box first, then clones it, and the clone allocates the box at natural size at (0, 0) for 250 ms.
- The pop: stock's `_showPrompt` starts a fade, and our patch removes it at once, then `_syncProgress()` sets full opacity. The Other user pill has the same pop, because stock's `_hideUserList` hides the list before the prompt exists.

Fix: users page to password step is the mirror of `showUsers()`, a 150 ms EASE_OUT_QUAD cross-fade started after one painted frame. The prompt and Back fade in. The list and the Accessibility button fade out, then the list hides and both return to opacity 255. The fade starts at the click, without waiting for PAM's first prompt, as raising the curtain already does. Stock's clone never runs while the feature is on. A smartcard or remote prompt arriving on the users page takes the same fade.

While it runs:
- Avatar clicks are ignored and the Other user pill isn't reactive. A click on the list while it fades to the curtain is ignored too.
- Back, Escape, the chevron, a swipe, sign-in, stock showing the list again, or disable jump it to its final state before doing their own work.
- A prompt arriving mid-fade doesn't touch it.
- The stock banner still fades in, as it did when `_showPrompt` found the prompt hidden.

An avatar clicked inside the chevron's own 150 ms fade resets the old conversation first, then begins the new one. Choosing a user sets the title to "Enter password" before verification starts, because the prompt is now visible before PAM answers and could otherwise show a stale "Username" for a moment; the real question replaces it. The reverse direction keeps its behavior.

Needs `gdm-install.sh configure` for the system copy. Unverified on a real greeter.

## *Rev 15* Lock screen notifications lose their blur and its setting (user request 2026-11-06)
User request: "Remove blurred lock screen notification, they are not being used". The user's own `blur-enabled` is already false. Notifications stay on the lock screen; only their blur and the switch go. The curtain scrim's blur when swiping up to unlock, the bouncer's, the login screen's and the overview's are untouched, and so is `lib/wallpaperBlur.js`.

- `schemas/org.gnome.shell.extensions.andromeda.gschema.xml`: remove the `blur-enabled` key.
- `prefsPages.js`: remove `_blurRow()` and its row. The group "Shapes and blur" is now "Shapes".
- `features/lockScreen.js`: remove `_blurRows`, the row `addWallpaperBlur` call, the `hadBlur` state and its restore branch, the row brightness loop in `syncProgress`, and the row loop in `setPowerSaver`, which still stores the flag and calls `syncProgress`. Its comment no longer mentions rows. Remove imports this leaves unused. `syncBlur()` stays: it keeps stock's effect off.
- `features/dynamicColor.js`: rows are opaque, the same tile color as the tray and banners, since 8 % see-through only made sense over a blur. Paint them like `popupCards`, drop the `.chromeos-blur` selector variants from `lockRows`, remove `blurred` and `BLURRED_SURFACE_ALPHA` and any helper only they used, and correct both comments. `lockRows` keeps its own text and icon rules.
- `tools/probe/probe-ext/extension.js`: the checks near lines 3681 and 3858 stop requiring a blur effect on rows and keep testing the scrim. Rename the second to 'power saving disables scrim blur'.

## *Rev 16* Boot animation switch (user request 2026-11-06)
"We need to add settings (on by default) in the lock/login screen that enables the plymouth changes we did." Use an original animation with the alignment, bar size, timing and fade below.

**Theme files** in the top-level `plymouth/` directory, shipped with the extension:
- `plymouth/andromeda.plymouth`: `[Plymouth Theme]`; Name `Andromeda`, Description
  `Boot progress bar with a fade to black`, ModuleName `two-step`,
  `ImageDir=/usr/share/plymouth/themes/andromeda`. Use `HorizontalAlignment=.5`,
  `VerticalAlignment=.7`, watermark `.5`/`.96`, `ShowAnimationPercent=2`,
  `Transition=none`, Cantarell and the colors in the theme file. Keep
  `[boot-up] UseEndAnimation=true UseFirmwareBackground=true`, `[shutdown]` and
  `[reboot]` with `UseEndAnimation=false`, and the four update sections.
  Public baseline: [Fedora's Plymouth BGRT package](https://packages.fedoraproject.org/pkgs/plymouth/plymouth-theme-spinner/).
- `plymouth/throbber-0001.png` to `-0060.png` and `plymouth/startup-animation-0001.png`
  to `-0015.png` are generated with `tools/build-boot-frames.py` (PIL + numpy).
  The generator runs when building the artwork.

**Bar frames**: 60 frames, 238x9 logical px, white RGB with the shape in alpha. Plymouth plays them over a fixed 2.0 s, and frame 60 joins frame 1. A pill track (radius 4.5) at alpha 0.22. A bright pill at alpha 1.0, 88 px wide, radius 4.5, with its left edge moving from -88 to 238 across the loop with smoothstep easing `t*t*(3-2*t)`, clipped by the track's rounded ends. Cut a 2 px gap out of the track on each side of the bright pill. Antialias by drawing at 4x and box-downsampling.

**Fade frames**: 15 frames, 400x640 logical px, alpha ramps with `black = t*t*(3-2*t)` for `t = i/15`. Black over the last bar frame baked in at its screen position, written as one layer: `alpha = 1 - (1-black)*(1-bar_alpha)`, un-premultiplied RGB from `(1-black)*bar_alpha*bar_rgb`. The bar sits at `ox = int(.5*1280 - 119) - int(.5*1280 - 200)`, `oy = int(.7*800 - 4.5) - int(.7*800 - 320)`. The old 248x430 only fit this machine. 400x640 covers logo and watermark up to about 1080 logical px tall, at about 28 ms per frame at device scale 2 (full screen measured 115 ms, the budget is 33 ms). Taller screens keep the logo's edges until the greeter.

**The bar keeps playing during the fade (user request 2026-11-06, replaces the baked last frame and the phase above):** "I'm not liking that the bar is empty every time before the screen fades." Two-step always finishes its cycle on frame 60 before the fade, and with the phase above that frame has the bright pill just leaving, so the track looked empty. Two changes:
- Rotate the loop: bar frame `i` (1 to 60) uses `t = ((i-1)/60 + 0.40) mod 1`. Frame 60 joins frame 1, and the pill is whole on the track on frame 60, about 19 px from the left.
- Fade frame `i` (1 to 15) bakes bar frame `i`, not the last one. The throbber and the fade both run at 30 fps, so the pill carries on moving at the same speed, from about 27 px to about 139 px, while the black ramps over it. Offsets, size and the alpha formula don't change.

The build script asserts that the pill is fully inside the track on frame 60 and on every frame baked into the fade.

**The bar keeps its speed during the fade (user request 2026-11-07):** "the progress bar slows down when the fade is happening. It should maintain the same speed." The throbber is time-based and skips frames; `ply-animation.c` plays the end animation one frame per tick and waits `max(1/30 - elapsed, 0.005)`, so a frame that takes longer than about 28 ms to draw slows it. Through Plymouth's own libply at device scale 2, a 400x640 frame costs 33 ms, before the flush to the screen. Fade frames become **248x540**, which costs 19 ms. That covers logo and watermark up to about 1030 logical px tall and logos up to 248 logical px wide (this machine's is 210x58, with the watermark 149x43). Larger ones keep their edges until the greeter. The bar sits at `ox = 5`, `oy = 265`. Everything else about the fade doesn't change.

No logo or watermark in the repo: at install the helper takes everything else from the distribution's `/usr/share/plymouth/themes/spinner` (`watermark.png`, `bullet.png`, `entry.png`, `lock.png`, `keyboard.png`, `keymap-render.png`, `capslock.png`, `animation-*`), never its `throbber-*` or `startup-animation-*`.

**Helper** (`helper/andromeda-admin`), new actions `plymouth-enable` and `plymouth-disable`, root only; `status` gains `plymouth: {available, active}` and works unprivileged, where `available` means `plymouth-set-default-theme` is on PATH and the spinner directory plus the two-step plugin exist, and `active` means the default theme is `andromeda`.
- Enable: save the current default theme to `/var/lib/andromeda/plymouth-previous-theme` unless it is already `andromeda` (create the directory if needed); stage `/usr/share/plymouth/themes/andromeda` in a sibling temp directory; rename it into place; `restorecon -R` when available; `plymouth-set-default-theme -R andromeda`. On failure restore the previous theme and remove the directory.
- Disable: `plymouth-set-default-theme -R <saved theme>`, falling back to `bgrt`, then `spinner`, if the saved one is missing; then remove the theme directory and the saved file.
- `-R` rebuilds the initramfs, about a minute. Nothing else in the helper's existing transaction changes. `uninstall` (the login screen switch) does not touch Plymouth. Extend `tools/helper-test.sh` for what can run without root.

**Preferences**: Lock & Login page, new group "Startup", last, with one row: "Boot animation", subtitle "A progress bar and fade to black while the computer starts". Hidden when `available` is false. The state is the system's, read from `status --json`, not a GSettings key, in the same way "Show on login screen" reflects `configured()`. Toggling runs the helper the way `_createGdmGroup`'s `run` does, as a pkexec subprocess, never blocking; while it runs the row is insensitive with the subtitle "Applying, this takes about a minute…". On failure the row snaps back to the real state and shows the error in the subtitle. Closing the window doesn't stop the helper.

**Packaging**: `plymouth/` must reach the RPM, the extension tree and the GDM copy (`helper/treehash.py` exclusions and `packaging/extension-files.py` take everything not excluded; confirm). `helper/verify.py` shouldn't need changes.

**On by default**: a schema default can't do this: it takes an administrator password and an initramfs rebuild. The first-time setup turns it on (spec 09).

## *Rev 17* Submit button follows the theme (user request 2026-11-08)
One exception to Rev 8: the submit button on the lock and login password screens uses the exported `secondaryContainer` fill and `onSecondaryContainer` arrow. The export already carries them. `readPalette` in `lib/greeterTheme.js` takes the two as a pair, only when both are valid `#rrggbb`; otherwise both stay at the neutrals. Everything else on the password screen stays neutral, including the submit button's focus ring and its 38% insensitive opacity. The login screen needs `gdm-install.sh configure` for the new code.

## *Rev 18* Lock screen notification cards are blurred again (user request 2026-11-08)
Reverses the row half of Rev 15. Lock screen notification rows get `addWallpaperBlur` again, always on with no setting (`blur-enabled` stays removed), off under power saver as before. Fill: the card tile at the menus' translucency, `blurAlpha` as for blurred banners (0.72 dark, 0.80 light), including its hover and active layers. Rev 15's 0.92 would hide the blur. The brightness follows the curtain progress as it did before Rev 15, and teardown restores the stock row's blur state.

## *Rev 19* Sign in, Other user, pods and signing-in shape (user approval 2026-11-08)
Boards in the mockups canvas: LockRev, PasswordRev, PasswordCard, LoginFew, LoginMany, LoginSigningIn, LoginOtherUser, LoginOtherPassword. Supersedes the in-field arrow of Rev 2 and Rev 17, and narrows Rev 8: these controls use the exported dark theme roles; title, message, field text, dots, border and eye stay neutral.

**Palette.** Export `surfaceContainer` and `surfaceContainerHighest` as optional roles. Each pair falls back to its neutral value as a pair. `readPalette` adds `signIn`/`onSignIn` (exported primary/onPrimary), `pill` (surfaceContainer), `dropdown` (surfaceContainerHighest), `onPill` (onSurface). Neutrals: `#e0e0e0`/`#2b2b2b`, `#2b2b2b`, `#3c3c3c`, `#ffffff`. `primary`, `onPrimary`, `onSurface` used elsewhere stay neutral.

**Footer (lock and login).** No arrow in the field. Back bottom left: `secondaryContainer` / `onSecondaryContainer`. Sign in bottom right: `signIn` / `onSignIn`, label "Sign in", or "Next" while the prompt asks a non-secret question (username). Both 52 tall, radius 26, padding 0 24, 14 px 600. Laptop-size screens: aligned to the content width, as Back is today, 48 from the bottom. Sign in acts as stock's next button, which stays in its well but invisible, and mirrors its sensitivity; insensitive it is onSurface-tinted: fill 12%, text 38%. Enter still submits. Focus order: entry, eye, name, Back, Sign in.

**Field.** The eye's glyph ends 16 from the field's end. Stock's spinner shows while verifying, over the eye's spot, with the eye hidden.

**Name.** When another user can be chosen: 248×60 button, radius 30, `dropdown` fill, `onPill` text 20 px, chevron 20. Otherwise a plain 56 tall pill, radius 28, padding 0 24, `pill` fill.

**Large display.** When the monitor's logical size is at least 1600×900, the bouncer sits on a centered card: 72% of the monitor, clamped between 1280×720 and 1440×810, radius 28, fill surfaceContainerHigh at 72% over wallpaper blur, shadow as a soft ring from `lib/softShadow.js`, not a blurred box-shadow. The surrounding wallpaper is unblurred with black 40%. Back and Sign in are inset 24 from the card's bottom corners. Smaller monitors keep today's full-screen layout.

**Login pods.** Up to 3 users: 190 avatars, 24 px names, 16 below, 48 between. From 4 users: 120 avatars, 20 px names, 10 below, 32 between. The row scrolls as it does today.
Accessibility (52 round) and Other user (52 tall, radius 26, padding 0 24, 14 px 600), `dropdown` fill and `onPill` text, centered together, 12 apart, 48 from the bottom. On the password and username steps Accessibility is 48 round at left 32, bottom 48.

**Other user.** Step 1, username prompt: generic person avatar (190, `dropdown` fill, 96 icon, `onPill`), no name pill, title "Enter username", username field 300×56, Back, Next. Step 2, password: same avatar, the typed username in the plain pill, "Enter password", Session button, Back, Sign in. Between steps: content cross-fades with a 24 px rise, 200 ms, as the persona screen does.

**Signing in (login only).** After submitting the password: input column, Back, Sign in and Accessibility fade out and rise 24, 200 ms; avatar and name move to the screen's horizontal center in the same 200 ms; the name loses its pill and chevron; a 220 scalloped primary shape (center circle r 100, twelve r 17 circles at r 93, 220 box) fades in behind the avatar and turns once per 4 s, linear. A failure or a new prompt reverses it and shows the message. Success keeps it turning into the existing sign-in fade. Reduced motion: no turn and no movement, states swap at once. The shape is rendered once and only rotated.

**Lock screen.** Notification cards and the media card are 480 wide, centered in the right half. A line under the lock icon, 14 px, 24 tall: "Charging · 82%", only while charging, lock screen only. No cost during the curtain slide.

## *Rev 20* Light name pill and card (user request 2026-11-08)
In light mode the name pill and the large-screen card use the light scheme (surfaceContainer or
surfaceContainerHighest for the pill, surfaceContainerHigh at 86% for the card, onSurface text). Text on the card
follows the card. Without a card, text stays light on the dimmed wallpaper. Filled Back and Sign in keep their
dark roles. Dark mode is unchanged.

## *Rev 21* No signing-in animation (user request 2026-11-08)
The Rev 19 signing-in state is removed. After submitting the password, the prompt stays still
with stock verification behavior until the existing session fade starts or verification fails.

## *Rev 22* Wallpaper veil and light footer buttons (user request 2026-11-08)
Supersedes the wallpaper dim and dark-only footer roles in earlier revisions. Light mode is `palette.light` from `lib/greeterTheme.js` (`this._palette`
on lock, `this.theme.palette` on login).

- **Curtain**, on lock and login before the password step: black 24% in light mode, 32% in dark
  mode, replacing the old 20%. The startup greeter cover uses the same palette-dependent dim.
- **Large-display card bouncer**, when `card._geometry` is set: a single veil over unblurred
  wallpaper, black 32% in dark mode or white 24% in light mode, replacing black 40% in both.
  At the bouncer endpoint the light curtain's black scrim is gone. No blur outside the card.
- **Full-screen bouncer**, without a card: unchanged blurred wallpaper with black 32% at the
  password step; its curtain endpoint uses the new 24%/32% dim.

For existing bouncer progress `p` (0 curtain, 1 bouncer): dark card stays black 32% throughout;
light card paints black `24% * (1-p)` beneath white `24% * p`; full-screen interpolates black
from the curtain value to 32%, with today's blur. Notification-row blur brightness follows
`1 - curtainDim(light) - (BOUNCER_DIM - curtainDim(light)) * p`.

Keep the black surface fixed at 32% and add a plain white 24% `St.Widget` beside it, above the
black scrim. Animate actor opacity only, with no St style writes per frame. The white actor
is hidden unless light mode, card mode and `p > 0` all apply. Both features own and destroy it
like the scrim, with the same constraints/allocation and persistent accessible state via
`stable()` or `Atk.StateType.HORIZONTAL`. Login's session fade takes both surfaces to plain
wallpaper; stopping sign-in restores both, and returning to the curtain hides the white veil.
The greeter cover reuses its startup palette read; no extra file I/O on animation paths.

**Footer buttons**, with and without the card: Back is Googlebook's FilledTonalButton,
`secondaryContainer` / `onSecondaryContainer`; Sign in is Button, `primary` / `onPrimary`.
In light mode Back fills with secondary tone 80 because the role's tone 90 is invisible on
Andromeda's lighter card.
Export `lightBackFill` from `light.scheme.secondaryPalette.tone(80)`, `lightOnBackFill` from
`light.roles.onSecondaryContainer`, and `lightPrimary` / `lightOnPrimary` from `light.roles`,
preserving them through the optional greeter-role list and asset/live exports.
In light mode the reader maps those to `secondaryContainer`, `onSecondaryContainer`,
`signIn`, `onSignIn`. Validate the four separately from the existing light pill/card roles:
older exports keep their light palette and earlier button colors if the new group is missing
or invalid. Dark mode keeps its current roles.

Back and Sign in are outside the prompt. Give both a light action class when `palette.light`
so their focus ring is dark `#1f1f1f`, with `!important` and higher specificity than the default
`.andromeda-bouncer-action:focus` ring (`#e0e0e0`). The class applies independently of card size.

Unit coverage checks both palette generations, invalid/incomplete button roles, dark mode,
both veil opacities at `p=0`, `0.5`, `1` for card/full-screen and light/dark, power saving,
return-to-curtain visibility, and sign-in fade/restoration. Run `gjs -m tools/lock-login-test.js`
and `tools/lint.sh`; the greeter probes compare the cover with the curtain's new dim.

## *Rev 23* Footer alignment and a stray password footer (user request 2026-11-09)
The user photographed the login screen with Back, Other user and a disabled Sign in all showing over the user list, Accessibility at the far left and Other user visibly right of the avatar. Replaces the "centered together, 12 apart" footer of Rev 19.

**The stray state.** Stock's `AuthPrompt.reset` with `PROVIDE_USERNAME` reaches `_onReset` and then `_showUserList`, including while our page is `'bouncer'`. That shows the user list and Other user while Back, Sign in and the 48 px Accessibility position stay. In the `_showUserList` patch, when `login.page === 'bouncer'` and not `_signingIn`: finish any `_toBouncer` fade, then do not call the original. With more than one user call `login.showUsers()`; otherwise `login.showCurtain()`. `page === 'users'` and the curtain/returning guards keep their current behavior.
While returning to the curtain from the users page (`_returningUsers`), Back and Sign in stay hidden and Accessibility keeps the users-page position.

**Layout (every login page).** All footer controls share one center line: 52 tall, top at `height - 100 * s`.
- Other user: horizontally centered on the screen, `(width - w) / 2`, so it lines up with the avatar. No offset for Accessibility.
- Accessibility: 52 round on every page (users, username, password), left 32 (right 32 in RTL). It no longer changes size or position between pages. Remove `andromeda-login-pods-footer`.
- Back and Sign in are unchanged.

**Accessibility fill.** Semi-transparent, all pages, CSS rather than an inline style so hover and press work. Dark palette: white 16%, hover 24%, active 32%. Light palette: black 12%, hover 18%, active 24%; the dialog gets `andromeda-login-light` when `palette.light`. Icon color stays `onPill`. No outer box-shadow (St fills a translucent actor's silhouette). Focus ring: inset 2 px, `#e0e0e0` on dark, `#1f1f1f` on light, for both Accessibility and Other user.

## *Rev 26* Cap the curtain clock on tall monitors (user request 2026-11-11)

The clock was too large on the 27-inch 3840×2160 display at 1.5 (2560×1440 logical).
In shared `lib/lockCurtain.js`, size the large font from
`Math.min(monitor.height / scale, 960) * LARGE_CLOCK_SIZE`, rounded as before. Both the
lock curtain and greeter use this path. The 1536×960 logical laptop keeps its exact **158 px**
font, and taller logical heights use the same **158 px** (manager chose 960 dp over 1000 so the
27-inch clock matches the laptop's).

Keep the ink-measured digits centered vertically and the complete clock/date block centered
horizontally (or in the left half with notifications). The date/weather font and gap remain
fixed, and the lock icon stays centered 96 dp above the bottom. Notifications use their existing
independent column bounds; there is no separate height-derived small-clock font.

`tools/lock-login-test.js` checks sizing and allocation at both monitor sizes and UI scales.
Lock and GDM probes record the capped font and check centering, date and bottom-icon placement;
Claude runs the shell probes. No probe was run in this worktree.
## *Rev 24* Fingerprint on the lock screen (user request 2026-11-11)
With a fingerprint reader, the user saw no fingerprint cue at all in a nested-shell simulation
(`tools/nested.sh --with-ext tools/fake-fingerprint`, which fakes a PRESS reader and plays the stock
gdm-fingerprint info/problem messages). Stock GNOME 51 only queues a HINT message
"(or place finger on reader)" under the entry; Andromeda's bouncer drops it (nothing renders), and
only the ERROR "Failed to match fingerprint" shows. The user chose Android-style (AOSP SystemUI
keyguard, android-17.0.0_r1).

When `FingerprintManager.getFingerprintManager().readerFound` and the fingerprint mechanism is
enabled for the user (stock AuthServices `_enabledMechanisms` has role fingerprint), the bouncer
(lock screen password page, lib/bouncer.js + features/lockScreen.js) shows:
- A fingerprint glyph centered below the password field, in the message row's place
  (icon `fingerprint-auth-symbolic`, our AOSP ic_kg_fingerprint outline), 32 dp, color onSurface
  (light page: lightOnSurface), and under it the line "Touch the fingerprint sensor"
  (AOSP `fingerprint_dialog_touch_sensor`) in the bouncer message style, onSurfaceVariant.
  This replaces stock's "(or place finger on reader)" / "(or swipe finger across reader)" hint
  (for a SWIPE reader say "Swipe your finger across the sensor").
- A bad scan (gdm-fingerprint problem message): glyph and line turn the palette error color, the
  line reads "Fingerprint not recognized" (AOSP `kg_fp_not_recognized`), the existing bouncer
  wiggle runs once; after 1.5 s (motionTime) both return to the idle state. Password errors keep
  their current behavior; a fingerprint error must not clear typed password text.
- Success: verification-complete with the fingerprint service swaps the glyph to the lock-open
  Material symbol (`lock_open` rounded) with a 150 ms cross-fade, then the normal unlock runs.
- No reader / mechanism disabled / fingerprint setting off: nothing is added (no empty gap).
- Typing a password keeps the fingerprint glyph and line; a password error message replaces the
  line text only while it shows.
Not on the login screen (gdm) in this revision, and not on the curtain.
Colors from the greeter/lock palette like the other bouncer text; light page variants included.
Animations through lib/motion.js. Teardown restores stock message handling.
Probe: fake the reader as tools/fake-fingerprint does (FingerprintManager reader type PRESS,
checkReaderType stubbed, then `_handleOnInfo('gdm-fingerprint', ...)` /
`_handleOnProblem('gdm-fingerprint', ...)` on the auth service that has `_fingerprintManager`),
check glyph + line visible with the right text and color in dark and light, the error state +
wiggle, return to idle, no glyph without a reader, no CRITICAL; save lock-fingerprint-*.png in
shots mode.

## *Rev 25* Fingerprint morphs (user request 2026-11-11)
After seeing Rev 24 in the nested simulation the user asked: "The fingerprint symbol should morph
into an exclamation point before morphing back to the fingerprint. At the end of the demo, do a
login successful on the fingerprint to see how that would look like."
Android 17 draws these as Lottie animations in AOSP SystemUI (Apache-2.0), `packages/SystemUI/res/raw/`
at android-17.0.0_r1: `fingerprint_dialogue_fingerprint_to_error_lottie.json` (21 frames @60 fps),
`fingerprint_dialogue_error_to_fingerprint_lottie.json`, `fingerprint_dialogue_fingerprint_to_unlock_lottie.json`
(31 frames), plus `..._fingerprint_to_success_`, `..._error_to_unlock_` (vendored, gitignored, in
`tools/icons/vendor/aosp-android-17.0.0_r1-lottie/`). 80x80 canvas, shape layers only (ty 4), no
parenting, mattes or masks; shapes used: gr, sh (static and animated path vertices), st, fl, tm
(trim start/end/offset), tr (animated scale/opacity/position); keyframes with bezier in/out easing.
Layer color tokens: layer `cl` = primary / onPrimary / red200 etc.
- Ship the three used animations (fingerprint_to_error, error_to_fingerprint, fingerprint_to_unlock)
  under `animations/` in the extension (copied verbatim, AOSP header noted in NOTICE.md + a
  SOURCES line), loaded once with Gio (async), parsed lazily.
- `lib/lottie.js`: a minimal player for exactly this subset: parse, sample a frame (keyframe
  interpolation with Lottie's cubic-bezier easing, hold keyframes, path vertex interpolation),
  draw with cairo (Clutter.Canvas/St.DrawingArea repaint per frame; 80 units scaled to the box),
  trim paths applied by flattening and cutting the path by length (cairo copy_path_flat), stroke
  caps/joins/width, fills, group transform stack, layer transform (anchor/position/scale/rotation/
  opacity). Colors come from a caller map keyed by the layer `cl` token, so the lock palette
  colors it: the "fingerprint" ink (onSurface, light page lightOnSurface) for primary/onPrimary
  strokes, palette error for red* tokens. Unknown features: log once and draw what is supported.
  Drive time with a Clutter.Timeline (motionTime(duration)), frame = elapsed * fr, clamp to op.
  No Lottie dependency; no GdkPixbuf/glycin; cheap (the box is 56 px).
- Bouncer (lib/bouncerFingerprint.js): idle draws the first frame of fingerprint_to_error (the
  plain fingerprint) at the Rev 24 size (glyph ~25 px in the 56 px box; size the canvas so the
  80-unit art matches). Bad scan: play fingerprint_to_error (glyph becomes "!", red, with the
  existing wiggle and "Fingerprint not recognized"), hold the error ~1.5 s, then play
  error_to_fingerprint back to idle and restore the hint. Success: play fingerprint_to_unlock,
  then let the unlock proceed (hold verification completion up to the animation's length, capped
  at 600 ms, never block it if animations are off). Reduced motion / animations off: jump to the
  end frame. Replace the Rev 24 St.Icon glyph/lock cross-fade with this.
- tools/fake-fingerprint: after two fail/hint cycles, simulate a successful fingerprint: make the
  gdm-fingerprint service report success so the real stock path unlocks the nested session
  (e.g. emit the auth service's verification-complete for the fingerprint service, the same way
  the real conversation would), screenshot `6-unlocking.png` mid-animation and `7-unlocked.png`.
- Probe lockFingerprint: play each animation and check painted frames (non-empty pixels, red for
  error, the "!" present at the error end frame by sampling the center column), timing within
  a frame of the expected duration, success holds unlock <= 600 ms, no CRITICAL; shots
  lock-fingerprint-morph-*.png (idle, mid, error, back, unlock).

## *Rev 26* Googlebook unlock animation (user request 2026-11-11)
The user first asked for the stock curtain slide-up after a password unlock (seen in the nested
fingerprint demo, where the helper called `deactivate(true)`), then: "Actually, let's use the
Googlebook lock/unlock animation instead of the slide". Real unlocks (password and fingerprint)
arrive as logind's `Unlock`, which stock handles with `ScreenShield.deactivate(false)`: today the
session appears at once.

The initial unlock choreography below is superseded by Revs 27–28.
- On the home path, the reference starts the reveal after **25 ms** and animates it for
  **633 ms**. In the resulting **658 ms** interval, use `s = 25/658` and start ring k
  at `fA = s + (1 − s) × k × 0.08`. Interpolate alpha **0→1** linearly over
  `[fA, fA + (1 − fA) × 0.25]`. From `fA` to the end, scale **0.65→1** and
  translate from **(pivot − item center) × 0.35** to **0** with EMPHASIZED_DECELERATE.
  The desktop page center is the pivot.
- When a window is in front, reveal it with a **0→1** fade over **300 ms** after a
  **67 ms** delay. Use TOUCH_RESPONSE, cubic Bézier **(0.3, 0, 0.1, 1)**, without
  scale or translation.

Andromeda mapping:
- After a successful verification in the unlock dialog (AuthPrompt VERIFICATION_SUCCEEDED, any
  service), the following `deactivate(false)` plays the Googlebook unlock instead of the instant
  hide; other deactivate(false) callers (idle wake while unlocked, parental lock, disable while
  locked, an Unlock with no verified prompt) stay stock. Patch through the existing injection
  helper; overrides fall back to stock once off.
- If no normal window is visible on the active desk (the desktop/home is in front): begin fading
  the lock screen 25 ms after the start (no slide) and play the ring appear on the Andromeda desktop
  layer: desktop icons, folders, widgets, mounted drives (features/desktop.js items) and the
  taskbar's app icons as the hotseat. Pivot = center of the desktop grid's monitor work area.
  Ring values stay exactly as above (scaled by lib/motion.js MOTION_SCALE like other Andromeda
  motion). The curtain fades 255→0 over **200 ms**, STANDARD_ACCELERATE (0.3, 0, 1, 1), also
  scaled by MOTION_SCALE. The **200 ms** curtain fade reveals the rings under Andromeda's blurred, dimmed wallpaper.
- If windows are visible: the lock screen fades out (lockDialogGroup opacity 1→0) over 300 ms
  after 67 ms, TOUCH_RESPONSE, revealing windows and wallpaper underneath (our equivalent of the
  surfaces fading in under the keyguard).
- On lock, replace the stock slide with the fade described in the implementation
  notes below. Review the public AOSP lock transition for comparison.
  [FromGoneTransitionInteractor](https://android.googlesource.com/platform/frameworks/base/+/refs/heads/main/packages/SystemUI/src/com/android/systemui/keyguard/domain/interactor/FromGoneTransitionInteractor.kt)
- The Rev 25 fingerprint unlock morph plays first (it already holds completion up to 600 ms).
- Keep the unlock path cheap (memory: lock-transition jank; no restyles, blur rebuilds or
  relayouts kicked off by the session-mode change during the animation; defer them until done).
  Reduced motion / animations off: instant, like stock.
- tools/fake-fingerprint: model the real flow (stock completion, then deactivate(false) like
  logind) instead of deactivate(true). Add FAKE_FINGERPRINT_DEMO=password: lock, open the prompt,
  type a password visibly, press Enter, deliver a successful gdm-password completion and
  deactivate(false); screenshots p1-typed, p2-unlocking (mid ring appear), p3-unlocked. Also a
  FAKE_FINGERPRINT_WINDOW=1 option that opens a plain test window first (e.g. gnome-text-editor or
  a GJS Gtk window) so the windowed fade path can be seen.
- Probe: verified unlock with no windows → lock group fades from ~25 ms through ~225 ms, desktop items' opacity/
  scale follow the ring timings (corner ring + taskbar start ~25 ms, inner rings later, all at 1 by 658 ms
  ×MOTION_SCALE), no frame > 40 ms informational; with a window → lock group fades over
  300 ms after 67 ms; unverified Unlock stays instant; feature off → stock; no CRITICAL. Shots.

**Implementation / research notes (2026-11-11).** `lib/unlockAnimation.js` hooks
`ScreenShield._continueDeactivate`, after stock `UnlockDialog.finish` / `AuthPrompt.finish`.
That preserves Rev 25's completion hold. It retains the modal and `unlock-dialog` mode until
the visual interval ends, then lets stock release the modal, pop the mode and clear the shield.
The desktop now survives `unlock-dialog`, with input and drops disabled; its pending renders
wait for the reveal to finish. GNOME hides `global.window_group` (including the wallpaper)
in that mode, so verified reveals temporarily show the session surfaces behind the shield.
Cancellation restores their prior visibility. No icon-theme replacement is involved.

Lock entry uses a **0→1** linear curtain fade over **250 ms** with no delay,
scaled by `MOTION_SCALE`. It replaces GNOME's **250 ms** vertical slide and
retains lock-screen-shown, pointer, blanking and activation bookkeeping.
For comparison, the lock and always-on-display transitions use these timings:

| Transition | Timing |
|---|---|
| Unlocked to lock screen | **500 ms** linear driver, lock screen alpha **0→1** over the first **250 ms**. |
| Always-on display to lock screen | **500 ms** linear driver and **500 ms** notification fade, **167 ms** shortcut fade after **67 ms**, **250 ms** device-entry background fade. |
| Unlocked to always-on display | **1300 ms** overall. The top-entry variant uses **1100 ms**, linear, with the range starting at **0.62**. |

The desktop groups items outside-in. The **four** corner cells form the first ring,
followed by each successive perimeter toward the center. A spanning widget joins the
outermost ring it touches. In this revision the taskbar joins the first nonempty group.
The **35%** inward offset, **25/658** start fraction, **0.08** stagger, alpha interval
and transform curves above still apply.

**Rev 26 follow-up (2026-11-11).** Real-GPU frame logs showed the lock fade's clock advancing
through its expensive first paint (0 at 133 ms, 170 at 246 ms, 255 at 484 ms), making the fade
look instant. Lock and unlock now hold their start values for one stage `after-paint`, then
start their ease/timeline from an idle outside the paint stack. Zero-opacity surfaces use
`set_opacity_override(1)` for warm-up and the first zero-time animation frame, then restore
their previous overrides. This follows `DesktopMenuFeature._holdFirstPaint`; initial layout,
texture upload and blur shader work happen before the clock starts. Stock's full-resolution
wallpaper blur remains disabled by `LockScreen.syncBlur()` in favor of the prepared wallpaper.

Stock `activate()` pushes `unlock-dialog` before resetting the curtain. During this lock fade,
Andromeda defers its session-mode feature teardown, taskbar restyling and queued desktop grid
renders until the fade ends. Input remains behind the shield's modal. Deferred work runs after
completion, outside the paint/completion stack; ordinary unlock still retains the mode/modal
until its reveal ends.

All three visual paths have a **GLib watchdog of scaled total duration + 500 ms**, armed before
the first-paint hold: home unlock 1290 ms, window unlock 940 ms, lock appearance 800 ms at the
current MOTION_SCALE. If painting or the Clutter clock stalls, it jumps to the final state and
calls stock completion exactly once. An unmapped stage, absent monitors, an already blanked
shield or cached Mutter `DisplayConfig.PowerSaveMode > 0` skips the visual interval immediately.
Lock completion always calls `_lockScreenShown`, retaining the requested fade-to-black
bookkeeping; a forced completion skips further animated blanking. Cancellation/disable removes
the watchdog, paint hook and pending idle and restores opacity overrides and item transforms.

Checks: `gjs -m tools/unlock-anim-test.js` covers grouping, per-ring intervals, interpolators,
visibility restoration, the Andromeda curtain fade, first-paint holds, lock appearance,
completion, interruption, actor destruction, stock fallbacks and stalled-clock watchdogs
(including stalls before paint and before the start idle). The live probe step is
`unlockAnimation`, also available by itself:
`PROBE_MODE=unlock-animation tools/probe/runprobe.sh /tmp/probe-unlock` (saves home/window
midpoint shots and the unlocked home; frame gaps over 40 ms are informational).

Nested demo: `FAKE_FINGERPRINT_DEMO=password FAKE_FINGERPRINT_OUT=/tmp/unlock-password
tools/nested.sh --with-ext tools/fake-fingerprint` first creates three folders and three text
files in the nested `GLib.get_home_dir()/Desktop`, adds an analog clock through the desktop
host's widget API, and waits for all seven items to be shown and a desktop frame to paint
before locking. The nested HOME is throwaway. It then types a fake password, submits Enter
and saves `p1-typed`, `p2-unlocking`, `p3-unlocked`. Add `FAKE_FINGERPRINT_WINDOW=1` for the window
fade. Without `FAKE_FINGERPRINT_DEMO`, the fingerprint demo retains its failure/hint cycles
and finishes through stock completion followed by `deactivate(false)`.

## *Rev 27* Lock and unlock polish (user request 2026-11-11)
After watching Rev 26 in the nested shell (password demo, sample desktop items, ten pinned apps)
the user said the unlock "could use some polish" and picked: the lock screen fade looks muddy
(the password page dissolves over the desktop), it's too fast / too subtle, and the lock
animation (going into the lock screen) needs work too.
Unlock, home path (no windows):
- Stage 1, the lock UI leaves first: the bouncer content (avatar + name pill, prompt column,
  footer buttons, fingerprint cue; not the backdrop) scales 1 → 0.92 about the screen center and
  fades 1 → 0 over 150 ms ×MOTION_SCALE, EMPHASIZED_ACCELERATE. Nothing of the page may ghost over
  the desktop after this.
- Stage 2, the backdrop (blurred wallpaper + dim/scrim: the rest of lockDialogGroup) fades
  1 → 0 over 250 ms ×MOTION_SCALE, STANDARD (motion.js), starting when stage 1 ends.
- The ring appear starts when stage 2 starts (not at 25 ms), over 658 ms with an 8% stagger,
  a fade over the first quarter of each ring interval and EMPHASIZED_DECELERATE transforms, but slightly more
  visible: scale from 0.5 (Googlebook 0.65) and translation factor 0.45 (Googlebook 0.35).
  Document both as Andromeda adaptations.
Unlock, windows path: stage 1 as above, then the backdrop fades over the windows (Rev 26's 300 ms
TOUCH_RESPONSE, starting when stage 1 ends instead of after 67 ms).
Lock (entering): replace the single 250 ms linear group fade with separate stages: backdrop (blurred wallpaper + dim) alpha 0 → 1 over 250 ms LINEAR; clock group scales
1.08 → 1 and fades in over 500 ms EMPHASIZED_DECELERATE starting at 67 ms; notifications /
media / bottom chips fade in over 500 ms starting 167 ms in. The Android 17
shortcut reference used a 167 ms fade after 67 ms. All ×MOTION_SCALE, with the Rev 26 follow-up first-frame hold and watchdog kept for every
stage. Reduced motion / animations off: instant.
Keep everything cheap (no blur rebuilds or restyles during the stages).
Demo: tools/fake-fingerprint password mode already pins ten apps and adds sample desktop items.

**Rev 27 implementation notes (2026-11-11).** `LockScreen.animationActors()` separates the
prompt (both columns and the fingerprint cue), footer buttons, clock and chips from the stock
wallpaper group, scrim, veil and large-screen card. Unlock keeps those backdrop actors intact
while the UI leaves; the UI stays transparent during the backdrop/ring stage. Late page
transitions cannot repaint it over the desktop. Lock entry fades the individual backdrop
actors so the clock and chips have independent alpha; entering the prompt interrupts that
entry and retains stock's lock-screen-shown/blanking lifecycle.

The **0.5 initial ring scale** and **0.45 inward translation factor** are Andromeda adaptations
of Googlebook's 0.65 and 0.35. Stage 2 has a fresh **658 ms** ring clock, starting ring 0 at
zero instead of waiting 25 ms, with an **8%** stagger, linear alpha over each ring's first
quarter and EMPHASIZED_DECELERATE transforms. UI exit uses EMPHASIZED_ACCELERATE, the home
backdrop STANDARD and the window backdrop TOUCH_RESPONSE, all from `lib/motion.js`.

Every stage has its own first-paint hold, starts its timeline from idle, retains opacity
overrides through its first zero-time frame, and has a GLib watchdog of its scaled duration
(including any delay) + **500 ms**. At MOTION_SCALE 1.2 the unlock UI stage is **180 ms**, home
backdrop/rings **790 ms**, window backdrop **360 ms**; lock backdrop **300 ms**, clock including
delay **680 ms**, chips including delay **800 ms**. A stalled stage completes through stock
once, removing all remaining clocks, holds, sources and actor transforms. No blur rebuild or
restyle is driven by the stage frames. Reduced motion / animations off remain instant.

Superseded by spec 83 B2 (2026-11-25).

## *Rev 28* Taskbar unlock (user request 2026-11-11)
User: "Maybe the taskbar should animate?" The taskbar icons fade in as a row from
**0→1** over **300 ms** ×MOTION_SCALE (accelerate-decelerate) at the start of the
backdrop stage, on both the home and window paths. Desktop items keep their
Rev 27 ring timing. The reference gesture-navigation path completes its taskbar
reveal immediately. [AOSP taskbar keyguard alpha](https://android.googlesource.com/platform/packages/apps/Launcher3/+/da53f62ba77819d20577e94c3f0d59bccaf57342/quickstep/src/com/android/launcher3/taskbar/NavbarButtonsViewController.java)

## *Rev 29* Accessibility moves to the top bar (user request 2026-11-12)
"For the login screen, lets move the accessibility button to the top right next to the quick settings." Supersedes the Accessibility position, size and fill of Rev 19 and Rev 23, and the footer fade of Rev 21/23 for that button. Login screen only; the lock screen has no such button.

- Move stock's `dialog._a11yMenuButton` (keep the instance: its `QuickSettingsMenu`, toggles and signals) out of `_bottomButtonGroup` into the greeter top bar's right side, directly before the Quick Settings indicator (`Main.panel.statusArea.quickSettings.container` in `Main.panel._rightBox`; start side of it in RTL). Restore it to its stock parent and index in `destroy()` (not when `dying`), and never touch it during a map/unmap (AGENTS.md).
- It looks like the other top bar status buttons: same height, padding and hover/active highlight as the Quick Settings button next to it (`top-bar-36`: 36 dp bar, 24 dp highlight), icon `org.gnome.Settings-accessibility-symbolic` at the size the other status icons use, top bar text color. Drop the round 52 fill, the inline `syncA11y` fills and the Rev 23 CSS for it; keep a visible keyboard focus ring.
- Visible on every login page (curtain, users, username, password), whenever the top bar is. It no longer fades or rises with the footer and does not fade out at sign in (the top bar's own sign-in behavior applies).
- Its menu opens downward from the button like the Quick Settings menu (arrow side `TOP`), aligned to the button's end, inside the monitor. Register it with `Main.panel.menuManager` so hover-switching between it and Quick Settings works and only one is open; remove it again on destroy.
- `_bottomButtonGroup` keeps being hidden/faded by the existing code but is now empty (the session button already moved into the prompt), so stop allocating it at left 32. Remove `dialog._a11yMenuButton` from the users and bouncer focus lists in `BouncerFocus`; the top bar is reached with Ctrl+Alt+Tab as for the other status buttons.
- Probe (`SESSION_MODE=gdm`): the button is a child of `Main.panel._rightBox` just before Quick Settings on the curtain, users and password pages; clicking it opens the a11y menu below the bar (menu top ≥ bar bottom); opening Quick Settings closes it; after disable it is back in `_bottomButtonGroup` at its stock index with its stock style. `PROBE_MODE=shots` greeter shots show it beside Quick Settings and nothing at bottom left.

## *Rev 30* Unlock backdrop fades as one image (user report 2026-11-12)
"The weird flicker animation on the overlay fade that happens when you log in from the lockscreen." Seen in a nested shell at slow_down_factor 10 (fake-fingerprint password demo, one test window): during the backdrop stage the lock picture first un-blurs (the sharp stock wallpaper shows through the fading blurred scrim), then the wallpaper-only area gets *darker* (mean luma 77 → 71.6) before it brightens to the desktop (107), with a doubled image (blurred and sharp copies) in between. At normal speed that is a ~100 ms dark pulse.

Cause: `lib/unlockAnimation.js` fades `shield._lockDialogGroup.opacity`, and Clutter propagates a container's opacity to each child separately (no offscreen redirect by default). The backdrop's stacked layers (`_backgroundGroup`, blurred `_scrim`, `_veil`, `_card`) each become translucent over each other and over the desktop, so the composite is not a crossfade.

Fix: for the whole backdrop stage (home and windows paths), set `_lockDialogGroup.set_offscreen_redirect(Clutter.OffscreenRedirect.ALWAYS)` so the group is flattened and its opacity is applied once. Save the previous value and restore it when the stage ends, in `_stop()`, and when the extension disables mid-unlock. Verified by hand in the nested shell: with the redirect the wallpaper area's luma rises monotonically 73 → 106 and the frames show one clean blurred-to-desktop dissolve.

Lock entry (`_appear`, backdrop actors faded one by one with `_paintActors`) has the same structure. Check it at slow speed; if it shows the same un-blur/dip, fade the backdrop as one image there too while keeping the clock and chips on their own Rev 27 timing (for example redirect the group and fade it, compensating the clock/chips child alpha, or move the four backdrop actors' fade onto one flattened actor). Don't touch the timings.

Probe: in the existing unlock probe step, sample the group's offscreen redirect during the backdrop stage (ALWAYS) and after completion (restored); a disable mid-stage restores it. Also sample the mean luma of a wallpaper-only region on each stage frame (stage screenshot or a recorded per-frame value) and check it never decreases by more than 1 between frames.

## *Rev 31* Lock screen notification rows are opaque (user request 2026-11-13)
"Since we're no longer using blur UI anymore, remove blur from the notification on the lock screen." Reverses Rev 18 and returns to Rev 15's rows: no `addWallpaperBlur` on lock screen notification rows, whatever `popup-blur-enabled` or power saver say. Rows use the opaque card fill with its hover and active layers, the same as the tray. The blurred-row and `andromeda-blur-disabled` rules in `dynamicColor.js` and `stylesheet.css` go, and the static stylesheet's fallback row fill is the opaque `#1d2024`, not the 0.92 one. Teardown still removes any `chromeos-blur` we left on a stock row and restores the stock state, so `disable()` while locked leaves nothing behind. Blur stays on the curtain scrim, the bouncer card, the login screen and the overview cards; `popup-blur-enabled` keeps controlling those.

*2026-12-16:* with Frosted glass on, the cards are glass (spec 136 Rev 3). With it off this revision still holds.

## *Rev 32* The screen stays on for 15 s after locking (user request 2026-11-19)

User: "when locking the screen, GNOME turns off the display almost immediately. Lets change
this so it turns off after 15 seconds. Fade the screen to black at the 15s, just like how
GNOME does it".

`lib/lockBlank.js` arms a 15 s core idle watch with `add_idle_watch_full` when a manual lock is
shown. `START_NOW` starts the count at that point, and input restarts it. `UNINHIBITABLE` lets
blanking proceed despite app idle inhibitors. The watch runs GNOME's 300 ms short-lightbox fade,
scaled by stock motion settings. When the fade completes, the shield goes active and
gnome-settings-daemon blanks the display.

Input that cancels this fade while the shield is still locked and inactive starts a fresh 15 s
watch. Once active, the shield follows stock wake and re-blank behavior. Unlock and a new lock
clear the previous wait and fade tracking. Disable disconnects the lightbox handlers.

Idle locks, failed unlocks and the greeter use stock. Session IDLE drops a pending watch. Suspend
during the wait or a lock shown during suspend uses an immediate fade to release the logind delay
inhibitor. Disable also fades immediately if a watch is pending. This behavior is always on with
the lock screen feature.

`tools/lock-blank-test.js` covers the flags, fade cancellation and teardown. `PROBE_MODE=lock-blank`
checks the initial wait, stock fade and unlock cancellation. The dark-theme probe unlocks directly
when Rev 32 is in use and checks that both lightboxes are hidden.

## *Rev 33* The login screen copies the session's displays and cursor (user request 2026-11-22)
"When installing the gdm configuration with andromeda, also apply monitor refresh rates to gdm, along with cursor
theme (and fractional scaling)." Applies to the helper's `install` and `configure` (`helper/andromeda-admin`, run
through `gdm-install.sh`, prefs and setup). No new subcommand and no change to the pkexec argument shapes. Supersedes
the hard-coded `cursor-theme='Andromeda'` of spec 80 section 7's "Login screen" bullet.

The helper runs as root, so everything below follows the wallpaper's rules (`read_greeter_assets_as_user`): the
installing user's files are read only by a child that has dropped to that user (`PKEXEC_UID`/`SUDO_UID`), are
validated in the root parent again, and a missing or invalid item prints one line and is skipped. It never fails the
install. Root never follows a symlink into the user's home or into a directory an unprivileged account owns.

**1. Displays (refresh rate, variable refresh, fractional scale, layout).**
- Source: the user's `$XDG_CONFIG_HOME/monitors.xml` (`~/.config/monitors.xml`), a regular file of at most 256 KiB.
- Validation: UTF-8 XML with no DOCTYPE, entity or processing instruction (other than the XML declaration). The root
  is `<monitors version="2">`, and every element name is one mutter's v2 store reads: `monitors configuration
  layoutmode logicalmonitor x y scale primary transform rotation flipped monitor monitorspec connector vendor product
  serial mode width height rate ratemode flag underscanning maxbpc rgbrange colormode presentation forlease disabled`
  (everything mutter 51's user-file serializer writes). Anything else
  rejects the whole file. Keep the user's bytes; don't re-serialize.
- Destination: GDM 49+ runs the greeter as a dynamic user whose config home is `/var/lib/gdm/seat0/config` (owned by
  that user, 0700; `/var/lib/gdm/.migrated-dyn-users` marks the layout). Write `monitors.xml` there; open every path
  component with `O_DIRECTORY|O_NOFOLLOW`, write a temp file in the directory, `fchown` it to the directory's owner and
  group, 0644, and `renameat` it into place. If the directory doesn't exist yet (the greeter never ran), print that the
  displays apply after the next install once the login screen has run, and skip. Install, configure and uninstall
  hold one operation lock from the system transaction through the display update, so they can't interleave.
- `XDG_CONFIG_HOME`: pkexec strips it; always read `~/.config` (no change to the argument shapes for this). Older GDM with a static `gdm` user
  (no marker, `/var/lib/gdm` owned by `gdm`): `/var/lib/gdm/.config/monitors.xml` the same way.
- Ownership: an XML comment `<!-- Copied by Andromeda from the session's displays. -->` right after the root start
  tag marks the file, and a root-owned record `/var/lib/andromeda/greeter-monitors` says we installed one (mutter can
  rewrite the file and drop the comment). The greeter file is ours when it is marked or the record exists. If an
  unowned greeter `monitors.xml` is there and no backup exists, move it to `monitors.xml.andromeda-backup` first; if a
  backup already exists, keep the backup (it is the pre-Andromeda original) and overwrite the file.
- Fractional scale needs nothing else: GNOME 51's mutter has no `experimental-features` gate for it.
- A later display change in the session reaches the login screen at the next `configure` (prefs' Login screen
  switches and setup run it). No live export.

**2. Cursor theme and size.**
- The child reads the user's `org.gnome.desktop.interface` `cursor-theme` and `cursor-size` (dconf read as the user;
  no `gsettings set`, no D-Bus needed). Theme names must match `[A-Za-z0-9][A-Za-z0-9._ +-]{0,63}`; sizes are integers
  8..256. Default values (`'Adwaita'`, `24`) write nothing.
- If `/usr/share/icons/<name>` is a theme we didn't copy (no marker; a real directory or a root-owned symlink with
  `cursors/`), use it as is (this covers the packaged `Andromeda` theme from spec 80 section 7). Mutter 51's Xcursor
  search path has no `/usr/local/share/icons`, so a theme found only there doesn't count.
- Otherwise, if the theme is in the user's `~/.local/share/icons/<name>` or `~/.icons/<name>`, the child streams it to
  root as the extension tree already is (`write_extension_tree`/`unpack_extension_tree` limits). Accept only
  `index.theme`, `cursor.theme` and `cursors/*`; every regular file under `cursors/` starts with the Xcursor magic
  `Xcur`; symlinks only as `cursors/<alias>` → a bare name of another file in `cursors/`; no other file types; 64 MiB
  and 2,000 entries at most. Root installs it, or refreshes our earlier copy on every `configure`, to `/usr/share/icons/<name>` (dirs 0755, files 0644, root-owned) with a
  `.andromeda-managed` marker, staged in the transaction. It replaces an existing `/usr/share/icons/<name>` only when
  that one has the marker.
- The greeter keyfile (`dconf_contents`) gets `cursor-theme='<name>'` and, if not default, `cursor-size=<n>` under
  `[org/gnome/desktop/interface]`. Keep spec 80's fallback: when nothing came from the user (no installing user, or
  the read failed) and `/usr/share/icons/Andromeda/cursor.theme` exists, still write `cursor-theme='Andromeda'`.
- `/etc/dconf/db/gdm.d/95-andromeda-cursor`, the drop-in from the OS branding `install_theme.py --system`, outranks
  our 90 file. Delete it in the same transaction when its first line starts with
  `# Andromeda OS cursor theme for the login screen` (the branding file adds a source note after it); leave any other
  file alone. Uninstall and purge delete it too (spec 28 Rev 7 B), with the matching `95-andromeda-os-sound`.

**3. Uninstall and purge.** Remove the greeter `monitors.xml` when it is ours (marked or recorded) and put the backup
back if there is one, then delete the record; remove a
`/usr/share/icons/<name>` that has our marker; the cursor keys go with `90-andromeda`. A file without our marker is
never touched.

**Testing.** `tools/helper-test.sh` in test mode (temp roots; no root, real dconf or `/var/lib/gdm`): a valid
`monitors.xml` is copied with the marker and the directory's owner; DOCTYPE, an unknown element, an oversize file and
a symlinked source are rejected with the install still succeeding; an unmarked existing file is backed up once and
restored on uninstall; the dynamic and static GDM layouts; a theme found system-wide is only referenced; a user theme is
copied with the marker and rejects a non-Xcursor file, an escaping symlink and an unmarked existing system theme;
default cursor values write nothing; the 95 drop-in goes only with its known first line. Live check (owed): the user
runs `sudo ./gdm-install.sh configure` and logs out; the login screen shows 120 Hz VRR at 1.667 on the laptop panel
(and 144 Hz at 1.5 with the Dell attached) and the Andromeda cursor.

## Security lows (2026-11-23)

11-19 L16. Greeter images are limited to 8192 pixels per axis and 32 Mi pixels before decoding.
The wallpaper, startup cover, and blur use private checked snapshots. The installer checks the
image before copying it, and rejected images use the existing stock or solid-color fallback.

Snapshot disposal is idempotent. A temporary-file cleaner can remove the file or directory
before GDM tears down. Missing paths are ignored and other deletion errors are logged so the
greeter can finish restoring stock actors and methods.

The live export publishes the current palette even when artwork export fails, including when a
source within the image limits exceeds them at the primary monitor's cover size. The live
`palette.json` records the rejection in `artworkRejected`. GDM uses that palette with the
solid fallbacks for the wallpaper, startup cover and blur. A successful artwork export clears
the rejection, and the saved image identity is invalidated before replacing either image.

An export interrupted between the wallpaper copy and cover.jpg (logout or power loss mid-write) can leave the greeter with the new wallpaper and the previous cover/palette until the next login re-exports; state stays 'pending' so the pair is always rewritten.
A wallpaper file replaced on disk after the exporter's size check and before its copy can still reach the greeter; GDM's own byte limit then rejects it and the greeter falls back to the installed theme (fails closed) until the next export.

## *Rev 34* Several users, paged user grid, per-user wallpaper, light small-display sheet (user request 2026-11-30)
User requests after trying the login screen with several accounts: "When there's multiple users, swiping up from the
login screen should show the row of users instead of defaulting to the last signed in user. There is no animation when
clicking on the user... we shouldn't have a bottom arrow next to the user name; the back button should take the person
back to the row of users. The row of users aren't middle aligned... When entering in other user name, the animation
glitches out. Instead, enter password + field should fade in quickly, and the user account picture should not animate
at all. Also, make sure that each user's wallpaper gets applied when selecting them." Plus: many accounts, a hidden user
list, and "on a smaller display, the wallpaper goes dark... it should stay light with blur, just like on a bigger
display" (lock screen too). Mockups: the "Andromeda login: multiple users (animated)" canvas, boards A, B, C, D, E, F1.
Supersedes, where they conflict: Rev 3's preselected password step and name-pill chevron, Rev 14's 150 ms list/prompt
cross-fade, Rev 19's "row scrolls", Rev 22's full-screen bouncer dim, Rev 23's Back-to-curtain on the login password
step with several users.

Users below means the items stock's user list shows (not system accounts). "Several users" means 2 or more items and
the list is not disabled (`disable-user-list`).

### A. User grid and navigation (`features/loginScreen.js`, `stylesheet.css`)
1. **Swipe up / click / key on the curtain** with several users opens the users page, not a password step. With one
   user it opens that user's password step as today. With a disabled list it opens the username step (E).
2. **Centered.** The block of avatars and names (not the Other user button) is centered on the monitor both ways:
   its vertical center within 1 logical px of the monitor's center y, at scales 1, 1.667 and 2 and with Large Text.
3. **Sizes.** Up to 3 users: one row, 190 avatars, names as Rev 19. From 4 users: a grid of 120 avatars (Rev 19's
   small size), at most 5 per row and 2 rows, each row centered; rows 32 apart. A page holds 10 users.
   Narrow monitors: when 5 columns plus the arrows (24 px gap, 40 px button, 24 px margin each side) don't fit the
   monitor's logical width, use 4, then 3 columns, keeping 2 rows; a page then holds columns x 2 users. Never fewer
   than 3 columns; below that the arrows overlap the outer items' margins rather than shrink the avatars.
   Known limit: a width change that reaches allocation without a monitor or scale signal (only synthetic in tests)
   can paint one frame with the previous page membership before the idle repack; monitor/scale changes repack first.
4. **Pages (more than 10 users).** Pages of 10 in stock's order. A round 40 px arrow button sits 24 px outside the
   grid's widest row, vertically centered on the block: "next" on the right while a next page exists, "previous" on
   the left while a previous one exists (mirrored in RTL). Page dots (8 px, 8 apart) 24 below the block. Next/previous
   also by swipe, PgUp/PgDn, and arrow-key focus moving past the page edge. A page change slides the grid by one page
   width, 250 ms emphasized decelerate; the incoming page is centered on its own (a 4-user last page is one row).
   Reduced motion or animations off: instant. Accessible names: "Next page of users", "Previous page of users".
5. **No chevron.** The password step shows the user's name as a plain label under the avatar (no pill button, no
   chevron, not focusable). The Rev 23 focus order loses "name".
6. **Back** on a listed user's password step returns to the users page (the reverse of B). With one user or a
   disabled list Back returns to the curtain as today. On the users page, Escape and a swipe down return to the curtain;
   the users page has no Back button (Rev 23).
7. **Preselected user** (curtain wallpaper, the one-user case, the first focused grid item): the user with the most
   recent AccountsService `LoginTime`, else stock's first item.

8. **Keyboard on the grid.** Left/Right move in reading order across rows (Right on a row's last item goes to the
   next row's first); only Right on the page's last item / Left on its first item changes page (when that page
   exists, else nothing). Up/Down move by a column only when that row exists, else nothing.
9. **Escape = Back** everywhere on the login screen: one level up. Password step (listed user, several users) and
   both Other user steps (several users) -> users page; one user or a disabled list -> curtain; users page -> curtain.

10. **Timed login (GDM automatic login after a delay).** Our grid only keeps the stock countdown working: the indicator
   sits below the centered avatar and name block, the grid drops a removed item from its caches at once, and a page
   jump to a non-adjacent page switches instantly. Stock's countdown, its batch, and what happens when the timed
   account is removed or locked during the countdown stay exactly as in stock GNOME Shell 51 (stock leaves its 33 ms
   indicator timeout running on a destroyed row; that is a known stock limitation we don't patch).
   A countdown that starts while the curtain is up runs behind the curtain (pre-Rev 34 behavior, unchanged).
   Known limit: a timed-login focus or jump request that arrives while a page slide is still running may land on
   the slide's target page instead of the requested row; the countdown itself is unaffected.

### B. Choosing a user (shared-element motion)
On a tap/Enter on a grid item:
- A `Clutter.Clone` of the tapped avatar glides from its grid slot to the password step's avatar slot, scaling to its
  size, 300 ms emphasized decelerate; the real password-step avatar is shown when the clone lands.
- The other items, all names and the Other user button fade out in 120 ms; the page arrows and dots too.
- The selected user's wallpaper cross-fades in (C), 300 ms, starting with the glide.
- Title, field, session line, Back and Sign in fade in over 150 ms starting 120 ms after the tap.
- Back plays the same in reverse (clone glides back to the item's slot on the current page).
- Starts at the tap without waiting for PAM's first prompt, after one painted frame, as Rev 14. Inputs during the motion
  follow Rev 14's rules (ignored clicks; Back/Escape/swipe/sign-in/disable jump to the end first).
- Reduced motion or animations off: no glide; a 100 ms cross-fade.
- Never runs stock's `cloneAndFadeOutActor`; no frame may paint a grid item outside its slot or the clone outside the
  line between the two slots (the probe's per-frame watcher, extended to the grid).

### C. Each user's wallpaper (`lib/greeterExport.js`, `lib/greeterTheme.js`, `lib/wallpaperBlur.js`, `helper/andromeda-admin`)
1. **Storage.** A root-owned `/var/lib/andromeda/greeter-users/` (root:root 0755) holds one `<uid>/` per human account
   (owned by that uid, 0755), created only by root: the helper's `install`, `configure` and `refresh-login` create the
   parent and one directory per passwd entry with `UID_MIN <= uid <= UID_MAX` (`/etc/login.defs`), with `dir_fd` and no
   symlink following, never reading inside a user's directory; they remove directories whose uid has no passwd entry.
   `uninstall`/purge delete the tree. Never under `/var/lib/andromeda/greeter` (its owner could replace a subtree).
2. **Export.** Each session writes its own `greeter-users/<uid>/`: `cover.jpg`, `palette.json`, `state`, with today's
   order and rules (state `pending` first, `state` last; silent no-op when not writable). No raw wallpaper copy per user.
   The legacy shared directory is still written by its owner exactly as today and stays the device theme (shell theme,
   blur flag, fallback wallpaper/cover).
3. **Reader.** `readGreeterUserTheme(uid)` builds the path from the integer `user.get_uid()` only. The cover is opened
   `O_NOFOLLOW|O_NONBLOCK`, must be a regular file owned by that uid, at most 16 MiB, a JPEG within the existing size
   limits, decoded in the image helper off the main thread. Missing, invalid or `artworkRejected`: the shared backdrop.
   If the user's `state` equals the shared one (same export), the user is the shared one: no extra decode.
4. **Where it shows.** Curtain: the preselected user's wallpaper. Users page: the current wallpaper, blurred. Picking a
   user cross-fades to theirs (B), blurred, through a second backdrop layer with eased opacity (no CSS transition, no
   restyle in the fade); Back cross-fades to the preselected user's. **Sign-in keeps the selected user's wallpaper**
   until the greeter is torn down, so it stays while their session loads. Other user and a disabled list always use
   the shared wallpaper, so a typed name never reveals whether an account exists.
   **Cold pick (decided 2026-11-30):** the pick never waits for loading. If the selected user's scene isn't ready
   when the glide starts, that visit to the password step stays on the shared scene with no later switch (a late
   switch would restyle the visible prompt); the result is cached for the next visit.
   **Known limits (Beta 4, follow-up owed):** after a scene timeout the curtain may keep the shared wallpaper until
   the next visit; a request that reuses the on-screen texture during a blur refresh can stay pending and stop later
   prefetch (later picks then use the shared scene) — fix first; Back after a timeout can briefly show the shared
   wallpaper before its blur; a header-valid but truncated cover whose identity matches the shared export can still
   enable that user's (validated) palette.
   Startup-cover handoff limits (follow-up): with the shared wallpaper missing, the last user's cover fades to the
   black curtain; after a startup monitor change a slow reload can show black borders briefly, and a stalled cover
   decode can end by the 4 s watchdog without the matched fade; a late wallpaper upload during the cover fade can blend
   two images; the probe's cover replay can fail (not hang) if the watchdog fires first.
5. **Load cost.** Preload the preselected user's images under the startup cover. On the users page, prefetch decoded
   bytes for up to 3 more users on the current page, one at a time at idle; upload the texture in its own frame before
   the fade starts; keep at most 2 user textures and release the outgoing blur entry after its fade. Main-thread blocks
   stay within the probe's 50 ms per block / 80 ms total bound.
6. **Startup cover.** The greeter writes the last signed-in uid (digits only) to its own config home at sign-in and
   uses that user's `cover.jpg` for the next startup cover, else the shared cover.
   The cover hands over to the settled curtain only when it paints the same image and dim (start frame == end
   frame; a different preselected user is swapped under the opaque cover). On a monitor or scale change during startup
   the current image stays, zoomed to cover the new monitor, until its replacement or the curtain is ready; image and
   dim then change in the same frame. The login wallpaper covers the primary monitor (as before Rev 34).

### D. Typed username (Other user and a disabled list)
The username step shows the generic avatar. After Next, only the title ("Enter username" → "Enter password"), the field
contents, the typed name under the avatar and the Next/Sign in label cross-fade, 100 ms, no translation. The avatar and the name well don't move, fade or
rescale. Replaces `_crossFadePersona`'s 24 px slide and 200 ms fade for this step (the persona overlay is not used here).

### E. Disabled user list
Swipe up goes straight to the username step (D); no grid, no Other user button; Back returns to the curtain.

### F. Small displays keep the light blurred look (lock and login; `lib/lockCurtain.js`, `lib/bouncer.js`)
Without a card (`card._geometry` null, below 1600x900 logical), the password step in light mode is a full-screen
"sheet": the wallpaper blur plus the card's light tint (surfaceContainerHigh at 58%, no frame, no radius, no shadow)
instead of black 32%; text, field, eye and footer use the card's light-mode ink (Rev 20). The curtain → bouncer
progress interpolates black `curtainDim * (1-p)` beneath the tint at `p`, as the light card does. Dark mode is
unchanged (blur + black 32%, light text). Same on the lock screen's bouncer. Contrast: dark text on the 58% tint stays
at or above 4.5:1 over a black wallpaper.

### G. Each user's colors
Decided 2026-11-30 (built with part C): **the palette belongs to the wallpaper shown**; the selected user's colors
and light/dark switch in the same step as their wallpaper, never one without the other.
- **Derived, not trusted.** The greeter derives the user's palette from a validated `theme` block
  `{seed, style, contrast, light}` written into that user's `state` (atomically, with the cover identity), through a
  pure lib function shared with the session exporter (`buildScheme` and the role mapping in
  `features/dynamicColor.js` `_exportGreeterPalette` move to `lib/`; `readPalette`'s body becomes
  `paletteFromData`). Hex roles in a user's `palette.json` are ignored. Read with the O_NONBLOCK|O_NOFOLLOW fd + fstat
  pattern, at most 64 KiB. Derive at idle after the list loads (one user per idle, cached by uid), on demand at a pick.
- **Per-user roles:** card/sheet fill, title, field, message and error ink, Back and Sign in, the name label and avatar
  fallback; on small displays everything painted on the sheet (bottom button group, the panel's light-ink class); the
  clock ink whenever that user's wallpaper is behind it. Every on-sheet ink reads one `sceneLight`.
- **Device theme stays:** menus (quick settings, session, accessibility, power), the keyboard, the grid's hover/focus
  ring, `dialog.style` and the `andromeda-login-light` class on the dialog root (no restyle of the whole dialog). The
  users page keeps today's fixed light-on-blur ink. Blur on/off stays the device flag.
- **When:** applied at the start of the users → password-step transition while the prompt and card are still hidden,
  so the restyle lands on the frame before the fade; nothing restyles during the 300 ms fade (every `_sync` style write
  compares strings first). Small displays: two CSS-colored sheet layers, the incoming one styled at opacity 0, then its
  opacity eased with the wallpaper. Back returns to the device palette after the reverse fade hides the prompt.
- **All-or-nothing fallback** to the device palette and shared wallpaper: missing/invalid cover or `theme`, a typed
  username, Other user, a disabled list, greeter high contrast.
- **Lock screen:** unchanged; it already uses the session user's palette (`readSessionBouncerPalette`).
- **Cost:** derivation measured 1.3 ms median, 7 ms worst; probe: main-thread block <= 50 ms across a pick and zero
  `style-changed` on the card, prompt and buttons between fade start and end, at scales 1, 1.667, 2. A unit test sweeps
  seeds/hues for text-on-fill contrast >= 4.5:1.
Parts A, B, D, E and F use the device palette until part C lands.

**Fix (2026-12-01).** A pick keeps the incoming user's prefetched Shell stylesheets in the bounded cache
until the wallpaper commits. The users page previously stopped requesting them at the start of the glide,
so the cache could discard them and repeat stylesheet preparation around the pick. Missing stylesheets
are prepared at idle after motion settles, including when a pick starts during the stylesheet reads.
The probe also times synchronous stylesheet generation inside the existing 50 ms per-block and 80 ms total
budget. The wallpaper, palette and avatar still fade together on the same schedule.

After the stylesheet reads, preparation checks the committed scene and current page again. A page
slide that finishes during the reads can retire the old page's prefetch before it generates CSS.
The probe forces a cold stylesheet build with a warm wallpaper and measures through both the scene
settling and CSS generation. It measures the Rev 38 theme swap separately. St parses each greeter
stylesheet offstage at idle, one sheet at a time, and reuses the parsed theme while its set is cached.
The settled swap skips identical sets and restyles the live greeter once when the theme changes.

### Probe (`tools/probe/probe-ext/extension.js`, gdm mode, scales 1, 1.667, 2, Large Text)
Fake users through `list.addUser` (as the existing `GreeterProbeUser`): 1, 3, 9 and 14 users. Checks: A1 page after
the swipe for each count; A2 block center; A3 sizes and per-row counts; A4 page count, arrow visibility, slide end
positions, keyboard and swipe paging; A5 no chevron/pill; A6 Back targets; B per-frame watcher (no stray item or clone
frame), clone end rect equals the real avatar rect within 1 px, end opacities; C a per-user fixture directory (probe
env override) with two covers: cross-fade reaches the picked user's texture, shared fallback for invalid/missing/foreign-
owned files, Other user keeps shared, sign-in keeps the picked one, main-thread block bounds; D avatar well transform
and opacity unchanged across the username → password step; F lock and login sheet colors at 1366x768 light and dark.
Helper tests (`tools/helper-test.sh`): directory creation, ownership, pruning, no-follow, uninstall.

## *Rev 35* Long names and a roomier grid on large displays (user request 2026-11-30)
User, after trying 20 accounts in a nested login screen: "If the display is large enough (same size as when it'll use a
card and unblurs the entire screen), the user accounts, paginated buttons on the bottom, and the left/right arrows
should be further apart to make use of the extra space." And: "For long names ... two lines and then truncate, or ... a
ticker ... When selecting the account with the long name, it should have more characters before truncating." The user
approved the recommendation below (two lines, no ticker; wider 1-3 user row on large displays; R3's known limit).
Amends Rev 34 A3/A4 sizes on large displays only; the sheet layout keeps Rev 34's values.

Background: stock `UserWidgetLabel.vfunc_allocate` (ui/userWidget.js) paints the login name instead of the real name
whenever the real name's natural width exceeds its allocation, and the list item's accessible label follows it. So today
a long real name shows as "samantha" in the grid, and screen readers read the login name.

### A. Grid names: two lines, then an ellipsis (`features/loginScreen.js`, `stylesheet.css`)
1. Every grid item (1-3 user row and the 4+ grid) shows the user's real name, or the login name when the real name is
   empty, centered, on up to 2 lines: wrap `Pango.WrapMode.WORD_CHAR` (a word with no break point breaks inside it),
   `Pango.EllipsizeMode.END` on the second line. Never the stock real-name -> login-name swap. No ticker or marquee.
2. The name is a new `LoginNameLabel` (St.Label subclass, `GObject.registerClass`) modeled on `CatalogLabel`
   (`features/qsEdit.js`), always on (not only with Large Text): preferred height and allocation come from
   `wholeLineHeight(this, width, height, 2, Pango.WrapMode.WORD_CHAR)` (`lib/textLayout.js`), never from 2 x a constant,
   so Large Text and tall scripts (CJK, Arabic fallback fonts) grow the row. Measure the same layout that paints:
   width = slot, `WORD_CHAR` wrap, `EllipsizeMode.END`, `set_height(-2)` (at most 2 lines), taking the ink and logical
   extents of the ellipsized result, so a fallback glyph on the ellipsized line can't paint below the row. Label width = slot width. Keep
   `text-align: center` in CSS (St resets `line_alignment` from it on restyle); RTL ellipsizes at the logical end.
3. Dressing (`_dressItem`): hide the stock `widget._label` (give it a persistent accessible state per AGENTS.md), insert
   the new label at its index with style class `user-widget-label` so the existing font rules apply, and update its
   text on the user's `changed` and `notify::is-loaded`. `item.label_actor` = the new label, so the accessible name is
   the full real name. Undress (disable): destroy the new label, show the stock one, restore
   `item.label_actor = widget.label_actor`.
4. Rows: a row is as tall as its tallest item; names hang top-aligned under the avatars; the row gap is measured from
   the tallest item (`loginGridGeometry` already takes per-item heights). Rev 34 A2 centering (within 1 px) holds with
   mixed one- and two-line rows. Arrows and dots follow the current page's block as today.
5. Rev 34 B is unchanged: names fade with the selection box; the clone is the avatar only.

### B. Password step name (`lib/bouncer.js`, `stylesheet.css`)
The prompt is two equal columns (user well on the start half, input on the end half, `dressBouncerPrompt`), so the name
column is half the prompt content (`min(922, cardWidth - 64)`, about 461 px at 922) in both card and sheet layouts.
The chosen listed user's plain name (`dressBouncerUser(..., {plainLabel: true})`) shows the real name (login name only
when the real name is empty) on one line with an end ellipsis at that column's width: about 40 characters instead of
~20 at 248 px. Never stock's real-name -> login-name swap: like A3, hide the stock `UserWidgetLabel` (persistent
accessible state), insert an own single-line label with the same style class, point the accessible label at it, and
restore all of it in undress. One line keeps the avatar, title and field positions independent of the name, so the
Rev 34 B glide target stays stable. The listed-user label has no `max-width` (the column bounds it). The typed-username
(Other user) label keeps its 248 px cap through a class only that path adds (`andromeda-login-typed-name` on the user
widget, rule `.andromeda-login-typed-name .user-widget-label { max-width: 248px; }`), never matching the listed-user
label. The lock screen's 248 px name pill is unchanged.
Known limit: Christopher-length names (about 490 px at Large Text 1.0) end in an ellipsis on this step.
Known limit: the user well is centered with the name's height, so an AccountsService name change during the 300 ms
glide can move the avatar a few px off the clone's end point; the clone lands and the real avatar shows at its slot.

### C. Large displays (`lib/loginGrid.js`, `features/loginScreen.js`, `stylesheet.css`)
"Large" = `bouncerCardGeometry(primaryMonitor)` non-null (the card layout: >= 1600x900 logical), read from the monitor
in `size()` next to `syncBouncerCard`, never from an allocation, AND the monitor is at least 1600 x 900 in UI px:
`monitor.width >= 1600 * s && monitor.height >= 900 * s` with `s` = St `scale_factor` (in Mutter's physical layout mode
a 1920x1080 monitor at scale 2 passes the card check but would clip 5 wide columns). The card check itself is unchanged. Toggle class `andromeda-login-wide` on the dialog, mark
the grid dirty and queue a relayout; remove the class in disable next to `andromeda-login-many`.

| logical px | sheet (Rev 34, unchanged) | large |
|---|---|---|
| 4+ users: slot / column gap (avatar 120) | 130 / 22 | 200 / 40 |
| 4+ users: row gap | 32 | 48 |
| 1-3 users: slot / gap (avatar 190) | 200 / 38 | 280 / 40 |
| page arrow: size / gap from widest row / edge margin | 40 / 24 / 24 | 40 / 40 / 24 |
| page dots: below the block / between dots (dot 8) | 24 / 8 | 40 / 12 |

- Large mode always has 5 columns x 2 rows (10 per page): 5 x 200 + 4 x 40 = 1160, plus arrows 2 x (40 + 40 + 24) =
  1368 < 1600. Page membership and keyboard navigation don't change between sheet and large monitors except through
  the existing column fallback on narrow sheets.
- `lib/loginGrid.js`: add `loginGridMetrics(many, wide)` returning slot, gap, rowGap, arrowGap, arrowMargin, dotsGap,
  dotSpacing; `loginGridColumns(width, scale, wide)` and `loginGridGeometry(..., metrics)` consume it. Remove the
  hard-coded 130/200, 22/38, 32 and the `(16n - 8)` dots width (it becomes `(dot + spacing) * n - spacing`).
- CSS: item `width` 200 (`.andromeda-login-wide.andromeda-login-many`) and 280 (`.andromeda-login-wide`), placed after
  the existing width rules; `.andromeda-login-wide .andromeda-login-page-dots { spacing: 12px; }`.
- A sheet <-> card monitor change moves the grid slots too; `size()` already finishes a glide or page slide first.

### Known limits
- R3: a 720-high sheet with Large Text and two-line tall-script names in both rows can push the page dots into the
  Other user button. Accepted (user 2026-11-30).
- Grid names are limited to 2 lines through the allocated pixel height (ClutterText passes Pango a pixel height, not a
  line count). With an unusual greeter font (e.g. Noto Sans Arabic as the UI font) Pango can still fit a third line
  that paints ~3 px into the row gap. Follow-up: a label that paints its own explicitly 2-line layout (Fable, after
  Beta 4.1).
- The password-step probe derives its ellipsis expectation from a measurement, so a font regression that makes a
  normal fixture overflow passes as an ellipsis. Follow-up together with the item above.
- Users sharing a long prefix can look alike past the ellipsis; the avatar and the full name on the password step
  tell them apart.

### Tests and probe
- `tools/login-grid-test.js`: metrics for wide and sheet at scales 1 and 2, LTR and RTL; the row gap / face gap /
  `slot.width === avatar + 10` assertions become per-mode.
- Probe (`tools/probe/probe-ext/extension.js`, gdm mode): the Rev 34 grid steps (1, 3, 9, 14 fake users) with long real
  names added (e.g. "Samantha Elizabeth Worthington-Blackwood", "Wolfeschlegelsteinhausenbergerdorff", an Arabic and a
  CJK name). `MONITOR=2560x1600 PROBE_SCALE=1` is large; 1.6666667 (1536x960) and 2 (1280x800) are the sheet. Assert:
  at most 2 lines per name, the name label width equals the slot, the label shows the real name (never the login-name
  fallback), A2 centering within 1 px with mixed row heights, large-mode gaps/arrow/dot positions from the table, the
  password-step name not ellipsized for the test set, the accessible name equals the real name. Repeat with Large Text.

## *Rev 36* Page buttons stay put; the hover ring fades (user request 2026-12-01)
User, with a screencast of the 20-user nested login screen: "the paginated buttons shift, this should be fixed. Also do a
quick fade in and fade out for the ring that goes around the user account when hovered over." Cause of the shift: each
page's block is centered on its own height (Rev 34 A2), and Rev 35's two-line and tall-script names make pages differ in
height, so on a page change the dots jumped ~17 px and the avatar rows ~18 px.
Amends Rev 34 A2/A4 for grids with more than one page; a single-page grid is unchanged.

### A. One layout for all pages (`lib/loginGrid.js`, `features/loginScreen.js` `_allocateGrid` / `_allocateSelection`)
1. With more than one page, compute one shared geometry from every page's items (all grid children, measured at the
   slot width as today): row count = the most rows any page has (2 when any page is full); row i height = the tallest
   item in row i on any page; block width = the widest row on any page; the shared block is centered on the monitor
   (A2's 1 px rule now applies to the shared block).
2. Every page with that many rows lays its rows on the shared row tops (identical y on every page); each row is still
   centered horizontally on its own. A page with fewer rows (a short last page) centers its rows vertically within the
   shared block.
3. The page arrows are vertically centered on the shared block and placed from its width; the dots sit the Rev 35
   distance (24 sheet / 40 large) below the shared block's bottom. Arrows, dots and row tops don't move between pages,
   during a page slide, or when a page change changes which names are on screen.
4. Recompute the shared geometry when items are added, removed or repacked, when a name or its height changes, on a
   text-scale or monitor/scale change, and on the wide toggle; never from `notify::width`/allocation callbacks of the
   items (measure inside the grid's own allocate as today). Measured heights must not depend on which page is mapped:
   before measuring, `ensure_style()` every grid item (and its user widget) outside allocation, in `_syncGrid` and
   whenever an item is added or its name changes, so unmapped pages get their CSS spacing and fonts resolved (probe at
   2560x1600 scale 1: dots moved 632 -> 625 and rows 161 -> 167 on the first visit to page 2).
5. `loginGridGeometry` gets the shared row heights (or a helper `loginSharedRows(pagesHeights, columns)`) so the unit
   test covers it: two pages with different item heights produce identical row tops and identical dots/arrow y.

### B. Hover/focus ring fades (`features/loginScreen.js` `_dressItem`, `stylesheet.css`)
1. The ring is a separate layer that is always painted in `this._devicePalette.primary` (3 px border, same radius and
   2 px gap around the avatar as `.andromeda-login-avatar-ring` today) and fades by opacity, not by restyling its
   border color: St cuts a CSS `transition-duration` short on any restyle (AGENTS.md), so no CSS transition.
2. Fade in when the item gains hover or key focus: opacity 0 -> 255, 120 ms, `STANDARD_DECELERATE`. Fade out when it has
   neither: 255 -> 0, 120 ms, `STANDARD_ACCELERATE`. A reversal mid-fade eases from the current opacity. Reduced motion
   or animations off (`motionEnabled()` false): instant.
3. The ring layer has `x_expand`/`y_expand` true so BinLayout gives it the frame's full size (the padded avatar), not
   its 6x6 border-only preferred size. Structure: replace the `St.Bin` ring with a plain `St.Widget` (BinLayout) holding the ring layer and the avatar (the
   avatar keeps its exact position and size; the Rev 34 B clone still clones the avatar only). Give hidden/non-reactive
   containers a persistent accessible state (AGENTS.md). Restore the stock avatar parenting in undress as today.
4. A palette change (per-user colors, light/dark) restyles the ring layer's color without restarting a running fade.
   During the Rev 34 B glide and page slides the ring follows the item's own fade as today.

### Tests and probe
- Unit (`tools/login-grid-test.js`): A5 above; a short last page centered inside the shared block.
- Probe (`loginGridRev34` step, gdm, 14+ fake users with the Rev 35 long and tall-script names, scales 1, 1.667, 2, LT):
  dots and both arrows have the same allocation on page 1 and page 2 (within 0 px) and on every frame of the slide;
  row-1 avatar y is identical on both full pages; ring layer opacity reaches 255 within 200 ms of key focus and 0 within
  200 ms of losing it, with intermediate values seen when motion is on.

**Fix (2026-12-01).** The Rev 36 probe compares the hidden fixture with its second-row peers.
At Large Text 1.25 the old comparison included a 241 px first-row item and rejected the
233 px fixture even though the controls and row tops stayed fixed throughout paging. The
probe now also checks that the second-row height reserved before paging equals the fixture's
slot height once it maps.

## *Rev 37* Drag or swipe between user pages (user request 2026-12-01)
User: "allow swiping or mouse drag to cycle between pages." Rev 34 A4 lists swipe, but the horizontal `_gridSwipe`
(`SwipeTracker`, `allowScroll: false`) only handles `begin`/`end`: nothing follows the finger, two-finger touchpad
scrolling is off, and a mouse drag doesn't page in practice. Applies to the users page with more than one page.

### A. Inputs (`features/loginScreen.js`, `_gridSwipe`)
1. Touchscreen: one-finger horizontal drag. Mouse: left-button drag starting anywhere on the users page, including on an
   account or between accounts (not on the page arrows, the Other user button or the top bar). Touchpad: two-finger
   horizontal scroll (turn on `allowScroll`, horizontal orientation only) and the stock 3/4-finger swipe. Arrows,
   PgUp/PgDn, arrow keys past the page edge and Rev 34 A4's other paths stay.
2. A drag starts once the pointer or finger moves past the platform drag threshold
   (`global.stage.get_context().get_settings().dnd_drag_threshold`, scaled as stock code does) and its horizontal
   distance exceeds its vertical one. Vertical drags keep today's curtain swipe (swipe down = back to the curtain).
   Two-finger vertical scrolling does nothing on the users page.
3. If the mouse drag must be handled outside `SwipeTracker` (if `Clutter.PanGesture` doesn't take pointer drags here),
   use a `Clutter.PanGesture`/press-motion-release path on the users page that feeds the same `update`/`end`
   handling. Never add a stage event filter with a stage argument (AGENTS.md: pass `null`); prefer actor gestures.

### B. Follow and snap
1. While dragging, the grid's `translation_x` follows the pointer/finger 1:1 (mirrored in RTL), showing the neighbor
   page sliding in from that side exactly as the Rev 34 A4 slide lays it out. Arrows, dots and row tops stay put (Rev
   36). No drag past the first or last page: the tracker's points are only the existing neighbor pages.
2. Release: `SwipeTracker`'s own decision (distance past half a page or a flick) picks the target page; ease
   `translation_x` to it over the `end` signal's duration (clamped 150-250 ms), `EMPHASIZED_DECELERATE`, then commit
   the page (dots, focus, prefetch) exactly as `_changeGridPage` does at the end of its slide. Cancel (no page change)
   eases back to 0 the same way. Reduced motion or animations off: the drag still follows 1:1; release snaps at once.
3. A drag that started on an account never activates it, its hover ring fades out when the drag starts, and keyboard
   focus moves to the new page's edge item as `_changeGridPage` does. A press and release under the drag threshold is
   still a normal click (selects the account, runs Rev 34 B).
4. Inputs during a running slide, the B glide or sign-in are ignored as today (`_pageSlide`, `_userTransition`,
   `_signingIn`); a new drag may grab a release snap that is still easing, continuing from its current translation.

### Known limits (review 2026-12-01, same as stock SwipeTracker behavior)
- A 3-finger touchpad swipe that libinput cancels (a 4th finger lands) commits like an end, as in the overview.
- Overlapping inputs (a touchpad swipe during a held mouse drag, a second touchscreen finger during a drag) are not
  separated per input sequence.
- An RTL grid inside an LTR Shell (only the probe's direction override) maps drag deltas with the Shell's direction.

### Tests and probe
- Unit: the drag-to-page decision helper (if extracted) for LTR/RTL, first/last page, cancel.
- Probe (`loginGridRev34`, gdm, 14+ fake users, scales 1, 1.667, 2): a virtual-pointer left-button drag from an account
  leftwards by 60% of the page width changes to page 2 and doesn't open that account; a 20% drag snaps back; a short
  press-release on an account still opens it; during the drag the grid's `translation_x` tracks the pointer within
  2 px; arrows and dots stay put on every frame; touchpad two-finger horizontal scroll (synthesized smooth scroll
  events) changes page.

## *Rev 38* Login-screen menus take the shown user's colors (user request 2026-12-01)
User, with a screenshot of green Quick Settings over a violet user wallpaper on the nested login screen: "why is the
quick settings green? If it's not possible to tint on the fly, use the colors from the stock andromeda wallpaper as
default." Cause: the greeter's Shell stylesheet (Quick Settings, session/accessibility/power menus, the keyboard) is
generated once at startup in `features/dynamicColor.js` from the shared greeter theme (`readGreeterTheme().shellTheme`,
i.e. the wallpaper of the account that ran `gdm-install configure`), and Rev 34 G kept menus on that device theme
while each user's wallpaper changes. Tinting on the fly is possible with the same generator; this revision does it.
Amends Rev 34 G's "Device theme stays: menus ..." line.

### A. Which theme
1. The greeter Shell theme follows the scene on screen: the preselected user's per-user theme while their wallpaper is
   on the curtain or users page, the chosen user's on the password step, and the device (shared) theme whenever the
   shared wallpaper shows (Other user, typed username, disabled list, high contrast, an invalid or missing per-user
   theme, Rev 34 G's all-or-nothing fallbacks).
2. A per-user theme is the `theme` (seed, style, contrast, light) already validated from the user's `state`
   (`readGreeterUserTheme`); a seed equal to the installed one changes nothing.

### B. When (no restyle during motion)
1. Prepare: generate that theme's stylesheet set at idle when the scene is prefetched (Rev 34 C prefetch order; reuse
   `_preparedSets`, at most the preselected user, the current page's next likely pick and the device theme kept).
2. Apply (install the prepared stylesheet) only when all of these hold: the scene change has finished
   (`_finishSceneChange` committed), no Rev 34 B glide, page slide or curtain motion is running, and no menu (Quick
   Settings, its submenus, session, accessibility, power, keyboard) is open. Otherwise defer and apply when the last
   condition clears. Coalesce: only the latest target is applied; a pick then a quick Back applies nothing.
3. One apply per settled scene. Never during the 300 ms wallpaper fade or the 120 ms ring fade. The login screen's own
   per-user colors (Rev 34 G: card, field, buttons, ink) are unchanged by this revision.
4. Sign-in keeps the chosen user's theme until the session starts. Disable restores the device theme state exactly as
   today's teardown.

### C. Cost (probe)
- Main-thread block per apply <= 200 ms at 2560x1600 scale 1.667; zero stylesheet installs while any fade or slide runs
  (count installs per frame); after picking a user with a fixture theme, Quick Settings opened afterwards uses that
  user's primary color (sample the QS toggle fill); after Back to a shared-wallpaper state, the device primary returns.
- Probe in gdm mode with two per-user fixtures of clearly different seeds (violet and green), scales 1, 1.667, 2.

### Review fixes and known limits (2026-12-01)
- High contrast: turning it on removes the generated stylesheet at once, even with a menu open (as before Rev 38); the
  menu guard applies only to wallpaper-driven theme changes.
- The motion guard also waits for a mapped login banner's opacity transition and for mapped on-screen-keyboard accent
  popups (`.keyboard-subkeys-boxpointer`) to finish, with the same retry when they stop.
- Known limit: a sign-in that succeeds before the chosen user's theme installs keeps the previous theme during the
  sign-in fade (no menu is visible then).

**Fix (2026-12-01).** The GDM keyboard-focus probe checks that the separate Rev 36 ring is mapped,
fully opaque, and paints a 3 px border in the greeter's primary color. The avatar's immediate
parent is now the inset that holds the avatar.

## Rev — Faster greeter scene changes (2026-12-07)

St restyled the entire greeter when the scene theme changed, then did it again when the menu variant class flipped.
The prepared greeter stylesheet now includes the active variant and omits desktop-only rules. The user grid
resolves its hidden styles when it is needed again, and the three-entry theme cache keeps prepared scenes until
another scene needs the space. The separate card probe uses a primary output large enough to fit the 1600×900
logical-pixel cutoff at its configured scale.

## Rev — Yield while preparing login scene colors (2026-12-07)

A user pick with a cold stylesheet could stall the greeter even when its wallpaper was ready.
The greeter keeps preparing likely scenes ahead of time and renders misses in small idle slices.
The shared stylesheet sources are filtered once per variant, and rules for features absent from GDM are omitted.
Changing the user list or closing the greeter cancels pending preparation. The prepared cache still holds three
themes, and the selected theme installs after motion and open menus have cleared.

## Rev — Measure and streamline the account pick (2026-12-07)

Selecting a listed account called prompt setup twice. The greeter now prepares the selected user once and starts
stock verification with that prompt. It sets the prompt's focus style before the users-page transition maps it
and clears the style if verification leaves focus elsewhere. The scene probe records theme swaps while the prompt
was hidden, synchronous restyles and time within the pick, with a separate sample after a forced garbage collection.

## Rev — Warm password styles before an account pick (2026-12-07)

Showing the password prompt could match its styles from scratch, and leaving an account tile could restyle it twice.
When the account grid is idle, the hidden prompt resolves the likely account's focused styles in small slices and
restores its live styles after each slice. The tile clears both focus and selection styles together and keeps its
existing focus ring. The probe times picks with Quick Settings closed and checks menu deferral and idle warming separately.

## Rev — Keep login style warming on stage (2026-12-07)

The prompt warm-up could rebuild an avatar mid-walk and style its detached children, or ask an empty QR widget to render.
It now warms visible, stage-attached St children and skips subtrees with JavaScript style handlers. The prompt stays hidden.
The scene probe records when its largest heartbeat gap starts relative to the pick, the work it overlaps, and the longest
warm slice. The performance limits stay at 50 ms per block and 80 ms of measured work after the pick.

## Rev — Skip Avatar and QR code branches while warming (2026-12-07)

The login prompt warm-up threw when GJS exposed an St style handler as an object, leaving account picks to resolve
styles on demand. The walk now warms visible, stage-attached St widgets and skips the stock Avatar and QR code
branches, whose style handlers rebuild children or generate a code. If a warm slice throws, it restores the prompt
styles, logs the error once, and removes that idle source.

## Rev — Warm the selected account before opening its prompt (2026-12-07)

Stock prompt setup replaced the avatar after warm-up. The grid now prepares the likely account widget and empty
password field, resolves the avatar before visiting its current children, and still skips QR codes.
A theme swap restarts warming for the hidden prompt and the tile's focus-out style. Clock ink samples are
reused at the same wallpaper crop, and the light sheet updates panel buttons after the final fade frame.
The scene probe times picks with prefetched themes and checks a forced cold render separately on the grid.

## Rev — Settle greeter ink and grid changes before redraw (2026-12-07)

The light sheet could stall after the last fade frame while St restyled the panel buttons together.
The greeter warms Quick Settings for likely light picks and switches the buttons in two dispatches before redraw,
so the contrast strip and ink change together on screen. A scroll to a newly added distant account commits the
destination during repack, and hidden prompt warming leaves the grid alone through its first layout.
Hidden row styles refresh outside the theme install, and the generated greeter sheet omits desktop panel selectors.

## Rev — Measure the painted grid clip during a distant account jump (2026-12-07)

A pending relayout could make the distant account probe read the viewport's zero preferred width.
The narrow login layout had already placed the destination items inside its 570 px clip.
The probe now samples the stored clip and item bounds from the first painted frame until the viewport has a current
allocation. A zero-width frame or a destination item outside the clip still fails the check.

## Rev — Defer greeter relayout after display scale changes (2026-12-07)

Clutter text and St icons could invalidate allocations while Clutter updated the login dialog's stage views.
The greeter defers those scale notifications and refreshes its clock, prompt and wallpaper geometry in one idle.
The unused distributor logo and accessibility submenu actors stay unmapped while Andromeda owns the greeter.
Disabling the feature releases pending scale work and restores stock visibility.

## *Rev 39* The boot bar fills with progress and the ending starts at once (user pick 2026-12-08)
Mockups: `07-boot-progress-mockups.html`, option **B**. User: "do the Fill, complete, fade suggestion."

Rev 16's sweeping loop made the bar end at one fixed spot and made the login screen wait up to 2 s: two-step starts
`startup-animation-*` only after the `throbber-*` loop reaches its last frame, and the loop is fixed at 2.0 s. With no
`throbber-*` files the end animation starts on the tick `plymouth deactivate` arrives. `progress-*` frames follow boot
progress (frame `fraction * (N - 1)`, 30 updates a second, estimated from the last boot with a curve that slows near the
end), and two-step shows them only while booting, never for shutdown or restart. 30 frames a second is compiled into
Plymouth. Source: plymouth `src/plugins/splash/two-step/plugin.c` (`start_end_animation`, `view_start_progress_animation`,
`on_boot_progress`), `src/libply-splash-graphics/ply-throbber.c`.

This replaces Rev 16's bar frames, fade frames and `ShowAnimationPercent=2`. Alignment, colors, the 248x540 fade frame
size and its offsets, the helper's enable/disable, the preference row and its text stay as they are.

**Theme file** `plymouth/andromeda.plymouth`:
- `ShowAnimationPercent=1.03`. It stays above 1 so the fade waits for the real end of boot, and two-step divides the
  fill by it, so 2 would stop the bar near 85%. Update the comment above it to say both.
- `[shutdown]` and `[reboot]`: `UseEndAnimation=true`. Everything else stays, including `[boot-up]`.

**Frames**, all written by `tools/build-boot-frames.py`. There are no `throbber-*` files any more; the script deletes
stale `throbber-*.png` and any numbered frame beyond the counts below from `plymouth/`.
- `bar(n)` for `n` from 0 to 230, 238x9 logical px, white RGB with the shape in alpha, drawn at 4x and box-downsampled
  as in Rev 16. The track is a pill (radius 4.5) at alpha 0.22. `n = 0` is the whole track and nothing else. For
  `n >= 1` the fill is a pill from x = 0 to x = `8 + n` (radius 4.5, alpha 1.0) clipped by the track, the track is cut
  away for x < `8 + n + 2` (the 2 px gap), and the rest of the track is dropped when it is narrower than 4.5 px, so
  `bar(230)` is one full white pill.
- `progress-0001.png` to `progress-0231.png` are `bar(0)` to `bar(230)`.
- `startup-animation-0001.png` to `-0015.png`, 248x540 with the bar at `ox = 5`, `oy = 265` and Rev 16's one-layer
  formula, all with `bar(230)`: `black = 0` for frames 1 to 3 (the bar completes), then
  `black = smoothstep((i - 3) / 12)` for frames 4 to 15. Frame 15 is opaque black.
- `shutdown-animation-0001.png` to `-0048.png`, same size and offsets. Frames 1 to 36 are
  `bar(floor((1 - smoothstep(i / 36)) * 230))` with `black = 0` (the bar drains in 1.2 s). Frames 37 to 48 are `bar(0)`
  under `black = smoothstep((i - 36) / 12)`. Frame 48 is opaque black and stays on screen until the power goes.
- The script asserts the offsets `(5, 265)`, that `progress-0001` has no pixel above the track's alpha, that
  `progress-0231` has no pixel at the track's alpha, and that the last startup and shutdown frames are opaque black.

**Helper** (`helper/andromeda-admin`):
- `PLYMOUTH_FILES` becomes the theme file plus the 231 progress, 15 startup and 48 shutdown frames.
- New action `refresh-boot-animation`, root only, no arguments, with the same argument and test-mode rules as
  `refresh-login`. It is how an update reaches a machine whose boot animation is already on. It does nothing when
  Plymouth isn't available or the default theme isn't `andromeda`. Otherwise it reads the files `plymouth-enable` would
  install; if `/usr/share/plymouth/themes/andromeda` holds exactly those names with the same bytes it does nothing. If
  not, it prints `Updating the boot animation, this takes about a minute…` and runs the same steps as
  `plymouth-enable`. Like `refresh-login` it always returns 0: a failure prints one warning line and leaves the theme as
  `plymouth-enable`'s own rollback leaves it.
- `meson.build` adds it as an install script right after `refresh-login`, with `skip_if_destdir: true`.
- Review round 1 (2026-12-08): the RPM's `%post` runs it too, best-effort (`|| :`), because an RPM build stages with
  `DESTDIR` and skips the Meson hook. The "Updating…" line is best-effort: a stdout that can't encode or take it
  must not stop the refresh.

**Tests**: `tools/helper-test.sh` uses the new names (a `progress-0232.png` in the source isn't copied, a missing or
linked `progress-0231.png` is rejected, the spinner's own `throbber-*`, `progress-*`, `startup-animation-*` and
`shutdown-animation-*` are never copied) and covers `refresh-boot-animation`: nothing happens when the theme isn't
active or already matches (no `plymouth-set-default-theme -R` run), a changed file or a stale `throbber-0001.png`
triggers the rebuild and removes the stale file, a failing rebuild returns 0 with the warning, arguments are rejected.
Other tests that list the helper's actions gain the new one.

**Checks owed on a real machine**: toggle "Boot animation" off and on (or update through the installer), restart, and
watch a boot and a shutdown: the bar starts empty, the fade starts when the login screen is ready, shutdown drains and
fades. Plymouth takes its progress from the last boot's recorded steps, so the fill's pace on real hardware, and after
the disk password prompt, can't be seen in a test.

## *Rev 40* The login screen fades in from black (user request 2026-12-08)
"Are we able to fade from plymouth to gdm, or do we need to fade to black first" / "yes, add the login screen fade-in
from black". Plymouth and the greeter are separate programs and only one owns the display at a time, so they can't
crossfade; Rev 39 ends the boot on black, and the greeter cover's first frame is its wallpaper at full strength, a cut.
Mockups: `07-boot-progress-mockups.html`, "Login screen: Fades in from black".

`lib/greeterCover.js` only:
- The cover gets a veil: an opaque black `St.Widget` (`this._veil`, `style: 'background-color: black;'`, the same
  accessible state as the cover's other actors), added to `this.actor` after `_backdrop` so `_backdrop` stays the first
  child, and filling the whole cover. The first frame is black, the same as before the greeter started.
- In the idle after the cover's first painted frame (where `_presented` is set today): with
  `St.Settings.get().enable_animations` on, ease the veil's opacity to 0 over 300 ms with `STANDARD_DECELERATE`
  (`easeActor`), and call `_finishWait()` when the ease completes or stops instead of at once. With animations off,
  destroy the veil and finish at once, as today. `_presented` is still set in that idle.
- Why `ready` waits for the fade: `extension.js` imports and enables every feature right after `ready`, which would
  stutter a fade running at the same time. The cost is 300 ms before the sign-in parts appear.
- When the fade ends the veil is destroyed and the field cleared. `destroy()` clears the field too (the veil dies with
  the cover) and still resolves `ready` through `_finishWait()`, so the 4 s timeout and `disable()` can't leave the
  extension waiting.
- Nothing else changes: the backdrop, the last user's cover, the take-over of the curtain's texture, the 150 ms reveal
  (`_fadeOut`) and the stacking stay as they are. The veil is one flat layer above the backdrop, so the wallpaper and
  its scrim fade as one image (fading `_backdrop` itself would fade the two separately and overshoot in brightness).

**Probe** (`tools/probe/probe-ext/extension.js`): the probe extension loads after the startup cover's first frames, so
`greeterCoverProbe` checks the fade on the cover it creates for the four-second failsafe test: "gdm: cover fades in
from black before it reports ready" (the veil starts at 255, is gone when `ready` resolves, and with animations on
`ready` takes at least 250 ms). The existing checks keep covering that features wait for `ready`.

**Owed on a real machine**: `sudo ./gdm-install.sh configure`, restart, and watch the boot end: black, the wallpaper
fades in, then the sign-in parts. Also sign out and watch the login screen come back the same way.

## *Rev 41* The fade covers the firmware logo on every machine (user request 2026-12-08)
"Yes everything should fade together" / "Get it in for this release". Mockups: `07-boot-progress-mockups.html`,
"Fade size".

The shipped fade frames are 248x540 (Rev 16: bigger frames draw too slowly on a 2x panel). A firmware logo wider than
that, or one that starts above it, keeps its edges lit after the fade: for the handoff at boot and, since Rev 39, until
the power goes at shutdown. Plymouth can't scale or stretch an end animation frame, and a frame for the largest
possible screen would be far too slow, so the frames are sized per machine: when `plymouth-enable` or
`refresh-boot-animation` builds the theme directory, the helper puts each shipped `startup-animation-*` and
`shutdown-animation-*` frame on a canvas sized for this machine's logo. The shipped frames stay the source and the
fallback. `plymouth/` and `tools/build-boot-frames.py` don't change.

**Rule**: the canvas covers every place and size at which Plymouth's DRM renderer could draw the logo on this
machine. What the helper can't determine (which reading of the monitor's size the driver reports, which output
Plymouth treats as the panel) widens the canvas instead of being assumed. Not covered: Plymouth showing on the
firmware framebuffer with a different scale before the graphics driver loads.

**Inputs**, all read without following symlinks out of their roots; test mode reads them from the directory
`<dest>-plymouth-sysfs` (beside `<dest>-plymouth-themes`) laid out like `/sys` (plus `cmdline`, `plymouthd.conf` and
`plymouthd.defaults` files at its top), and a
missing directory means "no firmware logo":
- `firmware/acpi/bgrt/`: `image` (a BMP; width `w` and height `h` from its header, the height's absolute value),
  `xoffset`, `yoffset`, `status`.
- `class/drm/card*-*/`: connectors whose `status` is `connected`, the first line of `modes` (`WxH`), `edid`, and the
  card's driver name (the basename of the `class/drm/cardN/device/driver` link).
- `/proc/cmdline` (`plymouth.force-scale=N`), then `/etc/plymouth/plymouthd.conf`, then
  `/usr/share/plymouth/plymouthd.defaults` (`DeviceScale=N` under `[Daemon]`): the first one that sets a scale.
- The size of the spinner's `watermark.png`, if it was copied (PNG header).

**Device scales** an output may get from Plymouth (`ply_get_device_scale`, libply `ply-utils.c`):
- A forced scale (kernel command line first, then the two configuration files): only that one.
- Card driver `simple-framebuffer`: Plymouth's guess, 2 when `W / H == 1.5 and W >= 1800 and H >= 1200` or
  `W >= 2880 and H >= 1620`, else 1.
- Otherwise from the EDID, with both readings of the physical size: the base block's centimeters times 10 (bytes 21
  and 22) and, when the first detailed timing (18 bytes at offset 54) has a non-zero pixel clock, its millimeters
  (`b[12] | (b[14] >> 4) << 8` by `b[13] | (b[14] & 15) << 8`). Plymouth's rule for a size: 1 when either side is 0
  or the size is 160x90, 160x100, 16x9 or 16x10; else `dpi = hypot(W, H) / (hypot(mm_w, mm_h) / 25.4)`, target 110 when
  the diagonal is at least 20 inches, else 135, and scale 2 when `dpi / target > 1.625`, else 1. The output's scales
  are the set of results. No usable EDID (shorter than 128 bytes): both 1 and 2.

**Logo rectangles** follow two-step's `view_set_bgrt_background`; all divisions are integer divisions except the
`ceil`. Built-in outputs are connected `eDP-*`, `LVDS-*` and `DSI-*` connectors. The panel candidates are the built-in
outputs if there are any; otherwise every connected output and also "no panel" (Plymouth takes the first external
output as the panel, and older versions none). For every connected output with a mode and every scale `s` it may get
(`sw = W // s`, `sh = H // s`):
- for every panel candidate with mode `Pw x Ph` and every scale `t` it may get, the logo is `lw = ceil(w / t)` by
  `lh = ceil(h / t)`. When `(Pw - w) // 2 == xoffset` Plymouth trusts the firmware's place:
  `x = xoffset // t + (sw - Pw // t) // 2`, `y = yoffset // t + (sh - Ph // t) * 382 // 1000`. Otherwise it centers:
  `x = (sw - lw) // 2`, `y = sh * 382 // 1000 - lh // 2`.
- for "no panel" the logo is `w` by `h`. When `s == 1 and (sw - w) // 2 == xoffset and (sh - h) // 2 == yoffset`:
  `x = xoffset`, `y = yoffset`. Otherwise centered as above.
A rectangle with a negative `x` or `y` is skipped (Plymouth doesn't draw it).

**The canvas.** Plymouth centers a frame on (`.5 * sw`, `.7 * sh`), so each logo rectangle needs a half width of
`max(sw / 2 - x, x + lw - sw / 2)` and a half height of `max(.7 * sh - y, y + lh - .7 * sh)`. The watermark needs half
its width and a half height of `.26 * sh + .04 * its height`, for every output and scale; the bar needs 119 and 4.5.
Canvas width = `2 * ceil(largest half width) + 8`, at least 248; height = `2 * ceil(largest half height) + 8`.

**The bar's place on the canvas** has to match where two-step draws the progress frames, for the first output (the
panel if there is one, else the first connected connector in name order) at its smallest scale:
`ox = trunc(.5 * sw - 119) - trunc(.5 * sw - width / 2)`, `oy = trunc(.7 * sh - 4.5) - trunc(.7 * sh - height / 2)`.

**Fitting a frame**: decode the shipped frame (8-bit RGBA, not interlaced, all five PNG filters; standard library
only), take its top-left pixel as the fill, take the 238x9 bar box at (5, 265), and write a new 8-bit RGBA PNG of the
canvas size: the fill everywhere, the bar box at (`ox`, `oy`). The output is deterministic (same inputs, same bytes).
The helper checks that every shipped pixel outside the bar box equals the fill, so a later change to the generator
can't silently lose content.

**Fallback to the shipped frames, unchanged**: no readable BGRT image or offsets, rotation bits set in the BGRT
`status` (`status & 6`), no connected output with a mode, a canvas side above 4096, or any error while reading or
fitting (one warning line on stderr, never a failed enable).

**Refresh**: `refresh-boot-animation` compares the installed theme with the fitted contents, so a new monitor or a
firmware update is picked up at the next update. `plymouth_files` keeps returning the shipped files; the fitting is a
separate step both callers apply.

**Tests** (`tools/helper-test.sh`, fake sysfs trees): this laptop (eDP-1 2560x1600, EDID 29x18 cm and 288x180 mm,
logo 420x115 at 1070,742, watermark 149x43) gives 248x428 with the bar at (5, 209); a desktop without a built-in
output (1920x1080, EDID 60x34 cm, logo 600x200 at 660,440, watermark 149x43) gives 608x640 with the bar at (185, 315);
an EDID whose two readings disagree, and a missing EDID, cover scales 1 and 2; a forced scale and
`simple-framebuffer` are honored; a logo the firmware didn't center is covered where Plymouth centers it; no BGRT,
rotation bits, no connected output and an oversized canvas install the shipped bytes; a corrupt shipped PNG or BMP
falls back with one warning; fitted frames decode back to the fill and the same bar box; fitting twice gives the same
bytes; `refresh-boot-animation` does nothing when the fitted theme is installed and rebuilds when the fake logo
changes.

**Review round 1** (Codex, each finding verified against Plymouth's source):
- Plymouth picks its panel per graphics card, so the panel candidates are chosen per card: an output's candidates
  are the built-in outputs on its own card, or, when that card has none, every connected output on that card and
  "no panel". (A laptop panel on one GPU and a monitor on the other draws the logo at the monitor's own scale.)
- The bar's place uses Plymouth's floating-point expressions as written above, `math.trunc(.7 * sh - 4.5)` and
  `math.trunc(.7 * sh - height / 2)` with Python floats, not exact integer arithmetic: `.7 * 720` is
  503.99999999999994 in C too, and the bar would jump 1 px when the fade starts on 720 and 1440 px high screens.
- A mode with the kernel's interlace suffix (`1920x1080i`) is read as its numbers.
- A built-in output whose mode is taller than wide is a panel mounted sideways, which Plymouth rotates (sysfs
  doesn't expose the orientation): the helper installs the shipped frames.
- Known limit, not handled: the helper reads the first (preferred) mode in sysfs; a different mode forced with
  `video=` can leave the canvas too small.

**Owed on real machines**: this laptop's frames get smaller (248x428, a faster fade). A machine with a wide logo, and
one with two monitors, need a look: the whole logo fades at boot and at shutdown, and nothing is drawn wrong on the
smaller screen.

## *Rev 42* The update screen looks like boot (user pick 2026-12-08)
Mockups: `07-update-screen-mockups.html`, option **B**. User: "Lets do B, but instead of the exit animation, lets go
as simple as changing the text to 'Restarting' or 'Shutting down.' Progress bar remains full", and, once it was
clear which updater runs on Fedora, "dnf's lines, no shim".

Offline updates run with Plymouth in its `updates` or `system-upgrade` mode. The updater sends the mode, a percentage
and messages; the theme draws everything. Until now those modes used Plymouth's stock layout: a title, a warning, a
flat bar and "N% complete".

**What the updaters do** (read from their source, dnf5 `commands/offline/offline.cpp` and PackageKit
`client/pk-offline-update.c`):
- dnf5 runs GNOME Software's "Restart & Install" on Fedora 45 (GNOME Software's dnf5 plugin, then
  `dnf5-offline-transaction.service`), and `dnf5 offline` and `system-upgrade`. It calls `/usr/bin/plymouth` by its
  full path: `change-mode --updates` or `--system-upgrade`, `system-update --progress=N` (95% for the packages, then
  100), and messages: "[12/300] Upgrading name...", "Running post-transaction scriptlet: name...", and last
  "Transaction complete! Cleaning up and rebooting..." or "...powering off...". It never changes the mode again, so
  the update screen stays until the machine goes down.
- PackageKit's `pk-offline-update` (GNOME Software on distributions without the dnf5 plugin) sends "Installing
  updates; this could take a while..." and "Installing Updates — 42%", and when it is done, also after a failed
  update, switches Plymouth to `reboot` or `shutdown` mode itself.

**Theme** (`plymouth/andromeda.plymouth`):
- `[updates]` and `[system-upgrade]`: `UseAnimation=true`, `UseProgressBar=false`, `UseEndAnimation=false`,
  `UseFirmwareBackground=true`, and no `Title`, `SubTitle`, `SuppressMessages` or `ProgressBarShowPercentComplete`.
  The `progress-*` frames then follow the updater's percentage (two-step feeds `system-update` to the same frames
  as boot progress, unscaled, so 100% is the full bar), the firmware logo shows, and the one line under the bar is
  Plymouth's message label (10 px under the bar, centered, `Font`) with whatever the updater sends.
- `[firmware-upgrade]` and `[system-reset]`: the same four keys, `SuppressMessages=true`, and a static line:
  `SubTitle=Upgrading firmware. Do not turn off your computer.` / `SubTitle=Resetting the system. Do not turn off
  your computer.`, no `Title`.
- `[two-step]`: `TitleVerticalAlignment=.78` puts that static line under the bar. Plymouth places it at 78% of the
  free height, not at a fixed gap, so the value has to clear the bar on short screens too: 9 px at 540, 30 px at 800.
- `[shutdown]` and `[reboot]`: `SuppressMessages=true`. Plymouth puts a message 10 px under the animation's frame,
  and since Rev 39 that frame is the tall fade canvas, so PackageKit's "Rebooting after installing updates…" landed
  at the screen's bottom edge or beyond it.
- Nothing else changes: `[boot-up]`, the frames, the helper.

**What you see**
- Fedora (dnf5): the logo, the bar filling with the percentage, dnf's line under it; when it is done the bar is
  full and the line reads "Transaction complete! Cleaning up and rebooting..." until the machine goes down. No
  drain and no fade. After a failed update dnf restarts without that line and the bar stays where it stopped.
- PackageKit: the same screen with its lines, then the normal restart or shutdown screen (drain, fade), no text.
- Firmware upgrade and system reset: the same screen with the static line.

**Dropped: a wrapper for PackageKit.** A first build wrapped PackageKit's `plymouth` calls (a `PATH` drop-in for
`packagekit-offline-update.service`) to keep the update screen up and print "Restarting..." / "Shutting down...".
Fedora's GNOME Software doesn't use PackageKit, so it never ran on the machines we can test, and dnf's full-path
calls can't be wrapped without getting between the package transaction and `/usr/bin/plymouth`. Our own wording
under the bar is therefore not possible on dnf; the user chose dnf's lines.

**Tests**: none new. The helper's existing tests install the theme byte for byte, and none of the update modes can
be driven without a real update.

**Owed on a real machine**: install an update with GNOME Software's "Restart & Install" and watch the whole screen:
the bar follows the percentage, dnf's lines are readable under it, and the last line stays with a full bar.

## *Rev 43* The update screen shows one fixed sentence (user pick 2026-12-08)
User, after seeing both on the mockup board (`07-update-screen-mockups.html`, "Line under the bar"): "Fixed sentence.
If the user wants to know DNFs line, they can hit the esc key". This replaces Rev 42's "the updater's own line".

**Theme** (`plymouth/andromeda.plymouth`): `[updates]` and `[system-upgrade]` gain `SuppressMessages=true` and a
`SubTitle`, as `[firmware-upgrade]` and `[system-reset]` already have:
- `[updates]`: `SubTitle=Installing updates. Do not turn off your computer.`
- `[system-upgrade]`: `SubTitle=Upgrading the system. Do not turn off your computer.`

The line sits where Rev 42 put the firmware line (`TitleVerticalAlignment=.78`). Nothing else changes.

**What you see**: the logo, the bar filling with the updater's percentage, and the sentence. The sentence is static:
when the update is done the bar is full and the sentence stays until the machine goes down. After a failed update
the bar stays where it stopped.

**The updater's lines** are one Esc away. Esc switches Plymouth to its text view (plymouthd's own key, any theme),
which prints the console output; dnf5's offline service writes its transaction output to the console
(`StandardOutput=journal+console`). Esc again returns to the bar. `SuppressMessages` is a two-step key and does not
affect the text view. Read from source, not yet seen on a real update.

**Tests**: none new, for the reason given in Rev 42.

**Owed on a real machine**: with the Rev 42 check, press Esc during the update and once more to come back.

## *Rev 44* Restart and shutdown fill the bar, with no drain and no fade (user request 2026-12-08)
User: "There should be no drain effect for restarting/shutting down. It should fill up just like starting up, and then
just cut off". This replaces Rev 39's shutdown frames (drain in 1.2 s, then fade to black). Starting up is unchanged.

Plymouth gives the theme no progress while shutting down (Rev 39), so the fill is timed: fast at first and slowing
toward the end, the shape boot progress has. The last frame is the full bar and stays on screen, with the firmware
logo, until the machine goes down; that is the cut. Nothing fades and nothing goes black first. The shutdown screen
was up for 1.3, 2.7, 6.7 and 6.9 s on this laptop's last ordinary shutdowns, so a 3 s fill is nearly full on a quick
one and holds full on a slow one.

**Frames** (`tools/build-boot-frames.py`): `DRAIN_FRAMES` goes; `FILL_FRAMES = 90` (3.0 s at 30 frames a second).
- `shutdown-animation-0001.png` to `-0090.png`, in the same 248x540 format and offsets as before (so the helper's
  Rev 41 fitting applies unchanged), all with `black = 0`: frame `i` is
  `bar(floor((1 - (1 - i / 90) ** 3) * 230))`. Frame 1 is `bar(7)`, frame 90 is `bar(230)`.
- The script asserts that the fill never goes down from one frame to the next, and that frame 90 has the same pixels
  as `startup-animation-0001.png` (the full bar, nothing black). It no longer asserts a black last shutdown frame.
  `remove_stale_frames` uses the new count.
- `startup-animation-*` and `progress-*` come out byte for byte as they are.

**Helper** (`helper/andromeda-admin`): `PLYMOUTH_FILES` lists 90 shutdown frames. Nothing else: the frames are still
fitted to the logo canvas like the startup ones, which costs nothing and keeps the bar on the same pixels as boot.

**Theme file**: unchanged. `[shutdown]` and `[reboot]` keep `UseEndAnimation=true` and `SuppressMessages=true`.

**Tests**: `tools/helper-test.sh` follows the new count wherever it depends on it; no new cases.

**Owed on a real machine**: with Rev 39's check, restart and shut down: the bar starts near empty, fills in about
3 s, and stays full until the screen goes off. No drain, no fade.

## *Rev 45* The unfilled track has a rounded end too (user request 2026-12-08)
User, with a close-up of the bar: "While the white pill (that grows) is correct, the gray should also be rounded,
following Google Material You style in their specs". Rev 39 cut the track straight at the gap. In Material's linear
progress indicator the active part and the track are two separate fully rounded shapes with a gap between them.

**Frames** (`tools/build-boot-frames.py`, `bar_frame(n)` for `n >= 1`; `bar(0)`, the fill pill, the 2 px gap, the
alphas and the 4x drawing stay):
- The rest of the track starts at `x0 = 8 + n + 2` and is `w = 238 - x0` wide.
- `w >= 9`: a pill of its own from `x0` to 238 (radius 4.5), so its left end is round like its right end.
- `2 <= w < 9`: a circle of diameter `w`, centered at `(238 - w / 2, 4.5)`: the track shrinks to a dot at the bar's
  end as the fill arrives. This replaces "dropped when narrower than 4.5 px".
- `w < 2`: nothing. `bar(230)` is still one full white pill.
- All frames are regenerated: `progress-*`, `startup-animation-*` (unchanged in content, they hold `bar(230)`) and
  `shutdown-animation-*`. Counts and sizes stay, so the helper and its tests don't change.
- The script's asserts stay. Add one: in `bar(100)`, the track's first column (x = 110) is fainter at the top row
  than at the middle row, which a straight cut would not be.

Material's gap equals the bar's thickness and its track ends in a stop dot; neither is added here. The gap stays
at 2 px as picked in Rev 16.

**Owed on a real machine**: seen with the Rev 39 and Rev 44 checks; the gray end next to the white pill is round.

## *Rev 46* "Restarting..." and "Shutting down..." under the bar, also when an update is done (user request 2026-12-08)
User: "What about skipping 'update complete' and then just switch to 'restarting...' or 'shutting down'? The
restarting and shutting down screen would also have this text", "Yes make this in for beta 9", and "I'd like the
progress bar to not refill after update is complete."

**What you see**
- Restart: the bar fills (Rev 44) with `Restarting...` under it. Shutdown: the same with `Shutting down...`.
- Update: the bar follows the update with the fixed sentence (Rev 43). When the machine starts going down, the bar
  stays as it is (full after a successful update) and the sentence changes in place to `Restarting...` or
  `Shutting down...`. Nothing refills, drains or fades.

**Why this needs two units of ours.** dnf5 never tells Plymouth that it is done (Rev 42), and the theme's line is
fixed per Plymouth mode. Something has to switch the mode when the machine goes down after an update. Switching to
`reboot` or `shutdown` would replay the timed fill from an empty bar. Two-step keeps the bar's last fraction across a
mode switch as long as the new mode also shows the `progress-*` frames (the views and their progress animation
survive `hide_splash_screen`; `ply_progress_animation_show` draws the stored fraction), and it sets the mode's own
`SubTitle` again on every switch. So the switch goes to two modes nothing else uses on Fedora 45 (fwupd 2 has no
offline Plymouth mode; only `plymouth`, `dnf5` and `pk-offline-update` call `change-mode` at all):
`firmware-upgrade` becomes "restarting after an update" and `system-reset` becomes "shutting down after an update".
A real caller of those two modes would get the bar and that line. `change-mode` to the mode already shown does
nothing (`ply_boot_splash_show`).

**Theme** (`plymouth/andromeda.plymouth`), all lines are `SubTitle`s, so they share one place on screen:
- `[reboot]`: add `SubTitle=Restarting...`. `[shutdown]`: add `SubTitle=Shutting down...`. Both keep their keys.
- `[firmware-upgrade]`: `SubTitle=Restarting...` (was "Upgrading firmware. ..."). `[system-reset]`:
  `SubTitle=Shutting down...` (was "Resetting the system. ..."). Their other keys stay. One comment line above
  `[firmware-upgrade]`: `# After an update, Andromeda's two systemd units switch to these screens: the bar stays, the line changes.`

**Units**, written by the helper from text constants inside `helper/andromeda-admin` (never copied from the
extension's directory or `--source`), mode 0644, root:root:
- `/etc/systemd/system/andromeda-update-restart.service`:
  ```
  # Written by Andromeda's boot animation.
  [Unit]
  Description=Show "Restarting..." on the update screen
  DefaultDependencies=no
  After=plymouth-reboot.service plymouth-kexec.service
  Before=systemd-reboot.service systemd-kexec.service
  ConditionPathIsSymbolicLink=/run/systemd/generator.early/default.target

  [Service]
  Type=oneshot
  ExecStart=-/usr/bin/plymouth change-mode --firmware-upgrade

  [Install]
  WantedBy=reboot.target kexec.target
  ```
- `/etc/systemd/system/andromeda-update-poweroff.service`: the same with
  `Description=Show "Shutting down..." on the update screen`, `After=plymouth-poweroff.service plymouth-halt.service`,
  `Before=systemd-poweroff.service systemd-halt.service`, `--system-reset`, `WantedBy=poweroff.target halt.target`.
- Four relative symlinks enable them, as `systemctl enable` would write them:
  `/etc/systemd/system/{reboot,kexec}.target.wants/andromeda-update-restart.service -> ../andromeda-update-restart.service`
  and `/etc/systemd/system/{poweroff,halt}.target.wants/andromeda-update-poweroff.service -> ../andromeda-update-poweroff.service`.
- The condition is how systemd marks an offline-update boot: `systemd-system-update-generator` links `default.target`
  to `system-update.target` in the early generator directory. On every other boot the units are skipped.

**Helper**
- `plymouth-enable` writes the six entries after the theme's own transaction succeeded, then runs
  `systemctl daemon-reload` (not in test mode). This part is best-effort: on any failure it removes what it wrote,
  prints one warning line, and the boot animation stays on. A missing `*.wants` directory is created 0755 root:root;
  an existing directory's mode and owner are left alone. Something else already at one of the six paths (a file where
  a symlink belongs, a symlink with another target, a directory) is replaced only if it is one of ours from an older
  version, which today means never: treat it as a failure.
- `refresh-boot-animation`: when the theme is active and its files already match, it still checks the six entries
  and rewrites them (same best-effort rules) if any is missing or different. When the theme is rebuilt, they are
  written as in `plymouth-enable`. When the theme isn't active it writes nothing.
- `plymouth-disable` and `purge` (also `purge --package-erase`, before the initramfs rebuild is attempted) remove
  the six entries, then the `*.wants` directories that are empty and that no package owns (the same rule as
  spec 28's empty parents), then `daemon-reload`. A removal that fails is reported the way these actions report their
  other leftovers; it must not be silent. Spec 28's lists of what Andromeda owns gain the six paths.
- Test mode maps `/etc/systemd/system` to `<dest>-plymouth-units` (a sibling of the test theme directory).

**Tests** (`tools/helper-test.sh`): enable writes the two files byte for byte and the four links with exactly those
targets; a blocked path gives one warning, leaves no partial entries and leaves the theme on; refresh repairs a
missing link and an edited unit without rebuilding the theme, and writes nothing when the theme isn't active; disable
and purge remove all six and only empty directories, keeping an unrelated file in a `*.wants` directory; existing
directory modes are untouched; nothing is read from `--source`.

**Known limits**: on a distribution whose updater is PackageKit, `pk-offline-update` switches to the `reboot` screen
itself first (the fill starts), then our unit switches to the update screen's line; a short visible jump. None of this
can be driven without a real update.

**Owed on a real machine**: restart and shut down normally (text under the filling bar); install one update with
"Restart & Install" and watch the end: full bar, the sentence changes to "Restarting...".

## *Rev 47* Restart and shutdown show a looping bar; after an update the screen jumps to it (user request 2026-12-08)
User, on learning that Plymouth has no shutdown progress: "let's do an indeterminate progress bar for shutting down
and restarting. Putting an arbitrary number looks bad especially if someone's session is locked up by watchdog", and
after seeing it on the mockup board: "that looks good, instead of doing a solid fill from update to reboot, we can jump
to the standard plymouth shutting down/reboot, so it's less effort and less buggy".

This replaces Rev 44's timed fill and the part of Rev 46 that kept the update bar full (the two units and the
borrowed `firmware-upgrade` / `system-reset` screens). Rev 45's rounded track and Rev 46's lines under the bar stay.
Rev 46 was never released, so nothing migrates.

**What you see**
- Restart and shutdown: the firmware logo, a bar that loops (a white pill grows from the left, travels and leaves on
  the right, every 2 s) for as long as the machine takes, and `Restarting...` or `Shutting down...` under it.
- Update: as Rev 43. When the machine starts going down, the update screen is replaced by that same restart or
  shutdown screen.
- Starting up: unchanged.

**Why a second theme.** Two-step has one loop, `throbber-*`, and every mode with `UseAnimation` runs it. With those
files in the theme, boot would run the loop under the fill and start its fade only when the loop reaches its last
frame, up to 2 s late; Rev 39 removed the loop for that. But `plymouthd` looks for a theme named `andromeda` in
`/run/plymouth/themes/` before the configured directory and `/usr/share/plymouth/themes/`
(`plymouthd_resolve_theme_path`). Boot's `plymouthd` starts in the initramfs, before anything is in `/run`; the
restart and shutdown screens are a new `plymouthd` started from the installed system. A variant placed in `/run` on
every boot is therefore used by restart and shutdown only.

**1. Main theme** (`plymouth/andromeda.plymouth`, `plymouth/*.png`)
- `[shutdown]`, `[reboot]`: `UseEndAnimation=false`; keep `UseFirmwareBackground=true`, `SuppressMessages=true` and the
  `SubTitle`. This is the fallback when the variant is missing: the logo and the line, no bar. Replace the comment
  above `[shutdown]` with `# The looping bar comes from the variant in /run/plymouth/themes; without it, the logo and the line.`
- `[firmware-upgrade]`, `[system-reset]`: back to Rev 43 (`SubTitle=Upgrading firmware. Do not turn off your computer.`
  / `SubTitle=Resetting the system. Do not turn off your computer.`), and the Rev 46 comment above them goes.
- `shutdown-animation-*.png` are deleted; `PLYMOUTH_FILES` and `tools/build-boot-frames.py` drop them (the script
  removes stale ones). `FILL_FRAMES` goes.

**2. The variant** (source `plymouth/loop/andromeda.plymouth` and `plymouth/loop/throbber-0001.png` to `-0060.png`)
- `andromeda.plymouth`: `[Plymouth Theme]` with `Name=Andromeda (restart and shutdown)`, `ModuleName=two-step`;
  `[two-step]` with the main theme's keys and values except `ImageDir=/run/plymouth/themes/andromeda`;
  `[shutdown]` and `[reboot]` exactly as in the main theme; and `[boot-up]`, `[updates]`, `[system-upgrade]`,
  `[firmware-upgrade]`, `[system-reset]` each with `UseEndAnimation=false`, `UseFirmwareBackground=true`,
  `SuppressMessages=true` and nothing else. Those five are not expected to be shown; without
  `UseEndAnimation=false` two-step would load the loop frames as an end animation and drop the loop.
- Frames, written by `tools/build-boot-frames.py` into `plymouth/loop/`: 60 frames of 238x9, the same drawing as
  `bar_frame` (4x, box downsample, white with the shape in alpha, track alpha 0.22, radius 4.5, gap 2). Plymouth plays
  them as one 2.0 s loop. For frame `k` from 1 to 60: `u = (k - 1) / 60`, `ease(v) = 4v^3` for `v < .5`, else
  `1 - (2 - 2v)^3 / 2`; `b = round(238 * ease(clamp(u / .7)))` is the pill's right edge and
  `a = round(238 * ease(clamp((u - .3) / .7)))` its left edge. If `b - a < 2` the frame is the whole track
  (`bar(0)`). Otherwise three parts: the track from 0 to `a - 2`, the pill from `a` to `b`, the track from `b + 2`
  to 238. Each part of width `w` is drawn by Rev 45's rule on its own span: a pill when `w >= 9`, a circle of
  diameter `w` centered in the span when `2 <= w < 9`, nothing below 2; all clipped to the whole-track pill.
- The script asserts that frame 1 has the same pixels as `progress-0001.png` and that no frame has alpha outside the
  whole-track pill, and removes stale `throbber-*` from `plymouth/loop/` beyond 60. It still removes any
  `throbber-*` from `plymouth/` itself.

**3. What the helper installs for it** (with the boot animation, all root:root, files 0644, directories 0755)
- `/usr/share/andromeda/plymouth-shutdown/`: the 61 variant files, read from `--source` like the main theme's files
  (exact names, regular files, no links), plus the same files from the distribution's `spinner` theme that the main
  theme takes (`PLYMOUTH_SPINNER`: the watermark, `lock.png`, `entry.png`, `bullet.png` and the rest). Two-step
  refuses a theme without the lock, entry and bullet images, even when no password is asked for, and the watermark
  is the distribution logo at the bottom. Enable and refresh stop before changing anything when one of those three is
  missing or not a regular file in the `spinner` theme (the main theme needs them just the same).
- `/etc/tmpfiles.d/andromeda-plymouth.conf`, from a text constant:
  ```
  # Written by Andromeda's boot animation.
  C /run/plymouth/themes/andromeda - - - - /usr/share/andromeda/plymouth-shutdown
  ```
  A copy and not a link, so `plymouthd` only reads files of its own runtime directory's SELinux type. No `d` lines:
  `C` creates missing parents itself, and a `d` line would reset the mode of an existing `/run/plymouth`.
- Right after writing those (not in test mode): remove `/run/plymouth/themes/andromeda` if present and run
  `systemd-tmpfiles --create /etc/tmpfiles.d/andromeda-plymouth.conf`, so the next restart already loops and a
  refresh replaces an older copy.
- `/etc/systemd/system/andromeda-update-done.service`, from a text constant, enabled by four relative links
  `{reboot,kexec,poweroff,halt}.target.wants/andromeda-update-done.service -> ../andromeda-update-done.service`:
  ```
  # Written by Andromeda's boot animation.
  [Unit]
  Description=End a boot-time Plymouth screen so the restart or shutdown screen can show
  DefaultDependencies=no
  After=plymouth-start.service dnf5-offline-transaction.service dnf-system-upgrade.service packagekit-offline-update.service
  Before=plymouth-reboot.service plymouth-kexec.service plymouth-poweroff.service plymouth-halt.service

  [Service]
  Type=oneshot
  TimeoutStartSec=5
  ExecStart=-/usr/bin/plymouth quit --retain-splash
  ExecStart=-/usr/bin/plymouth --wait

  [Install]
  WantedBy=reboot.target kexec.target poweroff.target halt.target
  ```
  dnf5 leaves the update screen's `plymouthd` running (Rev 42), and the stock `plymouth-reboot.service` then finds a
  daemon already running and shows nothing new. This unit ends that daemon first, keeping its last picture on
  screen, so the stock unit starts the restart screen as on any other restart. It has no condition: Rev 46's
  generator link does not survive the `systemctl daemon-reload` that package scriptlets run during an update, and a
  Plymouth daemon still running when shutdown starts is itself the sign (an update boot, or a shutdown during
  boot). On an ordinary shutdown no daemon runs, both commands return at once and nothing changes. If it fails or times out, the update screen simply stays. `After=` the three updater services means its
  start waits for a running update to finish, so a restart requested in the middle of an update can't take the
  update screen away early; the unit never touches the update itself.
- Rev 46's rules for its six entries apply to this whole set (the variant directory, the tmpfiles file, the unit and
  its four links): written after the theme's own transaction, best-effort with one warning and nothing partial left;
  `refresh-boot-animation` repairs them when the theme is active, also when the theme files already match; never
  changes an existing directory's mode or owner; `plymouth-disable`, `purge` and `purge --package-erase` (before the
  initramfs rebuild) remove them, plus `/run/plymouth/themes/andromeda`. Removal takes only what is ours: at a link
  path only a symlink to `../andromeda-update-done.service` is removed, at a file path only a regular file or symlink; anything else stays and is reported.
  The refresh check also compares the runtime copy with the installed variant and recreates it alone when only it is
  missing or different (names, bytes, and outside test mode root ownership and mode 0644). After every
  `systemd-tmpfiles --create` the helper compares the copy the same way and treats a difference as a failed install. Then prune `/usr/share/andromeda` and the
  `*.wants` directories when empty and unowned, then `daemon-reload`; a failed removal is reported. Rev 46's two unit
  names are not written any more and need no cleanup.
- Test mode maps `/usr/share/andromeda/plymouth-shutdown` to `<dest>-plymouth-shutdown`, `/etc/tmpfiles.d` to
  `<dest>-plymouth-tmpfiles`, `/run/plymouth/themes` to `<dest>-plymouth-run` and keeps `<dest>-plymouth-units`.

**Tests** (`tools/helper-test.sh`): the Rev 46 cases follow the new set (one unit, four links, the variant directory
byte for byte, the tmpfiles file); a `plymouth/loop/` with a missing, extra-numbered or linked frame is rejected like
the main frames; disable and purge also remove the mapped run copy; the main theme no longer installs
`shutdown-animation-*`, and a stale one in the installed theme triggers the refresh rebuild.

**Known limits**
- Whether SELinux lets `plymouthd` read the copy in `/run` is unverified (no policy tools here). If it can't, restart
  and shutdown show the fallback: logo and line, no bar.
- A system that starts Plymouth only after the root filesystem is up (no splash in the initramfs) could pick the
  variant for boot: a looping bar and no fade.
- With PackageKit as the updater, `pk-offline-update` switches the old daemon to its restart screen (the fallback
  look) a moment before our unit ends it.

**Owed on a real machine**: restart and shut down (logo, looping bar, the line); `ls /run/plymouth/themes/andromeda`
after a boot; one "Restart & Install" update, watching the end.

## *Rev 48* dnf's first line no longer stays on the update screen (user report 2026-12-14)
User, with a photo of the XPS during an update: "It says 'Starting offline transaction. This will take a while.'
followed by 'Installing updates. Do not turn off your computer.' After the starting offline transaction, that text
should go away."

**Cause** (read from dnf5 5.4.9.0 and Plymouth's source): `dnf5 offline _execute` sends "Starting offline transaction.
This will take a while." (or "Starting system upgrade. ...") first and runs `change-mode --updates` only after it has
resolved the transaction. The line therefore arrives in `boot-up` mode, where Rev 43's `SuppressMessages` did not
apply. two-step checks that key only when a message arrives and never hides its message label when the mode changes,
so the line stayed above our sentence for the whole update.

**Theme** (`plymouth/andromeda.plymouth`): `[boot-up]` gains `SuppressMessages=true`. Nothing else changes; the loop
variant already has it. `refresh-boot-animation` sees the changed theme file and rebuilds the initramfs, as for any
theme change.

**What you see**: for the first few seconds of an update boot, the logo and the boot bar with no text; then the update
bar and "Installing updates. Do not turn off your computer." alone.

**Cost**: no program can print a line under the boot bar any more. Disk password prompts and their text are not
messages and still show. On Fedora nothing installed sends one during an ordinary boot (only dracut's live-image
script does). On Debian and Ubuntu, initramfs tools may send some, such as a failed disk unlock; the password prompt
still comes back.

**Dropped**: a unit that switches to `updates` before dnf starts. It would keep boot messages, but adds another system
unit for one line of text.

**Tests** (`tools/helper-test.sh`): every mode section of both shipped theme files has `SuppressMessages=true`.

**Owed on a real machine**: one "Restart & Install" update: only our sentence under the bar, from start to end.

## *Rev 49* Restore the greeter on GNOME Shell 51.2 (2026-12-14)

Shell 51.2 made `LoginDialog._user` a getter backed by `_userName`. Writing it during prompt reset threw
and left the greeter with stock styling. Never write a `LoginDialog`'s `_user` directly. Use the shared
selection helper for both account picks and resets so the greeter supports either property layout.

- After username submission, fade both entry text actors when the next question arrives. Shell 51.2 sets
  the question before swapping entries, while 51.1 swaps first.
- After a swap during an active question, transfer sensitivity and keyboard focus to the incoming entry
  if the outgoing entry was reactive.
- Clear preemptive input and the queued answer before the greeter resets on Back. Ordinary authentication
  retries use stock reset behavior.

## *2026-12-14* Two fixes from the version 44 sweep
- **The name and avatar stay through a reset on GNOME 51.** GNOME 50 needs a repeated `setUser(null)`, because it switches back to the username entry; GNOME 51 keeps
  its widget, as before version 44 (`lib/bouncer.js`).
- **A typed name doesn't outlive its attempt.** `_resetPrompt()` and every `setUser(null)` forget the name typed for Other user and empty and hide the label, so a
  later smartcard or remote prompt can't show it. Retries for the same person pass their user and keep the name.
- **Only the username question sets the typed name.** `_activateNext` keeps the submitted text as the name only while `LoginDialog._nextSignalId` is set, which is
  stock's own wait for its username answer (GNOME 50, 51.1 and 51.2). An answer to a PAM text question (a one-time code, a smartcard or remote sign-in's own question)
  never shows as an account name, also when it is typed ahead after a failed try. `_otherUser` stays set for a prompt without a user: it still holds the hidden label's height and the shared wallpaper.
- `isDisposed()` (`lib/a11y.js`) reads GJS's own string. Shell's `Clutter.Actor.toString` never names a disposed actor, so the username fade wrote to a destroyed label.
- **Test:** `tools/lock-login-test.js`, `tools/screen-capture-test.js`, probe `loginGridRev34`.

## *Rev 50* The boot animation on Ubuntu (user request 2026-12-14)

Ubuntu 26.04 and 26.10 ship Plymouth 24.004.60 with `two-step`, the `spinner` theme, `dracut` and `quiet splash`, but no
`plymouth-set-default-theme`. Tried by hand in the 26.10 VM with a stand-in for that command: the helper installed the
theme, the bar filled and faded on boot, "Restarting..." showed, and turning it off brought Ubuntu's splash back. The
artwork, frame fitting, loop variant and update-screen files are unchanged on Ubuntu, except for the runtime defaults below.

### Choosing the theme (helper)
The helper uses `plymouth-set-default-theme` whenever it exists, exactly as now. Without it, it uses Ubuntu's selector when
`update-alternatives` and `update-initramfs` are found (PATH, then `/usr/sbin`, `/usr/bin`) and
`update-alternatives --query default.plymouth` exits 0. With neither, the behavior of spec 124 Rev 2 stays.

| Step | Ubuntu selector |
|---|---|
| Current theme | `Value:` of `update-alternatives --query default.plymouth`, file name without `.plymouth` |
| Select | `update-alternatives --install /usr/share/plymouth/themes/default.plymouth default.plymouth /usr/share/plymouth/themes/andromeda/andromeda.plymouth 50`, then `--set default.plymouth <that path>` |
| Restore | `--set` the saved theme when there is one and its file exists, then always `--remove default.plymouth <andromeda path>` |
| Rebuild | `update-initramfs -c -k <version> -b <staging directory>`, then swap (below) |

- Run the selector commands with `LC_ALL=C`; parse only the first `Status:` and `Value:` lines.
- **Saved theme:** `plymouth-previous-theme` is written only when `Status:` was `manual`. Automatic mode writes nothing, and
  `--remove` returns the link to automatic and the best theme (`bgrt`, 110; ours is 50, so it never wins by itself).
  Enable and refresh with Andromeda already selected leave the saved file alone. Purge restores it like disable.
- **`plymouthd.conf`:** a `Theme` in `[Daemon]` of `/etc/plymouth/plymouthd.conf` overrides the alternative. When it is set to
  anything, status reports `active` from that name, and enable fails before changing anything with
  `/etc/plymouth/plymouthd.conf selects a theme. Remove its Theme line to use the boot animation.`
  Disable and purge with `Theme=andromeda` there keep the existing error.
- Run `--remove` while the theme directory still exists, then delete the directory.

### Rebuilding the boot image safely
`dracut` copies over the existing image and deletes it if that copy fails, and `update-initramfs` only keeps a hard link to the
same file. For the Ubuntu selector only, the helper therefore builds the new image beside the live one and swaps it in with
one rename. The live image is never opened for writing, so a full disk, a crash or a power cut leaves it as it was.
*(Changed after review: the first build backed up the live image and rebuilt it in place. A power cut could leave a partial
image, and a second `dracut` run could delete it after the backup was gone.)*

1. **Version:** resolve `/boot/initrd.img`; its target must be a regular file in `/boot` named `initrd.img-<version>`. If the link
   is missing, use `os.uname().release`. `<version>` must match `[A-Za-z0-9.+~_-]+` and not be `all`. No such image, or an
   empty one: fail before any change.
2. **Space:** free space in `/boot` must be at least twice the image size. Otherwise fail before any change with
   `Not enough space in /boot to rebuild the boot image.`
   Before measuring, remove directories a cut-short run left: root-owned real directories named `.andromeda-initrd.*`.
   Nothing else in `/boot` is removed.
3. **Build:** make a mode 0700 directory `/boot/.andromeda-initrd.<random>` and run
   `update-initramfs -c -k <version> -b <directory>`.
4. **Check** that `<directory>/initrd.img-<version>` is a regular, non-empty file, or fail with `The boot image was not rebuilt.`
   Set it to the live image's owner and mode and fsync it.
5. **Swap** as the last step, after the selection and the theme files are in place: check that the live image still exists (the
   kernel may have been removed meanwhile) with the same inode and `st_mtime_ns` (else `The boot image changed during the
   rebuild. Try again.`), `os.replace` over it, and fsync `/boot`.
6. **Failure** before the swap: restore the selection and the theme files. Always remove the directory.

Other installed kernels keep their image. A later kernel update builds its own image with the selected theme.
Accepted: a power cut between the selection and the swap leaves the old splash in a working image; turning the boot animation
off and on again fixes it.

### The looping bar on restart and shutdown
Ubuntu's `plymouthd` opens `themes/default.plymouth` directly, so it never looks in `/run/plymouth/themes` for Rev 47's variant: a
restart showed "Restarting..." without the bar. It reads `/run/plymouth/plymouthd.defaults` before
`/usr/share/plymouth/plymouthd.defaults`, so on Ubuntu the tmpfiles file gets a second line (`f+`, 0644 root) that writes
`[Daemon]`, `Theme=andromeda` and Ubuntu's own values `ShowDelay=0`, `DeviceTimeout=8`, `UseSimpledrm=1` there. The boot splash starts
before tmpfiles runs, so it keeps the main theme. Disable and purge delete that file only when its bytes are ours.
Accepted: after picking another theme with `update-alternatives` while the boot animation is still on, restart and shutdown keep
Andromeda's bar until it is turned off.

### Only undo what Andromeda changed
- Disable and purge rebuild and swap the image only when Andromeda is the selected theme. When it isn't (never turned on, or the
  user picked another theme since), they don't look at `/boot`, don't change the selection, only `--remove` our entry if it is
  registered, and delete our files. An unusual `/boot` can't block uninstall. Purge never selects `bgrt` itself on Ubuntu.
- The saved selection on Ubuntu is the exact absolute `Value:` path, restored only when it is still a registered alternative
  and a file, and isn't ours. Otherwise the selection returns to automatic.
- `update-alternatives --query` fails the same way for a missing group and for a read error. The group is missing only when
  `/var/lib/dpkg/alternatives/default.plymouth` doesn't exist. If it exists and the query fails, status says unavailable, and
  enable, disable and purge fail before any change.
- An unreadable `plymouthd.conf` doesn't fail unprivileged `status`; the selection then decides `active`. Privileged actions
  read it and fail if they can't.

### Availability and text
- `bootAnimationStatus()`: Fedora is unchanged. `distro.ID === 'ubuntu'` is available with `update-alternatives`, `update-initramfs`,
  the `spinner` directory and `two-step.so` in `/usr/lib/x86_64-linux-gnu/plymouth` or `/usr/lib/aarch64-linux-gnu/plymouth`;
  otherwise `Needs plymouth`. Programs are looked up like `plymouth-set-default-theme` today. Other systems say
  `Only available on Fedora and Ubuntu`. Atomic is unchanged.
- The helper's enable error becomes `Plymouth requires a theme selector, the spinner theme and the two-step plugin`.
- Setup, Settings and uninstall already follow `bootAnimationStatus()`, so they need no new text. The terminal uninstall prompt in
  `install.sh` has its own Fedora check; it gets the same Ubuntu condition.
- Docs: README and FAQ say where the boot animation works; `docs/ubuntu-test-plan.md` check 4 drops the Fedora-only message and
  checks the boot animation instead; spec 124 Rev 2's Plymouth paragraph points here.

### Testing
- `tools/helper-test.sh` with fake `update-alternatives`, `update-initramfs` and a fake `/boot` beside the test destination: enable
  from automatic and from manual (with a theme file whose name differs from its directory), disable and purge from both and
  when never enabled with no `/boot/initrd.img`, refresh, current-theme parsing, `Theme=` in `plymouthd.conf` and an
  unreadable one, too little space, a build that fails, writes nothing or writes an empty image, a failure after the build,
  the kernel removed during the build, leftover directories, a failing query, and the version rules. After every failure
  the live image has its original inode and bytes, the selection
  is the original one and no staging directory is left. Fedora's command list stays byte for byte the same.
- `tools/setup-test.js`: Ubuntu available, missing each requirement, and the new text for other systems. `tools/install-test.py`:
  the uninstall prompt on Ubuntu.
- VMs: 26.10: setup with the boot animation, boot, restart and shut down, turn it off, uninstall, a kernel image rebuild, and the
  password screen on an encrypted disk. 26.04 LTS ships GNOME 50, which Andromeda doesn't support (user decision 2026-12-15).

**Verified (2026-12-15, Ubuntu 26.10 VM, GNOME 51, kernel 7.3, dracut 112, LUKS on LVM, `quiet splash`, build = this branch).**
`tools/vm/andromeda-vm new ubuntu-lts --iso ubuntu-26.10-desktop-amd64.iso --unattended --encrypt` made the encrypted install.
Check shows `Boot animation · Plymouth is installed`; Ready lists it under Always installed. Setup selects `andromeda` and rebuilds
the image, which then holds the theme's frames and Plymouth's password agent. Each boot shows Plymouth's password dialog (lock icon,
entry, keyboard layout) on black at the theme's dialog position; after the passphrase the bar fills under the firmware logo and fades
to Andromeda's login screen. Restart from setup and from `systemctl reboot` shows "Restarting..." with the looping bar, then the
password dialog. `update-initramfs -u -k all` keeps the theme in both images. The Settings switch turns it off (`bgrt`, image
rebuilt, theme directory gone) and on again. Uninstall from a terminal restores `bgrt` and rebuilds the image, and the next boot
shows Ubuntu's own spinner, passphrase prompt and stock GDM. The shutdown before the first restart prints text because the
installer left `GRUB_CMDLINE_LINUX_DEFAULT` empty (the desktop installer sets `quiet splash`); the VM was given `quiet splash`.

## *Rev 51* The boot animation on CachyOS (user request 2026-12-14)

- `bootAnimationStatus()` treats `cachyos` like `fedora`: `plymouth-set-default-theme`, the `spinner` directory and `two-step.so` in
  `/usr/lib64/plymouth` or `/usr/lib/plymouth`. Other systems say `Only available on Fedora, Ubuntu and CachyOS`. Plain Arch stays
  off: it isn't tested. The uninstall prompt in `install.sh` follows.
- The enable and disable commands are Fedora's. CachyOS links Plymouth's `plymouth-update-initrd` to its own `update-initramfs`, which
  picks `limine-mkinitcpio`, mkinitcpio, dracut or booster, so `-R` should cover each of its boot loaders. Only systemd-boot with
  mkinitcpio was tried.
- Bottom logo: CachyOS's `spinner/watermark.png` is Arch's. On `ID=cachyos` the theme and its loop variant use
  `plymouth/watermark-cachyos.png` (72x72, from CachyOS Hello's icon) instead. Other systems keep the spinner's.
- Purge restores the stock theme: `cachyos-bootanimation` on CachyOS if it's installed, else `bgrt`. It follows spec 28's rule for the
  rest: whatever is active or saved, and no rebuild if the stock theme is already selected. Fedora and Ubuntu are unchanged.
- VM: setup with the boot animation, boot, restart, shut down and the logo; uninstall returns `cachyos-bootanimation` in the image.
- Known limit: `tools/helper-test.sh` expects the spinner's logo in its general cases, so it fails if it's run on a CachyOS computer.

**Verified (2026-12-14, CachyOS VM, systemd-boot + mkinitcpio, build = 60-firewall + this branch).** Check shows `Boot animation ·
Plymouth is installed`; Ready lists it under Always installed. After setup the theme is `andromeda`, and restart shows the fade with
CachyOS's logo on shutdown and boot. Uninstall sets `cachyos-bootanimation` again, and the next boot shows CachyOS's own splash and
stock GDM. Not checked: Limine or GRUB, encrypted disk, a kernel update while it is on.

## *Rev 52* Every administrator prompt names what it's for (found in the Ubuntu 26.10 VM, 2026-12-15)

The Settings switch for the boot animation asked for the password with pkexec's generic text ("Authentication is needed to run
`/usr/libexec/andromeda-admin plymouth-… andromeda@kent' as the super user"). Polkit's `admin` action was keyed to the
`/usr/libexec/andromeda-admin` symlink, and pkexec 127 resolves the program's symlinks before it compares `exec.path` (checked in the
VM with a test policy: a symlink-keyed action never matches; `pkexec <symlink> b` matches the action keyed to the real file with
`argv1` `b`). Every command sent through the symlink fell back to `org.freedesktop.policykit.exec`, on every system.

- `helper/io.github.kentallenduke.Andromeda.policy`: the `admin` action is replaced by one action per command, each keyed to
  `/usr/libexec/andromeda/andromeda-admin` plus `argv1`, `auth_admin` for active sessions only, as before:

| Action | `argv1` | Message |
|---|---|---|
| `login-screen-install` | `install` | Authentication is required to show Andromeda on the login screen |
| `login-screen` | `configure` | Authentication is required to update the login screen |
| `login-screen-remove` | `remove` | Authentication is required to restore the stock login screen |
| `boot-animation-on` | `plymouth-enable` | Authentication is required to turn on the boot animation |
| `boot-animation-off` | `plymouth-disable` | Authentication is required to turn off the boot animation |
| `firewall` | `firewall-allow` | Authentication is required to open the firewall for Phone Link and Swoop Share |
| `purge` | `purge` | Authentication is required to uninstall Andromeda |
| `wifi-direct-install` | `wifi-direct-install` | Authentication is required to set up fast Swoop Share transfers |

- `lib/adminHelper.js`: `adminArgv` passes the executable for every command, so older pkexec, which compares the path as given,
  matches too. The installed-policy check substitutes only the executable's path; `packaging/policy.py` drops the symlink substitution.
  The symlink stays for `sudo` and `paths.json`. An older installed policy shows "Login screen helper is out of date" as before.
- Tests: `tools/admin-helper-test.js` reads every pkexec call site in the sources (`adminArgv`, every literal in the login screen
  rows' `run(...)`, the Wi-Fi Direct grant and revoke,
  the updater's `install-update`) and requires each to match exactly one action with its own message, both as given and with the
  symlink resolved; it fails on the previous policy. `tools/helper-test.sh` and `tools/package-test.sh` check the new actions.
- The helper's comment above the `--wifi-direct` symlink check still describes the old policy; the check itself is unchanged.
