# 57 Lock and unlock sounds, and a switch for each sound

> **2026-11-14, 58 Rev 2:** the lock and unlock sounds (part 1) are removed, and of part 2 only
> `notification-sounds-enabled` and `dialog-sounds-enabled` remain. See spec 58 Rev 2.

User, 2026-11-13: "Use lock and unlock sounds from Googlebook/Android and apply them to andromeda. Add toggles
for lock screen sound, along with notification/alarm/etc."

This supersedes spec 56's "no new settings key or prefs row": each Andromeda sound gets its own switch. The
GNOME-wide switches still apply on top (`org.gnome.desktop.sound event-sounds` off = silent; the per-app
"Sound alerts" policy for notifications).

## 1. Lock and unlock sounds

**Status:** Spec 58 Rev 2 removed the standalone lock and unlock sounds and their switch.
Locking and unlocking now follow stock GNOME behavior. Andromeda's bundled sound theme lives
in `sounds/andromeda-os/` (spec 29 Rev 5). The original design follows.

**Files (user decision 2026-11-13: AOSP only).** The original design used `sounds/lock.ogg`
and `sounds/unlock.ogg` from AOSP `platform/frameworks/base` at `android-17.0.0_r1`,
`data/sounds/effects/ogg/Lock_48k.ogg` and `Unlock_48k.ogg` (Apache-2.0). The files were
encoded at −6 dB because `MetaSoundPlayer` has no volume argument.

Android plays the lock sound when the lock screen appears and the unlock sound when it finishes
dismissing. It uses one system-sound stream at −6 dB, so a new sound stops the previous one.
The "Screen locking sound" setting controls playback.

**Andromeda:** new feature `lock-sound` (`features/lockSound.js`, class `LockSoundFeature`), modes
`['user', 'unlock-dialog']`, key `lock-sound-enabled` (default `true`; `_featureKey` gives it by the default
rule).
- **Lock:** play `sounds/lock.ogg` once per lock, at the moment the Shell commits to locking from an unlocked
  session (Super+L, the lock button, `loginctl lock-session`, the idle lock after the fade to black), not when
  the curtain finishes. Find that moment in GNOME 51's `ScreenShield` (stock `lock()` /
  `locked-changed` / `active-changed`; read the stock source as in the "Stock shell source" recipe). A fade to
  black that is not followed by a lock plays nothing.
- **No lock sound when the lock comes from suspend** (lid close, suspend from the power menu, `systemctl
  suspend`): the Shell locks in logind's `PrepareForSleep(true)`, and a sound queued then is cut or plays late
  at resume. Use `LoginManager` `prepare-for-sleep`; the signal handlers' order relative to the stock
  ScreenShield's isn't guaranteed, so make the decision robust to both orders (e.g. decide in a Meta later
  or idle after the lock commit, and skip if `prepare-for-sleep(true)` arrived since).
- **Unlock:** play `sounds/unlock.ogg` once when an unlock of a *locked* session is accepted (password,
  fingerprint, smartcard), at the start of the curtain lift, not after it. Waking from a fade to black that
  never locked plays nothing.
- One stream: a new lock or unlock sound cancels the previous one's cancellable first.
- **Silent when:** `lock-sound-enabled` false; `event-sounds` false; Do Not Disturb (`show-banners` false,
  including Focus-held DND, the same rule as the charging sound); the extension is enabled while the session
  is already locked (only transitions sound); GDM.
- `play_from_file` with `Gio.File`s created in `enable()`; nothing synchronous on the lock/unlock path. Keep
  the lock path cheap: the lock and unlock curtain slides are 250 ms and get skipped when the main thread stalls
  (see the "Lock transition jank" note in spec 07).
- Toggling the key off mid-sound cancels it. `disable()` removes every connection, later and patch.

## 2. A switch for each sound

New keys, all `b`, default `true`. Each is read when the sound would play, so a switch takes effect at once
with no feature re-enable. Turning one off cancels that kind's sound in progress.

| Key | Silences when false |
|---|---|
| `lock-sound-enabled` | Part 1 |
| `notification-sounds-enabled` | Every notification sound: spec 56's added sounds **and** sounds the app attached itself (`sound-file`/`sound-name` hints → the stock tray's `notification.sound` play), Phone Link notifications included, on the desktop and on the lock screen |
| `dialog-sounds-enabled` | Spec 56 part 2: the Shell's authentication, question, error and not-responding dialogs |
| `alarm-sounds-enabled` | Clock widget alarms and timers (`lib/widgets/ringing.js`): they still ring visually (banner, Stop/Snooze, the 60 s auto-stop), with no sound |
| `focus-sound-enabled` | Focus's end-of-session and end-of-break chime (`features/focus.js` `_chime`) |

`alert-sounds` stays keyless (`_featureKey` null) and always on; it reads the two notification/dialog keys. To
silence app-attached sounds on the lock screen as well, its modes become `['user', 'unlock-dialog']`; spec 56's
own added sounds stay user-mode only, as they are now. The app-sound silencing wraps the stock call that plays a
notification's own sound (find it in GNOME 51's `messageTray.js`), and falls back to the original once the
feature is disabled (stock binds methods at construction).

The existing `session-exit-sound` and `charging-sound-enabled` keys and rows are unchanged.

## 3. Preferences

The **Sounds** group on the Top Bar page (`prefsPages.js`), rows in this order, all plain switches:
1. "Screen locking sound": `lock-sound-enabled`. Subtitle: "A click when the screen locks and unlocks".
2. "Notification sounds": `notification-sounds-enabled`. Subtitle: "Including sounds apps choose".
3. "Alert sounds": `dialog-sounds-enabled`. Subtitle: "Password prompts, questions and warnings".
4. "Alarm and timer sounds": `alarm-sounds-enabled`. Subtitle: "Off, clock widgets ring silently".
5. "Focus sound": `focus-sound-enabled`. Subtitle: "A chime when a Focus session or break ends".
6. "Sound when signing in and out": unchanged.
7. "ChromeOS charging sound": unchanged.

Schema summaries match the subtitles. American spelling throughout.

## 4. Attribution

- `NOTICE.md` third-party table: a row "Android Open Source Project — lock sounds", files `sounds/lock.ogg`,
  `sounds/unlock.ogg`, from `platform/frameworks/base` `android-17.0.0_r1` `data/sounds/effects/ogg/Lock_48k.ogg`
  and `Unlock_48k.ogg`, modified (attenuated 6 dB, re-encoded), Apache-2.0, Copyright The Android Open Source
  Project, license text link as in the other AOSP rows.
- `sounds/README`: the same provenance line.

## Tests

- `tools/lock-sound-test.js` (new, pure, `gjs -m`): the decision logic, kept in a small pure module
  (e.g. `lib/lockSound.js`): lock from unlocked plays; lock while already locked doesn't; suspend-caused lock
  doesn't, in both signal orders; unlock of a locked session plays; wake from an unlocked fade doesn't; each
  silence rule (key off, `event-sounds` off, DND, enabled-while-locked, GDM); a new sound cancels the previous.
- `tools/alert-sounds-test.js`: `notification-sounds-enabled` false silences spec 56's sound and the
  app-attached sound; `dialog-sounds-enabled` false silences dialogs; keys read live.
- Alarm and Focus: extend their existing tests (`tools/focus-test.js` and the widget ringing test, if one
  exists) for the key-off path.
- `glib-compile-schemas --strict --dry-run schemas/`.
- Headless prefs check: the Sounds group shows the seven rows in order (memory settings backend).
- Manual (manager, nested shell): Super+L plays lock; password unlock plays unlock; each switch silences its
  sound.

## Rev 2: review and nested-check fixes (2026-11-13)

- **Don't patch `ScreenShield._continueDeactivate`.** `lock-screen` (loaded after `lock-sound`) wraps the same
  instance method for its reveal; turning "Screen locking sound" off ran `InjectionManager.clear()` and restored
  the stock method over that wrapper, so later unlocks lost the reveal. Keep only the `UnlockDialog.prototype.finish`
  wrapper. For the rare locked shield that deactivates without a dialog, play the unlock sound on
  `locked-changed` → unlocked if no unlock sound played since that lock.
- **No sticky latch.** An accepted authentication whose reveal is interrupted (suspend, `loginctl lock-session`)
  leaves the shield locked with no `locked-changed`; the next accepted authentication must still sound. Each
  `finish()` of a locked session plays, with a 1 s debounce against a double call for the same authentication.
- **Spec 56 bug (on master and stable):** the stock fdo daemon sets `sound: new MessageTray.Sound(soundFile,
  hints['sound-name'])` on *every* notification, with both fields null when the app sent no hint, so spec 56's
  "app brought its own sound" check (`notification.sound`) was always true and libnotify notifications never got
  the added sound. "Own sound" means `sound?._soundFile || sound?._soundName`.
