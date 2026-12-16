# 03 Notification tray, cards, banners and bell

Boards: "notification shade", "Notification cards", "Calendar popup + bell" (bell states).
Files: `features/notifications.js`, `features/notificationSwipe.js`, `features/osdPosition.js`
(banners), `stylesheet.css`, `features/dynamicColor.js`, `icons/bell*.svg`.

## Tray panel
Panel per README (376, radius 36, padding 16, popup shadow). All cards use the tile color; remove
the darker `:second-in-stack`/`:lower-in-stack` stacking.

## Card layout (every notification)
- Min height 72. App icon in a **40px circle** at 16,16 (accent fill, themed icon in onPrimary).
- Text starts at x 72, keeps 60 clear on the right. Top line: **title** (14 600) · app · time
  (12, onSurfaceVariant). Body 14 (one line collapsed, ellipsized).
- Expand pill 26×18, radius 9, at top-right 16,16; shows the count for groups; chevron 14.
- Image notifications: 48×48 thumbnail, radius 8, at right 42 / top 12.
- Expanded: full body; actions in a 48 row as pills (40 tall, radius 20, padding 0 16,
  panel-colored fill, 14 600), row starts 16 from the card's left edge.
- Progress (only if an app sends a progress hint): filled 6px bar radius 16, 12px dot at the
  value, 4px gaps, remaining 2px line.
- Reply field (only for apps offering a reply action via the portal): pill 44 tall,
  lighter fill, send button 32 circle accent.
- Groups expanded: one card, header row 56 (icon, app name, count pill), children separated
  by 2px lines, children text at x 72.

## Expand / collapse motion
Stock GNOME's timing (`MessageTray.ANIMATION_TIME` 200 ms, EASE_OUT_QUAD), in the tray, on
banners and on the lock screen (spec 07). With animations off or reduced motion, jump.
- **Single card:** the body grows from one ellipsized line to its full wrapped height (stock
  `LabelExpanderLayout` `expansion` 0→1, so pass `animate` through instead of forcing
  `false`); the action row scales in from `scale_y` 0 like stock. Turn wrapping on *before*
  the ease starts so the target height is the wrapped one; on collapse keep it wrapped until
  the ease finishes, then ellipsize again. Never toggle wrap/ellipsize from allocation.
- **Group:** the card's height eases between its collapsed height (newest only) and the
  expanded one (header row + children). Expanding shows the header and children first and
  clips to the card (`clip_to_allocation`) while the height grows; collapsing keeps them
  until the height has shrunk, then hides them. Children fade 0→255 over the same 200 ms
  (reverse on collapse).
- **Chevron:** rotates 180° about its center over the same 200 ms instead of swapping the icon.
- Toggling again mid-ease retargets from the current height (no jump). Cards below just
  follow the list layout. A swipe or a removal mid-ease finishes the ease at its end values.
- `disable()` stops every ease and restores fixed heights (-1), clip, opacity, rotation.

## Grouped stack
Cards in one column: first card top corners 28, last bottom corners 28, inner corners 4,
gap 2. Single card: 28 all round.

Groups (one per app source) behave like Android's: collapsed, a group is one card showing
its newest notification with the count in the expand pill; tapping the pill expands it in
place (header row + children, see Card layout). No GNOME stacked cards behind it.

## Swipe to dismiss
Notifications use an Android 16-style magnetic swipe. The neighboring cards move with the swipe
until the swiped card detaches.
Works for mouse/touch drag and two-finger touchpad scroll, in the tray; banners keep the
plain swipe (no neighbors). A collapsed group swipes as one card; an expanded group's
children swipe one by one.
- **Neighbors:** the 5 cards around the swiped one (2 above, it, 2 below) move with it,
  translation = drag × [0.04, 0.12, 0.5, 0.12, 0.04]. The swiped card itself moves at 0.5×
  the finger while attached. Cards that can't be dismissed are pulled at 0.65× that.
- **Detach:** once |drag| reaches **72dp** the swiped card detaches: the neighbors spring
  back to 0 (stiffness 550, damping 0.6) and the card springs to the finger (stiffness 800,
  damping 0.95, start velocity = finger velocity), then tracks the finger 1:1.
- **Re-attach:** while detached, if |drag| falls below **56dp** it re-attaches: every card
  springs (stiffness 850, damping 0.95) to its magnetic position (drag × multiplier).
- **Corners while pulling:** roundness r = clamp(|0.5 × drag| / 72dp, 0, 0.8). The 7
  cards around the swiped one (3 above, 3 below) get r × [0.5, 0.7, 0.9, 1.0, 0.9, 0.7,
  0.5]; the outermost above rounds only its bottom corners, the outermost below only its
  top. A corner's radius is 4 + roundness × (28 − 4); the stack's own outer corners stay
  28. **Detached:** the swiped card is fully round (28 all round), the card above rounds its
  bottom corners fully, the card below its top corners; others back to 4.
- **Fade:** only the card's content fades (alpha = 1 − min(1, |x| / (0.6 × width))); the
  card background stays opaque.
- **Release:** while attached, dismiss only if |velocity| ≥ 500dp/s (a flick); while
  detached, always dismiss unless it is a ≥ 500dp/s flick back against the detach
  direction (that snaps back). The fly-out goes in the detach direction. Fly-out: to ±width, duration
  min(400, distance / velocity) ms (200 with no velocity). Otherwise snap back: card and
  neighbors spring to 0 (stiffness 550, damping 0.6, keeping the release velocity ×
  multiplier for neighbors), corners ease back.
- After a dismissal the cards below slide up to close the gap and the new first/last cards
  take the stack's 28 corners.
- Springs: GNOME 51 drops JS progress functions, so drive them from a `Clutter.Timeline`
  `new-frame` with the closed-form damped spring (mass 1), retargetable mid-flight with
  velocity kept. With animations off or reduced motion, jump to the end values.
- No haptics (MSDL tokens) on a laptop.

## Footer
12 below the list, one row, gap 8: **Do Not Disturb** icon button (toggle; the user chose
it over Android's History, which GNOME can't back) · **Clear all** (flex) ·
**Notification settings** icon button. All 40 tall (48 touch), radius 20, padding 0 20,
surfaceContainerHigh, text 13 600.

## Banners (pop-ups)
Top right (already), width 400 (was 376, see "Wider cards"), same card (radius 28 all round), shadow
`0 8px 24px rgba(0,0,0,.3), 0 2px 6px rgba(0,0,0,.2)` (Android elevation 16).
Popup and banner shadows are drawn by `lib/softShadow.js` because St truncates `box-shadow` at the blur radius.
The card's top inset keeps the shadow inside the tray's clip.

## Bell (top bar)
- No notifications: plain bell.
- Unread: bell with a notch cut out at the top-right and a dot in it, dot color **#E6D490**
  (draw our own SVGs; do not copy Google's). Replace the current red ChromeOS dot.
- Tray open: the chip fills with secondary, bell and dot both onSecondary.
- Do Not Disturb: bell with a slash (existing icon).

## *Rev (2026-11-05)* Bottom padding and the counter pill (user report)
Source: framework-res `layout/notification_expand_button.xml`, `layout/notification_action_list.xml`, `values/dimens.xml`.
- **Action row**: `notification_action_list_height` 48 with the 40-tall pills centered (4 above and below), plus
  `notification_action_list_margin_bottom` **6**, so a pill's bottom sits **10** above the card's bottom or the next row's divider.
  Today `.notification-buttons-bin` has `height: 40px` with `padding: 4px 16px`, which overflows and leaves about 5. Make the row 48 tall and
  add the 6, at scale 1 and 1.667, in single cards, expanded group rows and banners. Pills stay 40 tall, radius 20, row 16 from the card's left.
- **Pill**: replace the fixed `width: 26px; padding: 0` with source values: min width **26**, min height **18**, full radius, horizontal padding **5**, vertical **1**;
  chevron **16**. While a count shows, the end padding is **3** (`notification_expand_button_reduced_end_padding`; the chevron has its own whitespace), start stays 5, mirrored in RTL.
  Count 12 px. The pill widens with its content: "7", "12" and "99+" are never clipped and it stays right-aligned 16 from the card's edge, top 16 per the existing layout. Both pill classes
  (`.andromeda-notification-expand`, `.message-collapse-button`) follow this. Text still keeps clear of the pill.
- Probe: at both scales, measured action pill bottom to card bottom/next divider 10 ± 1; pill width grows with a two-digit count, is ≥ 26, and its right edge is unchanged; count and chevron stay inside the pill's padding. Shots `notif-group.png`, `notif-tray.png`, plus a new expanded group with actions, `notif-group-actions.png`.

## *Rev* Thumbnail gap (user request 2026-11-06)
At least 8 px between a notification's thumbnail and its expand or count pill, however wide the count gets. The text's end clearance keeps its 8 px gap to the thumbnail. Motion inside the tray is removed, see spec 25 "Replacement".

## *Rev* Wider cards (user request 2026-11-11)
"Let's also make the notification card slightly wider." Banners and the notification tray go from
376 to **400** outside (tray content 368 + 2 × 16 padding). Quick Settings, clipboard and Stash keep
376, so the tray gets its own width rule instead of sharing theirs. Lock screen notification cards
are unchanged. Top-right placement and margins are unchanged; the swipe fade/fly-out already use the
card's actual width.

## *Rev* Drawer scrollbar at the edge (user request 2026-11-16)

The tray's stock `CalendarMessageList._scrollView` opts into `.andromeda-card-scroll`,
like the clipboard card: **6 px** track in `onSurface` at **30/255 (~12%)** alpha in
both light and dark schemes, an **8 × 52 px** accent pill thumb, widening to **10 px**
with an **8 px** track on hover or drag. No blurred shadow. The idle thumb's right
edge sits **8 px** inside the tray card (7 px when wide). The scrollbar's **4 px**
vertical padding, plus the tray's **16 px** top/bottom padding and footer, keep it
off the **36 px** card corners. Stock `AUTOMATIC` only shows it when the list overflows.

Keep the tray **400 px** outside: menu content becomes **384 px** with **16 px** left
padding and **0** right padding, so only the scroll view reaches the right edge.
Reserve **16 px** on the right inside the message view, placeholder and footer.
Notification cards, group headers, phone section headers (including the phone's
Clear button), the placeholder and Clear all controls retain their **368 px**
content width and **16 px** inset from both card edges. CSS handles scale 1, 1.667,
2 and Large Text. Disable removes the class and hover/drag binding before returning
the list to the date menu. Lock screen notifications and banners are unchanged.

## *Rev (2026-11-20)* Banners behave like Googlebook heads-up notifications (user request)
"Look into how Googlebook handles notifications: hover, the timeout until it goes away, how it's
positioned. I want ours to do the exact same." Banners open expanded, line up with the
notification tray, and pause their timeout while hovered.
Stock GNOME today: 4000 ms, starting after the show animation. Hovering re-arms the timer.
On leave the banner hides after 200/600 ms. Moving the pointer onto the banner expands and
focuses it. The show/hide animation is 200 ms EASE_OUT_BACK with a 0.9 scale.
Replace all of that with the following.

### Timer
- **5000 ms**, counted from the moment the banner starts to show
  (its post time), not from the end of the animation.
- **Hover pauses, leave resumes**.
  When the pointer enters the banner (St `track_hover`/`notify::hover` on the banner bin), the timer
  stops. When it leaves, the post time moves forward by the time spent hovering, so the timer
  continues with what was left; the time is not reset.
  After a resume the banner stays at least **500 ms** (remaining = max(remaining, 500)).
  There's no extra 200/600 ms leave delay and no 20 px "still near" extension.
- ~~A banner that pops up under a resting pointer counts as hovered; it stays paused until the pointer leaves.~~
  Superseded by Rev (2026-12-09): a pop-under is not a hover until the pointer moves.
- While the banner's reply field has focus, the timer is paused. When focus leaves, it resumes like a hover leave.
- An update to the notification on screen restarts it at the full 5000 ms
  and also sets the 500 ms minimum.
- CRITICAL urgency keeps stock behavior and never times out (Android: full-screen-intent / critical call). LOW
  urgency still gets no banner. ~~Behavior while idle stays stock: the timer waits for user activity.~~
  Superseded by Rev (2026-12-13) b: the timer never waits for activity.
- **Queue (avalanche):** one banner at a time, as now. While another banner is waiting, the showing one's 5000 ms
  becomes **1000 ms** from its post time if the waiting one has the same priority. It becomes **500 ms** if the waiting
  one is higher priority (CRITICAL; Android also counts an active reply as higher). If the waiting one is CRITICAL
  and the showing one isn't, the current banner hides immediately. The 500 ms minimum still applies, and a hover
  still pauses it. Stock's limit of 3 queued banners stays.

### Shown expanded
- Every banner shows **expanded from the first frame**: the full wrapped body and the action row. It
  doesn't animate open after the slide. The expand pill still collapses it, using the existing 200 ms motion.
- Remove the stock "pointer moved onto the banner → expand + focus" path. Hover only pauses.
  Clicking the card still activates the notification, as before.

### Hover dismiss button (banners and tray cards)
- On hover over a dismissable card (a banner, a tray card, or an expanded group's child row; a collapsed group counts as
  one card), a round dismiss button appears. It is **18 dp** with **2 dp** padding around a **14 dp**
  glyph box. Its background is a full pill.
  It is hidden on hover leave, right away, with no animation. It also shows while the card has keyboard focus.
- Place it in the card's **top-right corner, over the card**: 18×18, right and top edges flush with the card's *box*
  (not its rounded outline). **Never clip it**, so the whole circle shows and overhangs the 28 px corner like a
  badge. *(Fix 2026-11-20: the first build masked it to the corner radius, which cut the circle off; user report.)* Keep it
  clear of the expand pill: the pill sits 16 from the edges, so they don't overlap at Large Text either.
- Use **surfaceBright** for the pill and **onSurface** for the X glyph. The state layer is onSurface
  at **11%** on hover and keyboard focus and **15%** pressed. The reference X spans 3.33 to 12.67 in
  a 16-unit viewport fitted to the 14 dp glyph box, about **8 px** across. Use icon-size 16 with 1 px
  padding (still 18×18 overall), since `window-close-symbolic` draws its X across about half of its box.
- Clicking it dismisses the card, the same as a completed swipe. Use the existing fly-out (200 ms with no velocity),
  then the existing close-the-gap behavior. Accessible name "Dismiss notification" (American spelling).
  Non-dismissable (resident) notifications get no button.
- No blurred `box-shadow`. Build the X from an existing symbolic icon (`window-close-symbolic`), not a Google asset.

### Position
- Googlebook aligns the banner to the **end** (right) on desktop, in the same column as the
  shade that opens from the bell. Its top sits **8 dp** below the status bar.
- Ours: the banner's right edge and width match the tray card's (keep the 400 px from "Wider cards"; Googlebook's is 376). The banner's
  visible top edge is **8 px** below the top bar's bottom. The soft shadow may extend above that, but stays inside the tray clip. Today the top
  inset is the shadow extent and the right margin is 6 px; replace both with values that make the banner line up with the open tray's card
  at scale 1, 1.667 and 2.
  Primary monitor, as now.
- After it times out, the notification stays in the tray and the bell keeps its unread dot (no change).

### Show / hide motion
- **Show** (**400 ms**, translationY `FAST_OUT_SLOW_IN` = cubic-bezier(0.4, 0, 0.2, 1)):
  the banner starts **32 px above its rest position**. It slides down to rest over 400 ms and
  fades 0→255 over the same 400 ms. There's no scale and no overshoot (drop stock EASE_OUT_BACK and the 0.9 scale).
- **Hide** (**400 ms**, translationY `FAST_OUT_SLOW_IN_REVERSE` = cubic-bezier(0.8, 0, 0.6, 1)): it slides
  32 px up and fades 255→0 over 400 ms. The next queued banner starts only after the hide has finished, like stock.
- Swipe dismissal keeps its own fly-out. With animations off or reduced motion, show and hide instantly, without changing the timer.
- Curves: ease the bin, then call `get_transition(prop)?.set_cubic_bezier_progress(...)` on each transition, as
  `features/desksAnimation.js:133` does. GNOME 51 has no JS progress functions.

### Implementation notes
- The stock MessageTray methods involved are `_showNotification`, `_hideNotification`, `_updateNotificationTimeout`, `_notificationTimeout`,
  `_onNotificationHoverChanged`, `_expandBanner` and `_updateState`. Every override falls back to the original when the feature is off.
  Stock binds some of these at construction, so check them after disable(). Remove the existing hover re-arm override in
  `_notificationTimeout`; the pause/resume replaces it. Keep the disposed-tray guard.
- The timer is a single GLib source. It's removed when paused and on disable(), and `disable()` puts the banner bin's translation,
  opacity and scale back to stock values.
- Probe: a banner (1) is still shown at 4.5 s and gone by 5.6 s with no hover. (2) With a virtual pointer entering at 2 s,
  waiting 10 s and leaving, it's still shown at 12.9 s and gone by about 15.6 s. (3) Shows expanded with its action row.
  (4) Its right edge matches the open tray card ±1 px and its top is 8 ± 1 px below the bar, at PROBE_SCALE 1, 1.6666667 and 2.
  (5) Hovering a tray card shows an 18 × 18 dismiss button at its top-right; clicking it removes that card.
  (6) Posting 3 in a row shows the first for about 1 s. Shots `notif-banner.png`, `notif-banner-hover.png`, `notif-tray-hover.png`.

## *Rev (2026-11-21)* Phone Link cards close their gap like Android (user report)
User screencast: dismissing a card in a Phone Link section (X or swipe) flies it out, then an
empty gap stays for about 4 frames, then the cards below jump up while only the tray's bottom
edge eases. Computer rows already follow "After a dismissal the cards below slide up to close
the gap" (`NotificationRemovalMotion`); phone section cards (`features/phone/notificationSections.js`)
are destroyed in `sync()` with no motion.
- When a phone card leaves for any single-card reason (X button, swipe, the phone dismissing it
  while the tray is open), its slot closes the way a computer row's does: as soon as the fly-out
  ends (no pause), the empty slot eases its height to 0 with the same transition and duration as
  the tray's height ease (`popupHeightDuration`), so the cards below, the section's bottom and the
  tray's bottom edge move up together. The new first/last cards take the stack's 28 corners.
- The section's last card leaving closes the whole section (header and its 12 px top margin)
  the same way.
- A collapsed section (one card with plates): the next card takes the front with no jump; the
  plates and the section height ease with the tray.
- A second dismissal during the motion retargets from where things are; Clear (section) and Clear
  all keep their current staggered fly-outs. With animations off or the tray closed, it's instant.
- Probe: dismissing the middle card of a 3-card phone section moves the card below it
  continuously (its y strictly decreases across sampled frames, never a single step greater than
  half the slot height) and the tray height eases; no `JS ERROR`/`CRITICAL`.

## *Rev (2026-11-22)* Faster close-the-gap after a dismissal (user request)
After a swipe (or X) dismissal in the tray, the cards below falling into the empty slot felt too slow at 400 ms.
- The close-the-gap motion (`NotificationRemovalMotion`: the empty slot's height, the rows below, phone section slots and
  the tray's bottom edge, all on its one timeline) runs **250 ms** instead of the tray's 400 ms height ease, scaled by the
  same motion scale and slow-down factor. Other tray height eases (expand, new rows) keep 400 ms.
- A row that arrives or resizes while the close-up runs joins its one timeline (retargeted from where things are) and
  finishes with it; all tray geometry keeps one frame clock, so no second 400 ms clock starts.
- The fly-out, its easing and the "no pause after the fly-out" rule are unchanged. Animations off or reduced motion: instant.

## *Rev (2026-11-25)* Swipe lag and Googlebook swipe timing (user report)
User: "There's a lot of lag when swiping notifications from the notification tray. Also, when swiping the card away, the
animation that plays when the other notification cards fall into place is too slow." Then: "Look at the Googlebook's
notification card swipe as a reference to fix the animation and timing."

**Measured** (probe, 2560x1600 at 1.667, 7-card expanded group and a Phone Link section, 40-step drag): while the swiped
card is attached, every pointer move spent **15-57 ms** in `NotificationCorners.setSwipe`, so frames took 30-70 ms. Each
call rewrites the inline `border-radius` of up to 7 cards, and St restyles each card's whole subtree uncached. After
detach the radii stop changing and the cost drops to ~0. The gap close ran ~340 ms (250 × motion scale 1.2) on a nearly
linear curve, ~3 px per frame.

**Googlebook reference** (SystemUI, `statusbar/notification/stack/` unless noted):
- Gap close: rows below and the stack height follow a **spring, stiffness 380, damping ratio 0.68**
  (`PhysicsPropertyAnimator.java:68`, used because rows are built with `NotificationViewState(true)`); it starts after
  the fly-out ends (the swiped row is already offscreen), with no delay and no alpha change on the rows.
- Fly-out (`SwipeHelper`, `NotificationSwipeHelper`, `wm/shell/animation/FlingAnimationUtils.java:95-118`, maxLength 0.4 s):
  timed, not a spring; a magnetically detached row flies at **max(2000 dp/s, |v|)**, velocity capped at 4000 dp/s;
  duration and curve from `FlingAnimationUtils.applyDismissing`; a button dismiss (no velocity) is 200 ms
  FAST_OUT_LINEAR_IN (0.4, 0, 1, 1).
- Roundness (`MagneticNotificationRowManagerImpl.java:259-273`, `RoundableState.java:27`): the drag mapping this spec already
  uses; per-move updates are immediate; the detach/re-attach preset and the reset animate over **200 ms FAST_OUT_SLOW_IN
  (0.4, 0, 0.2, 1)**. Drawn by the background view's radius and outline on the GPU, never by relayout.

**Changes**
- **No restyle during a swipe.** The pull/detach/release corner rounding is painted by a GPU corner mask on each affected
  card (a shader effect cutting the corners to the computed radii, which are never below the card's CSS radii), enabled
  only while that card is part of a swipe and removed when the swipe settles. Per-frame changes update the effect's
  uniforms only: no `style`, class, pseudo-class or size change on any card or its children from pan recognition to settle (a press before the pan is recognized keeps its normal click styling). Stack
  corners after a dismissal (new first/last card takes 28) still come from CSS, once, as today. The mask follows the card's
  allocation in physical px (correct at 1, 1.667 and 2, with Large Text) and never crops anything the card paints today.
- **Gap close = Googlebook spring.** `NotificationRemovalMotion` drives the empty slot's height, the rows below, phone
  section slots and the tray's bottom edge with one spring (stiffness 380, damping ratio 0.68, start velocity 0) instead
  of the 250 ms curve, starting on the first frame after the fly-out (unchanged). St can't lay out a negative slot, so
  every value clamps at its target and the motion ends the frame it reaches or crosses it (~160 ms; arrival speed is ~2 px
  per frame, so the clamp doesn't show). Rows that arrive or resize mid-motion still join its one clock (retargeted from
  where things are). Other tray height eases (expand, new rows) keep 400 ms. Supersedes the 250 ms of Rev 2026-11-22.
- **Fly-out = Googlebook fling.** Detached release: speed max(2000 dp/s, |v|), capped 4000 dp/s; flick dismiss while
  attached: |v| capped 4000 dp/s; duration and curve per `FlingAnimationUtils.applyDismissing` (at most 400 ms × the
  `sqrt(distance / width)` limit it applies). Button dismiss: 200 ms (0.4, 0, 1, 1). Supersedes "Fly-out: … min(400,
  distance / velocity) ms (200 with no velocity)" under Swipe to dismiss.
- **Corner transitions animate 200 ms (0.4, 0, 0.2, 1):** entering detached, re-attaching, and back to resting on release
  (snap-back or dismissal); while attached, roundness still tracks the drag per move.
- **Time base:** the tray swipe (springs, fly-out, corner transitions) and the gap close run on Googlebook time, without
  Andromeda's 1.2 motion scale; GNOME's slow-down factor still applies. Animations off or reduced motion: instant, as now.
- Unchanged: thresholds (72/56 dp), multipliers, the 550/0.6 and 800/0.95 springs, the content fade, banners' plain swipe.
- **Probe** (`notificationSwipeMotion`): a 7-card expanded group dragged in ≥ 30 steps; no card or card child changes
  `style`/class while attached or detached (count `notify::style` / `notify::style-class` from press to settle); the
  following slot moves on the first frame after the fly-out, never passes its final y, and reaches it within 220 ms of
  `swipe.closed` at slow-down 1. Log per-move frame times. Check at PROBE_SCALE 1, 1.6666667 and 2.

## *Rev (2026-11-26)* Banner shadow stays soft while it fades (user report)
- **Symptom:** mid swipe, a heads-up banner's shadow turns into a hard gray rectangle ~3 px outside the card, with square
  corners filled gray. Any banner fade (swipe, flick, show/hide) can show it.
- **Cause:** banners use `AUTOMATIC_FOR_OPACITY` so the card fades as one image. Clutter's internal flatten effect runs
  before every user effect, so its framebuffer is sized from the banner's own paint volume, without the soft shadow
  (`lib/softShadow.js`), and crops it. The panels' fix (`ShadowedBoxLayout`, 5b0c0ed9) needs our own actor class; a
  banner is a stock `NotificationMessage`.
- **Fix:** banners keep their stock offscreen redirect. `addSoftShadow(actor, {..., flatten: true})` adds three effects in
  this order: a bounds effect whose paint volume includes the shadow, a flatten (`Clutter.OffscreenEffect`), then the
  shadow. The flatten is enabled only while the actor's or its parent's opacity is below 255 (watched from
  `notify::opacity`, re-hooked on `parent-set`), so a resting banner paints exactly as today. Inside the flatten the
  shadow paints at full strength under the opaque card, then the whole image fades: the look of today's fade, without the
  crop. `removeSoftShadow` removes all three; nothing else changes (shadow layers, radius, motion, tray cards).
- **Checks:** unit test (effect order, paint volume of the bounds effect, flatten toggling with actor and parent opacity,
  parent change, removal). Probe `notificationBanners`: with the banner shown, set its opacity to 150 and translation_x
  to 40 px; the flatten is enabled, the stock redirect is back, and a shot `notif-banner-fade` shows a soft shadow; opacity
  255 turns the flatten off again. PROBE_SCALE 1, 1.6666667 and 2.

## Probe (2026-12-01): hover timing starts after dynamic color settles
Beta 4.1 sweep: `notifications: hover updates exactly one of 50 groups` failed at s1/s1667 (updated 50, groupCalls
300-350) only when `wallpaperBlurProbe` ran just before it. A debug build showed 7 `St.ThemeContext` `changed`
emissions inside the hover window (one from dynamic color `_setTheme`, one from the app-reach write, five from the
icon-theme rescan / reload alias flip of spec 20 Rev 8), each of which queues a full tray sync. The step measured the
previous step's async work, not hover.

- `notificationPerformance` waits, before `prepareTimedWindow()` and the hover: dynamic color `whenIdle()`, then
  `!_appReload && !_appReloadPending` (poll 3000 ms, 16 ms), then a quiet window with no `St.ThemeContext` `changed`
  for 500 ms (give up after 5000 ms). New check `notifications: theme settled before hover timing` (the quiet window
  was reached). The hover checks are unchanged.
- Follow-up (not in this fix, spec 20): one wallpaper change restyles the whole Shell about 7 times over a few
  seconds through the icon overlay rescan and the reload alias flip; worth coalescing.
- Known limits (review 2, accepted): a theme change that lands during the hover sample itself is reported in the
  hover check's `themeChanges` detail rather than retried; a session lock during the settle wait isn't handled (no
  probe step locks mid-step); a settle timeout fails its own check and skips the tray-close source assertion for that run.

## Probe (2026-12-01): banner hover waits for the dismiss button's allocation
Beta 4.1 sweep: `banner hover keeps the dismiss button flush with the top-right corner` failed (hoverButtonRect null) at
s2 and s1667, and on reruns of every commit back to Beta 4 about 2 runs in 3 under load: the check sampled one painted
frame after the hover made the button visible, before its queued relayout. The step now polls (1000 ms, 5 ms) for the
button to be mapped and allocated, logs the wait (10-21 ms in 4 runs), then measures. No runtime change.

## *Rev (2026-12-06)* Tray and banners sit at the screen's right edge, like Googlebook (user request)
The user found the banner hanging under the bell, about 63 px short of the screen edge, with the "Log out to finish"
pill and the status icons to its right. The tray opens in the same place. Googlebook places both at the screen's end edge:
`ShadeModeInteractorImpl.getNotificationStackHorizontalAlignment()` returns `End` for the dual shade on desktop
(`config_notificationShadeOnTopEnd` true, `config_isFullWidthShade` false at w600dp), heads-up placeholders use the
same alignment, and `overlay_panel_margin_horizontal` is **24 dp** at w600dp (AOSP SystemUI resources). That equals the
top bar's own 24 px side padding, so the tray and banner line up with the last top bar item (the power icon).

### Tray
- The open tray's visible box (`menu.box`, the 400 px card column measured by the probe as `trayRect`) has its right edge
  **24 px** (logical; `24 * scale_factor` from JS) left of the right edge of the bell's monitor work area. With RTL text
  it mirrors: its left edge is 24 px right of the work area's left edge.
- Top, width, height, the shade reveal, the pull-down gesture, the max height and every motion are unchanged. Only the
  horizontal position changes. The bell's position in the top bar no longer matters.
- Implement as an instance `_reposition` override on the bell menu's BoxPointer, the same way
  `features/statusIcons.js` (`_releaseArrivalMenu`) and `features/desktopMenu.js` do: call the original placement, then set
  the box's x so the visible box lands at the edge (account for the pointer's margins, border and `-arrow-rise` exactly
  as `_positionBanner` does today), rounded to whole px. Fall back to the original when the feature is off or disabling.
  Restore the method in `disable()` (delete the own property if there was none before).
- The tray has no visible arrow (`-arrow-rise: 0`), so no arrow change.

### Banners
- The banner keeps lining up with the tray: right edge and width equal to the open tray's visible box, top 8 px below the
  top bar (unchanged). `_positionBanner` computes the same 24 px edge instead of the bell-centered BoxPointer math.
- When the top bar is hidden (`panelBox` not visible), use the primary monitor's right edge minus 24 px, as the code already
  picks `primaryMonitor` for the area today.
- Primary monitor only, as now. Swipe dismissal, hover dismiss button, show/hide motion and the timer are unchanged.

### Must hold
- Scale 1, 1.667 (2560x1600) and 2, and Large Text: the tray and banner right edges are `work.x + work.width - 24 * scale_factor`
  within 1 px, and the banner's right edge equals the tray's within 1 px.
- Narrow work areas (exception): when the work area is less than the card width plus 24 px, the inset shrinks to
  `max(0, area.width - cardWidth)` so the card stays inside the work area instead of crossing its far edge. No real monitor
  hits this (Mutter's minimum logical width is far above 424 px); it only guards odd strut layouts.
- No `get_allocation_box()` or preferred-size calls on uiGroup children outside layout (AGENTS.md); `_reposition` runs inside
  the BoxPointer's allocation, so read only what it is given and the work area.

### Probe
- Extend `banner (4)` (tools/probe/probe-ext/extension.js) to also check
  `Math.abs(trayRect.right - (work.x + work.width - 24 * scale)) <= 1` with `work` from
  `Main.layoutManager.getWorkAreaForMonitor(Main.layoutManager.primaryIndex)`; rename it to
  `banner (4): matches the tray width and right edge, 24 px from the screen edge, 8 px below the bar`.
- New step check `tray sits 24 px from the screen edge with an item right of the bell`: add a 60 px wide dummy
  `PanelMenu.Button` to the right box after the bell, open the tray, check the same edge, remove the dummy. Before this
  revision the tray followed the bell and this check would fail.

## *Rev (2026-12-07)* Banners swipe away with a shorter stroke and still time out after a spring-back (user report)
The user found pop-up banners "sticking": a swipe sprang back, and the banner then stayed up like a persistent
notification. A nested-shell repro showed both. Banners used Android's phone thresholds (dismiss past **60%** of the
width or above **500 dp/s**), so a relaxed touchpad or mouse stroke of 130-170 px on a 400 px banner sprang back.
The spring-back left the pointer on the banner, and the hover pause (Rev "Hover pauses, leave resumes") held it there
until the pointer left.

- **Banners only:** dismiss past **35%** of the banner's width or above **300 dp/s** (×scale) in the swipe's direction,
  for mouse drags and touchpad swipes. Tray cards, expanded rows and Phone Link cards keep 60% / 500 dp/s and the
  magnetic motion. The fade still ends at 60% of the width.
- **Spring-back releases the hover pause:** when a banner swipe ends without dismissing, the timer resumes even though
  the pointer is still on the banner, the same as a hover leave (post time moved forward by the paused time, 500 ms
  minimum). It stays that way until the pointer leaves; a later re-entry pauses again. A new banner starts with the
  normal hover pause. Hovering without swiping still pauses as before.
- `makeSwipeDismissable` takes `farEnough`, `escapeVelocity` and `onSnapBack`; `notificationSwipe.js` passes the banner
  values, and `onSnapBack` calls `NotificationBanner.swipeReleased()`.

### Checks
- `gjs -m tools/notification-swipe-test.js`: a slow 140 px drag (39%) and a 60 px stroke at ~440 px/s dismiss a 360 px
  banner; a slow 100 px drag springs back and releases the hover pause once; a tray card springs back from the same 140 px.
- Nested shell (1280x800): a resting pointer still holds a banner for 8 s; after a 100 px spring-back with the pointer on
  it the banner hides within the normal budget; slow 160 px mouse and touchpad swipes dismiss.

## *Rev (2026-12-07 b)* Expanded cards show the whole title (user request)
User, with a banner whose title read "Andromeda ... · Andromeda · ...": "when the card full expands, it should not
truncate the title of the notification card". The user chose the layout: the meta flows after the title.

Applies to every top line built with `lib/notificationTitle.js` `NotificationTitleLayout` (tray cards, banners,
grouped rows), and the lock screen's rows when they show expanded. Content cards (`andromeda-notification-content-card`),
whose title already wraps, don't change.

- **Collapsed:** unchanged. One line: the title ellipsized at the end, then the meta ("· app · time").
- **Expanded:** the title wraps (`Pango.WrapMode.WORD_CHAR`, no ellipsis) across the full width of the top line.
  The meta follows on the title's last line, right after that line's text, when its natural width fits in what is
  left. Otherwise it starts its own line under the title, at the text's start edge. The meta itself stays one line,
  ellipsized only if it is wider than the whole line. RTL mirrors this.
- A title that fits on one line with the meta looks exactly as it does collapsed, so expanding moves nothing.
- **Motion:** the title wraps when the expand starts and goes back to one line when the collapse ends, like the body
  (stock `LabelExpanderLayout`). The top line's height eases with the body's `expansion` (0 = one-line height,
  1 = full wrapped height, clipped in between), so the card grows in one motion instead of jumping a line first.
  With animations off or reduced motion, it jumps.
- Holds at scale 1, 1.667 and 2 and with Large Text (sizes from Pango and preferred sizes, never constants).

## *Rev (2026-12-09)* A banner under a resting pointer still times out (user report)
User: "phone link notifications never dismiss unless you hover your cursor over it." The pointer was probably resting
where banners appear (the cursor hides while the user types). Rev (2026-11-20) said "A banner that pops up under a
resting pointer counts as hovered; it stays paused until the pointer leaves", so the banner stayed up until a
hover-in and leave resumed it. Phone Link banners are taller (device row) and arrive unprompted, so they hit it most.
Stock GNOME doesn't count a pop-under as a hover either. This Rev replaces that one line:

- **Pop-under is not a hover:** when a new banner starts to show, note the pointer position. If the bin's hover turns
  on while the pointer is still at that position, the hover doesn't pause the timer: it runs on its normal budget.
- **Real motion pauses:** the first pointer motion over the banner that moves at least **1 logical px** on either axis
  from the noted position ends the waiver, and from then on the hover pause, leave resume and 500 ms minimum work as in
  Rev (2026-11-20). Positions are the cursor tracker's float coordinates. The 1 px threshold keeps fractional
  coordinates of a pointer that hasn't moved from counting as motion.
- Accepted (user 2026-12-09, review round 3): a sub-pixel move doesn't end the waiver, and a sub-pixel edge crossing
  that returns to the noted position keeps it. Both only let a banner time out normally.
- A leave ends the waiver too; a later re-entry pauses normally.
- An update to the banner on screen (same banner) keeps the noted position. A new banner, including a same-ID repost
  that replaces the one on screen, notes the position again.
- The swipe spring-back waiver (Rev 2026-12-07) is separate and unchanged: motion over the banner does not end it,
  only a leave does.
- Reply focus still pauses and CRITICAL still never times out. (The idle wait is gone since Rev (2026-12-13) b.)

### Checks
- Probe `notificationBanners`: with the pointer resting on the banner area, a newly posted banner keeps a running timer
  while `hover` is true and hides within its 5 s budget (by 5.6 s) without the pointer moving. A second banner under a
  resting pointer then pauses after a small motion inside it and hides after the pointer leaves.
- Nested shell (1280x800): a resting pointer no longer holds a banner; moving over it still holds it.

## *Rev (2026-12-10)* No banners while the screen is shared or recorded (user-approved plan, 2026-12-09)
Stock GNOME 51 keeps showing banners during a screen share, so a private message lands in everyone's view.

- **Sharing** means Mutter's remote access controller has at least one live handle: a screen share, remote desktop, or a recording
  (GNOME's own recorder included). Handles that existed before Andromeda turned on count too.
- **While sharing:** new banners don't show. Notifications still go to the list and light the unread dot. A normal banner that is on
  screen when sharing starts hides. CRITICAL notifications and stock feedback (`forFeedback`) still show.
- **When the last handle stops:** nothing replays. If any held notification is still there and unread, one transient banner says how many:
  - sharing: `1 notification arrived while you were sharing` / `${count} notifications arrived while you were sharing`
  - only recordings since the hold began: `1 notification arrived while you were recording` / `${count} notifications arrived while you were recording`
  The banner isn't kept in the list. It doesn't show on the lock screen, and Do Not Disturb still blocks it.
- Held means "would have shown a banner": notifications that Do Not Disturb or the app's own settings already silenced aren't counted.
- In memory only. The `show-banners` setting is never written. No new setting.

### Checks
- Host test: hold and release, a critical notification passing through, a held notification that is dismissed or read isn't counted,
  overlapping handles release once, the singular, plural and recording sentences, and teardown while holding.
- Probe `notificationBanners`: with a fake handle active a posted banner doesn't show; after the handle stops, one summary shows.

## *Rev (2026-12-10)* Banner decay resumes after leaving during a grab

A pointer grab on a banner child, such as the grab for a horizontal swipe, can keep the bin from receiving a leave
event. If the pointer moves outside, the bin can still report hover after the grab ends, leaving decay paused.
Use the cursor tracker's motion notification to clear a hovered bin when the pointer is outside its transformed
bounds. This resumes the remaining decay with the usual 500 ms minimum unless reply focus or idle still holds it.

- Host test `notification-banner-timer-test.js` moves the pointer outside without sending a bin leave event and
  checks that decay resumes. Motion inside still pauses an intentionally hovered banner.
- Probe `bannerReplay` sends high-priority GTK notifications with category `im.received` over the session bus.
  It checks the tray returns to `HIDDEN` with the pointer resting on the banner, after three same-ID edits,
  after an edit during hide, after removal, and after a burst of four. It also checks idle wake-up after a
  same-ID replacement and leaving a banner during a child grab.

## *Rev (2026-12-11)* Banners on the lock and login screens sit at the top right too (user report)
User report: on the login screen a notification banner shows at the top center instead of at the top right like in
the session. Cause: the `notifications` feature, which places banners at the screen's end edge (Rev 2026-12-06), runs
in `user` mode only. In `unlock-dialog` and `gdm` modes stock `Panel._updatePanel()` sets
`Main.messageTray.bannerAlignment` from the session mode's panel layout; both modes list `dateMenu` in the center, so
banners are centered (Andromeda's left clock moves the actor, not the mode's layout).

- New small feature `banner-edge` (`features/bannerEdge.js`, `BannerEdgeFeature`), modes `['unlock-dialog', 'gdm']`,
  always on (no schema key, no prefs row; register it the way other always-on features are, see "Simpler
  preferences" in `docs/specs/README.md` and `_featureKey`/`_wantsFeature` in `extension.js`).
- Placement matches the session's banner. Stock mirrors `bannerAlignment` END for RTL. The banner's end edge sits
  **24 px** (`24 * scale_factor`) in from the work area's end edge while the panel is visible and the primary monitor's
  end edge while it is hidden. Both `features/notifications.js` and the new feature use the shared `notificationEdge`
  helper with the narrow-area inset `min(24 * scale, max(0, area.width - bannerWidth))`.
  Vertical position, size, look, motion and timeout stay stock in these modes.
- Stock `_updatePanel()` runs again on every session-mode `updated`; re-apply END after it (connect after Panel, or
  patch-free: re-assert on `Main.sessionMode` `updated` and on `messageTray` banner `child-added`). `disable()` restores
  the alignment stock would choose (`CENTER` when the mode's `panel.center` has `dateMenu`, START/END by the same rule
  as stock) and clears any translation.
- Mode switches: on unlock the `user`-mode `notifications` feature takes over; the new feature's disable must not undo
  what `notifications` set if it already enabled (order the restore so the last writer wins, or only restore values
  this feature set and that are still current).
- Must hold at scale 1, 1.667 (2560x1600) and 2, Large Text, and RTL (mirrored to the top left).
- Login screen: the system copy needs `sudo ./gdm-install.sh configure` (GDM hold, memory), so the user sees it on
  the greeter only after that; the lock screen gets it with the next logout/login.

### Tests
- Unit tests cover the shared edge helper (normal, narrow area, RTL) and the feature's enable/re-assert/disable with
  stubbed `Main.messageTray` and `Main.sessionMode`. A right strut keeps the banner's right edge at
  `workArea.x + workArea.width - 24 * scale`.
- In the GDM and lock screen probe steps, show a test banner and check `bannerRect.right` in LTR or `bannerRect.x` in
  RTL. The measured edge sits within 1 px of `area.x + area.width - 24 * scale` in LTR or `area.x + 24 * scale` in RTL.

## *Rev (2026-12-13)* Action pills keep their shape, hover tints one row, long groups scroll (user report)
User, with screenshots from the laptop (2560x1600 at 1.667): the Uninstall pill on an expanded card lost its round ends;
a card in an expanded app group shows its close button out of place and the list can't scroll until the group is collapsed;
and "verify through the Googlebook dump that the notification cards react to mouse over (ours go dark)".

### Action pills keep their round ends
- **Cause (St 51.1, reproduced):** stock's `ScaleLayout` both scales the action row and allocates it at
  the scaled height, so the pills' first paint can be a few px tall or less. `st_theme_node_reduce_border_radius` shrinks
  their radius to 0, no corner pipeline is made, and `st_theme_node_render_resources` caches that state on the shared
  theme node. Any later style change back to that node (a hover) copies the cached state, and the pill paints without its ends.
  St repairs it on the next paint, but the tray's fade effect, on whenever the list is longer than the tray, keeps the bad
  paint on screen. So it needs a full tray and a pointer resting on the card while it expands.
- **Fix:** the action row's slot still grows with `scale_y`, but its child is always allocated at its full natural height.
  The actor's own transform does the scaling, so the pills are never laid out smaller than 40 px. Motion and duration are unchanged.
- `disable()` restores the stock layout manager.

### Hover follows Googlebook
Source: SystemUI `res/color/notification_state_color_default.xml`, `NotificationBackgroundView`, `ActivatableNotificationView`,
`NotificationChildrenContainer.updateHeaderForExpansion`.
- Cards do react to the pointer: a state layer of **onSurface at 11%** over the card (ours was 8% in light schemes and
  12% in dark ones). It is darker in light schemes and lighter in dark ones.
- Evidence: `ActivatableNotificationView` gives every card `drawable/notification_material_bg`: a fill in the
  card's color under a layer filled with `color/notification_state_color_default`: `state_hovered` = `materialColorOnSurface`,
  alpha 0.11; `state_pressed` = the same color, alpha 0; every other state, focus included, transparent (focus draws a ring).
  A card with another fill uses the `_dark` or `_light` list: white or black, also at 0.11 on hover.
  `NotificationBackgroundView.setState` passes the card's own state to it. Nothing else follows the pointer: the hover code in
  `ExpandableNotificationRow` only shows the close button and holds a banner's timeout; no elevation or fill change.
- A single card or a collapsed group tints as one card. In an **expanded group only the row under the pointer tints**, from
  divider to divider; the other rows and the header keep the resting color (ours tinted the whole group).
- The pressed tint keeps its current strength but follows the same scope.

### Long groups scroll
- **Cause (reproduced):** St takes a CSS `min-height` as the actor's whole minimum height, even when the content is taller.
  Cards have 72 px and expanded rows 0, so a tray with 1519 px of content reported a 204 px minimum. `St.ScrollView` and
  `St.Viewport` use that minimum for the bar and the range: no bar, no range, cut-off rows.
- **Fix:** `NotificationListLayout` allocates every row at its rounded natural height, so it reports that sum as its
  minimum and its natural height. Rounding each row keeps the range exact in groups of 50.
- The tray always scrolls to the last row of an expanded group taller than the tray, by touchpad, wheel and scrollbar.
- The close button stays 18 x 18 in the top-right corner of the row under the pointer (Googlebook: `end|top` of each
  `ExpandableNotificationRow`), also after scrolling. It was already there; with the whole group tinted as one block nothing
  showed which row it belonged to. A row with keyboard focus shows it too.
  Focus on a row or any of its controls scrolls the row into view, every time.
  Exception, unchanged from spec 60: Quick Share cards are wide enough to reach under the scrollbar, so their X stays 10 px in.
- The scrollbar is the shared card scrollbar from the 2026-11-16 revision, unchanged: an 8 px idle thumb in the panel's 16 px
  gutter. It starts where the cards and the X end, so it covers neither, and begins 20 px below the panel's top edge.

### Probe
`notificationCards`, light and dark, at PROBE_SCALE 1, 1.6666667 and 2 and with Large Text:
- a card expanded under a resting pointer in a full tray: the pill's end pixels carry its fill after expanding, through
  hover rounds and with the pointer on the pill;
- groups of 9 and 36: the scroll range equals the content; touchpad, wheel and the scrollbar's thumb reach the last row; at the top,
  halfway and at the end the X is within 1 px of its row's corner and only that row tints; keyboard focus shows the X;
  closing a row shortens the range; collapsing removes it.

## *Rev (2026-12-13) b* A banner leaves on time with nobody at the keyboard (user report, 4th attempt)
User: the card at the top right sticks every single time, for Phone Link and desktop notifications, until the pointer
goes to it. Hands-off test in the live session: "It stayed until I moved my pointer, then the notification card went away."
Cause: stock `_showNotification()` sets `_userActiveWhileNotificationShown` to false when the last input is more than
1000 ms old, and only a user-active watch sets it again. Rev (2026-11-20) kept that rule, so the 5 s timer started
paused. Revs 2026-12-07, 12-09 and 12-10 changed hover and swipes and never touched it. User decision: follow Googlebook.
Its `HeadsUpManagerImpl` has no activity condition: 5000 ms from the post time, 500 ms minimum.

- **No idle hold:** the timer runs from the moment the banner starts to show, with or without input. Input that arrives
  later neither restarts nor shortens it. Hover, reply focus, the queue budgets and CRITICAL work as before.
- `_userActiveWhileNotificationShown` is true for every banner the feature shows or adopts, so stock's own expiry test
  depends only on our timer. This also ends a banner whose timer was cleared by a busy presence.
- **The notification stays in the list when its banner leaves,** also when an app sent it with the freedesktop
  `transient` hint (stock destroys those). `isTransient` itself keeps its value. Shell's and Andromeda's own transient
  notices (`Main.notify`, Undo, the sharing summary) act like Android toasts and still go away with their banner.
- The taskbar dot counts a transient app notification too, because it is now in the list.
- The login screen is unchanged; the lock screen shows no banners.

### Checks
- Host test: with the activity flag false at show time the timer runs on the full budget; the user-active callback
  changes nothing; a cleared timer expires; an app's transient notification survives its banner and a Shell one doesn't.
- Probe `bannerReplay` sends no fake activity. With Mutter reporting more than 1100 ms idle, a banner is still up at
  4.5 s and gone by 6 s, and the idle time proves there was no input. The same with the pointer resting under it.

## *Rev (2026-12-13) c* Notifications stay until cleared, like Googlebook (user request)
User: "The notifications should work like Android where they remain in the list until cleared away", then "Just follow
what Googlebook does". Values from android-17.0.0_r2 `NotificationManagerService`: `MAX_PACKAGE_NOTIFICATIONS` 50,
`NOTIFICATION_TTL` 3 days, and cancellation on force stop, disable and uninstall but not when the process ends.
Stock GNOME deletes the oldest of more than 10 per app, and all of an app's freedesktop notifications when it exits.

New always-on feature `notification-retention` (`features/notificationRetention.js`, pure parts in
`lib/notificationRetention.js`), modes `['user', 'unlock-dialog']`, no key and no row. It is registered before every
feature that wraps `addNotification` or `NotifyAsync` (`screen-capture`, `notifications`, low-space action), so their
wrappers sit on top of ours. Andromeda writes nothing to disk; stock already saves GTK notifications.

### Limit
- 50 per source. `MessageTray.Source.prototype.addNotification` is replaced by stock's body, whose loop removes the
  oldest with `EXPIRED`, with 50 in place of 10. Android refuses number 51 instead; the user chose to drop the oldest
  (2026-12-13), because Linux chat apps post one notification per message and a refusal would silence new ones.
- The oldest one that is neither CRITICAL nor resident goes. If there is none, nothing is removed.
- An update or same-ID replacement never removes another notification. Phone Link has no limit here: one source holds
  every phone app, and the phone already applies Android's limit per app.

### App notifications marked transient
- The `_hideNotificationCompleted()` rule from Rev b moves here from `features/notificationBanner.js`. It then also
  holds when the session locks, when a banner is hiding while the notifications feature turns off, and with
  `notifications-enabled` off, so the taskbar dot never counts one that stock is about to delete.

### After the app exits
- `FdoNotificationDaemonSource.prototype._onNameVanished` no longer destroys the source.
- The sender of each freedesktop notification is known while `NotifyAsync` runs (hint `x-shell-sender`). Each sender
  with listed notifications has one bus-name watch, dropped with its last notification.
- When a sender vanishes, its notifications stay, except resident ones, which go away like an Android ongoing
  notification. An app that withdraws its own notifications still removes them. Ones an app marked transient stay too
  (user, 2026-12-13): a battery or disk warning must not be missed while away.
- A freedesktop action is a signal to the sender, so it can't reach an app that has exited. The buttons are removed from
  the kept card, and clicking the card opens the app and clears the card. GTK notifications are unchanged: their
  buttons start the app through D-Bus activation.
- Clicking a live non-resident freedesktop card without a default action opens the app and clears only the clicked
  card (user decision, 2026-12-13, confirmed through the coordinator; stock clears the app's whole group). A resident
  card stays, like an Android ongoing notification.
- Opening uses `Shell.App.activate()`, so an app that is running again gets its window raised, not a second copy.
  With no app to open (`notify-send`), a click just clears the notification, as today.
- The app starts again: its new notifications join the same group. An update of a kept ID, from any process, gets its
  new buttons and click action, and the kept-card behavior ends. If a desktop file update replaces the app object,
  new notifications still join the same group and clicking a kept card opens the current app.

### Three days
- A notification expires 3 days after its last update, by its wall-clock `datetime`, so time asleep counts and GTK
  ones keep their age across a sign-in. It is destroyed with `EXPIRED`, which never dismisses it on the phone.
- One one-shot timer. An add or timestamp change arms it when needed or moves it to an earlier deadline. Removing a
  card leaves the timer alone. Enable, timer expiry, resume (`prepare-for-sleep`) and closing the list trigger a pass
  that clears overdue cards and finds the next deadline. No polling.
- Nothing expires while the notification list is open, including when the stock date menu holds the list.

### Uninstall and disable
- Uninstalling an app through Andromeda removes its notifications.
- `disable()` restores the stock methods, removes the timer and retention's watches, and destroys kept cards whose
  source has an associated app. App-less cards such as `notify-send` stay, as they do in stock GNOME. Locking and
  unlocking keeps the feature on and loses nothing.

### Known limits
- Freedesktop sources that already existed when retention turned on keep stock's exit watch because stock does not
  record their sender.
- At sign-in, stock reloads only the 10 newest saved GTK notifications per app before extensions start. Android
  keeps none across a restart. Kept as it is (user decision, 2026-12-13, confirmed through the coordinator).

### Checks
- Host test: number 51 removes the oldest ordinary one; CRITICAL, resident and Phone Link; update at the limit; sender
  exit for normal, resident and replaced ones; watch count back to zero; earliest expiry, re-arm, resume, list open;
  live card click; disable with and without an app; a late wrapper restore across disable and re-enable.
- Probe: a private D-Bus client posts and exits; its card stays, has no buttons, and a click opens the app. Same app
  again: one group. Clicking a live card without actions leaves the other cards in that group. Lock and unlock keeps all.
- `notificationPerformance` with 50 cards with images from one app, before and after: time to open the list, frame
  times while scrolling, Shell memory after expiry. If opening gets noticeably slower than with 10, the list builds
  hidden cards later; that is part of this Rev, not a follow-up.

### Results (2026-12-13, 2560x1600 at 1.667, quiet laptop)
- Reopening with cards that arrived while the list was closed: 10 cards 30 ms, 50 cards 31 and 36 ms. Expanding the group:
  20 ms and 50 to 77 ms. Scrolling 50 cards: 16 to 17 ms per frame, longest 29 ms. Building hidden cards later isn't needed.
- Opening in the same frame as a burst of cards varies a lot and is not a matter of count: 50 cards took 40 ms to 1.2 s
  and 10 cards 45 ms to 3.5 s over three runs; release-42 takes 1.4 to 2.7 s with 10. Left as a known case.
- Shell memory returned to within 2.4 MB of the start after 50 image cards expired.
- Graphics memory (`drm-total-gtt`, which VmRSS leaves out), six collapse and expand rounds without a garbage collection:
  10 cards grow from 291 to 904 MB (release-42: 257 to 737 MB), 50 cards from 355 to 407 MB. So the growth is older than
  this Rev and doesn't come from keeping 50. With a collection after every round it stays between 230 and 432 MB.
  Cause and fix: the popup shadow kept a texture for every tray size (spec 23, `lib/softShadow.js`). With that fix the same
  rounds end at 315 and 325 MB with 10 cards and 307 and 343 MB with 50.

## *Rev (2026-12-13) e* The empty tray says why it is empty, like Googlebook (user request)
The user asked how Googlebook shows an empty notification panel and approved the mockup on 2026-12-13. Until now the tray kept stock's large bell and "No Notifications".

Source: the Googlebook's `EmptyShadeContentImpl.kt`, `EmptyNotificationShade.kt` and `EmptyShadeViewModelImpl`: icon 32,
16 below it, padding 16 x 32, text `titleMediumEmphasized` centered, icon and text both onSurface, fade in and out.

- **Content.** Two states, chosen by `show-banners` as the bell is:
  - nothing new: `icons/trophy-symbolic.svg` (our own drawing) and `You're all caught up`
  - Do Not Disturb on: `icons/bell-off-symbolic.svg` and `Notifications paused by Do Not Disturb`

  Switching Do Not Disturb while the empty tray is open swaps icon and text in place; the tray animates to the new height
  if the text wraps differently.
- **Look.** Icon **32**, gap **16**, text 12pt weight 600, centered, wrapping instead of ellipsizing (Large Text wraps the
  Do Not Disturb sentence). Space above the icon **32**, at least 16 at the sides within the 368 content width, and
  **40** from the last text line to the top of the footer pills. Icon and text use the popup ink's main text color, in the
  dynamic, static light/dark and high contrast looks.
- **Stock actor.** Keep and restyle stock's `_placeholder` (its `visible` drives the Clear all button's). `disable()`
  restores its icon, text and label settings exactly.
- **Clear all** is hidden whenever the tray is empty. Stock shows it grayed out after sign-in until the first notification
  has come and gone. On disable, restore the button's original visibility if the placeholder emitted no visibility
  notifications while enabled.
- **Motion.** When the last card leaves an open tray, the view fades in over 200 ms ease-out. When a card arrives in an
  open empty tray it fades out over 200 ms. Stock hides the placeholder at once, so a short-lived copy with no height of its
  own does the fading; it never affects the tray's measured height. No fade while the tray opens or closes (the tray's own
  reveal covers it), and none with animations off or reduced motion. Closing the tray or `disable()` ends a running fade.
  When the bell unmaps and closes the tray, fade cleanup waits for an idle so it runs after the unmap.
- **Right-to-left.** The tray's side padding mirrors as a whole: 16 px on both sides of the cards, empty view and footer, with the
  scrollbar's gutter on the left. Before this, right-to-left cards touched the tray's right edge.
- No new setting. The footer, cards and tray height motion are otherwise unchanged.

### Checks
- Probe `emptyNotifications` at 1, 1.667, 2 and 1.667 with Large Text: both states in light and dark (`empty-notifications-*.png`);
  text, icon size, gaps above, horizontal centering (±1), text inside the content width and not ellipsized; the
  switch while open; a card arriving and leaving an open tray (fade runs, measured height matches the card's, no copy left);
  reduced motion; close during a fade; right-to-left; a short work area (nothing cut off); disable restores stock's icon and text.
