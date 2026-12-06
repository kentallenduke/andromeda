# 19 Themed app icons and icon shapes

**Status: restored as Rev 3 (2026-11-11), see the end.** Rev 1/2 and the removal note are history.

No board (the look is Android's themed icons). The restored design draws circular plates
procedurally and colors the plate and glyph from the wallpaper palette.
Files: `features/themedIcons.js`, `extension.js`
(register, mode `user`), schema keys + prefs rows, `features/dynamicColor.js` (expose the
palette to the feature if it doesn't already), probe steps.

## What the user asked for (2026-11-02)
- App icons in the shell take the wallpaper colors like Android's themed icons, using the
  installed **MoreWaita** icon theme (`/usr/share/icons/MoreWaita`) as the glyph source.
- A setting turns it on/off; another picks the icon shape, like Android/Googlebook.
- Apps with no MoreWaita glyph get the chosen shape with their own, unstyled full-color
  icon inside it.

## Settings
- `themed-icons-enabled` (b, default false): prefs row "Themed icons" (subtitle "App icons
  take the wallpaper colors").
- `icon-shape` (s, default `'circle'`, choices `circle`, `square`, `four_sided_cookie`,
  `seven_sided_cookie`, `arch`): prefs row "Icon shape" as an `Adw.ComboRow` with the
  labels Circle, Square, 4-sided cookie, 7-sided cookie, Arch (the launcher's strings).
  Draw a 24 px preview of each shape in the row (a `Gtk.DrawingArea` filling the path with
  the accent color) if that's simple; otherwise text only. Insensitive while themed icons
  are off.

## Rendering
Each icon is a generated SVG (100×100 viewBox, scaled by St to the requested size):
1. **Shape**: the selected outline filled with the background color.
2. **Themed glyph** (when found, see "Glyph lookup"): the symbolic SVG's content recolored
   to the foreground color, centered, scaled to fit a 50×50 box (Android's monochrome layer
   covers about half the visible icon). Recolor by parsing the symbolic file: replace every
   `fill`/`stroke` color that isn't `none` with the foreground (attributes, `style=` and
   `<style>` rules), keep `opacity`/`fill-opacity` (they carry the two-tone look). Keep the
   original viewBox in a nested `<svg>` with `x y width height` set to the 50 box.
3. **Unthemed fallback** (no glyph): the app's own full-color icon centered at 70×70 inside
   the shape. Get its file with `St.IconTheme.new().lookup_by_gicon(app.get_icon(), 256, 0)`
   (`get_filename()`), and embed it as `<image href="data:<mime>;base64,…">` (PNG or SVG;
   librsvg accepts both as data URIs; external file hrefs are blocked). Icons that are
   `Gio.BytesIcon` or have no file: use the stock icon unshaped.

Colors (Android `themed_icon_*`, in M3 tones from the current palette in dynamicColor.js):

| | light | dark |
|---|---|---|
| background (`themed_icon_background_color`) | primary T90 (accent1_100) | secondary T20 (accent2_800) |
| glyph (`themed_icon_color`) | primary T30 (accent1_700) | primary T80 (accent1_200) |

The unthemed fallback uses the same background. Follow `color-scheme` (dark when
`prefer-dark`), like the rest of the extension.

## Glyph lookup
For an app (`Shell.App`), collect candidate names: its desktop ID without `.desktop`, the
`Icon=` name from its `Gio.DesktopAppInfo`, and that name's lowercased form. A glyph exists
if `/usr/share/icons/MoreWaita/symbolic/apps/<name>-symbolic.svg` exists (also check
`~/.local/share/icons/MoreWaita/...` first, a user install). Follow symlinks (947 of them
are links). Only MoreWaita counts as a glyph source (that's what the user chose); apps
outside it get the unthemed fallback even if they ship their own symbolic icon.

## Where it applies
Everywhere the shell draws an app icon through `Shell.App.create_icon_texture(size)`: the
taskbar (spec 10), the app drawer, the overview's app grid/dash, the Alt+Tab switcher, the
window previews' app icons, notifications' app icons that come from an app. Patch
`Shell.App.prototype.create_icon_texture` while enabled: return an `St.Icon` with
`gicon = Gio.FileIcon` of the generated SVG and `icon_size = size`; call the original when
the feature is off, the app has no generated icon yet, or anything fails (the override must
fall back to the original once the feature is disabled: stock code may hold the bound
method). Don't change GTK apps or the system icon theme (`icon-theme` setting stays as is).

## Generation and cache
- Cache folder `~/.cache/andromeda/themed-icons/<key>/` where `<key>` = short hash of
  (shape, scheme, background, glyph colors, generator version). Files `<app-id>-<content-hash>.svg`
  so changed artwork gets a fresh URI for St's texture cache.
  Remove other key folders when a new one is complete (keep the folder for the current key).
- Generate asynchronously in small batches (idle, ≤ 8 apps per idle callback, async file
  I/O) for `Shell.AppSystem.get_default().get_installed()` plus running apps; icons for apps
  shown before their file exists use the original until it does.
- When an icon file appears or the key changes, refresh icons already on screen: track every
  St.Icon the override created (WeakRef or a Set cleared on `destroy`), and set its gicon to
  the new file. Also listen to `Shell.AppSystem` `installed-changed` and the palette/scheme
  signals the other features use; coalesce rebuilds (one at a time, 300 ms debounce).
- disable(): unpatch, restore every tracked icon to the app's original gicon
  (`app.get_icon()`), cancel generation, disconnect. Leave the cache on disk.

## Probe
Enable with a fake palette; for an app with a MoreWaita glyph (pick one installed in the
probe, e.g. `org.gnome.Nautilus` or whichever MoreWaita covers) and one without: the icon
from `create_icon_texture(48)` is a FileIcon in the cache, its SVG contains the shape path
and the glyph colors (light and dark), the unthemed one embeds a data URI, changing
`icon-shape` swaps the path and refreshes an existing taskbar icon's gicon, disabling
restores the original gicon. `PROBE_MODE=shots` saves `themed-icons-taskbar.png` and
`themed-icons-drawer.png` (drawer open) for each of circle and four_sided_cookie.

## Web apps (user request, 2026-11-02)
MoreWaita has no glyphs for browser web apps (Chrome/Brave/Chromium PWAs), so these would
fall back to the unthemed look. Draw our own monochrome glyphs for them, ship them in
`icons/themed/<slug>-symbolic.svg`, and map them in `data/webapp-glyphs.json`.
- **Matching**: a web app is a desktop file whose `StartupWMClass` starts with `crx_` or whose
  `Exec` has `--app-id=` (e.g. `brave-<id>-Default.desktop`; the IDs are random per install,
  so never match IDs). Match its `Name` case-insensitively after stripping a trailing
  " (PWA)"/" - Google …" suffix, against each entry's `names` list. Lookup order for every
  app: web-app glyph → MoreWaita glyph → unthemed fallback.
- **Glyphs** (16×16 viewBox, Adwaita symbolic style: single color `#2e3436`/`currentColor`
  fills, 1 px detail minimum at 16 px, 2 px stroke-equivalent shapes, no text, no gradients,
  our own drawings of recognizable silhouettes, not traced logos). Slug → names → drawing:
  - `google-docs` → Docs, Google Docs → page with folded top-right corner, 3 text lines.
  - `google-sheets` → Sheets, Google Sheets → folded page with a 2×3 cell grid.
  - `google-slides` → Slides, Google Slides → folded page with a landscape frame inside.
  - `google-forms` → Forms, Google Forms → folded page with two dot + line rows.
  - `google-keep` → Keep, Google Keep → folded page with a small lightbulb cut out.
  - `google-photos` → Photos, Google Photos → four rounded petals around the center
    (pinwheel), each a quarter-disc.
  - `google-calendar` → Calendar, Google Calendar → square calendar with a top band and two
    binding tabs, a 2×2 block of day squares.
  - `gmail` → Gmail → envelope whose flap forms a bold "M" (two diagonals meeting low).
  - `google-drive` → Drive, Google Drive → rounded triangle made of three separated bars.
  - `google-meet` → Meet, Google Meet → video camera (body + lens wedge).
  - `google-chat` → Chat, Google Chat → speech bubble with a tail at bottom left.
  - `google-maps` → Maps, Google Maps → map pin with a round hole.
  - `youtube` → YouTube → rounded rectangle with a play triangle cut out.
  - `gemini` → Gemini → four-point star with concave curved sides.
  - `notebooklm` → NotebookLM, Gemini Notebook → notebook (spine on the left) with a small
    four-point star.
  - `claude` → Claude, Claude Platform, Claude AI → sunburst: 10 rounded rays of slightly
    varying length around a small center.
  - `chatgpt` → ChatGPT, OpenAI → six interlocking rounded capsules rotated 60° apart forming
    a hexagonal knot with an open center.
  - `grok` → Grok → circle outline broken by a diagonal slash from bottom left to top right.
  - `outlook` → Outlook, Microsoft Outlook, Outlook (PWA) → envelope at the back right with a
    rounded square holding a ring ("O") overlapping it at the front left.
- Render each glyph to a 64 px PNG in the probe's shots mode on a themed circle
  (`themed-icons-webapps.png`, one row of all glyphs) so they can be reviewed.
- Probe: a fake `brave-xyz-Default.desktop` named "Google Docs" in the probe's data dir gets
  the `google-docs` glyph; one named "Docs (PWA)" too; an unknown web app gets the unthemed
  fallback.

## *Rev 2* Shapes only, no monochrome glyphs (user request 2026-11-03)

The user: "scrap the monochrome idea but keep the icon shapes". Every app icon now uses
what was the unthemed fallback: the chosen shape filled with the themed background color,
with the app's **own full-colour icon** centered inside. No glyph recoloring at all.

- Remove the MoreWaita glyph lookup, the symbolic recoloring, the web-app glyph matching,
  `data/webapp-glyphs.json` and `icons/themed/` (the glyph SVGs), and their probe steps and
  shots (`themed-icons-webapps.png`).
- Inner icon size: **70×70** of the 100 box as before; but when the app's icon file is a
  full-bleed square/rounded-square icon (Adwaita style: its opaque bounds cover ≥ 90% of the
  canvas), use **64×64** so its corners don't touch the shape edge. Measure coverage once
  per file (cache it with the generated icon); SVG files: treat as full-bleed unless the
  probe shows otherwise on Adwaita apps.
- Plate color: unchanged (light primary T90, dark secondary T20).
- Apps with no icon file (BytesIcon etc.): keep the stock icon unshaped, as before.
- Prefs: rename the row to "Shaped app icons" (subtitle "App icons sit on the chosen shape,
  tinted with the wallpaper colors"); keep the key names (`themed-icons-enabled`,
  `icon-shape`) so existing settings carry over. Bump the generator version so old cached
  glyph icons are regenerated (old key folders are removed as before).
- Probe: every app with an icon file gets a FileIcon whose SVG has the shape path and an
  embedded data URI, and no recolored glyph; shape change and disable as before. Shots
  `themed-icons-taskbar.png` and `themed-icons-drawer.png` for circle and four_sided_cookie.

Rev 2 probe steps (run outside the Codex sandbox; the probe needs D-Bus):

- `PROBE_MODE=themed-icons tools/probe/runprobe.sh <outdir>` checks the original file bytes
  are embedded unchanged on a light/dark plate, including an Adwaita app, an SVG and PNGs
  with and without padding. Raster coverage is the area of the bounding box of pixels
  with alpha 255 divided by the canvas area; shadows and translucent pixels are ignored.
  Cases at 90%, just below 90%, without alpha, fully transparent and with transparent
  corners verify the 64/70 px decision. SVGs always use 64 px.
- The same checks cover pre-enable/taskbar/notification icons, updated desktop entries,
  edits to the same raster file (which must invalidate the cached coverage), reuse of
  coverage across shape/palette changes, old cache pruning, stock fallback for BytesIcon
  and missing icons, disable restoration and lock-screen teardown.
- `PROBE_MODE=shots tools/probe/runprobe.sh <outdir>` keeps the taskbar/drawer shots as
  `themed-icons-taskbar-circle.png`, `themed-icons-drawer-circle.png`,
  `themed-icons-taskbar-four_sided_cookie.png` and
  `themed-icons-drawer-four_sided_cookie.png`. There is no web-app glyph sheet.

## *Removed* (user request 2026-11-03)
The user: "clean up and remove the adaptive icon project". The feature, its keys
(`themed-icons-enabled`, `icon-shape`) and prefs rows, `data/icon-shapes.json`, CSS and
probe steps/shots are gone. The cache in `~/.cache/andromeda/themed-icons` is deleted once
by the user's tree owner, not by code. Kept for history.

## *Rev 3* Themed icons, restored (user request 2026-11-11)

Status: **live work again** (supersedes "Removed" above; Rev 1/2 stay as history). The user:
"lets do morewaita … Last time … the iconography was not great. Try to make it compatible with
web apps", and "it should apply to the desktop and tray, but not the app drawer".

What went wrong in Rev 1: hand-drawn web-app glyphs, a hard-coded MoreWaita path, recolored
SVG files in a cache and a `create_icon_texture` patch over the whole shell. Rev 3 has none of
those: no shipped glyphs, no generated files, no stock patch. Circle only, no shape choice.

### Setting
- `themed-icons` (b, default `false`), summary "Themed app icons".
- Prefs: Home screen page, Appearance group, right after "App icons in circles": switch
  "Themed icons", subtitle "Desktop and taskbar icons take the wallpaper colors". `sensitive`
  bound to `app-icon-circles` (the glyph needs the disc); with circles off nothing is themed.
- Update "App icons in circles"'s schema summary only if needed; don't change its row.

### Where
Only `IconPlate`s for a `Shell.App` created by **the desktop** (`features/desktop.js`: desktop
app icons, folder mini icons, drag visuals of app icons) and **the taskbar** (`features/taskbar.js`:
pinned/running buttons, overflow, drag visuals). Not the app drawer (`features/appDrawer.js`),
not the widget picker, not desktop shortcut/file/folder/drive icons (those come from a `Gio.Icon`,
not an app), nothing in stock shell UI (Alt+Tab, dash, notifications keep stock icons).
`IconPlate` gets an opt-in (constructor option, e.g. `new IconPlate(app, 40, {themable: true})`)
plus a module setter `setThemedIcons(enabled)` like `setIconCircles`, which restyles only
themable views. `setIconCircles` is shared with the drawer, so themed state must never be global
to all views.

### Look (Android `themed_icon_*`, launcher values in memory/spec text above)
| | light | dark |
|---|---|---|
| disc | primary T90 | secondary T20 |
| glyph | primary T30 | primary T80 |
Light/dark follows the same scheme the rest of `dynamicColor.js`'s shell rules follow for the
taskbar and desktop. Colors come from CSS: `features/dynamicColor.js` emits
`.andromeda-icon-plate.andromeda-themed-icon { background-color }` and
`.andromeda-themed-icon-glyph { color }` for both schemes; `stylesheet.css` carries a static
fallback for when dynamic color is off (light disc `#d8e2ff` / glyph `#2b4678`, dark disc
`#283141` / glyph `#adc6ff`). Palette or scheme changes restyle live with no rebuild of icons
beyond recoloring generated glyphs (below).

Glyph box: **0.52 × diameter** (40 dp taskbar → 21 dp, 48 dp desktop → 25 dp), centered.

### Glyph source, in order
1. **Symbolic icon from the active icon theme** (MoreWaita today, falls back through its
   `Inherits` to Adwaita and hicolor, so apps' own `-symbolic` icons count). Candidates:
   `<Icon=>-symbolic` (only when `Icon=` is a name, not a path), `<desktop id without
   .desktop>-symbolic`, and the lowercased `Icon=` + `-symbolic`. Look each up exactly with
   `St.IconTheme.lookup_icon` (no generic fallbacks: never accept `application-x-executable`
   or a dash-stripped parent name). First hit wins; show it as an `St.Icon` with a
   `Gio.ThemedIcon` of that exact name, style class `andromeda-themed-icon-glyph`, so St's
   symbolic recoloring paints it in the CSS `color` (opacity/two-tone kept). No hard-coded
   MoreWaita path: switching icon theme just changes which glyph is found. Re-resolve on
   `St.TextureCache` `icon-theme-changed` (iconPlate already listens).
2. **Generated glyph** from the app's color icon, for apps with no symbolic icon (web apps
   from Brave/Chrome/Chromium, whose `Icon=` is a PNG path and whose ids are random, VS Code,
   and other desktop apps). No name matching, no shipped artwork. Algorithm (prototype checked on all 78 apps
   of the user's machine; port it exactly, values are tuned):
   - Load the app icon at 256 px (async, `load_icon_async` as iconPlate does), RGBA straight.
   - ink = alpha × (1 − min(r, g, b)) per pixel (color or dark = ink, white = hole).
   - Plate icons: if the mean alpha of the 4 pixels 2 px in from each corner is > 0.5, the
     icon has its own background: bg = mean RGB of those 4 pixels, and
     ink = alpha × clamp(2.5 × max(|r−bg_r|, |g−bg_g|, |b−bg_b|), 0, 1).
   - Contrast stretch: hi = 90th percentile of ink over pixels with ink > 0.02 (1.0 if none);
     ink = clamp((ink − 0.08) / max(hi − 0.08, 0.001), 0, 1);
     ink = ink² × (3 − 2·ink); ink = clamp((ink − 0.2) / 0.5, 0, 1).
   - Crop to the bounding box of ink > 0.05, scale (high quality) so the longer side is
     0.9 × the glyph box, center in the glyph box. Rasterize at physical pixels (glyph box ×
     stage scale, × device scale where the plate has one) so it is crisp at 1.667.
   - Draw it as a texture whose RGB is the glyph color and alpha the mask. Read the color from
     the theme node of an actor carrying `andromeda-themed-icon-glyph` (on `style-changed`, never
     from allocation) and rebuild only the pixels on change. Cache masks per
     (gicon string, physical size) in a module Map; free them when the last view goes.
   - Pure JS on a Uint8Array; percentile by 256-bin histogram. Do the work in idle chunks; never
     on a view's construction path (same rule as iconPlate's classifier).
3. If both fail (no icon, BytesIcon, decode error): the normal white plate with the color icon.

Until a themed glyph is ready the view shows the normal plate + color icon, then swaps once
(no flicker loops). Turning the setting off, or circles off, puts every themed view back to the
normal plate + color icon immediately. Keep the device-scale raster path for color icons
working as it does today.

### Tests (no probe run while prototyping, per the user)
- `tools/themed-icons-test.js` (gjs, no shell): the generator on synthetic pixbufs (white-on-
  color plate, color logo on transparent, gradient, fully transparent, no alpha) and on a few
  installed icons if present (skip when missing); asserts mask bounds, centering, plate detection.
- Probe step `themedIcons` in `tools/probe/probe-ext/extension.js` for later: setting on → a
  taskbar and a desktop app icon get the themed disc class and a glyph (symbolic for
  org.gnome.Nautilus or whatever the probe has, generated for a fake web app `.desktop` with a
  PNG `Icon=` path), the drawer's icon for the same app stays a normal plate, setting off
  restores, palette change recolors the generated glyph, no CRITICAL.

## *Rev 4* First look fixes (user, nested shell, 2026-11-11)

The user: "Outlook icon needs to be changed as it's unrecognizable. Tweak the Chrome apps, there's
some weirdness with the icons because Google switched to gradients. Also, the app icons don't
follow light/dark theme", then "make it so the app icon theming works for the app drawer as well,
this is temporary".

### Light/dark
`Main.getStyleVariant()` reports `dark` for GNOME's plain Light setting (`color-scheme` =
`default`; the user session's `colorScheme` is `prefer-dark`, which only goes light for
`PREFER_LIGHT`). Themed icons follow the same test as `dynamicColor.js` `_isLight()`:
light = `Main.sessionMode.colorScheme !== 'force-dark' &&
St.Settings.get().color_scheme !== St.SystemColorScheme.PREFER_DARK`. Recheck on
`St.Settings` `notify::color-scheme` and session mode `updated`.

### Generated glyphs: gradient-tolerant (replaces Rev 3's ink formula and stretch)
Google's new icons are gradients, so a continuous ink value left half-faded glyphs. Ink is now
"not white", eased, with no percentile stretch (prototype `gen_v2`, checked on the user's apps):
- No own background: mn = min(r, g, b); t = clamp((0.94 − mn) / 0.14, 0, 1);
  ink = alpha × t²(3 − 2t).
- Own background (corner rule unchanged): d = max(|r−bg_r|, |g−bg_g|, |b−bg_b|);
  t = clamp((d − 0.12) / 0.2, 0, 1); ink = alpha × t²(3 − 2t).
- Then crop to ink > 0.05 and fit to 0.9 × glyph box as before.
Remove the percentile/histogram, the smoothstep and 0.2/0.5 remap from Rev 3. Bump whatever
cache key covers masks.

### Web apps: theme glyphs by name, then the browser's monochrome icon
A web app is an app whose desktop file has `StartupWMClass` starting `crx_` or an `Exec` with
`--app-id=`. Before generating, try in order:
1. **Theme glyph by name.** slug = `Name` lowercased, a trailing ` (pwa)` removed, runs of
   non-alphanumerics → `-`, trimmed. Candidates: `<slug>-symbolic`, then `google-<slug>-symbolic`
   unless the slug already starts with `google-`, then the alias names for the slug in
   `data/themed-icon-aliases.json` (new, committed): `{"outlook": ["mail-unread-symbolic"]}`.
   Exact `lookup_icon` as in Rev 3 (symbolic only, no generic fallbacks). With MoreWaita this
   gives Docs → `google-docs-symbolic`, Sheets → `google-sheets-symbolic`, Slides →
   `google-slides-symbolic`, Outlook → the theme's mail envelope (the user's choice over a drawn
   "O" tile).
2. **The site's own monochrome icon**, if the browser stored one: Chromium keeps manifest icons per
   app under `<config>/<profile>/Web Applications/Manifest Resources/<app-id>/Icons Monochrome/<size>.png`.
   `<app-id>` and `<profile>` (default `Default`) come from `Exec` (`--app-id=`,
   `--profile-directory=`); `<config>` from the `Exec` binary's basename: `brave-origin` →
   `~/.config/BraveSoftware/Brave-Origin`, `brave`/`brave-browser` → `BraveSoftware/Brave-Browser`,
   `brave-browser-beta` → `BraveSoftware/Brave-Browser-Beta`, `brave-browser-nightly` →
   `BraveSoftware/Brave-Browser-Nightly`, `google-chrome`/`google-chrome-stable` → `google-chrome`,
   `chromium`/`chromium-browser` → `chromium`, `microsoft-edge` → `microsoft-edge`
   (all under `GLib.get_user_config_dir()`). Use the largest PNG's alpha as the mask (crop + fit
   like generated glyphs). Async file checks only. None of the user's sites ship one today
   (all folders empty), so this is for the future; skip silently when missing.
3. Otherwise generate as above.

### App drawer: TEMPORARY
For icon testing only, the drawer's app icons (`features/appDrawer.js`, every `IconPlate` of an
app) are themable too, marked in code with a `TEMPORARY (spec 19 Rev 4)` comment so they're easy
to take out. The widget picker stays unthemed. Rev 3's "Where" otherwise stands, and the drawer
leaves again in a later revision.

## *Rev 5* Outline glyphs, like the Pixel (user, 2026-11-11)

The user: "I checked my pixel as reference. Most if not all of Google's apps are using outlines.
We should do the outline approach for most of the apps." Prototype (`hybrid.py`, checked on all 78
apps): outline every glyph that is a solid shape, keep glyphs that are already thin lines as they
are (outlining those doubles every line).

### One mask pipeline for every glyph
Theme symbolic glyphs (Rev 3 step 1 and Rev 4's name/alias lookup) are no longer shown as a
CSS-recoloured `St.Icon`: load the found icon at 256 px (`lookup_icon(name, 256, FORCE_SIZE)`,
async load) and take its alpha as the source mask. Monochrome browser icons: alpha. Generated:
Rev 4's ink (before its crop/fit). Every glyph then goes through the same steps and is drawn as
the colored mask texture already used for generated glyphs (color from the
`andromeda-themed-icon-glyph` theme node, recolored on `style-changed`):
1. **Normalize:** crop to the bounding box of mask > 0.05, scale (high quality) so the longer
   side is 220 px, center on a 256×256 canvas.
2. **Solid share:** eroded = min filter with a 17×17 square window (radius 8 = round(256 × 0.06 / 2));
   s = Σ eroded / Σ mask (0 if the mask is empty).
3. **Outline when solid:** if s > 0.5, glyph = clamp(mask − eroded, 0, 1); otherwise glyph = mask.
4. **Fit:** crop to glyph > 0.05, scale so the longer side is 0.9 × glyph box (0.52 × diameter,
   physical pixels as before), center.
Implement the min filter as two separable 1-D passes (rows, then columns), in idle chunks like the
generator. Cache the final mask per (source, glyph box, outline version); bump the mask cache
version. Rev 3's St.Icon glyph path and its icon-size/scale code go away.

Expected (prototype, s in brackets): outlined Gmail (0.60), Drive (0.70), Keep (0.70), Photos
(0.55), Calendar web app (0.63), Docs (0.70), Sheets (0.69), Amberol, Audio Player, Bitwarden,
Telegram, Clocks, Extension Manager, Flatseal, Settings, Mission Center, VS Code, Video Player,
Nuvio, Outlook's envelope; kept as is: Characters (0.37), Files (0.39), Calculator (0.34),
Logs (0.47), Text Editor (0.46), Eyedropper (0.49), Web (0.23), Grok (0.14), Gemini Notebook
(0.13). Values may drift slightly in JS; the 0.5 threshold is what matters.

## *Rev 6* Even, heavier outlines (user, nested shell, 2026-11-11)

The user (taskbar screenshot): "the outlines have varying widths and are really skinny compared to
the mail icon. The mail icon is a good width." Rev 5's stroke was ~1 physical px at 1.667, against
the envelope's ~2.5 px, and a square min filter made diagonals thicker than straight edges.

Replace Rev 5 steps 2 and 3 (step 1 normalize and step 4 fit stay):
- **Binary shape:** B = mask ≥ 0.5 on the 256 canvas.
- **Inside distance:** d = exact Euclidean distance from each pixel of B to the nearest pixel
  outside B (outside the canvas counts as outside); separable squared-distance transform
  (Felzenszwalb–Huttenlocher, columns then rows), sqrt at the end. 0 outside B.
- **Decision:** s = |{d > 8}| / |B| (0 if B is empty); outline when **s > 0.55**.
- **Stroke:** glyph = min(mask, clamp(17.5 − d, 0, 1)) inside B (the original soft mask keeps the
  outer edge anti-aliased; the clamp anti-aliases the inner edge). Not outlined: glyph = mask.
Stroke radius 17 of the 220 px normalized long side ≈ the theme envelope's weight after the 0.9 fit.
Run the transform in idle chunks (rows/columns per chunk). Bump the mask cache version.

Expected with these numbers (prototype): outlined Drive (0.77), Keep (0.77), Calendar web app
(0.68), Gmail (0.66), Photos (0.63); kept Brave Origin (0.53), Docs/Sheets MoreWaita glyphs
(0.40/0.37), Files (0.42), the mail envelope (0.46).

## *Rev 7* Match Google's themed icons (user reference, 2026-11-11)

The user: "This is still not right. Use this as a reference https://material-you-icons.github.io/"
(a gallery of the monochrome icons apps ship on Android). Measured on its 170 px renders: the
glyph's long side is ~0.60 of the disc, strokes are ~5.9% of the disc (10 px of 170) with round
ends and joins, and small inner details (Calendar's date, Docs' text lines) are solid marks inside
an outlined shape, never outlined themselves.

Changes to Rev 6 (normalize to 220 px on 256, binary B = mask ≥ 0.5, Euclidean distances and the
decision s = share of B with d > 8, outline when s > 0.55 all stay):
- **Glyph box:** the fitted glyph's long side is **0.60 × diameter** (replaces 0.52 × 0.9) for
  every glyph, outlined or not.
- **Stroke:** R = **21.6** px on the 220 px normalized long side (≈ 5.9% of the disc after the fit).
- **Holes:** holes are background components of ¬B that don't touch the canvas edge. With
  d_bg = Euclidean distance from each background pixel to B, a hole is **big** when its max d_bg
  > 1.5 R (an opening: outline around it like the outer edge) and **small** otherwise (a detail).
  F = B ∪ small holes. dF = inside distance of F.
  ring = F × clamp(R + 0.5 − dF, 0, 1), using the soft mask on B's own anti-aliased outer edge
  (glyph edge = min(mask where B, ring) as in Rev 6, with small-hole pixels counting as 1).
  details = small holes with dF > R + 1.5 (detail marks kept off the ring), drawn solid.
  glyph = max(ring, details).
- Not outlined (s ≤ 0.55): glyph = mask, fitted to the same 0.60 box.
Connected components by 4-neighbour BFS on the 256 canvas, in idle chunks with the transforms.
Bump the mask cache version. Colors stay the Googlebook launcher's (the reference's light glyph is
a more neutral gray; the user hasn't asked to change colors).

## *Rev 8* Clean-up after the reference pass (user, nested shell, 2026-11-11)

The user: "Google photos, gmail, and software need to be cleaned up. Also, gemini notebook is
offcentered and the strokes are still not consistent with outlook". The prototype exposed these issues:
- Gmail/Photos: color seams in Google's gradients leave cracks open to the outside, which the
  outline traces as double lines.
- Gemini Notebook: its logo sits on a white circle; the corner rule misses round plates, so the
  plate's anti-aliased rim became ink and the glyph was centered on the arcs, not the plate.
- Envelope (and all kept line art) strokes are ~28 px on the 220 scale (GNOME symbolic 2 px at
  16 px) against the outline's 21.6.
- Settings-like shapes (thin body, teeth) outline into fragments.
- Photos: Google's monochrome Photos outlines each petal; an outer-edge outline of the color logo
  can't produce that.

Changes (Rev 7 numbers otherwise stand: 220 normalize, R = 21.6, s > 0.55, 0.60 glyph box):
1. **Plate detection** (replaces the corner rule): A = alpha ≥ 0.5; dA = inside distance of A;
   band = A ∧ 3 ≤ dA ≤ 6. If band has > 50 pixels and ≥ 80% of them are within 0.12 (max channel
   difference) of the band's mean color, that mean is the plate color: ink = alpha × smooth(clamp
   ((max|rgb − plate| − 0.12)/0.2)) × [dA ≥ 3]. Otherwise Rev 4's "not white" ink.
2. **Centering on the plate:** with a plate, normalize using the ink's extent made symmetric about
   the plate's bounding-box center (pad as needed), so the glyph keeps its designed position.
   Without a plate, center the ink's bounding box as before.
3. **Close outside cracks:** before the decision, B' = closing of B with radius 6 (pixels within
   6 of B, then those more than 6 inside that set), but every hole of the original B (background
   components not touching the edge) stays a hole, so digits and text lines are untouched.
4. **Hollowness check:** outline only when s > 0.55 **and** hollow = |F ∧ dF > R| / |F| ≥ 0.12
   (prototype: Gmail 0.17, Photos 0.21, Drive 0.59, Calendar 0.64, Keep 0.56, Software 0.60,
   Settings 0.06). Otherwise keep the mask filled at full size.
5. **Kept line art matches the outline weight:** for s ≤ 0.55, stroke w = 2 × median of d over
   ridge pixels (d > 1 and d is the max of its 3×3 neighbourhood); scale the normalized glyph by
   k = min(1, R / w) about the canvas center (envelope and Files: w ≈ 28 → k ≈ 0.77).
6. **Details stay whole:** draw small-hole details fully (no cut at R + 1.5); where a detail
   touches the ring they merge.
7. **Shipped glyph for Google Photos:** `icons/themed/google-photos-symbolic.svg` (ours: four
   outlined half-discs on a 24 grid, stroke 2). Web-app name candidates (Rev 4) are checked in
   `icons/themed/` before the icon theme. It is line art, so step 5 sizes it.
Bump the mask cache version.

## *Rev 9* Bold details, like Google's (user, nested shell, 2026-11-11)

The user: "The google sheets icon looks completely wrong, brave isn't thick enough, the "31" isn't
thick enough, and the inside rectangles in Google docs are also not thick enough." Sheets/Docs: the
nested shell ran on Adwaita (it didn't copy `icon-theme`; fixed in `tools/nested.sh`), so they fell
back to generated glyphs instead of MoreWaita's `google-sheets`/`google-docs`. The rest: in the
reference (Google Sheets, Docs, Brave, Calendar), inner details and line art are drawn at the
same weight as the outline; ours keep the source's thinner strokes.

**Stroke floor:** after Rev 8 builds the binary glyph on the 256 canvas (before the final fit):
- Kept line art (s ≤ 0.55, after its R/w scale): split the glyph into 8-connected components;
  for each, w = 2 × median ridge distance (ridge as in Rev 8 step 5); if w < R, dilate that
  component by (R − w) / 2 (pixels within that Euclidean distance of it).
- Outlined glyphs: the same per component of the **details** (small holes drawn solid), so
  digits and text lines reach the ring's weight. The ring itself is already R.
- Components smaller than 12 px² are dropped first (specks).
**Seam holes are not details:** a small hole whose max d_bg < 4 is filled into F and not drawn
(color seams in gradients); only holes with 4 ≤ max d_bg ≤ 1.5 R are details.
Bump the mask cache version.

**Rev 9 gap guard (Claude's check of the first pass, 2026-11-11):** thickening merged Docs' three
text lines into one block and filled Sheets' grid cells. Each component's dilation is limited so
that a gap of at least **0.6 R** stays between it and every other component (and between details
and the ring): a pixel joins component i only if d_i ≤ (R − w_i)/2 and d_i + 0.6 R ≤ d_j for every
other component j (j includes the ring for details). Holes inside a component (Sheets' cells) are
kept at least 0.6 R across by the same rule applied to the component's own holes: dilation never
grows into a hole beyond the point where the hole's inradius would drop below 0.3 R. Re-fit after
the floor so nothing clips the glyph box.

## *Rev 10* Clean edges, full-size line art (user, 2026-11-11)

The user: "Gmail, Google Docs, Google sheets, and vscode needs work". A comparison with Google's
glyphs showed two differences.
- Gmail and VS Code (generated) show a thin dark line just inside the outer edge: the color logos
  are lighter at their rim, and `min(soft mask, ring)` carries that dip into the stroke.
- Docs and Sheets (MoreWaita line art) are ~25% smaller than Google's because Rev 8 step 5 shrinks
  line art to bring its 28 px strokes to R.

Changes:
1. **Binary shapes:** every glyph is built from binary shapes on the 256 canvas (B, F, ring,
   details, line art), never `min(mask, …)` with the soft source mask; anti-aliasing comes only from
   the final high-quality downscale to the glyph box. Two-tone symbolic icons: alpha ≥ 0.25 counts
   as shape.
2. **Line art keeps the 0.60 box:** remove Rev 8 step 5's scale. Instead, per 8-connected component
   with ridge width w > R, thin it: keep the pixels whose inside distance d satisfies
   d > (w − R) / 2 measured from the component's own edge, then dilate back by nothing (i.e. an
   erosion by (w − R)/2); components with w ≤ R get Rev 9's stroke floor (with its gap guard).
   Never erode a component away: if erosion would remove more than 60% of it, leave it as is.
3. Bump the mask cache version.

## *Rev 11* Shipped Gmail glyph (user, 2026-11-11)

The user: "Looks good except for gmail". Gmail's current color logo is a narrow ribboned M, so its
generated outline reads as a ribbon, not the wide outlined M of Google's monochrome Gmail. Ship our
own glyph like Photos: `icons/themed/gmail-symbolic.svg` (an M silhouette on a 24 grid stroked at
2 with round joins; prototype `gmail-drawn.png`). The web app named "Gmail" resolves to it through
Rev 4's name slug (`gmail-symbolic`), checked in `icons/themed/` first. No code change.

## *Rev 12* Drawer back to normal plates (user, 2026-11-11)

The user, after merging: "remove the drawer theming and keep our Keep icon. Use Googlebook colors."
- The app drawer's `IconPlate`s (buttons, search results, drag actors) no longer opt in; the
  TEMPORARY markers from Rev 4 are gone. Themed icons apply to the desktop and taskbar only, as
  Rev 3 specified.
- Keep stays our outlined glyph (Google's own is a solid bulb).
- Colors stay the Googlebook launcher's (Rev 3 table), not the reference gallery's neutral gray.

## *Rev 13* Alpha tag in preferences (user, 2026-11-12)

User: "Put alpha tag next to themed icons entry". The Home screen → Appearance "Themed icons"
row shows a small accent pill reading "Alpha" just before its switch. Libadwaita 1.10 has no
tag widget, so `prefsPages.js` adds one CSS provider for `label.andromeda-tag` (accent
background and foreground, 9999px radius, 0.75rem bold). The row is an `Adw.ActionRow` with
its own `Gtk.Switch`, because a SwitchRow's switch comes before any added suffix. The key,
binding and sensitivity (follows `app-icon-circles`) are unchanged.

## Settings app icon (user, 2026-11-14)

*Superseded 2026-11-30: the gear below was replaced by a control panel (see "Redesign" at the end of this
section). The gear geometry, discs and scale notes are history; the override plumbing and plate rules still apply.*

User: "Settings icon needs to be redesigned as well, close to the Googlebook one, since it's hard
to see on the white circle background". GNOME's `org.gnome.Settings` icon is a light gray and
white gear, which nearly vanishes on Andromeda's white icon plate.

The reference Settings icon uses a 108-unit viewport. Its blue gear, `#3186FF`, reaches
26 units from the center (it spans about 48% of the icon). Over it, the same gear filled with a
vertical linear gradient from y −11.7 to y 82.4: transparent `#3A4BDF` up to the 50% stop,
then `#7473FE` at 100%. That leaves the top half pure blue and blends the lower half toward
violet. A `#9DD2FF` disc at 85% opacity, radius 14.18. A `#2C3796` disc, radius 7.09, at the
center. The launcher puts it on its default white circle.

Andromeda version:

- `icons/andromeda-app-settings.svg`: our own drawing in that scheme. A gear we design (8
  rounded teeth, about 26/108 outer and 20/108 root radius, rounded corners), with the two
  gear layers, the light-blue disc and the navy center disc above, using the colors, gradient
  stops and radii above, on a transparent background. Andromeda's plate supplies the white
  circle, as the launcher does. Full color, not symbolic.
- It replaces the icon of `org.gnome.Settings.desktop` wherever Andromeda draws app icons:
  taskbar, app drawer (grid, search results, folders), desktop shortcuts and app folders,
  Manage Windows/hover previews, app icon menus that show the app icon, and the layout/window
  menus if they show one. Build a single helper, e.g. `appIcon(app)` in `lib/iconPlate.js` or a
  new `lib/appIconOverrides.js`, that returns the override GIcon for listed app IDs and
  `app.get_icon()` otherwise. Use it at those call sites rather than patching
  `Shell.App` or the icon theme. Stock shell surfaces Andromeda doesn't own (stock alt-tab,
  overview search providers) are out of scope.
- **Themed icons mode** (spec 19): the glyph for Settings comes from
  `icons/andromeda-settings-symbolic.svg` (now the control-panel glyph), so themed tinting still works.
- The plate classifier must treat the new SVG as `plate` (transparent corners), so it gets the
  white disc in both themes like other plated icons.
- Tests: the helper (override and passthrough), classification of the SVG, and that each
  listed surface asks the helper. Check in a nested shell, light and dark: Settings on the
  desktop, taskbar and drawer reads clearly on the white plate, about as large as neighboring
  app glyphs.

Nested review follow-up (user, 2026-11-14): the gear read too small on its white plate.
Scale the entire color composition 1.5× around (54, 54), including both center discs and the
gradient, keeping its proportions and colors. Target about 45% of the plate diameter;
transparent corners must still classify it as `plate`.

Second follow-up (user, same day, after seeing 1.5×): "settings icon needs to be bigger". The
composition now scales **2.05×** around (54, 54). That is the largest scale that keeps the gear
teeth inside the 108 canvas (bounds 1.5–106.5): about 60% of the plate diameter. Still `plate`.

Third follow-up (user, same day): "make the knobs more rounded". The gear outline is regenerated
symmetrically: 8 parallel-sided teeth 9 units wide, root radius 19.93, outer radius 26 (before the
2.05× group scale). Tooth-tip corners get 4.3-unit fillets, which makes the tips nearly fully
round knobs. Root corners get 2.4-unit fillets, and the root arcs between teeth stay true arcs.
Colors, discs and the gradient are unchanged.

Redesign (user, 2026-11-30): the gear read too close to the Android/Googlebook Settings icon. After two rounds
of concepts (sliders, switches, control panel and others) the user picked the **Classic control panel**.
`icons/andromeda-app-settings.svg` is now an 84/108 rounded tile (rx 25, centered) in the About icon's
`#3186FF` → `#7473FE` vertical gradient. On it, in `#9DD2FF` (85% where it's a track) and `#2C3796`: a slider
whose left part is filled navy up to a light knob, and below it a toggle with a navy knob beside a light status
dot. The tile must leave more than 10% of the classifier's center disc bare: a 94/108 tile classified as `full`
and lost its white plate. At 84 it is `plate` and sits at 0.7 of the plate, as the gear did.
`icons/andromeda-settings-symbolic.svg` is the same panel as one even-odd path on the 960 viewport with fill
`#bebebe` (the format every menu symbolic uses), so themed tinting keeps working. File names are unchanged.

## *Rev 14* Settings icon follows the wallpaper (user, 2026-11-30)
User request: "make sure andromeda settings icon is also tinted based on the wallpaper", after spec 20 Rev 8 tinted the
folder and My Computer icons. The color `andromeda-app-settings.svg` takes the wallpaper colors with the same rule and the
same **Palette style** choice as the folders. The symbolic icon is unchanged (CSS already colors it). The About icon
shares the palette; the user then asked for it too (14d).

### 14a Colors
Each of the icon's four colors keeps its own HCT tone `T` and chroma `C`; palettes come from the same Standard (Tonal Spot)
scheme for the seed that Rev 8 uses (`buildScheme(seed, false, 'standard', 'standard', wallpaperKey)`), styled by the
**apps** style (`appsStyle`, as Rev 8):

| Stock | Role | Standard | Vivid | Neutral |
| --- | --- | --- | --- | --- |
| `#3186FF` | gradient top | `primaryPalette.tone(T)` | `Hct.from(primary hue, C, T)` | `secondaryPalette.tone(T)` |
| `#7473FE` | gradient bottom | `tertiaryPalette.tone(T)` | `Hct.from(tertiary hue, C, T)` | `secondaryPalette.tone(T)` |
| `#9DD2FF` | light tracks, knob, dot | `primaryPalette.tone(T)` | `Hct.from(primary hue, C, T)` | `secondaryPalette.tone(T)` |
| `#2C3796` | navy fill, knob | `primaryPalette.tone(T)` | `Hct.from(primary hue, C, T)` | `secondaryPalette.tone(T)` |

The tertiary bottom stop keeps the stock two-hue gradient (blue → violet becomes, e.g., green → teal). Match whole
`#rrggbb` tokens case-insensitively; opacity attributes and geometry stay. Light and dark use the same icon.
A source holding none of these colors is not tinted (stock content is used).

### 14b One stable file
- The icon lives at one stable path, `$XDG_DATA_HOME/andromeda/icons/andromeda-app-settings.svg`, so every holder of the
  icon (drawer, taskbar, desktop, search rows, media/QS rows, stock Alt+Tab via the desktop entry) keeps the same `GFileIcon`
  and only its content changes.
- It always holds something valid while Andromeda runs in the user session: the tinted SVG when apps are themed (the same
  condition under which Rev 8 writes the Adwaita overlay, `this._current(inputs)` path in `features/dynamicColor.js`), and the
  stock bytes otherwise (dynamic color off, apps theming off). Never write it on the greeter/lock-only paths.
- First use: the Settings color lookup in `lib/appIconOverrides.js` makes sure the file exists once per Shell process (if it
  is missing, write the stock bytes; small synchronous write, done at most once). If that fails, return the extension's own
  `icons/andromeda-app-settings.svg` as today. `ensureSettingsDesktopEntry` uses the same stable file for `Icon=` (with the
  same fallback), so stock Shell consumers follow the tint too.
- The two hard-coded paths in `features/appDrawer.js` (settings search result rows, ~3592 and the
  "Search on Andromeda Settings" fallback ~3950) use the override instead.
- Writes are atomic, skipped when the content is unchanged, and run on the same serialized color-write chain as Rev 8.
- When the file content changed in an apply, count it as an icon change: the existing `rescan_icon_theme()` +
  `_reloadRunningApps({iconsChanged})` round trip runs (once per apply, coalesced with the folder overlay), which makes
  St evict its file icon textures and makes GTK apps reread the desktop entry's icon. The Shell's own icons reload per 14e.
- Turning dynamic color off refreshes both icons once after the stock SVGs are written. Andromeda holds the same icon-theme
  alias for 150 ms and then restores the user's original theme. If Andromeda is disabled during the refresh, it restores the
  theme immediately. Shell shutdown skips the refresh.
- `disable()` does not delete the file (holders are gone; deleting would race with nothing). **Uninstall** removes it and
  the `andromeda/icons` directory if empty.

### 14c Tests
- Unit: a pure `tintSettingsSvg(text, style, scheme)` (in `lib/adwaitaTint.js` next to `tintAdwaitaSvg`, or a new lib
  file) on the real icon: for seed `0xff327f0e` each style replaces all four colors, the bottom stop uses tertiary in
  Standard/Vivid and secondary in Neutral, uppercase and lowercase hex both match, and a fixture with none of the colors
  returns `null`.
- Unit: the override returns the stable user file when it exists and the extension file when it can't be created;
  `settings-desktop-entry-test.js` expects the new `Icon=`; Uninstall test removes the file.
- Probe: change the seed/style and check the drawer's Settings icon texture changes color without a restart; turning
  dynamic color off writes the stock bytes back and shows the stock texture (14e).

### 14d About This Computer icon too (user, 2026-12-01)
"yes, tint the About icon too". `icons/andromeda-app-about.svg` uses the same four colors and gets the same 14a table
(gradient top primary, bottom tertiary, Neutral all secondary) and the same 14b handling with its own stable file,
`$XDG_DATA_HOME/andromeda/icons/andromeda-app-about.svg`: created with the stock bytes on first lookup in
`lib/appIconOverrides.js` (fallback: the extension file), used by `aboutComputerDesktopEntry` for `Icon=` (both the
applications entry and `features/desktop.js`), rewritten in the same apply as the Settings icon (one reload for both),
removed by Uninstall. Its symbolic stays as is. Tests: the 14c unit cases for the About icon too (all four colors replaced
for each style), the desktop-entry `Icon=`, the Uninstall removal, and the probe check on the About icon as well.

### Known limits (Rev 14 review, accepted 2026-12-01)
- The desktop entries are rewritten only when the App Drawer feature enables (it needs the taskbar). With the taskbar off,
  an upgraded install keeps the old `Icon=` path, so stock Shell surfaces (Alt+Tab) show the untinted icon; Andromeda's own
  surfaces use the override and still follow the tint.
- A tint write that has passed its last session check can still finish just after the screen locks (harmless: one small
  file in the user's data dir).
- Restoring stock never recreates a missing file, so a teardown that runs after Uninstall leaves nothing behind.
- Turning dynamic color off and then disabling and re-enabling Andromeda before the stock writes finish can skip the one
  restore round trip; GTK apps may keep the tinted icons until they restart (the Shell reloads them on re-enable).
- A Shell crash inside the 150 ms restore hold leaves `andromeda-reload` selected. It inherits the user's theme, so icons
  look the same; turning dynamic color on again restores the setting (its enable path already does).

### 14e The Shell reloads the icons itself (fixed 2026-12-01; was the last known limit)
Rev 14 assumed the icon-theme round trip "makes St evict and reload file icons". It only evicts them. `St.Icon` reloads on
the texture cache's `icon-theme-changed` only when its icon is a `GThemedIcon` (`st-icon.c`, `on_icon_theme_changed` checks
`is_themed`); an icon showing a `GFileIcon` keeps its texture until something else runs its update (a restyle that changes
its icon colors, size or shadow). So:
- Dynamic color off kept the tint until the next login: the Shell's restyle reloaded the icons before the stock bytes were
  written, and nothing reloaded them after.
- The apply path was one step behind for the same reason: a new wallpaper's Shell colors reloaded the icons from the previous
  tint's file, and a Palette style change alone (same Shell colors) didn't reload them at all. The old probe passed because it
  only asked for a texture that differed from the last one.

Fix: while the runtime is enabled, the extension follows `icon-theme-changed` (St has evicted its textures by then) and
`reloadAppColorIcons` (`lib/appColorIcons.js`) walks the stage for every `St.Icon` whose `gicon` is a `GFileIcon` of one of
the stable files, including the ones stock code makes from the desktop entry's `Icon=` path. It sets a different
`fallback_gicon` and puts the old one back, which runs St's own icon update: the old texture stays until the new one has
loaded, so nothing flashes, and no widget is restyled. It runs on every emission, like themed icons do, so a load that was
still in flight at the first emission is corrected by the next. The round trips of 14b stay: they are what evicts St's cache
and refreshes GTK apps. Disconnected in the runtime's disable.

Tests: unit (`tools/themed-icons-test.js`): only holders of a stable file are reloaded and each gets its fallback back.
Probe `settingsIconTint`: after Standard, a new seed with Vivid, Neutral alone (same seed) and dynamic color off, each
texture must show the color that the file on disk holds at the sampled point (the stock color after off); all fail otherwise.
The step turns external search providers off while it runs: one started by the drawer search could write a stale copy of
the probe's shared settings keyfile back and turn dynamic color off again.
## *Rev 15* Shipped Sheets glyph (user, 2026-12-01)

The user: "fix the google sheets icon when themed icon is turned on". The icon theme is now Adwaita,
which has no `google-sheets-symbolic`, so the Sheets web app fell back to a glyph generated from
Google's new color icon (a landscape card with a white "T" table line and a second card behind it).
The trace read as a loose "+" beside a box. Ship our own glyph, as for Gmail (Rev 11):
`icons/themed/google-sheets-symbolic.svg`, line art on a 24 grid, stroke 2, round caps and joins:
the front card (rect 2,5 16×14 rx 3), the back card's edge on the right, and the "T" line inside
(horizontal 5.5→14.5 at y 10.5, vertical at x 8 from 8.5 to 15.5). The web app named "Sheets"
resolves to it through Rev 4's slug (`google-sheets-symbolic`), checked in `icons/themed/` first,
so it no longer depends on MoreWaita. No code change.

## *Rev 16* Settings icon stays stock again (user, 2026-12-01, Beta 4.1.7)

The user: "revert andromeda settings getting the tint". Rev 14 is reverted for the Andromeda Settings icon only;
About This Computer (Rev 14d) keeps following the wallpaper.
- `syncAppColorIcons(tint)` writes the bundled stock bytes to `andromeda-app-settings.svg` whatever the tint
  (the About file still gets `tint(stock)`). Keep the stable per-user file, the desktop entry's `Icon=` and the
  Uninstall cleanup as they are, so no path changes and an existing tinted file is rewritten to stock on the next
  apply or restore. Nothing else of Rev 14 changes.
- A tinted Settings texture already loaded may stay until the next login (Rev 14 known limit); acceptable, since
  an update needs a logout anyway.
- Unit tests and the `settingsIconTint` probe step expect the Settings icon at stock bytes with dynamic color on
  and off, and About tinted with dynamic color on.

## *Rev 17* About and Tips icons stay stock too (user, 2026-12-06)

The user: "revert the dynamic icon colors outside of nautilus, specifically andromeda settings, explore, tips, about
this computer, etc". Rev 14d and spec 113's Tips tint are reverted the way Rev 16 reverted Settings: the Andromeda
Settings, About This Computer and Tips color icons keep their bundled colors whatever the wallpaper or Palette style.
The Files folder and My Computer tint (spec 20 Rev 8, the Adwaita overlay) is not changed.
- `syncAppColorIcons(create)` writes the bundled stock bytes to every stable file; the apply path passes `true` (create a
  missing file, as before), the dynamic color off path nothing (never recreate). An existing tinted file is rewritten to
  stock on the next apply or restore, and that write still counts as an icon change, so the 14b/14e reload runs once.
- The stable per-user files, the desktop entries' `Icon=`, the 14e reload and the Uninstall cleanup stay, so no path
  changes. `tintAppColorSvg` stays in `lib/adwaitaTint.js` (unit-tested) but nothing calls it at runtime.
- A tinted texture already loaded in the Shell may stay until the next login (Rev 14 known limit); an update needs a
  logout anyway.
- Tests: `performance-test.js` and the `settingsIconTint` probe step expect Settings and About at stock bytes with
  dynamic color on and off; `uninstall-test.js` checks that an apply rewrites a tinted Tips file with the stock bytes.
