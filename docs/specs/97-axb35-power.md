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
