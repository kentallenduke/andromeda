# 115 Lock screen clock styles

Status: spec (2026-12-06), for Beta 7. User decisions 2026-12-06: Adwaita faces plus two bundled OFL
fonts; Color and Size options as on Android; the lock screen only (the login screen keeps the default
clock). Lock-screen shortcuts were declined, and lock-screen widgets are not part of this spec.

**Rev 1 (2026-12-16, user: "remove small clock at the top left feature"):** the Small size is gone, and with
only Large left so is the Size section: no `lock-clock-size` key, no Large/Small rows on Lock & Login, no
search entries. Every face uses its Large size and placement. Someone who had picked Small gets the Large clock
after the update; the leftover dconf value is ignored. The size parts below are history.

Reference: Googlebook ships Android's clock picker (`WallpaperPickerGoogleRelease`) and seven face
plugins (`SystemUIClocks-BigNum/Calligraphy/Growth/Inflate/Metro/NumOverlap/Weather`), next to the default
`DIGITAL_CLOCK_FLEX`. Those faces depend on Google fonts and artwork we can't ship (Google Sans Flex,
RotationGX, InflateVF, FrameWeatherVF, growth.ttf, BigNum vector drawables). Andromeda's faces are
original designs; they borrow only the ideas (thin/heavy weight, overlapping rows, analog, weather,
script, puffy). We take these values from the picker's resources:

| Android value | Value |
|---|---|
| `clock_color_ids` | GRAY RED ORANGE YELLOW GREEN BLUE INDIGO VIOLET TEAL |
| `clock_colors` (seeds) | #b9b9b9 #ffa3a7 #f7ac69 #ffc951 #88d86a #8ec8ff #b9aaff #f6a2ff #40d9cf |
| `clock_color_tone_min` | 0 20 20 50 20 20 10 20 20 |
| `clock_color_tone_max` | 100 95 95 95 99 95 95 97 99 |
| Strings | "Clock color", "Match the wallpaper theme or choose your own color", "Size", "Large" |

## Parts and commits

- **Part A** (one commit): keys, fonts, faces, Color and Size on the lock screen, probe step. Then the
  manager takes probe shots of every face (s1, s1667, s2, Large Text, light and dark wallpaper) for the
  user to review **before** Part B starts.
- **Part B** (one commit): the picker in preferences (Lock & Login page).

## Part A: lock screen

### Keys (`schemas/org.gnome.shell.extensions.andromeda.gschema.xml`, next to `lock-screen-enabled`)

| Key | Type | Default | Values |
|---|---|---|---|
| `lock-clock-face` | s | `'default'` | `default thin heavy overlap line mono analog weather script bubble` |
| `lock-clock-color` | s | `'auto'` | `auto gray red orange yellow green blue indigo violet teal` |
| `lock-clock-tone` | i | `75` | range 0..100 (slider position, not a tone) |
| `lock-clock-size` (removed in Rev 1) | s | `'large'` | `large small` |

Use `<choices>` for the string keys and `<range min="0" max="100"/>` for the tone. An unknown value read at
runtime falls back to the default. No new feature toggle; the keys belong to `lock-screen-enabled`.

### Fonts (`fonts/`)

- `fonts/Caveat-VF.ttf` from google/fonts `ofl/caveat/Caveat[wght].ttf`, and `fonts/Fredoka-VF.ttf` from
  `ofl/fredoka/Fredoka[wdth,wght].ttf` (downloaded from google/fonts main on 2026-12-06 and committed with this
  spec; both are SIL OFL 1.1; don't replace them). Add `fonts/OFL-Caveat.txt` and `fonts/OFL-Fredoka.txt`
  (each family's `OFL.txt`) and two rows to NOTICE.md "Third-party components".
- Add `fonts/` to the extension package (check `tools/package-test.sh` and the packaging list it tests).
- New `lib/clockFonts.js`: `ensureClockFonts(extensionPath, fontMap)` calls
  `fontMap.add_font_file(path)` (Pango ≥ 1.56; Fedora 45 has 1.58) for both files, once per font map
  (a module-level `WeakSet` of maps). In the Shell, the font map is Clutter's
  (`global.stage.get_context().get_pango_fontmap()`; verify the name on GNOME 51 before using it).
  Load the fonts only when `script` or `bubble` is first shown, never at enable(). A font map can't
  unregister a file, so the fonts stay loaded until logout. This is the one documented exception to
  "disable() undoes enable()": put that sentence in a comment.
- If `add_font_file` is missing or throws, log once and draw the face in Adwaita Sans at the same weight.

### Faces (`lib/lockClockFaces.js`, new; `lib/lockCurtain.js` uses it)

`clock.large` stays the container the lock transitions move and fade (`curtainProgress`, the clock lift,
the 48 dp bouncer slide); the face is built inside it, above the date row. `fs` is the large font size
`sizeCurtain` already computes: `round(min(monitorHeight / scale, 960) * 0.165)` logical px. Every face
keeps tabular digits (`font-feature-settings: "tnum"`) where the font has them, and the ink-centered
rows of `ClockRowsLayout`. Text faces are St.Labels with inline `set_style()` (logical px; St scales
them). Times come from `syncCurtainClock`: hours `%I`/`%H` and minutes `%M`, following `clock-format`;
one-line faces show `%-l:%M` or `%H:%M` with no AM/PM.

| id | Name | Font, weight | Layout | Size |
|---|---|---|---|---|
| `default` | Default | Adwaita Sans 400 | hours over minutes, gap 0.14 × ink height (today's clock) | fs |
| `thin` | Thin | Adwaita Sans 200 | hours over minutes, gap 0.14 | fs |
| `heavy` | Heavy | Adwaita Sans 900 | hours over minutes, gap 0.04 | fs |
| `overlap` | Overlap | Adwaita Sans 700 | hours over minutes; minutes drawn above the hours and moved up by 0.28 × ink height, shifted right by 0.18 × the hours' ink width (start-side mirrored in RTL); hours in ink 1, minutes in ink 2 | fs |
| `line` | One line | Adwaita Sans 300 | `7:30` in one row | round(fs × 0.62) |
| `mono` | Mono | Adwaita Mono 400 | hours over minutes, gap 0.14 | round(fs × 0.9) |
| `analog` | Analog | none | the desktop clock widget's `scallop` dial, hour and minute hands only (no second hand, no date ring) | diameter round(fs × 1.7) |
| `weather` | Weather | Adwaita Sans 300 | row 1: weather icon (size round(fs × 0.42)) + temperature (`font-size` round(fs × 0.42)), 0.12 × fs apart; row 2: `7:30`, round(fs × 0.62); rows 0.10 × fs apart. With no weather it draws exactly like `line` | see layout |
| `script` | Script | Caveat 700 | `7:30` in one row | round(fs × 0.8) |
| `bubble` | Bubble | Fredoka 600 (default width) | hours over minutes, gap 0.06 | round(fs × 0.95) |

Details:
- **Overlap** needs its own layout manager (subclass or option of `ClockRowsLayout`): never negative CSS
  margins (AGENTS.md). Its preferred size is the union of both rows' ink boxes.
- **Analog**: move the dial path (`lobedDial`, `LOBED_DIALS`) and the hour/minute `capsule` drawing for
  `scallop` out of `ClockWidget._paint` into an exported `paintAnalogHands(cr, face, diameter, hour,
  minute, colors)` in `lib/widgets/clock.js`; the widget calls it, so its look stays pixel-identical (its
  existing tests must still pass unchanged). The lock face is an `St.DrawingArea` sized from JS ×
  `scale_factor`; dial fill = ink 1 at 16% alpha, hour hand = ink 1, minute hand = ink 2. It repaints only
  on the minute (`syncCurtainClock`), never per second.
- **Weather** reuses the lock screen's `WeatherBadge` data (`this._weather`): icon name and temperature
  text, the same source the date row's weather uses. The date row keeps its weather too.
- Every face sets `clock.large.accessible_name` as today (time, date, weather).
- Sizes come from `fs`, which already follows the monitor; Large Text changes only the date row (it
  scales text; the clock digits are sized from the screen, as today).

### Color

Two inks per face: ink 1 (digits, hour hand) and ink 2 (Overlap minutes, analog minute hand).
- `auto`: today's colors. Ink 1 = primary tone 90 over a dark wallpaper, secondary tone 40 over a light
  one (the `chromeos-lock-light` class, judged by the existing sample). Ink 2 = the same palette at
  tone 65 in both cases. dynamicColor's two `.chromeos-lock-clock` rules stay; add matching rules for ink 2
  (`.chromeos-lock-clock-ink2`, tones above).
- Named color: build a `TonalPalette` from the seed in the table with `lib/material-color-utilities`.
  tone t = round(min + (max − min) × `lock-clock-tone` / 100). Ink 1 = tone t, ink 2 = tone t − 25 if
  t > 50, else t + 25 (clamped 0..100). The colors don't flip over light wallpapers (Android doesn't
  either). Apply them as inline `color:` styles (St.Label) or the paint colors (analog), so no theme rebuild
  runs.

### Size (Small removed in Rev 1; `large` is the only behavior)

- `large`: today's behavior: the clock centered, or in the start half beside notifications and media
  (`allocateCurtain`'s `shift`).
- `small`: the face at round(size × 0.36) of its large size (analog: diameter × 0.36), with the date row
  under it and aligned to the start edge. It sits at x = 48 dp from the start edge (mirrored in RTL),
  y = `top + 28 dp` (the `CLOCK_PADDING` line), whether or not notifications show. `shift` is ignored.
  It scales down (never up) to end 28 dp before the notification column, so on narrow portrait
  screens it can be a little smaller while notifications show (review 2026-12-06: kept on purpose).
  Notifications keep their own placement.
- All positions and sizes are rounded to whole px and multiplied by `scale_factor` where set from JS.

### Hooks

- `features/lockScreen.js`: connect the four keys with `connectObject` (disconnected in its teardown).
  A change while the lock screen is up rebuilds the face inside `clock.large` on a `Meta.later` (never in
  allocation or in a map/unmap handler) and re-syncs the time and inks.
- The login screen (`SESSION_MODE=gdm`, `features/loginScreen.js`) uses `createCurtain` too and must
  stay `default`: the face code takes the face id as an argument; only `lockScreen.js` reads the keys.
- The fullscreen guard is unaffected (the lock screen is already above everything).

### Tests and probe (Part A)

- Unit: `tools/lock-clock-faces-test.js`: key parsing and fallbacks; the tone math for every color at
  slider 0, 75 and 100 (gray at 0 → tone 0; yellow at 0 → 50); ink 2 rule; `line`
  fallback for `weather`; RTL mirroring of `overlap`.
- Probe step `lockClockFaces` in `tools/probe/coverage.json` (same globs as `lock`, plus
  `lib/lockClockFaces.js`, `lib/clockFonts.js`, `lib/widgets/clock.js`): lock, then for each face
  set the key through the probe's private settings backend (never `gsettings`), wait one `Meta.later`,
  and record `clock.area` and a shot named `lock-clock-<face>.png` in `PROBE_MODE=shots`. Pass if:
  the area lies inside the monitor's work area; no part of the face overlaps the notification column
  (large + notifications); no CRITICAL/WARNING in the journal slice; the
  `script`/`bubble` shots show the bundled family (the step checks the Pango font description the label
  resolved to: family `Caveat`/`Fredoka`).
- Run at `PROBE_SCALE=1`, `1.6666667` and `2` with `MONITOR=2560x1600`, plus Large Text.

## Part B: picker in preferences (`prefsPages.js`, `_createLockPage`)

A "Clock" group after the "Lock screen" group, sensitive only while `lock-screen-enabled` is on.

- **Style**: an inline `Gtk.FlowBox` in the group (no subpage: the stock prefs window and the Settings
  app push subpages differently), selection mode single, homogeneous, 2..5 columns, 8 px spacing: one tile
  per face, 176 × 110 px, radius 12, the user's current wallpaper (`picture-uri` or `picture-uri-dark` by
  the color scheme; reuse prefsPages' existing async wallpaper loading, never a sync decode) cropped to
  cover, under a black 24% scrim (32% in dark), with the face drawn at the tile's scale in a
  `Gtk.DrawingArea` (Pango/Cairo; time `7:30`, weather `18°` with `weather-few-clouds-symbolic`), using
  the same geometry helpers as `lib/lockClockFaces.js` (export pure ones if needed, no St import). The
  face name under the tile. Prefs loads the bundled fonts into its own font map with `ensureClockFonts`
  (`widget.get_pango_context().get_font_map()`). Selecting a tile writes `lock-clock-face`; keyboard
  focus and Enter/Space select too; accessible name = the face name.
- **Color** row: title "Clock color", subtitle "Match the wallpaper theme or choose your own color".
  Below it, a row of 10 round toggle chips (36 px, 8 px apart, wrapping): first "Automatic" (a chip split
  into the wallpaper's primary and secondary tone 80, read from the dynamicColor shell manifest seed
  with the same parsing as `readShellSet`, falling back to the accent color), then the nine colors
  (Grey, Red, Orange, Yellow, Green, Blue, Indigo, Violet, Teal; chip fill = the seed). The selected chip
  gets a 2 px ring in the accent color, 3 px outside. Tooltips and accessible names = the color names.
- **Tone** slider (`Gtk.Scale` 0..100, no value text), under the chips, hidden while Automatic is
  selected; it writes `lock-clock-tone` on release, not on every motion step.
- **Size** (removed in Rev 1): two `Adw.ActionRow`s with a shared `Gtk.CheckButton` group: "Large", subtitle "Big clock in the
  middle of the screen, beside notifications when there are any"; "Small", subtitle "Small clock at the top
  left".
- The tile previews use the selected color (Automatic: the manifest tones as on the lock screen; with no
  manifest seed, the lock screen's CSS fallback inks #d8e2ff / #909dc3 and an accent-colored chip) and redraw when the face, color, tone or wallpaper changes.
- GTK rules: classes added with `add_css_class()` after construction; nothing from St/Clutter/Shell.

### Tests (Part B)

- Unit: `tools/prefs-clock-style-test.js`: the group exists on the Lock & Login page; the 10 tiles, 10
  chips and the slider bind to the keys; the slider is hidden for `auto`; the size check buttons round-trip.
- Settings search index: add "Clock style", "Clock color" and the size rows to the settings index that
  `settings-index-test` checks.
- Manager: a nested or real prefs screenshot, light and dark, at scale 1 and 2.
