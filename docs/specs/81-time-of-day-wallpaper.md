# 81: Time-of-day wallpaper

ChromeOS's time-of-day wallpapers (Chromebook Plus): one wallpaper with several images through the day,
the accent colors follow the image on screen, and the UI goes light or dark with it. Andromeda OS's
default wallpaper is one of these, "Andromeda Prism & Ember", made of four images (user decision 2026-11-21):

| From | Image | UI |
|---|---|---|
| 6:00 | Ember light (morning) | light |
| 11:00 | Prism light (afternoon) | light |
| 17:00 | Ember dark (evening) | dark |
| 21:00 | Prism dark (midnight) | dark |

Each phase opens with a 1-hour crossfade from the previous image. The wallpaper itself is a standard GNOME
slideshow XML (`<background>` with `<starttime>`, `<static>`, `<transition type="overlay">`) shipped by the
OS, never by the extension (wallpapers don't ship in the extension: user rule). Example on this machine:
`~/.local/share/backgrounds/andromeda/prism-ember-time-of-day.xml` (it begins with the 6:00 transition).
The extension only learns to follow *any* slideshow wallpaper.

User decisions (2026-11-21): the accent changes **at the start of each fade**, not halfway; the UI follows the
time of day like ChromeOS; the schedule is the clock times in the XML (no sunrise/sunset).

## Definitions

- **Current image** of a slideshow at time *t*: the static slide's file, or, during a transition, the
  transition's `<to>` file. Every Andromeda consumer uses this one definition (fade-start rule), so
  accent, UI theme, lock clock colors and top bar hints all change together, at the moment the fade begins.
- **Dark image**: the file name without its extension ends in `-dark`, `-d` or `-night`
  (`prism-dark.jxl`, GNOME's `adwaita-d.jxl`, Fedora's `f45-01-night.jxl`). Everything else is light.
- **Time-of-day wallpaper**: `picture-uri` and `picture-uri-dark` are the same slideshow XML, and its slides
  contain at least one dark and one light image. (GNOME Settings sets both keys to the XML for an entry
  without `filename-dark`.) If the keys differ, nothing in this spec changes theme, since flipping the theme
  would swap wallpapers.

## Shared helper: `lib/wallpaperSlides.js`

Pure GLib/Gio (no St, Clutter, Shell, GnomeBG), so `prefs.js` and gjs tests can use it.

- `loadSlideshow(file, cancellable)` → parsed show: start time (the `<starttime>` fields as **local** time,
  `GLib.DateTime.new_local(...).to_unix()`), the slide list (`static` duration + file; `transition` duration +
  from + to), total duration. Reject (return null) on no slides or total ≤ 0. Ignore `<size>` variants beyond
  taking the first file of a `<file>` block that has them.
- `slideAt(show, unixSeconds)` → `{image, from, progress, endsAt, dark}`: position = (t − start) modulo total
  (for t before start, wrap backwards the same way), `image` per the definition above, `from` = the
  transition's from file or null, `endsAt` = unix seconds when this slide ends, `dark` = `isDarkImage(image)`.
- `nextChange(show, t, key)` → unix seconds of the next slide boundary where `slideAt(...)[key]` differs from
  now (`'image'` or `'dark'`), searching at most one cycle; null if it never changes.
- `isDarkImage(path)`, `isTimeOfDay(show)`.

Must match GnomeBG's own timing (it draws the desktop): `tools/wallpaper-slides-test.js` (gjs -m) builds a
temporary XML and checks `slideAt` against `GnomeBG.BGSlideShow.get_current_slide()` (file1/file2, progress)
at many times across a cycle, including before the start time and across a DST change in a fixed time zone
(`TZ`), plus dark-name rules, `isTimeOfDay`, and `nextChange` across midnight.

`lib/wallpaper.js` `resolveWallpaper(file)` stops returning the first `<file>`: it returns the current image
via the helper. Its callers keep working unchanged; the comment about "first image" goes.

## Follow the current image

One GLib timeout per consumer, armed for the current slide's `endsAt` (wall clock, +1 s, never a periodic tick:
no polling); on firing, re-resolve and re-arm. Monotonic timers stop during suspend, so re-arm on resume
(`LoginManager` `prepare-for-sleep` with `false`, as `lib/wallpaperBlur.js` does) and on any
`org.gnome.desktop.background` change. Remove the source in `disable()`/`destroy()`. Only arm while the
wallpaper is a slideshow whose current image actually changes at `endsAt` (static XML with one slide: no timer).

1. **Dynamic color** (`features/dynamicColor.js`): the seed comes from the current image. At a boundary,
   `_extract()` runs again; `seedCache` keys on the resolved file's identity, so after the first day it never
   re-quantizes. The palette changes once per phase (4 theme rebuilds a day). Greeter export uses the current
   image at export time (no new behavior beyond resolving through the helper).
2. **Wallpaper blur** (`lib/wallpaperBlur.js`): **bug fix**. `new GnomeBG.BGSlideShow({filename: ...})` throws
   "No property filename on GnomeBGSlideShow" on GNOME 51 (the property is `file`, a `Gio.File`), so every
   slideshow currently falls back. Use the helper for the frozen image (the `to` file during a transition, not
   `file1`), keep its existing boundary timer and resume handling, and drop the GnomeBG import if nothing else
   needs it. Fix the test double so it rejects unknown construct properties (an accept-anything double hid this).
3. **Lock screen** (`features/lockScreen.js` `_loadWallpaper` and the unlock-dialog loader near line 1237) and
   **top bar hints** (`features/statusBarFeature.js` `_loadWallpaper`, spec 71 scrim and dark text): replace
   the `uri.endsWith('.xml')` skips with the current image, and resample at boundaries while visible/enabled.

## Dark theme follows the wallpaper (spec 66 change)

When a time-of-day wallpaper is set and `dark-theme-schedule` is not `none`, the wallpaper replaces the
sunset/custom schedule as the source of the desired state: dark ⇔ `slideAt(now).dark`. No new key: choosing
None still turns all automatic switching off, and choosing a different wallpaper returns to the chosen schedule.

- **Applied at once** at each boundary, not pending until lock/blank: the wallpaper and accent change at that
  moment, so the UI must too (ChromeOS behaves this way). This is the one exception to spec 66's
  "wait for screen off"; sunset/custom keep it.
- Overrides as spec 66: a manual toggle holds until the next dark-state change (`nextChange(show, now, 'dark')`).
- Setting a time-of-day wallpaper (keys change) applies the desired state at once and clears any override,
  like changing the schedule. Power Saver (66 Rev 1) still wins over all of this. Night Theme Switcher passivity unchanged.
- Tile subtitle uses the custom-time wording with the wallpaper's times: "Until 6:00 AM" / "On at 5:00 PM".
- Prefs, Appearance → Dark theme: the Schedule row's subtitle reads "Following your time-of-day wallpaper"
  while one is set (prefs reads the two background keys and parses the XML with the helper; watch
  `changed::picture-uri`). The Dark theme switch subtitle: "Will turn on automatically at 5:00 PM" /
  "Will turn off automatically at 6:00 AM". Start/End rows stay as they are.
- Extend `lib/darkThemeSchedule.js` with the wallpaper source (pure, testable) and `tools/dark-theme-test.js`.

## Probe

Generate two tiny images (`a-light.png`, `b-dark.png`) and a slideshow XML whose start time puts a
light→dark transition ~20 s after enable (and the dark→light one a further ~20 s later); set both background
keys to it in the probe's private dconf (never the user's). Check: at enable the UI is light and the dynamic
color seed comes from `a-light`; when the transition begins (no lock needed) `color-scheme` becomes
`prefer-dark`, the seed comes from `b-dark` and the tile subtitle reads "Until …"; a manual toggle then holds
until the next change; schedule `none` stops all theme writes while the seed still follows the image; the
wallpaper blur entry reports the `to` image; no JS ERROR or CRITICAL. Run at scale 1 only (no geometry here).

## Out of scope

Sunrise/sunset-relative timing (the XML is clock-based; ChromeOS uses location), animating the accent change,
and a screensaver.

