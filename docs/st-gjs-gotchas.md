# St / GJS gotchas

Each one has bitten this project. Read this before writing, briefing or reviewing St, Clutter,
Mutter or GJS code. Linked from AGENTS.md.
- St CSS is not a browser engine: no grid, flex or variables. `font-family` takes one
  unquoted family or `inherit`; a quoted or comma list fails to parse.
- St ignores CSS `opacity` (a nested proof painted `opacity: 0.2` identically to none).
  Dim with actor `opacity` from JS (e.g. on `notify::reactive` for `:insensitive`) or with an
  alpha in `color`/`background-color`. `tools/css-opacity-test.js` fails on the property.
- Setting `-arrow-background-color` on a BoxPointer paints square corners behind popups.
- A `Shell.Screenshot` taken while a relayout is queued clips a soft shadow to its actor's box: the paint volume is NULL until
  the layout runs. The screen itself is fine. One painted frame isn't enough after a theme change, because that frame can queue
  another relayout; wait until the actor's `has_allocation()` is true.
- Stock `Dialog._dialog` is `ALWAYS` offscreen, so effects painting outside its box are cropped;
  set the surface to `AUTOMATIC_FOR_OPACITY`.
- A blurred `box-shadow` (inset or outer) is a CPU Cairo blur of the actor's whole surface,
  redone on every resize: on a full-monitor actor it stalled Magic Pointer for 5 s. Use
  gradient strips, bordered rings or `lib/softShadow.js` on large or resized actors.
- St skips an inset `box-shadow` on a transparent, borderless actor. Use a real border on an
  overlay such as Stash's capture outline.
- `St.BoxLayout` ignores a `layout_manager` passed to it; use a plain `St.Widget`.
- St reapplies CSS margins on every restyle (map, style class change, theme rebuild), so a
  `margin_top` etc. set from JS on an St widget silently drops back to the CSS value (often 0).
  Use an inline `set_style('margin-top: 8px;')` or a CSS rule that actually matches.
- Those margins arrive with the style pass, so `get_preferred_height()` on rows added in the same turn misses them.
  Call `ensure_style()` on the new widgets before you measure.
- An unmapped `PanelMenu.Button` keeps its old padding, and an unmapped `St.Icon` its old size, after a scale or text
  size change: both read them in `style-changed`, which waits for the map. Call `ensure_style()` on the hidden button
  and on its icon once the change has settled; it doesn't reach the children.
- Setting a new child's fixed `height` twice around a parent's `get_preferred_height()` leaves the parent's old height
  cached: a fixed size never clears the child's own request flags, so its relayout stops there. Call
  `queue_relayout()` on the parent before you measure again. (The Rewrite card's buttons hung out of the card.)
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
- In Mutter 51.1, clearing `ClutterText.editable` while it holds input-method focus skips IM teardown.
  A later surrounding-text request (such as on a layout switch) can crash Shell with a SIGSEGV.
  Drop key focus first, or clear editability in an AFTER blur handler so the class handler releases IM focus.
  Use `editWhileFocused()` from `lib/entryFocus.js` for fields that only toggle editability on focus.
- A CSS `min-height` REPLACES an St actor's minimum height, even when the content is taller. `St.ScrollView` and
  `St.Viewport` use the child's minimum for the bar and the scroll range, so a list of such rows can't reach its end
  (the tray reported 204 px for 1519 px of rows). Let the list's layout manager report the height it really allocates.
- St caches a style's rounded corners from its first paint. An actor first painted a few px tall gets square ends back on
  every later hover. Lay it out at full size and scale it with its transform; stock's `ScaleLayout` squeezes the allocation.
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
- Since Mutter 51.2, `get_transformed_extents()` on a never-allocated actor logs a Clutter-WARNING ("code should not be
  reached") and returns an empty rect; 51.1 returned NaN silently. A `Number.isFinite` check on the extents no longer
  catches it: test `actor.allocation.is_initialized()` first (unrealizing, e.g. a re-added panel button, clears the box too).
- Mutter 51 queues a top-chrome (uiGroup child) relayout with no dedupe but dequeues it only once when the actor
  leaves the stage, so an actor listed twice is allocated after destroy (St-CRITICAL `get_theme_node ... not in the
  stage` + "Spurious clutter_actor_allocate"). Never call `get_preferred_*` on a uiGroup child outside layout (measure
  through its `layout_manager` + theme node), and `show()` before moving it.
- `get_allocation_box()` forces a synchronous relayout if the actor needs one: never call it from
  a later or signal handler to decide visibility; remember the result of your own allocate.
- `Clutter.Event.add_filter(global.stage, ...)` calls `clutter_actor_get_stage()` on every event's
  actor, which is NULL for pointer events over clients (CRITICAL on every drag); pass `null` as the stage.
- No filter or `captured-event` sees a press on a client window unless Shell holds a grab: Mutter gives it to the client first. A
  popup that closes on an outside press needs `Main.pushModal(..., {actionMode: Shell.ActionMode.POPUP})`. When its filter releases
  the grab for a press over a window, return `EVENT_STOP`: the client gets the release, and Shell loses the next click otherwise.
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
  A client changing its Wayland input region doesn't re-pick either, and motion inside the last pick's clear
  area is skipped, so the surface can miss the pointer and the next press until something relayouts.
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
- St updates `:first-child` and `:last-child` in an idle after children change. Each change on a mapped
  subtree restyles the whole subtree and blocked the Swoop Share arrival animation for about 200 ms.
  Seed new subtrees with `settleChildStyles()` from `lib/childStyles.js` while they are still unmapped.
- A root that tracks hover or takes key focus restyles its subtree each time St toggles its pseudo-class.
  When no selector styles the root's state, track hover from crossings in a field and skip the St
  `vfunc_key_focus_in()` chain-up on roots that receive key focus.
- Changing `reactive` on an St container flips `:insensitive` and restyles the subtree. Use `setReactiveQuiet`
  for input gates on containers without `:insensitive` styling, `track_hover`, or `notify::reactive` listeners.
- A hidden `ClutterText` measures at the resource scale it last painted with, and Adwaita Sans widths are not linear in
  size: a box sized from a hidden label at show time came out 8 px short at scale 2 after a logical→physical scale
  switch (spec 109 tooltip date wrapped into a one-line box). Re-measure on the text's `resource-scale-changed`,
  connected with `GObject.ConnectFlags.AFTER` so its own handler drops the stale layouts first.
- St CSS `min-height` replaces the measured minimum height and gives the natural height a floor.
  `StViewport` uses the minimum for overflowing content, so rows can shrink below their text at Large Text.
  For a row that must keep its natural height, return that height for both values from
  `vfunc_get_preferred_height()` (see Stash's `ShelfBox`).
- A preferred width whose natural is below its minimum is a fatal `Clutter-ERROR` in `ClutterBoxLayout` (the
  whole Shell aborts). Setting `natural_width = 0` on an ellipsizing label does exactly that; to keep a label
  from widening its parent, override `vfunc_get_preferred_width` and return `[minimum, minimum]`.

- Every `St.ThemeContext` 'changed' restyles every mapped widget synchronously, and St never coalesces two of them.
  Besides `set_theme` and `load_stylesheet`/`unload_stylesheet` on the live theme, writing `accent-color` and
  writing the GTK icon theme (St's icon theme reloads, then the context emits 'changed') each cost a full restyle:
  writing and restoring an icon-theme alias to reload app icons restyled the whole Shell twice per light/dark
  switch (spec 23 Rev 2026-12-10, 100-350 ms each). Block the St.Settings `notify::gtk-icon-theme` handlers for
  the synchronous write only (unblock in `finally`), and rescan once when icons really changed.
- A `Clutter.ClickGesture` with `n_clicks_required: 2` stays active for about 400 ms after the first click. If its actor
  is destroyed in that time, the Shell aborts when the timer fires (`clutter-gesture.c:647`, `assertion failed: (removed)`),
  because the detached gesture has no list to leave. Cancel it on the actor's `destroy`, and connect that handler
  **before** `add_action()`: the gesture detaches in a `destroy` handler of its own, and `cancel()` after that aborts at once.
  `CLUTTER_DEBUG=gestures G_MESSAGES_DEBUG=Clutter` logs every gesture's state changes; give gestures a `name` first.
- Stock Mutter 51.1 saves the size and retains the last saved position (initially 0,0) if
  `maximize()` runs while a focus configure is unacknowledged, so unmaximize returns there.
  This can happen in the same tick as `activate()`, on an instant click on an unfocused window's
  maximize button, or when the client is slow to draw its next frame (one took 200 ms).
  A `move_resize_frame()` to a different size sends a configure with a position.
  In tests, wait for the client to draw between `activate()` and `maximize()`.
- Mutter 51 aborts in `clutter_cursor_type_to_name` (clutter-cursor.c:464) when the seat's last pointer device goes away
  and comes back: `meta_wayland_pointer_disable()` can leave the cursor source on "shape" with no shape, and the next window
  the pointer enters draws it. A laptop's touchpad always stays; a headless test shell loses its only virtual pointer after
  each step, so the probe holds one for the whole run.
- A parent actor keeps a child GObject alive, but its GJS wrapper can be collected and recreated.
  A `WeakMap` keyed by that wrapper can lose the child's saved opacity or accessible role while it is hidden.
  Hold the wrapper strongly until the saved state is restored or the actor is destroyed.
- A JS wrapper keeps its GObject or paint node alive until the next major collection, which the GC pacer can hold back for
  minutes without input. Never fetch an object that changes every frame in a paint path: `paintContext.get_framebuffer()`
  inside an offscreen paint kept one popup-sized texture per resized frame (gigabytes in an unattended shell, spec 23
  Rev 2026-12-13). First look up the parents for `get_opacity_override() >= 0`, which Clutter sets around offscreen and
  clone paints, and take sizes from `get_target_size()`, not `get_texture()`. GJS does not count graphics memory, and the
  driver returns it only a second or two after a collection, so read `drm-total-gtt` in `/proc/PID/fdinfo` later than that.
  A JS vfunc that receives a paint node keeps that node alive until collection, including the offscreen, texture and
  pipeline added below it. Leave the paint path native for reveal effects that allocate new textures.
  Removing or disabling an offscreen effect frees its framebuffer but not its last texture, which lives as long as the
  effect's JS object: reuse one effect instead of making a new one for each animation.
- An effect that changes an actor's paint volume needs `actor.invalidate_paint_volume()` after it is added and after it is removed: Mutter caches the
  volume, and without it the actor is cut off at its old box.
- `Clutter.DeformEffect` always tests depth, and `Shell.Screenshot`'s buffer never has its depth cleared, so the actor is missing in screenshots
  (Mutter 51). Forcing `gl_FragDepth` leaves holes. Bend with a `Clutter.ShaderEffect` that looks pixels up backward instead (`lib/lampEffect.js`).
- `Mtk.Region.get_extents()` on the region from `paint-view` segfaults the Shell from GJS. Use `contains_rectangle()`.
- `Clutter.PanGesture.get_velocity()`, `get_velocity_abs()` and similar return a `Graphene.Vec2`: read `get_x()` / `get_y()`. `.x` is undefined in GJS (the
  centroid calls return a `Graphene.Point`, which does have `.x`), and a NaN duration never finishes.
- `Meta.prefs_get_keybinding_action()` throws in GJS for an extension's own shortcut ("137 is not a valid value for enumeration KeyBindingAction").
  Keep the number `Main.wm.addKeybinding()` returns and compare it with `global.display.get_keybinding_action()`.
- Methods from `Gio.DBusProxy.makeProxyWrapper()` refuse `null` as the cancellable. Leave the argument out.
- A homogeneous `St.BoxLayout` gives its equal share only to children with `x_expand`; the others are centered at their
  minimum width (a button with wrapping text became a 24 px sliver, and every probe still passed). `St.Button` also
  centers its child at its natural width until the child itself has `x_expand`.
- A horizontal `St.BoxLayout` requests width-for-height. With `y_align: CENTER` (or any other than `FILL`) it is allocated the height of its
  *unwrapped* text, so wrapped lines spill over the next row. Set `request_mode = Clutter.RequestMode.HEIGHT_FOR_WIDTH` on it.
- St CSS has no sibling combinator: `a + b` only logs a warning and never matches. Put a class on the parent and use `>`.
