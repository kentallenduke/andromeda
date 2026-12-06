# Spec 97: Andromeda look for the AXB35 Power extension

**User request (2026-11-29):** the user's GMKtec EVO-X2 needs the AXB35 EC power budget (Quiet 55 W /
Balanced 85 W / Performance 120 W). They don't want it bundled in Andromeda; it becomes a separate,
public extension, **AXB35 Power** (`axb35-power@kentallenduke.github.io`, repo
`../axb35-power`, its spec `docs/SPEC.md` there). USER RULE: when Andromeda isn't installed, that extension
uses default GNOME styling. This spec is Andromeda's side: give it Andromeda's look when both are on.

Mockups: [97-axb35-power-mockups.html](97-axb35-power-mockups.html)
(https://claude.ai/artifact/AYXSTCd7m9294aUdE5mHX1). Chosen: T1 (wattage + GNOME's Power Mode icon in
the top bar), M1 (menu card), Q1 + Q2 (Power Mode tile and details page), E1 (front-button OSD).

## How it works
AXB35 Power never checks for Andromeda in its CSS and ships stock-looking styles. It promises a set of
**stable class names** (its README "Theming hooks"; the table in its `docs/SPEC.md` "Styling"). Andromeda
styles those classes from its own `stylesheet.css` and `features/dynamicColor.js`, with selectors scoped
under Andromeda's own classes (`.andromeda-unified-menu`, `.andromeda-menus-light`, the QS classes), so
Andromeda's rules win by specificity whatever order the stylesheets load in (memory: earlier-loaded
extension CSS wins ties). When Andromeda is off or not installed, none of these rules exist.

Andromeda reads nothing else from AXB35 Power and must work identically when it is absent. No new feature
and no settings key; everything is in existing features (`status-icons`, `dynamic-color`, the stylesheet).

Contract used here (from AXB35 Power):
- `Main.panel.statusArea['axb35-power@kentallenduke.github.io']`: its `PanelMenu.Button`, class
  `axb35-power-indicator`. It can be destroyed and recreated while the session runs (the user turns
  "Show in the top bar" off and on).
- `axb35-power-linked` is set on the button while "Change with Power Mode" (`link-power-mode`) is on.
  The companion updates it when the setting changes and applies it to any recreated button. Andromeda
  uses it to suppress the stock Power Mode icon while the companion is shown on the bar.
- `axb35-power-muted` marks secondary labels, including the header subtitle, limit caption, graph
  caption, mode subtitles and wattages, hint, sensors, status body, and Quick Settings secondary text.
- Menu classes: `axb35-power-menu` (on `menu.box`), `axb35-power-header`, `axb35-power-header-icon`,
  `axb35-power-reading`, `axb35-power-reading-number`, `axb35-power-reading-unit`, `axb35-power-limit`,
  `axb35-power-graph` (an St.DrawingArea drawn with its CSS `color` and `-axb35-limit-color`),
  `axb35-power-graph-caption`, `axb35-power-mode` (+ `axb35-power-mode-active`), `axb35-power-mode-icon`,
  `axb35-power-mode-title`, `axb35-power-mode-subtitle`, `axb35-power-mode-watts`, `axb35-power-hint`,
  `axb35-power-sensors`, `axb35-power-status`; top bar `axb35-power-watts`; Quick Settings
  `axb35-power-qs-subtitle`, `axb35-power-qs-hint`.

## 1. Top bar (`features/statusIcons.js`, `lib/panelOrder.js`)
- **Order:** add the role `'axb35-power'` to `ORDER` in `lib/panelOrder.js` between `'clipboard'` and
  `'system-tray'` (right to left: …, clipboard, AXB35 Power, system tray, …; the mockup shows it left of
  the clipboard). Update the comment.
- **Finding it:** `StatusIconsFeature` (user mode only; skip on `unlock-dialog`/`gdm`, where the extension
  doesn't run) watches `Main.panel._rightBox` `child-added`/`child-removed` and, at enable, the current
  children. A child is the companion when it is `Main.panel.statusArea[UUID]?.container`. On finding it:
  `placeInStatusArea(button, 'axb35-power')` (defer to a Meta later or idle; never move it inside
  `child-added`), add `chromeos-compact-button` to the button, and watch it (`destroy`, `notify::visible`,
  `notify::style-class`) with `connectObject(..., this)`. Save the container's next sibling before moving it.
- **Text:** the wattage label `axb35-power-watts` uses the same font size and weight as the QS pill's
  battery percentage, with 4 px between the label and the icon (as battery to percentage in spec 96).
  Tabular digits stay (the extension sets them).
- **Stock Power Mode icon:** while the companion button is visible, its container has nonzero opacity,
  and the button has `axb35-power-linked`, hide the stock Power Mode icon to avoid duplicating it. Do this in the
  existing `_patchPowerProfiles` `sync()` (one owner of that `visible`): `visible = checked && !saver &&
  !companionLinked`. Re-run `sync()` when the companion appears, disappears, changes visibility or its
  style class, or changes container opacity (`notify::opacity`). Panel overflow sets that opacity to zero.
  Andromeda owns the stock icon's visibility while it is active.
  Check that `notify::style-class` fires on St widgets in GNOME 51 (like `notify::pseudo-class`, AGENTS.md);
  if it doesn't, watch the button's `style-changed` instead.
- **disable():** disconnect everything, remove `chromeos-compact-button`, delete `_chromeosPanelRole` from
  the container, and let the stock icon's binding value come back (existing `_unpatchPowerProfiles`).
  Restore the container just before its original next sibling if both still belong to the original panel box.

## 2. Menu M1 (`stylesheet.css` static colors + `dynamicColor.js` palette)
Looks like a Quick Settings dual tile family. Both the no-palette static look (light and dark, as the
other menus) and the wallpaper palette:
- Menu card: the unified menu surface (already applied to every PopupMenu). Padding 14, row gap 10.
- Header: 36 px `iconContainer` circle with the 20 px icon; title 14 px 500, subtitle 12 px `textVariant`.
- Reading: number 38 px bold, tight tracking; unit 16 px 600 `textVariant`; limit 12 px `textVariant`,
  value in `text`.
- Graph: background `tile`, radius 16, padding 8 10 6; `color` = `primary`; `-axb35-limit-color` =
  `onSurfaceVariant` at 60%. Caption 11 px `textVariant`.
- Mode rows (`.axb35-power-mode`, PopupMenuItems): pill (radius 999), background `tile`, 4 px between rows,
  padding 7 10 7 6; icon on a 32 px `panel`-colored circle, 18 px glyph; title 13.5 px 600, subtitle 11.5 px
  `textVariant`; watts 12.5 px 600 `textVariant`. Hover/focus/active: the tile with `onSurface` at 0.08/0.12
  (same `tileLayer` helper as the QS battery chip).
- Active row (`.axb35-power-mode-active`): background `primary`, text/icon/subtitle/watts `onPrimary`
  (subtitle and watts at 85%), the icon circle `onPrimary` at 20%, the check ornament `onPrimary`.
  Hover/press on it: `primary` layered with `onPrimary` 0.08/0.12, like checked QS tiles.
- Hint, sensors and status body are 11.5–12 px `textVariant`. The E3 status block uses `tile` with a 16 px
  radius, and its title keeps the mode title size and `text` color.
- Selectors start with `.andromeda-unified-menu.axb35-power-menu` (check which actor carries
  `andromeda-unified-menu`; scope accordingly) plus the `.andromeda-menus-light` variant, as the existing
  menu rules do. Sizes in CSS px; nothing set from JS.

## 3. Quick Settings Q1 + Q2
- Q1 needs nothing: the tile subtitle is plain text set by the companion.
- Q2: `.axb35-power-qs-subtitle` 11.5 px `textVariant` (onPrimary at 85% on an active item if the details
  page fills the active item), `.axb35-power-qs-hint` 11.5 px `textVariant` with the details page's item
  padding. Match how Andromeda styles the Power Mode details page today.

## 4. OSD (E1)
Nothing: the companion uses `Main.osdWindowManager`, which Andromeda already restyles (`osd.js`). Verify
only.

## Checks
- `tools/run-unit-tests.sh && tools/lint.sh`.
- Probe step `axb35PowerLook` (new, in `tools/probe/coverage.json` for `features/statusIcons.js`,
  `lib/panelOrder.js`, `features/dynamicColor.js`, `stylesheet.css`): add a **fake companion** in the probe
  (a `PanelMenu.Button` registered as `statusArea['axb35-power@kentallenduke.github.io']`, with
  `axb35-power-indicator`, a watts label and an icon, a menu with one `.axb35-power-mode` and one
  `.axb35-power-mode.axb35-power-mode-active` item). Check: placed between clipboard and system tray, has
  `chromeos-compact-button`; stock Power Mode icon hidden with `axb35-power-linked` on a non-balanced
  profile, shown again when the class is removed and when the button is destroyed; the active row's theme
  node background equals the palette primary and the plain row's equals the tile color; after Andromeda's
  disable the fake button has no `chromeos-compact-button`. Run at s1, s1667, s2 and Large Text. Then
  `tools/probe/select.sh master --run`.
- No regressions without the companion: the existing status icon steps pass unchanged.
- Holds at scale 1, 1.667 and 2 and with Large Text (labels size the rows).

## Rev 1 (2026-11-29)

- Restore the stock Power Mode icon when panel overflow hides a linked companion, and resync when it returns.
- Put the companion back before its original next sibling on teardown when both are still in the panel box.
- Document the linked and muted class contracts. Use `axb35-power-muted` for secondary text in static and
  dynamic styles in both color schemes, and preserve the E3 title's size and `text` color.
- Update `axb35PowerLook` to check muted text against `textVariant` and compare title size with a subtitle
  in the same menu. Cover overflow and position restoration in the same probe.

Known limit (review of Rev 1): on a panel so crowded that the linked indicator overflows, the restored stock icon widens Quick Settings, so the indicator comes back only once there is room for both (about one icon of hysteresis). Not worth a two-pass overflow measurement.

## Rev 2 (2026-11-29): M1 exactly, menu shadow at rest, E1 card

User, from the live desktop: the menu "is close to the mockups but not quite there, it should follow it pretty
much exactly"; the menu's drop shadow shows while it drops down and disappears once it's fully open; the
front-button OSD lacks the mockup's information and should be a hybrid of Q2 and Q3 without the link choice
(always linked). Mockups updated: E1 Rev 2 / G5 Rev 2 and pick 6 in
[97-axb35-power-mockups.html](97-axb35-power-mockups.html). The companion's side (content, new classes, the
card itself) is its `docs/SPEC.md` "Rev 2". Exact sizes are the mockup CSS: `.menu`, `.mh`, `.big`, `.spark`,
`.modes`/`.mode`, `.hint`, `.sep`, `.foot`, `.link`, `.osdc`, `.glabel`.

Found in a nested shell at 1.667 (companion 0c2dbd6, master cd9e85c1):
- **Shadow:** `lib/shadeReveal.js` adds its own soft shadow on the BoxPointer bin during the reveal and removes
  it at the end, re-enabling the content's `andromeda-soft-shadow` if there is one. Our menus get a resting
  soft shadow from their feature (`systemTray.js`, `clipboard.js`, …); nobody adds one to the companion's
  `menu.box`, so it has no shadow at rest.
- **Menu vs M1:** header badge is the firmware icon (companion), subtitle lacks the CPU (companion), title is
  500 not 600; graph and caption are two separate tiles and the plot area shows the card color; no midline
  or "dashed line =" caption (companion); mode rows keep the check ornament column (≈45 px empty inset left of
  every icon); hint has no icon (companion); separator is inset like stock instead of `margin: 0 6px`;
  "Power Mode settings" is a stock item with a wide left inset, no pill, no chevron; block gaps are 4 + 6 px
  margins instead of one 10 px gap; card radius 28 instead of 24.

### 1. Resting shadow (`features/statusIcons.js`)
When the feature finds the companion button, `addSoftShadow(button.menu.box, {radius: 24})` unless the box
already has `andromeda-soft-shadow`; remember that we added it. Remove it on disable and when the button is
destroyed only if we added it and the box isn't disposed (AGENTS.md: destroyed with its parent → don't touch).
Check that the reveal hands over cleanly: shadow during the drop-down, the same shadow at rest, no doubled
shadow on the last frame and no gap frame.

### 2. Menu = M1 (`stylesheet.css` static + `features/dynamicColor.js` palette, both schemes)
- Card: radius 24 (mockup) on `.andromeda-unified-menu.axb35-power-menu`, padding 14, one 10 px gap between
  blocks (header, reading, graph box, mode group, hint, separator, sensors, settings); 4 px between the three
  mode rows. Replace the `spacing: 4px` + `margin-bottom: 6px` scheme.
- Header: title 14 px **600**; 36 px badge circle (unchanged).
- Graph: the tile (background `tile`, radius 16, padding 8 10 6, 2 px between graph and caption) moves to
  the companion's new `.axb35-power-graph-box`; `.axb35-power-graph` and `.axb35-power-graph-caption` get
  no background. Caption 11 px `textVariant`.
- Mode rows: no ornament and no space for it (the active state is the fill). Padding 7 10 7 6; the 32 px icon
  circle sits in a 36 px column (2 px side margins), 10 px to the text. Measure in a screenshot: the circle's
  left edge is 8 px from the pill's left edge.
- Hint: padding 0 6, 6 px icon-to-text, `.axb35-power-hint-icon` 14 px `textVariant`, text 11.5 px.
- Separator in this menu: 1 px, `margin: 0 6px` (nearly full width), the divider color.
- Sensors: 12 px `textVariant`, padding 0 4.
- `.axb35-power-settings`: pill (radius 999), padding 9 12, 13 px weight 500, no ornament inset, chevron
  (`.axb35-power-settings-chevron`) 14 px at the right; hover/focus = `tile`, active = `tileLayer` 0.12.

### 3. E1 card (`.axb35-power-osd`, a uiGroup child, not in a menu)
- **Scope class:** while Andromeda is enabled, `lib/unifiedMenus.js` keeps `andromeda-shell` on
  `Main.layoutManager.uiGroup` (add in enable, remove in disable; restore exactly). Every card rule is the
  companion's own selector prefixed by `.andromeda-shell` (light: `.andromeda-shell.andromeda-menus-light`),
  so it wins by specificity in either load order. Check the companion's stylesheet for each selector it uses.
- Card: the menu card surface color (static and palette, both schemes), radius 24, padding 14, spacing 10,
  min-width 318, `box-shadow: 0 6px 24px rgba(0,0,0,0.28)` (a small card that never resizes while shown; no
  full-monitor actor carries it), bottom gap 12 px above the work area (`margin-bottom`).
- Header as M1's header (badge `iconContainer`, title 14 px 600, subtitle 12 px `textVariant`).
- `.axb35-power-osd-label`: 11 px 600 `textVariant`, letter-spacing 0.66px, padding 0 8.
- Rows `.axb35-power-osd-mode`: exactly M1's pill rows (tile, `primary`/`onPrimary` active, icon circle
  `panel` / onPrimary 20%), 4 px between rows; not reactive, so no hover states.
- Hint as M1's hint.
- Andromeda's own `osd.js` must not touch this card (check it only handles stock `OsdWindow`s).
- Fullscreen: the companion skips fullscreen monitors (spec 24 guard); verify only.

### Checks
- `tools/run-unit-tests.sh && tools/lint.sh`.
- Probe `axb35PowerLook`: the fake companion's menu gets the new classes (`axb35-power-graph-box`,
  `axb35-power-settings` + chevron, a hint icon). Check: the menu box has `andromeda-soft-shadow` after the
  feature found the button and loses it on disable; the graph box's background is the tile color and the
  graph's is transparent; the mode row's ornament has zero width; the settings row's background radius is a
  pill. Add a fake card (`axb35-power-osd-container` > `axb35-power-osd` with one active and one plain
  `axb35-power-osd-mode`) to uiGroup: card background = menu surface, active row = primary; uiGroup has
  `andromeda-shell` while enabled and not after disable. Run at s1, s1667, s2 and Large Text.
- Nested shell with the real companion (`tools/hw-nested.sh` with `--with-ext` pointing at the companion, `NESTED_SCALE=1.6666667`), screenshots
  of the menu mid-reveal and at rest, the Power Mode page, and the card; compare with the mockups at the
  logical size (multiply mockup px by 1.667).

## Rev 3 (2026-11-29): the top-bar mode icon animates, B2 handoff on tile and bar
**User request:** animate the AXB35 Power top-bar mode icon (leaf / balance / gauge) when the mode changes,
using the Quick Settings Power Mode motion as the reference, with a real transition from the old mode to
the new one. Mockups: [97-axb35-power-motion-mockups.html](97-axb35-power-motion-mockups.html)
(https://claude.ai/artifact/6WQc5xyi6xEHnYFZ6V2AFR). **Chosen: B2 Handoff**, and the Quick Settings Power
Mode tile switches to the same motion so the two match (user pick). Companion side: AXB35 Power
`docs/SPEC.md` Rev 3 (`axb35-power-indicator-icon` class, icon written only on change).

### 1. Motion: `power-mode` in `lib/qsIconMotion.js` (spec 90 U1 is superseded by this)
Times in ms at speed 1, easings and helpers as in that file; pivots in the 16 grid.
- `duration(to) = 160 + (to === 1 ? 880 : 640)` (Saver/Performance 800, Balanced 1040).
- `draw(from, to, t)`: while `t < 220` draw the **exit** of `from`; from `t >= 160` draw the existing
  tile **entry** of `to` (`drawPowerProfile(cr, to, t - 160)`, unchanged). The old "shrink to 65 % and
  fade 0–140" goes away. No other profile is drawn.
- **Exit** (all `E.acc` unless named; opacities `E.lin`):
  - Performance: needle rotates 0 → −110° over 0–220 (pivot 8.4, 11.9), opacity 1 → 0 over 120–220;
    gauge scales 1 → 0.8 over 0–220 (center 8, 8), opacity 1 → 0 over 100–220.
  - Power saver: leaf scales 1 → 0 over 0–220 (pivot 1, 15); vein opacity 1 → 0 over 0–120; minus and
    plus 1 → 0 over 0–100.
  - Balanced: the lever (beam + diamond + circle, pivot 8, 8.5) rotates 0 → −10° over 0–220; inside it the
    diamond and circle move y 0 → −4 over 0–220 with opacity 1 → 0 over 60–200; the beam's opacity
    1 → 0 over 100–220; the triangle (outside the lever) moves y 0 → +4 over 0–220, opacity 1 → 0 over 60–200.
- The frame at t = 0 equals `rest(from)` and the frame at the end equals `rest(to)` (raster test, as
  spec 90 Rev 1). The mockup's `exit()`/`entry()` functions are the reference implementation.
- Spec 90 Rev 1 rules hold unchanged (owned rest icons, timing via `adjustAnimationTime`, 250 ms
  handoff hold, a change mid-play restarts from the current rest).

### 2. Top bar: the AXB35 Power mode icon (`features/qsIconMotion.js`)
The same `power-mode` definition and `IconOverlay` play on the companion's top-bar icon.
- **Finding it** (user mode only, like the rest of the feature): watch `Main.panel._rightBox`
  `child-added`/`child-removed` and look up `Main.panel.statusArea[AXB35_POWER_UUID]` (from
  `lib/panelOrder.js`) in the existing idle `queueSync()`. The icon is the `St.Icon` descendant with the
  style class `axb35-power-indicator-icon`. If no such child exists (an older companion), do nothing.
  Watch the button's `destroy`; the companion can destroy and recreate the button at any time.
- **State:** from the icon's stock name, the same `PROFILES` map the tile uses (read the `Gio.ThemedIcon`'s
  first name or `icon_name`). Any other name (`UNKNOWN_ICON`, missing) is a pass-through: show it as stock,
  never animate into or out of it (a cut).
- **Rest icon:** like the tiles, Andromeda owns the rest glyph: set `icon.gicon` to the owned
  `andromeda-power-{saver,balanced,performance}-symbolic` FileIcon and remember the last stock name it
  replaced. React to the companion's writes through `notify::gicon` on the icon (ignore Andromeda's own
  writes, as `record.writing` does). The companion writes only when the mode changes (its Rev 3), so there
  is no write per power poll to fight.
- **Play when:** the state changed, both states are owned, the icon is mapped with paint opacity > 0
  (panel overflow sets the container's opacity to 0, the fullscreen guard hides the bar), animations are
  enabled and reduced motion is off. Not tied to the Quick Settings menu being open. Otherwise switch
  the rest icon with no motion.
- **Paint room:** the top bar must not grow. The wrapper's preferred size stays the icon's; the drawing
  area may extend past it as on small tiles, but the button's height and width don't change (check
  allocation at s1/s1667/s2). Color: the icon's own theme-node foreground, as now.
- **disable() / companion gone:** stop the timeline, unwrap the icon back to its original place in the
  companion's box (if still alive), and restore the companion's last stock `icon_name`. If the button was
  destroyed, drop the record without touching its actors. Everything connected with `connectObject(..., this)`
  or per record.
- Keep the tile code paths unchanged apart from the shared definition. Factor what the tile and the bar
  share only where it stays small; the bar watcher can be its own small class in the same file.

### Checks
- `tools/run-unit-tests.sh && tools/lint.sh`. `tools/qs-icon-motion-test.js`: update the `power-mode`
  durations (800, 1040, 800), keep the rest-frame raster match, add t = 0 = `rest(from)` for all six pairs,
  and a fake companion button with an `axb35-power-indicator-icon` St.Icon in a fake `_rightBox`: a name
  change plays from → to, the end rests on the owned gicon, an unknown name cuts and restores stock,
  destroy mid-play leaves no timeline, disable restores the last stock `icon_name` and the original parent.
- Probe: extend `axb35PowerLook`'s fake companion (give its mode icon the new class) and play B2 on it; add the
  coverage glob for `features/qsIconMotion.js` to the axb35 entry. s1, s1667, s2. (The tile's six transitions
  stay in the unit test: driving the Power Mode tile inside the `qsIconMotion` step left QS state that broke
  the later details walk.)
- Live (owed logout check): click each mode in the AXB35 menu and in Quick Settings; the bar icon and the
  tile play B2; with Reduced Motion on, they switch with no motion.

## Rev 4 (2026-11-29): S1 pill OSD and the QA Power Mode page
**Logout check of Rev 3 (user, 11-29 evening):** the mode rows in the AXB35 menu did nothing, nothing animated, and
the Quick Settings Power Mode page didn't look like Q2. Cause of the first two: the companion's EC write sent
garbage (GJS `write_all_async` with a `Uint8Array`), so no mode ever changed; fixed in the companion (its
SPEC Rev 4 §1). The Rev 3 motion itself plays (nested shell, EC changed from outside). Going into Power
Saver never animates: `lib/powerSaver.js` turns animations off there, by design.
**User picks:** the front-button card was too big; slim OSD **S1 Mode pill**
([97-axb35-power-osd-mockups.html](97-axb35-power-osd-mockups.html), https://claude.ai/artifact/X62VUBqM7RiSJyi2GPPNCf)
and the Power Mode page **QA, Q2 pills as approved**
([97-axb35-power-qs-mockups.html](97-axb35-power-qs-mockups.html), https://claude.ai/artifact/5MdDnPCktJfk94P1ubzE22).
Companion side: AXB35 Power `docs/SPEC.md` Rev 4 (the card becomes one horizontal row
`axb35-power-osd-icon` / `axb35-power-osd-title` + `axb35-power-osd-subtitle` / `axb35-power-osd-button`;
placement custom properties `-axb35-osd-x-align` / `-axb35-osd-y-align` on `.axb35-power-osd-container`;
`axb35-power-qs-menu` on the Power Mode menu box, `axb35-power-qs-watts` per item, `axb35-power-qs-hint-icon`,
live draw updated on the stock menu header subtitle actor from an idle). The Rev 2 E1 card classes
(`axb35-power-osd-header`, `-osd-label`, `-osd-mode`) are gone: delete their rules (static and palette).

### 1. S1 pill (`stylesheet.css` static + `features/dynamicColor.js` palette)
Same family as Andromeda's volume OSD (spec 04): same surface colors as `.chromeos-osd` in both schemes, static
and palette (reuse its roles; no separate "menu surface" any more), and the same shadow treatment as the volume
OSD (check what it really paints; don't add a blurred box-shadow if it has none).
- `.andromeda-shell .axb35-power-osd-container { -axb35-osd-x-align: 1; -axb35-osd-y-align: 0; }`: top end of
  the work area, like the volume OSD. Card margins: top 8px, end 24px (`margin-right`, and `margin-left` under
  `:rtl`), bottom 0; check the volume OSD's real offsets in `features/osd.js`/CSS and match them exactly.
- Card: `border-radius: 28px`, `min-height` so the pill is 56 px tall with 8px vertical padding, padding
  `8px 16px 8px 8px` (`:rtl` mirrored), spacing 12px, `min-width` so it is 340 px wide at rest (St `width` is the
  content box: subtract the padding). Large Text grows it.
- `.axb35-power-osd-icon`: a 40×40 circle (`border-radius: 20px`, `icon-size: 20px`, padding so the glyph
  centers), `primary` fill with `onPrimary` glyph (static: the accent / accent fg).
- `.axb35-power-osd-title`: 11.25pt (15 px) 600. `.axb35-power-osd-subtitle`: 9.375pt (12.5 px) 400 `textVariant`,
  tabular figures if St allows (`font-feature-settings: "tnum"`).
- `.axb35-power-osd-button`: `icon-size: 18px`, `textVariant` color.
- Andromeda's `osd.js` must not touch this card (unchanged).

### 2. QA: the Power Mode details page (`features/qsDetails.js`, `stylesheet.css`, `features/dynamicColor.js`)
Scope everything to `.quick-toggle-menu.chromeos-details.axb35-power-qs-menu` so other detail pages and the
Power Mode page without the companion (or unlinked) keep today's look.
- **Pills:** each profile item is its own pill, `border-radius: 30px`, `min-height: 60px`, padding `0 18px 0 10px`
  (`:rtl` mirrored), 4 px between pills, no hairlines or joined-list corners (find what draws them on
  `chromeos-details-entry` rows and switch it off for this page only). Inactive = the details page's tile color;
  the current profile = `primary` with `onPrimary` text (as today). No check ornament width.
- **Icon circle:** the item's `.popup-menu-icon` becomes a 40×40 circle, `icon-size: 20px`; inactive circle =
  `onSurface` at 7% (the mockup's `--qs-circle`), active = `onPrimary` at 16%.
- **Text:** title 10.875pt (14.5 px) 600; `.axb35-power-qs-subtitle` 9.375pt 400 at 82% of the row's text color
  (`onPrimary` on the active pill). `.axb35-power-qs-watts` 10.125pt (13.5 px) 600, same color as the title,
  trailing, centered vertically.
- **Hint:** `.axb35-power-qs-hint` padding `2px 12px`, spacing 8px, `textVariant` 9.375pt; the hint icon 16px
  in the same color.
- **Header subtitle (live draw):** the page's header (built in `qsDetails.js`, which hides the stock
  `menu._header`) shows the stock header's subtitle under the title for the Power Mode page: mirror
  `menu._headerSubtitle`'s `text` and `visible` into a `chromeos-details-subtitle`-styled label (create it with
  the page, bind with `bind_property` or `notify::text`/`notify::visible`, cleaned up with the page). Only for
  `PowerProfilesToggle`; other pages unchanged. The title stays where it is when the subtitle is hidden
  (no jump when the first reading arrives is acceptable: the subtitle appears below the title).
- Both schemes, static and palette; check High Contrast keeps full-contrast text (the companion's
  `axb35-power-high-contrast` class).

### Checks
- `tools/run-unit-tests.sh && tools/lint.sh`.
- Probe `axb35PowerLook`: replace the fake E1 card with the S1 card (`axb35-power-osd-container` >
  `axb35-power-osd` > icon, title, subtitle, button); check the card background equals the volume OSD's,
  the icon circle is primary, the container's theme node returns x 1 / y 0 for the two custom properties
  while enabled and nothing after disable. Add a fake Power Mode page: a `quick-toggle-menu chromeos-details
  axb35-power-qs-menu` box with two entries (one active) carrying `axb35-power-qs-watts`: pills have radius 30
  scaled, the active one is primary, no hairline actor is visible. s1, s1667, s2 and Large Text.
- Check the S1 shadow during a fade, the transparent Power Mode hint, and full-contrast live draw with High Contrast on.
- The S1 pill and volume OSD can appear in the same corner at the same time. This rare overlap is acceptable.
- Known limit with the taskbar docked on the trailing edge. The S1 pill is inset from the work area and the
  volume OSD is inset from the monitor edge, so the two insets differ.
- Nested shell with the real companion (`tools/hw-nested.sh --with-ext ../axb35-power`, `NESTED_SCALE=1.6666667`):
  the S1 pill at the top end (show it via the controller's `_osd.show()`), the Power Mode page; compare with the
  mockups at logical size.
- Live (logout check): the AXB35 menu's mode rows change the EC (top-bar icon plays B2, except into Power
  Saver); the QS Power Mode pills match QA with the live draw in the header; pressing P-MODE shows the S1 pill
  top right.

## Rev 5 (2026-11-29): the morph follows the icon's live color
**User report (screencast 21-13-49):** when the mode changes from the AXB35 menu, the top-bar icon is barely
visible until the B2 morph ends. Cause: `IconOverlay.play()` (`features/qsIconMotion.js`) reads the icon's
foreground color once, at the start. With the menu open the panel button is the light "active" pill, so the
glyph color is dark; the menu closes during the morph and the bar goes dark, but every frame keeps the dark
color, and the white glyph only comes back when the overlay stops.
- `_paint()` reads `this.icon.get_theme_node().get_foreground_color()` on every paint (no color in `frame`).
- The overlay repaints when the icon restyles (`style-changed` on the icon, connected with `connectObject(...,
  this)` with the other icon signals), so a color change during the handoff wait after `completed` also shows.
- The QS tile morph gets the same fix (same class): a tile toggled while its color eases.
### Checks
- `tools/qs-icon-motion-test.js`: a theme node whose foreground changes mid-play paints the new color on the
  next frame, and `style-changed` queues a repaint. `tools/run-unit-tests.sh && tools/lint.sh`.
- Live: switch modes from the AXB35 menu (menu closes mid-morph): the glyph stays legible white on the bar.

## Rev 6 (2026-12-05): the Balanced scale rocks harder (B)
**User request:** the scale's side-to-side rocking when the mode goes into Balanced should be more aggressive.
Mockup with A (current) / B / C side by side: https://claude.ai/artifact/CpGJ4BGi8CYdstQHVswSiA. **Chosen: B**
(peak 14°, 5 swings). Only the lever rotation and the Balanced duration change; the pans' drop, the fades and the
exit stay as in Rev 3. The Quick Settings tile and the top-bar icon share the definition, so both change.
- `drawPowerProfile` Balanced lever `r` keyframes (entry clock, ms → degrees, pivot (8, 8.5) unchanged), every
  segment after the first two `E.io` as now:
  `[[0, 0], [380, 0], [450, -14], [550, 12], [650, -8], [750, 4.5], [850, -2], [940, 0]]`
  (was `[[0, 0], [380, 0], [460, -7], [560, 6], [660, -3.5], [760, 1.5], [880, 0]]`).
- `duration(to) = 160 + (to === 1 ? 940 : 640)`: Saver/Performance 800, Balanced **1100** (was 1040).
- The reference `entry()` in `97-axb35-power-motion-mockups.html` gets the same keyframes, so it stays the reference.
- At 14° the beam ends move about 1.7 px; the overlay already paints past the icon box (Rev 3 "Paint room"), and
  the top bar must still not grow.
### Checks
- `tools/qs-icon-motion-test.js`: `power-mode` durations `[800, 1100, 800]`, the bar timeline 1100; the rest-frame
  raster match and t = 0 = `rest(from)` still hold. Probe `axb35PowerLook`: `frame.ms === 1100`.
  `tools/run-unit-tests.sh && tools/lint.sh`.
- Live (owed logout check): switch into Balanced from the AXB35 menu and from Quick Settings; the scale tips
  about twice as far and settles in one more swing.
