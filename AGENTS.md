# Andromeda engineering rules

Andromeda (`andromeda@kent`) is a GNOME Shell 51 extension that recreates Googlebook / ChromeOS
behaviors on GNOME. These rules apply to every agent that edits or reviews this repo.
Specs and the per-spec workflow are in `docs/specs/README.md`.

## Implementer agents
- Never change git state or run `gsettings`, `tools/probe/*` or nested shells. The manager handles them.
- Match surrounding code. Skip `?.`, `??` and `??=` on fields always set in the constructor
  or `enable()`, skip guards for impossible states, and use the simplest Gio call that works.
- `tools/desktop-test.js` and similar host tests rebuild `DesktopFeature` methods with
  `new Function(...)` and only a few names in scope. A new GI or module reference such as
  `Gio.FileType` can break an extracted method. Put new logic in a pure `lib/` module or
  use names already in scope.

## Code
- GJS with ES modules only: `import St from 'gi://St'`,
  `import * as Main from 'resource:///org/gnome/shell/ui/main.js'`. Never `imports.gi` or
  `imports.ui`. `prefs.js` uses GTK4/Adwaita and never imports St, Clutter or Shell modules.
- Prefer GNOME APIs over Node/browser ones: `GLib.timeout_add`/`GLib.idle_add`, not
  `setTimeout`; Gio, not `fetch`.
- Custom widgets and GObjects go through `GObject.registerClass`.
- Match the surrounding code: its naming, idiom and comment density.
- Write each user-facing sentence as one string or template literal (`` `${count} files received` ``), never glued
  from separately chosen pieces (`count + ' files ' + verb`), so a later gettext pass stays mechanical.
  Andromeda is English only; translations wait for Andromeda OS.

## enable() / disable()
- Everything created in `enable()` is destroyed in `disable()`, every signal disconnected
  (prefer `connectObject(..., this)` / `disconnectObject(this)`), every GLib source and Meta
  later removed, and every patched stock method or reparented stock actor restored.
- Feature constructors only store state; the work starts in `enable()`.
- The extension also runs on the lock and login screens (`session-modes` in metadata.json);
  each feature lists its modes in `extension.js`.

## St / GJS gotchas (each one has bitten this project)
- St CSS is not a browser engine: no grid, flex or variables. `font-family` takes one
  unquoted family or `inherit`; a quoted or comma list fails to parse.
- Setting `-arrow-background-color` on a BoxPointer paints square corners behind popups.
- Stock `Dialog._dialog` is `ALWAYS` offscreen, so effects painting outside its box are cropped;
  set the surface to `AUTOMATIC_FOR_OPACITY`.
- A blurred `box-shadow` (inset or outer) is a CPU Cairo blur of the actor's whole surface,
  redone on every resize: on a full-monitor actor it stalled Magic Pointer for 5 s. Use
  gradient strips, bordered rings or `lib/softShadow.js` on large or resized actors.
- `St.BoxLayout` ignores a `layout_manager` passed to it; use a plain `St.Widget`.
- St reapplies CSS margins on every restyle (map, style class change, theme rebuild), so a
  `margin_top` etc. set from JS on an St widget silently drops back to the CSS value (often 0).
  Use an inline `set_style('margin-top: 8px;')` or a CSS rule that actually matches.
- `St.BoxLayout` has no `vertical` property in St 51 (construction throws "No property vertical");
  use `orientation: Clutter.Orientation.VERTICAL`.
- Negative CSS margins break layout: St stores margins unsigned, so `margin-top: -8px` becomes ~2^32 in the
  preferred size (a badge in a BinLayout made a QS tile 2^32 px tall and blanked the panel). Overlap with a
  custom layout manager's allocate, or `translation_*` scaled by `scale_factor`.
- `St.BoxLayout` has no `spacing` property either (construction throws "No property spacing on
  StBoxLayout"); set `spacing` in CSS or an inline `style`.
- `StWidget` has no `accessible-description` property in GNOME 51. Passing it to a constructor throws.
- St resets an `St.Label`'s `clutter_text.line_alignment` from CSS `text-align` (default left) on every
  restyle, so a wrapped label set to `Pango.Alignment.CENTER` from JS goes left-aligned. Put `text-align: center` in CSS.
- Avoid `Clutter.Text.get_font_description()` in GJS because the GNOME 51 GIR marks the actor-owned
  description as `transfer-ownership="full"`, causing a double free when the text is destroyed.
- An editable `ClutterText`/`St.Entry` that changes text or cursor without input-method focus logs
  `clutter_input_focus_*` CRITICALs; keep inline-rename entries `editable = false` until they get focus.
- Never size or restyle actors from `notify::width`/allocation; it relayouts in allocation
  (journal: "Can't update stage views"). Defer to a Meta later or idle.
- Never touch stock actors inside a map/unmap or while a popup is still unmapping; defer it.
- An actor destroyed with its parent is disposed: don't call methods on it afterwards.
- Adding a hidden actor to a parent shows it unless `hide()` ran while it had no parent.
  To move a hidden actor, unparent it, `hide()`, then add.
- A hidden, non-reactive, unfocusable St actor has an empty accessible state set; when it loses
  a child or is destroyed with one, AT-SPI logs Atk/GObject CRITICALs. Give such containers a
  persistent state (`add_accessible_state(Atk.StateType.HORIZONTAL)`).
- `actor.x` returns 0 while the actor needs allocation, for example right after a `queue_relayout` from an ease's last tick. Read `actor.allocation.x1`: it gives the stored box and forces nothing.
- A never-allocated actor's `allocation` is ±Infinity (Clutter's uninitialized box); math on it gives NaN and a
  `value "-nan"` CRITICAL on `translation-*`. Check `Number.isFinite`.
- Mutter 51 queues a top-chrome (uiGroup child) relayout with no dedupe but dequeues it only once when the actor
  leaves the stage, so an actor listed twice is allocated after destroy (St-CRITICAL `get_theme_node ... not in the
  stage` + "Spurious clutter_actor_allocate"). Never call `get_preferred_*` on a uiGroup child outside layout (measure
  through its `layout_manager` + theme node), and `show()` before moving it.
- `get_allocation_box()` forces a synchronous relayout if the actor needs one: never call it from
  a later or signal handler to decide visibility; remember the result of your own allocate.
- `Clutter.Event.add_filter(global.stage, ...)` calls `clutter_actor_get_stage()` on every event's
  actor, which is NULL for pointer events over clients (CRITICAL on every drag); pass `null` as the stage.
- An offscreen effect's pre-paint sizes its FBO from the paint volume of the effects before it only, including disabled ones, never
  from its own `modify_paint_volume`. To bound an offscreen, add a separate volume effect just before it.
- A `Gtk.Window`'s `destroy` signal doesn't fire on `window.destroy()` or a user close while JS still references the window, so cleanup there never runs; use `close-request`. Presenting that window again leaves one that can't be closed.
- Stock code binds methods at construction, so a patched method can still be called after
  disable(): every override must fall back to the original once the feature is off.
- Never store a child actor in a field named like a GObject property of the class (`this.name =
  new St.Button()` on an actor): it sets the `name` property instead, and GJS aborts the whole
  Shell with an "uncatchable exception" that no try/catch stops. Use `nameButton` etc.
- An St widget's pseudo classes notify as `notify::pseudo-class` (the property is `pseudo-class`);
  `notify::style-pseudo-class` connects without error and never fires. Test doubles that emit any name hide this.
- Actors have no `map`/`unmap` signals in GNOME 51 (`connect('map')` throws "No signal 'map'");
  watch `notify::mapped`. Unit-test doubles that accept any signal name hide this.
- The opposite holds in GTK4 (prefs.js): a `Gtk.Widget` has a `map` signal but no `mapped` property, so
  `notify::mapped` never fires there. Use `connect('map', ...)` and `get_mapped()`.
- GJS does not apply constructor properties in the order written: `new Adw.ActionRow({use_markup: false, subtitle})`
  still parses the subtitle as markup, so "Lock & Login" logs a Gtk-WARNING and the row shows no subtitle. Set
  `use_markup` first, then the text (tips/window.js `textRow`).
- In GTK 4, `css_classes` passed to a constructor replaces every class, including ones that properties like TextView `monospace` add; add classes with `add_css_class()` after construction.
- Mutter gives Wayland pointer focus (and Clutter delivers presses) to the actor under the pointer
  *sprite*, and Clutter re-picks sprites only after a relayout or transform change. Making an actor
  pickable with `Shell.util_set_hidden_from_pick`, a clip or opacity change leaves a still pointer on
  the old actor: `queue_relayout()` when pickability changes. A fresh `get_actor_at_pos` hides this.
- Mutter's stack sync lowers every window actor below the non-window children of `global.window_group`
  on any restack, so a plain actor inserted just above `_backgroundGroup` ends up above all windows.
  Re-stack it on `global.display` `restacked`.
- `Main.layoutManager.addTopChrome()` in GNOME 51 rejects `affectsInputRegion` ("Unrecognized parameter"), and the
  throw fails the whole extension's enable(); only `addChrome` takes it. This bit twice (spec 08, spec 109).
- `Clutter.Settings.get_default()` is gone in GNOME 51; use
  `global.stage.get_context().get_settings()` (`double_click_time`, `double_click_distance`).
- dynamicColor flips the user's reduced-motion key for 150 ms so GTK4 apps reload CSS;
  lib/reducedMotionHold.js hides the flip from Shell JS (St.Settings getters + notify).
  Never write that key without holdReducedMotion().
- St cancels a running CSS `transition-duration` fade on any restyle of that widget once it has started (a pseudo class
  such as `:first-child` moving when a sibling hides, hover, a class change): it snaps to the end. For fades that must
  finish, ease the `opacity` of a CSS-colored layer instead (spec 39 O: the glow hiding cut the pill fill's fade).
- Opacity on a container fades each child separately (`offscreen_redirect` is 0 by default), so overlapping
  children show through each other mid-fade. Set `Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY` on it to fade
  one flattened image (it only uses an FBO while opacity < 255).
- `has-pointer` is true only on the deepest picked actor, never on its ancestors: a reactive child (a
  header, a close button) makes the parent's `has-pointer` false. For "pointer is over this widget or its
  children" use St's `track_hover` + `hover`/`notify::hover` (it tests `contains()` on the device actor).
- An actor that stops picking hands the pointer to whatever is under it. A shield or handle that must "take no input" keeps
  picking and stops the events: the split divider picked nothing during a swap, so the next click started a client resize
  on the window edge below and dropped its tile.
- Never filter crossing (ENTER/LEAVE) events for St widgets: St keeps a private enter count that `sync_hover()` reads, so
  swallowed crossings leave `hover` wrong for good. To stop hover restyles during motion, turn `track_hover` off and set
  `actor.hover` from your own enter/leave handlers (notifications.js `_ownHover`).
- An St restyle that hasn't been cached re-matches every mapped widget in the subtree against all loaded CSS (~1.5 ms per
  widget here); an inline style that changes every frame (e.g. a swipe's border-radius) defeats the cache. Keep hover/class
  changes out of motion windows.
- A hidden `ClutterText` measures at the resource scale it last painted with, and Adwaita Sans widths are not linear in
  size: a box sized from a hidden label at show time came out 8 px short at scale 2 after a logical→physical scale
  switch (spec 109 tooltip date wrapped into a one-line box). Re-measure on the text's `resource-scale-changed`,
  connected with `GObject.ConnectFlags.AFTER` so its own handler drops the stale layouts first.
- A preferred width whose natural is below its minimum is a fatal `Clutter-ERROR` in `ClutterBoxLayout` (the
  whole Shell aborts). Setting `natural_width = 0` on an ellipsizing label does exactly that; to keep a label
  from widening its parent, override `vfunc_get_preferred_width` and return `[minimum, minimum]`.

## Display scale
Every change has to hold at scale 1, at the user's fractional 1.667 (2560x1600) and at 2, and with Large Text.
- St scales CSS px automatically, including an inline `set_style()`. Write CSS sizes in logical px.
- Sizes set from JS (`width`, `height`, `set_size`, layout math, `translation_*`) are not scaled by
  St: multiply them by `St.ThemeContext.get_for_stage(global.stage).scale_factor`, as stock code does.
- Stage, actor and window frame rects are logical px. Never multiply a logical size by the
  fractional monitor scale (`get_monitor_scale()`); use it only to choose physical-pixel resolution
  (textures, blur buffers, 1-physical-px hairlines). At 1.667, `scale_factor` stays 1.
- Sizes that hold text come from the label's preferred size, never from a constant, so Large Text
  (`text-scaling-factor`) grows the row instead of clipping it.
- Round computed positions and sizes to whole px; a half px blurs edges and text at fractional scale.
- Test at other scales with `PROBE_SCALE=1|1.6666667|2 MONITOR=2560x1600` for the probe, or
  `NESTED_SCALE` / `NESTED_TEXT_SCALE` for `tools/nested.sh`.

## Metadata and schemas
Keep `metadata.json` (uuid, shell-version, session-modes, settings-schema) and
`schemas/*.gschema.xml` in sync; one key + prefs row per new feature toggle. The always-on features
listed under "Simpler preferences" in `docs/specs/README.md` keep their keys with no row.
Check with `glib-compile-schemas --strict --dry-run schemas/`.

## Testing
- Quick check after a change, before anything slower: `tools/run-unit-tests.sh && tools/lint.sh`
  (plus `glib-compile-schemas --strict --dry-run schemas/` when schemas change). Read the pass/fail,
  not the whole log.
- `/tmp` is RAM. Never create per-run npm or ESLint caches there. `tools/lint.sh` uses a shared
  on-disk cache. Tests must delete their temporary directories even on failure.
- `tools/probe/runprobe.sh <outdir>` runs the extension in a headless shell (needs D-Bus, so
  it can't run inside a Codex sandbox). `PROBE_MODE=shots` saves screenshots;
  `SESSION_MODE=gdm` runs it as the login screen.
- Never run `gsettings` for a test shell; it writes the user's real dconf.
- Wayland can't reload an extension in place: the user logs out and in. Login-screen changes
  also need `sudo ./gdm-install.sh configure`. Never suggest Alt+F2 → r.
- Runtime errors: `journalctl -f -o cat /usr/bin/gnome-shell`.
- Fullscreen guard (spec 24 Rev 15): any actor that can paint above windows hides on a monitor in fullscreen
  (`trackFullscreen: true`, or `monitor.inFullscreen` + `in-fullscreen-changed`), so games keep Mutter's direct scanout.
  Hold `global.compositor.disable_unredirect()` only while something transient shows, always paired with
  `enable_unredirect()` (also in disable()/destroy), and never force a software cursor.

**Probing a change.** Run `tools/probe/select.sh <base> --run` for each change. Add new probe steps
and feature files to `tools/probe/coverage.json`. Run full sweeps only through
`tools/probe/sweep.sh` when the user starts the overnight run.
