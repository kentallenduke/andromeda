# 50 — Other extensions keep their own theme

Status: implemented, 2026-11-13. Unit/cascade checks pass; live Shell checks pending.

User (screenshot of System Monitor's `system-monitor-panel@naimur` menu): "for separate extensions,
their theme breaks because ours override it. How can we make it so their extension uses their own
theme and we don't apply ours over to reduce breakage and maximize compatibility?"

## What breaks today (seen with System Monitor, light shell, `color-scheme` `default`)

1. **Wrong light/dark answer.** Dynamic color paints the shell light (spec 46: everything except
   `prefer-dark` is light), but `Main.getStyleVariant()` still returns `'dark'` for `default`
   because the user session mode has `colorScheme: 'prefer-dark'` (stock `main.js:437`). Extensions
   that follow the official API pick their dark palette over our light shell: System Monitor keeps
   its dark cards (no `smp-light`) while its footer buttons are the light stock `.button`.
2. **Our menu rules reach their menus.** `lib/unifiedMenus.js` puts `andromeda-unified-menu` on every
   `PopupMenu` box that has no panel class, so a third-party menu gets our 48 px rows, `padding: 0
   16px`, 22 px pill radius, transparent item background and `color: ink.text` (dark in light shell)
   from `stylesheet.css:623` and `dynamicColor.js:1673`. System Monitor's cards are
   `PopupBaseMenuItem`s: their titles inherit our dark ink on its dark cards (unreadable) and the
   48 px / padding rules squeeze the core rows into the cards below.
3. `.andromeda-runtime .popup-menu-content` (`stylesheet.css:604`) gives every popup, theirs
   included, our 28 px radius, 6 px padding and no border.

## Rule

A menu built by another extension gets the **shell theme** (GNOME's stock stylesheet as recolored by
dynamic color, light or dark as painted) plus that extension's own stylesheet, and none of
Andromeda's menu rules. Everything we patch globally that changes how a foreign menu looks must skip
it. Top bar chips (`#panel .panel-button`, spec 06) and the menu open motion (`panelMenuReveal.js`)
stay on for their indicators: those are shell chrome, the same for every button.

## Part A — `Main.getStyleVariant()` tells the truth

In `lib/shellStyle.js`, while the dynamic shell is active (`setDynamicShell(true)`; never the
greeter / `gdm` mode, never high contrast) and the current mode's own `colorScheme` is
`prefer-dark`, `Main.sessionMode.colorScheme` reads `'prefer-light'`. Stock `getStyleVariant()` then
returns `'light'` exactly when `isLightShell()` does (`prefer-light` maps everything except
`PREFER_DARK` to light, the spec 46 rule).

- Mechanism: an own accessor property on the `Main.sessionMode` instance
  (`Object.defineProperty(..., 'colorScheme', {get, set, configurable: true})`). The setter stores
  what `SessionMode._sync()` assigns (it runs `this[prop] = params[prop]` on every push/pop/switch,
  lock and unlock included), the getter returns the override or the stored value. The override is
  therefore already in place when `_sync()` emits `updated`, before any handler runs.
- `force-dark` / `force-light` / anything else: the getter returns the stored value unchanged.
- Off (`setDynamicShell(false)`, or the last user of the module going away in `disable()`): delete
  the own property and assign the stored value back, so the instance looks stock again.
- When turning the override on or off changes `getStyleVariant()`'s answer, call
  `St.Settings.get().notify('color-scheme')` once (in the existing idle, not synchronously inside
  `setDynamicShell`), so stock `_loadDefaultStylesheet` and extensions that watch
  `notify::color-scheme` (System Monitor does) resync. Check that `features/dynamicColor.js` treats
  this like a user color-scheme toggle: one rebuild at most (the CSS cache key is unchanged, so it
  should be a cache hit), no loop through its `sessionMode` `updated` watcher
  (`dynamicColor.js:2111-2124` compares `colorScheme`, which now changes with the override: make sure
  that only queues one apply), and our theme, not stock's light sheet, is installed at the end.
- `isLightShell()` keeps reading `Main.sessionMode.colorScheme`; with the override it sees
  `prefer-light`, never `force-dark`, so its answer is unchanged. Add a unit test that pins this.

## Part B — foreign menus are left alone

New `lib/menuOwner.js`:

- `isForeignMenu(menu)`: true when the menu was built by another extension.
- Primary signal: patch `PopupMenu.PopupMenuBase.prototype.addMenuItem` (store the original, restore
  in disable, fall back to plain behavior when off). On the first call for each menu or section,
  read `new Error().stack`, find the first caller frame whose path matches
  `/gnome-shell/extensions/<uuid>/` and remember that uuid for `this` in a `WeakMap`. Our uuid
  (`this._extension.uuid`, passed in) or no extension frame records a stock/Andromeda sentinel.
  Later calls never change the owner. Frames from stock (`resource:///`) are skipped, so a stock
  helper called by an extension still counts as the extension's. Foreign sections and submenus
  never make their parent foreign; do not recurse through `_getMenuItems()` or `item.menu`.
- Fallback for menus built before we enabled (extensions earlier in the enable order): on enable,
  every `Main.panel.statusArea` role that is not stock (`activities`, `quickSettings`, `dateMenu`,
  `a11y`, `keyboard`, `dwellClick`, `screenRecording`, `screenSharing`, GNOME 51 `panel.js:434`) is
  foreign, since Andromeda has added none yet. `UnifiedMenus` is enabled at `extension.js:283`,
  before the features that add indicators; keep this snapshot before them. Also patch
  `Panel.prototype.addToStatusArea` to record the caller's uuid from the stack for roles added
  later. A menu whose `sourceActor` is, or is inside, a foreign indicator is foreign.
- Hard guards take precedence over both signals: a menu box with any `PANEL_CLASSES` class, or a
  menu whose `sourceActor` is or is inside a stock status role or an indicator added by Andromeda,
  is never foreign. The ownership tracker and unified styling share the panel class list.
- Andromeda's own menus are never foreign (unit test with a fake stack from
  `~/.local/share/gnome-shell/extensions/andromeda@kent/...` and from the system path
  `/usr/share/gnome-shell/extensions/andromeda@kent/...`; the live install is a symlink to
  `andromeda-stable`, so match by the uuid directory name, not the resolved path).
- Cost: one stack string for the first `addMenuItem` call per menu/section, and one per
  `addToStatusArea` call. Do not walk stacks on open or on every paint.

`lib/unifiedMenus.js`:

- `_style(box)`: a foreign menu's box never gets `andromeda-unified-menu`; it gets
  `andromeda-foreign-menu` instead (marker only, no rules required). `_sharpenSeparators` skips it.
  `disable()` restores the classes it changed, as today.
- The surface rule at `stylesheet.css:604` must stop matching foreign boxes. St has no `:not()`:
  scope it to `.andromeda-unified-menu.popup-menu-content` and give the panel classes that relied on
  it (`quick-settings`, `chromeos-notifications-menu`, `chromeos-calendar-menu`,
  `chromeos-clipboard-card`, `chromeos-tote-menu`, `chromeos-media-pill-menu`,
  `andromeda-system-tray`, `andromeda-window-menu-column`, and any other box that lacks the unified
  class) the same values explicitly. Every Andromeda surface must look exactly as before: check each
  panel's computed radius/padding/border in the unit tests that already model the CSS cascade
  (`tools/app-icon-menu-test.js`, `tools/quick-settings-test.js`).
- Grep `stylesheet.css` and the dynamic color generator for any other selector that matches a stock
  class without an Andromeda class in front (`.popup-menu-*`, `.popup-sub-menu`, `.button`,
  `.slider`, `.switch`, `.toggle-switch`, `.check-box`, `.popup-separator-menu-item`) and list each
  one in the commit message with what it now matches. Rules inside our own classes, `#panel`
  chips and the recolored stock sheet itself are fine.
- Other global popup patches (`features/panelMenuReveal.js`, `features/qsDetails.js`,
  `lib/windowMenuAnchor.js`): read each; if one restyles, reparents or resizes a foreign menu, skip
  it there with `isForeignMenu()`. Motion and positioning that every stock menu gets may stay.

## Not in scope

- Rewriting other extensions' CSS, or loading our recolor into their stylesheets.
- Rows, sections, submenus and Quick Settings toggles that extensions add inside stock or
  Andromeda menus/panels: they keep our styling without changing their parent's owner.

## Checks

- Unit: `gjs -m` tests for `menuOwner` stack parsing (ours / foreign / stock-only / no extension
  frame), permanent first-caller ownership, panel/status-role/Andromeda-indicator guards,
  foreign-indicator fallback and non-propagating sections/submenus; the sessionMode accessor
  (stored value round-trips through a fake `_sync`, override only
  for `prefer-dark`, removed cleanly), `getStyleVariant()` = `isLightShell()` for all
  color-scheme × mode combinations, and the cascade for foreign vs unified vs panel boxes.
- Nested shell (allowed for targeted checks; labeled wallpaper "50 extension compat"): enable
  `system-monitor-panel@naimur` alongside Andromeda, open its menu in light and dark: light shell →
  light cards with dark titles, dark shell → dark cards with light titles, card rows not squeezed.
  Open the clock, Quick Settings, the desktop menu, a taskbar app menu and the window menu: no visual
  change from before. Lock and unlock once and recheck System Monitor (`_sync()` path).
- `grep CRITICAL` in the nested journal; no new warnings.
