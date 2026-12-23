# 113 Tips app and contextual nudges

User request (2026-12-06): "Thoughts on creating a guided tutorial or a help app, similar to ChromeOS/Googlebook?"
User choices (same day): **Tips is its own app** in the app drawer, **contextual nudges: yes**, **Welcome Tour: no**
(don't build a spotlight tour). Target: 1.0 Beta 6.
Mockups: canvas "Andromeda Tips app + nudges" (https://claude.ai/artifact/NMi6fNfg6K3JpsYDAtFnQ2): home, tip detail,
What's new, Keyboard shortcuts, nudges, app icon; light and dark. The Tips boards are snapshots of a real GTK
prototype; its source is reproduced as the values below.

Public references: ChromeOS Explore app (Welcome, What's new) and its contextual nudges (e.g. the clipboard history
nudge, Chromium `ash/clipboard/clipboard_nudge*`); Googlebook's DesktopTips app (welcome banner "Get to know your
device with these tips and tricks", tip carousel with Previous tip / Next tip, "More tips").

Not in scope: help articles (GNOME Help covers the system), a spotlight tour, downloading tips from a server.

## Parts and commits
One commit per part, in order, on branch `113-tips`:
1. **Part A** catalog, usage tracking, settings keys, the shell D-Bus object, the desktop entry and icon.
2. **Part B** the Tips app (GTK 4 / libadwaita): Home, Tip detail, What's new, Keyboard shortcuts.
3. **Part C** contextual nudges (shared nudge card, three nudges).

Part B's Keyboard shortcuts page needs `lib/shortcutCatalog.js` from spec 112. If 112 is not on master when Part B
starts, build the other three pages first and add that page in a follow-up commit after rebasing.
The `dictation` tip uses scene `dictation` from spec 29 Rev 14 (on master since a624b96d).

## Part A: data, keys, D-Bus, launcher

### Settings keys (`schemas/org.gnome.shell.extensions.andromeda.gschema.xml`)
- `tips-used` (`as`, default `[]`): ids of tips whose feature the user has used. Written only by the shell
  (`lib/tipsUsage.js`), read by the Tips app.
- `tips-nudges` (`b`, default `true`): "Show tips while I work". A prefs row (see below) and the switch in Tips' menu.
- `tips-nudge-state` (`s`, default `'{}'`): JSON `{"<nudgeId>": {"shown": <int>}, "day": "<YYYY-MM-DD>"}` (`day` = the local date
  the last nudge showed; bad JSON reads as `{}`).
  Shell-only.
- `tips-seen-version` (`s`, default `''`): the newest What's new version the user has opened in Tips. Written by the app.

Prefs row: in the page that holds the general desktop options (where Andromeda's own behaviors are listed; match the
neighbors), an `Adw.SwitchRow` "Show tips while I work", subtitle "Short hints when a shortcut could help", bound to
`tips-nudges`. Add its `lib/settingsIndex.js` entry so it is findable (spec 65).

### `lib/tipsCatalog.js` (pure data, no `gi://Gtk`, no St; unit-testable in plain gjs)
`export const TIPS` is an ordered array. Each entry:
`{id, title, summary, body, steps: [{text, shortcut?}], scene?, icon, shortcut?, featureKey?, tryIt?, prefsPage?, newIn?}`
- `scene`: a key of `setup/illustrations.js` `ILLUSTRATIONS` (`glint`, `quickShare`, `phone`, `webSuggestions`, and `dictation` from spec 29 Rev 14);
  tips without a scene have no art (icon only, see Part B).
- `icon`: an `icons/*.svg` symbolic file name.
- `shortcut`: `{schema, key}` of a `SHORTCUT_GROUPS` row in `lib/shortcutCatalog.js` (112), using its exported schema
  constants; the app shows that key's live value. Used: glint `ANDROMEDA`/`magic-pointer-shortcut`, clipboard
  `clipboard-shortcut`, drop-in `quick-insert-shortcut`, dictation `rambler-shortcut`, desks `desks-switch-next`,
  keyboard-quarters the Windows group's `toggle-tiled-left` row.
- `featureKey`: a boolean settings key, or an array of them that must all be true (web-suggestions:
  `['app-drawer-enabled', 'drawer-web-suggestions']`; desks: `'desks-enabled'`); while one is `false` the tip is hidden everywhere (Home, search, Next/Previous,
  nudges). Use the existing feature toggles; leave it out for always-on features. Exception: `dictation` has no
  `featureKey`. It stays visible while `rambler-enabled` is off, because the tip is how people find this opt-in
  feature (spec 103 Rev 3).
- `tryIt`: an action id the shell's `TryIt` understands (list below); leave it out when there is nothing to start.
- `newIn`: the What's new version that introduced it (shows the "New" badge while that version is the newest and
  `tips-seen-version` is older).

Exact entries, in this order (Home shows the first four as "Get started" cards, the rest under "More tips"):

| id | title | summary (cards and rows) | scene | icon | shortcut | tryIt |
|---|---|---|---|---|---|---|
| `glint` | Glint | Wiggle the pointer over anything to ask about it, or act on text, links and images. | glint | magic-pointer-symbolic | Super+G | `glint` |
| `swoop-share` | Swoop Share | Send files to Android phones, Windows PCs and iPhones nearby. | quickShare | andromeda-quick-share-symbolic | — | `swoop-share` |
| `phone-link` | Phone Link | See your phone's battery, notifications and files from the taskbar. | phone | phone-symbolic | — | `phone-link` |
| `web-suggestions` | Web suggestions | Get suggestions from your search engine as you type in the app drawer. | webSuggestions | system-search-symbolic | — | `drawer` |
| `keyboard-quarters` | Snap windows to quarters | Super+arrows fill a half, then a quarter | — | andromeda-tile-top-left-symbolic | Super+Left | — |
| `clipboard` | Clipboard history | Everything you copied, at the pointer | — | andromeda-paste-symbolic | Super+C | `clipboard` |
| `desks` | Desks | Keep each task on its own desk | — | desk-switcher-symbolic | Ctrl+Super+] | `desk-menu` |
| `drop-in` | Drop-in | Emoji, symbols and more in any text field | — | andromeda-keyboard-symbolic | Super+Q | — |
| `dictation` | Dictation | Talk instead of typing: clean text is typed in | dictation | andromeda-microphone-symbolic | Super+D | — |

Bodies and steps (detail page):
- glint: body = setup's Glint text ("Wiggle the pointer over anything on screen to ask an assistant about it, or act
  on text, links and images."). Steps: 1 "Wiggle the pointer over a photo, a paragraph or a link. Or press the
  shortcut." (Super+G); 2 "Glint outlines what is under the pointer. Click to pick it."; 3 "Choose a suggestion, or
  type your own question." While Shake to find your pointer (spec 104) is on, step 1 reads "Press the shortcut to
  start Glint." (wiggle is off then).
- swoop-share: body = setup's text ("Works with Quick Share on Android phones and Windows PCs, and with LocalSend on
  iPhone."). Steps: 1 "Right-click a file in Files and choose Send with Swoop Share."; 2 "Pick a nearby device." Check
  step 1 against spec 59's real share entries and use their exact wording.
- phone-link: body = setup's text. Steps: 1 "Open Phone Link in Quick Settings and scan the code with your phone." (the QR lives in
  `features/qsDetails.js`); 2
  "Your phone's battery and notifications show up in the top bar." Check against spec 39/60.
- web-suggestions: body = setup's text. Steps: 1 "Open the app drawer and start typing."; 2 "Suggestions from your
  search engine show under your apps."
- keyboard-quarters: body "Put windows side by side without dragging." Steps: 1 "Press
  Super+Left or Super+Right to fill half the screen."; 2 "From a half, Super+Up or Super+Down makes it a quarter.";
  3 "Super+Up on a top quarter maximizes it."
- clipboard: body "Everything you copy is kept, so you can paste something from earlier." Steps: 1 "Press Super+C
  where you want to paste." (Super+C); 2 "Pick an item. Pin the ones you use often."
- desks: body "Keep each task on its own desk, with its own windows." Steps: 1 "Click the desk name in the top bar
  and choose New desk."; 2 "Ctrl+Super+[ and ] move between desks." 3 "Shift+Super+[ and ] take the window along."
- drop-in: body "Insert emoji, symbols, math and more into any text field." Step: 1 "Press Super+Q in a text field and
  search." (Super+Q)
- dictation (`prefsPage: 'top-bar'`, so the detail has a "Dictation settings" button that
  opens prefs at the Dictation row): body "Talk the way you talk, and clean text is typed into the focused field. It
  all runs on this computer." Steps: 1 "Click in a text field."; 2 "Hold Super+D and talk, then let go." (Super+D);
  3 "Or pick Dictate in Drop-in, talk, and press Enter." (Super+Q).
  - While `rambler-enabled` is off: an `Experimental` pill (`.tips-new` style, the word Experimental) after the
    title; the body gets a second sentence, "It's Experimental and off until you turn it on in Settings."; the
    settings button becomes `pill suggested-action` with the label "Turn on in Settings".
  - The app never writes `rambler-enabled` itself: turning it on starts a 320 MB download, and that switch lives in
    Settings.

Any feature that turns out to behave differently from these sentences: fix the sentence to the code, never the code.

### `lib/whatsNew.js` (pure data)
`export const RELEASES = [{version, date, items: [{title, subtitle, icon, tip?}]}]`, newest first. Each release bump
(spec 37) adds its entry from now on and drops the oldest, so the list holds at most 4 (see "What's New keeps the
last three updates" below). Initial content:
- `1.0 Beta 6`, date of the release bump: "Snap windows to quarters from the keyboard" / "Super+Left or Right fills a
  half; Super+Up or Down from there makes it a quarter" (tip `keyboard-quarters`); "Top bar tooltips match the
  taskbar" / "Light tooltips in light mode, dark in dark mode"; "Uninstall shows its progress" / "A window with a
  progress meter while Andromeda removes itself"; "Dictation, now in setup" / "Talk instead of typing: hold Super+D
  or pick Dictate in Drop-in. Experimental, and it all runs on this computer" (tip `dictation`, icon
  `andromeda-microphone-symbolic`); "Tips" / "This app, with tips for Andromeda's features"; add the
  other user-visible Beta 6 merges (setup illustrations 29 Rev 13, 112 keyboard shortcuts page, anything else merged
  before the bump) in the same style.
- `1.0 Beta 5.0.3` (December 6, 2026): "The installer ends by asking you to log out".
- `1.0 Beta 5.0.2` (December 5, 2026): "The taskbar right-click menu grows to fit its longest item"; "App drawer:
  “Your own order” explains how to start one".

### `lib/tipsUsage.js` (shell side)
`markUsed(settings, id)`: if `id` is not in `tips-used`, append it (one write; never rewrite an unchanged list). Called
once at each usage moment listed under "Hooks". Also the nudge "stop once used" rule reads this list.

### Shell D-Bus object (`features/tips.js`, user session only)
Export interface `org.gnome.Shell.Extensions.Andromeda.Tips` at `/org/gnome/Shell/Extensions/Andromeda/Tips` on
`Gio.DBus.session` (the Shell's own connection, bus name `org.gnome.Shell`; no `own_name`), exactly as
`features/updater.js` exports RunningBuild (`Gio.DBusExportedObject.wrapJSObject`, XML and constants beside
`lib/updateSession.js`'s). Methods:
- `TryIt(s action)` → `b`: `glint`, `clipboard`, `desk-menu`, `drawer`, `swoop-share`, `phone-link`. Each runs the same code
  path as the feature's own keybinding or button (Hooks). Unknown or currently disabled → no-op, returns `false`;
  otherwise the result of the feature's `openForTips()`: `true` only when the target is open after the call
  (already open counts). The Tips window stays where it is; Glint and the clipboard popup open at the pointer as usual.
- `OpenPrefs(s page)`: opens Andromeda preferences at that page: set `prefs-initial-page` to `''` and then to the
  page, so an open prefs window navigates even when the key already held that page; then `openPreferences()`.
Unexported in disable(). Not on the lock or login screen.

### Launcher, icon, uninstall
- `org.gnome.Andromeda.Tips.desktop` in `${GLib.get_user_data_dir()}/applications`, written and kept current the same
  way as `org.gnome.Andromeda.Settings.desktop` (`lib/settingsDesktopEntry.js` `ensureSettingsDesktopEntry`, called
  from `AppDrawerFeature.enable()`; add `ensureTipsDesktopEntry` beside it, same private `ensureDesktopEntry`):
  `Name=Tips`, `Comment=Get to know Andromeda with tips and tricks`, `Exec=gjs -m <extensionPath>/tips/main.js`,
  `TryExec=gjs`, `Icon=<path of the tinted andromeda-app-tips.svg>`, `Categories=GNOME;GTK;Core;Documentation;`,
  `StartupWMClass=org.gnome.Andromeda.Tips`.
- `icons/andromeda-app-tips.svg` (committed; user pick 2026-12-06: lightbulb with the spark filament, color option 3
  "hybrid"): glass and base use the family colors (`#3186FF`→`#7473FE` diagonal, `#9DD2FF`, `#2C3796`), which the
  apps tint maps to the wallpaper; the spark (`#FFD54F`, core `#FFF8E1`), its glow and the white gloss are fixed, so
  the bulb always looks lit. Add it to `lib/appColorIcons.js`'s tinted
  icons and tint it exactly as the ABOUT icon is (the `tint?.(stock)` branch; Settings stays stock), and give it an `lib/appIconOverrides.js` entry like Andromeda Settings so the
  drawer and taskbar show it the same way.
  *Spec 19 Rev 17 (user, 2026-12-06): the Tips icon no longer takes the wallpaper tint; it stays stock like Settings
  and About.*
- `lib/uninstall.js` removes the desktop entry and the tinted icon (as it does for Settings); `tools/uninstall-test.js`
  covers it.
- `tips/` is shipped: add it everywhere `setup/` or `prefsGalaxy.js` is listed (lint, packaging, branding and probe file
  lists, `tools/check-imports`).

## Part B: the Tips app (`tips/main.js`, `tips/window.js`)
GJS ES modules, GTK 4 + libadwaita only (no St, Clutter, Shell, `resource:///org/gnome/shell`). `Adw.Application`
`application_id: 'org.gnome.Andromeda.Tips'` (single instance: a second launch presents the window). Settings through
`Gio.Settings` with the extension's schema source (as `prefs.js` gets it). D-Bus calls to `org.gnome.Shell` `/org/gnome/Shell/Extensions/Andromeda/Tips`
async; if the shell object is missing (extension off), Try it buttons hide.

Window: `Adw.ApplicationWindow`, title "Tips", default 860 × 800, `Adw.NavigationView` with four pages. Colors and
fonts come from the theme (Andromeda's dynamic color already themes GTK 4 apps); no hard-coded colors except as
written below.

CSS (one provider, application priority):
```
.tips-hero { border-radius: 24px; padding: 8px 28px 8px 8px;
  background: color-mix(in srgb, var(--accent-bg-color) 14%, var(--window-bg-color)); }
.tips-card { border-radius: 18px; padding: 10px 16px 10px 10px; }
.tips-new { font-size: 9pt; font-weight: 700; padding: 1px 7px; border-radius: 99px;
  background: var(--accent-bg-color); color: var(--accent-fg-color); }
.tips-done { color: var(--success-color); }
.tips-art { border-radius: 14px; }
.tips-detail-art { border-radius: 28px; }
.tips-step-num { min-width: 26px; min-height: 26px; border-radius: 99px; font-weight: 700;
  background: color-mix(in srgb, var(--accent-bg-color) 18%, transparent); color: var(--accent-color); }
.tips-pager button { padding: 6px 14px; }
```

Art: a `Gtk.DrawingArea` (overflow hidden, the class above) whose draw func calls the scene from
`setup/illustrations.js` with `{dark: styleManager.dark, accent: [r, g, b] of styleManager.get_accent_color_rgba(),
pixelScale: widget scale factor, rasterScale: 1}` and `cr.$dispose()` at the end. Animate with a tick callback
(`add_tick_callback`) at the scene's `DURATIONS` loop, only while the widget is mapped and the window is active;
static at the scene's settled frame (`glint` 3.1 s, `quickShare` 2.6 s, `phone` 3.0 s, `webSuggestions` 3.0 s,
`welcome` 19.2 s) when GTK animations are off. Welcome uses total elapsed time since the page was shown (its entrance
plays once), like the setup dialog.

### Home (tag `home`, title "Tips")
- Header bar: a search toggle at the start; at the end a menu button (`open-menu-symbolic`) with "Show tips while I
  work" (a check item bound to `tips-nudges`) and "About Andromeda" (opens prefs' About page via `OpenPrefs`).
- Content: `Gtk.ScrolledWindow` > `Adw.Clamp` (maximum 760) > vertical box, spacing 14, margins 6 / 18 / 24 / 18
  (top, end, bottom, start).
- Hero (`.tips-hero`, horizontal, spacing 20): welcome art 168 × 168 (`.tips-art`); text column (spacing 6, centered):
  "Welcome to Andromeda" (`title-1`), "Get to know your desktop with these tips and tricks." (`dim-label`), then a
  button row (spacing 8, margin-top 10): "What’s new in <newest version short name>" (`pill suggested-action`; the
  short name drops "1.0 ", e.g. "Beta 6") and "Keyboard shortcuts" (`pill`).
- "Get started" (`heading`, margin-top 8, margin-start 4), then a 2-column homogeneous `Gtk.Grid` (spacing 12) of
  card buttons (`card`, `.tips-card`): art 84 × 84, then title (`heading`, followed by a 14 px
  `object-select-symbolic` in `.tips-done` when the tip id is in `tips-used`) and summary (`dim-label caption`,
  2 lines, ellipsized). Click → detail page.
- "More tips" (same heading), then a `boxed-list` of `Adw.ActionRow`s: 20 px icon prefix, title, summary as subtitle,
  suffixes: "New" badge (`.tips-new`) when new, a `Gtk.ShortcutLabel` with the shortcut, `go-next-symbolic`. Activates
  → detail page.
- Search: filters cards and rows by title, summary and body (case-insensitive); with no match, an `Adw.StatusPage`
  "No tips found".

### Tip detail (tag `detail`, title = tip title)
- Box spacing 16, margins 8 / 18 / 18 / 18. Top row (spacing 28): art 260 × 260 (`.tips-detail-art`) or, without a
  scene, a 260 × 260 `.tips-detail-art` tile in `color-mix(accent 14%, window bg)` with the tip icon at 96 px in the
  accent color; column: title (`title-1`), body (`dim-label`), buttons (spacing 8, margin-top 12): "Try it"
  (`pill suggested-action`, only with `tryIt` and the D-Bus object present) and "<Title> settings" (`pill`, only with
  `prefsPage`).
- "How it works" card (`card`, inner margins 18, spacing 14): `heading`, then one row per step: number
  (`.tips-step-num`), text (wraps, expands), the step's shortcut as a `Gtk.ShortcutLabel` when it has one.
- Pager (`.tips-pager`): flat "Previous tip" / "Next tip" buttons with the neighbor's title under the caption, wrapping
  around the visible tips. Hidden tips are skipped.

### What's new (tag `new`, title "What’s new")
Hero (`.tips-hero`): welcome art 120 × 120, version (`title-1`) and "Updated <date>" (`dim-label`). Group "New in this
version" (`Adw.PreferencesGroup`): one `Adw.ActionRow` per item with its icon, title, subtitle and, when it has a tip,
a "See tip" button that opens that tip. Group "Earlier versions": an `Adw.ExpanderRow` per older release (title the
version, subtitle the date, its items as plain `Adw.ActionRow`s). Opening this page writes `tips-seen-version`.
The updater's "What's New" button (spec 95) opens this page: it runs the Tips launcher with `--whats-new`; the app
handles that option by pushing this page.

### Keyboard shortcuts (tag `shortcuts`, title "Keyboard shortcuts")
Same header as Home (search toggle). Read-only view of `SHORTCUT_GROUPS` (spec 112): one `Adw.PreferencesGroup` per
group with the catalog's titles (Andromeda, Desks, Windows, Taskbar, System, Accessibility), one `Adw.ActionRow` per
row (title, subtitle; `subtitleKey` rows show the subtitle only while that key is true, as 112's page does), the live
accelerators (`accelerators()`) as a `Gtk.ShortcutLabel` (alternatives separated by a space; `rangeKeys` rows show
the first and last, e.g. "Super+1 … Super+9"; unset → "Not set" in `dim-label`). Search filters rows by title and
subtitle. At the bottom a "Change shortcuts" button (`pill`) → `OpenPrefs('keyboard')` (112's page name).

## Part C: contextual nudges (`features/nudges.js`, `lib/nudgeCard.js`)
- `lib/nudgeCard.js`: the spec 08 empty-paste card, made reusable: `{icon, title, body, buttonLabel, onButton}` and an
  anchor (a screen rect + side). Same look, motion, shadow, accessibility, top-chrome and focus rules as spec 08's
  "The nudge (look: mockup A)". Spec 08's nudge then uses it (no visible change). Hide timeout for these nudges is
  **8000 ms** (spec 08 keeps its 4000 ms).
- Rules (all nudges): shown at most **3 times** each; never again once its tip id is in `tips-used`; at most **one
  nudge per local calendar day** across all nudges; never while `tips-nudges` is off, on the lock or login screen, on
  a monitor in fullscreen, during Do Not Disturb, or while a modal dialog or the overview is up. A dismissed (hover then
  leave, timeout) nudge counts as shown. State lives in `tips-nudge-state`.

| id | shows when | anchor | title | body | button |
|---|---|---|---|---|---|
| `clipboard` | the 3rd copy within 10 minutes, `clipboard` not used | centered above the taskbar, 12 above its top edge | Paste something from earlier | Press Super+C to see everything you copied, right at the pointer. | Show me → opens the Super+C popup at the pointer |
| `desks` | a window opens and the active desk then has 8 or more normal windows, `desks` not used, only one desk exists | under the top bar desk label when it is shown there (10 below the top bar, start edge aligned to the label minus 130, clamped to the monitor); otherwise centered above the taskbar (with one desk the taskbar desk pill is hidden) | Give each task its own desk | Add a desk for each task. Ctrl+Super+[ and ] move between desks. | Add a desk → `desks` feature `addDesk()` (public; it marks `desks` used); the nudge hides |
| `keyboard-quarters` | the 3rd drag-tile into a half or quarter, `keyboard-quarters` not used | centered above the taskbar | Snap without dragging | Super+← or → fills half the screen. Then Super+↑ or ↓ makes it a quarter. | Learn more → launches Tips at that tip (`--tip keyboard-quarters`) |

Icons: `andromeda-paste-symbolic`, `desk-switcher-symbolic`, `andromeda-tile-top-left-symbolic`. When the taskbar is on
another edge (spec 38), "above the taskbar" means 12 px inside the screen from the taskbar's inner edge, centered on
it. Shortcut text follows the live settings (from 112's catalog) and the nudge is skipped when its shortcut is unset.

The Tips app also accepts `--tip <id>` (push that tip's page).

## Hooks
Features are reached with `extension._features.get('<id>')` (ids registered in `extension.js`); `features/tips.js`
gets the extension object like other features do. A feature that is missing (its toggle off) means no-op.

TryIt actions (never toggle something closed: check open state first):
- `glint`: `magic-pointer`; if not active, `_setActive(true)` (`features/magicPointer.js`; `toggle()` would close an
  open session).
- `clipboard`: `clipboard`; if the popup is not open, `_togglePopup()` (`features/clipboard.js`; it places the popup at
  the pointer and returns early in `ActionMode.POPUP`).
- `desk-menu`: `desk-label` (exists only with `desks-enabled`): top-bar placement → `_panel.menu.open()`; taskbar
  placement → `openMenuFrom(anchor, monitorIndex)` with the label's actor, as its own click does (`features/deskLabel.js`).
- `drawer`: open the app drawer the way the taskbar launcher button does (`features/appDrawer.js`).
- `swoop-share`: `quick-share` `_chooseFiles()` (the tile's send callback, `features/quickShare.js`).
- `phone-link`: `phone` `open()` (`features/phone.js`).
- `OpenPrefs(page)`: write `prefs-initial-page` (`page` or `page/rowId`) then `extension.openPreferences()`, as
  `features/phone.js` `openPreferences()` does; prefs follows `changed::prefs-initial-page` when already open.
Give each private method used here a small public wrapper on its feature (`openForTips()` etc.) rather than calling
`_`-methods from `features/tips.js`.

Usage moments (`markUsed`):
- `glint`: `MagicPointerFeature._setActive(true)` after the overlay `open()` resolves `true`.
- `clipboard`: `_togglePopup()` right after `this._popup.open()`.
- `drop-in`: `QuickInsertFeature.open()` after its guard.
- `dictation`: where `RamblerFeature` calls `_session.press(...)` (both the Super+D `_press` and `startDictation`).
- `desks`: `DesksFeature.addDesk()` after the new workspace exists.
- `keyboard-quarters`: the Super+arrow custom handler in `features/windowTiling.js` when it tiles (half, quarter or
  maximize-from-quarter), not on no-ops.
- `swoop-share`: `QuickShareFeature` transfer reaching `done` (either direction; `_playTransferSound` sees both).
- `phone-link`: a device becomes paired (`PhoneFeature`).
- `web-suggestions`: the drawer search renders at least one `web-suggestion:` row (`features/appDrawer.js`).

Nudge triggers:
- `clipboard`: `ClipboardFeature._remember(item, ...)` for a new item (after dedupe; the feature's own copies are
  already skipped by `_ignoreNextOwnerCopy`). Keep the last 3 copy times.
- `desks`: on `window-created` (deferred to an idle so the window has its workspace), count
  `DesksFeature._deskWindows(activeWorkspace).length` (add a public `windowCount(workspace)`), and `DesksFeature.count`
  for "only one desk".
- `keyboard-quarters`: `WindowTilingFeature._drop(...)` when a drag actually tiles (not on the `!drag.zone` or
  `drag.cancelled` returns).
- Card: generalize `features/clipboardEmptyPaste.js` (`_createCard`, `_placeCard`, `_show`, `_hide`, the timer) into
  `lib/nudgeCard.js`; the Ctrl+V grab and blank-clipboard logic stay in `clipboardEmptyPaste.js` (`lib/emptyPaste.js`).

## Tests
- `tools/tips-catalog-test.js` (gjs, no display): every tip has the required fields; every `scene` exists in
  `ILLUSTRATIONS`; every `icon` file exists; every `featureKey` and `shortcut` exists in the schema / 112 catalog;
  every `tryIt` is one of the D-Bus actions; every `tip` in `whatsNew.js` exists; versions are newest first and at most 4.
- `tools/tips-usage-test.js`: `markUsed` appends once and writes nothing when the id is present.
- `tools/nudges-test.js` (plain gjs with fakes): the three triggers; 3-shows cap; stop once used; one per day (and the
  day rolling over); off when `tips-nudges` is false, in fullscreen, DND, lock screen; skipped with an unset shortcut.
- Schema dry-run; `tools/settings-index-test.js` for the new prefs row; `tools/uninstall-test.js`.
- Probe (`tools/probe/coverage.json` gets the new files): the extension enables with the D-Bus object exported; a
  `TryIt('clipboard')` call opens the clipboard popup; each nudge shows once from a faked trigger and hides after
  8000 ms; no JS ERROR / CRITICAL. Scales 1, 1.6666667 and 2, plus Large Text, for the nudge card.
- The app: a gjs test that builds the window offscreen-free (construct the pages with fakes for settings and D-Bus) and
  checks the page tags, the hidden-tip rule and search filtering. Screenshots: run it under a private
  `gtk4-broadwayd` with `gtk-enable-animations` off and save snapshots (the prototype's `shoot.sh` method) in light
  and dark, at 860 × 768, for review against the canvas.

## Rev 2 (2026-12-06): Tips is renamed Explore, with a rocket icon

User 2026-12-06: rename the app to **Explore** and give it a new icon; the app's pages, layout and behavior stay
as they are. Icon picked from 14 concepts on the canvas "Explore: app icon concepts": **7 Rocket**.

- `icons/andromeda-app-tips.svg`: the rocket (lifting off up and to the right, `rotate(40)`), same family as About:
  diagonal `#3186FF`→`#7473FE` body with gloss and drop shadow, `#9DD2FF` fins, `#2C3796` window ring and nozzle;
  the flame (`#FFE082`→`#FFB300`, core `#FFF8E1`) is warm. Stock colors, no wallpaper tint (spec 19 Rev 17).
- `icons/andromeda-tips-symbolic.svg`: a 16 px rocket at the same angle, one `#2e3436` path, no mask.
- User-visible name: desktop entry `Name=Explore`, window title and home page title "Explore",
  `GLib.set_application_name('Explore')`. Journal messages say "Andromeda Explore".
- New desktop entry key `Keywords=tips;help;guide;whats new;shortcuts;` so a search for "tips" still finds it.
  `Comment` stays "Get to know Andromeda with tips and tricks".
- Unchanged on purpose, so existing installs keep their taskbar pins, drawer order and state: the app ID and
  `StartupWMClass` `org.gnome.Andromeda.Tips`, desktop ID `org.gnome.Andromeda.Tips.desktop`, the D-Bus interface
  `org.gnome.Shell.Extensions.Andromeda.Tips`, the `tips-*` settings keys, file names and the word "tips" for the
  content ("Show tips while I work", "Previous tip").
- What's new: the Beta 6 "Tips" item's subtitle becomes "This app, now called Explore, with tips for Andromeda's
  features". The release that ships this rename adds its own item when its version is bumped (coordinator).
- Upgrade (review findings): the launcher refresh (`ensureTipsDesktopEntry`) moves from `AppDrawerFeature` to
  `TipsFeature.enable()` (cancelled in `disable()`), so the name updates with the app drawer off. An A–Z drawer saved
  while the app was named Tips would read as "Your own order" under "Explore": `AppDrawerFeature._resortRenamedApps`
  runs once per renamed app (`lib/drawerLayout.js` `RENAMED_APPS`, new key `drawer-renames-applied` `as`, user data
  kept by Reset), only while the launcher name is exactly "Explore" (the old name or a user's own name waits). The A–Z
  test reconciles the saved layout as if the app still had its old name (new apps join in order, uninstalled ones
  drop); if that is A–Z, the layout is saved sorted under the current names. The marker is written only after the
  layout is saved (or needs no change), so a rejected write retries. Later moves are never re-sorted. A layout equal to the saved custom order
  (`drawer-layout-custom`, both reconciled) is the user's own and is kept. Accepted risk: a per-key dconf lock on
  `drawer-renames-applied` alone (admin lockdown) would let the migration run again.

## Rev — Remove temporary Tips test data (2026-12-07)

The Tips model test uses its temporary directory as the XDG data directory, where GVfs can leave metadata.
Cleanup now removes the entire directory on success or failure, including the metadata and compiled schemas.
The test includes a stand-in metadata file so local-only GIO runs exercise the same cleanup.
The logout sound test uses the same cleanup for its temporary XDG data directory.

## Rev (2026-12-17): What's New can open a setting
An item may have `prefs: '<page>/<row id>'` for an **Open Settings** button. See "Finding it" in spec 136.

## Rev (2026-12-11): What's New keeps the last three updates (user request)
User: "For What's new, only track the previous 3 updates."

- `RELEASES` holds the current version and the 3 before it, at most 4 entries. Older entries are deleted from
  `lib/whatsNew.js`; the git history and the GitHub releases keep them. The file stays a plain
  `export const RELEASES = [...]` literal, because the update worker parses it strictly (spec 95 Rev 8). So the limit
  is applied to the data, never by code in that file or by a slice in the app.
- Every bump adds its entry at the top and deletes the oldest. `tools/promote.py` does both. The catalog test fails
  when the list has more than 4 entries.
- A tip's `newIn` must name a listed release, so it is removed at the latest when that release drops off. The two
  `'1.0 Beta 6'` values (keyboard-quarters, dictation) go now; the New badge itself stays for future tips.
- Accepted: someone more than 3 updates behind sees only the newest 4 in the update card's What's New.

## Rev (2026-12-23): public What's New goes by day
In public builds the older rows on the What's new page are titled with their date and hide the build name. See spec 122 Rev 12.

## Rev (2026-12-23): a time to leave tip (user yes, 12-23)
Last in the catalog, after `dictation`: id `time-to-leave`, title "Know when to leave", icon `mark-location-symbolic`, no scene, no shortcut, no Try it,
`prefsPage` `top-bar/glance-travel`. Like `dictation` it has no `featureKey`: it stays visible while the feature is off, because it is one way to find it.
While `glance-travel` is off, the body adds "It's off until you turn it on, because it sends the address and your rounded location to online services."
and the button reads "Turn on in Settings"; once on, it reads "Time to leave settings". Pressing Travel time with the feature on marks it used.
