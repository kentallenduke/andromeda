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
GTK4 loads `gtk.css` once per process, but `maybe_rerender_style_sheet()` reparses it when a provider's `prefers-*` property changes, and that re-reads `@import`ed files from disk (checked in GTK 4.24.1's source and with an isolated `Gtk.CssProvider`; not yet on a running app). So when the gtk-4.0 colors file changes, `_reloadRunningApps()` flips `org.gnome.desktop.a11y.interface reduced-motion` for 150 ms and restores it. Side effect: shell motion that reads reduced motion may snap during that moment. A shell crash inside the 150 ms would leave the flipped value. GTK3 has no such path and still needs a reopen.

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
