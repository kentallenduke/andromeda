# 26 Hot corners

**Status: restored (Rev 4, 2026-12-02).** Rev 1 (2026-11-17) restored it, Rev 2 (same day) moved the settings to their own Hot corners tab, Rev 3 (2026-11-18) removed it, Rev 4 brings Rev 1 + Rev 2 back. The original design and its removal note are kept for history; the latest Rev at the end is the current spec and wins where they differ.

Page "Customize corner shortcuts", intro "Choose the following areas to customize corner shortcuts", summary "Use cursors to navigate the system". Rows in order: Bottom-left, Bottom-right, Top-left, Top-right. Choices in order: None (default), Home, Recent apps, Notifications, Quick settings, Lockscreen, Peek/unpeek desktop. Note-taking is left out: it depends on an Android role. Pointer only, 50 ms debounce, fires once until the pointer leaves.

`hot-corner-{bottom-left,bottom-right,top-left,top-right}` string keys, its own "Hot Corners" prefs page, `features/hotCorners.js`, user session only. No actors or event filter while every corner is None. Home minimizes the active workspace's normal windows; Peek toggles that and restores focus. Not on a fullscreen monitor. GNOME's own top-left hot corner is left alone; the top-left row notes when both would fire.

## *Removed* (user request 2026-11-06)
The user dropped the hot corners feature on 2026-11-06. The code
(`features/hotCorners.js`), prefs page and four schema keys are gone. Kept for history.

## *Rev 1* Hot corners return, top-left opens GNOME's overview (user request 2026-11-17)
The user asked for configurable hot corners like Googlebook, with GNOME's overview as the
default top-left action.

### Googlebook behavior (2026-11-17)
- Each of the four corners has its own action, defaulting to None. Home opens the launcher.
  Overview toggles the previous overview state on all displays. Notifications and Quick settings
  toggle their panels. Lockscreen locks immediately. Peek is available in desktop mode.
  Corners activate after setup with a pointer connected and at least one action set, with a 50 ms dwell.
- Mouse and Touchpad settings has a row **Customize corner shortcuts**, with the summary
  **Use cursors to navigate the system**. The page has the intro **Choose the following areas to customize corner
  shortcuts**, a Lottie illustration, then four list rows in this order: **Bottom-left corner**,
  **Bottom-right corner**, **Top-left corner**, **Top-right corner**. Each shows its current choice
  as the summary and opens a radio dialog titled **Choose a shortcut for the top-left corner**
  (using the selected corner's name in lowercase). Choices in order: **None**, **Home**,
  **Recent apps**, **Notifications**, **Quick settings**,
  **Lockscreen**, **Note-taking**, **Peek/unpeek desktop**.

### What we build
Googlebook's settings and choices; GNOME's trigger and overview. Differences from Googlebook:
- **Top-left defaults to Overview** (GNOME's Activities overview); the other three default to None.
- **Recent apps is labeled Overview** (user request 2026-11-17); same position in the list.
- **Trigger is GNOME's pressure barrier**, not Googlebook's 50 ms dwell, for every corner: the clock and
  status area sit in the top corners, and a dwell would fire whenever the pointer is thrown at them.
- **Note-taking is left out** (it needs Android's Notes role).
- No illustration (Lottie).

### Settings
- Keys (s) in `schemas/`, with a `<choices>` list of `none, home, overview, notifications,
  quick-settings, lock, peek-desktop`: `hot-corner-top-left` (default `'overview'`),
  `hot-corner-top-right`, `hot-corner-bottom-left`, `hot-corner-bottom-right` (default `'none'`).
  Summaries: "Action for the top-left screen corner" etc. No feature on/off key: None on all four is
  off. The old keys were reset in dconf on 2026-11-06, so nothing to migrate.
- Labels, in this order: `none` None, `home` Home, `overview` Overview, `notifications`
  Notifications, `quick-settings` Quick settings, `lock` Lockscreen, `peek-desktop` Peek/unpeek desktop.
- **Placement:** the Glint page (the pointer page, `input-mouse-symbolic`; Googlebook keeps it under
  Mouse). Below the Glint group, a new untitled group with one `Adw.ActionRow` **Customize corner
  shortcuts**, subtitle **Use cursors to navigate the system**, a `go-next-symbolic` suffix,
  activatable, which pushes a subpage (`Adw.PreferencesWindow.push_subpage` with an
  `Adw.NavigationPage` titled **Customize corner shortcuts**, holding an `Adw.ToolbarView` with an
  `Adw.HeaderBar` and an `Adw.PreferencesPage`).
- **Subpage:** one `Adw.PreferencesGroup`, description **Choose the following areas to customize
  corner shortcuts**, then four `Adw.ActionRow`s in Googlebook's order (Bottom-left corner,
  Bottom-right corner, Top-left corner, Top-right corner). Each row's subtitle is its current choice's
  label, kept live from `changed::hot-corner-*` (disconnect on row destroy, like `_choice`).
- **Choice dialog** on row activation: `Adw.AlertDialog`, heading **Choose a shortcut for the
  top-left corner** (lower-case corner name per row), `extra_child` a `Gtk.ListBox`
  (`boxed-list`, selection none) of seven `Adw.ActionRow`s, each with a grouped radio
  `Gtk.CheckButton` prefix (`activatable_widget`), the current value checked. Picking a row writes the
  key and closes the dialog (Android's ListPreference behavior). One response, `cancel` **Cancel**,
  also the close response. Skip writes while `this._uninstalling`.
- **Drawer search** (spec 65): one `lib/settingsIndex.js` entry, `id: 'corner-shortcuts'`,
  `page: 'glint'`, `pageTitle: 'Glint'`, title/subtitle as the row, `kind: 'action'`, `key: null`,
  keywords `['hot corners', 'corner', 'overview', 'activities', 'mouse', 'cursor']`. Opening it
  focuses the row on the Glint page. `gjs -m tools/settings-index-test.js` must pass.

### Feature
`features/hotCorners.js`, `HotCornersFeature`, registered in `extension.js` as `hot-corners`, modes
`['user']`; `_featureKey('hot-corners')` returns `null` (always on). Restore it from commit
`596d7984` and change it as follows.
- **Owning the corners.** While enabled, Andromeda owns all four corners and GNOME's stock hot corner
  is suppressed, whatever `org.gnome.desktop.interface enable-hot-corners` says (never write that
  key). In `enable()` call `Main.layoutManager._destroyHotCorners()` and connect
  `Main.layoutManager` `hot-corners-changed` to do the same again (stock rebuilds its corners on
  monitor changes and on that key's change, then emits the signal; its `changed::` handler is bound
  at construction, so patching `_updateHotCorners` would not catch it). In `disable()` call
  `Main.layoutManager._updateHotCorners()` to give the stock corner back.
- **Trigger = GNOME's.** Import `{PressureBarrier}` from `resource:///org/gnome/shell/ui/layout.js`
  with stock's values: threshold 100 px, timeout 1000 ms, action mode
  `Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW | Shell.ActionMode.POPUP` (POPUP so a corner
  can close the menu it opened). Per configured corner per monitor, two `Meta.Barrier`s
  (`backend: global.backend`) along the corner's two outward edges, each
  `Main.layoutManager.panelBox.height` long (stock's size; logical px, no scale multiply), directions
  pointing into the monitor: top-left = vertical `x=mx`, `y..y+size`, `POSITIVE_X` + horizontal
  `y=my`, `x..x+size`, `POSITIVE_Y`; top-right = vertical at `x=mx+mw`, `NEGATIVE_X` + horizontal
  `x=mx+mw-size..mx+mw`, `POSITIVE_Y`; bottom corners mirror with `y=my+mh` and `NEGATIVE_Y`.
  Barrier `trigger` fires the corner's action.
- **Which corners:** skip a corner on a monitor if another monitor touches either of its outward edges
  at the corner (the old `neighbours` test). Skip every corner set to None; with all four None,
  create no barriers (stock stays suppressed).
- **Rebuild** on `monitors-changed`, on any `changed::hot-corner-*`, and when `panelBox` height
  changes (`notify::height`, deferred to a `Meta.LaterType.BEFORE_REDRAW` later, removed in disable).
  Destroy barriers through the stock pattern (`removeBarrier`, `barrier.destroy()`,
  `pressureBarrier.destroy()`).
- **Ripples:** one stock `Ripples` (`resource:///org/gnome/shell/ui/ripples.js`, style
  `'ripple-box'`) per built corner, pivot `(right ? 1 : 0, bottom ? 1 : 0)`, `addTo(Main.layoutManager.uiGroup)`,
  destroyed with the corner. See Rev 5 for when the ripple plays. *Rev 7 replaces the stock `Ripples` with
  `CornerRipple` (lib/cornerRipple.js), an accent bloom and ring; Rev 6's per-corner classes are gone.*
- **Firing:**
  - Ignore when `Main.sessionMode.currentMode !== 'user'`, and when the corner's monitor is
    `inFullscreen` and the overview isn't visible (stock).
  - With a popup grab (`Main.actionMode === Shell.ActionMode.POPUP`): only Notifications and
    Quick settings act, and only to close their own menu when it is the open one; everything else
    is ignored.
  - `overview`: stock `_toggleOverview`: if `Main.overview.shouldToggleByCornerOrButton()`,
    `Main.overview.toggle()` and, if `Main.overview.animationInProgress`, play the ripple at the
    corner point.
  - `home`: hide the overview if it is showing, then minimize the active workspace's normal,
    minimizable windows (Googlebook: go to the home screen).
  - `notifications`: toggle our tray (`statusArea[`${uuid}-notifications`]` when
    `notifications-enabled`), else `statusArea.dateMenu`. `quick-settings`: toggle
    `statusArea.quickSettings.menu`. Close the overview first if it is open.
  - `lock`: `SystemActions.getDefault().activateLockScreen()` when `canLockScreen`.
  - `peek-desktop`: the old peek toggle unchanged (minimize, then restore and refocus; ended by a peeked window being unminimized, a new normal or dialog window mapping, or a desk switch; focus changes alone don't end it).
- **No event filter, no corner actors, no polling**: the old Clutter actors and stage event filter go.
- **disable()**: disconnect everything, destroy barriers, pressure barriers and ripples, clear peek
  state, remove the later, restore stock hot corners.

### Probes and tests
Probes turned stock hot corners off because a new virtual pointer starts at (0,0) and fires the
corner (memory: probe-virtual-pointer-hot-corner). Our corner now does the same by default, so every
place that sets `enable-hot-corners` false in a probe must also set the extension's
`hot-corner-top-left` to `'none'` and restore it: `tools/probe/probe-ext/extension.js`,
`tools/probe/systemTray.js`, `tools/probe/recentFeatures.js`, and `tools/nested.sh --probe` where it
pins hot corners off. Probe settings are isolated; never run `gsettings` for them.

New probe step `hotCorners` (overnight run, not per change): barriers exist only for configured
corners on corner-owning monitors; `Main.layoutManager.hotCorners` stays empty while enabled even
after toggling `enable-hot-corners`, and is rebuilt after disable when that key is true; emitting
`trigger` on the top-left pressure barrier toggles the overview; on a corner set to Quick settings a
first trigger opens the menu and a second closes it; all None leaves no barriers; monitors-changed
rebuilds; disable leaves no barriers or ripple actors. At scale 1, 1.667 and 2.

Basic checks per change: `glib-compile-schemas --strict --dry-run schemas/`,
`gjs -m tools/settings-index-test.js`, the repo's lint/import checks, and a nested-shell load with no
JS errors.

## *Rev 2* Hot corners tab replaces About (user request 2026-11-17)
"Lets replace the about with hot corners. About should go in the three line menu next to the close
button in andromeda settings." About's move is spec 37 Rev 2.

- **Tab:** a new `Adw.PreferencesPage({name: 'hot-corners', title: 'Hot corners', icon_name:
  'andromeda-hot-corners-symbolic'})`, last in the switcher, in the slot About had (after Lock &
  Login). It holds what the Rev 1 subpage held, directly: one untitled group, description **Choose the
  following areas to customize corner shortcuts**, then the four corner rows in Googlebook's order,
  each opening the same choice dialog. No subpage, no header of its own.
- **Glint page:** the **Customize corner shortcuts** row and its group are removed;
  `_createCornerShortcutsPage` is folded into the new page builder.
- **Icon:** new `icons/andromeda-hot-corners-symbolic.svg`, 16×16 symbolic in the style of the other
  `andromeda-*-symbolic.svg` icons (single `#2e3436`-style fill path, no strokes the renderer can't
  recolor): a rounded screen outline with a cursor arrow pointing into its top-left corner.
- **Drawer search:** the `corner-shortcuts` index entry becomes `page: 'hot-corners'`, `pageTitle:
  'Hot corners'`, title **Hot corners**, subtitle **Customize corner shortcuts**, same keywords, still
  `kind: 'action'`, `key: null`. Opening it shows the Hot corners tab (there is no row with that
  title, so nothing is focused, which is fine).

## *Rev 3* Removed again (user request 2026-11-18)
"remove hotcorners and all code related to it."

- Gone: `features/hotCorners.js` and its `extension.js` registration, the Hot corners prefs tab and
  its choice dialog (`CORNER_ACTIONS`), the four `hot-corner-*` schema keys,
  `icons/andromeda-hot-corners-symbolic.svg`, the `corner-shortcuts` drawer-search entry, the
  `hotCorners` probe step, and every test or probe line that saves, sets or restores
  `hot-corner-top-left`.
- Kept: About stays in the header main menu (spec 37 Rev 2); prefs now has six tabs, Lock & Login
  last. Probe and nested code that turns off GNOME's own `enable-hot-corners` (the virtual pointer
  starts at (0, 0)) stays; it guards the stock corner, not ours.
- GNOME's stock hot corner is no longer suppressed: it follows
  `org.gnome.desktop.interface enable-hot-corners` again (never written by Andromeda).

## *Rev 4* Restored (user request 2026-12-02)
"Let's restore the hot corner efforts."

Rev 3 is undone: the feature, settings and tests come back exactly as Rev 1 + Rev 2 specify, ported
onto current master. Source: the reverse of commit `b4d4a38d` (`git show b4d4a38d` lists every
removed line). Where master changed the same code since 2026-11-18, master's code wins and the
hot-corner lines are re-added into it.

- **Feature:** `features/hotCorners.js` as it was at `b4d4a38d^`; `extension.js` registers
  `['hot-corners', ['hotCorners.js', 'HotCornersFeature'], ['user']]` after `cursor-shake`, and
  `'hot-corners'` joins the always-on list in `_featureKey` (returns `null`).
- **Schema:** the four `hot-corner-*` keys with their `<choices>`, defaults and summaries as before
  (top-left `'overview'`, the rest `'none'`). Nothing to migrate: dconf has no stale values that matter.
- **Prefs:** the Hot corners tab (`name: 'hot-corners'`, title **Hot corners**, icon
  `andromeda-hot-corners-symbolic`) comes back last, after Lock & Login (seven tabs). About stays in
  the header main menu (spec 37 Rev 2). `icons/andromeda-hot-corners-symbolic.svg` returns unchanged.
  The choice dialog (`CORNER_ACTIONS`, `Adw.AlertDialog`) as Rev 1/Rev 2.
- **Drawer search:** the `corner-shortcuts` entry as Rev 2 (`page: 'hot-corners'`).
- **Probes and tests:** the `hotCorners` probe step and its `coverage.json` entry return; every
  probe/nested/test place that pins `enable-hot-corners` false also sets `hot-corner-top-left` to
  `'none'` and restores it (Rev 1 list: `tools/probe/probe-ext/extension.js`,
  `tools/probe/systemTray.js`, `tools/probe/recentFeatures.js`, `tools/nested.sh`,
  `tools/desktop-test.js`), plus any probe step added since 2026-11-18 that turns stock hot corners
  off. `tools/settings-index-test.js` and `tools/web-suggestions-test.js` count the entry again.
- **Fullscreen guard (spec 24 Rev 15):** barriers paint nothing. The only actors are the stock
  ripples, which play when a corner acts. A corner on a fullscreen monitor stays ignored
  unless the overview is visible (Rev 1). No `disable_unredirect()`.
- **Side taskbar (spec 38):** corners stay at the monitor's corners whatever the taskbar position;
  barrier length stays `panelBox.height`.
- **Stock right panel barrier (added 2026-12-02 after review):** GNOME's `_rightPanelBarrier` (primary
  right edge, panel height, `NEGATIVE_X`) lies exactly on our primary top-right vertical barrier and Mutter
  gives a push to only one of them. While Andromeda owns that corner and no monitor touches the primary's
  right edge along the panel, the stock barrier blocks nothing, so the feature turns it off
  (`_destroyPanelBarrier()`, again after each stock rebuild via a later on `panelBox` `notify::allocation`)
  and gives it back (`_updatePanelBarrier()`) when the corner goes None, stops being owned, or on disable.
  Each corner keeps one PressureBarrier with its own two barriers; no private PressureBarrier state is
  touched. (Adopting the stock barrier into our PressureBarrier was tried and dropped: its swaps left stale
  hits or cleared latches, and a separate accumulator double-fired on diagonal pushes.)
- **Known limits (accepted 2026-12-02):** (a) staggered monitors where a monitor on the primary's right
  starts within the panel's height: the corner is owned but the stock barrier stays (it blocks the shared
  part), so a pure rightward push may land on the stock barrier; upward pressure still fires. (b) After a
  real panel allocation, stock's new barrier exists until our next `BEFORE_REDRAW` later (about one frame);
  pressure in that frame may be lost, delaying the trigger slightly. Stock `_updatePanelBarrier` isn't patched.

## *Rev 5* Every corner plays GNOME's ripple (user request 2026-12-07)
User: "When a hotcorner gets activated, it should play the same effect as GNOME's stock wave when putting
the cursor to the top left." Until now only Overview played the stock ripple (Rev 1).

- **When:** the corner's existing stock `Ripples` plays at the corner point
  (`corner.ripples.playAnimation(corner.x, corner.y)`) every time a trigger makes the corner act:
  - `overview`: unchanged, stock rule (only when `Main.overview.animationInProgress` after the toggle).
  - `home`: always when it fires (it hides the overview and/or minimizes; an empty desk still answers).
  - `notifications` / `quick-settings`: when the menu exists and is toggled, open or close; also when a
    trigger during a popup grab closes its own open menu.
  - `lock`: when `canLockScreen` and the lock is requested (the ripple may show briefly over the
    shield's fade-in; accepted).
  - `peek-desktop`: on both the peek and the restore.
- **No ripple** when the push is ignored: not in the `user` session mode, the corner's monitor is in
  fullscreen with the overview hidden, a popup grab that the corner doesn't close, no menu for the
  action, or locking not allowed.
- Same actor, style, pivot and timing as stock; nothing new is created. The ripple plays after the
  action call, as stock does for the overview.
- **Fullscreen guard:** unchanged. A corner on a fullscreen monitor still ignores pushes unless the
  overview is visible, so no ripple paints over a fullscreen window and no `disable_unredirect()` is
  needed.
- **Probe:** the `hotCorners` step counts `playAnimation` calls on the corner's ripples (wrap it for the
  step and restore it) and checks one play for each Quick settings trigger (open and close) and each
  peek trigger (peek and restore), with the corner point as arguments.

## *Rev 6* Each corner's ripple faces out of its own corner (user bug report 2026-12-07)
User: "the ripple effect is bugged on the bottom right, it should match the top left, as with all corners."
Cause: every corner built its `Ripples` with stock's `ripple-box` class. That class is a 52 px quarter disc drawn
for the top-left corner (`border-radius: 0 0 52px 0`, flipped only by `:rtl`). At the other corners the box is
translated to the right place but keeps that shape, so the round edge sits on the screen corner instead of facing
away from it.

- **Style:** the corners stop using `ripple-box`. Each `Ripples` gets
  `andromeda-hot-corner-ripple andromeda-hot-corner-ripple-<corner name>`. `.andromeda-hot-corner-ripple` copies
  stock's look (`background-color: rgba(255, 255, 255, 0.2)`, `box-shadow: 0 0 2px 2px rgba(255, 255, 255, 0.2)`,
  52 x 52 px). The per-corner class rounds only the corner that faces away from the screen corner, with a 52px radius:
  - top-left: bottom-right corner
  - top-right: bottom-left corner
  - bottom-left: top-right corner
  - bottom-right: top-left corner
  Corners are physical, so there's no `:rtl` rule. Stock's own Activities ripple is not touched.
- **Probe:** the `hotCorners` step checks, for every corner it builds, that each of the three ripple actors has the
  corner's class and not `ripple-box`, and that its theme node's only nonzero radius is the corner that faces away
  from the screen corner.

## *Rev 7* Andromeda ripple: an accent bloom led by a ring (user pick 2026-12-07)
User asked for mockups of the ripple in the Andromeda theme (`26-hot-corner-ripple-mockups.html`, options A–E) and
picked **E**. It replaces Rev 6's look: the hot corners stop using stock `Ripples` and Rev 6's quarter-disc classes are
removed. Stock's own Activities ripple is not touched. When it plays is unchanged (Rev 5).

- **Shape:** two 168 x 168 logical px circles centered on the corner point. Most of each is off screen, so it reads as a
  quarter at every corner, with no per-corner styles and no RTL rule.
  - **Bloom** (`.andromeda-hot-corner-bloom`): `border-radius: 84px`, a radial gradient from
    `st-transparentize(-st-accent-color, 0.5)` at the center to `st-transparentize(-st-accent-color, 1)` at the edge
    (the accent at zero alpha: plain `transparent` is transparent black and fades the bloom through gray).
  - **Ring** (`.andromeda-hot-corner-ring`): `border-radius: 84px`, `border: 2px solid
    st-transparentize(-st-accent-color, 0.15)`, no fill.
  - The accent is the Shell's `-st-accent-color` (the dynamic wallpaper accent, as on the notification badge). The Shell
    uses the same accent in light and dark style, so the ripple looks the same in both (the mockups' Light toggle shows
    the GTK tone, which the Shell doesn't use).
- **Motion** (pivot at the center, all on one play):
  | actor | delay | duration | scale | opacity | ease |
  |---|---|---|---|---|---|
  | bloom | 0 | 650 ms | 0.15 → 1 | 255 → 0 | scale: cubic-bezier(0.05, 0.7, 0.1, 1) (Material emphasized decelerate); opacity: EASE_IN_QUAD |
  | ring | 60 ms | 760 ms | 0.2 → 1.15 | 242 → 0 | same |
  The bezier goes on each `scale-x`/`scale-y` transition with `setTimelineBezier` (lib/easing.js), as desktop.js does.
  A replay while one is running restarts both from the start. The actors are hidden when idle and again when each one
  finishes.
- **Reduced motion** (`St.Settings.get().reduced_motion === St.ReducedMotion.REDUCE`, read on each play): no scaling and no
  ring. The bloom shows at scale 1 and only fades from 255 to 0 over 650 ms with EASE_IN_QUAD, then hides. With
  `enable-animations` off, ease ends at once and nothing shows, like stock.
- **Code:** `lib/cornerRipple.js` exports `CornerRipple`, with the same surface the feature uses today:
  `addTo(parent)`, `playAnimation(x, y)` (x, y = the corner point in stage px) and `destroy()`. Size and position are set
  from JS as 168 x `scale_factor`, centered on (x, y) and rounded, and the CSS holds only the look. Each play raises both
  actors to the top of the parent, ring above bloom, like stock.
- **Fullscreen:** unchanged. Nothing plays for an ignored push.
- **Own monitor only:** both circles sit in a non-reactive container that covers the corner's monitor rect (stage px,
  unscaled) with `clip_to_allocation`, so a bloom or ring never paints onto a neighboring monitor (a corner can qualify
  next to an offset monitor). The container has a persistent accessible state (AGENTS.md) and is raised on each play.
- **Lock:** the lock action plays the ripple *before* `activateLockScreen()` and touches nothing after it. Locking switches
  the session mode synchronously, which disables this user-only feature and destroys the ripple, so a play after it would
  use disposed actors (also true of Rev 5 on master). The ripple ends with the feature and is never seen on the shield.
- **Probe:** the `hotCorners` step replaces Rev 6's radius check. For every corner, it checks that the ripple has a bloom
  and a ring with their classes, hidden when idle. After a play, both are visible and centered on the corner (actor
  center within 1 px of `corner.x`, `corner.y`), and both are hidden again within 1.2 s of the play. The existing play-count checks
  and the destroy checks cover the two new actors.

## *Rev 8* A light bloom in light style (user bug report 2026-12-08)

User: "on the default andromeda wallpaper, the hot corner effect is too hard to see, as if it was in dark mode." Their
screencast on Prism Light (saturated blue-violet) shows Rev 7's half-alpha accent bloom nearly vanishing and the accent
ring reading as a thin dark line: the blue accent is close to the wallpaper's hue and darker than it.

- **Light style only** (`.andromeda-menus-light`, which `lib/unifiedMenus.js` keeps on `Main.layoutManager.uiGroup`, the
  ripple's parent, whenever the Shell is light). The bloom and ring turn into light accent-tinted versions that brighten
  the wallpaper instead of darkening it:
  - Bloom: radial gradient from `st-transparentize(st-mix(#ffffff, -st-accent-color, 80%), 0.4)` to
    `st-transparentize(st-mix(#ffffff, -st-accent-color, 80%), 1)` (`st-mix(a, b, p)` gives p of a; the end is the same
    tint at zero alpha, for the reason in Rev 7).
  - Ring: `border-color: st-transparentize(#ffffff, 0.1)`.
- Dark style keeps Rev 7's colors. Shape, size, motion, reduced motion and the probe checks are unchanged.

## *Rev 9* A lighter bloom in dark style too (user request 2026-12-08)

After Rev 8 the user asked for a lighter bloom in dark style as well. The dark style is a softer version of Rev 8's
light bloom, so it shows without glaring on the dark Prism/Ember wallpapers. Rev 7's base rules change to:
- Bloom: radial gradient from `st-transparentize(st-mix(#ffffff, -st-accent-color, 65%), 0.55)` to
  `st-transparentize(st-mix(#ffffff, -st-accent-color, 65%), 1)`.
- Ring: `border: 2px solid st-transparentize(#ffffff, 0.2)`.

Rev 8's `.andromeda-menus-light` rules still override both in light style. Shape, size, motion, reduced motion and the
probe checks are unchanged.

## *Rev 10* The pointer never sticks in a corner's stretch (found while testing spec 129, 2026-12-13)

A pointer that slid along the top or left edge into a corner's barrier and then moved away diagonally was held there, and
the corner fired by itself after 100 px. Mutter stops a motion unless every direction in it is allowed, so each barrier
now also allows both directions along itself. A push outward is blocked and counted as before.
- **Probe:** the `hotCorners` step rebuilds the corners under a pointer resting on each of those edges, then leaves diagonally.
