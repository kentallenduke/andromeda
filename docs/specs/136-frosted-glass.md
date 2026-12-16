# 136 — Frosted glass

User (2026-12-15): "let's add a disabled-by-default switch to turn back on frosted glass". After two rounds of mockups the user chose
**Balanced clear**: "Agreed, lets do balance clear. If someone has blur my shell, let them know about this toggle".

Mockup: https://claude.ai/artifact/6BfoQd8WRPzJXgJwEpoM9R (look: Balanced, glass: Clear, taskbar: glass).

Popup blur existed before and was removed by spec 30 Rev 8 (commit `0fde6cab3`). It comes back as a choice. With the switch off,
nothing changes from today: no effect, no actor, no stylesheet, no signal handler and no extra work on any surface. The generated
Dynamic Color sheet always carries the gray-text rules for glass; without the glass class they match nothing.

## The switch
- Key `frosted-glass-enabled`, type `b`, default `false`, summary "Frosted glass on menus, panels and the taskbar".
  `popup-blur-enabled` keeps its meaning (lock screen, login screen, overview) and isn't touched.
- Row on **Appearance**, in a group of its own without a title, right after the Dark theme group, with `_switch()`: title "Frosted glass",
  subtitle "Menus, panels and the taskbar blur what's behind them".
- `lib/settingsIndex.js`: id `frosted-glass`, page `appearance`, `kind: 'switch'`, same texts; keywords `blur`, `transparent`,
  `translucent`, `glass`, `blur my shell`.
- Reset all settings resets it like any other row.
- It takes effect at once, also while a menu, the drawer or a banner is open. Nothing needs a sign-out.

## Blur my Shell
The extension guard keeps Blur my Shell off (spec 77). People who have it are told about this switch.

- `BLOCKED_EXTENSIONS['blur-my-shell@aunetx']` gains
  `hint: {key: 'frosted-glass-enabled', text: 'For blurred menus, panels and a blurred taskbar, turn on Frosted glass in Andromeda settings.'}`.
- `_blockedNotice()`: when the body isn't supplied, the entry has a `hint` and its key is `false`, append a space and `hint.text`, and use
  the hint's `SETTINGS_INDEX` row as the notice's row when `guardPreferences()` gave none. That adds the existing **Open Settings** button,
  which opens the Appearance page at the row. With the switch already on, the notice is exactly today's.
  The full text: "Andromeda already has its own look for the top bar, overview and lock screen, so Blur my Shell stays off. For blurred
  menus, panels and a blurred taskbar, turn on Frosted glass in Andromeda settings."
- **People whose Blur my Shell was turned off earlier** get one notice of their own. After the guard is enabled, await
  `Main.extensionManager._initializationPromise` (as `_restoreTilingAssistant()` does, with the same generation check). If
  `lookup('blur-my-shell@aunetx')` finds it and the list `extension-warnings-shown` doesn't hold the entry `frosted-glass-hint`:
  - switch off: post title "Frosted glass is here", body "You have Blur my Shell. Andromeda can now blur menus, panels and the taskbar
    itself. Turn on Frosted glass in Andromeda settings.", with the same Open Settings button, normal urgency;
  - switch on: post nothing.
  - Either way add `frosted-glass-hint` to the list, so it is shown once per user. The uuid itself isn't used for this: people who saw the
    old "hasn't been tested" warning already have it in the list.
- Posting a blocked notice that carried the hint adds `frosted-glass-hint` too, so nobody gets both. The two checks run in either order
  within one start, so the one-time notice must also be skipped when a blocked notice for Blur my Shell is queued or was just posted.
- A guard rebase (disable and enable within seconds) must not show it twice, and must not lose it. It uses the existing
  `_rememberNotice()` / `noticesToRepost` path.
- The guard runs only where it runs today; nothing on the lock or login screen.
- The one-time notice isn't posted or recorded while the screen is locked. The next start shows it.
- Known limits: a screen that locks in the moment between queuing and posting can still use up the notice; two guard rebases within seconds can lose an unread notice, or show it next to a blocked notice that carries the hint; a guard rebase within seconds of dismissing the notice can show it once more.
- `tools/extension-guard-test.js` covers: the notice with the switch off and on; the one-time notice when Blur my Shell is installed but
  off; not shown a second time; not shown when it isn't installed; not shown after a blocked notice with the hint; the uuid already in
  `extension-warnings-shown`; the button opens `appearance/frosted-glass`.

## Look (Balanced clear)
Draw order inside one masked draw: blurred backdrop, luminance curve, tint, edge.

| Value | Light | Dark |
|---|---|---|
| Tint: the surface's own color at alpha | 0.58 | 0.52 |
| Edge: 1 logical px inside the rounded shape, white at alpha | 0.42 | 0.16 |

- Blur sigma 36 logical px, times the view scale.
- Curve on the blurred backdrop, 0-255, with `L = .2126R + .7152G + .0722B`, all in the encoded sRGB values:
  - dark: if `L > 90`, `n = 90 + 60 * (1 - exp(-(L - 90) / 60))`, `rgb *= n / L`
  - light: if `L < 140`, `n = 140 - 50 * (1 - exp(-(140 - L) / 50))`, `rgb += (255 - rgb) * (n - L) / (255 - L)`
- Light or dark follows the luminance of the surface's own color, not the global theme.
- The taskbar has no edge. Every other surface has one.
- Tiles, cards, buttons and list rows inside a surface stay exactly as opaque as today.
- The soft shadow keeps its values and becomes a ring (`hasBlur()` in `lib/softShadow.js`), so it doesn't show through.
- Gray text: while glass is drawn, `ink.textVariant` in `features/dynamicColor.js` is mixed 70% of the way from its usual color toward
  `ink.text`. Over the worst of six test wallpapers the usual gray reached only 3.3:1. With Dynamic Color off, `frosted-glass.css` carries the
  same mix of the static colors (#DADADA dark, #2B2B2B light), scoped to the `andromeda-static-dark` and `-light` classes.

## Surfaces
Plain and grouped popup menus, the window menu, app menus, the two-card desktop menu; every top bar panel (Quick Settings and its detail
pages, calendar, notifications, clipboard, Stash, Focus, overflow, tray, keyboard); the taskbar's desk menu; heads-up banners; the volume and
brightness pop-ups; the app drawer; the taskbar. User session only.

They stay solid, with today's exact colors, when any of these is true:
- Power Saver is on (`lib/powerSaver.js`), or Shell's high contrast setting is on (`St.Settings` `high-contrast`).
- The taskbar only, while the overview is closed: on that bar's monitor and the active desk, a window that isn't minimized is maximized,
  or tiled windows fill the screen together (user, 2026-12-15): a half or two quarters on each side with no strip of desktop between them.
  A window keeps its tile while the divider resizes it, so the bar doesn't flicker. One tiled window with the desktop beside it keeps
  the glass. With Andromeda's tiling off, Mutter's own side-by-side pair (`get_tile_match()`) counts.
- There is no valid backdrop yet, or the view doesn't blend in sRGB primaries with gamma 2.2 (Mutter does on normal
  and HDR monitors, not with the native wide-gamut color mode). A failure must look like today's solid surface, never see-through.

Not covered: the Phone Link, Quick Share and update panels, which aren't menus, cards in the notification list, menus added by other extensions, the keyboard accent popup, tooltips, window previews, Glint and
Quick Insert, and the media pill, whose whole card is album art. Those keep today's look.

## How it is drawn
New `lib/glass.js` (effect, capture, pool) and `features/frostedGlass.js` (registry, sheet, conditions; in `FEATURES` with modes `['user']`).
The old `lib/roundedBlur.js` is the starting point: `git show 0fde6cab3^:lib/roundedBlur.js`.

### Host and sources
The effect sits on the surface's **host**, the nearest ancestor outside every cached offscreen, as its first effect. The **sources** are the
card actors whose rectangle, corner radius, opacity and color it reads at paint time. Never put it on an actor that has RevealClip,
DrawerSurface or MenuSectionClip: Mutter marks every other effect on an actor dirty when one is repainted, and an offscreen keeps its
texture when only something below it changed, which is why a video behind the November blur never moved.

| Surface | Host | Sources |
|---|---|---|
| Plain menus and panels | `menu._boxPointer` | `menu.box` |
| Grouped app menus | `menu.actor` | the backings in `lib/groupedMenu.js` |
| Desktop menu | `menu.actor` | `surface.main`, `surface.home` in `features/desktopMenu.js` |
| OSD | `Osd.actor` | itself |
| Banner | `Main.messageTray._bannerBin` | the banner |
| Drawer | `_sheetMotion` | `_panel` |
| Taskbar | `_background` | `_surface` |

- Quick Settings detail pages have no fill of their own: they sit on the panel's glass. Their gray text gets the stronger color too, and the 75% subtitles are fully opaque on glass.
- A BoxPointer always paints offscreen. While glass is on, its `offscreen_redirect` is 0 and the effects are [glass, flatten], where flatten is
  an empty `Clutter.OffscreenEffect` subclass like `SoftShadowFlatten`. The previous redirect value is saved and restored, not assumed.
- On the OSD, where host and source are one actor, the soft shadow is re-added after the glass so it isn't captured.
- `ShadeReveal` pushes its rectangle, radius and opacity to the glass wherever it calls `_shadow?.setReveal`, an empty one in `_prepare`, and
  null in `_finish`. `_applyRevealStyle()` is skipped for glass content. The drawer pushes opacity 0 and 1 around its warm paint.

### The fill
- The glass paints the tint. The surface's own fill is hidden by a sheet with one rule, `.andromeda-glass { background-color: transparent
  !important; }`, which the feature loads when glass turns on and unloads when it turns off. `hasBlur()` also tests this class.
- The class is added when the surface is registered and stays while it is closed. Adding it restyles the whole menu, which cost two slow
  frames in the first opening. Until there is a backdrop the glass paints the same solid color itself.
- The tint is the color the source would have without the class, read from a theme node built without it, recomputed on the source's
  `style-changed`. That follows theme and wallpaper changes while a menu is open. If that can't work, export the role colors from
  `features/dynamicColor.js` instead.

### Capture and redraw
- Keep from the old effect: damaged rectangles only, blitted into a persistent capture; the fractional-scale inset; state per view, dropped on
  the view's `destroy`; the dual Kawase passes with shared snippets and the valid-extent clamp; the margin; the warm-up from idle.
- The capture covers the sources' settled stage rectangle plus the margin. It ignores the host's own animation transform (and, for the
  taskbar, the bar's). Reveals, menu scale, the drawer slide and auto-hide never change its key.
- Refill with `Main.uiGroup.queue_redraw_with_clip(captureRect)`; on the stage itself Mutter drops it. Never call `global.stage.queue_redraw()` or queue a redraw on the host.
- When a paint copied nothing, skip the blur passes and draw the last result.
- Take view, framebuffer and scale from the tracker in `lib/softShadow.js`; test `paintsRedirected(host)` before asking the paint context for
  its framebuffer (GJS keeps a wrapped framebuffer alive until collection). Cache the paint nodes per view and mask key.
- Capture sizes are rounded up to 64 px. When a host unmaps, its textures go to a pool that keeps one idle chain; disabling drops all.
- Screenshots and clone paints don't capture. They draw the last blurred result, or solid when there is none.
- It never calls `disable_unredirect()` and never captures on a monitor in fullscreen. An effect on a hidden surface there costs nothing.

### Switching
`features/frostedGlass.js` listens for its key. With the key off it has only that one handler, and features register a closure that names their
hosts and sources, which costs nothing until it is called. "On" also needs Power Saver and high contrast off. A change applies to everything
that is open: class, effect and redirect per surface, then one clipped redraw.

## Budget
- An open panel with nothing moving behind it repaints nothing. A video behind it costs the copy, the passes and one draw; the panel's own content
  isn't rendered again.
- Opening a panel adds at most one frame over 33 ms compared with the switch off. No texture growth over ten open and close cycles.

## Build order
1. `lib/glass.js`, the feature, plain menus, panels, OSD, the reveal and the gray text.
2. Grouped menus, desktop menu, Quick Settings detail pages, banners.
3. Drawer, then the taskbar with the maximized and tiled rule (`_trackWindows()` also for an always-shown bar, only while glass is on).

## Checks
Probe steps `frostedGlass*`, in `tools/probe/coverage.json` with the feature files:
1. Quick Settings over a window split red and blue: a pixel 60 px inside is a blend, with no step along the line, at scales 1, 1.667 and 2.
2. Glass counters stay 0 over 2 s idle. With a window behind flashing at 10 Hz, the passes run and the content isn't rendered again.
3. Off: no effect, class or sheet, the BoxPointer redirect is stock's, and the screenshot equals the baseline; also after on and off with a panel open.
4. During a reveal the mask rectangle equals RevealClip's on every frame. Frame and texture budgets above.
5. An app menu over the open drawer has no see-through pixel.
6. Taskbar: maximize gives exactly today's color, unmaximize and a desk switch give glass, auto-hide never shows a see-through frame.
7. Dark to light with the calendar open: tint and edge follow.
8. A screenshot with Quick Settings open matches the screen.

## Known limits
- If drawing the glass ever fails, the surface can be see-through for one frame before its solid color is back.
- Something that changes beside a surface but not under it shows in the blur at the next repaint under the surface.
- With one monitor above the other, the upper one's auto-hiding bottom taskbar can slide over the lower one without its fill until the slide ends.
- A menu that another extension puts in place of a stock panel button's own menu (`setMenu()`) can still get glass.
