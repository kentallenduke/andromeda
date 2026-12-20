# 71 Stronger top bar scrim over busy wallpapers

User request (2026-11-18): on busy wallpapers (the star trails one,
`startrails-la-silla-babak-tafreshi-eso.jpg`), the white top bar text (clock, date, weather, the
desk label) gets lost in the streaks. Make the dark gradient at the top stronger there.

## Today

`features/statusBarFeature.js` paints Launcher3's SysUiScrim behind the transparent top bar on the
primary monitor: 70 dp tall, `#222222` at alpha 0x3D (24%) at the top, 0x0A at 70%, 0 at the
bottom. It hides (opacity 0) when the bar region of the wallpaper supports dark text. Workspace
switch animations get copies of it (`_coverWorkspaceSwitch`). Everything else stays as it is.

## Googlebook behavior (2026-11-18)

Googlebook has no busy-wallpaper handling; this spec goes beyond it.
- The fixed scrim is 70 dp tall with `#222222` paint and a dithered alpha mask
  (0x3D → 0x0A at 0.7 → 0). It draws when the top inset is positive and the wallpaper
  needs light text. It fades in over 600 ms after the screen turns on.
  [AOSP Launcher3 `SysUiScrim.java`](https://android.googlesource.com/platform/packages/apps/Launcher3/+/ce03c9972b/src/com/android/launcher3/graphics/SysUiScrim.java)
- The bar samples the wallpaper under the clock and the icons separately. It considers
  median luma below 0.5 dark and re-evaluates when the median moves by more than 0.05.
  That picks each side's icon tint while the scrim stays fixed. On star trails the median
  stays dark, so the text stays white.
- The bar becomes opaque dark when a task is maximized or windows tile both halves (our
  "window touches the bar" state).

## Busy detection

Add `wallpaperBusy(pixbuf)` to `features/statusBar.js`, next to `supportsDarkText`, and use the
same downscale (area at most `MAX_BITMAP_SIZE`², bilinear) and the same `LINEAR` luminance.
Busyness is the mean absolute luminance difference between horizontally adjacent pixels of that
downscaled bitmap (pixels with alpha 0 are skipped, as in `supportsDarkText`). The wallpaper is busy
when that mean is at least `BUSY_TEXTURE = 0.03`. Share the downscale helper rather than copying it.

Measured on the bar region (2560x1600 zoom, 36 dp bar → a 944x13 sample) of the wallpapers on this
machine: star trails La Silla 0.091, forest sunbeams 0.054; every other one 0.017 or less (plain
colors and patterns 0.000-0.001, Milky Way 0.004-0.008, a city-light photo 0.017). So 0.03 picks
the photos with fine bright detail and leaves smooth and dark ones on today's scrim.

`StatusBarFeature._loadWallpaper` computes it on the same bar region it already passes to
`supportsDarkText` (one `_barRegion` call, both checks on its result). Plain colors and the
fallback paths (slideshow `.xml`, no URI, errors) are never busy.

## Strong scrim

When the wallpaper is busy and the bar does not use dark text, the scrim uses:
- Height 96 dp (`STRONG_SCRIM_HEIGHT`, times `scale_factor` like today's height).
- Color black (`#000000`).
- Alpha `0.55 × (1 − smoothstep(0.25, 1, t))` where `t` is 0 at the top and 1 at the bottom:
  full 55% over the top quarter (the 36 dp bar text sits there or just below), then an S-curve to
  0. Draw it with enough Cairo color stops (16 or more, evenly spaced) that there is no visible
  band where linear pieces meet.

Not busy: today's 70 dp `#222222` SysUiScrim, unchanged. Dark text: scrim hidden, unchanged. The
opaque-bar state (a window touches the bar) is unchanged here; see Rev 2.

Switching between the two:
- The main scrim and any live workspace-switch scrims take the new height and repaint
  (`queue_repaint`) when busyness changes; `_placeScrim` uses the current height.
- No crossfade between the two gradients is needed; a wallpaper change already repaints the
  background.
- `_repaintScrim` reads the current mode from the feature, so new switch scrims match.

## Scale and lifecycle
- Height in logical px times `scale_factor`; the gradient is drawn from the surface size, so it
  holds at 1, 1.667 and 2. Round the height to whole px.
- No new signals or sources. `disable()` already nulls fields; make sure any new field is reset
  there.
- No settings key or prefs row (always on, like the scrim itself).

## Tests
- `tools/status-bar-test.js`: a flat pixbuf and a smooth horizontal gradient are not busy; a
  pixbuf of alternating 1-px dark and bright vertical stripes is; an RGBA pixbuf whose bright stripes
  are alpha 0 is not. Keep the existing assertions passing.
- Run: `GI_TYPELIB_PATH=/usr/lib64/mutter-51 LD_LIBRARY_PATH=/usr/lib64/mutter-51 gjs -m tools/status-bar-test.js`.

## Rev 2: no gradient below a black bar (v54, user 2026-12-17)
With one window tiled to a half, the bar turns black but the gradient still showed below it over the free half of the wallpaper.
- The gradient is hidden whenever the bar is black, on both busy and calm wallpapers. It fades with the bar's fill (200 ms, accelerate out,
  decelerate in) and snaps whenever the fill snaps: fullscreen, an unmapped bar, animations off or reduced motion.
- Desk-switch copies stay bound to the live gradient, so it always changes together with the fill.
- Probe step `barScrimOpaque`.
- **Known limit:** on a touchpad desk swipe the fill and the gradient both change when the swipe lands, because the active desk does.
- **Known limit:** the gradient starts its fade up to 100 ms before the fill, which waits for the bar's next paint, and an action reversed
  within those 200 ms gives the two slightly different timing.
