# 39 Phone Link (taskbar phone pill + bundled KDE Connect daemon)

User request 2026-11-12: "the last missing piece for the taskbar is phone sync, which sits next
to the app drawer and is heavily advertised by Google. GSConnect/KDE Connect feels like a
possibility, but I wonder if it makes sense to bundle our own version of GSConnect so an update
won't break integration." Decision (same day): bundle GSConnect's **daemon only**, under our own
app ID, and draw our own UI. The user approved installing `kdeconnectd` for testing.

The public name is **Phone Link** (user choice 2026-11-12). Internal identifiers use `phone`.

## What the Googlebook does (values and behavior only)

Googlebook discovers compatible Android phones with Bluetooth and Wi-Fi. Setup uses the same
Google Account on both devices with Cross-device services enabled. Notification sync is a
separate opt-in. [Cross-device services](https://support.google.com/googlebook/answer/16945063),
[Cast My Apps](https://support.google.com/googlebook/answer/16945281),
[notification sync](https://support.google.com/googlebook/answer/16985778),
[phone files](https://support.google.com/googlebook/answer/16941422) and
[instant hotspot](https://support.google.com/googlebook/answer/16944110).

- **Pill:** visible when Cross-device services can open the phone apps panel.
- **Order (LTR):** launcher pill, **remote apps button**, divider, pinned apps. RTL mirrors it.
  *Rev 2026-11-15 (user: "too close together"):* each taskbar item has an 8 dp margin on
  both sides, so the launcher pill and this pill are **16 apart** and this
  pill's far edge is 24 from the divider's center, the same as the launcher's. Ours were 4 apart.
  Our slot is 64 (16 + 48); on a side bar 13 + 48 + 3, since the 62 tall side launcher pill
  already leaves 3.
- **Size:** square touch size (48 dp) with a 4 dp inset at the top and bottom, so the visible pill is **48 x 40,
  radius 20**. (The launcher pill is 68 x 40.)
- **Colors:** background tint = the launcher pill's selector: `surfaceContainerHighest`,
  `primary` when activated. Icon tint `onSurfaceVariant`, `onPrimary` when activated. The icon is
  the app's monochrome adaptive icon; a non-monochrome icon is drawn as is with no pill.
- **Activated** = one of its windows is on this display.
- **Click** opens the phone apps panel. If the overview is open, it settles into its static
  view first. Google's window lists the phone's apps with a search field and a
  drop-down to pick another phone (up to 2 phones). Opening an app streams it (Cast My Apps).
- **Other cross-device features** (none of them live in this pill): phone notifications in the
  tray with Reply, Mark as read and dismiss sync; phone files in the Files sidebar under the
  phone's name; "Continue activity" suggestions as taskbar icons; Instant hotspot; Wi-Fi sharing;
  Do Not Disturb sync.

## What we can match with KDE Connect

| Googlebook | Ours | How |
|---|---|---|
| Pill next to the launcher | Yes, same geometry and colors | `features/taskbar.js` |
| Phone app list + streaming | **No** (phase 3, separate spec) | would need scrcpy + wireless ADB; scrcpy isn't in Fedora's repos |
| Notifications, reply, dismiss sync | Yes | daemon `notification` plugin + ported shell patches |
| Phone files in Files | Yes | `sftp` plugin mounts over sshfs; Nautilus lists the mount |
| Continue activity | Partial | phone "Share" of a link opens it here (`share` plugin); no automatic suggestions |
| Instant hotspot, Wi-Fi sharing, DND sync | No | not in the protocol |
| (ChromeOS Phone Hub) battery, signal, locate phone | Yes | `battery`, `connectivity_report`, `findmyphone` |
| (ChromeOS) clipboard, SMS, send files | Yes | `clipboard`, `sms`, `share` |

The phone needs the **KDE Connect** Android app (Play Store or F-Droid) on the same network.

So the pill opens a **phone panel** modeled on ChromeOS Phone Hub (status + quick actions), not
an app list.

## A. Bundled daemon

Upstream: GSConnect **v74** (`61cc76b9`, 2026-10-18), GPL-2.0-or-later, compatible with our
GPL-3. GSConnect has two parts: a GJS/GTK3 daemon (`src/service/`), which speaks the KDE Connect
protocol and publishes devices on D-Bus, and a shell extension (top bar, Quick Settings,
keybindings). We take the daemon and two small shell-side pieces, nothing else.

1. **`tools/vendor-gsconnect.sh <tag>`** recreates `phone/` from a clean upstream checkout so
   updates are repeatable and only happen when we choose:
   - copies `src/service/**`, `src/utils/**` (minus `setup.js`), the `data/ui/*.ui` templates,
     `data/icons` the daemon loads, the device/plugin schema, `LICENSES/GPL-2.0-or-later.txt`;
   - renames every `org.gnome.Shell.Extensions.GSConnect` to `org.gnome.Andromeda.Phone`,
     `/org/gnome/Shell/Extensions/GSConnect` to `/org/gnome/Andromeda/Phone`, the prgname
     `gsconnect` to `andromeda-phone`, the config dir `~/.config/gsconnect` to
     `~/.config/andromeda/phone` and the cache dir likewise;
   - writes `phone/config.js` (what meson generates from `data/config.js.in`): `PACKAGE_DATADIR`
     = the `phone/` dir, resolved at runtime from the script's own path, not baked in;
     `APP_ID`/`APP_PATH` as renamed; tool paths found with `GLib.find_program_in_path`;
   - compiles the gresource into `phone/andromeda-phone.gresource` (commit the output: the
     extension zip has no build step);
   - applies `tools/phone-patches/*.patch` in order, then writes `phone/UPSTREAM` (tag, commit,
     date, patch list). The schema is renamed to `org.gnome.shell.extensions.andromeda.phone`
     and lands in `schemas/` so `glib-compile-schemas` compiles it with ours.
   Each local change to vendored code is a patch file, never a hand edit in `phone/`.
   Upstream turns discovery off once a third unpaired device is known ("Discovery Disabled");
   patch 0004 counts only unpaired phones and tablets, the only devices Phone Link lists, so
   other computers running KDE Connect nearby don't use it up (Rev 2026-11-12d).
2. **Launching.** The daemon is a `Gtk.Application` that needs D-Bus activation (GNotification
   actions start it). The feature writes, on enable, `~/.local/share/dbus-1/services/
   org.gnome.Andromeda.Phone.service` and `~/.local/share/applications/
   org.gnome.Andromeda.Phone.desktop` (`NoDisplay=true`), `Exec=gjs -m <ext>/phone/service/daemon.js`,
   rewriting them only when the content changes. It then calls `Activate` on the bus name.
   `lib/uninstall.js` removes both files and `~/.config/andromeda/phone`.
3. **Lifetime.** Feature modes `['user', 'unlock-dialog']`, so locking never stops the daemon and
   the phone stays connected; the panel and pill are hidden in `unlock-dialog` (the taskbar is too).
   `disable()` quits the daemon (`org.gtk.Actions.Activate('quit')`) only when the extension
   really turns off (`this.disablingExtension`, as `lib/sessionExit.js` does for the login sound) or `phone-enabled`
   goes false; a rebase leaves it running and the next enable reattaches. Logout ends it with the session.
4. **Conflicts.** Only one KDE Connect implementation may run: two make the phone see two
   computers. Before activating, check the session bus for `org.gnome.Shell.Extensions.GSConnect`
   (stock GSConnect) and `org.kde.kdeconnect` (kdeconnectd), and the enabled-extensions list for
   `gsconnect@andrew.zaech.com`. If any is present, don't start ours; the panel shows the
   conflict state (D). Watch those names and start ours when they vanish.
5. **Shell-side ports** (into `features/phone/`, renamed IDs, GPL-2.0-or-later headers kept):
   - `src/shell/clipboard.js`: the D-Bus clipboard service the daemon uses on Wayland, where it
     can't read the clipboard itself. Owned in enable, unowned in disable.
   - `src/shell/notification.js`: the patches that make the daemon's phone notifications
     repliable and sync dismissals. Rework them to fit `features/notifications.js` (our tray),
     restore every patched method in disable, and fall back to the originals when the feature is
     off (stock binds methods at construction).
   Not ported: the indicator, Quick Settings toggle, keybindings, `gmenu.js`, `tooltip.js`,
   `device.js`, the preferences app and the Nautilus/web-browser integrations.
6. **NOTICE.md:** a row for GSConnect (`phone/`, `features/phone/clipboard.js`,
   `features/phone/notifications.js`, GPL-2.0-or-later, Copyright GSConnect Developers).

## B. D-Bus adapter (`lib/phoneDevices.js`)

The only module that knows the daemon's API. The UI never imports from `phone/`.

- `Gio.DBusObjectManagerClient` on `org.gnome.Andromeda.Phone`, path `/org/gnome/Andromeda/Phone`.
  Each device object has `org.gnome.Andromeda.Phone.Device` (`Connected`, `Paired`, `Name`,
  `Id`, `IconName`, `Type`) and exports `org.gtk.Actions` / `org.gtk.Menus` at its path; use
  `Gio.DBusActionGroup`.
- Stateful actions read here: `battery` `(bsii)` = charging, icon name, level, time-to-full/empty;
  `connectivityReport` `(ssis)` = network type, its icon, strength 0..4, strength icon.
- Actions called: `ring`, `shareFile` / `shareUri`, `mount` / `unmount`, `clipboardPush`, `sms`
  (opens GSConnect's messaging window), and the service actions for pairing.
- Emits one `changed` signal; devices are listed paired-first, then by name. Only
  `Type == 'phone'` or `'tablet'` devices show in the panel.

## C. Taskbar pill

- Inserted between the launcher pill and the divider, in the bar's start-to-end order, so it
  follows the launcher for left/right bars too (spec 38): below the launcher, 40 x 48 visual
  pill turned 90°.
- 48 x 40, radius 20 (inside the 48 touch square), `surfaceContainerHighest`, glyph 24 px
  `onSurfaceVariant` (Rev 2026-11-12b: Googlebook draws the monochrome icon at the 44 dp
  persistent icon size, inset by -extraInset/(2·extraInset+1) = -1/6, so a themed glyph reads
  about 24 dp; ours were 20). Glyphs are Material Symbols Rounded **weight 600** (user: thicker); **open** (panel showing) = `primary` / `onPrimary`, same transition as the
  launcher pill. Hover/press layers as the launcher pill.
- Glyph: Material Symbols `smartphone` (connected), `mobile_off` (paired, not reachable or
  conflict), `add_to_home_screen` (no phone paired), converted to symbolic SVGs like the other
  Material icons, added to NOTICE.
- Tooltip: the phone's name, or "Phone Link" with none paired. Accessible name likewise; role toggle button.
- Shown while `phone-enabled` is on, in the `user` mode only. Right-click: the bar menu (spec 24).
- Click toggles the panel. Keyboard: focusable in the taskbar's arrow-key order; Enter/Space open.

- **Right-click** (also long press and the Menu key) opens the pill's own menu, styled like the
  taskbar's menu: **Phone Link settings** (opens the Phone Link page) and **Turn off Phone Link**
  (sets `phone-enabled` false). Turning it off from here posts "Phone Link is off" / "You can turn
  it back on in Andromeda settings." with **Open settings**; clicking the card does the same. Both
  open settings on the Phone Link page (its switch is the first row), also when the settings window
  is already open: prefs.js follows later `prefs-initial-page` writes. The taskbar owns that
  notification's source, because turning Phone Link off destroys the feature's own (Rev
  2026-11-12g, user request).

## D. Phone panel

Shared panel tokens: width 376, radius 36, padding 16, the popup shadow, opaque like every taskbar
popup (spec 30 Rev 9: blur only on lock, login and overview; this said "blur" by mistake until
2026-11-12), opens from the pill like the other taskbar popups (12 dp above the bar; beside
it for side bars). Escape and outside click close it. One phone at a time; with 2+ paired
phones the header name is a drop-down (Google's chooser).

States, top to bottom:

1. **Connected**
   - Header: phone name (16 px medium), under it signal bars + network type and battery level %
     with its icon (charging bolt when charging). Right: a settings button (opens prefs on the
     Phone page).
   - Tiles, 2 x 2 grid in the QS tile style (`lib/qsTiles.js` look, `tile` role): **Locate phone**
     (ring), **Send files** (GTK file chooser via portal → `shareFile`), **Phone files** (mount,
     then open the mount in Files; tile on while mounted), **Send clipboard** (`clipboardPush`).
   - Row button **Messages** → `sms`.
   - Missing capabilities hide their tile (e.g. no `connectivityReport` → no signal).
2. **Paired, not connected:** name, "Not connected", hint "Open KDE Connect on your phone and
   join the same Wi-Fi network", button **Try again** (service `refresh`).
3. **No phone paired:** title "Connect your phone", three numbered steps (install KDE Connect,
   same Wi-Fi, choose this computer's name, shown here in bold, wrapping with the step's normal
   line spacing), then "Phones nearby" with the 16 px waiting spinner right after it (8 px gap,
   muted ink, still arc with animations off) for as long as the panel looks for phones, then a
   list of discovered phones with **Pair**; pairing shows the verification key from the daemon and waits for the phone. Closing
   the panel doesn't cancel it (G.3); **Cancel** does.
4. **Conflict:** title "Phone Link is off", card "KDE Connect is already linking this computer to
   your phone. Quit KDE Connect and Phone Link starts on its own." (GSConnect when that is the
   one running.) No buttons that change the other app, except **Quit KDE Connect** (Rev
   2026-11-17 below).
5. **Daemon failed** (crashed or missing `openssl`): the error text and **Restart**.

Phone notifications go to the normal tray (spec 03/04), not this panel, as on the Googlebook.

## E. Settings

- Key `phone-enabled` (b, default `true`) + row "Phone Link" (Adw.ExpanderRow on a new **Phone Link**
  page after Glint, icon `phone-symbolic`). Inside: this computer's name (daemon `name` key),
  paired phones (Unpair), switches **Sync notifications** and **Sync clipboard** (the device's
  plugin enable keys in the renamed schema). Prefs talk to the daemon over D-Bus and never import
  `phone/` or St.
- Off: daemon quit, pill and panel gone, service files left in place (harmless; uninstall removes them).
- The switch stays usable when the checks fail (missing packages): only the rows inside are
  insensitive, so the "needs" pill can be turned off (Rev 2026-11-12f; turning it off and on
  needs no logout, checked in a nested shell).

## F. Testing

- Unit tests for the adapter (fake `GDBusObjectManager`), the conflict check, the vendoring
  script's renames (no `GSConnect` bus name left in `phone/` except in comments and NOTICE).
- **Phone-less end-to-end:** `kdeconnectd` (installed for this) runs in the probe's private
  session as the "phone". Both daemons bind UDP 1716 with reuse and TCP from 1716 up, so they
  should discover each other on loopback; verify that first. If it works, the probe pairs with
  `kdeconnect-cli --pair`, then checks `ring`, `shareFile` (file arrives in kdeconnectd's
  download dir) and that a `kdeconnect-cli --ping-msg` shows as a tray notification. Note this
  broadcasts on the real LAN; use a probe device name like `andromeda-probe`.
- The conflict state: run the probe with kdeconnectd but the conflict check pointed at the
  private bus, and assert ours doesn't start.
- A real phone check by the user: pair, battery and signal, ring, send a file both ways, browse
  files, reply to a message notification, lock and unlock (stays connected).
- `kdeconnectd` autostarts in the user's real session (`/etc/xdg/autostart/
  org.kde.kdeconnect.daemon.desktop`) and would put Andromeda in the conflict state; hide it
  with a user autostart override while testing ours on the real phone.

## G. Setup, built on what Glint's setup taught us (user request 2026-11-12)

Glint's setup (spec 13 Revs 2026-11-03, B, AG, AH, AI, P and fixes 38d2ec53, 206d27f8) went
through several rounds of user reports. Each lesson below names where it came from and what it
means here. Where it conflicts with A-F, this section wins.

1. **Check what's needed before the user starts, and say exactly how to fix it** (Rev AG, AI).
   Glint first failed late, inside a hand-off; then it checked up front and named the fix,
   including the Fedora command. Phone Link checks when the panel opens in the "no phone
   paired" state, before showing the steps:
   - **Hard** (the daemon can't run): `gjs`, `openssl` (pairing certificate). Missing → the
     "Missing packages" card (board `PhoneStates`, 5th panel): header with a package glyph and
     "Phone Link needs openssl" (all missing names joined with "and"); body "Phone Link can't
     connect to your phone without it. Install it, then open Phone Link again."; a `tile` block
     radius 20 with a 12 px "On Fedora, run:" over the 14 px semibold command
     `sudo dnf install <packages>` and a 44 px round **Copy command** button (`St.Clipboard`,
     then the button's icon becomes a check for 1500 ms); primary **Close**. The command block
     shows only on non-atomic Fedora (`canInstallWithDnf()`, a new export with the same test,
     `canInstallChromiumWithDnf()` kept as a wrapper); elsewhere the block reads "Install these
     with your system's software tool" with no button. Nothing is started; the check runs again
     each time the panel opens, so no restart is needed after installing.
   - **Soft** (one feature lost): `sshfs` → the Phone files tile is hidden, and the "Connect
     your phone" state ends with a `tile` note (info glyph, 12 px): "To browse your phone's
     files, install sshfs. On Fedora, run: **sudo dnf install sshfs**" (the Fedora sentence only
     where `canInstallWithDnf()`). The connected panel shows nothing extra. Like Rev AI's
     "Continue anyway": warn, never block.
   - **Conflict** (A.4) is checked first and replaces the steps.
   - **Network**: we can't see client isolation. "Not connected" adds the line Google uses:
     "Guest, hotel and office Wi-Fi often block this." Outside Fedora, and on Fedora
     Server, the steps card adds "Your firewall must allow ports 1714-1764". Fedora Workstation
     and its spins (Budgie, KDE, ...) use the FedoraWorkstation firewalld zone, which already
     allows 1025-65535 (checked on this Budgie install 2026-11-12), so they get no hint.
2. **One check, in `lib/compatibility.js`, GLib only** (spec 29 Rev 2). Add
   `phoneLinkStatus()` returning `{available, reason, missing, soft}` there, used by the panel,
   preferences and first-run setup: a "Phone Link" row in `runChecks` (`ok`: "Ready to connect a
   phone"; `warn`: "Needs openssl" or "Install sshfs to browse phone files") and a
   `['phone-enabled', 'Phone Link', 'Your phone's battery, files and notifications', true]` row in
   setup's TOOLS list, insensitive when not available, like Glint's.
3. **Never block the place where the user has to act** (Rev AG). Glint's card sat in a modal
   overlay, so the sign-in window was unusable until we closed the card and resumed later.
   Pairing is finished on the phone, so nothing in Phone Link is modal: the panel is an ordinary
   popup, closing it never cancels pairing, and the pairing state lives in the feature, not
   the panel. Reopening the pill shows the current step (still waiting, or connected).
4. **Tell the user when the other side is done, with an action** (Rev AG's "Continue setup"
   notification). While a pairing request from the panel waits and the panel is closed:
   accepted → notification "Phone Link is ready" / "[Phone name] is connected" with action
   **Open** (opens the panel); rejected or timed out (the daemon's 30 s) → "Pairing didn't
   finish" / "Accept the request on your phone, or try again." with **Try again**. A pair request
   *started on the phone* shows the daemon's notification with the key and **Accept** /
   **Reject** while the panel is closed; with the panel open (or when it opens) the panel shows
   the request instead — "[Phone] wants to pair with this computer. Check that your phone shows
   the same key:", the key, **Reject** / **Accept**, no "Waiting for your phone" — and the
   notification is acknowledged (no banner) and removed (Rev 2026-11-12c); check those actions really reach the daemon through our tray (the ported
   notification patches, A.5). One `MessageTray.Source` for ours, destroyed in disable.
5. **Done is a fact, not a flag** (Rev 2026-11-03: "No thanks" didn't record completion, so the
   next activation asked again, and a separate key could drift). There is no `phone-setup-done`
   key: "set up" means the daemon has a paired device. Unpairing the last phone brings the steps
   back. Nothing to reset in preferences, so no "Run setup again".
6. **Each state is built from the current facts, never from a previous screen** (fix 38d2ec53:
   Glint's sign-in screen read an engine that only one path had set, and threw when reached
   another way). One `_render()` derives the state (checks, conflict, devices, pairing) from the
   adapter and redraws; the pill glyph uses the same function. No state is carried from a step
   the user may have skipped.
7. **Card behavior from Rev B**: titles left aligned; filled `primary` buttons for the main action,
   `button` (surfaceContainerHigh) for the rest; no button takes key focus on open (the panel takes
   it, Tab reaches the buttons, focus ring for keyboard only); states swap with a hard cut, the
   panel itself fades in and out like the other taskbar popups. The waiting spinner is a
   repaint-only `Clutter.Timeline` started once the actor is on a stage (206d27f8: starting it in
   the constructor logged `clutter_timeline_start` CRITICALs) and stopped on unmap; with
   animations off it draws a still arc.
8. **The daemon can't take the session down** (Rev P: a web helper that was a child of the Shell
   got OOM-killed and `OOMPolicy=stop` ended the session). The daemon is started only by D-Bus
   activation, never spawned by the Shell, so it lives in its own unit; a crash shows state 5 with
   **Restart**, and never restarts in a loop on its own (one automatic retry per shell run, then
   wait for the button).
9. **Our name and icon everywhere the system shows it** (Rev AH: a window with no matching desktop
   entry got a generic icon and its app id as its name). The daemon's desktop file:
   `Name=Phone Link`, `Icon=` our phone glyph's full path, `NoDisplay=true`,
   `StartupWMClass=org.gnome.Andromeda.Phone`; so phone notifications, the Messages window and
   its taskbar button all say Phone Link. Rewrite only when bytes change; uninstall removes it.
10. **Honest copy about what's needed on the other device** (Rev AI's "Flatpak and Snap versions
    can't be used"): step 1 says "Install KDE Connect from the Play Store or F-Droid"; the
    settings page links to KDE Connect's site, no store badge or Google artwork.
11. **Test the steps Codex can't** (Rev AG's tests note). The kdeconnectd loopback test (F) is run
    by Claude, not in Codex's sandbox; the brief says so. The user's run: phone never paired →
    open pill → steps → Pair → close the panel before accepting on the phone → accept →
    notification → panel shows connected. Then lock/unlock, unpair, pair from the phone side.
    Probe at scale 1 and 1.667 (the user's display).

## H. Phone notifications in the tray: phone section (Rev 2026-11-12e, user chose mockup B)

User (2026-11-12): hesitant to mix phone notifications with the computer's in one list, but
prefers one tray if the two are clearly told apart. Canvas boards PhoneNotifA/B/C ("Phone
notifications next to the computer's"); **B chosen**.

1. **Which notifications.** A notification from our daemon's app source (`APP_ID`) whose id
   matches `DEVICE_REGEX` (`<deviceId>|<remoteId>`, as `features/phone/notifications.js`
   parses it) and whose device is **paired** belongs to that phone. Daemon notifications that
   are not mirrored from the phone (`pair-request`, and anything else for an unpaired device)
   and our own Phone Link notifications ("Phone Link is ready", "Pairing didn't finish") stay
   with the computer's.
2. **Order.** The tray list shows this computer's notifications first, exactly as today (spec
   03: groups per app, grouped stack corners). Below them, 12 px gap, one **phone section per
   paired phone that has notifications**, newest section first. A phone section is hidden when
   it has none; the computer's part is hidden when it has none (no empty gap).
3. **Section header** (row 48, padding 0 6 0 12, gap 10): a 28 px circle in the card fill with
   the 16 px phone glyph (`phone-symbolic`), the phone's name (14, 700) as a button that opens
   the Phone Link panel with that phone selected (closing the tray), the battery level (12,
   onSurfaceVariant; hidden when unknown), a flexible gap, a **Clear** text button (32 tall,
   radius 16, padding 0 14, 13 600, transparent until hover) and a 32 px collapse chevron
   button. Collapsed (session only, default expanded) shows the header over a stack (section J); the chevron
   turns and `aria-expanded`/accessible state follow. Hover/focus layers as other tray buttons.
4. **Section cards** follow spec 03's grouped stack on their own (first top 28, last bottom 28,
   inner 4, gap 2), 2 px below the header. Phone cards keep the daemon's icon, title and body;
   the meta line shows only the time (the header already names the source, so no
   "· Phone Link"). Grouping per phone app is out of scope: one card per notification, newest
   first.
5. **Clear** dismisses only that phone's notifications with the normal dismissed reason, so the
   existing dismiss sync tells the phone (`closeNotification`). **Clear all** in the footer
   clears both parts as today.
6. **Banners** from a phone: the same card with a label row on top (12 px, 600, accent ink,
   14 px phone glyph + the phone's name, 10 px top padding, 6 px below), the rest of the card
   shifted down by that row. Banners from the computer are unchanged.
7. **Live updates.** The section follows the device list: renaming the phone renames the
   header, unpairing moves any remaining cards back to the computer's part (or they are
   withdrawn by the daemon), battery updates in place. Disabling Phone Link removes the
   sections and restores stock behavior; every patched method falls back to the original.
8. **Out of scope:** lock screen notifications (unchanged), per-app grouping inside a phone
   section, Do Not Disturb per phone.
9. **Tests:** unit-test the pure part (split a notification list into computer + phone
   sections from ids and a device list; order; hidden empty parts). Nested check with
   `tools/phone-demo.sh` + `fake-phone.sh ping` (pair first): tray shows the section with the
   test phone's name, Clear withdraws only those cards, the banner has the label row. No probe
   runs (user rule); add a probe step for the overnight sweep.

## I. Phone card look (Rev 2026-11-12f, user chose "App icon in circle")

User (2026-11-12, screenshot of a Google Messages SMS from "Reddit"): the phone card "looks
ugly": our generic phone glyph sat in the green circle, the Messages icon showed again as a
big white-plated thumbnail on the right, the title was the sender and the body stopped at
its first line break ("Googlebook:"). Chosen layout (Android / Googlebook phone hub):

```
  [] Pixel 11 Pro
 (Msg)  Reddit · Messages · now   (v)
        Googlebook: 482913 is your…
```

1. **Circle.** A phone card (tray phone section and phone banner, section H) shows the
   notification's own icon, the one the phone sent (app icon, or the large icon such as a
   contact photo), in the card's icon circle instead of the source icon, filling the circle
   and clipped round. Fall back to the current phone glyph when the notification has no
   icon of its own (the daemon's themed device-icon fallback, already swapped for
   `PHONE_ICON`). Computer cards are unchanged.
2. **No duplicate thumbnail.** A phone card has no right-hand thumbnail: the icon is in the
   circle. (Pictures inside messages are not sent by KDE Connect, so nothing is lost.)
3. **Title, body, app.** Title = the notification's title (SMS: the sender; missed call:
   its title; when the phone sent no title, the app name). Body = the notification's text.
   The meta line reads `App · now` (app name from the phone, then the time, the same
   separator and style as the computer's meta); the app part is left out when unknown or
   equal to the title.
4. **Line breaks.** Collapsed cards and banners show the body on one line: runs of
   whitespace including line breaks become one space, ellipsized at the end. Expanded cards
   wrap as stock does.
5. **Daemon (patch `tools/phone-patches/0005-*.patch`, never a hand edit in `phone/`).**
   `plugins/notification.js` `_receiveNotification` posts title = packet title (fallback
   appName), body = packet text, and passes `appName` to `device.showNotification`, which
   sets it as the GNotification category `x-andromeda-phone-app:<appName>`. The SMS and
   missed-call cases keep their actions; TOTP "Copy" buttons still come from the text. The
   Shell reads the category from `GtkNotificationDaemonNotification._serialized`
   (stock keeps the whole dictionary) in `features/phone/notifications.js` `_watch`, as
   `notification.phoneApp`.
6. **Tests.** Unit: category parsing, title/body/app for SMS, normal, title-less and
   missed-call packets (pure helper), whitespace folding, phone card uses the notification
   icon and hides the thumbnail, computer cards unchanged. Nested: `tools/phone-demo.sh` +
   `fake-phone.sh ping` shows the card with the app icon in the circle and no thumbnail.

## J. Collapsed phone section is a stack (Rev 2026-11-13, user chose "Newest card + plates")

User (2026-11-13, screenshot): collapsing a phone section showed the header over an empty
tray area, which "doesn't look right"; it should look like a stack of several notifications.
This replaces H.3's "Collapsed ... shows the header alone".

```
  ( ) Pixel 11 Pro  84%      Clear  (v)
 ╭──────────────────────────────────╮
 │ (●) Messages · 2m                │
 │     Mom: Are you coming tonight… │
 ╰──────────────────────────────────╯
   ╰──────────────────────────────╯
      ╰────────────────────────╯
```

1. **Collapsed look.** The header stays as in H.3. Below it (the same 2 px gap) the section
   shows only its **newest card**, the normal phone card (section I) in its one-line state,
   with 28 px corners all round. Below that card, **plates** peek out: one per further
   notification, at most 2 (2 notifications: 1 plate; 3 or more: 2; 1 notification: none).
   Each plate shows **6 px** below the one above it. Plate 1 is inset **12 px** on each side of
   the card, plate 2 **24 px**. Their visible bottom corners are round (radius 16 for plate 1,
   12 for plate 2); their tops are hidden behind the card or plate above. No shadow, no
   border (AGENTS.md: no blurred box-shadow).
   *Rev (2026-12-16, user report: the stack looks wrong with blur on):* the cards paint above the
   plates, and plate 1 reaches 6 px up behind the card, so its flat top no longer shows as two
   points beside the card's round corners. Plate 2 is clipped to start where plate 1 ends, because
   the fills are now translucent (2.). Tab still goes to the card before the plates.
   The newest card's expand pill shows the **stack's count and the chevron** (`3 ⌄`, spec 03's
   counted pill, as a collapsed computer group shows), whenever the collapsed section has 2 or
   more notifications (user, 2026-11-13: "There should be a number and chevron"). Expanded,
   each card's pill is the plain chevron again.
2. **Colors.** Plate 1 = `layer(panel, card, 0.72)`, plate 2 = `layer(panel, card, 0.44)` from
   `bubbleColors` in `features/dynamicColor.js`, so the stack fades into the panel; dark and
   light schemes alike. The static `stylesheet.css` keeps matching olive fallbacks. Hovering
   either plate lays onSurface 0.08 over both, as the cards' hover does.
   *Rev (2026-12-16):* the plates are the card's color at alpha 0.72 and 0.44 instead of those
   opaque mixes: the same pixels on a solid panel, and on frosted glass (spec 136) the stack
   fades into the glass instead of ending in a hard band.
3. **Interaction.** The newest card behaves as any phone card (click, actions, swipe to dismiss
   that one notification), except that its counted pill expands the section. The plates together form one focusable
   button (accessible name "Show N more notifications from <phone>", role button) that expands
   the section, like the header chevron. Removing or adding notifications while collapsed
   keeps it collapsed: the next newest becomes the top card and the plate count follows; at one
   notification the plates go away. Swipe neighbors (spec 03) never include hidden cards.
4. **No empty area.** In every state the tray's height is exactly its content: header +
   newest card + plates when collapsed, all cards when expanded. Find and fix whatever kept the
   old cards' height in the screenshot (pinned list height, a hidden stock phone-source group
   wrapper, or the section wrapper keeping a fixed height) rather than masking it.
5. **Motion** (the computer groups' motion in `lib/notificationMotion.js`: spec 03 timing with
   spec 33's Material 3 curves; jump with animations off or reduced motion). Collapsing: the list height eases down while the older cards fade 255→0 and the
   plates fade 0→255, then the older cards hide. Expanding: the reverse, older cards shown
   first and clipped while the height grows. Toggling mid-ease retargets without a jump. The
   chevron keeps its 180° turn. `disable()`/Phone Link off destroys the plates and restores
   every opacity, clip and fixed height.
6. **Tests.** Unit: a pure helper for the plate count (0, 1, 2, 2 for 1, 2, 3, 9 cards) and the
   collapsed visible set (newest only). Nested (`tools/phone-demo.sh`, pair, `fake-phone.sh
   ping` three times): collapse shows the newest card + 2 plates and no blank area; clearing
   down to 2 then 1 notification leaves 1 then 0 plates; clicking the plates expands; Clear on
   a collapsed section empties it. No probe runs (user rule); add a probe step for the
   overnight sweep.

## K. KDE Connect started by Files (Rev 2026-11-17)

Found on the user's laptop on 2026-11-17: KDE Connect's autostart was already hidden with a user
override, yet `kdeconnectd` started at every login. Files loads KDE Connect's plugin
(`kdeconnect-share.py`, package `kde-connect-nautilus`), and the plugin's D-Bus proxy activates
`org.kde.kdeconnect` as soon as Files starts. Phone Link went into the conflict state (D.4) with
no way out but a terminal. Quitting KDE Connect only lasts until Files opens again.

1. **Quit KDE Connect.** The KDE Connect conflict card (D.4) gets one button, **Quit KDE
   Connect**. Quitting a running daemon changes none of the other app's settings, so it's the
   one exception to "no buttons that change the other app". On press: ask the bus for the
   owner's PID (`org.freedesktop.DBus.GetConnectionUnixProcessID` on `org.kde.kdeconnect`),
   check that `/proc/<pid>/comm` reads `kdeconnectd`, and send it SIGTERM. Anything else (no
   owner, another process name, an error) does nothing and logs once. The existing name watch
   (A.4) starts Phone Link when the name vanishes; the button doesn't start it. GSConnect gets
   no button: it's a Shell extension, and turning it off is the user's call in Extensions.
2. **Files note.** While the KDE Connect conflict shows, check (each time that state renders, no
   file monitor) for `kdeconnect-share.py` in `/usr/share/nautilus-python/extensions` and
   `~/.local/share/nautilus-python/extensions`. If it's there, the card adds a `note` line
   (the info-glyph note style of G): "Files starts KDE Connect again each time it opens. To
   stop this, remove KDE Connect's Files plugin." followed, only where `canInstallWithDnf()`, by
   "On Fedora, run: **sudo dnf remove kde-connect-nautilus**".
3. Setup's conflict line (G) is unchanged.
4. **Tests:** phone UI unit tests for the button (shown for KDE Connect only, absent for
   GSConnect), the PID/comm check (refuses a non-`kdeconnectd` process, sends SIGTERM to a
   matching one, both through injected operations, no real signals), and the note with and
   without the plugin file and with and without dnf.

## L. Compact connected panel (Rev 2026-11-18, user chose direction "A · Refined")

Canvas: https://claude.ai/artifact/F4V1xyWxjNf97xhacExCNX (boards Current, A · Refined, B · Phone hub,
C · Menu list, A · States). The user preferred B (phone hub) if it could be built; it can't: its Silent
and Hotspot toggles have no KDE Connect packet (DND and hotspot are already out of scope) and its photo
strip needs new mount reading, so A was built. Panel tokens (width 376, radius 36, padding 16, colors
from `dynamicColor.js`) are unchanged; only the connected state changes.

1. **Header status:** battery icon and level, a `·` separator, then **Connected** (13 px `subline`,
   6 px spacing). Without a battery report the line still reads "Connected".
2. **Tiles:** icon (22 px) over a centered 13 px medium label, 72 px tall (St adds the 12/10 px
   vertical padding to `min-height: 50px`), radius 20, 8 px gaps. Up to four share a row equally
   (`(344 − 8·(n−1)) / n`, floored); one or two tiles are each half the row (168 px). Labels are short
   (**Locate**, **Files**); the accessible name keeps the long form (**Locate phone**). The Files tile's
   pending and error labels are unchanged ("Opening Files…", "Files unavailable") and wrap if needed.
3. Mockup A also draws **Send** and **Clipboard** tiles. They wait for the daemon to support
   `kdeconnect.share` and `kdeconnect.clipboard`; with them the row becomes four quarter-width tiles
   with no layout change.
4. **Tests:** `tools/phone-ui-test.js` (short label vs accessible name, half-row tiles, vertical stack,
   "Connected" with no battery); probe phone-link checks tile size, centering and the status text at 1
   and 1.667.

## M. Try again shows that it's working (Rev 2026-11-21)

User report: **Try again** on the paired-not-connected panel (D.2) gave no feedback; the click
looked like it did nothing.

1. When `devices.refresh()` starts a call, the button keeps its pill and accent fill but its content
   becomes the 16 px `WaitingArc` (in the button's `-st-accent-fg-color` ink) and **Searching…**,
   8 px apart. With animations off the arc stays still, as everywhere else. If `refresh()` returns
   false (no service) nothing changes.
2. While searching, more clicks do nothing, the button keeps key focus (same focus key `refresh`), and
   its accessible name is "Searching for <phone name>".
3. Searching lasts 5 s. If the phone connects first, the panel moves to the connected view as now. If
   it doesn't, the button returns to **Try again** and the header subline reads **Still not connected**
   instead of "Not connected" until the panel closes or the view leaves this state.
4. The panel keeps this as its own state (part of the render signature, so a re-render mid-search
   keeps the spinner); closing the panel, leaving the disconnected view, switching phones in the
   chooser and `destroy()` clear it and remove the GLib timeout.
5. **Tests:** `tools/phone-ui-test.js` covers spinner + label on click, ignored second click, no change
   when `refresh()` returns false, timeout back to Try again + "Still not connected", and cleanup on
   close.

## N. Invisible preview filler doesn't open blank lines (Rev 2026-11-28)

User screenshot: an expanded Gmail card from the phone (a marketing email) had ~16 empty lines
between its 3-line body and its action buttons. Marketing emails pad their preview text with
hundreds of invisible characters (U+200C, U+034F, U+00A0 and spaces); Android passes them on, and
Pango wraps them into blank lines. The collapsed card's `\s+` folding doesn't catch them either
(Pango test at card width: 3 lines plain, 8 with the filler, 6 after `\s+` folding).

1. `lib/phoneNotificationSections.js` `foldPhoneNotificationBody()` also
   - removes characters that never show: U+034F, U+00AD, U+061C, U+115F, U+1160, U+17B4, U+17B5,
     U+180E, U+200B, U+200E, U+200F, U+2060-U+2064, U+3164, U+FEFF, U+FFA0;
   - treats U+200C and U+200D as filler when they touch whitespace, a line break, the start or the
     end of the text: any run of whitespace (`\s`, which covers U+00A0, U+2028 and U+2029) mixed with
     them becomes one space, and the ends are trimmed of both. A ZWJ inside an emoji sequence
     (👨‍👩‍👧) and a ZWNJ between two letters (Persian `می‌خواهم`) stay.
2. The expanded phone card uses the same function (`features/notifications.js` `_syncPhoneBody`), so
   the expanded and collapsed bodies hold the same text; only wrapping and ellipsizing differ.
   `Message.body` itself stays untouched, as now. Computer notifications are unchanged.
   - Fold the notification's untruncated body (`message.notification.body`), then apply the same
     display limit stock applies to `Message.body` (850 graphemes in Shell 51, through stock's own
     helper if it exports one), so filler doesn't use up the budget and hide the text after it.
     Markup handling stays as stock's.
   - Any `notify::body` on the message invalidates the cached folded text, so a raw rewrite by stock is
     always replaced, even when the folded text is the same as before.
   - A soft hyphen that is part of a URL is dropped like any other (review finding, accepted).
3. **Tests:** `tools/phone-notification-sections-test.js`: a body padded with 150x `' \u034F\u200C\u00A0'`
   (plus a trailing `\u2007\u200B` run) folds to the plain text; the emoji ZWJ and Persian ZWNJ
   cases stay intact; the expanded-card assertion expects the folded text; text placed after 450
   filler units still shows (budget applied after folding); a body update that adds only filler
   (same folded text) still leaves the label folded.

## O. Notification fill on the pill (Rev 2026-11-30, user: the buzz + glow is "definitely too subtle"; chose B from live variants)

The user watched real phone notifications arrive and found the Phone Link pill's glow (spec 85 Rev 3) plus spec 91's P5 Buzz
too subtle. They compared variants live in a nested shell and chose **B: the pill fills solid, keeping the glow**.
Rejected: A (accent mixed 40% into the pill's resting gray, plus glow) read as a muddy, disabled gray-blue on the
light taskbar; the glow alone barely shows on a light bar.

**Look.** For a short time the pill takes its **checked** look (the look it has while the Phone Link panel is open):
fill `-st-accent-color` (dynamic color: `primary`) and glyph `-st-accent-fg-color` (`onPrimary`). P5 Buzz plays on
the glyph over the fill (the motion overlay already draws in the glyph's current foreground color). The spec 85 Rev 3 glow
still plays below the pill, unchanged. The fill sharing the checked color is intended: it's brief, and the user
accepted it. While the pill is checked, the layer stays transparent so hover and active tints show, and closing
the panel during an alert reveals the layer at its current opacity.

Implement it as an **accent layer inside the pill**, not as a theme-node transition on the pill. St cancels a
running CSS transition on any restyle of the pill (`st_theme_node_transition_update` stops a transition whose new
node differs once time has elapsed), and the pill restyles mid-fade: the glow hiding gives the pill `:first-child`,
and hover changes it. The first implementation snapped back ~50 ms into the fade for that reason.
- A `St.Widget` with style class `andromeda-taskbar-phone-alert-fill` as the **first child of the pill's face**
  (below the glyph and the motion overlay), expanding to the face, `opacity: 0` and hidden at rest, hidden from pick,
  `accessible_role` REDUNDANT_OBJECT plus a persistent `add_accessible_state(Atk.StateType.HORIZONTAL)` (AGENTS.md).
- Its color is the pill's checked fill: `stylesheet.css` `background-color: -st-accent-color` and the pill's
  `border-radius` (20px, bottom and side); `features/dynamicColor.js` `c.primary`. No hover/active mixes: the layer
  covers the unchecked pill while it shows.
- The glyph takes the checked glyph color through a class on the phone button,
  `andromeda-taskbar-phone-alert` (`-st-accent-fg-color`; dynamic color `c.onPrimary`; light and dark), added when
  the fill starts and removed when the fade-out is halfway. Icon colors don't transition in St; it switches once.
- Only the phone pill gets the layer and class; the Apps launcher never does.

**Motion.** Clutter eases on the layer's `opacity` (they're immune to restyles and start from the current value):
- In: `show()`, ease opacity to 255 over 150 ms (`EASE_OUT_QUAD`).
- Hold: full until **1200 ms after the arrival** (the out ease's `delay`, or a `GLib.timeout_add` with
  `adjustAnimationTime(1200)`; eases already follow the animation scale).
- Out: ease to 0 over 450 ms (`EASE_IN_OUT_QUAD`), then `hide()`. The glyph class comes off when the fade is halfway.
  The fill is gone ~1650 ms after the arrival.
- A new buzz while a fill is holding or fading (possible after P5's 1500 ms rate limit) removes all transitions and
  pending timeouts and starts again from the layer's **current** opacity: it eases back up to 255 (150 ms), so it
  never snaps. Never more than one pending timeout per bar.

**When.** Exactly when the spec 85 Rev 3 glow plays: same call site in the bar's `buzzPhone()`, same
`taskbarPhoneGlowAllowed()` gate (High Contrast, animations off, reduced motion, menu open, unmapped or hidden bar
all skip it; it isn't queued). A skipped buzz never fills. The Phone Link panel being open doesn't stop it (the
pill is already checked, so nothing visible changes but the buzz).

**Ending at once.** Everywhere the phone glow is stopped at once (`stopNotificationGlow(this._phoneGlow)`: the pill's
menu opening, Phone Link turning off, the pill hiding, High Contrast turning on, animations off or reduced motion
turning on, the bar being destroyed, and `disable()`), also stop the fill: remove its transitions and timeout,
opacity 0, `hide()`, glyph class off. Share one helper (e.g. `_stopPhoneAlert()`) that stops glow and fill together.

**Unchanged.** The pill's size, position, hover/checked behavior, the glow's look and timing, P5's frames, trigger,
rate limit and skip rules. No new key or prefs row. CSS only for colors, so display scale and Large Text need nothing
new; check the fill at 1, 1.667 and 2 anyway (it's the pill's own background, so it can't misalign).

**Checks.** Extend the buzz part of `tools/probe/taskbarIconMotion.js` (bottom and side):
- after a buzz through the notifications path, the fill layer is visible with opacity > 0 within 300 ms and the
  phone button has `andromeda-taskbar-phone-alert`;
- at ~600 ms the layer's opacity is 255, its theme-node background color equals the pill's checked fill (read while
  the panel was open earlier in the probe), and the glyph's foreground color equals the checked glyph color;
- mid-fade: sample at ~1300 ms and ~1450 ms after the arrival; both opacities are strictly between 0 and 255 and the
  second is lower (this fails if anything cuts the fade short, e.g. the glow hiding at ~1250 ms);
- by 2000 ms the layer is hidden at opacity 0 and the glyph class is gone;
- a second buzz during the fade (after the 1500 ms rate limit, while opacity is between 0 and 255) eases up from
  that opacity: the next sample is higher than the one before, never a jump straight to 255;
- High Contrast on: the layer never shows (track `notify::visible`), while the buzz still plays;
- opening the pill's menu during the hold hides the layer at once.
Update unit doubles that stub `_phoneGlow` so they also accept the fill layer and the stop helper.

## P. Open link on phone cards (Rev 2026-12-07, user request)

User (2026-12-07): "if you click on notifications from the phone that contains links (like reddit), are you able to
open them through the computer with andromeda?" Today you can't. KDE Connect sends a notification's app name, title,
text, action labels and reply token, never its tap target (an Android intent, not a web address), and the daemon gives
phone cards no default action. What we can do: when a phone card's own text holds a web link, add a button that opens
it in the computer's default browser. Apps that write the address into the text (chat apps, texts, some email
previews) get the button. Reddit's post alerts, which show only a title, don't; that is a protocol limit, not a bug.

Precedent: Android's Smart Actions put an "open link" chip on notifications whose text has a URL, and spec 92 already
adds a Copy chip to the same cards. Same rule as spec 92: a wrong button is worse than none, so every unclear case
gets no button. The user also asked (same day) that **clicking the card** opens the link, not only the button.

1. **Which notifications.** The mirrored phone notifications that section H.1 puts in a phone section (our app ID, id
   `<deviceId>|<remoteId>`), except `pair-request` and `call`, and except a card whose body is
   `HIDDEN_PHONE_CODE_BODY` (the phone hid its content). Computer notifications are unchanged. No pairing check
   in the Shell: the daemon forwards notification packets only from trusted (paired) devices
   (`connect/daemon/src/controller.rs`, `entry.trust`).
2. **Finding the link.** `findPhoneNotificationLink(title, body)` in `lib/phoneNotificationSections.js` (pure, no new
   `gi://` imports beyond `GLib`, which that module may import for `GLib.Uri`) returns `{uri, host}` or `null`.
   - Text: the title, a newline and the body, each through `foldPhoneNotificationBody()` first (it removes the
     zero-width characters that can hide inside a link).
   - Candidates: runs of non-space characters that start with `http://`, `https://` (any case) or `www.`, cut at
     `<`, `>`, `"` and whitespace. Bare domains without `www.` (`bit.ly/x`, `reddit.com/r/gnome`) don't count in this
     version: too many false positives (`file.txt`, `e.g.`, version numbers).
   - Trim from the end: `. , ; : ! ? ' "` and the curly quotes `’ ”`, then a closing `)`, `]` or `}` that has no
     matching opener inside the candidate (so `(see https://en.wikipedia.org/wiki/Mars_(planet))` keeps the inner
     pair). Repeat until nothing changes.
   - Skip a candidate that ends in `…` or `...` after trimming: the phone cut it, so it would open the wrong page.
   - `www.` candidates get `https://` in front.
   - Parse with `GLib.Uri.parse(text, GLib.UriFlags.NONE)`; any error drops the candidate. Keep it only when the
     scheme is `http` or `https`, the host contains a dot, there is no user info (`https://bank.com@evil.example` is
     dropped: the label would name the wrong site), and the whole string is at most 2048 characters.
   - Links that are equal after these steps count once. **Exactly one** distinct link gives a result; none or two or
     more give `null` (marketing text with an unsubscribe link, or a message listing several links, is unclear).
   - `host`: the parsed host, lowercased, through `GLib.hostname_to_ascii()` (punycode, so a look-alike letter can't
     pass for a known site), without a leading `www.`.
3. **The button.** A notification action added in `features/phone/notifications.js` `_watch`, next to Reply, kept in
   the record (`record.link`) like `record.reply`.
   - Label `` `Open ${host}` `` (for example "Open reddit.com"); `Open link` when `host` is longer than 30 characters.
     Accessible name `` `Open link to ${host}` ``. One template literal each (AGENTS.md). Style the button with
     `styleNotificationCardAction(button, false, accessibleName)` (`lib/notificationCardContent.js`), as spec 92 does.
   - A regular button, not primary: when spec 92's Copy chip is on the same card, it stays the first and primary one.
   - Order: Copy chip (if any), then Open, then the phone's own buttons, then Reply. In the stock row the Open button
     moves to index 0, or to index 1 when a Copy button is already at index 0; a Copy chip added later moves to 0
     itself, so the order holds whichever feature adds first.
   - Shell 51 lays out at most three buttons. When the card has more than three actions, the Open button goes to the
     `addOverflowButton` row (`lib/notificationOverflow.js`) at the start, after a Copy button already there. Add
     whatever option that function needs for "after the Copy button"; spec 92's behavior must not change.
   - Shown wherever card actions show today (tray cards; banners once expanded).
4. **Clicking it.**
   - Only in the user session: when `Main.sessionMode.currentMode !== 'user'`, do nothing (the feature also runs on the
     unlock dialog).
   - Parse the stored URI again and check the same scheme rule (as `canOpenQuickShareLink` does), then
     `Gio.AppInfo.launch_default_for_uri_async(uri, global.create_app_launch_context(0, -1), null, callback)`. The
     browser opens on the current desk and gets focus through the launch context.
   - The notification then closes the way any action closes it (stock: destroyed, reason DISMISSED), so the existing
     dismiss sync also clears it on the phone. That matches Android, where opening a notification removes it.
   - A launch error logs `andromeda: Phone Link could not open a link`, never the URI or the error text (which
     contains it).
   - Share one helper (`_openLink(notification)`) between the button and the card click below.
4b. **Clicking the card** (user request 2026-12-07) does the same as the button on a card that has a link: the
   browser opens the link and the card closes and is dismissed on the phone. Banners and tray cards alike, by
   pointer or touch, and Enter on a focused tray card (stock banners don't take focus; unchanged).
   - Today a click on a phone card runs stock `GtkNotificationDaemonNotification.activate()` (Shell 51
     `notificationDaemon.js`): with no default action it calls `source.open()`, which activates the Phone Link app,
     and then `MessageTray.Notification.prototype.activate()`, which emits `activated` and destroys the card
     (DISMISSED). On a card with a link, skip `source.open()` so nothing opens over the browser: give that
     notification its own `activate` (an instance property set while the card has a link) that calls `_openLink()`
     and then `MessageTray.Notification.prototype.activate.call(this)`.
   - Outside the `user` session mode, or once the feature is off, that override calls the class's own `activate`
     (stock binds methods, AGENTS.md). It is deleted from the instance when the link goes away (item 5) and in
     `disable()`, so the card falls back to stock.
   - When the card is the top card of a collapsed phone stack (section J) in the tray, the click expands the stack
     instead (as the stack's expand pill does) and opens nothing. Decide this from the tray card alone (mapped and
     collapsed), not from whether a banner for the same notification shows.
   - Unchanged: a card without a link (stock click), a collapsed stock group (stock's click expands it), and the
     close, expand and action buttons.
5. **Updates.** The phone re-posts a changed notification with the same id, and stock updates the card in place
   (new title/body, actions cleared and re-added). On `notify::title`, `notify::body` and `action-removed` for our
   own action, queue one idle per notification (coalesced, removed in `disable()` and on destroy) that re-runs
   `findPhoneNotificationLink`: add the button, change its label if the link changed, or remove it with
   `notification.removeAction()`, and set or delete the card-click override with it. A card never gets two Open
   buttons.
6. **Privacy.** Links, titles and bodies are never logged, stored or sent anywhere. Detection runs in the Shell on
   text it already has. Unit-test fixtures are made up.
7. **Lifetime.** Part of Phone Link; no new key or preferences row. `disable()` (and Phone Link turning off) removes
   every Open button, card-click override and pending idle, like the Reply buttons today.
8. **Display scale and Large Text.** Stock buttons sized by their labels; nothing set from JS. Check the label fits
   at 1, 1.667 and 2 and with Large Text (a long host falls back to "Open link").
9. **Tests.**
   - `tools/phone-notification-sections-test.js`: `https://www.reddit.com/r/gnome/comments/abc/` → host
     `reddit.com`; `www.example.com/a` → `https://www.example.com/a`; trailing `.`, `),` and `”` trimmed; the
     Wikipedia `(planet)` link kept whole; `HTTPS://Example.COM` → host `example.com`; a link split by U+200B
     joined back; `https://x.example/abc…` → `null`; two distinct links → `null`; the same link in title and body
     → one result; `ftp://`, `javascript:`, `file:`, `https://localhost/` and `https://user@bank.example` → `null`;
     a non-ASCII host comes back in punycode; a 2049-character link → `null`; plain text and bare `reddit.com` →
     `null`.
   - `tools/phone-shell-test.js` (it covers Reply today): the Open action is added with the right label,
     sits after a Copy action and before the phone's own, moves to the overflow row with four actions, is replaced
     when the body changes, removed when the link goes away, and removed in `disable()`; clicking outside `user`
     mode launches nothing. Card click: `notification.activate()` on a card with a link launches the link once,
     never calls `source.open()`, and destroys the card with DISMISSED; on a card without a link, after the link is
     removed by an update, after `disable()` and outside `user` mode, it runs the stock `activate` (`source.open()`).
   - Nested check (`tools/phone-demo.sh`, pair, then `tools/fake-phone.sh notify "Sam" "look at
     https://www.reddit.com/r/gnome/" "Messages"`): the card shows "Open reddit.com", clicking it opens the default
     browser and the card leaves the tray and the fake phone gets `closeNotification`. Send it again and click the
     card body instead (tray card and banner): same result, and the Phone Link app doesn't open. A second
     notification with no link has no button and its card click behaves as before.
   - Add a probe step for the overnight sweep (fake notification with a link, assert the action label) and list it in
     `tools/probe/coverage.json`.
10. **Out of scope.** Opening the phone app's own target (needs the intent, which the protocol doesn't carry); bare
    domains and link shorteners without `www.`; links in computer notifications; showing a chooser when there are several links.

## Q. Send tile on the connected card (Rev 2026-12-21, user lifted the feature freeze for this item)

Section L.3 left room for **Send** until the daemon could send files. It can (spec 60, Phone Link file sending), so the
connected card gets the tile. No daemon, schema or settings change.

1. **Tile:** after Files and before Silent: label **Send**, accessible name **Send files to phone**, `document-send-symbolic`.
   Shown while the phone is connected and the Swoop Share feature is running, which owns the chooser and send panel. With
   Locate, Files and Silent the row is four quarter-width tiles (80 px).
2. **Click:** the card closes and the Swoop Share file chooser opens on the card's monitor. Choosing files opens the
   send panel, which starts sending to that phone over Phone Link at once: no device list, no "found" sound, no PIN.
   Progress, cancel, results and errors are the send panel's own. Canceling the chooser does nothing.
3. **Phone gone while choosing:** the send panel opens with its normal device list instead.
4. **A send already running:** its panel opens, as from the Swoop Share tile.
5. **Files tile labels:** "Opening…" and "Can’t open" fit the narrower tile. The accessible names keep "Opening Files…"
   and "Files unavailable".
6. **Tests:** `tools/quick-share-test.js` (direct send, the chosen one of two phones, fallback to the list); probe
   `phoneLink` (tile order, sizes, unclipped labels, the click).

**Known limits:**
- With a chooser already open from Quick Settings, Send does not open a second one.
- The send waits for the panel's nearby discovery to start, as picking the linked row does. If Connect is slow to answer, so is the send.
- If the phone disconnects in the moment between the chooser closing and the send starting, the panel says it couldn't send.
- Turning Swoop Share off while the card is open leaves the tile until the card's next update; clicking it only closes the card.

## Out of scope

- Phase 3 (separate spec if wanted): phone apps in a window (scrcpy `--new-display
  --start-app`, app list from `scrcpy --list-apps`), which is what Google's pill really opens.
- Continue-activity suggestions, hotspot, Wi-Fi and DND sync.
- GSConnect's messaging window is GTK3 and looks stock; restyling it is later work.

**Mockups** (canvas section "Phone Link", 2026-11-12): `PhoneConnected` (panel open above the pill,
state 1, with the phone drop-down chevron), `PhonePill` (idle, hover, open, not connected, no phone;
light and dark), `PhoneStates` (states 2-4 plus pairing: name, key, "Waiting for your phone", Cancel).
Tiles 64 high, radius 20, gap 8; Messages row 56; header avatar 48 on `tile`. Not drawn: the
side-bar pill and the daemon-failed state (5), which reuses state 2's layout. `PhoneStates`
also has the missing-packages card and the sshfs note (G.1).
