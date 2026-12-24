# Spec 145: Round window corners in every app

**User request (2026-12-17):** Brave and Chromium windows have sharp bottom corners. Round corners everywhere, without blurry text in
the overview and without a large performance cost; GTK 3 apps that don't round their own corners too. **Target: v54. Not started.**

**Why the corners are square:**
- Chromium's Linux frame rounds the top corners only: `RoundedCornersF(radius, radius, 0, 0)` in `browser_frame_view_linux.cc` (159).
- GTK 3 can't clip a window's content to its frame, so [spec 82](82-app-window-shape.md) rounds only the top corners there.
- Mutter never rounds an app's window.

## How it works
Draw the window as stock does, then put back what was behind its corners:
1. Before the window paints, copy the four corner squares of the target framebuffer into a small texture.
2. Let the window paint natively. No offscreen, no scaling, no change to its texture or opacity.
3. Draw the copies over the corners outside the arc, with the window's own shadow and edge line continued around the curve.

**Ruled out (measured or read in Mutter 51.1, don't retry):**
- An offscreen shader effect, as the Rounded Window Corners extensions use: overview sharpness falls from 25.1 to 17.0 at 1.667.
- `MetaShapedTexture.set_mask_texture()`: Chromium's buffer is larger than its window (1750x1567 for 1721x1238) and JS can't see the
  crop; GJS can't pass `null` to clear it; Mutter asserts, ending the session, if a masked texture turns multi-plane (YUV).

## Measured with the prototype
Branch `145-window-corners`, `corner-proto/` (not for merging; `python3 -B corner-proto/slot.py <outdir>`). Brave Origin 1.100 in a
headless Shell without Andromeda, 2560x1600, Radeon 8060S.

| At 1.667 | Text compared with no rounding | Overview sharpness | CPU per frame, desktop / overview |
|---|---|---|---|
| No rounding | - | 25.1 | 0.46 / 0.83 ms |
| Corner copy | identical pixels | 25.1 | 0.75 / 1.08 ms |
| Offscreen effect | blurred | 17.0 | 0.54 / 0.71 ms |

- One window redrawing at 60 fps; every method held 60 fps. The effect's JS takes about 0.19 ms per window paint. GPU time was within noise.
- Corners look right at 1, 1.667 and 2.
- Corner check below, at 1.667 (square corners found): Brave all four; GNOME Disks (GTK 3, libhandy) all four; LibreOffice (GTK 3) the bottom
  two; Calculator (GTK 4 Flatpak) none. Inkscape (GTK 3 Flatpak, its
  start dialog) the bottom two, which have a radius of about 8 px and are widened to ours. Image Viewer crashed in the test sandbox before it showed a window (no icon loader there), so it is untested.
- Disks has visible flaws today: black specks in its bottom corners and a pale wedge between libhandy's small top corners and our 16 px
  header. The rounding covers both.

## Which windows
Decide by the window's pixels, not by app or toolkit. A window is a candidate while all of these hold:
- type `NORMAL`, `DIALOG`, `MODAL_DIALOG` or `UTILITY`, at least 100 px wide and high; never menus, tooltips, popups, docks or the desktop;
- not one of Andromeda's own helper windows (Stash drag surface, desktop drop);
- not fullscreen and no maximize flag set. Andromeda's half and quarter tiles count (Rev 4).

Corner check, once per candidate: for each corner, `actor.paint_to_content()` with a 64x64 logical px clip around the frame corner, then
`Shell.Screenshot.composite_to_stream()`, which resolves to a pixbuf.
- Intersect the clip with the buffer rect first and keep the resulting origin. Mutter cuts the clip silently, and Brave's side margin is only
  16 px: the first prototype read the wrong pixels because of it.
- Sample in logical px inward from the corner. **Square** means alpha at (3.5, 3.5) is at least 0.9 of the alpha at (10, 10), and that one is
  above 0.3 (so translucent terminals count). A radius under about 12 px counts as square. Round only the square corners.
- From the same pixels, read the straight edges' shadow 22 logical px inward along each edge, with alpha sampled bilinearly at the distance
  out from the edge. Bake one shade map per corner at 2 texels per logical px, `2 * (radius + 8)` texels on a side. Interpolate the side and
  end shadows by angle at the distance from the rounded edge. Outside the old frame, cap the result at the window's own alpha there.
  Missing pixels have alpha 0. The edge line, 22 logical px in from the corner on each edge: step out one capture px at a time
  from 1.5 capture px inside the frame while the pixel is within 0.02 (premultiplied RGBA) of the content 3 logical px inside.
  The next pixel out is the first pixel, with the content's end clamped to one capture px either side of the frame. Which
  pixel is the line depends on `bufferPx`, the window's buffer px per capture px, which the corner check passes with the pixels:
  `sqrt(texture px area / texture logical area) * clip.width / pixbuf.width`, from `actor.get_texture()`
  (`get_texture().get_width()/get_height()` over `get_preferred_size()`).
  - `bufferPx` above 0.99 (whole scales, and buffers at a whole scale on a fractional monitor): the capture shows the
    buffer's own rows, so the line is the first pixel. Only a first pixel within 0.02 of the segment from the content to the
    second pixel (the window's own antialiasing) is skipped for the second.
  - `bufferPx` below that (a 1.667 buffer in a capture at 2 is 5/6): Mutter filters the buffer, so the first pixel always
    holds at least `1 - bufferPx` of the content, and no test on the pixels can tell that mix from a real border (a pale
    border on a light window reads the same as 40% content over shadow). The line is the second pixel. If the first is on
    the segment from the content to the second at `t` and `1 - bufferPx / (1 - t)` is above 0.1, the second still holds
    that share of content, so the line is the third.

  (Rev 2, 2026-12-18: a fixed sample at (-0.5, 22) and (22, -0.5) hit Chrome's 1 px border on one edge and its shadow on the
  other at 1.667, because Chromium rounds its content to device px, so the arc's line went from gray to dark. Reading the first
  pixel at 1.667 gave a content-colored rim instead, 40/47/32 at alpha 186 on a window 492 px high.)
- Measured cost: 2 to 3.6 ms on the main thread, 5 to 21 ms until the result, for all four corners. Run it on an idle, never two windows in
  one frame, and never during an animation or a resize.
- The check must not see our own corners: skip the effect while `paint_to_content()` runs for it.

Run it after the first frame (wait 300 ms), when the window becomes floating again, and 300 ms after a change of focus or color scheme (apps
change their shadow; Disks goes from 0.15 to 0.09 below the window). Keep the focused and unfocused results per window, so later focus
changes need no read. Read again when the radius changes. Drop a result whose window closed, resized or stopped being a candidate meanwhile.
Until the first result the window looks as it does today.

**Rev 3 (2026-12-19, user report on Brave at 1.5):** a read taken before the client settles its buffer stays until the next resize. An unfocused
Brave read showed opaque px past the frame, so the shade map was solid and the corners painted as black squares; its focused read found no content
in the corner, so the window kept square corners until Brave restarted. A corner is **settled** when alpha at (10, 10) is above 0.3 and the
bilinear alpha 4 logical px out from each edge, 22 px in, is at most 0.9 (no shadow is that solid). Not settled means not square. When any
read corner is not settled, apply the result at once (that corner square, the others as read) and read again 1 s later, up to 5 more
times (the count resets on a focus change, resize or scheme change). Only a settled result is kept per focus state, so the next focus change
reads an unsettled window afresh. A corner whose capture failed counts as not settled. The cover check of a maximized or fullscreen window retries the same
way and calls the window opaque only from a settled read.

**Rev 4 (2026-12-20, user report on Brave Origin at 1.5, rounded corners off in Brave):** a half-tiled Brave had round top
corners and square bottom ones, and the user wants all four round. Mutter sends Andromeda's tiles no tiled state, so apps
keep the corners they draw when floating: Brave its round top, GTK 4 all four. Spec 12 Rev 53 builds on that, with taskbar
fillets shaped for a rounded corner. So `getTile()` no longer excludes a window: a half or quarter tile is a candidate and
the corner check decides as for a floating window. Stock Mutter tiles still set a maximize flag and stay excluded. The
corner check also waits while a split divider (spec 73) is resized live or commits its final size, as it waits for a resize animation. The same
report had Brave stay square after it was dragged down from a top-edge maximize, through focus changes. That didn't
reproduce in a nested Shell (Brave Origin, the user's settings, 3840x2160 at 1.5). A window that `getTile()` still
counted as tiled after that drag matches it, so recheck it on the desktop after this change.

**Rev 5 (2026-12-21, user question: why isn't Picture-in-Picture rounded?):** browser Picture-in-Picture is no longer excluded.
ChromeOS rounds its Picture-in-Picture window, and the exclusion recorded no reason: the corner copy never changes the window's own
pixels, so video plays as before. A Picture-in-Picture window is a candidate like any other floating window and the corner check
decides; it has no shadow, so only the backdrop is put back. On a side with nothing 2 and 3 logical px past the frame (alpha
0: no shadow, whether the buffer ends at the frame or has transparent padding) the edge line is transparent: a video's outermost px
would otherwise be read as a border and freeze along the arc (two Codex reviews). Title changes no longer matter to the corner feature.

**Rev 6 (2026-12-21, user report on Steam):** an XWayland window that Mutter draws the shadow for (Steam) showed a square patch
lighter than the shadow around it in each rounded corner. Mutter paints that shadow in `meta_window_actor_x11_paint`, outside the
actor's size, and clips it away under an opaque window (`clip_shadow_under_window`); `paint_to_content()` clips to the actor's size.
So the corner check read no shadow and the corners put back the bare backdrop. Fix: model Mutter's shadow for these windows.
- **Mutter-shadowed window**, all of: `get_client_type()` is X11; the buffer rect equals the frame rect (no frames client, no custom
  frame extents); `get_tile_match()` is null; `actor.get_paint_box()` succeeds and its box reaches at least 16 logical px past the
  frame on the left and the right (the effect never grows the paint volume; Mutter's shadow reaches 21 to 27 px). Decided when the
  corner check starts, in the focus state it reads.
- **Shadow model** (`lib/windowCornerGeometry.js`, Mutter 51.1 `meta-shadow-factory.c`, in logical px): parameters for every class
  the candidate types use: focused radius 10, offset (0, 3), opacity 128; unfocused radius 8, offset (0, 2), opacity 64. Box size
  `d = floor(0.5 + radius * 0.75 * sqrt(2 * PI))`, spread `3 * floor(d / 2)` (odd d) or `3 * floor(d / 2) - 1` (even d). The 1D profile
  is a 255-valued step blurred by three `blur_xspan` passes with Mutter's integer rounding and offsets (d, d, d for odd d; d shift 1,
  d shift -1, d + 1 for even d). The shadow of the frame rect is `opacity / 255 * P(x) * P(y) / 255^2`, with the shape moved by the offset:
  measured inward from a top corner `inY - yOffset`, from a bottom corner `inY + yOffset`, and the same for x. Sample it bilinearly at
  px centers, like the capture.
- `readCorner` takes the model in place of the capture's alpha at every point outside the frame, and the cap past the frame is the
  model itself. Inside the frame the capture still decides (square, settled, opaque). Edge line: the buffer ends at the frame, so the
  window's border, if any, is its outermost capture px inside the frame (this also holds for a 1x buffer captured at 2, where the
  usual reader walks past the frame). When that px matches the content 3 px in (within 0.02), the line is black at the model's alpha
  0.5 px outside the edge, so the ring continues the shadow instead of leaving a bright rim (Codex review).
- The shade map's straight edges come from the model alone (the capture's bilinear reader mixed the outermost window px into them), and
  the shader's ring stops at the frame line for these windows (uniform `framed`): their border lies inside the frame, so past it the
  capped shadow shows instead of a dark spur where the curve meets the straight edge (Codex review 2). The ring is fully gone at
  the frame line and feathered over the 1 device px inside it, so no px center past the line gets any of it (Codex review 3).
- The tiles of a Mutter-shadowed window reach 8 logical px past the frame like other windows: placement clamps them to the buffer rect
  grown by 8 px on each side instead of the buffer rect, which stays inside Mutter's shadow paint volume. The shade outside the frame is
  capped at the modeled square shadow, as for other windows, so it never gets darker than before.
- Test tool: `NESTED_X11=1` runs `tools/nested.sh` without `--no-x11`, so the check can open an X11 window.
- Checks: unit tests for the profile (zero past the spread, 255 deep inside, the even-d path) and for `readCorner` with the model on a
  capture that ends at the frame. Nested at 1, 1.667 and 2: an undecorated opaque GTK 3 window (`GDK_BACKEND=x11`, `set_decorated(false)`)
  on a uniform light backdrop, focused and unfocused. The model's darkening along the side and bottom, 40 logical px from the corner, 1 to 20
  px out, within 0.02 of the stage's; the square-fixture scans above with a largest rise of at most 0.03. A Wayland window and a client-side
  shadow X11 window (GTK 3 CSD under `GDK_BACKEND=x11`) are not Mutter-shadowed. Steam on the desktop after logout.
- **Checked 2026-12-21** (nested, Mutter 51.1, 400x300 logical fixture): model vs stage along the edges within 0.002 / 0.005 / 0.007 at
  1 / 1.667 / 2; largest rise at most 0.009 with the key on, focused and unfocused; 2 px outside the curve the darkening (0.24 focused) sits
  between the side's and the bottom's, where it was the bare backdrop before. Xwayland scales X11 buffers natively at 1.667 and 2, and
  Mutter's shadow stays in logical px there (paint box 21 px past the frame). The GTK 3 CSD window is not modeled. With a 1 px black
  border (inset box-shadow) the border continues around the curve and the extra darkening 0.5 px outside the frame is at most 0.004.
  Steam itself: owed.

**Rev 7 (2026-12-21, user report on Brave Picture-in-Picture at 1.5):** a hairline of the video stayed along the square outline of each
rounded corner. When a shadowless window's edge falls inside a device px, the window still paints that whole px, but the corner tile was
clipped to the exact buffer edge and missed it. A window with its own shadow never showed this: its buffer ends far from the curve.
- In copy mode the buffer bounds that clip the tiles are rounded outward to whole device px, plus one more on every side: Mutter moves a
  buffer painted 1:1 onto whole device px, up to a px past its exact edge. A px the window doesn't paint is backdrop copied over itself.
- Reproduced at 1.5 on 3840x2160 (lane `s15`, only with `--scales`): a 0.81 dark line at an odd position and 0.20 at an odd size without the fix.
- A side with nothing past the frame (the Rev 5 test) has no shade at all, so the faint rim recorded in Rev 5 is gone.
- Check: `windowCornersLook: shadowless edges leave no outline` moves a shadowless window over odd positions and sizes and allows a
  largest darkening rise of 0.03 outside all four curves.

**Rev 8 (2026-12-21, user report on Brave; the user lifted the feature freeze for this one item):** Picture-in-Picture gets a drop shadow,
since browsers draw none.
- **Which windows:** the title is "Picture in picture" or "Picture-in-Picture" (any case), the window's corners are being rounded, and all four
  corners have nothing past the frame on either side (the Rev 5 test, `bare`); native round corners don't matter. A PiP window with its own or Mutter's shadow keeps it.
- **Shadow:** `BANNER_SHADOW` (0 8 24 at 0.3 and 0 2 6 at 0.2, logical px) around the frame rect with the corner radius, the same focused and
  unfocused. None in high contrast, like every soft shadow.
- **How:** `addSoftShadow()` on the window actor, outside the corner effect, so it paints first and the corners copy a backdrop that already holds
  it. `keepCornersInnermost()` moves both inside a later effect such as the lamp. It is disabled with the corner effect (covered windows are
  culled), and paints only on a view where the corners may. It grows the paint volume; `invalidate_paint_volume()` follows every change. It paints only when the corner effect is enabled
  and in copy mode, so the corner check, window screenshots and offscreen paints never contain it.
- **Known limits:** no shadow while the magic lamp runs (transparent mode). A browser in another language names the
  window differently and gets no shadow. A PiP window at a monitor seam whose frame is covered by a fullscreen window loses its shadow on the
  other monitor too. An XWayland PiP window that turns opaque in place, so that Mutter starts shadowing it, keeps ours as well (Codex review 2).
- Checks: `windowCornersLook: Picture in picture shadow` (darker on all four sides, rise at most 0.03 around each curve) and `... removed`.

**Rev 9 (2026-12-24, user approved; bug fix under the freeze):** window previews stay sharp. The overview previews, desk thumbnails, taskbar previews
and Quick Switch cards were rounded with `RoundedClip` / `RoundedBoxClip`, offscreen effects. Mutter draws those at the next whole scale and
shrinks them back, and the windows inside lose their mipmaps.
- **Measured** (nested, small monospace text, clip on vs off, mean pixel gradient): overview -10% at 1, -5% at 1.667, +16 to +37% at 2 (strokes missing);
  taskbar previews +27% at 1.667 and +43% at 2, Quick Switch +9 to +18% and +40 to +47% (text becomes random dots; more gradient is aliasing here).
  The "Overview sharpness" numbers above were measured without Andromeda's own overview, so they missed it.
- The old radius was in physical px, so at 1.667 and 2 the corners were smaller than the CSS radius around them, and a maximized window's
  preview was nearly square. The radius is now logical: 10 overview, 8 desk thumbnail, 12 taskbar preview, 16 Quick Switch.
- **Effect:** `PreviewCornersEffect` in `lib/windowCorners.js`, a `WindowCornersEffect` for a preview's host actor: the frame and the buffer are both the
  host's own box, there is no shade and no edge line, and it always copies. It keeps the old effect names, and the overview keeps its rule
  that these effects are off during motion and return in batches (spec 12 Rev 10, Rev 62).
- **Overview previews** round the bottom two corners, and only when the window's buffer equals its frame (maximized, fullscreen, frameless). A window
  with a margin draws its own shadow and corners there, which the copy would cut; the old clip rounded only its transparent margin.
  This is checked on every paint, so a window that gains or loses its margin while the overview is open is followed.
- **Inside a `plain` host** (thumbnails, taskbar, Quick Switch) the window's own corner effect stays off as before, now also without an offscreen.
- **Fallback:** on a rotated or HDR monitor, where the copy isn't allowed, these places keep the old offscreen clip. So does Quick Switch with frosted
  glass: glass flattens its panel, and copying from that buffer wraps it in JS, which can keep its texture until the next collection
  (`st-gjs-gotchas.md`). Measured growth was too noisy to size it: medians of 93 and 95 MB per 10 openings with the copy and without, highest 199 and 98 MB.
  Its text is as soft there as before Rev 9. The clip is a `RoundedBoxClip` in local units, so the radius is logical.
- A resting overview preview has no offscreen now, so a window's own corners and a Picture-in-Picture window's shadow are drawn there in copy mode, as they already were in motion.
- **Cost** (nested at 1.667, 14 maximized windows, busy laptop): a repainting window redraws only its own preview and thumbnail, 0.3 to 0.7 ms of
  CPU each, with frames as regular as before. Redrawing the whole resting overview takes about 9 ms of CPU instead of 5. Opening and closing are
  unchanged, because the effects are off during motion. GPU time wasn't measured.
- **Known limit:** Quick Switch picks its clip when it opens. If glass turns on or off while it is open (Power Saver changes with Alt+Tab held), its cards
  keep the first clip until the next opening.
- **Known limit** (also before Rev 9): while the overview moves, the thumbnail's effect is off, so a floating window's own corners show in its thumbnail.
- Checks: probe step `previewCorners` at 1, 1.667 and 2.

## The effect (`lib/windowCorners.js`)
- Radius: `appWindowRadius(settings)` (16, or 15 without Googlebook windows), in logical px, times the paint scale.
- Where the corners land comes from the target framebuffer's modelview and projection matrices and viewport at paint time, so the overview, desk
  thumbnails and open/minimize animations work without special cases. Skip the paint when the transform isn't upright and axis-aligned.
- Tiles start at whole device pixels, reach 8 logical px past the frame to cover the old square shadow, and are drawn 1:1 with nearest
  filtering. At a radius of 16 px the tiles are 24, 41 and 48 device px at 1, 1.667 and 2.
- Coverage is the rounded corner's distance, softened over 1 device px, with a 2 logical px feather at the straight edges of the tile and
  at its outer reach. Outside the arc, darken the copy by the shade map with linear filtering. Draw a 1 logical px ring in the measured edge
  color, going from the side's alpha to the end's by angle. (The prototype averages the two, which leaves Brave's lower curve pale.)
  The sampled edge color already includes the shadow and replaces it inside the ring.
- Always blend in two passes: erase with `dst * (1 - coverage)`, then add `copy * coverage`. One "over" pass can't clear a transparent target.
- One tile texture per window (4n x n, grow only). Put the four shade maps side by side in a second texture when the look changes.
  The two pipeline templates share the coverage calculation. Only the add pass samples the shade texture.
- **Skip early:** paint only the window when the redraw clip touches none of the four corners (typing, scrolling, video inside a page).

## Paint method (decided 2026-12-17, from Mutter 51.1 source)
**Order.** Override `vfunc_paint(node, paintContext)` only. Never chain up and never touch `node`: pick the mode, blit (copy mode), paint
one cached `Clutter.ActorNode(actor, -1)` with `node.paint(paintContext)`, then paint the cached corner node the same way. Stock's own
version only adds that ActorNode as a child and paints it after the override returns, so this is equivalent. The actor node must paint
exactly once: wrap only the corner work in try/catch, warn once and go plain on an error.

**Lifetimes.** The wrapped `node` and `paintContext` hold no framebuffer. Only `paintContext.get_framebuffer()` does, so never call it
for a capture or for an offscreen effect's buffer (up to 36 MB per overview preview).

**Mode**, first match:
1. The feature's own corner check is capturing this actor: **plain**.
2. `actor.is_in_clone_paint()`: the first host registered for this actor with `get_opacity_override() >= 0` gives its mode; else go to 4.
3. Not a clone, and `actor.get_opacity_override() >= 0` (an offscreen effect on the window itself: lamp, dim): **transparent**. An ancestor
   with an override: **plain**.
4. `currentPaintView()` is set: **copy** from `paintContext.get_framebuffer()`. If it isn't the tracked framebuffer, also count
   `stats.foreign` and warn once when it is a clone paint; after 3 per effect, clone paints go plain until the overview hides or the effect
   is enabled again. Direct paints stay on: their only other targets are casts, with one buffer per stream.
5. No view: `paintContext.get_redraw_clip() === null` means a capture of the actor (`paint_to_content`): **transparent**. Otherwise (a stage
   screenshot or a cast) **copy** from `paintContext.get_framebuffer()`.

| Target | Mode |
|---|---|
| Stage view; moving clone in the stage (overview, desk switch) | copy |
| Stage screenshot, screen cast | copy |
| `paint_to_content()`: resize snapshots, Glint, window screenshots | transparent |
| Lamp and other offscreen effects on the window | transparent |
| Overview `preview` and `window_container` hosts, when one is redirected (a fade, the fallback clip) | transparent |
| Quick Switch, taskbar preview, desk thumbnail hosts (they round it themselves) | plain |

- Transparent mode: same quads and shader with the copy as 0, so only the shadow and edge line are added. Placement uses
  `actor.get_resource_scale()` without pixel snapping; no framebuffer is fetched.
- Host registry in `lib/windowCorners.js`: `setCloneHost(sourceActor, host, mode)` and `clearCloneHost(sourceActor, host)`, called from
  `desksWindows.js`, `desksOverview.js`, `quickSwitch.js` and `taskbarPreviews.js`.
- Our effect must be innermost (last). `keepCornersInnermost(actor)` removes and re-adds the same instance; `LampEffect.pour()` calls it
  after adding its effects.
- Plain when the transform isn't upright, radius x scale is under 3 px, a tile is over 96 px, or the view's colors fail the test
  frosted glass uses (`colorsAllowed`, HDR). Clamp the 8 logical px reach to the buffer rect. The tiles stay within the window's existing
  paint volume, including when the buffer has no shadow margin.

**Caches.** `_actorNode` on first paint, dropped in `vfunc_set_actor` (it holds a raw actor pointer). Up to 4 slots keyed by mode, target
width x height and clone; each has two pipeline copies and the erase node with the add node as its child. Rebuild a slot when
the modelview matrix differs (`equal_fast`) or the geometry or look serial changed. The feature bumps the serial on `size-changed`; painting
never calls `get_frame_rect()`. Drop all slots on `monitors-changed`. Key on numbers, never on a view.

**Early skip** (stage view only). Read `paintContext.get_redraw_clip()` once per view per frame and share it between windows, keyed by a
serial that `lib/softShadow.js` raises in `before-paint`; drop it on the next frame. Each slot keeps four `Mtk.Rectangle` in stage px, 1 px larger
than its tiles. Blit only the tiles where `contains_rectangle()` isn't `OUT`. Never `get_extents()`.

**Partial redraws** need nothing more: Mutter never culls below an actor with an effect, the blit ignores the clip, and pixels outside it
are the last finished frame. Blit right before the actor node and never draw outside the clip stack.

**Checked headless 2026-12-17** (prototype with this paint order, Brave at 1.667): text pixels identical to no rounding on the desktop and in the
overview, no new CRITICAL, and `get_redraw_clip()` is `null` inside `paint_to_content()`. Not checked: the blit on a real monitor's framebuffer.

## Covered windows
Mutter doesn't cull an actor that has an enabled effect: a rounded window is painted even when another window covers it completely. So set
`effect.enabled = false` while a maximized or fullscreen window above it covers its monitor, outside the overview and desk switches. A window only counts as covering once its animation has
ended and the corner check found its pixels opaque (alpha above 0.99 at (10, 10) in all four corners), so a translucent maximized terminal never does. Update on
restack, size, minimize, workspace and overview changes, never per frame. Disabling also keeps fullscreen direct scanout untouched.
Window captures temporarily enable the covered effects for the synchronous paint, so covered windows keep their rounded corners in captures.

## Feature and setting
- `features/windowCorners.js`, `WindowCornersFeature`, modes `['user']`. `disable()` removes every effect, signal, source and pending check.
- Key `round-window-corners` (b, default **true**), row **Round window corners** on the Appearance page under Desktop layout, after Resize placeholder
  (the Googlebook windows row is gone since spec 116), subtitle "Round the corners of apps that leave them square". Independent of App colors. Add it to the settings index (spec 65).
- The extension guard (spec 77) blocks the four Rounded Window Corners extensions while this key is on and only warns about them while it is off
  (Fable, 2026-12-17: theirs is the effect that blurs text, and the two together are untested).

## Build order
1. `lib/windowCorners.js` and the feature for Brave, with the checks marked **gate**. Stop and report if one fails.
2. The corner check for all apps, focus and theme changes.
3. Setting, settings index, full check list.

## Required checks (none done yet unless stated above)
Timing gates compare medians of alternating runs (3 pairs, 5 in the long form), with 1 s to settle after each switch. At 1, 1.667 and 2. Each must fail, or show the square corner, with the feature off.
- **Gate, many windows:** 8 rounded windows, one redrawing at 60 fps, on the desktop and in the overview: 60 fps held, at most 1.5 ms more
  CPU per frame than with the feature off.
- **Gate, covered:** the same 8 under a maximized window redrawing at 60 fps: no measurable difference from the feature off.
- **Gate, overlap:** a rounded window over one that redraws at 60 fps: the notch follows it with no stale pixels. Read the view's
  framebuffer after normal frames; a `Shell.Screenshot` repaints everything and would hide the fault.
- **Gate, memory:** 5 minutes of redraws of 8 windows, 200 overview openings, 200 animated resizes, after one warm-up opening. Two readings of
  `drm-total-gtt`: (a) before any forced collection, at most 10 MB more than the same script with the feature off (a forced one would
  hide the fault); (b) after `System.gc()` and 2 s, repeated once if needed, within 10 MB of the start. The product never forces a collection.
  Resize snapshots (34 MB each at 1.667) wait for a collection with or without this feature, which is why (a) is a comparison.
- `stats.foreign` stays 0 through overview, a drag in the overview, desk switch, Quick Switch, taskbar preview, minimize and a recording.
- Drag, resize, maximize, half and quarter tiling and back, minimize and restore (lamp), open, close, desk switch, fullscreen: no square
  corner, black corner or flash. Sample the closing actor during its destroy animation and wait for its removal. Include the `lib/windowResize.js` snapshots.
- Two monitors with different scales, a window across both, and corners partly off screen.
- Quick Switch, taskbar previews, Glint capture and window screenshots: corners are transparent, not black.
- Under an opaque cover at rest, check that a capture through `withCoveredCorners` has transparent tips, a plain capture has square tips,
  and the covered effect is disabled again after capture.
- Frosted glass on: menus over a rounded corner show the right backdrop.
- Text inside the window is pixel-identical with the feature on and off, on the desktop and in the overview.
- Apps: Brave, Chrome (Flatpak, GTK 3 mode), an Electron app, Disks, LibreOffice, Inkscape, a Qt app, an XWayland app, a translucent
  terminal, an app without a shadow; GTK 4 apps unchanged.
- Dark and light style, focused and unfocused shadows, and dialogs. Measure shadows 300 ms after focus and the corner look settle, with the key off and on.
- Square fixtures with a tight shadow (gone within 5 logical px) and a wide shadow (30 logical px or more) on a uniform light backdrop,
  focused and unfocused. Below each bottom corner and along its side, scan outward from 1.5 logical px outside the arc to 14 logical px
  past the frame. Scan columns and rows from 6 logical px outside the corner to the arc center. Darkening is `1 - R / R_backdrop`.
  Its largest rise along any scan must be at most 0.03 with the key on (the old square shadow measured 0.045 to 0.12). Log the rise with the key off.
- Browser menus, tooltips and drag icons are not rounded. A shadowless square Picture-in-Picture window is rounded (Rev 5).

Unit tests: corner placement, square/round decision with byte arrays (include a clip cut off by the buffer, Brave's case), candidate rules,
the covered rule.

## Known limits
- Content in the last few px of a rounded corner is hidden, as in GTK 4 apps.
- A colored glow around a window is drawn as a dark shadow inside the curve.
- The corner stays clickable: input isn't changed.
- At a fractional scale the edge line holds no content but only part of the window's border row, mixed with the shadow row after it:
  between a third and all of it at 1.667, between half and all at 1.5, depending on where the window's pixels fall. A strong border can look
  fainter at one end of the arc than at the other.
- A recording or screenshot of an HDR monitor, which doesn't check colors, may show slightly wrong colors in the corners.
- Windows on a rotated or HDR monitor keep their square corners.
- At 1.667 the focused tight shadow (GTK 4's) is up to 0.03125 lighter at one spot of a curve than beside it, one 8-bit step over the 0.03 aim and
  too small to see. Measured the same since the probe applies the real scale (12-21).
- A window with no shadow but a border outside its frame gets no edge line around the curve (Rev 5).
- A full screenshot's framebuffer (16 MB at 2560x1600) stays in memory until the next collection.
- While a window leaves maximized, the shell's fading picture of its old size has square corners, as it does for native GTK apps.
- When focus changes, the shadow inside the curve switches at once, while GTK apps fade theirs over 0.2 s.
- A maximized window that turns translucent when focus or the color style changes keeps the corners below it square for about 0.3 s.
- A window tiled from Snap Assist keeps square corners while the picker shows (its actor is hidden behind a clone) and is read
  once the picker closes.
- After the corner radius changes, open windows have square corners for about 0.3 s, until they are read again. The radius has no settings row.
  A window covered by a maximized one is read again only once it is uncovered; a capture of it until then has square corners.
- Mutter-shadowed X11 windows (Rev 6) use Mutter 51.1's built-in shadow values, which GJS can't read. A later Mutter with other values
  or a window opacity property (`_NET_WM_WINDOW_OPACITY`) makes the curve's shadow differ a little from the sides.
- A translucent frameless X11 window (an X11 terminal with a see-through background) has Mutter's shadow under it too, which the
  capture doesn't show, so its curve's shade can differ slightly from the sides (spec-checker, recorded).
- An X11 window that Mutter would shadow but marks itself shaped (`_NET_WM_SHAPE`) gets no Mutter shadow; the paint-box test keeps it out.
- With the debug setting for the redesigned screenshot UI off, the stock window picker captures covered windows with square corners.
- Edge line (Rev 2 review, recorded instead of another round):
  - At a fractional scale, a fully opaque light 1 px border can fade toward one end of the arc at some window sizes, because the filtered
    capture's second px is read. Chromium's translucent border is not affected this much.
  - At 1.5, the shadow around the probe's focused wide-shadow window rises by up to 0.0625 at the curve (0.14 with the key off), also before Rev 7.
  - A border exactly collinear with the content and the shadow (black outline on pure black content) reads as the shadow, so it fades around the arc.
  - A client that crops its buffer with a viewport source rectangle can get the wrong buffer px per capture px, and with it a faint content-colored line.
  - Reading the buffer size wraps the window's texture in GJS, which can keep one old client buffer alive until the next collection after a
    resize or close. Mutter 51 offers no getter that returns the size without the texture.
