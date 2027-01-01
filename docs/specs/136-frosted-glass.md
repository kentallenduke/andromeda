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
- The taskbar has only a faint line on the side that faces the screen (Rev 33), brighter on Liquid glass (Rev 13). Every other surface has the
  edge all round.
- Tiles, cards, buttons and list rows inside a surface stay exactly as opaque as today (not with Liquid glass, Rev 16). The textless plates under a collapsed phone
  section are translucent (spec 39 J), so they fade into the glass.
- Selected rows (user, 2026-12-16: "do you think the selection looks a little weird?"; it read as a dark slab on the glass). In the desktop
  menu, app menus, the taskbar's own menu and the window menu, while glass is drawn, a row's fill is a wash over the glass instead of
  `surfaceVariant`, and the arrow buttons (New, Home settings, Shortcuts) stay on the hover wash (they have no pressed color, as before).
  Hover, keyboard focus and arrow buttons: white 10% in dark, black 8% in light. Pressed: white 16%, black 12%. Row shapes, the focus ring,
  the window menu's selected buttons and Empty Trash keep today's look, and with glass off nothing changes. A desktop icon's menu has no
  glass, so its rows stay solid. On Liquid glass a highlight is a lit fill instead (Rev 16).
- *Rev 10 (2026-12-29, user: "the liquid glass effect only applies to the quick settings, fix this", "It should apply to all glass
  surfaces"):* Liquid glass (experimental, `liquid-glass-enabled`) applies to every glass surface, not only Quick Settings and the volume
  pop-up. `liquidParams()` in `lib/glassMath.js` holds the values, the same for every surface: text
  right on the glass gets no extra blur or tint (user, 2026-12-29: "you can change the strength through andromeda settings"). Strength 0 is
  exactly Frosted glass on all of them. The taskbar has no edge, so it bends but has no highlight.
  Its corner pieces bend as the bar's rim does, measured from the bar's own shape, so they match it. Where the bar's square corners meet the
  screen's, its rim turns round the corner (`liquidLens()`) instead of folding in a crease that a piece couldn't continue.
- *Rev 11 (2026-12-29):* The screenshot UI's Window mode has glass (spec 36, Rev 2026-12-29). Its full-screen backdrop passes `frosted: true`, so it
  stays frosted while Liquid glass is on; the frame around the selected window is Liquid glass. The user approved this exception.
- *Rev 12 (2026-12-29, found while filming; user: "yes fix the smear bug"):* With Liquid glass on, something passing quickly behind a panel left
  faint colored bars in it. A frame paints only the damaged area, but the glass bends and blurs a change into pixels outside it. When only
  part of a capture changed, `settle()` now queues one more redraw of all liquid glass on that view. All of it, so two surfaces whose areas
  overlap can't keep waking each other. Idle glass still paints nothing. The redraws come at most every 100 ms
  (`SETTLE_MS`), with one after the last change: beside a 30 fps video the taskbar's glass is drawn 38 times a second, not 60 (30 before).
  That redraw can't ask for another one, whatever the surfaces' areas are. It is dropped on lock, on a monitor change, with Liquid glass or
  Frosted glass off, and on disable.
  Frosted glass alone is unchanged. Probe: `liquidGlass`, "something passing behind" and "idle again".
- *Rev 13 (2026-12-29, user: "we're missing the effects in overview mode. Also, where's the outline on the taskbar like shown in the mockup?"):*
  - The taskbar has the highlight with Liquid glass, as in the mockup: 1 logical px along the side that faces the screen, and round the curve of
    a tiled window's corner pieces (`edge: 'liquid'` and `side` in `lib/glass.js`). It follows Strength and is gone at 0. Frosted glass still
    has no edge there, and a solid taskbar has none.
  - The overview's desks, large and in the strip, are Liquid glass over its blurred wallpaper (`_syncGlass()` in `features/desksOverview.js`,
    `liquidOnly`), one capture for all desks of a monitor. With Frosted glass alone they keep their look. Chips, names and buttons stay opaque.
  - The lock screen needed nothing: its notification cards, Quick Settings and pop-ups already have the bend and the outline, and the
    password page is one full-screen blur without a panel.
- *Rev 14 (2026-12-30, user: "go through the liquid glass and frosted glass code and determine how we can optimize performance"):* the same
  picture for less work.
  - A shape keeps its mask pipeline while its blur textures last. It was rebuilt on every moving frame. (Rev 15 changed how.)
  - The host's place on the stage is worked out once per paint, and its sources are placed within it, instead of each walking up to the stage.
  - The overview's desks (`wallpaper: true`) blur again only when a repaint covers the whole monitor, which every change to the wallpaper
    behind them does. Hover, scrolling and the taskbar don't. Nothing is captured before the desks start to fade in.
- *Rev 15 (2026-12-30, user: "the notification card is broken with liquid glass, it's fully transparent"; "if I enter screenshot mode the bug
  is fixed"):* banners and the Ctrl+Alt+arrow desk switcher had no glass on the screen since Rev 14, frosted or liquid. Both fade in, and the
  new opacity set on an already painted pipeline didn't reach the screen. A shape now keeps an unpainted template and paints copies of it, and
  a copy is reused only while all its values stay the same. Screenshots paint with new pipelines, so they can't show this kind of bug.
- *Rev 16 (2026-12-30, user: "do you think the grays should follow liquid glass?", then "Alright this is good" to mockup D; "the blur that
  we did for 'andromeda nightly' to improve legibility is nice, we should do that for all text on glass surfaces"):* with Liquid glass on:
  - Neutral fills are translucent: dark, the palette's secondary tone 4 at 34%; light, white at 42%. Circles and buttons inside them are
    white at 12% / 45%. `liquidFills()` in `features/dynamicColor.js` lists the surfaces: Quick Settings, notification cards and footer,
    the next event, launcher pills (the desk button too), the APU power panel, clipboard, stash, Phone Link, the app drawer's search bar and
    results, Drop-in's fields, menu panels, Glint's setup, Dictation and Alt+Tab's desk switch. Accents, urgent cards and selected rows stay solid.
    Phone Link's primary buttons and Empty Trash lost their fill at first, leaving dark text on dark glass (user, 2026-12-31: "buttons like
    this looks broken").
  - Those fills and themed icons in the taskbar have a lit edge, white 32% dark / 90% light (100% on icons), brightest on top. On black it is
    what shows a search bar's shape. Focus rings replace it. Phone Link's joined rows are one card with one edge, with a thin
    line between them (user, 2026-12-30). So are the app drawer's joined results (user, 2026-12-31: "these individual rims for each items
    in the app drawer looks weird"); a highlighted one lights up inside the card, without an edge.
    The clipboard's joined rows and the notification tray's stacked cards too (user, 2026-12-31). A clipboard row stays solid while it is
    hovered. Notification cards keep their own fill, since each can be swiped away: `lib/joinedRim.js` draws the edge's sides on every card and
    closes it only at the stack's ends, and a swipe closes it around the card (`NotificationCorners`). An open group's rows have no edges inside.
    Quick Insert needed nothing: its rows are bare.
  - Highlighted rows and bare buttons (menus, the calendar, the gear and pencil in Quick Settings) get a tile's fill and edge. They and the tiles light up
    instead of graying (user, 2026-12-30: "make sure highlighting items, ie settings, is also legible and has the same effect", "Make sure it
    follows liquid glass principles"). Dark: the edge goes to 50%, pressed 70%. Light: the wash goes to 50%, pressed 64%, with a 100% edge.
    They are fills, never glass on glass (Rev 18 has one exception). Keyboard focus rings stay.
    In the taskbar, app, desktop and window menus the highlight floats 4px inside its card with corners that follow the card's; rows
    keep their size.
  - **Replaced by Rev 27:** glass with text right on it was blurred to sigma 15 or more and tinted 56%, on every surface but Quick Settings,
    the taskbar, the overview's desks and the screenshot frame.
  - Text on the taskbar uses the full text color. The overflow button's icons sit apart, without rings.
  - Dictation's pill is a glass surface, with Frosted glass too.
- The soft shadow keeps its values and becomes a ring (`hasBlur()` in `lib/softShadow.js`), so it doesn't show through.
- Gray text: while glass is drawn, `ink.textVariant` in `features/dynamicColor.js` is mixed 70% of the way from its usual color toward
  `ink.text`. Over the worst of six test wallpapers the usual gray reached only 3.3:1. With Dynamic Color off, `frosted-glass.css` carries the
  same mix of the static colors (#DADADA dark, #2B2B2B light), scoped to the `andromeda-static-dark` and `-light` classes.
- *Rev 17 (2026-12-31, user: "tiling assistant dropdown is missing its frosted glass/liquid glass treatment"):* the layout picker that drops
  down while a window is dragged (spec 47) is glass. The sheet slides and fades as a whole, so it is host and only source, flattened, like
  the widget picker (Rev 9). It registers when it is first placed, because glass needs its host on the stage. On glass its tiles are translucent steps of
  white (4% dark, 30% light; hovered 10% and 55%), and the outlines are mixed 70% toward `onSurface`.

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
- *Rev 18 (2026-12-31, user: "why didn't liquid glass apply to the app icon masks?", "They should look like lenses", "Make the lenses less
  strong"):* with Liquid glass on, the mask of a themed icon in the taskbar is a lens. This is the one glass on glass.
  - `IconLensEffect` (`lib/iconLens.js`) sits on the button's `_plateLayer` and paints the lens instead of the solid mask and its Rev 16
    edge. It bends the bar's own blurred picture (`lensBackdrop()` in `lib/glass.js`), so each icon adds one draw and no capture, blur or
    texture of its own. The unblurred capture made streaks of fine detail at the rim.
  - One 64 px map per shape (`generateIconLensMap()`) holds the depth, the direction and the outline, so all five shapes bend and shine
    along their real edge. Half the bend of a surface; at least 46% of the mask's color stays, for the glyph. Strength 0 is the solid mask.
  - Where the bar is solid (a maximized window, Power Saver, high contrast), on Frosted glass, and in a picture of the icon elsewhere (a
    drag), the mask is the usual solid one. It fades with the bar.
  - Full-color icons kept their white mask, and an app without a themed glyph its solid disc, until Rev 20. The app drawer has none yet: the
    user wanted the taskbar's cost first.
  - Cost, 2560x1600 at 167%, 10 icons, CPU and GPU of a whole frame, median: 1.23 ms to 1.57 ms when the
    whole bar repaints, 0.99 ms to 1.08 ms when one icon moves, no difference when the bar doesn't change. Nothing paints at rest. `PROBE_STEPS=iconLens
    PROBE_ICON_LENS_COST=1` measures it again.
- *Rev 19 (2026-12-31, user: "should we make auto hide taskbar keep its glassy transparency?", then "yes"):* a taskbar that hides
  automatically stays glass over maximized and tiled windows, since it slides over them instead of ending at their edge. Its icons stay
  lenses (Rev 18). An always-shown taskbar still turns solid.
- *Rev 20 (2026-12-31, user: "the liquid glass button icons didn't apply to the icons without tint"):* every icon mask in the taskbar is a
  lens, also behind a color icon: a white one with Themed icons off, and the themed disc of an app without a glyph. A bar with both kinds
  looked broken. A color icon can't change its colors to suit what shows through, so its lens keeps at least 62% of the mask's color instead of
  46%. An icon that fills its circle has no mask, so nothing changes there.
- *Rev 21 (2026-12-31, user: "Glass button doesn't apply to the desktop icons"):* with Liquid glass on, icon masks on the desktop are lenses
  like the taskbar's: apps, places, app launchers and folders. Files, drives and other icons without a mask stay as they are, and so do the
  small masks inside a folder and the icons of an open one, which lie on its card.
  - No glass surface lies behind these icons, so `WallpaperGlass` (`lib/wallpaperGlass.js`) blurs the wallpaper for them, at half the monitor's
    pixels. It paints the wallpaper into its own picture instead of copying the screen: Mutter doesn't paint the wallpaper under windows,
    so a copy would have pieces of them. The picture is made again only when the wallpaper, its size or the strength changes.
  - `DesktopFeature.syncLens()` puts the effect on an icon only while Liquid glass is on. With it off there is no effect and no picture.
  - A copy of the icons (the overview opening, a desk switch, a drag) keeps its lenses, since they always show the wallpaper. An icon dragged
    over a window shows the wallpaper too, not the window.
  - On a native wide-gamut or HDR view the masks stay solid, like all glass. The probe only fakes that answer; no real HDR display was tested.
  - Known limit: a long run in one shell can pass Cogl's warning about 50 shader programs. Over the same ~20 probe steps at 1.6666667,
    `666326102` built 43 fragment programs from 37 sources, and this with the added `desktopLens` step 56 from 39. The lens program was
    built twice. The two new sources are `LampEffect` and a `MetaShapedTexture` variant; the other extras are repeats, probably programs Cogl
    dropped and built again.
  - `PROBE_STEPS=desktopLens` checks it.
- *Rev 22 (2026-12-31, user: "we should make the widgets frosted glass/liquid glass compatible", "add a toggle for widgets to get frosted
  glass/liquid glass. Push this toggle and efforts to make widgets glassy only to dev"):* dev only at first; the user put it in the public beta
  too later the same day ("everything here should be in beta too"). Glass widgets,
  key `widget-glass-enabled`, off by default, in Appearance's Liquid glass group. It needs Frosted glass and follows Liquid glass and its strength.
  - A plate behind the widget has the glass and the widget's own card turns clear (`lib/widgetGlass.js`), so it works for a card from the style
    sheet and for one a widget draws itself: battery, calendar, disk space, system monitor and network. The plate takes the card's color.
  - Clocks, weather, photos and toys have a shape or a picture instead of a card and stay as they are. So do a colored note, a note pinned above
    windows, which has more than the wallpaper behind it, and a widget while it's dragged.
  - The glass uses a blurred wallpaper of its own (`WallpaperGlass` with `surfaces`), at a surface's blur and not an icon lens's. A
    `GlassEffect` takes it through `backdrop` instead of copying the screen. Gray text is stronger, as everywhere on glass.
  - `PROBE_STEPS=widgetGlass` checks it.
- *Rev 23 (2026-12-31, user: "The 'Update andromeda' does not have frosted glass/liquid glass support"):* the card of the Update Andromeda pill
  is a glass surface, registered by `UpdatePill` when the card is made. The panel is the glass and the card on it is clear. Its buttons and
  the pill in the top bar stay opaque, like other buttons and chips. `PROBE_STEPS=updateChip` checks it.
- *Rev 24 (2026-12-31, user: yes to glass on the Quick Share panel):* Quick Share's send and receive panels are glass surfaces, registered by
  `QuickSharePanelBase`. A receive panel's cards are clear, like the update card; the send panel's device rows, tiles and buttons stay opaque.
  `PROBE_MODE=quick-share` checks it.
- *Rev 25 (2026-12-31, user: "the app icons (colored, white disk) now looks out of place when liquid glass is turned on", "keep their colored
  icons, but the disk uses the same lens effect from light/dark"):* a color icon's lens has the color and the strength of a themed icon's, dark
  or light, in the taskbar and on the desktop. This replaces Rev 20's white lens at 62%. Folders have the same strength in their own color.
  - The color is `-andromeda-lens-color` on the mask, so the solid mask stays white wherever there is no lens: a solid bar, Frosted glass,
    strength 0 and a dragged taskbar icon.
  - A symbolic icon without a themed glyph is drawn in dark ink, so it keeps a white lens at 62% (`IconPlate.isSymbolic`).
  - Known limit: a color icon that is itself nearly black has less contrast on the dark lens than on white.
  - `PROBE_STEPS=iconLens,desktopLens` checks it.
- *Rev 26 (2026-12-31, user: "the original doesn't look great on a light taskbar, how does macOS do it?", then "Agreed" to mockup C in light and
  today's lens in dark):* in the light style an icon's mask is a nearly solid disk with glass only at its edge, in the taskbar and on the
  desktop. A half see-through disk was as gray as the bar behind it. The dark style keeps the lens of Rev 18 and 25.
  - Light: 88% of the mask's color, 3 px bend in a 7 px rim, a white sheen of 30% at the top that fades to none at the bottom, a light line
    at the edge, and a black shadow of 20%, 1 px down with a soft edge of 2.6 px. Strength 0 is still the solid mask without any of it.
  - A mask is light when its lens color's luma is at least 0.5, so a folder follows its own color. A symbolic icon has the same disk in
    the light style, and keeps the white lens at 62% in the dark one.
  - The lens is drawn 1/8 larger than the mask on every side for the shadow, and the effect grows its paint volume to match.
    The map per shape is 72 px instead of 64, so the mask in it keeps its resolution.
- *Rev 27 (2026-12-31, user: "For the frosted widgets, I can't tell if it's liquid glass", "There are also additional surfaces (app drawer, tiling
  asisstant, alt tab, etc) that are incongruent", "why can't we add a little blurring underneath text and then keep the surface clear"):*
  every Liquid glass surface is as clear as Quick Settings, and only the glass right behind text is blurred more. This replaces the 56% tint
  of Rev 16 and Quick Settings' calm area. Strength 0 and Frosted glass
  keep their glass: they never had two levels. Only their text color changed (see the neutral ink below).
  - Rules at strength 50: sigma 5, tint 30% dark and 34% light, bend 45 px. They all come from `liquidParams()`; no surface has values of its own.
  - Behind text: 24 more samples of the same blur within 26 px, full over the text and fading out over 26 px at its ends and 18 px above
    and below. No extra tint, so no edge shows. The glass finds the texts itself (`_findTexts()`), cut to the scrolled view they are in, and
    joins them line by line until there are at most 48 areas (`textAreas()`). Widgets that draw their text report it from `text()` in
    `lib/widgets/clock.js`. `text` in a provider's config names the actor with the text when it isn't inside the host.
  - Where the texts are is kept until a layout, a new text or a repaint changes it. A frame costs the same as with Rev 26 (glassCost at 1.667,
    app drawer: 2.3 ms against 2.5).
  - Bright spots under dark glass and dark ones under light glass are held back only as far as gray text needs for 4.5:1
    (`backdropRange()`), instead of by a fixed amount that the 56% tint made up for.
    Computed from the shader's formula, gray text has 4.6:1 or more over every backdrop color at 50, and 4.5:1 from 25 up. Glint's light hint
    text is `#2b2b2b`, as gray text is elsewhere.
  - Text on glass is the neutral ink on every surface (`popupInk()`, gray mixed 70% toward the text: `#dadada` dark, `#2b2b2b` light). Widgets, the
    widget picker, the app drawer, Glint and the lock screen's cards used the dynamic roles, which are too soft: a gray widget label had
    4.4:1 in dark and 3.4:1 in light, and in light style even `onSurface` only reaches 4.2:1. Every gray label on a glass widget has it now, also
    "No events today" and the Note widget's hint, which had no glass color at all. With Dynamic Color off it's #DED8E2 and #2A282E.
  - Lines closer than 24 px above each other share one area, so the blur behind a calendar has one edge instead of a comb.
  - Known limit: below strength 25, text over pure green with Dynamic Color off can drop just under 4.5:1 (4.47:1 at 10).
  - Known limit: in dark, a slim sharper band shows at the top of the calendar, between the blur of the date grid and that of the day's heading.
  - Fable approved the pictures for Dev while the user was away. The user put it in the public beta on 2027-01-01 ("add the clear glass to beta too").
  - `PROBE_STEPS=liquidGlass,widgetGlass` checks it; `PROBE_LIQUID=50 PROBE_STEPS=frostedGlass` logs `glass surface:` lines with each surface's values.
  - Every surface, from the `registerGlassProvider()` calls:

    | Surface | Result |
    |---|---|
    | Quick Settings, its edit and detail pages | same values; its calm area is gone |
    | Calendar, Focus, clipboard, Stash, desks, keyboard, notifications and other top bar menus | was 56%, now the same |
    | System tray and panel overflow | was 56%, now the same; icons only |
    | App drawer and its search results | was 56%, now the same |
    | App, taskbar, desktop, drawer and window menus | was 56%, now the same |
    | Layout picker (tiling assistant), Alt+Tab, desk switcher, window previews | was 56%, now the same |
    | Notification banner, notification history, lock screen notifications | was 56%, now the same |
    | Swoop Share panels, Update card, Phone Link, Dictation, Drop-in | was 56%, now the same |
    | Glint's hint, card, chips, form and setup | was 56%, now the same |
    | Volume and brightness | was 56%, now the same; no text |
    | Desktop widgets, widget picker | was 56%, now the same |
    | Taskbar, also auto-hidden, and its corner pieces | already clear; now with blur behind its labels |
    | Overview desks and the screenshot's window frame | already clear. The desks need no blur behind text: their names are on solid chips |

  - Kept different on purpose: the screenshot picker's whole-screen backdrop is always Frosted glass, since it covers the desktop instead of
    floating over it; icon lenses are set into glass and follow Rev 18, 25 and 26; clocks, weather, photos, toys, colored and pinned notes
    have no glass (Rev 22). The lock and login screens' wallpaper blur is not glass (spec 30).
- *Rev 28 (2026-12-31, user: "do you think it looks weird that app icons on the taskbar lose its shine when an app is maximized?", then "I like it"
  to the mockups):* on a bar that is solid for a window, an icon's mask is an opaque disk that keeps the lens's light: the rim in the dark
  style, the sheen, line and shadow of Rev 26 in the light one. Before, it went flat, and a color icon's dark disk turned white.
  - The disk has the lens's color. In the light style a color icon's is white (its mask), because a tint only suits glass of the same color.
    In the dark style a symbolic icon's is the bar's color under 62% white, the gray it has on glass.
  - `IconLensEffect` draws it with the same shader and nothing behind it, under the lens while the bar fades. Its shadow fades as
    the lens's own comes in.
  - Flat as before: Frosted glass, strength 0, Power Saver, high contrast, a dragged icon, and a view whose colors rule out glass.
  - It costs CPU only when the solid bar repaints, and nothing at rest. `PROBE_ICON_LENS_COST=1` measures it.
  - `PROBE_STEPS=iconLens` checks it.
- *Rev 29 (2026-12-31, user: "the new desk button isn't glassy, and there's no hover effects"):* with Liquid glass on, the overview's New desk
  buttons (the pill beside the strip and the round one beside the last desk) have the translucent fill and lit edge of Rev 16 instead of a solid
  color. The wallpaper under them is already blurred, so they need no glass source. The dark fill is 60%
  instead of 34%, so the plus keeps 3:1 on a white wallpaper. Hovering adds white: 14% dark, 38% light; pressed 20% / 62%.
  Without Liquid glass the pill keeps its accent, with 16% / 24% layers instead of 8% / 12%, which hardly showed. The round button had no
  hover or pressed color and has the usual 8% / 12%. `PROBE_STEPS=liquidOverview` checks it.
- *Rev 30 (2027-01-01, user: "do you think the taskbar app icons look weird with the lens?", then from a mockup "Lets keep the googlebook white
  icons"):* in the dark style a color icon has the plain white mask again on Liquid glass, in the taskbar and on the desktop, as on a Googlebook,
  whose color icons look the same in light and dark. The dark lens of Rev 25 was hardly darker than the bar, so only a thin ring showed around each logo.
  - It follows the Themed icons setting, not the icon: with it on, an app without a themed glyph keeps the dark lens, so a themed bar
    looks the same all over. A symbolic icon with Themed icons off has the plain white mask too.
  - The same on a bar that is solid for a window (Rev 28): plain white, with no rim.
  - Not changed: themed icons, folders, and everything in the light style (Rev 26).
  - `PROBE_STEPS=iconLens,desktopLens` checks it.
- *Rev 32 (2027-01-01, user: "we need to make the glass adaptive behind the widget so that when you change virtual desks it doesn't look
  disconnected from the background"):* during a desk switch the glass of widgets and the lenses of desktop icons follow their desk's wallpaper.
  The wallpaper lags behind its desk (spec 12 Rev 55), but the glass kept showing the part behind it at rest, up to 180 px off in mid-slide.
  - Each desk's copy of the desktop layer is a `WallpaperLayerClone` (`lib/wallpaperGlass.js`). While it paints, `WallpaperGlass` gives its picture
    moved by that desk's wallpaper translation. Two desks paint the same layer in one frame, so the shift holds only during one copy's paint.
  - Nothing is captured or blurred again. At 1.667, with 24 icons, a frame of the switch takes 0 to 2 ms more, because each lens is drawn anew per desk.
  - `PROBE_STEPS=widgetGlass` holds a switch in the middle and checks both desks.
- *Rev 33 (2027-01-01, user: "add a very faint rim to the top of the taskbar to distinguish between the edge of the taskbar to app, including when
  the app is maximized. Should apply to all including liquid glass", then "do b" to the mockup's three strengths):* the taskbar has a faint line
  in every style, solid too.
  - 1 logical px along the side that faces the screen (top of a bottom bar, inner side of a side bar): white 13% in the dark style, black 11% in
    the light one. It is the outermost row of `andromeda-taskbar-surface`, which already covers the window's last pixel, so nothing moves and
    the bar's size, strut and input stay.
  - Solid bar, which is also every bar with a maximized window or tiles that fill the screen: a CSS border on that one side of the surface. The
    corner pieces of a tiled window continue it round their curve (`syncTileFillets()` in `features/taskbar.js`, `lib/windowFillets.js` while
    desks slide), and no line crosses a piece's base at rest.
  - Glass: the class makes the border transparent and the glass draws the line, so the corner pieces get it too. Frosted glass has exactly the faint
    line. With Liquid glass it goes over to Rev 13's highlight with the same `shine` that fades that in: at Strength 50 and up it looks as before,
    and at 0 it is the faint line.
  - Going solid and back, the line fades with the bar's own 200 ms.
  - Where the glass has no picture yet, or can't blend on that view, its solid fallback has the faint line too.
  - No setting, and the same with Dynamic Color off. Known limit: while desks slide over a solid bar, the straight line can show across the base
    of a sliding corner piece.
- *Rev 34 (2027-01-01, user: "I'm a little iffy on light theme liquid glass. It looks good on dark mode but weird on light"; to two milkier versions: "it
  looks more frosted glass than liquid glass"; then "Lets do D2" to the desktop mockup):* light Liquid glass is clear instead of gray, and on a dark
  wallpaper the widgets and the taskbar are dark glass in the light style too. Mockup: https://claude.ai/artifact/Ap3jqAtUNBHVGZxopBbovB (D2).
  - Why it was gray: `glass_backdrop()` pressed everything darker than 140 into one narrow band and 34% tint went over it, so the picture behind was gone,
    and the white rim had nothing to stand out from.
  - **Clear light glass**, on every light Liquid glass surface, with one set of values as in Rev 27. Values at strength 50, 0-255, sRGB-encoded:
    - Blur sigma 2.2 (was 5), bend 85 logical px (was 45, still held to the shape by `liquidLens()`), no tint.
    - The backdrop is lifted, not squeezed: with its luma `l`, `n = lo + (251 - lo) * (l / 255)^0.8`, and the color is `n + 0.72 * (rgb - l)`. `lo` is 165,
      so dark parts stay darker than bright ones and gray text has 5.7:1 or more over every color. Glass that was lighter behind text showed as pale boxes over black.
    - The last 13 px inside the edge get lighter like a thick rounded edge, most where they face the top left. The shape's outermost
      pixel is a black line of 22%, which shows the shape on white, and just inside it runs a sharp white line. The taskbar has both on the side that faces the screen.
    - Strength 0 is still exactly Frosted glass. From 0 to 50 one look goes over to the other with `shine`; above 50 only blur and bend change.
    - Dark glass, Frosted glass, icon lenses and the screenshot picker's backdrop are unchanged.
  - **Dark glass in the light style.** One choice for a monitor's whole wallpaper: it is dark when its mean luma is under 105 (`lib/wallpaperTone.js`, from the
    decode the status bar shares; the background color shows through a transparent picture). Then, with Liquid glass on above strength 0:
    - Glass widgets and the taskbar have exactly the dark style's glass, text, fills and, in the taskbar, icon masks. Everything else stays light: menus, previews,
      tooltips, Quick Settings, the app drawer, desktop icons, and widgets without glass.
    - The class `andromeda-dark-glass` on a widget or a bar selects it. The light sheet ends with the dark scheme's color rules for those two, scoped
      to that class (`darkGlassRules()` in `features/dynamicColor.js`).
    - A bar that turns solid for a window is the usual light one. The dark glass stays under it while it fades in and out.
    - A taskbar that hides automatically stays light: it slides over windows, not only the wallpaper.
    - While a new wallpaper loads, the last answer stays. Without an answer the glass is light.
  - Known limits: with Dynamic Color off everything stays light, since only the generated sheet has the dark rules. A wallpaper that is half black and half white gets
    one answer. Accent-colored text on light glass over a black window can be under 4.5:1, as before. At strength 0 with Liquid glass on, the launcher buttons and the Screen time bars keep
    their Liquid glass fills (since Rev 16), though the glass itself is Frosted.
  - No shadow under light glass, though the mockup had one (decided by Fable from the built pictures while the user slept): on a white wallpaper it would
    be a gray haze around every card, and the dark glass has none. If the user wants it: outside the card only, 4 px down, blur 12, 18% black.
  - `PROBE_STEPS=darkGlass` checks the switch and compares every color with the real dark style; `PROBE_STEPS=liquidGlass` the light look.
- *Rev 35 (2027-01-01, user: "When application is in fullscreen, OSDs should still be frosted glass/liquid glass"):* the OSDs (volume, brightness,
  keyboard, and the icon and text ones, `features/osd.js`) are glass over a fullscreen app too, frosted or liquid as set.
  - A surface asks for it with `fullscreen: true` in its glass config. Only the OSDs do: they already hold `disable_unredirect()` while they
    show, so the app is composited then anyway and the glass adds only its own capture and blur. Nothing is held longer than before, and with no
    OSD up the app keeps direct scanout.
  - Every other surface on a fullscreen monitor stays solid (Alt+Tab, the desk pop-up, menus). So do OSDs on a view the glass can't blend in,
    such as an HDR game.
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
- The taskbar only, when it's always shown (Rev 19) and the overview is closed: on that bar's monitor and the active desk, a window that isn't minimized is maximized,
  or tiled windows fill the screen together (user, 2026-12-15): a half or two quarters on each side with no strip of desktop between them.
  A window keeps its tile while the divider resizes it, so the bar doesn't flicker. One tiled window with the desktop beside it keeps
  the glass. With Andromeda's tiling off, Mutter's own side-by-side pair (`get_tile_match()`) counts.
- There is no valid backdrop yet, or the view doesn't blend in sRGB primaries with gamma 2.2 (Mutter does on normal
  and HDR monitors, not with the native wide-gamut color mode). A failure must look like today's solid surface, never see-through.

Not covered: cards in the notification list, menus added by other extensions, the keyboard accent popup,
tooltips, Drop-in's skin tone row, Glint's answer window (an app window), and the media pill, whose whole card is album art. Those keep today's look.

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
| Layout picker | the sheet, which fades | itself |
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
  its framebuffer (GJS keeps a wrapped framebuffer alive until collection). Cache the mask pipelines and paint nodes per view and mask key.
- Capture sizes are rounded up to 64 px. When a host unmaps, its textures go to the idle pool. Disabling drops all the chains.
  **Rev — v56.** Near the edge of a 1366×768 display, a subpixel change in the drawer app menu's bounds can put its clipped capture in
  the next texture bucket. The pool now keeps four recent size and filter combinations. A chain goes back when a resize finishes refilling
  or the host unmaps, so the menu can reuse both sizes with the same capture rectangles and blur settings.
- Screenshots and clone paints don't capture. They draw the last blurred result, or solid when there is none.
- It never calls `disable_unredirect()`. On a monitor in fullscreen it captures only for the OSDs, which hold it themselves (Rev 35). An effect
  on a hidden surface there costs nothing.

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
13. `bannerGlass`: a banner keeps the glass on every frame while it expands and collapses, and reuses its textures. After fading in, a banner
   and the desk switcher have the same pixels in the view's framebuffer as with new pipelines, frosted and liquid.
14. `panelGlass`: Quick Settings keeps the glass on every frame into and out of its edit page. `frostedGlass` compares the corner piece
   with the taskbar, glass and solid. It also opens Alt+Tab (Rev 8) like the Rev 2 surfaces.
15. `glassSlide`: with a lone tiled window on either side, the sliding corner piece matches the glass taskbar below it at three points of the
   slide, every frame of a real desk switch has it, and it leaves nothing behind. The log shows the glass paint time with and without it.
16. `glassScheme`: after each light/dark switch the taskbar has the same pixels in the view's framebuffer as with new pipelines, frosted and
   liquid.
17. `osdFullscreen`: over a fullscreen window the volume, brightness and text OSDs are glass and follow the window's color, frosted and liquid, while
   the other surfaces' rule stays solid. After the OSD hides, its unredirect hold is released and nothing captures.

## Known limits
- Widget picker (Rev 9): until its first capture, or on a view the glass can't blend in (native wide-gamut), the card paints its solid
  tint while the pane is already the translucent step and the gray text already mixed. The step over the solid tint is the solid pane's
  color within a few levels, so it looks the same.
- If the pointer jumps more than 80 logical px in one frame, Glint's hint can be solid for a frame.
- While a flattened surface fades in or out, its glass fades under its content, so it shows faintly through cards that are opaque at rest.
- If drawing the glass ever fails, the surface can be see-through for one frame before its solid color is back.
- Without Liquid glass, something that changes beside a surface but not under it shows in the blur at the next repaint under the surface.
- Turning Frosted glass off next to a lone tiled window, or restoring a window within 200 ms of minimizing it, can leave the taskbar's corner
  piece out of step with the bar for the length of one fade.
- While a touchpad swipe between desks is held still, something that moves right at a sliding corner piece, such as a video, can hide the
  piece until the fingers move again.
- With Liquid glass at full strength (100), one `glassSlide` corner check can fail by one level (9, it allows 8). There is no step at the edge:
  the backdrop is so lightly blurred there that its own colors change that much between the two pixels compared. At 50 and with Liquid
  glass off they all pass.
- When a desk switch turns the taskbar solid or back to glass, the sliding corner pieces change at once while the bar takes its 200 ms fade.
- With one monitor above the other, the upper one's auto-hiding bottom taskbar can slide over the lower one without its fill until the slide ends.
- In the frosted glass probe, the bottom taskbar's auto-hide can time out before the bar unmaps. The effect keeps its view while the bar is mapped.
- A menu that another extension puts in place of a stock panel button's own menu (`setMenu()`) can still get glass.
- If an administrator locks `frosted-glass-enabled` with dconf, clicking a tile selects it although the setting doesn't change (Settings and setup).
- On a small screen (1366x768) with Large Text, setup's "Choose a look" page scrolls a little.
- Alt+Tab's panel can be solid without its 1 px border until its first capture is ready, and over a fullscreen app with Reduced
  Motion until the deferred style update brings the border back (Rev 8): the class hides the border before the glass draws its edge.
- With Dynamic Color off, tiles and cards stay solid on Liquid glass (Rev 16).
- A clipboard row turns solid while its buttons show, because they cover its text (Rev 16).
