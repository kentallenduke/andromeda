# 82 Googlebook windows for GTK apps

User request (2026-11-22): restyle libadwaita apps like Googlebook windows, and legacy GTK 3 apps as well.
Mockups: https://claude.ai/artifact/Lb5zkR2bXxDZjxGiqNknud (boards **Main** = this spec in light, **SplitDark** = a
split-view app in dark, **CaptionSpec** = measurements; **Stock** is today, **Target** is the real Googlebook
header, which is out of reach and not part of this spec).

Scope: **GTK 4** (libadwaita and plain GTK 4) **and GTK 3** apps, through the user `gtk.css` blocks, Flatpak
override and GTK 4 live reload that spec 20 built for app colors. One switch covers both toolkits.
Out of scope: Chromium/Electron, Qt and Firefox frames. Not reachable from CSS and not attempted: Googlebook's
app-name chip and its handle menu, removing the centered title, and merging a split view's two header bars.
**No app icon** (user decision 2026-11-22, after testing showed most GTK 4 apps set none). The extension leaves
`org.gnome.desktop.wm.preferences button-layout` to GNOME, and the stylesheets leave title-bar icon sizing alone.
[Spec 93 Rev 6](93-one-line-install.md#rev-6-2026-11-30-minimize-maximize-and-close-by-default-on-every-install)
sets the system default at install time. Ignore the icon on board Main.
[Spec 129 Part A](129-window-buttons-hidden-bars.md#part-a-window-buttons) defines the rounded glyphs and the Window buttons row that changes the GNOME key.

## Window and caption dimensions
| Measurement | dp |
|---|---|
| Window corner radius | 16 |
| Caption height | 42 |
| Window control slot width | 48 |
| Window control radius / inset | 16 / 8 (a 32 dp circle) |
| Margin after the last control slot | 8 |
| Reference app icon size | 24 |
| Reference app icon offset from the window edge | 12 + 4 = 16 |

AOSP WM Shell defines the same 16 dp freeform corner radius
(`desktop_windowing_freeform_rounded_corner_radius`) and 42 dp freeform caption height
(`freeform_decor_caption_height`). [AOSP WM Shell `dimen.xml`](https://android.googlesource.com/platform/frameworks/base/+/master/libs/WindowManager/Shell/res/values/dimen.xml)

Target in logical px: 16 px window corners, 42 px caption (36 px since [Rev 10](#rev-10-2026-12-15-36-px-title-bar), 38 px in Rev 9), 32 px header buttons (30 px since Rev 10) (pills; icon-only ones circles),
window buttons as a 32 px circle in a 48 px slot with no fill at rest (8% `currentColor` on hover, 16% pressed),
16 px from the window edge to the last circle. Square corners whenever Adwaita has them
(maximized, fullscreen, tiled, solid-csd).

**Cascade rule that shapes all the CSS below:** GTK (3 and 4) picks each property from the highest-priority
provider that matches, *before* comparing specificity. The user `gtk.css` (priority USER) therefore beats every
Adwaita rule, including Adwaita's more specific "0 px when maximized/tiled" rules. So each file must restate every
square-corner case itself, after the rounded rule.

Reading Adwaita's built-in stylesheets: GTK 4/libadwaita: a `gjs -m` script with `Adw.init()` and
`Gio.resources_lookup_data('/org/gnome/Adwaita/styles/gtk.css', 0)`. GTK 3: a legacy `gjs` script with
`imports.gi.versions.Gtk = '3.0'`, `Gtk.init(null)` and `/org/gtk/libgtk/theme/Adwaita/gtk-contained.css`
(needs a display; the manager has copies if you can't run it).

## Settings
- New key `app-window-shape` (b, default **true**), summary "Give GTK apps Googlebook window corners, title bar
  and window buttons (needs dynamic-color-apps)". The shape is **active** when the feature's own enable key,
  `dynamic-color-apps` and `app-window-shape` are all on, outside the greeter.
- One prefs row, a switch right after **Color apps** in the Wallpaper colors group (`prefsPages.js`):
  title **Googlebook windows**, subtitle "Rounder corners, a slimmer title bar and round window buttons in apps.
  Reopen apps to see changes". Sensitive only while both `dynamic-color-enabled` and `dynamic-color-apps` are on
  (sync from `changed::` on both; disconnect on destroy like the existing `syncCustom`). Add the row to the drawer
  settings search (spec 65) the same way Color apps is.

## GTK 4 stylesheet
New module `lib/appWindowShape.js` exports `WINDOW_FILE = 'andromeda-window.css'` and `gtk4WindowCss()`, which
returns exactly this text (static, no palette input). Tested 2026-11-22 in a GTK 4 `CssProvider` at USER priority:
0 parse errors; an `Adw.HeaderBar` with a text button, an icon button, a linked pair and a search entry measures
42 px tall, all of them 32 px, window-button slots 48 px with 32 px circles.

libadwaita 1.10 today, for reference: `:root { --window-radius: 15px }`, `window.csd { border-radius:
var(--window-radius) }` (its only use), and `window.csd.maximized/.fullscreen/.tiled*`, `window.solid-csd` set
`--window-radius: 0px`; `headerbar { min-height: 47px }`, `headerbar > windowhandle > box { padding: 6px 7px 7px 7px }`,
start/end boxes `border-spacing: 6px`; `windowcontrols > button { min-width: 24px; padding: 5px }`,
`windowcontrols > button > image { background-color: color-mix(in srgb, currentColor 10%, transparent);
border-radius: 100%; padding: 4px }` (15% hover, 30% active), `windowcontrols > .icon { margin: 9px }`;
`headerbar.default-decoration` is a 37 px variant with 22 px buttons. In GTK 4 `:root` is the window node, so the
radius must not be set on `:root` (it would round maximized windows).

```css
/* Generated by Andromeda (Googlebook windows); rewritten when the setting changes. */
window.csd { --window-radius: 16px; }
window.csd.maximized, window.csd.fullscreen, window.csd.tiled, window.csd.tiled-top,
window.csd.tiled-left, window.csd.tiled-right, window.csd.tiled-bottom,
window.solid-csd { --window-radius: 0px; }

headerbar, headerbar.default-decoration { min-height: 42px; }
headerbar > windowhandle > box,
headerbar.default-decoration > windowhandle > box { padding: 5px 8px; }
headerbar > windowhandle > box > box.start, headerbar > windowhandle > box > box.end,
headerbar > windowhandle > box > widget > box.start,
headerbar > windowhandle > box > widget > box.end { border-spacing: 4px; }
headerbar .title, windowtitle .title { font-weight: 600; }

/* Every header button and entry is 32 px tall (one 34 px linked group or entry would hold the row at 34).
   Only buttons placed directly in the header become pills, icon-only ones circles; buttons inside linked
   groups, split buttons and title widgets keep Adwaita's corners. */
headerbar button { min-height: 22px; }
headerbar entry, headerbar spinbutton { min-height: 32px; }
headerbar > windowhandle > box > box.start > button,
headerbar > windowhandle > box > box.end > button,
headerbar > windowhandle > box > widget > box.start > button,
headerbar > windowhandle > box > widget > box.end > button,
headerbar > windowhandle > box > box.start > menubutton > button,
headerbar > windowhandle > box > box.end > menubutton > button,
headerbar > windowhandle > box > widget > box.start > menubutton > button,
headerbar > windowhandle > box > widget > box.end > menubutton > button { border-radius: 999px; }
headerbar > windowhandle > box > box.start > button.image-button,
headerbar > windowhandle > box > box.end > button.image-button,
headerbar > windowhandle > box > widget > box.start > button.image-button,
headerbar > windowhandle > box > widget > box.end > button.image-button,
headerbar > windowhandle > box > box.start > menubutton > button.image-button,
headerbar > windowhandle > box > box.end > menubutton > button.image-button,
headerbar > windowhandle > box > widget > box.start > menubutton > button.image-button,
headerbar > windowhandle > box > widget > box.end > menubutton > button.image-button {
  min-width: 22px; }

/* Window buttons: a 32 px circle in a 48 px slot, no fill at rest. */
windowcontrols { border-spacing: 0; }
windowcontrols > button,
headerbar.default-decoration windowcontrols > button { min-width: 32px; min-height: 32px; padding: 0 8px; }
windowcontrols > button > image,
headerbar.default-decoration windowcontrols > button > image {
  -gtk-icon-size: 20px; padding: 6px; background-color: transparent; }
windowcontrols > button:hover > image,
headerbar.default-decoration windowcontrols > button:hover > image {
  background-color: color-mix(in srgb, currentColor 8%, transparent); }
windowcontrols > button:active > image,
headerbar.default-decoration windowcontrols > button:active > image {
  background-color: color-mix(in srgb, currentColor 16%, transparent); }
```

Why these numbers: 32 px children + 5 px padding top and bottom = the 42 px caption; Adwaita buttons are
`min-height` + 5 px vertical padding, so `min-height: 22px` gives 32. Window button: 20 px glyph (Googlebook 20 dp; Adwaita's 16 px glyphs look lost in the circle) + 6 px padding = the
32 px circle, + 8 px side padding = the 48 px slot; the 8 px box padding puts the close circle 16 px from the edge.

## GTK 3 stylesheet
`gtk3WindowCss()` in the same module returns the GTK 3 file (same name, `WINDOW_FILE`, in `gtk-3.0`). GTK 3 has no
CSS variables and no `color-mix()`: use `alpha(currentColor, x)`. GTK 3 can't clip a window's content to its frame,
which is why its themes round only the **top** corners; we keep that model, so GTK 3 bottom corners stay square.

**Two base themes.** The user runs **adw-gtk3** (`gtk-theme` `'adw-gtk3'`, `/usr/share/themes/adw-gtk3`); others run
GTK's built-in Adwaita. The file must give the same result over both, so it sets every box-model and background
property it relies on instead of assuming the theme's. Measured (gtk 3.24.52, adw-gtk3 6.5): both use the same
header-corner selector lists (Adwaita 8 px / header 7 px, adw-gtk3 15 / 15 px); stock title buttons have a 1 px
border, 6 px padding, `margin: 0 2px`; adw-gtk3 title buttons have no border or padding, a 24 px minimum, `margin: 0
4px` and a 10% fill at rest and in backdrop. Both: header `min-height: 46px` plus a 1 px bottom border (47 total),
children `margin-top/bottom: 6px`, buttons `min-height: 24px; padding: 4px 9px; border: 1px`, entries 34 px.
A bare `decoration` rule at USER priority would also hit menus' and tooltips' CSD popups (`.csd.popup decoration`,
`tooltip.csd decoration`), so ours is scoped to non-popup CSD windows.

The file (tested: parses with 0 errors in a GTK 3 `CssProvider`; over both themes a header bar measures 42 px, its
buttons and entries 32 px, title buttons a 32 px circle in a 48 px slot):
1. The header comment as in GTK 4.
2. Window corners:
```css
window.csd:not(.popup) > decoration { border-radius: 16px 16px 0 0; }
window.csd.maximized > decoration, window.csd.fullscreen > decoration, window.csd.tiled > decoration,
window.csd.tiled-top > decoration, window.csd.tiled-right > decoration, window.csd.tiled-bottom > decoration,
window.csd.tiled-left > decoration, window.solid-csd > decoration { border-radius: 0; }
```
3. Header bar corners: Adwaita GTK 3's seven rules, in this order, with their **selector lists copied verbatim**
   from GTK's built-in `gtk-contained.css` and only the corner declarations, values mapped 8px → 16px, 7px → 15px,
   0 → 0: (a) `.tiled .titlebar:not(headerbar), … .fullscreen headerbar` (14 selectors) → `border-radius: 0`;
   (b) `.background .titlebar:backdrop, .background .titlebar` → top-left/right 16px; (c) `.background.tiled
   .titlebar:backdrop, … .background.solid-csd .titlebar` (14) → top 0; (d) `window separator:first-child +
   headerbar:backdrop, … window headerbar:first-child` (4) → top-left 15px; (e) `window headerbar:last-child:backdrop,
   window headerbar:last-child` → top-right 15px; (f) `window stack headerbar:first-child:backdrop, …` (4) → both
   15px; (g) `window.tiled headerbar, …` (64 selectors) → both 0. Copying the lists keeps the theme's own
   first/last-child, stack and tiled logic intact inside our provider (adw-gtk3 uses the same lists).
4. Header and buttons:
```css
.titlebar:not(headerbar), headerbar,
.default-decoration.titlebar:not(headerbar), headerbar.default-decoration { min-height: 41px; padding: 0 8px; }
headerbar entry, headerbar spinbutton, headerbar separator:not(.sidebar), headerbar button {
  margin-top: 5px; margin-bottom: 4px; }
headerbar button { min-height: 22px; }
headerbar entry, headerbar spinbutton { min-height: 30px; }
.titlebar:not(headerbar) .title, headerbar .title { font-weight: 600; }
headerbar > button:not(.titlebutton) { border-radius: 9999px; }
headerbar > button.image-button:not(.titlebutton) { min-width: 22px; padding-left: 4px; padding-right: 4px; }
button.titlebutton:not(.appmenu),
.default-decoration.titlebar:not(headerbar) button.titlebutton,
headerbar.default-decoration button.titlebutton {
  min-width: 0; min-height: 0; padding: 8px; margin: 5px 5px 4px 5px; border-width: 0; border-radius: 9999px;
  background-color: transparent; background-image: none; box-shadow: none; }
/* GTK 3 boxes add 6 px between title buttons: 5 + 6 + 5 keeps neighbors 48 px apart, 8 at the window edge. */
button.titlebutton:not(.appmenu):first-child { margin-left: 8px; }
button.titlebutton:not(.appmenu):last-child { margin-right: 8px; }
button.titlebutton:hover:not(.appmenu), button.titlebutton:backdrop:hover:not(.appmenu) {
  background-color: alpha(currentColor, 0.08); background-image: none; box-shadow: none; }
button.titlebutton:active:not(.appmenu), button.titlebutton:hover:active:not(.appmenu) {
  background-color: alpha(currentColor, 0.16); background-image: none; box-shadow: none; }
button.titlebutton:backdrop:not(.appmenu) { background-color: transparent; background-image: none; }
/* 20 px glyphs like GTK 4 (GTK 3 sizes the pixbuf itself; the transform scales its painting only). */
button.titlebutton:not(.appmenu) > image { -gtk-icon-transform: scale(1.25); }
```
Numbers: the header's 1 px bottom border sits outside `min-height`, so 41 + 1 = 42, and the 32 px children + 5 px
above + 4 px below fill the 41. GTK 3 buttons are `min-height` + 4 + 4 padding + 1 + 1 border, so 22 → 32; entries
30 + 2 border = 32. Title button: 16 px glyph + 8 + 8 padding (border 0) = 32 circle, + 8 + 8 margin = 48 slot.
Every header button and entry gets the 32 px height (one 34 px linked group or search entry would hold the row at
34), but only `headerbar > button` (packed children; a GTK 3 menu button is a `button` node; title buttons sit in an
inner box) becomes a pill. Its 16 px glyphs are scaled 1.25× with `-gtk-icon-transform` to match GTK 4's 20 px.

## Restore glyph when maximized (user request 2026-11-22, photo of the Googlebook)
On a maximized window the middle window button shows Googlebook's restore glyph, two overlapping rounded squares
(the back one up and to the right), instead of the icon theme's `window-restore-symbolic`. Our own drawing, never
Google's drawable. CSS can't replace a theme icon, so the theme glyph is hidden and ours painted in its place:

- New file `RESTORE_FILE = 'andromeda-window-restore-symbolic.svg'` (exported from `lib/appWindowShape.js` with
  `restoreGlyphSvg()` returning exactly this text), written next to `WINDOW_FILE` in both `gtk-4.0` and `gtk-3.0`
  while the shape is active, deleted with it. It is filled paths only (GTK's symbolic recoloring rewrites fills),
  and the `-symbolic` name is required: without it `-gtk-recolor()` leaves the glyph #2e3436 (tested).
```svg
<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16">
  <path fill="#2e3436" fill-rule="evenodd" d="M4 5h5a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zm0.25 1.5a0.75 0.75 0 0 0-0.75 0.75v4.5a0.75 0.75 0 0 0 0.75 0.75h4.5a0.75 0.75 0 0 0 0.75-0.75v-4.5a0.75 0.75 0 0 0-0.75-0.75z"/>
  <path fill="#2e3436" d="M5 4a2 2 0 0 1 2-2h5a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-1V9.5h1a0.5 0.5 0 0 0 0.5-0.5V4a0.5 0.5 0 0 0-0.5-0.5H7a0.5 0.5 0 0 0-0.5 0.5v1H5z"/>
</svg>
```
- Appended to the GTK 4 CSS (after the window-button rules):
```css
/* Maximized: Googlebook's restore glyph (two overlapping squares) instead of the theme's. */
window.maximized windowcontrols > button.maximize > image {
  -gtk-icon-size: 0; min-width: 20px; min-height: 20px;
  background-image: -gtk-recolor(url("andromeda-window-restore-symbolic.svg"));
  background-size: 20px 20px; background-position: center; background-repeat: no-repeat; }
```
- Appended to the GTK 3 CSS (after the title-button rules):
```css
/* Maximized: Googlebook's restore glyph (two overlapping squares) instead of the theme's. */
.maximized button.titlebutton.maximize > image { -gtk-icon-transform: scale(0); }
.maximized button.titlebutton.maximize {
  background-image: -gtk-recolor(url("andromeda-window-restore-symbolic.svg"));
  background-size: 20px 20px; background-position: center; background-repeat: no-repeat; }
```
- `url()` resolves against the stylesheet's own folder, which Flatpak apps see through the same mirror as the CSS.
  Tested 2026-11-22: parses with 0 errors in GTK 4 and GTK 3; a maximized GTK 4 window and a GTK 3 window tagged
  `.maximized` (adw-gtk3) draw the two squares in the button's text color (a red `color` turns the glyph red), and the
  hover circle still paints behind it. Unmaximized and tiled windows keep the theme's maximize glyph.

## Writing it (`features/dynamicColor.js`)
- Add `windowShape` to the apply inputs: `inputs.apps && this._settings.get_boolean('app-window-shape')`; connect
  `changed::app-window-shape` to `_queueApply()` next to `dynamic-color-apps`.
- `_applyApps()`, for each of gtk-4.0 and gtk-3.0: when `windowShape`, write `WINDOW_FILE` with that toolkit's CSS
  (`writeText` skips unchanged content); otherwise delete it. Each block becomes
  `GTK_BLOCK_START\n@import url("andromeda-colors.css");\n@import url("andromeda-window.css");\nGTK_BLOCK_END\n`
  (the window line only while `windowShape`; colors always first). `stripAppBlocks()` already removes the whole
  block by its markers.
- Call `_reloadRunningApps()` when the gtk-4.0 colors file, the gtk-4.0 window file or the gtk-4.0 `gtk.css`
  changed (today only the colors file). GTK 3 has no reload path: apps pick it up when reopened.
- `_removeApps()` also deletes `WINDOW_FILE` from both directories.
- The Flatpak override from spec 20 already exposes `xdg-config/gtk-3.0` and `gtk-4.0`; no change.

- Side effect to expect: Xwayland apps without client decorations get frames from `mutter-x11-frames`, a GTK 4
  program that reads the same `gtk-4.0/gtk.css`, so those frames get the GTK 4 header and button sizes (not the
  radius; see Known limits).

## Known limits (review 2026-11-22, accepted)
- **Plain GTK 4 apps** (no libadwaita) and `mutter-x11-frames` use GTK's built-in theme, which hard-codes
  `window.csd { border-radius: 8px 8px 0 0 }` with no variable: they get every size here but keep 8 px top corners.
  Overriding `border-radius` on `window.csd` would also reshape libadwaita's own rule and GTK's popup/message windows;
  revisit only if the user asks.
- Turning off **Wallpaper colors** itself (the feature's enable key) removes the files but doesn't live-reload open
  GTK 4 apps (the reload needs the feature enabled); they change when reopened, as their colors already did (spec 20).
  Turning off Googlebook windows or Color apps does reload live.
- **No app icon.** GTK 4 draws the `icon` layout token from `gtk_window_get_icon_name()` or the process default icon
  name, and `GtkApplication` sets neither (tested 2026-11-22: an `Adw.ApplicationWindow` without `icon-name` gets no
  icon; the empty start `windowcontrols` is hidden, so CSS can't reserve room; GTK 4 has no `menu` token). A Shell-drawn
  chip was offered and declined; then the user dropped the icon entirely, so `button-layout` stays the user's.

## Rev 2 (2026-11-23): window buttons no wider than Adwaita's
User report: resizing Nautilus (and other apps) crops the window buttons at some widths. Cause: libadwaita apps
pick their wide/narrow layout with `AdwBreakpoint` widths tuned for stock header sizes, and `AdwBreakpointBin` clips
a child that needs more than the window gives it. The 48 px slots made the three window buttons 144 px wide against
Adwaita's 108 (measured in a GTK 4 `CssProvider`), so Nautilus 51.1's wide header asked for 783 px instead of 737
and its narrow one 387 px in a 360 px window (journal: "NautilusShortcutManager … exceeds NautilusWindow width").
Rule from now on: **no header part may be wider than Adwaita's**; Googlebook spacing gives way to that.

- GTK 4 (review round 2: every button count and the default decoration must match stock, not only three buttons):
  `windowcontrols { border-spacing: 3px; }` (Adwaita's), `windowcontrols > button` side padding **1 px** (slot
  32 + 1 + 1 = 34, Adwaita's). Header box side padding back to Adwaita's: `headerbar > windowhandle > box` →
  `padding: 5px 7px`, `headerbar.default-decoration > windowhandle > box` → `padding: 5px 4px` (stock 4 px). The
  default decoration keeps Adwaita's 30 px slot: `headerbar.default-decoration windowcontrols > button
  { min-width: 28px; min-height: 32px; padding: 0 1px; }` and its image `padding: 4px` (20 px glyph, a 28 px circle).
  Comment becomes "a 32 px circle in Adwaita's 34 px slot (28 in 30 for the default decoration), no fill at rest".
  Measured in a GTK 4 `CssProvider` against stock (empty config): one, two and three buttons 34 / 71 / 108 px,
  a default-decoration header with three buttons 188 px, an `Adw.HeaderBar` with three buttons 126 px, all equal
  to stock. The last circle sits 7 + 1 = 8 px from the window edge.
  Review round 3: GTK's built-in theme (plain GTK 4 apps, `GTK_THEME=Default`/`Adwaita`) gives the window-button image
  a 30 px minimum, so the shared image rule also sets `min-width: 20px; min-height: 20px;` (the glyph size). Measured
  plain GTK 4 under the built-in theme: three-button header 232 stock → 251 without it → 221 with it; default
  decoration 203 → 229 → 199. adw-gtk3 and libadwaita widths unchanged by it.
- GTK 3 (no breakpoints, so no clipping, but the same look): title buttons `margin: 5px 0 4px 0`, and the
  first-child/last-child edge-margin rules are removed (the header's 8 px padding puts the last circle 8 px from the
  edge like GTK 4; neighbors 32 + 6 box spacing = 38 px apart). The comment above the title-button rule says so.
- **Chromium/Brave in GTK mode** (session 04, from Chromium's `ui/gtk/nav_button_provider_gtk.cc`): Chromium builds
  its own node chain `window.background.csd[.maximized].chromium > headerbar.header-bar.titlebar > windowcontrols >
  button.titlebutton.{minimize|maximize|close} > image`, paints the button node's background and frame over the
  whole button, then the image node's background at the image's own min size, then a 16 px theme icon (it ignores
  `-gtk-icon-size`), with a fixed 6 px between buttons. adw-gtk3's `libadwaita-tweaks.css` gives
  `.background.chromium windowcontrols > button` a 10% fill and 100% radius, so our padding made gray oval pills, and
  maximized windows would get our restore glyph under Chromium's own. Appended to the GTK 4 sheet, after the
  restore-glyph rule:
```css
/* Chromium/Brave in GTK mode: it paints the button node itself and draws its own 16 px icons. */
.background.chromium windowcontrols > button {
  min-width: 0; min-height: 0; padding: 0; margin: 0; background: none; box-shadow: none; }
.background.chromium windowcontrols > button > image { min-width: 0; min-height: 0; padding: 8px; }
.background.chromium.maximized windowcontrols > button.maximize > image {
  background-image: none; min-width: 0; min-height: 0; }
```
  16 px icon + 8 + 8 = a 32 px circle (the general hover/active image rules give the 8%/16% fill); three buttons =
  3 × 32 + 2 × 6 = 108 px, Adwaita's footprint.
- Known limit: Nautilus 51.1 already asked for 737 px in windows down to ~687 px before spec 82 (journal 11-21, stock
  font), so its own breakpoint can still crop its end buttons in that range; that is upstream and not ours.

## Rev 3 (2026-11-23): Googlebook restore glyph in maximized Chromium/Brave
User report (screenshot): Brave in GTK mode, maximized, shows Adwaita's own `window-restore-symbolic` (a small thick
square) instead of the two overlapping squares every other app gets. Rev 2 switched our glyph off for Chromium because
Chromium always paints its theme icon on top. From `ui/gtk/nav_button_provider_gtk.cc` (main): GTK 4 Chromium looks
the 16 px icon up by name in the icon theme, then masks it (`CAIRO_OPERATOR_IN`) with
`GtkStyleContextGetColor(image_context)`, the **image** node's `color`. The button node's background, the image node's
background and the icon are painted in that order, each centered. So:
- the image node gets `color: transparent`: Chromium's mask then erases the theme icon;
- the button node (which keeps the real header foreground) paints our glyph and the hover/active circle, since
  anything `currentColor`-based on the image is now transparent. With the Rev 2 Chromium rules the button box equals
  the image box (0 padding, 16 + 8 + 8 = 32 px), so a 9999px radius on the button gives the same 32 px circle.

Replaces the last Chromium rule of the GTK 4 sheet (`.background.chromium.maximized … > image { background-image:
none; … }`) with:
```css
/* Maximized Chromium: it masks its theme restore icon with the image's color, so the image goes transparent and the
   button, which keeps the header's color, draws Googlebook's glyph and the hover/active circle. */
.background.chromium.maximized windowcontrols > button.maximize > image {
  color: transparent; background-image: none; min-width: 0; min-height: 0; }
.background.chromium.maximized windowcontrols > button.maximize {
  border-radius: 9999px;
  background-image: -gtk-recolor(url("andromeda-window-restore-symbolic.svg"));
  background-size: 16px 16px; background-position: center; background-repeat: no-repeat; }
.background.chromium.maximized windowcontrols > button.maximize:hover {
  background-color: color-mix(in srgb, currentColor 8%, transparent); }
.background.chromium.maximized windowcontrols > button.maximize:active {
  background-color: color-mix(in srgb, currentColor 16%, transparent); }
```
16 px matches Chromium's other three icons. GTK 3 is unchanged (no Chromium rules there). Tests: the restore-glyph
selector list in `tools/app-window-shape-test.js` now has two entries (the general image rule and the Chromium
button rule, in that order); the Chromium image rule has `color: transparent;` and `background-image: none;` and comes
after the general rule; the Chromium button rule and its `:hover` (8%) / `:active` (16%) rules exist.
Live check (manager): Brave in GTK mode in a nested shell at 1.667, maximized: overlapping-squares glyph, same color
and size as the minimize/close glyphs, 8%/16% circle on hover/press, nothing of the stock square; restored window
unchanged (Chromium's own `window-maximize-symbolic`).

## Rev 4 (2026-11-23): Chromium/Brave window buttons off the window edge
User report (screenshot): in Brave's GTK mode the close button sits against the window's right edge, in the 16 px
corner curve. In `ui/gtk/nav_button_provider_gtk.cc` (main), `RedrawImages()` reads the padding of the node
`window.background.csd[.maximized] > headerbar.header-bar.titlebar` (`headerbar.default-decoration.titlebar` for app
frames) into `top_area_spacing_`, the inset Chromium keeps between its window buttons and the frame edges. Our sheet
pads only `headerbar > windowhandle > box`, a node Chromium never builds, so its header padding is 0 and the 32 px
close button touches the edge. Left and right padding only: top/bottom padding would count against the top-area
height and make Chromium scale the buttons down.

Add after the Rev 2 Chromium image rule (`.background.chromium windowcontrols > button > image { … }`) of the GTK 4 sheet:
```css
/* Chromium keeps its window buttons inside the header node's padding (7 px, like the other apps' headers). */
.background.chromium headerbar.titlebar { padding-left: 7px; padding-right: 7px; }
```
The user picked 7 px from live previews of 7 and 12 px. GTK 3 is unchanged (no Chromium rules there). Tests
(`tools/app-window-shape-test.js`): the GTK 4 sheet has exactly one `.background.chromium headerbar.titlebar` rule,
with `padding-left: 7px` and `padding-right: 7px` and no `padding-top`/`padding-bottom`/`padding:` shorthand; GTK 3 still
has no Chromium rules.
Live check (manager): Brave in GTK mode, restored and maximized: the close button's glyph sits 7 px further from the
right edge than before, all three buttons stay 32 px with the same spacing, the toolbar row isn't taller.

## Rev 5 (2026-11-29): Chromium/Brave window glyphs drawn at 20 px by GTK
User report (screenshot, desktop AW2725Q at scale 1.5): in Brave's GTK mode one stroke of the close X is heavier than
the other, and the glyphs are smaller than in libadwaita apps such as Ptyxis (11 px vs 15 px wide). Cause, from
`ui/gtk/nav_button_provider_gtk.cc` and a nested Brave (Brave Origin 1.100.58, GTK 4, adw-gtk3-dark): Chromium
renders the whole button (button and image backgrounds, then its 16 px theme icon) into a bitmap at the next integer
scale and pastes it into the window. At 1.5, when the button sits on an odd logical px (it is placed from the window's
right edge, so this follows the window width) the bitmap lands on a half physical px in x and y; the resample keeps the
`\` stroke sharp and smears the `/` stroke thin. Measured mirror asymmetry of the X (0 = even): 0.44 on odd-width
windows, 0.19 on even ones, 0.01 at 1.667. Painting our own glyph on the button at 16 px gives identical pixels (same
bitmap); a 20 px glyph is thick enough that both strokes look even at 1.5, and it is the size every other app gets
(`-gtk-icon-size: 20px` above). The half-pixel placement itself is Chromium's and stays.

So every Chromium window button gets Rev 3's treatment: the image node goes `color: transparent` (Chromium masks its
theme icon with that color, so the icon disappears) and the button node, which keeps the header's color, draws the
theme's own glyph through `-gtk-icontheme()` (the current icon theme, recolored like a symbolic icon) at 20 px, plus
the hover/active circle. The button box stays 16 + 8 + 8 = 32 px (Chromium sizes the button from its 16 px icon), so
spacing, the 7 px edge inset and the 32 px circle are unchanged.

In the GTK 4 sheet, replace everything from the Rev 2 Chromium comment
(`/* Chromium/Brave in GTK mode: it paints the button node itself and draws its own 16 px icons. */`) to the end of
the sheet with exactly:
```css
/* Chromium/Brave in GTK mode: it paints the button node, the image node and then its own 16 px theme icon, masked
   with the image's color, into one bitmap at the next integer scale. At 1.5 that bitmap can land on a half pixel and
   leave one stroke of the X thin, so the image goes transparent (erasing the icon) and the button, which keeps the
   header's color, draws the theme glyph at 20 px like the other apps, plus the hover/active circle. */
.background.chromium windowcontrols > button {
  min-width: 0; min-height: 0; padding: 0; margin: 0; background: none; box-shadow: none; }
.background.chromium windowcontrols > button > image {
  min-width: 0; min-height: 0; padding: 8px; color: transparent; background-image: none; }
.background.chromium windowcontrols > button {
  border-radius: 9999px; background-size: 20px 20px; background-position: center; background-repeat: no-repeat; }
.background.chromium windowcontrols > button.minimize { background-image: -gtk-icontheme("window-minimize-symbolic"); }
.background.chromium windowcontrols > button.maximize { background-image: -gtk-icontheme("window-maximize-symbolic"); }
.background.chromium windowcontrols > button.close { background-image: -gtk-icontheme("window-close-symbolic"); }
.background.chromium windowcontrols > button:hover {
  background-color: color-mix(in srgb, currentColor 8%, transparent); }
.background.chromium windowcontrols > button:active {
  background-color: color-mix(in srgb, currentColor 16%, transparent); }
/* Chromium keeps its window buttons inside the header node's padding (7 px, like the other apps' headers). */
.background.chromium headerbar.titlebar { padding-left: 7px; padding-right: 7px; }
/* Maximized: Googlebook's restore glyph. The general maximized image rule above also matches Chromium's image and
   outranks the Chromium image rule, so this one takes its size and glyph back off. */
.background.chromium.maximized windowcontrols > button.maximize > image {
  color: transparent; background-image: none; min-width: 0; min-height: 0; }
.background.chromium.maximized windowcontrols > button.maximize {
  background-image: -gtk-recolor(url("${RESTORE_FILE}")); }
```
The second `.background.chromium windowcontrols > button` rule is separate on purpose: it must come after the rule
with the `background: none` shorthand. The maximized-only `:hover`/`:active` rules of Rev 3 go (the general Chromium
button rules cover them). Non-Chromium rules and the GTK 3 sheet are unchanged (GTK 3 still has no Chromium rules).

Tests (`tools/app-window-shape-test.js`), replacing the Rev 2/3 Chromium assertions that no longer hold:
- the Chromium image rule (`.background.chromium windowcontrols > button > image`) comes after the shared image rule
  and has `min-width: 0`, `min-height: 0`, `padding: 8px`, `color: transparent` and `background-image: none`;
- a later `.background.chromium windowcontrols > button` rule has `border-radius: 9999px` and
  `background-size: 20px 20px`, and comes after the rule containing `background: none`;
- exactly one rule each for `button.minimize`, `button.maximize`, `button.close` under `.background.chromium
  windowcontrols > `, with `-gtk-icontheme("window-minimize-symbolic")`, `("window-maximize-symbolic")`,
  `("window-close-symbolic")` respectively;
- `.background.chromium windowcontrols > button:hover` has the 8% mix and `:active` the 16% mix, and no
  `.background.chromium.maximized … :hover`/`:active` rules remain;
- the restore glyph is still referenced only by the general maximized image rule and the Chromium maximized button
  rule (existing selector-list check), the maximized Chromium image rule still follows the general one, and the sheet
  contains no `16px 16px`;
- the GTK 4 sheet still has exactly one `.background.chromium headerbar.titlebar` rule (Rev 4 check).

Review round 1: adw-gtk3's GTK 4 sheet outlines the window-button image in High Contrast
(`@media (prefers-contrast: more) { windowcontrols > button > image { box-shadow: inset 0 0 0 1px
color-mix(in srgb, currentColor var(--border-opacity), transparent); } }`, 50% there). The transparent image color
hides that outline in Chromium, so the button node draws it instead. Add right after the Chromium `:active` rule:
```css
/* High Contrast: the theme outlines the image with its color, which is transparent here, so the button does. */
@media (prefers-contrast: more) {
  .background.chromium windowcontrols > button {
    box-shadow: inset 0 0 0 1px color-mix(in srgb, currentColor 50%, transparent); } }
```
Test: the GTK 4 sheet has exactly one `@media (prefers-contrast: more)` block; it contains a
`.background.chromium windowcontrols > button` rule whose box-shadow is `inset 0 0 0 1px` with a 50% currentColor
mix, and it comes after the Chromium rule with `box-shadow: none`.

Live check (manager): Brave in GTK mode in a nested shell at 1.5 (3840x2160) and 1.667 (2560x1600), restored on an
odd and an even window width, and maximized: minimize, maximize/restore and close glyphs 20 px, both strokes of the X
equally heavy, glyph color = the header's foreground, 8%/16% circle on hover/press, buttons 32 px apart as before, no
stock 16 px icon showing through. Libadwaita/GTK 4 apps unchanged.

## Window radius used by the Shell
`lib/splitDivider.js` (`ADWAITA_WINDOW_RADIUS = 15`, spec 73 Rev 6) and `lib/windowFillets.js` cut their corner
caps to the app windows' radius. Export `appWindowRadius(settings)` from `lib/appWindowShape.js`: 16 while the
shape is active, else `ADWAITA_WINDOW_RADIUS` (keep that constant and its name). Both read it where they compute
`_radius`/`radius` now (still × `scale_factor`), from the extension settings their callers already hold; pass the
settings in if they don't. Reading it at construction is enough (apps must be reopened for the shape too).

## Tests
- `tools/app-window-shape-test.js` (joins `tools/run-unit-tests.sh` automatically): both CSS strings have balanced braces; GTK 4: `--window-radius: 16px` appears only in a `window.csd {` rule,
  never on `:root`, and all seven 0 px selectors are listed; GTK 3: no `var(`, no `color-mix`, no `--`; no bare
  `decoration {` rule (only `window.csd:not(.popup) > decoration` and the square list); the rules (a)–(g) have
  14, 2, 14, 4, 2, 4 and 64 selectors with values only from {16px, 15px, 0}; `appWindowRadius`
  with each of the three keys off → 15, all on → 16.
- Probe step `appWindowShape` (its own file under `tools/probe/` if steps live in modules there, else in
  `tools/probe/probe-ext/extension.js`; add it and `lib/appWindowShape.js` to the `color` entry of
  `tools/probe/coverage.json`). The probe has a temporary HOME. With the defaults: `gtk-4.0/andromeda-window.css` equals
  `gtk4WindowCss()` and `gtk-3.0/andromeda-window.css` equals `gtk3WindowCss()`; both blocks import colors then
  window. `app-window-shape` off → both window files and their imports gone, colors imports kept; on again → back.
  `dynamic-color-apps` off → window files gone. `button-layout` is the same before, while on, and after each toggle,
  and no `andromeda/window-shape.json` is ever written.
- The existing checks in the QS lock/disable block of `tools/probe/probe-ext/extension.js` ("disable keeps title bar
  buttons", "reenable keeps title bar buttons", "rebase keeps title bar buttons") stay exactly as on master.
- Live check (manager): both CSS files parse without errors in a real `Gtk.CssProvider` (GTK 4 and GTK 3); a
  libadwaita window and a GTK 3 window with a header bar in a nested shell at scale 1, 1.667 and 2 and with Large
  Text match board Main (GTK 3: top corners only); square corners when maximized or tiled; a split-view app keeps
  working headers.

## Rev 6 (2026-11-29): Googlebook window shadows and border
User request (2026-11-29): match the drop shadows on application windows to the Googlebook's.

**Source** (the Googlebook's Android WM Shell, as shipped): `DesktopModeWindowDecoration` gives every freeform (not
maximized) app window two box shadows plus a 1 dp border through SurfaceFlinger: the styles
`BoxShadowParamsKey{Focused,Unfocused}` + `BoxShadowParamsAmbient{Focused,Unfocused}` and
`BorderSettings{Focused,Unfocused}{Light,Dark}`, the border chosen from the app's theme. The path is gated by the
`com.android.window.flags.enable_freeform_box_shadows_v2` flag, which is **enabled** on the device, so the older
single `shadow_radius` path (`freeform_decor_shadow_{focused,unfocused}_thickness` 20/5 dp) is unused.
`DesktopConfigImpl.useWindowShadow()` is true for unfocused windows too (`persist.wm.debug.desktop_use_window_shadows`
defaults to true). Values from WM Shell `res/values/styles.xml`; the desktop overlay overrides none of them:

| Style | blur | offset y | spread | color |
|---|---|---|---|---|
| BoxShadowParamsKeyFocused | 24 dp | 0 | 0 | `#19000000` (black 9.8%) |
| BoxShadowParamsAmbientFocused | 24 dp | 16 dp | 0 | `#33000000` (black 20%) |
| BoxShadowParamsKeyUnfocused | 12 dp | 0 | 0 | `#0a000000` (black 3.9%) |
| BoxShadowParamsAmbientUnfocused | 12 dp | 6 dp | 0 | `#1f000000` (black 12.2%) |
| BorderSettingsFocusedLight | 1 dp stroke | | | `#4dbdc1c6` (#bdc1c6 at 30.2%) |
| BorderSettingsUnfocusedLight | 1 dp stroke | | | `#32bdc1c6` (#bdc1c6 at 19.6%) |
| BorderSettingsFocusedDark | 1 dp stroke | | | `#579aa0a6` (#9aa0a6 at 34.1%) |
| BorderSettingsUnfocusedDark | 1 dp stroke | | | `#339aa0a6` (#9aa0a6 at 20%) |

All offsets x are 0. As everywhere in this spec, 1 dp = 1 logical px, and Android's blur radius is used as the CSS
blur radius. The border becomes an outer 1 px ring (`0 0 0 1px`), which is where Adwaita already draws its 5% ring.

**Stock today** (libadwaita 1.10 `gtk.css`, rule order as shipped): `window.csd { box-shadow: 0 0 14px 5px RGB(0 0
0/15%), 0 0 5px 2px RGB(0 0 0/10%), 0 0 0 1px RGB(0 0 0/5%); outline: 1px solid RGB(255 255 255/7%); outline-offset:
-1px }`, `window.csd:backdrop { box-shadow: 0 0 14px 5px transparent, 0 0 10px 5px RGB(0 0 0/8%), 0 0 0 1px RGB(0 0
0/5%); transition: box-shadow 200ms ease-out }`, `prefers-contrast: more` variants with an 80% black ring, and
tiled / maximized / fullscreen / solid-csd rules that this revision must not override. GTK 3 Adwaita and adw-gtk3
put the shadow on `decoration` (`decoration:backdrop` for unfocused).

**Cascade:** the user `gtk.css` beats every Adwaita rule regardless of specificity (see the cascade rule at the top),
so the shadow rules exclude every state that must keep Adwaita's look with `:not()` instead of restating Adwaita's
tiled, maximized and solid-csd shadows. Unfocused = `:backdrop`. Adwaita's 200 ms backdrop transition is kept (no
`transition` here).

### GTK 4 (`gtk4WindowCss()`, appended at the end)
Let `F` be `window.csd:not(.tiled):not(.tiled-top):not(.tiled-left):not(.tiled-right):not(.tiled-bottom):not(.maximized):not(.fullscreen):not(.solid-csd)`
(build it once from a list in JS; the emitted text must spell it out in full in every rule).

```css
/* Googlebook window shadows (WM Shell BoxShadowParams Key + Ambient and BorderSettings): a 1 px ring, a centered
   shadow and a lower one; lighter when unfocused. Tiled, maximized, fullscreen and solid-CSD windows don't match,
   so they keep the theme's rules. */
F { outline: none;
  box-shadow: 0 0 0 1px rgba(189, 193, 198, 0.302), 0 0 24px rgba(0, 0, 0, 0.098), 0 16px 24px rgba(0, 0, 0, 0.2); }
F:backdrop {
  box-shadow: 0 0 0 1px rgba(189, 193, 198, 0.196), 0 0 12px rgba(0, 0, 0, 0.039), 0 6px 12px rgba(0, 0, 0, 0.122); }
@media (prefers-color-scheme: dark) {
  F { box-shadow: 0 0 0 1px rgba(154, 160, 166, 0.341), 0 0 24px rgba(0, 0, 0, 0.098), 0 16px 24px rgba(0, 0, 0, 0.2); }
  F:backdrop {
    box-shadow: 0 0 0 1px rgba(154, 160, 166, 0.2), 0 0 12px rgba(0, 0, 0, 0.039), 0 6px 12px rgba(0, 0, 0, 0.122); } }
@media (prefers-contrast: more) {
  F { box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.8), 0 0 24px rgba(0, 0, 0, 0.098), 0 16px 24px rgba(0, 0, 0, 0.2); }
  F:backdrop {
    box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.8), 0 0 12px rgba(0, 0, 0, 0.039), 0 6px 12px rgba(0, 0, 0, 0.122); } }
```
`outline: none` drops Adwaita's 7% white inner outline (the Googlebook has none; its dark-theme ring replaces it).
The high-contrast block comes last so it wins over the dark block, as Adwaita's does. Message dialogs
(`window.csd.dialog.message`) match `F` and get the window shadow, like Googlebook freeform windows.
Parse-checked 2026-11-29 in a GTK 4 `CssProvider`: 0 errors.

### GTK 3 (`gtk3WindowCss(dark)`, appended at the end)
GTK 3 has no media queries, so the function takes the same `gtk3Dark` flag the colors file uses
(`features/dynamicColor.js` `_applyApps()` passes `inputs.gtk3Dark`; every other caller passes it too). Let `G` be
`window.csd:not(.popup):not(.tiled):not(.tiled-top):not(.tiled-left):not(.tiled-right):not(.tiled-bottom):not(.maximized):not(.fullscreen):not(.solid-csd)`
and the ring colors the light pair (0.302 / 0.196 of 189, 193, 198) or, with `dark`, the dark pair (0.341 / 0.2 of
154, 160, 166):

```css
/* Googlebook window shadows (see the GTK 4 file). */
G > decoration {
  box-shadow: 0 0 0 1px <focused ring>, 0 0 24px rgba(0, 0, 0, 0.098), 0 16px 24px rgba(0, 0, 0, 0.2); }
G:backdrop > decoration {
  box-shadow: 0 0 0 1px <unfocused ring>, 0 0 12px rgba(0, 0, 0, 0.039), 0 6px 12px rgba(0, 0, 0, 0.122); }
```
GTK 3 grows the window's shadow margin to the box-shadow extents itself (`get_shadow_width` takes the max of the
decoration margin and the shadow extents), so no `margin` is set. `messagedialog.csd` (its own CSS name) and popups
don't match and keep the theme's shadow. Parse-checked 2026-11-29 in a GTK 3 `CssProvider`: 0 errors.

### Not covered
Chromium/Brave, Electron, Firefox and Qt windows draw their own shadows (as for the rest of this spec). Andromeda's
Shell code doesn't paint window shadows; overview previews show the app's own (now Googlebook) shadow.

### Tests (Rev 6)
- `tools/app-window-shape-test.js`: GTK 4 has exactly the six shadow rules above with these exact `box-shadow`
  values (light, light backdrop, dark ×2 inside `@media (prefers-color-scheme: dark)`, high contrast ×2 inside
  `@media (prefers-contrast: more)`, in that order), each selector excludes all eight states, and `outline: none`
  is set only in the light focused rule; GTK 3 `gtk3WindowCss(false)` and `gtk3WindowCss(true)` each have the two
  `> decoration` rules with the light or dark ring, every selector excludes `.popup` and the eight states, and the
  Rev 1 GTK 3 checks (no `var(`, `color-mix`, `--`, bare `decoration {`) still hold for both. Keep every existing
  assertion passing; scope assertions that list "values only from {16px, 15px, 0}" to the radius rules they meant.
- Probe step `appWindowShape`: the GTK 3 file equals `gtk3WindowCss(<the feature's gtk3Dark>)` (compute it the way
  `features/dynamicColor.js` does from `org.gnome.desktop.interface`, read only).
- Live check (manager): a libadwaita app, a plain GTK 4 app and a GTK 3 app, focused and unfocused, light and
  dark, at scale 1, 1.667 and 2: the ring and both shadows show, maximized and tiled windows have none of them, and
  Adwaita's tiled 1 px border is unchanged.

### Rev 6 review round 1 (2026-11-29)
- **Fixed extents.** The focused (24 px) and backdrop (12 px) shadows have different extents, so GTK would resize
  the window's shadow margin on every focus change and through the whole 200 ms transition (libadwaita pads its
  backdrop with a transparent shadow for this reason). Both states now list the same five shadows in the same
  order, the unused pair transparent, so the extents never change and the transition crossfades:
  - focused: `0 0 0 1px <focused ring>, 0 0 24px rgba(0, 0, 0, 0.098), 0 16px 24px rgba(0, 0, 0, 0.2), 0 0 12px transparent, 0 6px 12px transparent`
  - backdrop: `0 0 0 1px <backdrop ring>, 0 0 24px transparent, 0 16px 24px transparent, 0 0 12px rgba(0, 0, 0, 0.039), 0 6px 12px rgba(0, 0, 0, 0.122)`
  Same in GTK 3 (`> decoration`), dark and high-contrast variants (only the ring differs).
- **Chromium/Brave in GTK title bar mode get it too** (correcting "Not covered"): Chromium's GTK frame provider
  paints its frame from a `window.background.csd.chromium` node, which matches these rules. Kept on purpose: the
  request covers application windows and this spec already styles Brave. Without the GTK title bar, Chromium still
  draws its own shadow. Live check: a restored Brave window, focused and not, shows the ring and both shadows.
- **Test:** collect every GTK 4 rule (top level and inside `@media`) that sets `box-shadow` or `outline`; apart from the
  Chromium button rules from Revs 2 and 5, they must be exactly the six window rules. Likewise in GTK 3, apart from the
  title-button rules: exactly the two `> decoration` rules.

## Rev 7 (2026-12-01): restore glyph without a size-0 theme icon
Bug (probe, Beta 4.1 prep): the GTK 4 maximized rule hides the theme's restore icon with `-gtk-icon-size: 0`. GTK asks
the icon theme for a 0 px icon on every redraw of a maximized GTK 4 window and logs two Gtk-CRITICALs each time
(`gtk_icon_theme_lookup_by_gicon: assertion 'size > 0' failed`, `gtk_icon_paintable_is_symbolic: assertion
'GTK_IS_ICON_PAINTABLE (icon)' failed`): ~900 lines in the taskbar probe step at 1.667 and in every real app's log.

- GTK 4 general maximized rule: keep the image at the normal `-gtk-icon-size: 20px` (drop the `0`) and hide only the
  theme glyph with `-gtk-icon-filter: opacity(0)`. The image's `background-image` (our recolored restore SVG) and the
  8%/16% hover/press circle (the image's `background-color`) are unaffected, so the button looks exactly as before.
- The Chromium maximized rules stay as they are (they already hide the image with `color: transparent`), but check
  that the general rule's filter doesn't change Chromium's glyph.
- GTK 3 (`-gtk-icon-transform: scale(0)`) logs nothing; leave it unless a GTK 3 window shows the same CRITICAL.
- **Tests:** app-window-shape-test asserts no `-gtk-icon-size: 0` in either sheet and the `opacity(0)` filter on the
  GTK 4 maximized image. Probe: the s1667 `taskbar` step (it maximizes a libadwaita fixture window) logs no
  Gtk-CRITICAL. Look: a maximized libadwaita window and a maximized plain GTK 4 HeaderBar window show only our
  two-squares glyph at 20 px, hover circle intact, light and dark.

## Rev 8 (2026-12-01): Google Chrome window buttons (GTK 3) and pressed restore glyph
Bug (user, Google Chrome Flatpak 158 with the GTK title bar, maximized): the restore button shows our two-squares
glyph with Chrome's own 16 px restore icon drawn over it (looks broken), the other buttons are Chrome's 16 px icons
rather than our 20 px ones, and pressing the restore button shows the stock GNOME glyph.

Cause: Chrome (like Vivaldi) uses GTK 3 unless started with `--gtk-version=4`; Revs 2–5 styled only the GTK 4 sheet
(Brave Origin here runs GTK 4). From Chromium `ui/gtk/nav_button_provider_gtk.cc` and `gtk_util.cc` (main): GTK 3
builds the same node chain as GTK 4, `window.background.csd[.maximized] > headerbar.header-bar.titlebar >
windowcontrols > button.titlebutton.<minimize|maximize|close> > image`, every node with the `chromium` class. It
renders the button's background and frame, then its own 16 px theme icon (`window-restore-symbolic` when maximized)
recolored with the **image** node's `color`. It never renders the image's background and ignores the image's
`-gtk-icon-transform`, so the GTK 3 `scale(0)` meant to hide the theme glyph has no effect there.
Separately, in every GTK 3 app `button.titlebutton:hover:active:not(.appmenu)` and
`button.titlebutton:backdrop:hover:not(.appmenu)` (specificity 0,4,1, `background-image: none`) outrank
`.maximized button.titlebutton.maximize` (0,3,1), so a pressed restore button (or a hovered one in an unfocused
window) loses our glyph; plain GTK 3 apps then show an empty circle, Chrome its stock icon.

Change, GTK 3 sheet (`gtk3WindowCss`) only; the GTK 4 sheet is unchanged.

1. Replace the selector of the maximized button rule
   `.maximized button.titlebutton.maximize { background-image: -gtk-recolor(url(...)); background-size: 20px 20px; … }`
   with this list (body unchanged), so it ties the state rules' specificity and wins by coming later:
   ```css
   .maximized button.titlebutton.maximize, .maximized button.titlebutton.maximize:hover,
   .maximized button.titlebutton.maximize:active, .maximized button.titlebutton.maximize:backdrop {
   ```
2. Right after that rule (before the shadow rules), add, with the restore file name from `RESTORE_FILE`:
   ```css
   /* Chromium/Chrome/Vivaldi in GTK 3 mode (Chrome's default): the node chain of the GTK 4 file, but Chromium paints only
      the button and then its own 16 px theme icon, masked with the image's color. The image goes transparent (erasing
      that icon) and the button draws the theme glyph at 20 px like the other apps; the hover/press circle is the
      title-button rules' background color. Two classes per button outrank those rules' background-image: none. */
   .background.chromium windowcontrols > button.titlebutton > image { color: transparent; }
   .background.chromium windowcontrols > button.titlebutton {
     background-size: 20px 20px; background-position: center; background-repeat: no-repeat; }
   .background.chromium windowcontrols > button.titlebutton.minimize { background-image: -gtk-icontheme("window-minimize-symbolic"); }
   .background.chromium windowcontrols > button.titlebutton.maximize { background-image: -gtk-icontheme("window-maximize-symbolic"); }
   .background.chromium windowcontrols > button.titlebutton.close { background-image: -gtk-icontheme("window-close-symbolic"); }
   .background.chromium.maximized windowcontrols > button.titlebutton.maximize {
     background-image: -gtk-recolor(url("andromeda-window-restore-symbolic.svg")); }
   ```
   The button box stays 16 + 8 + 8 = 32 px (the GTK 3 title-button padding), as in Rev 5. No `box-shadow`, no
   `color-mix` (GTK 3 has `alpha()`; the existing state rules already give the 8 %/16 % circle), no `@media`.

**Tests** (`tools/app-window-shape-test.js`): drop `GTK 3 has no Chromium rules`; instead, in `gtk3WindowCss(false)`
and `(true)`: the maximized rule's selector list is exactly the four selectors of item 1 and still sets the restore
`-gtk-recolor(url("<RESTORE_FILE>"))`; it comes after the `:hover:active` title-button rule; the six item 2 rules
exist in that order after it with those bodies (image `color: transparent;`, the three `-gtk-icontheme` names, the
maximized Chromium rule with the restore file); no GTK 3 Chromium rule sets `box-shadow` or uses `color-mix`. Every
existing assertion (the GTK 3 shadow-rule list etc.) keeps passing.
**Live check (manager):** Google Chrome Flatpak with "Use system title bar and borders" off and GTK theme on,
restored and maximized, focused and unfocused, light and dark, at 1.667: all three glyphs 20 px with no second icon
under them; hover and press show the circle and keep the glyph (restore glyph stays two squares while pressed); a
plain GTK 3 HeaderBar app maximized keeps the restore glyph while pressed.

## Rev 9 (2026-12-14): 38 px title bar
User pick 2026-12-14, from mockups of real 1.667 headers at 42, 38, 36 and 34 px
(https://claude.ai/artifact/CHA1KpDin8YXhHSFsUDhEj). With the 20 px window circles of
[spec 129 Rev 3](129-window-buttons-hidden-bars.md), the window buttons no longer set the header height, so the
caption goes from **42 to 38 px**. Only the space above and below the header's children shrinks: header buttons and
entries stay 32 px, and the window buttons and every horizontal size stay as spec 129 Rev 3 sets them (the Rev 2 rule,
no header part wider than Adwaita's, still holds). 38 px is lower than Googlebook's 42 dp caption on purpose.

**Order:** land this after spec 129 Rev 3; it edits the same two functions in `lib/appWindowShape.js`. Wherever
Rev 3 sets a vertical size or margin on the window buttons, those buttons are centered in the new heights below.

### GTK 4 (`gtk4WindowCss()`)
1. `headerbar, headerbar.default-decoration { min-height: 42px; }` → `min-height: 38px;`.
2. `headerbar > windowhandle > box { padding: 5px 7px; }` → `padding: 3px 7px;` and
   `headerbar.default-decoration > windowhandle > box { padding: 5px 4px; }` → `padding: 3px 4px;`.
   32 px children + 3 + 3 = 38.
3. **Nothing in a header may be taller than 32 px**, or it holds the bar at its own height. Today Files' view
   switcher (`AdwToggleGroup`) measures 34 px (57 physical px at 1.667). Read the rules for `toggle-group` and
   `viewswitcher` in Adwaita's stylesheet (how to read it: top of this spec), then add rules scoped to `headerbar`,
   right after `headerbar entry, headerbar spinbutton { … }`, that bring an `AdwToggleGroup` and a wide
   `AdwViewSwitcher` to 32 px. Shrink the inner toggles' `min-height` and keep the group's own padding and radius,
   so the selected toggle keeps its inset. Before the change, measure these too and cap any that are over 32 px the
   same way: `AdwSplitButton`, `GtkDropDown`, `AdwTabButton`, `GtkSearchEntry`, `GtkSpinButton`, a `.linked` box of
   two buttons. Say in the commit message which widgets needed a rule.
4. Comment above the header rules: "38 px caption: 32 px children with 3 px above and below. Anything taller
   would hold the bar at its own height, so toggle groups and view switchers are capped at 32 px."

### GTK 3 (`gtk3WindowCss()`)
1. `.titlebar:not(headerbar), headerbar, .default-decoration.titlebar:not(headerbar), headerbar.default-decoration
   { min-height: 41px; padding: 0 8px; }` → `min-height: 37px;` (the 1 px bottom border sits outside: 37 + 1 = 38).
2. `headerbar entry, headerbar spinbutton, headerbar separator:not(.sidebar), headerbar button
   { margin-top: 5px; margin-bottom: 4px; }` → `margin-top: 3px; margin-bottom: 2px;` (32 + 3 + 2 = 37).
3. The title-button rule's `margin: 5px 0 4px 0` → `margin: 3px 0 2px 0`. If spec 129 Rev 3 has made the title
   buttons smaller than 32 px, use the top and bottom margins that center them in the 37 px instead (top margin one
   px larger when the space is odd, like today's 5/4).

### Chromium, Chrome and Brave stay as they are
Chromium reads the header bar's nodes for its own title bar, and these mockups did not cover it. Keep it on today's
numbers so Brave and Chrome don't change:
- GTK 4, right after the existing `.background.chromium headerbar.titlebar { padding-… }` rule:
  `.background.chromium headerbar.titlebar { min-height: 42px; }`.
- GTK 3, right after the header rules of item 2:
  `.background.chromium headerbar.titlebar { min-height: 41px; }` and
  `.background.chromium button.titlebutton:not(.appmenu) { margin: 5px 0 4px 0; }`. If spec 129 Rev 3 changed the
  plain title-button margins, use Rev 3's values here.

### Tests (`tools/app-window-shape-test.js`)
- The box padding assertion expects `padding: 3px 7px;` and `padding: 3px 4px;`.
- GTK 4: `headerbar, headerbar.default-decoration` has `min-height: 38px;`; no non-Chromium rule sets `min-height: 42px`;
  the Chromium rule sets `min-height: 42px;`; the toggle-group and view-switcher rules from item 3 exist and are
  scoped to `headerbar`.
- GTK 3, for `gtk3WindowCss(false)` and `(true)`: the header rule has `min-height: 37px;`; the header child rule
  has `margin-top: 3px; margin-bottom: 2px;`; the title-button margin assertion expects the new value; the two
  Chromium rules exist with today's values.
- Every existing assertion keeps passing, and the whole suite and `tools/lint.sh` pass.

### Measure (manager, GTK 4 `CssProvider` at USER priority, as in the GTK 4 section)
An `Adw.HeaderBar` holding a text button, an icon button, a linked pair, a search entry, an `AdwToggleGroup`, a wide
`AdwViewSwitcher` and an `AdwSplitButton` measures exactly 38 px tall, with every child 32 px. A default-decoration
`Gtk.Window` header measures 38 px. Window controls are as wide as before the change (widths unchanged by this Rev).
GTK 3 over both adw-gtk3 and the built-in Adwaita: a header bar with a button, an entry and title buttons measures
38 px including its border.

### Live check (manager)
Nested shell (`tools/nested.sh`) at scale 1, 1.667 and 2, and with Large Text (`NESTED_TEXT_SCALE`), light and dark:
Files (wide and narrow), Andromeda Settings, Text Editor, a plain `Gtk.Window`, the GTK 3 header bar test window,
and Brave. Expect a 38 px header in every GTK app, with the children centered (3 px above and below at scale 1) and
nothing clipped, including Large Text, where the bar grows with its text. Brave's title bar and window buttons look
the same as before the change. Compare with the 38 px mockup.

App-defined minimum heights and larger text can grow the bar past 38 px.

### Build notes

GTK 4 caps `AdwToggleGroup` through its inner toggles and the wide `AdwViewSwitcher` through its own minimum height.
GTK 3 centers the 20 px circles with 9 px above and 8 px below. Chromium retains its 42 px GTK 4 and 41 px GTK 3
header minima and the previous GTK 3 title-button margins of 5 px above and 4 px below.

Both generated stylesheets parsed in their GTK `CssProvider` without errors. The user-priority measurement script
could not open a display in the sandbox. The live heights and whether any other item 3 widgets need a cap remain
for the manager to measure.

**Rev 9 measured by the manager (2026-12-14, GTK 4.24.2 / libadwaita 1.10.0, GTK 3 over built-in Adwaita, broadway display):**
GTK 4 header 38 px and default decoration 38 px (44 / 42 before; the 34 px toggle group and view switcher held it); every header
widget 32 px; a lone window-button group 34 px (30 px default decoration), two 64 px, three 90 px, LTR and RTL. GTK 3: 38 px with
`has-subtitle` off; 39 px with it on (GtkHeaderBar's default), because the hidden subtitle line keeps its text height (title 19 px
+ subtitle) above the 37 px minimum. That pixel is text height, so it stays (sizes that hold text come from the label). Stock GTK 3
Adwaita measures 47 px there.

The GTK 4 review fix clears the native header's outer vertical padding and border widths, plus the theme's
vertical margins on header controls. Entries and spin buttons also clear their vertical borders so their 32 px
minimum fits inside the inner box's 3 px insets. This gives the built-in GTK 4 theme the same 38 px target as
libadwaita for regular headers and default decorations.

### Version 45 header controls and High Contrast

GTK 4 uses direct child steps from `headerbar > windowhandle > box` for header control margins, borders and minimum
heights. The steps cover six app containers after libadwaita's two wrappers, including Files' title box, stack and
linked location bar, Settings' sidebar controls and Text Editor's menu button. A switch inside four boxes fits in
the same 38 px bar at normal text size. The paths stop at popovers and window controls. A libadwaita popover opened
from a header keeps its theme-sized 34 px entries and buttons. Only separators packed directly in the start or end
box receive the header margin reset.

The built-in High Contrast theme gets a 1 px border image in the last row of the 38 px bar. In backdrop it mixes
the theme's border with 35% of the text ink. At scale 1 the expected divider and adjacent header pixels are
`#585048` on `#fdfdfc` in light and `#9d9d9d` on `#303030` in dark, both above 3:1. The built-in theme supplies
`@wm_borders_edge`, which enables the image. Libadwaita draws its own header shadow.

`tools/app-window-shape-test.js` checks the sizing paths and the divider colors. Both generated stylesheets parsed
with the installed GTK providers. The sandbox blocked the Broadway listeners, so the 38/34 px heights and divider
pixels above are expected values. The focused-window and backdrop render needs a display where two windows can take focus.

## Rev 10 (2026-12-15): 36 px title bar
User pick 2026-12-15, from real Files renders at 44, 38, 36, 34, 32 and 30 px
(https://claude.ai/artifact/9wq3sGku9G2SUrMU1bHtuA, page "Close hover and title bar"), then seen in a nested shell. The caption
goes from **38 to 36 px**. The 3 px above and below stay, so the header's children go from 32 to 30 px. The 20 px window circles and
the horizontal insets stay as spec 129 sets them. Rev 9's numbers above are replaced; its other rules hold.

| | Rev 9 | Rev 10 |
|---|---|---|
| GTK 4 `headerbar` `min-height` | 38 px | 36 px |
| GTK 4 header buttons, `min-height` and icon-only `min-width` (+ 10 px padding) | 22 px | 20 px |
| GTK 4 entries, spin buttons, wide view switchers; toggle group total | 32 px | 30 px |
| GTK 3 header `min-height` (+ 1 px border) | 37 px | 35 px |
| GTK 3 header buttons, `min-height` and icon-only `min-width` | 22 px | 20 px |
| GTK 3 entries and spin buttons | 30 px | 28 px |
| GTK 3 window circles, margin above / below | 9 / 8 px | 8 / 7 px |

### Windows with several top bars
Files' main title bar was 44 px, not 38, and sat 3 px lower than its sidebar's. `AdwToolbarView` puts several top bars in a
`.collapse-spacing` box with 3 px of padding above and below, and libadwaita makes the header in it 6 px shorter to match. Our
`min-height` undid that. Now:
- `toolbarview > .top-bar .collapse-spacing headerbar` gets `margin-top: -3px; margin-bottom: -3px`, so it fills the padding.
- The bars that can follow it (tab bar, search bar, action bar, `.toolbar`) get `padding-top: 6px` instead of the theme's 3 px, which
  keeps the stock 6 px between the header's buttons and the next bar. A hidden bar takes no space.
- A banner has no padding of its own to change, so its content gets `margin-top: 3px`. That keeps the stock 3 px under the buttons.

Known limit: with two of those bars open at once (tabs and a search bar in one window), the gap between them is 3 px wider than stock.
The same 3 px appears above a `.toolbar` or search bar inside a popover opened from such a header.

### Chromium, Chrome and Brave
Their rules stay as they are. Brave ignores the header's `min-height` and the box padding: with values from 20 to 80 px its window is
the same pixel for pixel (Brave Origin 158.1.100.62, GTK 4, vertical tabs, optional title bar and web app windows; a green marker in the
same file proved that it was loaded). Its rows are fixed at 40 px, and 23 px in web apps. Brave's own "Use compact mode" makes them about 33 px
(vertical tabs) and 30 px (tab row). Switching that setting while vertical tabs are on crashes Brave, with or without Andromeda's CSS.

### Checks
`tools/app-window-shape-test.js` has the values above and the several-top-bars rules.

Measured by the manager (GTK 4.24.2, libadwaita 1.10.0, GTK 3 built-in Adwaita, nested shell, light) at scale 1 and 2 and normal text:

| Window | Header | All top bars |
|---|---:|---:|
| `AdwHeaderBar` alone; with a hidden tab bar or a closed search bar | 36 px | 36 px |
| with two tabs, or an open search bar | 36 px | 79 px; 6 px from the header's buttons to the bar's content |
| with tabs and an open search bar | 36 px | 122 px |
| with a revealed banner (1.667 too) | 36 px | 81 px; 3 px from the header's buttons to the banner |
| plain `GtkWindow` (default decoration) | 36 px | |
| GTK 3 header with buttons and an entry, no subtitle | 36 px | |

Buttons, entries, toggle groups and split buttons are 30 px. At 1.667 with Large Text (1.25) the header grows to 39 px in GTK 4 and
GTK 3, because the text sets it. Files at scale 1, 1.667 and 2, 900 and 380 px wide: both title bars line up and nothing is clipped. Brave Origin at
1.667 shows the soft red Close on hover and press.

**Owed by the user, after signing out and in:** dark mode, a maximized Brave, and buttons on the left.

Reviews 2026-12-15: Codex and the spec check found the banner gap (fixed) and the popover spacing (known limit above). The probe steps
picked for this change pass at 1.667 and 2.

## Rev 11 (2026-12-21): Set Background dialog (edge text buttons, Andromeda preview)
User request 2026-12-21, from a screenshot of xdg-desktop-portal-gnome's **Set Background** dialog (Files › Set as Background).
Polish of the existing app theming, not a new feature. Mockups, rendered offscreen from the portal's own `.ui` files with
libadwaita and the real Andromeda GTK files: https://claude.ai/artifact/Fw5akAFbJeK2imjYQYfgjc. **User picks: header H1, preview B3.**

Problem: the dialog is an `AdwWindow` with a `GtkHeaderBar` and no window controls, so its Cancel and Set pills sit 7 px from the
window's sides and 3 px under its 16 px corners. Its preview is a fixed drawing of stock GNOME: black bar, workspace dots, centered
clock, GNOME's volume/battery/Wi-Fi/power strip, square corners. The portal loads its own preview CSS at APPLICATION priority, so the
user `gtk.css` (USER priority) wins.

### 1. Edge text buttons (H1), in `gtk4WindowCss()` (`lib/appWindowShape.js`)
A `button.text-button` that is the outermost child of a header's start or end box gets 5 px more on its outer side, so it sits
**12 px** from the window edge. Height is unchanged (36 px bar). Both directions, like `GTK4_CONTROL_EDGES`:
- `window:not(.chromium) headerbar > windowhandle > box > box.start:dir(ltr) > button.text-button:first-child { margin-left: 5px; }`
- `… > box.end:dir(ltr) > button.text-button:last-child { margin-right: 5px; }`
- `… > box.start:dir(rtl) > button.text-button:first-child { margin-right: 5px; }`
- `… > box.end:dir(rtl) > button.text-button:last-child { margin-left: 5px; }`

GTK's `:first-child`/`:last-child` skip hidden nodes, so an ordinary app whose title bar starts with a plain text button (window
buttons on the other side) gets the 12 px too. That is intended. A vertical margin (the mocked H2, 42 px bar) was rejected for this
reason: it would make those apps' title bars 42 px (measured: `:minimize,close` layout with a start "Open" button → 42 px).

### 2. Preview (B3): new file `andromeda-wallpaper-preview.css` in `~/.config/gtk-4.0` only
Written by the app-theme writer (`features/dynamicColor.js` `_applyApps`) on every apply, imported from the Andromeda block in
`gtk-4.0/gtk.css` after `andromeda-colors.css` (and after the window file when that is on), independent of the window-shape
setting. Never in `gtk-3.0`, never in the greeter. Two SVGs beside it: `andromeda-preview-status.svg` and
`andromeda-preview-taskbar.svg`. Uninstall (`lib/uninstall.js`) removes all three. The CSS and SVG text come from a new pure module
`lib/wallpaperPreview.js` with unit tests (`tools/wallpaper-preview-test.js`).

CSS (exact; `TASKBAR_W` is the taskbar SVG's width in px, below):
```css
toolbarview > box > stack > box > overlay > widget + stack {
  background-image:
    radial-gradient(circle at 100% 100%, transparent 11.5px, @window_bg_color 12px),
    radial-gradient(circle at 0 100%, transparent 11.5px, @window_bg_color 12px),
    radial-gradient(circle at 100% 0, transparent 11.5px, @window_bg_color 12px),
    radial-gradient(circle at 0 0, transparent 11.5px, @window_bg_color 12px),
    url("andromeda-preview-taskbar.svg"),
    linear-gradient(@window_bg_color, @window_bg_color),
    linear-gradient(to bottom, rgba(0, 0, 0, 0.24), rgba(0, 0, 0, 0.04) 70%, transparent);
  background-size: 12px 12px, 12px 12px, 12px 12px, 12px 12px, TASKBAR_Wpx 14px, 100% 14px, 100% 28px;
  background-position: left top, right top, left bottom, right bottom, center bottom, center bottom, center top;
  background-repeat: no-repeat; }
box.desktop-preview {
  background: none; padding: 2px 8px 0 8px;
  background-image: url("andromeda-preview-status.svg"); background-origin: content-box;
  background-size: 50px 8px; background-position: right center; background-repeat: no-repeat; }
box.desktop-preview > box > picture { opacity: 0; }
box.desktop-preview label { margin-left: -43px; margin-right: 320px; text-shadow: 0 0 2px rgba(0, 0, 0, 0.6); }
```
What each part is: 12 px rounded preview corners (masks in the dialog color over the wallpaper's square corners); a 14 px taskbar in
the window color with the launcher pill and pinned apps; Andromeda's top-bar scrim (`statusBarFeature.js` `SCRIM_STOPS`, 70 px on
screen → 28 px here); transparent bar; GNOME's workspace dots and status strip hidden; Andromeda's status icons painted at the right;
the portal's live clock pulled to the left. The selector path was read from the real widget tree:
`window > dialog-host > widget > widget > toolbarview > box > stack > box > overlay > stack` (the drawing area's CSS name is `widget`).

**Status SVG** (`statusSvg(icons)`), 100×16 viewBox, drawn at 50×8 px. A `<g>` with
`<filter id="s"><feDropShadow dx="0" dy="0" stdDeviation="0.8" flood-color="#000" flood-opacity="0.45"/></filter>` holds, left
to right: three 16×16 `<image>`s at x = 0, 22, 44 (bell, volume, Wi-Fi) as `data:image/svg+xml;base64,` URIs with every `fill`
color recolored to `#ffffff`, then the battery: `<rect x="66" y="1.5" width="24" height="13" rx="4" fill="#18cc47"/>`
(`lib/batteryColors.js` charging fill) and the bolt path from `features/battery.js` `GLYPHS.bolt` at `translate(88.4,3.5)` in
`#ffffff`. Sources: `icons/bell-symbolic.svg` and `icons/andromeda-wifi-full-symbolic.svg` from the extension, and
`audio-volume-high-symbolic` looked up in the current icon theme (as the top bar shows it). A source that can't be read is left out
(gap kept). The icons are fixed: the preview never shows live Wi-Fi, volume or battery state.

**Taskbar SVG** (`taskbarSvg(icons)`), height 14, width `TASKBAR_W = 28 + 11 × (n − 1) + 7` for `n` ≥ 1 pinned icons, 24 for none:
- launcher pill `<rect x="2" y="3" width="15" height="8" rx="4" fill="#808080" fill-opacity="0.28"/>` with four
  `r="0.85"` `#808080` dots at (7.4, 5.6), (10.6, 5.6), (7.4, 8.4), (10.6, 8.4);
- divider `<rect x="20.5" y="4" width="0.7" height="6" rx="0.35" fill="#808080" fill-opacity="0.6"/>`;
- per app i (x = 28 + 11·i): plate `<circle cx=x cy="7" r="4.8" fill="#ffffff" stroke="#000" stroke-opacity="0.08"
  stroke-width="0.4"/>` and the app icon as `<image x=x−3.3 y="3.7" width="6.6" height="6.6">`.
Icons: the shell's favorites (`AppFavorites`), first **8**, each app's GIcon looked up at 48 px in `St.IconTheme`; the file is
embedded as a data URI when it is `.svg` (`image/svg+xml`) or `.png` (`image/png`) and ≤ 256 KiB, else that app is skipped. Read
files with async Gio calls. When the favorites change, rewrite the taskbar SVG and the CSS (its width may change) without forcing an
app reload; running apps pick it up at the next theme reload or start. No favorites → launcher and divider only.

### Known limits
- **Clock position** is a fixed nudge (GTK CSS can't set a label's alignment). At the dialog's own size (406 px preview, as in the
  user's screenshot) the clock starts 8 px from the left, matching the battery's 8 px on the right. Shrinking the dialog by hand to
  its minimum hides about 3 px of the first digit; widening it lets the clock drift toward the middle (half the added width).
- The clock keeps the portal's format (`01:21 AM`), with no date or weather.
- RTL is not mirrored for the preview (Andromeda is English only).
- The preview selector could match another app with exactly the same widget path (`AdwToolbarView` → box → stack → box → overlay
  whose main child is a plain widget and whose overlay is a stack). None is known.
- A favorites change shows in an already-open portal only after the next theme reload or the next login.

### Checks
- Unit: `tools/wallpaper-preview-test.js` (CSS width substitution, status and taskbar SVG layout, 0 / 1 / 8+ icons, recoloring,
  skipping unreadable or oversized icons) plus the H1 selectors in `tools/app-window-shape-test.js`.
- Manager: offscreen render of the real portal `.ui` with the written files, light and dark, at preview 384 / 406 / 572 px and Large
  Text; header heights: dialog 36 px, `:minimize,close` app with a start text button 36 px.

### Rev 11 reviews and measurements (2026-12-21)
Built by Codex; reviewed by the spec check and `tools/review.sh`. Fixed in the same version:
- `AdwHeaderBar` wraps its start/end boxes in one more `widget`, so section 1 also lists the wrapped selectors
  (`… > windowhandle > box > widget > box.start…`).
- Status glyphs are forced white by an SVG filter (`feFlood #ffffff` + `feComposite in SourceAlpha`) as well as the hex recolor, so
  an icon theme with `rgb()` or missing fills still draws white.
- The favorites refresh adds the Shell icon resource path, like the full apply; the taskbar reads `AppFavorites.getAppFavorites()`
  directly.
- `tools/dynamic-color-test.js`, `tools/performance-test.js` and the `appWindowShape` probe know about the preview files and import.

Manager, offscreen render of the portal's real `.ui` files with the files the module writes (libadwaita 1.10, the user's 8
favorites): matches mockup B3 with H1 in light and dark. Clock starts 7.5 px from the preview's left edge at 406 px, 0.5 px (about
3 px of the first digit hidden) at the 384 px minimum with Large Text, 87.5 px at 572 px. Headers: dialog 36 px; `GtkHeaderBar` and
`AdwHeaderBar` with a start "Open" button and window buttons on the right: 36 px, button moved 5 px inward.

**Owed by the user, after signing out and in:** Files › Set as Background in light and dark.
