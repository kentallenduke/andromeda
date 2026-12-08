# 85 Taskbar notification dots

User request 2026-11-27: show a notification dot on a taskbar app icon while that app has notifications,
like Android desktop and ChromeOS, with the dot's show/hide animations.

Precedent (public sources):
- **Android Launcher3** (AOSP `packages/apps/Launcher3`; `BubbleTextView.applyDotState`,
  `frameworks/libs/systemui/iconloaderlib/.../DotRenderer.java`, `NotificationListener`): the taskbar uses
  the same dot as the home screen. The taskbar's `PopupDataProvider` walks the taskbar icons on every
  notification change, so pinned and running apps both get dots. The dot is a filled circle with no number;
  the count goes only to the accessible label ("{app} has # notifications"). It scales in and out
  (`ObjectAnimator` default: 300 ms, accelerate-decelerate), hides while the icon's popup menu is open and
  scales back in when the menu closes. Group summaries and notifications with no title and no text don't
  count. The user toggle is "Notification dot on app icon" (Secure `notification_badging`, default on).
- **ChromeOS** (Chromium `ash/shelf/shelf_app_button.cc`, `ash/shelf/shelf_controller.cc`,
  `chrome/browser/apps/app_service/app_notifications.cc`): an app has a badge while any of its
  notifications is in the message center. The dot is 14/64 of the icon width, at the top right, inset
  5/64, and has a soft shadow. The pref is `kAppNotificationBadgingEnabled`. It shows and hides with no
  animation. Focus mode turns on quiet mode (`focus_mode_controller.cc`); the shelf code we read doesn't
  check quiet mode itself.
- **Do Not Disturb and Focus** are the user's choice (2026-11-27): no dots while either is on. Android has
  the same effect as a Do Not Disturb restriction ("Hide notification dots", `SUPPRESSED_EFFECT_BADGE`).

We follow Android's geometry and animation because Andromeda's taskbar is the Googlebook one.

## Behavior

- **Which apps:** every `TaskbarAppButton`: pinned, running, in an app group and in the overflow popup.
  The overflow button itself gets no dot.
- **Which notifications count:** notifications that are in `Main.messageTray` sources and are still listed
  (not yet dismissed or withdrawn). Not counted:
  - transient notifications (`notification.isTransient`);
  - notifications whose title and body are both empty;
  - window attention sources (`source.metaWindow`, "X is ready"; spec 72 blocks them anyway);
  - sources with no app (Andromeda's own system notifications, Shell's own sources).
  Map a source to its app with `source.app`, else `source._app`, else `source._appId` looked up in
  `Shell.AppSystem` (same order as `lib/alertSounds.js`). Match taskbar buttons by app id, through the
  same identity the button uses (`currentApp(app)`), so a renamed or aliased app keeps its dot.
- **Clearing:** the dot goes away when the app's last counted notification is removed (dismissed, cleared,
  withdrawn by the app, or expired). Opening or focusing the app doesn't clear it; that's the same on
  Android and ChromeOS.
- **Do Not Disturb and Focus:** no dots while `org.gnome.desktop.notifications show-banners` is false (Do
  Not Disturb, which Focus also turns on when `focus-dnd` is set), or while a Focus session runs
  (`focus-end-time` ≠ 0, which covers Pomodoro breaks too). Every dot scales out when either turns on
  and scales back in when both are off. Notifications are still counted underneath, so nothing has to be
  recomputed.
- **Setting:** key `taskbar-notification-dots` (b, default true), row "Notification dot on app icon" in
  Preferences > Taskbar. Turning it off scales the dots out; turning it on scales them in.
- **Accessible name:** while the dot is shown, the button's accessible name is "{app} has 1 notification"
  / "{app} has N notifications" (ngettext). Otherwise it's the app name, as now.

## Look

All sizes in logical px at scale 1. They're set from JS, so multiply by `scale_factor` (AGENTS.md
"Display scale") and round to whole px.

- **Size:** diameter = round(0.228 × icon size). The taskbar icon is 40, so the dot is 9 (radius 4.5).
- **Outline:** a ring of round(0.15 × radius) = 1 px, drawn over the fill's edge (Android draws the
  stroke centered on the same radius).
- **Position:** Android centers the dot on the icon's shape at 45° toward the top right, inside icon
  bounds shrunk by 0.92 about the center. For Andromeda's circle plate, the dot's center is offset from the
  icon center by +0.325 × icon size in x and −0.325 × icon size in y (13 px for the 40 px icon). If the
  dot would go past the button's own box, clamp it inside (Android clamps to the view's clip bounds). Same
  place on the bottom and on the side taskbars.
- **Color:** the dot fill is tertiary tone 80 on a light taskbar and tertiary tone 90 on a dark one
  (Android's `notification_dot_color_light` = accent3 200 and `_dark` = accent3 100). The outline is white
  (Android's outline when icons aren't themed). Write both through `features/dynamicColor.js` next to
  the `.andromeda-taskbar-indicator` rules, with a fallback in `stylesheet.css` like the indicator's.
  Theme changes recolor existing dots.
- **Layering:** the dot is part of the icon, not the button: it moves and scales with the launch bounce,
  the icon press scale and drags, and it sits above the icon plate and its shadow. It must not change the
  button's preferred size (no negative margins; place it with the plate's layout or with translation).
- Paint the dot as a small `St.Widget` with `border-radius` and `border` (a 9 px actor: no box-shadow, no
  Cairo). ChromeOS's soft shadow is not used.

## Animation

- **Show:** scale 0 → 1 about the dot's center, 300 ms, `Clutter.AnimationMode.EASE_IN_OUT_SINE`
  (Android's accelerate-decelerate curve is −cos, which is exactly ease-in-out-sine).
- **Hide:** scale 1 → 0, same duration and curve, then hide the actor.
- A new change in the middle of an ease starts from the current scale (Android cancels the running
  animator). No ease while the button is unmapped or the taskbar is hidden: set the end state directly
  (Android animates only when `isShown()`). The same goes for the first sync after enable and for
  buttons that are created already badged.
- **Popup menu:** opening the icon's menu (right click, long press, keyboard) hides the dot at once with
  no ease (Android `setForceHideDot(true)` only invalidates). When the menu closes, the dot scales back in
  0 → 1 if the app still has a dot.
- **Drag:** while the icon is being dragged (`drag-begin` … `drag-end`), same as the menu: hidden at once,
  then scaled back in after the drop.
- Respect `org.gnome.desktop.interface enable-animations` the way the other taskbar animations do: with
  animations off, jump to the end state.

## Implementation notes

- One watcher in `TaskbarFeature` (or a small module it owns): connect `Main.messageTray`
  `source-added`/`source-removed`, and on each source `notification-added`, `notification-removed` and
  `destroy`, all with `connectObject(..., this)`. Keep a map app id → counted notification count. Coalesce
  updates to one idle per change burst, then push `hasDot` to the matching buttons. Disconnect
  everything in `disable()`.
- Buttons ask the feature for their state when they're created or `setApp()` changes their app, so new
  and rebuilt buttons pick up existing notifications.
- Pure logic (which notifications count, source → app id, the visible decision from count + pref + Do Not
  Disturb + Focus, the geometry from icon size) goes in a small lib module with a display-free test
  `tools/taskbar-dots-test.js` (picked up by `tools/run-unit-tests.sh`).
- No polling. Easing uses `actor.ease()`; remove eases (`remove_all_transitions()`) on destroy.
- Taskbar runs in the `user` session mode only; nothing changes for lock or login.
- **Probe:** add a step that puts a fake notification from a pinned app's id (a `MessageTray.Source` with
  `app` set, as the probe's other notification steps do) and checks that the button's dot is visible at
  full scale. It should then check the accessible name, Do Not Disturb (set the setting on the probe's
  memory backend, never `gsettings`) hiding it, and destroying the notification clearing it. Register the
  step and the new files in `tools/probe/coverage.json`.

## Rev 1 (2026-11-27, user: "The app badge should be bigger")

The dot was too small to notice on the dark taskbar. Raise the size ratio; everything else in "Look" stays.
- **Size:** diameter = round(**0.30** × icon size) (was 0.228). Taskbar icon 40 → **12** (was 9). Bubbles (spec 86)
  used the same `taskbarDotGeometry()` with their 36 icon → **11** (was 8); spec 86 was removed on 2026-11-27.
- **Outline:** unchanged formula, round(0.15 × radius) stays **1** px at scale 1 (2 at scale 2).
- **Position:** unchanged center offset (±0.325 × icon size) and clamp. At 40/48 the dot spans x 31–43, y 5–17;
  it stays inside the button at every scale.
- Update the geometry unit test and any probe check that expects 9 (taskbar) or 8 (bubbles).

## Rev 2 (2026-11-28, user: "For notification arrive, the taskbar app icon background should also glow in and out")

When a notification arrives for an app on the taskbar, a soft tertiary glow fades in around its icon and fades
out again, once, as the dot scales in. Neither Android nor ChromeOS has this, so the look and timings below are
ours; tune them after seeing it live.

**When it plays.** A counted notification (Behavior, "Which notifications count") is *added* for the button's app
after enable: the `notification-added` that raises the count. Not when:
- the notification is only updated in place, or replaced with the same notification object;
- notifications already exist at enable, at startup or when the button is created or rebuilt;
- dots are off or hidden for any reason: the `taskbar-notification-dots` setting, Do Not Disturb, a Focus
  session, the icon's menu open, a drag (the glow follows the dot's rules, same key, no new row);
- the app has the focused window (`global.display.focus_window`'s app is the button's app): you're already in it;
- the button is unmapped, the taskbar is hidden, or animations are off (`enable-animations` false or reduced
  motion). It isn't queued for later;
- the app is in the closed overflow popup. The overflow button gets no glow, as it gets no dot.

**Look.** A glow actor the size of the icon (40 logical px × `scale_factor`), round, with no fill, sitting in the
`IconPlate` between `_iconShadow` and the plate, hidden from pick, so it moves with the launch bounce, the press
scale and drags like the dot. Its light is a soft shadow from `lib/softShadow.js` (`addSoftShadow`; never a CSS
`box-shadow`) with two layers in the glow color: `{blur: 6, spread: 1, alpha: 0.55}` and `{blur: 2, alpha: 0.4}`
(logical px). It spreads past the 48 px button: check that no parent clips it on the bottom and side taskbars at
1, 1.667 and 2.
- **Color:** tertiary tone 70 on a light taskbar, tone 80 on a dark one, written by `features/dynamicColor.js`
  as `-glow-color` on `.andromeda-taskbar-notification-glow` next to the dot rule (fallback in `stylesheet.css`).
  The button reads it with `get_theme_node().lookup_color('-glow-color', true)` on `style-changed` and updates the
  shadow layers' color (rebuild the shadow if `lib/softShadow.js` can't change it in place).
- Opacity is the only thing that animates, so no restyle happens per frame.

**Motion.** Opacity 0 → 255 over 250 ms (`EASE_OUT_SINE`), hold 350 ms, 255 → 0 over 650 ms
(`EASE_IN_OUT_SINE`): 1.25 s in all, with the dot's 300 ms scale-in starting at the same time. Do the hold with
the second ease's `delay`, not a GLib timeout. A second arrival during a glow eases from the current opacity to 255
and then plays the same hold and fade. Opening the menu, starting a drag, Do Not Disturb or Focus turning on, or
turning the setting off ends a running glow at once (opacity 0, hidden). `remove_all_transitions()` on destroy and
in `disable()`.

**Code.** The arrival goes from the feature's notification watcher to the matching buttons as a separate call
(`button.playNotificationGlow()`), not through `syncNotificationDot`, so count resyncs never replay it. The decision
(added vs. updated, the skip list) is a pure function in the dots lib module with cases in
`tools/taskbar-dots-test.js`. Extend the probe dot step: a new notification from a pinned app that isn't focused
makes the glow's opacity non-zero within 300 ms and 0 again after 1.5 s; one sent with Do Not Disturb on doesn't.

**Rev 2 fixes.** A notification ID reused within the same source is an update while that ID is still listed or
was removed within 1000 ms. Notifications without IDs use object identity alone, and reusing the same object still
never triggers a glow. High Contrast suppresses new glows and ends a running glow immediately. Eligibility is
decided at arrival, and the coalesced dot update starts the eligible glow on the same frame as any dot scale-in.
Suppressed arrivals never replay. The probe reads the `has_clip` and `clip_to_allocation` actor properties on
GNOME 51.

**Sequencing.** Spec 91 (taskbar icon motion) is being implemented in `features/taskbar.js` by another session.
Build this after spec 91 merges, on top of it.

## Rev 3 (2026-11-28, user: "The phone link icon's button background didn't glow")

A new mirrored phone notification also makes the Phone Link pill glow, the same way an app icon glows in
Rev 2. Phone notifications come from the Phone Link app, which has no taskbar button, so Rev 2 never reached
them.

**When it plays.** Exactly when spec 91's P5 Buzz plays for that bar: the arrival that passes P5's rules
(`features/phone/notifications.js` `_watch()`: a new phone notification, not an update or re-post, not
`pair-request`, banners on, at most one per 1500 ms, glyph `phone`) and `playPhoneMotion('note')` returning
true. Glow and buzz start on the same frame. In addition, no glow when:
- High Contrast is on, animations are off (`enable-animations` false) or reduced motion is on;
- the pill's menu is open;
- the pill is unmapped or the taskbar is hidden. It isn't queued for later.
A buzz that is skipped never glows. The Phone Link panel being open doesn't stop it (the buzz plays then too).

**Look.** Same as Rev 2, on the pill's shape: a glow actor the size of the pill (48 × 40 logical px on the
bottom taskbar, 40 × 48 on a side taskbar, × `scale_factor`), `radius: 'capsule'`, hidden from pick, painted
**below** the opaque pill fill so only the halo outside the pill shows. Same soft shadow layers
(`NOTIFICATION_GLOW` in `features/taskbar.js`), same color: give it the `.andromeda-taskbar-notification-glow`
style class so the existing `-glow-color` rules in `features/dynamicColor.js` and `stylesheet.css` apply, and
read it on `style-changed` as the app glow does (share the code). The pill's size, position, hover and checked
styles don't change: the glow takes no layout space (wrap the button's child in a plain `St.Widget` with a
`Clutter.BinLayout` holding the glow and the pill, or an equivalent that keeps the stylesheet selectors
`.andromeda-taskbar-launcher:hover .andromeda-taskbar-launcher-pill` etc. matching). Check that no parent clips
the halo on the bottom and side taskbars at 1, 1.667 and 2 (read `has_clip` / `clip_to_allocation`).

**Motion.** Rev 2's timings and rules: 250 ms in (`EASE_OUT_SINE`), 350 ms hold via the second ease's `delay`,
650 ms out (`EASE_IN_OUT_SINE`); a new glow during a running one eases from the current opacity. Opening the
pill's menu, Phone Link turning off, the pill hiding, High Contrast turning on, or the bar being destroyed ends
it at once (opacity 0, hidden, `remove_all_transitions()`), also in `disable()`.

**Code.** The bar's phone-buzz entry point plays the glow next to the buzz (one call site, so the two can't
drift apart). The extra skip list is a pure function next to `taskbarNotificationGlowAllowed` in
`lib/taskbarDots.js`, with cases in `tools/taskbar-dots-test.js`.

**Checks.** Extend the buzz part of `tools/probe/taskbarIconMotion.js`: a buzz through the notifications path
makes the pill glow's opacity non-zero within 300 ms and 0 again after 1.5 s; with High Contrast on it stays 0
while the buzz still plays; the glow is the pill's size and no ancestor clips it, bottom and side, at the probe
scale.


## Rev 4 (2026-11-30): moved

The phone pill's notification fill lives in spec 39 section O (Rev 2026-11-30). The Rev 3 glow above still plays with it.

## Rev — Measure the arrival glow on a settled taskbar (2026-12-07)

At scale 2 the probe could start timing while its newly pinned button was still laying out or animating in.
The probe waits for the pin and a stage paint, then measures when the glow first has opacity and when it hides.
The 300 ms onset and 1.5 s hide deadlines are measured from the notification using the actor's signals.
The probe also records when the glow became visible, so a slow initial fade can be distinguished from a late update.

## Rev — Keep notification arrivals quiet across High Contrast changes (2026-12-07)

An arrival during High Contrast updates the dot and accessible count while the glow stays hidden.
Switching High Contrast clears queued glows and stops any glow still running.
The taskbar checks both the accessibility preference and the active Shell theme before playing a glow.
The probe adds a notification just before switching High Contrast off and watches the glow through the theme rebuild.
