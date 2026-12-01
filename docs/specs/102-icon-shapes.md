# Spec 102: App icon shapes

Status: Rev 1 (2026-11-30, user request; reference: Pixel Launcher "Shape" picker, Android 16). Rev 1: lobe-union cookie outline.

The plate behind app icons can take one of five shapes, picked in preferences like the Pixel's
wallpaper & style "Shape" tab: **Circle** (today's look, the default), **Square**, **4-sided cookie**,
**7-sided cookie** and **Arch**. Every place that draws an `IconPlate` follows the choice: the desktop
(apps, places, trusted launchers, folder minis, drag visuals), the taskbar (buttons, drag sprite,
overflow minis), the app drawer and the widget picker. Themed icons (spec 19) use the same shape with
their accent disc. With "App icon backgrounds" off there is no plate, so the shape does nothing.

## Geometry
All shapes fill the plate's `d × d` box (d = the plate diameter, 48 on the desktop). Outlines are
smooth: no sharp corners anywhere.

| Key value | Shape | Outline |
|---|---|---|
| `circle` | Circle | circle of radius d/2 (today) |
| `square` | Square | rounded square, corner radius 0.25·d |
| `cookie4` | 4-sided cookie | ring of 4 round lobes on the diagonals (lobe radius 0.50, smoothing 0.26), shallow U-shaped valleys at the top, bottom, left and right middles |
| `cookie7` | 7-sided cookie | ring of 7 round lobes, one pointing straight up (lobe radius 0.38, smoothing 0.18) |
| `arch` | Arch | top corners radius 0.5·d (a half circle across the top), bottom corners radius 0.11·d, flat bottom |

Cookie outline (Rev 1, replacing Rev 0's cosine outline, which made the 4-sided cookie a pillow): in a
unit space, the shape is where the smooth union (polynomial `smin`, k = smoothing) of a center disc of
radius `1 − lobe` and `n` lobe discs of radius `lobe`, centered at distance `1 − lobe`, is ≤ 0.
Cookies are scaled so their bounding box's longer side is d, then centered in the box (the
7-sided cookie isn't vertically symmetric, so center its bounding box, not its polar origin).
The manager tuned these constants against the Pixel reference screenshot (2026-11-30).
The geometry is our own math, not copied from Google assets.

## Drawing
- **Circle, Square, Arch** stay CSS: the plate's `border-radius` is set as an inline style from d
  (St scales inline px; per-corner `border-radius: tl tr br bl` for Arch). The color still comes from
  the existing CSS rules.
- **Cookies** can't be drawn with CSS. The plate's background goes transparent (inline style, so no
  CSS rule can paint a square behind it) and it shows an `St.ImageContent` with the shape filled
  in the plate color:
  - The alpha mask is computed in JS (analytic coverage with 4×4 supersampling per pixel, pure code
    with no St imports, so prefs and the unit test can share it) at physical px:
    `round(d × deviceScale)`, or for views with no device scale `round(d × max(scale_factor, every
    monitor scale))`, the same rule `queueGlyph` uses. Never upscale a mask.
  - The color is read from the plate's theme node via a custom property `-andromeda-plate-color`, set
    alongside `background-color` in every rule that colors a plate: `.andromeda-icon-plate`, the themed
    rules in stylesheet.css and the ones `dynamicColor.js` generates, and the desktop folder
    background rules.
  - Masks are cached by (shape, physical size), colored contents by (shape, physical size, RGBA), and
    shared between views. Recolor on `style-changed`, deferred to an idle like `_queueGlyphColor`.
    Both caches clear on icon-theme change and with the last view, like the existing caches.
- The glyph, St.Icon and raster layers stay on top of the plate as today, at the same sizes (0.7·d
  for icons, 0.60·d for themed glyphs).

## "Full" icons
`classifyIcon()` marks artwork that already fills a circle as `full`, and today that shows with no
plate. In any shape other than Circle, a `full` icon is treated as `plate`: it sits at 0.7·d on the
shaped plate, as Android does with legacy icons. Circle keeps today's behavior.

## Things that assumed a circle
- **Desktop folder background** (`.andromeda-desktop-folder-icon`, also the drag visual about
  desktop.js:4714): takes the same shape with its own color. Its mini icons are `IconPlate`s and
  follow on their own.
- **Taskbar icon shadow** (`_iconShadow`, `addSoftShadow` radius 20): Circle keeps the radius of d/2,
  Square uses its corner radius. Arch and the cookies hide the shadow, because a rounded-rect shadow
  would show in their valleys and corners.
- **Taskbar notification dot** (`taskbarDotGeometry`): the dot sits on the shape's edge, as Launcher3
  does. Today's offset is 0.325·d for a circle whose edge at 45° is 0.354·d; keep that ratio and use
  the shape's own 45° edge point (compute it from the geometry). The glow (`createNotificationGlow`)
  follows the shape if it takes a radius, and otherwise stays round.
- Focus and hover rings belong to the buttons, not the plates, and don't change.

## Settings and preferences
- New key `app-icon-shape` (type `s`, choices `circle|square|cookie4|cookie7|arch`, default `circle`,
  summary "Shape of app icon backgrounds").
- Home screen > Appearance:
  - The `app-icon-circles` switch is renamed **"App icon backgrounds"**, subtitle "A white shape
    behind app icons on the desktop, taskbar and in the app drawer". The key keeps its name.
  - A new row, **"Icon shape"**, right after it, with five toggle tiles: each one is a `Gtk.DrawingArea`
    drawing its shape from the same geometry module, filled in the row's foreground color. Exactly one
    is active and it follows the key, both ways. Each tile's tooltip and accessible name is its
    shape's name. The row is insensitive while `app-icon-circles` is off.
- `lib/settingsIndex.js`: update the `app-icon-circles` title and keywords (shape, background), and add
  an `app-icon-shape` entry (`kind: 'choice'`, `requires: ['app-icon-circles']`).
- `lib/iconPlate.js` exports `setIconShape(shape)` beside `setIconCircles`. `desktop.js` and
  `taskbar.js` call it wherever they call `setIconCircles`, including their disable paths, which
  reset it to `circle`, and they listen to `changed::app-icon-shape`.

## Checks
- New `tools/icon-shapes-test.js` (display-free): every shape's mask stays inside the box, touches it
  on its longer side, and is left-right symmetric; Circle and Square match the analytic area within 1%;
  cookie4 is also up-down symmetric; the 45° edge points and dot offsets are as described above.
- Probe: a step that cycles all five shapes with the desktop and taskbar up (test settings, never
  `gsettings`) and fails on any JS ERROR or CRITICAL; add it to `tools/probe/coverage.json`.
- Screenshots at scales 1, 1.667 and 2: each shape on the desktop, taskbar and drawer, with Themed
  icons on and off, light and dark. Cookie edges must stay sharp at 1.667.

## *Rev 2* Edge for shadowless taskbar plates (user, 2026-11-30)
Arch and the cookies have no soft shadow on the taskbar, so on a light taskbar a white plate's edge is
nearly invisible. Those shapes get a thin edge in place of the shadow:
- A new `IconPlateBackground` (lib/iconPlate.js) with style class `andromeda-icon-plate-edge` sits directly
  below the taskbar plate, in the same slot as `_iconShadow`. It draws the same shape grown outward by a
  ring of `w = max(1, round(scale))` physical px (scale = the monitor's device scale, or the largest
  monitor scale, as for the masks). That's 1 px at scale 1, 2 px at 1.667 and 2.
  - Arch uses physical-pixel masks for both layers. The edge grows each corner radius by `w` around
    its original center, so the ring is even all around.
  - Cookies: the mask for the plate's physical size + 2w, centered. A plain scale-up is fine at this size.
  - The plate covers the middle, so only the ring shows.
- The mask fills come from `-andromeda-plate-color` over transparent backgrounds. The edge is
  `rgba(0, 0, 0, 0.12)` on the light taskbar (`.andromeda-taskbar-light`) and `rgba(0, 0, 0, 0.24)` on
  the dark one.
- It's shown exactly when `_iconShadow` is hidden only because of the shape: backgrounds on and shape
  `arch`, `cookie4` or `cookie7`. Otherwise it's hidden. It moves with the plate in the bounce and drag
  translations (the actor lists near taskbar.js:1059 and 1093) and is destroyed with the button.
- The icon artwork keeps its existing pixel snap. The plate and edge share a separate position
  adjustment inside their motion layer so their mask origins also land on whole physical pixels.
- Desktop, drawer and widget picker plates don't change, and neither do Circle and Square.
- Check: in screenshots at 1, 1.667 and 2, light and dark, each of Arch, cookie4 and cookie7 on the taskbar
  shows an even ring with no gap or doubled edge at the plate's border.

## *Rev 3* Circle and Square plates as physical-pixel masks (user, 2026-12-01)
User report: on the desktop at a fractional scale (1.5 on the AW2725Q, 1.667 on the laptop) the white
circle plates, most visibly Andromeda Settings, aren't round. Each edge is stair-stepped and lumpy.
Cause: Circle and Square still draw from the CSS `border-radius`. St rasterizes it with Cairo at the
integer resource scale (2) and Mutter resamples that texture to 1.5/1.667 with no mipmaps. Cookies
and Arch already use the physical-pixel masks and look clean.
- Every shape (Circle, Square, Arch, cookie4, cookie7) uses the mask path from *Drawing* in every
  `IconPlateBackground`: desktop, drawer, widget picker, taskbar, folder backgrounds and their minis.
  Same mask size rule (`round(d × deviceScale)`, otherwise `round(d × max(scale_factor, every monitor
  scale))`), same caches and the same `-andromeda-plate-color`. Circle is the mask with radii
  `[0.5, 0.5, 0.5, 0.5]` and Square uses `[0.25, ...]` from `radiusFractions` (lib/iconShapeGeometry.js), both via
  `generateIconShapeMask`.
- **No empty first frame.** The mask is set from an idle, so until a view's mask content is set, its
  CSS background stays and paints the plate: no `background-color: transparent` before then. For Circle
  and Square, the inline `border-radius` from `iconShapeRadii` stays as the fallback until the mask
  arrives. Then the background goes transparent in the same idle that sets `content`. Arch and the cookies
  keep their current behavior (Arch's CSS fallback is fine too; cookies show nothing until the mask is
  ready, as today).
- When the shape changes to Circle or Square, the content and fallback style switch the same way.
  Switching back from a masked shape never leaves a square CSS background or a stale content.
- The Rev 2 taskbar edge ring stays limited to Arch, cookie4 and cookie7. Circle and Square keep the
  soft `_iconShadow` and no edge (taskbar.js:906 unchanged). The edge actor's visibility must not
  follow the new "masked" flag; give it its own condition.
- On the taskbar (pixel-aligned) plate, Circle and Square get the same pixel snap as Arch:
  `extent = physicalSize / scale × stScale`, centered, with the mask origin on whole physical pixels.
- Folder backgrounds whose box isn't d × d (desktop `_folderBackground` during animations) keep stretching
  the content with `RESIZE_FILL` as Cookies do now.
- Check: unit tests + lint; probe screenshots of desktop, drawer and taskbar at 1, 1.5, 1.667 and 2.
  The plate's edge is smooth with no flat runs or stair steps. A white Circle plate measured
  row by row matches a circle of diameter `round(48 × scale)` to ±1 px. There's no blank frame
  when the drawer opens or a desktop icon is added.
