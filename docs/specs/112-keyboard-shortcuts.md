# 112 Keyboard shortcuts page

User request (2026-12-06): "Thoughts on having a keyboard helper app to change keyboard shortcuts?"
Agreed on a page in Andromeda's preferences, not a separate app (settings stay in the extension, see
README). Mockups approved as drawn: canvas "Keyboard shortcuts page"
(https://claude.ai/artifact/77A2nfozWGTPSox4eS85J7), 7 boards, light and dark.

Public reference: ChromeOS Key Shortcuts app (customization: edit dialog with a list of shortcuts per
action, add, remove, restore defaults, conflict warning; Chromium `ash/webui/shortcut_customization_ui`).

## What it fixes
- Andromeda's own shortcuts (Glint, Drop-in, Clipboard history, Dictation, desk keys) are only
  editable as typed text (`<Super>c`) in entry rows, and the desk keys not at all.
- GNOME Settings › Keyboard Shortcuts does not list Andromeda's keys.

## Files
- New `lib/shortcutCatalog.js`: pure data and helpers, no `gi://Gtk` import (unit-testable in plain gjs).
- New `prefsShortcuts.js` (top level, beside `prefsPages.js`/`prefsGalaxy.js`): the GTK page and dialogs.
  Add it everywhere `prefsGalaxy.js` is listed (`tools/lint.sh`, packaging/branding/probe file lists).
- `prefsPages.js`: add the page; replace `_shortcut()` entry rows and the Glint `Adw.EntryRow`
  with the new keycap row.
- `lib/settingsIndex.js`: new entries; the four shortcut entries change `kind`.
- New `tools/shortcut-catalog-test.js` (gjs, no display) and the existing prefs tests updated.
- No schema change, no Shell-side change. Andromeda's keybindings already follow their settings live
  (`Main.wm.addKeybinding`), as do GNOME's.

## The page
`Adw.PreferencesPage({name: 'keyboard', title: 'Keyboard', icon_name: 'input-keyboard-symbolic'})`,
added in `createPreferencesPages()` after the Devices page and before Lock & Login.

Groups and rows, in this order. Each row: title, optional subtitle, source `schema key`.
A row whose schema or key is missing on this system (`Gio.SettingsSchemaSource.get_default().lookup(id, true)`,
then `has_key`) is left out; a group left empty is left out.

**Andromeda**
| Title | Subtitle | Source | Editable |
|---|---|---|---|
| Open the app drawer | Press and release | `org.gnome.mutter overlay-key` (s) | no |
| Glint | | `org.gnome.shell.extensions.andromeda magic-pointer-shortcut` | yes |
| Drop-in | | `… quick-insert-shortcut` | yes |
| Clipboard history | | `… clipboard-shortcut` | yes |
| Dictation | Hold to speak | `… rambler-shortcut` | yes |

**Desks**
| Switch to the previous desk | | `… desks-switch-previous` | yes |
|---|---|---|---|
| Switch to the next desk | | `… desks-switch-next` | yes |
| Move window to the previous desk | | `… desks-move-previous` | yes |
| Move window to the next desk | | `… desks-move-next` | yes |
| Show all desks | | `org.gnome.shell.keybindings toggle-overview` | yes |

**Windows**
| Snap left | | `org.gnome.mutter.keybindings toggle-tiled-left` | yes |
|---|---|---|---|
| Snap right | | `org.gnome.mutter.keybindings toggle-tiled-right` | yes |
| Maximize | From a half: its top quarter * | `org.gnome.desktop.wm.keybindings maximize` | yes |
| Restore | From a half: its bottom quarter * | `org.gnome.desktop.wm.keybindings unmaximize` | yes |
| Minimize | | `org.gnome.desktop.wm.keybindings minimize` | yes |
| Close window | | `org.gnome.desktop.wm.keybindings close` | yes |
| Switch apps | | `org.gnome.desktop.wm.keybindings switch-applications` | yes |

\* Subtitle only while Andromeda `window-tiling-quarters` is true (spec 21 Rev 3 step table); it follows
`changed::window-tiling-quarters`.

**Taskbar**
| Open taskbar app 1 to 9 | | `org.gnome.shell.keybindings switch-to-application-1` … `-9` | no |
|---|---|---|---|

Suffix: the first accelerator of `-1`, the dim word `to`, the first accelerator of `-9`. If either is empty: `Off`.

**System**
| Quick Settings | | `org.gnome.shell.keybindings toggle-quick-settings` | yes |
|---|---|---|---|
| Notifications | | `org.gnome.shell.keybindings toggle-message-tray` | yes |
| Lock screen | | `org.gnome.settings-daemon.plugins.media-keys screensaver` | yes |
| Sign out | | `org.gnome.settings-daemon.plugins.media-keys logout` | yes |
| Screenshot | | `org.gnome.shell.keybindings show-screenshot-ui` | yes |
| Screen recording | | `org.gnome.shell.keybindings show-screen-recording-ui` | yes |

**Accessibility**
| Zoom | | `org.gnome.settings-daemon.plugins.media-keys magnifier` | yes |
|---|---|---|---|
| Screen reader | | `org.gnome.settings-daemon.plugins.media-keys screenreader` | yes |

**Custom shortcuts**: one row per GNOME custom shortcut (below), then
`Adw.ButtonRow({title: 'Add custom shortcut', start_icon_name: 'list-add-symbolic'})`.

**Last group** (no title): `Adw.ButtonRow({title: 'Reset all shortcuts'})` with class `destructive-action`.

Keys can be type `as` (a list) or `s` (one accelerator, `''` = none). Read the type from
`settings.get_value(key).get_type_string()`; everything below handles both. An `as` holds at most 4
accelerators from this page, an `s` 1. `'disabled'` and `''` entries count as none.

### Rows
`Adw.ActionRow` with title and subtitle. Editable rows are `activatable` and open the Edit dialog;
read-only rows are not activatable and have no dot.

Suffix: a `Gtk.Box` (spacing 8, valign center) holding, in order:
- the changed dot when any of the row's keys differs from its default
  (`settings.get_user_value(key)` not null and not `equal()` to `get_default_value(key)`):
  `Gtk.Box` with class `andromeda-shortcut-changed`, tooltip `Changed`, valign center;
- one `Adw.ShortcutLabel({accelerator})` per accelerator, with a dim label `or` (classes `dim-label`,
  `andromeda-shortcut-or`) between two;
- or, with none, a dim label `Off`.

`overlay-key` is a key name, not an accelerator: for `Super`, `Super_L` or `Super_R` show one keycap
reading `Super` (an `Adw.ShortcutLabel` for `<Super>a` with its last keycap child hidden, or a label with
class `keycap` inside a box that matches libadwaita's keycap style; whichever renders as a keycap); any
other value shows `Gtk.accelerator_get_label` of it parsed as a key, empty shows `Off`.

Rows update live on `changed::<key>` of every key they show; handlers are disconnected when the row is
destroyed.

CSS (one provider per prefs process, like `ensureTagStyle()`):
```css
.andromeda-shortcut-changed { min-width: 8px; min-height: 8px; border-radius: 4px; background: var(--accent-bg-color); }
.andromeda-shortcut-or { font-size: 0.9em; }
row.andromeda-shortcut-recording { outline: 2px solid var(--accent-color); outline-offset: -2px; border-radius: 12px; }
.andromeda-shortcut-warning { color: var(--warning-color); }
```

## Edit shortcut dialog
`Adw.Dialog({title: 'Edit shortcut', content_width: 420})`, child an `Adw.ToolbarView` with an
`Adw.HeaderBar` (default close button). Body: vertical `Gtk.Box`, spacing 18, margins 24 start/end/bottom:
1. `Gtk.Label` with the row title, class `title-2`, xalign 0.
2. `Gtk.Label` with the key's schema summary (`settings_schema.get_key(key).get_summary()`), class
   `dim-label`, xalign 0, wrap. Left out if empty.
3. `Gtk.ListBox`, class `boxed-list`, selection none:
   - one row per accelerator: `Adw.ActionRow` with prefix `Adw.ShortcutLabel` (valign center), suffix a
     flat `Gtk.Button` `user-trash-symbolic`, tooltip `Remove`, accessible label `Remove <label>`
     (`<label>` = `Gtk.accelerator_get_label`). Remove writes the key without it at once.
   - `Adw.ButtonRow({title: 'Add shortcut', start_icon_name: 'list-add-symbolic'})`, hidden while
     recording and when the key is full (4 for `as`, 1 for `s`).
   - while recording, the recording row (below) in its place.
4. The conflict warning when there is one (below).
5. Footer `Gtk.Box` (spacing 12): `Reset to default` flat button at the start (insensitive while the key
   equals its default; `settings.reset(key)`), a hexpand spacer, then at the end either `Done`
   (classes `pill`, `suggested-action`; closes the dialog) or, during a conflict, `Cancel` and `Replace`
   (`pill`, `suggested-action`).

The dialog follows `changed::<key>` while open and disconnects on `closed`.

### Recording
Starts from Add shortcut. The recording row is an `Adw.ActionRow` with class
`andromeda-shortcut-recording`, prefix `Gtk.Image` `input-keyboard-symbolic`, title
`Press a new shortcut`, subtitle `Hold Super, Ctrl, Alt or Shift and press a key. Esc cancels.`

- On start, call `inhibit_system_shortcuts(null)` on the dialog's root surface
  (`this.get_root().get_surface()`), so Super combos reach the dialog instead of the Shell. Call
  `restore_system_shortcuts()` when recording ends for any reason (saved, cancelled, dialog closed,
  conflict replaced or cancelled). The Shell asks once ("Allow … to inhibit shortcuts?"); that is
  expected. If the user denies it, recording still works for keys the Shell does not take.
- A `Gtk.EventControllerKey` on the dialog, `propagation_phase` CAPTURE, active only while recording;
  `key-pressed` returns true for every key it handles.
- Ignore presses whose event `is_modifier()`.
- Plain `Escape` (no modifiers) cancels recording.
- Normalize: `mods = state & (SHIFT | CONTROL | ALT | SUPER)` (drop Meta, Hyper, Lock); keyval = the
  key's level-0 symbol, `display.translate_key(keycode, 0, event.get_layout())`, then
  `Gdk.keyval_to_lower`, so Shift+[ records `<Shift>bracketleft`, not `braceleft`. Accelerator string:
  `Gtk.accelerator_name(keyval, mods)`.
- Valid when `mods` has CONTROL, ALT or SUPER, or the keyval is F1–F24, `Print`, `Pause`,
  `Scroll_Lock`, or its name starts with `XF86`. Otherwise the subtitle becomes
  `Add Super, Ctrl or Alt to this key.` and recording continues.
- Already one of this key's accelerators: recording ends with no write.
- No conflict: append it (`as`) or set it (`s`), recording ends.
- Conflict: the recording row shows the pressed `Adw.ShortcutLabel` in place of the icon and texts; the
  warning appears: a `Gtk.Box` (spacing 12) with `dialog-warning-symbolic` (class
  `andromeda-shortcut-warning`, valign start) and a wrapping label
  `<label> is used by “<owner>”. Replace it, or press a different shortcut.` Recording continues: a
  new press is evaluated again. `Replace` removes the accelerator from the owner (`as`: filter it out;
  `s`: `''`; custom: `binding` `''`) and adds it here, then recording ends. `Cancel` or Esc ends with
  no write.

### Conflicts
`findConflict(accelerator, sources, self)` in `lib/shortcutCatalog.js`, with the parse function passed
in (`Gtk.accelerator_parse` in prefs, a fake in tests). Compare `(keyval_to_lower(keyval), mods &
(SHIFT|CONTROL|ALT|SUPER))`; skip entries that fail to parse, `''` and `'disabled'`.
Sources, all read when the check runs:
- every row of this page except `self`;
- every other `as`/`s` key in `org.gnome.desktop.wm.keybindings`, `org.gnome.mutter.keybindings`,
  `org.gnome.mutter.wayland.keybindings`, `org.gnome.shell.keybindings`,
  `org.gnome.settings-daemon.plugins.media-keys` (except the `custom-keybindings` list), and the four
  Andromeda shortcut keys and desk keys;
- every custom shortcut's `binding`.
Owner name: the page row title when the key has a row, the custom shortcut's name, else the key's schema
summary, else the key name.

## Custom shortcuts
GNOME's own storage, so they also show in GNOME Settings: the list
`org.gnome.settings-daemon.plugins.media-keys custom-keybindings` (`as` of paths) and, per path, relocatable
schema `org.gnome.settings-daemon.plugins.media-keys.custom-keybinding` with keys `name`, `command`,
`binding` (s).

- Row: title `name` (empty: `Custom shortcut`), suffix as above from `binding`, no changed dot; activates
  the custom dialog in edit mode. Rows rebuild on `changed::custom-keybindings` and update on each
  path's `changed`.
- Custom dialog: `Adw.Dialog` content_width 420, `Adw.ToolbarView` with an `Adw.HeaderBar` that hides
  the title buttons, `Cancel` packed at the start and the confirm button at the end (class
  `suggested-action`; `Add` when adding, `Save` when editing; insensitive until Name and Command are
  non-empty after trim). Title `Add custom shortcut` / `Edit custom shortcut`. Content: an
  `Adw.PreferencesPage` with one group: `Adw.EntryRow` `Name`, `Adw.EntryRow` `Command`, and an
  activatable `Adw.ActionRow` `Shortcut` whose suffix shows the keycaps or `Off`. Activating it records
  exactly as above (the Shortcut row takes the recording class and texts); its conflict warning and
  `Replace`/`Cancel` buttons go in a box below the group. In edit mode a second group holds
  `Adw.ButtonRow({title: 'Remove shortcut'})` with class `destructive-action`: it removes the path
  from the list and resets the path's three keys.
- Nothing is written until Add/Save (except a confirmed Replace, which writes the owner then). Add picks
  the first `/org/gnome/settings-daemon/plugins/media-keys/custom-keybindings/custom<N>/` (N = 0, 1, …)
  not in the list, writes `name`, `command`, `binding`, then appends the path.

## Reset all shortcuts
`Adw.AlertDialog` heading `Reset all shortcuts?`, body
`Every shortcut on this page goes back to its default. Custom shortcuts stay.`, responses `cancel`
`Cancel` and `reset` `Reset` (`DESTRUCTIVE`), default and close response `cancel`. Reset calls
`settings.reset(key)` for every editable row's key. Read-only rows and custom shortcuts are untouched.

## Shortcut rows on other pages
`_shortcut(settings, key, title)` and the Glint `Keyboard shortcut` `Adw.EntryRow` become the same
editable keycap row (same title, same `name` where one is set, e.g. `dictation-shortcut`), opening the
same Edit dialog for that key. The Glint row's apply/changed handling goes.

## Search
`lib/settingsIndex.js`:
- `clipboard-shortcut`, `drop-in-shortcuts` and the dictation and Glint shortcut entries (whatever their
  current ids are): `kind: 'action'` (no longer `entry`), titles unchanged.
- New, `page: 'keyboard'`, `pageTitle: 'Keyboard'`, `kind: 'action'`:
  - `keyboard-shortcuts`, title `Keyboard shortcuts`, subtitle `Change shortcuts for Andromeda and GNOME`,
    keywords `['keys', 'hotkeys', 'keybindings', 'shortcut', 'keyboard']`; its row is the Andromeda
    group's first row.
  - `custom-shortcuts`, title `Add custom shortcut`, subtitle `Run a command with a shortcut`,
    keywords `['command', 'launch', 'hotkey', 'keybinding']`; its row is the Add custom shortcut row.
  Set each focused row's `name` to the entry id, as other rows do, so drawer search opens on it.

## Rules
- `prefsShortcuts.js` and `lib/shortcutCatalog.js` never import St, Clutter, Meta or Shell modules.
- GTK4: `map` signal, not `notify::mapped`; Adw.Dialog cleanup on `closed`.
- Every `Gio.Settings` signal connected by a row or dialog is disconnected on destroy/closed; recording
  always restores system shortcuts.
- American English. All strings exactly as written here.

## Tests
- `tools/shortcut-catalog-test.js`: catalog shape (unique titles, editable flags), `findConflict` with a
  fake parse (same key different case, `<Primary>` vs `<Control>`, Meta dropped, `disabled` skipped,
  self skipped, custom owner name, summary fallback), recording validity (`<Shift>a` invalid, `F5`
  valid, `XF86AudioPlay` valid, `<Super>v` valid), full-key limits (4 / 1), custom path picking
  (`custom0` taken → `custom1`).
- Existing prefs tests (`settings-index-test`, others building `PreferencesPages` with doubles) pass with
  the new page and rows; add the doubles they need.
- `tools/run-unit-tests.sh && tools/lint.sh` pass.
- Visual check (manager): nested shell or the real prefs window, light and dark, compared with the mockup
  boards; no probe step (prefs run outside the Shell).

## Review fixes (2026-12-06, before merge)
From the visual check, `tools/review.sh` and spec-checker. These override the sections above where they differ.

1. **Super keycap.** The overlay-key row shows `Adw.ShortcutLabel({accelerator: '<Super>'})` (modifier-only),
   not a `<Super>a` label with a child hidden (that hid both keycaps: the row showed nothing).
2. **Every owner.** `findConflict` returns all owners of the accelerator, not the first. Message with one
   owner: as above. With several: `<label> is used by “A” and “B”. Replace them, or press a different shortcut.`
   (three or more: `“A”, “B” and “C”`). Replace clears it from every owner, re-checking all of them first
   as it does now for one.
3. **Read-only owners.** An owner whose key belongs to a read-only row (`overlay-key`,
   `switch-to-application-1` … `-9`) or is not writable (`is_writable` false) cannot be replaced. If any
   owner is like that: message `<label> is used by “<that owner>”, which can't be changed here. Press a
   different shortcut.`, `Replace` hidden, `Cancel` shown. Conflict detection still includes them.
4. **Keyboard access during a conflict.** While the warning shows, plain `Tab`, `ISO_Left_Tab` (Shift+Tab),
   `Return`, `KP_Enter` and `space` (no Control/Alt/Super) are not consumed, so focus can reach and activate
   `Cancel`/`Replace`. All other keys are still recorded.
5. **Unusable keys.** After `Gtk.accelerator_name(keyval, mods)`, parse it back with
   `Gtk.accelerator_parse`; if that fails or gives a different keyval or mods, the subtitle becomes
   `This key can't be used for a shortcut.` and recording continues (no write). (Some XF86 keys serialize as
   `0x1008ff07`, which Mutter reads as a keycode.)
6. **Custom save writes only edited fields.** The custom dialog writes `name`, `command`, `binding` only if
   the user changed that field in this dialog; a changed binding is conflict-checked again at Save (if it
   now conflicts, the warning shows and nothing is written).
7. **Row names.** The shortcut rows on other pages get their search ids as `name`: `clipboard-shortcut`,
   `drop-in-shortcuts`, `dictation-shortcut`, `glint-shortcut`.
8. **Cancel** in the conflict footer gets class `pill`, like `Replace`.
