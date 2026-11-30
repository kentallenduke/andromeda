# 76. OLED pixel shift

User request 2026-11-20. Andromeda's always-visible chrome (36 dp top bar, taskbar, home-screen
icons and widgets) is the classic OLED burn-in pattern. GNOME 51 and Mutter have no burn-in
protection (only idle blank/dim and dark style), and ChromeOS has none for its shelf. Android
does: SystemUI's `BurnInHelperKt` moves always-on content along a slow zigzag. Andromeda
adopts that idea for its chrome, on by default for monitors it detects as OLED, with a toggle.

Already covered elsewhere, not rebuilt here: taskbar autohide (`taskbar-always-show` = false,
spec 10), dark theme schedule (spec 66), 15 s lock-screen blank (07 Rev 32), bars hide in
fullscreen (24 Rev 15/16).

## Reference values (Googlebook SystemUI, `doze/util/BurnInHelperKt`)

```java
getBurnInOffset(amplitude, xAxis) =
    (int) zigzag(System.currentTimeMillis() / 60000f, amplitude, xAxis ? 43f : 271f);
zigzag(t, amplitude, period): f = (t % period) / (period / 2); if (f > 1) f = 2 - f;
    return lerp(0, amplitude, f);
```

Android's AOD amplitudes are 8 dp (x) and 50 dp (y), meant for a clock on a black screen. Chrome
that sits in a 36 dp bar can't move that far. Andromeda uses the same zigzag with:

- five whole-px positions per axis with equal dwell, centered:
  `offset = min(4, floor(zigzag(tMinutes, 5, period))) - 2`, so each axis takes -2…+2 logical px
  and each value holds for a fifth of every half period. (Android's `(int) zigzag(t, 4, P)`
  reaches +2 only at the exact peak, which a timer can skip; found in review.)
- periods 43 min (x) and 67 min (y). They are coprime, so the path covers the 5×5 box. Android's
  271 min y period would leave y nearly still across a working day.
- `tMinutes` = wall clock (`GLib.get_real_time() / 60e6`), so the position is stateless: after a
  suspend or unlock, it is recomputed, not resumed.

## Part A. OLED detection (`lib/oledDetect.js`, new)

Pure parsing plus a reader, using GLib/Gio only (no St, Clutter, Meta, Main), so `prefs.js` can
import it too.

- `parseEdid(bytes) -> {oled: boolean, signal: string|null, vendor, product, name}`. Look at,
  in order, and stop at the first hit:
  1. **DisplayID 1.3 Display Device Data block** (tag `0x0C`): Display Device Technology byte,
     `(tech & 0xF0) === 0x50` "Organic LED/OEL".
  2. **DisplayID 2.x Display Parameters block** (tag `0x21`): byte `0x1E`,
     `((b >> 4) & 0x07) === 2` "Organic LED".
  3. **AMD FreeSync vendor-specific data block** in a CTA-861 extension (OUI `0x00001A`),
     version >= 3, Flags 5 byte `(b >> 6) === 2` "Display is OLED".
  4. **Known-panel table** (`lib/oledPanels.js`, a small array of `{vendor, namePrefix}` or
     `{vendor, product}`). Start with Samsung Display laptop AMOLED panels: PNP `SDC`, monitor
     name descriptor starting `ATNA`. Only add entries with a source; note it in a comment.
  5. A monitor name descriptor containing `OLED` (case-insensitive).
  DisplayID may be an EDID extension block (tag `0x70`) or a standalone blob. Byte offsets and
  payload pointers must match edid-decode (`parse_displayid_display_device`,
  `parse_displayid_parameters_v2`, `cta_amd`). Its `x` points at the data block's tag byte, so
  `0x1E` counts from the tag, header included. Verified on the user's laptop (Dell XPS 13, LG
  `LP134WQ…`): its DisplayID 2.0 extension's `0x21` block (32 bytes with header) has
  `b[0x1E] = 0x13`, technology 1 = Active Matrix LCD. Truncated or malformed blocks are skipped,
  never throw. A DisplayID 2 block that declares LCD (1) is a definite "not OLED": later
  signals don't override it. [edid-decode source](https://github.com/gjasny/v4l-utils/tree/master/utils/edid-decode)
- sysfs `edid` files `stat` as size 0; read to EOF, don't trust the size.
- Rejected: an HDR static-metadata "min luminance near 0" heuristic. Many LCD EDIDs leave it 0,
  and mini-LED reports near-black too.
- `readConnectorEdid(connector, cancellable)`: async read of `/sys/class/drm/card*-<connector>/edid`
  through `Gio.File` (`load_contents_async`). Enumerate `/sys/class/drm` asynchronously; empty,
  missing or unreadable files mean "not OLED".
- **Shell side** (`features/pixelShift.js`): map each `Main.layoutManager.monitors[i]` to its
  connector. Use Mutter's monitor objects if they're introspectable in Mutter 51 (check
  `/usr/lib64/mutter-51` typelib: `global.backend.get_monitor_manager()` and per-monitor
  `get_connector()` / logical monitor). Otherwise call `org.gnome.Mutter.DisplayConfig`
  `GetCurrentState` asynchronously and match logical monitors by geometry. Re-detect on
  `Main.layoutManager` `monitors-changed`, deferred to an idle, cancelling any read in flight.
  Cache results per connector + vendor + product + serial.
- `tools/oled-detect.js` (`gjs -m`): prints each connector with vendor, product, name, verdict
  and the signal that decided it. The user runs it on their desktop's OLED monitor; a miss there
  means a new table entry, not a new heuristic.

## Part B. Pixel shift (`features/pixelShift.js`, new)

- Key `burn-in-shift-enabled` (b, default `true`). Summary `Pixel shift on OLED displays`.
  On means "shift on monitors detected as OLED". Nothing shifts on a monitor not detected as
  OLED, whatever the key says. Feature modes: `user` only (not `unlock-dialog`, the lock screen
  blanks after 15 s; not `gdm`).
- What moves, by the same (x, y) offset per monitor, as `translation_x/y = offset * scale_factor`
  (`St.ThemeContext...scale_factor`, whole px; AGENTS.md display-scale rules), set instantly with
  no ease:
  - **Top bar** on that monitor: the content boxes (`Main.panel._leftBox`, `_centerBox`,
    `_rightBox`, or Andromeda's own wrappers if it replaced them). **Never** `Main.panel` or
    `Main.layoutManager.panelBox`: `features/battery.js`, `features/iconChip.js`,
    `features/quickSharePanelBase.js` treat `Main.panel.translation_y !== 0` as "panel hidden",
    and `lib/startupChrome.js` and the shade reveal / fullscreen slide own those translations.
  - **Taskbar** on that monitor: its contents (launcher pill, app icons, tray), never the bar
    container. Autohide owns the container's translation (`features/taskbar.js`, "Autohide
    changes translation only"), and drag motion and the unlock animation (`unlockItems()`) set
    translation on items. If no actor has a free translation, add one Andromeda-owned wrapper.
  - **Home screen**: the desktop icon grid and the widget layer on that monitor
    (`features/desktop.js`, widgets). Hit testing, drop outlines and drag start positions must
    line up with what's painted. The unlock rings animate items, so shift a container, not items.
  - Audit every other writer of `translation_x/y` on each chosen actor and list them in the commit
    message. Exactly one owner per actor.
- What doesn't move: windows, wallpaper, bar and taskbar backgrounds, scrims (spec 71), screen
  corners, popups and menus (transient; BoxPointers follow their source actor's transformed
  position, check that), OSDs, notifications, lock and login screens. Struts and work areas
  don't change: translation never changes allocation.
- **Scheduling**: one `GLib.timeout_add(GLib.PRIORITY_LOW, ...)` to the next instant either axis's
  whole-px value changes, computed from the zigzag (about every 4.3 min for x, 6.7 min for y), then
  re-armed. No periodic tick (USER RULE: no polling). No source at all when the key is off, no
  monitor is OLED, the session is locked, or every OLED monitor is blanked or in fullscreen. On
  unlock / un-blank / monitors-changed, recompute and apply at once.
- Off (key false, feature disabled, monitor no longer OLED): restore translation 0 on every actor
  it shifted; remove the source; disconnect everything (`connectObject(..., this)`).
- Large Text, scales 1, 1.667 and 2: offsets are logical px × `scale_factor`, so at 1.667 they are
  whole logical px (≈1.67 physical); never multiply by the fractional monitor scale.

## Part C. Settings row (`prefsPages.js`)

- Appearance page, new group `Display` after `Top bar`: `Adw.SwitchRow` title `Pixel shift`,
  subtitle `Moves the top bar, taskbar and home screen by a few pixels over time on OLED
  displays to prevent burn-in`. Bound to `burn-in-shift-enabled`.
- The row uses `lib/oledDetect.js` (async, on `map` per AGENTS.md GTK4 rule) to append a second
  line: `OLED display detected: <name>` (comma-separated if several) or `No OLED display detected`.
  The row stays sensitive either way.
- Add the row to drawer search (spec 65) like other switch rows.
- Schema key in `schemas/org.gnome.shell.extensions.andromeda.gschema.xml`;
  `glib-compile-schemas --strict --dry-run schemas/` passes. American English everywhere.

## Checks

- `tools/oled-detect-test.js` (gjs): synthetic EDID fixtures, built in the test, for each
  signal 1–5, a plain IPS LCD EDID (negative), truncated blocks, a DisplayID extension block and a
  standalone DisplayID blob. **No real EDIDs in the repo**: they carry panel serial numbers.
- `tools/pixel-shift-test.js`: zigzag values match the Java formula at sample times; offsets stay
  within -2…+2; next-change computation never returns a time in the past or less than 1 s ahead.
- Targeted probe step: a test hook marks the probe monitor as OLED; assert the top bar boxes,
  taskbar contents and desktop grid get the same whole-px translation, `Main.panel.translation_y`
  stays 0, the work area is unchanged, the source is removed when the key is set false in the
  probe's own settings backend (never `gsettings`), and no CRITICAL appears. Scale 1 and 2.
- Real checks (user): run `gjs -m tools/oled-detect.js` on the laptop (expect not OLED: LG
  `LP134WQ…` IPS) and on the desktop OLED monitor (expect OLED; if not, report the printed
  vendor/product/name for the table). Open Settings > Appearance > Pixel shift and confirm the
  detection line.

## Rev 1 (2026-11-28): screen-edge clicks still reach the corner buttons

User (desktop, AW2725Q OLED): pushing the pointer into the top-left corner and clicking doesn't open the
calendar, and the top-right corner doesn't open Quick Settings; on the laptop (LCD, no shift) both work.
Cause: translation moves picking with painting. While the top bar boxes sit at `ty > 0` (or `tx > 0` on the
left, `tx < 0` on the right), the screen-edge rows/columns they left uncovered pick `Main.panel` itself,
so the edge press never reaches the edge button.

The shift itself doesn't change (same 5×5 orbit, same actors). Hit testing at the screen edge does:
- While the panel boxes are in the shifted set with a non-zero offset `(tx, ty)`, connect
  `Main.panel` `button-press-event` (connectObject, disconnected when the boxes leave the set and in disable()).
- Handle a press only when `global.stage.get_event_actor(event) === Main.panel` (bare panel; Clutter 51's
  `event.get_source()` is null) and its stage point `(x, y)` is in the strip the shift uncovered at the
  primary monitor's edge: `y < monitor.y + ty`, or `x < monitor.x + tx`, or `x >= monitor.x + monitor.width + tx`
  (each only for the sign that uncovers it).
- Map the point to where it was before the shift, `(x + tx, y + ty)`, clamped inside the monitor, and pick the
  reactive actor there (`global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, ...)`). Redirect only when that
  actor is inside the **date menu** or **Quick Settings** button (`Main.panel.statusArea.dateMenu` / `.quickSettings`):
  toggle that button's menu and return `Clutter.EVENT_STOP`. Anything else returns `Clutter.EVENT_PROPAGATE`, and the
  stock window-drag gesture is vetoed only for presses that are redirected. (Review: forwarding the raw event to other
  controls, such as the desk chip, gave them the original coordinates, which they reject, and the press was lost.)
- **While a panel menu is open**, the press goes to the menu's grab and `features/pressedPill.js` `_switchOnPress`
  picks the source under the press. When that pick is `Main.panel` itself, it asks the pixel-shift feature for the
  corner button at that point (same lookup as above) and switches to that button's menu as for a direct press.
- Presses anywhere else are untouched: what is painted under the pointer stays what gets the click.
- Taskbar and desktop grid: unchanged (no screen-edge targets reported).

Checks: probe step `pixelShift` adds, with the probe monitor marked OLED and an offset forced to (+2, +2) and
then (−2, +2): a virtual-pointer press at the top-left corner pixel opens the date menu, at the top-right
corner pixel opens Quick Settings (close each after); with the date menu open at (+2, +2), the top-right corner
press switches to Quick Settings (date menu closed); both work again with the offset at 0 and after
disable (no handler left). Scale 1 and 2, and 1.6666667 at 2560x1600; the step asserts the primary monitor's actual scale matches the
requested `PROBE_SCALE` before the corner checks. No CRITICALs. Opening Quick Settings at a fractional scale logs a
relayout-in-allocation diagnostic (`QuickNoteToggle` label) on master too (2026-11-28, not this change): the step opens
and closes both menus once before it starts counting Shell errors, and that bug is tracked separately.

## Rev 2 (2026-11-29): desk switches and the overview keep the home screen's shift

User (desktop, AW2725Q OLED): switching desks, the widgets and desktop icons move up during the slide and
drop back when it ends. Cause: the shift moves the desktop layer (`DesktopFeature._layer`) with
`translation_x/y`, but the desk-switch animation paints the home screen through a `Clutter.Clone` of that
layer (the `WorkspaceBackground._createBackground` override in `features/desktop.js`), and a clone paints its
source without the source's own transform. The overview-opening clone (`_showOverviewClone`) has the same gap.
At a non-zero offset the clone draws the grid up to 2 × scale px away from the real layer, then the real layer
reappears at the shifted spot.

- Both clones of `_layer` carry the layer's current translation: the clone's `translation_x/y` follow
  `_layer.translation_x/y` while the clone lives (a bound property, released when the clone is destroyed),
  so a shift step during a slow switch or an open overview moves them together.
- Nothing else changes: no shift off a non-OLED monitor, same orbit, same actors.

Checks: probe step `pixelShift`, with the probe monitor marked OLED and the offset forced to (+2, +2): start a desk
switch with a raised slow-down factor and check every desktop clone in the switch's `WorkspaceBackground`s has
`translation_x/y` equal to the layer's (non-zero); open the overview and check the same on the overview clone;
a forced offset change while the switch runs updates the clone. Offset 0: clones at translation 0. Scale 1 and 2,
and 1.6666667 at 2560x1600. No CRITICALs.

## Rev 3 (2026-11-29): the screen-edge strip reaches every top bar item

User (desktop, AW2725Q OLED): pushing the pointer all the way up over a top bar item and clicking only opens the
calendar; every other item ignores the click. Cause: Rev 1 redirects the uncovered strip only to the date menu and
Quick Settings. While `ty > 0` the top 1-2 px row (at scale 2, 2-4 px) over every other item picks bare `Main.panel`.

The shift and the uncovered-strip test stay as in Rev 1. What the strip reaches changes:
- `cornerButtonAt(x, y)` becomes `edgeTargetAt(x, y)`. Same strip test, same mapped point `(x + tx, y + ty)`
  clamped inside the monitor, same pick, same "inside a shifted panel box" test, but no button whitelist. It
  returns `{actor, x, y}`: the reactive actor picked at the mapped point and the mapped stage coordinates, or null.
- A strip press is redirected only for a primary-button press. From the picked actor, find the item with
  `Main.panel.menuManager._findMenuForSource(actor)` (it walks up the parents). No menu, or a source that isn't
  reactive or mapped: propagate. Otherwise activate it like a direct press on the mapped point would, in this order:
  1. The source has `_andromedaPanelPress` (the desk chip): call `_andromedaPanelPress(event, [x, y])` with the
     mapped coordinates and return its result. The desk chip uses those coordinates instead of `event.get_coords()`,
     so a strip press over an arrow switches desks and one over the name opens its menu.
  2. A reactive, visible `St.Button` lies between the picked actor and the source (the picked actor itself counts,
     the source doesn't): `emit('clicked', 1)` on the innermost one and stop. System tray icons and the media pill's
     play/pause button work this way; a direct click on them doesn't open the surrounding item's menu either.
  3. A `PopupDummyMenu` (action-only item): Activities toggles the overview when
     `Main.overview.shouldToggleByCornerOrButton()`, as stock does, and stops. Any other action-only item (Glint,
     the Swoop Share chips, the updater chip) gets `source.emit('button-press-event', event)`, and its result is
     returned. Their handlers read only the button and event type, never the coordinates.
  4. A real menu: `menu.toggle()` and stop, as stock's press gesture does.
- The window-drag veto covers exactly the presses this redirects (a press that would propagate still starts a
  window drag, as on bare panel).
- **While a panel menu is open**, `features/pressedPill.js` `_switchOnPress` uses `edgeTargetAt` when its pick is
  bare `Main.panel`: it takes `target.actor` as the source pick and passes the mapped `[x, y]` to
  `_andromedaPanelPress`. Its existing switching rules then hold for every item, not just the two corner buttons.
- Hover in the strip doesn't light the item (only presses are redirected). Taskbar and desktop grid: unchanged.

Checks: probe step `pixelShift` keeps the Rev 1 corner checks and adds, with the offset forced to (+2, +2): for
every visible item in the primary panel's left, center and right boxes, a virtual-pointer press on the monitor's
top pixel row, at the item's horizontal center before the shift, activates it. A real menu opens (close it after);
Activities shows the overview (hide it after); the desk chip opens its menu; action-only items whose action changes
session state (Glint, Swoop, updater) are skipped and listed in the log. With the date menu open, a top-row press over
another menu item switches to that item's menu. With the offset at 0 and after disable, no handler is left. Scale 1,
2, and 1.6666667 at 2560x1600. No CRITICALs.
