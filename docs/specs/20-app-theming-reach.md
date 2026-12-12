# 20 App theming reach (Flatpak, named accent)

User report 2026-11-02: the color tint (dynamic color for apps, key `dynamic-color-apps`)
doesn't reach every app. Measured: Flatpak apps (most of the user's apps: Calculator,
Calendar, Loupe, Bitwarden, Signal, Telegram, …) can't read `~/.config/gtk-4.0` or
`~/.config/gtk-3.0` (`flatpak run --command=ls` shows nothing), so our `gtk.css` import never
loads there. Granting `--filesystem=xdg-config/gtk-3.0:ro --filesystem=xdg-config/gtk-4.0:ro`
makes both folders visible inside the sandbox (tested). Brave keeps its own colors in both
its Chromium and GTK modes (probe screenshots); a Brave/Chrome tint needs the
`BrowserThemeColor` policy in `/etc/<browser>/policies/managed/`, which needs root: out of
scope for this feature; the administrator helper (spec 09) currently configures GDM only.
Files: `features/dynamicColor.js`, probe steps. No new keys: everything follows
`dynamic-color-apps` (on = apply, off/disable = undo).

## Flatpak override
- While app theming is on, make sure the user-level global Flatpak override
  (`~/.local/share/flatpak/overrides/global`, a GKeyFile) has `xdg-config/gtk-3.0:ro` and
  `xdg-config/gtk-4.0:ro` in `[Context] filesystems` (a `;`-separated list; keep every other
  entry and group untouched; create the file and folder if missing). Use `GLib.KeyFile`,
  write atomically and async. Flatpak reads overrides at app start, so running apps pick it
  up when reopened (like gtk.css itself).
- Remember which entries we added in our own state file
  (`~/.local/share/andromeda/flatpak-override.json`, `{"added": [...]}`) and, when app
  theming is turned off or the feature is disabled, remove only those entries (if the user
  had them before, leave them). Removing the last entry leaves `filesystems=` out entirely
  (no empty key); remove an empty `[Context]` group only if we created it.
- Don't spawn `flatpak`; edit the file. If `~/.local/share/flatpak` doesn't exist (no
  Flatpak), do nothing.

## Named accent for portal readers
GNOME's `org.gnome.desktop.interface accent-color` (blue, teal, green, yellow, orange, red,
pink, purple, slate) reaches libadwaita apps without gtk.css, Qt 6.8+ and other portal
readers through xdg-desktop-portal. While app theming is on, set it to the named accent
nearest the palette's primary (compare hue in OKLCH/CAM16 against GNOME 47's accent hex
values: blue #3584e4, teal #2190a4, green #3a944a, yellow #c88800, orange #ed5b00, red
#e62d42, pink #d56199, purple #9141ac, slate #6f8396; choose slate when the primary's
chroma is below 16). Save the user's previous value first (in the same state file) and
restore it when theming is turned off or disabled. Only write when the value changes.
The probe's keyfile backend makes this safe to test; never touch the real setting from the
probe.

## Probe
With a temporary HOME (the probe already has one): enabling app theming adds the two
entries to a fresh `overrides/global` and records them; an existing file with
`filesystems=home;` keeps `home` and gains ours; disabling restores the original text
exactly; a pre-existing `xdg-config/gtk-4.0:ro` is not removed on disable. Accent: an olive
palette → `yellow` or `green` (whichever is nearer by hue), a low-chroma palette → `slate`,
disable restores the previous value.

## Live reload (user report 2026-11-06)
GTK4 loads `gtk.css` once per process, but `maybe_rerender_style_sheet()` reparses it when a provider's `prefers-*` property changes, and that re-reads `@import`ed files from disk (checked in GTK 4.24.1's source and with an isolated `Gtk.CssProvider`; not yet on a running app). So when the gtk-4.0 colors file changes, `_reloadRunningApps()` flips `org.gnome.desktop.a11y.interface reduced-motion` for 150 ms and restores it. The Shell masks the flip from JS via `lib/reducedMotionHold.js` so running animations can finish. A shell crash inside the 150 ms would leave the flipped value. GTK3 has no such path and still needs a reopen.

## Rev 2 (2026-11-23): Chromium in GTK mode recolors live
User report: Brave in GTK mode keeps the old palette after a wallpaper change until it restarts. Chromium
(`ui/gtk/gtk_ui.cc`, `GtkUi::OnThemeChanged`) clears its cached GTK colors only on the GtkSettings notifies
`gtk-theme-name`, `gtk-icon-theme-name` and `gtk-application-prefer-dark-theme`; the reduced-motion flip doesn't
reach it. Checked in a nested shell (Brave Origin in GTK 4 mode, adw-gtk3-dark, 2560x1600 at 1.667): after a
wallpaper change the shell recolored and Brave didn't; a 300 ms `icon-theme` round trip then recolored it.

- **Alias icon theme** `andromeda-reload` lives at `$XDG_DATA_HOME/icons/andromeda-reload/index.theme`. Enabling in
  user mode creates the icons directory and prepares the alias for Flatpaks launched afterward. Each flip
  refreshes it if its text differs.
  ```
  [Icon Theme]
  Name=Andromeda reload
  Comment=Andromeda switches to this for a moment so Chromium rereads GTK colors.
  Inherits=<current icon-theme>,hicolor
  Hidden=true
  Directories=
  ```
  Every lookup falls through to the user's theme, so nothing visibly changes while it is active.
- **When:** after `_reloadRunningApps()`'s 150 ms timeout restores `reduced-motion` (GTK must reparse the colors
  file first, then Chromium rebuilds its style contexts), and only while a Chromium-family window exists: set
  `org.gnome.desktop.interface icon-theme` to `andromeda-reload`. After another 150 ms, restore the saved user
  value or reset an originally unset key, provided the key still selects the alias. A reload requested
  meanwhile coalesces like the reduced-motion flip and runs once after the restore. If the session locks
  before the Chromium flip, unlock resumes that flip.
- **Chromium-family window:** any `global.get_window_actors()` window whose `wm_class` matches
  `/^(brave|chromium|chrome|google-chrome|microsoft-edge|msedge|vivaldi|opera|thorium|cromite)/i` (web apps carry
  the browser prefix, e.g. `brave-<id>-Default`). Without one, no flip: it makes the Shell and every app flush
  their icon caches (St `icon-theme-changed` re-renders icon plates, the tray and desktop icons), too costly for
  every wallpaper change.
- **Stale alias repair.** Enable in user mode and entry into user mode check for an alias left over from a
  previous instance. If the alias is still selected after the file read and the session is still in user
  mode, restore the first `Inherits` entry if usable or reset the key otherwise. An active flip manages its
  own restore.
- **Disable** cancels the pending timeout, discards any deferred Chromium flip, and uses the same conditional
  restore as the timeout. Delete the alias directory once the key selects another theme.
- User session mode only, like the existing reload.
- Known limits: Chromium in GTK 3 mode (`--gtk-version=3`) still needs a restart, since GTK 3 never reparses
  `gtk.css`; Electron apps that draw their own frame don't read GTK colors at all.
  A Flatpak started before the icons directory existed may show fallback icons for 150 ms on the first flip.

### Tests (Rev 2)
- Unit (`tools/dynamic-color-test.js` or the test file that covers `lib/appColors.js`): the wm_class matcher
  (brave-origin, brave-browser, brave-abcdef-Default, google-chrome, chromium-browser, microsoft-edge, vivaldi-stable
  match; org.gnome.Nautilus, firefox, code, kitty don't); the alias text for `MoreWaita` and for an empty value; the
  stale alias repair recovers the first `Inherits` entry or resets the key when there is no usable entry.
- Unit with the existing settings doubles: a reload with a Chromium window flips reduced-motion, then icon-theme to
  the alias, then back, in that order, and restores both on disable() mid-flip; without one, icon-theme is never
  written; overlapping reload requests coalesce into one additional flip. Test alias creation at enable,
  restore after a user edit or with an unset key, repair on unlock, and a lock during either the repair read
  or the interval before the Chromium flip.
- Manual (manager): nested shell with Brave in GTK mode; a wallpaper change recolors Brave within ~1 s.

## Rev 3 (2026-11-26): Googlebook surface tint, page on bright
User report: with a green wallpaper Nautilus and other libadwaita apps are one flat green; Googlebook's Files keeps
the sidebar tinted and the file list close to white. User picks (from mockups): Googlebook's tint everywhere, apps
and shell, with the app page on the bright surface so the sidebar separates from it like stock GNOME.

**Sources (public).** AOSP DocumentsUI `res/layout/fixed_layout_m3.xml`: the window and the 256 dp roots rail are
`colorSurfaceContainer`, the toolbar, file list and breadcrumb are `colorSurfaceBright` sections. AOSP
`frameworks/libs/systemui` monet `ColorScheme` builds its DynamicScheme with the 2025 color spec (phone platform);
material-color-utilities `ColorSpec2025`: tonal spot neutral chroma 5, neutral variant 8.5, plus per-role chroma
boosts (surfaceContainerLow 1.25, Container 1.4, High 1.5, Highest 1.7). Stock libadwaita 1.10 light: sidebar
`#ebebed` (L* 93), window `#fafafb` (98), view and card `#ffffff`.

### 3a One scheme, the 2025 spec, no extra tint
- `buildScheme()` constructs every style (standard, vivid, neutral) with spec version `'2025'` and platform `'phone'`
  (the vendored MCU already has `color_spec_2025.js`). Contrast levels stay as they are.
- Remove `NEUTRAL_CHROMA_SCALE` and the palette rescaling loop. The neutral palettes are the spec's own.
- Fix the stale comments: the header (says "2021 spec") and the chroma comment (Googlebook does not carry more tint).
- Shell and apps share the scheme, so the shell's recolored grays, tiles, notifications, menus and previews all
  follow. Expected side effects, accepted by the user: tertiary moves (green seed `#233b03`: `#386663` → `#6a5f27`),
  error becomes `#a73b21` light / `#f97758` dark, onSurface is a little softer (`#303429` light). The panel,
  overview and drawer come from the secondary/primary palettes and barely move.
- `features/media.js` (album-art scheme for the media chip) is out of scope: leave it.

### 3b libadwaita / GTK mapping (`adwaitaVariables()` and `gtk3Css()`)
| Variable (GTK 3 name) | Light | Dark |
|---|---|---|
| window-bg, headerbar-bg, headerbar-backdrop (`window_bg_color`, `headerbar_*`, `theme_bg_color`, `theme_unfocused_bg_color`) | surfaceBright | surfaceBright |
| view-bg (`view_bg_color`, `theme_base_color`, `theme_unfocused_base_color`) | surfaceBright | surfaceBright |
| sidebar-bg, sidebar-backdrop | surfaceContainer | surfaceContainer |
| secondary-sidebar-bg, -backdrop | surfaceContainerLow | surfaceContainerHigh |
| card-bg | surfaceContainerLowest | `layer(surfaceBright, onSurface, 0.06)` |
| dialog-bg, thumbnail-bg | surfaceContainerHigh | surfaceContainerHigh |
| popover-bg | surfaceContainer | surfaceContainer |
| overview-bg (new, GTK 4 only; AdwTabOverview) | surfaceContainer | surfaceContainer |
| all `*-fg`, accent, destructive, error, borders | unchanged roles | unchanged roles |

The secondary sidebar sits between the sidebar and the page in both modes (light T96 between 94 and 98, dark T12
between 9 and 18). Dark cards are one step above the page, like stock's white 8%. The comment above
`adwaitaVariables()` describes the new rule (Googlebook Files: base and rail on surfaceContainer, content on
surfaceBright) instead of "Android 16+ Settings".

Expected for seed `#233b03` (standard, standard contrast):
light: sidebar `#edefe2`, window/view `#fafaf0`, card `#ffffff`, secondary sidebar `#f3f5e9`, dialog `#e7eadb`;
dark: sidebar `#181b13`, window/view `#292e23`, card `#34392e`, secondary sidebar `#1d2118`, dialog `#1d2118`.

### 3c Widgets on the 2025 spec
Found while implementing: under the 2025 spec a dark `tertiaryContainer` (and, for vivid, `primaryContainer`) can be a
light tone, most often when tertiary falls in the yellow hues (green wallpapers). Text drawn in `onSurface` over those
fills drops to about 1.1:1.
- **Battery widget** (`lib/widgets/battery.js`): the percentage and name text over a device row's level fill uses the
  fill's own ink (`onPrimaryContainer` for this device, `onTertiaryContainer` for others) where it overlaps the fill,
  and `onSurface` over the unfilled `surfaceVariant` track. Draw each label clipped to the two regions so a label
  that straddles the fill edge changes ink at the edge. Hit/ink bounds stay one entry per label.
- **Widget chooser dial**: the face backdrop keeps at least 1.2:1 against `-widget-face` in every style and mode.
- `tools/widgets-test.js` builds every scheme with the shipped spec (`'2025', 'phone'`), and its contrast pairs check
  the on-container inks on their containers instead of `onSurface` on containers.

### Tests (Rev 3)
- Unit (`tools/dynamic-color-test.js`): for seed `0xff233b03` the light scheme gives surfaceContainer `#edefe2` and
  surfaceBright `#fafaf0`, dark `#181b13` and `#292e23`; the GTK 4 CSS for both modes carries the values above
  (sidebar, window, view, card, secondary sidebar, overview); GTK 3 CSS carries the same window/view/sidebar/card.
- Update every test that pins exact colors from the old scheme (dynamic-color, focus, performance tests, others found
  by `tools/run-unit-tests.sh`) to the new values. Don't loosen a test to make it pass: recompute its expected value,
  and keep each contrast assertion (text, focus rings, selected rows) passing on the new scheme.
- Manual (manager): nested shell, light and dark, Files (list, grid, Columns), Settings, a preferences dialog, a GTK 3
  app; shell QS, notifications, a menu, the drawer, a taskbar preview.

## Rev 4 (2026-11-27): Chromium location bar tone, dark mode switch recolors Chromium
User report (Brave in GTK 4 mode, light): the URL bar is the same color as the toolbar, wanted darker in both light
and dark. Separately: switching dark mode on doesn't recolor Brave until it restarts.

**Sources (public).** Chromium `chrome/browser/ui/color/linux/native_chrome_color_mixer_linux.cc` sets
`kColorToolbarBackgroundSubtleEmphasis` (the location bar fill) to `ui::kColorTextfieldBackground`;
`ui/gtk/gtk_color_mixers.cc` reads that from `GetBgColor("textview.view")`. The toolbar comes from the window
background. Since Rev 3 both are surfaceBright, so the location bar disappears into the toolbar.

### 4a Location bar one step off the toolbar
- `gtk4Css()` appends, after the `:root` blocks, a rule scoped to Chromium's own GTK window class:
  ```
  .background.chromium textview.view { background-color: <light surfaceContainerHigh>; }
  @media (prefers-color-scheme: dark) {
    .background.chromium textview.view { background-color: <dark surfaceContainerHigh>; }
  }
  ```
  surfaceContainerHigh in both modes (same role as dialog-bg): a darker tonal pill on the surfaceBright toolbar,
  like Googlebook Chrome's omnibox. GTK apps never carry `.chromium`, so their views keep `view-bg-color`.
- Chromium also uses this color for its other native text fields and for the stock New Tab Page background;
  accepted. GTK 3 mode (`--gtk-version=3`) is out of scope (`gtk3Css()` unchanged).
- Written only with app theming on, like the rest of the colors file; turning it off removes it.

### 4b A color-scheme switch recolors Chromium
`gtk4Css()` holds both modes, so a light/dark switch writes no file, `_reloadRunningApps()` never runs, and
Chromium keeps its cached GTK colors (GTK 4 apps follow `prefers-color-scheme` by themselves).
- On `org.gnome.desktop.interface` `changed::color-scheme` (user session mode, feature enabled), request a
  Chromium-only reload: the Rev 2 icon-theme alias round trip, without the reduced-motion flip. Start it 300 ms
  after the change so Chromium's GTK has applied the new scheme from the settings portal before Chromium rebuilds its
  style contexts.
- Same gates as Rev 2: only while a Chromium-family window exists; coalesces with a running reload (a reload in
  progress runs the Chromium flip once more after it finishes); outside user mode it is owed and runs on return to
  user mode; disable() cancels the 300 ms timeout and any owed flip, restoring the icon theme as Rev 2 does.
- Several switches within the 300 ms window run one flip.
- Accepted: with different light and dark wallpapers a switch also rewrites the colors file and runs the full
  Rev 2 reload, so Chromium may flip twice (once possibly before the new palette lands); the last flip always
  follows the new palette.

### Tests (Rev 4)
- Unit (`tools/dynamic-color-test.js`): the GTK 4 CSS carries the `.background.chromium textview.view` rule with the
  light surfaceContainerHigh outside the dark media block and the dark surfaceContainerHigh inside it; `:root`
  `view-bg-color` stays surfaceBright.
- Unit (the reload doubles in `tools/performance-test.js`): a color-scheme change with a Chromium window writes
  icon-theme to the alias and back after the delay and never writes reduced-motion; without one, nothing is written;
  two changes in the window give one flip; a change during a running reload gives exactly one extra Chromium flip;
  disable() during the delay writes nothing and leaves no source.
- Manual (manager): nested Brave in GTK 4 mode at 1.667: location bar visibly darker than the toolbar in light and
  dark; toggling color-scheme recolors Brave within ~1 s.

## Rev 5 (2026-11-27): darker dark mode for apps (A′)
User report: since Rev 3 the dark app page is too light. On surfaceBright (L* 18) it is lighter than stock libadwaita's
dark view (`#1d1d20`, L* 11) and window (`#222226`, L* 13). The user compared four darker options in mockups and picked
the manager's and Fable's recommendation, A′: keep Googlebook's order (page lighter than the sidebar) and move every
dark app surface down the 2025 scheme's surface ladder. **Light mode does not change** (the user also looked at four
light tweaks and kept Rev 3's light mapping).

### 5a Dark mapping (`adwaitaVariables()` and `gtk3Css()`, dark only)
| Variable (GTK 3 name) | Dark, Rev 3 | Dark, Rev 5 |
|---|---|---|
| window-bg, headerbar-bg, headerbar-backdrop, view-bg (`window_bg_color`, `view_bg_color`, `headerbar_*`, `theme_bg_color`, `theme_base_color`, `theme_unfocused_bg_color`, `theme_unfocused_base_color`) | surfaceBright | surfaceContainerHigh |
| sidebar-bg, sidebar-backdrop | surfaceContainer | surfaceContainerLow |
| secondary-sidebar-bg, -backdrop | surfaceContainerHigh | surfaceContainer |
| card-bg | `layer(surfaceBright, onSurface, 0.06)` | surfaceBright |
| popover-bg | surfaceContainer | surfaceContainerHighest |
| dialog-bg, thumbnail-bg | surfaceContainerHigh | surfaceContainerHighest |
| overview-bg (GTK 4 only) | surfaceContainer | surfaceContainer (unchanged) |
| all `*-fg`, accent, destructive, error, borders | unchanged | unchanged |

The light column of Rev 3's table stays exactly as it is. For seed `#233b03` the dark surfaces are, by lightness:
sidebar `#12140e` (L* 6) · secondary sidebar `#181b13` (9) · page `#1d2118` (12) · popover/dialog `#23271d` (15) ·
card `#292e23` (18). That is five consecutive roles about 3 L* apart. The dark `layer()` call for cards goes away.
Update the comment above `adwaitaVariables()` to say that dark mode drops the page to surfaceContainerHigh and the
rail to surfaceContainerLow (stock-dark lightness), while light keeps Googlebook's container/bright split.

### 5b Chromium location bar in dark
With the dark page on surfaceContainerHigh, Rev 4's dark location bar (surfaceContainerHigh) blends into the toolbar again.
In the `gtk4Css()` dark media block, `.background.chromium textview.view` becomes **dark surfaceContainerLow**
(`#12140e` for the seed). That is 6 L* below the toolbar, mirroring light, where the bar sits 6 below the page. The light
rule stays on surfaceContainerHigh. As in Rev 4, Chromium's other native text fields and its stock New Tab Page go
darker with it; accepted.

### Out of scope
The shell (panel, Quick Settings, notifications, menus, previews), light mode, `features/media.js`, and the Rev 4 reload logic.

### Tests (Rev 5)
- Unit (`tools/dynamic-color-test.js`): for seed `0xff233b03`, dark GTK 4 `:root` carries window/headerbar/view
  `#1d2118`, sidebar `#12140e`, secondary sidebar `#181b13`, card `#292e23`, popover/dialog/thumbnail `#23271d`, and
  overview `#181b13`. The dark GTK 3 CSS carries the same window/view/theme_bg/theme_base/sidebar/card/dialog/popover
  values. Light values are unchanged from Rev 3 (window/view `#fafaf0`, sidebar `#edefe2`, card `#ffffff`). The
  Chromium rule is light `#e7eadb` outside the dark media block and dark `#12140e` inside it.
- Recompute every other test that pins the old dark app colors. Don't loosen any assertion. Keep the contrast
  checks: onSurface on the dark page, card, popover and sidebar each stay at or above 4.5:1.
- Manual (manager): nested shell at 1.667, dark: Files (grid, list, Columns), Settings with cards and a subpage
  dialog, a context menu, a GTK 3 app, and Brave in GTK 4 mode (location bar visible against the toolbar). Light: unchanged.

## Rev 6 (2026-11-30): Chromium tab strip shows the selected tab
User report (Brave in GTK 4 mode, horizontal tabs, light): you can't tell which tab is selected.

**Cause (public sources).** Chromium `ui/gtk/gtk_color_mixers.cc` takes the frame (tab strip) color from
`GetBgColor("headerbar.header-bar.titlebar")` and the toolbar, which is also the active tab, from the window background
(`GetBgColor("")`). Its style contexts hang off `window.background.chromium` (`ui/gtk/gtk_util.cc`). Since Rev 3 the
headerbar and the window both use the page color (light surfaceBright, dark surfaceContainerHigh since Rev 5), so the
selected tab paints the same color as the strip around it. Stock Adwaita keeps them apart (light headerbar `#ebebed` on a
`#fafafb` window).

### 6a Frame one step off the toolbar
- `gtk4Css()` adds one rule next to the Rev 4 location bar rule, in both blocks:
  ```
  .background.chromium headerbar { background-color: <light surfaceContainerHigh>; background-image: none; }
  @media (prefers-color-scheme: dark) {
    .background.chromium headerbar { background-color: <dark surfaceContainerLow>; background-image: none; }
  }
  ```
  These are the same roles as the location bar. Light: the strip sits about 6 L* below the toolbar and the selected tab,
  like stock Adwaita and Googlebook Chrome. Dark: the strip is darker than the toolbar, as in Chrome's dark frame. The
  rule also covers `:backdrop` (its specificity beats libadwaita's `headerbar:backdrop`), so an unfocused window keeps
  the same contrast.
- GTK 4's Default theme paints the focused headerbar with an opaque gradient. Chromium samples the painted background,
  so the rule clears `background-image` to expose the frame color.
- GTK apps never carry `.chromium`, so their headerbars keep `--headerbar-bg-color`. The `:root` variables don't change.
- Out of scope: GTK 3 mode (`--gtk-version=3`, `gtk3Css()` unchanged), Chromium's "use system title bar" mode (it reads
  `menubar`), and `lib/appWindowShape.js` (its `.background.chromium headerbar.titlebar` padding rule stays).

### Tests (Rev 6)
- Unit (`tools/dynamic-color-test.js`): for seed `0xff233b03`, the GTK 4 CSS has a `.background.chromium headerbar` rule
  with light `#e7eadb` outside the dark media block and dark `#12140e` inside it. Each differs from that mode's
  `--window-bg-color`. `:root` `--headerbar-bg-color` stays the page color.
- Manual (manager): Brave in GTK 4 mode with horizontal tabs, light and dark: the selected tab stands out from the strip,
  and the inactive tabs' text stays readable.

## Rev 7 (2026-11-30): tinted Chromium frame, lighter in dark
User report (Chromium in GTK 4 mode, horizontal and vertical tabs): with Rev 6's dark strip (surfaceContainerLow, darker
than the toolbar) the tab strip and the vertical tab rail are still hard to see. The user compared mockups and picked a
tinted frame in both modes, like Chromium's Classic theme with a color: light **primary tone 90**, dark **primary tone 30**
(lighter than the dark toolbar, not darker). With the user's current wallpaper (seed 4283120619) that is light `#e3dfff` on a `#fcf8fe`
toolbar and dark `#444367` on a `#1f1f26` toolbar.

### 7a Frame colors
- The `.background.chromium headerbar` rule from Rev 6 keeps its selectors, its place in both blocks and
  `background-image: none`. Only the color changes:
  - light: the primary palette's tone 90 (was surfaceContainerHigh),
  - dark: the primary palette's tone 30 (was surfaceContainerLow).
- Tones come from the scheme's own `primaryPalette` (the same palette the primary roles use, including the Google Blue
  fallback for a gray seed), not from a fixed hue and not from a role whose tone moves with the contrast level.
- The location bar rule (`.background.chromium textview.view`) does not change: light surfaceContainerHigh, dark
  surfaceContainerLow. `:root` variables and `gtk3Css()` do not change. Rev 6's out-of-scope list still applies.
- Chromium paints the inactive tab text from the headerbar title color (onSurface): on tone 90 (light) and tone 30
  (dark) it stays above 4.5:1. The vertical tab rail uses the same frame color in Chromium's GTK mode (user's screenshot).

### Tests (Rev 7)
- Unit (`tools/dynamic-color-test.js`): for seed `0xff233b03`, the `.background.chromium headerbar` color equals that
  scheme's `primaryPalette.tone(90)` in light (outside the dark media block) and `primaryPalette.tone(30)` in dark
  (inside it), pinned as hex literals; each differs from that mode's `--window-bg-color` and from the location bar
  color; `background-image` stays `none`. onSurface on the frame color is at least 4.5:1 in both modes. The location
  bar assertions stay as they are.
- Manual (manager): Chromium and Brave in GTK 4 mode, light and dark, horizontal and vertical tabs (expanded and
  collapsed): the strip/rail is tinted, the selected tab stands out, inactive tab text is readable.

## Rev 8 (2026-11-30): folder and My Computer icons take the wallpaper colors
User request: the file-folder icons (Files, file choosers, the desktop's place and file items, the Files widget,
Andromeda's own settings) and the My Computer icon should follow the dynamic theme instead of Adwaita's fixed blue.
The user compared mockups (canvas NHZhwHXneZUdEeM6jE9BLR) and asked for all three tints, each tied to the existing
**Palette style** setting: Standard → A "wallpaper tones", Vivid → B "vivid", Neutral → C "calm".

### 8a Which icons and colors
- Sources are the installed Adwaita full-color SVGs, read at run time (first `Adwaita/scalable/<dir>/<name>.svg` found in
  `GLib.get_system_data_dirs()`), never copied into the extension:
  - `scalable/places`: `folder`, `folder-documents`, `folder-download`, `folder-drag-accept`, `folder-music`,
    `folder-pictures`, `folder-projects`, `folder-publicshare`, `folder-remote`, `folder-templates`, `folder-videos`,
    `user-bookmarks`, `user-desktop`, `user-home`.
  - `scalable/devices`: `computer` (the desktop's My Computer item asks for `computer` first).
- Only these Adwaita blues are replaced (case-insensitive, whole `#rrggbb` tokens): `#438de6`, `#62a0ea`, `#a4caee`,
  `#afd4ff`, `#c0d5ea`, `#1c71d8`. Every other color (the grays in `folder-remote` and `computer`, the dark parts of
  `computer`) stays. A source that holds none of these colors is skipped (Adwaita changed; better stock than wrong).
- Symbolic icons (`*-symbolic`) are not touched; the shell and GTK already color them from CSS.

### 8b Tints
Each blue keeps its own HCT tone `T` and chroma `C` (computed from the Adwaita hex). The palettes come from the
**Standard (Tonal Spot) scheme for the same seed**, built with `buildScheme(seed, false, 'standard', 'standard', ...)`
(Google Blue fallback for a gray seed included), whatever the shell's own style is, so the three tints match the
mockups:
- Standard: `primaryPalette.tone(T)`.
- Vivid: `Hct.from(primaryPalette.hue, C, T)`: Adwaita's saturation, the wallpaper's hue.
- Neutral: `secondaryPalette.tone(T)`.
The style is the **apps** style (`this._style('apps')`, so Custom uses `dynamic-color-apps-style`). Light and dark use
the same icons (Adwaita's folders don't change with the color scheme). Contrast level does not change them.

### 8c Where they go
- Write the tinted SVGs to `~/.local/share/icons/Adwaita/scalable/places/` and `.../scalable/devices/` (an overlay with
  no `index.theme`). GTK 4, GTK 3 and St find the theme's `index.theme` in the system dir but search each listed
  subdirectory in every base dir, user dir first, so these files win over the system ones for Adwaita and for themes
  that inherit it (including `andromeda-reload`). Never change `org.gnome.desktop.interface icon-theme` for this.
- Keep a manifest `~/.local/share/icons/Adwaita/.andromeda-tint` listing the files Andromeda wrote. Never overwrite or
  delete a file there that is not in the manifest (the user's own override wins). Remove the `Adwaita` overlay dirs
  only when they are empty afterwards.
- Writes are atomic (existing `writeText`), skipped when the content is unchanged, and serialized on the same
  `colorWrites` chain as the GTK app color files. Not on the greeter / lock-only paths (`this._greeter`), and only when
  apps are themed (same condition that writes `GTK_FILE`).
- When any tinted file changed, reload running apps and the shell's icons the way a GTK 4 CSS change already does
  (`_reloadRunningApps()`), once per apply (don't double-flip when the GTK CSS also changed in the same apply).
- Remove the tinted files (by manifest) wherever `_removeApps()` removes the app color files: dynamic color off, apps
  theming off, `disable()`. Then reload apps the same way if anything was removed.
- Uninstall runs the same folder tint removal, including SVGs owned by marker as described in 8d.
- No new settings key and no prefs row: the Palette style row already chooses the tint.

### 8d Fix round 1 (review of 3fcf8707)
- **Running GTK apps refresh at once.** GTK's icon cache rescans only when a theme dir's mtime changes and a lookup
  comes after its 5 s throttle, so the reduced-motion flip alone leaves open Files windows and file choosers on the
  old folders. When the icons changed in an apply, run the existing icon-theme round trip (`andromeda-reload`, then
  back) even with no Chromium window open: it is transient, keeps the user's theme, and is the same mechanism
  `_reloadChromium()` already uses. Still once per apply; Chromium's reload rides on the same flip.
- `_appReloadPending` keeps `iconsChanged` when requests coalesce (today it keeps only `gtk4Changed`).
- **Removal** (dynamic color off, apps theming off, `disable()`) adds no timers: removing the overlay files and the
  then-empty `~/.local/share/icons/Adwaita` changes what GTK's rescan sees, so apps drop the tint on their next lookup.
- **Ownership survives a crash.** Every generated SVG carries the comment `<!-- andromeda-tint -->` right after the
  root `<svg ...>` tag. A file counts as ours when it is in the manifest **or** carries that marker; files with neither
  are the user's and are never overwritten or removed. This covers a Shell exit between publishing an SVG and saving
  the manifest.
- Tests: unit — `tintAdwaitaSvg` output contains the marker; a marker-only orphan (not in the manifest) is replaced on
  apply and removed on teardown; a non-marker, non-manifest file is still untouched. Coalescing keeps `iconsChanged`.

### 8e Fix round 2 (review of the rebased branch)
- A reload requested outside user mode (lock screen: slideshow or time-of-day wallpaper changes the tint) is
  recorded, flags included (`gtk4Changed`, `iconsChanged`), and runs once on return to user mode, like the Chromium
  owed reload. Today `_reloadRunningApps()` returns before recording it.
- Uninstall reports failure when owned files stay: `syncAdwaitaTint(null, {strict: true})` still tries every removal,
  then throws one error naming what it couldn't remove; the uninstall step uses strict mode. Apply/teardown keep warning only.
- Staging files are ours by prefix: every sync deletes leftover `.andromeda-tint-*` staging files (regular files, not
  the `.andromeda-tint` manifest) in the overlay dirs before deciding whether a dir is empty.
- Not changed: a reload already queued when Color apps turns off may still run one round trip; it restores the user's
  theme and an app reload is due then anyway.

### Tests (Rev 8)
- Unit (`tools/dynamic-color-test.js` or a new `tools/folder-tint-test.js` run by `tools/run-unit-tests.sh`): a pure
  function (e.g. `tintAdwaitaSvg(text, style, scheme)` in `lib/appColors.js`) on a fixture SVG. For seed `0xff327f0e`:
  `#438de6` → standard `#739561`, vivid `#5a9b3d`, neutral `#829077`; `#62a0ea` → `#84a771` / `#73ac58` / `#93a288`;
  `#1c71d8` → `#5b7b4a` / `#3b821b` / `#69775f`. Grays (`#77767b`) are unchanged; a fixture with no Adwaita blue
  returns `null` (skipped); uppercase hex is matched.
- Unit: manifest handling: a pre-existing non-manifest `folder.svg` is never overwritten or removed.
- Manual (manager): Files and a GTK file chooser show tinted folders for Standard, Vivid and Neutral without a
  logout; the desktop's My Computer screen and folder items follow; turning dynamic color off brings Adwaita blue back.

## Rev 9 (2026-11-30): Chromium settles after a light/dark switch
User report (Brave Origin 1.100, Chromium 158, GTK 4 mode, vertical tabs; desktop): after Power Saver turned dark mode on
and off again, or after a manual dark → light switch, Brave's vertical tab rail stayed dark under a light toolbar until
the next wallpaper change. The same happens to Chromium 158.

**Cause (public sources).** Since Chromium 158 (`ui/gtk/native_theme_gtk.cc`, `CalculatePreferredColorScheme()`,
main@1719177) the browser UI's color mode comes from the GTK theme, not from the portal: `IsGtkThemeDark()`, whether the GTK
window background is dark at the moment `GtkUi::OnThemeChanged()` recomputes it. Our Rev 4 icon-theme flip is that moment.
Brave's rail and frame come from the Material palettes (accent seed + that color mode); the toolbar and location bar read
GTK colors lazily. When Brave's UI thread is busy during a switch (every tab restyles; slower on Power Saver), it handles
GTK's color-scheme change and our 300 ms flip in one burst, before GTK has restyled with the new
`prefers-color-scheme`, so it records the old mode and keeps it. Nothing later notifies it, since Chromium doesn't watch
`gtk-interface-color-scheme`.

**Nested evidence** (headless 2560x1600 at 1.667, Brave Origin 1.100.58, GTK 4 mode, vertical tabs, current master):
a plain light ↔ dark switch recolors Brave every time. Pausing Brave (SIGSTOP) for 1, 2 or 3 s across the switch to light
left it dark for good (rail `#1a281b`, toolbar `#262c23` under a light shell), 4 of 4 times. One more icon-theme round
trip after Brave resumed restored light (rail `#d3e7cf`, toolbar `#f9faf1`), 2 of 2 times; so did a `gtk-theme` round trip.
After that flip the window matched a freshly started light Brave apart from the caret.

### 9a A settle flip after the switch
- `changed::color-scheme` keeps the Rev 4 Chromium-only flip 300 ms after the change and also starts a second timer: a
  **settle flip** 2000 ms after the change. Several switches restart both timers, so a burst of switches still gives
  exactly two flips, the last one 2 s after the last switch.
- The settle flip is the same Chromium-only reload as Rev 4 (icon-theme alias round trip, no reduced-motion flip), with the
  same gates: app theming on, user session mode (outside it, owed and run on return like Rev 4), and a Chromium-family
  window present when it runs. A reload that is running when it fires coalesces as Rev 4's does (one more Chromium flip
  after it finishes).
- disable() removes the settle timer too and writes nothing for it.
- Only a color-scheme switch schedules it. Wallpaper and palette reloads (Rev 2) are unchanged: they don't change the
  color mode, and a slideshow would double their cost.
- Cost: one more icon-theme flush in Shell and apps per light/dark switch, only while a Chromium-family window exists.

### Out of scope
GTK 3 mode (`--gtk-version=3`), the Rev 2 reload, the CSS (`gtk4Css()`/`gtk3Css()`), and `features/darkTheme.js` (Power Saver
and the schedule only write `color-scheme`).

### Tests (Rev 9)
- Unit (the reload doubles in `tools/performance-test.js`, next to the Rev 4 cases): a color-scheme change with a Chromium
  window writes the icon-theme alias and back after 300 ms, and once more after 2000 ms; never reduced-motion. Two rapid
  changes give exactly two flips (both timers restart). Without a Chromium window or with app theming off, nothing is written
  and no timer is left. A settle timer firing during a running reload adds exactly one Chromium flip after it. A lock before
  the settle timer fires defers it to unlock. disable() between the two flips writes nothing more and leaves no source.
- Manual (manager): the nested Brave check above with the 1 s pause: Brave returns to light within ~2.5 s of the switch.
  Live (after logout): Power Saver on then off, and Dark Style on then off, with Brave in GTK 4 mode and vertical tabs: the
  rail and toolbar return to light.

## Rev 8b (2026-11-30): plain folders too
User: "the new accent colors on nautilus didn't apply to all of the folders ... only the main folders are tinted,
but folders (like root) are not". GIO gives every ordinary directory (`/`, `/usr`, any plain subfolder) the icon list
`inode-directory, folder, ...`, and Adwaita 51 ships `scalable/mimetypes/inode-directory.svg` (byte-identical to
`places/folder.svg`), so the stock blue file wins before the tinted `folder`.
- Tint `scalable/mimetypes/inode-directory.svg` too, with the folder mapping, in the same overlay
  (`~/.local/share/icons/Adwaita/scalable/mimetypes/`), the same manifest, reload, removal (`_removeApps()`, feature
  off) and Uninstall sweep as the Rev 8 files. Nothing else in `mimetypes/` is tinted.
- Tests: extend the Rev 8 tests (dynamic-color, uninstall) to cover the new path.

## Rev 10 (2026-12-01): Chromium in GTK 3 mode gets the tab strip and location bar colors
User report (Chromium 158 Flatpak, GTK theme, horizontal tabs, desktop): the selected tab is hard to tell apart from
the others, and the location bar (omnibox) can't be seen.

**Cause.** The Flatpak `org.chromium.Chromium` runs on `org.freedesktop.Platform` 25.08, which ships GTK 3 only, so
Chromium uses its GTK 3 backend. The Rev 4/5 location bar rule and the Rev 6/7 frame rule live only in `gtk4Css()`;
`gtk3Css()` maps window, view and headerbar all to the page color, so the strip, the selected tab, the toolbar and the
location bar paint one color (nested at 1.667: strip, toolbar and location bar all `#f9faf1`). Chromium's GTK 3 path
uses the same selectors as GTK 4 (`ui/gtk/gtk_util.cc` adds the `chromium` class to every node it builds under
`window.background`; `ui/gtk/gtk_color_mixers.cc` reads `headerbar.header-bar.titlebar` for the frame and
`textview.view` for the location bar). Nested proof: appending the two rules below to `~/.config/gtk-3.0/gtk.css`
tinted the strip, made the selected tab stand out and gave the location bar its fill.

### 10a The same two rules in `gtk3Css()`
- `gtk3Css(c, isDark)` appends, after the `@define-color` lines, the colors of the variant it is written for:
  ```
  .background.chromium textview.view { background-color: <isDark ? c.surfaceContainerLow : c.surfaceContainerHigh>; }
  .background.chromium headerbar { background-color: <c.chromiumFrame>; background-image: none; }
  ```
  These are exactly the GTK 4 values of that mode (Rev 5b location bar, Rev 7 frame: light primary tone 90, dark
  primary tone 30), so Chromium looks the same in GTK 3 and GTK 4 mode. GTK 3 has no media queries, so there is no
  dark block; the file already follows the desktop variant.
- GTK 3 apps never carry `.chromium`, so their headerbars and views keep the `@define-color` values. The
  `@define-color` lines don't change.
- Unchanged: `gtk4Css()`, `lib/appWindowShape.js`, the reload logic (Revs 2, 4, 9).
- Known limit (unchanged from Rev 2): GTK 3 reads the user `gtk.css` once at startup, so Chromium in GTK 3 mode picks
  up a new wallpaper or light/dark variant only after a restart.

### Tests (Rev 10)
- Unit (`tools/dynamic-color-test.js`, next to the Rev 7 GTK 4 assertions): for seed `0xff233b03`, `gtk3Css()` for
  light carries `.background.chromium textview.view` with `#e7eadb` and `.background.chromium headerbar` with
  `primaryPalette.tone(90)`; for dark `#12140e` and `tone(30)`; each equals the GTK 4 rule of the same mode, differs
  from that mode's `window_bg_color`, and the headerbar rule has `background-image: none`. The `@define-color`
  assertions stay as they are.
- Manual (manager): nested at 1.667, Flatpak Chromium (GTK 3), light and dark: tinted strip, selected tab stands out,
  location bar filled.

## Rev (2026-12-01): reduce Shell restyles on wallpaper changes

Spec 03's notification probe saw roughly seven `St.ThemeContext::changed` emissions per wallpaper change.
`_setTheme()` accounted for one when it installed the generated stylesheet. The desktop `accent-color`
write from `writeAppReach()` accounted for another when the nearest named accent changed. Five came
from the icon path in that trace. An explicit rescan and St's lookup-time directory checks can
invalidate the texture cache, and selecting and restoring the GTK reload alias previously invalidated
it again. St queues a stage-wide style invalidation for every `icon-theme-changed` it receives.
[St theme context](https://github.com/GNOME/gnome-shell/blob/51.1/src/st/st-theme-context.c)
[St icon theme](https://github.com/GNOME/gnome-shell/blob/51.1/src/st/st-icon-theme.c)

- Finish the Settings/About SVG writes and the Adwaita overlay before requesting the GTK alias.
  In the user session that round trip also invalidates St's icon cache. If the session defers the
  alias or the write fails, use an explicit St rescan. Advance the watched user icon directory
  timestamp when needed so even a file-only update evicts the cached textures.
- Publish the generated stylesheet and write the desktop accent once each when they change. The
  GTK4 reduced-motion round trip, Chromium reload timing, and the icon-theme alias and restoration
  writes run through the existing app reload path. Both writes reach GTK and St through the normal
  settings notifications.
- Recheck the apply's lifetime after the asynchronous icon directory timestamp update and before
  rescanning St. Stock-icon restoration can refresh St when the feature is off and skips that
  refresh if Shell shutdown starts during the update.
- Known limit (Beta 4.1.3 crash fix): the former settings emission hook interfered with stock
  listeners and caused the Shell to crash in GnomeWallClock. The alias now also reaches the Shell's
  private icon loaders, so the tray can rebuild. St independently queues a stage-wide restyle on
  icon-cache changes, so the GTK round trip can bring the total above the two-restyle target.
  GNOME 51 exposes no API to batch those stage invalidations with the stylesheet or accent update.
  All stock signal delivery runs normally.
- The unit checks count restyles and refreshes for a combined apply, an identical apply, and an
  icon-only apply. They verify both alias writes reach GTK and Shell observers without signal
  blocking or emission hooks, and hold the timestamp update open across shutdown. The
  `dynamicColorPerformance` probe reports the `St.ThemeContext::changed` count before the alias
  and the full count against the two-restyle target. It observes both alias writes in St.
- **Budget (2026-12-01, after the GnomeWallClock crash):** the extension never blocks signal handlers it didn't connect,
  so the GTK icon-theme alias round trip still restyles the Shell twice. A wallpaper apply costs at most 4 full-Shell
  restyles (was ~7): at most 2 for the stylesheet and the icon refresh, plus 2 from the alias round trip. The probe check
  `perf: one wallpaper apply restyles the Shell at most four times` enforces 4 in total and 2 before the alias.

## Rev 11 (2026-12-03): yellow wallpapers no longer paint the light page bright yellow

With the coast wallpaper (seed `#767a30`, HCT hue 114) every light GTK page, the taskbar and other
surfaceBright fills came out `#ffffd3` (chroma 18.5) instead of a near-white neutral. The 2025 color
spec puts light `surface`/`surfaceBright` at tone 99 for yellow hues (`Hct.isYellow`: 105 <= hue < 125).
At tone 99 `Hct.from()` fails to solve for those hues and falls back to the most chromatic in-gamut
color, whatever chroma was asked for. `TonalPalette.tone()` already special-cases yellow at 99 (average
of tones 98 and 100), but `ColorCalculationDelegateImpl2025.getHct()` in the vendored
`lib/material-color-utilities/dynamiccolor/dynamic_color.js` calls `Hct.from()` directly and skips it.

- For tone 99 with `Hct.isYellow(hue)`, `getHct()` builds `TonalPalette.fromHueAndChroma(hue, chroma)` (chroma already multiplied by
  `chromaMultiplier`) and returns `Hct.fromInt(palette.tone(99))`; every other role keeps `Hct.from()`, so the yellow-99 case applies to
  every role. Mark the change with a one-line `// Andromeda:` comment (vendored file).
- Expected for seed `#767a30`, light, standard style + contrast: `surfaceBright` and `surface` are within
  6 HCT chroma of the multiplied neutral chroma (no longer 18.5); about `#fefcf3`. Non-yellow seeds are
  unchanged (`#3a6ea5` light `surfaceBright` stays `#f9f9fe`).
- Unit test in `tools/dynamic-color-test.js`: for seeds `#767a30` and one more yellow-hue seed, light
  `surfaceBright` and `surface` chroma < 10; `#3a6ea5` light `surfaceBright` equals `#f9f9fe`.
- The new generator output changes the palette cache id, so the cache regenerates on the next apply.
  If the cache id does not cover the vendored library, bump whatever generator version input it uses.

## Rev 12 (2026-12-07): My Computer keeps Adwaita's colors
User: "Remove dynamic colors for My Computer as well" (after spec 19 Rev 16/17 took the tint off Settings, About and
Tips). Rev 8 stops tinting `scalable/devices/computer.svg`; the folder icons (`places/*`, `mimetypes/inode-directory`)
keep the wallpaper tint. So My Computer shows stock Adwaita blue wherever `computer` is drawn: the desktop tile (when
spec 31 Rev 44 falls back to `computer`), Files' Computer page on a desktop chassis, file choosers.
- `devices/computer` stays in the overlay's walk (`ADWAITA_ICONS` or a separate retired list) but is never written:
  on every apply, an overlay file Andromeda owns (in the manifest, or carrying the tint marker) is deleted and dropped
  from the manifest, exactly as the `wanted === null` path does today; a user's own file without the marker is never
  touched. The icon reload runs once when that delete changed something, as for any other overlay change.
- The Uninstall sweep and `_removeApps()` (feature off) keep covering `scalable/devices/computer.svg`, so an old
  tinted copy is removed on uninstall too.
- Tests: `performance-test.js` (the Rev 8 overlay test) expects no tinted `devices/computer.svg` after an apply and a
  manifest without it, and an existing marked `devices/computer.svg` deleted by the next apply; folders are still
  tinted. `uninstall-test.js` keeps its `devices/computer.svg` orphan case.

## Rev 13 (2026-12-09): preserve Reduce Motion changes during app recoloring

When the GTK4 reload ends or Dynamic Color is disabled during the 150 ms flip, restore the saved
`reduced-motion` preference only if the temporary user value is still present and no later change
was signaled. A change or reset during the hold takes precedence, even if a later edit saves the
temporary value again. If the preference was unset before the flip and restoration is needed,
clear the temporary user value to return to the system default. The Shell observes the resulting
preference when the hold ends.

`tools/performance-test.js` checks timeout and disable with an unset preference, an intervening
change, a reset that leaves the effective value unchanged, and edits that return to the temporary
value. It also checks that the watcher is disconnected on timeout, disable, and a failed flip.

## Rev 14 (2026-12-11): a crash or logout mid-flip no longer leaves Reduce Motion on

User report: Quick Settings and the other top bar menus stopped animating. The user's real
`org.gnome.desktop.a11y.interface reduced-motion` was `reduce`, and Andromeda has no control that sets it.
`_reloadRunningApps()` flips the key for 150 ms (Live reload, Rev 13); the restore runs only in that timeout or in
`disable()`. A Shell that exits, crashes or is killed inside the window keeps the flipped value for good, and every
motion check in Andromeda and in GTK4 apps then sees Reduce Motion. The icon-theme alias (Rev 2) already has a
stale repair; reduced-motion gets the same.

- **Journal key.** New string key `app-reload-motion` in `org.gnome.shell.extensions.andromeda`, default `''`, no
  prefs row (internal state, like other unlisted keys). It holds JSON `{"before": <serialized user value or null>,
  "temporary": "<the flipped string>"}`, where `before` is `motion.before` printed with `GLib.Variant.print(true)`
  (null when the key had no user value).
- **Write before the flip.** In `_reloadRunningApps()`, write the journal before `set_string(key, motion.temporary)`.
  Both writes go to the same dconf service in order, so a flip that reached disk always has its journal. If the
  flip fails (`flipped` false), clear the journal.
- **Clear after the restore.** `_restoreAppMotion()` clears the journal (`reset`) after a successful restore or
  when the user value has changed. Disable's restore goes through the same function.
- **Stale repair on start.** Where the stale icon alias is repaired (enable in user mode, and entry into user mode:
  the `_prepareReloadIconTheme()` call sites), also repair a stale journal when no reload of this instance is active
  (`!this._appReload?.motion`): if the journal parses and the user value of `reduced-motion` is still exactly
  `temporary`, restore `before` (`set_value` of the parsed Variant, or `reset` when null). A journal that doesn't
  parse is cleared. A value other than `temporary` means the user changed it since, so it is kept. Log one
  `console.warn` line when a stale value is restored.
- Lock, unlock and the login screen: the greeter never flips (user mode only) and reads its own dconf; nothing new
  there. The lock screen keeps the extension enabled, so no repair runs at lock.

### Tests (Rev 14)
- `tools/performance-test.js` (the existing reload doubles): the journal is written before the flip and cleared by
  the timeout restore, by disable mid-flip, by a diverged change and by a failed flip; a stale journal with the key
  still at `temporary` restores a set `before` and resets an unset one; a stale journal with the key changed keeps
  the value and clears the journal; an unparsable journal is cleared; a repair never touches the key while this
  instance's own flip is active.
- `glib-compile-schemas --strict --dry-run schemas/`.
- Probe: the reload steps in `tools/probe/` that flip reduced-motion (run by the manager via `select.sh`).

**Review fixes.** `Gio.Settings.sync()` flushes the journal before the flip and flushes the restored preference
before the journal is cleared, including during stale repair. The first user edit during the flip clears and
flushes the journal immediately, so a later crash preserves the user's choice even if it matches the temporary
value. User-session startup repairs a pending journal even when Theme colors is off. Uninstall uses the same
repair before resetting Andromeda settings.

**Review fixes, round 2.** After syncing the journal, the reload reads it back and flips reduced motion only
when the saved text matches the journal it just wrote. A failed check skips the motion step and lets any pending
icon refresh continue. Both the live restore and stale repair read the user value after syncing a restore.
If it still holds `temporary`, they log one warning and retain the journal. Later app reloads skip their motion
step while that journal is pending. `repairMotionJournal()` returns `false` for a blocked restore and `true` when
recovery is complete. Uninstall reports a blocked restore as a partial failure and preserves the Andromeda settings
for a retry. The Theme colors fallback also repairs on entry into user mode when the feature is inactive.
A GTK4-only update still runs Chromium's icon-theme alias round trip when the reduced-motion flip is skipped.

**Known limit.** If Shell crashes after the journal lands and before the flip, and the user chooses `temporary`
in that same window, repair restores `before`. dconf has no cross-schema atomic write, so this case is accepted.

The round 2 tests cover a journal lost at sync, blocked live and stale restores, an uninstall retry, and fallback
repair when returning to user mode with Theme colors off.
