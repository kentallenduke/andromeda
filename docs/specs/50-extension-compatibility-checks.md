# Spec 50 implementation and verification

The implementation is in `lib/shellStyle.js`, `lib/menuOwner.js`, `lib/unifiedMenus.js`,
`features/dynamicColor.js`, `features/panelMenuReveal.js`, `lib/shadeReveal.js`,
`stylesheet.css` and the early `UnifiedMenus(this)` initialization in `extension.js`.

## Changed files

- `extension.js`
- `features/dynamicColor.js`
- `features/panelMenuReveal.js`
- `lib/menuOwner.js`
- `lib/shadeReveal.js`
- `lib/shellStyle.js`
- `lib/unifiedMenus.js`
- `stylesheet.css`
- `tools/app-icon-menu-test.js`
- `tools/dynamic-color-test.js`
- `tools/menu-owner-test.js`
- `tools/performance-test.js`
- `tools/quick-settings-test.js`
- `tools/shade-reveal-test.js`
- `tools/shell-style-compat-test.js`
- `tools/shell-style-test.js`
- `tools/themed-icons-test.js`
- `docs/specs/50-extension-compatibility.md`
- `docs/specs/50-extension-compatibility-checks.md`

## Spec coverage

- An own configurable `sessionMode.colorScheme` accessor stores each `_sync()` assignment.
  It exposes `prefer-light` only for stored `prefer-dark` while dynamic color is active,
  outside greeter/GDM and high contrast. Forced and unknown values round-trip unchanged.
  Explicit deactivation and the last style listener restore a plain data property with
  the latest stored value. `isLightShell()` and GNOME 51's public switch agree throughout
  the tested matrix, including lock/unlock and forced modes.
- Variant changes send one `St.Settings.notify('color-scheme')` in the shared idle.
  Canceled flips and flips whose answer stays dark do not notify. Reentrant teardown
  still notifies the final stock variant. Dynamic color updates its remembered session
  preference on this signal, coalesces its apply, reuses cached CSS and reinstalls the
  dynamic theme after Main's stock-theme reload.
- Ownership captures only the first `addMenuItem()` stack for each menu/section and
  records either a foreign uuid or a stock/Andromeda sentinel in a WeakMap, skipping the
  instrumentation frame and stock frames. Later calls cannot change the owner. Foreign
  sections/submenus never propagate ownership to their parent; no child traversal runs.
  User and system installation paths use the uuid directory name, including the symlinked
  user install.
- Before feature indicators start, the ownership tracker snapshots all non-stock status
  roles. The `Panel.addToStatusArea()` hook records subsequent callers. Indicator/source
  ancestry also identifies empty and previously constructed menus. Hard guards keep every
  `PANEL_CLASSES` box and menus sourced from stock roles or Andromeda indicators owned,
  including source descendants and indicator containers. These guards override foreign
  first callers and foreign-indicator ancestry. The panel class list is shared with
  `UnifiedMenus`.
- Foreign boxes receive only the marker `andromeda-foreign-menu`; unified row/surface
  classes and separator hairlines are excluded. `andromeda-owned-menu` on eligible popup
  actors positively scopes the generated menu palette. Discovery covers existing menus;
  open-time checks cover new menus and preserve owned styling after extension additions.
  Disable restores original
  classes, hairlines, signals and prototype descriptors. Retained wrappers delegate when off.
- Popup shape rules now explicitly select unified boxes and all special feature panels.
  The existing app-menu and QS cascade tests check dimensions, radii, padding, borders,
  row states and stylesheet order. System Monitor-style card/row/footer fixtures preserve
  their stock-plus-extension cascade in light and dark. Real Material CSS builders also
  prove the generated shell/extension overrides leave foreign controls alone.
- Panel chips and reveal motion remain active for foreign indicators. Their reveal keeps
  the original surface CSS and shadow, without installing Andromeda's replacement shadow.
  `qsDetails.js` only changes content within our QS panel, including extension toggles
  (the explicit scope exception). `windowMenuAnchor.js` only fixes positioning/allocation;
  it does not style, reparent or change a foreign menu's requested dimensions.

## Selector audit

`stylesheet.css` had one unrestricted menu surface selector:
`.andromeda-runtime .popup-menu-content`. It now selects
`.andromeda-unified-menu.popup-menu-content` and these explicit panel compounds.
Existing panel overrides retain these computed values (logical pixels):

| Box class | Radius | Padding | Border |
|---|---|---|---|
| `quick-settings` | 36 | 16 | 0 |
| `chromeos-notifications-menu` | 36 | 16 | 0 |
| `chromeos-calendar-menu` | 28 | 6 | 0 |
| `chromeos-clipboard-card` | 36 | 14 16 16 | 0 |
| `chromeos-tote-menu` | 36 | 14 16 16 | 0 |
| `chromeos-media-pill-menu` | 28 | 0 | 0 |
| `andromeda-system-tray` | 24 | 12 | 0 |
| `andromeda-window-menu-column` | 0 | 4 6 6 | 0 |
| `andromeda-unified-menu` | 28 | 6 | 0 |
| `chromeos-popup` with unified class | 28 | 12 | 0 |
| Grouped app/phone/bar menu content | 24 | 0 | 0 |

Other static selectors already require an Andromeda-owned class (including `chromeos-*`
and `quick-insert-*`), except the stock `quick-settings` panel compounds above. They
continue to match their own panels. No `:not()` selector was introduced.

The following is the exact expanded list of previously global stock menu/control
selectors emitted by the dynamic color builder. Each now requires an
`andromeda-owned-menu` popup ancestor, with these explicit exceptions:

- `.popup-menu` now matches `.popup-menu.andromeda-owned-menu` itself.
- `.slider` additionally matches sliders in `.osd-window` and `.modal-dialog`, preserving
  the existing non-menu controls.
- `.toggle-switch`, its handle and all listed states additionally match `.modal-dialog`
  controls for the same reason.

Foreign popup roots have no ownership class, so none of these rules match them.
The source's `.popup-inactive-menu-item` and every active/disabled state are scoped by
that same helper as well. Stock quick-toggle/menu/header/slider-bin and toolbar icon
rules are also positively scoped; they still reach extension toggles inside our QS grid.
There were no global `.switch` or `.check-box` overrides: their existing rules require
our dialogs, setup, widget or app-menu classes. `#panel` chip rules and the recolored
stock stylesheet itself remain shell-wide.

```css
.popup-menu-item
.popup-menu-item:hover
.popup-menu-item:focus
.popup-menu-item:selected
.popup-menu-item:checked
.popup-menu-item:active
.popup-menu-item:active:hover
.popup-menu-item:active:focus
.popup-sub-menu .popup-menu-item
.popup-sub-menu .popup-menu-item:hover
.popup-sub-menu .popup-menu-item:focus
.popup-sub-menu .popup-menu-item:selected
.popup-sub-menu .popup-menu-item:checked
.popup-sub-menu .popup-menu-item:active
.popup-sub-menu .popup-menu-item:active:hover
.popup-sub-menu .popup-menu-item:active:focus
.popup-menu-item:insensitive
.popup-menu-item:insensitive:hover
.popup-menu-item:insensitive:focus
.popup-menu-item:insensitive:selected
.popup-menu-item:insensitive:checked
.popup-menu-item:insensitive:active
.popup-menu-item:insensitive:active:hover
.popup-menu-item:insensitive:active:focus
.popup-sub-menu .popup-menu-item:insensitive
.popup-sub-menu .popup-menu-item:insensitive:hover
.popup-sub-menu .popup-menu-item:insensitive:focus
.popup-sub-menu .popup-menu-item:insensitive:selected
.popup-sub-menu .popup-menu-item:insensitive:checked
.popup-sub-menu .popup-menu-item:insensitive:active
.popup-sub-menu .popup-menu-item:insensitive:active:hover
.popup-sub-menu .popup-menu-item:insensitive:active:focus
.popup-menu
.popup-menu-content .icon-button
.popup-menu-content .icon-button:hover
.popup-menu-content .icon-button:focus
.popup-menu-content .icon-button:selected
.popup-menu-content .icon-button:checked
.popup-menu-content .icon-button:active
.popup-menu-content .icon-button:active:hover
.popup-menu-content .icon-button:active:focus
.popup-menu-content .button
.popup-menu-content .button:hover
.popup-menu-content .button:focus
.popup-menu-content .button:selected
.popup-menu-content .button:checked
.popup-menu-content .button:active
.popup-menu-content .button:active:hover
.popup-menu-content .button:active:focus
.popup-menu-content .message
.popup-menu-content .message:hover
.popup-menu-content .message:focus
.popup-menu-content .message:selected
.popup-menu-content .message:checked
.popup-menu-content .message:active
.popup-menu-content .message:active:hover
.popup-menu-content .message:active:focus
.popup-menu-content .message .message-header .message-expand-button
.popup-menu-content .message .message-header .message-expand-button:hover
.popup-menu-content .message .message-header .message-expand-button:focus
.popup-menu-content .message .message-header .message-expand-button:selected
.popup-menu-content .message .message-header .message-expand-button:checked
.popup-menu-content .message .message-header .message-expand-button:active
.popup-menu-content .message .message-header .message-expand-button:active:hover
.popup-menu-content .message .message-header .message-expand-button:active:focus
.popup-menu-content .message .message-header .message-close-button
.popup-menu-content .message .message-header .message-close-button:hover
.popup-menu-content .message .message-header .message-close-button:focus
.popup-menu-content .message .message-header .message-close-button:selected
.popup-menu-content .message .message-header .message-close-button:checked
.popup-menu-content .message .message-header .message-close-button:active
.popup-menu-content .message .message-header .message-close-button:active:hover
.popup-menu-content .message .message-header .message-close-button:active:focus
.popup-menu-content .message-notification-group .message-collapse-button
.popup-menu-content .message-notification-group .message-collapse-button:hover
.popup-menu-content .message-notification-group .message-collapse-button:focus
.popup-menu-content .message-notification-group .message-collapse-button:selected
.popup-menu-content .message-notification-group .message-collapse-button:checked
.popup-menu-content .message-notification-group .message-collapse-button:active
.popup-menu-content .message-notification-group .message-collapse-button:active:hover
.popup-menu-content .message-notification-group .message-collapse-button:active:focus
.popup-menu-content .message-media-control
.popup-menu-content .message-media-control:hover
.popup-menu-content .message-media-control:focus
.popup-menu-content .message-media-control:selected
.popup-menu-content .message-media-control:checked
.popup-menu-content .message-media-control:active
.popup-menu-content .message-media-control:active:hover
.popup-menu-content .message-media-control:active:focus
.popup-menu-content .notification-button
.popup-menu-content .notification-button:hover
.popup-menu-content .notification-button:focus
.popup-menu-content .notification-button:selected
.popup-menu-content .notification-button:checked
.popup-menu-content .notification-button:active
.popup-menu-content .notification-button:active:hover
.popup-menu-content .notification-button:active:focus
.popup-menu-content .icon-button:insensitive
.popup-menu-content .button:insensitive
.popup-menu-content .message:insensitive
.popup-menu-content .message .message-header .message-expand-button:insensitive
.popup-menu-content .message .message-header .message-close-button:insensitive
.popup-menu-content .message-notification-group .message-collapse-button:insensitive
.popup-menu-content .message-media-control:insensitive
.popup-menu-content .notification-button:insensitive
.popup-menu-content .icon-button.default
.popup-menu-content .icon-button.default:hover
.popup-menu-content .icon-button.default:focus
.popup-menu-content .icon-button.default:selected
.popup-menu-content .icon-button.default:checked
.popup-menu-content .icon-button.default:active
.popup-menu-content .icon-button.default:active:hover
.popup-menu-content .icon-button.default:active:focus
.popup-menu-content .icon-button.default:insensitive
.popup-menu-content .button.default
.popup-menu-content .button.default:hover
.popup-menu-content .button.default:focus
.popup-menu-content .button.default:selected
.popup-menu-content .button.default:checked
.popup-menu-content .button.default:active
.popup-menu-content .button.default:active:hover
.popup-menu-content .button.default:active:focus
.popup-menu-content .button.default:insensitive
.popup-menu-content .notification-button.default
.popup-menu-content .notification-button.default:hover
.popup-menu-content .notification-button.default:focus
.popup-menu-content .notification-button.default:selected
.popup-menu-content .notification-button.default:checked
.popup-menu-content .notification-button.default:active
.popup-menu-content .notification-button.default:active:hover
.popup-menu-content .notification-button.default:active:focus
.popup-menu-content .notification-button.default:insensitive
.popup-menu-content .message .message-header
.popup-menu-content .message .message-header .message-header-content .event-time
.popup-sub-menu .popup-separator-menu-item .popup-separator-menu-item-separator
.popup-menu-content StEntry
.popup-menu-content StEntry:hover
.popup-menu-content StEntry:focus
.popup-menu-content StEntry .hint-text
.popup-menu-content StEntry:insensitive
.popup-menu-content .device-subtitle
.popup-menu-content .toggle-switch
.popup-menu-content .toggle-switch:checked
.popup-menu-content .toggle-switch:checked:hover
.popup-menu-content
.popup-menu-content.quick-settings
.popup-sub-menu
.quick-settings-system-item .button
.quick-settings-system-item .button:insensitive
.quick-settings-system-item .button:hover
.quick-settings-system-item .button:focus
.quick-settings-system-item .button:active
.quick-settings-system-item .button:active:hover
.quick-settings-system-item .button:checked
.popup-separator-menu-item .popup-separator-menu-item-separator
.quick-toggle.button:checked
.quick-toggle.button:checked:hover
.quick-toggle.button:checked:focus
.quick-toggle.button:checked:selected
.quick-toggle.button:checked:active
.quick-toggle.button:checked:active:hover
.quick-toggle.button:checked:active:focus
.quick-slider .slider-bin:focus
.slider
.toggle-switch
.toggle-switch .handle
.toggle-switch:checked
.toggle-switch:checked:hover
.toggle-switch:checked .handle
```

## Verification

The checked-in regression tests are `tools/menu-owner-test.js`,
`tools/shell-style-compat-test.js`, `tools/shell-style-test.js`,
`tools/quick-settings-test.js`, `tools/app-icon-menu-test.js`,
`tools/dynamic-color-test.js`, `tools/shade-reveal-test.js` and
`tools/performance-test.js`. Themed-icon fixture APIs were updated for the shared
accessor/notification behavior.

A one-off comparison against the pre-change stylesheet and real Material palette
builders evaluated 5,588 owned-menu cascade cases in light and dark: **0 differences**.
This included stock/unified/panel boxes, grouped app menus, controls and checked dual
Quick Settings tiles. The wide-tile ink assertion is retained in the QS regression test.

No nested Shell, probe, live System Monitor screenshot, live lock/unlock check or nested
journal check was run: the requested environment has no D-Bus. These remain the live
verification limits. No commit was made; all changes remain in the working tree.

### Ownership review follow-up (2026-11-13)

The regression suite now checks first-caller ownership for both menus and sections,
stock-built menus receiving extension rows, extension-built indicator menus, foreign
`PopupSubMenuMenuItem`/section additions that leave their stock parent owned, all panel
classes (including Quick Settings), stock status roles and Andromeda indicator ancestry,
and the pre-enable foreign-indicator fallback. Integration checks verify that owned
classes and separator hairlines survive extension additions, foreign indicators remain
unstyled, panel class changes reclassify correctly, and teardown restores hooks/classes.

The five requested suites and the shared-class-list consumer test were re-run; every
command exited 0. Full output from this follow-up:

```text
$ gjs -m tools/menu-owner-test.js
Menu ownership: 143 checks PASS (first callers, stock/Andromeda guards, foreign indicators, sections/submenus, markers, hairlines, teardown)
$ gjs -m tools/shell-style-compat-test.js
Shell style compatibility: 773 checks PASS (full scheme/mode matrix, _sync ordering, stored values, idle notifications, dynamic-color coalescing)
$ gjs -m tools/app-icon-menu-test.js
App icon, bar and phone menus, Manage Windows: 5008 checks PASS
$ gjs -m tools/quick-settings-test.js
Quick Settings: owned/foreign popup cascades, panel geometry, small surfaces/states/restoration, click routing, slider dragging, OSD target signals/feedback, disposed actors and teardown PASS
$ gjs -m tools/dynamic-color-test.js
Dynamic color: 804 checks PASS (layout picker, menu gaps, Phone Link roles, desks scrim, widget halo, both schemes and stylesheet order)
$ node tools/shell-style-test.js
Shell style: truth table, synchronous queries, coalesced signals, lock/greeter, teardown and callers PASS
```

Additional follow-up checks exited 0 with no output: ESLint 9 on the four JavaScript
files changed by this fix, `python3 -I tools/check-imports.py`,
`glib-compile-schemas --strict --dry-run schemas/`, and `git diff --check`.

No probe or nested Shell was run, as requested. No commit was made.

## Test output

Every command below exited 0. `gjs -m` was used except for the three Node tests
(`shell-style-test.js`, `shade-reveal-test.js`, `window-menu-test.js`). These are
individual suite result lines; the performance suite's component results follow.

```text
tools/menu-owner-test.js: Menu ownership: 143 checks PASS
tools/shell-style-compat-test.js: Shell style compatibility: 773 checks PASS
tools/shell-style-test.js: Shell style: truth table, synchronous queries, coalesced signals, lock/greeter, teardown and callers PASS
tools/quick-settings-test.js: Quick Settings: owned/foreign popup cascades, panel geometry, small surfaces/states/restoration, click routing, slider dragging, OSD target signals/feedback, disposed actors and teardown PASS
tools/app-icon-menu-test.js: App icon, bar and phone menus, Manage Windows: 5008 checks PASS
tools/dynamic-color-test.js: Dynamic color: 804 checks PASS
tools/shade-reveal-test.js: shade reveal: PASS (bounds, actor sizes, shadow geometry/cache key, paint gate, reversal, foreign overrides, swaps, arrows, motion policy, pulls, stretch, spring release, takeover, routed swipes, fallback, failure, cancellation, teardown)
tools/themed-icons-test.js: Themed icons: 3208 checks passed; 5 installed icons rendered without a display.
tools/calendar-test.js: Calendar: data validity, same-day selection, week numbers, fades, focus, clock ticks and teardown PASS
tools/window-menu-test.js: window-menu: visibility/order, 2/6/16 desks, work-area caps, keyboard focus/scrolling, shared motion/anchor composition, shadow clips and open-menu lifecycle PASS
tools/panel-menus-test.js: panel menus: hover, one-click switches, extra managers, Activities, keyboard path and teardown PASS
tools/system-tray-test.js: system-tray: 83 checks passed
tools/phone-ui-test.js: Phone UI: every state, pill glyph, chooser, unpairing and notification decisions PASS
Phone pairing: feature-owned request survives close, accepts, rejects, retries, cancels and handles daemon loss PASS
Phone daemon pairing API: v8 key, daemon deadline, Accept/Reject and result publication PASS
tools/desktop-test.js: desktop-host: 3843 checks passed
tools/widgets-test.js: widgets: 71958 checks passed
tools/screen-capture-test.js: screen-capture: 1449 checks passed
tools/setup-test.js: Setup: atomic settings writes and both reboot fallbacks PASS (memory settings and fake buses)
Setup gate: deferred failure notifications, lock/startup races, rebases and teardown PASS
Setup gate: import boundary, migration, lock/GDM modes, synchronous user startup and teardown PASS
Setup: compatibility, choices, helper protocol, failure and asynchronous cancellation PASS
Setup: locked-key preflight and lock/unlock cancellation with real Applying work preserved PASS
tools/desks-windows-test.js: desks-windows: 139 checks passed
tools/qs-edit-test.js: QS edit: icons, labels, natural heights, selection, resize, scrolled drag, placement easing, fade through, undo, persistence, bindings, confirmation, accessibility and restoration PASS
tools/lifecycle-test.js: Lifecycle: handoff, shutdown, cancellation, error isolation and popup allocation order PASS
```

`tools/performance-test.js`:

```text
lazy feature loading: PASS (mode, ordering, keys, cancellation, readiness, warm lookup, session pop)
greeter cover loading: PASS (paint gate, first import, readiness and cancellation)
Material imports: PASS (27 modules, exports resolve, preferences load none)
dynamic color: PASS (style, contrast, wallpaper, mode, disable, cache identity, warm apply, synthetic variant reload, late invalidation)
app theming idle: PASS (probe read failures, generation restart, delayed Flatpak I/O, GTK, retry, re-enable, disable/undo)
Drop-in sources: 29 checks passed (no D-Bus).
Drop-in results: PASS (clipboard hash/action reuse, recents/index races, query cancellation, close)
Drop-in sources: PASS (async discovery, newest 200, eight checks, monitor invalidation)
performance lifecycle: PASS
notification updates: PASS (one of 50, visible timestamps, completion/cancel/fallback sources)
drawer population: PASS (250 apps, 4 ms chunks, keyed reuse, refresh cancellation)
lock-screen row motion: PASS (one of 50, 100 translations, zero scans, structural updates)
battery attachment: PASS (late child, charging chip, destruction, replacement, zero polling)
Stash saves: PASS (preview-only refresh, pending pins/downloads, batching, flush before reload)
shared battery: PASS (one proxy, initialization, fan-out, behavior, independent releases, cancellation, disable)
```

Additional checks (exit 0, no output):

```text
glib-compile-schemas --strict --dry-run schemas/
python3 -I tools/check-imports.py
git diff --check
ESLint 9 on all changed JavaScript files (cached local executable, repo configuration)
```

Environment/fixture notes from otherwise passing tests:

- Themed icons: `SKIP missing /usr/share/icons/Adwaita/scalable/apps/org.gnome.Calculator.svg`.
- Widgets: native image decoding through glycin needs D-Bus; the existing suite used its
  raw-pixel transport fallback.
- Setup: the simulated failed download logs `Andromeda setup: WARN ocean download failed`.
