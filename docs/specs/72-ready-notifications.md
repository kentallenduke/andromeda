# 72. Block "is ready" notifications

User request 2026-11-19. GNOME posts "“<window title>” is ready" (app name as title) whenever a
window that isn't focused demands attention or is marked urgent: an app that finishes
starting in the background, a second launch that raises an existing window, a terminal bell.
ChromeOS has no such notification. Andromeda blocks it by default, with a switch to bring it back.

## Stock behavior (Shell 51, `ui/windowAttentionHandler.js`)

`Main.windowAttentionHandler` is a `WindowAttentionHandler` whose constructor runs:

```js
global.display.connectObject(
    'window-demands-attention', this._onWindowDemandsAttention.bind(this),
    'window-marked-urgent', this._onWindowDemandsAttention.bind(this),
    this);
```

`_onWindowDemandsAttention(display, window)` makes a private `WindowAttentionSource`, adds it
to `Main.messageTray` and posts a `forFeedback` notification. Nothing else in stock code
connects to `global.display` with the handler as the tracking object. The handler is bound at
construction, so patching the prototype method would do nothing.

## Behavior

- Key `ready-notifications-block-enabled` (b, default `true`), summary
  `Block “is ready” notifications`. Feature name `ready-notifications-block`, so
  `_featureKey` needs no special case.
- On: no "is ready" notification, banner or sound (alert-sounds' `window-attention` sound comes
  from that notification, so it goes too). Windows still get their demands-attention/urgent
  state; the taskbar and anything else that reads it is unchanged.
- Turning it on also removes any "is ready" notification already in the tray: destroy every
  `Main.messageTray.getSources()` entry whose `constructor.name === 'WindowAttentionSource'`.
- While blocking is on, destroy attention sources synchronously when the tray emits
  `source-added`, including sources that reappear when an app's notifications are re-enabled.
- Off (or extension disabled): stock behavior returns for later attention requests. Requests
  made while blocked are not posted retroactively.
- Session modes `['user', 'unlock-dialog']`, so locking doesn't reconnect the stock handler and
  queue notifications behind the lock screen. Not on `gdm` (no app windows there).

## Implementation

New `features/readyNotificationsBlock.js`, class `ReadyNotificationsBlockFeature`, registered in
`extension.js`' `FEATURES` next to `alert-sounds`.

- Constructor stores `extension`/`settings` only.
- `enable()`: take `Main.windowAttentionHandler`; if missing, do nothing. Otherwise
  `global.display.disconnectObject(handler)`, remember the handler, then clear existing
  attention sources as above.
- `disable()`: if a handler was remembered, reconnect exactly as the stock constructor does
  (both signals to `handler._onWindowDemandsAttention.bind(handler)`, tracked by `handler`, so
  a later disconnectObject still works) and forget it. Idempotent: a second disable does nothing.

## Preferences and search

- Top Bar page: a new group **Notifications** between Menus and Sounds with one switch,
  title `Block “is ready” notifications`, subtitle
  `GNOME’s notice when an app in the background finishes opening or wants attention`.
- `lib/settingsIndex.js`: an entry for it (page `top-bar`, id `ready-notifications-block`,
  kind `switch`, keywords `['notifications', 'attention', 'urgent', 'window ready']`), placed
  before `notification-sounds`. Keep `tools/settings-index-test.js` passing.

## Checks

- A gjs unit test `tools/ready-notifications-test.js` with fake `Main`/`global.display`/tray:
  enable disconnects the handler and destroys only `WindowAttentionSource` sources; disable
  reconnects both signals with the handler as tracking object; double disable is safe; enable
  without a handler is a no-op.
- `glib-compile-schemas --strict --dry-run schemas/`, `tools/lint.sh`.
- A probe step (`PROBE_STEPS=readyNotifications`): with the feature on, emit
  `window-demands-attention` on `global.display` for a fake or real unfocused window and check no
  `WindowAttentionSource` is added; turn the key off and check the stock handler posts one again.
