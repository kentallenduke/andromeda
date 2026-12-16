# 130 — Icons grow on hover

User (2026-12-13): "Look at the googlebook dump and notice how icons grow when using the pointer to select items, unlike
the current behavior where the button is highlighted. Determine if the grow effect happens on the taskbar and desktop as
well", then "yes, also remove highlight on the taskbar". No key, no settings row: always on.

Replaces the hover and pressed fills in spec 10 (drawer apps, taskbar app icons), spec 24 (window buttons) and
spec 31 (Look; Rev 6's folder hover row, which was never built).

## Source (CL3B.260622.276.R5 launcher)

| Surface | On hover | Code |
|---|---|---|
| Drawer, desktop and open-folder apps | Icon 1.1, no fill | `FastBitmapDrawable.onStateChange` |
| Desktop folders | Circle 1.1, no fill | `PreviewBackground.animateScale` |
| Taskbar apps | Nothing but the tooltip | `BubbleTextView.setIcon`: `hoverScaleEnabledForDisplay = mDisplay != 5` (5 = taskbar) |
| Taskbar All Apps button | Nothing; transparent background | `taskbar_all_apps_button_background_tint` |

A fill on a Googlebook icon means "selected" (`drawWorkspaceItemSelectionHighlight`), never "hovered".

## Part A — Growth (drawer, desktop, open folders)

| State change | Icon scale | Duration | Curve |
|---|---|---|---|
| Hover in or out | 1.1 / 1 | 300 ms | `EMPHASIZED_DECELERATE` (0.05, 0.7, 0.1, 1) |
| Press in (not already grown) | 1.1 | 200 ms | t², exactly `[1/3, 0, 2/3, 1/3]` |
| Release (not hovered) | 1 | 200 ms | 1 − (1 − t)², exactly `[1/3, 2/3, 2/3, 1]` |

- The target is 1.1 while the item has the `hover` **or** `active` style, else 1. A press on a hovered icon changes nothing.
- Only the icon scales, around its center. The label, cell, focus ring, badges outside the icon and neighbors don't move,
  and nothing relayouts.
- It applies to: drawer apps and folders (grid, recent row, open folder); desktop apps, folders, files, directories,
  shortcuts, places and drives; and apps in an open desktop folder.
- Folders scale as one piece, circle and small icons together. The Googlebook scales only the circle; one piece keeps the
  small icons centered and is our choice.
- Not changed: desktop widgets, drawer search result rows (they are list rows and keep their fill), menus, What's New.
- Animations off: the scale changes at once, with no transition. The feedback itself stays.

### Helper
New `lib/iconGrow.js`, one export used by the drawer and the desktop. It takes the item and a way to get the item's
**current** icon (a desktop place swaps `_content._desktopIcon`, `desktop.js:1021`), and returns an object the item keeps.
- It reads `has_style_pseudo_class('hover' / 'active')` on `notify::pseudo-class`. **Not** `notify::hover`:
  `lib/desktopDragSurface.js` sets the `hover` style itself while the `hover` property stays false.
- `notify::pseudo-class` also fires for focus and selected. Start a transition only when the target changes.
- An unmapped item goes to its target without a transition, so a drawer closed while hovered reopens at rest. Follow
  `addPressSquish` (`taskbar.js`) for unmap and destroy safety: no actor work inside the map/unmap dispatch.
  Opening the drawer with nothing hovered queues no work: an idle is only needed when an icon leaves the stage grown.
- It can be held at 1 during a drag, and re-synced afterwards.

### Dragging
- The item's own icon goes to 1 at once at `drag-begin` and stays there until `drag-end`, then follows its style again.
- The drag picture starts at the scale the icon had, so the pick-up doesn't jump:
  - Drawer grid drag: in `getDragActor`'s `notify::mapped` handler, set the sprite to that scale right before the existing
    ease to 1.2. Not earlier: stock DND reads the sprite's scale when the drag starts and would snap back to it.
  - Desktop: the icon inside the drag picture starts at that scale and eases to 1 over 200 ms, `STANDARD`.
  - Files dragged out through the GTK surface (`tote-drag.js`) start at the resting size. A 5 px step isn't worth a size
    handshake and an animation in that process.
- Grabbing the 2 px ring that only exists while grown centers the drawer's drag picture under the pointer, as stock does for
  any press beside the icon. Accepted.
- Folder accept circles, drop snaps and reorder positions come from allocations and must not change.

### Places that measure the icon
`_launchIconRect` and the folder view's `origin` in `desktop.js` use the transformed size, which is now up to 10% larger
while hovered. Both must return the icon's **resting** rect: same center, size at scale 1. Windows, menus and folders close
back into that rect after the pointer has left. The desktop drag surface (`lib/desktopDragSurface.js`)
also uses the resting rect for its input region and `iconSize`, and doesn't watch the icon's scale: following it would
disarm and re-arm the surface on every frame of the growth and lose a drag that starts right after hovering. The drawer's folder dissolve also sets the plate's scale; when it ends the
plate follows the item's style again.

## Part B — Fills

Removed, in `stylesheet.css` and in `dynamicColor.js`, light and dark:
- `.andromeda-drawer-app` `:hover` and `:active`. `:focus` keeps its fill and ring.
- `.andromeda-desktop-item` `:hover` and `:active`. `:selected` keeps its fill, `:focus` its ring.
- `.andromeda-desktop-folder-app` `:hover` only. `:focus` keeps its fill.
- `.andromeda-taskbar-app` `:hover` and `:active`, which also covers window buttons, Trash, the overflow button and the
  apps in the overflow menu.
- `.andromeda-taskbar-window.window-focused` `:hover` and `:active`. Its resting fill stays.
- `.andromeda-taskbar-overflow` `:hover` and `:active`: `-overflow-ring-color` is always the bar's color, since there is no
  fill under the rings to match.

Delete the rules; don't override them with `transparent`. Drop the code and comments that only served them.

Kept on the taskbar: the press squish (0.92), tooltips, window previews, focus ring, drop ring, indicators and dots. Taskbar
icons never grow. The Apps, Phone Link and desk pills keep their own hover colors: they are filled buttons, not icons.

`.andromeda-desktop-item-widget` keeps its surface fill on hover, press and selection.

## Checks
- New `tools/icon-grow-test.js`: each row of the Part A table; press while hovered; focus or selected changes start nothing;
  reversing mid-way; hover style without the hover property; swapped icon; held during a drag; unmapped; destroyed;
  animations off.
- `tools/dynamic-color-test.js`: none of the removed selectors in the generated CSS or `stylesheet.css`, and the kept ones
  still there.
- New probe step `iconHoverGrow` (areas `drawer`, `desktop` and `taskbar`), with a real pointer: a drawer app, a drawer
  folder, a desktop app, a desktop folder and a file settle at 1.1 with a transparent background and an unchanged label box,
  and return to 1; a taskbar app stays at 1 with a transparent background and still shows its tooltip; a hovered drawer that
  closes reopens at rest; opening a desktop folder while hovered starts from the resting rect. No CRITICALs.
- Screenshots at scales 1, 1.667 and 2, light and dark: icon edges at 1.1 are not visibly soft, and nothing is clipped in the
  first and last drawer columns or in an open folder.
- What's New gets one item in the current version.

## To check after signing out and in
Drawer, desktop and folder icons grow under the pointer; the taskbar shows no highlight; dragging a hovered icon doesn't jump.
