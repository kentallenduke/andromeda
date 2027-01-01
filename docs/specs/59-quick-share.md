# 59 Quick Share (user request 2026-11-14)

> **Backend superseded (2026-11-14):** the user chose our own Rust service over Packet (no interim
> Packet backend). The tile, detail page and share entries below keep their design; their backend is
> `andromeda-connectd` (spec 60, Phase 2). Sections about Packet's D-Bus API are kept for reference.

User: "LocalSend should be its own thing since disabling Phone Link would disable LocalSend as
well, possibly use as a quick setting button and integrate it there?", then "What about
integrating it with Packets?", then "yes, write the Quick Share spec".

Quick Share is Android's built-in nearby file sharing (the share sheet's "Quick Share"; ChromeOS
has a Quick Share tile). Andromeda does not implement the protocol. It drives **Packet**
(Flatpak `io.github.nozwock.Packet`, GPL-3.0, Quick Share client, 0.7.3 installed here) over
its D-Bus API, and gives it a Quick Settings tile, a detail page and share entries.
Packet-to-Packet (Linux to Linux) is advertised by Packet's README but untested by us.

Independent of Phone Link (spec 39): own feature, own key, own tile; either works with the
other turned off. No LocalSend in this spec; spec 60 Phase 6 (2026-11-21) adds LocalSend behind
the same tile and panels.

## Feature and settings
- Feature `quick-share` in `extension.js`, modes `['user']`, file `features/quickShare.js`,
  pure state mapping in `lib/quickShare.js`.
- Key `quick-share-enabled` (b, default true): prefs row **Quick Share**, subtitle "Share files
  with nearby Android phones and computers", next to the Phone Link row.
- Key `quick-share-active` (b, default false, no prefs row): the user's last tile state, so a
  tile left on comes back on after login (see Lifecycle). Written only by the tile.
- Never write Packet's own GSettings (`io.github.nozwock.Packet`); Packet owns its settings.

## Rev 2026-11-21: the feature is called Swoop Share
The user worried that "Quick Share" is a brand we can't use: Samsung has used it since 2020, Google renamed Nearby
Share to it in 2024, and USPTO registration 6025809 is "QUICK SHARE". User decision, 2026-11-21: Andromeda's feature is
**Swoop Share**. "Quick Share" stays only where it describes what we work with. A web check (App Store, Flathub,
trademark aggregators) found no "Swoop Share" app and no "SwoopShare"/"Swoop Share" filing. It did find a small iPhone
app, "Swoop – Transfer files locally" (Axcurate Labs), plus unrelated SWOOP marks. The user kept the name anyway. This
is not legal clearance.

Same rule as Glint, Stash and Drop-in (public-repo-prep): **only display text changes.** Settings keys, schema ids,
file and module names, CSS classes, D-Bus names and paths, GObject/class/function names, NetworkManager connection ids,
the SDP/BLE service name, log messages, comments and these specs all keep "Quick Share"/`quickShare`.
1. **Rename every user-visible string** to Swoop Share: the QS tile and its subtitle, the detail page, the send and
   receive panels, the chip and its panel, the message-tray/notification cards, the Preferences page title, rows and
   descriptions, the drawer settings search entries (spec 65), desktop and taskbar menu items, Stash entries, the Files
   menu item (`Share with Swoop Share`; plain wording since Rev 2026-11-28), the Files Computer page/inbox labels, the setup screens (spec 29), error texts
   the Shell shows, accessible names, and schema `<summary>`/`<description>` text. Keep the capitalization: "Swoop
   Share" is a proper name, so both words are capitalized in titles and in sentences.
2. **Keep "Quick Share" where it names the other side's feature**, e.g. "Turn on Quick Share on your phone",
   "Android phones with Quick Share", and the compatibility line (item 3). Never write "Swoop Share (Quick Share)".
3. **Compatibility line.** One subtitle under the Preferences page header and one line on the setup Swoop Share screen:
   `Works with Quick Share on Android phones and Windows PCs, and with LocalSend on iPhone.` If the setup screen
   already has a line like this, reword that line rather than adding a second one.
4. **Search keeps the old name.** Drawer settings search and any keyword lists still match "quick share", "nearby
   share" and "quickshare", and add "swoop".
5. **Notice.** NOTICE.md: after the Google trademark sentence, add `Quick Share is a trademark of its respective
   owners; Swoop Share is not affiliated with or endorsed by Google or Samsung.` README.md: rename the feature in the
   prose and the "Phone Link and Swoop Share" heading, and describe the compatibility as in item 3. Where the README
   and NOTICE describe the GPL-3.0-only protocol port, they keep "Quick Share protocol".
6. **Root-installed files wait (part B).** `helper/` (polkit policy messages, admin and Wi-Fi Direct helper texts) and
   `data/firewalld/andromeda-quickshare.xml` are copied to the system by sudo scripts, and the user sees the installed
   copies: polkit prompts, the firewall zone name, and helper status reasons shown in Preferences. A repo-only change
   would show up nowhere until the next sudo install. Rename their display text together with the next change that
   needs `tools/install-wifi-direct.sh` or `gdm-install.sh` anyway, and bump nothing (helper versions) just for it. The
   daemon (`connect/`) has no user-visible "Quick Share" text and is not touched.
7. **Tests and probes** that match strings (`tools/probe/quickShare.js`, `tools/quick-share-test.js`,
   `tools/phone-prefs-test.js`, `tools/setup-test.js`, `tools/files-embed-check.py`, `tools/nautilus-menu-test.py`,
   settings-index, desktop, uninstall, large-text probes) follow the new text. Add one test that no user-visible
   extension string outside the item 2/3 exceptions contains "Quick Share".
8. **Sizes:** "Swoop Share" and "Quick Share" are both 11 characters; no layout changes are expected. Check the
   chip and the tile subtitle at 1.667 with Large Text in the quick-share probe.

## Rev 2026-11-28: Lift mark and plain share menus
User decisions, 2026-11-28, after a second round of marks and names: the name stays Swoop Share, the mark becomes
"Lift", and the share entries in file menus say what they do in plain words.

1. **Mark.** `icons/andromeda-quick-share-symbolic.svg` is redrawn as "Lift": an open U tray along the bottom and an
   arrow that leaves it on a curve toward the upper right. Same 24 px grid and 2 px round strokes as before, shipped
   as fill outlines so St and GTK recolor it. Centerlines: tray `M4.6 14.5V18.6a2 2 0 0 0 2 2H17.4a2 2 0 0 0 2-2V14.5`,
   shaft `M8.5 16.5C9 10.5 12 6.5 18.4 4.9`, head `M14.8 2.74L18.4 4.9L16.24 8.5`. The file name does not change, so
   every surface in "Tile" below picks it up. The mark has to read as file sharing at a glance: the user rejected a
   swallow (it reads as a bird), so marks that only carry the name are out for this file.
2. **Share entries name the action, not the feature.** "Share with Swoop Share" said share twice.
   - Files (the Nautilus extension): `Send to Nearby Device…`, in header capitalization like Files' own items.
   - Desktop file menu: `Send to nearby device…`; for a multi-selection `Send 2 files to nearby device…`
     (`Send 1 file to nearby device…` when one file of a mixed selection qualifies). Sentence case, like that menu's
     other items.
   - Stash item menu: `Send to nearby device…`.
   The ellipsis is U+2026, as in "Compress…". When the entries show, their order, icon and action do not change. This
   replaces the wording in item 1 of Rev 2026-11-21 for these entries only.
3. **Nouns keep the name.** The tile, detail page, panels, chip, notifications, Preferences, setup, the Files Computer
   tile and its "Received with Swoop Share" title, and error texts still say Swoop Share.
4. **Docs and tests.** `connect/README.md` names the new entry. Tests that look the entries up by label use the new
   labels; `tools/swoop-share-branding-test.js` still passes.

## Packet's API (read from the 0.7.3 binary; verify types at runtime)
- Bus name `io.github.nozwock.Packet.Api`, D-Bus activatable (service runs
  `/app/bin/packet --background`). Object `/io/github/nozwock/Packet`, interface
  `io.github.nozwock.Packet1`:
  - `DeviceName` (read): the name nearby devices see.
  - `DeviceVisibility` (readwrite): Packet's visibility. The binary names three states,
    `Visible`, `Invisible`, `Temporarily` (rqs_lib's enum, expected `u` 0/1/2). The exact
    D-Bus type is filled in at runtime: read it from introspection on first connect and
    map it in `lib/quickShare.js`. If it turns out to be a plain boolean, there is no
    temporary option.
- Send: bus name `io.github.nozwock.Packet`, object `/io/github/nozwock/Packet/Share`,
  `org.gtk.Actions.Activate("send-files", [<as absolute paths>], {})` (what Packet's own Files
  plugin calls). Packet then shows its recipient picker window.
- App: `org.gtk.Application.Activate` on `io.github.nozwock.Packet` `/io/github/nozwock/Packet`
  opens Packet's window.
- Running state: watch `NameOwnerChanged` for `io.github.nozwock.Packet.Api`; visibility and
  name through `PropertiesChanged`. No polling, no timers at rest.

## Tile
- A `QuickMenuToggle` titled **Quick Share** uses the bundled Spiral glyph
  `icons/andromeda-quick-share-symbolic.svg`, a two-arm galaxy spiral with one arm ending in an arrow
  (see Rev 2026-12-01 for the centerlines). Rev 2026-11-21 (user pick "D" of seven options) replaced
  Material Symbols `nearby`, which read as a generic shape. Rev 2026-11-17 had replaced an earlier
  hand-drawn look-alike of Google's mark. The tile, menu header, detail page, notification source, send
  and receive panels, desktop context menu's Share entries and Edit tiles use the same file. Placed in
  the tile grid like Focus/Quick Note tiles and available to Edit tiles (`qsEdit.js`).
- States and subtitles:
  - Packet not installed: tile insensitive-looking but clickable, subtitle **Get Packet**;
    click opens `appstream://io.github.nozwock.Packet` (GNOME Software). Install is detected
    from the app info (`Gio.DesktopAppInfo` for `io.github.nozwock.Packet.desktop`) and
    re-checked on the app system's `installed-changed`.
  - Off (Packet not running, or `Invisible`): subtitle **Off**.
  - On, `Visible`: subtitle **Visible as <DeviceName>** (ellipsized).
  - On, `Temporarily`: subtitle **Visible for a few minutes** (state returns to whatever
    Packet reports next).
  - Bluetooth off (Packet requires it): subtitle **Bluetooth is off**; the tile still toggles.
    Read Bluetooth power from the stock Bluetooth toggle's client already in Quick Settings.
- Click (toggle): Off → On activates the Api name (auto-start) and sets `Visible`; On → Off
  sets `Invisible`. Packet keeps running for sending; Andromeda never quits it from the tile.
  Writes `quick-share-active`.
- Errors (activation fails, property write rejected): tile returns to the real state,
  subtitle **Unavailable**, one journal warning per error kind.

## Detail page (qsDetails)
`PAGES` entry for the Quick Share toggle: title **Quick Share**, subtitle **Share files with
nearby devices**. Rows, in the existing detail-page row style:
1. Visibility choice (radio rows): **Everyone** (`Visible`), **Everyone for a few minutes**
   (`Temporarily`, only if the API has it), **Hidden** (`Invisible`).
2. **Visible as <DeviceName>**, secondary text "Change the name in Packet"; click opens Packet.
3. **Send files…**: closes Quick Settings, opens a GTK file chooser in a separate process
   (reuse `phone-file-chooser.js`'s pattern, multi-select, files only), then calls
   `send-files` with the chosen paths. Packet's recipient window appears; raise it like the
   widget installer does (`window-created` pid match, then `shown` → `Main.activateWindow`).
4. When Bluetooth is off: **Turn on Bluetooth** row (same action as the Bluetooth tile).
5. **Open Packet**.

### Rev 2026-11-18: device card + segmented control (user chose mockup C)
"The 'Share files with nearby devices' is too close to the buttons. Also I'm not liking the styling of this menu."
Board: Quick Share page mockups, artboard **C · Device card + segmented control**. Replaces the six
menu rows above (`features/quickSharePage.js`, text from `quickSharePage()` in `lib/quickShare.js`):
- 16 px between the page subtitle and the content.
- **Card** (tile color, radius 24, padding 16, 16 between its parts):
  - Device row: 48 px circle in primary container with the Quick Share icon (24); the device name
    (16 px, 600, "This computer" when unnamed, ellipsized) over a status line (12 px, text variant):
    "Visible to everyone nearby" / "Visible to everyone for 10 minutes" / "Hidden from nearby devices",
    or "Quick Share is unavailable" on error. A 40 px round pencil button, "Rename this computer",
    does what the old "Visible as" row did (closes Quick Settings, opens the computer-name page).
  - M3 outlined segmented button, 40 px min height, radius 20 at the ends, outline color, three equal
    segments **Everyone** / **10 min** / **Hidden** (accessible names: Everyone / Everyone for 10
    minutes / Hidden, role radio button). The selected one fills secondary container with a 16 px
    check before its label. Clicking writes the visibility and keeps Quick Settings open.
  - 10 px below it, one centered 12 px line: "Anyone nearby can send you files" / "Then this
    computer goes back to hidden" / "You can still send files to nearby devices".
- Device icon (user request 2026-11-18): hostnamed's `Chassis` (system bus, read once at enable)
  picks the circle's icon: `laptop` / `convertible` → Material Symbols Rounded `laptop_chromebook`
  (`icons/andromeda-laptop-symbolic.svg`), `desktop` → `desktop_windows`
  (`icons/andromeda-desktop-symbolic.svg`), `tablet` → `tablet_android`
  (`icons/andromeda-tablet-symbolic.svg`), anything else or no hostnamed → the Quick Share icon.
- 12 px below the card, two equal tiles (tile color, radius 20, 72 px min height, 22 px icon + 14 px
  500 label, 8 px apart): **Send files** (`document-send-symbolic`, as the old Send row) and
  **Received** (`folder-download-symbolic`, accessible name "Received files"; closes Quick Settings
  and opens the download folder).
- Hover/focus 8 % and pressed 12 % state layers on the tiles, pencil and segments.

## Lifecycle
- `enable()`: watch the Api name without auto-starting it. If `quick-share-active` is true and
  Packet is installed, activate it once (so receiving works after login) and leave visibility
  as Packet stores it. If false, never start Packet.
- `disable()`/lock: drop proxies, watchers, the tile and its detail page; never change
  Packet's visibility or quit it on disable.
- Receiving is Packet's: its consent and progress notifications arrive through the
  notification portal and are styled by our notification feature as any app's. Files land in
  Packet's download folder (Downloads by default), so Stash's recent downloads show them.
- First background activation may make GNOME ask "Packet wants to run in the background"
  (Background portal). Accepting is the user's choice; document what happens in the nested
  check.

## Share entries (step 2, after the P2 performance jobs on desktop files merge)
- **Share with Quick Share** in Stash's file menu (`features/tote.js`) and in the desktop file
  context menu (`features/desktop.js` / `desktopMenu.js`): files only (Packet's plugin
  excludes folders), one or many selected. Shown when the feature is on and Packet installed.
  Calls `send-files`; raises the recipient window as above.

## Steps
1. Feature, keys, prefs row, tile, detail page, chooser, lifecycle, tests.
2. Share entries in Stash and on the desktop (waits for the other session's desktop file jobs).

## Tests
- `tools/quick-share-test.js`: state mapping (installed/not, running/not, each visibility,
  Bluetooth off, errors) → title/subtitle/checked; toggle writes the right visibility and
  `quick-share-active`; no auto-start when inactive; `send-files` argument shape; teardown
  disconnects every signal and proxy. Use a fake D-Bus service on a private test bus or a
  proxy double; never the user's session bus.
- Schemas strict dry-run; lint.
- Nested (headless, labeled wallpaper, `--user-apps` so the Flatpak export is visible): tile
  states with Packet absent and present; detail page screenshot at 1.667 light and dark.
- Real check with the user (asks first, since it makes the laptop visible): turn the tile on,
  send a photo from the user's Android phone's Quick Share, accept it, see it in Stash; send a
  file from Send files… to the phone. Optional: Packet-to-Packet with the user's desktop.

## Rev 2026-12-01: Spiral mark and a color icon for Files
User pick, 2026-12-01, from 20 candidates (branch `swoop-icons`, commit 74860956, candidate 08): the mark becomes
"Spiral", a two-arm galaxy spiral (a nod to Andromeda) with one arm ending in an arrow. This replaces "Lift" and
the 11-28 rule that the mark must read as file sharing at a glance: the user chose a mark that carries the name.

1. **Symbolic mark.** `icons/andromeda-quick-share-symbolic.svg` (same file name, `width="16" height="16"
   viewBox="0 0 24 24"`, fills only, `#222222`) is redrawn from these centerlines, 2 px round strokes outlined as
   fills. Both arms start at the core.
   - Arrow arm: `M10.46 14.94C9.99 15.27 9.51 15.98 8.68 16.16C7.84 16.35 6.78 16.19 5.88 15.55C4.97 14.91 4.23 13.79 4.04 12.42C3.86 11.06 4.24 9.47 5.27 8.17C6.31 6.88 7.99 5.9 9.92 5.71C12.83 5.43 17.93 7.91 20.5 8.31`
   - Plain arm: `M7.58 11.51C7.77 10.87 8.33 10.21 9.17 9.89C10.01 9.57 11.12 9.61 12.12 10.15C13.11 10.7 13.98 11.76 14.29 13.1C14.61 14.44 14.37 16.05 13.47 17.4C12.57 18.75 11.01 19.82 9.17 20.14C7.33 20.46 5.22 20.01 3.51 18.76`
   - Head: `M17.52 12.14L20.5 8.31L18.83 3.76`
   Every surface that loads this file (tile, menu header, page, chip, notifications, panels) picks it up.
2. **Color icon.** New `icons/andromeda-quick-share.svg` (128 px canvas). User picks, 2026-12-01, after 12 color
   variations and a round in the Andromeda Settings look: the Settings icon's plate (rounded square 14..114,
   radius 30, `#3186FF` to `#7473FE` top to bottom, flat, no lip) with the spiral at 72 % centered on it, 13 px
   round strokes: arrow arm `#9DD2FF`, plain arm `#2C3796`, core white `#ffffff` (r 8). Used only by the Files
   "My Computer" Swoop Share tile at 48 px (spec 74). The Shell keeps the symbolic mark everywhere. The icon is
   not re-tinted from the wallpaper (user: "don't worry about color tinting"), unlike the Settings icon (spec 19).
3. **Tile motion.** Spec 90 Rev 3.

## Rev 2026-12-06: received files go to a Swoop Share folder (user request)
User: "Make sure that files transferred from phone to PC goes to a Swoop share folder, which should be added when
andromeda installs". User picked `~/Downloads/Swoop Share` (inside the XDG Download folder, as Android's Quick
Share and ChromeOS Nearby Share keep received files in Downloads).

- **Daemon** (`connect/daemon`): the receive destination for Quick Share and LocalSend files is
  `<XDG Download dir>/Swoop Share` (`quickshare/download.rs` `directory()` result joined with `Swoop Share`). The
  existing per-transfer walk already creates missing components through `Home`, so a deleted folder (or a deleted
  Downloads) is recreated by the next transfer; files never fall back to the Downloads root. The daemon also
  creates the folder at startup, best effort (same `Home`-safe path, mode 0755, a failure logged once and never
  fatal), so it exists before the first transfer. Text and link transfers are unchanged. Files received before this
  rev stay where they are (no migration). Rust unit tests: destination path with default and configured
  `XDG_DOWNLOAD_DIR`, startup creation, recreation after the folder is removed.
- **Install:** `install.sh` creates the folder for the installing user after the build installs
  (`xdg-user-dir DOWNLOAD`, falling back to `$HOME/Downloads`, then `mkdir -p "…/Swoop Share"`; a failure warns and
  doesn't stop the install). Updates through the in-app updater rely on the daemon's startup creation.
- **Shell text** (`lib/quickShare.js`): the files notification body reads "From <device> · in Swoop Share", and
  `no-space` reads "Not enough space for Swoop Share files." Actions that open the received folder use the path the
  daemon reports, so they follow the new folder unchanged.
- **Stash** (recent downloads, spec 87 / line 186 above): finished Swoop Share files still show in Stash's recent
  downloads from the new folder (watch `Swoop Share` inside the Download dir as well as the Download dir itself,
  non-recursive, created lazily if it appears later).
- **Files** (spec 74 Rev 2026-12-06): the sidebar's Swoop Share row opens this folder.

## Rev 2026-12-08 — Quick Settings teardown

Quick Settings can destroy the Swoop Share tile and its detail page before Connect exits. Swoop Share drops
its references as the actors are destroyed, so late Connect, Phone Link and host-name updates skip the removed
UI. Feature disable still releases the service watcher and integrations. The host test destroys the Quick
Settings actors before firing Connect's name-vanished and name-appeared callbacks.
Shell destruction of the receive panel also clears its chip and pending UI work. Late offers stay queued
while the Quick Settings anchor is gone.

## Rev 2026-12-09 — Send copied text; ending a send sounds like a failure (user request, 1.0 Beta 11)

User, 2026-12-09: Swoop Share should send clipboard text to a nearby device, and ending a send from the send panel
should play the "file failed to send" sound. User picks: a **Send copied text** tile next to **Send files** in the
Swoop Share page; the sound plays only when a device was already picked.

### 1. Send copied text
The daemon already has `SendText(nearby_id: s, text: s, is_url: b) → s` on the Quick Share object
(`connect/daemon/src/quickshare/mod.rs` `send_text`, Shell-only). It starts at once and returns the transfer id;
there is **no** `StartTransfer` step (unlike `PrepareFiles`). It sends over Quick Share and LocalSend, and LocalSend
rejects long text with the `text-too-long` error that `quickShareDialogState` already shows. No daemon change.

- **Page** (`features/quickSharePage.js`): the action tiles become two rows. Row 1: **Send files** and
  **Send copied text** (`edit-paste-symbolic`), equal width. Row 2: **Received**, full width. Same tile style and
  spacing as today (`andromeda-quick-share-actions` spacing between rows too). Labels come from their preferred
  size: at 1.667 with Large Text no label may clip (let the label wrap to two lines rather than ellipsize).
  The accessible name of the new tile is "Send copied text".
- **Clipboard read** (`features/quickShare.js`, new `actions.sendText`): read `St.Clipboard` CLIPBOARD text only
  when the tile is clicked, never on page open and never by polling. Async `get_text`; ignore the reply if the
  feature was disabled or another click came in meanwhile.
  - Text that is empty or only whitespace (or a non-text clipboard, `get_text` gives null): don't open the send
    panel; close Quick Settings and post the usual Swoop Share notification with the title "Nothing to send" and
    the body "Copy some text first, then try again." (each its own string).
  - Otherwise send the text **unchanged** (no trimming of what is sent). `isUrl` is true when the trimmed text
    is a single `http://` or `https://` URL with no whitespace (`GLib.Uri.parse` succeeds).
  - Open the normal send panel through `_showSendPanel` with a text selection
    `{text, isUrl, size: <UTF-8 byte length>}` (no `paths`), with the same busy, fullscreen and overview checks as
    files.
- **Panel and summary** (`features/quickSharePanel.js`, `lib/quickShare.js`):
  - `quickShareSummary` for a text selection: "Copied text" or "Copied link", suffix ` · <size>` as for files.
    The copied text itself is never shown in the panel.
  - The tile glyph is `insert-text-symbolic` / `insert-link-symbolic` (the receive kinds' glyphs); no thumbnail.
  - The linked-phone row is left out for a text selection (Phone Link has no text send); nearby devices,
    including LocalSend ones, are listed as usual.
  - Picking a device calls a new `QuickShareService.sendText(nearbyId, text, isUrl)`, which goes through the same
    queue, send records and cancel path as `sendFiles` (so End Swoop Share cancels it the same way) but skips
    `StartTransfer`. The panel then follows the transfer exactly as for files: "Sent to <device>", the sent
    sound, failure messages, notifications.
- `markUsed(…, 'swoop-share')` on success as today.

### 2. Ending a running send plays the failed sound
- The **End Swoop Share** button is the only way a user cancels a send (X and Escape only hide the panel; the send
  goes on). When it is clicked while the panel's send state is `connecting`, `waiting` or `transferring`, play
  `quick-share-failed` (fallback `dialog-warning`) once, as feedback to the click (`feedback: true`).
- No sound when it ends the panel while `discovering` (no device picked yet), on **Done** after a finished send,
  or when the panel is destroyed by anything other than that click (disable, fullscreen, session lock).
- Once per end: the transfer the user ended must not play a second failed sound when the daemon later reports it
  `canceled` or `failed`. Remember the ended transfer id (or the pending send, if `SendText`/`PrepareFiles` hasn't
  replied yet) and skip `_playTransferSound` for it.
- The panel reports the end to the feature through a callback; `QuickShareFeature` plays the sound through its
  `_playSound`, so the existing notification-sound and session-mode rules apply.

### Tests (`tools/quick-share-test.js`)
- `quickShareSummary` and the glyph for text and link selections; `isUrl` detection (URL, URL with spaces around
  it, text containing a URL, `ftp://`, empty).
- `sendText` calls `SendText` with `(ssb)`, never `StartTransfer`; End during a pending `SendText` cancels the id
  once it arrives.
- The click handler: empty, whitespace-only and null clipboard → notification, no panel; a stale reply after
  disable or a second click is ignored; no clipboard read without a click.
- Sound: End while `connecting`/`waiting`/`transferring` plays `quick-share-failed` once, and the later daemon
  `canceled`/`failed` signal for that id plays nothing; End while `discovering`, Done after `done`, and a destroy
  from disable play nothing.
- The text panel has no linked-phone row.

## Rev 2026-12-09 b — Send and receive panels survive Shell destroying their actors (review follow-up)

Found by the Codex review of the Rev 2026-12-09 branch. User, 2026-12-09: don't defer it; finish it now.

The Shell can destroy a panel's actor without going through `destroy()` (Shell teardown, a chrome rebuild). The
base's actor `destroy` handler (`features/quickSharePanelBase.js`) releases the grab, tracking, panel signals and
the chip, but subclasses get no say:
- **Send panel** (`features/quickSharePanel.js`): `_closed` stays false. The feature keeps `_sendPanel`, the hint and
  estimate timers keep running, discovery isn't stopped, and a `SendFiles`/`SendText`/`PrepareFiles` reply or a
  cached transfer state that arrives later renders into disposed widgets. The send also isn't cancelled.
- **Receive panel** (`features/quickShareReceivePanel.js`): the feature already drops it on actor destroy (Rev
  2026-12-08), but a pending scroll-to-focus `after-paint` handler on the stage and its idle source survive.

Change:
- The base's actor `destroy` handler calls a new overridable `_actorDestroyed()` hook as its last step, only when
  the destroy didn't come from `destroy()` (the existing `_destroying` guard). The base hook does nothing.
- The send panel moves the release part of `destroy()` into one idempotent method used by both paths:
  set `_closed`, `_syncHints(false)`, `_clearEstimate()`, stop the spinner, disconnect phones and service, cancel a
  non-terminal transfer, `stopDiscovery()` (so a pending send is cancelled when its id arrives, through the
  existing `_send` path), `onTargetsChanged([])`, then `onEnd(null)`. `destroy()` keeps its order: release, then
  `super.destroy(...)`. `_actorDestroyed()` runs only the release. No user-end sound on this path, no notification.
- The receive panel's `_actorDestroyed()` calls `_cancelScrollToFocus()`.
- Everything after release that reaches the panel (send promise `then`, `_transfer`, `_render`, service and
  phone signals) already returns early on `_closed`; check every such entry point and add the guard where missing.

Tests (`tools/quick-share-test.js`): destroying the send panel's actor directly while discovering, while a send
reply is pending (the reply later arrives with an id that is then cancelled, and nothing renders), and while
transferring (the transfer is cancelled once); each leaves no GLib source, clears the feature's `_sendPanel`, posts
no notification and plays no sound; a later `destroy()` call is a no-op. Destroying the receive panel's actor with
a scroll-to-focus pending leaves no stage handler or idle source.

Review follow-ups (same day):
- Any panel teardown that cancels a send in `connecting`, `waiting` or `transferring` silences that send, whether
  its id is known or still pending: End, the Shell destroying the actor, or the feature's own destroy (lock,
  disable). Later daemon outcomes for it play no sound. Only End plays its one immediate failed sound.
- **Outgoing outcomes (design after three review rounds, Fable 2026-12-09):** two rules that don't depend on each
  other, with no deferral.
  - **Usage at the signal:** any `done` that reaches the feature's `_transfer` for an id without a finished receive
    record calls `markUsed(…, 'swoop-share')` right away. It needs no id join. `markUsed` is idempotent, so a
    silenced send, or one disabled before its reply, still records usage.
  - **Sound joined in the service, once per send record:** `QuickShareService._endSend(send, sends, state, info)`
    deletes the record and, unless `send.discovery.silent` is set, emits `send-outcome(state, error)`. The
    feature plays sent or failed from that signal. Both places that see a send record reach a terminal state call
    it: the `TransferChanged` loop, and the cached-state check right after the method reply. The old `outgoing`
    signal, `_pendingSendResults`, `afterSendIdentified`, the feature's `_outgoing` Map, `_silentOutgoing` and
    `_trackOutgoing` are gone.
  - **Silence is one flag:** `discovery.silent`, set synchronously by `stopDiscovery(true)` in the panel's
    `_release`. That covers a known id and a pending one alike. End plays its sound in `_release` (through
    `onSendEnded`) before it stops discovery.
  - Accepted, by rule: an outgoing transfer without a send record (a cancel the daemon accepted, then a racing
    outcome; a reply that timed out after 15 s) makes no sound. A receive that finishes `done` without an offer the
    Shell saw records usage with no sound or notification.
- `_queueScrollToFocus()` does nothing once the receive panel is closed, so focus that the Shell restores during
  teardown can't queue stage work.
- **Receive recovery (design after review #8, Fable 2026-12-09):**
  - **One owed state.** `_restoreReceive` means "a chip and panel rebuild is owed"; `_receiveAnchorBox` is only where it
    waits for the Quick Settings anchor. Three things set it: unlock, `recoverPanel` (the chip is lost or the panel
    actor is destroyed unexpectedly) and a create that found no anchor. It is cleared by the first `_syncReceive`
    that gets past the anchor check, by a `_syncReceive` that may not create, by `_endReceive()` (overview, monitor
    change, fullscreen) and by disable (`_cancelReceiveRestore()`). It stays set until then: the sync idle reads it
    and doesn't pop it.
  - **Losing the chip and losing the panel actor share one feature path**, `recoverPanel`: drop the panel, clear the
    timeout, `_queueReceive(true)`. Queued results (`inPanel`) stay through it, so a finished transfer still shows
    Received and its file actions on the rebuilt chip, and the normal timeout or dismissal ends them.
  - **Grab and focus release stay in `_hide()`.** The reaction to chip loss runs from `chip.connect_after('destroy')`,
    so stock Shell has already dropped its saved focus for the destroyed chip and `popModal` never focuses a detached
    actor. It is still synchronous inside `chip.destroy()`, so a send panel is still closed, silenced and cancelled
    at once.
  - **An owed rebuild never happens in the overview:** `allowCreate ||= _restoreReceive && !overview`. An ask comes
    back on the overview's `hidden` as before.
  - Accepted: an offer's chip rebuilt during fullscreen lands in the hidden top bar like a fresh offer's; its panel
    can't open until fullscreen ends.
  - Accepted: a rebuilt ask that already showed its panel comes back as a chip with its panel closed; one that never
    showed (a modal was up) opens unfocused when it can, as the original would have. A result's 10 s timeout restarts
    after a rebuild.
- An outgoing send gets one `CancelTransfer`, shared by every request to end it; its reply ends the send record, accepted or rejected (no retry timer: Connect rejects a cancel only for an unknown id, a full control channel or, before this rev, a full command backlog, which now waits up to 5 s for room). Records belong to the Connect process that made them and are dropped, with no further call, when it leaves or is replaced. Disable cancels each unfinished send once, as soon as its id is known. A terminal state always wins: a pending send matches against the state cache it started with, so a finished transfer is never cancelled.
- A queued send belongs to its discovery's Connect process. If that process has left or been replaced when the send runs, it fails before preparation, with no call to the replacement and no second failure sound.
- Discovery binds to the attached Connect proxy before enabling Quick Share, so a connected linked phone can still send files if Quick Share activation fails.
- Accepted: after disable the Shell no longer listens to Connect. A send whose reply arrives after disable gets its one
  `CancelTransfer` even if Connect already finished it, and calls to a Connect process that left in that window go to its
  old unique name with no auto-start; both fail harmlessly (tests drive both).
- Connect starts its 10 s answer and cancel deadline at handler entry, before authorization. That deadline is the only correctness bound. The 5 s queue wait is a soft cap. A command admitted to the queue after 5 s but before its deadline applies normally and its reply still reaches the caller, which waits until 1 s after the deadline.
- Connect's temporary-visibility expiry runs inside the command loop but never takes the QuickShare interface lock, which a Shell Accept or Cancel holds while it waits for the loop: it saves `hidden` under the root state lock and announces `VisibleUntil` and `Visibility` directly (a daemon test holds that lock through the expiry); it announces both while it still holds the root state lock, so a later Visibility change is always announced after it.
- A return to the user session restores an active receive even if Quick Settings destroyed the Swoop Share tile.
- The feature watches the right box's `destroy` from enable to disable; after it, no receive restore is owed, queued or built.
- Destroying the right box retires panel results. From then on finished receives appear only as notifications, including results posted after unlock, and dismissing a notification frees its record.
- If the overview suppresses an owed receive restore, retire the panel results so dismissing their notifications frees the records. Pending offers return when the overview emits `hidden`.
- A queued send checks that its Quick Settings anchor is still a live child of the right box. Destroying the box removes the timeout, and a panel joins top chrome only after its constructor and chip setup succeed.
- Queued work belongs to its Connect owner, with first attachment allowed for a request made while Connect is absent. An answer or receive cancel keeps its original proxy, and a stale reply cannot mark the replacement Unavailable.
- Accept, Decline and receive Cancel, including a failed Accept's fallback cancel, dispatch directly to the original Connect proxy while outgoing work is pending. Replies affect only their own owner generation.
- A failed GetManagedObjects snapshot leaves the Connect owner and its transfer signals live. Only a confirmed departure retires its proxy and advances the owner generation.
- Phone Link prepares files only when its device proxy belongs to the Connect owner that would start the transfer.
- Panel teardown sends one best-effort `StopDiscovery` to the owner that received `StartDiscovery`, even if the start reply was lost, provided that owner is still present.
- A reopened send panel searches until its own discovery starts, with the linked phone available independently. A queued nearby send whose target is missing from the current started discovery fails locally with one failure sound.
- Accepted: a fresh receive result can build the chip in the overview with all current records, even while a rebuild is owed. An owed rebuild alone never builds the chip there.
- The `Connect restarts at any point` lifecycle operation checks owner-bound calls, discovery off after close, live-owner tile and chip state, inert stale replies and errors, and the existing source, sound, usage, focus and grab invariants. `QUICK_SHARE_LIFECYCLE=full` runs every restart boundary.
- On the same Connect owner, the next discovery retries a rejected `StopDiscovery` once and exposes nearby rows only after both `StopDiscovery` and `StartDiscovery` succeed. If the retry fails, the panel keeps searching and the linked phone stays available.
- If panel construction or `attach()` throws, destroy the partial actor tree and any chip already created, then rethrow the original error.
- A nearby `PrepareFiles` or `SendText` reply of `UnknownObject` fails like a locally missing target, with one failure sound while the send is live and silence after teardown.
- A failed Accept sends one fallback `CancelTransfer` only while its service context and Connect owner are still current and the error is other than `Gio.IOErrorEnum.CANCELLED`. The failed receive finishes without waiting for the fallback reply.
- A user Cancel while Accept is pending owns the receive outcome. A rejected Accept after that click leaves the service healthy and adds no fallback cancel or failed receive.
- The hidden-phone card and its suppression of the delayed computer hint use `HiddenNearby` only after the panel's own discovery has started.

## Rev — receive ask arrival stall (2026-12-10)

The receive ask auto-opens as its top-bar chip grows over 250 ms. A Shell main-thread profile showed a
177–264 ms block just after the panel fade and chip width animations started, with about 85% of the time
spent matching St selectors. `st_widget_update_child_styles` ran in an idle and restyled mapped subtrees
as it set `:first-child` and `:last-child` at successive levels. The chip jumped from zero to full width
in one frame.

Seed those pseudo-classes on the chip before it joins the status area and on the panel before it maps.
A panel reopened during its close fade is still mapped and skips seeding.

## Rev 2026-12-21 — Send from clipboard history
Each clipboard history row can open the send panel with its item (spec 08, Rev 2026-12-21 Swoop Share).
`lib/quickShareEntry.js` gains `shareTextWithQuickShare()`, and callers can say that the send came from the keyboard.

## Rev 2026-12-29 — A click on a window hides the send panel
The send panel hid over the desktop and the bars but not over an app window: Mutter hands a press on a client straight to
the client, before any `Clutter.Event` filter, unless Shell holds a grab (spec 39 section U). It now takes the popup grab the
receive panel already had. After a click off, the keyboard goes back to the window instead of the chip. A receive ask that
arrives unfocused still takes no grab. One that arrives during a send waits on its chip, and a click there replaces the send panel.
The press that closes a panel over a window or the desktop is swallowed; passing it on made Shell lose the next click. **Test:** the click-off checks in probe step `quickShare`.

## Rev 2027-01-01 — A failed receive turns its chip red (user request)
"Didn't receive" looked the same as every other chip. USER PICKED A, a red chip, over B, a red badge on its icon.
1. While the chip reads "Didn't receive", the pill uses the scheme's `error` / `onError` pair, the same as the card's "!" badge.
   This includes a transfer the phone canceled, whose card has the badge too. "Received", "Swoop Share", "Receiving n%" and the send chip keep the accent.
2. It follows the chip's text on every sync: a new offer or a transfer in progress returns it to the accent.
3. The dark and light top bars each take the pair from their own scheme. Without dynamic color: `#ffb4ab` / `#690005` on the dark bar,
   `#ba1a1a` / `#ffffff` on the light one. The keyboard focus ring uses the pill's text color.
4. Only colors change, never the pill's size. The accessible name already says "didn't receive".
**Test:** the chip's class for each state in probe step `quickShare`, and its colors on both bars in `tools/dynamic-color-test.js`.
