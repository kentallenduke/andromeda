# 16 Desktop menu

Boards: "Desktop right-click menu — Googlebook style", "Desktop menu with an extension entry".
Files: new `features/desktopMenu.js`, `extension.js` (register it, `['user']` only),
`stylesheet.css`, `features/dynamicColor.js` (the new classes), `lib/softShadow.js` (only if a
helper is needed), schema key `desktop-menu-enabled` (default true) + prefs row, probe steps.

## Problem
Right-click (or long-press) on the desktop opens stock GNOME's `BackgroundMenu`
(`ui/backgroundMenu.js`): Change Background…, a separator, Display Settings, Settings. Under
Andromeda it inherits the popup panel look, so it is a lavender slab with radius 36, and the
separator renders as an empty band (screenshot 2026-10-31).

## Look (same component as spec 01's power menu)
- No panel: the `.popup-menu-content` box is transparent, padding 0, width 248.
- Items are cards: 44 tall, padding 0 14, icon box 24 with an 18px icon, 12 between icon and
  label, text 14 400, colors and hover/focus/active states exactly as the power menu's
  (`iconContainer` card, `onSurface` text, 8% / 12% `onSurface` layers in dynamicColor.js).
- **Groups.** Stock `PopupSeparatorMenuItem`s split the items into groups. Inside a group:
  gap 2, corners 20 on the group's outer ends and 4 between items; a group of one is 20 all
  round. Between groups: gap 8, and the separator itself paints nothing.
- Shadow: one `lib/softShadow.js` shadow behind the whole menu box (radius 20), the power
  menu's values (`0 10px 25px rgba(0,0,0,.3)`). St's `box-shadow` is not used (it truncates at
  the blur radius; see commit d0401af). Move the power menu's St box-shadow to the same
  shadow while touching this, so both menus match.
- Opens at the pointer like stock (BoxPointer with no arrow, gap 0, top-left at the click
  point); stock open/close animation.

## Items
| Order | Label | Icon | Action |
|---|---|---|---|
| Group 1 | Wallpaper & style | an image/landscape symbolic | stock `gnome-background-panel.desktop` item, relabeled |
| Group 2 | Task manager | a pulse/activity symbolic | new item, see below |
| Group 2 | Display settings | `video-display-symbolic` | stock `gnome-display-panel.desktop` item, relabeled |
| Group 2 | Settings | `emblem-system-symbolic` | stock `org.gnome.Settings.desktop` item, relabeled |

Use Adwaita icon names that exist in GNOME 51's theme; check each with
`St.IconTheme`/`Gtk.IconTheme.has_icon` in the probe, never ship a missing name.

**Task manager:** opens the first installed of `org.gnome.SystemMonitor.desktop`,
`net.nokyan.Resources.desktop`, `io.missioncenter.MissionCenter.desktop` (Flatpak; user request
2026-10-31) (`Shell.AppSystem.lookup_app`), closing the overview like
stock's settings actions. If neither is installed the item is hidden. It is placed as the first
item after the stock separator (group 2), and it follows `Main.sessionMode.allowSettings` like
the stock settings items.

Relabel only `label.text`; never remove, recreate or reorder a stock item.

## Compatibility with other extensions (the hard requirement)
Other extensions extend this menu at runtime. Wallshader (installed here,
`~/.local/share/gnome-shell/extensions/wallshader@wallshader.github.io/desktop-menu.js`):
- waits for `child-added` on `Main.layoutManager._backgroundGroup`, then in an idle reads
  each background actor's `actor._backgroundMenu`;
- finds `menu._settingsActions['gnome-background-panel.desktop']` and inserts a plain
  `PopupMenu.PopupMenuItem('Open Wallshader')` at `menu._getMenuItems().indexOf(that) + 1`;
- toggles that item's `visible`, and re-adds it whenever the backgrounds are rebuilt
  (`_bgManagers` `changed`, monitor changes).

Rules that keep this and similar extensions working:
1. **Restyle, never replace.** Keep each `BackgroundMenu` object, its `box`, its items,
   `_settingsActions` (same keys, same item objects) and `_getMenuItems()` order. Don't
   replace `actor._backgroundMenu` or its `PopupMenuManager`. Our own Task manager item is a
   normal `PopupMenuItem` added with `addMenuItem(item, index)`, so `_getMenuItems()` stays
   truthful for others.
2. **Live grouping.** Recompute the group/corner classes from the box's current children on
   `child-added`, `child-removed` (`actor-added`/`actor-removed` if that's what St emits in
   51 — check) and each child's `notify::visible`, deferred to one Meta later per menu (never
   from allocation, AGENTS.md). Hidden items are skipped when choosing first/last. Unknown
   children that aren't `PopupBaseMenuItem`s (sliders, custom actors) don't break the scan:
   they end the current group like a separator would, and get no card class.
3. **Foreign items are styled by class only.** Any `PopupBaseMenuItem` in the box gets the
   card class and its group corner class. Never add, remove or reparent children inside items
   we didn't create; never change their text, signals or `visible`. Items without an icon get
   an `andromeda-desktop-menu-no-icon` class whose start padding (14 + 24 + 12) aligns their
   label with the iconed items (board 2). A `PopupSubMenuMenuItem` gets the card look on its
   header; its expanded submenu box stays stock inside the group.
4. **Every menu, whenever it's made.** Style menus that exist at `enable()`, and new ones:
   wrap `BackgroundMenu.prototype` construction or watch `_backgroundGroup` `child-added`
   (idle, like Wallshader) — whichever is reliable; either way the order in which Andromeda
   and other extensions enable must not matter. Backgrounds are rebuilt on monitor and
   wallpaper changes; each new menu gets the look and the Task manager item.
5. **disable() restores** every class, label, the box style, the shadow effect and removes
   only our Task manager items; other extensions' items stay where they are and keep working
   with the stock look.
6. An extension that replaces `actor._backgroundMenu` with its own menu object is out of
   scope: that menu keeps its own look.

## Probe
- Open the desktop menu (`actor._backgroundMenu.open()` on a `_backgroundGroup` child after
  `setDummyCursorGeometry`), check: transparent box, 4 visible items in 2 groups, corner classes
  (first: 20 all round; group 2: 20/4, 4, 4/20), labels, icons exist, Task manager hidden or
  shown per installed apps, shot `desktop-menu` in shots mode on the light backdrop.
- **Fake extension, exactly Wallshader's code path:** insert a `PopupMenuItem` after
  `_settingsActions['gnome-background-panel.desktop']` from an idle, before and after
  Andromeda's enable (disable/enable the feature around it). Check group 1 becomes
  Wallpaper & style (20/4) + the item (4/20, no-icon class), toggling its `visible` regroups,
  and after Andromeda's disable it is still in the menu at the same index.
- **Real Wallshader (optional step):** if `wallshader@wallshader.github.io` is installed in the
  user's extensions dir, `runprobe.sh` may symlink it into the probe HOME and enable it after
  Andromeda; the same checks run against its "Open Wallshader" item. Skip cleanly when absent.
- Backgrounds rebuilt (emit `changed` on a `_bgManagers` entry or trigger monitors-changed):
  the new menu is styled and has exactly one Task manager item.

## Rev 2 — the Googlebook desktop menu (user, 2026-11-10)
"Look at how Googlebook handles ... the desktop and its style. Currently the GNOME like style for
right-clicking the desktop is pretty large. Make it match the Googlebook while also having an
option to turn off desktop icons or add widgets." The layout follows the public video at 0:54–0:56 (~0.94 px/dp).
This revision supersedes the Look and Items sections above. Restyle stock items in place,
keeping their order and hiding stock items where required.

### Items (Googlebook order)
Main section:
1. **New folder** (`folder-new-symbolic`) — spec 31; hidden when desktop icons are off.
2. **Paste** (`edit-paste-symbolic`) — only when the clipboard holds files (spec 31).
3. **Browse widgets** (`view-grid-symbolic` or the closest "widgets" glyph that exists) —
   `desktop.openWidgetPicker()` (spec 31/32).
4. **Change wallpaper** (`applications-graphics-symbolic`/palette glyph) — the stock
   `gnome-background-panel.desktop` item, relabeled (keeps Wallshader's anchor). Wallshader's
   own item, if present, stays right after it.
5. **Wallpaper row**: three rounded thumbnails, not a menu item that closes on hover. First the
   current wallpaper (light or dark variant per the color scheme) with a centered check badge
   (32 dp circle, `primaryContainer`, `onPrimaryContainer` check); then two other wallpapers from
   `/usr/share/gnome-background-properties/*.xml` (skip the current one; pick the first two by
   file order). First thumbnail 174 × 87 dp, others 72 × 87 dp, radius 20, gap 8, row padding
   0 12 12 12. Thumbnails decode asynchronously at the target size with a cancellable owned
   by the row; upload their pixels only while the target actor is alive.
   Clicking one sets `org.gnome.desktop.background` `picture-uri` and `picture-uri-dark` from
   that XML entry and closes the menu. Hover: 2 px `onSurface` ring.
Second section, separate container below a **2 dp** gap (draws ~4 px apart with antialiasing):
6. **Home settings** row with an expand button at the end (32 dp circle, surfaceVariant,
   `pan-down-symbolic` 20 px, rotates to up when open). Clicking the row or the button expands
   the section in place (height ease 300 ms, spring-like `cubic-bezier(0.2, 0, 0, 1)`) to show
   toggle rows with switches (`PopupSwitchMenuItem` restyled):
   - **Desktop icons** — `desktop-icons-enabled` (spec 31).
   - **Always show Taskbar** — the existing `taskbar-always-show` key.
   - **Add new apps to home screen** — new key `desktop-add-new-apps` (b, default **false**):
     when on, an app that appears in `Shell.AppSystem` `installed-changed` and wasn't installed
     before gets a desktop shortcut (spec 31) at the first free cell.
   The launcher's notification-dots toggle has no GNOME counterpart and is left out.
Hidden stock items: Display settings, Settings and our Task manager (spec 16 Rev 1). They stay
in the menu object (other extensions may anchor on them), with `visible = false`.

### Look (launcher values)
- Container `surfaceContainer`, radius **24**, no border, the existing soft shadow (spec 30
  Rev 5 menu shadow). Width 216 dp for the item rows; the wallpaper row may widen the menu to
  its natural width (174 + 72 + 72 + 2·8 + 24 = 358 dp).
- Rows **52 dp** tall, horizontal padding **12 dp**, icon **24 dp** box with a 20 px symbolic
  glyph, **8 dp** between icon and label. Label **13 px**, weight 400, `onSurface` (the video
  measures ~12.3 sp; Material's labelLarge would be 14 and reads too large next to it). The
  Home settings row uses **16 dp** horizontal padding.
- Hover and keyboard focus: `surfaceVariant` fill on the row (radius 24 on the first and last
  visible rows of a section, 4 between, as spec 30's unified menu shape), focus also a 3 dp
  `secondary` ring (the launcher's focus outline). Pressed: `surfaceVariant` + 8% `onSurface`.
- No separators drawn; the two sections are two containers.
- Opens at the pointer as now, open/close animation unchanged.
- Light mode follows the same roles in the light scheme.

### Middle click
Does nothing on the Googlebook. Make sure middle click on empty desktop doesn't open the menu
(stock opens it only for button 1 long press and button 3; keep that).

### Probe
Extend the existing desktop menu probe steps: item order and visibility (with and without
files on the clipboard, with desktop icons off), row height 52 dp and radius 24 at scale 1 and
2, the wallpaper row with three thumbnails and the check on the first, Home settings expands and
its switches write the three keys, Wallshader-style anchor still found, save
`desktop-menu-rev2.png`.

## Rev 3 (2026-11-10)

- Wallpaper thumbnails use `St.TextureCache.load_file_async` worker decoding, preferring a valid
  freedesktop thumbnail after async `BGSlideShow` XML resolution. Logical size and stage-view scale
  form stable cache inputs; row cancellation, lifetime and generation guards reject late results.
  A centered cover allocation clips to the existing 20 dp rounded viewport (no letterboxing).
  This supersedes Rev 2's pixbuf decode/upload path, which can block Shell's main thread in glycin.
- The 3 dp row focus ring appears only after keyboard navigation, clearing on pointer input and
  reopening; hover keeps the surfaceVariant fill. Applies to light/dynamic colors and desktop item menus.
- Home settings starts with a 20 px `emblem-system-symbolic` in a 24 dp icon box, with the 8 dp label gap.
- Background menus clamp to an 8 dp inset from all work-area edges during BoxPointer positioning,
  including expanded Home settings; no allocation signal handler resizes or restyles actors.

Validation: lint and headless unit tests only; nested Shell/probe and visual checks remain for the user.

## Rev 4 (2026-11-10)

- Restore the wallpaper thumbnails' **20 dp** corners with `RevealBounds` before `RevealClip`
  from `lib/roundedClip.js`. TextureCache's cover child can extend beyond the viewport;
  `RoundedClip` rounds the offscreen texture's UV bounds, including its padding, rather than
  the visible viewport. Bound the offscreen input and pass the actual viewport rect/radius
  from its own allocation. Keep centered cover cropping, worker decoding and lifetime guards.
- Use the filled Material Symbols in `icons/andromeda-{new-folder,widgets,palette,paste,settings}-symbolic.svg`
  with `viewBox="0 0 960 960"`. Load by `Gio.FileIcon`. Keep the stock wallpaper
  item and anchor and restore its original icon on disable. See NOTICE.md for credit.
- The Home settings arrow uses a **36×24 dp** pill, **12 dp** radius, **18 dp** chevron,
  `surfaceContainerHighest` fill and `onSurfaceVariant` ink. The generic reference
  button is **40×32 dp** with a tertiary fill. Keep the **300 ms** rotation.
- Only hover or `:focus` under `andromeda-desktop-keyfocus` fills a row. Plain focus,
  `:selected` and `.selected` stay transparent so opening never highlights the first row.
  Keyboard focus adds the existing secondary ring; pointer input/reopening clears the class.
  Apply this to dark, light and dynamic colors, including the later unified-menu rules.
  Pressed rows keep their active layer.
- Keep row labels at **13 px / weight 400**, consistent with spec 30's unified menu text.

Validation: `gjs -m tools/desktop-test.js` passes 377 checks, including focus fill/ring/pressed
states, bundled icon names and scaled cover/clip geometry. `tools/lint.sh` reached an npm DNS
failure; its import checker and cached ESLint 9.17.0 passed with the same default file list.
No Shell/probe or visual checks here.

## Rev 5 (2026-11-10)

- The main and Home settings sections have a true **4 dp transparent gap**, measured from the
  full-resolution Googlebook video at 0:55 (~0.95 px/dp). Each keeps its own **24 dp** rounded
  surface. The previous shadow on the whole `MenuSurface` painted behind the gap; instead,
  each section owns the existing soft shadow, clipped at its facing edge so neither shadow
  fills the gap. Outside shadows retain their existing values. Keep stock and foreign rows
  in `menu.box`, in their original order, and restore the original box/shadow on disable.
- Suppress the stock separator's child with enough specificity to override unified-menu
  rules in light and dynamic colors. Those rules restored its 1 px height and divider
  color, producing a gray hairline despite the desktop's transparent separator rule.
- Every desktop menu row uses **13 px / weight 500** (Material labelLarge medium): main rows,
  Home settings, its toggle rows, and desktop item/selection menus. Apply in dark, light and
  dynamic colors. This supersedes Rev 4's weight 400.
- Home settings uses `icons/andromeda-expand-more-symbolic.svg`, the thin Material
  `expand_more` path `M480-345 240-585l56-56 184 184 184-184 56 56-240 240Z`, with
  `viewBox="0 -960 960 960"`. Keep the **18 dp** glyph, **36 × 24 dp** pill, **12 dp**
  radius and **300 ms** rotation.
- Item and selection menus load the filled `andromeda-{open,copy,rename,trash,remove,resize,clock}-symbolic.svg`
  with `Gio.FileIcon`. Preserve their viewports. See NOTICE.md for attribution.
- Keep all other matching dimensions: natural width ~358 dp, **52 dp** rows,
  **174/72 × 87 dp** thumbnails with **20 dp** corners, and the check badge.

Validation: `gjs -m tools/desktop-test.js` passes **490** checks and
`gjs -m tools/widgets-test.js` passes **134**. `tools/lint.sh` reached npm DNS failure
(`EAI_AGAIN`); its import checker and cached ESLint **9.17.0** pass with the default file list.
Strict schema dry-run also passes. Desktop tests cover section/shadow clip
geometry at scales 1 and 2, medium label cascade in light/dark/dynamic colors, the chevron
and bundled item/selection icons. No Shell session, probe or visual comparison was run here.

## Rev 6 — compact width, rounded states and reliable previews (2026-11-10)

Supersedes Rev 2–5's natural menu width, Home row padding and animation choices.
### Width and wallpaper row

- The initial compact target is **216 dp**, with **216 × 52 dp** item rows, **12 dp**
  horizontal padding and an **8 dp** icon/label gap. Long labels wrap within the popup width.
- The wide reference menu measures **348 dp**, or **356 dp** from a smallest width of
  **600 dp**. Its previews use animated **2.4:1:1** weights, **8 dp** gaps and horizontal
  padding, **4 dp** top / **8 dp** bottom padding and heights of **80 / 88 dp**.
  Rev 2's **174 / 72 × 87 dp** preview sizes were video estimates. The compact menu
  replaces the previous width of about **357 dp**.

- **Width 296 dp (Claude, 2026-11-10, after a nested-shell check):** 216 dp shrank the previews to
  ~96 × 48 / 40 × 48 dp pills and cut the Home settings toggle labels, so the menu is 296 dp —
  still well under the old ~357 dp. Previews scale by **256 / 318** (`296 - 2·12 - 2·8 = 256`):
  first **140.1 × 70.0 dp**, others **58.0 × 70.0 dp**; TextureCache decode bounds
  **141 × 71 / 58 × 71**. Keep **20 dp** corners, **8 dp** gaps, row padding **0 12 12 12**, the
  **32 dp** check badge. Toggle labels wrap to two lines (rows grow from 52 dp), never ellipsize;
  the expand animation measures the toggles' natural height. The selection ring on a
  thumbnail shows only on hover or keyboard focus (`andromeda-desktop-keyfocus`).

### Rounded rows and section clipping

- A row's first/last classes own its shape independently of fill: first **24 24 4 4 dp**,
  last **4 4 24 24 dp**, both **24 dp**, interior **4 dp**. Hover no longer sets a radius.
  This applies to hover, active, keyboard focus, ordinary focus and selected states in
  dark, light and dynamic colors. Only visible rows determine the section ends.
- Home settings always has top corners; its bottom corners become round only once its
  toggle section is hidden. The last visible toggle has the bottom corners. Keep that
  shape throughout collapse, while the toggles are still visible.
- Clip `menu.box` to the union of the two **24 dp** rounded section rectangles, with a
  separate `RevealBounds` effect immediately before the section shader. Stock and foreign
  rows remain in their original public box and sibling order. Section surfaces and their
  clipped outside shadows retain Rev 5's **4 dp** transparent gap. Remove both content
  effects when restoring the stock box on disable.

### Thumbnail loading and clip lifecycle

- Keep the asynchronously decoded, centered cover texture in an image child with
  **`RevealBounds` immediately before `RevealClip`**. Draw the rounded **surfaceVariant**
  placeholder on its parent, outside the image offscreen; create it before file resolution.
  The image child stays hidden until its content reports a valid nonzero preferred size.
  Missing, failed and still-loading images therefore leave a rounded placeholder, never
  an unclipped texture rectangle. The existing badge and focus/hover ring remain overlays.
- On `notify::content`, rebind content-size subscriptions. St 51's installed typelibs
  (`/usr/lib64/gnome-shell/St-51.typelib`, `/usr/lib64/mutter-51/Clutter-51.typelib`)
  expose **`St.ImageContent` `preferred-width` / `preferred-height` properties**; neither
  `Clutter.Actor` nor `Clutter.Content` has the proposed `size-change` signal.
  Use **`notify::preferred-width` / `notify::preferred-height`** for content size changes.
  No St GIR or matching St C sources were available locally, so do not assume CSS clips
  image content to its border radius.
- Hide the image while a coalesced idle refresh is pending. Refresh its intrinsic dimensions,
  invalidate its paint volume, reapply the remembered clip rectangle, queue a full image
  redraw and relayout. This rebuilds the offscreen input even when viewport dimensions do
  not change; uniforms alone can reuse a stale FBO. Its own `vfunc_allocate` centers the
  cover child and updates the clip rectangle. No allocation/width signal drives this work.
- Cancel pending refresh idles and disconnect content watches on destruction; replacing a
  texture disconnects and destroys its predecessor. Retain the row cancellation, generation,
  menu lifetime and feature-enabled guards around async file resolution. Switch BoxPointer
  from stock `ALWAYS` redirection to **`AUTOMATIC_FOR_OPACITY`**, restoring its original value
  on disable, so an idle opaque popup does not retain another unconditional offscreen.

### Home settings alignment

The Home settings header uses **12 dp** leading padding, a **24 dp** icon and an **8 dp**
text gap. Toggle rows reserve that icon slot with **44 dp** left / **12 dp** right padding,
aligning both sets of labels at **44 dp**. The generic expand row uses **16 dp** padding.
Keep the **36 × 24 dp** arrow pill and **18 dp** glyph.

### Motion

- Entry: scale **0.5 → 1.02**, **200 ms**, emphasized-decelerate
  **(0.05, 0.7, 0.1, 1)**; settle **1.02 → 1**, another **200 ms**, bezier
  **(0.3, 0, 0.33, 1)**. Opacity enters over **83 ms**, linear.
  Exit: scale **1 → 0.5**, **233 ms**, emphasized-accelerate **(0.3, 0, 0.8, 0.15)**;
  opacity fades over **83 ms** after a **150 ms** delay. Replace GNOME's 150 ms ease-out-quad
  popup motion with these values, retaining stock show/hide, input muting and close callbacks.
  Honor fade-only/no-animation callers; retained overrides delegate to their originals
  after disable, and teardown restores the original methods.
- Animate the submenus with **stiffness 300**, container damping **0.7** and content
  damping **1.0**, replacing Rev 2's fixed **300 ms** Bézier. Evaluate the damped springs
  on a frame-clock timeline, carrying current position and velocity through reversals.
  Settle at **0.01** displacement and low velocity, with a **1000 ms** cap. Finish
  at natural height when expanded and hide when collapsed.
- Apply the expanded-content fade with
  **`clamp((level - 0.2) / 0.8, 0, 1)`**. The toggles fade while the section grows/shrinks;
  the retained rotating chevron follows the content spring. Reduced motion or disabled
  animations snaps expansion immediately. Stop timelines on destruction/disable. No
  animation starts from an allocation signal or reads a forced allocation.

Validation: `gjs -m tools/desktop-test.js` passes **1151** checks, including the first/last
radius cascade for dark/light/dynamic hover/pressed/keyboard states, visible-row regrouping,
both section clip rectangles, preview cover/clip geometry at **1 / 1.667 / 2**, loading,
replacement, size invalidation, destruction and async guards, compact row dimensions,
expansion reversals and popup timings/restoration. `tools/lint.sh`'s import checker passes;
npm fails with **`EAI_AGAIN`**, so cached **ESLint 9.17.0** passes using the script's full
default file list. No Shell session, probe or visual verification was run. Changes stay
uncommitted on `menu-rev6`; spec 31/32 code and widget files are outside this revision.

## Rev 7 — Home screen entry, widget visibility and file menus (2026-11-10)

User explicitly requests a dedicated **Home screen** preferences page, including the previously
hidden `desktop-menu-enabled` row. This is an authorized exception to README's simpler-preferences
rule. The row keeps controlling this feature; no stock menu objects or anchors are replaced.

- Append **More home settings** with `andromeda-settings-symbolic` as the last row inside the
  expanded Home settings section, after the three existing switches. It shares the **52 dp**
  row height, **12 dp** leading padding, icon slot and gap of other icon rows. Keep switch labels'
  **44 dp** inset. Include the additional row in the existing height/content springs and live
  rounding, preserving Rev 6's motion, surfaces and foreign-extension compatibility.
- Activation closes the background menu first, writes `prefs-initial-page = 'home-screen'`,
  then calls `extension.openPreferences()`. Preferences reads and clears the one-shot string
  key and selects the named **Home screen** page on startup (spec 31 Rev 7).
- New `desktop-widgets-enabled` (boolean, default **true**) hides **Browse widgets** when off.
  Watch changes and regroup normally; the desktop host also guards picker/add calls. Existing
  Desktop icons / New folder / Paste behavior remains tied to `desktop-icons-enabled`.
- Desktop file and filesystem-folder item menus now have this order: **Open**, **Open with…**,
  **Copy**, **Rename**, **Compress…**, **Pin to Stash**, **Properties**, **Move to trash**.
  Multi-selection adds Compress and Pin for the file subset. Pin is hidden with Stash off.
  Open with uses a second item popup with application icons and a containing-folder fallback;
  Compress uses the rename-style dialog. Actions and async lifetimes are specified in spec 31 Rev 7.
- Trash has its own **Open**, **Empty trash**, **Remove from home screen** menu. Empty requires
  the styled confirmation in spec 31; Trash is never included in trash/remove batch actions.
- Use `icons/andromeda-{open-with,compress,pin,properties}-symbolic.svg` for the four actions.
  Keep their viewports and symbolic `#bebebe` fill. The Open with and Compress glyphs use
  Material `open_with` and `archive`. See NOTICE.md for attribution.

Nautilus's [FileOperations2 interface](https://github.com/GNOME/nautilus/blob/main/data/dbus-interfaces2.xml)
defines EmptyTrash's confirmation flag and platform-data dictionary. The implementation passes
`false` after the extension's own confirmation, with async Gio deletion only when the service API
is unavailable.

Validation: desktop **1288** checks and widgets **243** checks pass. Tests include Browse widgets
visibility, More home settings ordering/close/navigation, ordered menus and file-subset actions,
Trash confirmation and async transports, and Home screen bindings against a memory-only settings
backend. Import checker, strict schema dry-run and cached ESLint **9.17.0** with the lint script's
full file list pass. `tools/lint.sh` itself hits npm **EAI_AGAIN**. No probe, GNOME Shell session,
real trash deletion or visual check was run; changes remain uncommitted on `desktop-extras`.

## Rev 8 — section gap and M3 Expressive wallpaper carousel (2026-11-11)

User, 2026-11-11: "there is not enough separation between home settings and wallpaper. Also, for
the recent wallpapers, they don't really follow Material you expressive carousel very well, and it
looks like the image is stretched. It should be cropped." Supersedes Rev 5's 4 dp section gap and
Rev 6's 140 / 58 × 70 dp previews with 20 dp corners.

- **Section gap 8 dp** (`SECTION_GAP`, the Home section actor's `margin_top`; the CSS
  `margin-top: 8px` is documentation, St ignores it). Googlebook's 4 dp read as touching on the
  user's 2560×1600 panel at 1.667 (6.7 px); 8 dp is 13.3 px. Shadows stay clipped out of the gap.
- **Stretch cause:** `St.TextureCache.load_file_async` in St 51 scales a decode bounded in both
  dimensions to exactly that box, ignoring the aspect (stock GNOME wallpapers are 4096 × 4096, so
  they were squeezed into 141 × 71 and 58 × 71). Decode bounded by width only: **144 dp × -1**,
  one size for every item so TextureCache keys stay shared; the worker thread still decodes.
  A 128 px `normal` freedesktop thumbnail is narrower than the large item, so it falls back to the
  source; `large` and bigger thumbnails are used.
- **Multi-browse carousel** (m3.material.io/components/carousel): row 296 − 2·12 = **272 dp**, items
  **144 / 72 / 40 dp** (large / medium / small, ~53 / 26 / 15 %), **8 dp** gaps, height **80 dp**
  (the launcher's 80 dp carousel height; 144 × 80 is ~16:9), corners **28 dp** (M3 extra-large),
  reduced to a pill on narrow items. Each item is a **mask**: the image keeps the large item's
  centered cover crop, so the medium and small items show the middle of the picture, never a
  squeezed one. The rounded clip follows the mask (`min(28, w/2, h/2)`).
- The current wallpaper is the large first item with the check badge. Other distinct wallpapers
  from `gnome-background-properties` follow in list order. The picker adds an entry only when its
  light file and any specified dark file are regular files (a symlink counts by its target; a
  directory or a missing file doesn't), and drops the others one by one. It asks with
  `isRegularFile()` from `lib/desktopStore.js`, which queries `standard::type` asynchronously, so a path on a
  stalled mount can't block Shell. Each query has its own cancellable. An answer slower than
  `REGULAR_FILE_TIMEOUT` (2 s) counts as missing and cancels that query, so one stalled file can't hold back the
  list; canceling the feature's cancellable cancels every pending query and ends the wait at once. The list can
  arrive while the menu is open: that opening keeps the carousel it started with, so the focused item survives,
  and the close applies the new list. An entry with only a
  light file uses it in both schemes. Only the visible items and one on either side are decoded, as they come
  into reach.
- Keylines: zero-width anchors just outside both ends, so items shrink against the row's edges
  as they leave. Items between keylines interpolate x and width; blends keep every 8 dp gap. Once
  the last three wallpapers fill the row it stops sliding and the large keyline moves instead:
  (large, medium, small) → (small, large, medium) → (small, medium, large), mirroring the start,
  so each of the last three can be large (review fix, 2026-11-11). The scroll range is one offset
  per wallpaper. The badge fades as its item narrows below 56 dp.
- Scrolling: a wheel notch moves one item (the pointer-emulated twin of each notch is ignored);
  touchpad deltas follow the fingers (~10 px per delta unit) and settle on the nearest item when
  the scroll finishes. Left/Right move focus between wallpapers and bring the focused one to the
  large slot, with one spring retarget per key press so repeated arrows keep their velocity;
  Tab focus scrolls a partly visible item in. Motion: M3 Expressive default spatial
  spring, **stiffness 700, damping ratio 0.9**, velocity carried through retargets; reduced motion
  jumps. Every opening starts at the current wallpaper. Clicking any item applies it, as before.
- The preview variant follows the desktop background (stock `background.js`): the dark file only
  for `prefer-dark`. `Main.getStyleVariant()` is dark under the "default" scheme and showed the
  dark wallpaper in light mode.

Validation: nested Shell at 1280 × 800 logical, scale 1.667. Before/after match the user's
screenshot: images now cropped, not squeezed, the gap clearly visible; dark, light and expanded
Home settings checked; wheel, touchpad, keyboard and a 30-item fling scroll correctly with no
main-loop stall over 68 ms while decoding fresh 4096² JXLs; clicking a medium item applied it and
the check moved on reopening; no CRITICAL or JS ERROR. `gjs -m tools/desktop-test.js` passes
**1425** checks (keylines, cover-crop masks, scroll, keys, lazy loading, guards), widgets-test
passes, `tools/lint.sh` is clean. The probe's desktop-menu check is updated to the carousel sizes
but was not run.

### Rev 8 note (2026-11-11, manager): the gap really is 8 dp now
The gap was set as `state.home.actor.margin_top`. St reapplies CSS margins whenever the actor
restyles, so it was already 0 once the menu mapped (nested shell: `margin_top` 0 after open, cards
a hairline apart: the user's "not enough separation"). The Home section now gets an inline
`margin-top: 8px` style, which survives restyles and scales with the theme; checked 8 after open.

## Rev — Home settings collapses on close (user, 2026-11-11)
- Home settings stayed expanded after clicking off: the menu's `expanded` state outlived the close.
  On `menu-closed` the section now collapses instantly (no spring, toggles hidden, chevron reset),
  so every opening starts collapsed. Nested-verified with a virtual pointer (expand, click off, reopen).

## Rev 9 — New document from ~/Templates (user, 2026-11-11)

User, 2026-11-11: "add a new context menu on the right click on the desktop that adds a new file
depending on what's in ~/Templates". Same behavior as Nautilus's New Document submenu, drawn in the
Rev 2–8 desktop menu style. Spec 31 owns the file action.

### Templates source
- Directory: `GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_TEMPLATES)`. If that is null
  or equals `GLib.get_home_dir()` (Nautilus treats both as "no templates directory"), the feature
  shows nothing.
- Read asynchronously (the existing `enumerate()` helper) on every menu opening, the same way
  `_refreshClipboard` runs: a request counter drops stale results, and nothing touches the menu
  after `disable()` or after the menu was destroyed. Cancellable is the feature's `_cancellable`.
  Never block the main thread: no sync enumerate/query.
- Entries: regular files and symlinks to regular files (follow symlinks), skipping hidden names
  (`.` prefix or `standard::is-hidden`) and backup names ending in `~`. Subdirectories are walked
  up to **2 levels** deep and their files listed flat, labeled `Folder/Name`; a missing or
  unreadable directory gives an empty list (no warning for NOT_FOUND).
- Label: display name without its last extension (`Untitled Document.odt` → `Untitled Document`;
  a name with no dot or a leading-dot-only name stays whole). Sort by label with `localeCompare`.
  At most **20** entries; the rest are ignored.
- Icon: the file's `standard::symbolic-icon` (symbolic MIME icon, so it matches the rest of the menu), 20 px in the usual `andromeda-desktop-rev2-icon` bin;
  fallback `text-x-generic-symbolic`.

### Menu row
- **New document**, directly after **New folder** in the main section, before Paste, with the
  existing `andromeda-note-category-symbolic` icon unless a better filled "note add" glyph is added
  as an SVG in `icons/` (Material `note_add`, recolorable `#bebebe` fill, NOTICE.md attribution
  like Rev 7's icons).
- Visible only when desktop icons are on (`desktop-icons-enabled`) **and** at least one template
  was found; insensitive until the desktop host is `_ready`, exactly like New folder.
- The row is an expand row (reuse `ExpandRow`: trailing 32 dp chevron button, rotates on open).
  Activating it expands an inline section right below it with one row per template, using the same
  height + content springs, reduced-motion jump and opacity ramp as Home settings (`_expand`;
  generalize it to take the section rather than copying it). Template rows are ordinary
  `andromeda-desktop-rev2-row` rows with icon + label, shaped into the main group by `_regroup`
  (live rounded corners while expanding, the group's last visible row gets the bottom corners).
  The vertical viewport uses overlay scrollbars and a **5-row scroll cap (5 × 52 dp)**; shorter
  lists use their natural height, and keyboard focus scrolls template rows into view.
  Every opening starts collapsed. Keyboard: Enter/Space on the row toggles, arrows walk into the
  template rows.
- Activating a template row closes the menu and calls `desktopHost()?.run(() => host.newFromTemplate(file))`.
- Only our own rows are added; stock and foreign items are untouched (compatibility rules).

### File action (desktop.js, spec 31)
- `newFromTemplate(file)`: guarded like `newFolder()` (ready, `desktop-icons-enabled`, generation).
  Copies the template into the desktop directory with `copy_async` (`Gio.FileCopyFlags.NONE`, so
  an existing name raises EXISTS) through `_keepBoth(this.directory, basename, ...)`, so a clash
  becomes `Name (2).ext` the same way paste names clashes. The copy keeps the template's basename
  (with extension). Then `_scan()`, find the new file item and open the rename dialog, as New folder
  does (the rename dialog already selects the name without the extension for files).
- The new file lands at the first free cell like any other new desktop file.

### Tests
- `tools/desktop-test.js`: label/extension stripping; hidden/backup skipping; 2-level flatten with
  `Folder/Name`; 20-entry cap; home-dir/null templates dir → hidden; row hidden with icons off or no
  templates; stale enumerate result ignored; expand/collapse + reset on reopen; `newFromTemplate`
  copies, keeps both on a clash, opens rename, and is a no-op after disable or icons off.
- Probe: none required for this rev; the manager checks it in a nested shell with a real pointer
  (templates of several types, one in a subfolder, a name clash, Escape on the rename dialog).

Validation: `gjs -m tools/desktop-test.js` passes **1524** checks, including template preloading
before the first opening, null/zero-size icon fallbacks, and the extensionless `Empty` label
and `Empty (2)` copy on a clash. `gjs -m tools/widgets-test.js` passes **255** and
`python3 tools/check-imports.py` passes. Earlier strict schema dry-run and cached ESLint
**9.17.0** with the lint script's full default file list passed; `tools/lint.sh` failed at npm
with **EAI_AGAIN**.

Review fixes: templates scroll within a five-row viewport; unchanged refreshes preserve rows and
expansion, while changed lists keep expansion and retarget the spring without losing menu focus.
Desktop tests pass **1540** checks, including the cap at three scales, natural three-row height,
focus scrolling and refreshes during expansion; widgets pass **255**, import checks and cached
ESLint **9.17.0** (the lint script's full default file list) pass. Shell input/visual checks remain
for the manager.

Manager check (2026-11-11): nested Shell at 1280 × 800 (devkit at 1.667 for the look, then headless
at scale 1 for the flow, with a virtual pointer and keyboard). Templates `Empty` (0 bytes),
`Text File.txt`, `Notes.md`, `Office/Spreadsheet.csv`, plus `.hidden` and `old.txt~`, with `Empty`
already on the desktop. The row is there on the first opening; the list expands with the spring
and the four rows in sorted order (hidden and backup skipped); every reopening starts collapsed.
`Empty` → `Empty (2)`, `Text File` → `Text File.txt` with its contents and the rename dialog
selecting only "Text File", `Office/Spreadsheet` → `Spreadsheet.csv`; Escape keeps the file, as
New folder does. No JS ERROR or CRITICAL. Manager change: full-colour MIME icons (Notes, the
spreadsheet) clashed with the menu's symbolic glyphs, so templates use `standard::symbolic-icon`.
Known, owned by 16 Rev 10: the menu still moves up while the list grows (`_reposition`).
The devkit window stalls input whenever it isn't painting (hidden or covered on the host), so
queued clicks land late; use headless for flows.

## Rev 10 — Home settings grows in place (user, 2026-11-11)

User: "the right-click menu animation is really janky when clicking Home settings and sometimes the
menu swings way above my cursor".

Cause (headless probe trace at 2560x1600, pointer 260 px above the work-area bottom): the collapsed
menu didn't fit below the pointer, so stock BoxPointer opened it *above* (arrow side BOTTOM) and
keeps its bottom on the pointer. Every frame of the Home settings spring then grew the menu upward:
its top went 868 → 621 and bounced back to 632 with the 0.7-damped overshoot, so the whole menu,
including the row just clicked, slid 247 px. Opened higher (collapsed fits below, expanded doesn't),
stock `_updateFlip` re-runs on every allocation and flips the menu above the pointer mid-spring.
Frames themselves were ~16 ms headless; the sliding is the jank.

- **Anchor per opening.** Let stock positioning and flipping settle the opening placement.
  When a section starts expanding, pin the BoxPointer's current `allocation.y1` and arrow side
  before changing any height. Until the menu closes:
  - the arrow side never changes (`_updateFlip`/`_calculateArrowSide` keep the opening's side);
  - every later allocation uses the remembered y1, clamped so the box stays inside the work area
    with the existing 8 dp gap: `y1 = min(anchorY, workAreaBottom − gap − height)`, then
    `max(workAreaTop + gap, …)`. So a section that grows (Home settings, or the main section's
    expandable rows from Rev 9) extends **downward**; the menu moves up only by the overflow, and
    moves back down by the same rule when it shrinks (never above or below its anchor otherwise).
  - x stays the stock/clamped value.
  Clear the anchor on open, `menu-closed`, destroy and disable. When pinning, update the
  open/close scale pivot to match the pinned side.
- Home settings calls `_pinMenu(state)` at the start of `_expand(state)`; any future section
  expansion must call it before changing height too. Once pinned, all later height changes use
  that anchor. Stock behavior is untouched when the feature is off (the existing `_reposition`
  override already falls back).
- Per-frame cost: `apply()` in the spring only sets the toggles' height, opacity and chevron
  rotation; don't add work there. No change to the spring values (Rev 4/7).

Implemented with an explicit `_pinMenu(state)` and per-menu `_updateFlip` and `_reposition`
overrides. The anchor is taken when a section starts expanding, not on the first allocation:
that allocation can still use the previous dummy cursor, and opening-time height changes are
normal (Paste visibility and grouping can settle from 412 to 360 px). Read `pointer.allocation.y1`
directly, never `.y` or `get_allocation_box()`; it is already in the BoxPointer parent's space,
the same coordinates used by `_reposition`'s box. Until close or disable, skip stock flipping
and clamp later heights against the saved y1.

Probe (`desktopMenu`, at the session scale): open animated with the pointer 260 px and 420 px above
the work-area bottom, expand Home settings, record every painted frame: the side never changes, the
top never goes higher than the overflow needs (allowing the 8 dp edge gap and the spring's
overshoot), the bottom stays inside the work area, and the opening edge is within 40 px of the
pointer on its chosen side. Frame times are logged, not checked: headless timing swings with
machine load (at load 13 on 6 cores, 1 to 8 frames per run went over 25 ms with the same code).
Fixed result: opened low, the top stays at 868 for the whole spring and the menu grows down. Baseline 98f261a fails the "moves only as far as needed" check
(top 868 → 621 with no overflow).

## Rev 11 (2026-11-11): first-frame hold + section warm-up for menu open and expand (user: laggy menu animations)

User, real session at 2560 × 1600, scale 1.667: "the right-click menu animations are laggy,
especially when expanding home settings". Rev 10 fixes placement, but the timeline still counts
the first expensive layout/paint and skips ahead when the next frame arrives.

Baseline measured by Claude on the real GPU (`PROBE_STEPS=desktopMenu PROBE_SCALE=1.667`):
Home settings above the pointer starts **98.3, 7.3, 56.6 ms**, then about **16 ms**; height goes
**0 → 16 → 105**, jumping roughly a quarter of the spring in one frame. Below the pointer it
starts **47.6, 33.1, 18.0, 15.4, 41.6 ms**, then about **16 ms**. Opening itself was not measured.
The steady animation is cheap; the first-show work is the hitch.

- Hold the starting scale/height and opacity through the mapped actor's first `after-paint`.
  An opacity override of 1 lets an otherwise zero-opacity actor paint. Start the unchanged
  ArrowPopup transitions or section spring from an idle after that paint. Retain the override
  through the first zero-time clock frame so that start frame also paints, then restore it.
  Home settings and New document share the section path, including collapse and retarget.
- Once opening settles, an idle recursively ensures styles and measures the hidden HomeSwitch
  and template rows at the menu width. This warms wrapped Pango labels, switches and icons before
  expansion asks for their natural height. Changed template lists schedule the same measurement;
  expansion cancels pending idle work so it cannot land during the spring.
- Keep `RevealBounds` before `MenuSectionClip`. Mutter 51's offscreen pre-paint uses local paint
  volume and resource scale, not the BoxPointer transform, and reuses equal-sized textures.
  Opening scale therefore does not resize these FBOs. Section height does change the local FBO
  size; keep its mask because the 8 dp gap remains visible. Skip redundant section uniform updates
  when the geometry is unchanged.
- Cancel held paints, deferred starts and measurements on close, destroy and disable. Reversals
  retain the current spring position/velocity and cancel the superseded start. Rev 10's pin,
  motion constants, curves and `MOTION_SCALE` stay unchanged.

The `desktop-menu rev10` probe traces now include the first 30 painted opening frames (both scale
axes, opacity and elapsed frame time), low and mid placement at theme scales 1 and 2, plus the
existing expansion frames and positioning checks. Each traced open/expand checks that a held
start paint exists and its first subsequent painted step is at most 20% of total scale/height
travel. Worst frame time and counts over 25 ms remain informational. Traces mark the warm paint
so first-show latency can be distinguished from time counted by the animation.

Validation: `gjs -m tools/desktop-test.js` passes **2386** checks, including held starts, retarget,
warm-up and cancellation. `node tools/motion-test.js`, strict schema compilation and
`tools/lint.sh` pass (lint uses cached ESLint 9.17.0 after the normal npm invocation fails with
`EAI_AGAIN`). Updated GPU timings and visual checks remain for Claude's D-Bus probe run; no
post-fix frame-time claim is made here.

### Rev 11 round 2 — paint row content and await deferred textures

Claude's GPU probe after round 1 still found cold opening jumps of scale **0.5 → 0.961**
(108 ms) and **0.5 → 0.952** (75.6 ms at scale 2), and cold Home settings height jumps of
**0 → 86** and **0 → 323 of 544**. The old check passed the intervening elapsed-zero frame.

- Warm the actual Home settings and template rows through individually sized `Clutter.Clone`s
  in a temporary surface child. The section stays hidden or clipped at height zero; the menu's
  preferred size and stock/foreign row parents stay unchanged. A grouped offscreen paints the
  overlapping row clones at full opacity internally, then composites the group at opacity
  override **1** inside the menu. This avoids both an empty section clip and off-stage culling.
  Source: [Mutter's GNOME 51 clone implementation](https://github.com/GNOME/mutter/blob/gnome-51/clutter/clutter/clutter-clone.c)
  explicitly enables `paint_unmapped` on an unmapped source during clone paint. Each source
  still needs a full-width, full-height allocation and a connection to the stage.
- Post-open idle warming now measures **and paints** those rows. Cold expansion uses the same
  paint before releasing its spring if the idle has not completed. Wrapped labels retain the
  real menu width. Paint cleanup runs in an idle after `after-paint`, with close, destroy,
  refresh, reversal and disable cancellation. Rows already moving are never reallocated by
  the warm-up. Changed template lists and new openings invalidate remembered row warmth.
- TextureCache returns an initially transparent actor. `WallpaperThumbnail._queueRefresh`
  subsequently runs an idle to expose its content, allocate its cover and dirty its rounded
  offscreen. Opening now waits for **visible thumbnails to refresh and paint**, and for visible
  `St.Icon` textures to be present, while retaining the initial scale/opacity. The extra wait
  is capped at **150 ms after the first held paint**; a failed/absent texture cannot hold the
  animation indefinitely. Hidden carousel neighbors do not gate opening. Row warming also
  allows async icon textures to arrive within that cap.
- The probe traces opening before its other open/expand checks, retaining both scale axes,
  opacity, height and placement. Record the full opening, with at least 30 frames, so held
  frames cannot exhaust the trace before early motion at higher refresh rates. Mark texture
  notifications, refreshes, first thumbnail/section-shader/clone paints and shadow atlas work
  per frame. Source-row paint witnesses check that every Home row actually reaches clone
  paint at nonzero allocation/paint opacity while the section height remains zero.
- The shared probe checker skips all unchanged elapsed-zero frames, checks the **first value
  different from the start**, then each consecutive painted delta through the first **100 ms
  of motion**, including a frame crossing that boundary. Every delta must be **≤20%** of
  total travel. An incomplete trace fails. Unit cases reject all four reported cold jumps,
  later early-motion stalls and missing warm/motion samples.

The original **240 ms** (motion-scaled) emphasized entry curve remains unchanged. Its own first
16.7 ms step covers **53.1%** of scale travel even without a hitch, so the stricter 20% probe
check will also flag that curve at 60 Hz. This is separate from cold-work attribution; changing
the curve requires a motion decision. The section spring is unchanged too.

Validation: `gjs -m tools/desktop-test.js` passes **2412** checks; `node tools/motion-test.js`,
strict schema dry-run and the lint script's import check pass. `tools/lint.sh` reaches npm
**EAI_AGAIN**; cached ESLint **9.17.0** passes its full default file list. The D-Bus/GPU probe
cannot run in this sandbox, so runtime clone witnesses, new timings and visual checks remain
for Claude. Changes are uncommitted.

Rev 11 known gap (2026-11-11, Claude's GPU probe at 1.667): after these changes the second and later
opens and expands run at ~16 ms per frame with no jump. The shell's first menu open still holds a
114-281 ms warm frame and its first moving frame varies 15-60 ms under load; the probe reports that
case as informational (all Rev 11 frame-time results are informational: single late
frames still appear under host load in any case). An idle pre-warm of the closed menu (branch menu-prewarm-experiment) did not
change it, so the remaining first-open cost is outside the menu content (not yet profiled).

## Shadow Rev — continuous shadows between the cards (2026-11-11)

The light-wallpaper screenshot showed an 8 dp pale stripe across the entire shadow halo,
including roughly 100 px beyond either card at 1.667. `MenuSurface` explicitly clipped the
main shadow at its bottom edge and the Home shadow at its top edge. The stripe was bare
wallpaper between darkened regions, rather than a light-coloured shadow or an alpha blend
error. `softShadow.js` emits premultiplied black for these layers; overlapping them can
only darken the wallpaper. The group shadow is removed from `menu.box` while this menu
is styled, and the section shader masks row content separately from the shadows.

This supersedes the facing-edge shadow clipping in Revs 5, 6 and 8:

- Keep the **8 dp** gap free of card fill and row content. Both complete **24 dp** card
  shadows extend into it and composite normally over the wallpaper.
- Paint both shadows before either opaque card fill, so the Home shadow cannot darken the
  main card. Shadow-only actors share each fill's allocated rectangle, including during
  Home expansion, collapse and the above/below-pointer open transforms. No allocation
  signals, additional offscreens, theme-specific blends or physical-pixel extents are needed.
- Keep the shared `POPUP_SHADOW` values and renderer. Desktop item/selection menus
  (`desktop.js`), grouped/taskbar/drawer menus (`groupedMenu.js`) and Quick Settings own
  one outer shadow per continuous surface; none uses these facing-edge clips. Their
  existing separator/content clipping does not cut the outer shadow into horizontal bands.

The `desktopMenu` shots path now uses a flat **#bdbdbd** backdrop with light and dark
themes. It saves **desktop-menu-light-shadow.png**, above/below-pointer collapsed and
expanded views, and paused frames from opening, overshoot, expansion and collapse. Each
image samples every pixel along the gap and **200 image pixels** beyond either side:
no channel exceeds bare wallpaper by more than **2**, and samples beyond `shadowExtents`
equal wallpaper within **±2**. A darker center sample also rejects the old bare-wallpaper
seam, which would pass the upper-bound checks alone. Geometry uses the actual screenshot
and actor transforms so it also checks a real **1.667** monitor scale.

For Claude's GPU/visual check (not run in this sandbox):
`PROBE_MODE=shots PROBE_STEPS=desktopMenu MONITOR=2560x1600 PROBE_SCALE=1.667 tools/probe/runprobe.sh /tmp/probe-menu-shadow`.

Validation: `gjs -m tools/desktop-test.js` passes **2423** checks, including unclipped shadow
bounds and paint order at scales **1, 1.667 and 2**, with collapsed, intermediate and expanded
Home heights. `node tools/shade-reveal-test.js`, `python3 tools/check-imports.py` and
`git diff --check` pass. `tools/lint.sh` passes its import check but npm fails with
**EAI_AGAIN** (offline retry: **ENOTCACHED**); cached ESLint **9.17.0** passes the full default
file list with the same config. GPU pixels and screenshots remain for Claude; no probe or
nested shell was run. Changes are uncommitted.

## Rev 12 — document icon and recent wallpapers (user, 2026-11-12)

- New document uses the full-size, filled weight-400 Material `note_add` glyph in
  `andromeda-note-add-symbolic.svg`, matching the other menu icons. Template MIME icons and
  the widget picker's note-category icon stay as they are.
- The wallpaper carousel shows current, then recently used wallpapers (most recent first),
  then distinct stock entries. Any change to GNOME's light/dark wallpaper keys records the
  previous pair once, coalescing back-to-back changes. This fixes the last previews staying
  on the same stock wallpapers.
- Keep up to ten entries, deduplicated by the displayed variant, in the hidden
  `desktop-recent-wallpapers` string-array key (JSON light/dark URI pairs; default `[]`).
  Drop malformed entries and missing local files on read; empty history uses the stock list.
  History changes invalidate the row cache. No preferences row or probe is added.

## Rev 13 — steady Home settings reveal (user, 2026-11-12)

The user still reports jitter at 2560 × 1600, scale 1.667. Code inspection found fractional
height writes, content allocated inside the shrinking section, the 0.7-damped size bounce,
and a menu-wide mask whose input texture resized with every height. Warm clones also allocate
their source rows at the origin; cleanup must request their real stacked layout again.

- Home settings and New document now reveal a fixed-height, top-aligned child through a clipped
  wrapper. Round the measured target and each viewport height to whole stage pixels, keeping
  the unrounded spring position/velocity for retargets. The wrapper's natural height equals
  that same rounded target, so restoring `height = -1` cannot change the final geometry.
- Size uses damping **1**, stiffness **300**, replacing Rev 6's damping 0.7. Content opacity,
  its 20% fade threshold, chevron, animation scaling and reduced-motion jumps stay as before.
  Already visible content reverses immediately without another first-paint hold. Cold reveals
  retain the bounded warm paint; clone cleanup restores row layout before motion starts.
- Supersede Rev 10's always-top anchor: remember both allocated edges and the settled arrow
  side. TOP pins the top; BOTTOM pins the bottom, so an upward-opened menu grows at its top.
  Keep work-area clamping and suppress flipping until close. Below-pointer Home growth keeps
  the main card stationary until overflow; above-pointer growth necessarily translates the
  stacked main card upward with the menu. The main card's own height and the **8 dp** gap stay
  fixed. A stationary main card and fixed menu bottom cannot both hold in this stacked layout.
- Reserve the mask's largest target input extent before starting motion, including simultaneous
  section targets. Keep it until close; only the visible section rectangle changes per frame.
  Content still needs menu allocation/compositing, but equal child boxes reuse their layout,
  thumbnail effects and shadow atlas. Grouping is triggered by structural/visibility changes,
  not frame or allocation notifications; no per-frame regrouping was found. Popup blur and
  `lib/roundedBlur.js` are absent in this worktree under spec 30 Rev 8/9, so blur re-setup is
  not a cause here. Keep the existing soft shadows outside the content mask.
- Closing stops every section timeline immediately; late refreshes cannot restart a reveal
  after the menu has closed. Reset both sections and the reserved mask extent on menu-closed.

Display-free regression checks cover fixed child allocation, integer monotonic height,
unchanged handoff, both anchor sides, constant main/gap geometry, reserved mask input,
retargeting, reduced motion, cold warm-up and closing during expansion. No shell/probe run
was requested. Verify on screen at 1.667: cold and warm opens above/below the pointer, edge
clamping without flips, stable labels/thumbnails/shadows and gap, rapid reversals, simultaneous
Home/New document expansion, template scrolling, reduced motion and closing mid-reveal.

## Rev 14 — Show widgets replaces Add new apps (user, 2026-11-12)

User: "For home settings, replace 'new apps' with Show widgets." The Home settings toggles are
now Desktop icons, Mounted drives, Always show Taskbar and **Show widgets**
(`desktop-widgets-enabled`, spec 32: hides saved widgets and Browse widgets, keeps their
layout). "Add new apps to home screen" leaves the menu; its key, behavior and preferences row
on the Home screen page stay.

## Rev 15 — compact menu (user, 2026-11-15)

User, with a screenshot of the menu at 1.667: "this menu needs to be smaller." Supersedes the
52 dp rows (Rev 1/6), the 296 dp width (Rev 6) and the Rev 8 carousel sizes. Only the desktop
background menu changes: the taskbar app menu, window menu and other menus that share
`.andromeda-desktop-menu-card` rules keep their 52 dp rows (split the shared selectors).

- **Width 248 dp** (`MENU_WIDTH`), was 296.
- **Rows 40 dp** (min-height; a wrapped toggle label still grows its row), was 52. One JS
  constant (`ROW_HEIGHT = 40`) replaces every literal 52 in `desktopMenu.js` (clone row heights,
  the New document **5-row scroll cap = 5 × 40**, the CSS `max-height` set from JS, natural
  height math). Padding 12 dp, 24 dp icon slot with the 20 px glyph, 8 dp gap, 44 dp no-icon
  indent and 13 px / 500 labels are unchanged.
- **Card radius 20 dp**, was 24: section cards, first/last row shapes (`20 20 4 4`, `4 4 20 20`,
  single row `20`), the item submenu card and the matching card-shadow atlas radius.
- **Expand button** 32 × 20 dp, radius 10, 16 px chevron (was 36 × 24, 12, 18).
- **Carousel**: row 248 − 2·12 = **224 dp**: items **112 / 56 / 40 dp**, gaps 8
  (112 + 56 + 40 + 2·8 = 224), height **64 dp**, corners **20 dp** (pill on narrow items), check
  badge **24 dp** with a 16 px check, badge fade threshold scaled to 44 dp. Decode width follows
  the large item (112 dp); keep the Rev 8 thumbnail rule (a freedesktop thumbnail is used only
  when it is at least that wide). Keyline, scrolling and lazy-decode behavior is unchanged.
- Section gap stays 8 dp; menu placement, motion (Rev 10/11/13 reveal springs) and the
  continuous card shadows keep working at the new sizes.

Checks: update `tools/desktop-test.js` expectations that encode 52 / 296 / 272 / 144 / 80 / 28
for this menu; the taskbar app menu tests keep 52. Hold at scale 1, 1.667 and 2 and with Large
Text (toggle labels wrap, rows grow, nothing clips).

**Rev 15 reverted (user, 2026-11-15, same evening):** "Revert the changes you did to the
right-click menu. Instead, look at these menus and see if we can fold them" (screenshot: New
folder, Add file shortcut…, Add folder shortcut…, New document). The `menu-compact` branch is
dropped, never merged: the menu keeps the 296 dp width, 52 dp rows, 24 dp corners and the Rev 8
carousel. The size goal moves to Rev 16 (folding rows).

## Rev 16 — one "New" row folds the create items (user, 2026-11-15)

User: "look at these menus [New folder, Add file shortcut…, Add folder shortcut…, New document] and
see if we can fold them"; chose **one "New" row** over New + Add shortcut. Sizes stay Rev 6/8
(296 dp, 52 dp rows, 24 dp corners); Rev 15 is reverted.

- The four rows become one `ExpandRow` **"New"** (icon `list-add-symbolic` or the existing
  `andromeda-note-add-symbolic` if no add glyph ships; chevron as New document had) at New
  folder's old position. It reuses the New document expand-in-place section (`state.templates`
  machinery: Rev 10/11/13 reveal springs, warm paint, collapse on close; New and Home settings
  can both be open at once, exactly as New document and Home settings could).
- Expanded rows, in order, with the Home settings toggle indent (44 dp, no icon):
  **Folder** → `newFolder()`; **Shortcut to file…** → `addShortcut(false)`;
  **Shortcut to folder…** → `addShortcut(true)`; then the existing template rows (Empty document
  and ~/Templates entries, Rev 9/12, unchanged look and behavior).
- The section's scroll cap becomes **7 rows** (3 fixed + 4 templates visible); the three fixed
  rows scroll with the templates. Natural height math, warm-up and the cap use the 52 dp row.
- Visibility: rows that today hide when desktop icons are off still hide; if every expanded row
  would be hidden, "New" hides too. Keyboard: Enter/Right expands, focus moves into the
  section like New document's.
- Remove the separate New folder / Add file shortcut / Add folder shortcut / New document rows
  and their `state.*` fields; keep `state.templates` naming or rename consistently. Paste,
  Browse widgets and Change wallpaper follow directly after "New".

Checks: `tools/desktop-test.js` and the probe's `desktopMenu()` (item order is now
`New|Browse widgets|Change wallpaper` with Paste when files are on the clipboard; expand shows
Folder, both shortcut rows and Empty document; each sub-row runs its action; collapse on close).

## Rev 17 — expanded rows sit in an inset tray; every row has an icon (user, 2026-12-07)

User (screenshot of the light desktop menu with New and Home settings open): "There should be
better separation between sub items and main items within their dropdown … Also, some items have
icons and some don't, which looks weird." From mockups (current + A inset tray, B indent + rail,
C segmented list, D tiles; https://claude.ai/artifact/EDZEmzbDzNwZegix59uZj2) the user chose
**A, inset tray**, and asked that it apply "when you right-click an app window, or any dialog like
it that has a dropdown".

Today the expanded rows sit on the main rows' text column with no icon, so they read as main
rows that lost their icon. Blank document (a ~/Templates row inside New) has an icon, so New
seems to end one row early.

### The tray (shared by every Andromeda menu with an expanding section)

- The expanded rows sit in one rounded **tray** under their header: margin 2 dp top, 4 dp start,
  end and bottom; padding 4 dp; corner radius = that menu's row radius (desktop menu 22 dp).
  Rows inside use radius = tray radius − 4 dp so the corners stay concentric.
- Tray fill is a translucent layer over the menu surface, so it follows static and dynamic color
  with no palette work: light menus `rgba(27, 28, 23, 0.06)`, dark menus `rgba(0, 0, 0, 0.28)`.
  Row hover/focus/active layers paint on top of it as they do on the card. No shadow and no
  border.
- Child rows are 6 dp shorter than the menu's main rows (desktop 52 → 46 dp min-height, still
  growing with Large Text) and use 12 dp start/end padding. In the desktop menu their text is
  9pt (main rows 9.75pt); other menus keep their current child font size.
- Icon column inside a tray: if any visible row in the tray has an icon, every row keeps the 24 dp
  icon column (a row without an icon gets an empty 24 dp slot, so labels share one edge); if no
  row has one, labels start at the tray's padding with no empty slot. This covers third-party
  rows (tray icon menus, app shortcuts) whose icons Andromeda doesn't control.
  In a tray that reserves the icon column, a check or radio ornament moves after the label (as
  stock `PopupImageMenuItem` places it), so the start column holds exactly one icon or empty slot.
- The tray's outer margins must not change the stock submenu slide: the open/close animation ends
  at the tray's final height with no overshoot or snap.
- The header row is unchanged (icon, label, chevron chip; Rev 16 chevron turn).
- Motion: the tray is part of what reveals. The existing expand/collapse (desktop Rev 10/11/13
  reveal springs, stock submenu slide elsewhere) clips the tray and its rows together; the tray
  never pops in before or after its rows. A scrollable section (desktop New, window menu desks)
  keeps the tray fixed and scrolls the rows inside it; the overlay scrollbar sits inside the tray.
- RTL: margins and padding mirror (`:ltr`/`:rtl` or logical properties St supports); icon column
  on the start side.

### Desktop menu

- **New** tray rows, all with 20 dp icons:
  Folder `andromeda-folder-new-symbolic` (Material `create_new_folder`),
  Shortcut to file… `andromeda-file-shortcut-symbolic` (`file_open`),
  Shortcut to folder… `andromeda-folder-shortcut-symbolic` (`drive_file_move`),
  then the template rows with their own icons, unchanged.
- **Home settings** tray rows: Desktop icons `andromeda-desktop-symbolic`, Mounted drives
  `andromeda-drive-symbolic` (`hard_drive`), Always show Taskbar
  `andromeda-bottom-panel-open-symbolic`, Show widgets `andromeda-widgets-symbolic`; switches
  stay at the end. **More home settings** stays the last row inside the tray and changes its icon
  from the header's toggles glyph to `andromeda-open-symbolic` (open in new).
- The Home settings card's own bottom corners: the tray's 4 dp bottom margin + card padding give
  the card's rounded end; with Home settings collapsed the card looks as it does today.

### Other menus with a dropdown (same tray)

- **Window menu** (spec 40, right-click a title bar): the "Move to desk" desk list.
- **Taskbar / app icon menu** (spec 36): the "Shortcuts" list.
- **System tray icon menus** (spec 35): every submenu row list (`lib/trayMenu.js`).
- **Top bar unified menus** (spec 30): any `PopupSubMenu` in a menu that carries
  `andromeda-unified-menu` / `andromeda-owned-menu` (third-party indicators). Their dark
  submenu fill (today `tile` from dynamicColor) becomes the tray fill above so both modes match.
- Quick Settings detail panels are not dropdowns in this sense and are unchanged.

Checks: `tools/desktop-test.js` expectations for the 52 dp child rows / 44 dp indent become the
tray geometry; probe shots of the desktop menu (New + Home settings open), window menu desks,
taskbar Shortcuts and a tray submenu, light and dark, at scale 1, 1.667 and 2, with Large Text
and with `PROBE_LANG` RTL. No new CRITICALs; expand/collapse keeps its motion.

## Rev 18 — New tray rows start at the tray edge; template icons match (user, 2026-12-07)

User (screenshot of New open at 1.667): "there's too much of a gap" and "the icons are not a
consistent weight".

- **Gap.** The New tray's scroll view took its natural width (165 dp) and the tray `St.Bin`
  centered it in 280 dp, so every row started 57 dp in. The scroll view fills the tray's width:
  a row's icon sits 4 dp tray padding + 12 dp row padding from the tray's start edge, as in
  Home settings. RTL mirrors. Rows still wrap long labels inside the tray width.
- **Weight.** Template rows (~/Templates) used the content type's theme icon (Adwaita, ~2/16
  stroke), heavier than the Material weight-400 icons (60/960 stroke) on every other row. Template
  rows use Andromeda's own Material Symbols Rounded weight-400 icons, chosen from the template's
  content type:
  - empty file (`application/x-zerosize`) or unknown type: `andromeda-template-blank-symbolic` (`draft`)
  - spreadsheet (`*spreadsheet*`, `*excel*`, `text/csv`): `andromeda-template-spreadsheet-symbolic` (`table_chart`)
  - presentation (`*presentation*`, `*powerpoint*`): `andromeda-template-presentation-symbolic` (`slideshow`)
  - `image/*`: `andromeda-template-image-symbolic` (`image`)
  - any other `text/*` or word-processing document (`*wordprocessing*`, `*opendocument.text*`,
    `application/msword`, `application/rtf`, `application/pdf`): `andromeda-template-text-symbolic` (`description`)
- Main-row icons (New, Paste, Browse widgets …) are unchanged.

Checks: desktop-test covers the content-type mapping; the desktopMenu probe checks the first New
row's icon sits 16 dp ±1 from the tray start (both directions) at scale 1, 1.667 and 2.

## Rev — keep the closed menu idle (2026-12-07)

Closed-menu warm-up painted one clone per stage frame and queued a BoxPointer relayout as
each clone was removed. While closed, prepare only the shadow atlases in low-priority idles.
The menu uses its first-paint hold on open and warms hidden sections once the open settles.
The taskbar probe still requires zero idle frames in check mode and logs top-level relayouts
on failure, including those from hidden popups.

## Rev 19 — day tile and corner check (user, 2026-12-10)

A time-of-day wallpaper's tile shows the whole day or its current image, and the check moves to the tile's top end corner:
spec 81, Rev (2026-12-10).
