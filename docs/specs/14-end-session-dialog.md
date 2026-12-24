# 14 Session and password dialogs (sign out, power off, restart, polkit)

Board: "Sign out / power off / restart dialogs — Googlebook style".
Files: new `features/endSessionDialog.js`, `extension.js` (register it, mode `user` only),
`features/dynamicColor.js` (colors), `stylesheet.css`, schema key + prefs row.
Depends on spec 01 (the power menu opens these dialogs).

## Mechanism
GNOME 51's `ui/endSessionDialog.js` exports `EndSessionDialog` (a `ModalDialog`). One
instance is created at startup and opened over D-Bus by gnome-session (`OpenAsync`) with a
type: 0 logout, 1 shutdown, 2 restart, 3 restart-and-update (the `*DialogContent` objects at
the top of that file). Its parts: `_messageDialogContent` (`.message-dialog-title`,
`.message-dialog-description`, plus `_checkBox` and `_batteryWarning` inside it),
`_applicationSection` / `_sessionSection` (`Dialog.ListSection`, rows are
`Dialog.ListSectionItem`), and the button box filled by `_updateButtons()` (Cancel first, then
the confirm button; holding Alt on Restart swaps in "Boot Options").

- Restyle through a style class (`andromeda-end-session`) added to the dialog's
  `_dialog` actor, plus prototype patches of `EndSessionDialog` methods (`_updateContent`,
  `_updateButtons`, and whatever builds rows) that call the stock method first, then adjust.
  Restore every patched method and remove every added actor/class in `disable()`; an open
  dialog must keep working (and look stock) after disable.
- Don't replace the dialog, its D-Bus object, timers or signals. All behavior (countdown,
  inhibitors, other sessions, offline updates, battery warning, Alt → Boot Options) stays
  GNOME's.
- The same setting also dresses polkit administrator password dialogs as specified below.
  Other modal dialogs keep their existing behavior and styling.
- New GSettings key `end-session-dialog-enabled` (bool, default true) + one prefs row.

## Layout (all values dp)
- Dialog: width 396, padding 24, radius 28, fill surfaceContainerHigh, shadow
  `0 10px 50px rgba(0,0,0,0.25)`. Content stacks with 16 between items. Background scrim
  black 38%.
- Icon: 24px symbolic, primary color, start-aligned, above the title. logout →
  `system-log-out-symbolic`, shutdown → `system-shutdown-symbolic`, restart /
  restart-and-update → `system-reboot-symbolic`. Hidden for the busy-apps state (below).
- Title: 24px, weight 400, line height 32, onSurface, **start-aligned** (stock centers it).
- Description: 14px, line height 20, onSurfaceVariant, start-aligned, wraps.
- Text (English, like the rest of Andromeda; `%d` uses singular/plural):

  | Type | Title | Description | Confirm |
  |---|---|---|---|
  | logout | Sign out? | [Real name] will be signed out automatically in N seconds. Unsaved work may be lost. (no real name: "You will be…") | Sign out |
  | shutdown | Power off? | This device will power off automatically in N seconds. | Power off |
  | restart | Restart? | This device will restart automatically in N seconds. | Restart |
  | restart-and-update | Restart and install updates? | This device will restart and install updates in N seconds. | Restart and install |

  With the updates checkbox checked, shutdown/restart keep their own title and confirm label
  (no "Install Updates &" prefix); the checked checkbox already says it.
- **Busy apps** (`_applicationSection` visible): title becomes "Some apps are busy", icon
  hidden, description "Signing out now may lose their work." (logout) / "Powering off now
  may lose their work." / "Restarting now may lose their work."; confirm becomes
  "Sign out anyway" / "Power off anyway" / "Restart anyway". The stock section title is hidden.
  The countdown still runs as in GNOME.
- **Other users logged in** (`_sessionSection`): same row style; section title kept as a
  14px 500 onSurfaceVariant label "Other people are signed in".
- **List rows** (apps and sessions): grouped like the details pages: height 64, padding 0 20,
  tile fill, outer corners 20, inner 4, gap 2; icon 28 radius 8 (stock icon scaled), 16 to
  the text; title 14 500 onSurface; description 13 onSurfaceVariant. At most 3 visible rows,
  then the list scrolls (stock scroll view).
- **Updates checkbox** (`_checkBox`): a row 48 tall, padding 0 16, radius 20, tile fill,
  checkbox then label 14 500, 16 apart; checked box uses primary. Label "Install pending
  updates".
- **Battery warning**: 13px, error color, start-aligned, under the checkbox.
- **Buttons**: one row, **end-aligned**, 8 apart, 8 extra space above (24 from the content).
  Natural width, not stretched (stock makes them equal and full width). Pill 40 tall,
  radius 20, padding 0 24, 14px 500.
  - Cancel: transparent, 1px outline color border, primary text.
  - Confirm (and Boot Options): primary fill, onPrimary text.
  - States: hover/focus = 8% layer of the text color over the fill, pressed 12%; keyboard
    focus also draws a 2px primary ring outside the pill (St: `box-shadow: 0 0 0 2px`
    spread, not a border, so the size never changes). Default focus is the confirm button,
    as stock.

## Polkit administrator password dialogs (2026-11-06)

- Controlled by the existing `end-session-dialog-enabled` key; the preferences row covers
  sign out, power off, restart and password dialogs. No additional key.
- `AuthenticationDialog` is private, and its component is imported asynchronously. Patch
  `ModalDialog.ModalDialog.prototype.open` from `EndSessionDialogFeature.enable()`: identify
  polkit by `_passwordEntry`, `_cookie` and `_identityToAuth`, decorate it once before stock
  `open()`, and return stock's result. A retained wrapper calls only stock after disable.
  Authentication, PAM sessions, signals, focus, retries and timing remain stock's.
- Add `andromeda-auth-dialog` to `dialogLayout._dialog`. Extend the existing end-session
  CSS selectors and dynamic palette rules, sharing declarations rather than duplicating
  values. The same surfaceContainerHigh, 396 outer width (348 content + 24 padding per
  side), radius 28, soft shadow (`lib/softShadow.js`, radius 28), black 38% scrim without
  a radial effect, typography and buttons apply in both themes.
- Start-aligned stack, 16 between items: `dialog-password-symbolic` (24, primary),
  **Authentication required** (24, weight 400, line height 32), stock description
  (14, line height 20, onSurfaceVariant, wraps), user row, full-width password entry,
  stock Caps Lock/error/info labels, then Cancel and Authenticate. Buttons retain the
  end-session dialog's end alignment, 8 gap, 24 separation from content and all states.
- Turn the stock user box horizontal; retain its name ("Administrator" for root) and
  avatar. Use a plain account row with height **36**, transparent background, no radius,
  padding 0, margin 0, 12 gap; name 14/500 onSurface, start-aligned and vertically centered;
  circular avatar 36 with radius 18. Set both Avatar's `_iconSize`
  and scoped CSS `icon-size` to 36: `Avatar.update()` recreates its child during
  `_onUserChanged` and scale changes. Remove stock fallback-icon padding.
- Entry: height 48, radius 20, padding 0 16, tile fill, 14 onSurface text, primary 2px
  focus ring with zero blur. Retain stock's PAM-provided hint ("Password" for its password
  prompt); never write entry text or cursor. Keep stock entry visibility and reactivity.
- Warnings start-aligned, 13; error and Caps Lock use error, info uses onSurfaceVariant.
  The empty second MessageDialogContent heading and invisible placeholder reserve no
  space. Caps Lock remains mapped to monitor the keymap; only its visual margin follows
  its stock opacity animation. Shown warnings have 16 above them.
- Disable restores an open dialog's classes, title, layout, avatar, label attributes,
  lightbox and button properties, removes the icon/shadow and disconnects decoration
  handlers. Destruction drops saved state, including non-actor effects/layout managers,
  without touching disposed children.

Manual check after logging out and back in: run `pkexec /usr/bin/true` in a terminal
to request authorization for a harmless command (cached authorization may skip the prompt).
Compare against sign out in light/dark themes; check long descriptions, a real avatar and
the fallback, root's label, Caps Lock, wrong-password retry, Cancel/Escape, Enter and normal
authentication. Check disabling the shared setting with a prompt open restores stock, and
that later prompts are stock; re-enable and check decoration happens once. Inspect
`journalctl -f -o cat /usr/bin/gnome-shell` for JS errors or CRITICALs. These runtime/visual
checks require the user's GNOME session; static checks cannot verify them.

## Probe
Add an end-session step to `tools/probe/probe-ext/extension.js`: open the existing dialog
instance for each type (call the stock open path without gnome-session, e.g. the dialog's
`OpenAsync` handler with a fake invocation, or its internal `_updateContent` + `open()`),
check the style class, title text, button order and labels, close it, then disable/re-enable
and check the stock look is back. In `PROBE_MODE=shots` save `end-session-logout.png` and
`end-session-busy.png` (one fake inhibitor row). No JS ERROR / CRITICAL.

## Rev 2 (2026-11-02): exit animation before the session ends
The user: on sign out / restart / power off the taskbar starts sliding down but the session
dies before it finishes. Without a logout sound, wait **500 ms** so the taskbar and the top
bar finish sliding away, and fade the wallpaper out very fast. Sound playback extends the
wait as specified below.

- New `lib/sessionExit.js`: `playSessionExit(): Promise` (idempotent; a second call returns
  the same promise). It:
  1. fades the end-session dialog out at once (stock `_fadeOutDialog()`, idempotent);
  2. marks the taskbar ending (the existing `_endingSession` path: it slides down with its
     300 ms stash animation, closes menus/drawer);
  3. slides the top bar up: `Main.panel` (or `Main.layoutManager.panelBox`)
     `translation_y` → -height, 300 ms ease-out-cubic, and also any Andromeda top-bar
     popups close;
  4. fades the wallpaper: every `Main.layoutManager._backgroundGroup` child (and the
     overview's background if the overview is open) to opacity 0 in **120 ms** ease-out-quad
     over the stage's black, starting 100 ms after the confirm (so the dialog's own fade is
     done first);
  5. with no sound played, resolves 500 ms after it started (`GLib.timeout_add`, not
     `setTimeout`); with `enable-animations` off it applies the end states at once and
     resolves after 50 ms. Sound playback extends only this hand-off, as specified below.
- Hook: wrap the dialog instance's `_confirm(signal)` (taskbar.js already wraps it; move that
  wrapper into the end-session feature or `lib/sessionExit.js` so there is one wrapper, and
  the taskbar listens for a `session-exit` notification instead): call
  `playSessionExit()`, then the original `_confirm(signal)` after it resolves. The dialog's
  auto-confirm timer and Alt → Boot Options go through `_confirm` too. Guard against a second
  confirm during the wait (ignore it). If the original rejects, log it and restore the panel,
  wallpaper and taskbar (the session didn't end).
- The QS power menu's direct paths (lock screen, `ShutdownAsync`/`RebootAsync`/
  `LogoutAsync` when the stock action is unavailable) play the same exit first. Logout
  through the dialog must not run it twice.
- Lock screen and suspend don't run it.
- disable(): restore the wrapped method, cancel the timeout and any eases, and reset
  translation/opacity of the panel and background actors.
- The feature runs whenever the end-session feature or the taskbar is enabled: put the hook
  in whichever is enabled (registry/ref-count in lib/sessionExit.js), so it works with
  either one off.
- Probe: open the dialog for logout with a stubbed `_dbusImpl.emit_signal` (never really log
  out the probe) with sound disabled, confirm: the signal is emitted 500 ± 1 frame ms later,
  not before; at that moment panel `translation_y === -panel.height`, taskbar fully hidden, every
  background actor opacity 0; a second confirm in between emits nothing more; disable
  restores everything; with animations off the signal comes within 100 ms.

## *Rev 3* Clean wallpaper fade, login fade-in, logout sound (user request 2026-11-03)

1. **Garbled wallpaper on logout.** The user sees glitchy/garbled graphics while the
   wallpaper fades. Rev 2 fades the background actors to opacity 0 "over the stage's black",
   but nothing opaque is painted behind them, so the uncovered area shows stale buffer
   contents. Fix: don't fade the wallpaper actors. Instead add one opaque black
   `St.Widget` per monitor (or one stage-sized one) **directly above
   `Main.layoutManager._backgroundGroup`** (same stacking as the wallpaper it hides: below the window
   actors, as rev 2's fade was; with the overview open, directly above the overview's
   background actors instead) with opacity 0, and ease it to 255 in
   **120 ms** ease-out-quad, starting 100 ms after the confirm as before. Restore = destroy
   it. Remove the background-opacity fade. Probe: at signal time the cover exists, is
   opaque and covers every monitor; no background actor's opacity changed.
2. **Login fade-in.** On session start (the extension enabled while
   `Main.layoutManager._startingUp` is true, user mode only; not on lock/unlock, not on a
   late enable), the wallpaper fades in from black fast: the same cover starts opaque and
   eases to 0 in **250 ms** ease-out-quad, starting when the stock startup animation starts
   (`startup-prepared`/`startup-complete`: read stock `layout.js` 51 to pick the hook so it
   runs with, not after, GNOME's own startup animation; if the extension's enable() runs
   after startup-complete, do nothing). The taskbar and top bar keep their stock/own startup
   behavior. Animations off: no cover. Destroy the cover when done and in disable().
   Probe: run the probe extension enabled from the start (it is, in runprobe.sh); the cover
   is opaque on the first frame after startup-prepared and gone ~250 ms later.
3. **Logout sound.** On a confirmed **log out, restart or power off** (not lock or
   suspend), play `/usr/share/sounds/ocean/stereo/desktop-logout.oga` at the confirm using
   `global.display.get_sound_player().play_from_file`; if absent, use
   `play_from_theme('service-logout', _('Logging out'), null)`. Don't ship a sound file.
   When playback doesn't throw, wait for the sound duration plus 100 ms before handing
   off to the stock confirm, at least the normal 500 / 50 ms and at most 4000 ms. Read the
   Ocean file lazily once and cache its duration at module level: the first Ogg packet
   supplies the Vorbis sample rate or Opus pre-skip (Opus uses 48000 Hz), and the last Ogg
   page's granule position supplies the sample count. Use 1500 ms if reading or parsing
   fails, or for the theme fallback. With sound disabled or playback throwing, retain
   500 / 50 ms. The dialog fade, panel slide and wallpaper cover start as before;
   restore/disable cancels the wait. Key `session-exit-sound` (b, default true), prefs row
   "Sound when signing out" next to the end-session settings. Probe: stub the player and
   check one call per confirm, none for lock/suspend or when the key is off; successful
   playback extends the hand-off, and disable cancels it.

**Rev 3 amendment (2026-11-03, measured):** extensions enable after `startup-prepared`
(GNOME 51 imports them asynchronously), and the startup overview's frames take 100-400 ms, so a
fade started with the stock startup animation was swallowed. The cover is created in enable()
while `_startingUp`, stays opaque through startup, and fades 250 ms from the first painted
frame after `startup-complete`. One `Clutter.Timeline` on the stage drives every cover (an
unmapped actor's own ease jumps to its end), for the log-out fade too.

## *Rev 4* Every shell dialog has the power menu's look (user request 2026-11-06)
"This extension dialog isn't themed like the rest of the dialogs (power dialog, etc). All dialogs should have the power menu styling", with a screenshot of Install Extension. This overrides "Other modal dialogs keep their existing behavior and styling" above.

Applies to every remaining stock dialog: Install Extension, run, keyring, access, audio device selection, keyboard a11y, mount, location, welcome, inhibit shortcuts, display change, and the force-quit close dialog.

- In the existing `ModalDialog.prototype.open` patch in `features/endSessionDialog.js`, any dialog that isn't already dressed gets a new `andromeda-dialog` class on `dialog.dialogLayout._dialog`. Skip: the end-session dialog, the polkit path (it keeps `_decorateAuth`), and any dialog with `andromeda-wifi-dialog`. Check the order against `features/wifiDialog.js` so wifi never gets both. Dress once per dialog, and forget it on `destroy`.
- Reuse `_decorateSurface` with its icon made optional: no icon on these dialogs, because there is no meaningful one to invent. Keep the soft shadow, the title and description line heights (when a `Dialog.MessageDialogContent` child exists; look through `contentLayout`'s children rather than assuming the first) and the 38% flat black lightbox. Reuse `_decorateButtons`, and re-apply it from `child-added` on `buttonLayout`, since `setButtons` and `addButton` can run after open.
- The close dialog isn't a `ModalDialog`: it builds a `Dialog.Dialog` on the window actor in `CloseDialog.prototype._initDialog`. Patch that method (original first, then add the class and button layout to `this._dialog`, whose inner surface is `_dialog._dialog`); no lightbox. Fall back to the original once the feature is off. Copy nothing from it into `_set` that outlives the dialog.
- `disable()` undoes all of it on open dialogs, as it does for auth: class, shadow, label attributes, saved properties, signals.
- CSS: add `.modal-dialog.andromeda-dialog` to each group in `stylesheet.css` that the power and polkit dialogs share (surface, content box, title, description, list rows, checkbox, button box, buttons and all their states, password entry, error labels), rather than writing a parallel copy. Add a general `.modal-dialog.andromeda-dialog StEntry` matching the polkit entry, for the run dialog. A dialog with one button has no Cancel, so `:first-child:last-child` keeps the filled confirm style.
- `features/dynamicColor.js`: add the selector to the `for (const end of [...])` list (line ~1073), and give the entries the same color rules as `auth`.
- St has no multi-class variables, so keep selectors at least as specific as stock's `.modal-dialog .modal-dialog-button-box .modal-dialog-button`. No blurred `box-shadow` on the dialog surface (soft shadow only); a small focus ring on a button is what the power dialog already has.
- Setting: still `end-session-dialog-enabled`. Change its schema summary and the prefs row title to cover all shell dialogs; keep the key name. Modes unchanged (`user`, `unlock-dialog`).
- The login screen's conflicting-session dialog is greeter mode and stays out of this rev.

## *Rev 5* The login screen uses the same dialogs (user request 2026-11-06)
"The power menu on the login screen isn't using our modifications we did for the power menu on the user account." This overrides "Modes unchanged" and the conflicting-session line in Rev 4.

The login screen's dropdown already comes from `quick-settings`, which runs in `gdm`. Its Restart and Power off open `Main.endSessionDialog`, which stock creates in every session mode (`main.js`), but `end-session-dialog` isn't registered for `gdm`, so those dialogs are stock.

- Add `gdm` to the `end-session-dialog` feature's modes, and reword its comment. Same setting, same code, no greeter branch.
- That also dresses other greeter dialogs through the `ModalDialog.prototype.open` patch (conflicting session, network secrets). This is intended.
- `sessionExit` runs on the greeter too: dialog fade, panel slide, wallpaper cover. The sound stays off, as `_soundEnabled()` allows only `user` and `unlock-dialog`.
- `wifi-dialog` stays `user` only, so a greeter Wi-Fi password prompt takes the generic dress.
- Probe, in the `SESSION_MODE=gdm` run: the feature is registered, and `Main.endSessionDialog.dialogLayout._dialog` has `andromeda-end-session`.

## *Rev 6* Windows close first, then the bars and the sound (user request 2026-11-09)
"The windows stay open until the sound finishes playing. All of the windows close first, then the taskbar and top bar." And: "play the sound after the windows close but while the taskbar and top bar animate out." This reorders Rev 2 and Rev 3.

The close is visual. No window is asked to quit early, because `window.delete()` would raise save prompts and make browsers lose their restorable windows, and it can't be undone if the session doesn't end. Apps still quit when gnome-session ends the session, after the hand-off, as they do today.

Order after a confirmed log out, restart or power off, when the taskbar or end-session feature owns the exit (`this._owners.size`):
1. **At the confirm:** the dialog fade as now. Every window closes at once, with the stock close motion: opacity 0, scale 0.8 about the center, **150 ms** ease-out-quad. Under `St.ReducedMotion.REDUCE` the scale stays 1.
2. **When the 150 ms ends, together:** the logout sound starts, `session-exit` is emitted (taskbar slides out), the top bar slides up (300 ms), and the wallpaper cover starts 100 ms later as now.
3. **Hand-off:** the existing wait, `max(500 / 50 ms, min(sound + 100, 4000))`, now counted from step 2. Total time is 150 ms longer than before when there are windows.

Details:
- Windows are every `global.get_window_actors()` entry that is `mapped`, skipping those already in `Main.wm._destroying`. No type filter: stock's types miss menus and desktop-icon windows, which should go too.
- Overview open: real windows are unmapped there, so do the same to what shows them: each `WindowPreview` in the `_windows` array of every workspace (walk the views as `WallpaperCover.show` does), and fade the workspace thumbnails (`controls._thumbnailsBox` and each secondary monitor's `_thumbnails`) to opacity 0 with the same timing.
- With nothing to close (empty desktop, greeter, overview without windows and thumbnails) skip step 1, so step 2 runs at the confirm. With animations off, apply the end states at once and run step 2 synchronously. The sound-only path (no owners) doesn't touch windows and plays at the confirm.
- The step 1 to step 2 delay is a `GLib.timeout_add`, not an ease callback, so a stalled frame clock can never block the logout.
- `restore()` cancels the new timer and puts every window and preview back: opacity, scale, pivot. `_actors` records one property per actor today and must record several.
- Lock and suspend still don't run any of this.

Probe (`sessionExit` step): with a real test window open: at confirm + 60 ms the window is fading, no sound has played, the panel hasn't moved and `session-exit` hasn't fired; by ~150 ms + 2 frames the window is at opacity 0, the sound has played exactly once and the panel is moving; the signal comes at `150 + soundWait` (+ 2 frames), not before. `exit.restore()` during step 1 and during step 2 returns opacity, scale and pivot to their originals and plays no sound if canceled in step 1. Same in the overview with a preview. With no windows, the existing at-confirm timings still hold. Animations off: windows hidden at once, signal within 100 ms.

## *Rev 7* Windows really close; no wallpaper flash at the end (user request 2026-11-12)
"When logging off, the windows close visually but don't actually close. Let's make it so the windows actually close, and then prevent the background from flickering from black, to wallpaper, to black again." Supersedes Rev 6's "The close is visual" paragraph; Rev 6's order and timings otherwise stand. Applies to log out, restart and power off when the taskbar or end-session feature owns the exit; never to lock or suspend.

### 1. Real close
At the confirm, together with Rev 6's close motion:
- **Browsers** (Chromium family: wm_class / app id matching `chrom`, `google-chrome`, `brave`, `microsoft-edge`, `vivaldi`, `opera`, and their `chrome-*`/`brave-*` web-app windows; Firefox family: `firefox`, `librewolf`, `zen`, `floorp`, `waterfox`): send `SIGTERM` once per distinct `meta_window.get_pid()` (`Gio.Subprocess` `kill -TERM -- <pid>`, no shell). Deleting their windows one by one would make them restore only the last window; SIGTERM is what they get at session end today, so session restore is unchanged.
- **Every other window** with `can_close()` and type NORMAL, DIALOG, MODAL_DIALOG or UTILITY that is not transient for another window: `meta_window.delete(global.get_current_time())`. Skip DESKTOP/DOCK types, override-redirect windows and the shell's own (`Main.wm` close dialogs).
- Track the closed set by `MetaWindow` (`unmanaged` signal, or gone from `global.display.list_all_windows()`).

**Waiting.** Rev 6's step 2 (sound, taskbar and top bar slide, cover) now starts when **every** tracked window is gone *and* the 150 ms motion is done, instead of at 150 ms. The hand-off wait after step 2 is unchanged.

**Something refuses.** Cancel the exit with `restore()` (windows, panel, taskbar and dialog come back, no sound if step 2 hasn't started; the stock dialog is canceled as today) when either:
- a new window of type NORMAL, DIALOG or MODAL_DIALOG maps while waiting (a "Save changes?" prompt); or
- tracked windows remain **4 s** after the confirm (an in-window prompt such as an AdwDialog, or a hung app).
The remaining windows stay where they are, so the user sees what blocked the log out. Nothing else is shown. Windows that did close stay closed. A new confirm starts the whole thing again.

With no closable windows step 2 runs at the confirm as in Rev 6. Animations off: the visual end states apply at once, but step 2 still waits for the real close (same 4 s cap). Every wait is a `GLib.timeout_add`; the window signals are disconnected in `restore()`/`disable()`.

The overview path keeps Rev 6's preview and thumbnail fade; the real windows behind the previews are closed the same way.

### 2. No wallpaper flash at shutdown
Cause: when gnome-session ends the shell, `lib/sessionCleanup.js`'s `uiGroup.destroy` wrapper calls `extension.disable()` first. That reaches `sessionExit.release()` → `restore()`, which destroys the black cover and puts the panel, taskbar and window opacity back, so the wallpaper (and any not-yet-killed window) shows again until uiGroup is destroyed and the stage goes black.

If the shell ends while locked (v45), `lib/stockSessionFixes.js` releases the unlock dialog's grab before `uiGroup` is destroyed, also during first setup. Stock puts that grab on `uiGroup`, whose destruction releases it; the dialog then released it again, threw "incorrect pop" and skipped the rest of its cleanup. The login dialog doesn't release its grab when destroyed, so the greeter is left alone.

Fix: in that wrapper, before `disable()`, when an exit has played or is playing (`sessionExit.ending`, or the hand-off has happened), add one opaque black `St.Widget` straight to `global.stage` (not inside uiGroup), stage-sized, above every other stage child, `reactive: false`, with a persistent accessible state. It survives the uiGroup teardown and stays until the shell exits. `restore()` called because of shutdown (`extension._shuttingDown`) must also not destroy the wallpaper cover or emit visible restores; the stage cover makes that safe either way. A normal disable (no shutdown) restores exactly as before. Don't add the stage cover on a shutdown without a played exit (crash restart, `--replace`).

### Probe (`sessionExit` step)
- Open one test client that closes on delete and one that, on delete, maps a second dialog window instead: confirm → the first is unmanaged; the second's prompt cancels the exit: panel back at `translation_y` 0, cover gone, the prompting client's windows at opacity 255, no `ConfirmedLogout` emitted.
- With only a client that closes: step 2 (sound stub call, `session-exit`) fires only after its `unmanaged`, and the signal still comes `soundWait` later.
- A client that ignores delete: exit canceled at 4 s ± 2 frames.
- A browser match is stubbed (fake wm_class) and gets one `kill -TERM` per pid, never `delete()` (stub the subprocess launcher; never signal a real process in the probe).
- Shutdown: after a played exit, call the uiGroup destroy wrapper path's cover helper and check a stage child named `andromeda-exit-cover` is opaque, a direct child of `global.stage`, and the wallpaper cover was not destroyed by the shutdown `restore()`. Never destroy the probe's real uiGroup.

## *Rev 8* Force close running apps (user request 2026-11-12)
"Whenever I try logging out, logout fails because the claude session is occupying it. While that's a good check, there should be a checkbox that says forcefully close running session and log out." Cause: Rev 7 sends `delete()` to Ptyxis; with a process running in a tab it maps "Close terminal?" (or keeps the window), so the exit is canceled. Rev 7 stays the default; this adds an opt-in.

### Checkbox
- A `CheckBox` (`resource:///org/gnome/shell/ui/checkBox.js`) labeled **"Force close running apps"**, added by `features/endSessionDialog.js` as the last child of `_messageDialogContent`, stored as `dialog._andromedaForce`. Same row style as the updates checkbox (48 tall, padding 0 16, radius 20, tile fill, box centered, 14 500 label, checked box primary): add its style class to the same `stylesheet.css` / `dynamicColor.js` rules as `_checkBox`, not a parallel copy. 8 above it when the updates row or the battery warning is visible.
- Visible for log out, power off, restart and restart-and-update, only in session mode `user` (hidden on the greeter: nothing there to close). **Unchecked every time the dialog opens** (hook the existing open/`_sync` path); never remembered, no setting.
- Description unchanged. When checked, the confirm label stays as it is (the stock "anyway" wording for inhibitors keeps working).
- `disable()` destroys the checkbox and clears `dialog._andromedaForce`; an open dialog keeps working.

### Behavior when checked
`sessionExit`'s `_confirm` wrapper reads `this._andromedaForce?.checked === true` at the confirm and calls `exit.play({force})`. `play`, the `lib/sessionCleanup.js` wrapper of `play`, and `playSessionExit` pass the options through. Unchecked (or absent): Rev 7 exactly.

With `force`:
1. Same closes as Rev 7 at the confirm (`delete()`, browser `SIGTERM`, close motion).
2. A newly mapped NORMAL/DIALOG/MODAL_DIALOG window does **not** cancel; it joins the tracked set (except our own clients).
3. **1.5 s** after the confirm: every tracked window still managed gets `kill -TERM -- <pid>` once per distinct pid.
4. **3 s** after the confirm: pids whose windows are still managed get `kill -KILL -- <pid>`.
5. Step 2 of Rev 6 (sound, bars, cover) starts when every tracked window is gone and the 150 ms motion is done, or at **4 s** after the confirm, whichever is first. Force never cancels the exit; `restore()` from elsewhere (disable, a second cancel) still does.

Pid safety, for every signal sent: `Number.isInteger(pid) && pid > 1`, not the shell's own pid (`new Gio.Credentials().get_unix_pid()`), never a window matched by `_isOwnClient`, never an override-redirect window or a `Main.wm` close dialog. All signals go through `sessionExitHooks.launch` (argv, no shell). Lock and suspend still run none of this.

### Probe (`sessionExit` step) and checks
- Dialog: after `Main.endSessionDialog` opens with type 0 in `user` mode, `_andromedaForce` exists, is visible and unchecked; reopen after checking it → unchecked again. Type 0 in a `gdm`-mode run: hidden.
- Force with the refusing client from Rev 7 (maps a prompt on delete): the exit is not canceled at the prompt; the stubbed launcher gets one `-TERM` for its pid at 1.5 s ± 2 frames and one `-KILL` at 3 s ± 2 frames (the stub never signals; the probe then closes the client itself), and `session-exit` fires by 4 s + 2 frames. Never a signal for the shell's pid or an Andromeda client.
- Force with a client that closes on delete: no `-TERM`/`-KILL` for it; timings as Rev 7.
- Unchecked: the Rev 7 checks still pass unchanged.

## *Rev 9* No force checkbox: list what is holding up the exit (user request 2026-11-14)
"It shouldn't have a checkbox that says to forcefully terminate. Instead, we should show a list of applications that is holding up the log off, with messaging that says that it is. The log off button now becomes Sign out anyway. If nothing is holding up the log off, then use the default dialog messaging." Removes Rev 8's checkbox; Rev 8's force behavior stays and is now reached only through the "anyway" button below.

### Two states of the dialog
- **Default** (nothing known to block): exactly today's dialog without the checkbox: type icon, "Sign out?" / "Power off?" / "Restart?" / "Restart and install updates?", the countdown description, the updates row and battery warning as now, buttons Cancel + "Sign out" / "Power off" / "Restart" / "Restart and install". The countdown auto-confirms as now.
- **Blocked**: shown when something holds up the exit (see below).
  - Title: **"Apps are blocking sign out"** / **"Apps are blocking power off"** / **"Apps are blocking restart"** (restart and install uses restart).
  - Description: **"Cancel to save your work in these apps, or sign out anyway. Unsaved work will be lost."** (power off anyway / restart anyway).
  - The list of blocking apps under it (below), then the updates row / battery warning if they apply.
  - Buttons: Cancel + **"Sign out anyway"** / **"Power off anyway"** / **"Restart anyway"**, the confirm button keeps initial key focus as now.
  - **No countdown**: no countdown text and the stock timer is stopped, so nothing is ever force-closed automatically. Cancel works as now.
  - The confirm here runs the exit with `force: true` (Rev 8's "Behavior when checked", unchanged: TERM at 1.5 s, KILL at 3 s, step 2 by 4 s, same pid safety).

### What counts as blocking
1. **Session inhibitors**, known when the dialog opens: the stock `_applicationSection` rows gnome-session fills (apps that inhibit logout, with their reason). If there are any, the dialog opens straight in the blocked state. This replaces today's "Some apps are busy" wording.
2. **Windows that refuse to close**, known only after a try: a default-state confirm runs Rev 7 as now. Where Rev 7 would cancel (a new NORMAL/DIALOG/MODAL_DIALOG window maps while waiting, or tracked windows remain at 4 s), instead: restore windows, panel, taskbar and cover exactly as Rev 7's cancel does, but **don't cancel the stock dialog**: bring it back (opacity, modal grab, lightbox) in the blocked state, listing the apps whose windows are still managed (the remaining tracked windows plus the apps of any prompt windows that mapped). gnome-session's request stays pending, so the "anyway" button still sends the stock confirmation and Cancel still sends the stock cancel.

### List rows
- One row per app (group windows by `Shell.WindowTracker.get_default().get_window_app(window)`; a window with no app gets its own row named by its title), merged with the inhibitor rows (an app in both appears once, with the inhibitor's reason). Same row look as the stock application rows we already restyle (28 px icon, joined-list radii 20/4, tile fill); reuse those rules, no parallel copy.
- Row text: the app name; secondary line: the inhibitor's reason if any, otherwise the title of the app's prompt window if one mapped (e.g. "Close terminal?"), otherwise the title of its first remaining window, ellipsized at the end.
- Clicking a row (or Enter/Space on it; rows are focusable buttons with the app name as accessible name) cancels the dialog the normal way and activates that app's prompt window, or its first remaining window, or for an inhibitor-only row `app.activate()`.
- Our own clients and the Shell's close dialogs never appear in the list (same filters as Rev 8's pid safety).
- If every listed window goes away while the blocked dialog is open (the app quit on its own), the row disappears; when the list becomes empty and no inhibitor rows remain, the dialog goes back to the default state with the countdown restarting from the full time.

### Removals and cleanup
- Delete `dialog._andromedaForce`, its creation, label, margins and style class from `features/endSessionDialog.js`, `stylesheet.css` and `features/dynamicColor.js`. The `_confirm` wrapper in `lib/sessionExit.js` decides `force` from the dialog's blocked state, not a checkbox.
- `disable()` with the blocked dialog open: remove our rows and restore stock text/buttons as today; an open dialog keeps working. Every signal on the tracked windows is disconnected in `restore()`/`disable()`.
- Greeter (`gdm` mode): no windows to try; only inhibitor rows can make it blocked.

### Probe (`sessionExit` step) and checks
- Replace Rev 8's checkbox checks: the dialog in `user` mode has no `_andromedaForce` and no checkbox row.
- Default state with no blockers: Rev 7 checks still pass (a client that closes on delete; exit continues).
- Refusing client (maps a prompt on delete): no cancel of the stock dialog; the dialog is back at opacity 255 with the modal grab, title "Apps are blocking sign out", one row for the client app with the prompt title as its secondary line, confirm label "Sign out anyway", no countdown text, stock timer stopped, no `ConfirmedLogout` yet. Confirm → force path: one stubbed `-TERM` at 1.5 s ± 2 frames, `-KILL` at 3 s ± 2 frames, `session-exit` by 4 s + 2 frames.
- Client that ignores delete: blocked state at 4 s ± 2 frames, its row secondary line is its window title.
- Clicking the row: dialog canceled, the client's window has focus.
- The client closes itself while the blocked dialog is open: back to the default state, countdown restarted.
- An inhibitor (fake inhibitor path on the private bus, as the probe can) opens the dialog straight in the blocked state.

## *Rev 10* The dialog doesn't come back while the exit runs (user report 2026-11-18)
"When the popup happens and I force sign out, all the tasks close including the taskbar, which is normal, but then the sign out dialog reappears."

### Cause
Our `_confirm` wrapper (`lib/sessionExit.js`) holds back the stock `ConfirmedLogout`/`ConfirmedShutdown`/`ConfirmedReboot` signal while it closes windows (up to 4 s, force or not) and plays the sound. Until that signal arrives, gnome-session still watches its inhibitor store for the open dialog, and each inhibitor that goes away (an app we close or kill, or the "not responding" inhibitor of a client that dies) makes it call `EndSessionDialog.OpenAsync` again with the new list. Stock `OpenAsync` calls `this.open()` on the faded-out dialog, which brings it back over the exit motion, and `this._startTimer()`, which starts a new countdown. The journal of the 2026-11-18 sign-outs shows the pattern ("Client '…' failed to reply before timeout" followed by repeated "Entering running state").

### Behavior
- While a confirmation is running (from the click on the confirm button, or the countdown reaching 0, until our wrapper has either forwarded the stock confirm or given up), an `OpenAsync` from gnome-session still updates the dialog's state as stock does (type, inhibitor list, buttons) but **does not show the dialog and does not start a countdown**. It returns success to gnome-session.
- When the attempt is given up as in Rev 9 (refused closes), the blocked dialog comes back through Rev 9's path as now, listing the latest state.
- When the attempt is canceled (restore → stock `cancel()`), nothing changes: gnome-session gets `Canceled` as now, and the next sign out opens the dialog normally.
- Outside a running confirmation, `open()` and `_startTimer()` behave exactly as before (stock + Rev 9).
- Lives in `lib/sessionExit.js` next to the `_confirm` override, so it also holds when only the exit sound (no endSessionDialog feature) delays the confirm. The overrides are instance properties on `Main.endSessionDialog`, delegate to the prototype method looked up at call time (the endSessionDialog feature patches the prototype), and are removed with the `_confirm` override when the hook goes away.

### Checks (`tools/session-exit-test.js`)
- During a pending confirmation, `dialog.open()` returns true without calling the prototype `open`, and `dialog._startTimer()` does nothing.
- After the confirmation finishes (forwarded or restored), both delegate to the prototype again.
- Dropping the hook leaves no own `open` / `_startTimer` / `_confirm` property on the dialog (or restores the ones that were there).

## *Rev 11* No input while the exit runs (user report 2026-11-19)
"When the sign out sequence happens, user is still able to launch the app drawer while the screen is black or enter overview mode."

### Cause
Stock `_fadeOutDialog()` calls `popModal()`, which drops the dialog's grab. `Main.actionMode` goes back to `NORMAL` for the whole exit, so Super / overview keybindings, the launcher key, the drawer and desk gestures and Alt+Tab all work again. The stock event blocker left in the faded dialog covers only the dialog's monitor and sits below top chrome, where the drawer lives. After the hand-off, `lib/sessionCleanup.js` also pops the overview's grab on purpose. The bars are already gone when the screen is black (panel slides up, taskbar hides on `session-exit-motion`), so hiding them isn't the fix.

### Behavior
- **Input shield.** From the confirm (the start of `SessionExit.play()`, right after `_fadeOutDialog()`) until the exit is restored or the Shell shuts down, nothing the user does reaches the Shell or clients: no keybinding, gesture, click or scroll. That includes the window-closing phase before the screen goes black.
- Mechanism: one transparent, reactive `St.Widget` (`name: 'andromeda-exit-input-shield'`, bound to the stage size with a `BindConstraint`, persistent accessible state per AGENTS.md) added with `Main.layoutManager.addTopChrome`, and `Main.pushModal(shield, {actionMode: Shell.ActionMode.NONE})`. Keybindings registered for `ActionMode.ALL` may still run; that's accepted.
- Applies on every confirm path `play()` handles, with or without `_owners` (the sound-only path too), in `user`, `unlock-dialog` and `gdm` modes.
- **Released in `restore()`** (pop the grab, destroy the shield) before anything else in `restore()`, so Rev 9's blocked dialog (`showBlocked` pushes its own grab) and a canceled exit get input back. `disable()` releases it through `restore()`. `restore(true)` (shutdown) releases it too; the shutdown cover keeps the screen black.
- **The stock dialog opening again** after the hand-off (gnome-session can call `OpenAsync` again with inhibitors after `ConfirmedLogout`): the dialog's own grab is newer, so it gets input. If that dialog is then **canceled** (`Canceled` emitted), run `restore()` so the panel, taskbar, wallpaper and input come back instead of leaving a black session with no input. Hook this on the dialog's `cancel` path (not `closed`, which gnome-session's `Close` also triggers), install and remove it with the existing `_confirm` override, and don't call `restore()` from our own `restore()`-driven `cancel()`.
- Release must be idempotent: popping twice, or after the shield was destroyed with `uiGroup` (stock `pushModal` auto-pops on actor destroy), is a no-op, no CRITICAL.

### Checks (`tools/session-exit-test.js`, plus the stubs it needs)
- After `play()`: one `pushModal` on the shield with `actionMode: NONE`; the shield is top chrome and stage-sized.
- `restore()`: the grab is popped and the shield destroyed before `showBlocked` runs (Rev 9 path) and before stock `cancel()` (cancel path).
- `restore(true)`: grab popped, shield gone, no second pop when the shield is later destroyed.
- `disable()` mid-exit leaves no shield, no grab, no signal on the dialog.
- After the hand-off, stock dialog canceled → `restore()` ran once (panel `translation_y` restored, `session-exit` false emitted). Our own restore-driven cancel doesn't re-enter.
- Existing Rev 7–10 checks still pass, and `gjs -m tools/end-session-dialog-test.js` passes.

### Live check (nested shell)
Sign out from a nested `tools/nested.sh` session with a window open: during the window fade and the black screen, press Super, the launcher key and Alt+Tab and click where the taskbar was. Nothing opens. Then a refusing client (Rev 9): the blocked dialog takes clicks and keys, and Cancel gives back a working desktop.

## *Rev 12* The pointer goes away when the chime starts (user request 2026-11-19)
"when sign out is in progress and the chime starts, the cursor should go away"

### Behavior
- When step two starts (`start()` in `SessionExit.play()`, the moment the sign-out sound plays, or would play when the sound is off or muted by the theme), hide the pointer with `global.backend.get_cursor_tracker().inhibit_cursor_visibility()`. It stays visible during the window-closing phase before that. Glint's overlay already follows `get_pointer_visible()` / `visibility-changed`, so it hides with it.
- Applies on every confirm path `play()` handles, with or without `_owners`, like Rev 11's shield.
- **Shown again** (`uninhibit_cursor_visibility()`) in `restore()` outside shutdown: a canceled exit, `disable()`, and the reopened stock dialog's Cancel get the pointer back. `restore(true)` keeps it hidden over the final black frames.
- **Stock dialog reopened** after the hand-off (Rev 11): while its grab is newer than the shield's (`notify::revoked`), the pointer is shown so its buttons can be clicked; stock Close hides it again.
- One inhibit at most, never an uninhibit without a matching inhibit; a tracker error is logged and doesn't interrupt the exit.

### Checks (`tools/session-exit-test.js`)
- Visible while windows close; hidden when step two starts, including the silent-logout and empty-desktop paths; still hidden after the hand-off.
- `restore()`, `disable()` mid-chime and the reopened dialog's Cancel uninhibit exactly once; `restore(true)` and uiGroup destruction leave it hidden.
- Reopened dialog shows it; stock Close hides it again.
- A throwing tracker is logged, the exit completes, and `restore()` doesn't uninhibit.

## *Rev 13* A restart that the system refuses gives the desktop back (user report 2026-11-27)
"I lost my entire desktop upon logging in from the lock screen. I had to forcefully power down the system."

### Cause
The journal of 2026-11-27 22:04: a restart (Software's Restart & Install) was confirmed, our exit closed the windows, hid the bars, faded in the wallpaper cover, hid the pointer and pushed the Rev 11 input shield, then handed `ConfirmedReboot` to gnome-session. The lid closed one second later; logind refused the reboot (`Action suspend already in progress, refusing requested reboot operation`), gnome-session logged `Shutdown failed` and `Entering running state`, and called the dialog's D-Bus `Close`. After resume and unlock the session was alive but showed only the exit cover, with no pointer and no input, until a forced power-off.
After the hand-off, `restore()` runs only from a stock `cancel()` (Rev 11) or from disable/shutdown; nothing reacted to `Close`.

gnome-session (main, `gnome-session/gsm-manager.c`): a confirmed restart or shutdown stays in the query-end-session phase until logind accepts the request. If logind refuses it, or polkit denies it, `on_shutdown_prepared(FALSE)` calls `gsm_shell_close_end_session_dialog()` (the D-Bus `EndSessionDialog.Close`) and then `cancel_end_session()`, which goes back to the running phase. That is the only place gnome-session calls `Close`, and a normal logout, restart or shutdown never calls it. (Rev 11's note about `closed` is about the Shell's own `close()`, which also emits `Closed`. It is not about this D-Bus call.) `SessionRunning` is emitted only at startup and `IsSessionRunning()` is also true during query-end-session, so neither one can tell that the session backed out.

### Behavior
- **D-Bus `Close` after the hand-off restores the exit.** Install an own `Close` property on `Main.endSessionDialog` alongside the existing `_confirm` / `cancel` / `open` / `_startTimer` overrides (same descriptor save and restore, same "delegate to the prototype looked up at call time" rule). GJS's exported object looks up `this.Close` at call time, so the instance override receives gnome-session's call. When it runs while the exit has been handed off (`ending`, no pending `_confirmation`, no `_resolve`), call the stock `Close` (it closes the leftover faded dialog) and then the normal `restore()` (not `restore(true)`). Otherwise just delegate to the stock `Close`.
- `restore()` from here releases the input shield, shows the pointer, destroys the wallpaper cover, brings back the panel, the taskbar and the remaining windows (opacity, scale, pivot), and emits `session-exit` false so `lib/sessionCleanup.js` releases its overview hold. It must not emit `Canceled` (gnome-session already canceled); the stock `Close` already closed the dialog, so `restore()` doesn't touch it. Windows that already closed stay closed, as in stock GNOME.
- The next sign-out or restart opens the dialog and runs the exit normally.
- **While locked** (the lid-close case): restore right away under the lock screen. The unlock then shows the normal desktop.
- Applies in `user`, `unlock-dialog` and `gdm` modes, with or without `_owners` (sound-only path), like Rev 11.
- No D-Bus subscription and no timer: gnome-session tells us through `Close`.

### Checks (`tools/session-exit-test.js`, plus stubs)
- After the hand-off, calling `dialog.Close()` runs the prototype `Close` once and then `restore()` once (shield popped and destroyed, pointer uninhibited, cover destroyed, panel `translation_y` restored, `session-exit` false emitted), with no `Canceled` emitted and no stock `cancel()` call.
- `Close` before any exit, during a pending confirmation, and on a Rev 9 blocked dialog only delegates to the prototype and doesn't restore.
- After `restore(true)` (shutdown), `Close` only delegates.
- Dropping the hook leaves no own `Close` property (or restores the one that was there).
- Rev 9–12 checks still pass, and `gjs -m tools/end-session-dialog-test.js` passes.

### Live check
For the real case: confirm Restart and close the lid within a second. After resume and unlock, the desktop, the bars and the pointer are back. In a nested shell: confirm a restart, then call `Main.endSessionDialog.Close()` from Looking Glass once the screen is covered. The desktop comes back and takes input.

## *Rev 14* The blocked dialog comes up fast for prompts inside a window (user request 2026-11-29)
The user asked for less delay between confirming Sign out and "Apps are blocking sign out". They test it with Claude Code sessions running in Ptyxis tabs.

### Cause
Rev 9 shows the blocked state right away only when a new prompt window maps. libadwaita apps (Ptyxis "Close terminal?", Text Editor, Nautilus) show an `AdwAlertDialog` inside the existing window. No new window maps, so the user waits for the `closeTimeoutMs` cap (4 s). Today, `closeTimeoutMs` is both the cooperative cap and the force-path step-2 deadline.

Mutter 51 facts (read in mutter 51.1 source):
- `MetaWindowActor::damaged` is emitted from `meta_wayland_surface_apply_state` for any commit with surface or buffer damage, Xwayland windows included. It fires at commit time, whatever the actor's opacity or mapped state, so the 150 ms close fade doesn't hide it.
- `window.delete()` pings the client, but a pong is not visible from JS. Only `is-alive` going false at 5 s is.
- An in-window dialog changes no title, size or window list, so damage is the only cheap signal.

### Behavior
New hooks in `sessionExitHooks`: `promptMs: 500` and `blockedCapMs: 2000`. `closeTimeoutMs` stays 4000.

1. **A window that redraws after its close request is prompting.**
   - In `_closeWindows`, before each `window.delete()`, connect `damaged` on that window's `get_compositor_private()` actor. The handler adds the window to `_damagedWindows` and disconnects itself, so a window redrawing at 120 Hz costs one callback.
   - Only windows that got `delete()` are watched. SIGTERM'd browsers (they can't prompt, and video damages all the time) and `nonBlocking` windows are not.
   - The force path ignores damage.
   - There is no grace period after the confirm: with animations off, a prompt's only damage is the 1-2 frames right after delete.
   - Disconnect the handler in the window's `unmanaged` handler (the actor is still alive there) and in `_disconnectWindows()`. Never touch an actor after its window is gone.
2. **Early blocked state.**
   - In the 10 ms poll (cooperative path only), the blocked exit runs when `elapsed >= promptMs` and some pending window that is still managed and allowed is in `_damagedWindows`. It is the same exit as the cap, with the same `windows`/`prompts` lists.
   - A first damage later than `promptMs` (for example at 1.2 s) triggers on the next tick.
   - A new prompt window mapping still triggers at once, as in Rev 9.
3. **Fallback cap 2 s.** The cooperative cap becomes `blockedCapMs` (2000). It now only covers windows that commit nothing after delete (hung, or silently ignoring it). The force path keeps `closeTimeoutMs`.
4. **The exit continues by itself if the blocking windows quit soon.**
   - A blocked state entered from a close attempt (prompt map, damage or cap, not one opened by inhibitors) carries `continueUntil = confirmedAt + closeTimeoutMs`.
   - If the list empties with no inhibitor rows before `continueUntil`, the held-back confirm is replayed instead of returning to the default state.
   - After `continueUntil`, Rev 9 applies as written: default state with the full countdown.
   - Invariant: any sign out that completes today (every window gone within 4 s of the confirm) still completes without a second click.
   - Mechanism:
     - `sessionExit` keeps the arguments of the wrapped `_confirm` call (so the Restart variants replay the same stock signal) and the confirm time.
     - `showBlocked(windows, prompts, {continueUntil})` gets a third argument, stored on the dialog's state.
     - In `features/endSessionDialog.js` `_decorate`, at the `wasBlocked && !busy` transition, schedule an idle (`GLib.idle_add`, id kept and removed on cancel/close/disable) instead of `_startTimer()` while `continueUntil` hasn't passed. `_decorate` can run inside stock `_sync`/OpenAsync, so the replay never runs there.
     - The idle rechecks before replaying: not blocked, dialog OPENED/OPENING, `!sessionExit.ending`, no pending confirmation, deadline not passed. If they hold, it calls `dialog._confirm(...savedArgs)`. `_andromedaBlocked` is false by then, so the replay is cooperative. If a check fails, do what Rev 9 does now.
     - Apply the same rule at `_showBlocked`'s empty-list branch.
   - At most one replay per user confirm: if the replayed attempt blocks again, it is plain Rev 9 with no `continueUntil`. Cancel, a row click and `closed` clear `continueUntil` and the idle.
   - Rev 10 needs no change: the replay sets the pending confirmation synchronously, before its first await, so the OpenAsync calls that follow are suppressed again.
5. **Force path unchanged.** TERM at 1.5 s, KILL at 3 s, step 2 by `closeTimeoutMs` (4 s).

A false positive (an app that redraws and then quits between 0.5 s and 4 s) shows as a short blip: the windows come back, the blocked dialog fades in, then the exit continues. That is accepted.

### Checks
- `tools/session-exit-test.js`:
  - Damage at 20 ms, window still managed: still `ending` at 499 ms; blocked at 500 ms with `continueUntil`.
  - Damage, then unmanaged at 300 ms: step two, never blocked.
  - No damage: blocked at 2000 ms. The existing 3999 ms test and the cap override stub move to `blockedCapMs`.
  - A browser window emitting damage is blocked at 2000 ms, not 500 ms.
  - First damage at 1200 ms: blocked by 1210 ms.
  - Force: damage is ignored, and TERM, KILL and 4 s are unchanged.
  - The actor handler is gone after its first emission, after `restore()` and after `disable()`; `disconnected()` also checks actors.
  - Replay: same arguments, cooperative, `dialog.open()` suppressed during it; no replay after the deadline or a second time.
  - Production values: `promptMs === 500`, `blockedCapMs === 2000`, `closeTimeoutMs === 4000`.
- `tools/end-session-dialog-test.js`:
  - The list empties before `continueUntil`: no `_startTimer`, one deferred continue.
  - An inhibitor row remains: the dialog stays blocked.
  - Past the deadline, or opened blocked by an inhibitor: Rev 9 countdown.
  - Cancel clears the pending continue.
- Probe `sessionExit` step, with two new modes in `tools/probe/session-exit-window.js`:
  - `inline`: refuses close-request and changes a widget. Blocked between `promptMs` and `promptMs + 250`; the row's secondary line is the window title.
  - `slow`: redraws continuously and quits 1 s after delete. The blocked dialog appears, then step two runs with no second confirm, `_timerId` stays 0 throughout, and there is exactly one `ConfirmedLogout`.
  - The existing static `ignore` client is blocked by `blockedCapMs` + 2 frames. Log whether the damage or the cap path hit; a hit at 500 ms means focus churn damages windows, which is acceptable.
  - Rev 9's "client closes itself, back to default + countdown" check: the client now closes after the 4 s deadline.
  - Force checks unchanged. No geometry is involved, so one targeted run at 1.667 is enough.

### Live check
Sign out with a Claude Code session running in a Ptyxis tab: "Apps are blocking sign out" shows about 0.5 s after the confirm, listing Ptyxis with "Close terminal?". Repeat with unsaved Text Editor text. A sign out with only apps that close cleanly runs straight through.

## Rev — Finish panel layout before shutdown (2026-12-07)

At Shell exit, stock panel restoration can leave several shallow relayouts queued for `panelBox`.
Mutter 51 removes one entry when the panel leaves the stage, so later entries can reach it after
destruction. After feature teardown, session cleanup hides the panel and drains layout while the
panel still belongs to the stage. An ordinary extension disable restores the live panel.

## Rev — Bluetooth indicator after shutdown (2026-12-09)

Stock LayoutManager destroys uiGroup on `global::shutdown` before `main.js` runs its time-limits shutdown loop.
Feature teardown stops Quick Share's Bluetooth scan, so BlueZ drops the devices that scan found while that loop
runs. The stock Bluetooth indicator's `devices-changed` handler (never disconnected in stock) then writes to its
destroyed icon: `St.Icon … already disposed` Gjs-CRITICALs from `status/bluetooth.js:463`. That happened in 2 of 15
nested shutdowns with Andromeda and 0 of 5 without it. Like the date menu's CalendarServer source, session cleanup
silences `devices-changed` on `quickSettings._bluetooth._client` in the shutdown path only. It blocks the handlers
instead of disconnecting them, because the stock toggle disconnects its own handler by id when it is destroyed. An
ordinary disable keeps them.
Evidence: a nested shutdown hook that emits `devices-changed` after uiGroup's destruction logged the CRITICAL in
2 of 2 runs on master and 0 of 2 with this change. `tools/lifecycle-test.js` guards it. The headless probe can't: by
its shutdown the stock client has no handler left.

## *Rev 15* Sign-in parts and desktop leave first, then the wallpaper (user pick 2026-12-08)
User: "When restarting or powering down, the top bar animates out, but the login screen stays until it jumps to
black. Create some mockups", then, on option B of `14-login-exit-mockups.html`: "Lets do B", "So B for both logging
out and rebooting". B: what sits on the wallpaper fades and shrinks a little first (150 ms), then the bars leave and
the wallpaper fades to black. It applies to every exit `sessionExit` plays: log out, restart and power off, from the
user session and from the login screen. Lock and suspend are untouched. Rev 6/7's order, the window close and the
hand-off wait stay as they are.

### Cause on the login screen
`WallpaperCover.show()` puts its cover just above `Main.layoutManager._backgroundGroup`. On the login screen the
wallpaper and the sign-in parts are all children of the login dialog (`Main.screenShield._dialog`, which
`features/loginScreen.js` fills with its backdrop layers), above that group, so the cover fades out of sight and the
screen cuts to black when the Shell quits.

### Step 1 (at the confirm, 150 ms, together with the window close)
- **User session:** the desktop layer (the `andromeda-desktop` child of `Main.layoutManager._backgroundGroup`: desktop
  icons and widgets) eases to opacity 0 and scale 0.96 about its center, 150 ms `EASE_OUT_QUAD`, with the windows. The
  windows keep their Rev 6 close motion (opacity 0, scale 0.8). Today the layer fades with the wallpaper instead.
  Notes pinned on top (`andromeda-pinned-notes` in `uiGroup`, above the windows where the wallpaper cover can't
  reach) leave with the desktop layer.
- **Login screen** (`Main.sessionMode.isGreeter`): every visible child of `Main.screenShield._dialog` except the backdrop
  layers eases the same way (opacity 0, scale 0.96 about its own center, 150 ms `EASE_OUT_QUAD`). That is the curtain
  clock, the user grid, the password step, the bouncer card and whatever else the page shows.
  `features/loginScreen.js` names its backdrop layers (`_blackBackdrop`, `_background`, `_incomingBackground`,
  `_scrim`, `_veil`, `_incomingVeil`, the two `_panelContrast` layers) `andromeda-login-backdrop` so `sessionExit`
  can skip them without importing the feature. With the feature off the dialog has no such layers and every child fades.
- Reduced motion (`St.ReducedMotion.REDUCE`): the scale stays 1, the fade stays.
- Use `_remember`/`_ease` as the window motion does, so `restore()` (cancel, blocked dialog, refused restart) puts
  opacity, scale and pivot back on each actor.
- Step 2 waits for this motion as it waits for the window motion: it starts when the 150 ms are over and every tracked
  window is gone. Only when there is nothing at all to move (no window, no preview or thumbnail, no desktop layer,
  no sign-in part) does step 2 still run at the confirm.

### Step 2 (as Rev 6, with a longer wallpaper fade)
- The top bar slides up (300 ms) and `session-exit-motion` slides the taskbar, as today.
- The wallpaper cover starts 100 ms after step 2 starts, as today, and now fades over **250 ms** with
  `EASE_OUT_QUAD` (was 120 ms). It is black 350 ms into step 2, inside the 500 ms hand-off wait, so no exit gets longer.
- **Login screen:** `WallpaperCover.show()` also adds one cover above `Main.screenShield._dialog` in the dialog's
  parent, stage-sized (`BindConstraint` on `global.stage`, as the desktop cover), with the same accessible state, and
  fades it with the others. It is destroyed and preserved like the other covers (`destroy()`, `preserve()`).
  The `restacked` watcher stays for the desktop cover only.

### Animations off
Unchanged: end states at once (the layer and the sign-in parts go to opacity 0 with the windows), step 2
synchronously, the cover at 255 at once.

### Checks
- `tools/session-exit-test.js`: the desktop layer eases to opacity 0 and scale 0.96 with the windows and is restored by
  `restore()`; with only a desktop layer (no windows) step 2 starts at 150 ms, not at the confirm; with nothing to move
  it still starts at the confirm; on the greeter the dialog's non-backdrop children ease, the `andromeda-login-backdrop`
  children don't, and a cover is added above the dialog; the cover fade lasts 250 ms; reduced motion keeps scale 1;
  animations off applies the end states at once.
- Probe `sessionExit` step (user mode): at confirm + 60 ms the desktop layer is fading (0 < opacity < 255, scale < 1)
  and no cover exists yet; when the signal comes the layer is at 0 and the cover at 255; after `restore()` the layer is
  back at 255 and scale 1. In the `SESSION_MODE=gdm` run (if the step runs there; add it if not): at confirm + 60 ms
  the sign-in parts are fading and the backdrop layers are not; by the hand-off the cover above the dialog is at 255.
  One run at 1.667 is enough: no geometry changes.

### Live check
Restart from the login screen: the sign-in parts fade and shrink, the top bar slides up, the wallpaper fades to
black, then the restart screen. Sign out with a window and some desktop icons: the windows and icons leave together,
then the bars and the wallpaper.

## *Rev 16* Powering off from the lock screen fades like everywhere else (user report 2026-12-14)
User: "if the user locks their screen and then powers down/reboots their system, the wallpaper doesn't animate out
like in our newest specs."

### Cause
Rev 15 handles the page above the desktop wallpaper only when `Main.sessionMode.isGreeter`. The lock screen has the same
structure: `Main.screenShield._dialog` paints its own wallpaper above `Main.layoutManager._backgroundGroup`. So its cover
faded out of sight, its clock and sign-in parts stayed, and the screen cut to black when the Shell quit.

### Behavior
- **Step 1** while `Main.sessionMode.isLocked`: every visible child of the lock page's main box (the parent of
  `_dialog._stack`: clock, lock icon, charging text, notifications, the prompt, the bouncer card and the bottom buttons)
  leaves as Rev 15's sign-in parts do: opacity 0, scale 0.96 about its own center, 150 ms `EASE_OUT_QUAD`, scale 1 with
  reduced motion. The children ease one by one, not the box, because the bouncer card's background blur
  can't sample the wallpaper from inside a translucent parent. The wallpaper, scrim and veil are the dialog's other
  children and stay. The desktop layer and pinned notes are behind the lock screen and don't move.
- When that motion ends the box itself goes to opacity 0 in one step (`STEP_END`, 150 ms). Step 2 can wait up to 4 s for
  apps to close, and a notification or monitor change in that time must not bring a part back.
- **Step 2:** a stage-sized cover above the screen shield and window groups fades to black over 250 ms.
- `restore()` (blocked dialog, cancel, refused restart) puts the lock screen back.
- Lock, unlock and suspend are untouched.
- **Known limit (v74, older than it):** the first exit from the lock screen keeps the main loop busy for 60-200 ms around
  its first frame, longest in a long session. Step 1 then paints one or two frames, or none, so the clock can
  disappear at once instead of fading. Step 2 is unaffected. Not a garbage collection; the cause is not found yet.

### Checks
- `tools/session-exit-test.js`: animated, reduced motion and animations off on a lock page.
- Probe `sessionExitLocked`: a real lock, Power off confirmed with the signal stubbed, once from the clock and once
  from the prompt. The parts fade first, the cover passes through partial opacity, it is opaque at the hand-off and
  `restore()` resets everything.

### Live check
Lock, then Power off from Quick Settings on the lock screen: the clock fades and shrinks a little, the top bar slides
up, the wallpaper fades to black.

### Monitor changes and re-locking during shutdown

- A monitor or scale change resizes the lock screen's layers during the 150 ms fade. The password card hides if the
  primary monitor drops below 1600 × 900 logical pixels. The exit controls opacity and scale until it restores the
  current lock page.
- The lock-screen exit's cover is a child of `uiGroup`, inserted directly below `modalDialogGroup`. That is above
  both window groups, the screen shield and the top bar, so it stays mapped when logind unlocks and locks again
  during the hand-off, and below the dialog group, so a shutdown dialog that gnome-session opens again with
  inhibitors (Rev 11) keeps its buttons visible. A replacement lock page stays invisible until the exit is canceled.
- `tools/session-exit-test.js` exercises crossing the card-size threshold mid-fade, both halves of a re-lock
  during the hand-off and the cover's place below the dialog group.

### Exit lifecycle (2026-12-15)

`lib/sessionExit.js` keeps one state for the exit on its module object, which outlives every feature instance:

| State | Meaning |
|---|---|
| none | no exit |
| `closing` | windows close and the chime plays before stock takes the confirmation |
| first stock confirmation | `closing` while stock owns the first reply. It can wait for GNOME Software before sending |
| `handed-off` | stock `_confirm` has sent the signal; gnome-session is ending the session |
| confirming again | `handed-off`, and stock `_confirm` is sending a second confirmation from a dialog GNOME opened again (it can wait on gnome-software for an offline update) |
| hooks off | `handed-off`, after a rebase took Andromeda's hooks, cover and shield away |

GNOME turns Andromeda off and on again whenever an extension enabled before it is disabled, for example on lock (a
rebase: `disable()` without `disablingExtension`). Outcomes (`sessionExit.outcome`): `canceled`, `refused` and `ended`
(`restore(true)` at Shell shutdown, from any state). "Ends" below means: state none, the cover, the shield and the
hidden pointer go away, and `session-exit` (false) is emitted once. Shell shutdown keeps the final black frames.

**Transition table.** Rows are states, columns are events; every cell is one check in `tools/session-exit-test.js`
(named `<state> x <event>`). "confirm" is stock's button (it closes the dialog, then confirms when that 100 ms fade
has finished) or the countdown (it confirms the open dialog). "refuse" is apps keeping their windows.

| | confirm | `Close` (gnome-session) | Cancel | refuse | rebase-disable | enable / a feature acquires | real disable |
|---|---|---|---|---|---|---|---|
| **none** | to `closing`: `session-exit` (true), the dialog is held, the input shielded | stock only, with the button fade case below | stock only, with the button fade case below | - | hooks off (see button fade) | hooks on | hooks off (see button fade) |
| **closing** | ignored | stock only; the exit goes on and the hand-off holds the dialog again | ends `canceled` with the one `Canceled` stock sent; nothing reaches gnome-session | ends `refused`; the dialog stays for the list of blocking apps, or is canceled once when there is none | ends `canceled`; `Canceled` is sent once | nothing | as rebase-disable |
| **handed-off** | stays `handed-off`. The shield and the hidden pointer return when the dialog lets go of its grab, which happens at the start of a button fade. Stock sends the reply without a second chime or signal | ends `refused` without `Canceled` (see button fade below) | ends `canceled` with the one `Canceled` stock sent, including through a stale binding | - (arrives as `Close`) | to hooks off. Restore the screen, input and pointer, settle any fade and keep the dialog held without a signal | nothing is added twice | settle any fade and forget the exit locally without an outcome or signal. A held hidden dialog is `CLOSED` again |
| **confirming again** | ignored | ends `refused` once, without `Canceled`; stock finishing later hands nothing off | ends `canceled` once | - | to hooks off; the pending confirmation is forgotten, not canceled, and stock still sends it | nothing is added twice | forgotten; stock still sends it |
| **hooks off** | stock only. The countdown leaves the dialog faded, so the exit is `handed-off` at enable. A button pressed with the hooks already off closes it, which reads as `canceled` at enable (note) | stock closes the held dialog. At enable the exit ends `canceled` | as `Close`, with one `Canceled` | - | nothing | A `CLOSED` or `CLOSING` dialog ends the exit `canceled` in `enable()` (or the first `acquire()`), before a feature reads `ending`. Otherwise the exit stays `handed-off`. The shield and pointer return with the hooks and the cover with the first feature. An open modal dialog keeps the input | forgotten, as above |

The following cells cover events during a stock fade, a stock confirmation, or a hook change.

| State | Event | Transition |
|---|---|---|
| **button fade** | last release with sound off, rebase-disable or real disable | Remove all hooks first and finish the fade synchronously. The button's `closed` callback confirms once through stock. A first confirmation stays on the stock path, with no Andromeda cover or clean snapshot mark. After hand-off the dialog stays held through the rebase. |
| **button fade** | Close or Cancel with hooks on | Invalidate the pending confirmation before finishing the fade. The button callback disconnects without confirming or setting Boot Options. A handed-off exit ends `refused` on `Close` and `canceled` on Cancel. |
| **button fade** | fade ends with hooks on | The button callback confirms through the current exit hook. Boot Options registers its callback before closing, so it runs once even when the fade takes zero time. The choice stays with the confirmation through the app list and Continue. When the restart is ready, the hook waits for logind before giving stock the confirmation. A failed setting call is logged and the ordinary restart goes ahead. Without a proxy the hook uses stock's setter. |
| **waiting for Boot Options** | Cancel or teardown cancels the confirmation | Stock receives no confirmation. If logind's setter succeeds after cancellation, Andromeda takes the request back. A successful request still tracked by the exit is also taken back on refusal or cancellation after stock confirms. |
| **Boot Options with hooks off** | stock confirms or handles the reboot outcome | Stock owns the boot-menu request while the hooks are off. |
| **OpenAsync waiting for GNOME Software** | Cancel, D-Bus Close or a newer OpenAsync | Invalidate the older open and give its D-Bus invocation the empty reply. The older call leaves the dialog and timer alone when it resumes, and D-Bus Close stops the existing timer. A newer OpenAsync builds and opens the dialog through stock. |
| **dialog hooks on** | dialog destroyed | Detach the method and button hooks during destroy and drop the stored dialog. Later release and disable skip that instance. |
| **handed-off** | Cancel through a stale binding | Both the button and Escape look up the current `dialog.cancel`. Stock sends `Canceled` and the exit ends `canceled`. Unhook restores both original bindings. |
| **first stock confirmation** | teardown | Restore the screen, input, pointer and stock methods. A rebase preserves the pending exit and the next enable resumes the cover and shield. While the hooks are off, stock handles `Close` and Cancel and completes the reply it already owns. Its reply takes the pending exit to `handed-off`. Real disable forgets the exit locally. |
| **countdown fade** | disable, `Close`, Cancel or a new opening | Finish a running nonmodal fade and clear saved focus wherever it was, including on Install pending updates. On a new opening, clear the saved reference before stock rebuilds the buttons, even if the fade already ended. The next stock `open()` takes a modal grab and focuses the new default button. |
| **hooks off after Close** | enable with sound off | Reconciliation ends the exit `canceled` and emits `session-exit(false)` once. Subsequent idle teardown emits nothing. |

Rules the code follows so that the table holds:

- **The dialog of a confirmed exit is held, never closed** (`_holdDialog()`, called in `play()` and `_handOff()`).
  Stock's buttons close the dialog before they call `_confirm`, so it is already `CLOSED` there; it is marked
  `FADED_OUT`, the state stock's own countdown leaves, from which `open()` and `close()` work as from `CLOSED`.
  A closing fade still running is ended first (`_closeComplete()`, so a listener for `closed` is not left waiting).
  `_reconcile()` reads a `CLOSED` or `CLOSING` dialog as a dismissal in `enable()` and when the hooks are installed.
- **`restore()` records whether it ended an exit and changes the state first**, then touches the dialog and stage.
  It cancels the dialog itself only while Andromeda still owns a `closing` exit. The `cancel` and `Close` hooks
  pass `keepDialog` when stock has already closed the dialog.
- The pending button fade is tracked while the hooks are installed. A first stock confirmation already in flight
  keeps its exit state through a rebase. During this interval `Close` follows the `closing` row and a Cancel
  action leaves the reply to stock.
- **`_handOff()` is the one place the state becomes `handed-off`.** It holds the dialog and calls `_resume()`.
- The dialog instance patches `_confirm`, `cancel`, `_updateButtons`, `OpenAsync`, `open`, `_startTimer`, `Close` and `close`.
  The `close(true)` path records the button fade and restores the shield after the hand-off. `_updateButtons`
  reapplies the Cancel and Boot Options actions whenever stock builds a new row of buttons. Teardown restores
  a descriptor only while Andromeda's wrapper still owns it.
  [GNOME Shell 51.1's exit dialog](https://github.com/GNOME/gnome-shell/blob/51.1/js/ui/endSessionDialog.js#L368-L465),
  [button dispatch](https://github.com/GNOME/gnome-shell/blob/51.1/js/ui/dialog.js#L102-L140) and
  [modal transitions](https://github.com/GNOME/gnome-shell/blob/51.1/js/ui/modalDialog.js#L147-L245).
- **Teardown suspends an exit once stock owns the confirmation.** `release()` and `disable()` put the screen,
  input, pointer and dialog methods back.
  The exit continues without another `session-exit` signal.
  After the next `enable()` `sessionExit.ending` is still true. The taskbar stays hidden (it reads
  `ending` after its `acquire()`), the recorder keeps its clean mark (spec 64) and the shutdown cover is still added.
- A real disable of Andromeda (`disable(true)`) forgets a pending or completed stock confirmation locally.
- Note, hooks off x confirm (button pressed after unhook): stock's button leaves the dialog `CLOSED` exactly as
  Cancel does, and nothing in the Shell tells them apart. It is read as `canceled`, the side that cannot leave a
  black screen: the last frames are not covered and the snapshot is not marked clean, the shutdown itself goes on.
  It needs main-loop turns with Andromeda disabled, which a rebase has only when an extension enabled before
  Andromeda has an asynchronous `enable()`, and a dialog GNOME opened again in that time.
- **The screen is covered again after a rebase** (`_resume()`). As soon as the hooks are back the input shield and
  the hidden pointer return, and the first feature that acquires the exit adds one opaque black cover, with no fade,
  in `uiGroup` directly below `modalDialogGroup` (above the windows, the panel, the taskbar and the lock screen, below
  a dialog GNOME opens again). Stock disables synchronously and then awaits each `enable()` in order
  (`_callExtensionDisableWithRebase`), and Andromeda's own `enable()` is synchronous once its runtime is loaded, so
  no frame is painted in between unless another extension that is enabled before Andromeda has an asynchronous
  `enable()`; nothing of Andromeda's may stay on the stage while it is disabled, so those frames show what stock
  shows. A sound-only exit (no feature holds it) had no cover and gets none. A dialog that is open and
  modal at that moment keeps its input and the pointer; the shield returns when it is confirmed. The cover and the
  shield go away like the first ones: on Cancel or `Close`, on the next teardown, and kept for the final frames at
  Shell shutdown.
- `lib/sessionCleanup.js` reads only `sessionExit.ending` for its shutdown cover; it keeps no hand-off flag of its own.
- `tools/session-exit-test.js`: the transition table, one check per cell, with stock's button and countdown where they
  differ (a refused shutdown whose `Close` arrives during a rebase; `Close` and Cancel while stock awaits the second
  confirmation; finishing the button fade on teardown, including after the hand-off; Close and Cancel during the
  fade with hooks on; Boot Options with zero fade time, delayed logind replies, setter failure and cancellation;
  stale opens after Cancel, Close or a newer open; dialog destruction and descriptor ownership; reopening
  with fresh focus after a countdown fade). Also the
  cover, shield and pointer after each rebase, after a second rebase, with a dialog open at the rebase, for a
  sound-only exit and at shutdown. `tools/taskbar-overflow-test.js`: the taskbar reads `ending` after `acquire()`.

## *Rev 17* Other people who are signed in (user request 2026-12-14)
User: "check how we're handling powering down a setup with multiple users still logged in", then yes to the four
follow-ups found there. The other two parts are in spec 28 Rev 11 (restart buttons) and spec 64 (power off while locked).

### Behavior
- **Who counts:** `lib/otherSessions.js` `otherSessions()`: logind sessions of another uid with `Class` `user` and a
  `State` other than `closing`. The user's own SSH and console sessions don't count. On the login screen everyone does.
- **The list is ours:** `_loadSessions` is replaced while the feature is on. Stock caps the list at five including the
  user's own sessions, which could hide another person, and a slow reply could land in the next dialog. Ours filters
  first, then shows up to five rows. The `_sessions` array that `OpenAsync` creates per request identifies it; an
  answer for an older array is dropped, so Sign out never gets a list.
- **Names:** the account's full name, or the login name if there is none, with stock's `(remote)` or `(console)` suffix.
  Account details can load after the row appears, so the title follows the user's `notify::is-loaded` and `changed`.
- **While logind answers** no countdown runs and the text shows the full time. Nobody else: the full countdown starts.
  If logind fails, the countdown runs as in stock (logind is also what powers off).
- **No countdown** for Power off, Restart and Restart and install updates while someone else is signed in. The dialog
  waits for an answer. Description: `Powering off signs everyone out. Unsaved work may be lost.`, `Restarting signs
  everyone out. Unsaved work may be lost.` or `Restarting to install updates signs everyone out. Unsaved work may be
  lost.` Title and buttons are unchanged. Sign out never lists other people and keeps its countdown.
- **With blocking apps too:** the blocked title, text and "anyway" button win. When the apps are gone, the text above
  comes back and the countdown stays off. Rev 14's one replay of a click the user already made still applies.
- A session that ends while the list loads is skipped; the others still count.
- Turned off with the dialog open: stock's countdown runs again. A list that was still loading stays empty.
  Turned on again with the dialog still open (GNOME does this when another extension is disabled): the list is
  built again, with no countdown meanwhile. Once Andromeda owns the list, it discards rows and session entries
  from a stock lookup already in flight. The current Power off list stays accurate and any subsequent Sign out
  keeps its own countdown and empty list.
- Turning the feature off restores the list's original `add_child` property. If the method was inherited, the
  list resumes looking it up on the prototype, including after a rebase.
- **Canceled exit on the lock screen:** after Rev 16's `restore()` puts the saved values back, it runs the lock page's
  own `_setTransitionProgress()` with its current adjustment. The page can have changed from the prompt to the clock
  while the exit ran, which left the clock invisible until the next page change.

### Checks
`tools/end-session-dialog-test.js` (names, late names and answers from either lookup, countdown off and back, blocked apps, inherited method restoration),
`tools/other-sessions-test.js` (who counts),
`tools/session-exit-test.js` (page sync after the saved values, and none without an exit) and probe `endSession`.

### Live check
With a second person signed in: Power off shows their full name, has no countdown and waits.

## *Rev 18* Update choices from the power menu (user, 2026-12-24)
"it shows a checkbox asking to apply pending updates. How do we differentiate a power menu when someone clicks restart vs update to restart". Dialogs opened from the power
menu while an update is ready hide the check box when the row's choice matches. `OpenAsync` claims `reboot`, `poweroff`, `skip-reboot` and firmware
for restart types 2 and 3. Only `skip-poweroff` matches Power off (1). A mismatch clears the choice and leaves the stock dialog. See spec 146 Rev 3
for the texts, choice lifetime and daemon calls.
