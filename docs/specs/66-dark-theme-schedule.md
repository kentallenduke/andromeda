# 66: Dark theme schedule

Automatic dark theme, as Android/Googlebook does it. Replaces the user's Night Theme Switcher
extension (`nightthemeswitcher@romainvigier.fr`) for the color scheme; its wallpaper, accent and
command switching are not carried over (dynamic color already follows the wallpaper).

## Source (Googlebook)

- SystemUI `qs/tiles/impl/uimodenight`: the Dark theme tile toggles `UiModeManager.setNightModeActivated(!isNightMode)`.
  Long press opens Dark theme settings. Its secondary label:
  - schedule Sunset to sunrise: dark → "Until sunrise", light → "On at sunset";
  - schedule Custom time: dark → "Until %s" (end time), light → "On at %s" (start time), `hh:mm a` or `HH:mm` per the 24-hour setting;
  - no schedule: no secondary label.
- Android and Googlebook offer None, Sunset to
  sunrise (twilight from location), Custom time (default 22:00 to 06:00) and Bedtime (Digital
  Wellbeing; not ported). A manual toggle while a schedule is active is an **override that lasts
  until the next scheduled change**. A scheduled change is **not applied while the screen is in
  use**: it waits for the screen to turn off, so the theme never flips under the user. It is
  applied at once at boot and when the user changes the schedule.
  [AOSP `UiModeManagerService.java`](https://android.googlesource.com/platform/frameworks/base/+/refs/heads/main/services/core/java/com/android/server/UiModeManagerService.java)
- Googlebook defaults to no schedule. This revision applies the chosen schedule and manual
  override independently of Battery Saver.

## Settings

New keys in `org.gnome.shell.extensions.andromeda` (no `dark-theme-enabled`: schedule `none` is off):

| Key | Type | Default | Meaning |
|---|---|---|---|
| `dark-theme-schedule` | s, choices `none`, `sunset`, `custom` | `sunset` | user request: automatic by default |
| `dark-theme-custom-start` | i, 0–1439 | 1320 | minutes after local midnight (22:00) |
| `dark-theme-custom-end` | i, 0–1439 | 360 | 06:00 |
| `dark-theme-override` | s, choices `''`, `on`, `off` | `''` | internal, no row |
| `dark-theme-override-until` | x | 0 | internal, unix seconds; the override ends there |
| `dark-theme-wallpaper-change` | x | 0 | internal, unix seconds; the next switch a time-of-day wallpaper makes, published by Shell for Preferences ([spec 81](81-time-of-day-wallpaper.md)) |

The feature writes only `org.gnome.desktop.interface color-scheme` (`prefer-dark` / `default`).
`extension.js`: feature `dark-theme` → `features/darkTheme.js` `DarkThemeFeature`, modes
`['user', 'unlock-dialog']`, and `_featureKey('dark-theme')` returns null.

## Schedule

- **Sunset to sunrise**: light from sunrise to sunset of the current local day, dark otherwise.
  Times come from `lib/widgets/skyModel.js` `sunEvents()` with the location from
  `lib/widgets/skySource.js` `watchSky()` (GNOME Weather's location, else the time zone's city),
  exactly as the Sunrise and sunset widget does. Polar day is light all day; polar night is dark.
  If no location at all is available, behave as Custom time with the custom keys.
- **Custom time**: dark from start to end, wrapping midnight. Start equal to end means never dark.
- **None**: the feature never writes `color-scheme`, clears any override and shows no subtitle.

Put the pure math in `lib/darkThemeSchedule.js` (desired state at a time, next change after a
time, subtitle text) so `gjs -m tools/dark-theme-test.js` can test it without a shell: custom
ranges that wrap and don't, start = end, sunset across DST changes, polar day/night, a missing location.

Timing: one GLib source, armed for the next change (+1 s), never a periodic tick. Re-arm on
schedule key changes, location / time zone changes and resume (all three are already what
`watchSky()` reports), and after every change. Monotonic timers stop during suspend, so always
compute from wall-clock time when re-arming.

## Applying a change (Rev 4)

- On `enable()`: apply the desired state at once,
  unless an unexpired override exists (then apply the override).
- When the user edits the schedule or a scheduled change comes due, clear the override and apply
  the desired state at once.
- On resume and on location or time zone changes, apply the state for the current time and re-arm
  the timer. Honor an unexpired override.
- For an external `color-scheme` change (stock Dark Style tile, GNOME
  Settings, our prefs switch, `gsettings`): if a schedule is active and the new value differs from
  the desired one, store `dark-theme-override` (`on`/`off`) with `-until` = the next scheduled
  change. Clear the override if the new value matches the desired one. Track the feature's own
  writes by value so a delayed change signal can still be recognized.
- An override whose `-until` is in the past at enable is cleared.

**Other writers.** If Night Theme Switcher is enabled (its uuid in `org.gnome.shell
enabled-extensions` and its state ACTIVE in `Main.extensionManager`), the feature stays passive:
no writes, no overrides, no subtitle. Re-check on the extension manager's `extension-state-changed`.

## Quick Settings tile

The stock `DarkModeToggle` stays (Andromeda calls it Dark theme). Find it in the QS grid by
constructor name (it can be re-created; follow `features/quickSettings.js`' tile discovery) and set
its `subtitle`:

| Schedule | Dark now | Subtitle |
|---|---|---|
| sunset | yes / no | Until sunrise / On at sunset |
| custom | yes / no | Until 6:00 AM / On at 10:00 PM |
| none or passive | | none (`null`) |

Times use `org.gnome.desktop.interface clock-format` (`%-I:%M %p` or `%H:%M`, as `watchSky().format()`).
The subtitle reflects the current state, including a manual override.
`disable()` sets the subtitle back to `null`. Clicking the tile is stock: it writes `color-scheme`,
and the override logic above handles it.

## Preferences

Appearance page, a new **Dark theme** group right after Wallpaper colors:

- **Dark theme**: switch bound to `color-scheme` (`prefer-dark` on, `default` off). Subtitle reads
  the schedule, as Android's settings summary does: "Will turn on automatically at sunset", "Will turn
  off automatically at sunrise", "Will turn on automatically at 10:00 PM", "Will turn off
  automatically at 6:00 AM", or none. Prefs can't run the solar math without the location, so the
  sunset wording needs no times.
- **Schedule**: `_choice` on `dark-theme-schedule`: None, Sunset to sunrise, Custom time.
  Subtitle for Sunset to sunrise: "Uses your location in Weather, or your time zone".
- **Start time** / **End time**: shown only for Custom time. Adw.ComboRow with 15-minute steps
  (96 entries) labelled per `clock-format`.
- While Night Theme Switcher is enabled: Schedule, Start and End are insensitive with the subtitle
  "Night Theme Switcher is managing dark theme".

If spec 65's settings search index is on master when this lands, add these rows to it.

## Probe

Enable with a custom window that contains the current time and check that it turns dark. Change a
schedule key and check that it applies at once. Simulate a boundary while unlocked with the display
on and check that the scheme and subtitle update immediately. Check that a manual `color-scheme`
write stores an override until the next boundary and updates the subtitle. Set `none` and check that
the subtitle clears.

## Rev 1: Power Saver (user request 2026-11-15)

Like Android's Battery Saver (`config_batterySaver_full_enableNightMode`, tile "Battery Saver",
unavailable), on every machine: no OLED check (the user's choice). Power Saver means
power-profiles-daemon's `power-saver` profile (`lib/powerSaver.js` `PowerSaverWatch`, already used
by `extension.js`; share one watch rather than opening a second proxy).

**Dark theme.** Entering Power Saver applies dark at once (no waiting for screen off), whatever the
schedule, including `none`. Store the value it replaced in a new internal key
`dark-theme-power-saver-restore` (s, `''` | `default` | `prefer-dark`, default `''`, no row). While
Power Saver is on: the stock tile is insensitive with the subtitle "Power Saver"; scheduled changes
and overrides are suspended (no writes); a write from elsewhere (GNOME Settings, our prefs) is
respected and not fought, and clears the restore value. Leaving Power Saver applies at once: the
schedule's desired state (or a still-valid override) when a schedule is active, else the stored
value; then clear the key. If the shell starts with the key set and Power Saver off (session ended
during it), restore the same way at enable. Prefs: the Dark theme switch subtitle reads "On while
Power Saver is on".

**Animations.** The Shell already pauses its animations in Power Saver
(`extension.js` `_syncAnimations`, `St.Settings.inhibit_animations`). Apps don't, since GTK follows
`org.gnome.desktop.interface enable-animations`. Entering Power Saver with it `true`: set it
`false` and set a new internal key `power-saver-animations-restore` (b, default false, no row).
Leaving Power Saver, or at enable with the key set and Power Saver off: if `enable-animations` is
still `false`, set it `true`; clear the key either way. A change to `enable-animations` by anyone
else while Power Saver is on clears the key (the user's choice wins). `disable()` restores only when
the extension is really being turned off (`this.disablingExtension`), not on lock or rebase.
Prefs: the Animations switch subtitle reads "Off while Power Saver is on" while the key is set.

Both halves run in the `user` and `unlock-dialog` modes, never `gdm`. Probe: switch the probe's
profile to power-saver and back (or fake `PowerSaverWatch`), check `color-scheme`,
`enable-animations`, both restore keys, the tile's sensitivity and subtitle.

## Rev 2: time-of-day wallpapers (2026-11-21)

Spec 81: while a time-of-day slideshow wallpaper is set and the schedule isn't None, the wallpaper's dark
and light images replace Sunset to sunrise / Custom time as the source, and its changes apply at once
(no waiting for screen off). Overrides, Power Saver and Night Theme Switcher rules are unchanged.

## Rev 3: apply a pending change when the user is idle (2026-11-29, superseded by Rev 4)

Reported: Sunset to sunrise stayed dark hours after sunrise, the tile still reading "Until sunrise".
Cause: a scheduled change waits for lock, blank or resume, and none of them came: Keep display on
(`lib/keepDisplayOn.js`) holds an idle inhibitor, so the screen never blanked or locked. A desktop
in continuous use, or one where a video or music player inhibits idle, has the same problem.

A pending change now also applies after **60 s with no user input**, measured with Mutter's core
idle monitor (`global.backend.get_core_idle_monitor()`), which counts input only and ignores idle
inhibitors. One idle watch (`add_idle_watch(60000, ...)`) while the feature is enabled, removed in
`disable()`; its callback runs the existing pending-apply path. When a change comes due and the
user has already been idle 60 s or more (`get_idletime()`), it applies at once, like a locked or
blanked screen. Lock, blank and resume keep applying at once. No timer, no polling. Everything
else (overrides, Power Saver, passive mode, wallpaper schedules, subtitles) is unchanged.

## Rev 4: scheduled changes apply at once (user decision 2026-11-29)

The user wants the theme to flip while they're working, as ChromeOS does, so the Android
"wait for screen off" rule is gone. Rev 4 replaces Rev 3 and the original "Applying a change" waiting rules:

- When a scheduled change comes due: clear the override and apply the desired state at once.
- No pending state: no lock, blank, idle or resume waiting. Remove the idle watches (Rev 3), the
  display power-save watch (Mutter DisplayConfig `PowerSaveMode` and `power-save-mode-changed`) and the
  screen shield signals that only served it. Resume and location / time zone changes still re-arm the
  timer and apply the current desired state at once (a change missed during suspend applies on resume).
- Unchanged: overrides from a manual toggle last until the next scheduled change; Power Saver (Rev 1),
  time-of-day wallpapers (Rev 2), passive mode with Night Theme Switcher, tile subtitles and preferences.
