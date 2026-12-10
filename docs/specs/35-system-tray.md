# 35 — System tray

Status: implemented; static validation complete, runtime validation pending. Screenshots belong to Claude;
this worktree cannot run a nested shell or the probe. No commit is made here.

## Behavior

Add a user-session-only `SystemTrayFeature` (`features/systemTray.js`), gated by
`system-tray-enabled` (boolean, true). Top Bar → Bar has one switch, “System tray”,
“Show icons from apps that use the legacy tray”. Hide and tear down on lock and GDM.
Metadata keeps the extension's existing UUID, supported Shell versions and schema.

A compact chevron sits immediately left of AXB35 Power, clipboard, Magic Pointer, notifications and Quick
Settings, right of the stock keyboard indicator (spec 06 Rev 2026-12-09). It disappears without non-Passive items. Use
andromeda-expand-more-symbolic at the shared system-status-icon size, rotating 180° over
150 ms through motion.js STANDARD. Inherit the compact neighbors' ink, opacity, button
padding and hover pill. Center the icon square within the full-height PanelMenu child;
no attention dot (removed at the user's request, see Rev note at the end). Normal PanelMenu handling applies.

The opaque surfaceContainer popup has radius 24, the shared soft shadow, and a grid of
four 40 dp circular targets per row with 20 dp color icons. Hover/press use 8%/12%
state layers; focus is visible. Accessible names and delayed Andromeda-style tooltips
use Title, ToolTip title, then Id. Arrows move in the grid; Enter activates;
Shift+F10/Menu opens the app menu; Escape closes. Order is ApplicationStatus,
Communications, SystemServices, Hardware, then unknown categories; registration order
is stable within each category.

Item menus replace the grid **inside the same anchored tray popup**, with a Back row.
This avoids overlapping grabs and keeps the chevron open and the item context clear.
Nested dbusmenu submenus expand inline. Labels (mnemonics removed), visibility,
sensitivity, separators, check/radio ornaments and supplied icons are supported.
Escape closes the whole popup. Returning restores focus to the item.

## Protocol and lifetime

Own org.kde.StatusNotifierWatcher with Gio bus ownership flags NONE: never replace
another owner. Export /StatusNotifierWatcher with RegisterStatusNotifierItem/Host,
RegisteredStatusNotifierItems, IsStatusNotifierHostRegistered=true, ProtocolVersion=0
and registration/removal/host signals. Accept service names (default
/StatusNotifierItem) and paths relative to the caller's unique name. Watch every
registered bus name for owner loss/replacement. Duplicate registrations are harmless.
If another watcher owns the name, attach as its host, seed from its list and follow
signals/property changes; tolerate owner turnover. Release exports, names, watches,
signals, sources, cancellables and actors on disable, including pending async work.

Read SNI properties asynchronously and coalesce NewIcon, NewAttentionIcon, NewOverlayIcon,
NewStatus, NewTitle, NewToolTip, NewMenu and PropertiesChanged. Handle Id/Title/Category/
Status, normal/attention/overlay names and pixmaps, IconThemePath, ToolTip, ItemIsMenu
and Menu. Resolve app icons through St.IconTheme and Gio.FileIcon, never the Material
remapper. A private icon theme search path prevents one app changing another's lookup.
Prefer a valid named icon, then closest-size pixmap. Convert network-order ARGB bytes
to RGBA and upload directly with St.ImageContent, with bounded dimensions/byte counts.

Left click calls Activate(x,y), falling back to menu on UnknownMethod/NotSupported.
ItemIsMenu and right click use dbusmenu, or ContextMenu(x,y) without an exported menu.
Middle click calls SecondaryActivate; wheel/smooth scroll calls Scroll(delta,orientation).
Use stage coordinates (rounded integers), including for keyboard activation.

com.canonical.dbusmenu uses GetLayout, AboutToShow, Event(clicked), LayoutUpdated and
ItemsPropertiesUpdated. Coalesce updates, refresh before showing, and call AboutToShow
for opening submenus. Reject stale replies after close, item removal or disable.

## API findings (GNOME Shell 51)

- [St.IconTheme](https://gnome.pages.gitlab.gnome.org/gnome-shell/st/class.IconTheme.html)
  is Gtk-free and has per-instance search paths. lookup_icon_for_scale returns IconInfo;
  get_filename allows Gio.FileIcon loading without GdkPixbuf or a global theme mutation.
- Installed Shell 51 uses the Cogl-context form of St.ImageContent.set_data, already
  used in this repository's clipboard and iconPlate helpers.
- [KDE's SNI interface](https://raw.githubusercontent.com/KDE/kstatusnotifieritem/master/src/org.kde.StatusNotifierItem.xml)
  defines a(iiay) pixmaps, (sa(iiay)ss) ToolTip and the interaction methods/signals.
  [Watcher XML](https://raw.githubusercontent.com/KDE/kstatusnotifieritem/master/src/org.kde.StatusNotifierWatcher.xml)
  confirms its properties, methods and signals.
- [Canonical's dbusmenu interface](https://raw.githubusercontent.com/gnustep/libs-dbuskit/master/Bundles/DBusMenu/com.canonical.dbusmenu.xml)
  specifies layout trees, PNG icon-data, mnemonic escaping, toggle defaults and update signals.
- [Shell.TrayManager](https://gnome.pages.gitlab.gnome.org/gnome-shell/shell/class.TrayManager.html)
  still exists. Its [implementation](https://raw.githubusercontent.com/GNOME/gnome-shell/main/src/shell-tray-manager.c)
  manages a theme widget and listens for X11 display setup/closing, so Xwayland is
  required. This task cannot validate XEmbed operation; the supplied nested/probe
  launchers explicitly disable X11. XEmbed-only apps are therefore outside the tested
  support of this feature and are skipped; SNI/AppIndicator is the supported path.

## Fixtures and acceptance

`gjs -m tools/tray-samples.js` exports five independent SNI bus connections and dbusmenus:
Telegram (pixmap/unread badge), Signal (bundled theme path), Steam (system IconName,
ItemIsMenu), Syncthing (NeedsAttention), Discord (Passive, Active after 10 s). Each
menu contains actions, separator, toggle, radio pair, disabled item, submenu and Quit.
Log all calls; watch the watcher and register again after it returns. Fixtures provide
an optional `--log FILE` JSON call log and `/AndromedaSample` control interface for the probe.
`--only NAME` creates one independent sample process, allowing real process termination
to test unregister. `--validate` checks all fixture variants without connecting to a bus.

`tools/nested.sh --tray-samples` launches samples after the private Shell bus becomes
ready and stops them with the shell. `systemTray` is a normal probe step and
`PROBE_MODE=system-tray` runs it alone. Check initial four-item order, Passive hiding,
attention dot, uploaded pixmap and named textures, Activate coordinates, secondary,
scroll, menu types/activation/live changes, unregister, watcher ownership/release and
re-registration after disable/enable. Capture closed, grid and menu in light and dark.
No JS ERROR/CRITICAL is acceptable. Existing-watcher coexistence must not steal its name.
Menu requests explicitly reopen the tray, cancel deferred grid resets and replace any
previous app menu, including a menu still loading. The probe covers keyboard-to-pointer
handoff, repeated requests and requests during/after close. Pointer clicks wait for allocated,
stable bounds and verify the picked actor. Failed waits include the active app, menu rows,
pending reset, pointer target and recent sample calls; missing menus skip dependent row checks
so `PROBE_CONTINUE=1` still reaches the six screenshots.

The pointer warms up twice at the desktop center before hiding overview and waiting for
its grab to release. Geometry checks stop before the parentless stage (whose
`has_allocation()` is always false), retain stale-ancestor checks, and require the actual
pointer position to reach the picked target before clicking. `PROBE_SCALE` applies and
restores the monitor scale for this step. Both light and dark bar ink classes are tested
explicitly, since bar ink follows wallpaper brightness independently of popup color scheme.
Compare chevron size, ink, opacity, centering, button size/padding, hover pill and attention-dot
placement against the compact neighbors; save `tray-hover-light.png` and
`tray-hover-dark.png` alongside the six closed/grid/menu screenshots.

Claude commands (run outside the sandbox):

```sh
PROBE_MODE=system-tray MONITOR=2560x1600 PROBE_SCALE=1.667 PROBE_CONTINUE=1 tools/probe/runprobe.sh /tmp/andromeda-system-tray
tools/nested.sh --plain --light --tray-samples
tools/nested.sh --plain --dark --tray-samples
tools/nested.sh --plain --probe system-tray --probe-out /tmp/andromeda-tray-gpu
```

Static checks: `tools/lint.sh`, `python3 tools/check-imports.py`,
`glib-compile-schemas --strict --dry-run schemas/`, and shell syntax checks.

Validation in this worktree: imports, schemas, shell syntax and fixture protocol variants
pass. The default lint invocation could not resolve registry.npmjs.org; the same pinned
ESLint 9.17.0 passes using an existing offline cache:

```sh
npm_config_cache=/tmp/andromeda-icons-npm.IWZ1Vj npm_config_offline=true tools/lint.sh
gjs -m tools/tray-samples.js --validate
gjs -m tools/system-tray-test.js
```

Installed St 51 introspection confirms the icon lookup methods/flags and TrayManager.
A GSETTINGS_BACKEND=memory lookup resolves the bundled Signal SVG and the system-theme
Steam/Syncthing/Discord icons without loading a Shell. Runtime interaction, lifecycle,
texture painting and the six screenshots remain for Claude's commands above.
The regression test passes 81 checks without a display or bus, including menu replacement
and close/reopen paths, pointer warm-up, parentless-stage and stale-ancestor allocation,
refusal to click when a pointer stalls, and failed-menu runs that reach all six base
screenshot calls and clean up. A direct
`dbus-run-session -- true` check still fails in this sandbox: binding its socket is not permitted.

## Rev: no attention dot (2026-11-12)

The user found the accent dot on the chevron button ugly. It is gone: NeedsAttention items
still show in the grid, but the button shows only the chevron and its accessible name is
always "System tray".

## Rev: chevron turns when opening too (2026-11-12)

User: "the arrow animates when closing the tray but not the inverse". The overnight screenshot
review (cd631037) had snapped the chevron to 180° on open so the first frame showed the final
state. The chevron now eases 150 ms STANDARD both ways, as Behavior says; the instant chip
style (`transition-duration: 0ms` while open) stays.

## Rev — submenus use the inset tray (user, 2026-12-07)

Expanded submenu rows sit in the inset tray defined in spec 16 Rev 17 (rounded translucent
surface under the header, shorter child rows, shared icon column only when a row has an icon).
