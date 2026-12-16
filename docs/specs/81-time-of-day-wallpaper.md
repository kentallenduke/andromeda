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

Each phase opens with a crossfade from the previous image (1 hour until Rev 2026-12-06, now 1 minute). The wallpaper itself is a standard GNOME
slideshow XML (`<background>` with `<starttime>`, `<static>`, `<transition type="overlay">`) shipped by the
OS, never by the extension (wallpapers don't ship in the extension: user rule). Example on this machine:
`~/.local/share/backgrounds/andromeda/prism-ember-time-of-day.xml` (it begins with the 6:00 transition).
The extension only learns to follow *any* slideshow wallpaper.

User decisions (2026-11-21): the accent changes **at the start of each fade**, not halfway; the UI follows the
time of day like ChromeOS; the schedule is the clock times in the XML (no sunrise/sunset).

## Definitions

- **Current image** of a slideshow at time *t*: the static slide's file, or, during a transition, the
  transition's `<to>` file. Every Andromeda consumer except painted copies of the wallpaper (Rev 2026-12-06 b) uses this one definition (fade-start rule), so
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

- **Applied at once** at each boundary so the UI changes with the wallpaper and accent (ChromeOS behaves
  this way). Spec 66 Rev 4 also applies sunset and custom schedules at once.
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

## Rev (2026-12-01) — Keep Prism & Ember on local time through DST

Prism & Ember starts its four fades at 06:00, 11:00, 17:00 and 21:00 local time, including on days when the
clock changes. The light and dark UI follow the morning and evening fade starts. The installed wallpaper keeps
the same URI from [spec 93 Rev 7](93-one-line-install.md#rev-7-2026-12-01-the-stock-wallpaper-is-installed-and-set-on-a-first-install).

GnomeBG reads a local start date and advances the slides in elapsed seconds. Re-anchoring a 24-hour loop at
each offset change would need a writer before login and a reload in running sessions, since GNOME Shell
caches the parsed slideshow by URI. Driving the wallpaper from the extension would also require a second
mechanism before login. The helper in this spec already follows the same elapsed-time schedule as GnomeBG.
It reads user-supplied XML as authored and has no slideshow generator. [GnomeBG source](https://github.com/GNOME/gnome-desktop/blob/master/libgnome-desktop/gnome-bg-slide-show.c), [GNOME Shell background cache](https://github.com/GNOME/gnome-shell/blob/main/js/ui/background.js).

The system install and a one-shot service ordered before GDM on graphical boot compile the daily Prism &
Ember template into standard GNOME XML. The compiler maps each local fade start and end to a timestamp
using the system time zone and writes the elapsed duration between those timestamps. A spring or fall
change therefore shortens or lengthens the affected phase. A skipped boundary applies when the clock jumps
and a repeated boundary uses its first occurrence. GNOME gets the correct schedule before the extension
runs. Andromeda's existing greeter export still uses the configuring user's wallpaper snapshot when present.
User-supplied shows keep their GNOME timing.

The generated calendar covers the current year and four more full years. Each graphical boot rebuilds it
using the current system time zone and time-zone database. A time-zone change takes effect for the stock
wallpaper on the next boot. An already-running Shell that cached the old wallpaper during an upgrade picks
up the new schedule when Shell restarts.

`tools/wallpaper-slides-test.js` renders the shipped template and checks it against GnomeBG around both
New York clock changes, in summer and winter, and in the following year. It checks the four local fade
starts and the next light boundary across each change.

### Review follow-up (2026-12-01)

Install and graphical boot generate a rolling 13-month calendar, starting at the preceding day's 06:00
fade so the current phase is covered even on an early boot. The window includes the next two seasonal
clock changes. Meson and RPM install the daily template in a private data directory. The renderer
validates the schedule and publishes the calendar at the existing wallpaper URI with an atomic rename.
Failures leave the previous calendar in place and report an install error. Identical output preserves
the existing file and its timestamp.

In GNOME Shell, Andromeda uses the loaded stock animation's start time and shares one parsed timeline
across consumers. Changing time zones keeps their timing aligned with the wallpaper already on screen.
Dynamic color still watches the slideshow and its current image for edits. The saved seed follows the
resolved image's identity, so refreshing the calendar alone preserves the seed. (This follow-up also made
Shell reload its animation when a calendar was published; the second review below removed that.)

The December 1 New York calendar has 3,176 slides. Across 30 GJS runs, synchronous UTF-8 decoding and
XML parsing took 3.39 ms median, 5.47 ms at p95 and 5.89 ms maximum. The original 14,616-slide calendar
took 22.51 ms median and 26.62 ms maximum in the same measurement.

### Second review (2026-12-01): follow the slideshow GNOME loaded, never reload it

GNOME Shell parses a slideshow once and keeps drawing from that copy. Its cache returns the parsed
animation for the same URI after the file changes, and its own reload on a time-zone change goes through
the same cache. The first follow-up deleted the cache entry to force a reload; a load GNOME had already
queued then read the empty entry and the desktop fell back to the plain color. Andromeda now only reads
Shell's background state. It never writes GNOME's cache and never asks GNOME to reload.

- **One rule.** The wallpaper on screen is GNOME's loaded animation, so every consumer follows it.
  `lib/stockSlideshow.js` reports which animation the primary monitor's background holds, and keeps the
  last answer while a new background is still loading. `loadSlideshow()` pairs the stock calendar with
  that animation once and keeps the pair for as long as GNOME keeps the animation: across
  `disable()`/`enable()`, later publications of the file and time-zone changes.
- **Where the schedule is anchored.** `wallpaper-calendar.py` stamps the calendar with the instant of its
  first slide, `<!-- andromeda-calendar start=<unix seconds> -->` (GnomeBG ignores comments). GNOME's own
  slides can't be read back (GnomeBG exposes only the static ones), so the schedule is always the file's
  slides, anchored by one of two rules:
  1. At the stamp. Editions compiled for one zone agree at every instant, so this matches the screen
     whichever edition GNOME holds: the one on disk, or an older one when the calendar was published again
     before Andromeda first paired. GNOME's start date is never combined with another edition's slides.
  2. At GNOME's start time, when it equals the file's start fields read in the current zone and the slide
     count and total duration match. GNOME then read this edition after a time-zone change (a sign-in
     before the next boot), and its shifted schedule is the one on screen.
- Before GNOME has loaded the wallpaper, and where it never does (login screen, Preferences), the calendar
  is read like any slideshow, with its start fields in the current zone. GNOME reads it the same way.
- **Preferences** can't see the animation Shell holds. Shell publishes the switch time shown on the Quick
  Settings tile in `dark-theme-wallpaper-change` (internal, unix seconds; 0 while the wallpaper isn't
  driving the theme; written only when it changes; reset when the extension is turned off). Preferences
  shows that time and reads the file itself only while the key is 0 or already past.
- **Manual override.** When a wallpaper schedule is loaded again and agrees with the previous one on the
  current state, an active override's deadline moves to the new schedule's next dark-state change. It used
  to keep the old deadline and could end early.

| Event | Wallpaper (GNOME) | Andromeda: accent, theme, lock, top bar, Preferences |
|---|---|---|
| Clock change | fades start at 06:00, 11:00, 17:00, 21:00 local | the same instants |
| Boot, login screen, first sign-in | calendar compiled for the system zone before GDM starts | the same |
| Calendar published in a running session (upgrade) | keeps the calendar from sign-in, still valid | keeps its pair; the new file counts from the next sign-in |
| Time-zone change in a running session | keeps the old zone's instants until sign-out (GNOME) | the same instants, shown in the new zone's clock times |
| Sign-in after a zone change, before a boot | the old calendar read in the new zone: the right local hours, off by the two zones' clock-change difference (usually 1 h) between their change dates | the same instants (rule 2) |
| Next boot | exact | exact |

Known limits:

- A time-zone change reaches the stock wallpaper at the next sign-in and is exact from the next boot (table).
  A systemd path unit on `/etc/localtime` could recompile the calendar at once and make the next sign-in
  exact. It is safe with this design, because running sessions keep their pair. Not built.
- Rule 1 across a zone change follows the file, not the screen, until sign-out: the calendar was published
  for a new zone while GNOME holds one for the old zone, and Andromeda pairs for the first time after that.
- A session that outlasts the calendar's 13 months without a boot wraps around, in GNOME and here alike.
- After a Shell crash `dark-theme-wallpaper-change` can be stale. Preferences ignores it once that time has
  passed, and the next sign-in rewrites it.
- User-supplied slideshows are unchanged: GNOME's timing, read from the file in the current zone.

Tests: `tools/wallpaper-slides-test.js` checks both rules against GnomeBG (another edition on disk,
compiled a day apart, around both clock changes; a New York calendar loaded in Phoenix), that a
publication leaves GNOME's cache untouched, and that a loading background keeps the pair.
`tools/dark-theme-test.js` covers the moved override deadline and the published time,
`tools/power-saver-test.js` the Preferences subtitle, and `tools/package-test.sh` the stamp.

## Rev (2026-12-06) — One-minute fades so the desktop keeps up with the theme

Bug (user, 2026-12-06 17:04): when the evening fade started, the UI went dark and the overview showed Ember
dark, but the desktop still showed Prism light. Cause: the UI and the overview blur follow the fade's target
from its first second (fade-start rule above), while GNOME draws the desktop's 1-hour crossfade, so the desktop
stayed mostly on the old image for most of an hour. A light/dark pair (two different URIs) was not affected.

User decision (2026-12-06): keep the fade-start rule and shorten the fades.
- `data/backgrounds/andromeda/andromeda-prism-ember.xml`: each `<transition>` lasts **60 s** (was 3600 s);
  each following `<static>` grows by 3540 s (17940, 21540, 14340, 32340) so the day stays 86400 s and fades
  still start at 06:00, 11:00, 17:00 and 21:00 local time.
- GNOME Shell 51 schedules the next slideshow redraw 1/63.75 of the sampled slide's duration later (at least
  1 s, `background.js` `_queueUpdateAnimation`). A 5-hour still image wakes it every ~4.7 min, so it could skip a
  60 s fade and jump to the new image minutes late (Codex review). Each still image therefore ends in two
  same-image pieces, **600 s then 60 s** (main pieces 17280, 20880, 13680, 31680 s): the redraws tighten to
  ~9 s and then 1 s, so GNOME samples every fade within a second of its start, also on clock-change days.
  Andromeda ignores the pieces (`nextChange` skips same-image boundaries).
- No extension code changes: `wallpaper-calendar.py` takes durations from the template, and every Andromeda
  consumer already uses the fade's target.
- GNOME keeps the calendar it parsed at sign-in, so the new fades show after the package update and a log out.
- Check: `gjs -m tools/wallpaper-slides-test.js` (fades end one minute after each start, across DST; a replay
  of GNOME's redraw timer from 28 points in the previous image reaches each fade within 1 s).

## Rev (2026-12-06 b) — Painted wallpaper copies crossfade with the desktop

Bug (user, 2026-12-06 21:05, laptop): at the 21:00 fade the overview showed Prism dark at once while the desktop
still showed Ember dark. The laptop's wallpaper was an older user copy with 1-hour fades (repointed to the stock
XML the same evening), but any slideshow with long fades (Fedora's, GNOME's own, a user's) shows the same split:
the wallpaper blur paints the fade's `to` image from its first second while GNOME draws an hour-long crossfade.

User decision (2026-12-06): painted copies of the wallpaper follow GNOME's crossfade; everything else keeps the
fade-start rule.
- **Changes:** the wallpaper blur (`lib/wallpaperBlur.js`: Overview desks backdrop, lock curtain, bouncer card
  and prompt, login scrim). During a slideshow transition whose `from` and `to` images differ, it paints the
  blurred `from` image with the blurred `to` image over it at the transition's `progress` (from `slideAt`, linear
  like GnomeBG), i.e. `from × (1 − progress) + to × progress`, the blend GNOME's `set_blend_textures` draws.
  Outside a transition, or when both files are the same, it paints the one image as now.
- **Unchanged (fade-start rule):** dynamic color seed, dark theme, lock clock colors, top bar hints (spec 71),
  and `resolveWallpaper()`. The Definitions' "every consumer" now reads "every consumer except painted copies".
- **Cadence:** the blend follows GNOME's own redraw step, never a per-frame tick. While a blend is shown, one
  GLib timeout per cache re-samples `progress` every `max(1 s, transitionDuration / 63.75)` (stock
  `background.js` `_queueUpdateAnimation`, `ANIMATION_OPACITY_STEP_INCREMENT` 4) and redraws the clients; the
  first sample after the transition's end drops the `from` layer and goes back to the boundary timer. No timer
  runs outside a transition. Suspend/resume and settings changes re-sample as the boundary timer does.
  A step only changes the mix and queues a redraw: both blurred textures are prepared once per transition
  (two cache entries per monitor and strength, one per file), never re-blurred per step.
- **Stock slideshow:** progress comes from the schedule paired with GNOME's loaded animation
  (`loadSlideshow`, unchanged), so the 60 s stock fades blend too.
- **With a client's own crossfade** (login scrim `setSources`/`mix`, greeter only): the device source draws as
  the `from`/`to` pair in its place. Exact when the device is the opaque base; while a client fades to or from
  the device, `from` draws at the role's mix and `to` at mix × progress (approximation accepted: the greeter's
  wallpaper is an exported still, and the client fade lasts a fraction of a second).
- **describe():** the device input gains `from` (Gio.File or null), `progress` and `transitionEnd` (unix s);
  `identity` covers both files so a changed `from` file re-prepares. Cache keys stay per file, so the `to` entry
  is the one reused when the blend ends (no re-blur at the fade's end).

### Check
- `gjs -m tools/wallpaper-blur-test.js`: a slideshow mid-transition yields two prepared entries per monitor and
  a progress matching `slideAt`; a step re-samples without preparing again; the step interval follows the
  formula (1 h fade → 56.47 s, 60 s fade → 1 s); after the transition's end a single entry remains and the step
  timer is gone; no timer during a static slide; `disable()` removes every source.
- Probe `wallpaperBlurProbe`: add a 120 s light→dark transition that is in progress at enable; the blur reports
  both files and a progress within one step of `slideAt`, and a later step reports a larger progress with no new
  preparation; no JS ERROR or CRITICAL. Scale 1 and 1.667.

## Rev (2026-12-10) — The picker tiles show the whole day
User, on the desktop menu's wallpaper tile: "is there any way we can fix this where time of day is obvious", then picked day
slices and "this should probably be in the wallpaper picker in gnome control center as well". Two causes: the tile kept the
image from the first time the menu loaded it, for the whole session (at 21:23 it still showed the evening), and one image never
says that the wallpaper changes.

**The tile.** `data/backgrounds/andromeda/andromeda-outline-day.jxl` (1024x768, already in the tree): morning, afternoon, evening and
night as four diagonal slices of the same composition. Drawn by AndromedaOS `generated-source/outline_day_tile.py`.

**How both pickers get it.** A GNOME slideshow may list several `<size width height>` images in one `<file>`. GnomeBG takes
the closest aspect ratio among those at least as large as the request. GNOME Settings' tile asks for 4:3, 144x108 times the GTK scale.
In `andromeda-outline.xml` every `<static>` has:

```xml
<file><size width="32000" height="20000">…/prism-beta-outline-dark.jxl</size><size width="288" height="216">…/andromeda-outline-day.jxl</size></file>
```

- The numbers only steer the choice. 32000x20000 is larger than any monitor, so the desktop, lock and login screens always get
  the full image, portrait and 8K included. 288x216 covers tiles up to 2x. Settings' Style previews ask for 256x192 times the
  scale, so at 1x they show the slices too; accepted.
- The full image is listed first: `parseSlideshow()` reads the first size, so accent, theme, lock and blur don't change.
- Transitions keep plain paths; during a one-minute fade a tile may show a full image. This keeps the calendar smaller (0.9 to
  about 1.5 MB, about 10 ms more to load).
- `packaging/wallpaper-calendar.py` accepts a `<file>`, `<from>` or `<to>` that holds sizes: every size needs an absolute path.
- The tile is installed and packaged next to the four images.

**Desktop menu** (`features/desktopMenu.js`): a slideshow's thumbnail is asked for at the tile's own size
(`CAROUSEL.large` by three quarters of it), not the monitor's, so Outline gives its slices with no special case. A slideshow
without sizes shows its current image, and each opening of the menu checks that image again: when it has changed since the tile
was drawn, the row is rebuilt. The loaded slideshow is kept, so a check reads no file;
a wallpaper change checks the file again and rereads it only if it changed (spec 23, 2026-12-12). During a fade the image is the incoming one.

**The check.** On the current wallpaper's tile the check covered the middle of the picture. It becomes 24 dp (icon 16 dp) in the tile's top end
corner, 8 dp from both edges, mirrored in RTL. Colors and the fade on narrow items stay.

Tests: `tools/wallpaper-slides-test.js` (the compiled Outline gives the tile at 144x108 and 288x216 and the phase's image at
1920x1080, 2560x1600, 1080x1920, 2160x3840 and 7680x4320; `parseSlideshow()` gives the phase's image), `tools/package-test.sh`
(the tile is installed, every size path exists), `tools/desktop-test.js` (the size asked for; a changed slide rebuilds the row
on the next opening; an unchanged one doesn't), and the desktop menu probe (the check's place).
