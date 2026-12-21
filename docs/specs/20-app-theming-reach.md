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

The round 2 tests cover blocked live and stale restores, an uninstall retry, and fallback repair when returning to
user mode with Theme colors off.

### Rev 14b (2026-12-15): Shell doesn't wait for dconf
This replaces what the review fixes above say about `Gio.Settings.sync()` in Shell.

**Cause.** `Gio.Settings.sync()` blocks the main thread until dconf-service has answered, with no timeout. With that
service stopped (`kill -STOP`), Shell 51 stayed in `g_settings_sync` after an app color change, and at a sign-out
systemd killed it after 5 s. GNOME then turns extensions off for the next session.

**Change.** Nothing that runs in Shell calls it, and `tools/lint.sh` rejects it outside `tips/`, `lib/uninstall.js` and
`lib/updatePreferences.js`, which run in their own processes. The journal doesn't need it: dconf sends one process's
writes in order, and merges the ones it hasn't sent into a single change. So what reaches the disk is always one of: the
journal alone, the journal and the flip, the journal and the restored preference, or neither. The stale repair handles
each. Checked against dconf 51.0 on a private bus: with the service stopped and the writer killed 0 to 30 ms after the
flip or the restore, the disk never had a flip without its journal.

`repairMotionJournal()` takes an optional callback that runs between the restore and its check. Uninstall passes
`Gio.Settings.sync()`, because it erases the journal's key right after.

**The restore waits for the flip, without blocking.** dconf merges the writes it hasn't sent yet. With a slow disk the
restore after 150 ms could cancel a flip that was still waiting, and open GTK4 apps kept the old colors. `whenStored()`
(`lib/dconfStored.js`) tells when dconf has stored everything up to now: it writes a new value to one of the internal
keys `stored-mark-1` to `stored-mark-3` and waits for the `ca.desrt.dconf.Writer.Notify` signal that dconf-service sends for
each stored key. A signal doesn't say whose write it was, so the changed key itself can't tell. A mark stays taken until
its signal comes or dconf drops the write, so a late one never counts for a newer change. Locked marks are skipped. Uninstall runs in
its own process and has its own key, `stored-mark-uninstall`. The 150 ms start at the flip's mark. Without it the restore
runs after 5 s. The next reload waits for the restore's mark in the same way, because dconf would merge a restore that it
hasn't sent with the next flip. Other settings backends (nested
shells and probes use `keyfile`) keep the plain 150 ms.

**Limits.** Shell no longer notices a write that dconf accepted and then failed to store, such as on a full disk. If the
user changes Reduce Motion in another process during the flip, that choice can still lose against a flip dconf hasn't
stored yet; if Shell also dies before the cleared journal is stored, the stale repair puts the old value back. Both
windows end with dconf's next answer, and `sync()` had a shorter version of them.

## Rev 15 (2026-12-12): Chromium's title bar stays readable after a High Contrast switch

Report: with Brave in GTK 4 mode and dark style, switching High Contrast on or off can leave dark window buttons on the
dark title bar until Brave restarts.

**Cause.** Not Andromeda: without it, the same switch turns Brave's whole window light on a dark desktop (Brave Origin
158.1.100.62, GTK 4.24.2). Its GTK drops to the light base theme, while `prefers-color-scheme` still answers dark. Andromeda
paints the title bar from that media query, so the bar stayed dark under light-theme ink. An icon theme flip
(`_queueChromiumReload()`) doesn't help: Chromium redraws its window buttons only on `gtk-theme-name` and
`gtk-application-prefer-dark-theme`.

**Change.** `gtk4Css()` names the ink beside the background, in both schemes, for Chromium's windows only: the header bar,
its labels and the window buttons use `onSurface`; `button:backdrop` uses 50% of it, so unfocused buttons still dim.
Hover and press fills are 8% and 16% of the same ink, so they don't keep the light theme's fill when App window shape is
off.

Brave can keep the light GTK base theme until it restarts. Chromium decides when to reload that theme and uses
it for the toolbar, menus and address bar ink. The address bar uses Chromium's white popup when focused.
[Rev 17](#rev-17-2026-12-14-chromiums-selected-text-stays-readable) adapts the selection fill to the sampled ink
in both field states.

### Tests (Rev 15)
- `tools/dynamic-color-test.js`: ink, unfocused ink, hover and press fills in both schemes.
- Nested shell at 1.6666667 with a throwaway Brave profile: High Contrast on and off several times in dark and light, focused
  and unfocused; hover and press with App window shape off.

## Rev 16 (2026-12-13): Chromium's whole palette follows the wallpaper
User report (Brave in GTK 4 mode, light): the app menu has green cards, buttons and links on a cream background. The
sidebar and the address bar's focus ring are the same green.

**Cause (public sources, reproduced in a nested shell).** Chromium takes the menu background from GTK
(`ui/gtk/gtk_color_mixers.cc`, `popover.background.menu contents`), which is ours. Everything else comes from a Material
palette seeded with `NativeTheme::user_color()`: the settings portal's `accent-color` (`ui/linux/portal_settings_linux.cc`),
and GTK's accent only when the portal has none. GNOME answers with one of nine named accents, so `#65682a` became
green `#3a944a`.

### 16a A settings portal backend answers the exact accent
`lib/accentPortal.js`, owned by `DynamicColorFeature`. Active while the feature is enabled outside the greeter and
`dynamic-color-apps` is on, lock screen included.

- **D-Bus:** own `org.gnome.Andromeda.Portal` on the session bus and export `org.freedesktop.impl.portal.Settings`
  (version 2: `ReadAll`, `Read`, `SettingChanged`) at `/org/freedesktop/portal/desktop`. It knows only
  `org.freedesktop.appearance` `accent-color`, type `(ddd)`. `ReadAll` honors its namespace filter (empty list or empty
  string = everything, `org.freedesktop.*` globs); `Read` of any other key returns `org.freedesktop.portal.Error.NotFound`,
  and the portal then asks GNOME's backend. Answers come from memory, never from disk.
- **Value:** the light apps scheme's `primary`, in both light and dark: it is only a seed, and one value means a color
  scheme switch changes nothing. Below chroma 16 its hue is noise, so the value is GNOME's slate, as `nearestAccent()` picks.
- **Before the first palette** there is no value: `ReadAll` answers an empty dict and `Read` NotFound.
- **Change signal:** emit `SettingChanged` when the value changes. GNOME's backend also emits its named accent after each
  `accent-color` write, later than ours, and the portal forwards both. So listen to `org.freedesktop.portal.Desktop`'s
  `SettingChanged` for `accent-color` and emit ours again whenever the forwarded value differs from it (compared at 8 bits
  per channel, so our own echo ends the exchange).
- **Files**, written with the other app files and serialized with them:
  - `$XDG_DATA_HOME/xdg-desktop-portal/portals/andromeda.portal`
  - `$XDG_DATA_HOME/xdg-desktop-portal/portals.conf`. Fixed text: a marker comment, `[preferred]` and
    `org.freedesktop.impl.portal.Settings=andromeda;`. Since xdg-desktop-portal 1.21 each directory gives one config and
    they are merged per interface (`xdp_portal_config_find_all()`), so GNOME's Settings backend and every other portal still
    come from the system's file. Nothing is copied from it. GNOME 51 systems ship 1.22.
  - The data directory comes after `$XDG_CONFIG_HOME` and `/etc`, where users and administrators write theirs, and before the
    system's data directories. So any config they write, now or later, is read before ours, and ours never hides it.
  - A `portals.conf` there without our marker isn't ours: log one line, keep it, install nothing and leave the named accent.
  - A failed write is logged and tried again on the next apply.
- The portal reads these files when it starts, so the first enable takes effect at the next sign-in. Don't restart it: apps
  hold open requests. When nobody owns the name, the portal logs one warning and GNOME's accent is used.
- **Off** (the key, the feature, or the extension disabled): drop the name and the object, delete both files (the config only
  with our marker). Only a `disable()` that itself happens while the Shell shuts down, with the key still on, keeps the files,
  or the next sign-in would start without them. Turning the key off and signing out at once still removes them.
- Before dropping the name, stop correcting forwarded signals and emit the color of the current gsettings accent. Restoring
  the same named accent writes nothing, so GNOME sends no signal and a running Chromium would keep the exact color.
- **Uninstall** (`lib/uninstall.js`) removes both files under the same rule; `USER_STEPS` counts the new steps.
- The gsettings accent stays as it is: it still colors GTK 3, icons and apps that read gsettings.

### 16b Chromium's menu background
Chromium's cards sit between our menu tone and its own surfaces: in light they barely stand out, and in dark the "Tools and
actions" cards disappear. For Chromium's windows only, the menu takes the page tone in light (`surfaceBright`) and the rail
tone in dark (`surfaceContainerLow`):
- `gtk4Css()`: `.background.chromium popover.background.menu contents` in both schemes, with `background-image: none`, since
  Chromium samples the painted background.
- `gtk3Css()`: the same tone on Chromium's `menu` node.

**Known limits.** On a wallpaper change Brave can show the named accent for a moment, between GNOME's signal and ours.
If a user's own config picks another Settings backend, reads follow it, but the portal still forwards our change signals.
Turning app colors off and signing out during a slow write can leave both files; the next sign-in removes them.

### Tests (Rev 16)
- Unit, `tools/accent-portal-test.js`, files plus a private bus: the fixed texts and paths, nothing written under the config
  directory; a `portals.conf` without our marker kept by install and removal; namespace filter; NotFound; no value yet; a
  foreign forwarded value makes one more signal and our echo none; the named accent is the last signal before the name goes.
- `tools/dynamic-color-test.js`: the menu rules in both schemes and GTK 3; the slate case; files gone when apps turn off, also when
  `disable()` during shutdown cancels the queued apply, and kept by a disable during shutdown with the key on; a failed install is
  tried again. `tools/uninstall-test.js`: both files, and a user's own config kept.
- Manual (manager): nested Brave with the glow-up flags and without, GTK 4 and GTK 3, light and dark, a live wallpaper change,
  and turning the key off.

## Rev 17 (2026-12-14): Chromium's selected text stays readable
User report (Brave Origin 1.101.63, Chromium 159, GTK 4 mode, dark): selected text in the address bar is hard to read.
Screenshot: selection `#f5ba96` (our dark `--accent-bg-color`) under text `#f8e1d5` (`--view-fg-color`), about 1.1:1.

**Cause (public sources, reproduced in a nested shell).** `ui/gtk/gtk_color_mixers.cc` takes the selection background from
`textview.view:focus:focus-within text:focus:focus-within selection:focus:focus-within`, but in GTK 4 the selection
foreground from the `text` node above it, so selected text keeps the ordinary text color. Our accent is light in dark
mode and dark in light mode, so the two nearly match in both. The same colors reach web pages (`GtkUi` hands the text
field selection colors to Blink), and the inactive window reads `text:backdrop selection:backdrop`.

### 17a A tonal selection under the ordinary text color

Chromium's selection uses the `chromiumSelection` role from `buildScheme()`, light primary tone 90 and dark
primary tone 30. GTK 3 applies this tone as the fill and sets `onSurface` on the selection node, where Chromium
samples the ink.

Version 45 makes the GTK 4 selection inherit the sampled `text` node's ink and uses that color to compute the
fill. Its lightness moves opposite to the ink's lightness and mixes in 15% of `chromiumSelection` for a wallpaper
tint. The same rule matches focus and backdrop. If Brave falls back to light GTK after a High Contrast switch,
dark ink gets a light fill even while the desktop's scheme is dark.

With the test's olive wallpaper in dark mode, black focused ink gets `#d0d3cd` at 13.88:1 and dark-gray backdrop
ink (`#333333`) gets `#b0b2ac` at 5.90:1. The previous fixed selection gave those inks 2.25:1 and 1.35:1.
Themed dark ink (`#e4e7d7`) gets `#42453f` at 7.76:1. Rules are scoped to `.background.chromium`.

**Background it sits on.** While the address bar is focused, Brave draws it in the popup's own color (`#202124` dark,
white light), not in our `textview.view` tone, so the selection tone is chosen against that. A later change of the
unfocused field tone (for example dark secondary tone 35) doesn't need a new selection tone.

**Out of scope.** The address bar popup (suggestions) keeps Chromium's own neutral colors: its background is computed
from the omnibox text color (`chrome/browser/ui/color/omnibox_color_mixer.cc`, near-black in dark, white in light),
nothing GTK draws. Nested: the same with Brave's flags, without them and in Classic mode.

### Tests (Rev 17)
- `tools/dynamic-color-test.js` verifies the GTK 3 tone 90/30 rule and at least 4.5:1 with `onSurface`. For GTK 4
  it checks the inherited ink and calculates at least 4.5:1 for themed ink and for focused and backdrop samples
  from light and dark GTK.
- Manual (manager): nested Brave, GTK 4 and GTK 3, light and dark: part of a typed address selected, and selected page text.

## Rev 18 (2026-12-14): Brave's tab strip, toolbar and address bar take Googlebook Chrome's roles ("G2 + L2")
User decision (laptop, 2026-12-14), mockups on the user's own screenshot: https://claude.ai/artifact/9mpbK4gWwZu6HyyJMbcMA2.
**Problem:** with horizontal tabs, Brave's dark tab strip is a bright band: Rev 7 paints `.background.chromium headerbar` with
primary tone 30 (#663d21 on the user's brown wallpaper) over a #32221a toolbar, and the dark address bar (surfaceContainerLow)
has 1.13:1 against its frame.
**Source rule:** Chromium `ui/color/sys_color_mixer.cc`, themed accent case: header = Secondary90 light / Secondary12 dark; base
(toolbar and active tab) = Neutral98 light / Secondary25 dark. A real Googlebook Chrome capture matches in light.

| Role | Dark | Light | Rule |
|---|---|---|---|
| Tab strip | secondaryPalette.tone(12) | secondaryPalette.tone(90) | `.background.chromium headerbar` (role `chromiumFrame`, was primary 30 / 90) |
| Toolbar + selected tab | secondaryPalette.tone(25) | neutralPalette.tone(98) (today's window color, unchanged) | new: the Chromium window background, which Chromium reads with `GetBgColor("")` |
| Address bar | secondaryPalette.tone(35) | neutralPalette.tone(94) | `.background.chromium textview.view` (was surfaceContainerLow / surfaceContainerHigh) |

Example (seed 4293835419): dark strip #301b0d, toolbar #4f3626, address bar #684c3b (2.08:1 to the strip, 1.42:1 to the
toolbar, text 6.2:1); light strip #ffdbc8, toolbar #fff8f5, address bar #faebe4. Selected tab vs strip in dark 1.47:1; inactive
tab text on the strip 13:1.

- Tones come from the scheme's own palettes, the way `chromiumFrame` reads `primaryPalette` in `lib/greeterScheme.js`. Add roles
  `chromiumToolbar` and `chromiumField` next to it.
- The new window background rule is scoped to `.background.chromium` only. Before writing it, list what else Brave paints from that
  color (dialogs, side panel, menus); a surface that would turn wrong keeps its current color through its own rule.
- The same roles apply in the GTK 3 path (`gtk3Css`, Rev 10) and in every place that writes the `textview.view` and `headerbar`
  rules (light, dark and the single-scheme block).
- Rev 15's title-bar ink stays. The toolbar ink follows the toolbar too: Chromium samples it from a plain `label` in the window, so
  `window.background.chromium:not(.popup) > label` gets `onSurface` in both GTK 4 schemes (review: after a High Contrast switch Brave's
  GTK 4 theme can fall back to light ink, 1.27:1 on the dark toolbar). **Vertical tabs:** Brave seems to paint the rail from its own portal-accent palette (a nested capture
  2026-12-13 had #252612 where primary 30 was #47491b), so the strip rule shows only with horizontal tabs; toolbar and address bar
  show in both. Rev 7's sentence "the vertical tab rail uses the same frame color" is outdated since Rev 16.
- **Overlap:** a laptop session on Brave's omnibox may change the same `textview.view` rule; whichever merges second resolves.
- **Owed (manager / user):** Brave with horizontal and vertical tabs, light and dark, focused and unfocused.

### Build notes

Chromium samples `window.background.chromium` for the toolbar and selected tabs, GTK light/dark detection, and its primary
background. That background also feeds Views dialogs, bubbles and their footers, generic Views windows, and contrast calculations
for text and links. Those Views surfaces share the sampled color and have no separate GTK selector. GTK file pickers use real
dialog widgets. The Material side panel uses a palette color, and Chromium's fallback side panel recipe follows the toolbar.
Menus have their own samples and keep the Rev 16 fills. The toolbar selector matches the `window` node and excludes `.popup`,
so popovers, tooltips and the combo-box popup node keep their own styling. Chromium composites translucent child samples over the
window, so they can still pick up its new tint. [GTK color mixer](https://chromium.googlesource.com/chromium/src/+/refs/heads/main/ui/gtk/gtk_color_mixers.cc),
[GTK sampling](https://chromium.googlesource.com/chromium/src/+/main/ui/gtk/gtk_util.cc),
[selected tabs](https://chromium.googlesource.com/chromium/src/+/main/ui/gtk/gtk_ui.cc),
[Views colors](https://chromium.googlesource.com/chromium/src/+/main/ui/color/ui_color_mixer.cc),
[Material browser colors](https://chromium.googlesource.com/chromium/src/+/main/chrome/browser/ui/color/material_chrome_color_mixer.cc),
[fallback browser colors](https://chromium.googlesource.com/chromium/src/+/main/chrome/browser/ui/color/chrome_color_mixer.cc),
[GTK file pickers](https://chromium.googlesource.com/chromium/src/+/main/ui/gtk/select_file_dialog_linux_gtk.cc).

## Rev 19 (2026-12-14): Ubuntu's folders follow the wallpaper; the lock clock gets its font
User request (Ubuntu VM): folders stay Yaru orange, because Rev 8 tints Adwaita's SVGs and Ubuntu uses Yaru, which ships PNGs. The
system font stays Ubuntu Sans: Andromeda doesn't set a system font anywhere.

**Frozen (user, 2026-12-15).** The Yaru folders (19a and 19c) stay in and working, but aren't developed further:
- **Still fixed:** folders that stop following the wallpaper, an Ubuntu update that breaks them, crashes, lost or unrestored
  settings in normal use, security problems, and anything they break on other distributions.
- **Not done:** new options, refactoring, and more review rounds for rare timing cases. A reviewer's finding of that kind is added
  to the known limits in 19c instead of being fixed. This is an exception to fixing every finding in the same version.
- **Trim instead of patching** when an Ubuntu update breaks 19c, or 19c gets in the way of a change to app colors: propose to the
  user keeping 19a and removing 19c's handling of Ubuntu Settings' answers.

### 19a Folders: the Yaru set for the accent
Ubuntu ships one Yaru icon set per GNOME accent (package `yaru-theme-icon`, installed by default). Andromeda already sets
the nearest accent, so the icon set follows it:

| Accent | Icon set | Accent | Icon set | Accent | Icon set |
|---|---|---|---|---|---|
| blue | `Yaru-blue` | yellow | `Yaru-yellow` | pink | `Yaru-magenta` |
| teal | `Yaru-prussiangreen` | orange | `Yaru` | purple | `Yaru-purple` |
| green | `Yaru-olive` | red | `Yaru-red` | slate | `Yaru-sage` |

- Done in `writeAppReach()` (`lib/appColors.js`) next to the accent, with the same journal file, retry and queue. No new setting.
- The current theme is `icon-theme`, or the theme saved in the reload alias (`readReloadIconTheme()`) while `icon-theme` is
  `andromeda-reload`.
- **Only Yaru:** act only when the current theme is `Yaru`, `Yaru-dark`, or `Yaru-<color>` with or without `-dark`, for every color above
  plus `wartybrown`. A `-dark` ending is kept (`Yaru-dark` + blue → `Yaru-blue-dark`). Any other theme is left alone, and a journal entry
  from before is dropped. This makes it a no-op on Fedora and for people who picked another set.
- **Only installed sets:** skip when `icons/<set>/index.theme` is in no `GLib.get_system_data_dirs()` directory.
- **Ubuntu Settings does this too:** while it is open it writes the matching set on every accent or style change (seen in the VM), so a
  Yaru set we didn't write isn't a sign of the user's choice.
- **Journal:** `state.iconTheme = {original}`, saved before the accent is written. `original` is `get_user_value('icon-theme')` as a string or null,
  or the alias's saved theme while the alias is set. It is recorded once and kept while a Yaru set is in use. Write `icon-theme` only
  when the value differs.
- **Restore** (feature, app colors or extension off, uninstall: the existing `syncAppReach(settings, null)` path): only when a Yaru set is in use;
  `original` null resets the key, otherwise it is written back, the same as the accent. Any other theme the user picked since stays.
- A failed `icon-theme` write is an error like the accent's, raised after the Flatpak overrides are done, with the journal kept. An old journal without `iconTheme` restores as before.
- The reload flip is unaffected: it reads the theme when it starts and only restores while the alias is still set.

### 19b The lock clock's font
The lock clock faces use Adwaita Sans. Ubuntu doesn't install it, so they fell back to Noto Sans. `install.sh` adds
`fonts-adwaita-sans` to the optional apt packages. Ubuntu doesn't package Adwaita Mono; the Mono face keeps its fallback there.

### Tests (Rev 19)
- Unit (`tools/performance-test.js`, beside the existing app reach tests): every accent's set; `-dark` kept; Adwaita, MoreWaita and a
  missing set untouched; original null and original set restored; a wallpaper change keeps the first original; a theme the
  user picks afterwards (not Yaru) is kept on restore; Ubuntu Settings changing the set first; the alias case; an old journal. `tools/uninstall-test.js`: uninstall resets it.
  `tools/install-test.py`: the package.
- VM (manager): Ubuntu 26.10: Files, the desktop and the dock after setup, after a wallpaper change, after turning app colors off, and
  after uninstalling; the lock clock's font.

**Rev 19 review, round 3 (2026-12-15, Claude's verdicts).** Fixed: the dark or light Yaru set comes from the icon set
before Andromeda's accent write, so an Ubuntu Settings write in between can't switch dark folders to light; the
restore puts the icon set back before the Flatpak cleanup, so a malformed `flatpak/overrides/global` can't keep the
wallpaper's folders (the journal stays for the retry); after the restore Andromeda flushes settings
(`Gio.Settings.sync()`) and checks the stored value before it deletes the journal. Rounds 4 and 5 replace the earlier wait
with the section below, and the last round removes that flush again.

### 19c Ubuntu Settings answers every accent write (rounds 4 and 5, 2026-12-15)
**What Ubuntu does** (gnome-control-center patch `background-Update-legacy-theme-settings-matching-the-acce.patch`, libadwaita
patch `style-manager-Support-Yaru-accent-colors.patch`, measured on 26.10):
- While Settings' Appearance page is open and `gtk-theme` is a Yaru theme, an accent change makes Settings write, about 0.1 s
  later, `gtk-theme` = `Yaru[-<accent>][-dark]` and the same name as `icon-theme`. `-dark` comes from `color-scheme`, not from
  the theme in use.
- The accent is the one libadwaita sees. From `accent-color`, each of GNOME's nine names and Ubuntu's `brown`
  (`Yaru-wartybrown`) gets exactly its own theme, light and dark. Once a sign-in has started Andromeda's accent portal, it is
  the portal's exact color instead, named by `adw_accent_color_nearest_from_rgba()` (OKLCH hue ranges; Ubuntu adds `brown`
  for hue 55 to 115 under chroma 0.1). That can differ from the name Andromeda writes: custom hue 250 is `slate` to
  Andromeda and `blue` to Settings, hue 60 `yellow` and `brown`. With both written, Settings can answer with each in turn.
- It writes `icon-theme` only over a `Yaru`-prefixed set. Ubuntu's default for both keys is `Yaru`; a `gsettings` without
  `XDG_CURRENT_DESKTOP=ubuntu:GNOME` (over SSH) shows GNOME's `Adwaita` instead. Andromeda puts back any set it finds replaced.
- With another `gtk-theme` (Adwaita, or a `Yaru-<name>` that is no Ubuntu accent) Settings doesn't answer at all.
- Settings' style buttons and the Ubuntu Shell's Dark Style toggle write both themes too, named after the accent in use.

**Journal.** `state.gtkTheme = {original}` is recorded like `state.iconTheme`: once, before the accent write, while `gtk-theme`
is `Yaru` or `Yaru-<color>` with or without `-dark`; dropped when the user picks another theme. Andromeda itself never writes
`gtk-theme` while colors are on.

**Restore** (replaces "written back" in 19a, for both themes): only over a Yaru theme, and to the original with the `-dark`
ending the theme has before the restore. A style the user picked while colors were on (Settings or the Shell toggle rewrote the
themes for it) therefore stays, and only the accent part goes back. If that dark or light variant isn't installed, the original
is written as it was. Without this a sign-out after a switch to Dark Style would bring back the light GTK theme.
A theme is stored by comparing the user's value (`get_user_value()`), not the effective one: an explicit original is written
even when the unset key resolves to the same name. During an icon reload the stored value is the one that reload puts
back (`IconThemeReload.userTheme`), so an unset key stays unset.

**The portal color is part of the apply.** `_applyApps()` used to send it first and write the accent a second or more later,
after the GTK files, so Settings' answer was journaled as the user's original. Now `_queueAppReach(accent, portal)` takes
`AccentPortal.announcement(color)` and the write sends the color right before the accent, after the journal. A write that
fails before that still sends it; a dropped apply doesn't. Stopping the portal can't wait for a write, and it announces the
accent in use: `AccentPortal.stop()` calls `expectSettingsAnswer()` right before it sends a color (not when it never had one;
Ubuntu's `brown` is sent as its libadwaita's `#b39169`), which keeps that accent, `color-scheme` and the stored themes in
memory for the next write.

**Every accent write** (apply and restore), when a theme is journaled and the accent or the portal color will change:
1. Before the write, ask the session bus whether `org.gnome.Settings` has an owner. No answer from the bus counts as running.
   Not running: nothing below happens, unless an earlier answer is due (see below); that is undone without the wait.
2. Journal `state.answer = {accents, scheme, themes}`: every accent Settings can answer with, `color-scheme`, and for
   `gtk-theme` and `icon-theme` the user's value (null = unset) each must have afterwards. `accents` holds the accent if this
   write changes it, the portal color's nearest accent (`adwaitaAccent()`) on an apply with the portal running, and those of
   an earlier answer that is still due. Apply: the accent's Yaru set for a journaled icon set, otherwise what is there now.
   Restore: the restore target for a journaled Yaru theme, otherwise what is there now.
3. Write the accent, the themes and the Flatpak override. Each step is on its own, on apply and on restore: an override that
   can't be read or parsed, a failed override write and a failed theme write don't stop the other steps or the wait. The
   failure is raised afterwards with the journal kept (`WRONG_ETAG` first, so it is retried; the retry has no second wait;
   otherwise the earliest). A failed accent write still ends the run at once.
4. Call `waiting` (third argument of `syncAppReach`), then wait until 1500 ms after the accent write. No settings change ends the wait early.
   `_queueAppReach()` resolves at `waiting`, so `_removeApps()` and `_applyAppIcons()` go on, while later reach writes and
   `whenIdle()` stay queued behind the wait.
5. If `color-scheme` is unchanged, put the journaled value back on each theme that now holds Settings' answer and differs.
   The answer is the stored theme of one of `accents`, with or without `-dark`; any other theme is the user's pick and stays,
   and so does a theme that was reset (Settings always stores its answer). If `color-scheme` changed, the user picked a style
   in Settings during the wait: what Settings wrote is their choice and stays.
   Each theme is handled on its own. One that can't be written is journaled as `state.undo[key] = {from, to}` (the answer it
   holds, the value to put back) and reported; every later write tries it again first, for as long as the theme still is
   `from`, and drops it when the theme has changed since. Until then `to`, not the answer, is the theme every write
   works from: what an apply journals as the original, the `-dark` ending it keeps, and what it puts back later.
6. Remove `state.answer`. A sign-out during the wait leaves it in the journal; the next write runs step 5 first,
   before it records or restores anything.

**Themes are read right before they are written.** The bus question and the journal write are awaits, and the user can pick a
theme during them. On apply and on restore, the accent, the themes, `color-scheme`, the journaled originals and
`state.answer` are built, the journal is saved, and if `accent-color`, `gtk-theme`, `icon-theme` or `color-scheme` changed
meanwhile all of that is built and saved again, and the bus is asked again. If Settings wasn't running, it is also asked once
more after the journal write; if it has opened meanwhile, all of it is built again with `state.answer`. On restore the accent
and theme writes then follow without another await, so a theme picked meanwhile isn't written over. On apply the pick is the
original that gets journaled; the Yaru set is written after the Flatpak write and reads the current set again first. If
`color-scheme` changed since the journal, that set has the wrong ending and isn't written: the change has queued an apply of
its own.

**A restore never sits out an apply's wait.** Before `_queueAppReach(null)` queues a restore it calls `endApplyWaits()`.
Every apply is registered with `queueApplyWait()` when it is queued. One that hasn't started is dropped; one in progress
skips its wait or ends it (the tracked GLib source is removed), runs step 5 on what Settings has answered so far, and ends.
An ended apply isn't retried after `WRONG_ETAG`. Settings can still answer it later, so its `state.answer` stays in the
journal. For 1500 ms after an ended wait, and after a stopped portal, that answer is due: the next write (restore or apply)
adds its accents to its own and waits for it even when it doesn't change the accent itself, for example when the wallpaper's
accent was already the original one. If the answer is there already, the write works from the recorded themes instead. With
both records, a theme is taken from the stop (during an icon reload the set that reload puts back), unless it was already the
answer to the ended apply. A retry after `WRONG_ETAG` doesn't wait for the stop's answer again. A `color-scheme` change since
a record was made drops that record, before the two are merged: the themes Settings writes are for the user's style. Each
accent of a record has its own 1500 ms. When they are over, that accent is settled once (`settleExpired()`, at the start of a
write before any file is read, and again if it happens while the write prepares): an answer that is already there is undone,
and the accent is dropped, so it isn't expected any more. A theme that changed between the start of a write and its journal
read isn't taken for an answer that was already over at the start. A write that only waits for earlier answers settles each
accent when its own time is over, and journals the ones that are left. An apply that is ended gets new 1500 ms for its own
accents only. A stop is recorded only while the GTK theme is a Yaru theme, a second stop is merged into one no write has
handled yet, and a restore handles it even when there is no journal. A write that fails (for example a journal that can't be
read or written) still reports its error, and `settleStopped()` waits for and undoes the answer to a stop, or to the color
that write sent, from memory, with the same times per accent. What it can't undo is kept for the next write, and a record
made meanwhile starts from the theme that undo is for. A restore takes what it has restored (the accent, the themes, the
Flatpak entries) out of the journal before its wait, so neither a retry nor the next sign-in repeats it over a newer pick.
Right before it writes anything it also journals `state.from`, the accent and both themes as they are then. The next write
compares them: an accent or theme that differs has been restored or picked since, so its entry is dropped. That covers a
restore whose later saves fail (a full disk: the journal with `state.answer` stays until the wait is over) and a theme that
only the undo of an answer could write. dconf stores a write a moment after it returns, and every sign-out with app colors
on starts a restore, so the shell can exit in between. What a restore or an undo wrote therefore leaves the journal only
when dconf has stored it: `settingsStored()` waits with `whenStored()` (`lib/dconfStored.js`) for at most a second, without
blocking; the caller goes on meanwhile, and the time counts toward the 1500 ms. The signals for the accent and the themes
can't be used: other programs write those keys too, and dconf leaves out a write that changes nothing.
A restore that isn't stored in time is reported and stays journaled, with `state.from` as it was for the keys that may not be
stored; the next write asks dconf again before it compares anything. An undo that worked is kept as `state.undo` (or in
memory, without a journal) like one that failed until it is stored, and moves `state.from` along, so it isn't taken for a pick.
An ended apply leaves the wait to the restore behind it. dconf can also
reject one write and store the next: an accent or theme that then is what it was before the restore stays journaled, alone,
and so does an undo whose theme is the answer again. Between two answers the first undo is stored and forgotten, so picking
its theme during the rest of the wait isn't taken for a rejected undo. Waiting for dconf ends when the next answer's time is
over, so that answer is undone on time. Known limit: a program that writes the answer's theme again in the few ms between
the undo and the mark being stored looks like a rejected undo, and the next write undoes it once more.
`removeReloadIconTheme()` waits the same way before it deletes the reload alias's file: while the alias can still be selected
on disk, the next sign-in needs that file to find the user's icon set. After a sign-out before that, the next write finds the theme still equal to `state.from`, `undo.from` or the journaled
answer, and writes it again. Nothing here calls
`Gio.Settings.sync()`: with dconf-service not answering it blocks the shell, at a sign-out until systemd kills it after 5 s
and GNOME turns all extensions off for the next session (seen once in the VM, and every time with dconf-service stopped),
and Settings can answer before it returns. When the accent can't be
written, it is taken out of the journaled answer: only a color the portal sent and earlier answers are still waited for, and
the themes go back to what they were before the write. The restore then starts at once and has its own wait. `disable()` and
turning app colors off also call `endApplyWaits()` right away: with a second apply queued behind the first one's wait, the
color writes are held up and the restore itself isn't queued yet. So disabling the extension or turning colors off within
1500 ms of an apply, followed by a sign-out, no longer leaves the restore queued. The durable path is the journal: it holds
the original accent and themes, `state.answer` and `state.undo` until a restore has finished, and whichever write comes next
(the next enable's apply or restore, or uninstall) completes it. No extension code runs while the extension is disabled, so a
restore that Shell's exit cuts short stays pending until one of those.

**Ubuntu's own behavior, not changed by Andromeda:**
- If Shell dies in the few ms between removing the Flatpak entries and saving that, and the user adds the same entry before
  the next sign-in, the next restore removes it again.
- An answer that arrives later than 1500 ms isn't undone. Settings gives no signal that it has answered or will not.
- When the user picks a style in Settings or with the Shell toggle while colors are on, Ubuntu rewrites both themes with the
  accent in use, which is then the wallpaper's. For a journaled theme the restore puts the accent part back. An icon set that
  wasn't Yaru before (unset `Adwaita`, `Yaru-custom`) is replaced by Ubuntu for good, with or without Andromeda; Andromeda
  can't tell that Yaru set from one the user picked, so it treats it as the user's from then on.
- A theme of one of `accents`, picked by hand during a wait, can't be told from Settings' answer. A wait for a new
  accent also covers the earlier ones that were still due when it started.

## Rev 20 (2026-12-21): wallpaper colors wait for the crossfade; slide changes wait for the screen to turn off

User report 2026-12-21: "why is the wallpaper transition so laggy". Picking a wallpaper starts the stock
1000 ms crossfade (`FADE_ANIMATION_TIME` in stock `ui/background.js`). A few hundred milliseconds in, the
dynamic color apply lands: a new `St.Theme` parse (~46 ms, see `_installShell`), up to four full-Shell
restyles (Rev 2026-12-01 budget), the icon-cache refresh, and the GTK and Chromium reloads. All of it runs on
the main thread during the fade, so the fade drops frames.

On Googlebook, new wallpaper colors apply at once only when the wallpaper was set from a foreground app (the
picker). Color changes from background sources wait until the screen turns off.
Andromeda can't split the restyle across processes the way Android does, so it moves the apply out of the
fade instead.

This revision changes only when an existing apply runs (performance, allowed under the feature freeze). It
adds no settings key, prefs row or UI.

### 1. A picked wallpaper: apply after the crossfade
- **Triggers:** in the user session, a change to `org.gnome.desktop.background` `picture-uri`,
  `picture-uri-dark`, `picture-options` or `primary-color`. These are the keys `_extract` already watches
  (`features/dynamicColor.js`, `enable()`). Extraction (`_extract` → `_extractSeed`) still starts at once.
  Only the apply waits.
- **Hold start:** on each trigger, start (or restart) the *fade hold*. Every later trigger restarts it, so
  GNOME Settings and the desktop menu writing the two URIs back to back still give one apply.
- **Hold end:** the hold ends at the earlier of:
  - `FADE_HOLD_MS = 1100` ms after the next `changed` emission of the primary monitor's stock
    BackgroundManager (`Main.layoutManager._bgManagers[Main.layoutManager.primaryIndex]`). Stock emits
    `changed` in `_swapBackgroundActor()`, when the new image is loaded and the 1000 ms fade starts. The
    1100 ms is that fade plus 100 ms of margin. Read the manager at trigger time, because
    `monitors-changed` replaces the managers. Connect to it once per hold and disconnect when the hold ends.
  - `FADE_HOLD_CAP_MS = 3000` ms after the last trigger. This covers a manager that never emits `changed`:
    same image, a solid color, a failed load, a nested or headless shell without managers, or
    `primaryIndex` -1.
- **During the hold:** `_queueApply()` records that an apply is pending and does not schedule it. That
  includes applies from other causes, such as a style or contrast change in the same second; they also
  wait, at most 3000 ms. When the hold ends, schedule exactly one apply through the existing
  `_queueApply()` path if one is pending.
- **Tracking:** the fade hold counts as pending work (`_trackWork` / `whenIdle()`), so `whenIdle()`, the
  uninstall path and the probes wait for the hold and the apply after it.
- **Not held:** a `color-scheme` change (stock restyles the whole Shell for it anyway), the greeter, the lock
  screen session mode, the first apply in `enable()`, a `dynamic-color-source` of `custom`, and a disable.
- **Cleanup:** `disable()` removes the hold timeout source and disconnects the BackgroundManager handler.
  `_extract` cancellation keeps working as now.

### 2. A slide or file change: wait for the screen to turn off
- **Triggers (background changes):**
  - the slideshow boundary timer (`_slideSource` from `wallpaperSlideTimeout` in `_extractSeed`),
  - the stock slideshow watcher (`watchStockSlideshow` callback),
  - the wallpaper file monitors (`_watchWallpaper`),
  - the resume re-extract (`prepare-for-sleep` with `suspending` false).

  These still extract at once and keep `_seed` and `_wallpaper` current. Their apply is *deferred*, like on
  Googlebook. Spec 81's time-of-day wallpaper reaches us through these same slideshow paths, so it is
  deferred too.
- **Deferred:** while deferred, `_extract`'s completion doesn't call `_queueApply()`. Set a
  `_deferredWallpaperApply` flag instead.
- **Running the deferred apply:** the deferred apply runs through `_queueApply()` 1000 ms after the screen locks or
  blanks. That is the first `Main.screenShield` `locked-changed` or `active-changed` emission with
  `Main.screenShield.locked || Main.screenShield.active` true. The 1000 ms lets the shield's fade finish first.
  - Both signals are needed because Andromeda's lock screen (`lib/lockBlank.js`) sets `active` only when it blanks,
    15 s after a manual lock, while `locked` turns true at once.
  - If the shield is already locked or active when a background change arrives (a resume onto the lock screen, or a
    slide or file change while locked), there is no deferral: the apply queues at once.
  - Connect both signals in `enable()` when `Main.screenShield` exists and disconnect them in `disable()`. If
    `Main.screenShield` is null, background changes apply at once as before.
- **When something else applies first:** an earlier apply from any cause uses the new seed and clears the
  flag. That covers a picked wallpaper (section 1), a `color-scheme` switch (including the dark theme
  schedule), and a style, contrast or source change. Nothing waits for the screen any more after that.
- **Not tracked:** the deferral is not pending work. `whenIdle()` must not wait for the screen to turn off.
- **What the user sees:** with a slideshow or time-of-day wallpaper, the picture changes on screen right
  away, but the accent colors follow at the next screen blank or lock, or at the next light/dark switch.

### 3. Checks
- **Unit:** put the hold and deferral rules in a pure `lib/` module and test it with `tools/run-unit-tests.sh`.
  Cover: back-to-back triggers give one apply; the cap ends the hold with no `changed`; a `color-scheme`
  change is not held; a background change waits for `active-changed`; and an earlier apply clears the
  deferral.
- **Probe** `dynamicColorPerformance` (`tools/probe/probe-ext/steps/color.js`):
  - `dynamic-color: wallpaper apply waits for the crossfade`: after a `picture-uri` change, no
    `dynamicColorStats.themeSwaps` increase and no `St.ThemeContext::changed` emission until 1000 ms after
    the primary manager's `changed`, or until the cap with no manager.
  - `dynamic-color: one apply for both URIs`: writing `picture-uri` and then `picture-uri-dark` 500 ms
    apart gives exactly one theme swap. The second write must also restart the hold: the 3000 ms cap counts from it,
    not from the first write, so nothing swaps 2800 ms after the second write.
  - `dynamic-color: slide change waits for the screen shield`: call the feature's slide path (the
    `_slideSource` callback, or `_extract` with the background flag). Check that no theme swap happens
    within 1500 ms. Then lock with `Main.screenShield.lock(false)` and check that nothing swaps in the first 900 ms
    after `locked` turns true and that the swap happens within 4000 ms of it. Also check that a slide change while
    already locked swaps within 2000 ms. Unlock afterwards
    and restore every setting.
  - Existing waits that expect an apply right after a wallpaper write must wait through `whenIdle()` (it
    covers the hold), not with a shorter poll.
  - Keep the existing restyle budget check (`perf: one wallpaper apply restyles the Shell at most three times`; the
    four in the 2026-12-01 revision has since been tightened to three).
- Add the new checks to the `dynamicColorPerformance` entry in `tools/probe/coverage.json` if it lists
  check names.

### 4. Known limits (review 2026-12-21)
- On Ubuntu with GNOME Settings open, the accent write waits 1500 ms for Settings. If the user picks two wallpapers
  within that window, the first pick's queued accent write can land during the second pick's crossfade: one restyle
  mid-fade. This needs Settings open and back-to-back picks.
- If a light/dark switch queues its apply and a wallpaper pick starts a hold before that apply reaches the front of
  the write queue (a few milliseconds), the switch's colors wait for the hold, at most 3000 ms. The stock style
  switch itself is not held.
