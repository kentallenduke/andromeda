# 149: Silence phone notifications

User request (2026-12-18): "if the phone is silent, andromeda phone link won't play a sound for it and won't show a banner".
KDE Connect on Android doesn't report the ringer mode or Do Not Disturb to the computer (KDE bugs 394712, 431116, 439107),
so the computer can't follow the phone. Instead, a **Silent** switch in the Phone Link panel does it by hand. The user
approved the design on 2026-12-18 with these defaults: the label is "Silent" and calls still ring. Target: v55. Extends spec 39.

The second half of the request, a 1–2 s sound cooldown during bursts, already ships. `notificationSound()` skips any
notification sound within 1500 ms of the last one (`lib/alertSounds.js`), and the pill buzz has its own 1500 ms
(`BUZZ_INTERVAL_US`, `features/phone/notifications.js`). Nothing changes there.

## Setting

New key in `schemas/org.gnome.shell.extensions.andromeda.gschema.xml`, next to `phone-files-enabled`:

```xml
<key name="phone-silent" type="b">
  <default>false</default>
  <summary>Silence phone notifications</summary>
</key>
```

It's a state, like Keep display on, not a feature toggle: no row in Andromeda Settings and no settings-search entry.
The panel tile is the only control. It persists across sign-ins and covers every paired phone.

## What Silent does

While `phone-silent` is true, every notification **from the phone** gets these changes as it arrives. A notification from
the phone means: source app ID `org.gnome.Andromeda.Phone`, and its ID matches `DEVICE_REGEX` or `REPLY_REGEX` in
`features/phone/notifications.js`.

- No banner and no sound. In `PhoneNotifications._watch()`, set `notification.urgency = MessageTray.Urgency.LOW` before the
  stock source emits `notification-request-banner`. `_watch` runs from `notification-added`, which stock
  `Source.addNotification()` emits just before that signal. Stock `_onNotificationRequestBanner` doesn't show a banner for
  LOW, and `notificationSound()` already returns null for urgency 0. No other banner or sound code changes.
- No pill buzz: `buzz` is false.
- It still lands in the notification list, in the phone's section, unread (not acknowledged), with its actions and Reply.
  The unread count still counts it.

Exceptions keep today's behavior: incoming calls (`remoteId === 'call'`: ringtone, banner and call actions) and pairing
requests (`remoteId === 'pair-request'`). Notifications from other apps, Quick Share and Andromeda's own phone status
messages (`features/phone.js` `_source()`) aren't affected.

Every phone update is a new notification object (stock `GtkNotificationDaemonAppSource.addNotification` replaces by ID),
so an update to a message thread stays silent too. The key is read when each notification arrives:
- Turning Silent on doesn't remove a banner that is already showing. It closes on its normal timer.
- Turning Silent off doesn't sound or banner anything already in the list. Only the next arrival plays.

## Panel tile

The connected-phone view in `features/phone/panel.js` gets a third tile after Locate and Files: `['silent', 'Silent',
<accessible name>, 'notifications-disabled-symbolic', toggle]`. The tile is always present when a phone is connected
(not gated by `device.actions`). The existing grid code lays out 2 or 3 tiles per row unchanged; with Locate and Files
missing it's a single half-row tile, as today.

- Glyph: `notifications-disabled-symbolic` from the icon theme (Adwaita has it), same size as the other tile glyphs.
- Click or Space/Enter: flip `phone-silent`. The panel stays open, and the tile redraws on `changed::phone-silent`.
- The button is `toggle_mode: false`. Set `checked` from the key so `:checked` styles it.
- Accessible name "Silence phone notifications". Add `Atk.StateType.CHECKED` while on (use the same pattern the panel or
  `lib/a11y.js` already uses for a checked state; if none exists, `add_accessible_state` / `remove_accessible_state`).
- CSS, dark and light alike, added after the existing `.andromeda-phone-tile` rules:

```css
.andromeda-phone-tile:checked { background-color: -st-accent-color; color: -st-accent-fg-color; }
.andromeda-phone-tile:checked:hover { background-color: st-mix(-st-accent-color, -st-accent-fg-color, 92%); }
.andromeda-phone-tile:checked:active { background-color: st-mix(-st-accent-color, -st-accent-fg-color, 88%); }
```

(The light rules `.andromeda-menus-light .andromeda-phone-tile:hover/:active` are more specific; repeat the three checked
rules under `.andromeda-menus-light` so they win there too.)

## Taskbar pill badge

While `phone-silent` is true and the phone pill is visible, a small badge shows on the pill (`features/taskbar.js`, phone
button built near `this.phone = new St.Button(...)`):

- An `St.Icon` `notifications-disabled-symbolic` in an `St.Bin` with style class `andromeda-taskbar-phone-silent`.
- CSS: `.andromeda-taskbar-phone-silent { width: 16px; height: 16px; border-radius: 8px; background-color: -st-accent-color;
  color: -st-accent-fg-color; }` and the icon `icon-size: 10px`, centered.
- Place: top-right corner of the 48 px phone button, its edges 2 logical px inside the button's top and right edges
  (bottom-right on a side taskbar is not needed: same top-right corner on all three sides). Position in JS from the
  button's allocation, multiplied by the theme `scale_factor`, rounded to whole px. It must not change the pill's size,
  the slot's size or the taskbar's layout, and must not take pointer events (`reactive: false`).
- Shown/hidden without animation on `changed::phone-silent`. It stays visible during the pill's glyph motions and glow.
- The pill's accessible name and tooltip become `${view.name}, silent` while on.

## Lifecycle

- Connect `changed::phone-silent` with `connectObject(..., this)` in the panel, the taskbar and `PhoneNotifications`
  (it receives the settings object in its constructor), and disconnect in `disable()`/destroy.
- The badge is a child of the phone button and goes with it.
- The lock screen shows no pill and no panel; the key still applies to phone notifications there. Phone notifications
  never reach the login screen (the daemon posts on the user's session bus), so Silent has nothing to do there.

## Tests and probe

- Host test (`tools/phone-shell-test.js` or the existing test that builds `PhoneNotifications`): with the key on, a phone
  notification gets urgency LOW and no buzz; a call and a pair request keep their urgency; a notification from another
  app is untouched; with the key off, nothing changes.
- Probe step `phoneSilent` in `tools/probe/probe-ext/extension.js`, listed in `tools/probe/coverage.json` with globs
  `features/phone/notifications.js`, `features/phone/panel.js` and `features/taskbar.js`: set the key in the probe's own
  settings (never `gsettings`), post a fake phone notification, check no banner shows and the tray holds it unread, check
  the tile is `:checked` and the badge is visible and inside the pill's box; turn the key off and check the badge hides.
- Holds at scale 1, 1.667 and 2, and with Large Text (the tile label grows; the badge is not text).

## Known limits

- The computer can't see the phone's ringer or Do Not Disturb; the user flips Silent by hand.
- Silent doesn't silence the phone itself.
