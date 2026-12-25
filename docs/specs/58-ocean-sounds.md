# 58 Ocean sounds across GNOME

User, 2026-11-14: "Look at the Ocean sound theme and draft how we can apply more of its sound theme across
GNOME with andromeda."

Status: approved 2026-11-14 (decisions at the end). Build in the order under "Order".

## What Ocean has

`/usr/share/sounds/ocean/stereo` (KDE `ocean-sound-theme`): 31 recorded sounds plus 14 symlink aliases.

| Group | Recorded | Aliases (→ target) |
|---|---|---|
| Session | desktop-login, desktop-logout, service-login, service-logout | theme-demo → desktop-login |
| Dialogs | dialog-information, dialog-question, dialog-warning, dialog-warning-auth, dialog-error, dialog-error-serious | dialog-error-critical → dialog-error-serious |
| Messages | message-new-instant, message-new-email, phone-incoming-call (4.0 s) | message-attention → outcome-success, message-contact-in → completion-success, message-contact-out → completion-fail, message-highlight → completion-partial, message-sent-instant → service-login |
| Outcomes | outcome-success, outcome-failure, completion-success, completion-fail, completion-partial, completion-rotation | complete-media-burn → outcome-success, complete-media-error → completion-partial, media-insert-request → completion-rotation, game-over-winner → service-login, game-over-loser → outcome-failure |
| Power | power-plug, power-unplug, battery-low, battery-caution | battery-full → outcome-success |
| Hardware | device-added, device-removed, audio-volume-change | |
| Input | button-pressed, button-pressed-modifier, bell-window-system | bell → bell-window-system |
| Other | alarm-clock-elapsed (6.1 s), trash-empty | |

Missing names that GNOME or apps ask for: `complete`, `message`, `camera-shutter`, `screen-capture`,
`window-attention`, `suspend-error`, `phone-outgoing-calling`, `phone-outgoing-busy`, `audio-test-signal`
and the `audio-channel-*` speaker test. Today these fall through to freedesktop, so a few sounds come from a
different theme.

(Plasma's own event→sound table, in `plasma_workspace.notifyrc` and `powerdevil.notifyrc`, isn't installed
here. The KDE GitLab raw URLs returned 404, so the event mapping below comes from the freedesktop naming spec
and Ocean's file names, not from Plasma. KDE Connect's installed notifyrc sets no sounds.)

## What already plays Ocean today

Anything that asks for a sound **by name** follows `org.gnome.desktop.sound theme-name`, which is `ocean`
now (or Andromeda's `andromeda` wrapper, `Inherits=ocean`, while the charging sound is on):

- gnome-session: `libcanberra-login-sound.desktop` plays `desktop-login` at sign-in (journal shows it running).
- gsd-power: `power-plug` (Andromeda swaps in the ChromeOS charging sound), `power-unplug` (Andromeda silences
  it), `battery-low`, `battery-caution`.
- gsd-media-keys and Andromeda's Quick Settings slider: `audio-volume-change`.
- Mutter: `bell-window-system` (GTK4 bells go through it).
- Andromeda: notification and Shell dialog sounds (56), the clock ring `alarm-clock-elapsed` (32), the Focus
  `outcome-success` (54).
- Apps that attach a `sound-name` to a notification, for example Clocks.

## Gaps, and what Andromeda can do about each

### A. Stock Shell sounds that skip the theme (high value, small)

GNOME Shell 51 plays four sounds from fixed files in `/usr/share/gnome-shell/sounds/`, so they never follow
Ocean:
- `device-added.oga` / `device-removed.oga`: USB drive connected / removed (`autorunManager._onDriveConnected`).
- `complete.oga`: screen-time break finished.
- `screen-capture.oga`: screenshot taken (both the Screenshot UI and the D-Bus path).

Plan: one override of `Meta.SoundPlayer.prototype.play_from_file` (JS callers only; Mutter's C calls stay as
they are). When the file is `${global.datadir}/sounds/<name>.oga`, play by theme name instead:
`device-added` → `device-added`, `device-removed` → `device-removed`, `complete` → `completion-success`.
Any other file passes through untouched. `screen-capture` is already done by 36 Rev 16 (152503c1, Ocean
`completion-rotation`), so extend that override rather than adding a second one. The override falls back to the original after disable().

Andromeda's own logout sound has the same problem: `lib/sessionExit.js` hard-codes
`/usr/share/sounds/ocean/stereo/desktop-logout.oga`. Resolve `desktop-logout` through the current theme
instead, so it is still Ocean by default, follows another theme, and still knows its duration.

### B. Aliases for names Ocean lacks (high value, small)

Grow the `andromeda` wrapper theme (`~/.local/share/sounds/andromeda`) with symlinks so the few
freedesktop-only names resolve to Ocean sounds:

User's picks, 2026-11-14:

| Name asked for | Ocean sound |
|---|---|
| `complete` | `completion-success` |
| `message` | `message-new-instant` |
| `window-attention` | `dialog-warning` |
| `window-question` | `dialog-question` |
| `suspend-error` | `dialog-error-serious` |
| `camera-shutter` | `completion-rotation` (same as the screenshot sound) |

Left alone on purpose (they keep falling through to freedesktop): `network-connectivity-established`,
`network-connectivity-lost`, `phone-outgoing-calling`, `phone-outgoing-busy`, and the speaker test
(`audio-channel-*`, `audio-test-signal`).

Write an alias only when the base theme lacks the name and has the target, so another chosen theme stays
untouched.

### B2. Alarms and timers are `alarm-clock-elapsed` (user, 2026-11-14)

Every alarm and every timer rings with Ocean `alarm-clock-elapsed`. Andromeda's clock widget ring already
does (`lib/widgets/ringing.js`, fallback `complete`).

**GNOME Clocks 51 (Flatpak `org.gnome.clocks`) never uses the sound theme** (read from the 51.0 source):
alarms loop a file through `Gtk.MediaFile` (`Utils.Bell.ring()`), chosen per alarm from Clocks' own list
(default `toys.oga` in `/app/share/sounds/gnome/default/alarms`, legacy `resource:///…/beep-beep.oga`);
timers play the compiled-in `resource:///org/gnome/clocks/sounds/complete.oga` once (`ring_once()`), not
configurable. `alarm-clock-elapsed` is only the alarm notification id (timers: `timer-is-up`, sent only
when the window isn't focused). So a Flatpak override that exposes Ocean changes nothing. The sandbox has no
sound themes at all.

**Dropped (user, 2026-11-14): Clocks keeps its own sounds.** A stream swap (mute Clocks' sink input, play
Ocean) was built (125fd2ec) and reverted (0e161705) after a real test: the user called it a hack. Lessons:
Clocks keeps its alarm stream alive and corked after Stop (not removed), WirePlumber persists per-app mute and
volume by `application.name`, and `Meta.SoundPlayer` hides playback failures. Don't revisit without an
upstream Clocks option for theme sounds. Andromeda's own clock widget alarms and timers already ring Ocean
`alarm-clock-elapsed`.

### C. The wrapper must not depend on the charging sound (prerequisite for B)

Today the `andromeda` theme exists only while the ChromeOS charging sound is on. Right now `theme-name` is
`ocean` and the wrapper holds no `power-plug.ogg`, so no override is active. Move the wrapper out of
`features/chargingSound.js` into a small owner, `lib/soundThemeWrapper.js`: it keeps the wrapper selected
whenever any Andromeda sound override is wanted (aliases, the charging sound, the silenced unplug) and
restores the saved theme when none is. The charging sound becomes one override inside it. Keep the existing
crash-safe saved original key, gdm handling and legacy cleanup.

### D. GNOME Settings' alert-sound picker drops Ocean (bug to check)

When the user picks an alert sound in Settings → Sound, GNOME Settings writes `~/.local/share/sounds/__custom`
with `Inherits=freedesktop` and selects `__custom`. One already exists here from 2026-10-25, linking the
bells to GNOME's `click.ogg`. If it is selected again, the wrapper wraps `__custom` and every other sound
becomes freedesktop. Fix: when the base is `__custom`, link its few files into the wrapper and inherit
the theme `__custom` inherits from, or Ocean when that is freedesktop. First check in a nested shell how
libcanberra orders a comma `Inherits=` list, because that decides whether a two-parent chain is enough.

### E. Events GNOME doesn't sound today (new hooks, event-driven only)

Each hook plays once per event, obeys `event-sounds`, uses `themeSound()` with a fallback, runs in the
`user` mode only, and gets a switch in the Sounds group (spec 57 rule).

1. **Email notifications** → `message-new-email` instead of `message-new-instant` when the sending app's
   `.desktop` `Categories` contains `Email` (Geary, Evolution, Thunderbird). It's a mapping change in
   `lib/alertSounds.js`. The fdo daemon keeps no `category` hint, so the app category is the signal.
2. **Phone Link incoming call** → `phone-incoming-call`, repeated like the clock ring until it's answered,
   rejected or missed. Only once Phone Link (39) exposes telephony events; missed call → `message-new-instant`.
3. **Devices beyond USB drives** → `device-added` / `device-removed` for keyboards, mice and tablets
   (Clutter seat `device-added`/`device-removed`) and other USB devices through GUdev `uevent`, if its typelib
   is installed. Silent for 5 s after enable, resume and unlock (devices come back in a burst), at most one
   sound per 1 s, and nothing for virtual devices (probe pointer, OSK, remote desktop).
4. **Empty Trash** from Andromeda's desktop menu (`lib/desktopActions.js`) → `trash-empty`. Not on every
   trash count reaching 0: that also happens when the last item is restored.
5. **Long tasks Andromeda owns** → `completion-success` / `completion-fail`: first-run setup (29) installs
   finished or failed, and Phone Link file received / failed.
6. **Serious system alerts** → `dialog-error-serious` instead of 56's `dialog-warning` for CRITICAL
   notifications from system sources (disk almost full). **Check first:** gsd-power plays `battery-caution`
   itself *and* sends a CRITICAL notification, so 56 may already sound twice for a critical battery. If so,
   skip gsd-power's battery notifications.

   **Checked for E6, 2026-11-14:** spec 56 adds `message-new-instant` to NORMAL and `dialog-warning`
   to CRITICAL notifications without their own sound, including Power. Installed
   `gnome-settings-daemon-51.1-1.fc45` (`strings /usr/libexec/gsd-power`) contains both battery event
   names and the critical sound-loop diagnostic. The [51.1 power source](https://raw.githubusercontent.com/GNOME/gnome-settings-daemon/51.1/plugins/power/gsd-power-manager.c)
   confirms `engine_charge_low()` plays `battery-low`; `engine_charge_critical()` starts the
   `battery-caution` loop for batteries/UPS, playing it once for peripherals; `engine_charge_action()`
   also plays `battery-caution`. They send notifications with desktop entry `gnome-power-panel` and
   battery-low/caution/action icons. Andromeda now skips those battery notifications at both urgencies,
   even with Serious alerts off, leaving gsd-power as the sole sound owner. Other Power warnings
   (such as inactivity suspend) retain alert mapping. No battery event or audio was triggered to check this.
7. **Input feedback** (optional, low priority) → `button-pressed` for on-screen keyboard keys and
   `button-pressed-modifier` for sticky-key latches, only when GNOME's own `input-feedback-sounds` is on
   (off by default).

**E1/E4/E5/E6 implementation:** Email and Serious alerts retain spec 56's original mapping when their
switch is off. Desktop categories are cached per app ID. Each new sound has its own default-on Sounds
switch; playback is limited to user mode, follows `event-sounds` and the selected theme, and stops at
an explicit `.disabled` sound. Fallbacks are `message-new-instant` (email), `dialog-warning` (serious
alerts and task failure), and `complete` (Trash and task success).

Empty Trash uses the existing confirmation for both desktop menus and the Trash icon. The
[Nautilus 51.1 D-Bus implementation](https://raw.githubusercontent.com/GNOME/nautilus/51.1/src/nautilus-dbus-manager.c)
acknowledges `EmptyTrash` before the job completes and exposes no outcome callback. Nautilus keeps its
job, progress UI, trash locations and error handling. After a confirmed nonempty request is accepted,
the existing `trash:///` directory monitor and `_refreshTrash()` item count sound once on the first
empty result within 60 seconds of confirmation. No polling is added. The pending request and its single
timeout clear on sound, timeout, failure, disable or a new confirmed request. Only a missing Nautilus
service/method uses the existing recursive Gio fallback; that path sounds after all deletions succeed.
Already empty, canceled, failed and concurrent duplicate requests stay silent, as do count changes
without a pending confirmed request (including restoring or manually deleting the last item).

Setup's runner and gate are already in Shell (`setup/setupGate.js`), with no separate setup app to
observe. Final settings applied → success; the failed card → failure. Password-prompt cancellation and
optional package warnings are silent; callbacks after cancellation cannot replay the outcome. Phone Link's
daemon marks its share progress and outcomes in GNotification categories; the Shell notification feature
plays for received files and failed transfers, deduplicates by device/transfer ID, and skips restored
notifications. Transfer notifications do not also get spec 56's generic sound. No daemon-side audio player
is added. E2 and E7 are unchanged.

**E3 implementation:** Devices has its own default-on Sounds switch. Clutter seat events cover physical
input devices; an optional, defensive GUdev import covers other USB devices. Input nodes are resolved
through sysfs to exclude virtual/uinput devices and identify their physical USB parent. USB hubs, root
hubs and devices with a mass-storage interface (class 08, including storage+HID composites) are skipped;
Shell's autorunManager remains the sound owner for drives. Descriptors are cached on enable/add so removal
still works after sysfs disappears. Both sources share a one-second rate limit and physical-device burst
deduplication. Shell's existing logind watcher and session-mode changes restart the five-second quiet
period after resume/unlock; playback is user-only. The watcher persists while locked to observe unlock.
Timing uses monotonic event timestamps, with no polling or timeout sources. `device-added`/`device-removed`
use the common event player and are already freedesktop fallback names; explicit `.disabled` stays silent.

Not proposed: `outcome-failure` on a wrong password (Android, ChromeOS and Plasma play nothing there), and
sounds on OSD popups or window open/close.

### F. Packaging

Covered by 29 Rev 3 (`setup-packages` branch, not merged): setup installs `ocean-sound-theme` and the RPM
depends on it. Every hook above falls back to freedesktop names when Ocean is absent (atomic systems).

## Order

1. C (wrapper owner), then A and B in one commit: no new UI, biggest audible change.
2. D, after the nested `Inherits` check.
3. E1 and E6 (mapping changes in 56's code), then E4 and E5, then E3. E2 waits for Phone Link telephony.

## Tests

- Unit: alias table (only missing names, only existing targets, other base themes untouched), `play_from_file`
  mapping and pass-through, wrapper ownership with and without the charging sound, `__custom` base,
  email-category mapping, device burst suppression.
- Nested headless (labeled wallpaper; poll `pactl -f json list sink-inputs` for Mutter streams): USB-drive
  sound path, a screenshot, `complete` alias resolution, logout sound duration, wrapper restore on disable.

## Questions for the user

## Decisions (user, 2026-11-14)

1. Screenshot sound: Ocean `completion-rotation` (done, 36 Rev 16, 152503c1).
2. A, B and C: yes, with the alias table in B.
3. B2: Andromeda's own alarms and timers ring `alarm-clock-elapsed`; GNOME Clocks keeps its own sounds (stream
   swap built, tested and dropped as a hack).
4. E: E1, E3, E4, E5, E6 now; E2 once Phone Link has telephony; E7 skipped.
5. One switch per new sound (spec 57 style) in the Sounds group, each default on.
6. D: yes, the small guard. When `theme-name` changes to `__custom`, point the wrapper's base at
   `__custom`'s files with Ocean as the fallback (`__custom` itself is GNOME Settings' file: leave it unchanged).
   Reacts to the `theme-name` change only, no polling.

## *Rev 2* Only a few sounds stay Andromeda's (user, 2026-11-14)

"Revert the sounds effort we did yesterday. Going forward, there should be only a few sounds we modify:
screen capture, login, log off, dialog warning, dialog notify, empty trashcan, charging/unplugging battery,
mounting drives, and volume change. Everything else can be GNOME default or inherited from Ocean sound
theme. The guard should still be in place."

Supersedes parts of specs 56, 57 and this spec (notes at the top of 56 and 57). Ocean stays the selected
theme (29 Rev 3 is unchanged), so every sound not listed here is whatever GNOME or the app asks for,
resolved through Ocean and then freedesktop.

### Kept (Andromeda still changes these)

| Sound | How | Switch (Sounds group) |
|---|---|---|
| Screen capture | `lib/shellSounds.js` maps Shell's `screen-capture.oga` → `completion-rotation` (36 Rev 16) | none (as today) |
| Sign in / sign out | gnome-session's `desktop-login`; Andromeda's logout sound (`lib/sessionExitSound.js`) | "Sound when signing in and out" (`session-exit-sound`) |
| Notifications ("dialog notify") | spec 56 part 1: a notification with no sound of its own plays `message-new-instant`; CRITICAL plays `dialog-warning`; DND, rate limit, own-sound, feedback and update-in-place rules unchanged; also silences app-attached sounds when off (57) | "Notification sounds" (`notification-sounds-enabled`) |
| Warning dialogs ("dialog warning") | spec 56 part 2, **only**: authentication prompts (polkit, keyring/password, mount password, network secrets) and "app not responding" play `dialog-warning` (fallback `bell`) | "Alert sounds" (`dialog-sounds-enabled`), subtitle "Password prompts and apps not responding" |
| Empty Trash | E4, unchanged | "Empty Trash" (`trash-sound-enabled`) |
| Charging / unplugging | ChromeOS charging sound for `power-plug`, `power-unplug` silenced, through the wrapper theme | "ChromeOS charging sound" (`charging-sound-enabled`) |
| Mounting drives | `lib/shellSounds.js` maps Shell's USB-drive `device-added.oga` / `device-removed.oga` → Ocean `device-added` / `device-removed` | none (as today) |
| Volume change | Quick Settings slider plays `audio-volume-change` (unchanged) | none |
| The `__custom` guard (D) | unchanged: a sound picked in GNOME Settings keeps Ocean behind it | none |

Also unchanged, not on the list but not system sounds: the clock widget's alarms and timers
(`alarm-clock-elapsed`) and Focus's chime (`outcome-success`) keep playing from the theme, now with no
switch of their own (user, 2026-11-14). The skip of gsd-power's battery notifications (E6's check) stays,
so a critical battery still sounds once, from gsd-power.

### Removed

- **Lock and unlock sounds (57 part 1):** `features/lockSound.js`, `lib/lockSound.js`,
  `tools/lock-sound-test.js`, `sounds/lock.ogg`, `sounds/unlock.ogg`, their `NOTICE.md` row and
  `sounds/README` line, the `lock-sound` feature entry. Locking plays nothing (GNOME default).
- **Device sounds beyond drives (E3):** `features/deviceSounds.js`, `lib/deviceSounds.js`,
  `tools/device-sounds-test.js`, the `device-sounds` feature entry.
- **Email (E1)** and **serious alerts (E6)** mappings: email notifications play `message-new-instant` like
  any other; CRITICAL plays `dialog-warning` again (56's original). The battery skip stays.
- **Finished tasks (E5):** setup's success/failure sounds (`setup/setupGate.js`) and Phone Link transfer
  sounds (`features/phone/notifications.js`). Transfer notifications become ordinary notifications (the
  generic notification sound, like any other). Keep the phone change minimal: Phone Link is being rewritten
  in another session.
- **Question and error dialog sounds (56 part 2):** mount/eject and power-off questions and Shell error
  dialogs play nothing.
- **Aliases (B):** the `andromeda` wrapper writes no alias links (`SOUND_ALIASES` and its use go). On its
  next sync it removes alias links it wrote before, as it does any owned file that is no longer wanted. Names
  Ocean lacks fall through to freedesktop again.
- **Screen-time break (A's `complete` mapping):** Shell's `complete.oga` plays as stock.
- **Switches:** keys and rows `lock-sound-enabled`, `email-sound-enabled`, `serious-alert-sound-enabled`,
  `task-sounds-enabled`, `device-sounds-enabled`, `alarm-sounds-enabled`, `focus-sound-enabled`. Code that
  read the alarm and Focus keys behaves as if they were `true`.

The Sounds group ends up with five rows, in this order: Notification sounds, Alert sounds, Empty Trash,
Sound when signing in and out, ChromeOS charging sound.

Shared plumbing (`lib/soundTheme.js`, `lib/eventSounds.js` and `features/eventSounds.js`,
`lib/soundThemeWrapper.js`, `features/soundTheme.js`) stays only as far as the kept sounds need it; delete
what only removed sounds used. Tests and probe expectations (`tools/alert-sounds-test.js`,
`tools/event-sounds-test.js`, `tools/trash-test.js`, the phone and setup tests,
`tools/probe/probe-ext/soundToggles.js` and its callers) follow the new scope.

## *Rev 3* Phone ringing, apps not responding, sign-out confirmation (user, 2026-11-18)

User: "Andromeda is missing some sounds for alerts. Like if the phone is ringing on my phone, it plays the
generic notification sound. For application stopped, it's not playing the dialog-error-serious.oga from
Ocean. When the sign out prompt shows up, there's no sound either."

Follow-up answers: "application stopped" means the **not-responding dialog** (Wait / Force Quit), not
crash detection; the sign-out confirmation plays **`dialog-question`**. These three join Rev 2's kept list.
Everything else in Rev 2 stands. All three live in `lib/alertSounds.js` and `features/alertSounds.js`;
no Phone Link, Quick Share or `connect/` file changes (another session owns that code).

### 1. Not responding → `dialog-error-serious`

The `CloseDialog` hook plays `dialog-error-serious` instead of `dialog-warning`; fallback `dialog-warning`,
then `bell`. Still once per show, under the **Alert sounds** switch (`dialog-sounds-enabled`). Supersedes
spec 56's `dialog-warning` for this dialog. Authentication prompts keep `dialog-warning`.

### 2. Sign-out / restart / power-off confirmation → `dialog-question`

**Superseded by the 2026-11-19 probe fix round.** These confirmation dialogs stay silent,
including when the blocking-apps dialog opens. The separate sound after confirming still follows
`session-exit-sound`. Permission prompts keep their Rev 4 fallback chain.

Stock `EndSessionDialog` (surface class `end-session-dialog`) plays `dialog-question` when it fades open,
through the existing `ModalDialog._fadeOpen` hook, so once per open and never for re-syncs, the countdown
or the blocking-apps list updating. Fallback `dialog-information`, then `bell`. Under **Alert sounds**.
Rev 2 removed spec 56's question sounds; this brings back only the end-session one (mount/eject questions
stay silent). The sign-out sound itself (`session-exit-sound`) is unchanged and still plays after confirming.
The Alert sounds row subtitle becomes "Password prompts, apps not responding and sign out" (schema summary too).

### 3. Phone ringing → `phone-incoming-call`, repeating (spec 58 E2, now that Connect has telephony)

Andromeda Connect (spec 60) emits `CallState(s state, s contact)` on each device object
(`org.gnome.Andromeda.Connect1.Device`, bus name `org.gnome.Andromeda.Connect`); `state` is `ringing`,
`talking` or `idle`. It also posts a GTK notification from app `org.gnome.Andromeda.Phone` with id
`<device>|call` (urgent while ringing, normal while talking).

- Subscribe with `Gio.DBus.session.signal_subscribe` (sender `org.gnome.Andromeda.Connect`, that
  interface, member `CallState`, any path); track the state per object path. Also watch the bus name: when it
  vanishes, every device counts as idle.
- While any device is `ringing`: play `phone-incoming-call` from the theme at once, then again every
  **4500 ms** (Ocean's file is 4.0 s) with one `Gio.Cancellable` per ring. One loop for all devices.
  Fallback when the theme lacks it: `message-new-instant`, still repeating.
- Stop (cancel the playing ring, remove the timeout) when no device is ringing (answered → `talking`,
  rejected or missed → `idle`), when the Connect name vanishes, after **60 s** in total (treated as missed),
  when the call notification is dismissed or one of its actions (Mute) is used, on `disable()`, and as soon
  as `event-sounds` or **Notification sounds** (`notification-sounds-enabled`) turns off. A new `ringing`
  after a stop starts a fresh loop.
- Do Not Disturb silences it, like Android's default: no ring while banners are off
  (`Main.messageTray` / notification banners disabled, the same check notification sounds use).
- Rings in `user` and `unlock-dialog` modes (a call on the lock screen rings), unlike other notification
  sounds, which stay user-mode only.
- The call notification itself makes no generic sound: `notificationSound()` returns null for source
  app `org.gnome.Andromeda.Phone` with a notification id ending in `|call` (both the ringing and the
  ongoing-call notification).
- Event-driven only: no polling; the only timers are the 4.5 s repeat and the 60 s cap while ringing.
- No new switch: it is a notification sound (Rev 2's one-switch-per-sound rule).

### Tests

`tools/alert-sounds-test.js`: not-responding plays `dialog-error-serious` with both fallbacks; end-session
dialog plays `dialog-question` once per open (not on `_sync`/countdown) with fallbacks, other dialogs
unchanged; the call notification makes no generic sound while other `org.gnome.Andromeda.Phone`
notifications still do; ring loop with fake signals and timeouts: starts on `ringing`, repeats at 4.5 s,
one loop for two ringing devices, stops on `talking`/`idle`, name vanish, the 60 s cap, notification
dismiss/action, switch or `event-sounds` off, DND, and `disable()` (cancellable cancelled, sources removed,
signal and name watch unsubscribed); rings in `unlock-dialog`.

## *Rev 4* Every sound in the Andromeda OS theme gets played (user, 2026-11-18)

The user built an original sound theme, `andromeda-os` (AndromedaOS branding repo, installed to
`~/.local/share/sounds` and, with sudo, `/usr/share/sounds` plus a gdm dconf drop-in), selected it as the
desktop theme, and asked: "make sure GNOME plays each audio so that none of them go unused depending on the
context". An audit found 12 of its 26 sounds already played (GNOME's login sound, Andromeda's sign-out,
volume keys and slider, gsd-power battery and plug/unplug, USB drives, notifications, auth prompts and
critical notifications, clock alarms). Rev 3 adds three. This Rev wires the rest; the user picked every hook
below. The Andromeda wrapper (`lib/soundThemeWrapper.js`) already inherits whatever theme is selected, so
nothing here names `andromeda-os`: each sound uses its freedesktop event name with a fallback, as Rev 3 does.

### 1. Screenshots → `screen-capture`

`lib/shellSounds.js` maps Shell's `screen-capture.oga` file to the theme event `completion-rotation`
(spec 58 A: Ocean has no `screen-capture`). The Andromeda OS theme silences `completion-rotation`, so
screenshots are silent. Play `screen-capture` when the selected theme chain provides it before the
`freedesktop` fallback; otherwise keep `completion-rotation`. A `.disabled` marker still means silence.

### 2. New hooks (all once per event, `event-sounds` respected, `themeSound()` with fallbacks)

| Event | Context | Fallback | Switch |
|---|---|---|---|
| `window-attention` | the stock "… is ready" notification from `WindowAttentionHandler` (its source class is `WindowAttentionSource`): plays instead of the generic notification sound | `message-new-instant` | Notification sounds |
| `dialog-warning-auth` | authentication prompts (the `prompt-dialog` / `andromeda-wifi-dialog` surfaces that play `dialog-warning` today) | `dialog-warning`, `bell` | Alert sounds |
| `dialog-error-critical` | CRITICAL notifications (today `dialog-warning`); gsd-power's battery notifications stay skipped | `dialog-warning`, `bell` | Notification sounds (as today) |
| `window-question` | Shell permission dialogs as they fade open: `access-dialog` (portal access requests), the keyboard-shortcuts inhibit dialog, `extension-dialog` (install an extension). Mount questions stay silent (Rev 2) | `dialog-question`, `dialog-information` | Alert sounds |
| `dialog-error` | Shell's own error notifications: `Main.notifyError(msg, …)` (failed app launch, mount errors). It logs `error: <msg>` with `console.warn`, then posts a system-source notification titled `<msg>`; recognize that pair and play `dialog-error` instead of the generic sound. Never patch `console` globally in a way that changes its output | `dialog-warning` | Notification sounds |
| `dialog-information` | other system-source notifications (`Main.notify`), instead of the generic sound | `message-new-instant` | Notification sounds |
| `camera-shutter` | a screen recording starts and when it stops (`Main.screenshotUI` `screencast-in-progress` false→true and true→false) | `screen-capture` | none (like the screenshot sound) |
| `phone-hangup` | a phone call ends: a device's `CallState` goes `talking` → `idle` (Rev 3's subscription). Not after `ringing` → `idle` (missed or rejected) | none | Notification sounds |

Notification-based hooks keep every rule notification sounds already follow (Do Not Disturb, per-app sound
policy, the 1.5 s spacing, `alreadySeen`, user mode only). Dialog hooks play once per open like Rev 3's.
`phone-hangup` plays in `user` and `unlock-dialog`, like the ring. Alert sounds' subtitle becomes "Prompts,
permission requests, apps not responding and sign out".

### 3. GDM

The login screen follows the gdm dconf default, so the theme reaches it through the system install (not this
extension). No change here; Rev 3/4 hooks run in `user` (and `unlock-dialog` for the phone) only.
The screenshot mapping (section 1) is not a hook: like the drive sounds it applies wherever Shell plays
`screen-capture.oga`, the lock screen included, so a lock-screen screenshot plays the theme's `screen-capture`
(review 1 of Rev 4 asked to keep `completion-rotation` while locked; declined: that event is silent in the
Andromeda OS theme, so it would mute lock-screen screenshots).

### Review 1 fixes

- `phone-hangup` follows Phone Link's own notification policy (sound and banners) even after Connect has
  withdrawn the call card, which it does before emitting `idle`.
- A dropped link also ends in `idle` (Connect clears the call state on a link reset). After `talking` →
  `idle`, wait 600 ms; if that device's `Reachable` (or `Connected`) turns false in that window, or the
  Connect name vanishes, it was a lost link: no sound. Otherwise play `phone-hangup`. The timer is removed on
  disable, on a new `ringing`/`talking`, and when it fires.

### Tests

`tools/alert-sounds-test.js` and the shell-sounds tests: the screenshot mapping with and without a themed
`screen-capture` (and with it disabled); each new hook plays its event once with its fallbacks, under its
switch, and suppresses the generic notification sound where it replaces it; `notifyError` vs `notify`
recognition, including a plain `console.warn` that isn't followed by a notification (no sound, no leak);
`camera-shutter` on start and stop only; `phone-hangup` only after `talking`; `disable()` removes every new
connection and override.

## *Rev 5* Sign-in and sign-out in the glass + air voice, "Inhale" (user, 2026-11-28)

User, 2026-11-28, after eight soundboard rounds: "let's go with the inhale sign in/out picks I've made."
The Andromeda OS theme's voice moves from glass bells with pads (Gravity well) to soft strikes on frosted glass
plus an air pad, chosen to fit the frosted-glass, violet look. Only the two bundled files change
(`sounds/andromeda-os/stereo/desktop-login.oga`, `desktop-logout.oga`); no code, key or hook changes, and the
events, switches and fallbacks of Rev 2 to Rev 4 stand.

| Sound | What it is | Length | Level |
|---|---|---|---|
| `desktop-login` | The air swells in alone (A3, E4, A4, B4, entering left to right); one glass strike, the open fifth A4 + E5, lands at its crest (0.74 s); a soft C♯5 follows | 2.0 s (was 3.9 s) | -16 LUFS, as before |
| `desktop-logout` | C♯5 + A4 struck as the air drains away; a low A3 settles under it | 1.2 s (was 3.0 s) | -16 LUFS, as before |

Nothing sits below 220 Hz or above 2.5 kHz, so both play fully on laptop speakers (Gravity well's 55 Hz swell
did not). The sign-out sound is 1.8 s shorter; `lib/sessionExitSound.js` reads the resolved file's length to time the
exit, so it needs no change. The rest of the theme (alerts, Swoop Share, power, devices) follows in the same voice once the user
has reviewed it; until then those files are unchanged.

Sources (not in this repo): `~/Documents/AndromedaOS/branding/sounds/source/make_theme_glass_r1.py`
(`make_signin_fable_r6.inhale`).

## *Rev 6* The rest of the theme in the glass + air voice (user, 2026-11-28)

User, 2026-11-28: "Generate all of the other sounds based on this theme, including quick share", then reviewed
every sound against the old one and kept the 21 below. Only bundled files in `sounds/andromeda-os/stereo/` change;
no code, key or hook changes. Each new file keeps the level and length band of the one it replaces.

The voice: soft strikes on frosted glass plus an air pad, key of A, fundamentals A3 to A5, next to nothing above
2.5 kHz. Its rules, so later sounds stay coherent:

- **Breath:** the air swelling in before a strike means something arrives and stays (sign in, charger plugged in,
  a file received); the air draining under a strike means something leaves (sign out).
- **Direction:** rising = arrive, connect, succeed; falling = leave, remove, dismiss.
- **Repeat:** the same note twice = needs you or refused.
- **Register:** low (A3 to E4) power, middle (E4 to A4) hardware, upper (A4 to A5) people, messages, Swoop Share.
- **Motifs, no two alike:** found A4 → E5, notification C♯5 → E5, device E4 → A4, power A3 → E4.
- **Space:** ticks are dry, alerts sit in a small room, only sign in and sign out get the large dark room.

| Sound | What it is |
|---|---|
| `message-new-instant` | C♯5 → E5, a small breath under the E (0.75 s) |
| `window-attention` | E5 twice (0.7 s) |
| `window-question` | A4 → B4, left open (0.75 s) |
| `dialog-information` | C♯5 with a faint E5 (0.8 s) |
| `dialog-warning`, `dialog-warning-auth` (the same file) | E5 → C♯5 over a low breath (0.95 s) |
| `phone-hangup` | C♯5 → A4 (0.8 s) |
| `power-plug` | a short inhale, then A3 → E4 (0.95 s) |
| `battery-caution` | E5 → C5, twice, as the air drains (1.2 s) |
| `device-added` / `device-removed` | E4 → A4 with a faint glint / A4 → E4 (0.8 s) |
| `audio-volume-change` | one tiny dry tap on E5 (0.19 s, peak -20 dBFS) |
| `screen-capture`, `camera-shutter` | a soft two-part noise click, no notes (0.25 s / 0.3 s) |
| `bell`, `bell-window-system` (the same file) | A4 with a faint octave (0.43 s) |
| `alarm-clock-elapsed` | A4 C♯5 E5 twice per ring, two rings, then silence; exactly 4.0 s so it loops |
| `quick-share-*` | see spec 60 3C-10 Rev 3 |

Still the old bell voice, being remade (the user asked for another take): `dialog-error`, `dialog-error-serious`,
`dialog-error-critical`, `power-unplug`, `battery-low`, `phone-incoming-call`. `trash-empty` stays disabled.

Sources (not in this repo): `~/Documents/AndromedaOS/branding/sounds/source/make_theme_glass_r1.py`; the replaced
files are in the theme's `accepted/history/*.before-glass-2026-11-28.oga`.

## *Rev 7* Errors and charger unplugged in the glass + air voice (user, 2026-11-28)

The user picked new takes for four of the six sounds Rev 6 left in the old voice (five takes each,
`make_theme_glass_r2.py`). Bundled files only, levels and lengths as before.

| Sound | What it is |
|---|---|
| `dialog-error` | E5 → A♯4, the old theme's uneasy interval on glass, with a low muted A3 thud (0.9 s) |
| `dialog-error-serious` | E5 A♯4 E4 with the thud under the last note (1.05 s) |
| `dialog-error-critical` | the serious phrase twice (1.7 s) |
| `power-unplug` | E4 → A3, then the air blooms and drains: `power-plug` backwards (0.9 s) |

The tritone replaces Rev 6's rule of thumb for errors (damped strikes on a borrowed C natural, which the user
rejected): an error is the one place the theme leaves A major.

`phone-incoming-call` stays as it was, at the user's request ("keep Incoming call"). `battery-low` is still the old
file and is being remade to sit with `battery-caution` and the two charger sounds.

## *Rev 8* Battery low in the glass + air voice (user, 2026-11-28)

User, on Rev 7's leftover: "for battery low, look at the other battery sounds I picked that are now installed", then
picked take 1 of five built from that family (`make_theme_glass_r3.py`).

| Sound | What it is |
|---|---|
| `battery-low` | `battery-caution`'s call a single time and a little slower: E5 → C5 as the air drains (1.0 s) |

The battery family now reads as one idea: low calls once, critical (`battery-caution`) calls twice; the charger
sounds breathe in (`power-plug`) and out (`power-unplug`). Level: -16 LUFS, the same as `battery-caution`. The old
file was -11 LUFS (the user's 2026-11-18 "6 dB louder"); the user heard the new takes at the lower level and was
told so. Bundled file only.

With this, every sound of the Andromeda OS theme is in the glass + air voice except `phone-incoming-call`, which
the user kept as it was.

## *Rev 9* Volume: a ringing glass tap (user, 2026-11-28)

User, after keeping Rev 6's tap: "Lets redo the volume change sounds", then picked take 3 of seven
(`make_theme_glass_r4.py`).

| Sound | What it is |
|---|---|
| `audio-volume-change` | one glass tap on E5 left to ring: 0.32 s (Rev 6's tap was damped to 0.19 s), dry, peak -20 dBFS as before |

One file still serves volume up and down. `features/quickSettings.js` cancels the previous play on each change, as
stock does, so a held key cuts each ring short with the next tap; nothing changes in code. Bundled file only.

## *Rev 10* Charger plugged in mirrors unplugged (user, 2026-11-28)

User: "Lets make some iterations of the plugging in sound as well, use the unplug sound as reference", then picked
take 1 of seven (`make_theme_glass_r5.py`).

| Sound | What it is |
|---|---|
| `power-plug` | `power-unplug`'s exact shape, rising: A3 → E4, then the air blooms after the notes and drains (0.9 s) |

The pair is now one gesture in two directions (unplug: E4 → A3, then the air). This replaces Rev 6's plug sound,
which put a short inhale before the notes; the "air swelling in before a strike" rule of Rev 6 no longer applies to
the charger pair, only to sign in and the Swoop Share received sound. Level -18 LUFS as before. Bundled file only.

## *Rev 11* A bright shutter again (user, 2026-11-28)

User: "Also make some iterations for screenshot", then picked take 8 of eight (`make_theme_glass_r6.py`).

| Sound | What it is |
|---|---|
| `screen-capture` | a click-clack of two bright noise ticks 85 ms apart (up to 9 kHz) over a soft low tick; no notes (0.25 s, peak -7 dBFS) |
| `camera-shutter` | the same ticks with a little more room (0.3 s, peak -8 dBFS) |

Rev 6's shutter kept to the theme's "nothing above 2.5 kHz" limit and came out dull (spectral centroid 1.3 kHz
against 4.5 kHz for the shutter before it). That limit is for pitched sounds, where highs read as shrill; a shutter
needs them to read as a click. The 2026-11-18 rule stands: no chime on a screenshot. Bundled files only.

## *Rev 12* Volume: felt instead of glass (user, 2026-11-28)

User, about Rev 9's ringing tap: "I'm still not a fan of the volume up sounds, it sounds too tin-y, I want something
more airy". A batch of all-air takes with no strike (`make_theme_glass_r9.py`) was passed over; of the next eight
(`make_theme_glass_r10.py`, soft strikes with air around them) the user picked take 2.

| Sound | What it is |
|---|---|
| `audio-volume-change` | Rev 9's tap with the tin taken out: E5 as one pure tone with its slow beat, behind a 5 ms soft rise; 0.3 s, dry |

What made the glass tap tinny on so short a sound: its 1 ms strike, its partials at 2.76x and 5.4x (1.8 and 3.6 kHz
on E5) and the frost click. All three are gone; the pitch, the ring (0.3) and the length stay. It is as loud as
Rev 9's tap by momentary loudness (-34.5 LUFS, the loudest 400 ms); with no sharp strike its peak is -20.8 dBFS.
This is the one sound in the theme without the glass strike; every other sound keeps its Rev 6 to Rev 11 voice.

One file still serves volume up and down, and a held key still cuts each ring short with the next one
(`features/quickSettings.js`); nothing changes in code. Bundled file only.

Screen recording stays silent. Candidates for a recording on / off pair (`make_theme_glass_r8.py`) were made the
same day and declined: "lets use no sound for starting/ending screen recordings".

## *Rev 13* Empty Trash plays again (user, 2026-11-29)
User, asked which sound app uninstall should play: "use the same sound as the sound theme", then chose to turn
`trash-empty` back on. `sounds/andromeda-os/stereo/trash-empty.disabled` is deleted (also from the theme source in
`~/Documents/AndromedaOS/branding/sounds/andromeda-os/stereo/`), so the theme inherits freedesktop's
`trash-empty.oga` paper crumple. Empty Trash in Files plays it, and so does an app uninstall (spec 78 Rev 3). No new
file, no switch. A per-user copy of the theme that setup already installed (`~/.local/share/sounds/andromeda-os`) is
not refreshed and keeps its marker; packaged installs drop it on update.

## *Rev 14* Sign in and sign out in the big room, battery critical three times (user, 2026-11-29)
The user picked round 7's take 7 for both, "Big room" (`make_theme_glass_r7.py`, `theme-candidates/glass-r7/`):
the installed Inhale sign-in and sign-out, unchanged in their notes, in a large dark room with a longer tail
(sign in 2.6 s, sign out 1.8 s), still at -16 LUFS. Bundled files only (`desktop-login.oga`, `desktop-logout.oga`);
no code changes. The Inhale files are in the theme's `accepted/history/*.inhale-2026-11-29.oga`.
Battery critical (`battery-caution`) takes round 7's take 1, "Three times": the E5 → C5 call three times instead of
twice (1.5 s); the old file is `accepted/history/battery-caution.glass-2026-11-29.oga`. In the same review
the user kept Empty Trash as it is now (freedesktop's paper crumple, spec 58 Rev 13), so the glass-r11 takes stay unused.

## *Rev 15* Screen recording is silent (user, 2026-11-30)
User: "The screen capture sound still plays when starting a screen recording. Remove those sounds for screen
recording". Rev 4 played `camera-shutter` (fallback `screen-capture`) on every `screencast-in-progress` change, and
Rev 12's "Screen recording stays silent" never removed that hook. Stock Shell 51 plays nothing for recordings (its
two `screen-capture.oga` calls are screenshots only: `captureScreenshot()` and `ScreenshotService._flashAsync`).
- `features/alertSounds.js` no longer connects to `Main.screenshotUI` at all: the `notify::screencast-in-progress`
  handler, the `screencast` category in `_allowed`, and the `_cancel('screencast')` calls go.
- `lib/alertSounds.js` drops the `screencast` kind.
- Rev 4's `camera-shutter` row no longer applies. Screenshots keep their sound (spec 36's `completion-rotation`
  override in `features/screenCapture.js` is untouched); `camera-shutter.oga` stays in the bundled theme for apps.

## *Rev 16* Emptying the Trash plays the trash sound (user, 2026-12-01)
User: "Can you make the trash sound when emptying the trash can as well?" Rev 13 said "Empty Trash in Files plays
it", but Nautilus 51.1 plays no `trash-empty` (no binary of the `nautilus` package contains the name), and cleanup 3
(2026-11-18) removed Andromeda's own Empty Trash sound when the theme still muted it. So since Rev 13 only an app
uninstall plays `trash-empty`.
- `lib/trash.js`: `EmptyTrashRequest._empty()` plays `trash-empty` (description `'Trash emptied'`) through
  `global.display.get_sound_player().play_from_theme(...)`, the same call as `features/appUninstall.js`, once
  `emptyTrash()` resolves, and only if the request was not destroyed and its cancellable is not cancelled by then, and
  the session mode is still `user`. It plays once per confirmed Empty, before the dialog closes.
- Timing: with Nautilus, `EmptyTrash` returns when Nautilus accepts the job (it reports no outcome), so the sound
  plays when the job starts, not when it ends. The Gio fallback plays after every item is deleted.
- Silent: Cancel or Escape before Empty, a thrown error (the dialog shows it), disable or a session mode change
  during the call (the request is destroyed), and a second click while one is busy (`submit()` already ignores it).
  Cancel or Escape after Empty doesn't stop the job (Nautilus already has it, and the fallback shares the feature's
  cancellable), so the sound still plays if the call resolves while the dialog fades out: the Trash did empty.
  The request opens only from a nonempty Trash menu, so there is no extra item count check.
- No switch, no schema key, no new file: `event-sounds` and the selected sound theme still apply, as for
  every `play_from_theme` sound.
- Not covered: Empty Trash inside the Files app stays silent (Nautilus' own action; Andromeda has no hook there).
- Test: `tools/trash-test.js` checks that a successful empty plays `trash-empty` exactly once, and that a failed,
  canceled or destroyed-during-the-call request plays nothing.

## *Rev 17* Louder volume-change tap (user, 2026-12-01)
The user: the volume-change beep is barely audible next to video. Rev 12's "Felt" E5 tap (`audio-volume-change.oga`)
sat about 17 dB below the rest of the theme (max momentary loudness -34.4 LUFS against about -17 for `bell`; peak
-20.7 dBFS). The same sound is now +17 dB: max momentary -17.3 LUFS, peak -3.7 dBFS, no clipping, still 0.3 s.
Bundled file only (md5 4498efc95f7021a283048e7f0a7fbfb8); the old one is the AndromedaOS theme's
`accepted/history/audio-volume-change.felt-quiet-2026-12-01.oga`. No code change. The system/GDM copy
(`/usr/share/sounds`) follows with the next packaged install.

## *Rev 18* Charger plugged in and unplugged in felt (user, 2026-12-08)
User: "Come up with multiple variations of the plug/unplug sound using our current sound theme, make it fit the
theme and modern", then picked take 3 of eight pairs, "Felt" (`make_theme_glass_r12.py`), and kept it over ten more
felt pairs and two brighter ones (`make_theme_glass_r13.py`, `_r14.py`): "lets go with felt".

| Sound | What it is |
|---|---|
| `power-plug` | A3 → E4 in felt, 0.11 s apart, then a small bloom of air after the notes (0.85 s) |
| `power-unplug` | The same falling: E4 → A3, then the same air (0.85 s) |

The notes, the direction and the air after them are Rev 10's; the voice and the spacing change. Felt is the
volume tap's voice (Rev 12: a fundamental and its slow beat behind a soft rise, none of the glass's strike or upper
partials), here with a faint octave so the low A3 still speaks on laptop speakers. The notes sit 0.11 s apart
instead of 0.14 s, the notification's pace. With this the theme has two sound families in felt (volume, charger);
everything else keeps its glass strike.

Levels: the same loudest moment as the glass pair they replace (max momentary -16.2 LUFS for `power-plug`, -17.2
for `power-unplug`; peaks -8.0 and -9.9 dBFS). Bundled files only (md5 cc04e0f19a7ecdc4dd5eac8b6ddc7cd8 and
2af67b36d3199769a88ee6af5205f3cf); the old ones are the AndromedaOS theme's
`accepted/history/power-{plug,unplug}.glass-2026-12-08.oga`. No code change. The system/GDM copy
(`/usr/share/sounds`) follows with the next packaged install.

## *Rev 19* The bell is a soft bump (user, 2026-12-08)
User: "Make 10 new sounds for bell, using andromeda's current sound theme", then, of the ten takes
(`make_theme_glass_r15.py`): "Bump or felt". Take 6, "Bump", is installed; take 1, "Felt", is the same sound without
its knock and stays the alternative.

| Sound | What it is |
|---|---|
| `bell`, `bell-window-system` (the same file) | A soft low knock under an A4 in felt (0.35 s) |

The note is Rev 6's A4 with a faint octave; the voice moves from struck glass to the felt of the volume tap and
the charger pair (Rev 12, Rev 18), and a damped knock that settles on A3 in 0.09 s sits under its start, like
reaching the end of something. The bell plays when a key press has nowhere to go (the end of a text field, a
failed Tab completion, the terminal bell), so it stays one short sound: shorter than the glass bell (0.35 s
against 0.43 s), in a smaller, drier room, and with no motif of the theme in it. The theme now has three sound
families in felt (volume, charger, bell).

Levels: the same loudest moment as the glass bell it replaces (max momentary -17.2 LUFS against -17.0; peak
-3.0 dBFS). Bundled files only (md5 1d07b1f8a8ecd2889527652c7e37fd73 for both); the old one is the AndromedaOS
theme's `accepted/history/bell.glass-r1-2026-12-08.oga`. No code change. The system/GDM copy
(`/usr/share/sounds`) follows with the next packaged install.

## *Rev 20* Charger plugged in and unplugged as soft pure tones (user, 2026-12-08)
The pair comes from a second theme in progress (Andromeda Alt, modeled on the Ocean sound theme's voice:
`make_alt_r3.py` in the AndromedaOS sounds workspace). User, on hearing that round: "Keep charging plugged in and
charging unplugged, that should replace our current ones". Replaces Rev 18's felt pair the same day.

| Sound | What it is |
|---|---|
| `power-plug` | A3 rising to E4, each a soft pure tone with a quiet copy an octave below; a faint E5 on top (0.85 s) |
| `power-unplug` | E4 sinking to A3, the same way (0.85 s) |

The notes and the direction are still Rev 10's (A3 → E4 and back), 0.14 s apart. The voice is new: each note is a
single sine with no overtones that climbs for a tenth of a second and fades within a third, with a partner an
octave lower 12 dB down, and no air or room after it. Nothing sits above 800 Hz. The rest of the theme keeps its
glass and felt.

Levels: the same loudest moment as the pair they replace (max momentary -16.2 LUFS for `power-plug`, -17.2 for
`power-unplug`; peaks -8.4 and -9.3 dBFS). Bundled files only (md5 45b5e4e6c2ababd077fc5538bb72b1fb and
cc6b4e64e4818263150fc9aed5a6652b); the old ones are the AndromedaOS theme's
`accepted/history/power-{plug,unplug}.felt-2026-12-08.oga`. No code change. The system/GDM copy
(`/usr/share/sounds`) follows with the next packaged install.

## *Rev 21* Charger plugged in and unplugged 6 dB louder (user, 2026-12-09)
User: "Make the charge plug and charge unplug louder". Rev 20's pair, unchanged in notes and voice, rendered again
6 dB louder: low pure tones around A3 and E4 that laptop speakers barely carry at the theme's usual level.

Levels: max momentary -10.2 LUFS for `power-plug` and -11.2 for `power-unplug` (Rev 20: -16.2 and -17.2); peaks
-2.5 and -3.4 dBFS. Made by `make_alt_r3_louder.py` in the AndromedaOS sounds workspace. Bundled files only (md5
1329fd4d2de61733180cc8f8b04e626e and 8d25bd37b47028fe98224f976461efe9); Rev 20's are the AndromedaOS theme's
`accepted/history/power-{plug,unplug}.soft-2026-12-09.oga`. No code change. The system/GDM copy (`/usr/share/sounds`)
follows with the next packaged install.

## *Rev 22* Charger plugged in and unplugged ring out to silence (user, 2026-12-09)
User, on Rev 21: "the ending sounds abrupt, fade to 0". The files were 0.85 s, but the last note falls 20 dB every
0.32 s: the cosine fade over the last quarter second cut it at about -25 dBFS, which Rev 21's 6 dB raise made
audible. The same pair at the same level in 1.3 s files: the last note falls to about -45 dBFS on its own, then the
fade takes it to exact zero. The user picked this on a before/after board for both sounds.

Levels unchanged from Rev 21 (max momentary -10.2 / -11.2 LUFS, peaks -2.5 / -3.4 dBFS). Made by
`make_alt_r3_fade.py` in the AndromedaOS sounds workspace. Bundled files only (md5 b6926ead24a23fb5da725ddc5ea09718
and 650690ace90799d617358fff4b1fb25c); Rev 21's are the AndromedaOS theme's
`accepted/history/power-{plug,unplug}.louder-2026-12-09.oga`. No code change. The system/GDM copy
(`/usr/share/sounds`) follows with the next packaged install.

## *Rev 23* A switch for the volume-change sound (user, 2026-12-12)
User: "Add a toggle to remove sound adjustment sound". Supersedes Rev 2's "none" in the Volume change row.

**Row.** Sounds page, after Alert sounds and before Sound when signing in and out: **Volume change sound**, subtitle
"Plays when you press a volume key or move a volume slider". Key `volume-sound-enabled` (b, default true); the schema
summary is the subtitle. Indexed for settings search. Live, no sign-out needed.

**One mechanism for keys and sliders.** The volume keys are gsd-media-keys' sound, not Andromeda's, so a check in the
Quick Settings slider alone would leave them beeping. `SoundThemeFeature` owns the key instead: while it is off, the
feature's `soundThemeWrapper` client supplies `audio-volume-change.disabled` (a link to `/dev/null`), which libcanberra
reads as "sound disabled" for every player: the keys, both Quick Settings sliders and GNOME Settings. While it is on,
the client map is empty, as before. No GNOME setting besides the wrapper's own `theme-name` is written, and turning the
switch on, `disable()` and uninstalling restore the theme through the wrapper's existing paths. Not on the login screen.

**Two caches would keep the sound alive** (both measured with libcanberra 0.30 on PipeWire 1.6.12):
1. gsd-media-keys plays with `canberra.cache-control=permanent`: the sound server keeps a sample named
   `audio-volume-change` and plays it without looking at the theme again. After the wrapper has the marker, the feature
   runs `pactl remove-sample audio-volume-change` once per switch-off and once on an enable with the key off. "No such
   entity" is normal. Without `pactl` the sound stops after the sound server's next start; the failure is not logged as
   an error and nothing else depends on it.
2. libcanberra remembers theme + event → path on disk and rechecks the folders only every 10 s. This matters only when
   the wrapper is already selected before the switch changes, that is with a `__custom` base (guard D). So the guard
   also links the volume sound its base resolves to into the wrapper, even when the user did not pick one: switching off
   removes the remembered path, and libcanberra looks again at once. A client override replaces every custom link for
   the same event, whatever the extension. Sync leaves correct links in place and installs new links, including the mute
   marker, before removing obsolete ones. After a link changes, sync updates the data directory’s `sounds` folder mtime so
   libcanberra drops older cached paths when it rechecks the folders.

## *Rev 24* Agent question sound (user, 2026-12-20)
User asked for a sound for an agent's question and picked glass-r12 take 1 "Knock, then ask" (spec 140 Rev 12). A user-
requested addition to the kept sounds, like Swoop Share's. New theme event `stereo/agent-question.oga` (E5 E5 -> F#5,
0.9 s, -16 LUFS, md5 ee8c54634901c8299dc75687430c669a), also in AndromedaOS `andromeda-os/stereo/accepted/`. No
freedesktop equivalent: callers use `themeSound('agent-question', 'message-new-instant')`. No switch of its own; the
Agents add-on's `agents-sound` covers it.

## *Rev 25* Agent done sound (user, 2026-12-20)
User asked for sounds for a finished agent and picked glass-r13 take 1 "Answered" (spec 140 Rev 14, freeze lifted for
this one item). A user-requested addition to the kept sounds, like Rev 24. New theme event `stereo/agent-done.oga`
(F#5 -> E5, then A4 + E5 + A5; 1.0 s, -18 LUFS, md5 b78d529fe4fd4ce3f52cf7ead26a459b), also in AndromedaOS
`andromeda-os/stereo/accepted/`. No freedesktop equivalent and no fallback: callers use `themeSound('agent-done', null)`
and stay silent without it. No switch of its own; the Agents add-on's `agents-sound` covers it.

## *Rev 26* Sign in is "Wide glass" (user, 2026-12-22)
User: "wide glass should be the new login sound default. Save the old one as a backup though." Picked by ear from the
sign-in soundboard, over 12 later remakes of it. `stereo/desktop-login.oga` only (3.0 s, was 2.6 s; loudest moment
-12.0 LUFS as before, peak -4.4 dBFS, md5 97d61bad88ef33a1ed99c1a1b6e1a312); no code changes. An A major breath swells in, a five-note
chord rolls up on deep glass at 0.74 s, and a C♯5 answers at 1.16 s with the air blooming out of it. Made by AndromedaOS
`branding/sounds/source/make_signin_wide_glass.py`: the sound from the board with the reverb's faint repeat at 2.2 s removed.
The old sound is kept in the theme's `accepted/history/desktop-login.inhale-big-room-2026-12-22.oga`. The matching sign out is Rev 27.

## *Rev 27* Sign out to go with Wide glass (user, 2026-12-22)
User: "Let's go with longer ending", after steering a Wide glass sign-out on the soundboard: warmer, without the gong at the
start, without the struck opening notes, shorter, with a longer ending. `stereo/desktop-logout.oga` only (1.55 s, was 1.8 s, so
signing out waits less; `lib/sessionExitSound.js` reads the length from the file; md5 8d52f289c3555820a4edd65d75022d4f); no code
changes. A short breath of E4 + A4, then at 0.27 s a soft low A3 on glass that holds and fades with the air. Loudest moment -13.3 LUFS,
about 2 dB softer than before: the user was told and kept it. Made by AndromedaOS `branding/sounds/source/make_signout_wide_glass.py`.
In the theme's `accepted/history/`: the old sound (`desktop-logout.inhale-big-room-2026-12-22.oga`) and the runner-up the
user saved (`desktop-logout.shorter-2026-12-22.oga`).

## *Rev 28* The dip in the middle of the sign-in is gone (user, 2026-12-22)
Heard on headphones: Rev 26's sign-in fell 8 dB at 1.3 s. `stereo/desktop-login.oga` only, still 3.0 s, md5
541406099b4a2f85ac8de9db2364684c, by the same script; it replaces Rev 26's file. Pushed on its own as "58 Rev 26" (282241628) and
renumbered here. The sign-out in that commit is Rev 27's file.

## *Rev 29* A small dip in the middle of the sign-in (user, 2026-12-24)
User: "Let's add the dip back, but don't make it as aggressive as it was before. It should be a small dip." At 1.3 s the sign-in now
sinks 3 dB before the second breath: Rev 26 sank 8 dB there, Rev 28 not at all. `stereo/desktop-login.oga` only, still 3.0 s and as loud
as before, md5 8e6bbb7f190c222147a58ba5c61c650d, by the same script (Rev 28's four quiet notes of air, 6 dB softer).

## *Rev 30* "Low to high" and "Crisp ring" (user, 2026-12-25)
New pair, picked on the user's work computer from the board "Andromeda OS setup sounds" (r82 and h11, listed there as the sounds to keep).
Files only, no code changes; they replace Rev 29's sign-in and Rev 27's sign-out.
- `stereo/desktop-login.oga`, "Low to high": two close beats, a tiny dip, then the high note. 2.5 s (was 3.0 s), loudest moment -12.2 LUFS,
  md5 a2d5782d2fd197c559fd5ae10a81b6c1.
- `stereo/desktop-logout.oga`, "Crisp ring": crisp first notes, then a last note that rings and fades like a bell. 1.5 s (was 1.55 s),
  loudest moment -13.9 LUFS, md5 23e4ff930584208f67966719e667c03c.

Source: the work computer hadn't pushed its originals or scripts, so both files are encoded from the board's MP3 previews (48 kHz, about
70 kbit/s). The same board's preview of Rev 28's sign-in differs from its original by -45.6 dB, so the loss isn't audible.
Swap in the originals when AndromedaOS gets them. The board's setup sound ("Ripple") is for Andromeda OS and isn't part of this.

## *Rev 31* "Flicker" and "Drift" (user, 2026-12-25)
User: "For sign on, let's pick Flicker; for sign off, lets do Drift." New pair in a new voice: hand chimes and bowed bars from the
Versilian Community Sample Library (CC0), few notes and a lot of space. Files only, no code changes; they replace Rev 30's pair.
- `stereo/desktop-login.oga`, "Flicker" (number 30 on the board): four quick rising notes, A3 E4 B4 F#5, each lighting its own hum.
  2.7 s (was 2.5 s), loudest moment -12.5 LUFS, md5 385cf2523a6ffb0af02615885d5bc39b.
- `stereo/desktop-logout.oga`, "Drift" (number 20): three falling notes, B4 E4 A3. 1.9 s (was 1.5 s), so signing out waits 0.4 s longer;
  loudest moment -13.5 LUFS, md5 c22bc6af7c1da2f75e8ac1317e7c91d3.

These are the originals, not previews, so Rev 30's note about swapping in originals no longer applies. The rest of the theme stays as it is.
