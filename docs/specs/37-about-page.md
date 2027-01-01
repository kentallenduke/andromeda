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

## *Rev 25* Galaxy easter egg: bigger and interactive (user request 2026-12-06)
"For the easter egg, let's make it more interactive, and bigger." The user tried an interactive prototype
(claude.ai design canvas "Galaxy easter egg — interaction mockups") and approved all four interactions plus
"fill the window + fullscreen". The values below are the prototype's. Preferences only; the About page's 96 px
tile, the five-tap trigger and its toasts are unchanged.

### Files
- **`lib/galaxySim.js`** (new, pure: no Gtk/Gdk/Gsk, only `lib/easing.js`): star layouts, camera, bursts, black
  hole, collision, captions. All positions in logical px of the view. `createStars` and `starPosition` move here
  unchanged in output; `prefsGalaxy.js` re-exports both (galaxy-test, branding import them from there).
- **`prefsGalaxy.js`**: `GalaxyView` becomes a `Gtk.Widget` drawn in `vfunc_snapshot` (GSK nodes, GPU-drawn; a
  full-size Cairo frame is CPU work). It owns a `GalaxySim`, input controllers and the tick callback.
- **`prefsPages.js` `_presentGalaxy`**: dialog size, caption, fullscreen.

### Stars
- `createStars(animated, count = animated ? 1000 : 220)`; the first five stars of each existing count stay
  identical (galaxy-test). New per-star `z` (disc thickness, in R units) from a **second** mulberry32 stream
  seeded `0x4d3331 ^ 0x9e3779`: `gaussian · (core ? 0.09 : 0.012)`.
- The animated view uses **2400** stars; the static tile 220 (as now).
- Background field (animated only): 380 stars from mulberry32 seed `0x51ab`: x, y uniform over the view, size
  0.5–1.3 px, alpha 0.12–0.45, twinkle rate 0.2–0.7 Hz, color `#dfe6ff`. Position offset
  `(panX·0.1 − spin·14, panY·0.1)` px, wrapped modulo the view size.
- Milky Way (collision only): `createStars(true, 900)` with seed `0x2a1755`, radii and z × 0.62, dots at 0.9 of the
  star size formula (a smaller galaxy). Colors: gold
  `[1, 0.8, 0.55]`, second tone `[0.75, 0.85, 1]`, whitened by `core ? 0.7 : 0.6·max(0, 1 − r/0.35)`; core glow gold
  whitened 0.6, radius 0.4 R.

### Projection
`R = 0.46·min(W, H)`, `sc = max(1, R/240)`, center `(W/2 + panX, H/2 + panY)`. A disc point `(x, y, z)`
(already rotated by its orbit angle + `spin`): `py = y·cos(incl) + z·sin(incl)`, then rotate `(x, py)` by TILT
(−28°), then × `zoom`. Default `incl = acos(0.45)`, so the resting view matches today's. Orbit angle as today plus
`spin`; the orbit clock (`rotT`) stops while a collision runs. Star size × `min(1.6, √sc) · clamp(√zoom, 0.7,
2.5)`; stars ≥ 3 px drawn as circles (rounded clip), smaller as squares. Core glow: as today, centered on the
projected center, radius 0.6 R·zoom, y-scale `max(0.3, cos(incl) + 0.1)`.

### Interactions (animated view)
- **Click** (press and release within 6 px, before the hold starts): supernova at the release point,
  displacement `90·sc·e^(−d/(180·sc))` (today's values × sc), k = 6/s. It now fires on release, not press.
- **Drag** (moved > 6 px): `spin −= dx·0.006` rad, `incl = clamp(incl + dy·0.005, 0.02, 1.5)`. Release with
  velocity: `spinVel = clamp(−vx·0.006, −6, 6)` rad/s from the last 100 ms of motion, decaying `e^(−t/1.6 s)`.
  Cursor `grab`, `grabbing` while dragging.
- **Edge-on:** while `cos(incl) < 0.4` (and no collision), a dust lane: radial dark `#06070d` gradient, radius
  0.75 R·zoom, stops (0, 0.8k), (0.6, 0.45k), (1, 0) with `k = (0.4 − cos incl)/0.4`, rotated by TILT, y-scaled
  `max(0.035, 0.35·cos(incl) + 0.03)`, drawn over the stars.
- **Zoom:** scroll (`Gtk.EventControllerScroll`, vertical): factor `e^(−dy·0.15)` for `Gdk.ScrollUnit.WHEEL`,
  `e^(−dy·0.004)` for SURFACE; `Gtk.GestureZoom` (touch and touchpad pinch) multiplies the zoom at its begin by
  its scale. Zoom 0.6–8, anchored at the pointer (or pinch center): the point under it stays put. Pan is clamped
  to ±R·zoom each axis; at zoom ≤ 1.02, with no drag and no reset running, pan decays `e^(−5t)` to 0.
- **Hold** (pointer down 0.35 s without moving 6 px): a black hole at the pointer, following it while held.
  Mass `m = min(1, held/2.5 s)`, eased with cubic-bezier(0.2, 0, 0, 1) (`hm`). Each star's pull
  `p += (1 − p)(1 − e^(−rate·dt))`, `rate = 2.2·hm·e^(−(d/rInf)²)`, `rInf = (70 + 280·hm)·sc`, d from the star's
  free position; swirl angle `+= dt·(1.5 + 8p)·hm`; drawn at `hole + rotate(free − hole, swirl)·(1 − p)`; alpha
  × `(1 + 1.5p)`, times a fade to 0 over p 0.92–1. Visual: accretion disc of radius 3.4·rh; its gradient runs from
  0.8·rh to the edge, i.e. over u ∈ [0.235, 1] of the radius with `f = (u − 0.235)/0.765`: f 0 warm white
  `[1, .95, .85]` α 0, f 0.05 warm white α 0.95, f 0.25 core color α 0.5, f 1 accent α 0, all × hm (the prototype's
  canvas stops); rotated TILT + 0.35 rad, y × 0.4; photon ring 1.2·sc px white α 0.75·hm at 1.12·rh; black disc `rh = (3 + 15·hm)·sc`. Cursor hidden.
- **Let go of the hole:** one burst carrying every star's current offset (`displayed − free`) and an outward
  velocity from the hole: `p·(500 + 1300·m)·sc·(0.6 + 0.4·phase/2π) + (60 + 160m)·sc·e^(−d/(220 sc))·1.6e`,
  k = 3.2/s; pulls and swirls reset; flash: radial white α 0.9 → core α 0.4 at 0.3 → 0, radius
  `(40 + 260m)·sc·(0.4 + 1.6·age)`, fading over 0.6 s. (`e` above is Euler's number: the prototype's 3.2·e·½.)
- **Bursts** (click and hole): offset `(d0 + (v0 + k·d0)·t)·e^(−kt)` per star, summed; dropped after 8/k s.
- **Collision:** tap the core 3× within 1.5 s (within `0.15·R·zoom + 12` px of the projected center) or press M.
  Ignored while one runs; no supernova, hole or core taps during it, camera input still works. Sim in R units,
  G = 1, softening ε = 0.3 for centers and stars; Andromeda mass 1, Milky Way 0.6, barycentric start: relative
  position (2.4, 2.0) and velocity (−0.538, 0.099) rotated −80°; stars start on circular Plummer orbits
  (`v = √M·r/(r² + ε²)^¾`) around their galaxy at their current angle; semi-implicit Euler, substeps ≤ 1/120 s,
  sim speed ramps 0 → 1 over the first 1.5 s; centers lose `0.25·h` of their velocity per step while closer than
  0.9. At 13 s the sim stops and over 3.5 s (cubic-bezier 0.2, 0, 0, 1) Andromeda's stars ease back to their
  orbit positions and the Milky Way (fading in over its first 1.2 s) fades out; at 16.5 s normal mode resumes.
- **Reset:** double-click (two taps, as the sim classifies them, within 400 ms and 12 px) or 0: incl, zoom (log-interpolated) and pan ease back over 0.6 s (cubic-bezier 0.2, 0,
  0, 1); spin stays, spinVel 0. Any press cancels a running reset; each reset frame re-clamps pan to the current
  size.
- **Keys** (the view is focusable; `Gtk.EventControllerKey`): ←/→ spinVel ±1.5, ↑/↓ incl ∓0.12, +/= and −
  zoom ×1.25/÷1.25 at the center, 0 reset, M collision, Space or Enter: tap at the center on release, or a black
  hole at the center when held 0.35 s.
- **Reduced motion** (`gtk-enable-animations` false): no tick callback, no entrance, twinkle, orbit motion,
  fling, supernova, hole or collision. Drag, zoom, reset (jumps, no ease) and keys still work and redraw; ←/→ turn
  the disc 0.15 rad a press. Turning animations off mid-effect drops every running effect (collision, hole, bursts,
  flash, fling, reset) and keeps the camera where it is (mid-reset too).
- **Robustness:** a click is classified and placed at its release point; pan is re-clamped when the view resizes
  (leaving fullscreen); a pinch keeps the world point under its first midpoint under the current one, and pan
  doesn't decay while a pinch is active; focus leaving the view ends a Space hold and releases a Space-made hole.

### Captions
`GalaxyView` gets a read-only string property `caption`, notified only on change:
- first 5 s: "Drag to spin · Scroll to zoom · Hold for a black hole";
- collision < 6.5 s: "The Milky Way is on its way · 110 km/s"; < 13 s: "Milkomeda · one possible future, about
  5 billion years from now"; then "" until it ends;
- holding: "Hold on…", at full mass "Let go";
- zoom ≥ 4.5 with the galaxy center within 0.25·min(W, H) of the view center: "Its core hides a black hole of about
  140 million suns";
- cos(incl) < 0.15: "Edge-on, Andromeda is about 152,000 light-years across";
- otherwise "You found Andromeda · 2.5 million light-years from home".
The dialog shows it in a `Gtk.Stack` of two caption labels (`CROSSFADE`, 250 ms, `can_target` false): set the hidden
label's text and make it visible, so "" fades the caption out.

### Dialog and fullscreen
- **Size:** `content_width = max(520, rootWidth − 48)`, `content_height = max(520, rootHeight − 48)`, the root
  being the version row's window at present time (Adw.Dialog clamps it to the window and goes bottom-sheet when
  narrow, as before).
- **Header:** the existing flat `osd` `Adw.HeaderBar` gains a pack-end `Gtk.Button` `view-fullscreen-symbolic`,
  tooltip "Fullscreen", Adwaita's plain header-bar button style, next to the close button.
- **Fullscreen** (button, F or F11): unparent the overlay (view + captions) from the dialog's toolbar view and put
  it in a new `Adw.Window` (`transient_for` the root, `modal`, title "Andromeda") whose content is an
  `Adw.ToolbarView` like the dialog's (flat `osd` header, `extend_content_to_top_edge`) with a pack-end button
  `view-restore-symbolic`, tooltip "Leave Fullscreen"; then `fullscreen()` and `present()`. The view keeps its
  state through the move (unrealize stops ticks only; realize resumes from the same time, no entrance replay).
- **Leave fullscreen** (that button, Esc, F, F11, or closing the window): everything goes through the window's
  `close-request`: move the overlay back into the dialog's toolbar view (only while the dialog is open) and let the
  window close (return false). Closing the dialog while fullscreen closes the window first; the Settings window
  unrealizing (destroyed without the dialog's `closed`) closes it too, without restoring into the dead dialog.
- Esc in the dialog closes the dialog (Adw default).

### Cleanup
`vfunc_unrealize`: remove the tick callback and StyleManager/Settings handlers, keep sim state.
Controllers are owned by the widget. No GLib sources. The fullscreen window holds no handlers beyond its own
`close-request`; the dialog's `closed` drops `_galaxyDialog` and closes the window if open.

### Checks
- `tools/galaxy-test.js`: today's checks for 1000/220; `z` comes from its own stream (first five without `z`
  match the old layout); a supernova's offsets are back under 0.5 px after 8/k s; a held hole pulls a star next to
  it (p > 0.5 within 2 s) and after release every offset is back under 0.5 px within 8/k s; a collision returns
  every Andromeda star to its orbit position (< 0.5 px) and `active` false at 16.6 s; zoom stays in 0.6–8 and pan
  within ±R·zoom after any wheel input; the caption sequence for a collision.
- `tools/settings-index-test.js` / `extension-guard-test.js`: unchanged; the GalaxyView stub still works.
- Headless (Broadway) gjs check: a 1600×1000 view snapshots without warnings; JS snapshot time logged.
- `tools/lint.sh` clean. No probe (preferences only).

## *Rev 26* 1.0 Beta 7.0.2 (user request 2026-12-06)

- **metadata.json:** `"version": 23`, `"version-name": "1.0 Beta 7.0.2"`: 114 Rev 2 (the Settings icon is a stack of
  two switches, color and symbolic), 81 (one-minute Prism & Ember fades so the wallpaper keeps up with dark mode),
  113 Rev 2 (Tips renamed Explore, rocket icon), 91 Rev 2 (desk pill glyph motion), 37 Rev 25 (interactive galaxy easter egg), 42 Rev 6 (3 px
  current-desk outline) and 19 Rev 17 (About and Explore color icons stay stock, like Settings).
- **lib/whatsNew.js:** a `1.0 Beta 7.0.2` release dated `December 6, 2026` with items "A new Settings icon"
  (`andromeda-settings-symbolic`), "Prism & Ember keeps up with dark mode" (`andromeda-palette-symbolic`), "Tips is now
  Explore" (`andromeda-tips-symbolic`), "The desk button moves" (`desk-switcher-symbolic`), "The hidden galaxy on About is now interactive" (`andromeda-about-symbolic`), and one-liners "The current-desk outline is the
  same 3 px weight everywhere" (`desk-switcher-symbolic`) and "About This Computer and Explore keep their own icon colors"
  (`andromeda-about-symbolic`).
- Git tag `v1.0-beta7.0.2` on the stable commit that carries this change; GitHub release "Andromeda 1.0 Beta 7.0.2".
- **Test:** `tools/settings-index-test.js` expects the Version row subtitle `1.0 Beta 7.0.2`; `tools/tips-model-test.js`
  expects the newest short release name `Beta 7.0.2`.

## *Rev 27* 1.0 Beta 7.1 (user request 2026-12-06)

- **metadata.json:** `"version": 24`, `"version-name": "1.0 Beta 7.1"`. It covers:
  - 74 Rev + 59 Rev: the Swoop Share folder in Downloads, with a Files tile and sidebar row.
  - 10 Revs: the drawer touchpad fling, and the scrollbar thumb sized to the view.
  - 12 Rev 66: the desk preview drop ring.
  - 108 Rev 3: the desk menu fades out with the pill.
  - 81 Rev: the overview blur crossfades with slideshow fades.
  - 95 Rev 5: one Stable update channel; `tools/release-stable.sh`.
  - 93 Rev 9: the installer progress throbber.
  - 101 Rev 5: microphone (M4) and keyboard-light (K1) icon motion.
  - 28 Rev 5: uninstall drops the Andromeda OS sound theme.
  - 67: the gap under the Keep display on subtitle.
- **lib/whatsNew.js:** a `1.0 Beta 7.1` release dated `December 6, 2026`.
  - Items: "Swoop Share has its own folder" (`andromeda-quick-share-symbolic`), "Touchpad scrolling follows your
    fingers" (`apps-grid-symbolic`) and "Desk previews light up when you drag a window over them"
    (`desk-switcher-symbolic`), and "The microphone and keyboard-light icons move" (`andromeda-microphone-symbolic`).
  - One-liners: Keep display on gap (`andromeda-settings-symbolic`), scroll bars (`bell-symbolic`), desk menu fade (`desk-switcher-symbolic`), overview blur
    (`andromeda-palette-symbolic`) and one Stable channel (`andromeda-refresh-symbolic`).
- This is the first release cut straight from master (spec 95 Rev 5). It gets the git tag `v1.0-beta7.1` on dev master
  and on the public stable commit, and the GitHub release "Andromeda 1.0 Beta 7.1" on the public repo. It is also the
  last push to andromeda-dev `stable`.
- **Test:** `tools/settings-index-test.js` expects the Version row subtitle `1.0 Beta 7.1`; `tools/tips-model-test.js`
  expects the newest short release name `Beta 7.1`.

## *Rev 28* 1.0 Beta 7.1.1 (user request 2026-12-06: "include it in a 7.1.1 patch")

- **metadata.json:** `"version": 25`, `"version-name": "1.0 Beta 7.1.1"`. It covers 28 Rev 5 b (Uninstall removes
  the user copy of the andromeda-os sound theme even without a marker), plus the probe-only 101 Rev 5 RTL keyboard
  OSD check.
- **lib/whatsNew.js:** a `1.0 Beta 7.1.1` release dated `December 6, 2026` with one one-liner, "Uninstall also
  removes Andromeda's sound files from your home folder" (`andromeda-trash-symbolic`).
- Released from master with `tools/release-stable.sh`. It gets the git tag `v1.0-beta7.1.1` on dev master and on public
  stable, and the GitHub release "Andromeda 1.0 Beta 7.1.1".
- **Test:** `tools/settings-index-test.js` expects `1.0 Beta 7.1.1`; `tools/tips-model-test.js` expects `Beta 7.1.1`.

## *Rev 29* 1.0 Beta 8 (user request 2026-12-07: "This should be Beta 8")

- **metadata.json:** `"version": 26`, `"version-name": "1.0 Beta 8"`. It covers 95 Rev 6 (the "Andromeda was updated"
  notification with What's New and Dismiss), 109 Rev 3 (top bar tooltips morph between items like the taskbar label) and
  13 Rev AU (Glint's window and area outline fades out on Esc or close), two spec 23 Revs from the 2026-12-07 performance
  scan (Alt+Tab builds its cards only when the popup shows, measured press 28 → 17 ms; the first enable reuses the startup
  compatibility check), plus the probe's `PROBE_LANG` switch for RTL runs.
- **lib/whatsNew.js:** a `1.0 Beta 8` release dated `December 7, 2026` with items "Andromeda tells you when it was updated"
  (`andromeda-refresh-symbolic`) and "Top bar tooltips glide between items" (`andromeda-clock-symbolic`), and the one-liner
  "Glint's outline fades out when you press Esc" (`magic-pointer-symbolic`) and "Alt+Tab switches windows faster"
  (`andromeda-keyboard-symbolic`). The update notification's body reads "1.0 Beta 8 · Andromeda tells you when it was
  updated, and 3 more".
- Released from master with `tools/release-stable.sh` after the 2026-12-07 full sweep. It gets the git tag `v1.0-beta8`
  on dev master and on public stable, and the GitHub release "Andromeda 1.0 Beta 8". The README screenshots and
  animations are recaptured on this build first.
- **Test:** `tools/settings-index-test.js` expects `1.0 Beta 8`; `tools/tips-model-test.js` expects `Beta 8`.

## *Rev 30* 1.0 Beta 8.0.1 (user request 2026-12-07: "do 8.0.1")

- **metadata.json:** `"version": 27`, `"version-name": "1.0 Beta 8.0.1"`. It covers the pop-up banner swipe and
  hover-pause fix (spec 03), Glint setup's first key press (spec 13), Quick Settings, calendar and drawer icons deferring
  scale-driven texture swaps (spec 01), and the probe's second-display scale.
  It also carries everything merged after the public Beta 8 build (22b52c5b): overview desk name fields and the desk
  card menu, phone notification Open links, inset menu trays, the battery foreground color, hot corner ripples, faster
  login picks, the desk switch gap, status icon order and the Beta 8 timing fixes.
- **lib/whatsNew.js:** a `1.0 Beta 8.0.1` release dated `December 7, 2026` with eight items: desk names and card menu,
  phone Open links, inset menu trays, banner swipe, battery color, hot corner ripple, faster sign-in, Glint setup keys.
- Released from master with `tools/release-stable.sh`. It gets the git tag `v1.0-beta8.0.1` on dev master and on public
  stable, and the GitHub release "Andromeda 1.0 Beta 8.0.1".
- **Test:** `tools/settings-index-test.js` expects `1.0 Beta 8.0.1`; `tools/tips-model-test.js` expects `Beta 8.0.1`.

## *Rev 31* 1.0 Beta 8.0.2 (user request 2026-12-07: "Release this as Beta 8.0.2")

- **metadata.json:** `"version": 28`, `"version-name": "1.0 Beta 8.0.2"`. It covers the login screen no longer
  relayouting the greeter during the stage-view update after a scale change (spec 07), the Tips and logout sound tests
  removing their whole temporary folder (spec 113), and the README's "How this was built" section.
- **lib/whatsNew.js:** a `1.0 Beta 8.0.2` release dated `December 7, 2026` with one one-liner, "The login screen
  adjusts cleanly when the display scale changes" (`andromeda-lock-symbolic`).
- Released from master with `tools/release-stable.sh`. It gets the git tag `v1.0-beta8.0.2` on dev master and on public
  stable, and the GitHub release "Andromeda 1.0 Beta 8.0.2".
- **Test:** `tools/settings-index-test.js` expects `1.0 Beta 8.0.2`; `tools/tips-model-test.js` expects `Beta 8.0.2`.

## *Rev 32* 1.0 Beta 8.0.3 (user request 2026-12-07: "make a release" after the parallel sessions; 8.0.2 was already out)

- **metadata.json:** `"version": 29`, `"version-name": "1.0 Beta 8.0.3"`. It covers the hot corner accent bloom (spec 26
  Rev 6 and 7), expanded notifications showing their whole title (spec 03), connected peripherals in the Quick Settings
  tooltip (spec 109 Rev 4), Bluetooth between the headset and Wi-Fi (spec 96 Rev 6), the desktop New tray rows at the
  tray edge with Material template icons (spec 16 Rev 18), the "Update installed" notice title (spec 95 Rev 7) and
  the overview desk names taking the desk menu pill with a hover pencil (spec 12 Rev 70).
- **lib/whatsNew.js:** a `1.0 Beta 8.0.3` release dated `December 8, 2026` with one item per change above.
- The README's testing-hours line (0f7d8262) stays out of the public release: the user wants it public only with the
  first release out of beta. Master reverts it before `tools/release-stable.sh` runs and re-applies it right after.
- Released from master with `tools/release-stable.sh`. It gets the git tag `v1.0-beta8.0.3` on dev master and on public
  stable, and the GitHub release "Andromeda 1.0 Beta 8.0.3".
- **Test:** `tools/settings-index-test.js` expects `1.0 Beta 8.0.3`; `tools/tips-model-test.js` expects `Beta 8.0.3`.

## *Rev 33* 1.0 Beta 8.0.4 (user request 2026-12-08: release the terminal uninstall after watching a real install and uninstall)

- **metadata.json:** `"version": 30`, `"version-name": "1.0 Beta 8.0.4"`. It covers uninstalling from a terminal
  (spec 93 Rev 11), the uninstaller removing the leftovers a real uninstall left (spec 28 Rev 7), the installer no
  longer stopping at `chown` before it turns Andromeda on (hot-fixed on public stable as 7eb03b44), and the installer
  turning Andromeda on for the next log-in without a restart prompt, with the uninstall's throbber (spec 93 Rev 12).
  Also the uninstall's restart offer, the firewall zone override it now removes, and restarting at once through
  logind (spec 28 Rev 8), and Copy system info (Rev 34).
- **lib/whatsNew.js:** a `1.0 Beta 8.0.4` release dated `December 8, 2026` with one item per change above.
- The README's testing-hours line stays out of the public release, as in Rev 32: master reverts it before
  `tools/release-stable.sh` runs and re-applies it right after.
- Released from master with `tools/release-stable.sh` after the observed install/uninstall run on the laptop. Tag
  `v1.0-beta8.0.4` on dev master and public stable; GitHub release "Andromeda 1.0 Beta 8.0.4".
- **Test:** `tools/settings-index-test.js` expects `1.0 Beta 8.0.4`; `tools/tips-model-test.js` expects `Beta 8.0.4`.

## *Rev 34* Copy system info (user request 2026-12-08: "figure out what system and OS my users are using")

The user wants to know what hardware and OS people run Andromeda on, without telemetry (README Privacy says
"no accounts, analytics or telemetry"). About gets a row that copies a short plain-text block for bug reports and
for a GitHub discussion; people paste it by choice. Ships in 1.0 Beta 8.0.4 (no version bump; Rev 33 stays the
release rev).

### Row
- **Details group**, after **Extension ID** and before **Source code**: `Adw.ActionRow({title: 'System info',
  subtitle: 'Copy your device, system and displays for a bug report'})`.
- Suffix: a flat `Gtk.Button` with `icon_name: 'edit-copy-symbolic'`, `valign: CENTER`, `tooltip_text: 'Copy system
  info'`. The row's `activatable_widget` is the button, so clicking the row, Enter or Space also copies.
- On activation: collect the facts, format them, put the text on the clipboard with `row.get_clipboard().set(text)`
  (the call `magic-pointer-web.js` already uses), and show `new Adw.Toast({title: 'System info copied', timeout: 2})`
  through `row.get_root().add_toast` (guarded with `typeof ... === 'function'` like the Version row). Each click
  collects fresh, so a new monitor or scale shows up without reopening Settings.
- If a single fact can't be read, its line says `unknown` (or is left out, as listed below); the copy never fails.

### Text
Plain text, one fact per line, `Label: value`, English only. Example (made-up machine):

```
Andromeda: 1.0 Beta 8.0.4 (system install)
GNOME Shell: 51.1 (Wayland)
OS: Fedora Linux 45 (Workstation Edition)
Kernel: 7.3.8-300.fc45.x86_64
Device: Framework Laptop 13 (AMD Ryzen 7040Series)
CPU: AMD Ryzen 7 7840U w/ Radeon 780M Graphics (16 threads)
Memory: 32 GB
Graphics: Advanced Micro Devices, Inc. [AMD/ATI] Phoenix1 (amdgpu)
Display 1: 2560x1600, scale 1.67, 60 Hz, built-in
Display 2: 3840x2160, scale 1.5, 240 Hz, Dell AW2725Q
Text size: 1.25x
```

| Line | Source |
|---|---|
| Andromeda | `metadata['version-name'] ?? String(metadata.version)`; `(system install)` when the extension path starts with `/usr/`, `(user install)` under the user's data dir, `(git checkout)` when the path is a symlink or has a `.git` |
| GNOME Shell | `Config.PACKAGE_VERSION`, plus `XDG_SESSION_TYPE` capitalized (`Wayland`, `X11`) in parentheses; leave the parentheses out when unset |
| OS | `GLib.get_os_info('PRETTY_NAME')`, else `NAME` + `VERSION_ID` |
| Kernel | `/proc/sys/kernel/osrelease`, trimmed |
| Device | `/sys/class/dmi/id/product_name`, then `(product_version)` when that file exists and isn't empty or a placeholder (`To be filled by O.E.M.`, `Default string`, `System Product Name`, `None`, `Not Applicable`, `0`, `1.0`); the line is left out when `product_name` is missing or a placeholder. If `sys_vendor` is set and `product_name` doesn't already start with it, put it first (`LENOVO 21K5...`). |
| CPU | first `model name` in `/proc/cpuinfo` (on ARM, `Model` or `Hardware`), plus `(N threads)` from `GLib.get_num_processors()` |
| Memory | `MemTotal` in `/proc/meminfo`, rounded up to a whole GB (`ceil(kB / 1024 / 1024)`, at least 1), because the kernel reports a little less than the installed memory (a 16 GB laptop has about 15.4) |
| Graphics | one line per `/sys/class/drm/card<N>` (digits only, not connector entries like `card1-eDP-1`): PCI vendor and device ids from `device/vendor` and `device/device`, named from `pci.ids` (`/usr/share/hwdata/pci.ids`, else `/usr/share/misc/pci.ids`) as `<vendor name> <device name>`, with the kernel driver (basename of the `device/driver` link) in parentheses. Without `pci.ids` or a match, `<vendor id>:<device id>` (`8086:7d55`). Two or more GPUs are `Graphics 1:`, `Graphics 2:`; none is `Graphics: unknown`. |
| Display N | `Gdk.Display.get_default().get_monitors()`, in list order: physical size `round(width * scale)` x `round(height * scale)` from `get_geometry()` and `get_scale()` (fall back to `get_scale_factor()` when `get_scale` is missing), scale with at most 2 decimals and no trailing zeros, refresh `round(get_refresh_rate() / 1000)` Hz (left out when 0), then `built-in` when the connector starts with `eDP`, `LVDS` or `DSI`, else `<manufacturer> <model>` when either is set |
| Text size | `org.gnome.desktop.interface text-scaling-factor`, only when it isn't 1, with at most 2 decimals and an `x` |

**Never included:** hostname, user or real name, home path, machine-id, product or board serials, UUIDs, MAC or IP
addresses, the EDID serial. The module reads none of the files that hold them (`/etc/machine-id`,
`/sys/class/dmi/id/*serial*`, `product_uuid`).

### Code
- New pure module `lib/systemInfo.js` (GLib/Gio only; Gdk and Config values are passed in, so the unit test runs
  without a display):
  - `formatSystemInfo(facts)` builds the text from a plain object (`andromeda`, `install`, `shell`, `session`, `os`,
    `kernel`, `device`, `cpu`, `threads`, `memoryKb`, `gpus: [{vendorId, deviceId, name, driver}]`,
    `displays: [{width, height, scale, refreshMhz, connector, manufacturer, model}]`, `textScale`).
  - Pure parsers: `parseCpuModel(cpuinfoText)`, `parseMemTotalKb(meminfoText)`, `pciName(pciIdsText, vendorId,
    deviceId)` (scans the text for the vendor line and its tab-indented device line without splitting the whole
    file), `deviceName(vendor, product, version)` with the placeholder list.
  - `collectSystemInfo({metadata, path, shellVersion, display, interfaceSettings})` reads the files with
    `GLib.file_get_contents` in try/catch and returns the facts object. It is called only on click.
- `prefsPages.js` builds the row in the Details rows array and imports from `./lib/systemInfo.js`. Don't touch the
  Uninstall finish dialog (~lines 1560-1600); the coordinator session edits around it.
- `lib/settingsIndex.js`: an entry after `extension-id`: `{id: 'system-info', page: 'about', pageTitle: 'About',
  title: 'System info', subtitle: '', keywords: ['system', 'info', 'bug', 'report', 'copy', 'device', 'hardware',
  'graphics'], key: null, kind: 'action'}`.
- `lib/whatsNew.js`: add to the existing `1.0 Beta 8.0.4` entry, last: `{title: 'Copy your system info from About',
  subtitle: 'Paste it into a bug report so it shows your device, system and displays', icon: 'andromeda-copy-symbolic'}`.

### Tests
- New `tools/system-info-test.js` (auto-discovered by `tools/unit_suite.py`): `formatSystemInfo` produces the
  example block above from a matching facts object; lines are left out or say `unknown` as listed; two GPUs number
  their lines; one GPU doesn't; scale `1.6666667` prints `1.67` and `2` prints `2`; text size 1 adds no line;
  `pciName` finds a device under its vendor and not under the next vendor, and returns null when missing;
  `parseCpuModel` handles x86 and an ARM `Model:` line; `parseMemTotalKb` of `MemTotal: 32594484 kB` formats as
  `32 GB`, and so does 33554432 kB; `deviceName` drops placeholders and doesn't repeat the vendor; the formatted
  text of a facts object that has stray `hostname`/`user` fields contains neither.
- `tools/settings-index-test.js`: the Details group's row titles are `Version|Author|GNOME Shell|Extension ID|System
  info` (no `url` in metadata), the System info row's activatable widget is a button, and the `system-info` index
  entry exists. No `display` keyword: a "display" search in the drawer keeps its Settings rows (Pixel shift test in
  `tools/web-suggestions-test.js`).

### *Rev 34 b* Displays from Mutter, form field optional (Codex review 2026-12-08)
- **Rotated monitors:** GTK's Wayland `Gdk.Monitor.get_scale()` divides the unrotated mode by the rotated logical
  size, so a 1920x1080 monitor turned to portrait at 100% reported `1920x3413, scale 1.78`. Display lines now come
  from Mutter: `org.gnome.Mutter.DisplayConfig.GetCurrentState()` on the session bus
  (`/org/gnome/Mutter/DisplayConfig`), called synchronously with a 1000 ms timeout when the row is clicked.
  - One line per physical monitor, in logical-monitor order (primary first, then the reply's order), each
    monitor matched by connector to its entry in the `monitors` array.
  - Size and refresh come from the mode whose properties have `is-current` true: `width`x`height` (physical,
    unrotated) and `round(refresh)` Hz. Scale comes from its logical monitor, formatted as before.
  - Add `rotated` after the refresh when the logical monitor's transform is 1, 3, 5 or 7 (90 and 270 degrees,
    flipped or not).
  - Name: `built-in` when the monitor's `is-builtin` property is true, else its `display-name` property, else
    `vendor product` from the monitor spec.
  - Never the serial from the monitor spec (the fourth string).
  - Fallback: when the call fails (another compositor, no session bus), use the Gdk monitors as in Rev 34.
- `lib/systemInfo.js` gets a pure `mutterDisplays(stateUnpacked)` that turns the `deepUnpack()`ed reply into the
  `displays` facts, with `rotated` and `builtin` booleans and a `name`. `formatSystemInfo` prints them. The GDK path
  maps `connector` to `builtin` the same way as before.
- Test: `mutterDisplays` on a fake reply with a built-in 2560x1600 eDP at 1.6666666 and 120.0 Hz, plus a portrait
  external at scale 1 with transform 1, gives `2560x1600, scale 1.67, 120 Hz, built-in` and
  `1920x1080, scale 1, 60 Hz, rotated, Dell AW2725Q`. A non-current mode is ignored. The serial never appears
  in the text.
- **Bug form (user request 2026-12-29: "bug reporting requirements"):** System info is required, and so are the steps, how often it
  happens, the enabled extensions and whether it happens with only Andromeda on. Someone whose Settings won't open writes the basics
  by hand. Errors stay optional. Blank issues are off. This replaces the earlier decision to keep System info optional.

## *Rev 35* 1.0 Beta 8.0.5 (user request 2026-12-08: release right-to-left support after 8.0.4)

- **metadata.json:** `"version": 31`, `"version-name": "1.0 Beta 8.0.5"`. It covers right-to-left support
  (spec 117 Rev 2): the app drawer grid, recent row and folders, the widget picker gallery and the Up next rows mirror,
  their arrow keys follow the visual neighbor, notification and media text align by their own direction, and the top
  bar media pill scrolls in the title's direction. Left-to-right languages are unchanged.
- **lib/whatsNew.js:** a `1.0 Beta 8.0.5` release dated `December 8, 2026`.
- The README and FAQ testing-hours lines stay out of the public release, as in Rev 33.
- Tag `v1.0-beta8.0.5` on dev master and public stable (public tag with the GitHub noreply tagger); GitHub release
  "Andromeda 1.0 Beta 8.0.5".
- **Test:** `tools/settings-index-test.js` expects `1.0 Beta 8.0.5`; `tools/tips-model-test.js` expects `Beta 8.0.5`.

## *Rev 36* 1.0 Beta 9 (user request 2026-12-08: release the work of the 12-08 afternoon sessions; first planned as 8.0.6, then 8.1, then renamed Beta 9 to wait for the Focus redesign)

- **metadata.json:** `"version": 32`, `"version-name": "1.0 Beta 9"`. It covers the Focus redesign (spec 54 Rev 8 panel,
  Rev 9 desktop widget), the boot progress bar, the fade to the login screen and the login fade-in (spec 07 Rev 39-41),
  the update screen in the boot style with one fixed line (spec 07 Rev 42-43), the looping restart and shutdown screen and
  the jump to it after an update (spec 07 Rev 44-47), the white hot corner bloom in light and dark style (spec 26 Rev
  8-9), round one-icon top bar highlights, the bump bell and pure-tone charger sounds (spec 58 Rev 19-20; Rev 18's felt
  pair never shipped) and setup's Swoop Share visibility step (spec 29 Rev 16 and 16b).
- **lib/whatsNew.js:** a `1.0 Beta 9` release dated `December 8, 2026`.
- The README and FAQ testing-hours lines stay out of the public release, as in Rev 33.
- Tag `v1.0-beta9` on dev master and public stable (public tag with the GitHub noreply tagger); GitHub release
  "Andromeda 1.0 Beta 9".
- **Test:** `tools/settings-index-test.js` expects `1.0 Beta 9`; `tools/tips-model-test.js` expects `Beta 9`.

## *Rev 37* 1.0 Beta 9.0.1 (user request 2026-12-08: release the work of the 12-08 evening sessions)

- **metadata.json:** `"version": 33`, `"version-name": "1.0 Beta 9.0.1"`. It covers the login screen and session exit
  fade (spec 14 Rev 15), the top bar Focus ring on an accent disc (spec 54 Rev 10), the Quick Settings detail page that
  measures its height at the grid width so the Focus page fits its panel, the lock screen's Quick Settings
  icons that no longer go blank when icon motion turns off, and the Googlebook top bar spacing: 24 px circle
  highlights 12 px apart, Glint's fill in the same circle (spec 06 and 13 Rev 2026-12-08).
- **lib/whatsNew.js:** a `1.0 Beta 9.0.1` release dated `December 8, 2026`.
- The README and FAQ testing-hours lines stay out of the public release, as in Rev 33.
- Tag `v1.0-beta9.0.1` on dev master and public stable (public tag with the GitHub noreply tagger); GitHub release
  "Andromeda 1.0 Beta 9.0.1".
- **Test:** `tools/settings-index-test.js` expects `1.0 Beta 9.0.1`; `tools/tips-model-test.js` expects `Beta 9.0.1`.

## *Rev 38* 1.0 Beta 10 (user request 2026-12-08: release the overnight sweep, fix and performance work as a beta, not 1.0 stable)

- **metadata.json:** `"version": 34`, `"version-name": "1.0 Beta 10"`. It covers the overnight 12-08/12-09 work: QS tiles
  animate on the lock and login screens (spec 90 Rev 5), the clock's hover pill matches its click pill (spec 06), the
  tooltip switch crossfade on one timeline (spec 109), Reduce Motion restored after app recoloring (spec 20 Rev 13),
  Quick Share teardown at logout (spec 59), cover-art palette in the image helper (spec 06), one generated stylesheet
  for palette changes, and the spec 23 restyle work (focus off containers, quiet reactive gates, opaque bar actor,
  quiet panel roots).
- **lib/whatsNew.js:** a `1.0 Beta 10` release dated `December 9, 2026`.
- The README and FAQ testing-hours lines stay out of the public release, as in Rev 33.
- Tag `v1.0-beta10` on dev master and public stable (public tag with the GitHub noreply tagger); GitHub release
  "Andromeda 1.0 Beta 10".
- **Test:** `tools/settings-index-test.js` expects `1.0 Beta 10`; `tools/tips-model-test.js` expects `Beta 10`.

## *Rev 39* 1.0 Beta 11 (user request 2026-12-09: release Beta 11 after the overnight run and the final performance check)

- **metadata.json:** `"version": 35`, `"version-name": "1.0 Beta 11"`. It covers the 12-09/12-10 work: At a Glance
  (spec 121), the one-theme-change light/dark switch (spec 23), the Googlebook Keyboard and Accessibility menus (specs
  118, 119), Swoop Share copied text and panel lifetime (spec 59), the desk button following a swipe, desk menu arrows and
  the 14-desk limit (spec 12 Rev 71-72), the desk pill's overview and auto-hide motion (spec 108), Large Text across the
  top bar (spec 120 and the per-feature revisions), the style warm-up and restyle performance work (spec 23), the Install
  widget card (spec 51), ChromeOS status order (spec 06), Andromeda Outline as the beta's stock wallpaper (spec 93 Rev
  13), charger sounds (spec 58 Rev 21-22) and Glint in Flatpak Chromium (spec 13).
- **lib/whatsNew.js:** a `1.0 Beta 11` release dated `December 10, 2026`.
- The README and FAQ testing-hours lines stay out of the public release, as in Rev 33.
- Tag `v1.0-beta11` on dev master and public stable (public tag with the GitHub noreply tagger); GitHub release
  "Andromeda 1.0 Beta 11".
- **Test:** `tools/settings-index-test.js` expects `1.0 Beta 11`; `tools/tips-model-test.js` expects `Beta 11` and moves
  its newer-release fixtures to Beta 12 and later.

## *Rev 40* nightly-12112026 (user request 2026-12-10: "change from Beta to nightly"; dated 12-11 because the work runs overnight)

The build after 1.0 Beta 11 is named `nightly-12112026`. The work planned for 1.0 Beta 12 and the Ubuntu and CachyOS
release after it goes into this one build.

- **metadata.json:** `"version": 36`, `"version-name": "nightly-12112026"`. About's Version row, Copy system info and the update
  notice read it, so they need no change.
- **Pills:** `RELEASE_TAG` is `Nightly` in `prefsPages.js` (About) and `setup/setupDialog.js` (Welcome).
- **lib/whatsNew.js:** a `nightly-12112026` release. Each branch that merges into the build adds its own item.
- **tips/model.js:** the date is MMDDYYYY, which doesn't sort across a new year, so releases compare through
  `compareVersions()`, year first. A nightly sorts after every `1.0 Beta N`.
- README, FAQ and published release notes keep saying beta until the build is published.
- **Test:** `tools/settings-index-test.js`, `tools/setup-test.js` and `tools/tips-model-test.js` expect the new name; the last one
  also covers date order across a new year.

## *Rev 41* Credits (user request 2026-12-10: credit the people who gave UX/UI feedback)

- The About page gets a **Credits** group right after Details, with one row: title "UX/UI feedback", subtitle
  "Kent Duke, Justin W, Shane C, Brynn N, Kevin D and Kaden". The names stay as written here; surnames are
  initials on purpose. The Author row stays.
- The subtitle wraps, so Large Text grows the row. No settings search entry, like the Author row.
- The README has the same credit in a Credits section before License.
- **Test:** `tools/settings-index-test.js` expects the Credits group after Details, with that row and subtitle.

## *Rev 42* nightly-12122026 (user request 2026-12-11)
A follow-up public build after nightly-12112026, named for the next day. **metadata.json:** `"version": 37` (and `Release: 37` in `packaging/andromeda.spec`),
`"version-name": "nightly-12122026"`. **lib/whatsNew.js:** a `nightly-12122026` release with two items: banners at the
top right on the lock and sign-in screens (spec 03 Rev 2026-12-11) and Reduce Motion recovered after an interrupted app
reload (spec 20 Rev 14). Pushed as a plain public stable update (no tag, GitHub release or RPM, user decision).

## *Rev 43* Credits edit (user request 2026-12-11)
UX/UI feedback reads "Justin W, Shane C, Brynn N, Kevin D and Kaden B": the user's own name comes off, and Kaden gets a
last initial. Same text in About (`prefsPages.js`), the README and `tools/settings-index-test.js`.

## *Rev 44* nightly-12132026 (user request 2026-12-11)
Dev only, named for the next day. **metadata.json:** `"version": 38` (and `Release: 38` in `packaging/andromeda.spec`),
`"version-name": "nightly-12132026"`. **lib/whatsNew.js:** a `nightly-12132026` release with four items: snapping and the
overview (spec 12 Rev 75, spec 23 round 6), less background work (spec 23 round 6), flights in At a Glance (spec 121 Rev 3)
and smaller touches. 1.0 Beta 10 drops off the list (spec 113). Pushed to the Dev repository only: no public update, tag,
GitHub release or RPM.

## *Rev 45* nightly-12122026-1 (user request 2026-12-12)
Dev only, named for the day; a second nightly on the same day gets `-1` (then `-2`), and `lib/buildLabel.js` and
`tips/model.js` order it after the plain name. **metadata.json:** `"version": 39` (and `Release: 39` in
`packaging/andromeda.spec`), `"version-name": "nightly-12122026-1"`. **lib/whatsNew.js:** a `nightly-12122026-1` release
with six items. It folds in the hours-old `nightly-12132026` entry and adds the idle shadows and lower memory use
(spec 23 round 7), the meeting-first order in At a Glance (spec 121), and the desktop file fixes (spec 31 Rev 45-46).
Pushed to the Dev repository only: no public update, tag, GitHub release or RPM.

## *Rev 46* nightly-12132026, version 40 (user request 2026-12-12)
Dev only. **metadata.json:** `"version": 40` (and `Release: 40` in `packaging/andromeda.spec`), `"version-name":
"nightly-12132026"`. The name was already used for version 38; updates compare commits, and later pushes may keep it, with only
the commit ID in the build label changing (spec 95 Rev 12). **lib/whatsNew.js:** a `nightly-12132026` release with six items:
the Stash Shelf (spec 127), Clipboard number keys and its new look (spec 128), bars hidden while a window is maximized and
window buttons on the left (spec 129), the volume change sound switch (spec 58 Rev 23) and smaller touches. 1.0 Beta 11 drops
off the list (spec 113). Pushed to the Dev repository only: no public update, tag, GitHub release or RPM.

## *Rev 47* nightly-12132026-1, version 41 (user request 2026-12-13)
Dev only, the second nightly of the day. **metadata.json:** `"version": 41` (and `Release: 41` in `packaging/andromeda.spec`),
`"version-name": "nightly-12132026-1"`. **lib/whatsNew.js:** a `nightly-12132026-1` release with four items: the app drawer
button (spec 91 Rev 3), Brave's menu in the wallpaper's color (spec 20 Rev 16), windows that go back to their place when
unmaximized (specs 21 and 64) and smaller touches (specs 21, 64, 88 and 127). `nightly-12112026` drops off the list (spec 113).
Pushed to the Dev repository only: no public update, tag, GitHub release or RPM.

## *Rev 48* nightly-12132026-2, version 42 (user request 2026-12-13)
Dev only, the third nightly of the day. **metadata.json:** `"version": 42` (and `Release: 42` in `packaging/andromeda.spec`),
`"version-name": "nightly-12132026-2"`. **lib/whatsNew.js:** a `nightly-12132026-2` release with thirteen items: launch feedback
and restored apps on their desk (spec 132), icons that grow under the pointer (spec 130), the taskbar swipe to the overview
(spec 27 Rev 3), the top bar's fade (spec 23), notifications that stay until cleared and the empty panel (spec 03), desk
previews, slow apps and quarter windows (spec 12), firmware updates (spec 131), the Swoop Share chip (spec 60) and smaller
touches (specs 01, 03, 10 and 23). `nightly-12122026` drops off the list (spec 113). Pushed to the Dev repository only: no public
update, tag, GitHub release or RPM.

## *Rev 49* nightly-12142026, version 43 (user request 2026-12-14)
Dev only, a hotfix for GNOME Shell 51.2. **metadata.json:** `"version": 43` (and `Release: 43` in `packaging/andromeda.spec`),
`"version-name": "nightly-12142026"`. **lib/whatsNew.js:** a `nightly-12142026` release with two items: the login screen that loads
again, and the password field's focus and cleared password (spec 07, 2026-12-14). `nightly-12122026-1` drops off the list (spec 113).
Pushed to the Dev repository only: no public update, tag, GitHub release or RPM.

## *Rev 50* Credits move to the README (user request 2026-12-14)
The About page loses its **Credits** group (Rev 41, Rev 43): Developer follows Details again. The README's Credits section
becomes a one-line shout-out with the same names at the end of the page.
- **Test:** `tools/settings-index-test.js` and `tools/extension-guard-test.js` expect no Credits group on About.

## *Rev 51* nightly-12142026-2, version 44 (user request 2026-12-14)
Dev only. **metadata.json:** `"version": 44` (and `Release: 44` in `packaging/andromeda.spec`), `"version-name": "nightly-12142026-2"`.
**lib/whatsNew.js:** a `nightly-12142026-2` release with nine items (closed 2026-12-14 night: also smaller window buttons and
title bar with Brave colors (specs 129 Rev 3, 82 Rev 9, 20 Rev 17-18), Glint's glow (spec 13 Rev AY), the Quick Settings default
layout (spec 01), Bazzite (spec 77 Rev 5), and pill tint and the lock media card in smaller touches (specs 24 Rev 29, 06)). The first five: Rewrite in Drop-in and the end of Super+Shift+W (spec 126 Rev 1), faster first search and less memory in one item (spec 23, round 8),
Ubuntu 26.04 LTS with the Super+arrow and uninstall fixes (specs 124, 77, 28), Power off and Restart with other people signed in and
from the lock screen (specs 14, 64), and smaller touches (specs 13, 07).
`nightly-12132026` drops off the list (spec 113). Pushed to the Dev repository only: no public update, tag, GitHub release or RPM.

## *Rev 52* nightly-12152026-2, version 45 (user request 2026-12-15: every open branch goes into 45)
Dev only. **metadata.json:** `"version": 45` (and `Release: 45` in `packaging/andromeda.spec`), `"version-name": "nightly-12152026-2"`.
A partial 45 (`nightly-12152026`, bcae71dc8) was pushed to Dev by mistake earlier the same day; this release replaces its
What's New entry. Nothing was reverted on Dev.
**Support:** GNOME 51 or later. This release lists only `"51"` in `shell-version`. Add `"52"` when GNOME 52 ships,
because GNOME Shell requires its running major version to be listed before it loads an extension.
**In:** GNOME 51+ and the stock checker (specs 124, 133); boot animation on Ubuntu and CachyOS (spec 07 Revs 50 to 52); Yaru
folders (spec 20); Edit tiles (spec 01); session exit, the taskbar's pins and drops (specs 10, 14, 38); the stock lock screen
errors (spec 46); title bars (spec 129); firewall and folder shares (spec 60); Bazzite (spec 77); Glint and fullscreen
(spec 13); Magic Lamp as a minimize option (spec 134); Shell no longer blocks on dconf (specs 20, 29); the Silverblue,
Bazzite and CachyOS VM results (specs 124, 125).
**Checks:** unit suite, lint, stock checker on 51.1 and 51.2, targeted probes per branch. The user deferred the full sweep to
a quiet signed-out system in the daytime. Pushed to the Dev repository only.

## *Rev 53* nightly-12152026-3, updated version 45 (user 2026-12-15: ship Gradia as an updated 45)
Dev only. **metadata.json:** `"version": 45` stays, `"version-name": "nightly-12152026-3"`; `Release: 45` stays. It follows
`nightly-12152026-2` (01ce96a84) and replaces its What's New entry, with three items added.
**In:** Edit on a screenshot opens Gradia (spec 36); Charge to 100% once, battery used in the last sleep, and Restart to firmware
settings (spec 135); the Review findings rule in AGENTS.md; the Yaru folders and ufw support are frozen (specs 20, 60).
**Checks:** unit suite, lint, and targeted probes for the screenshot shelf and the power menu. The full sweep is still owed.

## *Rev 54* nightly-12152026-4, version 45 that installs over version 42 (user report 2026-12-15)
Dev only. **metadata.json:** `"version": 45` stays, `"version-name": "nightly-12152026-4"`; `Release: 45` stays. The What's New entry is
renamed and otherwise unchanged. **In:** the updater builds over a build directory from version 42 or earlier (spec 93 Rev 17).

## *Rev 55* nightly-12152026-5, version 46 (user request 2026-12-15: window controls and the volume slider in a new nightly, after frosted glass)
Dev only. **metadata.json:** `"version": 46` (and `Release: 46` in `packaging/andromeda.spec`), `"version-name": "nightly-12152026-5"`.
**In:** frosted glass switch, off by default, solid taskbar behind maximized or tiled windows, and the Blur my Shell notice (specs
136, 77 Rev 6); the desk switcher only on the
taskbar (spec 108 Rev 5); Glint in the capture toolbar (spec 36); 36 px title bars and the soft red Close (specs 82, 129);
muted volume sliders and the Sound page drags (spec 01); brightness keys for DDC monitors (spec 99 Rev 2); media keys with
nothing playing (spec 04 Rev 5); on-screen display motion, names for touchpad, rotation lock and eject, and a keyboard's Do Not
Disturb key (spec 137).
**Checks:** unit suite, lint, and targeted probes per branch and again on the merged code. The full sweep is still owed.

## *Rev 56* nightly-12162026, version 47 (user request 2026-12-16: everything open goes in this version)
**metadata.json:** `"version": 47` (and `Release: 47` in `packaging/andromeda.spec`), `"version-name": "nightly-12162026"`.
**In:** dictation in Glint and the thin selection ring (spec 13 Rev AZ, BA); Dictation languages (spec 103); glass on Quick Insert, Phone Link,
the desk switch pop-up, window previews and the lock screen, row washes, and the taskbar's fade to solid (spec 136); file search through the
LocalSearch index (spec 18); the empty Stash button (spec 08); the app drawer on a desk switch (spec 10); no small lock screen clock (spec 115);
the phone notification stack on glass (spec 39); unmuting without a gray flash (spec 137); window screenshot previews (spec 36).
Markup before the screenshot: pen, arrow, box and redact (spec 36).
**Not announced:** the Firefox tint (spec 107) stays off until Mozilla has signed add-on 1.0.4.

## *Rev 57* nightly-12162026-2, version 48 (user request 2026-12-16: the coordinator collects everything open)
Dev only. **metadata.json:** `"version": 48` (and `Release: 48` in `packaging/andromeda.spec`), `"version-name": "nightly-12162026-2"`.
**In:** frosted glass on Glint's hint, prompt, chips and setup card (spec 136 Rev 4) and a thicker selection ring (spec 13 Rev BB); Google Drive
in Files removed, with a cleanup for version 47 setups (spec 138 in the specs README); Install a widget tiles in the wallpaper colors (spec 51);
Magic Lamp as the default minimize effect (spec 134 Rev 1); the Do Not Disturb pill for custom shortcuts (spec 137 Rev 2);
badge shapes and two empty states for Up next (spec 32 Rev 43, 44).
**Kept from spec 138:** Files probes Unix mounts in a thread, so a stalled network disk doesn't freeze its window, and rclone mounts show under Network.
**Tools:** the full sweep lets waiting probes go first.

## *Rev 58* nightly-12162026-3, version 49 (user request 2026-12-16: everything open goes in, and it waits for the AI features and Mira)
Dev only, released without a full sweep (user, 2026-12-16: "skip full sweep"). **metadata.json:** `"version": 49` (and `Release: 49` in `packaging/andromeda.spec`), `"version-name": "nightly-12162026-3"`.
**In:** Glint actions (spec 139); the Add-ons page and the Agents add-on (spec 140) with desktop access, off by default (spec 141); gray Glint for every
assistant (spec 13 Rev BC); the app drawer: closes with its motion on a swipe up, flings by touch, no handle, GNOME's app grid emptied, drawer and taskbar
always on (spec 10, the last Revs); GNOME's animation as a third minimize effect (spec 134 Rev 2); banners keep their glass while they expand
(spec 136 Rev 5); a flick dismisses the screenshot thumbnail (spec 36).
Mira Assistant, the voice and text add-on, off until added (spec 142).
**New keys:** `addon-voice`, `voice-shortcut`, `voice-shortcut-taken`, `voice-ask`.
**Settings:** `app-drawer-enabled` and `taskbar-enabled` stay in the schema, unused, so a Shell still running version 48 can't abort on a missing key.

## *Rev 59* nightly-12172026, version 50 (user request 2026-12-16: every session goes in, nothing waits for version 51)
Dev only, released without a full sweep (coordinator, at the user's request to decide it: the steps that never ran for version 49 were run by range instead,
all but `overviewExitShift`). **metadata.json:** `"version": 50` (and `Release: 50` in `packaging/andromeda.spec`), `"version-name": "nightly-12172026"`.
**In:** Mira (spec 142): growing field and top bar menu (phase 5), her own assistant with a model on the computer by default (6) and the memory guard (6b),
speech as a separate download (7), spoken replies (8), several steps (9), finding files and moving them to the Trash (10), background jobs (11), second
opinions (12), the light from the mockups (13). The Agents popup, dialog and settings from the mockups (spec 140 Revs 2 and 3, spec 141 Rev 2).
**New keys:** `voice-speak`, `voice-assistant`, `voice-local-model`, `voice-plan`, `voice-planner`, `voice-search`, `voice-search-folders`,
`voice-second-opinion`, `voice-second-opinion-chatgpt`, `voice-jobs`, `voice-jobs-daily`.
**Before a public release:** planning with the 4B model gets 62 to 63 of 80 right (limit 64); second opinions and jobs stay hidden in public builds.

## *Rev 60* nightly-12172026-2, version 51 (user request 2026-12-16: performance and memory)
Dev only, released without a full sweep: the change set is small, and the steps of every changed feature ran by range at scales 1.667 and 2 and with Large
Text. **metadata.json:** `"version": 51` (and `Release: 51` in `packaging/andromeda.spec`), `"version-name": "nightly-12172026-2"`.
**In:** spec 23, "Version 51", rounds one and two: the overview keeps its previews when a swipe begins, only the live theme stays loaded, the Quick
Settings Edit page is built on the first press, closed clipboard menus keep no rows. **New keys:** none.

## *Rev 61* nightly-12172026-3, version 52 (user request 2026-12-17: every open session goes in, no full sweep)
Dev only, released without a full sweep at the user's request: the steps of every changed feature ran by range in their own branches, and again on the merged
version at scale 1.667. **metadata.json:** `"version": 52` (and `Release: 52` in `packaging/andromeda.spec`), `"version-name": "nightly-12172026-3"`.
**In:** Agents (spec 140 Revs 4 to 7): the service's color, a speech bubble, dismissable cards, work before an old finish, questions, a background label that
clears itself. Mira (spec 142): the name, the paper plane, tile colors on glass. Speech on many-core computers and the local model download (spec 143). Mira
and Agents pages instead of Add-ons (spec 144). Frosted glass tiles in setup and Appearance, glass corner pieces, panels that keep their glass while they grow
(spec 136). One-icon top bar buttons as pills (spec 06). A sharp enlarged pointer (spec 104 Rev 3). Glint closed before its capture finishes no longer keeps
that picture in memory. **New keys:** none.

## *Rev 62* nightly-12172026-4, version 53 (user request 2026-12-17: Agents fixes and shorter menus; everything else queued for version 53 moved to version 54)
Dev only, released without a full sweep: only the Agents add-on and the app, taskbar and title bar menus changed. **metadata.json:** `"version": 53` (and `Release: 53` in
`packaging/andromeda.spec`), `"version-name": "nightly-12172026-4"`.
**In:** spec 140 Rev 8: the check waits for a click, the speech bubble for an answer, also for the tab on screen. The title bar menu without Minimize and Manage Windows (spec 40 Rev 8). Taskbar menus that
stay open under the pointer and switch on one right-click (spec 36 Rev 12). Shorter app menus (spec 36 Rev 13) with a New desk button on
New Window (Rev 14). **New keys:** none.

## *Rev 63* nightly-12172026-5, version 54 (user 2026-12-17: every session's work goes in version 54)
Dev only. **metadata.json:** `"version": 54` (and `Release: 54` in `packaging/andromeda.spec`), `"version-name": "nightly-12172026-5"`.
**In:** spec 148 (Mira proactive), spec 142 phases 14 and 15 (Mira sends on a pause and shows words live; who plans several steps, one
daily Claude limit) and the face fading to idle, spec 145 (round window corners), spec 146 (Update Andromeda and Update Fedora pills),
spec 147 (a pill and light while a program controls the desktop), spec 143 Rev 2 (Gemma 4 downloads), spec 140 Revs 9 and 10 (Codex
connects without /hooks; no x on a working card), spec 71 Rev 2 (no gradient below a black top bar), spec 136 Rev 7 (glass corner while
desks slide), spec 23 (theme sheets checked once; overview swipe profile, no change). **New keys:** voice-offers, voice-offers-off,
voice-brief, voice-brief-mail, voice-routines, voice-calendar-add, voice-connected, voice-ask-claude, agent-control-enabled,
agent-control-stop-shortcut, os-updates-enabled, os-updates-later, os-updates-dismissed, round-window-corners.

## *Rev 64* nightly-12182026, version 55 (user 2026-12-18: every session's work goes in version 55; bedtime routine)
Dev only. **metadata.json:** `"version": 55` (and `Release: 55` in `packaging/andromeda.spec`), `"version-name": "nightly-12182026"`.
**In:** spec 142 phase 16 (ChatGPT through Codex as a third second opinion), phase 17 (local answers in Mira's window, or a plain Glint
window when Mira is off; Glint's own local window removed; "?" questions get an answer), the thinking smile and greeting face, and Mira's
text field showing every wrapped line; spec 149 (Phone Link Silent switch); spec 145 Rev 2 (the corner arc follows Chrome's border at
fractional scales); spec 23 Version 55 (taskbar row walked once per sync; a canceled Mira tap frees the speech worker). GNOME 51.2 fixes: menus
opened before their panel button is laid out no longer allocate at NaN (spec 36), and the overview keeps its prebuild across monitor
changes (spec 133). Tools: lint and the copy set skip developer worktrees. **New keys:** phone-silent, voice-second-opinion-chatgpt. The Firefox tint (spec 107) still
waits for Mozilla to sign add-on 1.0.4, so What's New doesn't mention it.

## *Rev 65* nightly-12182026-2, version 56 (user 2026-12-18: every active session's work goes in version 56, nothing deferred; no full sweep, a performance round instead)
Dev only. **metadata.json:** `"version": 56` (and `Release: 56` in `packaging/andromeda.spec`), `"version-name": "nightly-12182026-2"`.
**In:** spec 150 (one Mira conversation for the pill, menu and window; kept chats, 30 days by default, Temporary chat; the new window with a
sidebar, per-chat emoji and Mira's face while she works; the small thinking outline; conversation mode; opt-in "Hey Mira" wake word; pictures,
which make a chat local-only), carrying spec 148 Rev 2 (Claude helps by itself with web search) and spec 142 phase 18 (her mouth moves while
she writes); spec 103 Rev 5 (Dictation through Mira: local tidy, Use my words, voice fixes with Undo); spec 29 Rev 22 (Mira page in the
first-install setup; no Agents page); spec 140 Rev 11 (Agents cards slide away) and plugin 1.1.1 (silent hooks); spec 146 Rev 2 (the Fedora pill
skips updates that are all held back); spec 136 Rev v56 (the blur chain pool keeps four sizes); spec 23 Version 56 (dictation reuses its model
for a minute while a cold load fits; Focus builds and syncs only open panels). **New keys:** voice-history, voice-history-days, voice-wake-word,
voice-dictation-tidy, voice-dictation-fix. **Public-release blocker:** a Super+M pill question during or after a picture answer starts a new
local handoff and loses the picture (spec 150). "Hey Mira" needs `python3-onnxruntime`.

## *Rev 66* nightly-12192026, version 57 (user 2026-12-19: cut Mira; every active session's work goes in version 57)
Dev only. **metadata.json:** `"version": 57` (and `Release: 57` in `packaging/andromeda.spec`), `"version-name": "nightly-12192026"`.
**In:** spec 151 (Mira removed: lib/retiredMira.js deletes her files, models, cache and state once at idle and on uninstall, resets her keys
and gives Super+M back; spec 103 Rev 5 Dictation through Mira withdrawn, Dictation stays local; spec 29 Rev 22's Mira setup page replaced by an
Assistant page with four cards in the tinted tile, nothing picked at first; Super+A opens Claude, Gemini, ChatGPT or the local model beside the
work, and Glint follows the same choice; a Settings Assistant page). **New keys:** assistant, assistant-placement,
magic-pointer-follows-assistant. Probe: setupFirstRun knows the Assistant page; `PROBE_KEEP=1` keeps a passing select run's output.
**Known probe limit:** windowCornersLook's "across monitors mixed scales" can't pass under runprobe (both outputs run at scale 1 with
MONITOR2); the full sweep doesn't run it.

## *Rev 67* nightly-12192026-2, version 58 (user 2026-12-19: every session's work goes in; feature freeze from here on)
Dev only. **metadata.json:** `"version": 58` (and `Release: 58` in `packaging/andromeda.spec`), `"version-name": "nightly-12192026-2"`.
What's New keeps four entries (nightly-12172026-5 dropped); the Super+V item moved from nightly-12192026 into this one.
**In:** spec 151 Rev 1 then Rev 2 (Super+A assistant launcher removed: Settings and setup Assistant pages, "Opens as" row and the
assistant-placement key gone; carryAssistantIntoGlint moves a v57 pick into Glint once; Super+A back to spec 10); spec 08 (Super+V
clipboard history, Super+C and Super+M calendar); spec 145 Rev 3 (corner reads retried until the client buffer settles, no black squares);
spec 17 (Stash and screenshot drag-out does no image work on press); QS Bluetooth device rows regroup after stock re-sorts; spec 32 Rev 45
(schedule keeps text size, slim widget scrollbars); spec 49 (System monitor found by "ram"); Fly and Sleepy cat toys removed (spec 68
archived, saved copies dropped on load); sweep fixes: Phone Link sections no longer acknowledge a destroyed notification, and the
desktop detaches its items before destroying them on a scale or monitor change (both were Gjs-CRITICALs). **Feature freeze** recorded in AGENTS.md.
**Tooling:** probe extension split into common.js + steps/*.js; `select.sh --steps`; dead code and one-off tools removed; 38 + 21
fake-actor extraction tests removed or cut to their real lib/ tests (kept at tag `unit-tests-v57`); emoji-test.txt no longer committed.
About 80k fewer lines than version 57.

## *Rev 68* nightly-12202026, version 59 (user 2026-12-20: release with the idle-helper trim only; the second memory batch is dropped)
Dev only. **metadata.json:** `"version": 59` (and `Release: 59` in `packaging/andromeda.spec`), `"version-name": "nightly-12202026"`.
What's New keeps four entries (nightly-12182026 dropped).
**In:** spec 13 Rev BD and spec 22 Rev 8 (Glint vision helper quits after 60 s idle instead of 300 s; its OpenVINO compile cache drops
files unused for 14 days); spec 103 Rev 6 (the shared speech helper stops 10 s after its last user when no model is warm, 330 s (90 s turbo)
after a capture warmed it, and respawns on the next send; its compile cache drops files unused for 14 days even under the 2 GB limit).

## *Rev 69* nightly-12202026-2, version 60 (coordinator 2026-12-20; user: no full probe sweep)
Dev only. **metadata.json:** `"version": 60` (and `Release: 60` in `packaging/andromeda.spec`), `"version-name": "nightly-12202026-2"`.
What's New keeps four entries (nightly-12182026-2 dropped).
**In:** spec 140 Rev 12 + spec 58 Rev 24 (a turn that ends on a question plays `agent-question`, falling back to `message-new-instant`);
spec 140 Rev 13 (Antigravity CLI `agy` in Agents: Settings row, plugin hooks, chip and card tint; no desktop access);
spec 13 Rev BE (Glint's own setup offers Install Chromium when only WebKit or no browser is found). README + docs/screenshots refreshed.

## *Rev 70* nightly-12202026-3, version 61 (coordinator 2026-12-20; user: skip full probe sweep)
Dev only. **metadata.json:** `"version": 61` (and `Release: 61` in `packaging/andromeda.spec`), `"version-name": "nightly-12202026-3"`.
What's New keeps four entries (nightly-12192026 dropped).
**In:** spec 152 (taskbar attention: hop, then hold; lone icon jump and edge mark with a hidden bar; queued behind fullscreen and
replayed after the bar's slide-in; key `taskbar-attention`, row "Show apps that need attention"; freeze lifted by the user for this
one feature); spec 13 Rev BF (Gemini, ChatGPT and Claude desktop entries fall back to the bundled logo, ChatGPT on a white disc).

## *Rev 71* nightly-12202026-4, version 62 (coordinator 2026-12-20; user: skip full probe sweep)
Dev only. **metadata.json:** `"version": 62` (and `Release: 62` in `packaging/andromeda.spec`), `"version-name": "nightly-12202026-4"`.
What's New keeps four entries (nightly-12192026-2 dropped).
**In:** spec 13 Rev BG (every Glint assistant window, Local and WebKit included, has its own taskbar identity from the first frame:
launches wait, at most 10 s, until Shell registers the desktop entry).

## *Rev 72* Public Beta 1: the pill says Beta (2026-12-21)
`RELEASE_TAG` in `prefsPages.js` and `setup/setupDialog.js` goes from `Nightly` back to `Beta`, for public and Dev builds alike;
Dev builds are told apart by their `nightly-` version-name and the Quick Settings build label (spec 122 Rev 7).

## *Rev 73* nightly-12212026, version 63 = Public Beta 1 (coordinator 2026-12-21; user: skip full probe sweep)
Dev: `"version": 63` (and `Release: 63` in `packaging/andromeda.spec`), `"version-name": "nightly-12212026"`. Public: the same tree
published with `tools/release-stable.sh --version-name "Public Beta 1"` (spec 122 Rev 7). What's New keeps four entries
(nightly-12202026 dropped). **In:** specs 153 and 154 (screenshot to a note, delete a note with Undo), 139 and 32 Revs 46-49 (Glint
Save to note, Notes list), 140 Rev 14 + 58 Rev 25 (agent done sound), 32 Rev 48 + 61 Rev 4 (widget polish), 136 Rev 8 (Alt+Tab glass),
145 Rev 4 (tiles keep round corners), 29 Rev 23 (setup distribution row), 95 Rev 12 + 37 Rev 72 (Release channel, Beta pill), README tour.

## *Rev 74* nightly-12212026-2, version 64 (2026-12-21)
Dev: `"version": 64` (and `Release: 64` in `packaging/andromeda.spec`), `"version-name": "nightly-12212026-2"`. Public: the same tree
published as a quiet update with `tools/release-stable.sh --quiet --version-name "Public Beta 1"` (spec 122 Rev 8): public What's New
stays as published, trimmed to three entries. What's New on Dev keeps five entries (the cap is now 10). **In:** 20 Rev 20 (wallpaper
colors wait for the crossfade; slide colors wait for lock or blank), 82 Rev 11 (Set Background dialog), 122 Rev 8 (What's New 10 on
Dev / 3 on public, quiet public updates), 08 Rev 12-21 (old Tote Files menu leftovers removed), 08 Rev 2026-12-21 password rows (KeePassXC
passwords show as dots with an eye, memory only, no pins, cleared on lock).

## *Rev 75* nightly-12212026-3, version 65 (2026-12-21)
Dev: `"version": 65` (and `Release: 65` in `packaging/andromeda.spec`), `"version-name": "nightly-12212026-3"`. Public: the same tree
as a quiet update that keeps the name "Public Beta 1" and, at the user's request, shows this release's four What's New items at
the top of the public "Public Beta 1" entry: `tools/release-stable.sh --quiet --add-items --version-name "Public Beta 1"`
(spec 122 Rev 9). **In:** 155 (drawer mic with Dictation, Dictation intro card, translate in search, spoken-language detection,
Dictation is Beta), 156 (calculator and unit conversion card; clipboard, notes, keyboard shortcuts, recent downloads and desks in
drawer search), 122 Rev 9 (`--add-items`).

## *Rev 76* nightly-12212026-4, version 66 (2026-12-21)
Dev: `"version": 66` (and `Release: 66` in `packaging/andromeda.spec`), `"version-name": "nightly-12212026-4"`. Public: the same tree
as a quiet update that keeps the name "Public Beta 1" and shows this release's five What's New items at the top of the public
"Public Beta 1" entry, as in Rev 75: `tools/release-stable.sh --quiet --add-items --version-name "Public Beta 1"`. **In:** 136 Rev 9 (frosted glass on the widget
picker), 145 Rev 5 (Picture-in-Picture rounded) and Rev 6 (no light square in the corners of Steam and other Mutter-shadowed X11 windows), 24 (taskbar
preview fades out on a windowless app and on card click), 109 (top bar tooltips take the taskbar pill shape, both capped at 360 dp),
114 (the Shell no longer aborts at exit after Andromeda Settings closed mid-launch: `shell_app_dispose`), probe fixes (window-corner
steps apply PROBE_SCALE; shutdown check that no app is left starting). Known: `frostedGlass` "two idle seconds do no glass work"
fails at scale 1 on version 65 too (pre-existing, open).

## *Rev 77* nightly-12212026-5, version 67 (2026-12-21)
Dev: `"version": 67` (and `Release: 67` in `packaging/andromeda.spec`), `"version-name": "nightly-12212026-5"`. Public: the same tree
as a quiet update that keeps the name "Public Beta 1" and puts this release's two What's New items at the top of the public
"Public Beta 1" entry, as in Rev 76: `tools/release-stable.sh --quiet --add-items --version-name "Public Beta 1"`. **In:** 155 Rev
2026-12-21 (drawer translate accepts ` in <language>` and quoted phrases without `translate`; filled Material translate icon) and
155 C (drawer dictation with Recognize other languages works again: the helper reads `WhisperDecodedResults.language`).

## *Rev 78* nightly-12212026-6, version 68 (2026-12-21)
Dev: `"version": 68` (and `Release: 68` in `packaging/andromeda.spec`), `"version-name": "nightly-12212026-6"`. Public: the same tree
as a quiet update that keeps the name "Public Beta 1" and puts this release's seven What's New items at the top of the public
"Public Beta 1" entry, as in Rev 77: `tools/release-stable.sh --quiet --add-items --version-name "Public Beta 1"`. **In:** 155 Rev
2026-12-21 b and part E (translate card: spinner, Google Translate while waiting, reading in Latin letters, natural voices), 157 (run a
terminal command from drawer search), 36 Rev 2026-12-21 (Copy, Swoop Share and tooltips on the screenshot toolbar), 08 Rev 2026-12-21
(Swoop Share on clipboard history rows), 39 Q (Send tile on the Phone Link card), 103 Rev 7 (other audio gets quieter while dictating),
145 Rev 7 and 8 (no line at Picture-in-Picture corners, soft shadow). The user lifted the feature freeze for each new feature.
Checked with targeted probes; no full sweep (user's choice). Known: `drawerDictionary` can log "Can't update stage views" (pre-existing).

## *Rev 79* nightly-12212026-7, version 69 (2026-12-21)
Dev: `"version": 69` (and `Release: 69` in `packaging/andromeda.spec`), `"version-name": "nightly-12212026-7"`. Public: the same tree
as a quiet update that keeps the name "Public Beta 1" and puts this release's What's New item at the top of the public
"Public Beta 1" entry, as in Rev 78: `tools/release-stable.sh --quiet --add-items --version-name "Public Beta 1"`. **In:** 158 (one
"Search results" row with every drawer search switch, new switches for open windows, desks and keyboard shortcuts; Settings scrolls to a
row in a fold-out only after it has opened), 136 probe (the `frostedGlass` idle check failed about half the time at scale 1 because a
fresh profile adds the Andromeda Settings icon behind the panel while it counts; the glass itself does no idle work). Checked with targeted probes; no full sweep (user's choice).

## *Rev 80* nightly-12222026, version 70 (2026-12-22)
Dev: `"version": 70` (and `Release: 70` in `packaging/andromeda.spec`), `"version-name": "nightly-12222026"`. **In:** 159 (time in a
city and time conversions, weather, Wikipedia answers and spoken math in app drawer search). The user lifted the feature freeze for each.
Checked with targeted probes at scale 1, 1.667, 2 and Large Text; no full sweep. Known: `drawerDictionary` can log "Can't update stage views"
(pre-existing, seen on version 69 too).

## *Rev 81* nightly-12222026-2, version 71 (2026-12-22)
Dev: `"version": 71` (and `Release: 71` in `packaging/andromeda.spec`), `"version-name": "nightly-12222026-2"`. Public: the same tree
as a quiet update that keeps the name "Public Beta 1" and puts this release's What's New item at the top of the public
"Public Beta 1" entry, as in Rev 79: `tools/release-stable.sh --quiet --add-items --version-name "Public Beta 1"`. **In:** 152 repeat
(the attention hops play again 4 s after each run until the window is focused; always-shown bar only). Dev's What's New drops
nightly-12202026-3 (cap 10). Checked with unit tests, lint and targeted probes (`taskbarAttention` at scale 1, 1.667 and 2); no full sweep.

## *Rev 82* nightly-12222026-3, version 72 (2026-12-22)
Dev: `"version": 72` (and `Release: 72` in `packaging/andromeda.spec`), `"version-name": "nightly-12222026-3"`. Public: the same tree
as a quiet update that renames "Public Beta 1" to "Public Beta" (spec 122 Rev 10) and puts this release's What's New items at the top of that
entry: `tools/release-stable.sh --quiet --add-items --rename-from "Public Beta 1" --version-name "Public Beta"`. **In:** 160 (Picture-in-Picture),
140 Rev 15 and 16 (Agents: open worktrees, grouped runs), 159 Rev 1 (definition to Wikipedia swipe), 152 Rev 3 and 4 (glow, higher bounce), 32 Rev 50 to 53
(bigger widget handles, a CRITICAL when removing a widget), 58 Rev 26 to 28 (sign-in and sign-out sounds), 55 (overflow menu colors), 122 Rev 10.
Dev's What's New drops nightly-12202026-4 (cap 10). Checked with unit tests, lint, the stock API check and targeted probes; no full sweep.

## *Rev 83* nightly-12222026-4, still version 72 (2026-12-22)
User, 2026-12-22: "Merge this to v72". Dev: `"version": 72` stays, `"version-name": "nightly-12222026-4"`. Public: a quiet update under the
same name, with this entry's items at the top of the "Public Beta" entry: `tools/release-stable.sh --quiet --add-items --version-name "Public Beta"`.
**In:** 155 F (local model setup under the translate row and in Settings), 159 Rev 2 (plain names, finger swipe), a FAQ answer on app streaming.
Dev's What's New drops nightly-12212026 (cap 10). Checked with unit tests, lint and targeted probes; no full sweep.

## *Rev 84* nightly-12232026, version 73 (2026-12-23)
User, 2026-12-23: "this shouldn't be a silent beta update, this is a new feature update". Dev: `"version": 73` (and `Release: 73` in
`packaging/andromeda.spec`), `"version-name": "nightly-12232026"`. Public: the same tree under the same name, not quiet, so the higher version
shows "Update installed" (spec 122 Rev 11): `tools/release-stable.sh --version-name "Public Beta"`. **In:** 121 Rev 5, 6 and 8 (ranked At a Glance,
flight day and boarding, dismiss, second line, timers, alarms, phone battery, bookings), 159 Rev 3 (Wikipedia before the dictionary), 122 Rev 11.
**Not in:** 121 Rev 7 (time to leave). What's New leaves out hotel and restaurant bookings, because Gmail's event titles aren't confirmed.
Dev's What's New drops its oldest entry (cap 10). Checked with unit tests, lint and targeted probes; no full sweep (user's choice).

## *Rev 85* nightly-12232026-2, still version 73 (2026-12-23)
Dev: `"version": 73` stays, `"version-name": "nightly-12232026-2"`. Public: a quiet update under the same name, with this entry's items at the top
of the "Public Beta" entry: `tools/release-stable.sh --quiet --add-items --version-name "Public Beta"`.
**In:** 66 Rev 5 (leave the low-battery Power Saver when the charger connects) and Rev 6 (yellow battery with a bolt while charging in Power Saver).
Dev's What's New drops nightly-12212026-3 (cap 10). Checked with unit tests, lint and targeted probes; no full sweep.

## *Rev 86* nightly-12232026-3, still version 73 (2026-12-23)
Dev: `"version": 73` stays, `"version-name": "nightly-12232026-3"`. **In:** 121 Rev 7 (time to leave, off by default).
Public: a quiet update under the same name on the same day (user: "Time to leave should be in public"), with this entry's item at the top of the
"Public Beta" entry: `tools/release-stable.sh --quiet --add-items --version-name "Public Beta"`. **Not in:** spec 161 (widgets), Dev only for now.
Dev's What's New drops its oldest entry (cap 10). Checked with unit tests, lint and targeted probes; no full sweep (user's choice).

## *Rev 87* nightly-12232026-4, still version 73 (2026-12-23)
Dev: `"version": 73` stays, `"version-name": "nightly-12232026-4"`. Public: a quiet update under the same name:
`tools/release-stable.sh --quiet --add-items --version-name "Public Beta"`. **In:** 121 Rev 9 (Travel time asks before anything is sent), 113 (the "Know when to leave" tip).
122 Rev 12 (public What's New by day) went out just before it, to Dev without a new nightly name and to public with `--catalog`. **Not in:** spec 161 (widgets), Dev only for now.
Dev's What's New drops its oldest entry (cap 10). Checked with unit tests, lint and targeted probes; no full sweep (user's choice).

## *Rev 88* nightly-12232026-5, still version 73, Dev only (2026-12-23)
Dev: `"version": 73` stays, `"version-name": "nightly-12232026-5"`. **In:** spec 161 (Screen time, Breaks, Reminders, News and Stocks widgets), with `channel: 'dev'` on its What's New items.
**Public:** held until the user says so (user: "widgets should go in dev, don't push in the public beta yet"). `tools/release-stable.sh` ships all of master, so don't run it from here
until then. A public fix goes on a branch from 1e1a6cfc7, the last master without the widgets.
Dev's What's New drops its oldest entry (cap 10). Checked with unit tests, lint and targeted probes; no full sweep (user's choice).

## *Rev 89* nightly-12242026, version 74, a visible feature update (2026-12-24)
User, 2026-12-23: release the screen saver "and the rest into dev and beta", with a full sweep, and not as "a silent update either since this is a big update".
Dev: `"version": 74` (and `Release: 74` in `packaging/andromeda.spec`), `"version-name": "nightly-12242026"`. Public: the same tree under the same name,
not quiet, so the higher version shows "Update installed": `tools/release-stable.sh --version-name "Public Beta"`, with its own page `public-beta-v74`.
**In:** spec 162 (screen saver, off by default; its pictures download from the release `screen-saver-scenes-1`, whose files never change) and spec 161
(Screen time, Breaks, Reminders, News and Stocks widgets), whose Dev-only hold ends here. The v73 entry nightly-12232026-5 is folded into this one, without `channel: 'dev'`.
Also: Glint's overlay opens without restyling itself several times, and the probe's outdated checks follow the update channel, the second monitor's top bar and the taskbar's monitor clip.

## *Rev 90* nightly-12242026-2, still version 74 (2026-12-24)
Dev: `"version": 74` stays, `"version-name": "nightly-12242026-2"`. Public: a quiet update under the same name:
`tools/release-stable.sh --quiet --add-items --version-name "Public Beta"`.
**In:** 13 Rev BH (Show in top bar switch for Glint; the user asked for it, freeze lifted for it only) and 162 (the screen saver is on by default with Prism & Ember,
pictures download only for scenes that need them, a steady Seashore, Forest removed). Pictures now come from the release `screen-saver-scenes-2`;
`screen-saver-scenes-1` stays up for installed versions. `docs/privacy.md` follows the new default and download rule.
Dev's What's New drops its oldest entry (cap 10). Checked with unit tests, lint and targeted probes; no full sweep (user's choice).

## *Rev 91* silent update, still version 74 nightly-12242026-2 (2026-12-24)
User: "do a silent update to public and dev so that it's not in what's new". Dev keeps its version name and What's New as they are.
Public: `tools/release-stable.sh --quiet --version-name "Public Beta"`, without `--add-items`.
**In:** 162 (the screen saver locks 5 s after it is fully showing, as Windows does; the row is now "Lock after 5 seconds").
Checked with unit tests, lint and targeted probes; no full sweep (user's choice).

## *Rev 92* nightly-12242026-3, still version 74 (2026-12-24)
Dev: `"version": 74` stays, `"version-name": "nightly-12242026-3"`. Public: a quiet update under the same name:
`tools/release-stable.sh --quiet --add-items --version-name "Public Beta"`. The user wanted one What's New entry, the weather warnings; the GitHub release lists the rest.
**In:** 163 (weather warnings, on by default, and rain strength), 146 Rev 3 (yellow dot and update rows instead of the Fedora pill), 145 Rev 9 (sharp window previews),
162 (Tea Hills replaces Hills, picture set 3), 165 (Live Lock Screen turns off), 58 Rev 29 (sign-in sound), forecast rain at the right hour, 12 Rev 79 (a desk switch ends once with animations off), 161 (Wellbeing icon in the picker)
and the feature request form. Dev's What's New drops its oldest entry (cap 10). Checked with unit tests, lint and targeted probes; no full sweep (user's choice).

## *Rev 93* silent update, still version 74 nightly-12242026-3 (2026-12-25)
The user asked for the new sign-in and sign-out sounds on Dev and the public beta "silently", so Dev keeps its version name and What's New as they are.
Public: `tools/release-stable.sh --quiet --version-name "Public Beta"`, without `--add-items`.
**In:** 58 Rev 30. Checked with unit tests and lint.

## *Rev 94* silent update, still version 74 nightly-12242026-3 (2026-12-25)
The user asked for the screen saver changes as "a silent push". Dev keeps its version name and What's New; public as in Rev 93.
**In:** 162 Rev 2 (more start times and Forever, on battery by default under GNOME's rules, a smooth way back to the lock screen).
Checked with unit tests, lint and targeted probes; no full sweep.

## *Rev 95* silent update, still version 74 nightly-12242026-3 (2026-12-25)
The user asked for the new Prism & Ember look on Dev and the public beta as a silent update, released together with Rev 94.
**In:** 162 Rev 3. Checked with unit tests, lint and the `screenSaver` probe step.

## *Rev 96* silent update, still version 74 nightly-12242026-3 (2026-12-25)
The user picked a new sign-in and sign-out sound. Dev keeps its version name and What's New; public as in Rev 93.
**In:** 58 Rev 31. Checked with unit tests and lint.

## *Rev 97* silent update, still version 74 nightly-12242026-3 (2026-12-25)
The user approved the betta screen saver and the redrawn Outline wallpapers, and asked for both as one silent update. Dev keeps its version name and What's New; public as in Rev 93.
**In:** 162 Rev 4 (Prism & Ember has a 3D betta among glass triangles; still the default), 93 Rev 18 (the Outline wallpapers and picker tile with the same betta).
Checked with unit tests, lint and targeted probes; no full sweep.

## *Rev 98* nightly-12262026, still version 74 (2026-12-26)
Dev: `"version": 74` stays, `"version-name": "nightly-12262026"`. Public: a quiet update under the same name with new What's New items:
`tools/release-stable.sh --quiet --add-items --version-name "Public Beta"`. The user asked for all of it in one release and lifted the feature freeze for these features only.
**In:** 164 (Alt+Tab across desks, four more search engines), 126 Rev 2 (seven Rewrite styles, tagged Beta), 162 Rev 5 (no stall on the way back to the password) and Rev 6 (At a Glance beside the saver's clock).
Dev's What's New drops its oldest entry (cap 10). Checked with unit tests, lint and targeted probes; no full sweep (user's choice).

## *Rev 99* the Spiral is the logo (user, 2026-12-26)
The user picked the original Spiral (two arms and a core) as the logo of Andromeda and Andromeda OS. It replaces the dotted galaxy
wherever that stood for the app; the galaxy easter egg stays as it is.
- **`icons/andromeda-logo.svg`**: 96 px tile, white mark on `#3186ff`, 22 px corners. A copy of `branding/logo/logo.svg` in the Andromeda OS repo,
  where the master and its generator live. Fixed brand color: it doesn't follow the wallpaper.
- **About header**: the 96 px tile replaces the static `GalaxyView` from the Page section above.
- **`docs/branding/`**: `logo.svg`, `banner.svg` and `social-preview.{svg,png}` show the tile in place of the galaxy; same texts, layout and dark card.
- Unchanged: the About this computer icon (`andromeda-app-about.svg`), also used by the "Update installed" notification.

## *Rev 100* nightly-12262026-2, still version 74 (2026-12-26)
Dev: `"version": 74` stays, `"version-name": "nightly-12262026-2"`. Public: a quiet update under the same name with new What's New items, as in Rev 98.
**In:** 164 Rev 2 and Rev 3 (the Alt+Tab row slides, scrolls and fades at an edge with more windows), 164 Rev 4 (Alt+` shows one app's windows; the user asked for it, so the freeze is lifted for it only),
146 Rev 3 (the update dot for an important security fix stays after signing in again),
132 Rev 2 (a message when an app opens no window), 162 Rev 7 (the betta's fins may leave the screen, its body never does; no What's New item) and Rev 99 (the Spiral logo).
Dev's What's New drops its oldest entry (cap 10). Checked with unit tests, lint and targeted probes; no full sweep (user's choice).

## *Rev 101* slimmer Spiral, no background (user, 2026-12-27)
The user chose slimmer arms and one color, black on light and white on dark. The bare Spiral replaces Rev 99's blue tile.
The master and its generator live in `branding/logo/` in the Andromeda OS repo.
- **About header**: the renamed `icons/andromeda-logo-symbolic.svg` takes the text color at 128 px.
- **README art**: the banner and social preview show the white mark on the same dark cards.

## *Rev 102* nightly-12272026, still version 74 (2026-12-27)
Dev: `"version": 74` stays, `"version-name": "nightly-12272026"`. Public: a quiet update under the same name with a new What's New item, as in Rev 98.
**In:** Rev 101 (the slimmer logo) and 23 round 9 (less background work; no What's New item, nothing to see).
Dev's What's New drops its oldest entry (cap 10). Checked with a full sweep of the previous build, targeted probes, and the update against
the previous build in quiet runs at 1.667, 2 and Large Text: both pass the same steps.

## *Rev 103* nightly-12292026, still version 74 (2026-12-29)
Dev: `"version": 74` stays, `"version-name": "nightly-12292026"`. Public: a quiet update under the same name with new What's New items, as in Rev 98,
released from a branch without the core and addons split (user: keep it out of the beta): `tools/release-stable.sh --branch <name>` (122 Rev 13).
**In, both:** 39 (phone notification groups), Liquid glass (experimental, off by default; the user allowed it on master and in the beta), 07 Rev 53 (brighter boot bar),
104 Rev 4 (cursor shake), 134 (Magic Lamp for low, wide windows) and the reverted battery icon change (01; no What's New item).
**In, Dev only:** the core and addons split (no What's New item, nothing to see).
Dev's What's New drops its oldest entry (cap 10). Checked with unit tests, lint and targeted probes; no full sweep.

## *Rev 104* nightly-12292026-2, still version 74 (2026-12-29)
Dev: `"version": 74` stays, `"version-name": "nightly-12292026-2"`. Public: a quiet update under the same name with new What's New items, as in Rev 98,
released from `master` again: the user lifted Rev 103's hold on the core and addons split after running it ("the rearchitecture build is a success").
**In:** the core and addons split (first public release), 136 Rev 10 (Liquid glass on every glass surface, still experimental and off by default),
03 and 39 (open notification groups line up with their cards; phone notification buttons reach the phone; a click opens a folded phone group),
82 Rev 12 (Disks corners, Connections header bar), 36 (Swoop Share glyph on the screenshot shelf), 03 (new cards go on top again after an urgent one; no gap after locking during Clear all) and 02 (a Microphone page in Quick Settings).
Dev's What's New drops its oldest entry (cap 10). Checked with unit tests, lint and targeted probes; no full sweep (user's choice).

## *Rev 105* nightly-12292026-3, still version 74 (2026-12-29)
Dev: `"version": 74` stays, `"version-name": "nightly-12292026-3"`. Public: a quiet update under the same name with new What's New items, as in Rev 98.
**In:** 165 (notification history, off by default) and 39 T (a phone card opens its app or website). New features; the user asked for both and for the public release.
Dev's What's New drops its oldest entry (cap 10). Checked with unit tests, lint, targeted probes and four outside reviews of the history; no full sweep.

## *Rev 106* nightly-12292026-4, still version 74 (2026-12-29)
Dev: `"version": 74` stays, `"version-name": "nightly-12292026-4"`. Public: a quiet update under the same name with new What's New items, as in Rev 98.
**In:** 103 Rev 8 (Dictation on aarch64, public pull request 4 by jitunayak) and 25 (top bar buttons no longer lose clicks, reported by jitunayak).
The user asked for both in one release, with credit to jitunayak in What's New and the README's shout-out line.
Dev's What's New drops its oldest entry (cap 10). Checked with unit tests, lint, targeted probes and two outside reviews; no full sweep.

## *Rev 107* nightly-12292026-5, still version 74 (2026-12-29)
Dev: `"version": 74` stays, `"version-name": "nightly-12292026-5"`. Public: a quiet update under the same name with new What's New items, as in Rev 98.
**In:** one release for all work of the day, as the user asked: 10 (drawer during the overview), 39 U, 59, 95 and 02 (a click on a window closes Phone Link, Swoop Share, the
update card and Quick note), 36 (recording countdown and buttons, Window mode glass, Line and Oval, shutter in the middle at once), 31 Rev 47 (desktop previews), 152 Rev 5 (quiet
taskbar), 162 Rev 8 and 93 Rev 19 (sharp betta), 136 Rev 11 and 12 (picker glass, smears), 115 Rev 2 (login clock, public issue 7), 166 (notch), 77 Rev 7 (Aurora Top Bar, public
issue 6), 103 (Dictation memory on aarch64, public pull request 5 by jitunayak) and 18 (Drop-in keeps its place, public issue 8).
Dev's What's New drops its oldest entry (cap 10). Checked with unit tests, lint, targeted probes on the combined commit and outside reviews; no full sweep. Never tried on a MacBook.

## *Rev 108* nightly-12302026-1, still version 74 (2026-12-30)
Dev: `"version": 74` stays, `"version-name": "nightly-12302026-1"`. Public: a quiet update under the same name with new What's New items, as in Rev 98.
**In:** 136 Rev 13 and 14 (glass desks in the overview, lit taskbar rim, less work per frame), 19 Rev 18 (each app's own monochrome icon first, then solid glyphs from other projects, our own glyphs and Lawnicons), 18 (Drop-in next to the pointer, public
issue 8), 82 Rev 13 (Firefox's bottom corners and window buttons), 107 (Firefox live tint, signed Stash 1.0.4), 14 (keyring dialog boxes) and 143 (OpenSSL 3 for the local model, public pull request 10 by jitunayak, with openssl-3 on Arch).
The user asked for all of it in one release, themed icons included. Checked with unit tests, lint and targeted probes on the combined commit; no full sweep.

## *Rev 109* nightly-12302026-2, still version 74 (2026-12-30)
Dev: `"version": 74` stays, `"version-name": "nightly-12302026-2"`.
**In:** 167 Rev 2 (back up and restore settings and the home screen, public issue 13), 60 (links shared from the phone, public issue 12; the Connect daemon must be rebuilt), 19 Rev 19 and 20 (icon pack, Themed
icons in the app drawer), 31 Rev 48 (desktop drags offer Copy and Move), 136 Rev 15 (glass on banners, the desk switcher and after a light or dark switch),
136 Rev 16 (see-through Liquid glass fills, glass on Dictation), 107 (Firefox address bar) and
162 Rev 9 with 93 Rev 20 (betta tail). The user asked for all of it in one release. Dev's What's New drops its oldest entry (cap 10).
Checked with unit tests, lint and targeted probes on the combined commit; no full sweep. Known: the LocalSend test stage fails with and without the phone links change.

## *Rev 110* nightly-12312026-1, still version 74 (2026-12-31)
Dev: `"version": 74` stays, `"version-name": "nightly-12312026-1"`. Public: a quiet update 13 that keeps "Public Beta".
**In:** 136 Rev 16 fixes for Liquid glass: Phone Link's main buttons and Empty Trash keep their accent fill, and joined app drawer results, clipboard rows and notification cards share one edge.
136 Rev 17 (glass on the layout picker), 18 (themed taskbar icons are lenses) and 19 (an auto-hiding taskbar stays glass). 19 Rev 21 (themed icons for Glint's apps). The user asked for all of it in one release.
Dev's What's New keeps 10 entries. Unit tests, lint and targeted probes on this commit; no full sweep.

## *Rev 111* silent update, still version 74 nightly-12312026-1 (2026-12-31)
The user asked for "a silent dev and release update" with the Liquid glass icon fix, then for a release once it is out. Dev keeps its version name and What's New.
Public: `tools/release-stable.sh --quiet --version-name "Public Beta"`, without `--add-items`; GitHub release update 14 lists the fixes.
**In:** 136 Rev 20 (taskbar icons without a tint are lenses too) and 21 (desktop icons are lenses, solid on HDR and wide-gamut screens).
Checked with unit tests, lint and targeted probes; no full sweep. Not tested on real hardware, an HDR screen or two monitors.

## *Rev 112* nightly-12312026-2, still version 74 (2026-12-31)
Dev: `"version": 74` stays, `"version-name": "nightly-12312026-2"`. Public: a quiet update 15 that keeps "Public Beta", with `--add-items`. The user asked for everything finished to go to both.
**In:** 25 (drag top bar menus and the Phone Link panel), 27 and 63 (hold a desk, window or app icon to lift it; app menus open on release), 169 (clipboard sync with the phone, off by default),
168 (currencies in the app drawer), 92 Rev 3 (copy codes automatically, off by default), 136 Rev 22 (glass widgets, off by default), Rev 23 and 24 (glass on the Update card and Swoop Share),
colors after a second "Set as background" (issue #15), 60 (phones that send KDE Connect 26.12's shorter discovery identity can connect), and `NOTICE.md` (current crate list, Lobe Icons' license, two missing picture credits). Dev's What's New drops its oldest entry (cap 10).
Checked with unit tests, lint, the Connect tests and targeted probes on the combined commit; no full sweep. The LocalSend stage failed only because its test was out of date (fixed). OWED: a real phone, a real touchscreen, an HDR screen and two monitors.

## *Rev 113* silent update, still version 74 nightly-12312026-2 (2026-12-31)
The user said yes to releasing the tray and widget service change to Dev and public as soon as it passes. Dev keeps its version name and What's New.
Public: `tools/release-stable.sh --quiet --version-name "Public Beta"`, without `--add-items`; GitHub release update 16 has one line about it.
**In:** 35 and 52 (the tray watcher and the widget service each have a bus connection of their own, `lib/ownedName.js`), and a lint rule for bus names.
Checked with unit tests, lint, the private bus test and the tray and widget probes. OWED: a real Flatpak app and a real widget provider app.

## *Rev 114* nightly-12312026-3, still version 74 (2026-12-31)
Dev: `"version": 74` stays, `"version-name": "nightly-12312026-3"`. Public: a quiet update 17 that keeps "Public Beta", with `--add-items`. The user said yes to releasing it once its parts are ready, and later that the lock signals (162 Rev 10) must not hold it up, so they wait for a later update.
**In:** 39 section I (phone cards: the app's icon on the left, a photo on the right, issue #19), 12 Rev 81 (a new user starts with one desk), 32 Rev 55 (gray text on a hovered widget button) spec 60 (phone reply IDs that are notification keys; needs the rebuilt Connect service) and spec 169 (a message when text from the phone is copied; the report in #18 did not reproduce).
Dev's What's New drops its oldest entry (cap 10). Checked with unit tests, lint, the Connect tests and targeted probes on the combined commit. OWED: a real phone.

## *Rev 115* nightly-12312026-4, still version 74 (2026-12-31)
Dev: `"version": 74` stays, `"version-name": "nightly-12312026-4"`. Public: a quiet update 18 that keeps "Public Beta", with `--add-items`, released from the branch `beta-20261231` (`--branch`).
The user asked for everything finished to go to both, without a full probe or sweep, and left open questions to Fable while away.
**In, both:** 136 Rev 25 and 26 (color icons on lenses, nearly solid disks in the light style), 28 (icon disks keep their light on a solid taskbar) and 29 (New desk buttons),
10 (the app drawer starts at once from the overview on a fast display) and 169 Rev 3 (phone text in clipboard history).
**In, Dev only:** 136 Rev 27 (clear glass on every surface). Fable kept it out of the public beta until the user has seen the pictures. The next public release comes from master again once they have.
**Waiting for the user:** the lock signals (162 Rev 10), and dragging between desks in the overview, a new feature under the freeze.
Dev's What's New drops its oldest entry (cap 10). Checked with unit tests, lint and targeted probes. OWED: a real phone.

## *Rev 116* silent update, still version 74 nightly-12312026-4 (2027-01-01)
The user asked for "a quiet push to beta and dev", then to wait until every open session was done, and for no full probe or sweep. Dev keeps its version name, and its What's New gets no new items.
Public: a quiet update 20 that keeps "Public Beta", from the branch `beta-20261231` (`--branch`), with `--catalog` and not `--add-items`: one item was renamed, and both would have shown.
**In, both:** 136 Rev 30 and 102 Rev 5 (white disks behind color icons in the dark style, 85% icons without backgrounds; the What's New item about them is corrected), 19 Rev 22 (a drawn laptop for My Computer),
140 Rev 17 (Claude Code and Codex sessions in T3 Code; the user lifted the feature freeze for it), 136 Rev 32 (widget glass and icon lenses follow the wallpaper during a desk switch) and 136 Rev 33 (a faint line along the taskbar).
**Still Dev only:** 136 Rev 27 (clear glass), until the user has seen it.
Checked with unit tests, lint and targeted probes. OWED: a look at all five after update and logout, and T3 sessions with the real T3 Code app.

## *Rev 117* the clear glass goes public, still version 74 nightly-12312026-4 (2027-01-01)
The user: "add the clear glass to beta too". Dev changes only these notes. Public: part of the quiet update 20, released from master again with `--add-items`, which adds only "Clearer glass everywhere".
`beta-20261231` is no longer needed: 136 Rev 27 was all that master had and it didn't.

## *Rev 118* nightly-01012027-1, still version 74 (2027-01-01)
Dev: `"version": 74` stays, `"version-name": "nightly-01012027-1"`. Public: the quiet update 20 that keeps "Public Beta", from master, with a `--catalog` that has these items and "Clearer glass everywhere".
The user: "Hold beta and dev until they finish, then make a release", for every session in the queue, with no full probe or sweep. They were asleep; open questions went to Fable.
**In, both:** 136 Rev 34 (clear light Liquid glass, dark glass over dark wallpapers; the user picked D2 from a mockup, Fable compared the build with it), 136 Rev 35 (OSDs stay glass over a fullscreen app),
27 Rev 5 (one finger switches desks in the overview: a new feature the user asked for despite the freeze), 92 Rev 4 (sign-in codes from phone texts, issue #18), 59 and 60 (a red chip for a failed receive, a second Wi-Fi Direct join; needs the rebuilt Connect service),
18 (Drop-in opens at the size of its list above the pointer) and 12 Rev 82 (the desk strip is centered).
Public also gets 136 Rev 27 (clear glass) for the first time.
Dev's What's New drops its oldest entry (cap 10). Checked with unit tests, lint and targeted probes on the merged commit. OWED: a real phone, a real touchscreen, and the user's look at the light glass.
