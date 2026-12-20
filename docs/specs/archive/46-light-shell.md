# 46 — One answer to "is the shell light?"

Status: spec, 2026-11-12. Not built. Fixes a cross-cutting light-theme bug found while building
spec 43 Rev 6 (Voice, removed 2026-11-13).

User: "check the other popups for the same light bug", then "yes" to fixing them.

## The bug

- GNOME 51 `Main.getStyleVariant()` returns `'light'` only for `color-scheme` `prefer-light` (the
  user session inherits `colorScheme: 'prefer-dark'`); for `default`, which is what GNOME Settings'
  **Light** button writes, it returns `'dark'`.
- `features/dynamicColor.js` `_isLight()` treats everything except `prefer-dark` (and session
  `force-dark`) as light and installs GNOME's **light** shell stylesheet.
- So with dynamic color on and `color-scheme` `default`, the shell is painted light while every
  check below says dark: `.andromeda-menus-light` (set by `lib/unifiedMenus.js` from
  `getStyleVariant()`) is missing, and each feature's own `getStyleVariant() === 'light'` picks its
  dark variant. Surfaces dynamicColor repaints itself look right; text, icons and parts styled only by
  those light classes do not. The user runs `default` (checked 2026-11-12).

## The fix

### `lib/shellStyle.js` (new)
- `isLightShell()`: when dynamic color is active (feature enabled, not the greeter, not high
  contrast) return the same rule as `dynamicColor._isLight()`:
  `Main.sessionMode.colorScheme !== 'force-dark' && St.Settings color_scheme !== PREFER_DARK`;
  otherwise `Main.getStyleVariant() === 'light'`. Synchronous: callers re-sync on
  `notify::color-scheme` before dynamicColor's async rebuild finishes, and must already get the new
  answer. Share the rule with dynamicColor (it calls the helper or the same exported function), so
  the two can never drift; `lib/iconPlate.js:462` has a copy of the rule, use the helper there too.
- `setDynamicShell(active)`: dynamicColor calls it in `enable()` (true, user/unlock modes only) and
  `disable()` (false), and when high contrast toggles. Module state, survives lock like other
  module state.
- `connectShellStyle(callback, owner)` / `disconnectShellStyle(owner)`: fired when the answer can have
  changed: `setDynamicShell` flips, `St.Settings` `notify::color-scheme`, `notify::high-contrast`,
  `Main.sessionMode` `updated`. One St.Settings/sessionMode connection inside the module (made on the
  first listener, dropped with the last), callbacks run in an idle (`GLib.idle_add`, removed when the
  last listener goes) so a burst of changes runs each callback once.

- `lib/stockSessionFixes.js` (v45) keeps the session's `stylesheetName` when a session mode's own stylesheet is missing.
  Ubuntu's theme resource only has `Yaru/gnome-shell*.css`, so on its lock screen (`gnome-shell.css`) every Dark Mode,
  High Contrast or dynamic color change made stock throw "Argument file2 may not be null". The lock screen now follows
  those changes there. Themes that have the file, Fedora's included, are unaffected.
  The name survives Andromeda restarting at lock. The lock mode's own `colorScheme` still applies (GNOME prefers dark there).
  Probe: `exitLocked`, which also ends the shell while locked (spec 14).

### Callers (replace `Main.getStyleVariant()` light/dark checks, re-sync on the helper's signal)
- `lib/unifiedMenus.js` — `.andromeda-menus-light` on uiGroup (this fixes the 112 light-prefixed
  stylesheet rules at once).
- `features/calendar.js` (`chromeos-calendar-light`), `features/appDrawer.js` (icon menu
  `andromeda-taskbar-light`, panel/scrim `andromeda-drawer-light`), `features/taskbar.js` (app menu,
  phone menu, overflow menu, bars/tooltip/previews), `features/desktop.js` (folder panel, layers,
  menus, every `getStyleVariant` use), `features/widgetPicker.js`, `features/quickSwitch.js`,
  `features/edgeDeskHold.js` (tooltip), `features/magicPointerSetup.js` (its `-dark` class: use
  `!isLightShell()`), `features/qsQuickNote.js`, `lib/widgets/note.js`, `lib/widgets/noteViews.js`,
  `lib/iconPlate.js`.
- Any other `getStyleVariant()` caller found by `rg -n getStyleVariant features lib` (the list above
  is from 2026-11-12). Each keeps its existing re-sync trigger and adds `connectShellStyle` where it
  only listened to `notify::color-scheme` (the dynamic-shell flip at login needs it).

### Not covered by dynamicColor: check after the class is right
With the class fixed these light rules apply again; verify each still matches the light panel
dynamicColor paints, and move any hardcoded color that clashes into dynamicColor's emitted rules:
- Phone Link panel (12 rules: `.andromeda-phone-card`, `-avatar`, `-group-row`,
  `.andromeda-phone-section-row .andromeda-phone-spinner`, …).
- `.andromeda-desks-backdrop-scrim`.

## Tests
- `tools/shell-style-test.js` (node, fakes for Main/St): the truth table: session
  `force-dark`/`prefer-dark` × `color-scheme` default/prefer-light/prefer-dark × dynamic on/off ×
  high contrast; signal fires once per burst, after `setDynamicShell` flips and on color-scheme;
  listeners removed → no idle source and no St.Settings connection left.
- Grep check in the same test: no `getStyleVariant()` left in `features/` or `lib/` outside
  `lib/shellStyle.js`.
- Existing suites still pass (taskbar, desktop, calendar, app drawer, dynamic-color, notes).
- Probe (when the user allows): with `color-scheme` `default` and dynamic color on, uiGroup has
  `andromeda-menus-light`, the calendar has `chromeos-calendar-light`, the taskbar menu has
  `andromeda-taskbar-light`.
