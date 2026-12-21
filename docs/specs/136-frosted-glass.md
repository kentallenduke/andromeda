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
- **Replaced by the tiles in "Finding it" (2026-12-17):** Row on **Appearance**, in a group of its own without a title, right after the Dark theme group, with `_switch()`: title "Frosted glass",
  subtitle "Menus, panels and the taskbar blur what's behind them".
- `lib/settingsIndex.js`: id `frosted-glass`, page `appearance`, `kind: 'switch'`, same texts; keywords `blur`, `transparent`,
  `translucent`, `glass`, `blur my shell`.
- Reset all settings resets it like any other row.
- It takes effect at once, also while a menu, the drawer or a banner is open. Nothing needs a sign-out.

## Finding it (2026-12-17, for v52)
User: "do you think frosted glass should be enabled by default? If not, how do we make it more discoverable by users?" It stays **off by
default**: Solid is the Googlebook look, glass costs some GPU work, and it is already solid in Power Saver and high contrast. From the
mockups (https://claude.ai/artifact/EGBwvwBkfg7PYE1NyZvQoN) the user chose Setup A with Quick Settings as the picture: "do it for v52".
The key, its default and everything that draws glass stay the same; someone who already turned it on keeps it.

**Pictures.** `data/previews/{settings,setup}-{light,dark}-{solid,glass}.jpg`: the real Quick Settings panel over Prism, drawn with the
Balanced clear values. Settings pictures are 1096x592, setup pictures 906x288 (302:96, the tile's shape). They are in the repo because
they show shipped UI; the wallpapers themselves still don't ship.

**Appearance page** (`lib/prefsSurfacePicker.js`). The first group on the page, "Menus and panels", described as "Frosted glass blurs what's
behind menus, panels and the taskbar. / Everything stays solid while Power Saver is on." (two lines). Two equal tiles, 12 px apart:
**Solid** and **Frosted glass**.
- Tile: grouped `Gtk.ToggleButton`, padding 10/10/8, radius 18; picture 140 px high, cover, radius 10; label 8 px below.
  Checked: 2 px inset accent line on a 12% accent fill.
- Both tiles follow the key (read-only bindings, Solid inverted), so Reset all, setup and other windows move the selection.
  Only a click writes the key; a two-way binding would save `false` again right after Reset all.
- The pictures follow the app's light or dark style at once.
- The tiles sit in an `Adw.PreferencesRow` with title "Frosted glass" and name `frosted-glass`, without the list card behind it. Search and
  `appearance/frosted-glass` (the Blur my Shell notice's **Open Settings**) land on it. The search entry keeps its texts and its switch.

**Setup** (spec 29, "Choose a look"). Under Light / Dark / Auto: the heading "Menus and panels" (14 px, 600), 8 px, then the same two tiles
(gap 12, padding 10, radius 18, picture 96 px high, radius 10). The Light / Dark / Auto pictures go from 112 to 72 px high, so the page
still fits in the 480 px body without scrolling. Solid is selected unless the key is already on.
- A pick writes the key at once, like the Look does. Nothing is added to `setup-choices`: the key is the only state.
- The pictures follow the Light or Dark choice. They are set inline with absolute paths: Dynamic Color loads a copy of `stylesheet.css` from
  its own folder, where a relative `url()` finds nothing.
- The Ready row "Look" says both, for example "Auto · Solid".

**What's New** (spec 113). An item in `lib/whatsNew.js` may have `prefs: '<page>/<row id>'`, which adds an **Open Settings** button that opens
Settings there. It shows only for the newest installed release, never in an update's notes: that setting may not exist yet.
v52 uses it to introduce Frosted glass again, since the v46 entry is gone from the list. The item for the v52 release entry:

    {
        title: 'Choose Solid or Frosted glass',
        subtitle: "Frosted glass blurs what's behind menus, panels and the taskbar. Pick it at the top of Settings > Appearance",
        icon: 'andromeda-palette-symbolic',
        prefs: 'appearance/frosted-glass',
    },

**Checks.** `tools/settings-index-test.js` (group order, both bindings, light and dark pictures, shipped files), `tools/setup-test.js` (selection,
both picks, Ready text), `tools/tips-catalog-test.js` (a `prefs` target exists), probe step `setupFirstRun` (Solid by default, tiles share the
width, the page doesn't scroll, both picks).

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
- Tiles, cards, buttons and list rows inside a surface stay exactly as opaque as today. The textless plates under a collapsed phone
  section are translucent (spec 39 J), so they fade into the glass.
- Selected rows (user, 2026-12-16: "do you think the selection looks a little weird?"; it read as a dark slab on the glass). In the desktop
  menu, app menus, the taskbar's own menu and the window menu, while glass is drawn, a row's fill is a wash over the glass instead of
  `surfaceVariant`, and the arrow buttons (New, Home settings, Shortcuts) stay on the hover wash (they have no pressed color, as before).
  Hover, keyboard focus and arrow buttons: white 10% in dark, black 8% in light. Pressed: white 16%, black 12%. Row shapes, the focus ring,
  the window menu's selected buttons and Empty Trash keep today's look, and with glass off nothing changes. A desktop icon's menu has no
  glass, so its rows stay solid.
- The soft shadow keeps its values and becomes a ring (`hasBlur()` in `lib/softShadow.js`), so it doesn't show through.
- Gray text: while glass is drawn, `ink.textVariant` in `features/dynamicColor.js` is mixed 70% of the way from its usual color toward
  `ink.text`. Over the worst of six test wallpapers the usual gray reached only 3.3:1. With Dynamic Color off, `frosted-glass.css` carries the
  same mix of the static colors (#DADADA dark, #2B2B2B light), scoped to the `andromeda-static-dark` and `-light` classes.

## Surfaces
Plain and grouped popup menus, the window menu, app menus, the two-card desktop menu; every top bar panel (Quick Settings and its detail
pages, calendar, notifications, clipboard, Stash, Focus, overflow, tray, keyboard); the taskbar's desk menu; heads-up banners; the volume and
brightness pop-ups; the app drawer; the taskbar. Everything that shows on the lock screen too (Quick Settings, the volume pop-up) stays glass there (Rev 3).

*Rev 2 (2026-12-16, user reports "Quick insert doesn't have blurUI when blur is turned on", "same with phone link", "also same with
ctrl + alt + arrows", "and window preview's frame"):* also Drop-in (Quick Insert) with its More menu, the Phone Link panel, the desk
switch pop-up (Ctrl+Alt+arrows) and the taskbar's window previews. The desk cards and the window thumbnails inside them stay opaque.

*Rev 3 (2026-12-16, user: "The lock screen also doesn't get frosted blur. Fix this"):* the feature also runs in `unlock-dialog`, so locking no
longer turns the glass off, and the lock screen's notification cards are glass. This reverses 07 Rev 31 while Frosted glass is on; with it off
the cards keep their opaque fill. Media cards stay album art, the password card keeps its wallpaper blur (`popup-blur-enabled`), and the
login screen stays as it is. The gray text mixes 70% from `onSurfaceVariant` toward `onSurface`. A fullscreen window behind the lock screen
doesn't make it solid.

*Rev 4 (2026-12-16, user: "frosted glass should also apply to glint"):* also Glint's hint pill, its prompt card, the suggestion chips and the
setup card. The blur shows Glint's own layers below them: the frozen capture, its dimming, the selection ring and the card's shadow. The chips
keep their border and have no glass edge. Gray text is mixed 70% from `onSurfaceVariant` toward `onSurface`; Glint's neutral theme mixes its own
grays (#D6D6D6 dark, #323232 light). Thumbnails, the checked microphone and the setup card's controls stay opaque.

*Rev 6 (2026-12-17, user: "when frosted glass is turned on, the corners don't change opaque like the taskbar when a window is split" and
"when clicking on the edit quick settings button, the quick settings goes opaque for a second before turning into frosted glass"):*
- The small corner pieces between a tiled window and the taskbar always look like the bar. They copied its own fill, which is transparent on
  glass, so bare wallpaper showed. The taskbar's glass now draws them too (`notches`, from the same capture and in the same tint), reaching
  one logical px under the bar so no seam shows. When the bar turns solid, or glass again, they fade with it.
- Panels (`PANEL_CLASSES`) capture their monitor's height, as banners do. Quick Settings grows for 350 ms into its edit page, and
  each height on the way needed its own capture, so those frames were solid.

*Rev 7 (2026-12-17, the known limit of Rev 6):*
- While desks slide, the corner pieces are copies that move with each desk, above its window. They take the bar's own fill, so on a glass
  taskbar they showed bare wallpaper until the slide ended. The bar's glass now draws those pieces too, at the place where their desk is in
  that frame (`slidingCorners()` in `features/windowTiling.js`, `slidingNotch()` in `lib/taskbarGeometry.js`), from the blur it already has.
- A piece is cut where its bar ends, so it never shows on the next monitor, and left out where a higher window of its desk, or a window shown on all desks, covers it.

*Rev 8 (2026-12-20, user: "there's an oversight with frosted glass where glass doesn't apply to Recent apps via Alt + tab"):* the
Alt+Tab switcher (Quick Switch, `features/quickSwitch.js`) is glass too. Its panel is both host and source and is flattened, like the desk
switch pop-up, because it fades as a whole. It registers when the cards are built, just before it shows, so a quick Alt+Tab that never
shows the panel costs nothing. Thumbnails, their title chips and the scroll buttons keep their colors. While glass is drawn, the
glass edge replaces the panel's own 1 px border (transparent in `stylesheet.css`, important over Dynamic Color's rule); solid, the border is back. The panel's shadow is an
effect on the host after the flatten, so `lib/glass.js` puts a bounds effect (`SoftShadowBounds`) before the flatten whenever a flattened
host carries its own soft shadow; otherwise the flatten's buffer would clip the shadow.
On a fullscreen monitor it stays solid, like every other surface there.

*Rev 9 (2026-12-21, user: "the widget picker doesn't inherit frosted glass when it's turned on"):* the widget picker is glass, and so are
the clock face and badge shape choosers, which share its card (`WidgetSurface` in `features/widgetPicker.js`). The card fades and slides
as a whole, so it is host and the only source, flattened, like Alt+Tab; its soft shadow gets the same bounds effect. Each surface registers
just before it shows and unregisters on destroy.
- The picker's preview pane (`andromeda-widget-picker-right`) is not a second glass source: each glass draw takes the card's opacity, so two
  overlapping draws would show the pane ahead of the card during the fade. On glass its fill is a translucent step in the card's content,
  white at 4% dark and 30% light (the same step as its solid color), so it fades once with the card. Dynamic Color writes it from
  `scheme.isDark`, since the picker keeps its light class on in both variants; without Dynamic Color it is scoped to the static classes.
- The picker's own gray labels (class `andromeda-widget-picker-gray`: app-row subtitles, preview sizes and descriptions, "No widgets
  found") are mixed 70% toward the text color: `onSurfaceVariant` toward `onSurface`, statically #DED8E2 dark and #2A282E light. The
  checked app row keeps its solid colors (`onSecondaryContainer`, statically #CAC4D0 / #49454F). Live widget previews share
  `andromeda-widget-detail` but are not touched; install tiles sit on their own opaque fill and keep their subtitle color.
- The search field, app rows, previews, face backdrops and the Add button keep their colors.

They stay solid, with today's exact colors, when any of these is true:
- Power Saver is on (`lib/powerSaver.js`), or Shell's high contrast setting is on (`St.Settings` `high-contrast`).
- The taskbar only, while the overview is closed: on that bar's monitor and the active desk, a window that isn't minimized is maximized,
  or tiled windows fill the screen together (user, 2026-12-15): a half or two quarters on each side with no strip of desktop between them.
  A window keeps its tile while the divider resizes it, so the bar doesn't flicker. One tiled window with the desktop beside it keeps
  the glass. With Andromeda's tiling off, Mutter's own side-by-side pair (`get_tile_match()`) counts.
- There is no valid backdrop yet, or the view doesn't blend in sRGB primaries with gamma 2.2 (Mutter does on normal
  and HDR monitors, not with the native wide-gamut color mode). A failure must look like today's solid surface, never see-through.

Not covered: the Quick Share and update panels, cards in the notification list, menus added by other extensions, the keyboard accent popup,
tooltips, Drop-in's skin tone row, Glint's answer window (an app window), Dictation's pill, and the media pill, whose whole card is album art. Those keep today's look.

## How it is drawn
New `lib/glass.js` (effect, capture, pool) and `features/frostedGlass.js` (registry, sheet, conditions; in `FEATURES` with modes `['user', 'unlock-dialog']`).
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
| Drop-in | `_surfaces` | `_sheet` |
| Phone Link | `PhonePanel.actor` | itself |
| Desk switch pop-up | the monitor-sized pop-up, which fades | its `_list` |
| Alt+Tab (Quick Switch) | `_panel`, which fades | itself |
| Widget picker and choosers | `card`, which fades | itself |
| Window previews | `TaskbarPreviews` | itself |
| Lock screen cards | the notification list's scroll view | every card |
| Glint's hint | the hint's slot | `_hintSurface` |
| Glint's prompt card | the card, anchored to `_prompt` | itself |
| Glint's chips | `_chips`, anchored to `_prompt` | every chip |
| Glint's setup card | the card | itself |

- Quick Settings detail pages have no fill of their own: they sit on the panel's glass. Their gray text gets the stronger color too, and the 75% subtitles are fully opaque on glass.
- Phone Link and the desk switch pop-up get the same flatten for their grouped fade, which their own redirect did before.
- With glass on, a window preview that moves to a taskbar on another monitor opens there afresh instead of sliding across: a capture belongs
  to one monitor, and it's taken again there. With glass off it slides across as before.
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
- When the taskbar turns solid, its own color fades in from transparent over 200 ms (`transition-duration`). The glass keeps painting under
  it until that is done (the theme node's duration plus 500 ms, as a busy Shell can start the fade late), and only then drops its capture. Otherwise the bar is see-through
  during the fade, which looks like a flash when a window is maximized (user, 2026-12-16).
- The tint is the color the source would have without the class, read from a theme node built without it, recomputed on the source's
  `style-changed`. That follows theme and wallpaper changes while a menu is open. If that can't work, export the role colors from
  `features/dynamicColor.js` instead.

### Capture and redraw
- Keep from the old effect: damaged rectangles only, blitted into a persistent capture; the fractional-scale inset; state per view, dropped on
  the view's `destroy`; the dual Kawase passes with shared snippets and the valid-extent clamp; the margin; the warm-up from idle.
- Surfaces that grow or move while open capture more than their own rectangle (`captureBounds`), so no frame falls back to the solid color:
  the lock screen half the monitor around its column, Drop-in and Phone Link the work area's height, the window previews the monitor's length along the bar.
  *Rev 5 (user, 2026-12-16: "when expanding notification (ie phone link), the notification bubble loses its glass for a second"):* banners
  capture the primary monitor's height. Before, every height on the way needed its own capture, so most frames of the expansion were solid.
- Glint's hint follows the pointer, and its card and chips grow and move. `roamingBounds()` in `lib/glassMath.js` captures 160 logical px more on
  every side and picks a new area only when the surface comes within 80 px of the edge, so the last blur still covers it while the new one fills.
- The lock screen's list scrolls, and its clip sits below the host. `clip` gives the glass the same rectangle.
- The capture covers the sources' settled stage rectangle plus the margin. It ignores the host's own animation transform (and, for the
  taskbar, the bar's).
- *Rev 2 (user: "the app drawer blur is not dynamic", "the background doesn't update"):* the draw samples that capture at the surface's
  place in the current frame, so the backdrop stays still behind a sliding or scaling surface instead of travelling with it. Banners
  keep the settled place: they slide in from outside their capture.
- Refill with `Main.uiGroup.queue_redraw_with_clip(captureRect)`; on the stage itself Mutter drops it. Never call `global.stage.queue_redraw()` or queue a redraw on the host.
- When a paint copied nothing, skip the blur passes and draw the last result.
- Take view, framebuffer and scale from the tracker in `lib/softShadow.js`; test `paintsRedirected(host)` before asking the paint context for
  its framebuffer (GJS keeps a wrapped framebuffer alive until collection). Cache the paint nodes per view and mask key.
- Capture sizes are rounded up to 64 px. When a host unmaps, its textures go to the idle pool. Disabling drops all the chains.
  **Rev — v56.** Near the edge of a 1366×768 display, a subpixel change in the drawer app menu's bounds can put its clipped capture in
  the next texture bucket. The pool now keeps four recent size and filter combinations. A chain goes back when a resize finishes refilling
  or the host unmaps, so the menu can reuse both sizes with the same capture rectangles and blur settings.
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
5. An app menu over the open drawer has no see-through pixel. A hovered row in the desktop, app and window menus is see-through on glass
   and solid with the switch off.
6. Taskbar: maximize gives exactly today's color, unmaximize and a desk switch give glass, auto-hide never shows a see-through frame.
7. Dark to light with the calendar open: tint and edge follow.
8. A screenshot with Quick Settings open matches the screen.
9. Over a maximized window that changes color at 10 Hz, Quick Settings, the drawer and the Rev 2 surfaces keep rerunning the blur and
   change color on screen.
10. With the drawer shifted a quarter of its height, a fixed screen pixel keeps its color.
11. Locking and unlocking keep the renderer, and Quick Settings is glass while locked. The lock screen's cards join and leave the one glass
   layer, and scrolled cards paint nothing outside their list.

12. `glintGlass`: Glint's surfaces turn to glass and back while open, the hint stays glass on every frame while it moves, new chips and a
   growing card keep the glass, and closing leaves nothing registered.
13. `bannerGlass`: a banner keeps the glass on every frame while it expands and collapses, and reuses its textures.
14. `panelGlass`: Quick Settings keeps the glass on every frame into and out of its edit page. `frostedGlass` compares the corner piece
   with the taskbar, glass and solid. It also opens Alt+Tab (Rev 8) like the Rev 2 surfaces.
15. `glassSlide`: with a lone tiled window on either side, the sliding corner piece matches the glass taskbar below it at three points of the
   slide, every frame of a real desk switch has it, and it leaves nothing behind. The log shows the glass paint time with and without it.

## Known limits
- Widget picker (Rev 9): until its first capture, or on a view the glass can't blend in (native wide-gamut), the card paints its solid
  tint while the pane is already the translucent step and the gray text already mixed. The step over the solid tint is the solid pane's
  color within a few levels, so it looks the same.
- If the pointer jumps more than 80 logical px in one frame, Glint's hint can be solid for a frame.
- While a flattened surface fades in or out, its glass fades under its content, so it shows faintly through cards that are opaque at rest.
- If drawing the glass ever fails, the surface can be see-through for one frame before its solid color is back.
- Something that changes beside a surface but not under it shows in the blur at the next repaint under the surface.
- Turning Frosted glass off next to a lone tiled window, or restoring a window within 200 ms of minimizing it, can leave the taskbar's corner
  piece out of step with the bar for the length of one fade.
- While a touchpad swipe between desks is held still, something that moves right at a sliding corner piece, such as a video, can hide the
  piece until the fingers move again.
- When a desk switch turns the taskbar solid or back to glass, the sliding corner pieces change at once while the bar takes its 200 ms fade.
- With one monitor above the other, the upper one's auto-hiding bottom taskbar can slide over the lower one without its fill until the slide ends.
- In the frosted glass probe, the bottom taskbar's auto-hide can time out before the bar unmaps. The effect keeps its view while the bar is mapped.
- A menu that another extension puts in place of a stock panel button's own menu (`setMenu()`) can still get glass.
- If an administrator locks `frosted-glass-enabled` with dconf, clicking a tile selects it although the setting doesn't change (Settings and setup).
- On a small screen (1366x768) with Large Text, setup's "Choose a look" page scrolls a little.
- Alt+Tab's panel can be solid without its 1 px border until its first capture is ready, and over a fullscreen app with Reduced
  Motion until the deferred style update brings the border back (Rev 8): the class hides the border before the glass draws its edge.
