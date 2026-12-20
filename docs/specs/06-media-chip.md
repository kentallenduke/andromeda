# 06 Media chip and popup

Board: "Media chip + popup — Googlebook style". Files: `features/media.js`, `stylesheet.css`.
Data: MPRIS (already read by media.js).

## Chip (top bar, right side, leftmost of the status icons; see Rev 2026-11-06)
- 26 tall (the stock screen-recording pill: 2.2em panel less its 3px button border, 26 at 11pt), was 24; radius 28 (pill), 2px outline, width 46–140, padding 0 4 0 6, gap 6.
- Contents: app icon 18 · song title (12 600, max 74 wide, 98 on screens ≥ 720 dp wide,
  faded out over its last 12 px instead of an ellipsis) · play/pause icon button 16.
- Closed: dark fill (surfaceDim-like), outline outlineVariant, text onSurface.
- Popup open: fill and outline primary, content onPrimary.

## Popup card
- 400×200, radius 28, panel shadow, under the chip, end-aligned.
- Multiple cards keep their order and 2px gaps; overflow scrolls within the monitor's work area with an overlay scrollbar and reveals keyboard-focused cards.
- Background: album art cover-filled with a left-to-right dark gradient for legibility;
  without art use the panel color.
- Padding 16. Top row: app icon 24 · spacer · output-device pill (32 tall, radius 16,
  white 20% fill, speaker icon + device name) → opens the Audio page's output list.
- Album-art thumbnail 56×56 radius 12 (cover-filled, the original art, not the upscaled or
  blurred copy) left of the title, 12 gap; hidden without art. (Restored 2026-10-31, user
  request; the pre-06 card had it.)
- Title 18 600 (ellipsized) over artist 13; play/pause button 72×48 radius 24 to the right.
- Bottom row: previous 48 · elapsed time 12 · seek bar (below) · total time · next 48.

### Play/pause button (added 2026-10-31)
- 72×48, fill primary, icon 24 onPrimary. Pressed (`:active`): onPrimary state layer 10% over
  primary (hover/focus stay 8%).
- Corner radius follows the play state, not the click: playing 16, paused 24 (Googlebook
  passes 48, which clamps to half the height). Animate between them with the same no-bounce
  spring as the seek bar (damping 1, stiffness 1500); snap on first show. Track changes from
  any source (keyboard, the app, the chip) animate too.
- On click (the release, not the press), only when the action is enabled: the button scales
  about its center 1 → 1.125 in 250 ms, then back to 1 in 250 ms, both FastOutSlowIn
  (cubic-bezier 0.4, 0, 0.2, 1). A new click restarts from the current scale.
- Same click starts a circular card ripple, centered
  on the button's center in card coordinates, drawn over the card's content and clipped to
  the card's rounded shape:
  - Duration 1500 ms, raw progress t linear 0 → 1; size eased with Material standard
    (cubic-bezier 0.2, 0, 0, 1): e = std(t).
  - Max diameter = 2 × max(cx, cy, w − cx, h − cy), so it reaches past
    the far edge; radius r = e × max diameter / 2.
  - Color primary at alpha 100/255; no sparkle, no distortion.
  - Inside fill: a disc of radius 1.25 r, alpha × fadeFill, fadeFill = 1 − t/0.6 (0 after
    0.6).
  - Ring at radius r: alpha × fadeRing, fadeRing = min(t/0.1, 1 − (t − 0.3)/0.7) clamped to
    0…1. Ring thickness and edge softness come from a blur factor 1.25 − 0.75 e (soft
    early, sharper late); a Cairo radial gradient with soft edges (~a few dp at the end,
    wider at the start) is close enough.
  - Composite: per pixel the larger of fill and ring alpha (not summed).
  - Several ripples may overlap (rapid clicks); each removes itself when done. Repaint only
    while a ripple runs, from the frame clock.
- Lock screen card: same effect.

The seek track and thumb use the same progress position.
- Colors: played part and thumb white, the rest white 30%.
- Thumb: 4×16 bar, radius 16, at the progress point; shown only when the player can seek.
- One path drives both parts: quadratic segments, each half a wavelength (λ = 20dp) long,
  control point at the segment's middle, ±A alternating (first one up), so the drawn peak is
  A/2. A = 3dp while playing, 0 while paused or scrubbing, animated with a no-bounce spring
  (Compose's `animateDpAsState` default: damping 1, stiffness 1500), not snapped.
- Taper: a segment whose middle is d past the progress point gets A·(1 − d/λ), 0 beyond λ.
- Motion: while playing (and not scrubbing) the path's phase loops 0 → λ linearly, restarting
  every λ / 8dp/s = 2.5 s, and the path is drawn shifted right by the phase, so the wave
  travels toward the end (user, 2026-12-14; AOSP drifts toward the start). The taper and clip stay fixed on screen. Paused: the phase stops.
- Played part: the path stroked 2dp, round caps, clipped to 0…progress (clip height ±2·3dp).
- Rest: seekable player → a straight 2dp line, butt caps, progress…end; otherwise the same
  path (already flat after one λ) clipped to the full width, under the played part.
- No gap between the parts or around the thumb.
- Animate only while the card is mapped and playing; one repaint per frame-clock tick.
- Keep the existing art upscaling and picture-in-picture behavior if still reachable.

## Lock screen (added 2026-10-31)
GNOME's lock screen builds its own stock `MediaMessage` per player
(`NotificationsBox._addPlayer` in unlockDialog.js), so it never got the card above. Android's
keyguard shows the same media card as the shade; do the same.
- The lock screen shows the popup's `MediaCard` instead of stock's `MediaMessage`, one per
  player the top-bar chip would offer (the shared controller's `players`, same order), at the
  top of the notification column above the notification cards, 2px apart and grouped like the
  popup (outer 28, inner 4). Same 200 height, but the width follows the column (≤ 420)
  instead of a fixed 400.
- Working while locked: play/pause, previous, next, seek. Needing an unlock, so hidden or
  inert while locked: open the player (background tap does nothing), picture-in-picture,
  the output-device pill (shown, not clickable), and the × close button (hidden).
- A tap on the card must not lift the curtain or open the password prompt, like the expand
  button of spec 07.
- The clock still moves aside while a card shows (the cards live in the notification list,
  so its visibility logic keeps working). Media cards are not notification rows: no swipe,
  no expand, no 92% card paint.
- Players added or removed while locked add or remove cards; stock `MediaMessage`s are never
  created while the feature is on, and stock behavior returns on disable.

## *Rev 2026-11-06* Top bar order (user request)
"Media bubble chip should come last among the left top bar icons. Magic pointer should appear left to the bell icon."

The icons to the left of Quick Settings now read, left to right: media, tote, clipboard, Magic Pointer, bell, Quick Settings. So `ORDER` in `lib/panelOrder.js`, which runs right to left, is `['notifications', 'magic-pointer', 'clipboard', 'tote', 'media']`. Each feature keeps calling `placeInStatusArea`, so the order holds whichever feature turns on first.

## *Rev 2026-11-06* Media chip switch (user request)
New key `media-chip-enabled` (b, default `true`), row "Media chip" in Top Bar > Bar, after Hide volume icon, subtitle "Shows what's playing in the top bar, with play and pause". It works live. In `features/quickSettings.js`, `_syncMedia()` also connects `changed::media-chip-enabled`: off destroys `_pill` and releases its controller reference, on creates them through the existing path. The lock screen's media card has its own controller reference and isn't affected. An import still in flight when the key turns off must not create a pill. Quick Settings' volume and Audio page don't change.

## *Rev 2026-11-12* Chip matches the Googlebook (user request)
"Follow everything that Googlebook does, except the height."

This revision replaces the chip dimensions above where they differ. The chip is 46–140 dp
wide, with an 18 sp glyph, a 12 sp text fade, a 28 dp corner radius and a 2 px outline.

**No separate play/pause button.** The chip holds only the app icon (18) and the title.
- While the pointer is over any part of the chip, the app icon's 18 px slot shows the play/pause
  action instead: an 18 px disc filled with the chip's content color (onSurface closed, onPrimary
  while the popup is open), with the pause glyph (playing) or play glyph (paused) inset 2 px
  (14 px glyph) and tinted with the chip's fill color (surfaceDim closed, primary open). The swap
  is instant, no crossfade. It follows the play state live while hovered.
- Clicking the disc plays/pauses and does not toggle the popup; the disc shows a circular
  press/hover state layer of its own. Clicking anywhere else on the chip toggles the popup as now.
- If the player offers no play/pause action (`canPlay` and `canPause` both false, or no
  player), hovering keeps the app icon and the slot isn't clickable.
- The disc is not a keyboard focus stop (Googlebook has none); keyboard users open the popup,
  whose card has play/pause. Keep `Media controls: <title>` as the chip's accessible name.

**Geometry** (outer edge, border included; only the height stays ours):
- Height stays **26** (22 + 2×2 border), matching GNOME's screen-recording pill (user choice).
  Googlebook is 24.
- Width 46–140 (unchanged). Radius 28, 2 px border (unchanged).
- Content inset: **4 px** from the outer left edge, **8 px** from the outer right edge
  (St padding is inside the border, so `padding: 0 6px 0 2px`). Gap between icon and title **4 px**.

**Title**
- **14 px**, weight 600, with a **14 sp** reference size, **20** line height and **0** letter-spacing.
- The title takes all the width left in the chip: up to 140 − 4 − 18 − 4 − 8 = **106 px**. The
  74/98 caps don't apply to the media chip; drop the
  screen-width switch for it.
- A title that fits is **centered** in its slot (visible when the chip sits at its 46 px minimum);
  an overflowing one starts at the leading edge.
- An overflowing title fades out over its last 12 px at the trailing edge. The fade is fixed to
  the slot and **stays on while the title scrolls**. No fade on a title that fits.
- **Marquee while hovered only** (Compose `basicMarquee(iterations = MAX, repeatDelay 0, initialDelay 0)`,
  default spacing and velocity): when the pointer enters and the title overflows, it starts at
  once and moves toward the start edge at a constant **30 px/s** (linear), and a second copy
  follows it with a gap of **⅓ of the slot width**, so it loops seamlessly forever with no pause
  and no back-and-forth. On leave it snaps back to the start. It doesn't scroll just because
  the popup is open. RTL mirrors it. Keep the existing reduced-motion/animations-off gate (no
  marquee then). The taskbar preview's `panLabel` use is unrelated; don't change it.

**Colors**
- Closed: fill surfaceDim, border outlineVariant, content onSurface (unchanged).
- Popup open: fill primary, content onPrimary, but the **border keeps its closed outlineVariant**
  (was primary). Same in the static stylesheet fallback.
- The chip itself gets no hover highlight (unchanged).

**Visibility**
- The chip shows only when the chosen player has a **non-empty title**; a player without one
  hides it.
- When the chip would hide (last player gone, or title emptied), wait **1000 ms** first; if a
  player with a title comes back in that time, cancel and keep the chip as it is (no blink). Then
  the existing fade-out. Showing stays immediate. The wait is a GLib source removed in destroy.

## *Rev 2026-11-12b* Media card matches the Googlebook (user request)
"Follow googlebook with the media card too." User choices (2026-11-12): **keep** the 56 px
album-art thumbnail, **keep** the × close and picture-in-picture buttons, and use the
Googlebook's **carousel** for several players. Everything else follows the Googlebook.

The popup is **400×200 dp** with **28 dp** corners. The carousel keeps cards in place
until the user navigates and has no swipe-to-dismiss. This revision replaces the Popup
card layout above. The play/pause motion, ripple and seek wave use the card colors below.

### Card colors from the album art
- With art, derive a scheme from the art like `WallpaperColors.fromDrawable` + a light
  TonalSpot `ColorScheme`: use the vendored `lib/material-color-utilities` (quantize + score the art,
  `SchemeTonalSpot(source, isDark = false, 0)`). Card roles: **primary = primaryFixed**,
  **onPrimary = onPrimaryFixed**, **background = onSurface** (light scheme, so near-black).
  Cache per art file. Sample and quantize the art in the image helper, with the stream fallback
  quantizing from a low-priority idle.
- Without art: primary = the shell palette's primaryFixed, onPrimary = onPrimaryFixed,
  background = the **light** scheme's onSurface. (Googlebook uses the theme's onSurface; in a dark
  theme that is a light gray under white text, so we take the light value.)
- Color changes (new track/art) animate: a no-bounce spring (damping 1, stiffness 1500, as
  Compose's `animateColorAsState`) on all three roles.
- Text, the seek bar and the previous/next icons are **white**.

### Background
- The art fills the card, center-cropped (`ContentScale.Crop`), crossfading 300 ms (Compose
  `Crossfade`, linear-ish tween) when the art changes.
- Over it, a **radial** gradient centered on the card, radius = max(w, h) / 2, from the card
  background at **65 %** alpha in the center to **75 %** at the radius (and beyond). Replaces our
  left-to-right gradient.
- Without art: solid card background (no gradient).

### Layout (card 400×200, radius 28; content top-aligned, the rest of the height stays empty)
1. **Top area** (64 tall):
   - App icon **24**, at x 16, y 16, full color. The reference uses grayscale for resumed or inactive players.
   - At the right, inset **16** from the edge: the **output chip**, then our **PiP** and **×**
     buttons (kept, user choice; same 32 px size as now, 8 gap, the chip first). Centered
     vertically on the app icon (y 28).
   - Output chip: radius **12**, padding 4 top/bottom
     and 8 left/right, speaker icon **16**, then the device name 12 px weight 500
     (`labelMedium`) with 4 px side padding, one line, ellipsized. Fill **card primary**, icon and
     text **card onPrimary**. Max width **40 % of the card width** (160). With no device name:
     transparent fill, **1 px card-primary border**, primary icon. Its click target is at least
     48 tall. It still opens the Audio page's output list.
2. **Metadata row**: padding 16 left/right, min height 48:
   - The thumbnail stays (user choice): 56×56, radius 12, 12 gap, as specified above; hidden
     without art (the row is then 48 min tall).
   - Title **16 px weight 600** (16 sp/24 reference type), one line, ellipsized; artist
     **14 px regular** (`bodyMedium` 14sp/20), one line, ellipsized. Both white, full opacity (was
     80 %). 8 px between this column and the play button.
   - Play/pause button 72×48 as specified above, filled **card primary**, icon **card onPrimary**.
3. **Bottom row**: padding 8 top and bottom, full card width (no side padding):
   previous **48×48** (22 px icon, 13 px inset) · 8 · seek bar (fills) · 8 · next **48×48**.
   Missing previous/next: a 16 px spacer instead.
   - **Times show only while scrubbing**: while the seek bar is dragged, the elapsed time
     replaces the previous button and the total time replaces the next button (12 px weight 500,
     centered, min width 48, 4 px padding, one line). At rest there are no times.
   - Seek bar colors: white played part and thumb, white 30 % rest (unchanged).
- Clicking the card background opens the player (unchanged). The thumbnail, × and PiP keep
  their current behavior; the lock screen still hides × and PiP and makes the chip inert.

### Several players: Googlebook carousel, no scrolling (popup only)
- The popup shows a horizontal **centered-hero carousel** (Material3
  `HorizontalCenteredHeroCarousel`, item spacing **8**, small item width **48**) inside the
  400-wide popup, **scrolling disabled** (no drag, wheel or keyboard paging).
- One player: one 400×200 card, as now.
- Two or more: the first card is the hero at the left, **344** wide (400 − 8 − 48), then 8 px,
  then a **48 px sliver** of the next card (its middle 48 px, masked to the sliver with the
  same 28 radius). Further cards aren't visible. Card content lays out at the hero width.
- Order: the chip's player first, then the others in the controller's order.
- Clicking the sliver acts like clicking that card's background (opens its player); its
  buttons aren't reachable.
- This replaces the vertical stack, its 2 px gaps, the overflow scroll view and the
  focus-reveal in the popup. The **lock screen keeps its vertical stack** (each card's inside
  follows this revision).

## *Rev 2026-11-12c* Seek-bar wave drawn exactly like the Googlebook (user request)
"The swiggle needs polishing … Make it exactly like Googlebook or Material You specs." The user
saw uneven line thickness and a wrong-looking shape (nested shell, scale 1). The geometry above
(λ 20, A 3 control → 1.5 peak, taper over λ past the playhead, 8 dp/s drift, squiggly only while
playing and not scrubbing) stays the same. The following rules fix the shape and thickness.

- **Full width.** The track runs from x 0 to the slider's full width W; the playhead is at
  progress × W (no handle-radius inset at either end). The thumb (4×16, radius 2, seekable only)
  is centered on the playhead, clamped so it stays inside the slider.
- **True 2 px stroke.** The wave is a chain of quadratic Béziers, each half a wavelength long,
  from (x, 0) via (x + λ/4, ±A·taper) to (x + λ/2, 0). Paint it with a uniform 2 px stroke (×
  scale) and 1 px antialiasing, using the exact distance to the curve, e.g. the closed-form
  quadratic-Bézier distance (solve the cubic), taking the minimum over the segment under the
  pixel and both neighbors so joins and crests are as thick as slopes. No first-order
  slope approximation.
- **Played part:** the wave from x 0 to the playhead, white, clipped hard at both ends (the
  Googlebook uses round caps but clips them away), vertical clip ±2·3 dp.
- **Rest, seekable player:** a straight 2 px line on the center from the playhead to W, butt
  caps (`drawLine`, cap Butt), white 30 %. This flat line is correct.
- **Rest, non-seekable player:** the same wave (already flat one λ past the playhead) at
  white 30 % across the full width, under the played part.
- Composite played over rest (played wins where both cover a pixel); 30 % rest never adds
  on top of the played white.
- Stays a GPU shader: one paint per frame-clock tick while playing, none while paused.

Superseded by spec 83 B5 (2026-11-25).

## *Rev 2026-11-12d* Clicking a sliver switches to that player (user bug report)
"Clicking on the second player doesn't go to the second player." The Rev 11-12b sliver raised
that player's app window, which did nothing visible (and nothing at all for players without a
window). It now moves the carousel instead, like a Material 3 carousel tap on a small item.
(The Googlebook popup has carousel scrolling off; this is a deliberate user-requested change.)

- Clicking (or activating from the keyboard) a sliver makes that player the **hero**.
- Layout follows the M3 centered-hero keylines inside the 400-wide popup, item spacing 8,
  small items 48:
  - first player selected: [hero 344][8][48 sliver of the next] (as now);
  - last player selected: [48 sliver of the previous][8][hero 344];
  - a middle player (3+ players): [48 sliver of the previous][8][hero 288][8][48 sliver of the next].
  Each sliver shows its card's middle 48 px, masked with radius 28; hero card content lays
  out at the hero width.
- The change animates as a slide: cards move and resize together over 300 ms × MOTION_SCALE
  with STANDARD (`lib/motion.js`); reduced motion / animations off → instant. Never resize
  from allocation callbacks; drive the slide from a timeline or eases on a custom layout.
- Only the hero is interactive; slivers act only as "go to this player" buttons
  (accessible name `Show <title>`).
- The chip keeps showing the controller's player; switching in the popup doesn't change it.
- Reopening the popup starts from the chip's player again (Googlebook `scrollToFirst`).
- Players added/removed while open: keep the selected player as hero if it still exists,
  otherwise fall back to the chip's player.

## *Rev 2026-11-12e* Title keeps scrolling while the card is open (user request)
"When hovering over a media chip, the text scrolls. It should still scroll when the media card
is opened." The marquee ran only while the pill had hover, so it stopped as soon as the pointer
moved into the popup.

- The chip title marquees while the pill is hovered **or** its popup is open (still only with a
  title, outside lock/login, and with animations on).

## *Rev 2026-11-12f* Smooth carousel slides, wider hero, horizontal scrolling (user request)
"There's jank going from the first card to the second card, and last card to the third card
(the media card resizes at the end)." "The middle card needs to be a little wider and the left
and right card should be narrower." "Allow the person to scroll horizontally."

Measured in a nested shell (per-frame trace): during an end ↔ middle slide every card's content
stayed at the end hero width (344) and snapped to 288 on the frame after the slide ended; resizing
it per frame instead cost ~25 ms a frame, from Cairo redraws of the rounded art and of the scrim
(a DrawingArea redraws on every allocate, even a move).

- Keylines: slivers are **40** (M3's smallest item), so heroes are **352** at the ends and **304**
  between: [352][8][40], [40][8][304][8][40], [40][8][352].
- Card content width animates with the mask (from → to on the same STANDARD progress); nothing
  resizes when a slide ends. Content widths are set from the timeline's frame, never from allocation.
- Inside the carousel the sliver mask alone rounds cards: art and scrim are square there, the scrim
  is a fixed 400 wide and a same-size allocation only stores its box, so neither redraws mid-slide.
  The mask radius is 28 in local units (`RoundedBoxClip` `{local: true}`), so it matches St's 28 px
  under fractional scaling, and it clamps to half the box (40-wide slivers are capsules).
- Horizontal scrolling over the popup moves one player: touchpad, one step per gesture after
  ~20 px of travel (locked until the gesture ends or 200 ms pass); wheel tilt, one step per notch.
  Only smooth events count (Mutter also sends a discrete copy). Captured on the carousel, so the
  seek slider doesn't swallow it; vertical scrolls pass through. Ends clamp; no wrap.

## *Rev 2026-11-12g* Googlebook bar and chip heights (user request)
"Go with 36 and 24." The chip looked crammed: 26 in a 32 bar (3 px each side). The Googlebook
has a **36 dp** status bar and **24 sp** chips, with 6 dp on each side vertically.
Demoed in a nested shell at 1.667 and chosen by the user. St CSS uses logical px.

This replaces "height stays 26" in Rev 2026-11-12 and the 26 in the Chip section.

- **Top bar 36** (`#panel { height: 36px; }`, was stock 2.2em ≈ 32). Fixed px, not em, like the
  Googlebook (only its chip text is sp). Same in user, lock and login modes.
- **Every top bar button paints 24 tall**: `#panel .panel-button` gets 6 px transparent top
  and bottom borders (stock has 3). One rule covers the hover and pressed highlights (the
  `chromeos-pressed-pill` chip highlight), GNOME's screen-recording and screen-sharing pills,
  and gives the media chip its 24 box. Left/right borders stay as they are.
- **Media chip 24**: `.chromeos-media-pill { height: 20px; }` (+ 2×2 border). Width, radius,
  insets, icon 18 and title unchanged.
- Anything that positions itself from the bar must read `Main.panel.height` (or the panel's
  allocation) rather than a hard-coded 32 or 2.2em; fix any that don't. Things that sit "N below
  the top bar" (volume/brightness OSD, Quick Settings, calendar, notification banners, Stash,
  clipboard, desktop grid top edge, desks overview, Glint placement, the taskbar's top-edge
  variants from spec 38) keep their gaps and move down 4.
- Update the CSS comments that explain 26 = 2.2em less the 3 px border.

## *Rev 2026-11-14* Two-finger scrolling follows the fingers (user report)
"For multiple media cards, it feels janky to scroll, and I can't scroll with two fingers."
Rev 2026-11-12f's touchpad rule moves nothing for the first ~20 px, then runs one fixed 300 ms
slide and ignores the fingers until the gesture ends; its running sum also resets after any
200 ms gap between events. A slow or short swipe never reaches the threshold, so nothing
happens, and a fast one plays an animation that has nothing to do with the fingers.

All in `features/media.js` `MediaCarousel`.

**Position.** The carousel gets a fractional position `p` in item units (0 … count − 1); a
resting carousel has `p = selectedIndex`. Keylines at a fractional `p` interpolate linearly
between `_keylines(floor(p))` and `_keylines(ceil(p))` (x, width, contentWidth), so a drag shows
the same shapes a slide passes through. `selectedIndex` (and `setSelected`: hero content vs.
sliver preview, and the open buttons) follows `Math.round(p)` while dragging, updated only when
the rounded value changes. Content widths keep being set from the frame/scroll handler, never
from allocation (the 12f rule).

**Touchpad** (smooth scroll whose source isn't `WHEEL`), on **either axis**: measured in the nested
shell, master already switched cards on left/right swipes; an up/down two-finger swipe did nothing
(over the seek bar it seeked), which is the habitual touchpad gesture. A gesture takes the axis of
its first event and keeps it.
- Every event moves `p` at once by `delta × 10 / ITEM_TRAVEL` (delta = `dx`, or `dy` for a vertical
  gesture; right and down are the next player) (a Clutter touchpad unit is about
  10 logical px; `ITEM_TRAVEL` = 200 logical px of finger travel per item), clamped to
  `[0, count − 1]` with a light rubber band past the ends (at most 0.12 item, travel past the end
  scaled by 0.3). Natural scrolling (the touchpad default) makes fingers moving left or up show
  the next player, so content moves with the fingers. No threshold, no lock.
- A gesture starts on the first horizontal-dominant event while no gesture runs; any running
  slide stops where it is, and `p` continues from the slide's current position (no jump).
- It ends on the event carrying the finish flag of its axis (`HORIZONTAL` or `VERTICAL`), or, if a device never sends one,
  150 ms after the last event (one `GLib.timeout_add`, re-armed per event, removed on end, destroy
  and disable; not polling).
- On end, project: velocity = item units per ms over the last ~50 ms of events;
  target = `clamp(round(p + velocity × 150), 0, count − 1)`, and never more than one item away
  from the index the gesture started on. Ease `p` to the target with STANDARD_DECELERATE over
  `motionTime(150 + 150 × |target − p|)` ms (≤ 300), through the same timeline path as `select()`
  (adjustAnimationTime, reduced motion → jump).
- Wobble on the other axis is ignored. With 2+ players the carousel keeps every scroll event, so
  the seek and volume sliders no longer seek or change volume on scroll (dragging, clicks and keys
  still work); discrete copies are stopped too.

**Wheel** (`WHEEL` source): one `select()` step per notch, tilt or vertical (down is next).

**Clicks during a drag**: a sliver's open button doesn't fire from a scroll; clicks after the
gesture ends work as before.

**Frame cost.** A drag relayouts on every scroll event (up to the touchpad's rate). Keep 12f's
cheap paths: same-size allocations only store the box, art and scrim stay square inside the
mask, and `setContentWidth` only queues a relayout when the width changed. Coalesce: the scroll
handler stores `p` and queues one relayout; allocation reads the stored keylines.

Tests: `tools/media-test.js` (pure parts): keylines at fractional p equal the interpolation of
the integer keylines; projection (slow release snaps back below 0.5, fast flick goes one item,
never two); rubber band limit; finish flag vs. timeout end; vertical gestures and their own
finish flag; wobble ignored; wheel one step per notch on both axes.

## Security lows (2026-11-23)

- **L11** Cover art streams asynchronously into a private snapshot capped at 8 MiB. Sources can be regular local files or HTTP and HTTPS URLs, including LAN addresses. Downloads use the system proxy resolver and follow only HTTP and HTTPS redirects. The last user releasing the art cancels the transfer.
  Known limit. If a local cover path is swapped for a FIFO after the type check, cancellation may fail to release the blocked GIO worker thread. The main loop stays responsive.

## *Rev 2026-12-08* Googlebook chip widths and spacing on the right (user request)
"Match Googlebook exactly, even the dp." The Googlebook's desktop status bar (DesktopStatusBar.kt):
`ElementSpacing` **12 dp** between chips, `ChipInternalSpacing` 6 dp, chip height
`status_bar_chip_height` **24 sp**, a one-icon chip at least as wide as it is tall with no padding
(a **24 dp circle**; notifications and quick-action launch chips such as Magic Pointer), a chip with more
content padded **6 dp**, and the outermost chip `overlay_panel_margin_horizontal` **24 dp** from the
screen edge. Andromeda had 40 px slots: 34 x 24 highlights 6 px apart, the last one 27 px from the edge.
This replaces the 24 px icon-to-icon spacing and the one-day 34 x 24 pill (never released).

- `#panel #panelRight .panel-button`: **6 px side borders** in every session mode (the two-id
  selector outranks stock's 3 px), `-natural-hpadding` 12 (6 px inside the highlight).
- `.chromeos-compact-button`: hpadding **10**, so a 16 px icon gives the 24 circle in a 36 px slot.
  Glint and the Focus chip draw 24 px content: hpadding **6**. The axb35 power chip (icon and
  watts) keeps 12. Large Text widens a circle into a pill by the icon's growth, like the chip's
  `widthIn(min)`.
- The right group is inset **18 px** (+ 6 px border = 24 to the highlight); the left group keeps 24.
- The media pill and the share chip paint their own box: hpadding **6**. Screen sharing and
  recording pills drop their 9 px margin. The login accessibility button (St.Button) pads 4 px.
- Secondary bar (spec 84): the status pill gets 6 px borders and 6 px padding; the surface pads
  18 px on its end side, and a side rail on that edge adds its width to 18 (24 on the clock side).
- Glint's active fill (spec 13) becomes the **24 x 24 circle**, radius 12, widened like the other
  circles by the glyph's Large Text growth (glyph + 8 px).
- Icons stay 16 px (the Googlebook draws 14 sp, 16 sp for icons with embedded padding like GNOME's
  symbolic set). The bar stays 36.
- New probe step `topBarGaps`: every one-icon highlight 24 x 24, 12 px between neighboring
  highlights, the end highlight 24 px from the screen edge.

## *Rev 2026-12-17* One-icon buttons are pills (user request)
"Do you see how the shape of this pill is? Why can't the same be applied to notifications, Glint, and clipboard?", then "and also the
system tray", about the 32 x 24 Agents chip (spec 140). Fable decision: every one-icon button on the right, so the spacing stays even.
This departs from the Googlebook's 24 dp circle in Rev 2026-12-08; the 12 dp gaps and 24 dp edge insets stay.

- Notifications, Glint, clipboard, system tray, Stash, Focus, the overflow dots and the login accessibility button. The Agents chip already was
  one; its `min-width: 2.182em` now keeps the same shape with Large Text.
- **Width** = `round(highlight height x 4 / 3)`: 32 x 24, 40 x 30 at Large Text 1.25, 48 x 36 at 1.5. `compactButtonMinWidth` sets it as the
  button's minimum, and Glint sizes its active fill from the same function. Icons sit 44 px apart (were 36).
- `.chromeos-compact-button`: hpadding **14** (was 10). Focus: content `min-width: 2.182em`. Login accessibility button: padding 8 (was 4);
  with Large Text it grows by its icon only.
- The compact bar keeps its 28 x 20 pills, with its own hpadding of **10**. The Agents chip was 32 wide there; its content now pads 4 px
  instead of 6, so it's 28 too, and `min-width: 1.846em` widens it with Large Text (30 at 1.25, 36 at 1.5; its neighbors are 32 and 36).
- Only the shape changes: these buttons still fill only on hover, while open or active. The copy and notification flash covers the whole
  button, so it is 44 px wide (was 36).
- The AXB35 Power button shows an icon and watts, so it keeps its own width.
- `topBarGaps`, `topBarLargeText`, `focus` and `a11yMenuLogin` check the pill's width, not only that it is at least as wide as it is tall.
- Known limit: below text scale 1 (not offered in GNOME Settings) the bar stays 24 high while Focus and Agents follow the font, so at 0.75
  they are 24 wide between 32 px neighbors.

## *Rev 2026-12-08 b* The clock's hover pill is as big as its clicked pill (user report)

The inset hover shadow starts inside the clock's 3 px transparent side borders.
The calendar-open fill covers those borders, so it extends about 5 physical px farther per side at 1.667 scale.

Set both side borders to zero and increase side padding from 10 px to 13 px on both bars.
Both highlights fill the same box 24 px from the screen edge, with the same clock size and text position.

The existing top-bar probes check zero side borders and 13 px side padding in normal, hover, and checked states.

## *Rev 2026-12-08 c* The clock's highlights are fills (user report: no hover)

St draws no inset box-shadow on a label with no borders.
Every clock highlight uses `background-color` with `box-shadow: none` for hover, focus, pressed, and open states,
including the stock lock screen, login screen, and overview states.
The top-bar probes check that the clock has a fill and no inset shadow in hover and checked states.
The light shell's plain bar uses stock GNOME's dark tint for the clock highlights.

## *Rev 2026-12-09* Status area order follows ChromeOS (user request)
"Use Fable to determine the correct ordering. Quick settings, notification bell, and magic pointer should remain in their position."

The right box now reads, left to right (Fable decision 2026-12-09, user picked Focus left of Stash):
recording chip, stock screen recording/sharing, media, Focus, Stash, stock dwell click and
accessibility, stock keyboard (`en`), system tray chevron, AXB35 Power, clipboard, Magic Pointer, bell,
Quick Settings. Transient chips (Quick Share nearby/send/receive, updater) sit just left of Quick
Settings, between the bell and Quick Settings, while they show.

- This follows Chromium's `StatusAreaWidget` order (stop recording, Focus, holding space, a11y trays,
  IME, ...). Media stays leftmost of the ranked items (Rev 2026-11-06). The tray, AXB35 and clipboard
  have no ChromeOS equivalent and keep their order.
- `ORDER` in `lib/panelOrder.js`, right to left: `['notifications', 'magic-pointer', 'clipboard',
  'axb35-power', 'system-tray', 'keyboard', 'a11y', 'dwellClick', 'tote', 'focus', 'media',
  'screenSharing', 'screenRecording']`.
- The five stock roles are looked up through `Main.panel.statusArea[role]` inside
  `placeInStatusArea`; no tag, patch or signal on stock actors. Stock `Panel._updateBox` re-appends
  them on every session mode change, so each placement walks `ORDER` outward from Quick Settings and
  moves back whatever is out of order. Unranked children (transient chips, other extensions' buttons,
  the overflow dots) are never moved. With our buttons gone the box is the stock layout again, so
  `disable()` needs no restore code.
- Transient chips keep their dynamic placement next to Quick Settings (user decision), so they
  collapse last on overflow.
- The order is also the overflow collapse priority (leftmost hides first).
