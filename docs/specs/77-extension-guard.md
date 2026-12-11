# 77. Extension guard

User request 2026-11-20, from a survey of the most-downloaded extensions on
extensions.gnome.org (EGO, top 100 by downloads plus the trending list):

- Extensions that do something Andromeda already does, plus a few that fight Andromeda's
  shell (shell theme, motion, overview, lock screen, top bar, clock): **cannot be installed or
  enabled** while Andromeda runs.
- Some popular extensions that are untested with Andromeda: **may be enabled**, with a warning that they
  are untested and may not work.
- In Picture and WallShader are compatible: nothing happens.
- Follow-up the same day: a block lifts while the Andromeda switch for the same feature is off,
  and a Developer mode switch lifts every block after warning that it can make the desktop unusable.
  Turning developer mode on, and each blocked extension enabled under it, needs authentication.

Andromeda never imports, calls into or patches another extension's code. It only uses the
Shell's own extension manager and install path, matched by uuid.

## Lists (`lib/extensionGuard.js`, exported constants)

### Blocked: `BLOCKED_EXTENSIONS`, uuid → what Andromeda already has

The value is the text after "Andromeda already has" in the messages below.

| uuid | Name | Andromeda has |
|---|---|---|
| `dash-to-dock@micxgx.gmail.com` | Dash to Dock | a taskbar |
| `ubuntu-dock@ubuntu.com` | Ubuntu Dock | a taskbar |
| `dash-to-panel@jderose9.github.com` | Dash to Panel | a taskbar |
| `dash2dock-lite@icedman.github.com` | Dash2Dock Animated | a taskbar |
| `window-list@gnome-shell-extensions.gcampax.github.com` | Window List | a taskbar |
| `apps-menu@gnome-shell-extensions.gcampax.github.com` | Apps Menu | a launcher |
| `arcmenu@arcmenu.com` | ArcMenu | a launcher |
| `appindicatorsupport@rgcjonas.gmail.com` | AppIndicator and KStatusNotifierItem Support | a system tray |
| `ubuntu-appindicators@ubuntu.com` | Ubuntu AppIndicators | a system tray |
| `caffeine@patapon.info` | Caffeine | Keep display on in Quick Settings |
| `gsconnect@andyholmes.github.io` | GSConnect | Phone Link |
| `clipboard-indicator@tudmotu.com` | Clipboard Indicator | clipboard history |
| `clipboard-history@alexsaveau.dev` | Clipboard History | clipboard history |
| `pano@elhan.io` | Pano | clipboard history |
| `ding@rastersoft.com` | Desktop Icons NG | desktop icons |
| `gtk4-ding@smedius.gitlab.com` | Gtk4 Desktop Icons NG | desktop icons |
| `add-to-desktop@tommimon.github.com` | Add to Desktop | desktop icons |
| `workspace-indicator@gnome-shell-extensions.gcampax.github.com` | Workspace Indicator | desks |
| `space-bar@luchrioh` | Space Bar | desks |
| `tiling-assistant@leleat-on-github` | Tiling Assistant | window layouts |
| `tiling-assistant@ubuntu.com` | Ubuntu Tiling Assistant | window layouts |
| `tilingshell@ferrarodomenico.com` | Tiling Shell | window layouts |
| `gTile@vibou` | gTile | window layouts |
| `wintile@nowsci.com` | WinTile | window layouts |
| `nightthemeswitcher@romainvigier.fr` | Night Theme Switcher | a dark theme schedule |
| `mediacontrols@cliffniff.github.com` | Media Controls | media controls |
| `mediashell@wstxda.github.com` | Media Shell | media controls |
| `gnome-shell-screenshot@ttll.de` | Screenshot Tool | screen capture |
| `EasyScreenCast@iacopodeenosee.gmail.com` | EasyScreenCast | screen capture |
| `wiggle@mechtifs` | Wiggle | Magic Pointer |
| `text-scaler@gnome-shell-extensions.mariospr.org` | Text Scaler | Large Text |
| `user-theme@gnome-shell-extensions.gcampax.github.com` | User Themes | its own shell theme |
| `bluetooth-quick-connect@bjarosze.gmail.com` | Bluetooth Quick Connect | Bluetooth in Quick Settings |
| `impatience@gfxmonk.net` | Impatience | an animation speed setting |
| `vertical-workspaces@G-dH.github.com` | V-Shell | its own overview |
| `lockscreen-extension@pratap.fastmail.fm` | Lockscreen Extension | its own lock screen |
| `CustomizeClockOnLockScreen@pratap.fastmail.fm` | Customize Clock on Lock Screen | its own lock screen |
| `wack-lockscreen-clock@rinzler69-wastaken.github.com` | WACK - Sonoma Lockscreen | its own lock screen |
| `lock-guard@fthx` | Lock Guard | its own lock screen |
| `hidetopbar@mathieu.bidon.ca` | Hide Top Bar | its own top bar |
| `weatheroclock@CleoMenezesJr.github.io` | Weather O'Clock | its own clock |

Display names come from the extension's `metadata.name` when it is installed, else the Name
column (keep it in the table as `{name, has, keys?}`).

### Blocks that depend on a switch: `keys`

Some blocked extensions duplicate an Andromeda feature that has a visible switch in preferences.
Each such entry lists `keys`. The block applies only while **every** listed key is true. When the
user turns off any of them, the extension may be installed and enabled. Turning the switch back
on blocks it again (F).

| uuids | `keys` | Prefs row (from `lib/settingsIndex.js`) |
|---|---|---|
| AppIndicator, Ubuntu AppIndicators | `system-tray-enabled` | Top Bar > System tray |
| Clipboard Indicator, Clipboard History, Pano | `clipboard-enabled` | Clipboard history |
| Desktop Icons NG, Gtk4 Desktop Icons NG, Add to Desktop | `desktop-icons-enabled` | Home screen > Desktop icons |
| GSConnect | `phone-enabled` | Devices > Phone Link |
| Media Controls, Media Shell | `media-chip-enabled` | Top Bar > Media chip |
| Wiggle | `magic-pointer-enabled`, `magic-pointer-wiggle` | Glint > Wiggle to start |

Every other blocked entry has no `keys` and is always blocked: its Andromeda counterpart has no
switch (taskbar, launcher, window layouts, Keep display on, desks, screen capture, Large Text,
dark theme schedule, which is a schedule, not an off switch) or it clashes with the shell itself (User
Themes, Bluetooth Quick Connect, Impatience, V-Shell, the lock-screen group, Hide Top Bar,
Weather O'Clock). Before writing the table into code, check each key name and its row in
`prefsPages.js` / `lib/settingsIndex.js`. If a row is missing from the settings index, open
its page instead (D).

GSConnect with Phone Link off: the existing `lib/phoneConflict.js` handling still applies. Check
that `andromeda-connectd` doesn't keep the KDE Connect port while `phone-enabled` is false. If it
does, note it in the commit message; don't fix it here.

`isBlocked(uuid)` = in `BLOCKED_EXTENSIONS`, developer mode (G) off, and every listed key true.
Every check in A, B and the startup sweep uses `isBlocked()`, never the raw list.

Not blocked on purpose: `live-lockscreen@nick-redwill` (spec 75 made it work). The existing
GSConnect and Night Theme Switcher handling (`lib/phoneConflict.js`, `features/darkTheme.js`)
stays. It still covers a KDE Connect or GSConnect daemon running outside the Shell, and an
extension enabled while the guard key is off.

### Untested: `UNTESTED_EXTENSIONS`, uuid → name

| uuid | Name |
|---|---|
| `just-perfection-desktop@just-perfection` | Just Perfection |
| `blur-my-shell@aunetx` | Blur my Shell |
| `Vitals@CoreCoding.com` | Vitals |
| `drive-menu@gnome-shell-extensions.gcampax.github.com` | Removable Drive Menu |
| `rounded-window-corners@fxgn` | Rounded Window Corners Reborn |
| `rounded-window-corners@ztrahmet.github.io` | Rounded Window Corners Native |
| `rounded-window-corners@yilozt` | Rounded Window Corners |
| `rounded-windows@marcosgt.github.io` | Rounded Window Corners Gnome 50 |

### Compatible: `COMPATIBLE_EXTENSIONS` (documentation only, no behavior)

`in-picture@filiprund.cz`, `wallshader@wallshader.github.io`, `live-lockscreen@nick-redwill`.

Any uuid in none of the lists: nothing happens.

## Feature

`features/extensionGuard.js`, `ExtensionGuardFeature`, registry entry
`['extension-guard', ['extensionGuard.js', 'ExtensionGuardFeature'], ['user', 'unlock-dialog']]`. Key
`extension-guard-enabled` (b, default true), **no prefs row**. Add it to "Simpler preferences"
in `docs/specs/README.md`. The user-facing control is Developer mode (G), not this key.
The guard continues to enforce blocks while the session is locked.

The constructor only stores state. `enable()` does the work below, and `disable()` undoes every
patch and disconnects every signal. A blocked extension that was turned off stays off after
`disable()`. The user can turn it back on once Andromeda is off.

### A. Enabling is refused

1. **Instance patch** `Main.extensionManager.enableExtension(uuid)`: for a blocked uuid it
   returns `false` without touching settings and shows the blocked notification (D). This covers
   the Extensions app, Extension Manager, `gnome-extensions enable` (all D-Bus
   `EnableExtension`) and the stock install dialog (`extensionDownloader.js`, which treats `false`
   as `ENABLE_FAILED`). Every other uuid, and every call once the feature is off, goes to the
   stored original (AGENTS.md: patched methods can still be called after disable()).
2. **Settings path:** something can also write `enabled-extensions` directly (dconf-editor,
   `gsettings`, a sync tool), which runs stock `_onEnabledExtensionsChanged` and enables the
   extension without calling `enableExtension`. Connect
   `Main.extensionManager` `extension-state-changed` with `connectObject`. When a blocked uuid
   reaches `ACTIVATING` or `ACTIVE`, queue its removal: one `GLib.idle_add`, coalescing every uuid
   that arrives before it runs. Never call into the manager from inside the signal, since it emits while
   holding `_enableExtensionMutex`. The idle calls the **original** `disableExtension(uuid)`. That
   removes the uuid from `enabled-extensions` and adds it to `disabled-extensions`, which the manager
   honors before `enabled-extensions` (`_getEnabledExtensions`), so the extension stays off
   on the next login even if something adds it to `enabled-extensions` again. Then the idle shows
   notification D. The extension may run for one main-loop turn; that is accepted.
3. **Startup sweep:** in `enable()`, queue the same idle for every blocked uuid whose
   `lookup(uuid)?.state` is `ACTIVE` or `ACTIVATING`, or that is in `enabled-extensions` and not in
   `disabled-extensions`. Extensions after Andromeda in the enable order are caught by step 2.
   Use the same idle source; remove it in `disable()`.
4. Don't uninstall anything; Andromeda only keeps the extension off. System-wide
   (`ExtensionType.SYSTEM`) extensions are turned off the same way.

### B. Installing is refused

Instance patch `Main.shellDBusService._extensionsService.InstallRemoteExtensionAsync`.
`Gio.DBusExportedObject.wrapJSObject` looks the method up on the object at call time
(`this[\`${methodName}Async\`]` in GJS), so the instance property is used. For a blocked uuid:
don't download, show notification D, and reply `invocation.return_value(new GLib.Variant('(s)',
['cancelled']))`, the same reply as the stock dialog's Cancel. Other uuids and calls once the feature is off go
to the stored original. On disable, `delete` the instance property if the stock object had none of its
own (it is a class method), else restore the stored value. If `_extensionsService` or the method is
missing (Shell change), log once and skip B; A still keeps the extension off once installed.

The user can still unpack an extension by hand or with `gnome-extensions install`. A then keeps it
off.

### C. Untested warning

On `extension-state-changed`, when an untested uuid becomes `ACTIVE`:

- After startup, while the user is enabling it now: always show notification E.
- During startup, when it was already enabled: show E only if the uuid is not in
  `extension-warnings-shown`, so an already-enabled extension warns once, not at every login.
  "Startup" means Andromeda's `enable()` ran less than 10 s ago, or `Main.layoutManager` hasn't
  emitted `startup-complete` yet. Use whichever the code already uses for the same check.
- After showing E, add the uuid to `extension-warnings-shown` (as, default `[]`, no row). Write
  only when the list changes.
- The enable is never blocked or undone.

### D / E. Notifications

One `MessageTray.Source({title: 'Andromeda', icon})` with the same icon as
`features/sessionRestore.js`, created on first use, destroyed in `disable()`. Coalesce: one
notification per uuid per idle. If several uuids land in the same idle, show one notification
per uuid, not a combined one.

- **D (blocked):** title `"<Name> can't be turned on"`, body `"Andromeda already has <has>, so
  <Name> stays off."`. Urgency normal.
  - Entry with `keys`: add `" To use <Name>, turn off <Row title> in Andromeda settings."` and
    one action **Open Settings**. It sets `prefs-initial-page` to `<page>/<id>` of that row's
    `lib/settingsIndex.js` entry (or the page alone if there is no entry) and calls
    `extension.openPreferences()`, the same way as `features/appDrawer.js` `_openSetting`.
  - Entry without `keys`: no action.
- **F (blocked again):** sent when turning a switch back on (or developer mode off) turns an
  extension off. Title `"<Name> was turned off"`, body `"Andromeda's <Row title> is on again, and
  it does the same thing."` for a switch, or `"Developer mode is off."` for G. No actions.
- **G (unsupported, developer mode):** title `"<Name> isn't supported"`, body `"Developer mode is
  on. <Name> replaces part of Andromeda and can make your desktop unusable. If something
  breaks, turn it off in Extensions."`. Sent on the same rules as E (every user enable, once per
  uuid at startup, sharing `extension-warnings-shown`). Urgency high.
- **E (untested):** title `"<Name> hasn't been tested with Andromeda"`, body `"It may not work as
  expected, or may stop parts of Andromeda from working. If something breaks, turn it off in
  Extensions."`. No actions. Urgency normal.

American English; no em dashes in visible text.

### F. Switches and developer mode change

Connect `changed::<key>` for every key in the `keys` column and for
`extension-guard-developer-mode` (`connectObject`). On a change, queue the same idle as A.2. Then
every uuid that is now `isBlocked()` and `ACTIVE`/`ACTIVATING` is turned off with the
original `disableExtension` and gets notification F. Uuids that are no longer blocked are left alone.
Andromeda never enables them itself; the user does that in Extensions.

A uuid that became unblocked is still in `disabled-extensions` from an earlier block.
Stock `enableExtension` already removes it from there, so the normal Extensions switch works.
Nothing else is needed.

### G. Developer mode

Key `extension-guard-developer-mode` (b, default false), with a prefs row on the **About** page:
a new group **Developer** at the end of the About page.

- `Adw.SwitchRow` title `Developer mode`, subtitle `Allow extensions that Andromeda blocks`.
- Turning it **on** opens an `Adw.AlertDialog` first (same pattern as "Uninstall Andromeda?"):
  heading `Turn on developer mode?`, body `Andromeda will stop blocking extensions that duplicate
  or replace its features. They aren't tested with Andromeda and can make your desktop
  unusable. If that happens, turn them off in Extensions.`, responses `Cancel` (default,
  close) and `Turn On` (destructive). Turn On then asks for **authentication** (H) and writes the
  key only if that succeeds. On Cancel, a canceled or failed authentication, the switch goes back off
  without writing. Guard the switch handler so setting it back doesn't reopen the dialog.
- Turning it **off** writes the key at once, with no dialog and no authentication. F then turns off the
  blocked extensions that are running and clears `extension-guard-allowed`.
- While on, `isBlocked()` is false for every uuid, but each blocked extension still needs its
  own authentication before it runs (H). Each blocked extension that becomes `ACTIVE` gets
  notification G. Untested (E) warnings still show as before.
- Add the row to the settings index as an entry that **opens the row in preferences**, never as
  a `switch`, so drawer search (spec 65 Rev 1) can't flip the key without the dialog and the
  authentication.

### H. Authentication

User request: turning on developer mode needs authentication, and so does **every** blocked
extension enabled under it.

- **Polkit actions:** add two actions to `helper/io.github.kentallenduke.Andromeda.policy`, both
  `allow_any`/`allow_inactive` `no` and `allow_active` `auth_admin` (no `_keep`, so every
  request asks):
  - `io.github.kentallenduke.Andromeda.developer-mode`: description `Turn on Andromeda developer
    mode`, message `Authentication is required to allow extensions that Andromeda blocks`.
  - `io.github.kentallenduke.Andromeda.unsupported-extension`: description `Turn on an extension
    that Andromeda blocks`, message `Authentication is required to turn on an extension that
    Andromeda doesn't support`.
  No exec path: nothing runs as root. The check is `CheckAuthorization` on the system bus with
  flags `1` (AllowUserInteraction), so the Shell's own polkit agent shows the password dialog.
  Reuse or generalize `checkWifiDirectAction` in `lib/adminHelper.js`. Pass the extension's
  display name in `details` (`andromeda.extension`) so the message can name it if the agent shows details.
  Allowed means `allowed && !challenge`.
- **Action not installed:** the policy ships with the system package (`tools/package-test.sh`
  stages it). If polkit reports the action isn't registered, treat it as not allowed. In prefs,
  show a toast `Needs Andromeda's system package` and leave the switch off. In the Shell, send D
  with the body `"Developer mode needs Andromeda's system package."`. Never fall back to no
  authentication.
- **Developer mode (prefs):** after the dialog's Turn On, call the check for
  `...developer-mode` from prefs. On success, write `extension-guard-developer-mode`.
- **Each blocked extension (Shell), while developer mode is on:**
  - Key `extension-guard-allowed` (as, default `[]`, no row): uuids the user authenticated for.
    A uuid in it may run without asking again, including at every login. It is removed when the
    extension is turned off (state leaves `ACTIVE` because the user disabled it, not at Shell shutdown;
    check `extension.enabled`). The whole list is cleared when developer mode turns off.
  - Patched `enableExtension(uuid)` for an installed, blocked uuid not in the list: show its guard-list name
    in a confirmation dialog. Continue starts authorization in an unlocked session. Only one request can be pending.
    Return `true` without writing settings, including if the session locked during the download or another
    confirmation or authorization is pending. The stock installer reports the successful download and the
    extension stays off. The user can retry in Extensions when authorization is available.
    On success, add the uuid to the list, then call the original
    `enableExtension(uuid)`. On cancel or failure, emit `extension-state-changed` for that
    extension once in an idle, so the Extensions app switch flips back.
  - Install (B) for a blocked uuid: pass through to stock. The stock dialog then calls
    `enableExtension`, which asks as above, so a blocked extension is installed but stays off until
    authenticated.
  - Settings path (A.2) and startup sweep (A.3): a blocked uuid that isn't in the list is turned
    off as before, with D's body `"Turn it on in Extensions to authenticate."`. Never prompt for a
    password at login or from a settings write.

- Developer mode is a user-controlled setting. Its authentication prompt protects against
  accidentally turning on developer mode or enabling a blocked extension. Code running as the
  user can write both dconf keys, edit `enabled-extensions` or remove Andromeda. The prompt
  provides no protection against such code. Document this in a code comment.
- The policy change only takes effect after the system package is reinstalled (sudo). List that
  in the commit message. Claude asks the user to do it; it isn't run unattended.

**Security lows (2026-11-23)** — Fixed L2 and L3. Missing extensions use the stock enable result.
Lock cancels pending authentication and keeps extension blocks in effect.

**Batch c1 review, round 1.** Installed extensions that still need authorization get the deferred-enable
result while locked or while another request is pending. Polkit receives the guard-list name in
`andromeda.extension`. The helper retries without details if the authority rejects them.

## Rev 2: Andromeda itself (2026-11-30)

User request 2026-11-30: "add a guard ... where you can't turn off andromeda unless you go through the
uninstall flow. When the user clicks on the toggle to turn off andromeda, a notification should show up
prompting them to uninstall using the andromeda uninstaller to ensure a clean uninstall and revert back to
GNOME defaults." User choices the same day: no "Turn off anyway" action; the Extensions app's Remove button is
guarded too. Target: 1.0 Beta 4.

Why: turning Andromeda off in the Extensions app runs `disable()`, which undoes the in-session changes but
leaves everything only Uninstall (spec 28) undoes: the login screen, boot animation, cursor theme copies,
Flatpak overrides, `gtk.css` blocks and Andromeda's files. Remove is worse: stock `uninstallExtension`
deletes the children of `extension.dir` through a symlink (spec 28's first rule) and skips every cleanup.

Stock paths (GNOME Shell 51, Extensions app 50): the Extensions app switch, Extension Manager and
`gnome-extensions disable` all call D-Bus `DisableExtension`, which is
`Main.extensionManager.disableExtension(uuid)`. The app's Remove button (after its own confirmation) calls
D-Bus `UninstallExtension`, which the service object
`Main.shellDBusService._extensionsService.UninstallExtension(uuid)` forwards to the module function
`ExtensionDownloader.uninstallExtension` (sync, returns a boolean).

### I. Turning Andromeda off is refused

In the existing `disableExtension` patch: when `uuid` is Andromeda's own uuid (`this._extension.uuid`) and
developer mode (G) is off, don't call the original. Return `false` and queue notification L1 and the switch
flip-back (K) in the guard's idle. The existing `_cancelRequest` behavior for other uuids is unchanged. With
developer mode on, forward to the original with no notification, so development can still toggle it.

Left alone on purpose, so a broken session always has a way out (say so in a code comment, and never
re-enable Andromeda after any of them):
- writing `enabled-extensions` / `disabled-extensions` directly (`gsettings` from a TTY, dconf-editor);
- the global Extensions switch (`disable-user-extensions`, stock `_disableAllExtensions`);
- Shell's own unload and reload paths (`unloadExtension`, `reloadExtension`), session mode changes, logout.

### J. Remove is refused

Instance patch `UninstallExtension` on `Main.shellDBusService._extensionsService`, with `_patch` like B
(`wrapJSObject` looks the method up at call time). For Andromeda's own uuid: return `false` without unloading
or deleting anything, and queue notification L2. This holds **with developer mode on too**: Remove deletes
through the development symlink. Other uuids, and every call once the feature is off, go to the original. If
the service or the method is missing, log once (like B) and skip J; I still works.

### K. The Extensions app switch flips back

`extensionRow.js` (org.gnome.Extensions 50): the switch's `state-set` handler calls `DisableExtension` and
returns `true`; the switch's `state` is bound to the extension's `state` property, and
`gtk_switch_set_state` returns early when the state doesn't change. A refused disable therefore leaves the
switch half moved (`active` off, `state` on), and re-emitting an unchanged `extension-state-changed`
doesn't move it.

To flip it back, in the idle after the refusal, emit `ExtensionStateChanged` twice on the D-Bus object only
(`Main.shellDBusService._extensionsService._dbusImpl.emit_signal`, signature `(sa{sv})`, as stock
`_extensionStateChanged` builds it with `ExtensionUtils.serializeExtension` from
`resource:///org/gnome/shell/misc/extensionUtils.js`): first a serialized shallow copy of the extension
whose `state` is `ExtensionState.INACTIVE`, then the real extension. Never emit a fake state on
`Main.extensionManager`: Shell and other extensions listen to it. If `_dbusImpl` is missing, skip K.

H's flip-back after a canceled or failed authentication has the same problem (its extension is INACTIVE and
the switch was turned on): move it to the same helper, with the fake state `ExtensionState.ACTIVE` there.

### L. Notifications

Same source and coalescing as D/E (one notice per kind per idle; a new one replaces a still-shown notice
of the same kind instead of stacking). Urgency normal. American English, no em dashes.
- **L1 (turn off):** title `Use Uninstall to turn off Andromeda`, body `Turning it off here would leave
  Andromeda's login screen, boot animation and other system changes in place. Uninstall in Andromeda
  settings returns you to stock GNOME.`
- **L2 (remove):** title `Use Uninstall to remove Andromeda`, body `Removing it here would leave Andromeda's
  login screen, boot animation and other system changes in place. Uninstall in Andromeda settings returns
  you to stock GNOME and removes Andromeda.`
- Both have one action **Uninstall…**, which only opens the row (it never starts Uninstall): the same code
  as D's Open Settings with `prefs-initial-page` = `lock-login/uninstall-andromeda`. Add that entry to
  `lib/settingsIndex.js` beside `run-setup-again`: title `Uninstall Andromeda`, subtitle `Restore stock
  GNOME and remove this extension` (the row's own title and subtitle in `prefsPages.js`), keywords
  `['remove', 'turn off', 'disable', 'stock gnome']`, `key: null`, `kind: 'action'`. Check that opening it
  scrolls to and highlights the row in the Uninstall group.

### M. Uninstall (spec 28 step 2) no longer uses D-Bus

`lib/uninstall.js` `run()` disables Andromeda with D-Bus `DisableExtension`, which I now refuses. Replace that
call with a direct settings write, the same as stock `disableExtension`: on
`new Gio.Settings({schema_id: 'org.gnome.shell'})`, remove the uuid from `enabled-extensions` and add it to
`disabled-extensions` (write each key only if it changes). Keep it behind the injected `operations` object
(for example `operations.disableSelf(uuid)`) so `tools/uninstall-test.js` stubs it. The `GetExtensionInfo`
poll, the 1 s wait and everything after are unchanged; restoreUser's last step still removes the uuid from both
keys.

### Checks (Rev 2)

- `tools/extension-guard-test.js`: disabling Andromeda's uuid returns false, never calls the original, writes
  no setting, and posts L1 once per idle with the Uninstall… action, which sets
  `prefs-initial-page` to `lock-login/uninstall-andromeda` and opens preferences; with developer mode on it
  forwards and posts nothing; other uuids are unchanged. `UninstallExtension` for Andromeda returns false,
  never calls the original, posts L2, also in developer mode; other uuids forward; after `disable()` both
  patches are gone (the instance property is deleted) and calls go to the originals. K: the fake D-Bus object
  receives two `ExtensionStateChanged` signals, INACTIVE then the real state, and `Main.extensionManager`
  emits nothing; H's cancel path now emits ACTIVE then the real state. A fake `disable-user-extensions` or a
  direct `enabled-extensions` write is never undone.
- `tools/uninstall-test.js`: step 2 writes both keys through `operations`, never calls `DisableExtension`,
  and the existing ordering and timeout cases still pass.
- Unit tests and lint. A probe step if `tools/probe/select.sh` picks the guard.
- Nested shell, by the manager (labeled wallpaper "77 self guard"): with the real Extensions app,
  `gnome-extensions disable andromeda@kent` and the switch → Andromeda stays on, L1 shows, the switch flips
  back on; Uninstall… opens preferences on the Uninstall row; Remove → nothing deleted (on a symlinked copy,
  the target is intact), L2 shows; developer mode on → the switch turns it off; the global Extensions
  switch turns it off; `grep CRITICAL` in the journal.

### Rev 2 review notes (2026-11-30, Claude's verdicts)
- Fixed: a locked `disabled-extensions` (or `enabled-extensions`) key made Uninstall's step 2 fail on every
  retry after purge; either write now suffices and the state poll decides.
- Rejected: "the Extensions app binds the switch to `enabled`". Extensions 50 `extensionRow.js` binds the
  switch's `state` to the extension's `state` only; the nested check saw INACTIVE then ACTIVE arrive.
- Skipped: first-run setup runs before the guard, but setup is a `ModalDialog`, so the Extensions app can't be
  reached, and a failing setup keeps its way out. Skipped: a Shell rebase in the same main-loop turn as a refused
  disable can drop the switch reset (the notice still shows); rare and cosmetic.

## Not in scope

- Matching by name or by forks with other uuids: only the uuids above.
- Turning blocked extensions back on when Andromeda is disabled.
- An "Other extensions" page in preferences.
- Extensions not in any list (Coverflow Alt-Tab, Desktop Cube, Burn My Windows, Compiz effects,
  Alphabetical App Grid, Bluetooth Battery Meter, Weather or Not, hotedge): nothing happens.

## Checks

- Unit test `tools/extension-guard-test.js` (`gjs -m`, fake manager and D-Bus service whose
  signal names match the real ones): enableExtension refuses blocked and passes others; after
  disable() the patched method falls back to the original; a blocked uuid reaching ACTIVE gets
  one deferred `disableExtension` and one D, never synchronously inside the emit; several
  blocked uuids in one turn share one idle; startup sweep; Install refused with `('cancelled',)` for
  blocked and forwarded for others; untested warns on a user enable every time, at startup only
  when not in `extension-warnings-shown`; compatible and unknown uuids do nothing; the instance
  property is removed on disable. Switch-dependent blocks: with `system-tray-enabled` false,
  AppIndicator enables and installs; setting it true turns AppIndicator off once with F; Wiggle
  is unblocked when either of its two keys is false. Developer mode: everything passes, G on
  enable, turning it off turns the running blocked ones off with F. D carries Open Settings only
  for entries with `keys`, and it sets `prefs-initial-page`.
  Authentication (fake authority): developer-mode enable asks once per enable of each blocked
  uuid; success adds it to `extension-guard-allowed` and enables; cancel writes nothing and
  re-emits state once; at startup an allowed uuid runs with no prompt, an unlisted one is turned
  off with no prompt; disabling removes it from the list; developer mode off clears the list;
  an unregistered action counts as not allowed. A completed download stays off and returns success while
  locked or while another confirmation is pending. The authority receives the guard-list name, and the
  helper retries if it rejects the details.
- Prefs: the Developer mode dialog writes the key only on Turn On; Cancel leaves the switch off
  with no second dialog (GTK test or a careful manual check in the nested prefs window).
- `glib-compile-schemas --strict --dry-run schemas/`, lint, `tools/check-imports`.
- Nested shell (labeled wallpaper "77 extension guard"): with Caffeine installed in the nested
  home, `gnome-extensions enable caffeine@patapon.info` → refused + D, the setting is unchanged;
  write it into `enabled-extensions` of the nested dconf → it runs once, then it is off and in
  `disabled-extensions`, D shown; enable `blur-my-shell@aunetx` → stays on, E shown; enable
  `in-picture@filiprund.cz` → nothing. Restart the nested shell with Blur my Shell enabled → no E
  the second time. Turn System tray off → AppIndicator enables; on again → it goes off with F.
  Developer mode on (password prompt) → enabling Caffeine prompts again, then runs with G; cancel
  the prompt → it stays off; off → Caffeine goes off with F. The polkit check needs the system
  bus policy installed; if the nested shell can't use it, check that path on the real session
  after the user reinstalls the package. Open Settings on
  a D notification lands on the right row. `grep CRITICAL` in the nested journal.
