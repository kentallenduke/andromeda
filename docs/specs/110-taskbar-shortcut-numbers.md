# 110 — Taskbar shortcut numbers

User request (2026-12-06): show which Super+number opens which taskbar app. While Super is held, pinned taskbar apps
show a small number badge. This replaces the shelved "Quick Ring" idea (a hold-Super pie launcher), which the user
dropped in favor of the stock Super+1–9 shortcuts.

Mockups: https://claude.ai/artifact/4sB4ELoNoSEF29KdZ8QPV9, page "Taskbar numbers" (light, dark and a 2x close-up
with a notification dot).

Precedent (public sources):
- **GNOME Shell** (`js/ui/windowManager.js`, `_switchToApplication` / `_getNthFavoriteApp`): `switch-to-application-1`
  to `-9` in `org.gnome.shell.keybindings` (default `<Super>1` … `<Super>9`) activate the Nth app of
  `AppFavorites.getFavorites()`. This works only when `Main.sessionMode.hasOverview` is true, in action modes
  `NORMAL | OVERVIEW`. Andromeda's taskbar pins are the same favorites (`features/taskbar.js` builds its pinned
  buttons from `this._favorites.getFavorites()`), so Super+N already opens pinned app N. Only the hint is missing.
- **Dash to Dock / Ubuntu Dock** (GNOME extension, settings `hotkeys-overlay` and `hotkeys-show-dock`) shows numbers on
  dock icons for the same Super+number hotkeys, and can show an auto-hidden dock while they are used.
- ChromeOS opens shelf apps with Alt+1–8 and shows no numbers.

## 1. Behavior

- **Trigger:** Super held for **500 ms**. The badges show and stay while Super is down. They hide as soon as
  Super is released.
- **Other keys don't cancel.** Holding Super and pressing 1, then 2, keeps the badges up. Pressing any Super
  shortcut does exactly what it does today; the badges take no input.
- **A window grab cancels.** If `global.display` emits `grab-op-begin` (Super+drag to move, Super+right-drag to
  resize) while Super is held, no badges show for the rest of that press, and an already shown set hides.
- **Releasing Super** is unchanged: mutter still emits `overlay-key` when no other key, button or scroll came in
  between, so a long hold followed by a release still opens the launcher as it does today.
- **Which apps:** for N = 1…9, the app is `AppFavorites.getAppFavorites().getFavorites()[N - 1]`: the stock list
  itself, never the taskbar's own filtered list. If the taskbar hides a favorite (for example a window-backed app
  with no windows; see `visibleApp()`), the numbers skip it and the badges read 1, 2, 4. That's intended: the
  badge must always match what the key does.
- **Which button gets the badge:** on each taskbar (every monitor), the first visible `TaskbarAppButton` that is
  not in the overflow popup and whose app id (through `currentApp()`, as the notification dot matches) equals that
  favorite's id. In window-titles mode an app can have several buttons; only the first gets it. Running unpinned
  apps get no badge.
- **Overflow:** pins inside the overflow popup get no badge, and the overflow button gets none. Super+N still
  opens them.
- **Rebound shortcuts:** badge N shows only while `switch-to-application-N` holds exactly `<Super>N` (compare
  after replacing `<Mod4>` with `<Super>`; ignore case). If the user changed or cleared it, badge N doesn't
  show. Read `org.gnome.shell.keybindings` (read-only) and resync on `changed`.
- **Auto-hide taskbar** (`taskbar-always-show` false): while the badges show and that bar has at least one badge, the bar is revealed (the same
  "forced" path as an open menu). After Super is released, the bar follows its normal hide rules again.
- **Not shown:** on a monitor in fullscreen (the bar is hidden there), when `Main.sessionMode.hasOverview` is
  false or `Main.actionMode` is neither `NORMAL` nor `OVERVIEW` (an open menu or dialog; same rules as stock), on lock and login screens (no taskbar), and while `taskbar-shortcut-numbers` is
  false.

## 2. Look

- **Placement:** bottom right of the icon, mirroring the notification dot (top right, spec 85). The badge's
  center sits at the icon center plus (`offset`, `offset`), with `offset` from the same formula as
  `taskbarDotGeometry()` (`round(0.325 × APP_ICON_SIZE)` = 13 dp for the circle shape; the diagonal formula for
  other `app-icon-shape` values). Clamp it inside the button as `place()` does. Round to whole physical px.
- **Size:** from the label's preferred size, never a constant, so Large Text grows it. CSS:
  `.andromeda-taskbar-number { min-width: 8px; padding: 0 3px; border-width: 2px; border-radius: 7px;
  font-size: 7.5pt; font-weight: bold; text-align: center; }`. At scale 1 with default text that comes to about
  18 × 17 dp (St's `min-width` is the content box; pt, not px, so Large Text grows the digit).
- **Colors** (`features/dynamicColor.js`, next to the launcher glyph rule): background `c.onSurfaceVariant` (the
  launcher glyph color), text and border `taskbarSurface` (the bar's own fill, so the ring separates the badge
  from the icon). Static fallback in `stylesheet.css`: dark `background-color: #c9c7e3; color: #1f2034;
  border-color: #1f2034`, light (`.andromeda-taskbar-light`) `background-color: #47435b; color: #efebf6;
  border-color: #efebf6`.
- **Motion:** fade in over 150 ms (`EASE_OUT_QUAD`) by easing `opacity` (not a CSS transition), and fade out
  the same way on release (Rev 2). With animations off or reduced motion, no fade either way.
- It stays above the plate and icon like the dot (`set_child_above_sibling` after IconPlate's async children),
  bounces with the icon (add it to the actors moved in the bounce at `features/taskbar.js` ~1135 and ~1190), and
  never overlaps the dot.
- **Side taskbar** (`taskbar-position` left or right): same bottom-right placement as on the bottom bar, as the
  dot keeps top right there. Badges follow the bar's order (top to bottom).

## 3. Implementation

- **Super detection** (verified in a nested shell on 2026-12-06 with a GTK4 client focused): connect the seat
  keymap's `state-changed` (`global.stage.context.get_backend().get_default_seat().get_keymap()`, as
  `features/quickInsert.js` does) and read `global.get_pointer()[2] & (MOD4_MASK | SUPER_MASK)`. Act only when
  the Super bit changes; Shift, Caps Lock and the other modifiers also fire this signal. No polling.
- On the Super-down edge, start one `GLib.timeout_add` of 500 ms; on the up edge, remove it and hide. Store the
  source id and remove it in `disable()`.
- `grab-op-begin` on `global.display` sets a per-press "cancelled" flag, cleared on the next Super-down edge.
- **State lives in the taskbar feature** (`this._shortcutNumbersShown`). When it changes, every bar updates its
  buttons and calls `syncVisibility()`; add `this.feature._shortcutNumbersShown` to `forced` in
  `syncVisibility()`.
- **Badge actor:** one `St.Label` per `TaskbarAppButton`, inside a `Clutter.FixedLayout` layer added to the
  icon plate (the plate's BinLayout squeezes a fixed-position child to the plate edge), created in `_init` next to the notification dot,
  `visible: false`, `opacity: 0`, `accessible_role: Atk.Role.REDUNDANT_OBJECT`,
  `Shell.util_set_hidden_from_pick(badge, true)`. Set its text only when showing. Don't create one for overflow
  buttons. No `accessible-description` (St 51 has none).
- **Measuring:** take its size from the label's preferred size when it shows, and re-measure on the text's
  `resource-scale-changed`, connected with `GObject.ConnectFlags.AFTER` (AGENTS.md: hidden text measures at the
  scale it last painted). Don't size or move it from `notify::width`/allocation.
- **Pure helpers** for unit tests, in `lib/taskbarDots.js`:
  - `taskbarNumberGeometry(iconSize, buttonWidth, buttonHeight, scale, shape, badgeWidth, badgeHeight)` returns
    `{x, y}`;
  - `taskbarShortcutNumbers(favoriteIds, buttons, bindings)` returns a `Map` from button to number, given
    `buttons` as `[{id, inOverflow, visible}]` in bar order and `bindings` as the 9 accelerator lists.
- **Setting:** new key `taskbar-shortcut-numbers` (`b`, default `true`, summary "Show Super+number badges on
  pinned taskbar apps while Super is held"). No preferences row: add it to "Simpler preferences" in
  `docs/specs/README.md` as "Taskbar (spec 110)". Watch `changed::` and hide at once when it turns off.
- **disable():** remove the timeout, disconnect the keymap, `grab-op-begin` and keybinding-settings signals,
  clear the flag, and let the badges be destroyed with their buttons.

## 4. Tests

- **Unit** (extend `tools/taskbar-dots-test.js`):
  - numbering: favorites `[a, b, c, d]` with `c` not on the bar gives a=1, b=2, d=4; more than 9 favorites
    numbers only the first 9; window-titles duplicates badge only the first button; overflow buttons get none;
    a binding changed to `<Control>3` or `[]` drops 3; `<Mod4>2` counts as `<Super>2`;
  - geometry: circle and one other shape at scale 1 and 2, badge clamped inside the button, whole px;
  - Super edges: down → shown after 500 ms; up before 500 ms → never shown; Shift change while held → no
    effect; `grab-op-begin` → hidden and stays hidden until the next press.
- **Probe step** `taskbarShortcutNumbers` (add to `tools/probe/probe-ext/extension.js` and
  `tools/probe/coverage.json`), using a virtual keyboard:
  - Super down 700 ms: pinned buttons show the expected numbers, overflow none; Super up: all hidden;
  - Super down, Left at 200 ms, Super up at 300 ms: never shown;
  - with `taskbar-always-show` false and a window overlapping the bar: the bar is revealed while held;
  - `PROBE_MODE=shots` at `PROBE_SCALE=1`, `1.6666667`, `2` and with Large Text; compare with the mockups.
- No `JS ERROR` or `CRITICAL` lines.

## Rev 2 (2026-12-07): numbers fade out on release

User request: "When holding the super key, the numbers animate into view on the taskbar. When letting go of the
super key, the numbers should animate out of view on the taskbar." Rev 1 hid them at once.

- **Fade out:** when a shown badge loses its number because the set hides (Super released, a window grab, the
  setting turned off, a menu or dialog taking the action mode), ease `opacity` to 0 over `SHORTCUT_NUMBER_FADE`
  (150 ms, `EASE_OUT_QUAD`) and `hide()` it only when that ease completes. It stays hidden from pick throughout.
- **Still at once** (opacity 0 and `hide()` as in Rev 1): with animations off or reduced motion; on a monitor in
  fullscreen (that bar is hidden; the fullscreen guard); a badge that is not mapped.
- **Super pressed again mid-fade:** the new press restarts the 500 ms hold, so the 150 ms fade finishes first and
  the badges fade in again after the hold. If a badge gets its number back while still fading out (a resync), ease
  it back to 255 from its current opacity (no hide, no jump to 0). The finished fade-in path is unchanged.
- **Detached mid-fade** (a window-titles slot moved to the fade layer): the badge is unmapped, so finish the hide
  at once; a timeline can't run on a detached actor.
- **Number changes mid-fade** (favorites edited during the fade): the fading badge keeps its old text; it only
  changes text when it shows again.
- A badge destroyed with its button mid-fade needs nothing: the ease stops with the actor.
- **Probe:** `taskbarShortcutNumbers` releases Super and checks that the badge still paints right after release
  with opacity below 255 and falling, then that every badge is hidden with opacity 0 within 400 ms. A press,
  release, press again within 80 ms starts a fresh hold: the badges finish hiding, then show at opacity 255.
