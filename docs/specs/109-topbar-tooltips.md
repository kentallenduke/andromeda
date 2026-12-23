# 109 — Top bar tooltips

User request (2026-12-04): "Also add tooltips in the topbar". Ships in 1.0 Beta 5.0.1. Design by Fable (user
authorized Fable to decide).

Top bar tooltips use the existing `.andromeda-tray-tooltip` styling. Rev 2 (user, 2026-12-06): they match the
taskbar tooltip colors (surface container + popup ink in `features/dynamicColor.js`), light in light mode and dark in
dark mode, instead of the Material 3 PlainTooltip inverse surface. Rev 2026-12-21: they also take the taskbar
tooltip's shape (see the end).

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

- Battery line uses `{level, attribution, profile}` from `features/battery.js`, formatted in `lib/batteryModel.js`.
  Default → "Battery 85%"; bolt → "Battery 85% · Charging"; bolt with `powerSave` → "Battery 85% · Charging" and
  "Battery Saver on" on the next line (one line is cut off with Large Text); defend → "Battery 85% · Charging paused"; plus → "Battery 85% · Battery Saver on";
  question → "Battery level unknown". No battery / feature off → no second line.
- **No tooltip** (`_tooltipName = null`): Desk label, Quick Share send/receive/nearby chips, updater chip (text chips
  that already say what they are). Activities stays hidden. Non-reactive items (`setSensitive(false)`) get none.
- The taskbar keeps its own tooltip system.

## 2. Behavior

- Delay 500 ms of continuous hover. Warm window: if a tooltip was visible within the last 300 ms, the next item's
  shows at once.
- Fade in 100 ms (opacity); instant with animations off or reduced motion. Hide is instant.
- Placement: below the bar, centered on the item's own transformed extents (edge items: on the pill, not the spec 05
  gap strip); y = item bottom + 8 dp; x clamped to the item's monitor work area with 8 dp side margin; all × scale_factor,
  whole px. Tooltip width including padding is capped at 360 dp (300 dp before Rev 2026-12-21). Clock dates wrap so the full localized date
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

## *Rev 3* Tooltips morph between items, with the taskbar's open and close motion (user, 2026-12-07)

The user: "For the tooltip at the top, make them morph and clean transition just like with the taskbar items".
Today `lib/hoverTooltip.js` hides the tooltip at once on leave and fades a new one in (100 ms) on the next item, so
moving along the bar blinks. The taskbar label (spec 24 Rev 27, `features/taskbar.js` `queueTooltip` / `_clearTooltip`)
slides and reshapes between neighbors and cross-fades its text. `HoverTooltip` gets the same motion, so the top bar,
the secondary bars (spec 84), the system tray and the overflow menu all share it.

**Open** (fresh show, no tooltip up). Pivot `(0.5, 0)` (the tooltip hangs below the bar). Start at opacity 0, scale
0.94, `translation_y = -8 * scale_factor` (toward the bar). Ease scale and translation to 1 / 0 over 200 ms
(`EMPHASIZED_DECELERATE`) and opacity to 255 over 120 ms (`STANDARD_DECELERATE`), through `easeActor` from
`lib/motion.js`, as the taskbar does (`LABEL_OPEN_DURATION`, `LABEL_FADE_DURATION`). Replaces the 100 ms fade.

**Close.** Pointer leave (`notify::hover` false) fades: opacity 0, scale 0.97, `translation_y = -4 * scale_factor`, 120 ms,
`EMPHASIZED_ACCELERATE`; at its end the morph ends, every transition is removed and the container hides. Every other hide
trigger in section 2 stays instant (press, touch, scroll, key, key focus, active/checked, unmap, reactive off, destroy,
menu open, session mode, fullscreen, monitors, overview, scale/theme). An instant hide during the fade or a morph
removes all transitions at once. The warm window (300 ms) counts from the moment the tooltip actually hides.

**When it morphs.** `_enter(target)` no longer hides first: it only cancels a pending show and keeps a tooltip that is
up or fading out. The show then runs in an idle (no 500 ms delay) when the tooltip is still visible, including during
its close fade, or inside the warm window; otherwise after `HOVER_MS` as today. It morphs when the tooltip is visible
(shown or fading), the instance is `warm` (top bar and secondary bars; the tray and overflow menus keep `warm: false`,
so each of their items waits its own delay and opens fresh), animations are on and motion isn't reduced, the new
anchor is on the **same monitor** as the shown one, and the target or text differs. Re-entering the shown target during
its close fade with the same text only eases opacity, scale and translation back (200 ms, `EMPHASIZED_DECELERATE`) and
keeps a running morph going. Anything else is a fresh open; a monitor change, or reduced motion / animations off, jumps
straight to the new box with no motion. Fields that today mean "pending or shown" (`_target`) stay correct: hide
triggers of an item whose tooltip is fading out may be ignored, but never hide a tooltip that another item now owns.

**Structure.** Move `TooltipTextLayout` from `features/taskbar.js` into a new `lib/tooltipTextLayout.js` (same code,
exported) and import it in both. In `HoverTooltip.enable()`, add above the label a text box: `St.Widget` with
`layout_manager: new TooltipTextLayout()`, `clip_to_allocation: true`, `visible: false`, `x_expand`/`y_expand` true (the
container's BinLayout gives it the label's box), and `add_accessible_state(Atk.StateType.HORIZONTAL)`. It holds two
`St.Label` text layers, style class `andromeda-tray-tooltip andromeda-tray-tooltip-text`, opacity 0, wrap mode
`WORD_CHAR`. They get the tooltip's padding, font, ink and `text-align` but no fill:
```
.andromeda-tray-tooltip.andromeda-tray-tooltip-text,
.andromeda-menus-light .andromeda-tray-tooltip.andromeda-tray-tooltip-text { background-color: transparent; }
```
in `stylesheet.css` after the tooltip rules, and the same transparent rule in `features/dynamicColor.js` right after its
`.andromeda-tray-tooltip.andromeda-tray-tooltip` rule (~2337), so wallpaper colors don't fill the layers.
`disable()` destroys them with the container and nulls the fields.

**Morph, step by step** (spec 24 Rev 27 adapted; in `_show()` after the new title and placement are known):
1. Outgoing layer. Outside a morph: copy the label's current text, `line_wrap`, `ellipsize` and current size to the
   outgoing layer at opacity 255. During a morph (retarget), the layer with the higher current opacity is the outgoing
   one and fades from where it is; the other becomes the incoming one. A quick A → B → C keeps A's visible text fading
   and never blanks the pill.
2. `this._label.clutter_text.opacity = 0`, show the text box, then set the label's text, wrap and ellipsize and
   measure as today (`_measure()`; the label is hidden, and the container keeps its size until eased, so nothing jumps).
3. The incoming layer gets the new text, wrap and ellipsize settings and `set_size(box.width, box.height)`, opacity 0.
4. Geometry: remove the container's transitions, then `easeActor(container, {x, y, width, height, opacity: 255,
   scale_x: 1, scale_y: 1, translation_x: 0, translation_y: 0, duration: 200, onStopped}, EMPHASIZED_DECELERATE)`
   with the new rounded box. `show()` the container before it moves (AGENTS.md uiGroup rule); never measure the
   container itself.
5. Text: outgoing layer → opacity 0 over 90 ms (`STANDARD_ACCELERATE`); incoming → 255 over 120 ms with a 60 ms
   delay (`STANDARD_DECELERATE`).
6. End: `onStopped(finished)` guarded by a morph serial: only a finished, current morph calls `_endMorph()` (label text
   opacity 255, both layers lose their transitions and go to 0, text box hides). Every retarget bumps the serial.

`_endMorph()` also runs on a fresh open, a monitor jump, every instant hide, `_remeasure()` (which then sets the final
box directly, as today) and `disable()`. The close fade removes only `opacity`, `scale-x`, `scale-y`, `translation-x`,
`translation-y` before it starts, so a running morph's geometry still lands; its end calls `_endMorph()` and removes
all transitions before `hide()`.

Name the durations at the top of `lib/hoverTooltip.js` with the taskbar's names and values (`OPEN_MS 200`, `FADE_MS 120`,
`HIDE_MS 120`, `MORPH_MS 200`, `TEXT_OUT_MS 90`, `TEXT_IN_MS 120`, `TEXT_IN_DELAY_MS 60`).

**Unchanged.** Delays (500 ms, warm 300 ms), placement and clamping (`tooltipPosition`), the 300 dp cap, date
wrapping, ellipsizing, colors, accessibility, the `allow` rules and session modes.

**Fullscreen and unredirect.** `easeActor` holds unredirect only while an ease runs; every hide path ends or removes
the eases, so no hold outlives the tooltip. The tooltip still never shows on a fullscreen monitor.

**Scale and Large Text.** Sizes come from the label's preferred size as today; `translation_y` offsets are
`* scale_factor`; eased end values are the whole-px box `_measure()` returns.

**Tests.**
- `tools/topbar-tooltips-test.js` loads `hoverTooltip.js` with its imports stripped: bind the new names it uses
  (`easeActor`, the curves, `TooltipTextLayout` if referenced at load) so the suite still loads; add pure checks if a
  helper is extracted.
- Probe `topbarTooltips` (s1, s1667, s2, lt), keep the current checks; step 3 (move to QS in the warm window) now
  checks: within 150 ms the tooltip never hid (`visible()` every frame), `morph running` (an `x` or `width`
  transition on the container, label text opacity 0, text box visible, one layer showing the QS text); after 400 ms
  `morph settled` (no transitions, text box hidden, label text opacity 255, label text = QS text, box = `_measure()`
  box, whole px). Add: leave to empty bar space → still painted one frame later, gone and `visible` false by 250 ms;
  a press still hides within a frame; clock → QS → keyboard (or the next item) 50 ms apart settles on the last item with
  its text and never blanks the pill (some text layer above 0 on every painted frame; the leading layer's
  opacity drops by at most 40 at the retarget, as spec 24 Rev 27). Reduced motion: moving to QS jumps,
  no transitions. MONITOR2: moving from a primary item to a secondary-bar item does not morph across monitors.

## Rev 4 (2026-12-07, user): Quick Settings tooltip lists connected peripherals' batteries

User: "for the tooltip, hovering over the quick settings should show the device battery, along with connected
peripheral's batteries."

- The Quick Settings tooltip (top bar and the secondary bars' status pill, both through
  `quickSettingsTooltipText()`) is "Quick Settings", then the device battery line (unchanged, when there is one), then
  one line per connected peripheral with a battery (mouse, keyboard, headset, controller, ...), the same devices and
  order the Quick Settings peripheral chips show: `batteryModel.peripherals` sorted newest connection first, at most 4.
- Peripheral line: `<name> · <level>`, where `<level>` is `peripheralBatteryText()` ("60%", or "Low" / "OK" / "Full"
  for coarse levels), plus " · Charging" while it charges: "MX Master 3S · 60%", "Pixel Buds Pro · 80% · Charging".
  Each line is one template literal. The name has line breaks and runs of whitespace collapsed to one space and is
  trimmed; an empty name falls back to `peripheralKindLabel(kind)` ("Mouse"). A name longer than 20 characters is cut
  to 19 plus "…", so the level always stays visible inside the 300 dp cap. A stale reading (device out of range,
  `stale: true`) never says " · Charging".
- Peripheral lines follow the chips, not the `peripheral-battery` feature (that key only turns low-battery alerts on
  or off): they show in every session mode except the login screen (`Main.sessionMode.isGreeter`).
  No battery and no peripherals → "Quick Settings" alone; no system battery but a peripheral → "Quick Settings" then
  the peripheral lines.
- Formatting is a pure function in `lib/` (no St/GI), unit-tested in `tools/topbar-tooltips-test.js`: device line only,
  peripherals only, both, coarse level, charging, stale charging, more than 4 devices, empty name, a name with a line
  break, a long name, greeter → no peripheral lines.
- Text is still resolved at show time and frozen while shown. Each line ellipsizes at the width cap (long names); the
  lines stay centered.

## *Rev 2026-12-08* One timeline for the switch crossfade (sweep finding)
The 12-08 sweep caught the pill blank in 6 of 19 frames during a rapid switch at scale 2: the incoming text's delayed
transition could get its first tick after the outgoing text had already faded to zero. Both fades now run on one
timeline with unchanged timing, and a retarget keeps the leading layer's opacity. The probe counts hidden and
textless frames separately.

## *Rev 2026-12-21* Same pill as the taskbar tooltip (user)
The user asked why the top bar and taskbar tooltips look different. Rev 2 matched only the colors. The top bar tooltip
(`.andromeda-tray-tooltip`) now has the taskbar tooltip's shape: 10.5pt text, 8 × 16 px padding, 28 px corner radius
and a 360 dp width cap including padding (`MAX_WIDTH` in `lib/hoverTooltip.js`; CSS `max-width: 328px` is the
text's, so the desk-label tooltip, which takes its preferred width, also stays within 360 dp). The taskbar
tooltip's `max-width` goes from 360px to 328px for the same 360 dp pill, so long titles wrap at the same width in both
bars (it was 392 dp before). The `deskLabel` probe step checks the cap with a 28-character name. It replaces 9pt, 6 × 10 px, 10 px
and 300 dp. There is still no arrow: the tooltip sits 8 dp below the bar, so there is no room for one. The shared
class also restyles the system tray and desk-label tooltips the same way.
