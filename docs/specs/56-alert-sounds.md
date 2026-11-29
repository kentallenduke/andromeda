# 56 Alert and dialog sounds (like KDE)

> **2026-11-14, 58 Rev 2:** only notifications (part 1) and the authentication and not-responding dialogs
> (part 2, both `dialog-warning`) still sound; question and error dialog sounds are removed. Part 3 was never built.

User, 2026-11-13: "I noticed that a lot of dialogs on GNOME doesn't play sounds like on KDE. We should fix that,
so alerts and dialogs play sounds."

Today in GNOME 51: the Shell plays a notification sound only when the sending app attaches one (`sound-file` /
`sound-name` hints → `MessageTray.Sound`), so most notifications are silent; the Shell's own modal dialogs
(polkit authentication, password/keyring prompts, the "not responding" dialog, mount questions) play nothing;
and app alert dialogs play nothing. KDE plays a themed sound for each of these (KNotification events behind
KMessageBox and notifications). The user's sound theme is KDE's **Ocean** (`org.gnome.desktop.sound theme-name`
= `ocean`), which has every name below; the freedesktop theme is the fallback.

All sounds go through `lib/soundTheme.js` `themeSound(name, fallback)` (spec 32 Rev 30) and
`global.display.get_sound_player().play_from_theme()`, so they follow the chosen theme. No sound files are
shipped. No new settings key or prefs row: the feature obeys GNOME's own switches — `org.gnome.desktop.sound
event-sounds` (off = silent) and, for notifications, the per-app "Sound alerts" policy (`enableSound`).

## 1. Notifications

- When a notification banners (the `notification-request-banner` path in the Shell's MessageTray) and it brings
  **no sound of its own**, play one: urgency NORMAL/HIGH → `message-new-instant`; CRITICAL → `dialog-warning`
  (fallback `dialog-warning` → `bell`); LOW → silent. Respect the source policy's `enableSound`.
- Silent while Do Not Disturb is on (show-banners false), including Focus-held DND, **except** CRITICAL, which
  banners through DND and plays `dialog-warning`.
- Not for notifications the Shell shows silently by design: resident/transient feedback (`forFeedback`), the
  Andromeda clock ring (it has its own alarm sound, `_andromedaClockRing`), Focus's own popups, and
  notifications updated in place (only the first banner of a notification sounds).
- Phone Link notifications sound like any other (they come from the phone; DND rules apply).
- **Rate limit:** at most one notification sound per 1.5 s; a burst plays once.

## 2. The Shell's own dialogs

When one of these opens (hook the ModalDialog subclasses' `open`, or Andromeda's replacements where Andromeda
already restyles them), play once:
- Authentication (polkit agent, keyring/password prompts, mount password, network/VPN secrets): `dialog-warning-auth`
  (in the Andromeda OS theme this file is the same sound as `dialog-warning`, user 2026-11-21: "make
  dialog-warning-auth the same as dialog-warning"; the event name stays so other themes can differ)
  (fallback `dialog-warning`).
- "App is not responding" (close dialog): `dialog-warning`.
- Questions (mount/eject questions, the end-session/power-off confirmation): `dialog-question` (fallback
  `window-question`, then `dialog-information`).
- Errors shown by the Shell as dialogs (e.g. extension or mount errors): `dialog-error`.
Nothing on the lock screen or login screen (user session only).

## 3. App alert dialogs (investigate first)

Modern GNOME apps (libadwaita `AdwAlertDialog`) draw alerts **inside** their window, so Mutter sees no new
window; only accessibility (AT-SPI) knows. GTK3/GTK4 message dialogs are separate dialog windows.
- Investigate whether the Shell can learn, **without blocking its main thread**, that an app showed an alert:
  an AT-SPI event listener (`Atspi.EventListener`, as the Shell's magnifier already uses for focus tracking) for
  `object:state-changed:showing` / `window:activate` where the source's role is `ALERT` (GTK3 message dialogs)
  or the GTK4/libadwaita alert-dialog role. Determine whether reading the role from the event is answered from
  libatspi's cache or makes a synchronous D-Bus call to the app (a hung app would then freeze the Shell). Only
  implement this part if the role (and, for the sound choice, the button count) can be read without a
  synchronous call to the app, e.g. from cached properties sent with the event; otherwise implement 1 and 2 and
  **report** the finding instead.
- If implemented: an alert with 2 or more buttons → `dialog-question` (fallback chain as above); otherwise
  `dialog-information`; nothing for the app currently in fullscreen; same 1.5 s rate limit; only for the focused
  app's alerts.

## Rules

- No polling; one sound per event; every connection removed in disable(); nothing runs with `event-sounds` off.
- `features/alertSounds.js` (new feature, user mode only), wired in `extension.js`. Tests in
  `tools/alert-sounds-test.js` (pure mapping: urgency/kind → name, DND/CRITICAL rule, rate limit, own-sound skip,
  feedback skip, update-in-place skip, event-sounds off).
