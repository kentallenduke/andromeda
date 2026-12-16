# 30 — Unified menus (Android 17 style)

Status: final (Rev 9, 2026-11-10: blur only where the Googlebook blurs: lock, login, overview; menus, panels, OSDs,
the taskbar and the drawer are opaque). Probed by `PROBE_MODE=blur`,
`blur-motion`, `blur-perf` and `popup-ink` (nested shell, `tools/nested.sh --probe <mode>`).

Since 2026-12-15 menus and panels can be glass again as an option that is off by default: spec 136. This spec's opaque look is what
everyone gets with it off.

## Why
Our grouped menus are "fragmented": each item is its own card with a 2 px gap and 4 px inner
corners (Android 16 / Material 3 Expressive). On screen the cards overlap and the corner
pairs mismatch. Android 17 QPR1's Pixel Launcher removed the gaps between menu items and
rounded the menu more, and Android 17 put a Dynamic Color tinted, translucent blurred surface
under the power menu, volume panel and widget picker.

## Shape (every menu)
- One continuous container per menu, no per-item cards.
- Container: radius 28 px, padding 6 px, items stacked with no gap (`spacing: 0`).
- Items: height 48 px, padding `0 16px`, icon 20 px in a 24 px column, 12 px icon-label
  spacing, 14 px / weight 400 text. Item background transparent at rest. Hover / focus /
  selected: an inset pill highlight, `border-radius: 22px` (28 − 6), onSurface at 8 %;
  active 12 %. Every item has the same radius: drop the first/last corner classes' visual
  effect (the classes can stay for code that sets them).
- Groups (the existing `andromeda-desktop-menu-group-gap` / `andromeda-desktop-menu-separator`
  boundaries): a 1 px hairline in outlineVariant, inset 16 px left/right, 6 px above and
  below. No gap, no second container.
- Header items (the taskbar window title row) are ordinary rows inside the same container.

Applies to: desktop menu (`andromeda-desktop-menu`), taskbar / drawer app menus
(`andromeda-taskbar-menu`, `andromeda-drawer-menu`), taskbar settings and overflow menus,
the Quick Settings power menu (`andromeda-qs-power-menu`), and stock GNOME popup menus
everywhere (top bar panel menus, window menu, login screen session / a11y menus, lock
screen menus) through the global `.popup-menu-content` / `.popup-menu-item` rules.
Not the feature panels (Quick Settings, notifications, calendar, clipboard, Tote, media
pill): they keep their current opaque look.

## Blur
- Restore `lib/roundedBlur.js` (already back in the tree from 05b6bb7^, untouched). It blits
  the stage view behind the actor, works inside a BoxPointer's offscreen, and rounds by the
  actor's own border-radius.
- New `features/menuBlur.js` (`MenuBlurFeature`), modes `['user', 'unlock-dialog', 'gdm']`:
  patch `PopupMenu.PopupMenu.prototype.open` (store the original, restore it in disable,
  fall back to the original when the feature is off). On open, unless `menu.box` has one of
  the panel classes above (`quick-settings`, `chromeos-notifications-menu`,
  `chromeos-calendar-menu`, `chromeos-clipboard-card`, `chromeos-tote-menu`,
  `chromeos-media-pill-menu`) — read classes at open time, since features add them after
  construction — call `addRoundedBlur(menu.box)` and remember the box in a Set (drop it on
  the box's `destroy`). disable(): `removeRoundedBlur` on every remembered box still alive.
- OSD: the same feature blurs the Andromeda OSD (`features/osd.js`, actor class
  `chromeos-osd`); expose an exported hook or have osd.js call `addRoundedBlur` on its
  actor when the menu-blur feature is enabled. Also GNOME's stock `.osd-window` if it is
  still shown anywhere.
- The `chromeos-blur` class makes the surface translucent: in `features/dynamicColor.js`
  emit `.popup-menu-content.chromeos-blur` and `.chromeos-osd.chromeos-blur` with the panel
  color at alpha 0.72 (dark) / 0.80 (light), the hover/active pill layers as rgba of
  onSurface (not pre-mixed hex), and the hairline in outlineVariant. Add matching fallbacks
  in `stylesheet.css` for no palette.
- Shadows: `addGroupedMenuShadow` (lib/softShadow.js) must not show through the
  translucent fill. If the soft shadow paints under the whole box, make it a ring outside
  the box only or skip it for blurred menus.

## Gotchas (AGENTS.md)
No `-arrow-background-color`; no blurred CSS box-shadow; don't restyle from allocation;
connectObject/disconnectObject; patched methods fall back after disable.

## Rev 2 — panels too, behind one switch (user, 2026-11-08)
- New key `popup-blur-enabled` (b, default **true** while testing) in
  `schemas/org.gnome.shell.extensions.andromeda.gschema.xml`, one prefs row in the
  Appearance/look page of `prefsPages.js` ("Blur behind popups", subtitle "Menus, panels and
  on-screen indicators"). Rename the feature to `popup-blur` (`features/popupBlur.js`,
  `PopupBlurFeature`) so `_featureKey` maps it to that key; switching the key off disables the
  whole feature: no blur effect, `chromeos-blur` class removed, so every surface goes back to
  its opaque colors. The single-container menu shape stays regardless of the key.
- Blur these as well (translucent panel color, same alphas as the menus): Quick Settings
  (`.popup-menu-content.quick-settings`, including its details pages), notifications
  (`chromeos-notifications-menu`), calendar (`chromeos-calendar-menu`), clipboard
  (`chromeos-clipboard-card`), Tote (`chromeos-tote-menu`), media pill
  (`chromeos-media-pill-menu`), Quick Insert's popup, the taskbar hover previews
  (`andromeda-taskbar-previews`), the taskbar tooltip, and Magic Pointer's prompt card and hint
  (`andromeda-magic-prompt-card`, `andromeda-magic-hint`). Drop the panel-class exclusion list
  from the PopupMenu patch; panels built outside PopupMenu need a call at creation (or an
  exported `blurIfEnabled(actor)` helper from popupBlur.js that features call, which is a
  no-op while the feature is off, plus a registry so enabling the key later blurs existing
  actors and disabling unblurs them).
- Inner tiles on those panels (QS tiles, notification rows, calendar cells, clipboard items)
  stay as they are; only the outer surface turns translucent. Where a tile color was defined
  as "panel at 50 %" over the opaque panel, keep it readable over the translucent one.
- Soft shadows under a translucent surface: same rule as Rev 1 (ring only, or skipped).

## Rev 3 — taskbar blur and per-component debug toggles (user, 2026-11-08)
- The taskbar itself becomes translucent with blur behind it, like the popups (Android 17
  style): blur the taskbar's surface actor(s) (`andromeda-taskbar-surface`, the main surface
  and the seam in features/taskbar.js) with the same rounded blur (square corners, radius 0),
  surface color at the popup alphas (0.72 dark / 0.80 light). This reverses spec 24's
  "100 % opaque" for the duration of the test. Mind the auto-hide slide (translation_y) and
  the launcher pill / icon plates, which stay opaque.
- Debug toggles: new key `popup-blur-components` (type `as`, default every component id
  below). popupBlur.js blurs a surface only if the master key `popup-blur-enabled` is on AND
  its component id is in the list; changing the list re-syncs live (blur added/removed on
  registered, still-alive actors and open popups). Component ids: `menus` (all PopupMenus
  that are not one of the panels below, incl. stock, login and lock screen menus), `osd`,
  `quick-settings` (the panel and its details pages; its power menu counts as `menus`),
  `notifications`, `calendar`, `clipboard`, `tote`, `media`, `quick-insert`,
  `taskbar-previews` (hover previews and tooltip), `magic-pointer`, `taskbar`.
- Prefs: in the Appearance page, under the "Blur behind popups" row, an `Adw.ExpanderRow`
  "Blur debugging" (subtitle "Choose which surfaces are blurred") with one `Adw.SwitchRow`
  per component id, human labels ("Menus", "On-screen indicators", "Quick Settings",
  "Notifications", "Calendar", "Clipboard", "Tote", "Media controls", "Quick Insert",
  "Taskbar previews", "Magic Pointer", "Taskbar"). Each switch adds/removes its id in the
  array. The expander is insensitive while the master switch is off.

## Rev 4 — blur is final (user, 2026-11-08)
"For blur, I want you to fully commit." Blur is the design, not an experiment:
- No prototype status or revert path. The "Blur debugging" expander and its per-component
  switches leave Preferences; the `popup-blur-components` key stays (no row, every component on
  by default, including `banners`), like the always-on keys in README "Simpler preferences".
  "Blur behind popups" (`popup-blur-enabled`) stays as the user's switch.
- Blurred: menus (desktop, window, taskbar, power, login/auth), Quick Settings and its pages,
  calendar, notification tray panel and banners (tray cards stay opaque), clipboard, Tote, media,
  Quick Insert, OSDs, taskbar previews and tooltips, Magic Pointer, the taskbar (opaque while a
  maximized window shows with "Always show Taskbar"), the drawer (spec 10), lock curtain, bouncer,
  login. Reveal animations clip the blur to their shape (`setRoundedBlurClip`).
- Budget (nested shell, real GPU): an idle open blurred popup redraws nothing; opening it adds no
  more than one frame over 33 ms compared with blur off.

## Rev 5 — drop shadows back on blurred popups (user, 2026-11-08)
Spec 30 skipped soft shadows on blurred surfaces. The user wants them back everywhere, using the shadow chosen on Quick Insert (`0 10px 50px rgba(0,0,0,0.25)`, spec 18).
- A blurred surface's soft shadow is drawn as a ring outside its rounded rectangle (`lib/softShadow.js`), so it never shows through the translucent fill. Unblurred surfaces are unchanged.
- The ring uses the surface's own border radius, and follows the visible rectangle during `lib/shadeReveal.js` reveals.
- Every popup menu gets one: the PopupMenus that had none get it from `features/popupBlur.js`, and grouped menus use the same shadow as the panels instead of their old `0 10px 25px 30%`.
- The blur must paint before the shadow on surfaces outside a BoxPointer, or it copies the ring into its backdrop; `addRoundedBlur` keeps that order.
- Banners keep `BANNER_SHADOW`. The taskbar has no shadow.

## Rev 6 — one master switch, no debug toggles (user, 2026-11-08)
"BlurUI is good, remove debugging features and keep it enabled by default. Should be a master switch for turning on/off blur UI."
- `popup-blur-enabled` stays the only blur setting, default **true**. The key name is unchanged so a stored value survives. Its row in `prefsPages.js` becomes "Blur UI", subtitle "Menus, panels, the taskbar and the app drawer".
- The `popup-blur-components` key leaves the schema and every reader. No per-surface filtering is left: component ids go from `blurSurface()` and `features/popupBlur.js`, except what is needed to tell a plain menu from a panel, because only plain menus get their soft shadow there. `setBlurSuppressed` stays (taskbar under a maximized window). No dconf migration: a stale value is ignored.
- The switch also covers the app drawer, which uses its own `Shell.BlurEffect`. Off means no blur effect and the sheet at its opaque color; toggling applies live.
- Unchanged by the switch: the wallpaper-backed blur of the lock curtain, bouncer, login screen and desk overview cards. Those are designs built on a blurred wallpaper, not translucent panels.
- Probe `PROBE_MODE=blur`: the Rev 3 "one component off" section goes; master off leaves every surface unblurred and opaque, including the drawer, and master on restores them.

## Rev 7 — the switch covers every blur (user, 2026-11-09)
Asked whether Blur UI should also cover the lock curtain, bouncer, login and desk cards, the user said yes. Supersedes Rev 6's "Unchanged by the switch" bullet and the "always on with no setting" of spec 07 Rev 18. "Blur off" below means `popup-blur-enabled` is false.

- **One path.** Every surface already has a no-blur path for power saver. Blur off takes that path: wherever code tests power saver to drop a wallpaper blur, it tests "power saver or blur off". No second lifecycle for the effects: prepared samples are kept as they are under power saver, so turning the switch back on never reblurs.
- **Lock curtain and full-screen bouncer:** no blur. The dims of 07 Rev 22 stay, so the password step is the sharp wallpaper under black 32%.
- **Card bouncer (lock and login):** no blur outside or inside the card. The veil of 07 Rev 22 stays. The card's fill goes opaque (`palette.card` at alpha 1); on the translucent fill the wallpaper would show through sharp and hurt legibility. Power saver alone keeps today's translucent fill.
- **Lock notification rows:** no blur, and the fill plus its hover and active layers go opaque (`blurAlpha` becomes 1). Power saver alone keeps today's fill.
- **Desk overview:** the blurred backdrop layer stays at opacity 0, so the sharp wallpaper shows. Card fills and chrome are unchanged.
- **Live toggling:** lock and overview follow `changed::popup-blur-enabled` as they do power saver. A lock dialog created after a toggle starts in the current state.
- **Login screen.** The greeter runs as another user and can't read this key, so the session exports it. `_exportGreeterPalette` adds `blur: <boolean>` to the top level of the palette JSON. `readGreeterTheme` returns it as `blur`: true when the field is absent or not a boolean, so older exports and the neutral fallback keep blur. A toggle must reach the exported file with the theme otherwise unchanged. The greeter reads it at start, as it does the palette; it does not follow a toggle live.
- **Who exports a toggle.** The full theme export writes the current value, but `dynamic-color` can be off and `popup-blur` isn't loaded while the key is false, so neither can own the toggle. `extension.js` watches `changed::popup-blur-enabled` in user mode and calls a function in `lib/greeterExport.js` that sets `blur` in the palette files that already exist (the live greeter `palette.json` and `~/.cache/andromeda/greeter-palette.json`), keeping every other field. No exported palette yet means nothing to change, and the greeter keeps blur. Patches share the export queue.
- **Greeter popups.** On `gdm`, `popup-blur` loads only if the exported `blur` is true. The greeter user's own key is not consulted for this.
- **Prefs:** the row keeps the title "Blur UI". Subtitle: "Menus, panels, the taskbar, the lock and login screens, and the overview".
- Power saver behavior is otherwise unchanged. The curtain slide must stay as cheap as today: no St style changes per frame.

## Rev 8 — blur only on the lock and login screens (user, 2026-11-10)
"Let's revert so there is no more blur except for the lockscreen. In other words, for the app
drawer, pop ups, OSDs, taskbar, etc don't use blur and stick with Googlebook's defaults. Blur is
ok on the lockscreen and login since Googlebook uses blur there." Supersedes Revs 2–5 and the
popup half of Revs 6–7. The menu shape (one continuous container, Rev 1 "Shape") stays: it is
not blur.

- **No popup blur anywhere.** `features/popupBlur.js` and the `popup-blur` feature go, with every
  `blurSurface()` / `setBlurSuppressed()` caller: OSDs, Quick Insert sheet and tones, Magic
  Pointer hint and card, notification banners, taskbar surface and tooltip, taskbar previews,
  menus, Quick Settings and the other panels, on every session mode including the greeter.
  Every one of them looks exactly as it does today with Blur UI off: opaque fill, the shadows
  the blur-off state draws, no `chromeos-blur` class. `lib/roundedBlur.js` goes if nothing else
  uses it (`lib/shadeReveal.js`'s `setRoundedBlurClip` calls go with it). The `.chromeos-blur`
  CSS for those surfaces goes from `features/dynamicColor.js` and `stylesheet.css`; the rules
  for the lock rows, bouncer and login stay.
- **Taskbar:** always opaque; the "opaque under a maximized window" suppression has nothing left
  to do and goes.
- **App drawer:** spec 10 Rev 25.
- **Desk overview:** no blurred wallpaper layer; the sharp wallpaper shows, as with Blur UI off
  today. Card fills and chrome unchanged.
- **Lock and login keep blur**, exactly as today: lock curtain, full-screen and card bouncer,
  lock notification rows, login screen. `popup-blur-enabled` (name kept so a stored value
  survives, default true) now governs only those, with Rev 7's off path and the greeter export
  unchanged. `_wantsFeature`'s `popup-blur` special case goes.
- **Prefs:** the row becomes title "Blur", subtitle "The lock and login screens".
- **Probe:** `blur`, `blur-motion`, `blur-perf`, `popup-ink` and every other check of popup blur
  change to: no menu, panel, OSD, banner, taskbar, preview, Quick Insert, Magic Pointer, drawer
  or overview surface ever has a blur effect or `chromeos-blur`, with the key on or off; lock
  and login surfaces follow the key as before. Checks that only existed for popup blur go.

## Rev 9 — blur exactly where the Googlebook blurs (user, 2026-11-10)
"Overview blur: Googlebook has it, so keep it. Basically do BlurUI only where Googlebook did it,
and also match its transparency values." Supersedes Rev 8's desk overview bullet.

Googlebook blurs the lock screen, bouncer and login screen (spec 07) and the overview (30 dp,
sigma 0.57735·30+0.5 = 17.82 = `DESKS_SIGMA`, spec 12). Its standalone power-key menu uses
34 dp blur and a 0.6 dim layer. GNOME's End Session dialog uses a solid surface, like Android's
confirmation dialog.

Quick Settings, the notification overlay, the QS power dropdown, the volume control, launcher
popups, folders, the drawer, the widget picker and the taskbar all use solid surfaces.
- So: the desk overview's blurred wallpaper comes back exactly as before Rev 8 (backdrop layer,
  `DESKS_SIGMA`, opacity ramp with progress, off under power saver or with the Blur switch off).
  Its transparency values are in spec 12. Everything else stays as
  Rev 8. Prefs subtitle: "The lock and login screens and the overview".

## Shadow Rev — multi-surface desktop menu (2026-11-11)

Spec 16's two-card desktop menu keeps a transparent **8 dp** gap between fills, with both
cards' complete `POPUP_SHADOW` layers composited over the wallpaper there. Never clip a
shadow at the edge facing another card: that leaves a pale wallpaper stripe across the
surrounding halo on a light background. Paint both shadows below both opaque fills so one
card's shadow cannot shade the other card. See spec 16's **Shadow Rev** for the cause,
allocation rules and light/dark screenshot pixel checks, including fractional monitor scale
and open/expand motion. The shared renderer and the single outer shadows on desktop item,
grouped, Quick Settings and taskbar menus retain their existing values and behavior.
## Rev 10 — Top bar menus switch only on click (user, 2026-11-11)

When any top bar menu is open, entering another panel button leaves the current menu open.
One primary click or touch closes it and opens the clicked menu. This includes Quick Settings,
the notification bell/calendar, Clipboard, Glint, Stash and third-party indicators, in user,
unlock-dialog and gdm modes. Keyboard Left/Right keeps stock focus navigation.

`PressedPillFeature` uses InjectionManager on the panel manager instance and registered extra
top-bar managers (Stash). Inspection of installed `libshell-51.so` confirms Shell 51's motion
controller calls `_checkHoveredMenu` through an arrow callback; older `_onMenuSourceEnter` is
the fallback. Suppress that entry path and delegate normal `_changeMenu` calls to stock.
For action-only sources, keyboard focus closes the old menu without opening a dummy menu.
A null-stage Clutter event filter picks the panel source on primary press before grab-subtree
dispatch (which bypasses the stage's captured-event signal), switching in one click while the
old popup owns a grab. Activities toggles the overview without opening its dummy menu; other
action-only buttons receive the original press after the old grab closes. Keep the ffd9b9b
showing/hiding cleanup. Restore all methods, filters and registrations
on disable; retained wrappers call stock once the feature is off.

Probe `panelMenuClicks` uses real virtual-pointer hover/click events on the bell (calendar or
a temporary indicator in gdm), a third-party indicator fixture, keyboard Left/Right from the
menu surface (child notification rows have their own Right binding), Activities click/focus
and final modal-count checks. Failures include menu, focus, pointer, dummy-open and grab details.
Included in the full run, shots and dedicated `qs-note` mode.
Runtime validation is pending; no probe was run inside the sandbox.

## Rev 11 — submenus use the inset tray (user, 2026-12-07)

Expanded submenu rows sit in the inset tray defined in spec 16 Rev 17 (rounded translucent
surface under the header, shorter child rows, shared icon column only when a row has an icon).
