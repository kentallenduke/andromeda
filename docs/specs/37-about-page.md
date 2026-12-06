# 37 — About page and galaxy easter egg

**Rev 2 (2026-11-17):** About leaves the page switcher for a main menu in the header bar; see Rev 2 at the end.

User request 2026-11-12: an About page in the preferences showing what Andromeda is, the
author and the version. Clicking the version 5 times opens a small easter egg: a spinning
galaxy drawn in the wallpaper colors (Andromeda is a spiral galaxy).

Original design; nothing from Android's or Googlebook's own version easter eggs.
Preferences only (`prefs.js`, `prefsPages.js`, new `prefsGalaxy.js`), so GTK4/Adwaita only,
no St/Clutter/Shell imports. No schema key, no shell-side change.

## Page

Last page, after Lock & Login: `Adw.PreferencesPage({name: 'about', title: 'About',
icon_name: 'help-about-symbolic'})`. `prefs.js` passes `this.metadata` into
`PreferencesPages` alongside `path` and `uuid`.

**Header group** (no title), centered vertical box, spacing 12:
- A 96×96 galaxy (`GalaxyView` from `prefsGalaxy.js`, static: no tick callback, no clicks).
  Clip the sky to a rounded rectangle with 22 px corners, like an app-icon tile.
  A quiet hint of what the version row hides.
- "Andromeda", style class `title-1`.
- Tagline, `dim-label`, centered, wraps: "An Android-style desktop for GNOME, with colors
  taken from your wallpaper."
- Body, centered, wraps, max-width-chars 50: "Andromeda restyles the top bar, Quick Settings,
  notifications, lock screen and overview, and adds a taskbar, an app drawer and a few new
  tools: Glint, Drop-in, Clipboard history and Stash."

**Details group** (title "Details"), rows in order:
- **Version**: `Adw.ActionRow`, `activatable: true`, subtitle
  `metadata['version-name'] ?? String(metadata.version)`. This is the easter egg row.
- **Author**: subtitle "Kent Duke" (a constant in `prefsPages.js`; metadata.json has no
  author field).
- **GNOME Shell**: subtitle `Config.PACKAGE_VERSION`.
- **Extension ID**: subtitle the uuid, `subtitle_selectable: true`.
- **Source code**: only when `metadata.url` is set (it isn't yet). Suffix
  `adw-external-link-symbolic`, activatable, opens the URL with `Gtk.UriLauncher`.

## Easter egg trigger

- Each activation of the Version row (click, Enter or Space) counts. If more than 1.5 s
  passed since the previous one, the count starts again at 1.
- Rev 1 (user report 2026-11-12, "the easter egg doesn't work"): GtkListBox activates a row only on
  `n_press == 1`, so fast clicks never reached 5. A `Gtk.GestureClick` on the row also counts every
  press with `n_press > 1`; the first press still counts through `activated`.
- 3rd activation: toast "Something's out there…". 4th: "One more…". Dismiss the previous
  toast before adding a new one; `timeout: 1`. Add toasts through the preferences window
  (`row.get_root().add_toast`), and skip the toast quietly if the root has no `add_toast`.
- 5th: reset the count and present the galaxy dialog. Activations while the dialog is open
  do nothing (it is modal anyway).

## Galaxy dialog

`Adw.Dialog` (libadwaita 1.5+; we have 1.10), `content_width 520`, `content_height 520`,
title "Andromeda", presented on the version row. `Adw.ToolbarView` with
`extend_content_to_top_edge: true` and an `Adw.HeaderBar` (`top_bar_style` FLAT, class `osd`
so the close button reads on the sky), content a `Gtk.Overlay`: the animated `GalaxyView` filling it, and a caption at the bottom (margin 16,
centered, `caption` + `dim-label` style, white-ish so it reads on the dark sky):
"You found Andromeda · 2.5 million light-years from home".
Use class `andromeda-galaxy-caption` and a display-wide CSS provider added once per process
for the caption color, like the tag helper in `prefsPages.js`.

The sky is always dark (`#06070d`), in light and dark style alike; a galaxy on a light page
looks wrong. Round the canvas to the dialog's corners by leaving the dialog to clip it
(Adw.Dialog already clips its content).

### `prefsGalaxy.js`

Exports `GalaxyView`, a `GObject.registerClass` subclass of `Gtk.DrawingArea` with
`{animated: boolean}` at construction. Drawing with Cairo via `set_draw_func`.

**Stars** (generated once per view, seeded PRNG so the shape is the same every time, e.g.
mulberry32 with a fixed seed; never `Math.random` for the layout — see the dynamic-color
seed fix):
- 1000 stars for the animated view, 220 for the 96 px one.
- 18% in the core bulge: radius from a gaussian, sigma 0.12 R.
- The rest on two logarithmic spiral arms: `r = R * (0.08 + 0.92 * u)` (u uniform 0–1),
  `θ = arm·π + 3.2·ln(1 + 4r/R) + gaussian(0, 0.28·(1 − 0.5 r/R))`.
- Each star: size 0.6–2.2 px (core and the brightest 5% larger), base alpha 0.35–1,
  twinkle phase and rate (0.6–1.6 Hz) for the animated view.
- The disc is seen at an angle like M31: y scaled by 0.45, the whole disc rotated −28°.
  `R` = 0.46 × min(width, height).

**Colors**, read when the view is realized and on `notify::dark` and `notify::accent-color-rgba` of
`Adw.StyleManager.get_default()`:
- `accent`: add style class `accent` to `GalaxyView` itself and read its `get_color()` — that is
  libadwaita's `--accent-color`, which Andromeda's dynamic color sets from the wallpaper.
  Fall back to `Adw.StyleManager.get_default().get_accent_color_rgba()` when alpha is 0.
- Core stars mix accent 75% toward white; arm stars at r/R > 0.5 use accent; the rest mix
  between the two. 15% of arm stars take a second tone: accent hue rotated +40° (HSV),
  so the arms aren't one flat color.
- A soft elliptical core glow under the stars: translate to the center, rotate −28° and
  scale y by 0.55. Use an accent-toward-white radial gradient of radius 0.6 R with
  (offset, alpha) stops (0, 0.45), (0.2, 0.25), (0.5, 0.08), (1, 0), all multiplied by
  entrance progress. Save and restore the Cairo context around the glow.

**Animation** (animated view only, `add_tick_callback`, time from the frame clock):
- Differential rotation: angular speed `ω(r) = 2π / (60 s · (0.4 + r/R))`, so the core turns
  faster than the rim.
- Entrance: over 1200 ms every star grows from the center to its orbit radius, alpha 0 → base,
  eased with cubic-bezier(0.05, 0.7, 0.1, 1) (M3 emphasized decelerate; use `cubicBezier` from
  `lib/easing.js`; it only imports Graphene, which is fine in preferences).
- Twinkle: alpha × (0.75 + 0.25·sin(phase + t·rate·2π)).
- Click (`Gtk.GestureClick`, primary button): a supernova. Every star gets pushed away from
  the click point, displacement `d = 90 px · e^(−dist/180 px)`, which then springs back over
  1400 ms (critically damped: `d · (1 + k·t)·e^(−k·t)`, k = 6/s). A new click while one runs
  adds to the current displacement instead of jumping.
- Reduced motion: if `Gtk.Settings.get_default().gtk_enable_animations` is false, draw one
  static frame (entrance finished, no twinkle), no tick callback, clicks do nothing.

**Cleanup:** remove the tick callback in `vfunc_unrealize` (and before adding a new one);
disconnect both StyleManager notifications and the animation settings notification there.
The dialog's `closed` signal drops its references. No GLib sources. The tick callback stops
when the widget unmaps, so a closed dialog costs nothing. Don't rely on `destroy` for cleanup
(see the Gtk.Window note in AGENTS.md).

**Cost:** 1000 small filled rectangles (or `arc` for stars ≥ 1.5 px) per frame on a 520 px
canvas is a few ms of Cairo; that's fine for a dialog. Don't cache a surface per frame.

## Checks

- Headless prefs check (see the "Simpler preferences" note in this README): build
  `PreferencesPages` with `GSETTINGS_BACKEND=memory` and the schema compiled into a temp dir,
  stubbing `_createMagicPointerGroup` and the `Config` import if needed. The About page
  exists, is last, has the four rows, and five `activate()` calls on the Version row within
  1.5 s present an `Adw.Dialog` (in a test window).
- A tiny `tools/galaxy-test.js` (gjs -m): the seeded layout gives the same first five stars
  twice; every star lies within 1.1 R of the center after the tilt; core fraction ≈ 18%.
- `tools/lint.sh` clean.
- No probe needed (preferences only).

## *Rev 2* About moves to the main menu (user request 2026-11-17)
"About should go in the three line menu next to the close button in andromeda settings." The Hot
corners tab takes About's slot in the switcher (spec 26 Rev 2).

- **Main menu:** a `Gtk.MenuButton` with `icon_name: 'open-menu-symbolic'`, tooltip "Main Menu"
  (GNOME's primary-menu convention), packed at the end of the preferences window's header bar, so it
  sits just left of the close button. `Adw.PreferencesWindow` doesn't expose its header bar: find the
  `Adw.HeaderBar` that contains the search toggle (the same widget walk `prefs.js` already uses in
  `findSearchWidgets`) and `pack_end` the button. If no header bar is found, skip the menu quietly.
- **Menu:** a `Gio.Menu` with one item, **About Andromeda**, on a window action `win.about`
  (`Gio.SimpleAction` added to the window). The button stays visible on every tab and hides when the
  window shows a subpage (GNOME shows the subpage's own header bar there anyway).
- **About:** the action pushes the existing About content as a subpage:
  `window.push_subpage(Adw.NavigationPage({title: 'About', child: toolbar}))`, where `toolbar` is an
  `Adw.ToolbarView` with an `Adw.HeaderBar` and the About `Adw.PreferencesPage` built exactly as before
  (galaxy header, Details rows, version easter egg, toasts through `row.get_root().add_toast`). Build a
  fresh page on each activation. If the About subpage is already showing, do nothing.
- **Drawer search:** the `version`, `gnome-shell-version` and `extension-id` index entries keep
  `page: 'about'`. `prefs.js` `showRequestedPage` treats `about` specially: it pushes the About
  subpage (unless it is already showing) and walks that subpage for the row to focus, instead of
  `set_visible_page_name`. The window's own search no longer covers the About rows; that's fine.
- The easter egg works as before from the subpage: five fast Version activations show the galaxy.

## *Rev 3* Beta label (user request 2026-11-22)
"Add beta tags to andromeda … also a label in the first-setup and about andromeda." Andromeda is now a beta:
a version name, a git tag (Claude adds it after the merge; not part of this commit) and a `Beta` pill in two places.

- **metadata.json:** add `"version-name": "1.0 Beta"` after `"version"` (GNOME shows it in Extensions; EGO's rule is
  1-16 chars of letters, digits, spaces and dots). `version` stays 1. The About Version row already shows
  `version-name`, so it reads "1.0 Beta" with no code change there.
- **About:** the header's "Andromeda" `title-1` label sits in a horizontal `Gtk.Box` (spacing 8, `halign` CENTER)
  with `tag('Beta')` after it (the existing accent-pill helper in `prefsPages.js`, `valign` CENTER). Nothing else in
  the header moves. The pill's text comes from a constant `RELEASE_TAG = 'Beta'` in `prefsPages.js`, so the next
  release only changes the constant and metadata.
- **First-run setup, Welcome page only** (spec 29 Rev 8 "Welcome"): a `Beta` pill to the right of the 44 px icon
  circle, 12 px gap, vertically centered on the circle. The icon and pill share one horizontal `St.BoxLayout`
  (persistent Atk state, AGENTS.md); other feature pages keep the bare icon. Pill: `St.Label` with style class
  `andromeda-setup-beta`, CSS `padding: 3px 10px; border-radius: 999px; font-size: 9.75pt; font-weight: bold;
  background-color: -st-accent-color; color: -st-accent-fg-color;` (same accent pair as the icon circle, so it
  follows the wallpaper and works in light and dark). Its height comes from the label (Large Text grows it). The
  `Beta` text comes from one exported constant in `setup/setupDialog.js` (`RELEASE_TAG`), no metadata read in the
  dialog. Accessible: the pill's label is read as-is; nothing else to add.
- No schema key, no prefs row, no change to other setup pages, the gate, the top-bar setup pill or the notification.

### Checks
- `tools/settings-index-test.js` (or the About check it has): the About header contains a label `Beta` with class
  `andromeda-tag`.
- `tools/setup-test.js`: the Welcome page shows an `andromeda-setup-beta` label reading `Beta`; the Glint page has none.
- `tools/run-unit-tests.sh && tools/lint.sh`. Probe: `tools/probe/select.sh <base> --run` (setup dialog shots at
  1, 1.667 and 2 if select picks them).

## *Rev 4* 1.0 Beta 2 (user request 2026-11-29)

- **metadata.json:** `"version": 2`, `"version-name": "1.0 Beta 2"`. About › Version, the updater rows and install.sh
  read `version-name`, so they show "1.0 Beta 2" with no code change. The `Beta` pills (`RELEASE_TAG`) stay as they are.
- Git tag `v1.0-beta2` on the stable commit that carries this change.
- **Test:** `tools/settings-index-test.js` expects the Version row subtitle `1.0 Beta 2`.

## *Rev 5* 1.0 Beta 3 (user request 2026-11-29)

- **metadata.json:** `"version": 3`, `"version-name": "1.0 Beta 3"`, set after the 11-30 full sweep and its fixes. About ›
  Version, the updater rows and install.sh read `version-name`, so they show "1.0 Beta 3" with no code change. The `Beta`
  pills (`RELEASE_TAG`) stay as they are.
- Git tag `v1.0-beta3` on the stable commit that carries this change.
- **Test:** `tools/settings-index-test.js` expects the Version row subtitle `1.0 Beta 3`.

## *Rev 6* 1.0 Beta 3.1 (user request 2026-11-30; first tagged v1.0-beta3.0.1, renamed the same day)

- **metadata.json:** `"version": 4`, `"version-name": "1.0 Beta 3.1"`, a fix release on top of Beta 3 (specs 10 drawer scrim
  fillets, 12 Rev 62, 20 Rev 6-7, 39 O, 40 Rev 6, 42 Rev 4, 58 Rev 15, 60 3C-8 Rev 7, 93 Rev 5, 100 Rev 2, 101 Rev 3). About › Version, the updater rows and install.sh read
  `version-name`, so they show "1.0 Beta 3.1" with no code change. The `Beta` pills (`RELEASE_TAG`) stay as they are.
- Git tag `v1.0-beta3.1` on the stable commit that carries this change.
- **Test:** `tools/settings-index-test.js` expects the Version row subtitle `1.0 Beta 3.1`.

## *Rev 7* 1.0 Beta 4 (user request 2026-11-30)

- **metadata.json:** `"version": 5`, `"version-name": "1.0 Beta 4"`, a feature release on top of Beta 3.1 (specs 07 Rev 34
  A-G, 08 "Nothing to paste", 10 "Your own order", 19 Settings icon, 20 Rev 8-9, 38 Rev 4, 77 Rev 2, 93 Rev 6, 101 Rev 4,
  102 Rev 1-2, 103 dictation (Experimental), 104, 105, 106). About › Version, the updater rows and install.sh read
  `version-name`, so they show "1.0 Beta 4" with no code change. The `Beta` pills (`RELEASE_TAG`) stay as they are.
- Git tag `v1.0-beta4` on the stable commit that carries this change.
- **Test:** `tools/settings-index-test.js` expects the Version row subtitle `1.0 Beta 4`.

## *Rev 8* 1.0 Beta 4.1 (user request 2026-12-01)

- **metadata.json:** `"version": 6`, `"version-name": "1.0 Beta 4.1"`, fixes and small features on top of Beta 4 (specs
  07 Rev 35, 10 sort menu option A, 19 Rev 14 + 14d, 20 Rev 8b and Rev 10, 38 Rev 5-6, 82 Rev 7, 98 Rev 3 + 100 Rev 2,
  102 Rev 3, 104 Rev 2, and the greeter tests never writing the real per-user login folder). About › Version, the
  updater rows and install.sh read `version-name`, so they show "1.0 Beta 4.1" with no code change. The `Beta` pills
  (`RELEASE_TAG`) stay as they are.
- Git tag `v1.0-beta4.1` on the stable commit that carries this change.
- **Test:** `tools/settings-index-test.js` expects the Version row subtitle `1.0 Beta 4.1`.

## *Rev 9* 1.0 Beta 4.1.1 (user request 2026-12-01)

- **metadata.json:** `"version": 7`, `"version-name": "1.0 Beta 4.1.1"`, fixes on top of Beta 4.1 (specs 07 Rev 36-37,
  74 Rev 12, 95 "After you log out" version name, 100 Rev 3, and the Clipboard, Notifications and Focus menus centered
  under their button). About › Version, the updater rows and install.sh read `version-name`, so they show
  "1.0 Beta 4.1.1" with no code change. The `Beta` pills (`RELEASE_TAG`) stay as they are.
- Git tag `v1.0-beta4.1.1` on the stable commit that carries this change.
- **Test:** `tools/settings-index-test.js` expects the Version row subtitle `1.0 Beta 4.1.1`.

## *Rev 10* 1.0 Beta 4.1.2 (user request 2026-12-01)

- **metadata.json:** `"version": 8`, `"version-name": "1.0 Beta 4.1.2"`, on top of Beta 4.1.1: Swoop Share Spiral icon
  (specs 59, 74, 90 Rev 3), 07 Rev 38 (login menus take the shown user's colors), 74 Rev 13 A-D (Files Columns: cut
  icon, actions follow the clicked column, PDF pages, stock open and selection actions), 87 Rev 2 (Stash downloads for
  Firefox Flatpak and more browsers), 93 Rev 7 (stock Prism & Ember wallpaper on a first install), and the greeter no
  longer importing Clipboard or Media. About › Version, the updater rows and install.sh read `version-name`. The `Beta`
  pills (`RELEASE_TAG`) stay as they are.
- Git tag `v1.0-beta4.1.2` on the stable commit that carries this change.
- **Test:** `tools/settings-index-test.js` expects the Version row subtitle `1.0 Beta 4.1.2`.

## *Rev 11* 1.0 Beta 4.1.3 (user request 2026-12-01)

- **metadata.json:** `"version": 9`, `"version-name": "1.0 Beta 4.1.3"`: the Beta 4.1.2 follow-ups (07 Rev 34 C/G scene picks
  inside the main-thread budget, probe planner runs the greeter module check, Files Columns Properties race and dock
  check, 81 DST-correct stock slideshow, 20 fewer Shell restyles per wallpaper change, 19 Rev 14e Settings/About icons
  untint at once) plus 19 Rev 15 (Sheets glyph), 95 Rev 2-3 (updater Check Now while pending, Branch → Dev fallback),
  87 Rev 3 (Stash for Flathub browsers and Chrome), and the GnomeWallClock crash fix. The `Beta` pills stay.
- Git tag `v1.0-beta4.1.3` on the stable commit that carries this change.
- **Test:** `tools/settings-index-test.js` expects the Version row subtitle `1.0 Beta 4.1.3`.

## *Rev 12* 1.0 Beta 4.1.4 (user request 2026-12-01)

- **metadata.json:** `"version": 10`, `"version-name": "1.0 Beta 4.1.4"`: 78 Rev 4-5 (app uninstall banners add no
  chime to the trash sound; a failed uninstall plays the error sound), 82 Rev 8 (Chrome GTK 3 window buttons at 20 px,
  restore glyph kept while pressed), 102 Rev 4 (desktop icon plates on whole physical pixels) and 87 Rev 4 (a Meson
  install keeps an existing Firefox policy and ninja uninstall leaves it). The `Beta` pills stay.
- Git tag `v1.0-beta4.1.4` on the stable commit that carries this change.
- **Test:** `tools/settings-index-test.js` expects the Version row subtitle `1.0 Beta 4.1.4`.

## *Rev 13* 1.0 Beta 4.1.5 (user request 2026-12-01)

- **metadata.json:** `"version": 11`, `"version-name": "1.0 Beta 4.1.5"`: 58 Rev 16 (emptying the Trash from
  Andromeda's Trash menu plays the trash sound) and 58 Rev 17 (the volume-change tap 17 dB louder). The `Beta` pills stay.
- Git tag `v1.0-beta4.1.5` on the stable commit that carries this change.
- **Test:** `tools/settings-index-test.js` expects the Version row subtitle `1.0 Beta 4.1.5`.

## *Rev 14* 1.0 Beta 4.1.6 (user request 2026-12-01)

- **metadata.json:** `"version": 12`, `"version-name": "1.0 Beta 4.1.6"`: 24 Rev 26 (taskbar edge and gap targets), 24 Rev 27
  (the taskbar app name label morphs between neighbors), 04 Rev 4 (Sound settings over fullscreen opens Quick Settings top
  right) with the 102 Rev 4 never-allocated icon follow-up, and the Andromeda cursors' stronger drop shadow
  (`cursors/build.py`). The `Beta` pills stay.
- Git tag `v1.0-beta4.1.6` on the stable commit that carries this change; GitHub release "Andromeda 1.0 Beta 4.1.6".
- **Test:** `tools/settings-index-test.js` expects the Version row subtitle `1.0 Beta 4.1.6`.

## *Rev 15* 1.0 Beta 4.2 (user request 2026-12-02)

- **metadata.json:** `"version": 13`, `"version-name": "1.0 Beta 4.2"`: the unreleased 4.1.7 work (38 Rev 7 lock screen top bar
  with a side taskbar, 24 Rev 28 Launcher tooltip, 19 Rev 16 Settings icon colors, 38 Rev 8 side drawer beside the launcher),
  38 Rev 9 (side taskbar launcher in the screen corner), 26 Rev 4 (hot corners restored), and the fixes from the 4.2 full sweep:
  38 Rev 10 (lock shield back below the top bar) and spec 20's reduced-motion hold during the GTK 4 CSS reload, plus probe fixes.
  The `Beta` pills stay.
- Git tag `v1.0-beta4.2` on the stable commit that carries this change.
- **Test:** `tools/settings-index-test.js` expects the Version row subtitle `1.0 Beta 4.2`.

## *Rev 16* 1.0 Beta 4.2.1 (user request 2026-12-02)

- **metadata.json:** `"version": 14`, `"version-name": "1.0 Beta 4.2.1"`: the 4.2 sweep follow-ups, all in the probe (12 Rev 63
  overview open checks skipped timeline frames instead of a 0.15 progress bound; drawer menu reveal wait; QS details settle;
  live lock screen app lookup; two-monitor session-exit and banner checks; themed icon mask timing; wallpaper heartbeat after GC).
  No product change. The `Beta` pills stay.
- Git tag `v1.0-beta4.2.1` on the stable commit that carries this change; GitHub release "Andromeda 1.0 Beta 4.2.1".
- **Test:** `tools/settings-index-test.js` expects the Version row subtitle `1.0 Beta 4.2.1`.

## *Rev 17* 1.0 Beta 4.2.2 (user request 2026-12-03)

- **metadata.json:** `"version": 15`, `"version-name": "1.0 Beta 4.2.2"`: 20 Rev 11 (wallpapers whose color falls in the
  yellow-green hue range no longer paint light windows, the taskbar and other light surfaces bright yellow). The `Beta` pills stay.
- Git tag `v1.0-beta4.2.2` on the stable commit that carries this change; GitHub release "Andromeda 1.0 Beta 4.2.2".
- **Test:** `tools/settings-index-test.js` expects the Version row subtitle `1.0 Beta 4.2.2`.

## *Rev 18* 1.0 Beta 5 (user request 2026-12-03)

- **metadata.json:** `"version": 16`, `"version-name": "1.0 Beta 5"`: 05 Rev 6 + 7 (Googlebook 24 dp top bar edge padding
  restored), 103 Rev 2 (Dictate from Drop-in), 108 (taskbar desk switcher pill, Desktop N names, 28-char cap, placement
  setting), 12 Rev 64 (Overview Clear all removed), probe follow-ups. The `Beta` pills stay.
- Git tag `v1.0-beta5` on the stable commit that carries this change; GitHub release "Andromeda 1.0 Beta 5".
- **Test:** `tools/settings-index-test.js` expects the Version row subtitle `1.0 Beta 5`.

## *Rev 19* 1.0 Beta 5.0.1 (user request 2026-12-04)

- **metadata.json:** `"version": 17`, `"version-name": "1.0 Beta 5.0.1"`: 108 Rev 1 (taskbar menu toggles "Always show
  virtual desks" and "Show virtual desk name", off by default; desk menu uses the Phone Link popup motion; 8 dp gap from
  the taskbar for the app drawer, Phone Link panel and desk menu), 109 (top bar tooltips), 90 Rev 4 (Material ethernet
  icon), 60 Nearby chip Rev 2 ("Visible for 10 min" opens Swoop Share settings), 42 Rev 5 (desk sheets: 8 dp name gap
  after the ring, 16 dp padding on all sides, OSD and desk menus), 12 Rev 65 (leaving the overview into another desk
  moves as one piece), probe flake fixes. The `Beta` pills stay.
- Git tag `v1.0-beta5.0.1` on the stable commit that carries this change; GitHub release "Andromeda 1.0 Beta 5.0.1".
- **Test:** `tools/settings-index-test.js` expects the Version row subtitle `1.0 Beta 5.0.1`.

## *Rev 20* 1.0 Beta 5.0.2 (user request 2026-12-05)

- **metadata.json:** `"version": 18`, `"version-name": "1.0 Beta 5.0.2"`: 29 Rev 11 (setup restores Swoop Share fast
  transfers after Uninstall on a packaged install), 29 Rev 12 (a first install ends with Restart now and Later; Restart
  now goes through GNOME's restart dialog), 95 Rev 4 (the updater counts the same git tree as up to date), 97 Rev 6
  (the Balanced scale rocks harder), 10 ("Your own order" dims and says "Drag apps to arrange them" while off), 108 Rev 2
  (the taskbar right-click menu grows to its longest label). The `Beta` pills stay.
- Git tag `v1.0-beta5.0.2` on the stable commit that carries this change; GitHub release "Andromeda 1.0 Beta 5.0.2".
- **Test:** `tools/settings-index-test.js` expects the Version row subtitle `1.0 Beta 5.0.2`.

## *Rev 21* 1.0 Beta 5.0.3 (user request 2026-12-06)

- **metadata.json:** `"version": 19`, `"version-name": "1.0 Beta 5.0.3"`: 93 Rev 8 (a successful install ends with
  "Log out and log back in to enable Andromeda."). The `Beta` pills stay.
- Git tag `v1.0-beta5.0.3` on the stable commit that carries this change; GitHub release "Andromeda 1.0 Beta 5.0.3".
- **Test:** `tools/settings-index-test.js` expects the Version row subtitle `1.0 Beta 5.0.3`.

## *Rev 22* 1.0 Beta 6 (user request 2026-12-06; first cut as 1.0 Beta 5.1, renamed before release)

- **metadata.json:** `"version": 20`, `"version-name": "1.0 Beta 6"`: 28 Rev 3 (uninstall progress window), 21 Rev 3
  (keyboard quarters; Super+Down on a half now goes to the bottom quarter), 109 Rev 2 (top bar tooltip colors), 03 Rev
  (tray and banners 24 dp from the right edge), 29 Rev 13-15 (setup illustrations, Dictation page, Glint icon), 112
  (Keyboard shortcuts page), 31 Rev 43 (home screen apps keep a launcher file in ~/Desktop), 113 (Tips app and
  contextual nudges). The `Beta` pills stay.
- **lib/whatsNew.js:** the Beta 6 release date is `December 6, 2026`.
- Git tag `v1.0-beta6` on the stable commit that carries this change; GitHub release "Andromeda 1.0 Beta 6".
- **Test:** `tools/settings-index-test.js` expects the Version row subtitle `1.0 Beta 6`.

## *Rev 23* 1.0 Beta 7 (user request 2026-12-06)

- **metadata.json:** `"version": 21`, `"version-name": "1.0 Beta 7"`: 114 (Andromeda Settings, its own GTK 4 app with a
  sidebar and one search), 115 (lock screen clock styles: faces, color and size on the Lock & Login page). The `Beta`
  pills stay.
- **lib/whatsNew.js:** a `1.0 Beta 7` release dated `December 6, 2026` with two items, "Andromeda Settings is its own
  app" (icon `andromeda-settings-symbolic`) and "Lock screen clock styles" (icon `andromeda-lock-symbolic`).
- Git tag `v1.0-beta7` on the stable commit that carries this change; GitHub release "Andromeda 1.0 Beta 7".
- **Test:** `tools/settings-index-test.js` expects the Version row subtitle `1.0 Beta 7`; `tools/tips-model-test.js`
  expects the newest short release name `Beta 7`.

## *Rev 24* 1.0 Beta 7.0.1 (user request 2026-12-06)

- **metadata.json:** `"version": 22`, `"version-name": "1.0 Beta 7.0.1"`: 116 (preferences cleanup, Sounds page,
  custom theme color from a hue slider), 110 (taskbar Super-hold app numbers), 28 Rev 4 (Uninstall, Run setup again and Reset all settings at the bottom of
  About), 114 Rev 2/2b (Settings hand-off and search fixes), the Settings icon without its tile and the larger Tips
  bulb. The `Beta` pills stay.
- **lib/whatsNew.js:** a `1.0 Beta 7.0.1` release dated `December 6, 2026` with items "Pick your own theme color"
  (`andromeda-palette-symbolic`), "Taskbar app numbers" (`andromeda-keyboard-symbolic`), "Sounds has its own page in Settings" (`andromeda-settings-symbolic`), "Reset all
  settings" (`andromeda-reset-symbolic`) and one-liners "Settings search: Enter opens the top result" and "Settings
  icons in menus no longer show as a gray tile" (the symbolic Settings glyph without a mask, master 27f67d97).
- Git tag `v1.0-beta7.0.1` on the stable commit that carries this change; GitHub release "Andromeda 1.0 Beta 7.0.1".
- **Test:** `tools/settings-index-test.js` expects the Version row subtitle `1.0 Beta 7.0.1`; `tools/tips-model-test.js`
  expects the newest short release name `Beta 7.0.1`.
