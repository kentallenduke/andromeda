# 91 — Taskbar pill icon motion

User request (2026-11-28): micro-animations for the taskbar's Apps pill (9-dot grid) and Phone Link pill.
The user reviewed a live preview and approved **L1 Gather** for Apps and **P3 Hop, P4 Connection, P5 Buzz
and P6 Pairing** for Phone Link ("L1 Gather is good for the app drawer, phone link ones are good too";
P3 chosen over P1 Tilt / P2 Screen wake for the panel).

**The reference is `docs/specs/91-taskbar-icon-motion-reference.html`**, the approved preview, copied
verbatim. Its `LV` and `PV` arrays hold each variant's `f(t)` with the exact keyframes, easings
(`std` = cubic-bezier(0.2,0,0,1), `decel` = (0.05,0.7,0.1,1), `accel` = (0.3,0,0.8,0.15), `backOut(p, s)`)
and durations; `Icon.drawApps` / `Icon.drawPhone` hold the geometry (dot size and squareness, pivots,
slash line, gap width, ring, buzz marks, arrow and camera pivots). Port only L1, P3, P4, P5 and P6, 1:1.
Don't retime, re-ease or "improve" anything; when this text and the reference disagree, the reference
wins. L2–L5, P1, P2 and the preview's hover nudge are **not** shipped.

## What plays when
| ID | Pill | Trigger | Transition (reference key) |
|---|---|---|---|
| L1 | Apps | `launcher.checked` false → true (drawer or app grid opens) | `open` 520 ms |
| L1 | Apps | `launcher.checked` true → false | `close` 320 ms |
| P3 | Phone | `phone.checked` false → true (this bar's button opened the panel) | `open` 480 ms |
| P3 | Phone | `phone.checked` true → false | `close` 320 ms |
| P4 | Phone | glyph `mobile-off` → `phone` | `connect` 780 ms, ends on phone |
| P4 | Phone | glyph `phone` → `mobile-off` | `disconnect` 320 ms, ends on stock mobile-off |
| P6 | Phone | glyph becomes `add-to-home-screen` from another glyph, or `view.state` becomes `pairing` while the glyph is (and stays) `add-to-home-screen` | `arrive` 520 ms |
| P6 | Phone | glyph `add-to-home-screen` → `phone` | `paired` 800 ms, ends on phone |
| P5 | Phone | a new mirrored phone notification arrives while the glyph is `phone` | `note` 750 ms (new behavior; Rev 1) |

Any other glyph change (e.g. `add-to-home-screen` → `mobile-off`) swaps the icon with no motion.

Rules for every row:
- Starts on the icon that is showing and ends exactly on the static icon of the new state, then hands
  back to the normal `St.Icon` (same contract as spec 90).
- Plays only when the pill is mapped. A change while unmapped (lock screen, taskbar hidden, slot hidden)
  swaps silently. The first glyph a bar ever shows, and the first after the phone slot becomes visible,
  never animates.
- A new trigger mid-animation stops the old one and starts the new transition from the current rest
  icon. A checked change and a glyph change at the same time: the glyph transition wins.
- With animations off (`adjustAnimationTime(ms) === 0`) nothing plays. Times use `adjustAnimationTime`
  only, not `motionTime`/`MOTION_SCALE` (as in spec 90).
- Every bar (each monitor, bottom or side taskbar) animates its own pills. The launcher's `checked` is
  set on every bar at once, so every mapped launcher plays L1; the phone panel checks only the bar whose
  button opened it, so only that one plays P3.

### P5 Buzz details
- Source: `features/phone/notifications.js` `_watch()`: an Andromeda Phone notification (`own && match`)
  whose `remoteId` is not `pair-request`, seen through `notification-added` after enable (not the
  existing ones walked in `_watchSource`), and whose `deviceId|remoteId` key is not already in `_remote`
  (an update of the same phone notification doesn't buzz). The daemon withdraws and re-posts a
  notification when its reply token changes (the GTK id carries the token), so a key re-posted within
  1000 ms after the app withdrew it (destroyed for any reason except DISMISSED) also counts as an update.
  The daemon's id scheme stays as it is.
- Skip while banners are off (`org.gnome.desktop.notifications show-banners` false, i.e. Do Not Disturb
  or Focus). At most one buzz per 1500 ms; later ones in that window are dropped, not queued.
- Wiring: a callback on the notifications object, set by `PhoneFeature` (like `panelShowsPairing`), that
  calls each taskbar bar's phone-buzz entry point. No new signals on stock objects.

## Rendering
- New `lib/taskbarIconMotion.js`: the five definitions and a small player. Draw with Cairo in immediate
  mode: `draw(cr, {id, key, t, color, glyphPx})`. Apps uses the 24-unit grid, Phone the Material
  960-unit grid (`viewBox 0 -960 960 960`) mapped onto the same 24 px glyph box.
- Paths: use `lib/svgPath.js` `appendSvgPath(cr, d)` from spec 90 (same file, byte-identical; see
  "Dependency"). The phone body, camera and arrow `d` strings and the stock mobile-off `d` are in the
  reference (`BODY`, `CAM`, `ARROW`, `OFF`; they are exact subpaths of `icons/phone-symbolic.svg`,
  `icons/add-to-home-screen-symbolic.svg` and `icons/mobile-off-symbolic.svg`).
- The reference's SVG mask for the slash gap → draw body/glow/camera/arrow in a `push_group()`, then
  stroke the gap line with `Cairo.Operator.CLEAR` (width 150, round caps, same dash), `pop_group_to_source()`,
  `paint()`; then stroke the slash (width 65, round caps). Dash = `set_dash([drawn, L * 2], 0)` with
  `L` = the slash length, as in the reference; skip the slash and gap when drawn ≤ 0.004·L.
- Opacity per part (`aop`, ring, buzz marks) → `push_group()` … `paint_with_alpha()`.
- Overlay: a `St.DrawingArea` that fills the pill face (both pills; give the phone glyph a BinLayout
  face like `launcherFace` in `features/taskbar.js` so the area can sit over it). It's our own actor
  tree, so no stock actor is reparented. The glyph box is `24 × scale_factor` px centered in the area;
  the area may draw past it (ring, hop). HiDPI and resolution: follow `lib/lottieActor.js`.
- During an animation the `St.Icon` glyph has opacity 0 and the area draws frames; at the end the glyph
  shows its (new) gicon again and the area draws nothing. Set the new gicon when the transition starts.
- Color: the glyph's theme-node foreground color, read in each repaint (the pill's checked restyle
  changes it at the same moment L1/P3 start, and dynamic color overrides it).
- Drive frames from a `Clutter.Timeline` on the drawing area and only `queue_repaint()`; never size,
  restyle or relayout from a frame.

## Dependency
Spec 90 (branch `90-qs-icon-motion`) adds `lib/svgPath.js`. Take that file as committed there, without
changes, so the two branches merge cleanly in either order. If a fix to it is needed, it goes to spec 90.

## Cleanup
Everything created per bar is destroyed with the bar and on `disable()`: timelines stopped, drawing
areas destroyed, glyph opacity restored, the buzz callback cleared, the rate-limit state reset.
User session mode only (the taskbar already is).

## Checks
- `tools/taskbar-icon-motion-test.js` (gjs, no display), wired into `tools/run-unit-tests.sh`: for each
  of the nine transitions in the table, the frame at t=0 equals the previous state's rest frame and the
  frame at t=duration equals the next state's rest frame (rasterize with Cairo, compare); the rest frames
  of the apps grid, phone, mobile-off and add-to-home-screen match the shipped SVGs rasterized with Rsvg
  within a small tolerance (skip that part with a printed note if the Rsvg typelib is missing).
- Probe step: open and close the app drawer and the phone panel from the taskbar, then drive the bar's
  connect, disconnect, arrive, paired and buzz entry points directly; no JS errors or CRITICALs. Add the
  step, `lib/taskbarIconMotion.js` and `features/taskbar.js` to `tools/probe/coverage.json`.
- Display scale 1, 1.667 and 2; bottom and side taskbar; light and dark taskbar; Large Text (the glyph
  size doesn't change with it).

## Rev 1 (2026-11-28, user: "it's too subtle", then chose A2 from live variants)

P5 Buzz was too subtle on the 24 px glyph (±7°, decaying from the first frame, 520 ms). The user compared four
variants live in a nested shell and chose **A2**: a stronger tilt that holds full strength before fading. A pop
(scale bump) and a double burst were "too aggressive". New `note` frame, replacing the preview's:

- duration **750 ms**; `w = sin(2π·t / 120)`;
- `rot = 18 · w · (1 − seg(t, 480, 750))` (degrees);
- `buzz = (w > 0 ? 1 : 0.4) · (1 − seg(t, 600, 750))`;
- no scale or translation change.

Everything else about P5 stays: trigger, skip rules, the 1500 ms rate limit (longer than the new duration), the
glyph's rest frame at t = 0 and t = duration, and spec 85 Rev 3's pill glow starting on the same frame. Update the
unit test's P5 duration and any probe timing that assumed 520 ms.

## Rev 2 (2026-12-06): desk pill glyph motion

User request: "We have button motion for the app drawer and the phone link icon, but not the virtual desk." The
user reviewed live mockups on the real pill (canvas https://claude.ai/artifact/MUaNTbsJfswrQ8GK7zWdXh) and chose
**S1 Shuffle, M1 Fan, N1 Pop and R1 Merge**, with the number roll ("Yes do S1, M1, N1, and R1", for Beta 7.0.2).
S2 Slide, S3 Nudge, M2 Lift and N2 Deal are **not** shipped.

### Glyph
`icons/desk-switcher-symbolic.svg` (20-unit grid) is two 12 × 10 cards, each an outer rounded rect (radius 2) with
a square 8 × 6 hole (inset 2). Rest: back card at (6, 3), front card at (2, 7). Each card, drawn back to front,
first clears a 14 × 12 rounded rect (radius 3, the card grown by 1 unit) at the same opacity, which reproduces the
SVG's 1-unit gap. A card is `[x, y, scale, opacity]`; scale is about the card's center.

### What plays when (spec 108's pill, every face that is mapped)
| ID | Trigger | Key | Duration |
|---|---|---|---|
| S1 | active desk index goes up, desk count unchanged | `next` | 460 ms |
| S1 | active desk index goes down, desk count unchanged | `previous` | 460 ms |
| M1 | the desk menu this pill asked for opens | `open` | 520 ms |
| M1 | that menu closes | `close` | 320 ms |
| N1 | desk count goes up (New desk does not switch, so the number stays) | `add` | 560 ms |
| R1 | desk count goes down and the pill stays shown | `remove` | 600 ms |

Only while the pill was shown before the change and stays shown (the pill's own appear/disappear motion covers
count 1 ↔ 2). A count change wins over an index change in the same sync. Any jump plays one step by its sign.
Rules of spec 91 hold: rest frame at both ends, a new trigger restarts from rest, mapped only, nothing with
animations off or reduced motion, `adjustAnimationTime` only.

### Frames (`t` in ms; `std`, `decel`, `accel`, `seg`, `bump`, `backOut` as in this spec)
- **S1 next:** `q = decel(seg(t,0,300))`, `out = 1 − seg(t,0,240)`, `p = backOut(seg(t,0,440),1.3)`,
  `pn = decel(seg(t,140,460))`, `on = seg(t,140,400)`; cards `[6+4(1−pn), 3−4(1−pn), 1, on]`, `[6−4p, 3+4p, 1, 1]`,
  `[2−4q, 7+4q, 1, out]`.
- **S1 previous:** same values; cards `[6+4q, 3−4q, 1, out]`, `[2+4p, 7−4p, 1, 1]`, `[2−4(1−pn), 7+4(1−pn), 1, on]`.
- **M1 open:** `k = t < 180 ? 1.6·decel(seg(t,0,180)) : 1.6·(1 − backOut(seg(t,180,520),2.0))`; cards
  `[6+k, 3−k]`, `[2−k, 7+k]`. **M1 close:** `k = −0.9·bump(std(seg(t,0,320)))`, same cards.
- **N1 add:** `s = t < 120 ? 1 − 0.6·accel(seg(t,0,120)) : 0.4 + 0.6·backOut(seg(t,120,560),2.6)`,
  `op = t < 120 ? 1 − 0.7·seg(t,0,120) : 0.3 + 0.7·seg(t,120,300)`, `r = bump(seg(t,120,420))`; cards
  `[6, 3, s, op]`, `[2−r, 7+r]`.
- **R1 remove:** `p = std(seg(t,0,260))`, `q = decel(seg(t,320,600))`; cards `[2+4q, 7−4q, 1, seg(t,320,440)]`,
  `[6−4p, 3+4p, 1, 1 − seg(t,200,260)]`, `[2, 7, 1 − 0.1·bump(seg(t,220,420))]`.

### Number roll (with S1 only)
The number (or the desk name in spec 108 Rev 1 D's name mode) no longer swaps instantly on S1. Over 380 ms
(`adjustAnimationTime`), with `p = std(seg(t,0,380))` and `d` = +1 for next, −1 for previous: the new label sits at
`translation_y = 11 dp · d · (1 − p)` with opacity `std(seg(t,80,380))`; a copy of the old text stays where the old
label was and moves to `−11 dp · d · p` with opacity `1 − std(seg(t,0,220))`. Next rolls up, previous rolls down.
Not clipped (it stays inside the 40 dp pill). N1/R1 and any other text change still swap instantly and end a roll.

### Rendering
- `lib/taskbarIconMotion.js` gains the four motions and a desk drawing (`draw()` with `glyphPx = 20 × scale`).
- Each face (rest and active) gets a `PillIconMotion` over the whole face, its glyph origin taken from the stored
  allocations of the face's content box and icon (no layout calls); the roll's old-text label is a face child
  (start-aligned, opacity 0 and empty at rest), moved with translations only.
- Cleanup: timelines stopped and labels reset on unmap (deferred to an idle), stop() and destroy.

### Checks
- `tools/taskbar-icon-motion-test.js`: the six desk transitions start and end on the desk rest frame and move in
  the middle; the rest frame matches `icons/desk-switcher-symbolic.svg` (Rsvg) at 20, 40 and 60 px; the roll math
  ends at rest. The trigger choice is a pure function in `lib/deskPill.js` with cases in `tools/desk-pill-test.js`.
- Probe `taskbarDeskPill`: switch, open/close the menu, add and remove a desk with the pill shown; each plays
  (the overlay is visible mid-motion and hidden after), the number ends at rest (translation 0, opacity 255), no
  CRITICALs.

## Rev 3 (2026-12-13): apps and search glyph

User request: "check the googlebook/android 17 and look for the app drawer button icon", then, from four live
options (canvas https://claude.ai/artifact/Dp4rX7PdtBJskXpuhby1L8): "lets do gather, yes replace". Android 17's
taskbar button shows three dots and a magnifying glass; a Googlebook shows Google's logo there, which we can't ship.
The Apps pill's nine dots become three dots and a lens, our own drawing. B Look around, C Zoom in and D Grid turns
into search are **not** shipped. Pill, colors, triggers, durations and the tooltip stay. No key, no settings row.

### Glyph
New `icons/apps-search-symbolic.svg` (24-unit grid, fill only, `#bebebe`, since St's symbolic loader ignores strokes):
- Dots: radius 3.5 at (5.7, 5.7), (16.3, 5.7) and (5.7, 16.3).
- Lens at (16.3, 16.3): a ring, outer radius 3.5 and inner radius 1.8 (even-odd).
- Handle: a capsule 1.9 wide with round caps, its center line from (18.174, 18.174) to (21.2, 21.2).

`features/taskbar.js` uses it for the launcher in place of `apps-grid-symbolic.svg`; rename `GRID_ICON` to
`APPS_ICON`. `icons/apps-grid-symbolic.svg` stays: What's New uses it. The glyph isn't mirrored in RTL, like the
drawer's own search icon.

### L1 frames (replace the old ones)
`t` in ms; `std`, `accel`, `seg`, `bump`, `backOut` as in this spec. A frame is `{k, h}`: every part's center sits at
`12 + (rest - 12) * k` on both axes, radii and stroke never change, and `h` is how much of the handle is drawn, from
the ring outward (its length is `h` times the rest length; nothing at `h` <= 0.03).
- **open, 520 ms:** `k = t < 180 ? 1 - 0.34 * accel(seg(t, 0, 180)) : 0.66 + 0.34 * backOut(seg(t, 180, 520), 2.2)`;
  `h = t < 180 ? 1 - accel(seg(t, 0, 150)) : backOut(seg(t, 260, 520), 1.6)`.
- **close, 320 ms:** `k = 1 - 0.12 * bump(std(seg(t, 0, 320)))`; `h = 1`.

### Checks
- `tools/taskbar-icon-motion-test.js`: the L1 rows use `apps-search`; the rest frame matches the new SVG at 24, 40
  and 48 px. Also check that the frame math itself lands on rest at both ends (like the desk transitions), and that
  the handle is gone at 200 ms of `open`.
- Probe step `taskbarIconMotion`, light and dark, at scales 1, 1.667 and 2.
- What's New gets one item in the current version.
