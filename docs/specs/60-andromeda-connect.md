# 60 Andromeda Connect: our own phone service in Rust (user decision 2026-11-14)

User: "I like the prospect of shipping our own rust client", then "lay out the plan. Interested in
the rust route", then: no interim Packet backend ("I'm not utilizing these features and I'm going
the rust route anyways"), Phone Link first then Quick Share, name **Andromeda Connect**
(`andromeda-connectd`).

One small Rust service replaces the bundled GSConnect daemon (`phone/`, spec 39) and provides Quick
Share (spec 59's tile and detail page keep their design; their Packet backend is dropped). Both
features stay independent: either can be off.

## Roadmap
| Phase | Scope | Replaces / unlocks |
|---|---|---|
| 0 | Foundations: build, service shell, D-Bus API, security model, test rig | — |
| 1 | Phone Link on connectd: KDE Connect protocol v8 subset (pairing, notifications with reply/dismiss sync, Locate, incoming calls, battery + low alert, phone files auto-mounted) | Deletes `phone/service` and its patch list; unblocks spec 58 E2 call sound |
| 2 | Quick Share stage A (same Wi-Fi network) via a pinned copy of rqs_lib: receive with consent, send from the tile/Stash/desktop, visibility, BLE advertising | Spec 59 backend |
| 3 | Quick Share stage B: Bluetooth bootstrap (no shared network) | |
| 4 | Quick Share stage C: bandwidth upgrade to Wi-Fi Direct / hotspot through NetworkManager | Fast transfers |
| 5 | First-run setup (Quick Share default on; Phone Link opt-in add-on explaining the KDE Connect app; "Show my phone's files in Files" checkbox), prefs, docs, NOTICE, public repo | |
| 6 | LocalSend v2 inside Quick Share (2026-11-21): iPhone and any LocalSend device on the same Wi-Fi | Sharing with iOS |

Phone Link's scope (decided 2026-11-14): notifications (reply, dismiss), Locate phone, incoming-call
notifications, battery with a low alert, phone files (auto-mount on connect like Googlebook;
measure GVfs SFTP keep-alive cost on the phone and fall back to mount-on-first-click if costly).
Dropped: signal strength, Messages/SMS (why: see "No SMS sync" below), clipboard (added 2026-12-31, see spec 169), file sending (Quick Share does it), remote
input, run commands, media control, presenter, system volume, contacts. Never wireless ADB / app
streaming (security).

### No SMS sync (user decision, recorded 2026-12-31)

The reason wasn't written down on 2026-11-14. It was reviewed for issue #16 on 2026-12-31 and stays out:
- **The Googlebook has no SMS sync of its own in Google's help pages.** They describe phone notifications with Reply and Mark as read
  (support.google.com/googlebook/answer/16985778), and the phone's own apps opened through Cast My Apps (answer/16945281).
  Phone Link already has notifications with Reply. Cast My Apps needs app streaming, which is ruled out above.
- **It's a lot to build and keep:** new packets in connectd, a conversation window, contacts, picture messages and private storage.
- **It would likely miss RCS chats.** As far as we know KDE Connect reads only SMS and MMS. Not checked against its current version.
- **It wouldn't bring back hidden sign-in codes** (spec 92, Out of scope).

Idea for later, not approved: a Messages button in Phone Link that opens Google Messages for web, which has RCS and older
conversations but not sign-in codes.

## Phase 0 (this spec's implementation scope)

### Toolchain and build
- Requires `rust` and `cargo` (Fedora packages; not installed on the dev laptop yet — the user
  installs them, `sudo dnf install rust cargo`). Minimum Rust version: Fedora 45's.
- Source in `connect/` (Cargo workspace: `connect/daemon` binary crate `andromeda-connectd`,
  `connect/proto` library crate for wire formats so they are unit-testable without sockets).
- `meson.build`: a `custom_target` running `cargo build --release --offline --locked` with
  `CARGO_HOME`/target dir inside the build dir; installs the binary to `libexecdir`. Crates
  vendored in `connect/vendor/` (`cargo vendor`, checked in or fetched by a tool script; decide
  in implementation, document the choice) so RPM and offline builds work.
- `packaging/andromeda.spec`: `BuildRequires: rust cargo` (or `rust-packaging` macros), license
  list updated from `cargo license` output; NOTICE.md lists every crate and its license.
- Lint: `cargo clippy -D warnings` and `cargo fmt --check` join `tools/lint.sh` when cargo is
  present (skipped with a note otherwise, so JS-only contributors aren't blocked).
- Dependencies, minimal and mainstream only: `tokio` (rt, net, time, macros), `zbus` (tokio
  feature), `rustls` + `rcgen` (self-signed identity) + `rustls-pemfile`, `serde`/`serde_json`,
  `tracing` + `tracing-journald`. No OpenSSL. rustls uses its `ring` crypto provider (builds with gcc;
  no cmake/clang/NASM like `aws-lc-rs`). Every addition is justified in the PR.
- Dev tools (installed by the user 2026-11-14 or recommended): rust/cargo 1.99.1, clippy, rustfmt,
  dbus-devel (Phase 2 BLE crates link libdbus), cargo-deny (`connect/deny.toml`: GPL-3-compatible
  licenses only, RustSec advisories) run by `tools/lint.sh` when present.
- Codex's sandbox has no network: Claude runs `cargo vendor`/`cargo fetch` before each Codex job;
  Codex builds with `--offline`.

### Service shell
- D-Bus name `org.gnome.Andromeda.Connect`, activated on demand through a session service file
  (`dbus-1/services/org.gnome.Andromeda.Connect.service`, `Exec=<libexecdir>/andromeda-connectd`)
  and a systemd user unit `andromeda-connectd.service` (`Type=dbus`, `BusName=` as above) so
  logs land in the journal under its own unit.
- Starts listening on the network only for features the extension has turned on
  (`EnableFeature(s)` / `Features` property, see API); with nothing on it exits after 30 s idle (a one-shot
  timer armed only when idle, never a periodic one). No polling anywhere.
- Logs with `tracing` to the journal; never logs notification contents, file names or keys.

### D-Bus API v1 (`org.gnome.Andromeda.Connect1`), Phase 0 defines it, Phase 1+ implement it
Object `/org/gnome/Andromeda/Connect`:
- Properties: `Version` (u), `Features` (as, readwrite: subset of `phone`, `quick-share`),
  `DeviceName` (s, readwrite; default the hostname's pretty name), `Errors` (a{ss}).
- Methods: `EnableFeature(s name)` / `DisableFeature(s name)` atomically add/remove one
  feature, preserving all others. Names must be `phone` or `quick-share` (`InvalidArgs`
  otherwise); both are idempotent. Changes use the same persistence, first-enable identity
  creation and `PropertiesChanged` rules as the writable `Features` property, which stays.
- ObjectManager at `/org/gnome/Andromeda/Connect` exporting devices.

Device objects `/org/gnome/Andromeda/Connect/device/<id>`, interface
`org.gnome.Andromeda.Connect1.Device`:
- Properties: `Id`, `Name`, `Type` (phone/tablet/desktop/laptop), `Protocol` (`kdeconnect` or
  `quickshare`), `Paired` (b), `Connected` (b), `Reachable` (b),
  `PairState` (s: `''`, `incoming`, `outgoing`), `VerificationKey` (s, while
  pairing), `Battery` (`(bbi)` present, charging, percent; Phase 1), `FilesUri` (s, mounted
  location or empty; Phase 1), `QuickShareTrusted` (b, readwrite for paired devices,
  default false).
- Methods (Phase 1): `RequestPair() → s verificationKey`, `AcceptPair(s verificationKey)`, `RejectPair()`,
  `RejectPairKey(s expectedKey)`, `Unpair()`, `Ring()`
  (Locate), `MountFiles()`, `UnmountFiles()`.
  `RejectPair` rejects an incoming request or cancels an outgoing request: send `{pair:false}`,
  clear pending state and publish empty `PairState` / `VerificationKey`.
  `RejectPairKey` does the same only while the pending key matches, and otherwise fails with "request changed".
  `RequestPair` returns the same key that `VerificationKey` publishes for the new request.
- `SendFiles(as paths) → s id` (2F) requires `phone` and a paired, connected device.
  It takes absolute paths to regular files and, as of 2G Rev 1, directories. It opens up
  to 1000 files before returning the ID and sends their basenames. Invalid files return
  `InvalidArgs`.
- Signals: `PairRequested(s verificationKey)`, `CallState(s state, s contact)` (Phase 1).

The root object's `org.gnome.Andromeda.Connect1.QuickShare` interface (Phase 2) exposes
`Visibility` (s, one of `everyone`, `everyone-temporary`, `hidden`), `Discovering` (b, read-only),
and `HiddenNearby` (u, read-only). `HiddenNearby` counts up to 32 hidden Avahi instances by
instance name. It decreases on `ItemRemove` and resets to zero when discovery ends, emitting
`PropertiesChanged` whenever the count changes. Named receivers appear as
`org.gnome.Andromeda.Connect1.Nearby` objects under `/org/gnome/Andromeda/Connect/nearby/`.
The `IncomingTransfer(s id, a{sv} info)` signal has an `AnswerTransfer(s id, b accept)`
method. An offer from an address matching a paired, connected but untrusted device
carries `linked` (b, true), `device-id` (s), the paired `device-name` (s) and `trusted`
(b, false). It still requires an answer.

`TransferChanged(s id, s state, a{sv} info)` also reports Device `SendFiles` on this
interface, including with `quick-share` disabled. Its states for Phone Link are
`connecting`, `transferring` (with `done` and `total` as t), then one of `done`,
`failed` (with a fixed `error` string), or `canceled`. Every Phone Link update carries
`linked` (b, true) and `device-name` (s, the paired name). `CancelTransfer(s id)`
cancels transfers on either transport, and returns `UnknownObject` for unknown IDs.

Phone notifications (Phase 1) keep today's tray path: connectd posts them through Shell's
`org.gtk.Notifications` interface under the existing app ID `org.gnome.Andromeda.Phone` (with the
same `x-andromeda-*` categories the phone tray code reads) and implements
`org.freedesktop.Application.ActivateAction` for Reply/Dismiss/Mark as read, so
`features/phone/notifications.js` and `notificationSections.js` keep working. `lib/phoneDevices.js`
is rewritten against Connect1 (it is the only file that knows the service's shape).

### Security model
- Identity: an RSA/ECDSA self-signed certificate per protocol as the protocol requires (KDE
  Connect: RSA 2048 per protocol v8; Quick Share: its own keys), stored in
  `$XDG_DATA_HOME/andromeda/connect/` with 0700 directory, 0600 files, created on first run.
- Trust: paired KDE Connect devices pinned by certificate fingerprint; pairing always requires
  the user to accept the verification key shown on both devices. Quick Share: every incoming
  transfer needs the user's Accept, always (no auto-accept in v1).
- Network: ports open only while their feature is on. Parsers bound sizes before allocating
  (packet length caps, JSON depth caps, file count/size caps on transfers, path components
  rejected for `..`/absolute/NUL).
- No root, no setuid; NetworkManager use (Phase 4) through its D-Bus API under polkit rules for
  the active session user.
- Each phase ends with a dedicated security review (Codex review + Claude reading the parsers
  and the pairing/trust code) before merge.

### Tests (Phase 0)
- `cargo test` for `connect/proto` (identity packet round-trips, size caps, malformed input) and
  the D-Bus skeleton (`zbus` on a private bus).
- A JS test for the rewritten adapter against a fake Connect1 service on a private bus.
- Nested rig: `tools/nested.sh` gains a way to run connectd from the build dir on the nested
  private bus; Phase 1 reuses `tools/phone-demo.sh`'s kdeconnectd fake phone.

### Migration (Phase 1, specified here so Phase 0 leaves room)
- Import GSConnect pairings from the bundled daemon's config (the trusted device certificates
  and names under its private config dir) on first start, so users don't re-pair; then the
  bundled daemon is no longer started and `phone/` is removed in the same phase.

## Phase 1 (detail, 2026-11-14)
Testing while prototyping (user, 2026-11-14): no probes; unit tests, `tools/connect-test.sh` and a
nested-shell walkthrough with the fake phone (`tools/fake-phone.sh`, a real `kdeconnectd`).
The fake-phone tests run inside `unshare --user --map-root-user --net` with a dummy interface
(10.99.0.1/24; broadcasts loop back locally), so nothing reaches the real Wi-Fi or the user's phone.
Three steps, one commit each:

### 1A: link, pairing, trust (daemon only, no extension change)
- **Discovery.** UDP 1716 (`SO_REUSEADDR` + `SO_REUSEPORT`, so it coexists with the bundled
  daemon and a fake phone during the migration), IPv4 and IPv6 when available. Broadcast our
  identity (255.255.255.255, plus `ff02::1` on v6) when the `phone` feature turns on, on
  `Refresh()`, and when NetworkManager reports a new primary connection or connectivity (system
  bus signals; no periodic timer). After a paired link drops, retry the broadcast at 1, 3, 10, 30
  and 60 s, stopping when the link returns or the schedule ends; a received identity from a device
  we aren't connected to opens the TCP link.
- **TCP.** Listen on the first free port in 1716–1764 (advertised as `tcpPort`); accept from
  phones that found us. Per protocol v8, as `phone/service/backends/lan.js` does it: the side that
  opened TCP sends its identity in plaintext and becomes the **TLS server**; the other side reads
  it and becomes the TLS client; both then send their identity again inside TLS and the inner one
  is authoritative (must match the outer `deviceId` and `protocolVersion`).
- **TLS.** rustls, mutual certificates, TLS 1.2 and 1.3, our identity certificate. Peer
  certificates are accepted by custom verifiers that check only the handshake signature with the
  ring provider's algorithms; trust is decided after the handshake: certificate CN must equal the
  `deviceId`; a paired device's certificate must equal the pinned one byte for byte, otherwise
  the link is dropped (logged as a warning without ids). Keepalive on every socket: idle 180 s,
  interval 15 s, 3 probes (gentle on phone battery; Connected may lag a lost phone by ~4 min).
- **Framing.** Newline-delimited packets read through a reader that enforces `MAX_LINE_BYTES`
  while buffering (drop the link on overflow); `parse_packet` unchanged. Unknown packet types are
  ignored. Identity validation adds: `incomingCapabilities`/`outgoingCapabilities` at most 64
  entries, each 1–64 ASCII chars from `[a-z0-9._]`; `deviceType` one of `desktop`, `laptop`,
  `phone`, `tablet`, `tv` (anything else is rejected); one link per device id (a new verified
  link replaces the old one).
- **Our identity packet.** `deviceType` `laptop` (Chassis from hostname1 `chassis`: `desktop`
  stays desktop, else laptop), `protocolVersion` 8, capabilities exactly the Phase 1 set:
  incoming `kdeconnect.battery`, `kdeconnect.notification`, `kdeconnect.telephony`,
  `kdeconnect.sftp`, `kdeconnect.share.request`; outgoing `kdeconnect.battery.request`, `kdeconnect.notification.request`,
  `kdeconnect.notification.reply`, `kdeconnect.notification.action`,
  `kdeconnect.findmyphone.request`, `kdeconnect.telephony.request_mute`,
  `kdeconnect.sftp.request`.
- **Pairing (v8).** `kdeconnect.pair` `{pair: true, timestamp: <unix seconds>}` both ways;
  `{pair: false}` rejects or unpairs. Verification key: SHA-256 over the two certificates'
  SubjectPublicKeyInfo DER, the greater one (byte order) first, then the decimal timestamp of the
  request; first 8 hex digits, upper case (same as `phone/service/device.js`). A request expires
  after 30 s (one-shot timer per request). An incoming request with a timestamp more than 30 min
  away from our clock is rejected. Only one pending request per device; requests from unpaired
  devices are rate limited to one per 5 s (extra ones dropped).
- **Trust store.** `$XDG_DATA_HOME/andromeda/connect/devices/<id>.json`
  (`{id, name, type, certificate}` PEM; same private-file rules and atomic writes as
  `state.json`), at most 32 paired devices. Written only after the user accepted.
- **Legacy import.** When the identity is first created and `$XDG_CONFIG_HOME/andromeda/phone/`
  (default `~/.config/...`) holds a valid `certificate.pem` + `private.pem` pair (key matches the
  certificate, CN is a valid device id, RSA or ECDSA, files are regular non-symlink files ≤ 16 KiB),
  connectd copies it as its identity and uses its CN as `deviceId`, so phones paired with the
  bundled daemon still recognize the laptop. Root method `ImportPairings(a(ssss) devices)` (id,
  name, type, certificate PEM; at most 32; each validated; existing pairings are kept, never
  overwritten) lets the extension hand over the bundled daemon's paired list from its GSettings
  once (step 1C calls it).
- **D-Bus.** Device objects as specified above (Phase 1 properties `Id`, `Name`, `Type`,
  `Protocol` = `kdeconnect`, `Paired`, `Connected`, `Reachable` (link up, paired or not),
  `VerificationKey` (while a request is pending, else empty); methods `RequestPair() → s verificationKey`,
  `AcceptPair(s verificationKey)`, `RejectPair()`, `RejectPairKey(s expectedKey)`, `Unpair`;
  signal `PairRequested(s)`), added and removed through the
  ObjectManager. Paired devices are exported even when offline; unpaired ones only while linked.
  Root method `Refresh()`. Turning `phone` off closes every link and socket.

**1A notes (implementation decisions):**
- Resource limits: 16 pending TCP handshakes, 16 linked unpaired devices, bounded
  link/command/event queues, and 64 recent incoming-request timestamps retained across
  reconnects (pruned on events, never by polling).
- `Connected` means paired and linked; `Reachable` also includes unpaired links.
- Incoming pairing confirmations may omit `timestamp`, as the reference GSConnect
  implementation does; the original outgoing request timestamp remains authoritative.
  New incoming requests require a timestamp; every pair-true packet we send includes it.
- Duplicate ids in a validated import batch keep the first entry; existing pairings
  always win, including their stored name and type.
- Security review (Codex + Claude, 2026-11-14), fixed before merge:
  - `AcceptPair(s verificationKey)`: the approval carries the key the user compared, so a LAN
    peer that replaces an unpaired device's link and re-requests can't inherit a delayed
    Accept. While a request is pending, a link with a different certificate for that id is
    refused (same certificate may reconnect; that clears the request).
  - `ImportPairings` is one-shot and only open after the legacy identity was adopted
    (`legacyImportPending`, persisted). Same-user processes can write the trust store
    directly anyway; this keeps the bus API from adding pins outside the migration.
  - A failed TCP accept or UDP receive drops that event instead of stopping the LAN service.
  - KDE Connect omits `tcpPort` outside UDP discovery; it is optional (found by the
    fake-phone test: every link was rejected before).

### 1B: phone features (daemon)
Everything below runs only on a paired, linked device and only while `phone` is on. The
extension keeps today's contract with the bundled daemon, so `features/phone/notifications.js`
works unchanged once 1C switches the adapter:

- **App identity.** While `phone` is on, connectd also owns `org.gnome.Andromeda.Phone` and
  exports `org.freedesktop.Application` at `/org/gnome/Andromeda/Phone`: `ActivateAction(s, av,
  a{sv})` handles action `device` with one `(ssbv)` target `[deviceId, name, hasParameter,
  parameter]`; `Activate`/`Open` are no-ops. Names: `closeNotification(s remoteId)`,
  `replyNotification((ssa{ss}) requestReplyId, text, {})`, `activateNotification((ss) remoteId,
  action)`, `acceptPair(s verificationKey)`, `rejectPair`, `muteCall`, `ring`. Anything else, an
  unknown/unpaired device id or a wrong parameter type: `InvalidArgs`. Name lost or `phone` off:
  every posted notification is withdrawn.
- **Posting.** `org.gtk.Notifications.AddNotification('org.gnome.Andromeda.Phone', id, a{sv})`
  on Shell's bus name `org.gtk.Notifications`, `/org/gtk/Notifications`; `RemoveNotification`
  to withdraw. Fields: `title`, `body`, `icon` (serialized GIcon: `('bytes', <ay>)` for a phone
  app icon, else `('themed', <['phone-symbolic']>)`), `priority` (`normal`/`high`/`urgent`),
  `category`, `default-action` + `default-action-target`, `buttons` (`aa{sv}` with `label`,
  `action` `app.device`, `target`). Ids: `<deviceId>|<remoteId>`, or
  `<deviceId>|<remoteId>|<requestReplyId>` when the phone allows replies (the shape
  `REPLY_REGEX`/`DEVICE_REGEX` in `features/phone/notifications.js` parse). At most 64 live
  phone notifications per device; the oldest is withdrawn first.
- **Notifications** (`kdeconnect.notification`, as in `phone/service/plugins/notification.js`):
  on link up send `kdeconnect.notification.request {request: true}`. Each packet: `id` (≤ 256
  chars), `appName` (≤ 64), `title`/`text`/`ticker` (≤ 4 KiB each, controls stripped except
  newline), `isClearable`, `silent` (silent ones are posted only when they arrive as the
  answer to our request, i.e. never bannered: priority `low`), `requestReplyId` (UUID or the
  notification's own `id`, else ignored), `actions` (≤ 8 strings ≤ 64 chars → buttons via `activateNotification`),
  `isCancel` (withdraw). Category `x-andromeda-phone-app:<appName>`. `x-andromeda-chat` is true when the packet has a
  `conversation` or a `requestReplyId`; an update with the same `payloadHash` and no payload keeps its image (*Rev 2026-12-31*, spec 39 I). Title is `title` or
  `appName`; body `text` or `ticker`. Icon payload: when `payloadSize` ≤ 512 KiB and
  `payloadTransferInfo.port` is in 1739–1764, open a second TCP connection to the phone's
  address on that port, TLS **client** with the same identity, require the pinned
  certificate, read exactly `payloadSize` bytes within 10 s, and use them only if they start
  with the PNG or JPEG magic; otherwise post without it. At most 4 payload downloads at once
  per device; never written to disk. Dismissed in the tray (`closeNotification`): send
  `kdeconnect.notification.request {cancel: <id>}`. `replyNotification`:
  `kdeconnect.notification.reply {requestReplyId, message}` (message 1–4096 chars).
  `activateNotification`: `kdeconnect.notification.action {key: id, action}` for an action the
  phone offered.
- **Battery** (`kdeconnect.battery {currentCharge, isCharging, thresholdEvent}`): on link up
  send `kdeconnect.battery.request {request: true}`. Device property `Battery (bbi)` =
  (present, charging, percent 0–100; `(false, false, -1)` until known or when offline).
  `thresholdEvent == 1` while not charging posts `<deviceId>|battery-low`, title
  "<name>: Battery is low", body "<n>% remaining", button **Ring** (`ring`); withdrawn when
  charging starts or the level rises above it. Category `x-andromeda-phone-app:Battery`.
- **Locate.** Device method `Ring()` and action `ring`: send `kdeconnect.findmyphone.request {}`.
- **Calls** (`kdeconnect.telephony {event, contactName, phoneNumber, isCancel}`, as in
  `phone/service/plugins/telephony.js`): `ringing` posts `<deviceId>|call` (urgent, title the
  contact name, else the number, else "Unknown Contact"; body "Incoming call"; button **Mute**
  → `kdeconnect.telephony.request_mute {}`); `talking` replaces it with "Ongoing call" (no
  button, priority normal); `isCancel` or a link drop withdraws it. Signal
  `CallState(s state, s contact)` with state `ringing`, `talking` or `idle`. Other events
  (`missedCall`, `sms`) are ignored. Contact name and number ≤ 256 chars.
- **Shared links** (`kdeconnect.share.request {url}`; *Rev 2026-12-30*, issue #12: the move to Connect dropped them): a link
  shared from the phone opens in the default browser, as spec 39 promises. Paired phones only, `http` and `https` only, ≤ 8 KiB.
  Signal `LinkShared(s url)`, sent to the Shell alone, which opens it. The address is never logged. Known limit: text and
  files shared from the KDE Connect app are still ignored; files go through Swoop Share.
- **Pair requests** get a notification too (`<deviceId>|pair-request`, title "Pair with
  <name>?", body "Verification key: <key>", buttons **Accept** (`acceptPair` with the key) and
  **Reject**), withdrawn when the request resolves or expires. The 1C panel hides it while it
  shows the same request.
- **Never logged:** notification text, contact names or numbers, app names, icons.
- **Tests.** `tools/fake-android.py`: a scripted KDE Connect phone in Python (stdlib `ssl` +
  `openssl` for its certificate) that pairs and then sends notifications (with an icon
  payload), cancels, battery levels, threshold events and call events, and records what it
  receives (`findmyphone.request`, `notification.reply`/`action`/`request`, `request_mute`).
  Controlled through a Unix socket under `$XDG_RUNTIME_DIR`; 1C's nested walkthrough uses it.
  A fake `org.gtk.Notifications` (Python Gio) on the private bus records Add/Remove calls.
  `tools/connect-test.sh` gains a features stage (netns as before).

**1B notes (implementation decisions):**
- Post immediately with the themed phone icon, then replace the same ID when a
  valid icon arrives. Failed downloads leave the original notification in place.
  Dismiss/cancel/replacement cancels its download; generation/revision checks and
  the tray's live-ID check suppress stale replacements.
- KDE Connect has no end-of-snapshot marker. Treat the first 10 seconds after our
  notification request as its response window for silent packets; later silent
  packets are ignored. Accepted silent packets always have priority `low`.
- Accept/Reject notification buttons necessarily target an unpaired device. They
  are allowed only for a current incoming request on its live link, with Accept
  bound to the compared key exactly as in 1A. All other app actions require a
  paired, linked device.
- Truncate display content at UTF-8 boundaries; ignore invalid/overlong IDs. Skip
  malformed/overlong offered actions instead of changing the action key sent back
  to the phone. Reply metadata must be the empty `a{ss}` supplied by the tray.
- The otherwise unspecified category labels for local call and pairing alerts are
  `Calls` and `Pairing` (`x-andromeda-phone-app:` prefix as for Battery).

- Review fixes (Codex + Claude, 2026-11-14), before merge:
  - Icons must declare at most 1024×1024 px (PNG IHDR / JPEG SOF read before posting): a small
    file can claim huge dimensions and make the Shell allocate gigabytes when it decodes.
  - Remote ids ending in `|<uuid>` are rejected, so `<device>|<remote>` never parses as a
    repliable id in `REPLY_REGEX`.
  - Repliable notifications get no default action (an empty `replyNotification` is invalid;
    the tray's Reply entry sends the text). 1C: the extension's bare Reply action
    (`_reply(notification, '')`, which opened the bundled daemon's reply window) must open the
    inline entry instead.
  - `NameOwnerChanged` for the app name and `org.gtk.Notifications` is drained on its own task
    (coalesced watch), so owner churn can't stall the controller.
  - Unconfirmed withdrawals (≤ 1024) are kept and retried when `org.gtk.Notifications` gets an
    owner again, so persisted phone notifications don't outlive the link.

### 1C: extension switch-over (two Codex steps: 1C-1 switch-over, 1C-2 phone files)
Testing: unit tests + a nested walkthrough with `tools/fake-android.py` (no probes).

**1C-1 switch-over**
- **Finding connectd.** `lib/phoneService.js` looks for the binary at
  `/usr/libexec/andromeda-connectd` (packaged; system service files already exist), then
  `~/.local/libexec/andromeda-connectd` (developer install by the new `tools/install-connect.sh`:
  release build from the worktree, installs the binary and writes
  `~/.local/share/dbus-1/services/org.gnome.Andromeda.Connect.service`). Neither present: status
  `missing` with the panel text "Phone Link needs the Andromeda Connect service" (no install
  button in 1C; Phase 5 setup installs it).
- **Activation files.** `installPhoneService` (rename kept) now writes
  `<data>/dbus-1/services/org.gnome.Andromeda.Phone.service` and
  `<data>/applications/org.gnome.Andromeda.Phone.desktop` with `Exec=<connectd>` (the desktop
  file stays: Shell needs it for the notification source; `DBusActivatable=true`,
  `NoDisplay=true`, same name/icon), plus the Connect service file for the developer install
  (reconcile its Exec to the selected binary). When the packaged binary is selected, remove
  the user Connect service file only if its Exec points to
  `~/.local/libexec/andromeda-connectd`; preserve every other Connect override and other files.
  Phone service/desktop Exec always match the selected binary.
- **Lifecycle.** Phone Link enabled (its feature on, user mode): call `EnableFeature('phone')`
  (this auto-starts connectd). Phone Link turned off in preferences: call
  `DisableFeature('phone')`. Both atomically preserve `quick-share` and other clients' changes;
  never read-modify-write `Features`. Extension `disable()` keeps today's semantics of
  `PhoneService.disable(quit)`: where it used to quit the daemon, call `DisableFeature('phone')`; otherwise leave
  connectd running. Running state = `org.gnome.Andromeda.Connect` has an owner and `Features`
  contains `phone`; `Errors` entries map to `failed` with their text.
- **Old daemon.** If `org.gnome.Andromeda.Phone` is owned by a process that does not also own
  `org.gnome.Andromeda.Connect`, it is the bundled GSConnect daemon from before the update: send
  it the `quit` action (`org.gtk.Actions.Activate('quit')`, as `_quit()` does today) once.
  connectd retries the app name when it frees.
- **Migration.** After `phone` is on, once per Shell session: read the bundled daemon's
  GSettings (`phoneSettings`: `devices` list, each `Device` schema's `paired`, `name`, `type`,
  `certificate-pem`) and call `ImportPairings` with the paired ones that have a certificate.
  `AccessDenied` (already migrated / no legacy identity) is expected and silent. Copy the old
  computer name (`name` key) to `DeviceName` the first time only if `DeviceName` still equals
  connectd's default (read once, compare, then set; never overwrite a user-set name).
- **Adapter.** `lib/phoneDevices.js` is rewritten on Connect1 (ObjectManager client at
  `/org/gnome/Andromeda/Connect`, `DO_NOT_AUTO_START`; `g-properties-changed` +
  `PairRequested`/`CallState` signals), keeping the snapshot shape consumers read: `id`, `name`,
  `path`, `type`, `paired`, `connected`, `pairing` (`{state: 'incoming'|'outgoing', key}` from
  the new device property `PairState` (s: `''`, `incoming`, `outgoing`) that connectd adds in
  this step, plus `VerificationKey`), `battery` (`{charging, level, iconName}` from `Battery`;
  `iconName` computed like today's), `mounted`/`mountUri` (1C-2; false/null in 1C-1),
  `connectivityReport: null`, `actions` (`ring`, `mount` only). Keep the peer session's
  coalescing (`_uiIdle` in `features/phone.js`, mount-info cache): one `changed` per bus burst.
  `acceptPair(id, key)` passes the key the panel displayed. `cancelPair` uses the key returned by
  `RequestPair` or the cached `VerificationKey` for `RejectPairKey`, with `RejectPair()` as the
  fallback for older daemons. A failed reject restores masked outgoing progress.
  `pair`, `unpair`, `ring` and `refresh` map to their Connect1 methods.
  A RequestPair D-Bus error clears the panel's pending request and queues a coalesced re-render;
  it must not leave the panel waiting with an empty verification key.
  `computerName` reads `DeviceName`; preferences that rename the computer set it. Update the
  entry only when DeviceName changes and the entry has no unapplied edit.
- **Dropped UI** (spec decision): clipboard push (`features/phone/clipboard.js` removed; spec 169 replaces it), Messages
  / SMS, Send files (Quick Share replaces it in Phase 2; `phone-file-chooser.js` removed if
  nothing else uses it), signal strength. Panel tiles left: Locate, Files (1C-2), battery.
- **Notifications contract.** `features/phone/notifications.js`: drop the desktop-to-phone
  `withdrawNotification` mirroring (unsupported); the bare **Reply** action opens the inline
  reply entry instead of calling `_reply(notification, '')`. Everything else keeps working
  against connectd's `org.gnome.Andromeda.Phone` app.
- **Removal.** Delete `phone/` (the GSConnect fork, its UI, gresource, licenses entries),
  `tools/vendor-gsconnect.py`, and tests that only exercised it; update `NOTICE.md`,
  `tools/lint.sh` paths, `metadata`/schemas only if a key is no longer read (the phone schema stays
  for migration). `tools/fake-phone.sh`/`tools/phone-demo.sh` switch to `tools/fake-android.py`
  with a `--only <deviceId>` filter (the nested connectd's id) so it never talks to the user's
  live Phone Link.
- **Nested.** `tools/nested.sh` makes connectd D-Bus-activatable on the nested private bus (its
  data dir's service files, the binary from the worktree's `connect/target/release` or the
  developer install), labeled wallpaper "Phone Link (Connect)".

- Migration review (2026-11-14, against the real settings): the bundled daemon stored GSConnect's
  type `smartphone` (schema default) and may hold an empty name, which connectd rejects for the
  whole batch. `legacyType`/`legacyName` in `lib/phoneService.js` map them (`smartphone` → `phone`,
  empty → `Phone`). Follow-up for Phase 5: `read_regular` opens every path component with
  `O_NOFOLLOW`, so a symlinked home ancestor (Silverblue's `/home → /var/home`) would block the
  legacy import; resolve the home prefix first.

**1C-2 phone files** (after 1C-1 is verified)
- Device method `MountFiles() → (s uri, s password)`: connectd sends `kdeconnect.sftp.request
  {startBrowsing: true}`, waits ≤ 10 s for `kdeconnect.sftp {ip, port, user, password, path}`
  (ip must equal the link's peer address; port 1739–1764; strings bounded), and returns
  `sftp://<user>@<ip>:<port><path>` and the one-time password to the caller only (never a
  property or signal, never logged).
- The extension mounts it with `Gio.File.mount_enclosing_volume` and a `Gio.MountOperation`
  that answers the password and accepts the host-key question for that host:port only (as
  `phone/service/plugins/sftp.js` did), on connect of a paired device (auto-mount, Googlebook
  style) and on the Files tile; unmounts on disconnect, unpair, Phone Link off and disable.
  `mountUri` = the mount root; the Files tile opens it. Measure the GVfs SFTP keep-alive cost
  on the phone afterwards; fall back to mount-on-first-click if it's costly.


**1C-2 notes (implementation decisions):**
- Mount ownership stays in the extension. `MountFiles() -> (s uri, s password)`
  returns credentials only to waiting callers; the Phase 0 `FilesUri` and
  `UnmountFiles` placeholders are not exported. Actual `mounted`/`mountUri` are
  cached from a real Gio.Mount, discovered asynchronously after mount success
  (including ALREADY_MOUNTED), and invalidated by external unmounts.
- Concurrent calls share one link-scoped request/deadline, not a cached password.
  Both the event loop and waiting method enforce the one-shot ten-second expiry.
  Drop/replacement/unpair/off cancel waiters. KDE Connect supplies no request token;
  only replies on the current link with a pending request are consumed.
- Path length counts Unicode scalar values; UTF-8 path bytes are percent-encoded
  except unreserved characters and `/`. Literal `%` is escaped too. No controls
  or `..` components; `multiPaths`/`pathNames` have no effect.
- GVfs host acceptance matches its translated unknown-key message and choices,
  with an exact `[host]:port` (optionally repeated in OpenSSH's resolved-address
  parentheses). Changed-key warnings, other endpoints, unknown questions/choices,
  and translations that reorder placeholders abort. The password is never saved;
  no ssh-agent key is added and no known_hosts file is edited by Andromeda.
  GVfs/SSH retain their normal host-key behavior.
- Mount once per connection, retry only on reconnect or Files click. A failed
  tile says “Files unavailable” for about four seconds, then returns to Files.
  Pending tiles are insensitive. New mounts wait for user mode; locking leaves
  existing mounts intact. Busy mounts remain in Files after a normal, non-FORCE
  unmount attempt. A reconnect waits for earlier mount/unmount cleanup before
  mounting again. Cancellation/late completions cannot restore disabled state.
- Tests use injected GIO files/mounts (no real mounts), plus fake-phone response
  controls for defaults, overrides, delay, wrong IP and no answer. No crates added.
- Validation: 47 Rust tests, clippy `-D warnings`, fmt, JS lint and schema dry-run
  pass. Full unit suite: 81 passed, performance-test.js failed waiting for a
  file-monitor event; sound-theme-wrapper-test.js passed using inotify doubles.
  Integration built but namespace networking was denied by this sandbox; no
  nested walkthrough or real-phone SFTP/keep-alive measurement was possible here.

## Phase 2 (detail, 2026-11-15): Quick Share on the same network
User, 2026-11-15: "start Phase 2 tonight". Same testing rule as Phase 1: no probes; unit tests,
`tools/connect-test.sh` stages in a private network namespace, a nested walkthrough, then a real
check with the user's Pixel (ask first: it makes the laptop visible on the user's Wi-Fi).

**Source.** The protocol is ported from rquickshare's `rqs_lib` at the revision Packet pins
(github.com/nozwock/rquickshare `c9ac93f5`, GPL-3.0, Martichou; ~4300 lines) into our own crate
`connect/quickshare` (`GPL-3.0-only`, so the combined work is GPLv3; attribution goes into NOTICE in
Phase 5). We port rather than depend because, read 2026-11-15:
- `process_introduction` builds the destination with `dest.push(file.name())`: a sender-chosen
  `../../.bashrc` or `/home/u/.bashrc` writes outside Downloads (path traversal), and
  `File::create` follows symlinks after a racy `exists()` check.
- ~50 `unwrap()`s, several on peer input (e.g. an invalid EC point); our release profile is
  `panic = "abort"`, so one malformed frame would kill Phone Link too.
- Global statics, a multi-thread runtime, its own mDNS responder on 5353 (a fork of mdns-sd), a
  BLE scanner with no off switch, and `set_powered(true)` on the Bluetooth adapter.
The `.proto` files are in `connect/quickshare/proto/` (Apache-2.0, Google, except for Chromium's
BSD-3-Clause `wire_format.proto`); their prost 0.14
output is checked in under `src/proto/` (generated with prost-build + protox; regenerate with
`tools/quickshare-proto-gen/`, network needed). Vendored additions: prost, prost-derive, aes, cbc
(and their deps). Crypto uses ring wherever it covers it (P-256 ECDH, SHA-256/512, HMAC-SHA256,
HKDF-SHA256, random); `aes` + `cbc` only for AES-256-CBC with PKCS#7.

**Reference peer.** `tools/quickshare-peer/` is a test-only program on the pinned rqs_lib
(not in the workspace or vendor tree; `tools/quickshare-peer.sh build` needs network and
`PROTOC`). `receive --out DIR [--decline] [--port N]` and `send --addr IP:PORT [--text T | --url U]
[FILE...]`, printing `PORT`, `OFFER <kind> <pin> <bytes>`, `PIN`, `PAYLOAD`, `RESULT <state>`.
Verified 2026-11-15: peer to peer in a netns, 3 MB file, PINs match, bytes identical. Interop
stages skip with a clear message when the peer isn't built.

Steps, one commit each: 2A receive, 2A-2 Bluetooth scan, 2A-3 trusted devices, 2B send (all
daemon), 2C extension. Share
entries in Stash and on the desktop are 2D, after the other sessions' desktop file jobs.

### Protocol notes (what the port must keep)
- Framing: 4-byte big-endian length + protobuf `OfflineFrame` (cleartext until UKEY2 finishes,
  then `SecureMessage` with AES-256-CBC + HMAC-SHA256 over `DeviceToDeviceMessage` with sequence
  numbers checked strictly in order). Payloads (BYTES for sharing frames, FILE for file data) arrive
  as `PayloadTransfer` chunks with offsets; a chunk with the LAST flag ends the payload.
- UKEY2 (P-256, HKDF labels `UKEY2 v1 auth`/`UKEY2 v1 next`, D2D salts, `ENC:2`/`SIG:1`): exactly
  rqs's derivation. The 4-digit PIN is `to_four_digit_string(auth_string)`. Peer EC coordinates
  are big-endian with an optional leading zero: strip leading zeros, reject > 32 bytes, left-pad
  to 32 (rqs only truncates; a short coordinate would fail there).
- Endpoint info (mDNS TXT `n`, connection request): byte 0 = version/visibility/device type
  (`type << 1`), 16 random bytes, name length, UTF-8 name (≤ 255 bytes). Device types: unknown,
  phone, tablet, laptop (ours: laptop, or desktop from hostname1 chassis like Phase 1).
- mDNS: service type `_FC9F5ED42C8A._tcp`, instance name = base64url(no pad) of
  `0x23 + 4-byte endpoint id + FC 9F 5E + 00 00` (rqs `gen_mdns_name`). Endpoint id: 4 random
  alphanumeric bytes, new per service start.
- Keep-alives every 10 s while a connection is open (protocol requirement, not a poll).

### 2A: receive (daemon only)
- **Feature gate.** Quick Share receive requires `quick-share` in `Features`. Turning it off
  cancels Quick Share transfers (partial files removed), withdraws the mDNS service and closes
  the listener. The same D-Bus interface also carries Phone Link transfer controls and signals (2F).
- **D-Bus.** New interface `org.gnome.Andromeda.Connect1.QuickShare` on the root object (Phone
  Link's interfaces don't change):
  - `Visibility` (s, rw, persisted in `state.json`): `everyone`, `everyone-temporary`,
    `hidden` (default `hidden`). `everyone-temporary` returns to `hidden` after 10 minutes (one
    one-shot timer; Android's own "Everyone for 10 minutes"); `VisibleUntil` (t, unix seconds, 0
    when not temporary). Invalid values: `InvalidArgs`.
  - `DownloadDir` (s, read-only): where files land (see below).
  - `AnswerTransfer(s id, b accept)`, `CancelTransfer(s id)` (`UnknownObject`-style error for an
    unknown id).
  - Signal `IncomingTransfer(s id, a{sv} info)`: `device-name` s, `device-type` s, `pin` s,
    `kind` s (`files`, `text`, `url`), `files` a(st) (sanitized name, size), `total-size` t,
    `text-preview` s (text/URL kinds only, ≤ 128 chars, as the sender's preview field).
  - Signal `TransferChanged(s id, s state, a{sv} info)`: states `transferring` (info `done`,
    `total` t; at most 4 per second plus the last one), then one terminal state: `done` (info
    `paths` as saved files, or `text` s for text/URL), `declined`, `canceled` (by either side),
    `failed` (info `error`: short fixed reason, no peer data), `timed-out`, `no-space`.
  - Errors: `Errors["quick-share"]` = `mdns-unavailable` when Avahi isn't on the system bus,
    `listen-failed` when no socket could be opened; cleared when that recovers.
- **Listener.** IPv4 TCP on a random port (0.0.0.0, port 0) while visibility isn't `hidden`.
  At most 4 concurrent inbound connections (extra ones closed at accept), handshake (up to the
  introduction) within 15 s, consent within 60 s (then `timed-out`, rejection sent), then a
  30 s read idle limit during transfer. Frame cap 5 MiB checked before allocating; BYTES payload
  cap 1 MiB total; at most 1000 files per transfer; declared sizes must be ≥ 0 and their sum must
  fit (statvfs free space minus outstanding reservations minus 512 MiB) or the transfer
  is answered `no-space` without asking. Reservations are shared per filesystem
  (download-directory st_dev), acquired on prepare, reduced by bytes written, and released
  on every terminal path, including decline, cancel, failure, timeout and daemon stop.
  Recheck before writes begin, every 64 MiB and at completion; a crossed floor or ENOSPC
  fails with `no-space` and cleans partial files.
- **mDNS via Avahi** (system bus, `org.freedesktop.Avahi`): `EntryGroupNew`, `AddService`
  (interface -1, protocol INET, flags 0, our instance name, type, domain `local`, host empty, port,
  TXT `n=<base64url endpoint info>`), `Commit`; `Reset` + `Free` when hidden or off. On
  `StateChanged` COLLISION or FAILURE: new endpoint id once, then `Errors`. Watch the Avahi name
  owner; re-publish when it comes back. No mDNS socket of our own. The Bluetooth scan that helps
  Android see us is step 2A-2 (on by default, user 2026-11-15).
- **Consent.** Every transfer needs `AnswerTransfer(id, true)`; step 2A-3 adds the one
  exception, trusted Phone Link devices (user 2026-11-15).
  Wi-Fi credential offers are rejected right away (`failed`, error `unsupported`), never shown.
- **Saving files** (the security core):
  - `DownloadDir`: `XDG_DOWNLOAD_DIR` from `$XDG_CONFIG_HOME/user-dirs.dirs` (only the
    `"$HOME/..."` or absolute form), else `$HOME/Downloads`; created 0755 if missing. Opened once
    per transfer as a directory fd (`O_DIRECTORY | O_NOFOLLOW`); every file operation is relative
    to that fd.
  - Name sanitizing: take the part after the last `/` or `\`; drop NUL and control characters;
    trim spaces and trailing dots; a leading `.` becomes `_`; empty, `.` or `..` becomes
    `file`; cap at 200 bytes on a UTF-8 boundary keeping the extension. Duplicates within one
    transfer and existing files get ` (1)`, ` (2)` ... before the extension.
  - Write to `.<name>.andromeda-part` created with `openat(O_CREAT | O_EXCL | O_NOFOLLOW |
    O_CLOEXEC, 0644)`; on completion `fsync` then `renameat2(RENAME_NOREPLACE)` to the final
    name (on EEXIST pick the next number). Chunks must be in order at the expected offset and never
    exceed the declared size; a short file at LAST is `failed`. Any failure or cancel unlinks the
    part files of that transfer.
- **No panics on peer data**: the quickshare crate and the daemon's quickshare module deny
  `clippy::unwrap_used`, `clippy::expect_used`, `clippy::indexing_slicing`,
  `clippy::arithmetic_side_effects` (outside tests); all peer integers are range-checked.
- **systemd unit** omits filesystem sandboxing so connectd can identify callers through `/proc` ([spec 93 Rev 1](93-one-line-install.md#rev-1-2026-11-28-fixes-from-the-first-install-on-a-second-machine)).
- **Logs**: generic status only; never device names, file names, PINs or text.
- **Tests**: unit tests (frame/endpoint parsing with malformed and oversized input, UKEY2 client ↔
  server round trip in-process with matching PINs and keys (compatibility itself is proven by the
  reference-peer stage), D2D encrypt/decrypt round trip, name sanitizer
  table including `../x`, `/etc/passwd`, `a\b`, `..`, `.bashrc`, NUL, 300-byte names, duplicate
  names, symlink planted at the part name). `tools/fake-avahi.py` (system-bus fake: EntryGroup
  with AddService/Commit/Reset/Free/StateChanged, ServiceBrowser, ResolveService, JSON log like
  the other fakes). New `connect-test.sh --quickshare` stage in the netns: connectd with fake
  Avahi and a private system bus; checks publication (type, port, TXT decodes to our name), then
  reference peer `send` → `IncomingTransfer` (PIN equals the peer's) → accept → file identical in
  DownloadDir; decline; timeout (short via `ANDROMEDA_CONNECT_QS_CONSENT_SECONDS` test override,
  min 1); text and URL; a sender-named `../escape.txt` lands as `escape.txt` inside DownloadDir;
  feature off mid-transfer removes the part file; hidden withdraws the service and closes the port.

#### 2A notes (implementation decisions)

- Persist the temporary Unix deadline alongside visibility; restarts keep the original
  expiry, and an already-expired choice becomes hidden before opening a listener. Root
  Connect remains the sole state writer, preserving concurrent phone/name changes.
- Hidden closes the listener and advertisement; current transfers may finish. Feature off
  and daemon shutdown cancel sessions and clean partial files. Completion publishes final
  file names after every declared file has received LAST, then fsyncs the directory.
- Interpret the 1 MiB BYTES cap as the cumulative declared sizes per session, including
  sharing control frames and text. Also bound unfinished BYTES payloads to 16, distinct ids
  to 1024, and filename conflict searches to 100,000 candidates. Writes have a five-second
  deadline; partial reads/writes survive consent and keep-alive selection.
- Use five-second recovery backoff only for unavailable/disconnected system buses or a
  failed listener. Normal Avahi recovery uses its name-owner signal. Root Errors merges
  with phone errors; listen-failed takes precedence over mdns-unavailable.
- Emit EC coordinates at their full 32-byte width, plus a sign zero when needed,
  so rqs peers lacking short-coordinate padding can decode them. Accept short peer
  coordinates by left-padding; HKDF salts, labels, transcript bytes and PIN math stay exact.
- Cover `../escape.txt` in the daemon download-writer test (also in a duplex session), since
  the reference peer has no hostile-name option. The integration launcher locates the peer
  before switching to its isolated HOME/cache. Private-bus and reference-peer execution
  remains for Claude outside the sandbox; no real Wi-Fi visibility was enabled here.
- Route all transfer strings through one D-Bus info builder: strip Unicode Cc/Cf from
  device names (trim, 64 chars, fallback `Unknown device`) and previews (128 chars after
  filtering); replace only NUL with U+FFFD in received text/URLs. Filenames also strip Cf.
- Limit cleartext prefixes to 64 KiB. Before prost decoding, use an allocation-free wire
  preflight with field paths and shared counts across duplicate enclosing messages:
  16 cipher commitments, 1000 files, one text or Wi-Fi metadata entry; no app/certificate
  entries. Wi-Fi still follows the explicit unsupported-offer rejection.
- Own download fds in a per-transfer `spawn_blocking` worker, including directory setup,
  free-space/name checks, writes, fsync, publication and Drop cleanup. Await each write
  for back-pressure and join cleanup after cancellation before publishing a terminal state.
- Part names are `.<name>.<transfer-id>.andromeda-part`; bound local ids to 32 alphanumeric
  bytes and assert the 255-byte name limit. Concurrent transfers may reserve the same final
  name; `RENAME_NOREPLACE` and renumbering settle that race when they finish.

### 2A-2: Bluetooth scan for nearby sharing (daemon only)
User, 2026-11-15: "I'm fine with this background scanning, in fact it should be enabled by default.
However, there should be a toggle to turn this off." Android broadcasts a BLE advertisement with
service data for UUID `0xFE2C` when its Quick Share sheet opens, and it may not re-query mDNS for a
receiver that was already published (rqs `BleListener`, "a device is sharing nearby").
- **Setting.** `BluetoothScan` (b, rw, persisted in `state.json`, default true) on the QuickShare
  interface. 2C mirrors the GSettings key `quick-share-bluetooth-scan` (b, default true; prefs
  row **Find nearby sharing devices with Bluetooth**) into it on enable and on change.
- **When it runs.** While `quick-share` is on, `BluetoothScan` is true and a BlueZ adapter
  (`org.bluez`, system bus) is `Powered`. Never set `Powered`; never pair or connect. Follow
  adapters through BlueZ's ObjectManager (`InterfacesAdded`/`Removed`, `Powered` changes) and the
  `org.bluez` name owner, so it resumes after Bluetooth is turned on or bluetoothd restarts.
- **How.** `Adapter1.SetDiscoveryFilter({Transport: "le", UUIDs: ["0000fe2c-0000-1000-8000-00805f9b34fb"],
  DuplicateData: true})` then `StartDiscovery()` on the first powered adapter; `StopDiscovery()`
  when any condition above ends (BlueZ scopes discovery to our bus connection, so other apps'
  discovery is unaffected). Watch `org.bluez.Device1` objects' `ServiceData` (InterfacesAdded and
  PropertiesChanged) for the `fe2c` key; anything else is ignored. If the real Pixel's adverts
  don't pass the UUID filter (rqs found btleplug's filter unreliable), fall back to the
  `Transport: "le"` filter alone and match `ServiceData` ourselves; note which one shipped.
- **What a sighting does.** At most one per 10 s (rqs's rate). Visible (`everyone*`): re-announce
  the mDNS service (`Reset` + `AddService` + `Commit` on the same entry group, same name).
  Hidden: emit `NearbySharing()` (new signal, no arguments; at most one per 30 s); 2C turns it
  into a notification **A nearby device is sharing** with **Become visible for 10 minutes**.
- **Privacy/logs.** No addresses, names or service data in logs or on D-Bus.
- **Tests.** `tools/fake-bluez.py` (system-bus fake: ObjectManager at `/`, `/org/bluez/hci0` with
  `Adapter1` `Powered` rw, `SetDiscoveryFilter`/`StartDiscovery`/`StopDiscovery` logged, and a
  test-only control interface to add a `Device1` with `ServiceData` or change it; 2B adds
  `LEAdvertisingManager1` to the same fake). `--quickshare` stage: scan starts only when powered
  and enabled; stops on toggle off, feature off and power off; resumes on power on; visible +
  sighting → one re-announce (second sighting within 10 s ignored); hidden + sighting →
  `NearbySharing`; a non-FE2C device does nothing.

#### 2A-2 notes

- Ship the specified `Transport: "le"`, FE2C `UUIDs`, `DuplicateData: true` filter.
  There is no real Pixel result here to justify the Transport-only fallback;
  verify that filter with the phone before changing it.
- Use a dedicated system-bus connection: Avahi's is visibility-scoped, whereas
  scanning also runs hidden. Subscribe before enumerating, pin calls/signals to
  BlueZ's unique owner, and ignore cached Device1 adverts in the initial snapshot.
- Re-announcements retain the existing entry group, instance/endpoint id, port
  and TXT bytes. Rate limits retain last-fired instants; no periodic ticks or new
  test overrides. Bluetooth errors only log one generic warning per kind.
- Extend the private-system-bus stage with fake BlueZ, lifecycle/owner recovery,
  sightings, identity-preserving refresh and failure isolation. Rust/offline checks
  run here; private-bus execution and real Pixel filtering remain unverified.
- Fix round: every BlueZ proxy disables property caching; calls, connection setup
  and close have explicit 2 s deadlines. Toggle/feature-off and shutdown cancel
  pending operations, then attempt bounded StopDiscovery before closing the bus.
- Narrow BlueZ matches drain on independent tasks. A bounded, dropping sighting
  channel cannot block replies; lifecycle changes coalesce into a rescan flag.
  Avahi owner/group streams and the session idle observer now drain independently
  too. Controller owner watches already do; LAN's NetworkManager task only parses
  and updates a watch (no call/capacity await), and now filters arg0 as well.
- Fake BlueZ can retain Get/GetAll forever and flood unrelated + FE2C signals
  before StartDiscovery replies. Regressions cover initial/property-invalidation
  hangs, toggle/feature-off, SIGTERM with delayed StopDiscovery, and flood recovery.
- Phone cleanup resolves kdeconnect's unique owner to its PID, enumerates all
  private-bus clients and terminates them before bus teardown. Fixture buses stay
  supervised with `--nofork`; Quick Share also cleans peer process groups on
  failure/signals. PID cleanup uses pidfds and bounded TERM/KILL escalation.
- Offline build, format, clippy (`--all-targets -D warnings`), 78 Rust tests,
  deny licenses/bans, Python compilation and shell syntax checks pass. A stopped,
  TERM-ignoring process cleanup smoke test passes. Private-bus regressions remain
  unexecuted here: sandbox socket bind returns `Operation not permitted`.

### 2A-3: trusted devices skip Accept (daemon only)
User, 2026-11-15: "allow trusted devices, like personal ones, to send files without hitting
accept. There should be a checkbox or button somewhere that says trusted device". Quick Share's
Everyone mode carries no sender identity (a self-chosen name and per-connection random bytes), so
trust by name would let anyone nearby rename their phone and push files. The user chose trust
through Phone Link pairing (AskUserQuestion, 2026-11-15).
- **Setting.** Phone Link Device property `QuickShareTrusted` (b, rw, default false), stored in
  that device's `devices/<id>.json` (`quickShareTrusted`; same private atomic writes). Only paired
  devices can be trusted (writing true on an unpaired one: `AccessDenied`). Unpair deletes the file,
  so trust goes with it.
- **The check** (all at the moment the introduction arrives): the `phone` feature is on; a device
  is paired, linked (`Connected`) and `QuickShareTrusted`; the Quick Share connection's peer IPv4
  equals that link's peer address (v4-mapped IPv6 normalized; if the link is over IPv6, no match,
  so the user is asked as usual). The quickshare module asks the phone controller through a
  bounded request channel (at most three queries per offer: initial, after preflight,
  after publication); it never reads phone state directly.
- **Then.** `IncomingTransfer` is still emitted, with info `trusted` (b, true), `device-id` (s)
  and `device-name` = the paired name (not the sender's self-chosen one); the transfer proceeds
  as if `AnswerTransfer(id, true)` had been called. All caps, the free-space check and Wi-Fi
  credential refusal still apply. `CancelTransfer` works as usual. Untrusted offers carry
  `trusted` false.
- **Tests.** Unit tests for the matcher (v4, v4-mapped, v6 link, wrong address, untrusted,
  unpaired, phone off). `--quickshare` stage: with the features stage's fake phone paired from
  10.99.0.1 and trusted, a reference-peer send from 127.0.0.1 still asks (address differs); then
  bind the peer to the phone's address (`10.99.0.2` on the dummy interface, or whatever the fake
  phone uses) and it auto-accepts; untrusting asks again.

#### 2A-3 notes

- Store `quickShareTrusted` in the existing validated/private atomic trust-file
  path; absent means false, non-booleans fail load, and new pairings/imports start
  false. Both true and false writes on unpaired devices return AccessDenied.
- Reuse the controller's 32-command bounded queue with one oneshot per parsed
  offer and a one-second reply deadline; full/closed/timed-out requests fail
  closed. Only the controller examines pairing, link and trust state. Normalize
  only IPv4-mapped IPv6, on both sides; real/IPv4-compatible IPv6 cannot match.
- Use the stored paired name through the 2A string helper. Trusted offers keep
  IncomingTransfer but skip waiting and enter the same acceptance/writer path;
  cancellation, caps, pre-signal space checks and Wi-Fi refusal remain intact.
- Extend `--quickshare` with fake-android pairing, retaining its existing fake
  Avahi/BlueZ/private system bus. The phone links from 10.99.0.1: reference sends
  to that address auto-accept, while loopback sends ask. Cover untrust, unpaired
  writes, unpair/re-pair, property signals and restart persistence. No new peer
  bind option is needed. Offline checks and 81 Rust tests pass; integration is
  left for Claude outside the sandbox. No JS or 2B/2C work.
- Fix round: finish preflight/writer setup and reserve event capacity before rechecking the
  same peer IP/device ID. The Offer event carries a oneshot; the publisher acknowledges only
  after IncomingTransfer is emitted. Wait for that acknowledgement, then recheck the same
  trusted device before writing Accept, without any other await between the last trust query
  and that write. Publication failure or trust revocation during publication rejects;
  pre-publication trust loss/device replacement falls back to consent. Duplex tests cover
  acknowledgement ordering/failure, both trust races and feature-off cleanup.

### 2B: send (daemon only)
- **Discovery.** `StartDiscovery()` / `StopDiscovery()` on the QuickShare interface;
  `Discovering` (b). Discovery runs until stopped, until the calling bus name vanishes, or for
  at most 120 s (one-shot), whichever comes first. Avahi `ServiceBrowserPrepare` + `Start`
  (0.8+; subscribe before `Start`, so no early items are lost) for our service type, protocol
  INET; `ResolveService` per item; skip our own instance. Each found device is exported as
  `/org/gnome/Andromeda/Connect/nearby/<n>` with interface `org.gnome.Andromeda.Connect1.Nearby`:
  `Id` (s, our opaque id), `Name`, `Type`; removed on `ItemRemove` or when discovery stops
  (ObjectManager, so Phone Link's `lib/phoneDevices.js`, which reads only the Device interface,
  ignores them). At most 32 nearby devices.
- **BLE wake-up.** While discovering and only if a BlueZ adapter is already powered: register an
  `org.bluez.LEAdvertisement1` (type `broadcast`, service data for UUID `0xFE2C` = rqs's fixed
  `SERVICE_DATA`) via `LEAdvertisingManager1.RegisterAdvertisement`; unregister on stop. Never
  power the adapter on (scanning is 2A-2's). This makes Android publish its mDNS service.
- **Sending.** `SendFiles(s nearbyId, as paths) → s id`: regular files only (folders and
  missing paths: `InvalidArgs`), at most 1000; opened when called; names sent are the basenames.
  `SendText(s nearbyId, s text, b isUrl) → s id` for 2C's future use (≤ 64 KiB). The same
  `TransferChanged` signal reports `connecting`, `waiting` (info `pin`: the code the user compares
  with the phone), `transferring`, then a terminal state. The receiver has 60 s to accept.
  `CancelTransfer(id)` works for outgoing too.
- **Tests**: unit tests for the outbound state machine; `connect-test.sh --quickshare` adds: fake
  Avahi announces the reference peer's `receive` instance → Nearby object appears with its name →
  `SendFiles` → PIN equals the peer's → file identical in the peer's out dir; peer `--decline` →
  `declined`; discovery stops when the caller disconnects and after the cap; fake BlueZ adapter
  (powered and not) logs RegisterAdvertisement only when powered.

#### 2B notes

- One caller owns discovery; its repeated Start is idempotent without extending
  the cap, and other callers receive Failed. A caller watch precedes its owner
  check. Stop, feature off, Avahi loss and expiry clear all Nearby ids/objects.
  Test-only `ANDROMEDA_CONNECT_QS_DISCOVERY_SECONDS` accepts 1–120 (default 120).
- BLE advertising has its own system-bus connection and powered-adapter/owner
  watches, independent of 2A-2's scanner. Export the exact rqs FE2C bytes; never
  set Powered. Unregister does not expect BlueZ to call Release.
- Four outgoing slots include file preparation, independently of inbound slots.
  Open/fstat at call time on a blocking worker; O_NONBLOCK also prevents FIFO
  races during open. Regular symlink targets are allowed. Per-transfer workers
  read at most 512 KiB, retain opened fds, and join before reporting completion.
- Keep the reference wire sequence, a separate empty LAST marker (also for empty
  files), 60-second remote consent and bounded progress. Cancel works throughout;
  hidden sends need no listener. MIME uses the requested built-in extension table.
- The reference is rquickshare at the pinned c9ac93f5 revision. Duplex tests cover the sender; private-bus
  discovery/BLE and reference receive-mode tests are written for Claude to run.
  No integration, real-phone or JS/2C work was run here.
- Claude ran the suite outside the sandbox (2026-11-15): all four stages pass, including
  reference receive-mode interop (file byte-identical, text, URL, decline, cancel). The
  decline case flaked because rqs_lib reports Rejected before it sends the Reject response
  and the test peer exited first; the peer now waits 1 s after Rejected.
- Review fix round: one absolute 2 s deadline around the post-cancel/failure disconnect,
  then the transport is dropped (a slowly draining receiver can't hold fds/slot/shutdown);
  every payload write services Cancel/Disconnection/keep-alives (Cancel during a one-chunk
  file or text is `canceled`, not `done`); uploads enforce the 30 s read-idle deadline
  renewed by any received frame; SendFiles rejects relative paths (InvalidArgs).

### 2C: extension (spec 59's tile and detail page on connectd)
Coordinate with the QA session before editing `features/quickSettings.js`.
- Feature `quick-share` (`features/quickShare.js`, modes `['user']`), pure mapping in
  `lib/quickShare.js`, adapter `lib/quickShareService.js` (the only file that knows the D-Bus
  shape; watches `org.gnome.Andromeda.Connect` without auto-start except when the tile is used).
  Key `quick-share-enabled` (b, default true) with a prefs row; when off the extension calls
  `DisableFeature('quick-share')`. The tile state lives in connectd (`Visibility`), not GSettings.
  Key `quick-share-bluetooth-scan` (b, default true) with the prefs row **Find nearby sharing
  devices with Bluetooth** under Quick Share, mirrored into `BluetoothScan` (2A-2).
- **Tile** (spec 59 look, `andromeda-quick-share-symbolic`): subtitles **Off** (hidden),
  **Everyone**, **Everyone · 10 min** (temporary), **Unavailable** (Errors). Click toggles hidden
  ↔ everyone (`EnableFeature` first if needed).
- **Detail page**: radio rows **Everyone**, **Everyone for 10 minutes**, **Hidden**; **Visible as
  <DeviceName>** (opens Andromeda prefs at the device-name row); **Send files…**; **Received
  files** opens `DownloadDir` in Files.
- **Receiving**: a notification from source **Quick Share** — "<Device> wants to share
  <file name | N files | a link | text>", body "Code <PIN> · <size>", actions **Accept** /
  **Decline**, urgency high, never auto-expanded on the lock screen (feature is user mode only).
  While transferring the same notification updates its body ("Receiving… 45%", at most once a
  second). From a trusted device (info `trusted`): no buttons, title "Receiving from <paired
  name>", then the same progress and done notifications. `NearbySharing` while hidden: **A nearby
  device is sharing**, body "Become visible to receive files", action **Become visible for 10
  minutes** (sets `everyone-temporary`); at most one per 10 minutes, replacing the previous one.
  Done: "Received <name | N files> from <Device>", actions **Open** (one file) /
  **Show in Files**; text: **Copy**; URL: **Open link** + **Copy**. Errors: one plain notification.
- **Sending**: **Send files…** closes Quick Settings, opens the existing separate-process file
  chooser (multi-select, files only), then a shell dialog **Share with Quick Share**: "Looking for
  nearby devices…" + spinner, the nearby list (type icon + name, click to send), hint "Make sure
  the other device is nearby with Quick Share on". After a pick: "Confirm the code <PIN> appears
  on <Device>", progress, **Cancel**; terminal states as text with **Done**. The dialog calls
  `StartDiscovery` while open and `StopDiscovery` when closed.
- Mockup on the canvas for the user before polish; nested walkthrough with the reference peer
  (`--user-apps` not needed), screenshots light and dark at 1.667.
- **Phone Link page**: checkbox row **Trusted device**, subtitle "Receive Quick Share files from
  this phone without asking", bound to the device's `QuickShareTrusted` (2A-3); shown only for paired
  phones and only when the Quick Share feature is on.
- No sounds (sound scope cut, spec 58 Rev 2).

### 2C Rev 1 (2026-11-18): receive cards, Android style
User 2026-11-18, after the first real Pixel receive ("I don't like the notification card... it could
be better"; chose the Android-style mockup; "remember to use the squiggle from Material You").
Board **QuickShareCards** on the Quick Share page of the canvas is the reference for every size,
color and string. It replaces the Receiving bullet above; Sending, the tile and the detail page
are unchanged.

**Card layout** (all receive cards; the normal Andromeda card, 376 dp wide, 40 dp icon circle
at the left, content column from x 72 to the right padding 16):
- Line 1: "Quick Share · now" (the usual source + time line, 12 px secondary).
- Title 15 px semibold, wraps to at most 2 lines, never ellipsized in banner or tray.
- Body 13 px secondary, wraps to at most 2 lines; a long file name is ellipsized in the middle
  so "· <size>" stays visible. The code chip sizes to its content and never ellipsizes the PIN.
- **File tile** on the right of title/body, top-aligned: 56 dp, radius 14, `chip` fill.
  Ask/receiving: a file-type glyph (photo, video, audio, PDF, document, generic file, link,
  text; symbolic icons from the theme, 26 dp, secondary color). Several files: two stacked
  50 dp tiles offset 6 dp with a count badge (accent, 20 dp, 2 dp card-colored ring).
  Received single image or video: the real thumbnail, 72 dp, radius 14, cropped to fill.
- **Code chip** (ask only): 36 dp tall pill, `chip` fill, "Code" 12 px semibold secondary +
  the PIN 18 px bold, letter spacing 3 px. One file also gets "Matches your phone?" 12 px after it.
- **Squiggle** (receiving only): spec 29's wavy bar, same geometry and drawing function
  (stroke 4, amplitude 3, wavelength `w / floor(w / 40)`, gap 4, track accent 28%, stop dot r 2,
  amplitude 0 below 10% and above 90% with the 500 ms on/off easing), full content width, 16 dp
  tall, 12 dp above. **The wave scrolls** (Rev 2, user request 2026-11-21: "make the progress bar
  wavy and continuously animate"; replaces "the wave does not scroll"): spec 29's motion, towards the
  end at half a wavelength per second (`WAVE_SPEED = 0.5`), only while the amplitude isn't 0, the
  bar is mapped and animations are on (`enable_animations`, not reduced motion; otherwise the wave
  stands still). One frame timeline per bar, stopped as soon as any of those is false, so nothing
  ticks while the panel is closed, hidden in fullscreen, or the transfer is waiting or done. It
  applies to every `NotificationCardProgress` (both Quick Share panels and notification cards), so
  all wavy bars move alike. Move `setup/squiggle.js` to `lib/squiggle.js` and import it
  from there in setup (keep `tools/andromeda-test`'s own copy).
- **Buttons** right-aligned, 40 dp pills: the primary is filled accent, the other tonal `chip`.

**States** (the daemon's states and info; strings exact):
1. **Ask** (`offer`, not trusted): title "<Device> wants to share <a photo | a video | a file
   | N files | a link | text>"; body "<file name> · <size>" (one file) or "<size>" (several);
   code chip; **Decline** (tonal), **Accept** (filled). Urgency as today (CRITICAL with banners
   on, HIGH otherwise).
2. **Receiving** (`transferring`, the same notification): title "Receiving <a photo | N files |
   …> from <Device>"; body "<done> of <total>" in MB (one decimal, kB below 1 MB) "· <pct>%",
   several files "<k> of <N> files · <pct>%"; squiggle; **Cancel** (tonal) calls the existing
   cancel. Updates at most 4 times a second; the card shrinks to its content (squiggle, 12 dp,
   buttons), as on the board (nested check 2026-11-18: keeping the ask's height left a gap). Trusted phone: the same receiving card, Cancel included, with no ask before it.
3. **Received** (`done`): the ask/progress notification is withdrawn and a new one posted:
   title "Photo received" / "Video received" / "File received" / "N files received" / "Link
   received" / "Text received"; body "From <Device> · in Downloads" (files) or "From <Device>"
   (text, link); tile = thumbnail (single image/video when available) else the type glyph.
   Buttons: one file **Show in Files** (tonal) + **Open** (filled, only for types
   `canOpenQuickShareFile` allows); several files **Show in Files** (filled); text **Copy**;
   link **Copy** (tonal) + **Open link** (filled, http/https only).
4. **Failed**: the ask/progress notification is withdrawn and a NEW notification posted, so it
   never inherits the ask's expanded height, actions or CRITICAL urgency. Normal urgency. The
   Quick Share icon circle gets a 20 dp error badge "!" at its bottom right (`error` color,
   2 dp card-colored ring). Title "Couldn't receive <the photo | the files | the link | …>".
   Body by cause:
   - `failed`: "The connection to <Device> was lost."
   - `timed-out` before the user answered: "No answer within a minute."; after Accept: "The
     transfer from <Device> stalled."
   - `no-space`: "Not enough space in Downloads." (no button).
   - `failed` + error `unsupported`: "<Device> sent something that can't be received on a
     computer."
   - `canceled` by the phone (the user didn't press Cancel or Decline): "<Device> canceled."
     (was silent; decision Claude 2026-11-18, the user may revert it).
   - Declined or canceled by the user: no card (as today).
   The user didn't comment on the per-cause wording; keep it plain.

**Thumbnails.** Never decode an image in the Shell process (see the glycin main-thread freeze:
GdkPixbuf/glycin decodes block the compositor). Use, in order: the file's
`thumbnail::path` when `thumbnail::is-valid`; else ask `org.freedesktop.thumbnails.Thumbnailer1`
(session bus, size `large`) once with a 5 s cap and use the result if it arrives while the card
exists; else the type glyph. Load the PNG through St's texture cache at the tile size × scale.

**Where the code goes.** The card renderer in `features/notifications.js` gets a small generic
hook rather than Quick Share knowledge: a notification may carry `andromedaContent`
`{chip: {label, value}|null, progress: 0..1|null, tile: {gicon, thumbnail: bool, count}|null,
badge: 'error'|null}`; the renderer builds/updates/removes those parts and restores everything in
disable(). `lib/quickShare.js` stays the pure state → description mapping (strings, which
buttons, which content), `features/quickShare.js` posts/withdraws. Large Text: titles and body
grow; the tile and chip heights don't clip text (chip height from its label's preferred height).
Scales 1, 1.667, 2.

**Tests.** `tools/quick-share-test.js` covers every state/cause string and button set, the
withdraw-and-repost for done and failed, the 4/s progress cap, the user-cancel vs phone-cancel
split. Nested shell (light and dark, 1.667, Large Text 1.25) with a fake connectd or the reference
peer: screenshots of ask (one photo, several files), receiving at 5%, 45% and 95%, received with a
thumbnail, failed; compare with the board.

#### 2C Rev 1a (2026-11-18): match the board's geometry
User, with a screenshot of the live ask card: "follow the mockups better". The tile sat under the
"Quick Share · now" line (35 dp from the card top, not 14) and the rows were spaced off-board.
Now as on QuickShareCards: the source line, title and body form one column beside the tile, so the
tile's top is level with the source line; padding 14 top/bottom; 2 between source line, title and body;
12 above the code chip, the squiggle and the buttons; chip padding 0 14; card buttons padding 0 20.
A stacked card (count pill at the top end) starts its tile 4 below the pill.

#### 2C-1 notes (2026-11-15)
- Built from the approved mockup (Quick Share page of the Googlebook QS mockup canvas; user:
  "I approve this design"). Decisions taken for the user: the Phone Link preferences page is
  titled **Devices** (renamed from Connected devices 11-15: the tab label was ellipsized) (`name: 'phone'` kept for prefs-initial-page and SETTINGS_INDEX);
  "This computer's name" moved to its own top group; Quick Share expander with the Bluetooth row;
  **Trusted device** check row inside each paired phone's row, only while Quick Share is on.
- Received content: **Open link** only for http/https (re-checked before launch), otherwise Copy
  only; **Open** only for one file guessed as image/*, video/*, audio/*, application/pdf or
  text/plain, otherwise Show in Files only. Launch errors are never logged (they contain paths).
- Offers use CRITICAL urgency so Shell 51 opens the banner expanded with Accept/Decline and no
  timeout while waiting; normal urgency after an answer or progress.
- Nested walkthrough (headless 2560x1600 at 1.667, real connectd on a private system bus with fake
  Avahi/BlueZ, reference peer over loopback with `--invisible`, nothing published on the LAN): tile
  Off → Everyone, detail page, file offer → Accept → byte-identical file in Downloads → Open / Show
  in Files, https link → Open link + Copy, file:///etc/passwd → Copy only, decline.

#### 2C-2 notes (2026-11-15)
- Send files uses a separate GTK chooser, validates its JSON in Shell, and opens a 440 px
  Quick Share modal. Nearby objects come from ObjectManager, capped at 32, with plain-text
  names. The dialog follows only its returned transfer id, including signals before the reply.
- Close, destroy and disable stop discovery; Cancel and disable also cancel active sends,
  including a SendFiles reply still pending at close. The receive notifications ignore outgoing ids.
- Consent uses CRITICAL only when `org.gnome.desktop.notifications show-banners` is true at
  post time; with DND it uses HIGH and retains its actions silently in the message list.
- Display-free coverage is in `tools/quick-share-test.js`. The isolated actor/screenshot probe
  is `PROBE_MODE=quick-share MONITOR=2560x1600 PROBE_SCALE=1.6666667 tools/probe/runprobe.sh <out>`;
  repeat with scale 1 and 2, `SCHEME=prefer-dark`, and `PROBE_TEXT_SCALE=1.25` for Large Text.
  This probe and the reference-peer walkthrough still need to run outside the Codex sandbox.

#### 2C-2 notes (2026-11-15, Claude)
- Nested walkthrough (light and dark, 1.667): "Share with Quick Share" found the invisible reference
  receiver announced through fake Avahi, sent a byte-identical file ("Sent to <name>"), and showed
  "<name> declined" for `--decline`. Dialog follows the wallpaper colors like the Wi-Fi dialog.
- Offers are CRITICAL only while banners are shown; with Do Not Disturb they are HIGH and wait in the
  message list, so a nearby sender can't interrupt DND.
- In a nested session the chooser helper opens on the parent display (Gio.Subprocess inherits the
  Shell's WAYLAND_DISPLAY, same as the widget installer); in a real session that is the right display.

### 2D: share entries (2026-11-15)
- `lib/quickShareEntry.js` registers the feature's send entry on enable and withdraws it on
  disable, canceling pending metadata queries. It accepts up to 1000 absolute local paths,
  queries regular-file types and total size asynchronously, and refuses invalid selections
  without logging paths. Choosers and queued/open send dialogs prevent a second dialog.
- Stash offers **Share with Quick Share** in its own group after Copy / Copy image for local
  regular files. The home screen offers it after Copy, or **Share N files with Quick Share**
  for a selection's regular files, excluding folders and app shortcuts. Both close their menus
  before sharing and show the entry only while Quick Share is enabled.
- Display-free coverage: `tools/quick-share-test.js`, `tools/desktop-test.js` and the Stash
  section of `tools/performance-test.js`. Phone, settings-index, QS-edit, lint and strict schema
  checks pass. The nested scale/theme/Large Text menu walkthrough remains to run outside the
  Codex sandbox.

### 2C Rev 2 (2026-11-18): send panel under the top bar (user chose mockup B)
User 2026-11-18, with a screenshot of the send dialog over Files: "this takes over the whole
screen". The send UI is a `ModalDialog` (lightbox over every monitor plus a modal grab). The
user compared three non-modal directions on the canvas (Quick Share page, row "Sending without
taking over the screen") and chose **B** (board `QuickShareSendB`), which is the reference for
sizes, colors and strings. It replaces the "Sending" bullet of 2C and the 440 px modal of the 2C-2
notes; the chooser, `lib/quickShareEntry.js`, the service and every send state are unchanged.

1. **No modal.** Delete the `ModalDialog` use: no lightbox, no `Main.pushModal`, no stage grab.
   Build the panel like Phone Link's (`features/phone/panel.js`: an ordinary popup actor in
   `Main.layoutManager.uiGroup`, a null-stage event filter that closes it on a press outside it,
   including over app windows, Escape closes, key focus moves into it on open and back on close).
2. **Place:** under the top bar on the primary monitor, right-aligned: 8 dp from the work area's
   right edge, 8 dp below the top bar. Width 376 dp, radius 36, padding 16, the Phone Link panel's
   fill, shadow and dynamic-color tokens (one shared rule, not a copy). It sizes to its content and
   never grows past the work area height minus 16 dp; the device list scrolls inside it.
3. **Content, top to bottom** (board B):
   - Header row: a 48 dp file tile at the left (radius 14; the thumbnail for one image or video
     via the same thumbnailer path the receive cards use, else the file-type glyph on the `chip`
     fill; several files: the stacked tiles + count badge of 2C Rev 1), then "Quick Share" 16 px
     medium over the summary "<name> · <size>" / "<N> files · <size>" 13 px secondary, ellipsized
     in the middle so the size stays visible; at the right a 40 dp **Close** icon button
     (`window-close-symbolic`, accessible name "Close").
   - Status line, 13 px secondary, 18 dp spinner or result icon: "Looking for nearby devices…",
     then the existing state texts (connecting, the code line, sending %, terminal texts).
   - The code (state `waiting`): the existing PIN label, unchanged size.
   - Device list: 64 dp rows, 40 dp icon circle on `chip`, name 14 medium over the type 12
     secondary; rows joined like Android lists (first row radius 20 20 4 4, middle 4, last
     4 4 20 20, a single row 20); 2 dp gaps.
   - Progress: the existing bar while transferring.
   - Hint "Make sure the other device is nearby with Quick Share on", 12 px secondary, while
     looking or while the list shows.
   - Terminal states keep their text and show one **Done** button at the right (accent fill).
     There is no **Cancel** button: Close cancels, like the old Cancel.
4. **Top bar chip** "Quick Share" (24 dp tall pill, accent fill / onAccent text, the
   `andromeda-quick-share-symbolic` icon at 14 dp + label 13 px semibold, 10 dp side padding), in
   the right status area before Quick Settings. It exists from the moment the panel opens until
   the share ends, and toggles the panel (Enter/Space too; accessible name "Quick Share, sending"
   or "Quick Share, looking for devices").
5. **Hiding vs ending.** A click outside, Escape or the chip **hides** the panel; the share goes on:
   - while still looking (no device picked yet), hiding ends the share: discovery stops and the
     chip goes away (same as Close);
   - after a pick, hiding keeps the transfer and the chip; clicking the chip shows the panel again
     at the current state. If it ends while hidden, post one plain notification from the existing
     **Quick Share** source ("Sent to <Device>", "<Device> declined", "<Device> didn't answer",
     "Couldn't send. Try again.") and remove the chip; with the panel shown, no notification.
   - Close or Done ends the share (Close cancels an active transfer, as Cancel did).
   - The overview opening, a monitor change, the feature turning off or disable() end it too.
6. Busy rules stay: one share at a time; a second **Share with Quick Share** while one is active
   shows the existing panel instead of being ignored silently.
7. **Tests:** `tools/quick-share-test.js` covers hide-while-looking ends discovery, hide-after-pick
   keeps the transfer and the chip, end-while-hidden posts exactly one notification, end-while-
   shown posts none, Close cancels, and the chip's lifetime. Nested check (Claude): 1.667 and 1
   and 2, light and dark, Large Text 1.25, from Stash, the home screen and Files (2E).

### 2C Rev 3 (2026-11-21): closing the send panel keeps the share; End Quick Share; roomier, adaptive panel
User 2026-11-21, with a screenshot of the send panel while it was looking for devices (dark, 1.667): "Everything is too
close together, and the close button is too low. Also, if the chip is open and I close it by clicking it, the nearby
share turns off. This shouldn't be the behavior; also the chip is too big. There should be an end quick share to stop
it." Answers: "too big" means the whole panel ("it should adapt in size"); the X only closes the panel.
This Rev replaces 2C Rev 2 items 3 (header Close, the "no Cancel button" rule) and 5 (hiding vs ending) and the fixed
376 dp width of item 2. The receive panel (3C-8 and its Revs) is unchanged except where a shared rule moves.

1. **Hiding never ends a share.** The chip, the X, Escape and a press outside only **hide** the send panel, in every
   non-terminal state, including while it is still looking (no device picked). Discovery keeps running, the chip stays
   ("Quick Share" while looking, "Sending <pct>%" while sending), and clicking the chip shows the panel again with the
   current device list and state. The spinner stops while hidden and plays again on show (as now). A terminal state
   (sent, declined, failed…) still ends the share on hide, and a transfer that ends while hidden still posts 2C Rev 2's
   one plain notification and removes the chip. If discovery stops by itself while hidden ("No nearby devices found"),
   the chip stays until the user ends the share.
2. **End Quick Share.** A tonal button **End Quick Share** (the receive panel's Cancel style: `chip` fill, 40 dp pill,
   right-aligned in the panel's last row) shows in every non-terminal state: looking, connecting, waiting for the code,
   sending. It ends the share exactly as the old Close did: cancels an active transfer, stops discovery, removes the chip
   (3C-8 Rev 1 slide) and closes the panel (3C-8 Rev 3 motion), with no notification. Terminal states show **Done**
   (accent, as now) in the same place instead.
3. **The X closes.** The header's 40 dp icon button stays (`window-close-symbolic`, accessible name "Close") and does what
   the chip does: hide (item 1). It is no longer vertically centered on the header: it sits at the panel's top-right,
   its top aligned with the top of the file tile (`y_align` START), so it lines up with the "Quick Share" title, not with
   the middle of the two lines. Keyboard focus on a keyboard open still goes to the first control (3C-8 Rev 4 item 2).
4. **Overview and monitor changes hide, not end.** The overview opening or a monitor change hides the send panel at once
   (no animation) and keeps the share and the chip; the feature turning off and disable() still end it. A second
   **Share with Quick Share** while a share is active still shows the existing panel (2C Rev 2 item 6). The receive
   panel's rules for these events are unchanged.
5. **Spacing** (send panel only; all CSS, logical px):
   - panel padding 16 → **20** (radius stays 36);
   - space between the panel's rows (header, status line, list, progress, hint, buttons) 12 → **16**;
   - header: tile-to-text gap 12 → **14**, **2** between "Quick Share" and the summary line;
   - status line: spinner/result icon to text 8 → **10**;
   - the button row gets **4** extra above it (20 from the hint).
6. **Smaller, adaptive size.**
   - File tile 48 → **40 dp** (radius 12; stacked tiles and the count badge scale with it as the receive card's 40 dp
     tile does), "Quick Share" 16 px medium → **15 px** medium; the summary stays 13 px.
   - The panel's width follows its content between **-andromeda-share-panel-min-width: 288px** and
     **-andromeda-share-panel-width: 344px** (both CSS, scaled by St), never wider than the work area minus 16. The
     content width is the natural width of the header (tile + titles + X), the status line, device rows and buttons;
     wrapping text (the hint, the computer hint, the hidden-phone body, the PIN line) never widens it: those labels
     report `[minimum, minimum]` for their preferred width (AGENTS.md: never natural < minimum) and wrap inside.
     The summary still ellipsizes in the middle at the maximum width.
   - The width is computed in the existing idle `_position()` from preferred sizes (never `notify::width` or an
     allocation), rounded to whole px, right-aligned as now (the panel grows to the left). A state change that changes
     the width applies at the next position; no width animation.
7. **Display scale and Large Text:** 1, 1.667 (2560x1600), 2 and text scale 1.25; light and dark.
8. **Tests.** `tools/quick-share-test.js`: hiding while looking keeps discovery (no StopDiscovery) and the chip; show
   again keeps the device rows; End Quick Share while looking stops discovery once and removes the chip with no
   notification; End while sending cancels the transfer once; the X hides; the overview/monitor change hide without
   ending; terminal hide still ends; end-while-hidden still posts exactly one notification. Probe quick-share: the X's
   top equals the tile's top (±1 px); the panel width is within [min, max] and the hint does not drive it (a long hint
   keeps the width of a short one); the End Quick Share button is visible while looking and Done replaces it at a
   terminal state. Shots of the looking state at 1.667 and 2, light and dark.

### 2E (2026-11-18): Share with Quick Share in Files
User 2026-11-18: "we need a new menu in nautilus for sharing via quick share"; agreed: a top-level
right-click item, with a Scripts fallback.
1. **Shell entry point:** the feature exports `org.gnome.Shell.Extensions.Andromeda.QuickShare`
   at `/org/gnome/Shell/Extensions/Andromeda/QuickShare` on the session bus (same pattern as
   Stash's Tote object) while enabled, with `Share(as uris) → (b opened)`. It accepts only
   `file://` URIs, converts them to paths and hands them to `shareWithQuickShare` (all of its
   checks apply: local, regular files, ≤ 1000, size query). Unexported on disable. Never log URIs.
2. **Files item:** `nautilus/andromeda-quick-share.py`, a nautilus-python `MenuProvider`
   (Nautilus 4 API, `gi.require_version('Nautilus', '4.1')`). `get_file_items(files)` returns one
   item **Share with Quick Share** when every selected item is a local regular file (`file://`,
   not a directory) and the selection is 1–1000 items; otherwise nothing. Activating it calls
   `Share` asynchronously (no blocking D-Bus call on Nautilus's main thread; Gio only, no
   `dbus-python`). It never imports anything outside GLib/Gio/GObject/Nautilus.
3. **Install:** the extension copies it to `~/.local/share/nautilus-python/extensions/` while
   Quick Share is enabled and removes its own copy when the feature turns off, and the uninstall
   flow (`lib/uninstall.js`) removes it. Same ownership rule as `lib/toteScripts.js`: never
   overwrite or delete a file of that name that isn't ours. Files has to restart to see a new
   extension (`nautilus -q` is the user's choice; never kill Files from the extension).
4. **Fallback:** when nautilus-python isn't installed (no
   `/usr/lib*/nautilus/extensions-4/libnautilus-python.so`), install the Scripts entry
   **Share with Quick Share** instead (a shell script calling `gdbus ... Share` like
   `nautilus-pin-to-tote.sh`), through `lib/toteScripts.js`'s installer. Never both.
5. **Stash too** (user, same day: "yes do this, also with Stash"): **Pin to Stash** and **Unpin
   from Stash** move out of Scripts into the same top-level menu, from a second nautilus-python
   file `nautilus/andromeda-stash.py` that the Stash feature installs instead of its two scripts
   while its existing "Pin and unpin from Files" setting is on (same ownership and fallback rules;
   the old Scripts entries of ours are removed when the Python file is installed). It calls the
   existing Tote `Pin`/`Unpin` methods asynchronously. Show **Pin to Stash** when any selected local
   item isn't pinned and **Unpin from Stash** when every selected item is pinned, read from Stash's
   own pin store if that's a local file readable without D-Bus; if it isn't, show both, as today.
   The prefs row subtitle becomes "Adds Pin to Stash and Unpin from Stash to the Files context menu".
   **Add to home screen** stays under Scripts (not asked).
6. **Tests:** a gjs test for URI validation and the install/remove ownership rules (both files and
   the Scripts fallback); a Python unit test of both menu filters with fake file infos (no Nautilus).

### 2E Rev 1 (2026-11-19): Add to home screen in the context menu, no Scripts
User 2026-11-19: "Add to home screen should go to the context menu in nautilus. Remove 'scripts'
in nautilus." Replaces items 4 and 5's "stays under Scripts" above.
1. **Add to home screen item:** a third nautilus-python file `nautilus/andromeda-home-screen.py`
   (same shape as `andromeda-quick-share.py`: Nautilus 4.1 API, Gio/GLib/GObject only, async call,
   `# Andromeda managed:` marker). `get_file_items(files)` returns one item **Add to home screen**
   when the selection holds at least one local `file://` item (files and folders, like the old
   script, which passed every `file://` URI); non-local items are skipped, and nothing is shown if
   none is left. Activating it calls `org.gnome.Shell.Extensions.Andromeda.Desktop.AddPlaces(as)` at
   `/org/gnome/Shell/Extensions/Andromeda/Desktop` with `NO_AUTO_START`. Installed and removed on
   the same rule as the old script (`syncDesktop`: while desktop icons are on), plus setup.
2. **No Scripts at all:** Andromeda ships no Nautilus scripts. Delete `nautilus-pin-to-tote.sh`,
   `nautilus-unpin-from-tote.sh`, `nautilus-add-to-desktop.sh`, `nautilus-quick-share.sh` and the
   Scripts fallback paths in `lib/toteScripts.js`. When nautilus-python is missing, Andromeda adds
   no Files items (install calls return success-without-install, nothing is logged as an error);
   the prefs row "Pin and unpin from Files" and setup's "Pin to Stash in Files" stay hidden in that
   case.
3. **Migration:** every install/refresh path (Stash refresh at enable, `syncQuickShare`,
   `syncDesktop`, setup) and the uninstall flow keep removing our own old scripts from
   `~/.local/share/nautilus/scripts/`, current and legacy names, by the existing ownership rule
   (marker line or `LEGACY_CHECKSUMS`); a user's own file with that name is never touched. A
   Stash script of ours still counts as the user's opt-in, so its Python file replaces it. Never
   delete the `scripts` directory itself. With no scripts left, Files hides its Scripts submenu.
4. **Text:** the Stash pin prompt says "right-click a file and choose Pin to Stash" (no
   "Scripts ▸"); spec 31's "Scripts ▸ Add to Desktop" line and spec 29's setup text follow.

### 2B Rev 1 (2026-11-18): phones hidden from us
Found 2026-11-18 sending to the user's Pixel: the phone answered the BLE wake-up and published its
mDNS service, but its endpoint info was 17 bytes (first byte 0x32: version 1, visibility bit 0x10
set, type phone) with no name-length byte, so `Endpoint::decode` dropped it and the dialog searched
forever. A phone publishes no name when its Quick Share visibility is **Contacts** or **Your
devices**; it then only accepts senders it can verify with account certificates we don't have, so it
can't be a send target, but the user needs to be told. (Confirm with the Pixel set to Everyone
before merging: it must then appear with its name.)
1. **Daemon:** decode the endpoint info's visibility bit. A resolved instance with the bit set and
   no name is not exported as Nearby; instead the QuickShare property **`HiddenNearby` (u)** counts
   such instances (deduplicated by instance name, removed on `ItemRemove`, reset to 0 when
   discovery stops), with PropertiesChanged. Instances with a name keep today's behavior whatever
   the bit says.
2. **Panel:** while looking and `HiddenNearby > 0`, show a card under the list (or alone if the
   list is empty), `tile` fill, radius 20, padding 16: phone icon circle + "A phone nearby is
   hidden" (14 medium) over "It only accepts files from its contacts. On the phone, open Quick
   Share and choose Everyone." (13 secondary). The hint stays below the card.
   Board `QuickShareFilesMenu`, part 2.
3. **Tests:** Rust unit tests for the 17-byte and named forms and the bit; connect-test fake Avahi
   announces a nameless instance → `HiddenNearby` 1 → removal → 0; JS test for the card.

#### 2B fix notes (2026-11-18/19, real Pixel)
- Send discovery never found any device on real Avahi: `ServiceBrowserPrepare` exists only on
  `org.freedesktop.Avahi.Server2` (38dbe76a; the fake Avahi now rejects it on `.Server`).
- The sender failed on frames current Android sends (8560d39b, like b50ddf60 for receiving), and
  closed the socket right after LAST with unread data, so the kernel reset the connection and the
  Pixel discarded the file while we reported `done` (d7630c46: wait up to 15 s for the receiver to
  hang up, then an orderly close). Verified 2026-11-19: laptop → Pixel send works.
- Field diagnostics: `ANDROMEDA_CONNECT_QS_TRACE=1` (frame type numbers and fixed outcomes only;
  journal fields `F_DIRECTION`, `F_OFFLINE_TYPE`, `F_SHARING_TYPE`, `F_REASON`).

### 2F (2026-11-19): send to the linked phone through Phone Link, and trust where it's needed
User 2026-11-19, after the first successful send to the Pixel: "Is there any way where we don't have
to do 'everyone' every single time? Since the Pixel 11 is linked to this device, it should
automatically be trusted. Also, allow the user to trust devices." Android admits a sender in
Contacts / Your devices mode only with Google-account certificates we can't get, so Quick Share
itself can't do it. The paired Phone Link link (KDE Connect protocol, mutual TLS) already trusts this
laptop. User chose (AskUserQuestion): send to the linked phone **through Phone Link**, and trust from
**the receive card** and **the Quick Share page**.

1. **Daemon: Phone Link file sending** (`kdeconnect.share.request` with a payload, protocol v8,
   as in KDE Connect's share plugin and GSConnect's `share` plugin; read their payload transfer
   code for the exact packet and port rules). Device method `SendFiles(as paths) → s id` (the
   D-Bus API section already reserves it): same path rules as QuickShare `SendFiles` (absolute,
   regular files, ≤ 1000, opened at call time, basenames sent). One file per packet, in order. The
   payload server listens on a port from KDE Connect's payload range on the link's local address
   only, accepts exactly one TLS connection whose certificate is the paired device's, serves that
   file, then closes in order (the 2B close rule: no reset with unread data). 30 s to connect,
   30 s idle, Cancel at any time. Progress, terminal states and error reasons go out on the **same
   `TransferChanged` signal of the QuickShare interface** with the same vocabulary (`connecting`,
   `transferring`, `done`, `failed`, `canceled`; no `waiting`/PIN step), info `device-name` = the
   paired name and `linked` (b) true, so the panel needs no second code path. Only paired,
   connected devices; the `phone` feature must be on (Quick Share need not be). Never log paths or
   names. Tests: duplex unit tests with a fake peer (cert check, one connection only, cancel, idle
   timeout, orderly close) and the features stage with the fake phone receiving a byte-identical
   file.
2. **Daemon: linked offers.** For an incoming Quick Share offer, the 2A-3 matcher also reports a
   paired, connected phone whose link address matches when it isn't trusted: info `linked` (b)
   true, `device-id` (s) and the paired `device-name`, with `trusted` false. Trusted offers are
   unchanged.
3. **Send panel.** While Phone Link has a paired, connected phone, it is the first device row from
   the moment the panel opens (no discovery needed): paired name, subtitle "Phone · Linked", phone
   icon. Picking it calls the Device `SendFiles` and follows its id on `TransferChanged`. Quick
   Share rows whose name equals the linked phone's paired name are hidden while the linked row
   shows (the same phone found twice). Status: "Sending to <name>…", then the existing progress and
   terminal texts; no code line. Discovery still runs for other devices.
4. **Receive card.** An ask card for an offer with `linked` true gets a third action **Always
   accept** (accessible name "Always accept files from <paired name>"): it sets the device's
   `QuickShareTrusted` true, then accepts this offer. The 2C Rev 1 layout is unchanged; the action
   follows Decline / Accept in the actions row.
5. **Quick Share page** (Quick Settings detail page): a **Trusted devices** group after the
   visibility rows, only while the phone feature is on: one switch row per paired phone (paired
   name, subtitle "Files arrive without asking"), bound to `QuickShareTrusted`. With no paired
   phone, one row "Link a phone to trust it" that opens Andromeda settings on the Phone Link page.
   The Phone Link settings checkbox stays.
6. **Tests:** JS tests for the linked row (shown/hidden with link state, dedupe by name, send path,
   no PIN), Always accept (sets trust then accepts; absent when `linked` is false), and the page
   group (rows follow devices and trust changes). Nested check (Claude) with stubbed services at
   1.667 dark/light and Large Text, and a real send to the Pixel with its Quick Share on Contacts.

### 2G (2026-11-19): Linux desktops, Andromeda and other Quick Share clients
User 2026-11-19: "Quick share should also work with this device to another Linux desktop running
Andromeda/Quick share clients." Both directions, between this laptop and (a) another Andromeda
machine, (b) rquickshare / Packet (both built on rqs_lib), over the same network.
1. **Interop rig.** `tools/connect-test.sh --quickshare` gains two stages in network namespaces, no
   real LAN: **Andromeda ↔ Andromeda** (two connectd instances, each with its own private bus, fake
   Avahi shared between them, distinct device names and types laptop/desktop): A sends a file and a
   text to B and B to A, both byte-identical, PIN shown on both sides equal, decline and cancel on
   each side, B hidden → A sees nothing, B on Everyone → A sees it with type laptop/desktop. And
   **rqs_lib ↔ Andromeda** both ways with the pinned reference peer (receive mode already exists;
   add its send mode as the sender to our receiver if missing).
2. **What must hold** (fix whatever the rig finds, one commit per cause): desktops and laptops are
   listed with their type icon and label in the send panel (not filtered to phones); our endpoint
   info and mDNS TXT stay readable by rqs_lib (it requires ≥ 19 bytes and a name: we always send
   a name); our receiver accepts rqs_lib's frame sequence and its empty-file and text payloads;
   the 2B orderly close works with a receiver that closes first and with one that waits for us.
3. **Real check (Claude, with the user):** this laptop ↔ another machine the user names (Andromeda
   or Packet), both directions, one photo and one multi-file share.

### 2G Rev 1 (2026-11-19): send to Linux desktops and other Quick Share computers, in detail
User, 2026-11-19 (overnight): "develop the quick share specs for sharing files from this machine to
other quick share clients like my linux desktop pc." This details 2G for the **send** direction
(this laptop → a computer) and keeps its receive items. Decisions are Claude's (user asleep, asked for my
recommendations); the user can change them.

**Who the receivers are.** Quick Share on a computer means one of: **Packet** (GNOME/libadwaita,
Flathub `io.github.nozwock.Packet`) or **rquickshare** (Tauri), both built on rqs_lib, the same
library connectd pins; **another Andromeda** (connectd); **Google's Quick Share for Windows**; and
**NearDrop** (macOS, receive only). All of them receive over the LAN the same way a phone does: they
publish the `_FC9F5ED42C8A._tcp` mDNS service while they are visible, and a sender connects to the
TCP port in it. None of them answers a BLE wake-up (that's Android only) and none can be reached over
Bluetooth Classic, so for computers the LAN is the only path: **same network, receiver visible**.

**What already works (no change):** discovery lists any resolved instance with a name whatever its
type; `SendFiles`/`SendText`, PIN, accept/decline, orderly close (2B, 2B fix notes) are protocol-level,
not phone-specific. rqs_lib ↔ Andromeda interop already ran once in `connect-test.sh --quickshare`
(11-19 ~01:30).

**Changes.**
1. **Device type and label in the send panel.** The protocol's device types are unknown 0, phone 1,
   tablet 2, laptop 3; there is no desktop type, and Packet/rquickshare/Windows all announce 3 even
   on a desktop PC. So type 3 is shown as **`Computer`** with `computer-symbolic` (today `Laptop`),
   type 0 as `Device`. Sort order in the list: phones first (the common case), then tablets,
   computers, devices; stable by name within a type. `lib/quickShare.js` `types` table + its test.
2. **Hint text covers computers.** The panel's searching/empty hint becomes: "Make sure the other
   device is on the same Wi-Fi or network and has Quick Share open and visible to everyone." After
   20 s with no device and `HiddenNearby == 0`, a second line: "Computers need Quick Share open, for
   example Packet or Quick Share for Windows." (13 secondary). The hidden-phone card (2B Rev 1) is
   unchanged; computer clients never publish nameless instances.
3. **Folders.** Desktop-to-desktop sharing is often a folder. Today `SendFiles` rejects folders and
   the Files menu item is hidden for them. New (Claude): `SendFiles` accepts directories: walk each
   one (no symlinks followed, regular files only, hidden files included, at most 1000 files and 64
   levels in total across the share; over the cap → `InvalidArgs` "Too many files") and send every
   file with `FileMetadata.parent_folder` = its path relative to the shared folder's parent (`/`
   separated, folder name included), so a receiver that honors it recreates the tree. Receivers
   that ignore it (rqs_lib saves flat today) get the files flat; that's acceptable and the panel
   says nothing. Empty folders are skipped. The send card's title counts files ("Sending 23 files").
   The Files menu (2E) and the send panel's file picker allow folders. The encoded Quick Share
   introduction, including every repeated `parent_folder`, shares the receiver's aggregate 1 MiB
   BYTES budget with the paired-key frames. Shares over that budget return `InvalidArgs`
   "Quick Share file metadata exceeds 1 MiB" before a transfer ID is issued.
4. **Our receiver honors `parent_folder`** (Andromeda ↔ Andromeda keeps the tree): sanitize every
   component (no empty, `.`, `..`, absolute, NUL, `/` inside a component, ≤ 255 bytes each, ≤ 64
   levels), create directories under the download dir with the same unique-name rule as files (an
   existing `Photos` folder → `Photos (1)` once per share, all files of that share go into the same
   renamed folder), never follow a symlink in the target path (openat with `O_NOFOLLOW` per level or
   the existing safe-create helper). Invalid paths → that file saved flat, logged without the name.
5. **Large shares to computers.** A share to a computer is often big; the send card already shows
   progress. Add the remaining-time estimate the receive card has, if it's missing on the send side
   (same formula, shown after 3 s of transfer).
6. **Andromeda as a desktop receiver**: nothing new; our own visibility modes (Everyone, Everyone for
   10 min) make another computer's Packet or Andromeda see this laptop.

**Interop rig (2G item 1, unchanged, now required before merge):** `tools/connect-test.sh
--quickshare` stages in network namespaces with fake Avahi: **Andromeda → Andromeda** (file, folder
tree, text; decline; cancel each side; receiver hidden → not listed; receiver visible → listed as
`Computer`) and **Andromeda → rqs_lib** (file, folder → saved flat, text; decline) and **rqs_lib →
Andromeda** (file, text). Byte-identical files, equal PINs on both sides. Build the pinned peer with
`tools/quickshare-peer.sh build`. The required run checks both peer modes before building the
daemon or entering the network namespace. `ANDROMEDA_QS_ALLOW_NO_PEER=1` permits a partial run
with explicit SKIP results for unavailable peer stages.

**Tests.** Rust: folder walk (caps, symlinks skipped, hidden files, empty folders, relative paths),
`parent_folder` sanitizing table, unique folder names per share. JS: type labels/icons/sort, hint
lines, folder allowed in the Files menu condition and the picker.

**Real check (with the user, after this lands):** on the user's Linux desktop PC install Packet
(`flatpak install flathub io.github.nozwock.Packet`), open it and set it visible; same network as the
laptop (wired desktop + Wi-Fi laptop is fine when they share the router; guest Wi-Fi / client isolation
blocks it). If the desktop runs a firewall, Packet's port must be allowed (Fedora Workstation allows
1025-65535 by default; Ubuntu's ufw is off by default). Then from the laptop: one photo, five files and
one folder via Files → Share with Quick Share; and Packet → laptop with the laptop on Everyone.
Expected: the desktop is listed as `Computer` with its name, PINs match, files arrive (the folder flat
in Packet).

#### 2G Rev 1 review notes (2026-11-19)

- Quick Share pins the canonical home directory for incoming Downloads and outgoing folders.
  Those directory walks refuse symlinks below the pinned home and on paths outside it.
- The linked-phone route submits the original selection and walks folders through the same
  no-follow file preparation. Phone Link sends the resulting open files using their basenames.
- File preparation has a 10-second daemon deadline, including queueing. The Shell uses
  `PrepareFiles` on the QuickShare or Device interface and confirms its returned ID with
  `QuickShare.StartTransfer`. An unconfirmed ID expires after five seconds. Panel close
  discards a pending share, and the daemon drops expired requests before starting a transfer.
- Quick Share checks the encoded introduction and paired-key overhead against the receiver's 1 MiB
  aggregate BYTES limit and returns a specific `InvalidArgs` for oversized metadata.
- The GTK chooser checks the selected mode before walking a directory. Files mode leaves the
  chooser open when a folder row is selected, and Folders mode accepts directory selections.
- The interop command requires a pinned peer with both `send` and `receive`. The explicit
  `ANDROMEDA_QS_ALLOW_NO_PEER=1` override prints SKIP for the missing directions.
- If Close races `StartTransfer`, the Shell retries a rejected cancellation after confirmation
  settles. It keeps the send tracked for teardown if the retry also fails.
- Preparation failures end the individual send and preserve the connected tile state. Closing
  the panel discards a late result and cancels any prepared ID without confirming it.
- The Phone Link integration fixture rejects an empty folder and verifies that a populated
  folder sent via `Device.PrepareFiles` and `QuickShare.StartTransfer` arrives byte-identical
  by basename, including a file in a nested directory.
- The GTK chooser stays open and displays the path-free **Too many files** message when the
  selection exceeds the file limit.
- Peer preflight uses only the Python standard library. A virtual environment without PyGObject
  accepted a test peer with both modes and honored the partial-run override for a missing peer.
- Verification passed for 215 offline locked Rust tests, 5,469 Quick Share JS checks, the Phone
  Link JS suites, five Nautilus tests and Python compilation, including `connect-features-test.py`.
  The Phone Link network-namespace integration run is pending.

### Phase 2 security review
Codex review + Claude reading the frame parser, UKEY2/D2D code, consent gate and every file
operation; fixes before merge, notes added here.

- **Local caller model:** same-user callers are trusted; sandboxed callers are refused.
  A Flatpak granted talk access still has no file, consent, trust, pairing, mount or Phone
  Link action authority. All mutating methods and property writes resolve the unique zbus
  header sender through GetConnectionCredentials, require the daemon's UID, prefer
  ProcessFD/pidfd, and refuse an existing `/proc/<pid>/root/.flatpak-info` (the portal rule).
  Unknown/unreadable credentials or process roots fail closed with
  `org.freedesktop.DBus.Error.AccessDenied`. Read-only properties and signals stay open.
  Cache by unique name with NameOwnerChanged invalidation, including in-flight lookups;
  subscribe before taking the service name and fail closed if the watch fails. Never log
  caller paths. Unit coverage uses fake proc roots; the private-bus Quick Share stage uses
  a bwrap caller with the marker and checks every mutation, skipping explicitly when mount
  namespaces/bwrap are unavailable.
- **Pre-offer failures:** inbound sessions that never publish an IncomingTransfer produce
  no TransferChanged or journal noise. Shell tracks receive IDs only after an offer and
  ignores unknown terminal states, preventing LAN connects/drops from evicting consent.
- **Disk commitments:** one shared reservation table per st_dev preserves the 512 MiB floor
  across concurrent offers, shrinks during writes and releases through worker cleanup on
  every exit. Injected-statvfs tests cover exhaustion, shrink/recheck and cleanup.
- **Trusted ordering:** publishing an Offer to the internal queue is insufficient. The
  trusted path awaits the D-Bus publisher's acknowledgement and then rechecks trust before
  Accept; failed acknowledgement/revocation rejects. Duplex coverage proves the ordering.
- **DND live changes:** watch `changed::show-banners` and disconnect on disable. Turning DND
  on withdraws outstanding critical consent and re-posts at HIGH with both actions; turning
  it off never upgrades existing consent. Display-free notification tests cover both edges.
- **Verification in this fix round:** Rust fmt, clippy with warnings denied and all 100 Rust
  tests pass, as do Quick Share's 1920 checks, lifecycle tests, full ESLint/import checks
  (cached ESLint 9.17.0; npx registry DNS is unavailable) and the strict schema dry-run.
  Private-bus integration was attempted but sandbox netlink/socket binds are denied, so the
  bwrap caller regression and live Shell DND/scale walkthrough remain unexecuted here.

#### Phase 2 security review result (2026-11-15, Claude)
- Codex whole-phase review over master..HEAD: no defects in framing caps, preflight, UKEY2 (P-256
  validation, commitment, HKDF), the D2D channel (HMAC before decrypt, replay, IVs), keep-alives or
  Disconnection. Six findings, all verified and fixed: sandboxed (Flatpak) callers are refused on every
  mutating Connect call (`/.flatpak-info` in the caller's root, fail closed; reads and signals stay open;
  tools/connect-callers-test.py: all 25 mutations AccessDenied); no notifications for inbound failures
  before an offer; one shared disk-space reservation per filesystem with rechecks while writing; the
  trusted decision is emitted before the automatic Accept; Do Not Disturb downgrades open offers live.
- Residual risk, accepted with the user's choice of IP-matched trust (2A-3): someone on the same LAN who
  can take over the trusted phone's IP (ARP spoofing) can deliver files to Downloads without a prompt.
  Nothing is opened or executed; Quick Share has no per-device keys to bind trust to.
- Same-user, unsandboxed session-bus clients are trusted by design (as for every user service).

## Phase 3 (detail, 2026-11-15): Quick Share over Bluetooth (no shared network)
User, 2026-11-15 ~19:20: "run the next phase" overnight, then the full probe; stop by 03:45. The user
chose to build it although no open-source Linux project does this yet and the real Pixel can't be
tried until morning. Phase 3 stays on branch `quickshare-bt` until the user's Pixel check.
Same testing rule as Phases 1–2: no shell probes; unit tests, `tools/connect-test.sh` with the fake
BlueZ, then the real phone (ask first: it makes the laptop Bluetooth-discoverable).

**Sources (read 2026-11-15, protocol facts only; no code copied).** github.com/google/nearby
`770a030` (Apache-2.0): `connections/implementation/bluetooth_device_name.{h,cc}`,
`mediums/bluetooth/bluetooth_classic.cc`, `p2p_cluster_pcp_handler.cc` (`StartBluetoothAdvertising`,
`StartBluetoothDiscovery`, `BluetoothConnectImpl`), `bwu_manager.cc`, `offline_frames.cc`
(`ForBwuFailure`), `internal/platform/uuid.cc`. Chromium `efa6ce21` (BSD):
`chrome/services/sharing/nearby/platform/bluetooth_classic_medium.cc` (ChromeOS on BlueZ: insecure
RFCOMM service, `SetName` + discoverable scan mode) and
`chromeos/ash/components/nearby/common/connections_manager/nearby_connections_manager_impl.cc`
(Nearby Share uses `P2P_POINT_TO_POINT`; advertising allows Bluetooth Classic in high-visibility mode;
discovery allows Bluetooth + BLE; outgoing connections use Bluetooth Classic, not BLE).

### Protocol facts
- **RFCOMM service UUID** = Java `UUID.nameUUIDFromBytes("NearbySharing")` (MD5, version 3):
  `a82efa21-ae5c-3dde-9bbc-f16da7b16c5a`. Insecure service: no pairing, no authentication, no
  authorization (ChromeOS `CreateRfcommServiceInsecurely`).
- **Stream** = exactly the Phase 2 Wi-Fi LAN stream: 4-byte big-endian length + `OfflineFrame`,
  same connection request/response, UKEY2, encryption, keep-alives, payloads. Only the medium differs.
- **Bluetooth device name** (what a Bluetooth inquiry shows; the adapter's name while advertising):
  web-safe base64 **without padding** (`absl::WebSafeBase64Escape`) of
  `[0x23]` (version 1 << 5 | PCP 3 = P2P_POINT_TO_POINT) + 4-byte endpoint id (ASCII) +
  3-byte service id hash `fc 9f 5e` (SHA-256("NearbySharing")[0..3]) + 1 field byte (WebRTC
  connectable bit 0 = 0) + 6 zero bytes + 1 length byte + endpoint info (≤ 131 bytes, truncated)
  [+ optional 1 length byte + UWB address, which we never write and skip when reading].
  Decoding rejects < 16 raw bytes, version ≠ 1, PCP ∉ {1,2,3}, a hash ≠ `fc9f5e`, and short reads.
  Our endpoint info is Phase 2's (byte 0 type, 16 random bytes, name length, UTF-8 name); with
  131 bytes the name gets ≤ 113 bytes, cut on a UTF-8 boundary. The endpoint id is the Phase 2 one.
- **Bandwidth upgrade.** Over Bluetooth the phone sends `BANDWIDTH_UPGRADE_NEGOTIATION`
  `UPGRADE_PATH_AVAILABLE` (Wi-Fi hotspot / Wi-Fi Direct / LAN credentials). We answer
  `UPGRADE_FAILURE` with the same `upgrade_path_info` (`ForBwuFailure`) and stay on Bluetooth;
  every other negotiation event is ignored. The offered SSID/password/address is never stored,
  logged or put on D-Bus. Wi-Fi upgrades are Phase 4. (Today any unexpected frame ends the session:
  this applies to the LAN path too.)

### 3A: receive over Bluetooth (daemon only)
- **When.** `quick-share` on, visibility ≠ `hidden`, a BlueZ adapter `Powered` (never set `Powered`,
  never pair, never trust). Follow adapters/name owner like 2A-2.
- **RFCOMM listener.** `org.bluez.ProfileManager1.RegisterProfile(path, UUID, {Name: "Quick Share",
  Channel: 0, RequireAuthentication: false, RequireAuthorization: false, AutoConnect: false})`;
  one dual-role registration while receiving or sending (no `Role` option), with inbound gated by
  visibility and the receive gates above. While hidden and sending the SDP record exists but
  connections are refused. The role never changes while registered;
  export `org.bluez.Profile1` (`NewConnection(device, fd, props)`, `RequestDisconnection`, `Release`)
  on our system-bus connection. Only BlueZ's unique name may call it (check the sender). Unregister
  when neither receiving nor any send lease needs it. Each accepted fd becomes a non-blocking
  stream (`tokio::io::unix::AsyncFd` wrapper implementing AsyncRead/AsyncWrite) handed to the
  existing `session::run_stream`, sharing
  the 4-connection inbound limit and every Phase 2 timeout and size cap with TCP.
- **Being discoverable.** Phones find receivers by a Bluetooth inquiry that reads the device name, so
  while advertising we set the adapter `Alias` to the encoded device name and `Discoverable` true.
  - `everyone-temporary`: for the whole window (until `VisibleUntil`).
  - `everyone` (permanent): only for 120 s after a 2A-2 sighting (a phone nearby opened its share
    sheet); each sighting extends it. So the laptop's Bluetooth name isn't encoded all day.
  - Before the first change, persist `{adapter, alias, discoverable, discoverable_timeout}` in
    `state.json`; set `DiscoverableTimeout` to the window (≤ 600 s) then `Discoverable` true. Restore
    when the window ends, visibility changes, Quick Share stops, the daemon stops, and **at startup**
    if `state.json` still holds a saved record (a crash must not leave the laptop renamed). Restore
    rules: put `Alias` back only if it still equals our encoded name (the user may have renamed it);
    set `Discoverable` false only if it was false before and we set it; restore the timeout.
    If BlueZ or the adapter is gone, keep the record for the next start.
  - If `Discoverable` was already true (GNOME Settings' Bluetooth page open), still set the alias,
    and leave discoverability alone on restore.
- **Trust.** 2A-3's trusted-device shortcut matches Phone Link by IP, which a Bluetooth link doesn't
  have: Bluetooth transfers always ask (Accept/Decline). `IncomingTransfer` info gains nothing new.
- **Errors.** `Errors["quick-share"]` unchanged; Bluetooth problems never block LAN receive. A
  failed `RegisterProfile`/alias change is logged (no addresses) and retried on the next adapter
  change, not in a loop.
- **Logs.** No device addresses, names, or encoded names.

### 3B: send over Bluetooth (daemon only)
- **Discovery.** While `StartDiscovery` (2B) runs and an adapter is powered, also run a classic
  inquiry: `SetDiscoveryFilter({Transport: "bredr"})` + `StartDiscovery` on our own connection (BlueZ
  scopes filters per client; 2A-2's LE scan keeps running on its own). For each `Device1` whose
  `Name` (not `Alias`) decodes as a valid device name (above), add a target: endpoint id, name and
  type from the endpoint info, exactly like an mDNS result. A device found both ways is one target
  (same endpoint id); LAN wins while both are present. Remove on `InterfacesRemoved` or when the name
  stops decoding. `StopDiscovery` ends the inquiry. The D-Bus discovery signals keep their shape
  (the extension needs no change).
- **Connect.** Share 3A's one dual-role registration while receiving or sending; inbound is gated
  by visibility. While hidden and sending the SDP record exists but connections are refused.
  Reserve a send lease, then
  `Device1.ConnectProfile(UUID)` with a 20 s timeout; our `Profile1.NewConnection` for that device
  completes the connect and hands the stream to the existing outbound code (`outbound.rs`), then
  release the lease after the transfer. Unregister only when neither receiving nor any send needs
  it; changing visibility never replaces a live registration. `ConnectProfile` errors → the 2B
  `failed` state (fixed reason "Couldn't connect over Bluetooth"). Never `Pair`, never set `Trusted`.
  - **Round 10 design change (2026-11-16, manager decision):** remove client-only profiles and
    deferred role changes. A hidden send becoming visible can immediately receive over the same
    registration. Canceled pending connects retain their routing entry and device ownership until
    `ConnectProfile` replies/fails, `DisconnectProfile` acknowledges cleanup, or registration
    retires. The original connect deadline does not end this drain. An absolute 60 s cap leaves a
    30 s canceled-device tombstone: late sockets are HUPed, and retries wait out the tombstone
    before arming a new claim. Test-only `ANDROMEDA_CONNECT_QS_BT_CONNECT_SECONDS` accepts 1–20
    seconds (default 20) for the connect deadline; the cleanup cap stays 60 s.
- **Upgrade.** Same rule: decline every offered upgrade.

### Tests
- Unit: device name encode/decode vectors (port the cases of nearby's
  `bluetooth_device_name_test.cc`; plus our 0x23/fc9f5e bytes, 113-byte UTF-8 truncation, padding-free
  base64, rejection cases), the UUID derivation, BWU decline (an `UPGRADE_PATH_AVAILABLE` frame gets
  exactly one `UPGRADE_FAILURE` echoing the path info; `UPGRADE_FAILURE`/`LAST_WRITE…` ignored; the
  transfer continues), and the alias/discoverable save-restore state machine (incl. crash recovery,
  user-renamed alias, already-discoverable).
- `tools/fake-bluez.py` grows `ProfileManager1` (Register/Unregister logged, options recorded),
  `Adapter1` `Alias`/`Discoverable`/`DiscoverableTimeout` rw, `Device1.ConnectProfile`, a classic
  `Device1` with `Name`, and test controls to inject an RFCOMM connection (calls our `NewConnection`
  with one end of a socketpair). The harness relays the other end to the reference peer over TCP, so
  `--quickshare-bt` runs real end-to-end transfers over a "Bluetooth" fd: receive (peer `send`) and
  send (peer `receive` behind a fake classic device whose `Name` encodes the peer's endpoint), checks
  bytes, PINs, the alias/discoverable lifecycle for both visibility modes, restore after `kill -9`,
  that no Bluetooth code runs with Quick Share off or hidden without a send, hidden sends keep a
  dual-role profile but refuse inbound, becoming visible accepts inbound during those sends, and
  a canceled socket arriving after the connect deadline is HUPed before a same-device retry succeeds.
- Morning (user): Pixel on mobile data or another Wi-Fi, laptop on none or a different one:
  Pixel → laptop (laptop Everyone for 10 minutes), laptop → Pixel, the laptop's Bluetooth name
  afterwards, and a transfer while both are on the same Wi-Fi still going over LAN.

Steps, one commit each: 3A, 3B. Then Codex review, then the user's Pixel check before merging.

### Phase 3 review and security result (2026-11-16, Claude)
12 Codex review rounds (findings verified against BlueZ 5.88 source, then fixed, each with a fake-bluez
case that enforces the real behavior): missing RFCOMM Channel option, duplicate-UUID registration, HUP
on every owned socket, per-device ownership through BlueZ cleanup, alias/discoverable restore races,
independent mDNS/Bluetooth discovery, retry backoff. Round 12: no findings. A separate security review
(attacker in Bluetooth range, malicious phone, fake BlueZ on the system bus, sandboxed callers) found
nothing concrete. Residual risk to tell the user: in permanent `everyone` mode, any nearby device
repeating the FE2C "sharing nearby" beacon can keep extending the 120 s discoverable window (by design:
it's how a phone wakes us); `everyone-temporary` is bounded by its own window.

## Phase 4 (detail, 2026-11-16): moving a transfer to a faster link (bandwidth upgrade)
User, 2026-11-16 ~04:05: after the QA sweep, "begin working on phase 4". Phase 3 transfers stay on
Bluetooth RFCOMM (about 100–200 KB/s). Android and ChromeOS move a running session to Wi-Fi through
`BANDWIDTH_UPGRADE_NEGOTIATION`. Phase 4 builds on branch `quickshare-bwu` (from `quickshare-bt`) and,
like Phase 3, stays unmerged until the user's Pixel check. Same testing rule: unit tests and
`tools/connect-test.sh` with fakes; no shell probes; the real phone only with the user.

**Sources (protocol facts only; no code copied).** github.com/google/nearby `770a030`
(Apache-2.0), `connections/implementation`: `bwu_manager.{h,cc}` (`ProcessBwuPathAvailableEvent`,
`RunUpgradeProtocol`, `ProcessLastWriteToPriorChannelEvent`, `ProcessSafeToClosePriorChannelEvent`,
introduction/ACK at ~1190–1320), `base_bwu_handler.cc`, `mediums/wifi_lan_bwu_handler.cc`,
`mediums/wifi_hotspot_bwu_handler.cc`, `mediums/wifi_direct/wifi_direct_bwu_handler.cc`,
`endpoint_channel_manager.cc`, `base_endpoint_channel.cc`, `offline_frames.cc` (`ForBwu*`),
`proto/offline_wire_formats.proto`. Chromium `efa6ce21` (BSD):
`chrome/services/sharing/nearby/platform/wifi_direct_medium.cc`. Full notes:
`connect-phase2/phase4-notes.md` beside the repo.

### Protocol facts (responder side: the peer offers, we move)
1. Peer → us, **old channel, encrypted**: `UPGRADE_PATH_AVAILABLE` with `upgrade_path_info`
   (medium + credentials, `supports_client_introduction_ack`).
2. We open the new socket (per medium, below). Any failure **before step 5** → encrypted
   `UPGRADE_FAILURE` on the old channel echoing `upgrade_path_info` (today's reply), and the session
   carries on over the old channel. Nothing is lost.
3. Us → peer, **new socket, plaintext** (no D2D wrapper, same 4-byte big-endian length framing):
   `BANDWIDTH_UPGRADE_NEGOTIATION` `CLIENT_INTRODUCTION {endpoint_id = our endpoint id,
   supports_disabling_encryption = false, last_endpoint_id = our id on the old channel}`.
4. If the offer set `supports_client_introduction_ack`, wait (5 s) for the plaintext
   `CLIENT_INTRODUCTION_ACK` on the new socket; else continue at once.
5. Switch: pause ordinary writes; the new socket becomes the session's channel; then on the **old
   channel, encrypted**, send `LAST_WRITE_TO_PRIOR_CHANNEL`. Keep reading the old channel (payload
   chunks may still arrive there) until the peer's `LAST_WRITE_TO_PRIOR_CHANNEL`; then send
   `SAFE_TO_CLOSE_PRIOR_CHANNEL` on the old channel. A peer `LAST_WRITE` that arrives before our
   switch is remembered and handled right after it.
6. After the peer's `SAFE_TO_CLOSE_PRIOR_CHANNEL`: old channel gets a **plaintext**
   `DISCONNECTION {request_safe_to_disconnect = false, ack_safe_to_disconnect = false}`, one read
   (both best-effort within the teardown deadline), close. Closing the old transport is **not** a session end (no Canceled, no
   cancelled transfer, no notification).
7. Resume writes on the new socket. **Same UKEY2 keys and the same per-direction sequence
   counters continue**; no new handshake, no counter reset. Plaintext introduction/ACK/final
   disconnection consume no sequence numbers. Payload ids, offsets and reassembly carry over.
8. One upgrade per session; a second offer while one runs → `UPGRADE_FAILURE` (the reference
   treats it as fatal; we refuse it instead). Every step after (2) has a bound (our policy): new
   socket connect 2 s per candidate, ACK 5 s, drain markers 10 s; a timeout before step 5 →
   `UPGRADE_FAILURE`; after step 5 → session error (the reference has no recovery there either).

### Media
- **WIFI_LAN (4A).** `upgrade_path_info.wifi_lan_socket {ip_address (raw 4 bytes), wifi_port,
  address_candidates (ServiceAddress {ip_address raw 4 or 16 bytes, port})}`. Try candidates in
  order (IPv6 first as given) when present, else the legacy IPv4; reject loopback, link-local,
  unspecified, multicast, broadcast and ports outside 1024..65535. At most eight candidates are
  tried, subject to the session destination policy below. Plain TCP,
  no Wi-Fi change. We already advertise `WIFI_LAN` in our `ConnectionRequest.mediums` (send path);
  keep that, add nothing else in 4A.
- **WIFI_HOTSPOT / WIFI_DIRECT (4B, NOT built yet: needs the user's decision and the Pixel log).**
  Hotspot = join the phone's SSID/PSK as a station, which in NetworkManager replaces the user's
  current Wi-Fi on this card. Wi-Fi Direct: Android offers either password credentials
  (SSID/PSK + gateway/port) or device-name P2P discovery; this card can run a P2P client beside its
  normal connection (`iw list`: `#{managed} <= 2, #{P2P-client, P2P-GO} <= 1, #channels <= 2`), but
  NetworkManager's `wifi-p2p` connection needs the peer's P2P MAC from discovery, not an SSID.
  Both need NetworkManager (polkit `network-control`) and change the machine's networking, so they
  wait for the user. 4A logs which media the phone offers so the Pixel check tells us which to build.

### 4A: Wi-Fi LAN upgrade (daemon, receive and send)
- `connect/quickshare`: parse/validate `UpgradePathInfo` for WIFI_LAN into a typed candidate list
  (pure, unit-tested); builders for `CLIENT_INTRODUCTION`, `LAST_WRITE_TO_PRIOR_CHANNEL`,
  `SAFE_TO_CLOSE_PRIOR_CHANNEL`, plaintext `DISCONNECTION`; parser for `CLIENT_INTRODUCTION_ACK`.
- Daemon session (`connect/daemon/src/quickshare/session.rs` and the send path): the channel becomes
  replaceable under one crypto context (the `channel`'s encrypt/decrypt state moves, the transport
  changes). Implement steps 1–8 for both a receive session (phone sends us files) and a send session
  (we send), on any base transport (LAN or RFCOMM).
- Offers for other media keep today's `UPGRADE_FAILURE`. **Log only the offered medium name and
  whether an ACK was requested** (e.g. `quick share: upgrade offer WIFI_DIRECT (refused)`), never the
  SSID, password, addresses or ports. Credentials still live only in the reply until written.
- The D-Bus API gains one read-only transfer property `Medium` (`"bluetooth"`, `"wifi-lan"`) that
  updates on the switch; the extension shows nothing new in 4A.
- Security: the new socket is accepted only for the session whose offer we answered; the
  introduction carries our ids only; a peer that never completes the drain cannot keep the old
  transport open longer than the bound; a transport switch never changes trust, the accepted
  transfer or its file targets. Enumerate local interfaces at each offer and reject all their
  addresses and broadcasts (plus loopback/link-local/unspecified/multicast). LAN-started sessions
  only dial the base TCP peer's IP, normalizing IPv4-mapped IPv6; skip other candidates.
  Bluetooth-started sessions may dial any remaining unicast candidate: the phone's LAN address
  cannot be verified over Bluetooth, so redirection to another unicast host remains a risk.
  At most eight candidates, ports 1024..65535; policy/setup failures send `UPGRADE_FAILURE` and
  keep the transfer on its old link. Refusals during handoff use the paused replacement writer;
  cancellation promptly drops both transports and reports canceled. Outbound cleanup drops a
  pending connect/introduction/ACK future before its best-effort encrypted `DISCONNECTION` on the
  base channel; it never waits for a canceled upgrade to settle. The scripted peer permits at most
  one `DISCONNECTION` before EOF/error, within one absolute 2 s deadline for both transports.

### Tests (4A)
- Unit: candidate parsing/validation (IPv4, IPv6, legacy, bad lengths, loopback/link-local, port 0);
  frame builders/parsers; the sequence-counter continuity across a simulated switch (encrypt on A,
  decrypt on B with the same context after the switch); destination policy, late duplicate offers,
  optional teardown errors/stalls, absolute barrier deadline, paused queue bounds and Medium backpressure.
- `tools/connect-test.sh`: extend the fake phone (`tools/quickshare-peer`) to offer a WIFI_LAN
  upgrade from both an RFCOMM (fake BlueZ) and a LAN session: (a) switch before the payload,
  (b) switch with a file **in flight** (chunks before and after; the file's bytes match), (c) ACK flag
  true and false, (d) unreachable candidate → `UPGRADE_FAILURE`, transfer completes on the old link,
  (e) early peer `LAST_WRITE`, (f) peer never sends `SAFE_TO_CLOSE` → bounded session error,
  (g) second offer during an upgrade refused, (h) WIFI_DIRECT/HOTSPOT offers still refused with no
  credential in any log, (i) local/third-party candidate refusal, (j) prompt canceled outcomes during
  preparation/drain. The phone runs in a separate network namespace. Same for a send session.

### Phase 4A review and test result (2026-11-16, Claude)
- Built by Codex on `quickshare-bwu` (5f819e45, fixes dc7aac73); Claude fixed two test bugs
  (BlueZ device suffix reuse, the BWU loop clearing the shared property log).
- Protocol-fidelity and security review (Codex, read-only, against google/nearby 770a030): no
  P0; one P1 (destination policy, decided by Claude as above) and six P2 (refusal ordering
  during the drain, best-effort plaintext teardown, one absolute barrier deadline, paused-queue
  memory bound, prompt cancel of both transports, Medium notification backpressure); all
  verified and fixed. No mismatch found in the introduction fields, plaintext framing, ACK wait,
  marker order, counter continuity, early LAST_WRITE or endpoint id.
- `tools/connect-test.sh`: full suite PASS twice, including 54 BWU cases. The fake phone builds
  the BWU frames with our own crate, so a misreading shared by both sides can only show on a
  real phone.
- **When 4A helps:** a phone and laptop on the same network normally find each other over mDNS
  and start on Wi-Fi LAN already. 4A moves a transfer that *started on Bluetooth* (BLE
  discovery, or mDNS blocked by the network) onto the LAN when the phone offers WIFI_LAN. The
  daemon logs every offer by medium name (`quick share: upgrade offer ...`), so the Pixel test
  shows which media the phone offers; if it never offers WIFI_LAN, 4B (Wi-Fi Direct / hotspot)
  is what gives the speed-up, and needs the user's decision on joining the phone's network.
- Not merged: like Phase 3, waits for the user's Pixel check (`connect-phase2/phase3-pixel-test.md`).

#### Merge review notes (2026-11-19)

1. Reproduced session bus loss during an active Bluetooth visibility window. The daemon now waits
   for BlueZ cleanup to restore the adapter before returning the error.
2. Reproduced DISCONNECTION and EOF immediately after the final LAST write. Both now complete
   the send as `done`. A queued Cancel still takes precedence.
3. Reproduced a sharing Cancel after the final receive chunk during handoff. The receive now
   reports `canceled` and closes both transports without waiting for the handoff.
4. Reproduced a socketless Bluetooth retry whose cleanup exceeded the 20 s connect deadline.
   The caller now gets the failure within the deadline while the worker retains the device lease
   until cleanup finishes.

### 4B: Wi-Fi Direct upgrade (daemon, responder), off by default (2026-11-19)
User, 2026-11-19 (going to sleep): "start with quick share phase 4B ... I want you to make your
recommended decision." Decisions below are Claude's; the user can change them.

**What the field data says.** connectd with 3+4A has run live since 11-18 and logs every offer
(`quick share: upgrade offer ...`). The journal has none: every Pixel transfer so far began on the
shared Wi-Fi over mDNS and never needed an upgrade. So which Direct form the Pixel offers is still
unknown, and 4B is built so the Pixel test decides without risk to transfers that work today.

**Decisions (Claude).**
- **Wi-Fi Direct only; hotspot declined.** Joining the phone's hotspot (and Direct's password form,
  which is the same thing: a legacy station join by SSID/PSK) replaces the user's Wi-Fi connection on
  this card in NetworkManager, cutting the laptop off its network mid-transfer. Direct's device-name
  form runs as a P2P client beside the normal connection (`iw list`: `#{managed} <= 2,
  #{P2P-client, P2P-GO} <= 1, #channels <= 2`). So we advertise only
  `supported_wifi_direct_auth_types = [WIFI_DIRECT_WITH_DEVICE_NAME (3)]`, never password (1) or PIN (2).
- **Off by default, behind a developer switch.** connectd reads `ANDROMEDA_CONNECT_WIFI_DIRECT=1` from
  its environment at start. Unset (the default): behavior is exactly 4A: `WIFI_DIRECT` is never
  advertised and a Direct offer gets `UPGRADE_FAILURE` as today. No schema key or prefs row while it is
  experimental. The Pixel kit turns it on with
  `systemctl --user set-environment ANDROMEDA_CONNECT_WIFI_DIRECT=1` and a daemon restart, and off with
  `unset-environment`. Promote it to default-on only after a real Pixel transfer upgrades.
- **Advertised only when it can work:** switch on AND NetworkManager is running AND has a device of
  type `WIFI_P2P` (`org.freedesktop.NetworkManager.Device.WifiP2P`) in state `DISCONNECTED` AND
  the daemon's Direct slot is free.
  Then the outbound `ConnectionRequest.mediums` gets `WIFI_DIRECT (8)` after `WIFI_LAN (5)`, and
  `medium_metadata` gets `support_wifi_direct_group_client = true`,
  `support_wifi_direct_group_owner = false`, the auth type above.

**Responder flow** (the phone is the BWU initiator and group owner; we join as a P2P client):
1. `UPGRADE_PATH_AVAILABLE` with `medium = WIFI_DIRECT`: validate `wifi_direct_credentials`
   (device_name 1..64 bytes UTF-8, port 1024..65535, gateway a textual private IPv4, frequency 0 or a
   2.4/5 GHz Wi-Fi channel). A nonempty SSID/password with no device name, a missing gateway/port, or
   the switch off → `UPGRADE_FAILURE` (copying the offered medium, as 4A).
2. `WifiP2P.StartFind({timeout: 15})`; wait for a peer (`PeerAdded` + its `Name`) whose name equals
   `device_name` exactly. One Direct upgrade at a time in the daemon (one P2P slot); a second offer
   while one runs → `UPGRADE_FAILURE`.
3. `AddAndActivateConnection2` on the P2P device with a `wifi-p2p` connection (`peer` = the peer's
   `HwAddress`, `wps-method` = `pbc`, `ipv4.method auto`, `ipv6.method ignore`,
   `connection.autoconnect false`) and options `{persist: "volatile", bind-activation: "dbus-client"}`,
   so NetworkManager removes it itself if connectd dies. Wait for the active connection to reach
   ACTIVATED with an IPv4 address on its `p2p-*` interface.
4. TCP to `gateway:port`, bound to our address on that interface; the destination must be in that
   interface's IPv4 subnet (Direct-started destination policy; loopback/multicast/broadcast/link-local
   refused). 2 s per attempt, 3 attempts 2 s apart (DHCP may lag; the hotspot defaults in the notes).
5. From there the 4A handoff runs unchanged (introduction, optional ACK, paused channel, shared crypto
   counters, drain markers, Bluetooth/LAN teardown without canceling the transfer).
- **Bounds:** steps 2-4 together ≤ 30 s (Windows' Direct value); any failure or timeout before the
  4A step 5 → `UPGRADE_FAILURE` and the transfer continues on the old channel, never dropped.
- **Cleanup on every path** (success when the session ends, failure, cancel, timeout, daemon stop):
  `StopFind`, `DeactivateConnection`, and the volatile profile is gone; checked in tests via the fake
  NetworkManager's state.
- **NetworkManager refusals** (polkit `network-control` denied, no P2P device, activation failed) →
  `UPGRADE_FAILURE` with a log reason: `wifi-direct: not authorized | no p2p device | activation failed
  | peer not found | connect failed`.
- **Privacy:** never log SSID, password, device name, MAC addresses or IPs (Phase 3 rule); the offer
  log line names the medium and auth type only.

**Testing.**
- cargo unit tests: credential parsing/validation, auth-type advertisement only with the switch +
  P2P device, destination policy for Direct sessions.
- `tools/fake-networkmanager.py` on the private test bus (P2P device, StartFind/peers, volatile
  connections, activation states, polkit denial) and `tools/connect-test.sh` cases: switch off → never
  advertised and Direct offer refused; success (fake phone hosts the TCP listener on a veth/loopback
  stand-in for the group address, transfer bytes match); peer not found; activation failed; not
  authorized; gateway unreachable; cancel mid-join; daemon killed mid-join (fake NM removes the
  dbus-client-bound profile); no credentials in logs.
- Real Pixel: `connect-phase2/phase3-pixel-test.md` gets a 4B section: turn the switch on, start a
  share over Bluetooth with the laptop on a different network than the phone, grep
  `quick share: upgrade offer` and `wifi-direct:`; then turn it off.

#### 4B review notes (2026-11-19)

1. Deferred. Incoming phone-to-laptop sessions never request Direct, the same scope limit as 4A.
   Wait for the Pixel log before revisiting `UPGRADE_PATH_REQUEST`. Dynamic role switching and
   its upgrade-path request are off by default in Nearby.
2. Early Direct offers get the remaining 15 s sharing handshake budget minus 2 s for
   `UPGRADE_FAILURE` and fallback over the base channel. The limit covers the join and the
   replacement socket's introduction and ACK in both transfer directions.
3. The cleanup worker keeps the pending `StartFind` and the Direct slot through cancellation,
   then sends `StopFind` after a successful reply. The fake NetworkManager holds the reply until
   the transfer is canceled and checks the call order.
4. Advertisement and activation use the same idle P2P device selection. Advertisement is
   suppressed while the daemon holds the Direct slot. The fixture checks both a busy-only
   setup and a busy device listed before an idle one.
5. Activation subscribes to NetworkManager `StateChanged` and `PropertiesChanged` before
   reading its first snapshot. Subsequent reads are signal-driven under the existing 30 s join
   deadline. The fixture covers a ready snapshot, delayed IPv4 address data and a silent stall.
6. Claude handled the Pixel test guide outside this repo.
7. Discovery checks NetworkManager's Wi-Fi scan permission for `yes` before issuing
   `StartFind`. The reply has a 5 s deadline that carries through cancellation. The worker
   holds the Direct slot through cleanup, sends `StopFind` after a late success, and also
   attempts it on timeout in case discovery already began. Graceful shutdown allows up to 7 s
   for the reply and cleanup. Cargo tests cover permission, a stalled reply, and shutdown
   with a delayed success. The fake NetworkManager cases check fallback on a stalled reply
   and the call order during graceful shutdown. The sandbox blocked the integration harness
   at network namespace setup.
8. Committing the replacement pauses the 15 s sharing handshake in both directions. The
   existing barrier and 10 s drain deadlines govern the handoff. Installing the replacement
   resumes the unused handshake time. A paused-clock Cargo test commits at 12 s, receives
   `SAFE_TO_CLOSE` at 16 s, and verifies that the three remaining seconds govern the rest of
   the handshake. The offline locked build and all 205 Cargo tests pass.

## Security fixes (audit 2026-11-19, user approved fixing)
Source: `mythos-audit/findings.md` M1-M4 (outside the repo). The packet parsers, UKEY2, consent
ordering and received-file handling held up; these four are about who may approve, resource
limits and what the daemon does before consent. One commit each, in this order, each with tests
(`cargo test --offline` in `connect/`, and `tools/connect-test.sh --quickshare` where the rig
covers it).

### S1: only the Shell can approve or send (M2)
Today any native process of the user may call every method (`callers.rs`: same uid, not a
Flatpak). Such a process could accept a pairing (the verification key is a readable property
and a broadcast signal), answer transfers, turn on trust and send any readable file.
- Methods that approve, change trust or visibility, or send are accepted only from the unique bus
  name that currently owns `org.gnome.Shell` (track it with `NameOwnerChanged`): `AcceptPair`,
  `AnswerTransfer`, the `QuickShareTrusted`, `Visibility` and `Features` setters,
  `QuickShare.SendFiles`, `QuickShare.SendText`, `Device.SendFiles`. Others get
  `org.freedesktop.DBus.Error.AccessDenied`. Reads, signals and declines (`RejectPair` and
  `RejectPairKey`) stay open to native callers.
- Find every caller first (extension, `prefs.js`, the Nautilus scripts, `tools/`). A caller
  outside the Shell process must go through the Shell (the Shell shows its share picker and the
  user picks the target); no path may send without a choice made in the Shell's UI.
- The test rig gets a fake Shell that owns `org.gnome.Shell` on its private bus and makes the
  approving calls; add a test that a different connection is refused.

### S2: one pending offer per peer, disk reserved after consent (M3)
Four idle connections (no per-peer limit) blocked all incoming transfers for up to 75 s, and an
offer reserved its declared size against free space before consent.
- At most one session in handshake or consent per peer IPv4 address and per Bluetooth address;
  a second connection from the same peer is closed at once. The global four slots stay.
- A peer whose offer was declined or timed out unanswered waits 10 s before its next connection
  is accepted.
- Free-space reservation (`download.rs`) happens when the user accepts (or trust auto-accepts),
  never when the introduction arrives.

### S3: no dialing before consent; Bluetooth candidates stay on the laptop's LAN (M4)
A Bluetooth peer could make the laptop dial up to 8 arbitrary LAN/VPN addresses during the
consent prompt.
- An upgrade offer that arrives before consent is remembered (latest one wins) and acted on
  only after the user accepts or trust auto-accepts. Declined: never dialed.
- For Bluetooth sessions (no peer IP), a Wi-Fi LAN candidate is dialed only if it lies inside the
  IPv4 subnet of an active Wi-Fi or Ethernet interface of the laptop (not VPN, container or
  virtual bridge interfaces). LAN sessions keep the existing same-peer rule. The 4B Wi-Fi Direct
  path is unchanged.

### S4: trusted auto-accept is capped (M1)
Trust matches a LAN offer to a paired phone by IPv4 address only. Stock phones can't tie the
Quick Share session to the Phone Link certificate (Google's Quick Share has no hook for it), so a
host spoofing the phone's address, or another app on the phone, inherits the trust. The user
asked for the trust feature, it is off by default, and nothing received opens automatically, so
it stays, limited:
- Auto-accept only for offers whose declared total is at most 1 GiB and at most 100 files; a
  larger offer from a trusted phone shows the normal prompt.
- S1 already limits who may turn trust on; S2's per-peer limit applies to trusted peers too.
- Remaining risk, accepted: a spoofer on the same network can deliver up to 1 GiB to Downloads
  without a prompt while trust is on.

### S5: Phone Link handshakes can't be crowded out (M7, 2026-11-21)
`lan.rs` shared one budget of 16 handshakes (`MAX_HANDSHAKES`) between incoming TCP and outgoing connects triggered by
UDP identity packets, and skipped any device id already "opening". Any unpaired host on the LAN could keep all 16 slots
busy with 16 UDP packets every 10 s (fresh device ids, source addresses that never answer), so the real phone's
connection was dropped; or broadcast the paired phone's own id from a dead address, so the phone's real broadcasts were
ignored while that id was opening. Neither gave trust (the certificate pin holds), but Phone Link stopped connecting.
- **Separate budgets.** Incoming TCP handshakes: 16 slots, at most 2 at a time per source IP (TCP source addresses
  can't be spoofed); an accepted connection over either limit is closed at once. Outgoing (UDP-triggered) connects get
  their own pools: **paired** device ids 8 slots, **unpaired** 8 slots. A full outgoing pool never blocks incoming, and
  unpaired traffic never takes a paired slot.
- **Paired** = the device id has a pinned certificate in the daemon's pairing store (the same source the daemon uses to
  accept a paired link); pass a `watch::Receiver` of that set into the LAN loop next to `connected`, so pairing and
  unpairing apply without a restart.
- **Opening is keyed by (device id, address).** A paired id may have up to 2 outgoing attempts at once to different
  addresses, so a spoofed packet from a dead address doesn't suppress the phone's real one. Unpaired: one attempt per
  device id and one per source IP.
- An address whose outgoing attempt failed or timed out for a device id is skipped for that id for 30 s (bounded map,
  oldest entries dropped past 256), so one dead address can't be retried in a loop.
- Keep the logic in a small pure budget type with its own unit tests (no sockets), and make `discover()`/the accept arm
  use it. The 10 s handshake limit is unchanged.
- Completed links go to the controller with a non-blocking send; when its queue is full the link is dropped
  (the peer reconnects), so a slow controller never stalls accepting.
- **Remaining risk, accepted:** a LAN host can still fill the unpaired pool (only unpaired discovery suffers, for
  example a new phone during pairing) and can race the paired pool with spoofed packets from fresh addresses; the
  phone's own TCP connection to the laptop goes through the incoming budget and still gets through.
- Tests (`cargo test --offline` in `connect/`): 8 unpaired attempts plus more unpaired packets leave the paired pool and
  incoming budget free; an incoming connection from a third IP is accepted while a different IP holds 2; a paired id
  opening at a dead address accepts a second address; a third address for the same paired id is skipped until one
  finishes; the 30 s failure skip and its expiry; releasing a slot on success, error and timeout; unpairing moves an id to
  the unpaired rules. `tools/connect-test.sh` (Phone Link part) still passes.

## Security lows (2026-11-23)

- **N18.** `StartDiscovery` and `StopDiscovery` require the verified GNOME Shell owner.
  Discovery still ends when the starting Shell connection goes away or the scan expires.
  Known limit: if the same connection releases and reacquires org.gnome.Shell, a discovery session it started runs until its 120 s cap.
- **11-19 L7.** `IncomingTransfer`, `TransferChanged`, and `CallState` go to the verified
  Shell's unique session-bus name. LocalSend uses the same transfer publisher. The signal
  arguments, consent timeouts, trusted auto-accept, and transfer cleanup keep their existing behavior.
- **N14 and N13.** Receive wires start with upgrade consent pending. The send entry point
  grants consent when the user has picked a peer, preserving early outbound upgrades.
  The inbound BLE CoC bridge enforces 64 KiB through the cleartext handshake and uses the
  5 MiB encrypted limit once the final inbound cleartext response has been validated and the keys are ready.
- **11-19 L1 and L2.** Received folders use the filename sanitizer and distinct sender
  directories get distinct local directories when their cleaned names collide. Invalid or
  over-budget parent paths save flat in Downloads. The limits are 64 components per path
  and 4,096 directories per offer. Completion reports the actual published paths under the
  user's configured download directory.
- **N19.** Quick Share coalesces discovery row changes over 500 ms and gives continuously
  observed targets priority at the 32-row limit. A disappeared or moved primary target's
  send ID stops working as soon as the daemon observes the change.
  Known limit: a stalled session-bus write during row publication delays the stop until the write completes.
- **N11.** The temporary hotspot, Direct station, and Direct VRF profiles each grant access
  to the daemon's effective user. Direct preflight checks NetworkManager's `settings.modify.own`
  permission. Profile lifetime and cleanup still follow the activation's D-Bus connection.

## Phase 3C (2026-11-19): Bluetooth LE discovery, laptop-proposed upgrades, transfer chip
User, 2026-11-19, after the first real Bluetooth test with the Pixel 11 Pro (GMS 26.45.62, Android 17):
"Go with option 1" (build Bluetooth LE support). "For machines that don't support BLE, write a
disclaimer that says their hardware doesn't support BLE and will only work with wifi only." "The
Bluetooth transfer took way too long." And during that incoming transfer the top bar showed nothing.

**Starts after the security merge.** Branch `security-daemon` (spec "Security fixes" S1-S4, 7dd16ea5;
S2 is b71e6461) changes `callers.rs`, `dbus.rs`, `controller.rs`, `quickshare/{mod,session,download,
upgrade,classic,classic_profile,classic_send}.rs`, adds `quickshare/admission.rs` and touches
`connect/quickshare/src/bwu.rs`. No 3C step is briefed before that branch is on master; every daemon
step below is written against S1-S3. Same testing rule as Phases 1-4: unit tests and
`tools/connect-test.sh` with fakes for the daemon steps, no shell probes for them; the real phone only
with the user.

**What the Pixel test showed (2026-11-19; phone logs `pixel-logcat-1119-sharesheet.txt`,
`pixel-logcat-adv2.txt`, `pixel-logcat-adv3.txt`, to be kept in `connect-phase2/` beside the repo).**
- Phase 3's premise is wrong for current Android. With the laptop discoverable under the encoded alias
  and the RFCOMM profile registered, the Pixel never listed it. Its share sheet logs `Started BLE
  scanning, service-id=NearbySharing, is-extended-advert=true` and `Paused bluetooth discovery for
  service id : NearbySharing`: discovery is BLE + Wi-Fi LAN (+ NFC); the Classic inquiry is paused.
- A connectable **extended advertisement with service data for `0xFEF3`** (layout below) made the
  Pixel list the laptop as a laptop (`ReceiverDiscovered(... deviceType=3)`). With BlueZ's default
  interval it flickered found/lost every 12-30 s; 100-150 ms was stable.
- On tap the Pixel opened RFCOMM (`connectSocket uuid=a82efa21-...`) to the **Classic address
  embedded in the advertisement**. With `Adapter1.Connectable` false (this machine's default) the page
  failed (`HCI_ERR_PAGE_TIMEOUT`); with it true, 3A's existing receive path took the transfer: prompt,
  PIN, a 2,140,865-byte photo byte-identical in ~95 s (~25 KB/s).
- No upgrade happened (`BandwidthUpgradeManager ... there is no current BandwidthUpgradeMedium`), and
  none could: in Nearby the side that **accepted** the base connection proposes the upgrade
  (`base_pcp_handler.cc:2602`, `InitiateBwuForEndpoint`), and connectd only answers offers (4A, 4B).
  The Pixel's `ConnectionRequest.mediums` listed `WIFI_LAN`, `WIFI_HOTSPOT` and `WIFI_DIRECT`, and it
  was on the laptop's Wi-Fi during the transfer, so a laptop-proposed `WIFI_LAN` offer would have worked.
- NetworkManager made a Bluetooth (NAP) device for the paired phone while the link was up, so Quick
  Settings showed a "Tether" tile until the link ended.

**Sources (protocol facts only; no code copied).** github.com/google/nearby `d531eb2` (Apache-2.0):
`connections/implementation/{ble_advertisement,p2p_cluster_pcp_handler,base_pcp_handler,bwu_manager,
offline_frames}.cc`, `mediums/ble/{ble_advertisement,ble_advertisement_header}.cc`,
`mediums/wifi_lan_bwu_handler.cc`, `mediums/wifi_hotspot/wifi_hotspot_bwu_handler.cc`. Byte tables,
citations and the BlueZ mapping: `connect-phase2/ble-facts.md` (sections A-F; copy it there from the
research session before the first brief), cited below by section.

**Decisions (Claude; the user can change them).**
- **Receive = FEF3 extended advertisement + the RFCOMM listener 3A already has.** 3A's Classic
  advertising (encoded `Alias` + `Discoverable`) is **removed**, not kept as a fallback: the Pixel
  ignores it, and it renamed the laptop in every nearby Bluetooth list and made it inquiry-visible.
- **Same windows as 3A.** `everyone-temporary`: the whole window. `everyone`: 120 s after a 2A-2
  sighting, extended by each one. Never while hidden. The advertisement carries the device name and
  the adapter's Classic address in the clear (see Privacy), so it is not on all day.
- **No legacy header + GATT fallback in 3C** (ble-facts B, "Legacy fallback"). It is unverified with
  the Pixel and adds a GATT server that strangers reach before any consent. A controller without
  extended advertising gets the Wi-Fi-only disclaimer. Same for LE L2CAP (PSM) connections: not built.
- **The laptop proposes the upgrade, only after consent.** Nearby proposes at connection time; we
  wait for Accept (or a trusted auto-accept) so an unanswered Bluetooth peer learns no LAN address and
  gets no listening socket (S3's rule, mirrored for the listening side).
- **No shared network: a hotspot hosted by the laptop, only when its Wi-Fi card is idle.** Checked on
  this machine: NetworkManager 1.58's P2P device has only `StartFind`/`StopFind` and `wifi-p2p`
  connections only `peer`, `wps-method`, `wfd-ies` (no way to start a group as owner), and
  wpa_supplicant's own D-Bus is root-only, so connectd cannot host a Wi-Fi Direct group. A
  NetworkManager access point takes over the Wi-Fi device; `iw list` allows AP beside a station only
  on one channel through a second interface that needs root to create. So while the laptop is on
  Wi-Fi it hosts nothing and the transfer stays on Bluetooth (the 4B reason: never drop the user's
  Wi-Fi). With the card idle (laptop on Ethernet or offline) a hotspot drops nothing. Off by default
  behind a developer switch until a real Pixel transfer upgrades, like 4B.
- **Sending: an LE scan for FEF3 replaces 3B's Classic inquiry**, and the connection goes to the
  embedded Classic address over a socket connectd opens itself (BlueZ has no `Device1` for an address
  it only saw inside LE service data).
- **Top bar: the 2C Rev 2 chip also appears for incoming transfers** and toggles a small receive
  panel, not the notification banner (a banner can't be re-shown under Do Not Disturb or over a
  full-screen window, and hides itself after 4 s).
- **The Tether tile is hidden** for the device NetworkManager creates during a Quick Share link.

### Protocol facts
- **FEF3 service data** (ble-facts A #1 and B; `E` = endpoint info length):
  `48 | fc 9f 5e | u32be(17 + E) | 23 | fc 9f 5e | endpoint id (4 ASCII) | u8(E) | endpoint info |
  Classic address (6 bytes, display order) | 00 (UWB length) | 00 (flags) | device token (2 bytes)`.
  `48` = envelope v2, socket v2, not fast, no second profile; `23` = v1 + PCP 3; `fc 9f 5e` =
  SHA-256("NearbySharing")[0..3]. Endpoint info is Phase 2's (`06`, 16 random bytes, name length,
  name), E ≤ 131, so the value is `45 + name bytes` long (58 for "Andromeda BLE") and never fits a
  31-byte legacy advertisement. A phone appends `mask | PSM | instant-connection blob` after the token.
- **The 23-character FEF3 value** phones also send (ble-facts A #2) is the GATT discovery header
  (Bloom filter, no name): ignored in 3C.
- **After discovery** the sender dials insecure RFCOMM to the embedded Classic address, service UUID
  `a82efa21-ae5c-3dde-9bbc-f16da7b16c5a`; the stream is Phase 2's, unchanged (ble-facts B,
  "Transport after discovery"). A receiver that publishes its Classic address also listens on RFCOMM
  (`p2p_cluster_pcp_handler.cc:2299-2369`); that the Pixel does so is inference until 3C-6's check.
- **Proposing an upgrade (we are the acceptor).** Old channel, encrypted: `UPGRADE_PATH_AVAILABLE`
  with `upgrade_path_info {medium, credentials, supports_client_introduction_ack = true,
  supports_disabling_encryption = false}`. The peer connects to our listener and sends plaintext
  `CLIENT_INTRODUCTION {endpoint_id = its id}`; we answer plaintext `CLIENT_INTRODUCTION_ACK`; from
  there both sides run 4A's steps 5-7 unchanged (same keys and counters). A peer that can't reach us
  answers `UPGRADE_FAILURE` on the old channel and the session carries on there
  (`bwu_manager.cc` `InitializeLocalUpgradeForEndpoint`, `OnIncomingConnection`,
  `ProcessUpgradeFailureEvent`; the reference waits 5 s for the introduction).
- **`WIFI_LAN` credentials:** `wifi_lan_socket {ip_address = 4 raw bytes, wifi_port,
  address_candidates [{ip_address, port}]}`; the legacy pair repeats the last IPv4 candidate
  (`offline_frames.cc` `ForBwuWifiLanPathAvailable`). **`WIFI_HOTSPOT`:** `wifi_hotspot_credentials
  {ssid, password, port, gateway (text IPv4), frequency (MHz)}`.

### 3C-1: advertisement bytes and Bluetooth capability (daemon)
1. `connect/quickshare/src/ble.rs` (pure): `encode(endpoint_id, endpoint_info, address, token)` and
   `decode(bytes)` for the layout above. Decode accepts only envelope version 2 with the fast bit
   clear, both hashes `fc9f5e`, inner version 1, PCP 3, a length that fits the value, E ≤ 131 and a
   UWB length that fits; it skips the UWB bytes and ignores everything after the token; an all-zero
   address decodes as "no address". It returns the endpoint id, the endpoint info and the address.
2. **Capability, per adapter** (BlueZ ObjectManager; ble-facts E). An adapter can advertise when it
   is `Powered`, `AddressType` is `public`, it has `org.bluez.LEAdvertisingManager1` with
   `SupportedInstances + ActiveInstances` ≥ 1 (BlueZ 5.88 reports free slots as `SupportedInstances`), `SupportedSecondaryChannels` contains `1M`, and
   `SupportedCapabilities.MaxAdvLen` ≥ 96. The name in the BLE copy of the endpoint info is cut on a
   UTF-8 boundary to `min(113, MaxAdvLen - 56)` bytes (11 bytes of AD overhead + 45). If BlueZ doesn't
   expose `SupportedSecondaryChannels` or `SupportedCapabilities` (older BlueZ), assume it can until a
   `RegisterAdvertisement` (3C-2) fails with `InvalidArguments`, `InvalidLength` or `NotSupported`;
   then that adapter counts as unable until it is removed or BlueZ restarts. `NotPermitted` (every
   instance in use) and timeouts are runtime states, not capability.
3. **QuickShare property `BluetoothSupport` (s, read-only, PropertiesChanged):**
   `ok` (a powered adapter can advertise; the first in path order is the one used) |
   `no-extended` (a powered adapter has the advertising manager, none can advertise) |
   `no-le` (adapters are powered, none has the advertising manager) |
   `off` (adapters exist, none powered) | `none` (no adapter, or `org.bluez` has no owner) |
   `""` (not evaluated yet). Evaluated while `quick-share` is on, from the adapter and name-owner
   signals 2A-2 already follows; no timer.
4. **QuickShare property `BluetoothLinks` (u, read-only, PropertiesChanged):** the number of live
   Quick Share RFCOMM streams, counted from `NewConnection` (inbound) or the start of a dial (3C-6)
   until that stream closes (after a handoff to Wi-Fi it closes with the old channel). No addresses
   anywhere.
5. Both are plain reads, so S1 leaves them open (the preferences window reads `BluetoothSupport`).

### 3C-2: receive over BLE (daemon)
1. **Advertisement.** While 3A's window is open (same `window()` rule, same sighting input) and
   `BluetoothSupport` is `ok`, export `org.bluez.LEAdvertisement1` at
   `/org/gnome/Andromeda/Connect/advertisement/receive` and `RegisterAdvertisement` it on that adapter:
   `Type = "peripheral"`, `ServiceUUIDs = [0000fef3-0000-1000-8000-00805f9b34fb]`, `ServiceData =
   {that UUID: value}`, `SecondaryChannel = "1M"`, `MinInterval = 100`, `MaxInterval = 150` (ms).
   No `LocalName`, `Includes`, `Discoverable`, `Duration` or `Timeout`. BlueZ drops it by itself if
   connectd's bus connection goes away, so a crash can't leave it on air.
2. **Identity.** The endpoint id and endpoint info are the ones the mDNS record and the connection
   response use in this run (one id across LAN, BLE and RFCOMM, so a phone that sees both merges
   them); the address is `Adapter1.Address`; the token is 2 random bytes per endpoint id. A device
   name change re-registers (unregister, then register) inside the same window.
3. **Connectable.** The phone's page needs `Adapter1.Connectable` true. Before registering: if the
   adapter has the property and it is false, write the 3A record first (`BluetoothRestore` gains
   `connectable_set`, `#[serde(default)]`), then set it true. Restore = set it false, only if we set
   it: when the window ends, visibility changes, Quick Share stops, the daemon stops, and **at
   startup** from a leftover record. If `Discoverable` is true at restore time (the Settings Bluetooth
   page is open; clearing `Connectable` would end that too), keep the record and restore when
   `Discoverable` turns false. A live transfer is not cut by the restore (it only stops page scan).
   Never touch `Powered`, `Pairable`, `Discoverable` or `Alias`. An adapter without the property is
   left alone.
4. **3A's Classic advertising goes away:** no `Alias`, `Discoverable` or `DiscoverableTimeout` write
   remains. The restore code for records written by older builds stays (it runs at startup), and its
   tests stay. The RFCOMM profile registration, `Profile1`, the gates and the session path are unchanged.
5. **Sightings.** Only FE2C service data that starts `fc 12 8e` (the Quick Share model id, ble-facts D)
   opens or extends the `everyone` window; other FE2C data keeps only 2A-2's effects (mDNS
   re-announce, `NearbySharing`). With `BluetoothScan` off there are no sightings, so permanent
   `everyone` advertises on the LAN only; `everyone-temporary` doesn't need them.
6. **Admission (S2).** Nothing new accepts base connections: the phone's RFCOMM connection arrives
   through `Profile1.NewConnection` from its Classic `Device1`, so it takes a slot under
   `PeerKey::Bluetooth` exactly as today (one pending offer per Bluetooth address, the 10 s cooldown,
   the four shared slots). Bluetooth transfers always ask (3A's trust rule is unchanged).
7. **Errors and logs.** A failed registration, `Release()` from BlueZ or a failed `Connectable` write
   never blocks LAN receive and is retried on the next adapter change or window start, not in a loop.
   Log lines: `quick share: ble advert registered | released | failed (<fixed reason>)`. Never the
   address, the name, the endpoint id or the service data (Phase 3 rule).
8. **Privacy (tell the user).** While the window is open, anyone in Bluetooth range can read the
   computer's name and its fixed Bluetooth address from the advertisement, and can page that address.
   That is how Quick Share works on phones too; the windows above are what bounds it. The Phase 3
   residual risk stays: in permanent `everyone`, any device repeating the FE2C beacon keeps the
   window open.

### 3C-3: the laptop proposes a Wi-Fi LAN upgrade (daemon)
1. **When.** A session we accepted (inbound), whose transport is Bluetooth, after the user accepted
   or trust auto-accepted (never before: no listener, no frame), whose peer's
   `ConnectionRequest.mediums` contains `WIFI_LAN`, with at least 1 MiB still to receive, and with at
   least one eligible address: the IPv4 addresses of the laptop's active Wi-Fi and Ethernet interfaces,
   chosen with **S3's interface filter** (no VPN, container or bridge interfaces; reuse it, don't
   write a second one), at most 4. IPv4 only in 3C.
2. **Offer.** One TCP listener per address, bound to that address, port chosen by the kernel. Send
   `UPGRADE_PATH_AVAILABLE` (facts above) with every address as a candidate.
3. **Accept.** Within 15 s of the offer: take a connection only if its remote address is inside the
   subnet of the interface it arrived on; read one plaintext frame within 5 s; it must be
   `CLIENT_INTRODUCTION` with `endpoint_id` equal to the peer's id from its `ConnectionRequest` and
   `supports_disabling_encryption` false; else close that socket and keep listening (at most 4
   sockets per offer). On a match: close the listeners, write `CLIENT_INTRODUCTION_ACK`, and run 4A's
   handoff with the roles of steps 5-7 unchanged. The new socket belongs to the session that made the
   offer: it never passes `IncomingLimit` and takes no slot (S2).
4. **Failure.** `UPGRADE_FAILURE` from the peer, 15 s without a valid introduction, or a listener
   error: close the listeners, stay on Bluetooth, nothing is lost. Retry 10 s after the first failure
   and 30 s after the second (the phone may have joined Wi-Fi meanwhile), at most 3 offers per
   session, each only while rule 1 still holds. After a successful switch, no further offer.
5. **Crossing offers.** While our offer is open, a peer `UPGRADE_PATH_AVAILABLE` gets
   `UPGRADE_FAILURE` (4A rule 8); S3's remembered pre-consent offer is handled first and, if it
   switches the session, we propose nothing.
6. `Medium` becomes `wifi-lan` on the switch (4A's property). Log lines: `quick share: upgrade
   proposed WIFI_LAN`, `quick share: upgrade result WIFI_LAN ok | refused | timeout`; never addresses
   or ports. Also log, once per inbound Bluetooth session, the peer's medium names and the names of the
   `medium_role` flags it set (the Pixel check reads them for the follow-ups below).
7. **Security.** The offer reveals the laptop's LAN addresses and one port to a peer the user just
   accepted. A LAN host that learned the peer's 4-character endpoint id (it crosses Bluetooth in the
   clear before UKEY2) can win the introduction and stall that one transfer; it cannot read or forge
   frames (same session keys, counters continue). The reference has the same property.

### 3C-4: hotspot on an idle Wi-Fi card (daemon), on by default (Rev 2)
1. **Switch.** On by default since Rev 2 (2026-11-20, after the first real Pixel transfer upgraded:
   30 MB in ~4 s, phone on mobile data, laptop Wi-Fi on but disconnected). `ANDROMEDA_CONNECT_HOTSPOT=0`
   in connectd's environment turns it off (developer kill switch; any other value or unset = on).
   No settings key or prefs row: it only acts when the Wi-Fi card is idle, so it never costs the user
   a connection.
2. **When.** As 3C-3 rule 1, except: the peer lists `WIFI_HOTSPOT`; at least 8 MiB still to receive;
   there was no eligible LAN address, or the first LAN offer failed; NetworkManager has a Wi-Fi device
   in state `DISCONNECTED` (not unavailable, not connecting, not connected: never turn Wi-Fi on, never
   replace a connection) whose `WirelessCapabilities` include AP; `GetPermissions` says `yes` for
   `org.freedesktop.NetworkManager.wifi.share.protected`; no other session holds the hotspot (one at
   a time in the daemon). Tried once per session.
   If eligible, the hotspot takes priority over the opt-in Rev 2 Wi-Fi Direct request.
   **Firewall (Rev 1, 2026-11-20).** If firewalld owns `org.fedoraproject.FirewallD1` on the system
   bus, its zone list (`zone.getZones`, polkit `FirewallD1.info`, no password) must contain
   `andromeda-quickshare`, else log `hotspot: no firewall zone` and stay on Bluetooth. No firewalld:
   no zone needed. Reason: without an explicit zone NetworkManager puts a shared profile in Fedora's
   `nm-shared` zone, which rejects every input port but DHCP, DNS, ICMP and ssh, so the phone joins,
   gets a lease and can't reach our listener. Runtime firewalld changes need an admin password, so
   connectd never makes any.
3. **Host.** `AddAndActivateConnection2` on that device: `802-11-wireless {ssid = 12 random
   characters [A-Za-z0-9], mode = "ap", band = "bg"}`, `802-11-wireless-security {key-mgmt =
   "wpa-psk", proto = ["rsn"], pairwise = ["ccmp"], psk = 20 random characters}`, `ipv4.method =
   "shared"`, `ipv6.method = "ignore"`, `connection.autoconnect = false`, `connection.zone =
   "andromeda-quickshare"` when firewalld runs (NetworkManager applies it as root), options `{persist:
   "volatile", bind-activation: "dbus-client"}` so NetworkManager removes it if connectd dies. Wait
   (signals, ≤ 15 s) for ACTIVATED with an IPv4 address; read the address and the access point's
   frequency from NetworkManager, never assume them. 2.4 GHz only: whether a 5 GHz access point
   may start depends on the card and the regulatory domain.
4. **Offer.** A TCP listener bound to that address; `UPGRADE_PATH_AVAILABLE` with `medium =
   WIFI_HOTSPOT` and the credentials. Accept as 3C-3 rule 3, with 30 s for the introduction (the
   phone has to join and get a lease).
5. **Cleanup on every path** (transfer end, failure, cancel, timeout, daemon stop): close the
   listener, `DeactivateConnection`; the volatile profile is gone. A failure before the switch leaves
   the transfer on Bluetooth. The user picking a Wi-Fi network meanwhile ends the hotspot; after the
   switch that is a session error like any lost link. **The switch is the moment our
   `CLIENT_INTRODUCTION_ACK` write completes** (the peer may commit to the new socket from then on):
   losing the hotspot before that write keeps Bluetooth, after it fails the session cleanly.
   A LAN listener that fails to bind on the first 3C-3 attempt counts as the first LAN offer failing,
   so the hotspot need not wait for the LAN retry.
6. `Medium` becomes `wifi-hotspot`. Logs name the stage only (`hotspot: not authorized | no idle wifi
   | no firewall zone | activation failed | no client | ok`); never the SSID, password, address or
   frequency.
7. Side effects to accept: `shared` gives the phone a route through the laptop for the transfer's
   duration, and GNOME shows its hotspot indicator. While the hotspot is up the phone can reach the
   laptop's TCP ports 1025-65535, the same opening `FedoraWorkstation` gives the user's own Wi-Fi.
8. **The zone (Rev 1).** `data/firewalld/andromeda-quickshare.xml` is Fedora's `nm-shared` zone
   (target `ACCEPT`, lowest-priority reject rule, ICMP/ICMPv6, `dhcp`, `dns`) without `ssh` and with
   `<port protocol="tcp" port="1025-65535"/>`. Meson installs it to
   `<prefix>/lib/firewalld/zones/` when connect is built. Developer install (one time, printed by
   `tools/install-connect.sh` while firewalld's zone list lacks it; polkit asks for the password in a dialog,
   so it also works without a terminal): `firewall-cmd --permanent
   --new-zone-from-file=data/firewalld/andromeda-quickshare.xml --name=andromeda-quickshare &&
   firewall-cmd --permanent --zone=andromeda-quickshare --remove-forward && firewall-cmd --reload`
   (the `--remove-forward` step since 2026-11-21: see "Zone install fix" under the N2/N3 audit fixes).
9. **Known race, accepted.** NetworkManager has no "activate only if still disconnected" call, so a
   network the user picks in the milliseconds between our `DISCONNECTED` re-check and
   `AddAndActivateConnection2` can be superseded. The precondition already means the user is not on
   Wi-Fi; picking one afterwards ends the hotspot (item 5).

### 3C-5: find receivers over BLE when sending (daemon)
3C-5 and 3C-6 merge together (a listed target must be reachable), after 3C-6's check.
1. While 2B's `StartDiscovery` runs and an adapter is powered, run an LE scan on its own BlueZ
   connection: `SetDiscoveryFilter({Transport: "le", DuplicateData: true})` + `StartDiscovery`. No
   `UUIDs` entry: the unfiltered LE scan is the form verified to deliver the Pixel's FEF3 service data
   (2026-11-19); a `UUIDs: [fef3]` filter is untested and may be tried in the Real check to cut D-Bus
   traffic. The scan runs only while the send panel is looking. It **replaces** 3B's `bredr`
   inquiry (`classic_discovery.rs` goes away); 2A-2's scan is untouched.
2. For each `Device1` whose `ServiceData` has the FEF3 key: `ble::decode`; skip our own endpoint id;
   decode the endpoint info as mDNS results are. Named, with an address → a target (endpoint id, name,
   type) exactly like an mDNS result; the D-Bus discovery signals keep their shape. Visibility bit set
   and no name → counted in `HiddenNearby` by endpoint id. No address, or the 23-character header →
   ignored.
3. One target per endpoint id however many LE addresses carried it (they rotate). Found on LAN and
   BLE: one target, LAN wins while both are present. A BLE target goes away when every `Device1`
   that carried it is removed or stops decoding, and when discovery stops.
4. The Classic address stays inside the daemon (not on D-Bus, not in logs).

### 3C-6: connect to a BLE-found receiver (daemon)
**Check first (Claude, before the brief):** with the Pixel in receive mode (Everyone), an
unprivileged script opens L2CAP PSM 1 to the address from its FEF3 advertisement, finds the RFCOMM
channel for the Quick Share UUID and connects. If the Pixel has no such record, 3C-5/3C-6 are not
built and sending without a shared network waits for LE L2CAP.
1. The user unit's `RestrictAddressFamilies` gains `AF_BLUETOOTH`.
2. **Channel lookup.** `AF_BLUETOOTH`/`SOCK_SEQPACKET`/`BTPROTO_L2CAP` to PSM `0x0001`; one SDP
   `ServiceSearchAttributeRequest` (pattern: the 128-bit UUID; attribute `0x0004`; maximum 1024
   bytes); parse the RFCOMM channel (1..30) from the protocol descriptor list. The parser is pure,
   bounded (1024 bytes, depth 8, at most 4 continuation rounds) and unit-tested.
3. **Stream.** `SOCK_STREAM`/`BTPROTO_RFCOMM`, `BT_SECURITY` = low (no pairing, as 3A/3B), bound to
   the scanning adapter's address, non-blocking connect, wrapped in the existing `rfcomm::Stream` and
   handed to `outbound.rs`. One deadline for lookup + connect: 3B's 20 s; errors → 2B's `failed`
   with "Couldn't connect over Bluetooth". Never `Pair`, never set `Trusted`.
4. Cancel = drop the sockets. 3B's `ConnectProfile` path, its send leases and tombstones
   (`classic_send.rs`, Round 10) are removed in this commit, with their fake-BlueZ cases; the profile
   registration is then needed only while receiving.
5. As a sender we stay the upgrade **responder** (4A/4B unchanged, S3 unchanged).

#### 3C-5/3C-6 check result (2026-11-21, Claude) and go
Real sends to the Pixel found it only while it answered the Classic inquiry: in receive mode its log flips between
`Start advertising with mode FOREGROUND … bt advertising true` (01:39, found) and `… bt advertising false` (02:24,
"I can't find my phone"), while its FEF3 BLE advertisements continue. The 3C-6 check ran at 02:30 against the Pixel in
Everyone receive mode (unprivileged script, `connect-phase2/send-check-3c6.py`): the unfiltered LE scan
(`Transport: le`, `DuplicateData: true`) delivered the 131-byte FEF3 advertisement with the name and the embedded
BR/EDR address within the first second; SDP over L2CAP PSM 1 returned RFCOMM channel 14 for the Quick Share UUID;
an `RFCOMM` connect at `BT_SECURITY` low, no pairing, succeeded in 0.8 s. (An LE CoC connect to the advertised PSM
timed out; not needed.) **3C-5 and 3C-6 are built as written above**, one commit, with these clarifications:
1. The FEF3 advertisements arrive in several sizes (6, 10, 23, 27, 92, 131 bytes); only a full regular advertisement
   with a name and an address makes a target; the 23-byte header and fast/short forms are ignored as item 2 says.
2. After an upgrade or a failed connect the target stays listed while its advertisements continue.
3. Tests: fake BlueZ gains LE `Device1` objects with FEF3 `ServiceData` (the Pixel's 131-byte capture shape from
   ble-facts A, synthetic bytes) and an L2CAP PSM 1 SDP responder + RFCOMM listener on a socketpair-backed stand-in
   (or whatever the existing fake RFCOMM relay supports); connect-test covers BLE discovery → send → bytes match, the
   SDP parser bounds, connect failure, cancel, and the Rev 8 Direct send now starting from a BLE-found target.
4. Real check: Pixel on mobile data in Everyone receive mode while its log says `bt advertising false`; the laptop
   lists it within ~2 s, sends, and the Rev 8 Direct upgrade completes.

### 3C-7: the Wi-Fi-only notice (extension)
1. `lib/quickShareService.js` reads `BluetoothSupport` into its state; `lib/quickShare.js` maps it:
   - `no-le`: "This computer's Bluetooth doesn't support Bluetooth Low Energy. Quick Share works over
     Wi-Fi only." (the user's text)
   - `no-extended`: "This computer's Bluetooth is too old for Quick Share. Quick Share works over
     Wi-Fi only."
   - `none`: "This computer has no Bluetooth. Quick Share works over Wi-Fi only."
   - `off`: "Bluetooth is off. Quick Share works over Wi-Fi only."
   - `ok`, `""`, an older connectd without the property: nothing.
2. **Quick Share page** (Quick Settings): a second label under the visibility helper text, inside
   the card, same style as the helper (centered, wraps, never ellipsized), 8 dp above it; hidden when
   there is no text. Its height comes from the label (Large Text grows the card).
3. **Preferences**, Quick Share expander: the same sentence as the subtitle of **Find nearby sharing
   devices with Bluetooth**, and that row insensitive, for `no-le`, `no-extended` and `none` (not
   `off`). `ok` subtitle becomes "Lets nearby phones find this computer and tells you when one is
   sharing". `prefs.js` reads the property over Gio D-Bus (no St/Shell imports), follows
   PropertiesChanged while the page is mapped (`map` signal, not `notify::mapped`), and shows today's
   subtitle when connectd isn't running.
4. **Send panel hint** (ships with 3C-6, not before): with `ok`, "Make sure the other device is
   nearby and has Quick Share open and visible to everyone."; otherwise today's same-network text.

### 3C-8: top bar chip and panel for incoming transfers (extension)
No new mockup: the chip and the panel shell are 2C Rev 2's (board `QuickShareSendB`).
1. **Shared parts.** Move the chip and the panel shell (placement, fill, shadow, outside-press
   filter, Escape, focus in and back) out of `QuickSharePanel` into one shared base that the send
   panel and the new receive panel both use; the send panel's behavior and tests don't change.
2. **Chip.** Status-area role `andromeda-quick-share-receive`, placed just before the send chip's
   position (before Quick Settings). It exists while at least one incoming transfer is `transferring`
   (after Accept, or at once for a trusted phone) and goes away when the last one ends. Not during
   the ask: the card already holds the screen then, and under Do Not Disturb a stranger's offer
   must not add anything to the bar.
3. **Chip label:** "Receiving <pct>%" (done/total over all active incoming transfers, whole
   percent). The send chip likewise reads "Sending <pct>%" while its transfer is `transferring`,
   "Quick Share" otherwise. `font-feature-settings: "tnum"`; the pill's width is held by an
   invisible twin label with the text "Receiving 100%" / "Sending 100%" in the same style, so the
   bar doesn't shift with each percent and Large Text still sizes it. The label changes only when the
   whole percent changes (driven by `TransferChanged`; no timer). Accessible name "Quick Share,
   receiving, <pct> percent".
4. **Receive panel** (the chip toggles it; a press outside or Escape hides it; hiding never cancels).
   One block per active incoming transfer, 12 dp apart, each:
   - header: the 48 dp file tile (type glyph, or the stacked tiles + count badge; no thumbnail while
     receiving), "Quick Share" 16 px medium over "<name> · <size>" / "<N> files · <size>" (middle
     ellipsis so the size stays);
   - status line 13 px secondary: "Receiving from <Device>… <pct>%";
   - the send panel's progress bar;
   - 13 px secondary: `quickShareTimeLeft` and the link, joined by " · ": "Bluetooth" for `Medium`
     `bluetooth`, "Wi-Fi" for `wifi-lan`, `wifi-hotspot` and `wifi-direct` (the service reads the
     Transfer object's `Medium` and follows its PropertiesChanged);
   - **Cancel** at the right (tonal `chip` fill, 40 dp pill), calling the existing cancel. No Close
     button in the header.
5. **Ending.** When a transfer ends its block goes; with none left the panel and the chip go. The
   result is 2C Rev 1's card (received, failed, canceled by the phone) exactly as today, panel open or
   not. The receive card itself is unchanged and stays in the message list during the transfer.
6. Opening one Quick Share panel hides the other. The overview opening, a monitor change, the
   feature turning off and disable() remove the chip and the panel. After the overview or a monitor
   change, transfers go on and the card remains; turning the Quick Share feature off keeps 2A's
   rule (the daemon stops the feature, cancels its transfers and the cards close). User mode only,
   as the feature.
7. Display scale and Large Text: every size above is CSS; nothing sized from `notify::width` or an
   allocation; positions rounded to whole px (2C Rev 2's placement code, shared).

#### 3C-8 Rev 1 (2026-11-20): the chip slides in and out
User, after canceling a receive: "the chip should go away, and the other icons should slide back into
position gracefully". Nested check at 1.667: on cancel the chip vanished in one frame and every icon to its
left jumped 155 px right in the next; the notification bell's attention pill (an `IconChip` overlay in
`uiGroup`, placed once when it starts) rang for the "canceled" card at the bell's old place and the bell
moved out from under it, so pill and icons overlapped.
1. **Leaving** (send and receive chips, the shared base): the status-area entry is released at once (the
   role can be added again during the animation), the chip stops taking input, its content fades out over
   100 ms (linear), and its container's width eases from its current width to 0 over 250 ms (`STANDARD`
   easing, `lib/motion.js`), clipped to its allocation; then it is destroyed. Icons to its left slide
   right with it; nothing else moves.
2. **Arriving:** the reverse: the container grows from 0 to its natural width over 250 ms (`STANDARD`),
   then the content fades in over 100 ms. The width target is read once from the container's preferred
   width when the animation starts (never from `notify::width`/allocation); a label change during the
   grow (percent) just retargets the end width on the next ease. Afterwards the fixed width is released
   (`width = -1`) so Large Text and percent changes size it normally.
3. **No animation** (instant, today's behavior) when animations are off (`St.Settings.enable_animations`,
   reduced motion), the panel is hidden or unmapped, the screen is locked, or on disable()/feature off and
   monitor changes (destroy at once). Overview opening keeps 3C-8 item 6 but may use the leave animation.
4. **`IconChip` follows its button** while not idle: when the button's stage position changes (watch the
   button's and `Main.panel._rightBox`'s `notify::allocation`, and re-place in a `Meta.LaterType.BEFORE_REDRAW`
   later, never inside the handler), the pill and icon move with it, rounded to whole px. This fixes the
   bell pill (and the clipboard / Tote pills) during any status-area shift, not only this one.
5. Display scale: durations only; widths come from preferred sizes, so 1, 1.667, 2 and Large Text hold.

#### 3C-8 Rev 2 (2026-11-20): the chip asks; no Quick Share banners
User, after the first real Wi-Fi Direct receive and a nested replay of it (screenshots of the "Video received"
banner next to the receive panel): "the styling is completely different from the notification and the chip.
Ideally, there should be no notification, and instead, the chip pops up automatically asking if you want to accept
the file transfer", and "there's no squiggle with the chip's notification". Decisions (user, 2026-11-20): panel
opens by itself **without taking the keyboard**; the finished result lives in the **chip plus a quiet history
entry**; under Do Not Disturb or fullscreen **the chip appears but nothing pops up**; Quick Share uses **the
notification card's look**. This Rev replaces 3C-8 items 2, 4 and 5 for incoming transfers; the send chip and
send panel keep their behavior (except item 6 below).

1. **Chip life.** The receive chip now exists from the **offer** (an untrusted `incoming` waiting for an
   answer) through `transferring`, and for the **result** (item 5). Label: "Quick Share" while only asks are
   pending; "Receiving <pct>%" while any transfer is transferring (3C-8 item 3, unchanged); "Received" /
   "Didn't receive" for the result. The width twin covers the widest of these strings. 3C-8 Rev 1's slide
   in/out applies at every appearance and departure.
2. **No banners.** Quick Share incoming transfers post **no notification** while asking or receiving (the
   2C Rev 1 offer and receiving cards are no longer shown, in banner or list). Only the result goes to the
   message list, **acknowledged** (no banner, no sound, no critical urgency), as the 2C Rev 1 received / failed /
   canceled-by-phone card exactly as today; the bell's unread dot behaves as for any new list entry. Sending
   (2C Rev 2) is unchanged. The "Nearby sharing" notification is out of scope.
3. **The panel opens itself for an ask, without the keyboard.** On an untrusted offer, if Do Not Disturb is off
   (banners allowed), no fullscreen window is on the primary monitor, the overview and lock screen are not up, and
   no other popup/modal holds a grab, the receive panel opens **unfocused**: no grab, no key focus, no
   `pushModal`; the focused app keeps keyboard input and the pointer still reaches windows. It stays open
   until the user answers, the offer ends, or the user clicks the chip. Clicking the chip (or the panel) turns it
   into the normal focused panel (3C-8: grab, Escape, outside press hides, focus in and back). Otherwise (DND,
   fullscreen, overview, locked, another grab) only the chip appears, pulsing once (the 3C-8 Rev 1 arrival); the
   panel opens on click. If the blocker clears while an ask is still pending (overview closes, unlock), the panel
   opens unfocused then. A trusted phone's transfer (no ask) never opens the panel by itself.
4. **Panel blocks** (one per incoming transfer, 12 dp apart, newest first) use **the 2C Rev 1 card look**
   (board QuickShareCards): the card fill, radius and padding of a notification card, the 40 dp icon circle with
   the Quick Share glyph, "Quick Share · now" source line, title 15 px semibold, body 13 px secondary, the 56 dp
   file tile at the right, the card's action buttons. Build them from the **same code** as the 2C Rev 1 cards
   (factor the Quick Share card content out of `features/notifications.js` into a shared builder used by both the
   message-list card and the panel), not a lookalike; the panel's own box keeps 3C-8's placement and shadow but
   takes the card fill. Per state:
   - **Ask:** title "<Device> wants to share", body "<name> · <size>" / "<N> files · <size>", the code chip with the
     PIN ("Matches your phone?" for one file), buttons **Decline** and **Accept** (accent), calling the existing
     answer path.
   - **Receiving:** title "Receiving from <Device>", body "<name> · <size>", **the spec 29 / 2C Rev 1 squiggle**
     (same `drawSquiggle`, geometry and motion as the receiving card) with "<pct>% · <time left> · <link>" under
     it (link: "Bluetooth" / "Wi-Fi", 3C-8 item 4), button **Cancel**.
   - **Result:** the 2C Rev 1 received / failed card content (title "Video received" etc., thumbnail for one
     image/video, **Open** and **Show in Files** / the failure text), no Cancel.
5. **Result and leaving.** When the last transfer ends, the chip shows the result label and the panel (if open)
   shows the result block. The chip leaves (3C-8 Rev 1 slide) **10 s** after the result, or 10 s after the panel
   last closed if it was open then, or at once when an action (Open / Show in Files) runs. Several results stack
   in the panel until the chip leaves. A canceled-by-us transfer leaves no result block (the chip leaves as in
   3C-8 Rev 1).
6. **Squiggle in the send panel too.** For one look across Quick Share, the send panel's flat progress bar
   becomes the same squiggle (geometry, motion and color as the receiving card); its text lines are unchanged.
7. **Unchanged:** opening one Quick Share panel hides the other; overview / monitor change / feature off /
   disable() remove chip and panel at once (3C-8 item 6), pending asks stay answerable from the chip after the
   overview closes; user mode only; every size in CSS, nothing sized from `notify::width`/allocation, positions
   rounded (AGENTS.md display scale, 1 / 1.667 / 2, Large Text). Accessible name of the chip during an ask:
   "Quick Share, <Device> wants to share". The unfocused panel is announced through the chip's accessible state,
   not by stealing focus.
7a. **Review decisions (Claude, user away, recommended options; 2026-11-20):**
   - Fullscreen: the chip stays in the top bar (Shell hides it with the bar); nothing Quick Share paints over a
     fullscreen window (AGENTS.md fullscreen guard). An unfocused panel that is open when the primary monitor goes
     fullscreen hides and opens again unfocused when fullscreen ends, if the ask is still pending.
   - The ask keeps 2F item 4's **Always accept** for a `linked` phone (Decline · Always accept · Accept), same
     handler as before.
   - Lock: nothing shows while locked (unchanged). At unlock, the chip comes back for transfers still receiving
     (panel closed) and for pending asks (panel unfocused, item 3). A result that ended while locked only adds its
     acknowledged list entry; no result chip pops at unlock.
   - The squiggle keeps the progress bar's accessible value (an `St.GenericAccessible` with `Atk.Value`, current value
     and range, `notify::accessible-value` on change).
8. **Tests:** update `tools/probe/quickShare.js` (receive probe: no notification during ask/receiving; the panel
   opens unfocused on an offer and the focused window keeps key focus; DND / fullscreen give chip only; result
   card acknowledged in the list; chip leaves after 10 s; squiggle present in both panels) and the unit tests
   that assert the old cards. Nested check with the replay helper at 1.667: screenshots of ask, receiving
   (Bluetooth then Wi-Fi), result, side by side with a message-list card.

#### 3C-8 Rev 3 (2026-11-20): top-bar menu motion, a dismiss button, the list's clipped dismiss button
User, after the first real use of Rev 2 (18:39 Pixel receive): "There's no animation when clicking on the chip,
should use the same animation as all of the top bar icons. Also, add a dismiss button to the card, which will
close out the chip. Also, the close button on the notification tray cards are broken" (screenshot: the round
dismiss button cut off at the card's top-right corner in the message list, dark theme). User away, recommended
options (Claude, 2026-11-20).
1. **Motion.** Both Quick Share panels (send and receive, the shared base) open and close with the stock popup
   transition the other top-bar menus use, exactly as Phone Link's panel (spec 39, `features/phone/panel.js`
   `_motion()`): open = fade 0→255 while scaling 0.96→1 from the bar edge (pivot on the anchored edge),
   `POPUP_ANIMATION_TIME`, `EASE_OUT_QUAD`; close = the reverse, then hide; reduced motion = fade only; animations
   off = instant. Applies to the unfocused ask opening (item 3 of Rev 2) and to a focused open from the chip.
   Opening one Quick Share panel while the other is open hides the other at once (no crossfade). The chip's own
   slide (3C-8 Rev 1) is unchanged. No sizing from allocation; the pivot comes from the anchor, as Phone Link does.
2. **Dismiss button on result cards.** A result block (received / didn't receive) shows the same round dismiss
   button as notification cards (`andromeda-notification-dismiss`, `window-close-symbolic`, accessible name
   "Dismiss"), at the card's top-right inside the card padding, always visible in the panel (not hover-only).
   Activating it removes that result (and its 10 s timer); when no transfers or results remain the chip leaves at
   once (3C-8 Rev 1 slide) and the panel closes with item 1's motion. The quiet history entry stays. Ask and
   receiving blocks keep Decline / Cancel and get no dismiss button (Decision: a second "close" next to Decline or
   Cancel would be ambiguous).
3. **Message-list dismiss button (bug, 03 Rev).** In the notification list (calendar drawer), the hover dismiss
   button is clipped at the card's top-right corner (it is meant to sit fully inside or as on the banner). Make it
   fully visible and hit-testable in the list at 1 / 1.667 / 2 and with Large Text, in light and dark, for single
   cards, grouped stacks and expanded groups, without changing the banner's placement; fix the root cause (clip
   or allocation/offset), not a per-scale nudge. Keyboard focus still shows it.
4. **Tests:** probe quick-share: the panel's open/close eases (opacity/scale mid-animation), reduced motion = fade
   only, result dismiss removes the chip at once; probe or nested shot of a message-list card on hover in light and
   dark with the dismiss button's box inside the card's visible clip (log boxes).

#### 3C-8 Rev 4 (2026-11-21): banner dismiss button, no focus ring on a pointer open, the chip slides in
User, after the first real look at Rev 3 (00:12 Pixel receive, dark theme, screenshot of the "Video received" result):
"Lets fix the styling of this notification, like the close button. Similar to how the chip goes away, there should
be the same animation of the chip coming into view." In the screenshot the dismiss button is the banner's light
circle squeezed inside the card between the card edge and the file tile, and "Show in Files" wears the thick
`StButton:focus` ring although the panel was opened with the pointer. User chose "like the banners" for the button.
1. **Dismiss button = the banner's.** The result card's dismiss button is placed exactly as on a notification banner
   (`features/notifications.js` `_syncDismissButton`: the same `notificationDismissButton`, the same overlay position
   straddling the card's top-right corner, the same size and colors in light and dark), replacing Rev 3 item 2's
   "inside the card padding, always visible". It shows while the pointer is over the card (`track_hover`/`hover`,
   not `has-pointer`) or keyboard focus is inside the card, as on banners; the file tile and the header keep their
   normal positions (drop the Rev 3 margins that made room for it). Touch: a tap on the card shows it, as banners
   do. Activating it does what Rev 3 item 2 says. It must not be cropped by the panel's offscreen redirect, clip or
   scroll view at 1 / 1.667 / 2 and with Large Text, and it stays hit-testable (queue a relayout when it shows).
   Ask and receiving blocks still get no dismiss button.
2. **No focus ring on a pointer open.** Opening a Quick Share panel (send or receive) with the pointer or touch, or
   the unfocused auto-open, shows no focus ring on any control: key focus goes to the panel actor itself (it is
   `can_focus`), and Tab / arrow keys then move into the controls with the ring as now. Opening from the keyboard
   (Enter/Space on the focused chip, or a keybinding) keeps today's behavior: the first control gets focus and the
   ring. Escape and the return of focus on close are unchanged.
3. **The chip slides in.** A new chip arrives with the mirror of its leave (3C-8 Rev 1): width eases 0 → natural
   in 250 ms on the STANDARD curve with the bin clipping, then the 100 ms fade in, exactly the code path
   `_chipArrivalPending` / `_growChip` already has. Real use shows no arrival animation (the chip just appears), while
   the leave plays: find why the arrival path doesn't run or isn't visible on a real receive (both the ask that
   auto-opens the panel and a send), for example `canAnimateChip()` false at that moment, the first `_setChipLabel`
   running before the chip is mapped or allocated, or the panel's open/pushModal relayout landing the chip at its full
   width first. Fix the root cause so it plays whenever the leave would. Reduced motion / animations off / locked /
   hidden bar = instant, as the leave.
4. **Tests.** probe quick-share: (a) result dismiss button box straddles the card's top-right corner like a banner's,
   hidden without hover/focus, visible on hover, inside the stage and not cropped (log boxes) at 1.667 and 2;
   (b) after a pointer open `global.stage.key_focus` is the panel actor and no button has `:focus`; after a keyboard
   open the first control has focus; (c) a new chip's container width mid-arrival is strictly between 0 and its
   natural width and its opacity reaches 255, for the receive ask path and the send path. Screenshots of the
   result card with the button shown, light and dark.

#### 3C-8 Rev 6 (2026-11-28): the receive panel loses its doubled padding
User, 2026-11-28 (screenshot of a trusted-device ask): "the notification card needs to be fixed, there's so much
padding all the way around. Same with when someone does quick share and andromeda asks for a code." Two causes:
the panel's 16 dp padding sat around a card of the same color that has the banner's own 14/16 dp padding (about
32 dp on every side), and `overlay_scrollbars = false` made St's ScrollView measure the content's height for its
width minus a scrollbar that wasn't shown, so a title that fits on one line was measured as two and the card kept
an empty line (18 dp) below the buttons.
1. The receive panel has no padding; the card fills it with the panel's 36 dp radius, so the content sits where a
   notification banner's does (14 dp above the text and below the buttons, 16 dp at the sides; the dismiss button
   overhangs the corner as on banners). Width stays 376 dp, so the text column gains 32 dp.
2. The body scroll uses overlay scrollbars like the send panel; the card is measured at the width it gets.
Rev 5 is the 6 dp status-line gap (commit 52e530ba), which had no heading.

#### 3C-8 Rev 7 (2026-11-30): more room between the squiggle and the status line
User, 2026-11-30: "when a phone is sending a file over to swoop share, the ETA and connection status is too
close to the squiggle, causing some graphical artifacts. Fix this".
1. The receive card's status line sits 12 dp below the squiggle's 16 dp box (Rev 5: 6).
   CSS only (`.andromeda-notification-progress-label`), so it holds at every scale and with Large Text.

#### 3C-8 Rev 8 (2026-12-13): the chip fits its text once the percentage is gone
User, 2026-12-13 (screenshot of the "Received" chip): "why is Swoop share's chip so wide?" Two causes: the receive
chip always reserved the width of "Receiving 100%" (Rev 2 item 1), about 101 dp for a 58 dp "Received"; and the label's
`x_align: START` did nothing, because `Clutter.BinLayout` centers a child that doesn't expand.
1. Both chips reserve the "Receiving 100%" / "Sending 100%" width only while a percentage shows, so the bar stays
   still from 0% to 100%. "Swoop Share", "Received" and "Didn't receive" size the chip themselves. This replaces
   Rev 2's "The width twin covers the widest of these strings".
2. The label starts right after the icon (on the icon's other side in RTL), also inside the reserved width. The
   updater chip (spec 95) has the same label layout and gets the same fix.
3. When the text of a settled chip changes its width, the container eases from its current width to the new one over
   250 ms (`STANDARD`), clipped, then releases the fixed width. Another change on the way retargets from the current
   width. The chip's opacity and input state don't change, so it stays clickable, and an overflowed chip stays as the
   overflow left it. Where Rev 1 item 3 rules out animation, or the chip isn't allocated, the width changes at once.
   An arriving chip keeps Rev 4's grow and fade.
4. Widths come from preferred sizes, so scale 1, 1.667 and 2 and Large Text hold.
5. From the review: while a chip resizes in RTL it keeps its right edge, so the icon stays in view. An item behind the
   overflow dots stays insensitive even when its owner enables it there (a share, nearby or update chip that finishes
   arriving while hidden); it gets its input back when it returns to the bar.

### 3C-10 (2026-11-21): Quick Share sounds
User, 2026-11-21: "There's no sound when quick share is complete"; Android plays one when it finds a device, when a
transfer succeeds and when it fails. This adds Quick Share to the short list of sounds Andromeda plays (spec 58
Rev 2's scope, user rule of 2026-11-14), at the user's request. The four sounds are original Andromeda OS theme
sounds, synthesized in the theme's soft bell voice and picked by the user over 15 rounds.
The theme ships in `sounds/andromeda-os/`.
Rev 2 (2026-11-28): user: "redo some of the swoop share sounds. Listen to the volume up/down sound and use that as a
base. It should be subtle and not shrill". All four are remade in `audio-volume-change`'s soft wooden-mallet voice
(a near-pure sine with a knock that is gone in ~15 ms; no bell overtones), with the same note gestures, nothing
above A5, dry, peaks at -16 dBFS (found -17), 4-6 dB under the Rev 1 bell sounds. Picked from seven takes each
(`make_quickshare_r16.py`, variation 1 of each event); the Rev 1 bell takes are in the theme's `accepted/history/`.

Rev 3 (2026-11-28): the whole Andromeda OS theme moved to the glass + air voice (spec 58 Rev 5 and Rev 6), and the
user kept all four Swoop Share sounds in it: the same notes as Rev 2, struck on frosted glass instead of the wooden
mallet, just as quiet (peaks at -16 dBFS, found -17). `quick-share-received` gains a small breath of air under its
landing chord, the theme's sign for "it arrived and it's yours". Lengths grow by 0.1 to 0.2 s because glass rings
longer. The Rev 2 mallet takes are in the theme's `accepted/history/*.before-glass-2026-11-28.oga`.

| Theme event | Plays when | Sound | Fallback |
|---|---|---|---|
| `quick-share-found` | the send panel lists a device it wasn't showing (each new target, the first one included); at most once per 1.5 s; never for the receive side, a name change or a target that reappears within 5 s | A4 then E5 (0.4 s) | none |
| `quick-share-found` (pairing) | an incoming share from a device that isn't trusted shows its Accept/Decline ask with the pairing code (Quick Share or LocalSend); once per offer, as the ask appears. Trusted offers skip the ask and stay silent. Like a notification, it stays silent on the lock screen, with banners off or over fullscreen. Added 2026-11-27 at the user's request ("no sound when it starts the pairing process with my Pixel 11"); the user chose to reuse the found sound | same | none |
| `quick-share-sent` | an outgoing transfer finishes with every file or text delivered | A4 E5 A5, the last tap softer (0.5 s) | `complete` |
| `quick-share-received` | an incoming transfer finishes and its files are saved | A4 E5 then a low A3 E4 A4 chord with a breath of air under it (0.8 s) | `complete` |
| `quick-share-failed` | a transfer in either direction ends without success for a reason the user didn't choose: the peer declined or cancelled, the connection or upgrade failed, a timeout. Never when the user cancels or declines it themselves | two damped taps on A4 (0.35 s) | `dialog-warning` |

1. **Playback:** `global.display.get_sound_player().play_from_theme(themeSound(event, fallback), <description>, null)`
   as the other hooks (`lib/soundTheme.js`); no fallback = nothing when the theme lacks the event. Once per
   transfer outcome (a transfer that reports its end twice plays once).
2. **Rules:** the Notification sounds switch (spec 58) covers all four; `org.gnome.desktop.sound event-sounds` off
   = silent. `quick-share-found` and `quick-share-sent` answer the user's own action and play in Do Not Disturb;
   `quick-share-received` and `quick-share-failed` follow notification sounds' Do Not Disturb and fullscreen rules
   (the chip already stays quiet there). User session mode only, plus `unlock-dialog` for received/failed if the
   receive path runs there.
3. **Theme:** the four files are in the Andromeda OS theme (`sounds/andromeda-os/stereo/`, bundled and installed
   like the others). Other themes fall back as above.
4. **Tests:** unit tests with a fake sound player: each event fires once on its trigger and never on the
   excluded cases (user cancel/decline, rename, reappearing target, the 1.5 s spacing, duplicate end report),
   fallbacks under a theme without the events, switch / `event-sounds` / Do Not Disturb rules. Probe quick-share:
   the found sound on a new target and the received sound on a finished receive (sound player calls logged).

### 3C-9: no Tether tile during a Quick Share link (extension)
Stock `NMBluetoothToggle` (`status/network.js`) shows a tile whenever NetworkManager has a Bluetooth
device in a shown state, and NetworkManager made one for the paired Pixel for as long as the RFCOMM
link was up (seen 2026-11-19). connectd can't stop NetworkManager doing that, so the tile is hidden.
1. In `features/quickShare.js` (user mode), while `BluetoothLinks` > 0 and for 5 s after it returns
   to 0 (one timeout, removed in disable()): an NM device of type `BT` is **hidden** if it was first
   seen during that time or up to 10 s before it began (the device can appear before `NewConnection`),
   and its state is `DISCONNECTED`. A device seen earlier (a tether the user set up) and any device
   that is activating or active is never hidden. When the time ends, nothing is hidden.
2. **How.** On `Main.panel.statusArea.quickSettings._network._btToggle` (looked up when
   `BluetoothLinks` first becomes nonzero; do nothing if any of `_btToggle`, `_client`, `_nmDevices`,
   `_syncDeviceItem`, `_shouldShowDevice` is missing): record first-seen times from the client's
   `device-added` (`connectObject`), and set an own-property `_shouldShowDevice` that returns false
   for hidden devices and otherwise calls the prototype's. Stock calls it through `this` at each
   state change, so the override is live at once; call `_syncDeviceItem(device)` for each Bluetooth
   device whenever the hidden set changes, from an idle (never inside a map/unmap).
3. **disable()** and the feature turning off: delete the own property, disconnect, remove the
   timeout, re-sync the devices. The override also falls back to the prototype's method whenever the
   feature is off (stock may still hold it).
4. Unit test with a test double that has exactly the stock members and signal names (GNOME 51
   `status/network.js`), covering: appears during a link → hidden; existed 60 s before → shown;
   activating → shown; link ends → shown after 5 s; disable() restores the method.

### Tests
- **Unit (cargo):** `ble` encode/decode vectors (the 58-byte "Andromeda BLE" value and the Pixel's
  131-byte capture from ble-facts A/F, byte for byte; name cut at a UTF-8 boundary; every rejection:
  version, fast bit, hashes, PCP, lengths, UWB overrun; the 23-character header); the capability table
  (each `BluetoothSupport` value, missing capability properties, a registration failure flipping the
  adapter); the `Connectable` save/restore machine (crash recovery, already true, Discoverable held
  by Settings, adapter without the property, legacy alias records still restored); the offer builders
  and the introduction check; LAN offer policy (before consent → nothing, peer without `WIFI_LAN`,
  below 1 MiB, the 3-offer schedule under a paused clock, crossing offers); the hotspot eligibility
  table; the SDP parser (a real response captured in the 3C-6 check, truncations, depth, continuation).
- **`tools/fake-bluez.py`:** `LEAdvertisingManager1` capability properties and a record of each
  registered advertisement's properties; `Adapter1.Connectable` rw and `AddressType`; LE `Device1`
  objects with FEF3 `ServiceData`. **`tools/fake-networkmanager.py`:** a Wi-Fi device with states and
  AP capability, `GetPermissions`, AP activation with an address, deactivation, a client that never
  joins, death of the D-Bus client.
- **`tools/connect-test.sh` (fake BlueZ/NetworkManager, phone in its own network namespace):**
  advertisement registered only inside each kind of window with the exact bytes and interval,
  unregistered at its end, re-registered on rename, never while hidden; `Connectable` lifecycle and
  restore after `kill -9`; no `Alias`/`Discoverable` write in any run; S2 over the fake RFCOMM
  path (second connection from the same Bluetooth address refused, cooldown after a decline);
  `tools/quickshare-peer` grows the **client** side of an upgrade: a Bluetooth-started receive
  switches to LAN with a file in flight (bytes match), no offer before Accept, peer answering
  `UPGRADE_FAILURE` then succeeding on the retry, wrong endpoint id / plaintext junk / a connection
  from outside the subnet refused while the real one still wins, 15 s timeout, cancel during the
  offer, declined transfer never offered; hotspot: switch off → never, success, Wi-Fi connected →
  never, permission denied, activation failed, no client, cancel, daemon killed (fake NM drops the
  profile), no credential in any log; BLE send discovery: named, hidden, own id, header-only, LAN + BLE
  merge, rotation. 3C-6 dials through a test-only `ANDROMEDA_CONNECT_QS_BT_DIAL_DIR` (a directory of
  Unix sockets named by address, served by the harness relay) because the kernel's Bluetooth
  sockets can't be faked; the SDP and socket code paths are covered by unit tests and the Real check.
- **JS:** `tools/quick-share-test.js`: every `BluetoothSupport` string and where it shows, the hint
  switch, the chip's lifetime and label for one and two transfers, trusted (no ask), hide vs Cancel,
  end with the panel open and hidden, both panels never open together; 3C-9's test.
- **Probe (UI steps only):** steps in `PROBE_MODE=quick-share` with a fake connectd: the page with
  each notice, the chip at 5%, 45% and 100%, the receive panel with one and two transfers, on
  Bluetooth and on Wi-Fi; screenshots at `PROBE_SCALE=1`, `1.6666667` (`MONITOR=2560x1600`) and `2`,
  light and dark, and `PROBE_TEXT_SCALE=1.25`. Nested check (Claude) with the reference peer.

### Real check (user, Pixel; ask first: it makes the laptop visible over Bluetooth)
Phone log: `adb shell setprop log.tag.NearbySharing VERBOSE`, the same for `NearbyConnections` and
`NearbyMediums`, `adb logcat -c`, then `adb logcat -v time > pixel.txt` during each run. Laptop:
`journalctl --user -u andromeda-connectd -f`. `connect-phase2/phase3-pixel-test.md` gets a 3C section.
1. Phone on mobile data, laptop **Everyone for 10 minutes**: the laptop appears in the share sheet
   within ~5 s and stays listed for 2 minutes (no `ReceiverLost`); `btmon` shows the extended
   advertisement at 100-150 ms. Bluetooth settings on the phone show the laptop's normal name.
2. Laptop on permanent **Everyone**: it appears a few seconds after the share sheet opens (FE2C
   sighting) and is gone 2 minutes after the sheet closes; `Connectable` is false again afterwards.
3. Both on the home Wi-Fi with mDNS blocked for the test (or the phone joining Wi-Fi mid-transfer):
   a 50 MB video starts on Bluetooth and the journal shows `upgrade proposed WIFI_LAN` → `ok` within a
   few seconds of Accept; the phone logs `MediumChanged(... connectionMedium=5 ...)`; the file matches.
4. Phone on mobile data, laptop on Wi-Fi: the transfer completes on Bluetooth, `refused`/`timeout`
   logged at most 3 times, the chip shows "Receiving N%" and the panel says Bluetooth.
5. Laptop on Ethernet or offline, Wi-Fi on but not connected (PASSED 2026-11-20 01:47 over BLE L2CAP): the
   phone joins and the transfer finishes over the hotspot (`connectionMedium=3`); the laptop's Wi-Fi
   is back to disconnected afterwards with no leftover profile (`nmcli connection`).
6. Laptop → Pixel with the phone on mobile data (Pixel receiving, Everyone): it appears in the send
   panel and a photo arrives.
7. No Tether tile at any point; the notice doesn't show on this laptop; with Bluetooth turned off
   the page says "Bluetooth is off. Quick Share works over Wi-Fi only."

Steps, one commit each: 3C-1 … 3C-9 (daemon steps in order; 3C-7 and 3C-9 need 3C-1; 3C-8 needs
no daemon step; 3C-5/3C-6 after their check). Codex review after the daemon steps and after
the extension steps, a security review of 3C-2/3C-3/3C-4/3C-6 (new listeners, `Connectable`,
`AF_BLUETOOTH`), then the Real check before merging.

### Not in 3C
- The legacy FEF3 header + GATT read (controllers without extended advertising), LE L2CAP data
  connections, FE2C-triggered instant connection.
- A hosted link while the laptop is on Wi-Fi. Two candidates, decided from the Real check's log of
  the phone's `medium_role`: asking the phone to host Wi-Fi Direct (`UPGRADE_PATH_REQUEST`, joining
  through 4B's client; role switching is off by default in the reference), or a root helper that adds
  a second interface for a same-channel access point.
- Joining the phone's hotspot when *we* send and our Wi-Fi card is idle (4B declined it only because
  it replaces a connection). IPv6 upgrade candidates.

### 3C Rev 1 (2026-11-19): fixes from the first real Pixel test
Pixel test 1 (15:41-15:53; logs `connect-phase2/pixel-logcat-3c-test1.txt`, `journal-3c-test1.txt`) and the
diagnosis (BlueZ 5.88 source; two back-to-back scans on the same air) found three faults. User, 2026-11-19:
"quick fix first, keep burst scanning".
1. **Sightings never arrive (fixes 2A-2 and 3C-2 item 5).** A BlueZ discovery filter with `UUIDs` matches
   only the advertisement's service-UUID lists, never service-data UUIDs (bluetoothd `is_filter_match`);
   the phone's FE2C beacon is 24 bytes of service data with no UUID list, so connectd's
   `{Transport: le, UUIDs: [fe2c]}` filter receives nothing (filtered: 0 FE2C in 22 s; transport-only:
   53 FE2C in 18 s). Change the filter to `{Transport: "le", DuplicateData: true}` (no `UUIDs`) and
   keep matching FE2C service data in `sharing()` (the `fc 12 8e` rule for the receive window stays).
2. **Burst scanning.** An unfiltered LE scan delivers ~80 D-Bus signals a second here, so it doesn't run
   continuously: while the scan is wanted (2A-2's gates: `quick-share` on, `BluetoothScan` on, a powered
   adapter), scan **4 s, then pause 8 s**, repeating (one `StartDiscovery`/`StopDiscovery` pair per
   burst on connectd's own discovery session; per-burst timers, no polling of state). A phone's share
   sheet beacons continuously while open, so the worst case to notice it is ~8 s. **No scan at all while
   a receive advertisement window is open** (3C-2): the laptop is already visible; in permanent
   `everyone` the bursts resume 15 s before the window would end, so a still-open share sheet extends
   it. `everyone-temporary` never needs the scan for 3C-2 (2A-2's mDNS re-announce and `NearbySharing`
   effects in other modes keep working from the bursts). Sending (3B/3C-5 discovery) is unaffected: it
   has its own discovery while the send panel looks.
3. **The fake BlueZ must apply the real rule** (`tools/fake-bluez.py`): a `UUIDs` filter matches only an
   advert's UUID lists, never service-data keys, so this can't regress unseen; add a connect-test case
   with a service-data-only FE2C beacon.
4. **Connectable stays on for the whole visible period (fixes 3C-2 item 3 timing).** A re-registration
   (window change, rename, `Release`, failed registration) currently restores `Connectable` false and
   sets it true again, so page scan drops for a moment; the phone's first page attempt timed out at
   15:43:19-24 and each timeout costs one of its three tries. Set it true when visibility first needs it
   and restore it only when visibility becomes `hidden`, Quick Share stops, the daemon stops, or 30 s after
   the last receive window closed with none reopening (grace period); re-registrations never touch it.
   Startup restore and the Discoverable deferral are unchanged.
5. **Log unregister reasons** (no addresses): `quick share: ble advert unregistered (window closed |
   visibility | rename | released | failed | stopping)`.
6. The tap failure (laptop starts SMP cross-transport key derivation as central; the phone rejects it with
   `SMP_XTRANS_DERIVE_NOT_ALLOW` and the link drops before RFCOMM; the bond the phone keeps is removed by
   the phone each time) gets its own Rev after a Pixel experiment confirms the reverse-connect workaround.

### 3C Rev 2 (2026-11-19): ask the phone to host Wi-Fi Direct
Pixel test 2 (16:59, plain Everyone, phone on mobile data): discovery and the Bluetooth link worked first try, but
the 1.7 MB photo took ~80 s because nothing upgraded: the phone's `ConnectionRequest.mediums` was `[WIFI_DIRECT,
WIFI_AWARE, WIFI_HOTSPOT, WEB_RTC, BLE_L2CAP, BLUETOOTH, BLE, NFC]` (no `WIFI_LAN`; it never joined Wi-Fi) with
`medium_role [support_wifi_direct_group_owner, support_wifi_direct_group_client]`, and the laptop can't host
Direct or a hotspot without root. User, 2026-11-19: "go ahead" with asking the phone to host. Protocol facts:
`connect-phase2/upgrade-request-facts.md` (google/nearby d531eb2 citations).
1. **Request.** On an inbound Bluetooth session, after the sharing ACCEPT (S3 consent order), when the peer's
   request listed `WIFI_DIRECT` and `medium_role.support_wifi_direct_group_owner`, no upgrade is active or done,
   no 3C-3 `WIFI_LAN` offer applies or is in flight (LAN has priority; S3's remembered offer first), at least
   1 MiB remains, and NetworkManager's P2P device is present and idle: send one encrypted `OfflineFrame`
   `BANDWIDTH_UPGRADE_NEGOTIATION` / `UPGRADE_PATH_REQUEST` (event 7) with `upgrade_path_info.medium =
   WIFI_DIRECT` and `upgrade_path_request { mediums: [WIFI_DIRECT], medium_meta_data { supports_5_ghz: <ours>,
   medium_role { support_wifi_direct_group_client: true, support_wifi_direct_group_owner: false } } }`.
   Add event 7 and the nested message to our proto. One request per session, no retries.
2. **Waiting.** Bluetooth I/O continues. The request is pending for 15 s from the write. The first
   `UPGRADE_PATH_AVAILABLE` for `WIFI_DIRECT` in that window goes to 4B's join exactly as a phone-offered
   Direct offer (same validation: device-name auth only, private IPv4 gateway on the joined subnet, port
   1024-65535, supported frequency; handoff, introduction, ACK, LAST_WRITE/SAFE_TO_CLOSE unchanged). The pending
   request clears on that offer, `UPGRADE_FAILURE`, another upgrade starting, 15 s, or the session ending; no
   reply at all (the reference ignores the request when dynamic role switching is off) just stays on Bluetooth.
3. **Gate.** This path is **on by default**: an offer that answers our own request may use 4B's join without
   `ANDROMEDA_CONNECT_WIFI_DIRECT=1`. Unsolicited Direct offers keep 4B's opt-in gate unchanged.
4. **Logs** (no names, PINs, SSIDs, passwords, addresses or ports): `quick share: upgrade requested
   WIFI_DIRECT`, `quick share: upgrade request reply <medium> (auth <device-name|ssid-password|pin|none>)
   | refused | timeout`, then 4B's existing join/result lines. `Medium` changes on commit as 4B does.
5. **Tests:** unit tests for the request bytes and the gating/priority rules; the test peer
   (`tools/quickshare-peer`) learns to answer `UPGRADE_PATH_REQUEST` with a 4B-style Direct offer (and a refusal
   and a silent case), and connect-test gains a Bluetooth receive that upgrades through the request, plus the
   refused and silent cases staying on Bluetooth with the file intact.
6. **Real check:** the Pixel on mobile data sends a 10-20 MB file to plain Everyone; read the reply line. If the
   phone ignores the request, record it here and fall back to the deferred root-helper option.

### 3C Wi-Fi Direct paused (2026-11-19; superseded by Rev 5)
Two Codex security reviews of Rev 3 (`connect-phase2/review-3c-rev3-security*.txt`) found that joining the
phone's group as a station in the host network namespace can't be made safe with NetworkManager settings alone
(the DHCP address lands in the host's `local` table before validation, filtering depends on firewalld, host
advertisements can leak, and each fix exposed new edge cases); the robust design is a dedicated network namespace
run by a larger root helper. User, 2026-11-19: "Lets do 1 but shelf the 2nd approach for now" =
- **Rev 3 is shelved, unmerged**, on branches `3c-rev3-direct-join` (e08745ed) and `3c-rev3-qs-hide` (184abc2a).
- **The network-namespace design is shelved** for a later project.
- **Rev 2's request goes behind the 4B opt-in**: `UPGRADE_PATH_REQUEST` is sent only with
  `ANDROMEDA_CONNECT_WIFI_DIRECT=1` (4B's switch), because without a working join it only makes the phone host a
  group for nothing and leaves a stray P2P interface after the failed NM join.
- **Next: Rev 4, BLE L2CAP receive** (fixes the intermittent BR/EDR tap failure, no root, faster than RFCOMM).
- Phone-to-laptop with no shared network stays on Bluetooth; with a shared network, 3C-3's LAN upgrade applies.

### 3C Rev 4 (2026-11-19): receive over BLE L2CAP (no BR/EDR link, no pairing)
The intermittent tap failure (the laptop takes central role on the phone's BR/EDR link and starts SMP
cross-transport key derivation, which the phone rejects) can't be fixed narrowly on the laptop. Experiment
2026-11-19 20:17 (`connect-phase2/l2cap_probe.py`, `l2cap1.log`, `l2cap2.log`, `pixel-logcat-l2cap*.txt`;
research `connect-phase2/ble-l2cap-facts.md`): with the FEF3 advert carrying a PSM and a zeroed Classic MAC, the
Pixel connected an **unencrypted LE credit-based channel** (`isSecured false`, no SMP) to the laptop's PSM over
mediums `[BLE]` within 1 s of the tap.
1. **Listener.** While a receive window is open (3C-2's rules) and `BluetoothSupport` is `ok`: an
   `AF_BLUETOOTH / SOCK_SEQPACKET / BTPROTO_L2CAP` socket bound to the advertising adapter's LE public address
   with PSM 0 and CID 0 (the kernel picks a dynamic LE PSM 0x0080-0x00FF unprivileged), `BT_SECURITY_LOW`,
   `listen`; read the PSM with `getsockname`. Closed when the window closes / visibility hidden / feature off /
   adapter gone / shutdown. connectd's unit adds `AF_BLUETOOTH` to `RestrictAddressFamilies` (nothing else changes).
2. **Advert.** Append `01 | u16be(PSM)` after the token in the FEF3 value (outer extra-field mask 0x01; 3C-1's
   name budget shrinks by 3 bytes) and **zero the 6-byte Classic MAC**, so the phone uses BLE L2CAP and never dials
   BR/EDR. If the listener can't be bound, advertise as 3C-2 does (MAC, no PSM) and log
   `quick share: l2cap unavailable (<fixed reason>)` once. 3A's RFCOMM profile stays registered (other senders).
3. **Wire format (observed).** Nearby frames a byte stream over CoC SDUs (MTU 672 seen; read whole SDUs
   with `recvmsg`, check `MSG_TRUNC`, buffer across SDUs; split writes at the send MTU). Every message is
   `u32be(len) | body`:
   - first message from the phone: body `03` (data-connection request); reply `00000001 17` (ready) within 1 s;
   - **control** bodies start `00 00 00` followed by a `SocketControlFrame` whose type tag is `08` (`01`
     introduction carrying the service-id hash `fc9f5e` and a 22-byte field in the capture; `02` disconnect;
     `03` packet acknowledgement);
   - **data** bodies are `fc 9f 5e | u32be(N) | N bytes`, where the N bytes are exactly one Nearby frame (the
     `OfflineFrame` / UKEY2 / encrypted frame the RFCOMM path carries after its own 4-byte length).
   A phone disconnect control frame ends the link like an RFCOMM close.

   **Verified.** Only the dialer sends an introduction (`mediums/ble.cc:949–989,1245–1263`). The listener
   replies `00 00 00 01 17` to the Pixel's `00 00 00 01 03`. Nearby's C++ layer writes just the command byte
   (`mediums/ble/ble_socket.cc:422–455`, `mediums/ble/ble_l2cap_packet.cc:253–282`). The outer `u32be` length
   comes from the Pixel capture. The probe verified it on the ready reply, and the adapter uses it for all
   outgoing messages.
   The control marker is three zero bytes. `08` is the protobuf tag for the type, followed by its value
   (`mediums/ble/ble_packet.cc:37–57,173–184`). The C++ introduction carries the hash and socket version 2.
   The captured Pixel introduction adds field 3 with 22 bytes, which the receiver can ignore.
   ACK each incoming data frame once when its inner length `N` is read (`mediums/ble/ble_socket.cc:246–268,389–419`).
   The ACK is `u32be(13+k) | 00 00 00 08 03 22 (6+k) 0a 03 fc 9f 5e 10 | varint(N)`, where `k` is the
   varint's byte count (`mediums/ble/ble_packet.cc:76–90,173–184`). For the split frame with `N=843`, that is
   `00 00 00 0f 00 00 00 08 03 22 08 0a 03 fc 9f 5e 10 cb 06`.
   Incoming ACKs are consumed as socket control packets (`mediums/ble/ble_socket.cc:209–244,279–326`).
   Outgoing data is `u32be(7+N) | fc 9f 5e | u32be(N) | frame` (`mediums/ble/ble_socket.cc:53–74`,
   `mediums/ble_l2cap_endpoint_channel.cc:123–132`, outer length from the capture). SDUs #3 and #4 together
   carry the 854-byte message (`4 + 7 + 843`). The probe logged only SDU heads, so tests can preserve the
   captured bytes and lengths with synthetic bytes for the unrecorded tails.
4. **Session.** An adapter turns the CoC into the same `u32be(len) | frame` stream the RFCOMM path gives
   `session::run_link`, so UKEY2, consent, transfers, 3C-3 LAN offers and Rev 2 (opt-in) work unchanged.
   Setup deadline: 5 s from accept to the first data frame. Admission (S2): key the peer as
   `PeerKey::BleL2cap(<LE address>)` (random addresses rotate, so the shared 4-slot cap and the per-offer limits are
   what bound it); `BluetoothLinks` counts these links too. Logs never contain addresses or bytes.
5. **Tests.** Unit tests for the framing codec using the real captured bytes (`l2cap2.log` SDUs #1-#6), the ready
   reply, fragmentation across SDUs, acks, disconnect, truncation. An integration test runs a full Andromeda ↔ test-peer
   transfer over an `AF_UNIX SOCK_SEQPACKET` socketpair standing in for the CoC (the rig has no kernel Bluetooth),
   including MTU splitting. Real check: the Pixel on mobile data sends a 10-50 MB file to plain Everyone; it connects
   first try every time across 5 taps, with no SMP in the phone log.
### 3C Rev 3 (2026-11-19): join the phone's Wi-Fi Direct group as a Wi-Fi client
Pixel tests 3-4 (18:00-18:06; `connect-phase2/pixel-logcat-3c-test4.txt`, `nm-3c-test4.txt`): the phone accepts
Rev 2's request within 1 s, hosts a "FAST" group owner (`DIRECT-xxxx`, 5 GHz, 192.168.49.1) and offers it with
**password auth** (`isWifiDirectDeviceNameAuthOnly ... false`, `useDeviceNameAuthType=false`; SSID, password,
gateway, port, frequency filled). 4B's NetworkManager wifi-p2p join then sends a GO-negotiation request
(`P2P-GO-NEG-REQUEST ... go_intent=7`), which the phone ignores ("Unhandled message"; it is already the GO), and
NM sits in `config` until the 30 s timeout. NM's wifi-p2p setting has no join option, so 4B's device-name join
can't reach an Android Nearby group. User, 2026-11-19, "yes to all three": a second, promptless root helper
installed at setup; home Wi-Fi may slow during a Direct transfer; quiet retry now, BLE L2CAP next.
1. **Auth.** Advertise Wi-Fi Direct auth type password (1) and accept offers carrying `ssid` + `password`
   (+ `gateway`, `port`, `frequency`); device-name offers keep 4B's path only where it already works (none
   seen on real phones). Validation as 4B: private IPv4 gateway, port 1024-65535, 2.4/5 GHz frequency (no DFS),
   SSID 1-32 bytes, password 8-63 bytes; anything else gets `UPGRADE_FAILURE`.
2. **Join as a station on a temporary second interface.** The card allows `managed <= 2` on two channels
   (`iw list`), so the laptop keeps its home Wi-Fi on `wlp0s20f3` and joins the group on a new managed interface
   `aqsd0`, created per transfer and deleted afterwards (never kept: battery, and Quick Settings would show a second
   adapter):
   - root helper `add` creates it on the phy of the connected NM Wi-Fi device; NM manages it;
   - connectd adds a **volatile** NM Wi-Fi connection bound to `aqsd0`: the offered SSID and WPA2 PSK, the band
     from `frequency`, autoconnect off, IPv4 auto with `never-default` and `ignore-auto-dns`, IPv6 disabled,
     cloned MAC random; activates it (bounded 20 s); waits for an IPv4 address inside the gateway's /24;
   - then 4B steps 4-5 unchanged (TCP to gateway:port bound to that address, CLIENT_INTRODUCTION, ACK, 4A handoff);
   - teardown on every path (success after the transfer, failure, cancel, feature off, shutdown): deactivate and
     delete the connection, then helper `del`. At startup, delete a leftover `aqsd0` (crash).
   4B's StartFind / peer matching / wifi-p2p connection go away for this path.
3. **Root helper `helper/andromeda-wifi-direct`.** Fixed verbs `add` and `del`, no other input, fixed interface
   name `aqsd0`, refuses if `aqsd0` exists for `add` / doesn't for `del`; finds the phy itself from the NM-connected
   managed Wi-Fi interface; `iw` only. Its own polkit action `io.github.kentallenduke.Andromeda.wifi-direct`
   allowed **without a prompt only for the user who installed it** (a polkit rule matching that uid and the
   action; the existing `admin` action stays `auth_admin`). Setup grants the installing UID
   (one password at setup/update). Meson and RPM ship `andromeda-wifi-direct-add.service` and
   `andromeda-wifi-direct-del.service` alongside `andromeda-connectd.service`. Each is a systemd user
   oneshot with a fixed `pkexec` command, the installed absolute helper path and one fixed verb.
   Connectd keeps its service sandbox, including `NoNewPrivileges=yes`. The user manager starts
   the oneshot in its own unit. The rule matches the UID outside the graphical session scope.
   - Before sending Rev 2's request, connectd checks that both units have `LoadState=loaded`
     and that polkit authorizes the daemon's UID with flags 0. If the check fails, the transfer
     stays on Bluetooth and connectd logs `wifi-direct: helper unavailable` once.
   - Connectd subscribes to `JobRemoved` before calling `StartUnit` in `replace` mode. It matches
     the returned job path and unit name and waits at most 10 seconds for success. Cancellation
     or timeout gets a bounded stop attempt before interface cleanup. A failed add job falls
     back to Bluetooth with the fixed reason `helper failed`.
4. **One join attempt per session.** After a failed join, answer every later Direct offer in that session with
   `UPGRADE_FAILURE` at once (the phone re-offers every ~10 s).
5. **Hide `aqsd0` in the shell.** Stock Quick Settings shows every managed Wi-Fi device; while `aqsd0` exists the
   Wi-Fi tile must not show it (instance-level override of the stock filter for that interface name, restored on
   disable, falling back to the original once the feature is off).
6. **Quiet early drop.** A Bluetooth link from the phone that drops before `Profile1.NewConnection` (the intermittent
   SMP cross-transport failure, diagnosed 15:43 and 18:03) changes nothing on the laptop: advertisement, Connectable
   and window stay as they are, no notification, so the phone's retry or a second tap lands. Add a connect-test case.
   The real fix (BLE L2CAP receive, no BR/EDR link at all) is Rev 4.
7. **Logs:** never SSIDs, passwords, PINs, addresses, ports or interface MACs: `wifi-direct: join (password) ok |
   failed (<fixed reason>)`, `wifi-direct: interface added | removed`.
8. **Security review** of the helper and the polkit rule before merge (Codex review + spec-checker).
9. **Tests:** unit tests (offer validation, NM settings, helper job results and cancellation, teardown,
   one-attempt rule); the test rig fakes the systemd user manager, polkit and NM station path.
   The test peer offers password-auth Direct. Real check: the
   Pixel on mobile data sends 50-120 MB to plain Everyone and finishes over Wi-Fi Direct.

### 3C Rev 3 security fixes (2026-11-19, from the Codex security review of 1da593d0)
The station joins a network a phone chose, so it is treated as untrusted and isolated from the rest of the laptop:
1. **Routing isolation (review #1, high).** The NM connection puts every route of `aqsd0` (including the DHCP
   prefix route) into its own table (`ipv4.route-table` = a fixed table, e.g. 30561) and adds routing rules so only
   traffic that is bound to `aqsd0` (`oif aqsd0`) or sourced from its address uses that table; the main table never
   gets a route via `aqsd0`, whatever prefix the lease carries. After activation, reject the lease (tear down, stay
   on Bluetooth) unless the address and gateway are in one private /24 (or narrower) that contains the offered
   gateway. Quick Share's socket binds to `aqsd0` and its address.
2. **Pinned association (review #2).** Pin `wifi.band` and `wifi.channel` to the offered frequency (reject DFS and
   unknown channels before creating anything). The offer carries no group-owner identity, so a matching ordinary AP
   can't be ruled out; rule 1 and rule 3 make that harmless (no host traffic, no inbound access), and the only thing
   sent there is the already-encrypted Quick Share stream.
3. **No exposure (review #3).** `ipv4.dhcp-send-hostname=false`, `ipv6.method=disabled`, and firewall zone `drop`
   on the connection (`connection.zone`), so nothing on the laptop is reachable over `aqsd0`; outbound Quick Share
   and DHCP still work. If firewalld isn't running, also fine (rule 1 still holds) but log `wifi-direct: no firewall
   zone` once.
4. **Only delete what we created (review #4).** The helper records the interface it creates (name + ifindex +
   phy) in a root-owned runtime file (`/run/andromeda-wifi-direct/created`, mode 0600, dir 0700); `del` removes
   `aqsd0` only when it matches that record, then deletes the record; add/del are serialized with a lock file in
   that directory. connectd's startup cleanup calls `del` only if `aqsd0` exists, and the helper's check makes it a
   no-op for a foreign interface.
5. **Explicit grant (review #5).** The UID rule is not installed as a side effect of setup or the login-screen
   update. It is its own admin action with accurate prompt text ("Allow fast Quick Share transfers without shared
   Wi-Fi"), offered (a) as an optional row in first-run setup when Quick Share is on and (b) as a row on the Quick
   Share preferences page ("Fast transfers without shared Wi-Fi" — Allow… / Allowed, with Revoke) for existing
   users. Granting writes the rule for the current UID; a different account granting later is refused unless an
   administrator first revokes; revoke removes the rule. Without the grant, Rev 2's request isn't sent.
6. **Fixed, system-owned path (review #6).** The helper is installed only at `/usr/libexec/andromeda/andromeda-wifi-direct`
   (packaging and meson pin it; the policy annotation matches); granting checks the file and every parent are
   root-owned, not group/world-writable and not symlinks, else refuses.
7. **Real override test (review #7).** The package test checks that the packaged daemon ignores the test-only
   polkit/systemd fixture path (run it against a fake private-bus grant and assert it's not used), not a string.
8. **connect-test:** fix the rig failure at "Wi-Fi Direct unit and polkit fixtures ready" (a watched process
   exits during fixture setup) and cover rules 1-4 with fakes.

### 3C Rev 5 (2026-11-20): Wi-Fi Direct resumed, station isolated in a VRF
User, 2026-11-20 night: resume the shelved Wi-Fi Direct, "plug all the security issues", take the recommended
option at every choice; sudo steps last. This Rev **replaces "Wi-Fi Direct paused"** and builds on Rev 3 +
"Rev 3 security fixes" (branches merged into `3c-direct-isolated`). Design verified by fable-solver on kernel 7.3.4
in an unprivileged `unshare -Urnm` namespace, with libnm 1.58.1 and upstream
sources. **A network namespace is not possible**: cfg80211 marks wireless netdevs `netns_immutable` and moves a
whole wiphy at once (`net/wireless/core.c`), which would take the home Wi-Fi along. The isolation is a **VRF**.
Every review finding of `review-3c-rev3-security2.txt` is addressed below or listed as a residual risk.

**A. Routing isolation (VRF).**
1. connectd adds two **volatile** NM profiles per join, both tagged user-data
   `org.freedesktop.NetworkManager.origin = andromeda-quickshare`, `connection.mdns = no`, `connection.llmnr = no`,
   `connection.zone = drop`, autoconnect off:
   - controller: `type vrf`, ifname `aqsvrf0`, `vrf.table = 30561`, IPv4 and IPv6 disabled;
   - port: Rev 3's Wi-Fi station profile on `aqsd0` plus `connection.controller = aqsvrf0`, `port-type = vrf`,
     `ipv4.route-table = 30561`, never-default, `ignore-auto-routes`, `ignore-auto-dns`, no hostname, IPv6
     disabled; Rev 3's `routing-rules` (oif rule, priority 10561) are **removed**.
   With the port in the VRF the lease's local/connected/broadcast routes live in table 30561, never in `local` or
   `main` (verified: 0 `local` entries; a colliding LAN/VPN address still routes out the LAN; strict `rp_filter=1`
   works; unbound host sockets and listeners can't reach or be reached through it with `tcp_l3mdev_accept = 0`).
2. **Preflight:** table 30561 has no routes and no rule references it, else stay on Bluetooth
   (`wifi-direct: route table busy`). Re-check it is empty after teardown (log only).
3. **Before connecting** connectd verifies: `aqsd0`'s master is `aqsvrf0`; the lease is absent from table `local`;
   the offered gateway is inside the leased prefix (private, /24 or narrower). It then **watches address and link
   changes on that ifindex** (rtnetlink or NM signals) and cancels the upgrade (before the switch) or fails the
   session (after it) on any change: the lease check is no longer a one-time snapshot.
4. **Socket:** bind with `SO_BINDTOIFINDEX` to `aqsd0`'s ifindex (the one the helper recorded and NM reports),
   never by name and never to the VRF; no capability needed (first bind; verified as uid 1000, CapEff 0). Verify the
   source address still belongs to that ifindex right before `connect`.

**B. Filtering independent of firewalld (helper-owned nftables).**
5. Helper `add` creates `table inet andromeda_qs` **before** `iw ... add`; `del` deletes it after the interface.
   Rules match **both** `aqsd0` and `aqsvrf0` (in the input hook `iifname` is the VRF device):
   input: `ct state established,related` accept, UDP 67→68 accept, else drop; forward: drop; output on either
   device: UDP 68→67 accept, TCP with `meta skuid <granted uid>` accept, else drop. nft failure = `add` fails =
   Bluetooth. No new helper arguments: destination checks stay in connectd (item 3). The firewalld zone `drop` on
   both profiles is only a second layer; "no firewalld" is no longer a hole.

**C. ARP, multicast, discovery.**
6. Helper sets, right after creating `aqsd0` and before NM brings it up, under the lock: `arp_ignore=1`,
   `arp_announce=2`, `rp_filter=1`, `forwarding=0`, `accept_redirects=0`, `send_redirects=0`,
   `accept_source_route=0`, `proxy_arp=0`, `net.ipv6.conf.aqsd0.disable_ipv6=1`, and `ip link set aqsd0 multicast
   off` (Avahi 0.9 and systemd-resolved skip non-multicast links; the nft output drop is the backstop).

**D. NetworkManager autoconnect race.**
7. Install-time drop-in `/etc/NetworkManager/conf.d/50-andromeda-quickshare.conf`:
   `[device-andromeda-qs]` `match-device=interface-name:aqsd0;interface-name:aqsvrf0`
   `allowed-connections=origin:andromeda-quickshare`. Installed by packaging (RPM `%post` reloads NM conf) and by
   the developer sudo script. Helper `add` refuses when the drop-in is missing (`wifi-direct: helper unavailable`).
   RPM requires NetworkManager >= 1.58.

**E. Helper identity and records.**
8. Before `iw phy <phy> interface add`, the helper writes an **intent** record (phy index + the phy's existing wdev
   ids); after, the `created` record (phy, **wdev id**, ifindex). `del` deletes with `iw wdev <id> del` (wdev ids are
   never reused within a phy's life). Every `add`/`del` first reconciles under the lock: an `aqsd0` on that phy whose
   wdev id is new relative to an intent record without a `created` record is ours and is deleted; the nft table
   follows the same reconcile. A foreign `aqsd0` is never touched.

**F. Association.**
9. Refuse offers whose SSID doesn't start with `DIRECT-`; refuse Wi-Fi Direct when NM's Wi-Fi backend isn't
   wpa_supplicant (iwd); keep Rev 3's pinned band/channel and DFS refusal. **Residual risk (documented):** an
   ordinary AP holding the PSK (the PSK arrived over the UKEY2-encrypted channel, so that is the peer or someone it
   gave the key to); it sees only the plaintext introduction (4-char endpoint id) and the encrypted stream.

**G. Grant, revoke, packaging.**
10. Version marker in the polkit rule template; the helper's exact-template compare makes older grants fail closed;
    the upgrade path deletes a legacy rule. Revoke runs as admin, deletes the link itself by wdev id with retries, and
    reports "grant removed" and "link removed" separately. Preferences: an administrator-authorized **Revoke** row
    shown whenever any grant exists, independent of the current UID and of the Quick Share switch. Setup's Allow row
    uses the shared dry-run gate (`ANDROMEDA_SETUP_DRY_RUN` simulates it). RPM `%check` runs the private-bus
    package probe against the RPM-built daemon and fails (not skips) without it.

**H. Gate and priority.**
11. The **explicit grant is the switch**: with the grant, a usable helper, the drop-in and the wpa_supplicant
    backend, Rev 2's `UPGRADE_PATH_REQUEST` is sent without `ANDROMEDA_CONNECT_WIFI_DIRECT=1`;
    `ANDROMEDA_CONNECT_WIFI_DIRECT=0` is a kill switch. Order per session: 3C-3 LAN offer > 3C-4 hotspot (idle card)
    > Direct request (card connected); hotspot and Direct can't both apply (idle vs connected card).
12. **4B's NM wifi-p2p device-name join is retired** (it never worked against a real phone): device-name-only
    Direct offers get `UPGRADE_FAILURE`; StartFind/peer matching code goes.

**I. Logs** add fixed reasons only: `wifi-direct: route table busy | not isolated | lease changed | backend` and the
nft/helper failures; never SSIDs, passwords, addresses, ports, MACs, ifindexes or table contents.

**J. Tests (no root):** unit tests for every check above (profiles incl. origin/controller/port-type, preflight,
master/local/prefix checks, ifindex bind, change watch, SSID prefix, backend refusal, priority, kill switch); the fake
NM gains VRF controller/port profiles and device master properties; the helper test (`tools/helper-test.sh`, fake `iw`/
`nft`/`sysctl`/`ip` on PATH) covers intent/created records, reconcile, wdev delete, nft table lifecycle, sysctls,
drop-in refusal; the kernel facts get a self-skipping `unshare -Urnm` test (`tools/vrf-isolation-test.sh`, skips when
user namespaces are off) that asserts items 1, 4 and 5 on veth/dummy links. connect-test covers the whole join on the
fake rig. Real check (morning, after the sudo batch): the Pixel on mobile data, laptop on home Wi-Fi, sends 50-120 MB
to plain Everyone over Wi-Fi Direct; afterwards no `aqsd0`, `aqsvrf0`, table 30561 routes, `andromeda_qs` table or
profiles remain, and the home Wi-Fi never dropped.

**K. Sudo batch (last step, user-run):** `tools/install-wifi-direct.sh` (one sudo session): install the helper to
`/usr/libexec/andromeda/andromeda-wifi-direct`, the polkit action/policy files, the NM drop-in + `nmcli general reload
conf`; then the user grants in Preferences (admin dialog). Nothing else may need building after it.

**Residual risks:** F's PSK-holding AP; the kernel's `1000: from all lookup [l3mdev-table]` rule stays until reboot
after the first VRF (inert); other processes of the same UID can use the link while it exists (skuid match); root/admin
racing device creation is outside the threat model; channel sharing slows the home Wi-Fi during a transfer.

#### 3C Rev 5 review notes (2026-11-20, overnight)
Built as 8b398ff6 (daemon) + 486b091e (helper/UI/packaging) on `3c-direct-isolated`; three Codex security reviews
(`qs-merge-1119/review-rev5-security{,2,3}.txt`), a spec-check and a regression review; fixed in 025d66de, e2cec425,
bb2241cd and round 4. Changes beyond the items above, all now part of Rev 5:
- helper `add` reloads NetworkManager's configuration as root and checks the effective policy with
  `NetworkManager --print-config` (our `[device-andromeda-qs]` intact; no other `device`, `device-*` or `device.*`
  section sets `allowed-connections`; no device section selects a backend other than wpa_supplicant). The daemon
  applies the same backend policy (shared fixtures) before asking the phone to host a group;
- the nft table is created exclusively, tagged with a random ownership id recorded before creation; reconcile deletes
  only a table carrying our id; `del` is an idempotent reconcile (also a stranded `aqsvrf0`: vrf, table 30561, no
  foreign ports, our record present), run at connectd startup even without `aqsd0`;
- a Rev 3 record (no wdev id) is ours when ifindex and phy match; grant migration runs privileged cleanup first and
  keeps the cleanup-pending marker on failure; live `meson install` runs the migration (not under `DESTDIR`);
- revoke reporting is best-effort (a closed pipe never skips cleanup), its outcome survives Preferences closing and
  shows **Retry cleanup** on reopen; the drawer search falls back to the Quick Share row when the Wi-Fi Direct row is hidden;
- the drop-in installs to `/etc/NetworkManager/conf.d` whatever the prefix; the link watch ignores flag/operstate churn.
**Declined (documented):** upgrades from the unreleased round-1/2 helper revisions (never installed anywhere); an
unreadable root-only NetworkManager drop-in blocks Direct (fails closed: the transfer stays on Bluetooth).

### 3C Rev 6 (2026-11-20): the Direct channel without Nearby encryption, as the phone requires
**First real Pixel test of Rev 5 (Pixel 11 Pro, GMS 26.46.32), three runs, all failed the same way.** The join
works (lease 192.168.49.x in the VRF, TCP to the group owner, the phone logs "incoming WIFI_DIRECT upgrade latency
9492–10850 ms" and switches its endpoint channel to WIFI_DIRECT), both sides exchange LAST_WRITE / SAFE_TO_CLOSE, the
Bluetooth link retires, and then **the first frame the phone sends on the Direct socket fails to decode** (trace:
`offline_type` none, outcome `transfer-failed`); connectd drops the session, the phone sees EOF. The phone logs
`BandwidthUpgradeManager ignoring wire CLIENT_INTRODUCTION.supportsDisablingEncryption=false for endpoint …; using
true (local intent true, possible 3rd-party connection on upgrade listener)`: as group owner it **disables Nearby's
UKEY2 frame encryption on the upgraded channel whatever the client says**. Our hotspot (3C-4) is unaffected: there
connectd is the server and its UpgradePathInfo says `supports_disabling_encryption = false`.
User decision 2026-11-20: **match Google** — run the Direct channel without Nearby frame encryption when the phone
asks for it. Confidentiality and integrity on that hop then rest on WPA2-CCMP with the one-time group passphrase that
came over the UKEY2-encrypted Bluetooth session, and the station stays isolated in the Rev 5 VRF.

1. **Deterministic mode, never a fallback.** The mode is fixed by the phone's Direct UpgradePathInfo before the
   join: `supports_disabling_encryption == true` → the replacement channel is **plaintext both ways** (length-prefixed
   `OfflineFrame` bytes, no `SecureMessage`, as on the wire before UKEY2); absent or false → encrypted exactly as today.
   A frame that fails to decrypt is still a session error; connectd never retries a failed frame as plaintext, and a
   plaintext-mode channel never accepts a `SecureMessage`-shaped frame as a fallback either (just parse it as
   `OfflineFrame`, which fails for it).
2. **Say it honestly.** Our Direct `CLIENT_INTRODUCTION` carries `supports_disabling_encryption` equal to the
   path's value (true only when the phone offered it), so we don't rely on the phone's override. The hotspot server
   path and LAN paths are unchanged (still false; still reject an introduction that asks for it).
3. **Scope.** Only the frames on the Direct replacement socket after `install_transport` (and any bytes the new
   reader already buffered past the plaintext ACK) switch mode. Everything on the Bluetooth link stays exactly as
   today: LAST_WRITE / SAFE_TO_CLOSE encrypted, the teardown DISCONNECTION after SAFE_TO_CLOSE in plaintext (the
   Pixel accepted it in all three runs: "received a DISCONNECTION frame … on channel BLE"). Keep-alives, payload, sharing frames (cancel,
   progress) and our Disconnection on the Direct socket follow the channel's mode. UKEY2 sequence counters are no
   longer used once the channel is plaintext.
   The teardown read on the Bluetooth link stays ignored as before (no decrypt, no counter change).
4. **CCMP only.** The Direct station profile pins `802-11-wireless-security.pairwise = ["ccmp"]` and
   `group = ["ccmp"]` for every join (the Pixel's group is PTK=CCMP GTK=CCMP); a TKIP-only group fails the join
   through the existing pre-handoff failure path and the transfer stays on Bluetooth.
   **Limits unchanged.** The same frame-size caps, payload validation, read-idle and lease checks apply in plaintext
   mode; the VRF lease watcher still tears the socket down on a lease change.
5. **Diagnostics.** After `install_transport` the session currently records no close cause, so a failure on the
   upgraded link logs nothing. Log one line when the upgraded link ends:
   `quick share: <medium> link closed (<reason>)` with the existing static `Reason` labels (no peer data), plus at the
   switch `quick share: upgrade result WIFI_DIRECT ok (encryption off|on)` — today the result line is only logged for
   our own proposals.
6. **Tests.** The fake peer (`tools/quickshare-peer`) hosting a Direct group gets a mode that sets
   `supports_disabling_encryption = true` and talks plaintext on the new socket, and keeps the current encrypted mode;
   connect-test runs both (transfer completes, cancel mid-transfer works, a `SecureMessage` frame in plaintext mode and
   a plaintext frame in encrypted mode both fail the session). Unit tests in session.rs for the mode selection and the
   introduction flag; bwu.rs tests for the hotspot/LAN paths still rejecting it.

**Not in Rev 6 (follow-up):** the join takes ~10 s because attaching `aqsd0` to the VRF after association drops the
link (DEAUTH_LEAVING, 3–5 s BSSID ignore, re-association, then DHCP). The phone tolerated it in all three runs.
Also seen once: iwlwifi firmware `ADVANCED_SYSASSERT` (Microcode SW error, firmware 107.1b444747.0 bz-b0-wh-b0-c107)
right after association on the second interface; the driver restarted and the join continued.

### 3C Rev 7 (2026-11-20): station in the VRF before it associates; channel hint to the phone
After the first successful Pixel Wi-Fi Direct receive (13:40, 131 MB, ~5.7 MB/s). User (away, "do what you recommend")
asked for the join time, the firmware crash and the test leak to be handled. Design by fable-solver, verified in NM
1.58.1 / kernel 7.3 sources and a private NM in `unshare -Urnm --pid` with veth ports.
Journal of today's five joins: first association 1.0–5.4 s after the interface appears (scan), then the VRF attach
flap 1.7–5.2 s, plus 3.2–3.7 s DHCP when the first DISCOVER went into the downed link; total 7.8–13 s.

**A. Enslave before association (join time).**
Mechanism: NM attaches a port only when it reaches ip-config, after association (`nm-device.c:8939`); the VRF
`attach_port(configure=TRUE)` takes the port down and up (`nm-device-vrf.c:227-231`), and going down makes cfg80211
leave the BSS (`DEAUTH_LEAVING`). NM does **not** re-cycle a port already enslaved when its controller is seen over
netlink (registered with `configure=FALSE`, `nm-device.c:7629`/`:9010`; attach only logs `VRF port %s was attached`,
`nm-device-vrf.c:238`).
1. New order: preflight → activate the VRF controller profile (NM owns `aqsvrf0`, as today) → helper `add` →
   connectd confirms over netlink that `aqsd0`'s master is `aqsvrf0` (else `wifi-direct: not isolated`, stay on
   Bluetooth) → activate the station (port) profile. Everything else in Rev 5 A (profiles, table, rules, preflight,
   teardown) unchanged.
2. Helper `add`: instead of refusing an existing `aqsvrf0`, require exactly one that is kind vrf, table 30561, with
   **zero ports** (the same checks `remove_vrf` uses), else fail as today. Run `ip link set aqsd0 master aqsvrf0` right
   after `iw … interface add` and before the sysctls. No new verbs or arguments.
3. Reconcile during `add` must not delete that portless VRF (today a stale nft record makes it call `remove_vrf`);
   startup/teardown reconcile keep their Rev 5 behavior.
4. Isolation improves: the station is in the VRF before it associates (today it associates outside it). If NM
   somehow re-attaches anyway, it is today's slow path, not a failure.
5. Not changed: the 1.0–5.4 s scan before the first association (NM passes only `freq_list`; no profile setting
   limits wpa_supplicant's scan). Expected join ≈ 2–6.5 s.
6. **Compatibility:** the new connectd needs the new helper (the old one refuses an existing `aqsvrf0`). connectd
   checks the installed helper's revision before the join (the helper prints a version line; add one, e.g.
   `andromeda-wifi-direct version` → `7`) and falls back to the Rev 5 order with an older helper, so installing
   connectd before the root helper never breaks Direct.

**B. Channel hint (measurement).** Open-source Nearby writes `ap_frequency` only in `ConnectionRequestFrame`
medium metadata; the Pixel's `wfdWithScc` logic is GMS-only and logged `remoteApFrequency:0` for us.
1. In `bwu::request_wifi_direct` (the UPGRADE_PATH_REQUEST we send to ask the phone to host), fill
   `medium_meta_data.ap_frequency` = the home station's current frequency in MHz (NM's active AP on the primary Wi-Fi
   device, if connected), and `wifi_direct_cli_usable_channels` / `available_channels` = the `station_channel()`
   allow-list in MHz. All values truthful.
2. Privacy: only inside the UKEY2-encrypted session and only after the user accepted (the Direct request already
   requires `UpgradeConsent::Granted`); never in our plaintext ConnectionRequest; never `bssid` or `ip_address`.
3. connectd logs `wifi-direct: channel shared` or `split` per join (no frequencies) and accepts either. Pass for the
   measurement: the phone logs `remoteApFrequency:<ours>` / `wfdWithScc:true`. Narrowing the usable list to the
   station channel is NOT done (a phone that can't host there would fall back to Bluetooth).

**Review decisions (Claude, user away; 2026-11-20):**
- **The helper accepts both orders.** `add` with no `aqsvrf0` behaves exactly like the Rev 5/6 helper (no enslave);
  with exactly one empty matching VRF it enslaves (A2); anything else fails as before. So connectd and the helper can
  be installed in either order, an old connectd keeps working with the new helper, and a failed or slow version probe
  only costs the old slow path. The version probe stays (it picks the fast order) with a 3 s timeout and one retry.
- **Adopted VRF is never deleted by the helper.** When `add` enslaved into an existing VRF it records the VRF as
  adopted; `del` and reconcile never delete an adopted VRF (NetworkManager owns and removes its volatile controller).
  Rev 5's stranded-VRF cleanup applies only to the legacy order's record.
- **B1 narrowed:** send only `ap_frequency` (no channel lists: the static allow-list can overstate what the adapter
  and regulatory domain allow). The frequency is that of the connected Wi-Fi device on the **same phy** the helper
  uses for `aqsd0` (none if that device isn't connected); `channel shared|split` compares against that device.
- Helper errors while inspecting the VRF (it vanished between checks, `ip` JSON errors) fail `add` cleanly like every
  other refusal.

**Real check result (2026-11-20 18:39, Pixel 11 Pro, helper 7):** join 8.6 s from the phone's group details (was
12–14 s), NetworkManager logged `VRF port aqsd0 was attached`, no `DEAUTH_LEAVING` before the lease; 131 MB over
Wi-Fi Direct in 3.36 s (**37 MB/s**, phone log); file byte-identical. One more SYSASSERT during association,
recovered. **B measurement: the phone ignores `ap_frequency`** in our BWU request (`remoteApFrequency:0`,
`wfdWithScc:false`) and hosted on another channel; at 37 MB/s split-channel this doesn't matter. The hint stays
(harmless, after consent, encrypted).

**C. iwlwifi `ADVANCED_SYSASSERT`:** 2 crashes in 5 joins, both 5–17 ms after the first association, `last host cmd
0x…0517` (DATA_PATH `SCD_QUEUE_CONFIG_CMD`, TX queue setup for the new station); 1 of 1 same-channel and 1 of 4
split-channel joins, so not MCC. No change on our side (P2P-client iftype impossible with an infrastructure NM
profile; powersave tweaks would be guesses). The join already tolerates the restart. Candidate upstream report with
the two dumps (user decides).

**Tests:** fake NM stops auto-enslaving at station activation; a mode where the port is not pre-enslaved makes
connectd refuse before activating the station profile; helper-test: VRF absent / wrong kind / wrong table / with
ports → `add` fails, order `iw add` → `ip link set master` → sysctls, a stale record during `add` keeps the VRF,
`version` verb; vrf-isolation-test: enslaving while down gives no down/up, while up one; connectd falls back with an
old-helper fake; the BWU request carries the three fields only after consent and only in the encrypted request.
Real check (user, after the sudo helper install): journal shows `VRF port aqsd0 was attached` and no `DEAUTH_LEAVING`
between `CTRL-EVENT-CONNECTED` and the lease; phone log `remoteApFrequency`.

### 3C Rev 8 (2026-11-21): Wi-Fi Direct when the laptop sends (the phone starts the upgrade)
User, 2026-11-21: phone-initiated Wi-Fi Direct is the last Direct test. Two real sends to the Pixel (laptop on home
Wi-Fi, phone on mobile data, Everyone, Classic inquiry found it) failed identically:
- laptop: `upgrade offer WIFI_DIRECT (auth password)` (phone hosts `DIRECT-…` on 2.4 GHz, 192.168.49.1) →
  `wifi-direct: interface added` → `channel split` → `join (password) ok` (10-20 s) → one more incoming offline frame
  type 4 (BANDWIDTH_UPGRADE_NEGOTIATION) on the Bluetooth link right after the join → **5 s later**
  `rfcomm link closed (session-error)`, outcome `transfer-failed`, interface removed. No `upgrade result` line.
- phone (GMS 26.46.32, verbose): `received BANDWIDTH_UPGRADE_NEGOTIATION.CLIENT_INTRODUCTION` on the Direct socket →
  `replaced endpoint channel from ENCRYPTED_BLUETOOTH to WIFI_DIRECT` → nothing until our close → EOF on both.
  The Nearby reference (`bwu_manager.cc` OnIncomingConnection, ~740-800) writes `CLIENT_INTRODUCTION_ACK` right after
  reading the introduction, then (RunUpgradeProtocol, ~880-920) writes `LAST_WRITE_TO_PRIOR_CHANNEL` on the old
  channel and waits for ours; the responder answers our `LAST_WRITE` with `SAFE_TO_CLOSE_PRIOR_CHANNEL` (~1410-1460).
- The receive path (we ask the phone to host, Rev 2/6/7) passes with the same join and `upgrade::introduce`.
1. **Find and fix** why the send-side session (outbound, laptop = original client, phone = BWU initiator) fails 5 s
   after the introduction: which wait times out or which frame it rejects (ACK on the new socket, the phone's
   `LAST_WRITE` arriving on Bluetooth while the introduction is still being prepared, plaintext vs encrypted Direct
   channel per Rev 6 — the phone ignores the wire flag and uses its own, ordering of our `LAST_WRITE`/`SAFE_TO_CLOSE`,
   or anything else). The send side must complete the 4A handoff exactly as the receive side does: transfer moves to
   Direct, Bluetooth retires, file bytes complete.
2. **Log the cause.** A session that ends in `session-error` logs one line with a fixed reason label for the failing
   step (no names, addresses, ports, PINs, SSIDs or passwords), so the next real failure is readable without a trace.
3. **Tests.** The test peer (`tools/quickshare-peer`) gains a receive mode that behaves as the Pixel did: as receiver it
   starts a Direct upgrade (`UPGRADE_PATH_AVAILABLE`, password auth, `supports_client_introduction_ack` and
   `supports_disabling_encryption` as the phone sends them), writes `CLIENT_INTRODUCTION_ACK` right after reading our
   introduction, then `LAST_WRITE_TO_PRIOR_CHANNEL` at once; connect-test gains an Andromeda → peer send that upgrades
   to Direct this way and completes with matching bytes, plus the encrypted and plaintext variants.
4. **Real check:** laptop on home Wi-Fi sends 50-130 MB to the Pixel on mobile data; expect `upgrade result WIFI_DIRECT
   ok` on a send and the file complete on the phone.

### 3C Rev 9 (2026-11-21): 5 GHz Wi-Fi Direct on sends, ready for big files
User, 2026-11-21: "make sure the 5ghz wifi direct is working and is ready for big files". The first real phone-initiated
Direct send (3C Rev 8 + 3C-5/3C-6, 03:11, a 2.4 GB video to the Pixel) switched to Direct but ran at 1-5 MB/s, while
receiving runs at 37 MB/s. The Pixel's own log (`qs-merge-1119/rev9-5ghz-phone-evidence.txt`):
`WiFi Direct bandwidth capabilities : is5GHzBandAvailable ? false`, `Remote available frequencies: null`,
`localApFrequency:-1, remoteApFrequency:-1, use5Ghz:false`, then it hosted the group on 2442 MHz. Its own 5 GHz list
was `5180..5240, 5745..5805`; the laptop's station was on channel 44 (5220 MHz, 80 MHz wide), so the radio had to
split time between 5 GHz home Wi-Fi and the 2.4 GHz group.
1. **Tell the phone.** When the laptop sends (it writes the `ConnectionRequest`), fill its `medium_metadata` the way a
   5 GHz-capable Nearby client does: `supports_5_ghz` true when the Wi-Fi device that would join Direct supports 5 GHz
   (NetworkManager `WirelessCapabilities` FREQ_5GHZ on that device), `ap_frequency` = that device's current station
   frequency (Rev 7's same-phy source, unchanged rules), and the usable-channel list(s) the phone reads for
   "Remote available frequencies" (find the field in the vendored Nearby protos / rqs_lib: likely
   `wifi_direct_cli_usable_channels` and/or `available_channels`) holding **only the current station channel**
   (Rev 7 B1: never a static list that may overstate the adapter). Not connected to Wi-Fi, or 2.4 GHz only: leave
   them out as today. The receive path (our own `UPGRADE_PATH_REQUEST`, Rev 7) gets the same channel list if the
   request carries such a field. Nothing about the security model changes (VRF, helper, CCMP-only).
2. **Big files.** Check the send path end to end for multi-gigabyte files: 64-bit sizes and offsets everywhere
   (introduction, payload headers, progress, the panel's text), no per-transfer buffering that grows with the file,
   chunk size back to 512 KiB after the Direct handoff (Rev 8), and no timeouts that a long transfer can hit (keepalive
   on the Direct socket keeps running; write timeouts are per write, not per transfer). Measure the sender's
   throughput in connect-test on the Direct path without shaping (a 1 GiB sparse file through the fake Direct
   fixture, log MB/s); if it is CPU-bound below 100 MB/s, profile and fix the hot spot (copies, small writes,
   per-chunk allocations, sync file reads on the async runtime).
3. **Tests:** unit tests for the metadata (5 GHz station → fields set with only that channel; 2.4 GHz / no station /
   no 5 GHz capability → absent); connect-test asserts the fields in the fake peer's decoded ConnectionRequest; the
   1 GiB throughput case with a floor that catches a regression.
4. **Real check (owed, user away 2026-11-21):** the Pixel on mobile data receives a 1-2 GB file; its log should show
   `is5GHzBandAvailable ? true`, the remote frequencies, and the group on the laptop's channel; expect > 20 MB/s.

### 3C Rev 10 (2026-11-21): Bluetooth scan backoff, wedged-discovery recovery, send failures logged and retried
Live, 2026-11-21 03:15-18:09: on kernel 7.3.4 the Intel `hci0` kept failing `Opcode 0x202d failed: -16` (LE Set Address
Resolution Enable, EBUSY), up to ~900 kernel errors an hour. After that BlueZ answered every `StartDiscovery` with
`org.bluez.Error.InProgress` ("Operation already in progress") while the adapter's `Discovering` stayed false. Both
daemon scanners kept retrying with no limit: `ble_discovery.rs` on every BlueZ change (each found-device signal),
`bluetooth.rs` every `BURST_PAUSE` (8 s). Every retry triggered the kernel error again, and the journal filled with
`Quick Share Bluetooth scan unavailable`. Turning the adapter off and on (user approved, 18:09) cleared it at once, and
there were 0 errors after that. Sends also failed silently: the first 5 GHz send attempt ended `connect-failed` after
1.7 s and a manual retry worked, but nothing logged why. User approved the fixes below (2026-11-21).
1. **Backoff (both scanners).** After a failed `SetDiscoveryFilter`/`StartDiscovery`, wait 5 s, then 15 s, then 60 s
   (it stays at 60 s) before the next attempt. BlueZ change signals during the wait only mark the scan dirty and never
   start an attempt. A successful start resets the backoff, and so do a new `org.bluez` owner, a different adapter path
   and a `Powered` false→true edge, which give an immediate attempt. Turning the scan off (visibility, settings, stop)
   cancels a pending wait. One small shared type (e.g. `ScanBackoff` in `bluetooth.rs`) serves both scanners; the
   receive scanner's burst/pause timing on success does not change. Use the existing `tokio::time` timers: no new
   polling loop and no timer while nothing is wanted.
2. **Recover wedged discovery.** When `StartDiscovery` fails with `org.bluez.Error.InProgress`, our own D-Bus client
   may still hold a session that BlueZ thinks is running. Call `StopDiscovery` once on the same proxy (ignore its
   error), wait 1 s, and call `StartDiscovery` once more. Only if that second call fails does the attempt count as a
   failure for item 1. Do not use `Discovering` to detect this: on 2026-11-21 it read false while found-device signals
   kept coming. Never power-cycle or reset the adapter from the daemon; that disconnects the user's other devices and
   needs privileges.
3. **Log the BlueZ error, once.** Every scan failure logs the D-Bus error name and message (e.g.
   `org.bluez.Error.InProgress: Operation already in progress`) together with the operation (`filter`/`start`/`stop`)
   and the scanner (`send`/`receive`). Log each distinct (scanner, operation, error name) once at `warn` until the scan
   recovers. On recovery, log one `info` line `Quick Share Bluetooth scan recovered after N failures`. The repeated
   bare `Quick Share Bluetooth scan unavailable` goes away. The receive scanner's `Warnings::once` keeps its kinds but
   adds the error text, and its set clears on recovery so a later failure is logged again.
4. **Say why a send failed.** `outbound::run` currently replaces every Bluetooth dial error with
   `Couldn't connect over Bluetooth` and drops LAN dial errors. Before mapping, log one `warn` line with the medium
   (`lan`/`ble`/`rfcomm`), the stage (`dial`/`sdp`/`l2cap`/`rfcomm-connect`/`timeout`, whatever `bluetooth_dial` can
   tell apart) and the error text. The log has no file names, no device names and no full addresses: the peer address
   is redacted to its last two bytes, as elsewhere in the daemon logs. The D-Bus/UI reason strings stay as they are.
5. **Retry a failed dial once.** Only the *connect* stage is retried, before any Nearby frame has been written, so the
   phone can never see two introductions or two consent prompts. When an alternate is known, the first dial gets the
   smaller of its own timeout and 8 s and the alternate gets its own full dial timeout, while without an alternate the
   retry waits 1 s and dials the same target within the primary's deadline. The retry happens inside the same send:
   the panel stays in `connecting`, the deadline and cancellation still apply (cancel during the 1 s wait ends at once
   with `canceled`), and the second failure reports its own reason as today. LocalSend is out of scope. The registry
   gets a read-only way to list an endpoint's targets per medium. Today it keeps one source per medium sorted LAN
   first, and that order stays the default for the first attempt.
6. **Tests.** Unit tests: backoff sequence 5/15/60/60 and reset on success, owner change, adapter change and powered
   edge; signals during a wait do not call BlueZ (a fake adapter counts `StartDiscovery` calls); InProgress → one
   Stop + one Start → success counts as no failure; InProgress twice → backoff; error-name logging is deduplicated and
   cleared on recovery; dial retry uses the other medium when it is known, uses the same target after 1 s otherwise,
   never retries after the first frame, and cancel during the wait reports `canceled`. connect-test's fake BlueZ gets a
   mode that answers `StartDiscovery` with `InProgress` N times; assert the daemon makes at most 4 attempts in 90 s
   and recovers when the mode clears.
7. **Not ours:** BlueZ's `Unable to create object for found device <device address>` comes from the controller
   reporting an all-zero address; nothing to fix in the daemon. If `Opcode 0x202d failed: -16` comes back on a newer
   kernel, file it upstream (linux-bluetooth) with the `btmon` trace; draft only, the user decides on filing.

### 3C user decisions (2026-11-19)
User: "all fine" to the five open questions, so: (1) on Wi-Fi with no shared network a transfer stays on
Bluetooth; a root helper or asking the phone to host Wi-Fi Direct is a later follow-up, not 3C. (2) The
idle-card hotspot (3C-4) stays off by default behind `ANDROMEDA_CONNECT_HOTSPOT=1` until a real Pixel
transfer upgrades through it (done 2026-11-20; user: "make it on by default", 3C-4 Rev 2). (3) Permanent Everyone with "Find nearby sharing devices with Bluetooth" off
never advertises over BLE (LAN only). (4) The receive panel uses the send panel's straight progress bar, no
new mockup. (5) `no-extended` text: "This computer's Bluetooth is too old for Quick Share. Quick Share works
over Wi-Fi only."

### Mythos audit fixes (2026-11-21, `mythos-audit/findings-1121-quickshare.md` N2, N3)
**N2: the hotspot zone filters (medium).**
- `data/firewalld/andromeda-quickshare.xml` loses `target="ACCEPT"` and the priority-32767 reject rule.
  The zone's default target then rejects everything not listed, and forwarding is no longer allowed.
  - What stays allowed: icmp/ipv6-icmp, dhcp, dns and TCP 1025-65535 to the laptop (the Quick Share
    listener's port is random).
  - The description loses "and forward traffic".
- `hotspot.rs` `required_zone`: `None` (firewalld not running) returns `Err(Failure::NoFirewallZone)`, so
  without firewalld the hotspot path is skipped and the transfer stays on Bluetooth. It never runs unfiltered.
- `tools/install-connect.sh`'s one-time zone hint stays as it is. The zone isn't installed on this machine yet, so
  nothing live changes.
- Tests: the existing hotspot unit tests are updated (`None` → error), the zone file is checked by a
  unit test or package-test (no `target=`, no forward), and `connect-test --quickshare` hotspot stages still pass
  with fake firewalld.

**N3: a nearby device can't take over an exported row (medium).**
- `ble_discovery.rs` (~134): when a second BlueZ device claims the same endpoint id with a different
  `peer` address in one scan, that id is dropped for the scan and counted as hidden. It never resolves to the first one.
- `discovery.rs` reconcile (~95-117): if the dial target under an exported endpoint id changes (any
  `Target` change, not only a name change), remove the `Nearby` object and re-export it under a new random id,
  exactly as a name change does today. An open panel then never keeps a row whose address moved.
- A LAN target (mDNS) is accepted only when its IPv4 address is on a subnet of one of the laptop's own
  interfaces (old L3).
- Tests: unit tests for the duplicate-id drop, the target-change re-export (new id, old object removed), and an
  off-subnet mDNS result being refused. The connect-test discovery stages still pass.

**Review round 1 (Codex review of 1792b8a4, Claude-verified, 2026-11-21).**
- **Effective zone check.** Before activating the hotspot, read the runtime settings of `andromeda-quickshare` from
  firewalld (`org.fedoraproject.FirewallD1.zone.getZoneSettings2`). Refuse (`NoFirewallZone`, stay on Bluetooth) when
  `target` is `ACCEPT` or `forward` is true. An old copy in `/etc/firewalld/zones` from the one-time command then
  can't reopen N2. The journal warning says once: "Quick Share hotspot zone is outdated; reinstall it with
  firewall-cmd --permanent --delete-zone=andromeda-quickshare and the command in tools/install-connect.sh".
  `tools/install-connect.sh` detects an outdated installed zone and prints that replacement hint (it still doesn't run it).
- **Firewall gone means hotspot gone.** While a hotspot is up, watch firewalld's bus name. If it loses its owner,
  tear the hotspot down at once like a NetworkManager loss: the transfer fails over or ends, as today.
- **Recheck before dialing.** `outbound.rs` rechecks that a LAN target is on a current own subnet right before
  connecting. If it isn't, fail with `connect-failed`.
- Not in this round (low, morning list): an mDNS receiver changing its address or SRV port under a live service
  instance (needs a resolver that keeps watching). It's LAN-level, like the old L3.

- **Zone install fix (2026-11-21, found on the user's machine after the reinstall).** `firewall-cmd
  --new-zone-from-file` doesn't read the file the way firewalld reads its zone directories. It parses the XML on the
  client and sends a settings dict without `forward`, and the server fills in a new zone's default, `forward: yes`
  (firewalld 2.5.2, `server/config.py` `addZone2` and `io/zone.py`). A zone file in `/usr/lib/firewalld/zones` (the RPM)
  reads as `forward: no`. So the developer install left forwarding on, and `check_zone` rightly refused the
  hotspot. The developer install command and the outdated-zone hint in `tools/install-connect.sh` now run
  `firewall-cmd --permanent --zone=andromeda-quickshare --remove-forward` before `--reload`. The zone file and the
  daemon check are unchanged.

## Phase 6 (2026-11-21): LocalSend inside Quick Share
User, 2026-11-21: "What if we bundled LocalSend to Andromeda's Quick Share?", then "Yes, implement this".
iPhones can't use Quick Share; they only speak AirDrop. LocalSend has apps for iOS, Android, Windows,
macOS and Linux and an open protocol. connectd speaks **LocalSend protocol v2** next to Quick Share,
behind the same tile, send panel, receive chip, notifications and sounds. There's no new feature key
or prefs row (simpler preferences): Quick Share's switch and visibility cover both protocols.

**Source.** Written by us from the public protocol description (github.com/localsend/protocol
README, "v2.2") and behavior checked against the official app's public code (Apache-2.0,
github.com/localsend/localsend `packages/core`). No code is copied. NOTICE gets one line naming the
protocol. Facts read 2026-11-21:
- Discovery: UDP multicast `224.0.0.167:53317`. HTTPS on TCP `53317` (a peer may announce another port).
- Announcement JSON: `alias`, `version` ("2.2"), `deviceModel` (nullable), `deviceType`
  (`mobile|desktop|web|headless|server`; anything else counts as desktop), `fingerprint`, `port`, `protocol`
  (`https|http`), `download` (bool), `announce` (bool).
  - A member that sees `announce: true` answers with `POST /api/localsend/v2/register` to the
    sender (same fields, no `announce`). If that POST fails, it answers by multicast with `announce: false`.
  - A multicast message with `announce: false` never triggers a reply.
- Fingerprint (HTTPS): SHA-256 over the certificate's DER bytes, **uppercase hex**. The official
  app makes a self-signed RSA-2048 certificate, CN "LocalSend User", and the sender pins the
  fingerprint it discovered. The receiver asks the sender for a client certificate (mTLS); the
  fingerprint a peer claims is ignored when it doesn't match its client certificate.
- `POST /api/localsend/v2/prepare-upload[?pin=]`: the body is `{info: {...announcement fields}, files: {id:
  {id, fileName, size, fileType, sha256?, preview?, metadata?}}}`. The receiver holds the request open
  until the user answers; the official sender has no timeout.
  - Accepted: 200 `{sessionId, files: {id: token}}`.
  - Accepted with nothing to transfer (a text message): 204, no body.
  - Declined: 403. PIN needed or wrong: 401. Another session is active: 409. Too many requests: 429.
- `POST /api/localsend/v2/upload?sessionId=&fileId=&token=`: the raw bytes, one file per request.
  Files may upload in parallel.
  - Success: 200. Bad parameters: 400. Bad token or wrong IP: 403. Blocked: 409.
  - sha256 mismatch: 422 (the file can be retried up to 3 times).
- `POST /api/localsend/v2/cancel?sessionId=`. `GET /api/localsend/v2/info` (debugging only).
- A text message is one file with fileType `text/plain` and the text in `preview`. The receiver answers 204.
- The download API (browser receivers) is optional, and we don't implement it.

### Design (decided; Claude's recommendation, user away)
- **Module** `connect/daemon/src/localsend/` (mod, discovery, server, client, tls, model). Started from
  `quickshare::start`, and it shares Quick Share's `Service` state, `events` channel, `Destination`,
  `Info` builder and transfer objects. No second D-Bus interface.
- **HTTP** comes from `hyper` 1 (`http1`, `server`, `client`), `hyper-util` (`tokio`) and `http-body-util`,
  vendored 2026-11-21. Don't hand-write an HTTP parser.
- **TLS** uses rustls/tokio-rustls like `link.rs`.
  - Identity: our own P-256 certificate from rcgen, `identity/localsend-cert.pem` +
    `localsend-key.pem`, created like `ensure_identity` (0600 files, 0700 directory). It stays
    stable across restarts, so peers remember us. It's separate from the KDE Connect identity.
  - Fingerprint: uppercase hex SHA-256 of the DER (ring).
  - Server: optional client certificate. Any self-signed certificate is allowed; the fingerprint is only an identifier.
  - Client: a verifier that accepts only the certificate whose fingerprint we discovered (no hostname check).
    We present our certificate as the client certificate.
  - HTTPS only: never serve plain HTTP, and never send to an `http` peer. Such peers get a "hidden nearby" count, not a target.
- **Identity fields.**
  - `alias`: Quick Share's device name.
  - `deviceModel`: "Linux". `deviceType`: "desktop".
  - `version`: "2.2". `download`: false.
- **Visibility** (Quick Share's property):
  - `everyone` / `everyone-temporary`: the HTTPS server listens on `0.0.0.0:53317`, we join the multicast
    group on every up IPv4 interface that isn't loopback, and we announce once at start plus
    on each visibility change and network change (no periodic announcing: no polling). We answer
    announcements with `/register`, falling back to multicast.
  - `hidden`: no listener and no answers. While discovery runs for a send (`StartDiscovery`),
    we announce and run the server for `/register` only. Every other route answers 403
    until visibility allows receiving. It all stops with `StopDiscovery`.
  - Port busy (the official LocalSend app is running): retry 53318-53320 and announce the
    port we got. If all are busy, report `Errors["localsend"] = "port-busy"` and keep Quick Share running.
- **Targets.**
  - A peer we discover (`https` only, not ourselves by fingerprint) is a `Nearby` object like
    Quick Share's, with a random send id `ls-<32 hex>` (merged with N3, 2026-11-21: a peer chooses its claimed fingerprint, and a moved target gets a new id; `EndpointKey` is the stable identity).
  - `Type`: `mobile` → phone, unless `deviceModel` contains "iPad" (→ tablet); anything else → desktop.
  - New const property `Protocol` (`quick-share` | `localsend`) on every Nearby object.
  - Targets expire 60 s after the last register/announce from that peer, and while discovery
    runs, every 20 s we send one re-announce to refresh them (only while discovering).
  - A peer that's also visible over Quick Share stays two targets, because the user may need either one.
  - At most 32 targets in total (the shared `MAX_NEARBY`).
- **Receive** (the same consent path as Quick Share: Mythos S1, M1, M3, see below).
  - The prepare-upload body is limited to 2 MiB (a 1 MiB text preview plus the request; 6B), and only JSON is parsed. File counts and sizes are capped by
    `payload.rs` `MAX_FILES` / `MAX_BYTES`. Names go through `names.rs` `sanitize` + `numbered`.
  - Each request becomes an incoming transfer: `Event::Offer` with the same `Info` keys as
    Quick Share (`device-name` = alias, `files`, `text-preview` for a text message), plus
    `protocol` = "localsend". The transfer object's `Medium` is `"localsend"`.
  - The HTTP request stays open until `AnswerTransfer`, `CancelTransfer`, the consent timeout
    (`consent_timeout()`, so 60 s, then 403), or the sender cancels or disconnects (then the offer is
    withdrawn exactly like a Quick Share sender cancel).
  - Declined → 403. Accepted file offer → 200 with a random 128-bit token per file and a random
    session id. Accepted text → 204, and the text is delivered like a Quick Share text (same event).
  - Disk space is checked and reserved only after consent (Mythos M3).
  - Uploads:
    - Only from the IP that made the prepare-upload, only with that session's id and the file's token
      (constant-time compare), and only once per file.
    - The bytes must match the declared size exactly: more is 400 and the file is dropped; fewer
      means the file isn't finished.
    - If `sha256` was given, the hash is checked while streaming (ring). A mismatch is 422; the
      file is deleted and that file may be uploaded again (at most 3 attempts).
    - Files are written through `download.rs` (`O_EXCL`, `O_NOFOLLOW`, `RENAME_NOREPLACE`, partial files
      removed on drop).
    - Progress is reported as `Changed(id, "transferring", {done, total})`, throttled like Quick Share.
    - The transfer finishes when every accepted file has arrived, or fails after 30 s with no upload
      progress.
  - One LocalSend session at a time (a second prepare-upload while one is open → 409).
  - No auto-accept or trust for LocalSend, ever (Mythos M1): the trusted-phone shortcut is Quick-Share-only.
  - PIN: we never ask for one.
- **Send** (Shell-only, as today).
  - `PrepareFiles`/`StartTransfer` and `SendText` with an `ls-` target go through `client.rs`.
  - prepare-upload with our info: we wait for the answer under Quick Share's send consent limit, and
    show the same "waiting" state.
  - Then the files are uploaded one at a time from `send_files.rs`'s reader (Content-Length set), with
    `sha256: null`, and progress is reported the same way.
  - Text: one `text/plain` file with the text as `preview` (≤ 1 MiB). Done on 204.
  - Peer answers mapped to `Finished` reasons:
    - 403 → `declined`. 401 → `pin-required`. 409 → `busy`. 429 → `busy`.
    - Connection errors, or a fingerprint mismatch → `connect-failed`.
  - `CancelTransfer` → `POST /cancel?sessionId=` (best effort), then `canceled`.
  - One outgoing LocalSend transfer at a time (the shared `outgoing` semaphore is fine).
- **Limits** (Mythos M3/M7 pattern: a LAN host can't block Quick Share or Phone Link).
  - LocalSend has its own `IncomingLimit` (2 pending offers, one per IP, the 10 s cooldown after a decline).
  - At most 16 open TCP connections, 4 per IP. Each connection gets 10 s to finish the TLS
    handshake and the request head. Headers are capped at 16 KiB.
  - Discovery: ignore datagrams over 4 KiB, ignore more than 20 per second from one IP (counted, not
    timed by a poll), and keep at most 32 peers.
  - It never touches Quick Share's `IncomingLimit` or `lan.rs`'s handshake budget.
- **Errors.** `Errors["localsend"]` is `port-busy`, `multicast-unavailable` or `tls`. These are journal warnings
  once per kind; Quick Share keeps working.
- **Test knobs** (`connect-test` feature and env only, like the Quick Share knobs):
  - `ANDROMEDA_CONNECT_LS_PORT`.
  - `ANDROMEDA_CONNECT_LS_MULTICAST` (an addr:port to use instead of the group, which can be a
    unicast address so the test runs in the namespace without multicast routing).
  - `ANDROMEDA_CONNECT_LS_DISABLE=1`.

### Mythos audit check (2026-11-21, Claude)
LocalSend adds a new unauthenticated LAN listener, so it must not undo the merged audit fixes
(`mythos-audit/findings.md`; daemon fixes S1-S4 in d49f4fb2):
- **S1 / M2** Shell-only approve/send: LocalSend transfers use the same `AnswerTransfer` (accept
  is `authorize_shell`) and `PrepareFiles`/`StartTransfer`/`SendText` (Shell-only). No new
  D-Bus method; `Protocol` is a read-only property.
- **M1** IP-based trust: LocalSend never auto-accepts, so it adds no IP-trust path.
- **S2 / M3** pending-offer flood: a separate, smaller budget per protocol, one offer per IP, disk
  reserved after consent. A LocalSend flood can't starve Quick Share's four slots or the reverse.
- **S3 / M4** connect-out before consent: the client only dials an address that announced itself
  or registered with us, only on our own subnets (same check as `bwu.rs` `valid_v4` + an own-subnet
  test), and only when the Shell asked to send.
- **M7** handshake budget: the limits are separate from `lan.rs`.
- **File-name rules** ("checked and found sound"): reused unchanged.
- **New surface to review**: the HTTP server (hyper), JSON parsing of peer data, the token check, and
  the client verifier. Codex's security review runs on 6A and 6B. A Mythos pass is proposed
  to the user (promo credit), and isn't run without their OK.

### 6A: discovery and receive (daemon)
TLS identity, multicast + `/register` discovery, the server routes `register`, `info`, `prepare-upload`,
`upload` and `cancel`, the receive path, limits, `Protocol` on `Nearby`, `Medium` "localsend",
`protocol` in `Info`, and the test knobs.

### 6A Rev 1 (2026-11-21): stream uploads to disk, real size limits (Claude review of de435845)
The Design section's "`payload.rs` `MAX_FILES` / `MAX_BYTES`" was wrong. `MAX_BYTES` (1 MiB) is Quick Share's cap on an
in-memory bytes payload such as text, not its file limit. 6A applied it to the total of a LocalSend offer, and
`server.rs` buffered every upload in memory before handing it to the download worker. That made photos and video
impossible, and it holds memory for a peer.
- **Limits.** At most `MAX_FILES` (1000) files per offer. File sizes and the total are checked `u64` sums (overflow →
  400). Free space is checked after consent exactly as Quick Share does (`download.rs`, `SPACE_FLOOR` 512 MiB). There's
  no other byte cap. A text message's `preview` stays ≤ 1 MiB (`MAX_BYTES` is right there).
- **Streaming.** Each upload body is written chunk by chunk through the download worker as it arrives (bounded
  channel, so a slow disk back-pressures the TCP stream). The hash is updated per chunk. Nothing holds more than one
  chunk (≤ 512 KiB) per upload in memory.
- **Wrong size or hash.**
  - More bytes than declared → 400 at once.
  - Fewer bytes (the body ended early) → 400.
  - sha256 mismatch → 422.
  - In all three cases that file's staged part is truncated back to empty (a new `Download` operation, e.g.
    `restart(file)`, which keeps the `O_EXCL`/`O_NOFOLLOW` handle and resets the offset). The file stays pending, so
    the sender may upload it again; the third failure fails the transfer. Nothing reaches the final name before its
    bytes and hash check out.
- **Progress** counts committed bytes. After a restart, the bytes of the failed attempt are subtracted from `done`.
- Tests: a 64 MiB upload completes with peak RSS growth well under 64 MiB (or a unit test asserting chunks reach the
  worker before the body ends); the restart-after-mismatch path, including the final file's content and no leftover
  part; overflow of the size sums; the text preview cap.

### 6B: send (daemon)
`Nearby` targets from discovery, the client verifier, and send for files and text, with progress,
cancel and the answer mapping.

### 6B Rev 1 (2026-11-21, Codex review of 6A+6B, Claude-verified)
1. `connect-localsend-test.py`: the oversize-body fixture is `2 MiB + 1` (the cap moved to 2 MiB in 6B).
2. **Sender cleanup.** After a session id is received, every unsuccessful exit (read error, upload refused,
   timeout, not only Cancel) sends a best-effort `POST /cancel?sessionId=` (2 s limit) before reporting the
   original reason. The receiver then frees its one session at once.
3. **Prepared send keeps its peer.** `PrepareFiles` captures the LocalSend target (address + fingerprint) and the
   sender handle with the transfer, so discovery expiring between `PrepareFiles` and `StartTransfer` doesn't fail
   it. Feature disable still cancels it through the stop signal.
4. **Text size on the wire.** The receive cap stays 2 MiB. The sender serializes the prepare-upload body before
   returning a transfer id. If it's over 2 MiB (escape-heavy text), `SendText` fails with the new reason
   `text-too-long` and never sends. 6C maps it to "This text is too long to send".
   - Unit test: 1 MiB of line breaks.
5. **Multicast fallback.** When an `announce: true` gets no HTTPS `/register` attempt (an http-only peer, or the
   reply slots are full), answer with the `announce: false` multicast reply at once, under the same per-IP
   discovery rate limit.

### Phase 6 Mythos fixes (2026-11-21, `mythos-audit/findings-1121-localsend.md`, 0 critical / 0 high / 3 medium)
- **M1, offer-then-cancel loop.** A sender cancel or disconnect while an offer is still pending puts that IP on
  the same 10 s cooldown as a decline. The extension plays the failure sound (3C-10) only for transfers the user
  accepted, or for sends we started, never for an offer withdrawn before an answer (Quick Share too: same rule). No
  "Couldn't receive" card for an offer that never got an answer; the chip just goes away.
- **M2, no dial before consent.** We never open a connection in answer to an announcement. Every `announce: true` gets
  the `announce: false` multicast reply at once, under the discovery rate limit (the protocol allows it, and the
  official app registers peers from it). `client::register` is used only while the Shell runs discovery for a send,
  and then only toward peers that passed the interface filter. LocalSend's interface list uses the same
  tun/wg/docker/virbr/bridge filter as Quick Share (`upgrade.rs` `eligible_interfaces` or its helper).
- **M3, peer-table squatting.** At most one LocalSend peer per source IPv4 address (the newest announcement
  replaces the older one). The 32-peer cap stays.
- **Cancel while waiting for the receiver to accept** (found 2026-11-21 in the cancel test): with no session id yet,
  `CancelTransfer` sends `POST /api/localsend/v2/cancel` with no `sessionId` (the official receiver accepts a cancel
  from the same IP while a prepare-upload is pending), so the phone's accept prompt closes. Our receiver does the same:
  a cancel with no sessionId from the IP of a pending offer withdraws it (with the M1 cooldown).
- **L2, listener only for our subnets.** The HTTPS listener drops connections whose source isn't on a subnet of an
  eligible interface, before TLS.
- Deferred (morning list): L1 target shadowing (the send fails safely), L3-L6, L7 (3C Rev 9's 5 GHz channel in the
  plaintext ConnectionRequest), and a row discriminator the peer can't choose (M3's second half). L1 and L3-L7: see "Phase 6 lows" below.

### Phase 6 final review fixes (2026-11-21, Codex review of the branch)
- `DiscoveryFailed` is published only after every transport failed, LocalSend included: a LocalSend that's still
  starting (identity, multicast join) counts as pending, and LocalSend becoming ready clears a failure.
- HTTP-only LocalSend peers aren't counted in `HiddenNearby` (that count means "a Quick Share phone set to Contacts", and its
  card's advice can't help a LocalSend peer). They're ignored, with one debug log per peer.
- When the send panel is closed, the result notification uses the same mapped text as the panel for `pin-required`,
  `busy` and `text-too-long` (`lib/quickShare.js`).
- `text-too-long` from `SendText` (a D-Bus `InvalidArgs` before a transfer id) is only reachable from callers that send
  text. If the Shell has a text-send path, it maps that error to the same text; if it has none, nothing to do.

### Phase 6 lows (2026-11-21, `mythos-audit/findings-1121-localsend.md` L1, L3-L7; Claude, user away)
Re-check each finding against the current code first (random `ls-<32 hex>` row ids landed after the audit, a5f9fba1).
Where a finding no longer applies, say so in the commit message and skip it.
- **L1, no takeover of a proven peer.** A peer entry whose fingerprint was proven by TLS (a `/register` with a
  client certificate, or our own `register` call that pinned the server certificate) is *proven*. A multicast
  datagram or an unauthenticated `/register` with the same fingerprint must not change a proven entry's address or
  alias; it only refreshes the entry if it comes from the same address. Where two entries tie for a row, the proven
  one wins.
- **L3, one multicast reply per second.** Coalesce the `announce: false` answers: an `announce: true` that arrives
  within 1 s of our last reply sets a pending flag, and one reply goes out when that second ends. One multicast
  reply serves every asker, so nothing is lost. The per-IP limit stays.
- **L4, coalesced registry sync.** LocalSend's peer changes reach the shared Nearby registry at most every 500 ms
  (leading edge at once, then one trailing sync with the latest state). A burst of alias changes costs at most two
  D-Bus remove/add cycles per second, and the registry mutex is held for one sync.
- **L5, own pool for outgoing registers.** If our outgoing `register` calls still take inbound connection slots,
  give them their own pool of 4, so inbound receive always has its 16 slots (4 per IP). If they don't (M2 moved them
  to send discovery only), skip it.
- **L6, minimum upload rate.** Replace "any byte resets the 30 s idle timer" with a rate floor. An accepted upload
  fails when fewer than 16 KiB arrive in a 30 s window, with the reason the idle timeout uses today, the `.part`
  file removed and the reservation released. A real sender that is merely slow (a phone on weak Wi-Fi) clears 16 KiB
  in 30 s with ease.
- **L7, accepted trade-off.** The 5 GHz channel stays in the plaintext `ConnectionRequest` (3C Rev 9). The Pixel
  decides `use5Ghz` from that request's metadata (`qs-merge-1119/rev9-5ghz-phone-evidence.txt`), the channel is
  visible over the air in the access point's beacons anyway, and moving it can't be checked against a real phone
  while the user is away. Restore the test that keeps every other Wi-Fi detail out of the plaintext request: no
  SSID, BSSID, passphrase, IP or MAC, and no channel other than the current station channel.
- **Still deferred:** a row discriminator the peer can't choose (M3's second half) is a visible UI change; it waits
  for the user.
- **Tests:** a unit test for each change:
  - a proven entry is kept against a datagram from another address;
  - three announces in one second give one reply;
  - ten alias changes in 100 ms give at most two syncs;
  - a 1-byte-per-29 s upload fails within about 30 s, while a 64 KiB/s upload passes;
  - the L7 plaintext check.

  `tools/connect-test.sh --localsend` and `--quickshare` still pass.

### 6C: the extension
- Send panel: a LocalSend target shows the subtitle **LocalSend** under its name (the same secondary
  label style Quick Share targets use for their status). It sorts after Quick Share targets of the same kind.
- Send and receive panels show no confirmation code (PIN) for LocalSend transfers; LocalSend has none.
- Receive chip and notification: unchanged. Text and files read the same. The subtitle reads
  "LocalSend" only where the panel already shows a transport (if `Medium` is shown).
- Errors:
  - `text-too-long` reads "This text is too long to send" (6B Rev 1).
  - `pin-required` reads "Turn off the PIN in LocalSend on <name>".
  - `busy` reads "<name> is busy with another transfer".
- Detail page (spec 59 `quickSharePage.js`): one secondary line under the visibility rows reads "iPhone and
  other devices can share with this computer using the LocalSend app on the same Wi-Fi."
- `lib/quickShare.js`: `Protocol` passes through `updateQuickShareDevices`. Unknown or missing means quick-share.

### Tests
- Unit tests (cargo):
  - The fingerprint (uppercase hex of the DER).
  - Announcement and register JSON, both ways: unknown fields ignored, missing nullable fields accepted, oversize refused.
  - The prepare-upload limits.
  - The upload token, IP and size checks, and sha256 422 with a retry.
  - The 204 text path, the consent timeout (403), sender cancel while pending, and 409.
  - Hidden: only `/register` while discovering.
  - The per-IP and total limits, and the multicast rate cap.
  - Send: the answer mapping, and the fingerprint-pin mismatch refused before any request.
- `tools/localsend-peer.py`: a small Python fake peer using only the standard library (ssl, http.client,
  http.server, socket). Self-signed certificate via `openssl` if `ssl` can't make one. It can:
  - `announce` (unicast to the knob address);
  - `send <files|--text>` (prepare-upload, then upload);
  - `receive --out <dir> [--decline|--pin|--busy]`.
  `tools/connect-test.sh --localsend` drives it in the private namespace beside the daemon, with
  `fake-avahi` and Shell ownership as in `--quickshare`. It checks:
  - receive accept, decline, timeout, sender cancel, a wrong token, a wrong IP (a second address
    in the namespace), oversize, sha mismatch then retry, and a text message;
  - send files, send text, declined, pin-required, and cancel mid-upload;
  - a non-Shell caller refused for accept and send (S1);
  - a LocalSend flood (3 pending from 3 IPs) not blocking a Quick Share receive from the
    existing peer (M3).
- Interop (Claude): the official LocalSend app (Flathub `org.localsend.localsend_app`, user
  install) runs in a nested shell on the same host, with connectd on `ANDROMEDA_CONNECT_LS_PORT`
  53318. It checks that discovery works both ways and that a laptop→app send with the app's
  Quick Save is accepted.
- Real check (user): an iPhone with LocalSend on the same Wi-Fi, both directions, files and text.

## Out of scope
Messages/SMS, app streaming, Google-account-based Quick Share visibility (contacts),
Windows' Quick Share binary.

## Phase 0 review notes (2026-11-14, carry into Phase 1)
- Built and merged: bounded packet parser (512 KiB line cap checked first, depth 32 scanned before
  serde, single-line JSON), identity validation, zbus service with persisted state (0700/0600,
  atomic rename + fsync, symlinks refused, fails closed), ECDSA P-256 identity on first feature
  enable, idle exit, journald logging, D-Bus + systemd user unit, meson `connect` option, vendor
  tarball for RPM, cargo-deny licenses/bans, `tools/connect-test.sh` (PASS outside the sandbox).
- Phase 1 must add: caps on `incomingCapabilities`/`outgoingCapabilities` (count ≤ 64, each ≤ 64
  ASCII chars) and validate `deviceType` against the protocol's set; socket readers must enforce
  `MAX_LINE_BYTES` while buffering (the parser assumes it).
- Service templates live in `data/dbus-1` and `data/systemd`; `helper/treehash.py` excludes them
  (and `connect/`) from the extension tree so they are never copied into the extension folder.
- `tools/connect-test.sh` must use grep, not ripgrep (not installed on the target system).

## Phase 5 (detail, 2026-11-18): setup, settings, notices and docs
User, 2026-11-18 ~02:10: "Start next phase of quick share ... do your best to continue without my
input. Test with nested shell too." Phase 4B (Wi-Fi Direct / hotspot) still waits for the Pixel log
and the user's decision on joining the phone's network, so this is Phase 5 from the roadmap.
Decisions marked (Claude) can be changed. Builds on master (branch `quickshare-setup`), independent
of the unmerged Phase 3/4A branches. Publishing the public repo is **not** part of this run: it is
outward-facing and waits for the user.

### 5A: first-run setup (spec 29 Rev 4)
- **Quick Share row, default on.** Tools page, first row: `Quick Share`, `Share files with nearby
  Android phones and computers`, key `quick-share-enabled`, default from the schema (on).
- **Phone Link is an opt-in add-on (Claude).** The Phone Link row follows Quick Share, subtitle
  `Battery and notifications from your Android phone. Needs the KDE Connect app on the phone`, and
  its setup default is **off** on both paths. Only setup's default changes: the schema default of
  `phone-enabled` stays `true`, so existing installs keep Phone Link. `defaultChoices` takes a
  per-row override for this (setup default `false`), and the Test finished/dry-run line and the
  applied settings write `phone-enabled=false` explicitly when it is off (it differs from the
  schema default, so the existing "differs from default" rule already writes it; check).
  The conflict subtitle (`<GSConnect|KDE Connect> is running. Turn it off to use Phone Link`) still
  replaces the subtitle when a conflict is found.
- **Show my phone's files in Files.** New schema key `phone-files-enabled` (b, default `true`,
  summary `Mount a connected phone's files in Files`). Setup row directly after Phone Link,
  visible only while Phone Link is on: `Show my phone's files in Files`, `Your phone appears in
  Files while it's connected`, key `phone-files-enabled`, default on. The `sshfs` package is
  pending only when Phone Link **and** this row are on (today: Phone Link alone).
- `normalizeChoices`: saved choices without the new keys take the defaults above (Phone Link off
  only for a saved choice set that lacks `phone-enabled`; a saved `true` stays).
- Card size is fixed (560x520); the Tools page scrolls already. Every new subtitle must wrap, not
  clip, at Large Text 1.25 and 1.5.

### 5B: settings (preferences, drawer search, runtime)
- **Runtime.** `features/phone.js` passes `running && phone-files-enabled` to
  `devices.setFilesEnabled(...)` and re-syncs on `changed::phone-files-enabled` (connectObject, cleaned
  in disable). Turning it off unmounts the phone like a disconnect does (existing `_clearFiles`); the
  phone panel's Files action is hidden while off (`actions.mount` already follows `_filesEnabled`).
- **Preferences** (Devices page): the Phone Link expander gets one row, `Show my phone's files in
  Files`, `Your phone appears in Files while it's connected` (`_switch` on `phone-files-enabled`).
  The Phone Link expander's subtitle becomes `Battery and notifications from your Android phone`
  unchanged otherwise.
- **Drawer search** (`lib/settingsIndex.js`): entry `phone-files`, page `phone`, pageTitle `Devices`,
  title/subtitle as the row, keywords `['phone', 'files', 'sftp', 'mount', 'android']`, key
  `phone-files-enabled`, kind `switch`, `requires: ['phone-enabled']` (match how other nested rows in
  an expander declare it; `tools/settings-index-test.js` checks every real row has one entry).
- One key + one prefs row, as AGENTS.md requires; `glib-compile-schemas --strict --dry-run`.

### 5C: notices and docs
- `NOTICE.md`, new rows in the third-party table:
  - `rquickshare rqs_lib` (Martichou and contributors, github.com/nozwock/rquickshare `c9ac93f5`):
    `connect/quickshare/src/` is a port of its protocol code (rewritten, not copied verbatim), GPL-3.0;
    the combined work is GPL-3.0 (Andromeda is GPL-3.0-or-later; `connect/quickshare` is
    GPL-3.0-only, say so).
  - Nearby protocol buffers and their prost output under `connect/quickshare/src/proto/`.
    Five unmodified schemas in `connect/quickshare/proto/` carry Copyright 2020 Google LLC
    and Apache-2.0. The sixth, `wire_format.proto`, carries Copyright 2020 The Chromium Authors
    and BSD-3-Clause. Keep the original headers.
  - KDE Connect protocol: Phone Link implements the protocol (no KDE code copied); a sentence, not a
    table row, unless a file was adapted (check `git log` of `connect/daemon` for "adapted"/"port").
  - Check `connect/quickshare/Cargo.toml` `license` and every source header agree with the above.
- `connect/README.md`: a short "Quick Share" section (receive, send, visibility, Bluetooth scan,
  trusted Phone Link devices, what is logged and what never is) and "Phone Link" (KDE Connect app,
  pairing, files), plus the developer install (`tools/install-connect.sh`) and tests
  (`tools/connect-test.sh`). Facts only from this spec's Phase 1-2 sections and the code on master
  (Bluetooth transfers and bandwidth upgrade are on unmerged branches: mention them as coming, one line).
- `README.md`: a user-facing "Phone Link and Quick Share" paragraph (what each does, that Phone Link
  needs the KDE Connect Android app, that Quick Share works with Android's Quick Share on the same
  Wi-Fi), linking `connect/README.md`.

### 5D: daemon follow-up from Phase 1
`read_regular` (connect/daemon/src/state.rs) opens every path component with `O_NOFOLLOW`, so a
symlinked home ancestor (Silverblue's `/home -> /var/home`) blocks the legacy GSConnect import and any
other read under `$HOME`. Resolve the trusted prefix first: canonicalize the user's home directory
(and XDG config/data dirs it reads under) once, then walk only the components *below* that prefix
with `O_NOFOLLOW`. Paths outside a trusted prefix keep the strict walk. Unit test with a temp dir whose
"home" is reached through a symlinked ancestor, and that a symlink *below* the prefix is still refused.

### Tests
- `gjs -m tools/setup-test.js`: new rows, Phone Link default off, files row visibility, sshfs pending
  rule (Phone on + files on only), normalizeChoices with and without the new keys, dry-run lines.
- `gjs -m tools/settings-index-test.js`, `tools/run-unit-tests.sh`, `tools/lint.sh`, schema check.
- Phone files gate: unit test in the existing phone devices test (whichever covers
  `setFilesEnabled`) that the key off unmounts and hides `actions.mount`, and on re-mounts.
- `cargo test` for 5D (offline, vendored; `connect/vendor` may need `tools/vendor-connect.sh` — skip
  with a note if the vendor tree is absent and the cache can't build).
- Claude: `PROBE_MODE=setup` probe, nested `tools/nested.sh --setup` walkthrough at 1.667 with Large
  Text 1 and 1.25 (Tools page rows, Restart rows, Test finished list), nested preferences Devices page.

### Phase 5 review result (2026-11-18, Claude)
- Built by Codex on `quickshare-setup`; three review rounds. Fixed: symlinked default XDG dirs
  (effective XDG config/data dirs pinned, `O_NOFOLLOW` below them), setup fonts follow Large Text
  (pt sizes, Pango line heights reapplied after St's restyle and scaled by the buffer scale; the
  scale-1 look is unchanged), setup rows grow with wrapped subtitles (St's CSS `min-height`
  replaced the measured minimum; rows use `SetupRowLayout` with `-andromeda-row-min-height`), the
  `tools/andromeda-test` preview kept in sync, Test finished lists a saved phone-files opt-out.
- Nested-verified at 2560x1600, 1.667, text 1 / 1.25 / 1.5: Tools rows, Restart rows, Devices prefs.
- `tools/connect-test.sh --quickshare` PASS; the Phone Link stage needs `kdeconnectd` as the fake
  phone, which is not installed on the dev machine since 2026-11-17.
- **Open (low):** reads use the pinned directory descriptor while identity creation and atomic
  renames still go by path, so replacing `~/.local/share` while the daemon runs (a backup restore)
  could make it serve one certificate and save another until restart. Fix: route every store
  operation through the pinned descriptor.

## Nearby chip (2026-11-21, user request): the "nearby device is sharing" notification becomes a top-bar chip

User decisions (2026-11-21): the message-tray notification **A nearby device is sharing** (2A-2's `NearbySharing`,
`QuickShareFeature._nearbySharing`) is replaced by a short-lived chip in the top bar that grows in and collapses out with
the send/receive chip's motion (2C Rev 2 / 3C-8, board `QuickShareSendB`; no new mockup). Clicking it **becomes visible
for 10 minutes**. It stays **8 s**.

1. **When it appears.** Same trigger and limits as today: a `nearby` signal while in the user session (not locked),
   visibility `hidden`, at most once per 600 s (module-level `lastNearby`, kept across disable/enable). New guards, each
   of which drops the sighting **without** consuming the 600 s window: banners off (`show-banners` false, Do Not
   Disturb), the primary monitor in fullscreen, `canAnimateChip()`'s panel checks failing because the top bar is hidden,
   or a send or receive chip already present (`statusArea['andromeda-quick-share-send'|'-receive']`). The overview being
   open does not block it (the top bar is visible there). No notification is posted any more, in any case; the
   `nearbySharingNotification()` helper is replaced (item 6).
2. **Look.** The existing chip: `.andromeda-share-chip` button with the `.andromeda-share-chip-pill` (24 px accent pill,
   14 px Swoop Share icon, 9.75 pt semibold label). Label **Device nearby**. Width comes from the label's preferred size
   (Large Text grows it); no new CSS sizes unless one is needed, and then in logical px.
3. **Placement.** Status-area role `andromeda-quick-share-nearby`, in `_rightBox` just before the Quick Settings
   indicator (the send and receive chips, if they come later, go before it as they do today).
4. **Motion** — the same values as the send chip, reusing its code, not a copy:
   - In: after the collapsed chip has painted once (`after-paint`), the container's width eases 0 → natural over
     250 ms on `STANDARD` (`easeChipWidth`), clipped, then opacity 0 → 255 over 100 ms linear; insensitive until it
     finishes.
   - Out: opacity → 0 over 100 ms linear while the width eases → 0 over 250 ms `STANDARD`, insensitive, then destroyed.
     Its leave joins the shared `leavingChips` set so `finishQuickShareChipLeaves()` ends it too.
   - Animations off, reduced motion, or `canAnimateChip()` false: it appears and goes without motion.
   - Implementation: export the pieces the panels already use from `features/quickSharePanelBase.js`
     (`QuickShareChip`, `canAnimateChip`, `easeChipWidth`, `releaseChipWidth`, the `leavingChips` bookkeeping) and put the
     nearby chip in a new `features/quickShareNearbyChip.js` class. The send and receive chips' behavior must not change
     (no refactor of `QuickSharePanelBase` beyond the exports).
5. **Lifetime.** An 8000 ms `GLib.timeout_add` starts when the in-motion finishes (at once without motion). When it
   fires while the pointer is over the chip (`track_hover`/`hover`) or the chip has key focus, the chip waits; it
   collapses 1500 ms after the pointer leaves and focus moves away. Removed with motion when that timer ends.
   Removed **at once, without motion**, on: the primary monitor entering fullscreen, `monitors-changed`, the session
   mode changing away from the unlocked user session, the feature turning off or `disable()`. Removed **with motion**
   when: visibility leaves `hidden` by any other path (Quick Settings, preferences), an incoming offer arrives, or a send
   panel opens.
6. **Click.** Primary button press, touch begin, or Return/KP_Enter/space with focus (the panels' chip handlers):
   `this._service.setVisibility('everyone-temporary')` (the old notification action), once. The label changes to
   **Visible for 10 min**, the width eases to the new natural width (`_growChip`'s retarget behavior), the chip goes
   insensitive, and it collapses out 2000 ms later. The visibility change caused by its own click does not trigger the
   immediate removal of item 5. Other buttons propagate. Text comes from a pure helper in `lib/quickShare.js`, e.g.
   `nearbySharingChip()` → `{label: 'Device nearby', confirm: 'Visible for 10 min', accessibleName: 'Swoop Share: a
   nearby device is sharing. Activate to become visible for 10 minutes', confirmName: 'Swoop Share: visible for 10
   minutes'}`; no new "Quick Share" user-visible string (the branding test flags it).
7. **Accessibility.** `Atk.Role.PUSH_BUTTON`, accessible name from the helper (updated on click), the label
   `REDUNDANT_OBJECT`, `stableTree(chip.container)` like the panels' chips. No sound (the notification had none).
8. **Lifecycle rules (AGENTS.md).** Every timeout removed, every signal disconnected (`connectObject`/`disconnectObject`),
   the chip destroyed in `disable()`; no work in the constructor; nothing sized from `notify::width` or allocation;
   `container.allocation` read, not `get_allocation_box()`. Fullscreen guard: the chip lives in the top bar, which is
   hidden in fullscreen; item 5 removes it on entering fullscreen. No `disable_unredirect()`.
9. **Tests.**
   - `tools/quick-share-test.js`: the helper's strings; the old notification helper is gone.
   - `tools/probe/quickShare.js` (targeted quick-share probe, scale 1, 1.667 at 2560x1600, and 2): emit `nearby` on the
     feature's service with visibility `hidden` → no notification in `feature._notificationSource`, the chip at role
     `andromeda-quick-share-nearby` before Quick Settings, its arrival checked with the existing `checkChipArrival`, label
     fits (`checkLabelFits`), a second `nearby` within 600 s does nothing; click (pointer press via the virtual pointer)
     → `setVisibility('everyone-temporary')` called once, label **Visible for 10 min** fits, chip gone ~2 s later. With
     a shortened timeout hook (e.g. a module-level `NEARBY_CHIP_TIMEOUT` the probe can lower, or an exported setter):
     the chip collapses on its own and its role is cleared. Banners off → no chip and the window is not consumed.
     Fullscreen or disable while shown → gone at once, no CRITICALs. Screenshots under `PROBE_MODE=shots` of the chip at
     1.667 in light and dark.

### Nearby chip Rev 1 (2026-11-21, Codex review of ee119c01, Claude-verified)
1. **Confirm only on success.** `setVisibility('everyone-temporary')` resolves `false` when connectd rejects or can't
   save it. The click makes the chip insensitive and waits; on `true` it shows **Visible for 10 min** and collapses
   2000 ms later; on `false` it restores **Device nearby** and its accessible name, becomes sensitive again, and restarts
   the 8000 ms lifetime so the user can retry. A result arriving after the chip is gone is ignored.
2. **Any fullscreen monitor drops the sighting** (item 1's guard now checks every monitor, not just the primary), without
   consuming the 600 s window: Shell's `ease()` holds `disable_unredirect()`, which would interrupt a game's direct
   scanout on a secondary monitor. Entering fullscreen on any monitor removes a shown chip at once.
3. **Overflow activation.** The top-bar overflow menu (`features/panelOverflow.js`) sets the chip `reactive = false` and
   forwards presses and keys to it. Gate `_confirm()` on the chip's own ready state (arrival done, not confirming, not
   leaving), never on `reactive`.
4. **Tests.** `tools/quick-share-test.js`: a `false` result restores the chip and a later click retries; a forwarded key
   press with `reactive = false` confirms; a sighting with a fullscreen secondary monitor shows nothing and doesn't
   consume the window.

### Nearby chip Rev 2 (2026-12-04, user report, 1.0 Beta 5.0.1)

User: clicking the "Device nearby" chip turns sharing on, but then clicking **Visible for 10 min** "does nothing".
Item 6 made the confirmed chip insensitive and gone after 2000 ms; it should lead to the controls.

1. After a successful `setVisibility('everyone-temporary')` the confirmed chip stays **sensitive** (reactive,
   focusable, `track_hover`) with label **Visible for 10 min** and accessible name **Swoop Share: visible for 10
   minutes. Activate to open Swoop Share settings** (`nearbySharingChip().confirmName`).
2. Its lifetime is **4000 ms** (was 2000), started when the grow motion ends (at once without motion), with the same
   hover/key-focus hold as item 5: while hovered or focused it waits, and collapses 1500 ms after the pointer leaves
   and focus moves away.
3. Primary press / touch begin / Return, KP_Enter, space on the confirmed chip: remove the chip with motion (the
   normal out motion) and open Quick Settings with the Swoop Share tile's menu (the visibility options) exactly like
   the D-Bus `OpenSettings` path: `openQuickSettings(feature, extension, () => tile.menu.open())`. The chip gets this as
   a callback from `QuickShareFeature` (constructor argument `onOpenSettings`); it never imports Quick Settings itself.
   Once only (a second press during the out motion does nothing).
4. Everything else in items 1–6 and Rev 1 is unchanged (the first click still only calls `setVisibility` once; the
   visibility change from that click still doesn't remove the chip).
5. Probe (existing nearby chip step): after the first click, the chip is sensitive with the new accessible name;
   hover holds it past 4 s; a click opens Quick Settings with the Swoop Share menu open and the chip gone; keyboard
   Enter does the same; at s1667 and s2.

## Security lows (2026-11-23)

N6, N7. Station lock acquisition times out after two seconds. The helper ignores terminal
interruption and suspension signals through reconciliation. Station subprocesses run in
separate sessions so terminal signals cannot reach them even when a tool like `nmcli` installs
its own SIGINT handler. Each command retains its two-second timeout and any inherited station
lock descriptor.

11-19 L9. Only the verified GNOME Shell connection can import legacy pairings, once after
adopting the legacy identity.

11-19 L13. Connectd delivers up to eight tray updates per second per paired device and keeps
at most 64 pending and 64 live tray items per device. Pending updates for the same item
coalesce, and the timer runs only while items are pending. Capacity eviction withdraws
the oldest displayed item and preserves its queued update. Cancellations remove both
queued and displayed items. Connectd checks the 512 KiB byte cap and the 1024 px side
cap from PNG IHDR or JPEG SOF headers. Icons that fail the checks keep the themed
phone icon. Accepted bytes go unchanged to GNOME 51's sandboxed glycin loaders.

When a device's notification store is full (64), the oldest notification is dropped entirely, including an update still queued; only the tray's display cap preserves a queued update.
Header checks bound size only; an image that passes them but fails to decode shows no icon rather than the themed one.
Connectd never writes icons to disk; GNOME Shell's own notification store may persist a posted notification (with its icon) until it is withdrawn, which is why withdrawals are retried.

11-19 L8. Device labels and call contacts strip Unicode controls and invisible formatting
characters before reaching the Phone Link UI, including pairing prompts. U+2028,
U+2029, newline, carriage return, and tab each become one space before truncation.

### Phone Link follow-ups Rev (2026-11-24)
User 11-24: "do all of these" (follow-ups left by the 11-23 pairing and security rounds).

**1. Panel pairing deadline.** Removes the spec 29 Rev 8e known limit "if the phone drops and reconnects before the
panel refreshes during an outgoing request, the panel keeps 'Waiting for your phone' until Cancel".
- While the Phone Link panel shows an outgoing request (`state === 'pairing'`, not `incoming`), it holds one GLib
  timeout of 35 s keyed by that request's `id` + `key` (5 s past the daemon's 30 s expiry, so the daemon's own idle
  update normally wins). A new key, an incoming request, any other state, panel close, feature disable and destroy
  remove it; nothing else polls.
- On expiry, if the same `id` + `key` is still the panel's outgoing request: call `cancelPair(id, key)` (the keyed
  cancel, so a newer request is never declined), call `devices.refresh()`, and show the device row's existing
  `Couldn't pair` failure state (with the existing failure sound, if the panel plays one for a failed pairing; no new
  sound) instead of `Waiting for your phone`. `Try again` works as after any failed pairing.
- The setup page's own 30 s timeout (spec 29) is unchanged.

**2. Themed fallback for a phone icon that fails to decode.** Removes the 11-19 L13 note "an image that passes
them but fails to decode shows no icon rather than the themed one".
- Phone notifications from connectd whose `gicon` is a `Gio.BytesIcon` are checked once, off the main thread, with the
  same sandboxed loader GNOME 51 uses for icons (glycin, through `St.TextureCache`/`Gly` async API; never GdkPixbuf
  and never a synchronous decode in the Shell). If loading fails, the notification's `gicon` becomes `PHONE_ICON`
  (the themed fallback `features/phone/notifications.js` already uses for `smartphone`), and the card/banner that is
  already showing updates.
- Bounded: at most one check per distinct icon bytes in flight (identical bytes share the result; keep a small cache
  of failed/OK byte hashes, ≤ 64 entries, cleared on disable). A notification destroyed while its check runs is left
  alone. disable() cancels pending checks.
- If no async off-thread way to learn a decode failure exists in GNOME 51 GJS, stop and report instead of building one.
- Known limit (review 2, accepted): an incoming request with the same timestamp as the expired outgoing one has the same
  key, so a deadline cancel already in flight can decline it (spec 29 Rev 8e limit; fixing it needs a direction-checked
  daemon cancel); the phone user taps again.
- Known limit (review 2, accepted): a phone that turns unreachable right at the deadline loses its row, failed or not
  (spec 29 rule); when it returns it shows `Pair`, not `Couldn't pair`.

### Firewall Rev (2026-12-14, user request): ufw

CachyOS turns ufw on and denies incoming connections, so phones can't reach Phone Link or Swoop Share while setup says
`Ready to connect a phone`. Setup and Settings offer to open the ports. Only ufw is handled: Fedora Workstation's firewalld already
allows these ports, and Ubuntu ships ufw turned off but is covered if someone turns it on. Rules change only after the user allows it.

**Frozen (user, 2026-12-15).** The ufw support (sections 2 to 5) stays in and working, but isn't developed further:
- **Still fixed:** devices still blocked after someone allows them, a ufw or distribution update that breaks it, security problems,
  and uninstall leaving Andromeda's rules behind or removing someone else's.
- **Not done:** new options, other firewalls, refactoring, and more review rounds for unusual rules people wrote themselves or rare
  timing cases. A reviewer's finding of that kind is added to this section as a known limit.

**1. Fixed Quick Share ports (connectd).** Every Quick Share TCP listener bound to port 0 today (`quickshare/mod.rs` main listener and
`lan_offer.rs` `bind`) first tries 24860 to 24867 in order and falls back to port 0 only when all eight are in use. Any other
bind error is returned as today. `ANDROMEDA_CONNECT_QS_PORT` still wins for the main listener. `lan_offer.rs` sets `SO_REUSEADDR` so a
port in TIME_WAIT can be used again. One shared helper for the range. No setting, on every distribution.

**2. Rules (helper).** File `/etc/ufw/applications.d/andromeda`, root 0644, with the managed sections:

```
[Andromeda Phone Link]
title=Andromeda Phone Link
description=Phones connecting to Andromeda Phone Link
ports=1716:1764/tcp|1716/udp

[Andromeda Swoop Share]
title=Andromeda Swoop Share
description=Files sent to Andromeda Swoop Share
ports=24860:24867/tcp|53317:53320/tcp|53317/udp
```

- `firewall-allow` accepts `phone`, `share` or both. **One state per feature, IP family and port group** (a port group is one
  `|` entry of `ports=`), decided by one function (`ufw_port_state`) from two lists that are read under the directory lock
  before the first step and again after every ufw call that adds or deletes, because any such call can make ufw load its
  saved rules again:
  - *saved*: the lines of `ufw status verbose` for exactly that traffic from `Anywhere`, in ufw's order: the application's rule
    (`1716/udp (Andromeda Phone Link)`, added by version 44) and the port rule (`1716/udp`), plain, `(log)` or `(log-all)`,
    with any comment. They say what ufw will run after a reload and whose a rule is: Andromeda's own is the port rule with
    `ALLOW IN`, no logging and the section title as its comment.
  - *running*: the lines of `iptables -w -S ufw-user-input` (`ip6tables` and `ufw6-user-input` for IPv6) that match exactly
    `-p udp -m udp --dport 1716` (`-p tcp -m multiport --dports A:B` for a range), with or without `-m comment --comment …`
    and with nothing else before the target. The jump to `ufw-user-logging-input` of a logged rule is skipped; the first
    remaining line decides: `-j ACCEPT` allows, anything else blocks. A failing `iptables` is an error. The helper looks for
    `iptables` where ufw's build does: `/usr/sbin`, `/sbin`, `/usr/bin`, `/bin`, `/usr/local/sbin`, `/usr/local/bin`.

  | First saved rule | First running rule | Saved port rule | State |
  |---|---|---|---|
  | `DENY`, `REJECT`, `LIMIT` | any | any | *held*: `ufw has its own deny rule for 1716/udp, so the firewall was left as it is` (the action and port that apply); *unsaved* with the same message while an `ACCEPT` still runs |
  | `ALLOW` | `ACCEPT` | any | *allowed*; the helper never changes these rules |
  | `ALLOW` | none or blocking | Andromeda's own | *stale*: delete it by name, which makes ufw load its saved rules again, then decide again |
  | `ALLOW` | none or blocking | someone else's | *held*: `ufw isn't running its saved rules for 1716/udp. Run sudo ufw reload, then try again.` |
  | `ALLOW` (application only) or none | blocking | none | *held*, same message |
  | `ALLOW` (application only) or none | none | none | *missing*: add the port rule |
  | none | `ACCEPT` | none | *unsaved*, same message: the allowance only runs, and a reload drops it |

  A wanted port that is held stops the run before the next step, and so does an unsaved port of either feature, since any change
  can make ufw load its saved rules. A missing rule is one call:
  `ufw allow proto udp from 0.0.0.0/0 to any port 1716 comment 'Andromeda Phone Link'` (`::/0` for IPv6; the comment is the
  section title). A rule is added at most once and a stale one deleted at most once in a run; a port that still isn't
  allowed after that fails the run with `ufw did not install all requested firewall rules`.
  The helper never adds with the application form: ufw expands that to every port, replaces the logging and comment of
  rules it meets, and backs a failed call out by application and family, which deletes allowances that were there.
- Order: read both lists, stop on a held port, save the profile before the first step, then one step and one read at a
  time until every wanted port is allowed, and save the profile from the last read.
  The profile `applications.d/andromeda` belongs to Andromeda as a whole: every save writes only Andromeda's sections and purge
  removes the file, so a section someone adds to it by hand isn't kept. Own profiles go into a file of their own.
  The profile on disk always has the full `ports=` line of each section. It is written to the hidden
  `.andromeda.stage-profile` (ufw skips hidden files) with mode 644, synced, renamed over the profile, and the directory is
  synced before the first rule, so neither an interrupted write nor a power loss leaves rules without their section. Each
  section ends with `# andromeda-allowed=` and the families in which every port group is allowed in both lists.
  Each ufw call that adds or deletes inherits the locked directory descriptor (`pass_fds`), so a ufw that outlives a killed
  helper keeps the lock until it exits, and purge or the next run waits for it.
- A failed run (a call fails, a port turns out held, an added rule isn't allowed in the next read) undoes nothing and ends in the same
  state as an interrupted one (SIGTERM, SIGKILL, power loss). Undoing means deleting, and each delete makes ufw load its saved rules
  again, which can drop or change rules that aren't Andromeda's. The rules added so far stay and carry the comment, the profile is whole and
  names only the families the last read confirmed (none if ufw or iptables can't be read), so the Firewall row offers Allow
  again. The next run adds only what is missing, and purge removes all of it. Only ports the person asked to open are ever left.
  A run that stops before its first change, also because the first read or the profile's save failed, leaves the profile's
  sections as they were; if the first read failed, none of them stays confirmed. A run that finds every port already allowed
  only saves the profile: if that save fails after the rename, the new section stays, since what it says is true.
- Missing or inactive ufw produces `ufw isn't turned on` before any changes. The helper uses existing ufw activation and never
  enables, reloads or resets it.
- `setup --firewall=phone,share` runs it as step `firewall`, after `login` and before `packages`, with the normal `STEP`/`OK`/`FAIL` lines.
- `purge`, also as `purge --package-erase`, reads `ufw show added` (it works with ufw off) and deletes Andromeda's rules of each
  saved section in each enabled family: port rules listed as `ufw allow [log|log-all] PORT comment 'Title'` for the section's
  port groups, one named rule per call, and application rules listed as `ufw allow [log|log-all] 'Title'` (from version 44; ufw
  has no single-rule form for these, so one call removes that application's rules of one family and logging kind). A rule for
  the same port with another comment or none belongs to someone else and stays.
  It reads `ufw show added` again before removing the profile. It warns and keeps the profile for a retry if
  deletion fails, a rule remains, or the check fails. When ufw's IPv6 support is disabled, the check also looks in `user6.rules`
  for saved IPv6 rules of both kinds, which ufw can delete only with that support enabled. With ufw absent, purge removes the
  profile alone. With no profile, purge has nothing to remove. `uninstall` (the login screen switch) leaves the rules alone.
- A symlink or non-regular file at that path is an error for `firewall-allow` and a warning for `purge`, as for other helper files.
- Not available on atomic systems, like the other system changes.

**3. Detection (no password).** `firewallStatus()` in `lib/compatibility.js` returns `{active, allowed}`: `active` when
`/etc/ufw/ufw.conf` has `ENABLED=yes` (either quote style, any case, last one wins) and `ufw` is found in PATH, `/usr/sbin` or `/usr/bin`;
`allowed` contains the features whose profile comments confirm every family enabled in ufw. A legacy section without a comment
counts as IPv4, so enabling IPv6 offers the action again. The helper verifies both families on the next allow and preserves the
IPv4 allowance if the IPv6 addition fails. Detection checks file type before reading and treats a missing, unreadable, symlinked
or non-regular profile, including a FIFO, as having no allowances. Reading ufw rules requires root, so an allowance changed by hand
is reflected in the profile when the helper next verifies the rules.

**Why any address.** The rules aren't limited to private address ranges: phones on the same Wi-Fi often use public IPv6 addresses, so such
a rule would break pairing for them. Fedora Workstation and KDE Connect's own ufw instructions allow the same. Pairing and every transfer still need
the person's approval or a trusted device. mDNS (5353) needs nothing: ufw's stock rules allow it.

**4. Setup.**
- Check page: the Phone Link row is `warn` with `Your firewall may block phones. Setup can allow them` when it is otherwise fine, ufw is active and
  `phone` isn't allowed. The conflict text for another KDE Connect app still wins.
- Ready page: when ufw is active and a chosen feature (Phone Link → `phone`, Swoop Share → `share`) isn't allowed, one more row
  under YOUR CHOICES, last: title `Firewall`. **It starts blocked: setup opens nothing unless the person presses it.** Value while blocked:
  `May block other devices · Tap to allow`; after pressing: `Allow Phone Link and Swoop Share`, or only the one that applies (`Allow Phone Link` /
  `Allow Swoop Share`). Clicking toggles it in place and keeps keyboard focus on it. The choice lives only as long as the setup dialog: it's
  never saved and never restored as allowed.
- Both states show this note above the password note:
  `Your firewall may block other devices. Allowing opens it for Phone Link and Swoop Share on every network, including public Wi-Fi.` (naming
  only the ones that apply). Only when allowed does it count for `_needsPassword()` and add the step.
- Step `firewall`, text `Opening the firewall`, weight 500, failure title `The firewall wasn't opened`. A failure shows in the results with Try again, as for
  other steps.
- Left blocked, or ufw inactive: no step and no argument.
- Connect your phone page: while ufw is active and `phone` isn't allowed (left blocked, or the step failed), the hint
  `Your firewall may block phone connections. You can allow them in Andromeda Settings, under Devices.` shows right away in place of the
  `Make sure KDE Connect is open…` hint.

**5. Settings, Devices page.** A row in the group with Swoop Share and Wi-Fi Direct's neighbors: visible only when ufw is active and an enabled
feature isn't allowed. Title `Firewall`, subtitle
`May block Phone Link and Swoop Share. Allowing opens it on every network, including public Wi-Fi.` (naming only the blocked enabled ones), button `Allow…`. It runs `firewall-allow` for those through the normal admin path, is insensitive
meanwhile, hides when done, and shows the helper's error as the subtitle on failure (a cancelled password dialog changes nothing). It
follows `phone-enabled`, `quick-share-enabled` and mapping; no file monitor or polling. Setup's `_checks` text isn't changed here.

**6. Docs.** README and FAQ: one sentence that setup can open ufw for Phone Link and Swoop Share, with the ports above.

Every screen says `may`: without root Andromeda sees ufw's setting, not whether it runs.

**Tests.** Helper tests use a fake `ufw` and cover each feature alone, adding the second, repeat, failure with and without a previous file,
inactive or missing ufw, symlinks, purge and `purge --package-erase`, and setup step order. The fake checks a legacy IPv4 allowance followed by an
IPv6 retry, IPv6-only purge, profile retention when deletion cannot be verified, and preservation of logged rules when a batch fails after repairing
a partial family. The fake follows ufw 0.36.2 (`frontend.py` `set_rule`, `backend_iptables.py` `set_rule` and `get_status`,
`parser.py` `get_command`): adding over a rule that differs in action, logging or comment replaces it, a failed application
call is backed out by application and family, and a delete with a comment needs the same comment. With an application rule, a
logged application rule from version 44 and someone's own logged port rule in place, and with IPv6 on and off, the tests fail
each rule position (saved by ufw or not), send SIGTERM after each ufw call of a run and after a failure, and check that the
earlier rules are unchanged, the profile keeps every port, the next run completes and purge leaves only the other person's rule.
They also cover a failure on the second missing TCP range with a commented UDP allowance, someone's own `allow`, `deny` and
`limit` port rules, and a saved IPv6 port rule with IPv6 support disabled. The fake keeps ufw's rule order and a
running chain of its own (a deletion or a replacing add loads the saved rules into it, a new rule is appended, the same add
is skipped, a failed or stopped add leaves it out), and a fake `iptables -S` prints that chain as iptables-save does.
A table test gives `ufw_port_state` each row above as status and chain lines, with unrelated chain lines around them.
Review 4: a saved allowance over a running deny ahead of the application's allowance is refused with both lists unchanged,
and a stale rule next to an application allowance that isn't running ends with one add. Tests: the order of mode, sync, rename and directory sync before the first `ufw allow`; a ufw
that sleeps after the helper is killed while purge runs; a retry after ufw and the helper stopped between saving and running a
rule; an add that ufw reports without running it; an application rule and someone's own rule that aren't running; a deny
before and after the application's allowance, and an application rule that rejects. JS tests cover detection with a FIFO and IPv6 enabled with only
an IPv4 allowance, the Check, Ready and Settings rows, the initial setup choice after restart, and admin arguments. Rust tests verify port selection
within the range and fallback to a random port when it is full.
VM (CachyOS): a second network namespace reaches 1716, 24860 and 53317 after setup, not before, and not after uninstall.

**Review (2026-12-14, Codex, Claude-verified).** Allowing covers exactly the features shown when it was pressed: a different set
asks again, and returning to that same set shows it as allowed.
Ordinary purge removes the rules after the boot animation step, so a failure there leaves them; `--package-erase` does it first. Uninstall also
runs the system step when the ufw profile is the only system change. Settings search lists Firewall only where ufw is installed.
Uninstall logs a warning if ufw refuses to delete a rule. The installed helper must support the firewall option to run it from a
developer checkout.

**Review 2 (2026-12-15, Codex; design by fable-solver).** Two findings on the repair of a partly allowed family, which
rewrote the profile to the missing ports and added by application: (1) a failure on a later port made ufw back the call out by
application and family (`frontend.py` `set_rule`: `get_app_rules_from_system`), deleting the allowance that was there with its
comment; (2) SIGTERM during that call left the short profile on disk for a later `ufw app update`. Both are gone with the state
model in section 2: the profile is never anything but the full one, every added rule is a port rule with the section title as
its comment, and that comment is what rollback and purge name (`backend_iptables.py` `set_rule`: a delete that carries a comment
removes only an exact match). Rules from version 44 stay application rules; they count as allowed and purge removes them.
The check with port rules on a real ufw passed on 2026-12-15 (below).

**Review 3 (2026-12-15, Codex; fixes by fable-solver).** Four findings on the model above, all in section 2 now.
(1) The staged profile was synced but not its directory entry, so a power loss could keep a rule and lose its section: mode,
sync, rename, directory sync, then the first rule. (2) A ufw that outlived a killed helper could add its rule after purge had
finished: it now inherits the lock. ufw's own `/run/ufw.lock` (`src/ufw`, `create_lock`) only covers ufw calls, not the
helper's read of the profile. (3) `ufw status` reports saved rules (`backend_iptables.py` `get_status` prints `self.rules`),
and `set_rule` writes them before it touches the chains, so a run could confirm a port that wasn't open: every allowance is
now checked in the running chain. A second add doesn't repair it: `set_rule` returns `Skipping adding existing rule` before
`_write_rules` and before any chain command, while a delete calls `_reload_user_rules`. `set_rule` also builds its
`Could not update running firewall` error without raising it when `iptables -A` fails; the check after the adds catches that
too. (4) Any `ALLOW IN` counted, even behind a deny for the same traffic: the rules are now taken in ufw's order.
Limit kept on purpose: only rules for exactly this traffic (the port group from Anywhere, or the application's rule) are
evaluated. A deny that overlaps it in part, such as one address or a wider port range, is the administrator's rule for other
traffic and doesn't hold the port.

**Review 4 (2026-12-15, Codex; fixes by fable-solver).** (1) Review 3 asked `iptables -C` whether each saved allowance ran
and went on to the next saved one when it didn't, so a deny that still ran ahead of a later allowance was missed (someone
changes a deny to an allowance and ufw stops after saving). (2) It also planned every add from the first read, so the reload
caused by deleting a stale rule could bring an allowance back that the helper then added a second time. Both came from
deciding with one list at a time and once per run. The decision is now the table in section 2: the first exact rule of the
running chain and the first saved rule must both allow, ownership comes from the saved rules only, and both lists are read
again after every step. This replaces `iptables -C` with one `iptables -S` per family and read.

**Review 5 (2026-12-15, Codex; fixes by the manager).** (1) An allowance that only runs was *missing*: if a later add failed,
the rollback's delete made ufw load its saved rules and dropped it, so it is now *held*. (2) Running lines are split like a
shell command: a comment is one argument, spaces included, and any further match before the target means the rule covers only
part of the traffic and doesn't count. (3) The saved port rule is Andromeda's own only with action `ALLOW`; a deny with the
section title as its comment holds the port. (4) The port just added or repaired is checked right after the read, before any other
step, so nothing is added over a step that had no effect. (5) After a rollback the saved rules are checked on their own, so
a failing `iptables -S` no longer keeps the section of rules that are gone.

**Review 6 (2026-12-15, Codex; fixes by the manager).** (1) The allowance that only runs could belong to the other feature: it has
its own state, *unsaved*, and stops any change. (2) A rollback with IPv6 support just turned off dropped the section of a saved
IPv6 rule that ufw no longer lists; purge's `user6.rules` check (`ufw_ipv6_sections`) now decides there too. (3) `-g` targets
count like `-j`. (4) `iptables -S` output is split only at line breaks outside quotes.
**Review 7:** a port whose saved rule denies while an allowance still runs is *unsaved* too.
**Reviews 7 to 9 (manager decision): no rollback.** Each round found another way in which deleting rules after a failure could drop or
forget one when ufw changed meanwhile. The rollback described in the review notes above is gone; a failed run ends like an
interrupted one, which was already safe. Fault tests cover every rule position, the retry and purge after it.

**Verified on real ufw (2026-12-15, Ubuntu 26.10 VM, iptables 1.8.11, nft and legacy, helper b0d5785a7):** fresh and repeated
allow, after a reboot, version 44 application rules, a logged rule and purge all pass for IPv4 and IPv6. The raw `-S` and status output
was replayed through the review 6 parser with the same results.

**Verified (2026-12-14, CachyOS VM, ufw active, from a second network namespace).** Setup with Firewall left alone: 1716, 1764, 24860, 24867
and 53317 blocked, no rules added. `Allow…` in Settings, and separately Firewall allowed in setup: all five pass, two rules, profile 644 root.
Swoop Share visible to Everyone listens on 24860 and 53317, both reachable. Uninstall: rules and profile gone, ports blocked again, the
distribution's own 22/tcp rule kept. OWED: a real phone.

**Verified with the final helper (2026-12-15, master 4e25eeda5).** CachyOS container image with its own ufw 0.36.2 and iptables 1.8.13 (nft),
probed from a second container over IPv4 and IPv6. `firewall-allow phone share` opens both ends of each TCP range and leaves 1765 and 5000
blocked; UDP 1716 and 53317 get through, also as an IPv4 broadcast; a second run changes nothing; the ports stay open after `ufw reload`.
The helper's `firewall_purge()` removes the rules and the profile, blocks the ports again and keeps the 22/tcp rule. Version 44's
application rules count as allowed and are purged too. Not covered: the Settings row, setup and the full uninstall with this helper.

## Rev — connectd open-file limit (manager, 2026-12-15)
A Swoop Share holds every source file open (up to `MAX_FILES` = 1000), several transfers can run at once, and a process starts
with the default soft limit of 1024 open files, so a share near 1000 files could fail with "Too many open files" (found when
`systemd-inhibit`, which resets the soft limit to 1024, made `folder_walk_caps_depth_and_total_files_across_roots` fail).
`main()` first raises the soft `RLIMIT_NOFILE` to the inherited hard limit (`raise_open_file_limit`), so both the systemd unit
and plain D-Bus activation (developer install) get it. The daemon uses `poll`, never `select`, so descriptors above 1024 are safe.
Review: a unit-file `LimitNOFILE=4096` was tried first and dropped (too low for concurrent transfers, skipped by D-Bus `Exec`).
Outbound files stay pinned through the send. The daemon reserves descriptors against the current soft limit as it opens sources
and traverses each directory. It releases traversal reservations as the walk unwinds. Directly selected files need only temporary
descriptors to resolve their paths. Incoming transfers reserve space in the same budget before creating destination files,
and the budget leaves spare descriptors for sockets and other daemon work. A share that exceeds the budget or exhausts the
kernel's descriptors during preparation returns D-Bus `LimitsExceeded` with "Too many files".

Startup tests call the daemon's `main()` in subprocesses with limits within the inherited hard limit, then read the effective limit
before D-Bus startup. The 1000-file success and 1001-file cap checks across two roots run in a subprocess when the inherited hard
limit leaves enough room for the files and descriptor headroom. A separate subprocess with both limits at 1024 tests rejection of
a 1000-file share 64 folders deep, two concurrent sends of 400 individually selected files, and reuse of the budget after sends
and receives close.

## Rev — KDE Connect 26.12's shorter discovery identity (2026-12-31)
KDE Connect 26.12 on the desktop no longer sends `deviceType` or the capabilities before TLS. connectd required them, so it dropped the
packet and closed the TCP connection, and the phone stage of `tools/connect-test.sh` timed out at discovery. `parse_discovery_identity`
fills them in for the identity before TLS (UDP and TCP) only. The one inside TLS, which connectd uses, is still checked in full.
The Android app (1.37.9 source, 2026-12-30) still sends them, with a TODO to stop, so phones work today but would have stopped connecting.
KDE Connect also ignores a second connection from the same device within about a second, so the test now waits before the restart.

## Rev — reply IDs that are notification keys (2026-12-31)
KDE Connect for Android changed `requestReplyId` from a random UUID to the notification's own key (`c3dbe2b96`, 2026-12-28;
not in 1.37.8). connectd accepted UUIDs only, so those notifications would have lost Reply. It now also accepts an ID equal to the
packet's `id`, gives the Shell a UUID of its own for it and puts the phone's ID back in `kdeconnect.notification.reply`. The Shell's ID
format is unchanged, so only the Connect service needs the update.

## Rev — a second Wi-Fi Direct join after a failed one (2027-01-01, user request)
A receive at 04:51 lost its only join to an iwlwifi firmware crash (`ADVANCED_SYSASSERT` during the 4-way handshake). The card was back a
second later and the phone offered Wi-Fi Direct nine more times, but 3C Rev 3 item 4 (one join attempt per session) refused them all, so the
files stayed on Bluetooth at about 22 kB/s until that link failed too. This replaces item 4:
1. **Two joins per session.** After a failed join, the next valid Direct offer starts one more. Later offers get `UPGRADE_FAILURE` at once.
2. **Only a join that starts counts.** An offer refused because the daemon-wide slot is still cleaning up, or because too little of the
   handshake is left, gets `UPGRADE_FAILURE` and leaves the count alone. The phone offers again in about 8 s.
3. Our own Direct request stays at one per session, and isn't sent once a Direct offer has reached the join step. An offer refused because
   a LAN upgrade was still open doesn't block it: if LAN then fails, asking for Direct is the better outcome (as before).
4. The transfer keeps running on Bluetooth during the second join, as it does during the first.
5. **Bad control frame.** The Bluetooth link ended with `bad-frame: control-decode` on a packet acknowledgement whose known fields were complete,
   so bytes followed it in the same message. The `l2cap control prefix` log line now also gives the message's size. Cause not known yet.

Known limit: a card that crashes on every join now drops the home Wi-Fi for about a second twice per transfer instead of once.
**Tests:** the join count in `session.rs` unit tests (first and second start, third refused, a join that doesn't start isn't counted).
