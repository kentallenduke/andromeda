# 02 Quick Settings details pages

Boards: "tile details page (Bluetooth)", "Wi-Fi details page", "active apps page",
"audio page (tune button)".
Files: `features/quickSettings.js` (+ a new `features/qsDetails.js` if it grows), `stylesheet.css`.
Depends on spec 01.

## Mechanism
GNOME 51 already shows each tile's submenu in `QuickSettingsMenu._overlay` over the grid and
dims the grid with `_setDimmed` (ui/quickSettings.js). The extension already re-binds that
overlay (see the overlay-constraint code in quickSettings.js). Change it so that while a
submenu is open:
- the grid and toolbar are hidden (opacity 0 + not reactive) instead of dimmed;
- the panel's height follows the submenu (panel shrinks/grows to the page);
- the submenu is restyled as a page with the header below.
Closing (back arrow, Escape) restores the grid. Keep GNOME's own items working inside.
- **No stock frame:** the page layout (grid hidden, constraints off, page at the top) is applied
  synchronously when the page opens, before the next paint. Never let a frame show GNOME's
  submenu below its tile or the grid dimmed; queuing that switch on an idle flickers.
- **Transition** (as on the Googlebook: the grid and the details page cross-fade, 500 ms fade in
  together with 500 ms fade out, with the size animating between them): opening a page cross-fades, it never cuts.
  - Grid + toolbar fade out and the page fades in at the same time, 500 ms each,
    FastOutSlowIn (cubic-bezier 0.4, 0, 0.2, 1). Both stay laid out at their own size, top
    aligned, during the fade; the grid's rows collapse only when its fade ends.
  - The panel's height animates from the old content height to the new one, clipped to it
    (nothing draws outside the shrinking/growing panel): Compose's size spring, stiffness 400
    (MediumLow), damping 1, i.e. about 400 ms; approximate with an ease-out cubic bezier of
    that length (GJS drops custom progress functions, see lib/easing.js).
  - Closing (back, Escape, the panel closing) runs the same in reverse. Switching pages
    directly (Share Wi-Fi ↔ Internet, Audio's device lists) cross-fades the same way inside the
    page. An interrupted transition reverses from its current values, never jumps.
  - Opening the whole QS straight onto a page (tune button, apps row) skips nothing: the panel
    is already open, so it is the same transition. Closing QS while a page is open closes
    without playing it.
  - Hold the transition until the first frame of the page has painted (a slow first frame
    makes a timeline jump to its end), and keep the "No stock frame" rule: the first painted
    frame already has the page at the top, at opacity 0.
  - Never ease or resize from an allocation/`notify::height` handler; start the eases from
    the open/close calls, measuring with `get_preferred_height`.
  - **The panel always fits what is shown.** When a fade ends, the layer that faded out (the
    grid, a page's box under Share Wi-Fi / an Audio device list, or that sub-view) is hidden
    (`visible = false`, restored later), not only transparent, so it no longer adds to the
    natural height. The eased target is exactly the height the panel settles at afterwards:
    no snap, re-centering or jump when the transition layout is released (seen 2026-10-30:
    Share Wi-Fi and Output shrank, then jumped back to the Internet/Audio height with the
    content centered; closing Active apps overshot the grid height, then snapped).
  - The panel's drop shadow stays on every frame: clip the grid/overlay, never the shadowed
    `.popup-menu-content` box itself (`clip_to_allocation` on it cuts its own shadow).
    Shadows are drawn by `lib/softShadow.js` because St truncates `box-shadow` at the blur radius.
  - Nothing of a fading page draws outside the panel background at any frame (seen: the Audio
    rows painted over the wallpaper below the shrinking panel during Audio → Output).
- **Every tile menu is a page**, including third-party ones (e.g. Caffeine's timer menu): a
  QuickMenuToggle not listed below gets the generic page: header with the toggle's title, no
  subtitle, gear from its `_settingsActions`, its items as entry rows. A radio/ornamented row
  that is checked (`Ornament.CHECK`/`DOT`) is the selected row (accent fill, ornament hidden).
  A page without a subtitle keeps 16 between the header row and its first entry.
- **Third-party guarantee:** the page hooks (open/close override, transition, stock frame
  hidden) are installed synchronously on the grid's `child-added`, before the toggle can be
  opened; only the restyling waits for the idle. A toggle opened before its restyle ran is
  restyled synchronously first. The probe adds a late fake third-party QuickMenuToggle (items +
  a settings action), opens it by tile click and by `menu.open()`, and checks the page layout,
  the transition and the grid restore. Out of scope: extensions that open their own popup or
  dialog instead of `QuickMenuToggle.menu`; those keep their own behavior.

## Page header
- Row 36 tall: back arrow (36 circle, 22px) · centered title 17px 600 · settings gear (36 circle)
  that opens the matching Settings panel (move the submenu's "… Settings" item here).
- Subtitle 12px centered, 2 below.
- **Scanning bar** (Wi-Fi, Bluetooth): exactly 152×4 (never stretched to the page width),
  radius 2, track = tile-darker. Margins: Internet 12 above / 16 below, Bluetooth 16 / 21.
  Always visible; space never collapses.
  - Bluetooth has no stock scanning spinner. Like the Googlebook (the progress bar runs while the
    device list refreshes), it animates while the client's `adapter-state` is TURNING_ON/OFF,
    and for ~1.5 s after the page opens or the client emits `devices-changed`. Use the client,
    not row spinners: other extensions (Bluetooth Battery Meter) replace the device rows.
  - Idle: a plain full track (the bar shows full in the track color).
  - Scanning: Android's indeterminate linear animation, not a back-and-forth slide: two accent
    segments on a 2000 ms loop, each enters past the left edge, grows while it travels and
    leaves past the right edge (first segment long, up to ~80% of the track, second short,
    starting about half a cycle later). Clipped to the track. Ease in/out, not linear.

## Entries
- Toggle row: 48 tall, label 14 500, switch 40×25 at the end, margins start 16 end 10.
  GNOME 51's PopupSwitchMenuItem emits `toggled` from `notify::state`, so syncing the row
  with `setToggleState()` also emits it. Forward only user flips (state ≠ tile's checked),
  or every outside state change toggles the radio back (ON/OFF loop).
- Entry rows: 72 tall, padding start 20 end 24, 24px icon, 16 icon→text, title 14 500,
  subtitle 13. Groups: first row top corners 20, middle 0, last bottom corners 20, gap 2.
- Selected/connected row: accent fill, onPrimary text. Internet: its own card, radius 20 all
  round, 8 below the switch row. Bluetooth: stays in the device group (normal group corners),
  and that group's gap is 4, not 2.
- Full-width button: 40 tall, radius 20, tile color, 20px icon + label, 16 between. This
  includes Internet's "Share Wi-Fi" (an St.Button, not a menu item): it gets the same tile
  fill and hover/pressed state layers as the other entries.

## Pages
- **Internet** (Wi-Fi tile): title "Internet", subtitle "Tap a network to connect", scan bar,
  Wi-Fi switch row, connected network card (signal icon, name, "Connected", gear → that
  network's settings), list of other networks (signal strength icon, lock if secured), last
  row "See all" (arrow icon) → Settings › Wi-Fi, then "Share Wi-Fi" button (opens the Share
  Wi-Fi page below; hidden when no Wi-Fi network is connected). Ethernet row appears when wired. Data: NetworkManager (as stock).
  - **At most 3 networks** (as on the Googlebook: the first 3 of the sorted list, the
    connected one among them goes to the card). So: connected card + 2 rows, or 3 rows when
    not connected. "See all" only when more networks exist. The page never scrolls; with 3
    entries it is about 520 tall, like the mockup.
  - The other rows plus "See all" are one group: first row top corners 20, last row bottom
    corners 20, gap 2, 2 below the connected card.
  - **No growth flash:** a network list change (Wi-Fi toggled, scan results, connect,
    disconnect) is laid out with the 3-row limit, card and grouping already applied before the
    next paint. A new row starts hidden; the selection runs in a `BEFORE_REDRAW` later, not an
    idle (an idle lets a frame paint every network and the panel grows, then shrinks).
  - **Connecting:** GNOME's `network.is_active` is already true while the device's active
    connection is ACTIVATING. Until it reaches ACTIVATED the row stays in the list (not the
    card), keeps the normal row colors, shows subtitle "Connecting…" (13px) and the gear
    instead of the lock, and the scanning bar animates. On ACTIVATED it moves into the accent
    card as "Connected". On failure it goes back to a plain row.
- **Share Wi-Fi** (Android's Wi-Fi QR sharing, shown in the panel instead of Settings): a page
  pushed over Internet; its back arrow returns to Internet, Escape/closing QS closes both.
  Header title "Share Wi-Fi", no gear; subtitle "Scan this QR code to join “<SSID>”".
  - QR code centered, 200×200 including a 4-module quiet zone, dark modules onSurface on a
    white card radius 20 (white even in dark mode so phones can scan it). Payload:
    `WIFI:T:<WPA|WEP|nopass>;S:<ssid>;P:<password>;H:<true if hidden>;;` with `\ ; , : "`
    escaped by a backslash. Error correction level M.
  - Below it, 16 apart: "Password" 12px over the password 14 500, selectable; omitted for
    open networks.
  - Data: the active connection's `NM.RemoteConnection.get_secrets_async('802-11-wireless-security')`
    (`psk`, or `wep-key0`). On failure or cancel (no permission, enterprise/802.1X), show
    "Can't share this network" and an "Open settings" pill → Settings › Wi-Fi. Never log the
    password; drop it when the page closes.
  - QR encoder: vendor a small MIT encoder under `lib/` (e.g. Nayuki's qrcodegen, the one GNOME
    Settings bundles), with its license file. Paint with an `St.DrawingArea` (Cairo rects).
- **Bluetooth**: subtitle "Tap to connect or disconnect a device", scan bar, "Use Bluetooth"
  switch, devices as grouped rows (36 icon, name, status e.g. "Active, 80% battery", a 1×38
  divider at 80% width, gear 24 with padding 24) — connected device accent; "Pair new device"
  button 10 below → Settings › Bluetooth. Data: GNOME Bluetooth (as stock).
- **Audio** (sound-settings button on the volume row): title "Audio". Section "Output": card
  56 tall radius 12 ("Playing [app] on" 12px over device name 14 600, chevron) → opens the
  output device list (stock list, restyled as entries); volume slider. Section "Input": card
  "Current mic is" / device name → input list; mic slider. No Effects section. The Output
  slider's icon follows the QS volume row (spec 01); Output/Input device lists use available themed symbolic icons, falling back to `audio-speakers-symbolic` / `audio-input-microphone-symbolic`.
  - **App volume** (added 2026-10-31, user request): between Output and Input, section title
    "App volume", then one row per app playing audio (Gvc `MixerSinkInput`s, skipping event
    streams such as sound effects and virtual streams): app name 14 over a slider styled
    exactly like the Output slider (`chromeos-qs-slider` overlay: fill, rest, thumb), with the
    app's icon (24 → 20 in the slider icon slot) where the volume icon sits. Rows are grouped
    (outer radius 20, inner 4, gap 2, tile color, padding 8 16 12). Dragging sets that stream's
    volume (0 mutes, like stock's slider; above 0 unmutes) and plays no feedback sound. Rows
    appear and disappear as streams come and go; the section hides when no app is playing and
    on the lock screen (`_restricted()`).
- **Active apps** (a tile since spec 01 Rev "Active apps is a tile", 2026-11-16; with no apps the page
  shows "No apps are running in the background"): subtitle "These apps keep running even when you're not using
  them"; grouped rows 72 tall: 28px icon (radius 8), name, second line = the app's background
  status message, else "Running for N min/hr" (track first-seen time yourself), "Stop" pill
  (40, tile-darker fill). After stopping: row fades to 45%, button becomes outlined "Stopped".
  Data: GNOME's background apps (xdg background monitor), same as the stock list.

## Rev — Quick note details (user, 2026-11-11)

Quick note uses `QSDetails`' generic QuickMenuToggle page, titled **Quick note**, with its Back
button, transitions, tile surface and dynamic light/dark colors. Its body reuses spec 32's
`NoteWidget` (28 dp card, scrollable multiline entry, “Take a note…”), with a 224 dp minimum
editor height. Focus it as soon as the page opens. Escape returns to QS; Back and closing QS
also end editing and flush. The editor stays noneditable until input-method focus.

The page and tile share the first desktop Notes widget through `DesktopStore`, including live
text updates without actor replacement or selection changes. See spec 01's shared Quick note
revision for hidden storage and migration; the original separate note file is superseded.

## Rev — Quick note leaves details (user, 2026-11-12)

Supersedes the Quick note details revision above: the user requested a widget at the top-right
of the screen instead of content inside Quick Settings. Quick note is now a plain action
`QuickToggle`, with no menu or `QSDetails` page. Activation closes QS and opens one 280 × 280 dp
floating `NoteWidget`, 16 dp inside the primary work area's top-right (top-left in RTL).
It uses desktop Notes colors, 28 dp corners and a soft shadow. Shared storage, subtitle and
QS edit behavior remain; opening focuses the caret at the end unless the note is locked.
Editing begins only with input-method focus. Fade/scale motion follows the shared curves,
animation speed and reduced-motion setting. Escape, outside press, tile reactivation, lock
and disable close and flush; outside presses continue to the clicked target. See spec 01's
2026-11-12 revision for the floating card contract. There is no Back action for Quick note.

## Rev — Bluetooth connecting spinner gap (user, 2026-11-29)

On a Bluetooth device row, stock's 16 px connecting spinner (`BluetoothDeviceItem._spinner`) sat
flush against the divider before the gear, because the row uses `spacing: 0`. The spinner keeps
16 dp of space before the divider (on the divider side in RTL), so the gap matches the text side.
The class that sets this is added in `_decorateRow` and removed when the row is restored.
