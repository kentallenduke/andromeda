# 15 Wi-Fi password dialog

Board: none; reuse the spec 14 dialog look. Files: `features/qsDetails.js` (Internet page
rows), new `features/wifiDialog.js`, `extension.js` (register it), `stylesheet.css`,
`features/dynamicColor.js` (only the new style class), schema key + prefs row, probe steps.
Depends on 02 (details pages) and 14 (dialog look).

## Problem
Clicking a secured network that has no saved connection calls GNOME's
`WirelessNetwork.activate()` (`ui/status/network.js`): a synchronous
`Polkit.Permission.new_sync`, then `add_and_activate_connection_async` with no secrets.
NetworkManager only asks the shell's agent (`ui/components/networkAgent.js`,
`NetworkSecretDialog`, `prompt-dialog`) for the password after the device starts
activating, so for a second or more nothing happens: the click looks lost, then a
stock-GNOME dialog appears.

## Googlebook behavior
- A network that needs a password (`shouldEditBeforeConnect`) opens the Wi-Fi dialog
  **immediately** and closes the shade. Nothing is sent to the network stack until the
  user presses Connect.
- A saved network connects in place; its row shows "Connecting…" right away.
- If connecting fails because the password is wrong, the dialog opens again.

## Behavior
1. **Immediate dialog.** In the Internet page, a click on a network row where
   `network.secure`, `network._connections.length === 0` and the network's
   `_securityType` is one of `NM.UtilsSecurityType` WPA_PSK, WPA2_PSK, SAE or STATIC_WEP:
   don't call the stock `activate()`. Close Quick Settings, then (deferred until the menu
   has closed) open Andromeda's Wi-Fi dialog for that network. Any other network (open, saved,
   enterprise, OWE, unknown) keeps the stock `activate()` path.
2. **Connect.** Build the connection like stock `WirelessNetwork.activate()` (same
   user-permission logic, but use the async `Polkit.Permission.new`, never `new_sync`), plus
   an `NM.SettingWirelessSecurity`:
   - WPA_PSK / WPA2_PSK: `key-mgmt` `wpa-psk`, `psk` = text. SAE: `key-mgmt` `sae`, `psk`.
     STATIC_WEP: `key-mgmt` `none`, `wep-key0` = text, `wep-key-type` KEY for 10/26 hex
     digits, PASSPHRASE otherwise.
   - Secret flags: `AGENT_OWNED` when the connection carries the user permission (so the
     shell's agent stores it in the keyring, as GNOME Settings does), `NONE` otherwise.
   - `add_and_activate_connection_async(connection, device, ap.get_path(), …)` with the
     strongest AP (`network._accessPoints[0]`), as stock. Close the dialog right away.
   Never log the password.
3. **Validation:** Connect is insensitive until the text is valid: WPA/WPA2 8–63 chars or
   exactly 64 hex digits; SAE at least 1 char; WEP 5 or 13 chars, or 10 or 26 hex digits.
   Enter activates Connect when valid; Escape cancels.
4. **Instant feedback on saved networks.** When a saved or open network row is clicked,
   its subtitle shows "Connecting…" at once (same style as spec 02's connecting state)
   until NetworkManager reports a state for that network (the existing `networkState`
   sync takes over) or 10 s pass. Clear the timeout on every path.
5. **Agent dialogs restyled.** When NetworkManager still asks for secrets (wrong password,
   a saved network whose secret is missing, hidden networks), GNOME's
   `NetworkSecretDialog` opens. Give it the same look: wrap the `NetworkAgent` instance's
   `_handleRequest` (reach it through `Main.componentManager`; skip gracefully if the
   component or method is missing) so that after the stock call, a wireless request's
   dialog (`settingName === '802-11-wireless-security'`) gets the `andromeda-wifi-dialog`
   class on its `_dialog`, its title replaced by the network name, and for a re-request
   (`flags & NM.SecretAgentGetSecretsFlags.REQUEST_NEW`) the description "Wrong password.
   Try again." VPN and 802.1X requests stay stock. Don't replace the dialog, its secrets
   handling or its signals; restore `_handleRequest` in `disable()` and leave any open
   dialog working.
6. Only in the `user` session mode (the lock and login screens never show the Internet
   page's network list as clickable). New key `wifi-dialog-enabled` (bool, default true)
   + one prefs row "Googlebook-style Wi-Fi password dialog". With it off, rows use the stock
   path and the agent dialog is stock.

## Layout (dp; same tokens as spec 14)
- Dialog card: width 396, padding 24, radius 28, fill surfaceContainerHigh, shadow
  `0 10px 50px rgba(0,0,0,0.25)`, scrim black 38%. Content stacks with 16 between items.
- Icon: 24px `network-wireless-encrypted-symbolic`, primary, start-aligned.
- Title: the network name (SSID), 24px weight 400, line height 32, onSurface, start-aligned,
  ellipsized.
- Description: 14px onSurfaceVariant: "Enter the password for this network." (WEP: "Enter
  the WEP key for this network.")
- Password field: `St.PasswordEntry`, height 56, radius 16, padding 0 16, tile fill, 16px
  text, hint "Password", no stock border; focused: 2px primary ring drawn with
  `box-shadow: inset 0 0 0 2px` (size never changes). Hide its peek icon
  (`show_peek_icon: false`); the checkbox below toggles visibility.
- "Show password" row: `CheckBox` from `ui/checkBox.js`, styled exactly as spec 14's
  updates checkbox (48 tall, padding 0 16, radius 20, tile fill, 14px 500, checked box
  primary). Toggles `password_visible`.
- Caps Lock warning: GNOME's `ShellEntry.CapsLockWarning`, 13px, error color.
- Buttons: Cancel (outline) and Connect (primary fill), spec 14 pill buttons, end-aligned,
  8 apart, 8 extra above. Connect insensitive: 38% opacity, no hover layer.
- Use `ModalDialog` + `Dialog.MessageDialogContent` so both dialogs share one stylesheet
  block under `.andromeda-wifi-dialog` (the stock agent dialog's `prompt-dialog-password-entry`
  and `message-dialog-*` children get the same rules).

## Probe
In `tools/probe/probe-ext/extension.js`: open Andromeda's dialog with a fake network object
(ssid "Probe", `_securityType` WPA2_PSK, no connections) through the same function the row
click uses, check the style class, title, that Connect is insensitive with "short" and
sensitive with "longenough", press Cancel (never Connect: it writes a real connection), and
check nothing was sent. Construct one `NetworkSecretDialog` through the wrapped
`_handleRequest` only if it can be done without a real NM request; otherwise skip it and
say so. `PROBE_MODE=shots` saves `wifi-dialog.png`. Disable/re-enable must leave no dialog,
no class and the stock `_handleRequest`. No JS ERROR / CRITICAL.
