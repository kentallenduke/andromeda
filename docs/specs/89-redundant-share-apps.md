# 89. Tell the user they don't need Packet, LocalSend or KDE Connect

User request 2026-11-28: "If andromeda detects Packet, localsend, or KDE Connect installed on this system,
there should be a notification saying that Andromeda already works with this via Swoop share and that
these apps aren't needed."

## Behavior

1. **What counts as installed.** An app counts as installed when `Shell.AppSystem.get_default().lookup_app(id)`
   finds any of its desktop IDs (system, user and Flatpak exports, hidden `NoDisplay` entries included).
   A private, unpacked `kdeconnectd` (the probe's fake phone, `tools/phone-demo.sh`) has no desktop file in the
   XDG data dirs and never counts.

   | Group        | Desktop IDs                                                                                   |
   |--------------|-----------------------------------------------------------------------------------------------|
   | `packet`     | `io.github.nozwock.Packet.desktop`                                                            |
   | `localsend`  | `org.localsend.localsend_app.desktop`, `localsend_app.desktop`, `localsend.desktop`           |
   | `kdeconnect` | `org.kde.kdeconnect.app.desktop`, `org.kde.kdeconnect-settings.desktop`, `org.kde.kdeconnect.daemon.desktop` |

   The first ID that resolves is the group's app (its name, icon and Uninstall target).

2. **When.** Check 10 s after the Shell's startup completes (or 10 s after `enable()` when the Shell is already up),
   then recheck 2 s after the last `installed-changed` on the app system (debounced), so installing one of these apps
   later also notifies. The startup check picks up app and settings changes that happen before it runs.

3. **Once per install.** The schema key `redundant-apps-notified` (`as`, default `[]`) holds the groups already
   notified. A group is added when Shell acknowledges its notification or destroys it for a reason other than source
   closure. On every check, a group that is no longer installed is removed from the key, so a later reinstall notifies
   again. Write the key only when its value changes.

4. **Only when Andromeda really covers it.**
   - `packet`, `localsend`: only while `quick-share-enabled` is true.
   - `kdeconnect`: while `quick-share-enabled` or `phone-enabled` is true; the text names only the features that are on.
   - A group skipped this way is not added to the key, so it notifies once the feature is turned on (watch both keys
     and re-check, same 2 s debounce).

5. **The notification.** One per group, source title "Swoop Share" with the Swoop Share icon (the `Gio.FileIcon`
   `features/quickShare.js` uses), normal urgency, not resident. Use the app's real display name from its desktop
   entry, with these fallbacks: Packet, LocalSend, KDE Connect. American English.
   - Packet / LocalSend: title "You don't need <App>". Body: "Swoop Share is built into Andromeda and already sends
     and receives files with nearby phones and computers."
   - KDE Connect, both features on: title "You don't need KDE Connect on this computer". Body: "Phone Link and Swoop
     Share are built into Andromeda. Keep KDE Connect on your phone for Phone Link." (Phone Link still pairs with the
     KDE Connect Android app, spec 39.) Only Swoop Share on: "Swoop Share is built into Andromeda and already sends
     and receives files with nearby phones and computers." Only Phone Link on: "Phone Link is built into Andromeda.
     Keep KDE Connect on your phone for Phone Link."
   - Action **Uninstall**, only when the `app-uninstall` feature is running and its `uninstallKind(appId)` is not
     `'none'`: it calls that feature's `requestUninstall(appId)` (spec 78's confirm dialog; nothing is removed without
     it). Look the feature up at click time through the extension's feature map, as `features/taskbar.js` does.
   - Clicking the body just dismisses it.

6. **Modes.** User session only (`['user']`). No preferences row and no on/off key: register the feature in
   `extension.js` and add `'redundant-apps'` to `_featureKey()`'s list of keyless features (like `eject-help`).

## Code

- `lib/redundantApps.js`: pure logic, no `gi://` imports, so unit tests run without the Shell: the group table,
  `findRedundantApps(lookup)` → `[{group, appId}]`, `notificationText(group, {quickShare, phone}, appName)` →
  `{title, body}` or `null`, and `nextNotified(notified, installedGroups, shownGroups)` for the key update.
- `features/redundantApps.js`: `RedundantAppsFeature` with the timers, `installed-changed` and settings signals
  (`connectObject`), the source and notifications. `disable()` removes both GLib sources, disconnects everything and
  destroys its source (closing any notification still showing).
- `schemas/org.gnome.shell.extensions.andromeda.gschema.xml`: `redundant-apps-notified`.
- `tools/redundant-apps-test.js` (wired into `tools/run-unit-tests.sh`): the table lookup (first resolving ID wins,
  none found), all four text variants plus `null` when the covering features are off, and `nextNotified` (add on
  show, drop on uninstall, unchanged returns the same array so the caller can skip the write).
- `tools/probe/coverage.json`: map `features/redundantApps.js` and `lib/redundantApps.js` to a probe step that puts
  a fake `org.localsend.localsend_app.desktop` in the probe's private `XDG_DATA_HOME/applications` before the Shell
  starts and checks that one "You don't need LocalSend" notification appears, that `redundant-apps-notified` becomes
  `['localsend']`, and that a re-enable of the feature shows no second one.

## Out of scope

Stopping or killing any of these apps (spec 39 K already offers
Quit KDE Connect from the Phone Link conflict card), and any test that installs a real copy of them (user rule).

## Rev 1: GSConnect (user 2026-11-28: "make sure this coverage also applies to gsconnect")

GSConnect is a Shell extension, not an app. Spec 77 already blocks it (`BLOCKED_EXTENSIONS`, notice D when
someone turns it on), but an installed GSConnect that stays off was never mentioned.

1. **Group `gsconnect`.** Installed means `Main.extensionManager.lookup(uuid)` returns an extension whose `state`
   is not `ExtensionState.UNINSTALLED`, for `gsconnect@andyholmes.github.io` or `gsconnect@andrew.zaech.com`
   (the uuids `lib/phoneConflict.js` knows; import them from there instead of copying). GSConnect's own
   `org.gnome.Shell.Extensions.GSConnect*.desktop` files never count: GSConnect writes them into
   `~/.local/share/applications` at run time and leaves them behind after removal (the user's laptop has exactly
   these leftovers with no GSConnect installed).
2. **When.** Only in the startup check (Behavior 2). Don't watch `extension-state-changed`: an install from
   extensions.gnome.org also tries to turn GSConnect on, which already shows the guard's notice D, and a second
   notice at the same moment is clutter. A GSConnect installed during a session is noticed at the next login.
   Only the first startup check per Shell login looks up GSConnect, so startup checks after unlocking keep its saved marker.
   The once-per-install rule (Behavior 3) is unchanged: when the startup check finds it gone, the group leaves the key.
3. **Covered by.** Same rule and text as `kdeconnect` (Behavior 4 and 5) with the name GSConnect: title "You don't need
   GSConnect" (it only runs on this computer, so no "on this computer"), body by which of Phone Link and Swoop Share
   are on, keeping "Keep KDE Connect on your phone for Phone Link." when Phone Link is on.
4. **Action.** Spec 78 can't remove extensions, and Andromeda doesn't remove them itself. Instead of Uninstall, an
   **Open Extensions** action when `com.mattjakeman.ExtensionManager.desktop` or `org.gnome.Extensions.desktop`
   resolves (first wins); it launches that app. Otherwise no action.
5. **Tests.** `findRedundantApps` takes the extension lookup alongside the app lookup; unit tests cover: an
   installed GSConnect under either uuid, an UNINSTALLED state, the leftover desktop files alone (no match), the
   GSConnect text variants, and the action choice. Extend the probe step if the probe can fake an installed
   extension cheaply (a minimal `metadata.json` + `extension.js` in the probe's private extensions dir); otherwise
   say so and rely on the unit tests.
