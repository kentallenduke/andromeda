# 109 — Top bar tooltips

User request (2026-12-04): "Also add tooltips in the topbar". Ships in 1.0 Beta 5.0.1. Design by Fable (user
authorized Fable to decide).

Top bar tooltips use the existing `.andromeda-tray-tooltip` styling. Rev 2 (user, 2026-12-06): they match the
taskbar tooltip colors (surface container + popup ink in `features/dynamicColor.js`), light in light mode and dark in
dark mode, instead of the Material 3 PlainTooltip inverse surface.

## 1. Items and strings

Text is resolved at show time and frozen while shown. Order: the item's own `_tooltipName` (string; `null` = no
tooltip), then a stock-role override, then the item's `accessible_name`. Empty → no tooltip.

| Item | Text | Source |
|---|---|---|
| Clock (`dateMenu`, both placements) | full date `%A, %B %-d, %Y` → "Friday, December 4, 2026" | stock override; same WallClock tz as `lib/clockFormat.js` (`fullDateText()`) |
| Quick Settings | "Quick Settings" + second line when Andromeda battery has state | stock override |
| Notifications | "Notifications" | accessible name |
| Clipboard | "Clipboard" | accessible name |
| Stash (tote) | "Stash" | `_tooltipName` (its accessible name is a sentence, `features/tote.js` ~170) |
| Glint (magic pointer) | "Glint" | accessible name |
| System tray chevron | "System tray" | accessible name |
| Overflow dots | "N hidden top bar items" | accessible name |
| Focus chip (icon only) | "Focus" / "Focus is on, …" / "<phase>, <time> left" | accessible name |
| Recording chip | "Recording screen" | accessible name |
| Media pill | "<title> · <artists>" (title alone if no artist) | `_tooltipName` where `features/media.js` ~2585 sets the name |
| Keyboard indicator | current input source `displayName` ("English (US)"), fallback "Keyboard" | stock override |
| Stock a11y, screen sharing, foreign indicators, login a11y button | their `accessible_name` | fallback |

- Battery line (pure function of `{level, attribution}` from `features/battery.js` ~700, formatter in
  `lib/batteryModel.js`): "Battery 85%"; bolt → " · Charging"; defend → " · Charging paused"; plus → " · Battery
  Saver on"; question → "Battery level unknown". No battery / feature off → no second line.
- **No tooltip** (`_tooltipName = null`): Desk label, Quick Share send/receive/nearby chips, updater chip (text chips
  that already say what they are). Activities stays hidden. Non-reactive items (`setSensitive(false)`) get none.
- The taskbar keeps its own tooltip system.

## 2. Behavior

- Delay 500 ms of continuous hover. Warm window: if a tooltip was visible within the last 300 ms, the next item's
  shows at once.
- Fade in 100 ms (opacity); instant with animations off or reduced motion. Hide is instant.
- Placement: below the bar, centered on the item's own transformed extents (edge items: on the pill, not the spec 05
  gap strip); y = item bottom + 8 dp; x clamped to the item's monitor work area with 8 dp side margin; all × scale_factor,
  whole px. Tooltip width including padding is capped at 300 dp. Clock dates wrap so the full localized date
  remains visible. Other tooltips ellipsize. The two-line QS text is centered.
- Spec 05 edge padding: the 24 dp gaps already hover the edge item, so they trigger its tooltip.
- Hide on: pointer leave; press / touch begin / scroll / key press on the item; `key-focus-in`; item gains pseudo
  class `active` or `checked`; unmap / destroy; session mode `updated`; `in-fullscreen-changed`; monitors changed;
  overview showing/hiding; scale-factor or theme change (including font resolution).
- Never show: from keyboard focus; while `Main.panel.menuManager.activeMenu` is set; while the item is
  active/checked. After a press, suppressed until the pointer leaves and re-enters.
- Fullscreen: no `trackFullscreen` (stock `_updateActorVisibility` would pop a hidden tooltip, layout.js ~982); no
  unredirect hold of its own (`features/fullscreenBars.js` ~169 already holds while the bar is over fullscreen).
- Session modes: user, unlock-dialog, gdm (only clock, QS, keyboard, a11y exist there; no user content leaks).
- Secondary bars (spec 84): clock button → full date; status pill → QS text; clamped to that monitor.

## 3. Implementation

- `lib/hoverTooltip.js`: `class HoverTooltip({allow})` with `enable()`, `add(actor, text)` (string or function),
  `remove(actor)`, `hide()`, `disable()`; export pure `tooltipPosition(anchor, size, area, scale)` for unit tests.
  - Actor: `St.Widget` container in `addTopChrome` holding an `St.Label` (`andromeda-tray-tooltip`,
    `Atk.Role.TOOL_TIP`); container gets `add_accessible_state(Atk.StateType.HORIZONTAL)`.
  - Measure the inner label (never the top-chrome container); `show()` before `set_position` (AGENTS.md uiGroup rule).
  - Per target via `connectObject(..., this)`: `notify::hover`, `key-focus-in`, `captured-event` (always PROPAGATE),
    `notify::pseudo-class`, `notify::mapped`, `destroy`.
- `lib/topBarTooltips.js`: always-on runtime like `PanelEdges`, started/stopped beside it in `extension.js`; no
  schema key, no prefs row. Scans `Main.panel._leftBox/_centerBox/_rightBox`, follows `child-added/removed` (child =
  `container` bin → target is its child, or a direct button). No stock prototype patched. Exports
  `addTopBarTooltip(actor, text)` / `removeTopBarTooltip(actor)` (no-ops when inactive) for `features/secondaryTopBar.js`.
- Feature edits: `_tooltipName` in tote.js, media.js, deskLabel.js, quickSharePanelBase.js, quickShareNearbyChip.js,
  updater.js; `fullDateText()` in lib/clockFormat.js; battery text accessor in features/battery.js + pure formatter in
  lib/batteryModel.js.
- Reuse: systemTray.js and panelOverflow.js drop their private tooltip label/timers for a `HoverTooltip` with
  `allow: () => !menu.isOpen` (this also fixes their stage-wide clamp → monitor clamp).
- disable(): cancel timers, `disconnectObject` every target, boxes, display, `Main.sessionMode`, overview; destroy the
  container.
- Scale / Large Text: size only from the label's preferred size; no fixed height.
- Accessibility: never write `accessible_name`, `label_actor` or descriptions on targets; tooltip not focusable.

## 4. Tests

- Unit: `tooltipPosition` (centered, left/right clamp, whole px at scale 1 and 2), battery line variants,
  `fullDateText`.
- Probe step `topbarTooltips` (user mode; add to `tools/probe/coverage.json` with the two lib files, systemTray.js,
  panelOverflow.js, secondaryTopBar.js), at s1, s1667, s2, lt:
  1. Hover the clock: hidden at 400 ms, visible by 700 ms, text = formatted date.
  2. y = bar bottom + 8·scale ±1; centered ±1 unless clamped; ≥ 8·scale inside the monitor; integer x/y/w/h; label
     not ellipsized (lt: taller than s1).
  3. Move to QS within the warm window: shown in < 150 ms. Pointer in the right 24 dp corner gap: same tooltip,
     anchored on the pill.
  4. Press: hidden within a frame. Menu open: no tooltip on any bar item. After close with the pointer still there:
     none until leave + re-enter.
  5. Exact strings for Notifications, Stash, Clipboard, Glint; none on the Desk label (top-bar placement) after 800 ms.
  6. `grab_key_focus` on an item shows none and hides a shown one.
  7. Fullscreen window: never visible; works with the bar slid in; hidden on leaving fullscreen.
  8. MONITOR2: secondary clock and status tooltips stay inside that monitor.
  9. After the feature stops: no tooltip actor in uiGroup; no St-CRITICAL or "Spurious clutter_actor_allocate".
- `topbarTooltipsGdm`: clock and QS tooltips on the login screen, no CRITICALs.
- Re-run the tray and overflow steps select.sh picks (their tooltip code moves).

Known limits: foreign indicators may have odd accessible names (if so, restrict the fallback to stock + Andromeda
items via `lib/menuOwner.js`); an autohidden side taskbar has no strut, so a left-clock tooltip can overlap the rail
by a few px; battery line covered by unit test only; `features/focus/panel.js` keeps its private tooltip.

Known limit (review, 2026-12-04): on the lock and login screens the clock's 24 dp edge gap shows no tooltip (the
calendar button is insensitive there, so the gap picks nothing); hovering the clock itself does.
