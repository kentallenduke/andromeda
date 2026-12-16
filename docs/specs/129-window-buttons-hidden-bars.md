# 129 Window buttons on the left and rounded glyphs (hidden bars removed)

User request 2026-12-12: "write the spec with circles and the rounded glyphs. Do Option B for fullscreen behavior. Add
these to the andromeda settings as you did on the canvas."
Mockup: https://claude.ai/artifact/W6nZHL7GT1WAhaEciBDwnM (boards "B. Circles", "B in a whole window", "Bars hidden",
"Top edge, option B", "The two new Settings rows"). Where this spec and the mockup differ, the spec wins; the
differences are listed at the end.

- **Part A, built:** rounded glyphs on every window button, and a "Window buttons" row that moves them to the left.
- **Rev 2, 2026-12-13:** the circles are their own switch, "Circle backgrounds", for either side and off by default. Until then
  moving the buttons to the left also turned them into circles, which read as a bug (user).
- **Rev 3, 2026-12-14 (user, option B "Small circles", "B always"):** the buttons were too big. Every window button is a
  20 px circle with a 12 px glyph, on either side. The "Circle backgrounds" switch and the look without circles are gone.
  Mockup: https://claude.ai/artifact/MdhH4rMFHYXdSahbGfhTri (row "Small circles", real 1.667 title-bar crops).
- **Rev 4, 2026-12-15 (user, option A "Soft red"):** Close turns a light red with a red X on hover. The solid dark red looked pressed
  down before anyone pressed it. The circles stay 20 px: bigger and other shapes were mocked up the same day and dropped.
  Mockup: https://claude.ai/artifact/9wq3sGku9G2SUrMU1bHtuA (page "Close hover and title bar").
- **Part B, removed 2026-12-13:** "Hide bars when a window is maximized". See the end of this spec. Don't rebuild it.

Not chosen, don't build: dots, pill and shapes styles; real fullscreen on maximize (apps drop their tabs and window
buttons there); a new desk per maximized window; the top bar covering the title bar (option A).

## Tested before writing (2026-12-12)

A stock headless GNOME Shell 51 at 1280x800, scale 1, with a libadwaita window. The rig, its CSS and logs stay
outside the repo.

- `windowcontrols.start` / `.end` tell the sides apart in GTK 4. In GTK 3 the header bar's button boxes have the classes
  `left` / `right`, and its separators carry `.titlebutton` too, so select `button.titlebutton`.
- `-gtk-recolor()` fills every path and ignores strokes: a stroked glyph comes out blank or solid. Glyphs must be
  **filled outlines**. The three below and today's restore glyph render correctly.

Not tested, so each is a gate below: GTK 3 and Chromium CSS, X11 apps, and how the circles look with Andromeda's colors.

# Part A: window buttons

## Glyphs, both sides

Filled, rounded, 16 px grid, 2 px weight, `fill="#2e3436"`. `lib/appWindowShape.js` writes them next to the restore glyph
in `gtk-4.0` and `gtk-3.0`:

| File | Path |
|---|---|
| `andromeda-window-close-symbolic.svg` | `M5.207 3.793 12.207 10.793A1 1 0 0 1 10.793 12.207L3.793 5.207A1 1 0 0 1 5.207 3.793z` and `M12.207 5.207 5.207 12.207A1 1 0 0 1 3.793 10.793L10.793 3.793A1 1 0 0 1 12.207 5.207z` |
| `andromeda-window-minimize-symbolic.svg` | `M4 7h8a1 1 0 0 1 0 2H4a1 1 0 0 1 0-2z` |
| `andromeda-window-maximize-symbolic.svg` | `M6 3h4a3 3 0 0 1 3 3v4a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3zm0 2a1 1 0 0 0-1 1v4a1 1 0 0 0 1 1h4a1 1 0 0 0 1-1V6a1 1 0 0 0-1-1z` (evenodd) |

The restore glyph stays as it is. All four draw as `background-image: -gtk-recolor(url(...))` with the theme's own icon
hidden, the way the maximized button works today (`-gtk-icon-filter: opacity(0)` in GTK 4, `-gtk-icon-transform: scale(0)`
in GTK 3).

Every place that knows `RESTORE_FILE` handles all four: `_applyApps` (write, and delete when "App window shape" is off), the
cleanup list near `features/dynamicColor.js:4694`, and `lib/uninstall.js`. Export one list from `lib/appWindowShape.js` rather
than repeating the names.

## Small circles, either side (Rev 3)

Rev 3 replaces Rev 2's "Without circles" paragraph and its 24 px circles. There is one look. The side decides only the order of
the buttons and which way the margins face, so a button never looks different because it moved.

Why (user, 2026-12-14): the 20 px glyphs with 2.5 px strokes were as heavy as the app's own toolbar icons. Googlebook uses a
48 dp slot, a 32 dp ripple and Material glyphs with 1.5 dp strokes (Googlebook SystemUI values).

| | Value |
|---|---|
| Circle | 20 px, 6 px apart; three buttons are 72 px (Rev 2: 84 px with circles, 108 px without) |
| Glyph | 12 px box, centered. The 16 px grid glyphs above (2 px weight) drawn at 12 px give 1.5 px strokes, so the SVGs stay |
| Margins | 10 px at the window edge, 8 px on the app-facing side for groups of three or more |
| Fill | 12% of the text color; hover 20%, press 28% |
| Close (Rev 4) | hover 20% of `--destructive-color`, press 36%; the glyph is `--destructive-color` in both. GTK 3: `alpha(@destructive_color, …)` |
| Unfocused | the theme's own backdrop dimming |

The header is 36 px tall since spec 82 Rev 10. No header part may get wider than stock (spec 82 Rev 2: libadwaita breakpoints clip).

Groups of one or two controls use a 4 px app-facing inset in a regular header and 0 px in a default decoration.
A lone window button is 34 px wide in a regular header and 30 px in a default decoration. A window icon counts
as one control. Both the icon and the circle take the same inset when they sit at the same end of the group.

Chromium uses `buttonSides(layout)` to detect Close, Minimize or Maximize independently on each physical side of the
colon. Each side with buttons gets 17 px GTK 4 or 18 px GTK 3 header padding. An empty side gets 7 px or 8 px, respectively.

**Removed:** the key `window-button-circles`, the "Circle backgrounds" row (`_buttonCirclesRow` in `prefsPages.js`), its
`lib/settingsIndex.js` entry, the `dynamicColor.js` watcher and apply input, and the `circles` option of `gtk4WindowCss` /
`gtk3WindowCss` (they take `{leftButtons, rightButtons}`) with every branch that only served `circles: false`. No migration: nothing
migrates before Public Beta 1. With "App window shape" off nothing changes: the buttons keep the theme's look, as before.

**GTK 4** (written after the plain window button rules, which still hide the theme's icon and set the glyph images):

```css
windowcontrols { border-spacing: 6px; }
windowcontrols.start:dir(ltr) > button:first-child,
windowcontrols.start:dir(ltr) > image.icon:first-child:not(:only-child) { margin-left: 10px; }
windowcontrols.start:dir(ltr) > button:last-child,
windowcontrols.start:dir(ltr) > image.icon:last-child:not(:only-child) {
  margin-right: var(--andromeda-window-button-app-margin, 8px); }
windowcontrols > :first-child:nth-last-child(-n+2),
windowcontrols > :last-child:nth-child(-n+2) { --andromeda-window-button-app-margin: 4px; }
windowcontrols > button { min-width: 20px; min-height: 20px; padding: 0; }
windowcontrols:not(.empty) > button > image, window.maximized windowcontrols > button.maximize > image {
  -gtk-icon-size: 12px; min-width: 12px; min-height: 12px; padding: 4px; border-radius: 9999px;
  background-color: color-mix(in srgb, currentColor 12%, transparent); background-size: 12px 12px; }
/* hover 20%, press 28%; Close hover/press as in the table */
```

The selectors also cover the end group, RTL and default decorations, all scoped to `window:not(.chromium)`.

**GTK 3** (`button.titlebutton:not(.appmenu)` in `headerbar` and `.titlebar:not(headerbar)`; `.left` / `.right` are physical sides):
The first child of `.left` and the last child of `.right` get the window-edge inset. The opposite ends get the
app-facing inset. A visible GTK 3 title-button separator sits at the app end and adds one to the child count.
Buttons use `padding: 2px`, `margin-top: 8px`, `margin-bottom: 7px` and `background-size: 12px 12px`. GTK 3's 16 px
image and 4 px padding form a 20 px circle centered in the 35 px header before its bottom border. Fills use `alpha()`.

**Chromium, Brave, Chrome:** the circle stays on the button node.
- GTK 4 mode: image padding 2 px (Chromium's own 16 px icon + 4 px = 20 px), `background-size: 12px 12px`, the 12/20/28% fills and
  the Close colors always on. Header padding is 17 px (7 + 10) on each side with buttons.
- GTK 3 mode: the image keeps `color: transparent` with `padding: 0; margin: -2px` (a 12 px content box), the button gets
  `padding: 4px; background-origin: content-box; background-size: 12px 12px` and the 12% fill, so the glyph is 12 px at every scale
  (Rev 2's quirk: above scale 1 Chromium ignores `background-size` on buttons under 32 px). Header padding is 18 px on each side with buttons
  (8 + 10). If a gate shows the glyph filling the button anyway, adjust only these numbers and record them here.
- `features/dynamicColor.js` keeps watching `button-layout` (it decides `leftButtons` and `rightButtons`).

**Gates, by eye (owed to the user after a logout as well):** scales 1, 1.667, 2 and Large Text; light and dark; buttons on both
sides; a narrow Files window (nothing clipped, no breakpoint jump); a GTK 3 app; Brave in GTK mode; Close hovered. Check whether the
minus (6 px at 12 px) looks too short next to the X and the square; the mockup drew it at 8 px. If it does, lengthen only its path
(`M3 7h10a1 1 0 0 1 0 2H3a1 1 0 0 1 0-2z` gives 8 px at 12 px) and record it here.

**Can't be styled:** Telegram and other Qt apps that draw their own frame follow the side but keep their own buttons.
Some apps with a custom title bar ignore the side. The row says so; there is no workaround to build.

## The "Window buttons" row

GNOME's own key, `org.gnome.desktop.wm.preferences` `button-layout`. No Andromeda key and nothing saved or restored.

- This changes the rule in specs 82 and 93 that the extension never reads or writes `button-layout`. New rule: **only this
  row writes it, and only when the user changes the row.** The Shell side only reads it. Enabling, disabling, updating and
  uninstalling Andromeda never touch it. Add a one-line pointer to this spec in 82 and 93.
- Pure helpers in a new `lib/buttonLayout.js`, with a unit test:
  - `buttonSide(layout)`: `'left'` when `close` is before the colon, otherwise `'right'`. Without `close`, the side that
    has `minimize` or `maximize`; with none of them, `'right'`.
  - `moveButtons(layout, side)`: moves whichever of the three are present and never adds a missing one. Left puts
    `close,minimize,maximize` first on the left side. Right puts `minimize,maximize,close` last on the right side. Every other
    token (`appmenu`, `menu`, `icon`, `spacer`, unknown) keeps its side and order.
- Choosing Right `reset()`s the key when the result equals its default value, so the packaged default keeps applying.
- The row follows outside changes (GNOME Tweaks, `gsettings`) and is insensitive when the key isn't writable.
- Andromeda Settings has its own window buttons in the sidebar header. With them on the left the header reads "Settings" and
  the sidebar is at least 290 px wide, so the title isn't cut off. The window's title stays "Andromeda Settings".
- Windows in the overview already put their close button on the matching side (stock `windowPreview.js`). Andromeda's
  overview draws its own header, so `features/desksWindows.js` mirrors it: Close, app icon, title.
  In RTL, the overview maps logical Left to the physical right, matching Mutter.

# Part B: removed

"Hide bars when a window is maximized" shipped to Dev in version 40 (nightly-12132026, off by default) and was removed at the user's
request on 2026-12-13 after real use: the taskbar flickered, the top bar jumped when the overview opened, the rounded corners went
away with the bars, and the window got no desk of its own as macOS full screen does. The gain, mostly the top bar's height,
didn't justify about 3,000 lines that touched every feature reading the work area.

- "Always show Taskbar" off still gives a maximized window the taskbar's space.
- The key `hide-bars-when-maximized` is gone. A value left in dconf is ignored.
- Kept from that work: hot corner barriers that don't hold the pointer (spec 26 Rev 10), Stash comparing the work area it
  opened in (spec 127), and the restore position after Escape (spec 21).
- The full design and code are in git at 8920048b0.

# Settings

**Home screen** page, a new group **Windows** directly above **Taskbar**:

| Row | Kind | Subtitle |
|---|---|---|
| Window buttons | choice: Right, Left | Some apps that draw their own title bar keep their buttons on the right |

Add it to `lib/settingsIndex.js`, with search words for title bar, close, minimize and macOS. (Rev 2's "Circle backgrounds" row
was removed in Rev 3; its search words go to the Window buttons entry if they aren't there yet.)

# Checks

**Unit tests.** A: both generators with left, right, split and empty button layouts (Rev 3: the 20 px / 12 px values, the 10 px edge and 8 px app-facing margins with the lone-button overrides, the 17 px and 18 px Chromium header padding, and no `window-button-circles` anywhere); no `stroke` in any glyph; all four files written, deleted and
uninstalled; `tools/app-window-shape-test.js` updated. `lib/buttonLayout.js` with the packaged default, stock `appmenu:close`, an empty
string, no colon, unknown tokens, a split layout, and Right → Left → Right giving the original back.

**Gates for A, by eye, light and dark, at scale 1, 1.6666667 and 2, and with Large Text:** Files (narrow too, so nothing is
cropped), a GTK 3 app, and Brave in GTK mode, on both sides, floating and maximized, with Close hovered. Circles are round and
glyphs crisp at 1.6666667.

**Owed by the user, after signing out and in:** Telegram's button side.

# Differences from the mockup

- The Settings board is labeled Appearance; the Taskbar group is on the **Home screen** page, so the rows go there.
- The board shows the buttons on the left, as circles. The default is Right.
- The mockup's restore glyph is slightly simplified; today's is kept.

# Build notes

The app window shape probe uses `buttonSides()` so its expected stylesheets reflect split and empty layouts.

### Version 45 title bars

GTK 4 spaces window icons and circles 6 px apart in both directions. An icon in a mixed group loses the theme's
side margins, and an icon-only group keeps them. The compact inset counts the visible controls, so two circles
also use the 4 px regular or 0 px default app-facing inset. In GTK 3 the same insets follow the physical side box,
and GtkHeaderBar supplies the 6 px spacing. GTK shows the `icon` token when it can load a window icon.

The table gives expected control widths at scale 1 with the GTK 3 title-button separator hidden.

| Controls | Regular | Default decoration |
|---|---:|---:|
| One circle | 34 px | 30 px |
| Two circles | 60 px | 56 px |
| One circle plus a 16 px GTK 4 icon | 56 px | 52 px |
| One circle plus a 20 px icon (GTK 3 and the built-in GTK 4 start-side size) | 60 px | 56 px |
| Three circles | 90 px | 90 px |

An icon by itself measures 34 px in a regular libadwaita header and 30 px in a default decoration. It occupies
16 px on the built-in GTK 4 end side and 20 px on its start side, or 20 px in the built-in GTK 3 theme.

[Spec 82](82-app-window-shape.md#version-45-header-controls-and-high-contrast) covers the deeper header controls,
popover sizing and the High Contrast divider. `tools/app-window-shape-test.js` checks both icon orders, the
LTR/RTL insets and the GTK 3 separator count.

Measured on the host (GTK 4.24.2, libadwaita 1.10, GTK 3 built-in Adwaita, broadway, empty config) for v45: headers
38 px in every layout and direction; button, switch and entry stay 38 px six boxes deep in plain GTK 4 and libadwaita;
icon to circle 6 px in both orders; one button plus icon 4 px (regular) / 0 px (default) on the app side; lone Close
34/30 px and three buttons 90 px in GTK 4, libadwaita and GTK 3; libadwaita popover entries 34 px with 6/6 separators,
identical to stock; GTK 3 mixed group 60/56 px at the end side (67 px at the start side, where the stock separator is
visible); GTK 3 header 38 px (39 with a reserved subtitle); High Contrast backdrop divider #585048 on #fdfdfc (light)
and #9d9d9d on #303030 (dark) across the full width. Broadway sets no backdrop state on its own, so the backdrop
render set it on the window and header by hand with a second window present.
