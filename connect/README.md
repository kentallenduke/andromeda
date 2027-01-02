# Andromeda Connect

## Swoop Share

- **Receive.** On the same Wi-Fi, open the Swoop Share details in Quick Settings and choose
  **Everyone** or **Everyone for 10 minutes**. Compare the PIN shown on both devices before
  accepting the incoming offer. Received files go to Downloads. **Hidden** is the default and
  stops advertising and listening for transfers.
- **Send.** Choose **Send files…** in Swoop Share or **Send to nearby device…** from a file's
  desktop or Stash menu. Make the receiving device visible, then select it. Your own visibility
  can stay **Hidden**.
- **Bluetooth scan.** The Devices preferences let you turn off **Find nearby sharing devices
  with Bluetooth**. With scanning enabled and Bluetooth already on, Swoop Share can tell you
  about nearby sharing while you're hidden. File transfers use the local network.
- **Trusted devices.** In Devices preferences, mark a paired Phone Link device as trusted to
  accept its Quick Share offers automatically while it is connected. The daemon checks that
  the offer comes from the same network address as the active Phone Link connection. An offer
  from a linked phone with trust off still asks for consent and shows the paired name.
- **Logs.** The daemon logs service startup, shutdown and generic failures such as unavailable
  Bluetooth operations. It never logs peer IDs, names or addresses, PINs, file names or paths,
  payload contents, or Phone Link's file access credentials.

Bluetooth file transfers and bandwidth upgrades are planned.

## Phone Link

Install KDE Connect on your Android phone, enable Phone Link in Andromeda's Devices preferences,
and open the Phone Link panel from the taskbar. Start pairing from either device on the same
network. Compare the verification key on both screens before accepting. You can see the phone's
battery, get its notifications and ring it from the panel.

With **Show my phone's files in Files** enabled, Andromeda mounts the phone's files when it
connects. Open them in Files or from the Phone Link panel. Turning the setting off hides the
panel action and requests an unmount.

## Developer install and tests

From the repository root, run `tools/install-connect.sh` to build offline with vendored crates
and install the daemon and its D-Bus activation file for your user. Run `cargo test --offline`
in `connect/` for the Rust tests. Run `tools/connect-test.sh` on a host that permits private
D-Bus, user and network namespaces. Its Quick Share stage skips reference-peer checks if the
optional peer binary has not been built.

## Session-bus trust model

Same-user callers are trusted; sandboxed callers are refused. Giving a Flatpak
talk access to `org.gnome.Andromeda.Connect` does not give it host-file access,
consent, pairing, or Phone Link action authority. Every mutating method and
property write (including Features, refresh, legacy import, Quick Share controls, device
trust, mounting, Phone Link file sending, and the Phone application activation interface) resolves the
message's unique sender with `org.freedesktop.DBus.GetConnectionCredentials`.
The daemon requires its own Unix UID, prefers ProcessFD/pidfd over ProcessID,
and checks the caller's pinned `/proc/<pid>/root` for `.flatpak-info`, using the
portal's marker rule. An existing marker, unknown credentials, dead process fd,
or unreadable process root returns `org.freedesktop.DBus.Error.AccessDenied`.
Read-only properties, ObjectManager and signals remain open.

Decisions are cached by unique bus name, with a bounded cache and
NameOwnerChanged invalidation registered before the service takes its name.
In-flight lookups cannot restore invalidated entries. A failed owner watch
closes authorization. Caller paths and credential errors are never logged.
`callers.rs` tests fake proc roots and process fds. The private-bus Quick Share
stage also runs `tools/connect-callers-test.py`: bwrap supplies the marker for
a real bus caller and verifies reads plus all 27 mutation entry points. It
explicitly skips if bwrap or mount namespaces are unavailable.

`proto/` contains bounded, I/O-free KDE Connect v8 packet, identity, and certificate
field parsing. `daemon/` is `andromeda-connectd`, a current-thread Tokio service on
the environment's session bus. Enabling `phone` starts IPv4/IPv6 LAN discovery,
mutual TLS, pairing with verification keys, and certificate-pinned trust. It exports
devices through ObjectManager, including paired devices while offline. `Reachable`
means a link is up; `Connected` also requires pairing. Turning phone off closes
its sockets, handshakes, links, and pending requests. Phone Link now uses Connect1
for pairing, notifications, battery, Locate, and calls. The bundled GJS daemon
is removed. Phone files auto-mount once per paired connection in the user session.

The modules separate TLS/framing (`link.rs`), sockets and NetworkManager events
(`lan.rs`), pairing (`pairing.rs`), private trust files (`devices.rs`), D-Bus snapshots
(`dbus.rs`), and their event loop (`controller.rs`). Discovery has no periodic timer:
it announces on enable, `Refresh()`, NetworkManager primary connection or
connectivity changes, and a bounded backoff of retries after a paired link drops.
TCP uses ports 1716–1764, UDP uses shared port 1716. There are
at most 16 pending handshakes (10 seconds each), 16 linked unpaired devices, and
32 stored pairings. TCP keepalive uses 180 seconds idle, 15 seconds between probes,
and three probes. Pairing expires after 30 seconds; incoming requests are limited
to one every five seconds per device, with a bounded recent-request cache across
reconnects. Logs contain only generic status messages.

Build and check from this directory, with the existing lockfile and vendor tree:

```
cargo build --offline --locked
cargo fmt --check
cargo clippy --offline --locked --all-targets -- -D warnings
cargo test --offline --locked
cargo deny --offline --locked check licenses bans
```

Direct dependencies added in 1A already exist in the vendor tree: `socket2` for
shared UDP and TCP keepalive options, `libc` for interface indices and no-follow
file opens, `rustls-pki-types` for RSA/ECDSA PEM loading, `ring` for SHA-256, and
`pem` for storing peer certificates. No crate versions were changed. zbus's
service, proxy, and object-manager features are enabled because version 6 gates
those APIs separately.
The workspace's declared Rust minimum is inherited from the skeleton; the pinned
crates themselves require the Fedora toolchain (some require Rust 1.88 or later).

`connect/vendor/` is deliberately ignored by git. Before building a fresh checkout,
a maintainer or Claude with network access runs `tools/vendor-connect.sh` from the
repository root. Cargo vendor ignores source replacement by default, refreshes
`vendor/` from `Cargo.lock`, and prints a config snippet; keep the checked-in
`.cargo/config.toml` with its relative `directory = "vendor"` setting. Do not run
vendor/fetch in a sandbox. `tools/vendor-connect.sh --tarball OUTDIR` also creates
`andromeda-connect-vendor-1.tar.zst` (the RPM version), with sorted paths, zero
mtime/ownership, normalized permissions, and single-threaded zstd compression. `%prep` extracts its
`vendor/` top-level directory into `connect/`.

Meson defaults to `-Dconnect=auto`; explicit `enabled` requires Cargo and vendor.
Its build runs in `connect/` to discover source replacement, with CARGO_HOME and
CARGO_TARGET_DIR inside the Meson build directory. It installs the binary and
D-Bus/systemd activation files independently of the Shell extension directory.
The user unit omits filesystem sandboxing so connectd can identify callers through `/proc` ([spec 93 Rev 1](../docs/specs/93-one-line-install.md#rev-1-2026-11-28-fixes-from-the-first-install-on-a-second-machine)).

State lives in `$XDG_DATA_HOME/andromeda/connect/state.json` (fallback
`$HOME/.local/share`). The private directory is mode 0700 and state/identity files
are 0600. State writes use an exclusive temporary file, fsync, rename, and directory
fsync. The device ID is persisted before a staged identity directory is published
atomically; incomplete credentials fail closed. Credentials are generated only
when features first become non-empty, and retained when features turn off.

On first identity creation, a valid legacy certificate/key from
`$XDG_CONFIG_HOME/andromeda/phone/` (fallback `$HOME/.config/andromeda/phone/`) is
copied atomically and its CN becomes our device ID. RSA and ECDSA are supported;
invalid, mismatched, oversized, or symlinked sources fall back to a fresh ECDSA
P-256 identity. Existing Connect identities are retained and checked. Trust lives
in `devices/<id>.json` under the data directory, with the same permissions and
fsync/rename rules as state. `ImportPairings(a(ssss))` validates the whole batch
before writing and retains existing pairings. Each tuple is id, name, type, PEM
certificate. The verified GNOME Shell connection can import once after the legacy
identity was adopted (`legacyImportPending` in state.json).
Device `PairState` is `''`, `'incoming'`, or `'outgoing'`, with PropertiesChanged
on direction changes and resolution/expiry, alongside `VerificationKey`.
`AcceptPair(s verificationKey)` takes the key the user compared and fails with
"verification key changed" if the pending request no longer has it. While a pairing
request is pending, a link presenting a different certificate for that device id is
refused. `AcceptPair` requires an incoming pending request; `RejectPair` also
cancels an outgoing pending request, sending `{pair:false}` and clearing its state/key;
`RejectPairKey(s expectedKey)` does the same only when the pending key matches,
failing with "request changed" otherwise. `RequestPair() → s verificationKey`
requires a linked unpaired device and returns the key published by
`VerificationKey`. Our pair packets include v8
timestamps; confirmations from older peers may omit one and use our original
request timestamp for the verification key.

Run the integration rig **outside the sandbox**, from the repository root:

```
ANDROMEDA_CONNECT_IDLE_SECONDS=3 tools/connect-test.sh
```

It requires `unshare` with user/network namespaces, `ip` (dummy interface support),
`dbus-daemon`, `dbus-run-session`, `gdbus`, `kdeconnectd`, `kdeconnect-cli`, `openssl`,
and Python 3 with PyGObject (`gi`, Gio). All stages run in an isolated network namespace with loopback and
a dummy interface at 10.99.0.1/24 plus a local broadcast route. There is no route
to the real LAN. The Phase 0 stage retains its property, idle, persistence,
permissions, and SIGTERM checks (omit the override to check the full 30 seconds).
The phone stage uses two private session buses and separate temporary homes. It
checks discovery, outgoing/incoming pairing, verification key equality when the
phone exposes it, restart trust, unpair/reject, RSA legacy import and mismatch
fallback, and validated offline pairing imports. It ends with
`Connect phone integration: PASS (...)`. It never uses real dconf or an existing
session service. The features stage adds the scripted Android phone and fake
GTK tray on a third private bus; it prints `Connect features integration: PASS (...)`.
No nested GNOME Shell is needed for 1A/1B. The whole rig has a 660-second limit;
the features stage has a 180-second limit and every operation/wait is bounded.

`cargo test --offline --locked` needs neither sockets nor D-Bus. Duplex streams
exercise both TLS roles and versions, RSA/ECDSA keys, mandatory client auth,
handshake signatures, inner identities, certificate pin mismatch, framing caps,
and a partial read interrupted by an outgoing packet. Pure tests cover pairing,
clock skew, expiry, rate limits, imports, permissions, and DER bounds. Verification
vectors were independently computed with OpenSSL SPKI extraction and Python
hashlib. The RSA private key under `daemon/tests/fixtures/` is public test data;
production never loads it.

`tools/connect-licenses.sh` lists every vendored manifest's declared license,
including inactive target-specific crates. Its `--install OUTDIR` mode copies
upstream license/copyright/notice files while preserving per-crate paths for RPM.
NOTICE.md records the full generated inventory; alternate licenses remain as
upstream declared them. The RPM license expression chooses MIT where permitted,
retains ring's Apache-2.0 AND ISC, and adds ISC and Unicode-3.0 to the existing
extension licenses. cargo-deny needs no extra dependency license beyond the
requested initial allow-list; GPL-3.0-or-later is allowed for our workspace crates.
Duplicate versions remain warnings. Advisory checks are configured separately:
maintainers refresh RustSec and run `cargo deny check advisories` with network;
the offline lint command intentionally runs only licenses and bans.

## Phone features (1B)

`daemon/src/features/` contains the notification mapper, battery threshold logic,
call state machine, and Locate packet. Only paired, current links dispatch those
packets. Pairing notifications use the existing pending request and its 30-second
expiry; their Accept target includes the verification key. Initial notification
and battery requests are sent on trusted link-up and immediately after pairing.

`app.rs` implements `org.freedesktop.Application` at `/org/gnome/Andromeda/Phone`.
The controller requests `org.gnome.Andromeda.Phone` with DoNotQueue only while
`phone` is enabled. A migration conflict keeps networking/pairing working, hides
our app interface, and sets root `Errors` to `{"phone-app": "name taken"}` (with
PropertiesChanged). NameOwnerChanged triggers a retry when the name becomes free and restores current
notifications and pending pairing alerts.
Name loss/disable withdraws posted notifications. Accept/Reject are the necessary
exception to the paired-device action rule: they require a current incoming
request on a live link; Accept still checks the compared key. Other actions
require pairing and a link. Wrong action/target types and unavailable devices
return InvalidArgs; device `Ring()` returns Failed when unavailable.

`tray.rs` calls Shell's `org.gtk.Notifications` at `/org/gtk/Notifications` with
NO_AUTO_START and a one-second call deadline. Missing-owner and other failures are
dropped, with at most one generic debug message per Add/Remove kind. It tracks
posted IDs for withdrawal and bounds the total to 64 per device, including local
feature alerts, evicting the oldest first. Paired-device updates are paced at eight
per second with up to 64 queued IDs per device. Later updates replace queued
updates to the same ID. Capacity eviction withdraws the oldest posted item and
preserves its queued update. Cancels discard queued updates and withdraw posted items.
Notification categories, `(ssbv)` action
targets, button dictionaries and serialized `(sv)` GIcons match the unchanged
GJS tray consumer. No notification text, app/contact names, numbers, or bytes are
logged by the daemon.

Display strings are control-stripped (newlines preserved in title/text/ticker)
and truncated at UTF-8 boundaries: 4 KiB for content, 64 characters for app names,
256 characters for call contact/number fields. Peer device labels and call contact/number
labels also strip format controls, including those used for bidi overrides and zero-width
formatting, and replace line separators and tabs with spaces before truncation.
Invalid/overlong notification IDs are ignored. At most
eight offered actions are considered; malformed, control-containing, or overlong
actions are skipped rather than sending a changed action key back to the phone.
Only valid reply UUIDs produce the extra `|UUID` ID suffix. Reply messages must
have 1–4096 Unicode scalar values; notification actions must have been offered.
Silent notifications are accepted only in the initial ten-second snapshot window
after our request and are always priority `low`; KDE Connect provides no explicit
end-of-snapshot marker.

Notifications use the themed phone icon while an icon is unavailable. A valid downloaded
icon replaces the same ID. Connectd forwards the original bytes after checking the
PNG or JPEG header and dimensions. GNOME 51 decodes icons in sandboxed glycin loaders.
Downloads never touch disk, use the actual link peer
address and advertised port 1739–1764, and include TCP connect, TLS client
handshake with our identity, and exact-size read in one ten-second deadline. The
peer certificate must equal the linked/pinned DER before any payload read. Size
is bounded to 512 KiB and 1024 pixels per side. PNG and JPEG are accepted.
There are at most four concurrent downloads per device. Link drop/replacement,
unpairing, notification replacement/cancel/dismiss, and disable cancel applicable
downloads. Link generations and notification revisions reject stale completions;
a tray-evicted notification is never revived by a late icon. Failures retain the
themed icon without postponing delivery.

Battery state `(bbi)` is unknown `(false,false,-1)` until a valid update and resets
on link drop. A threshold event records that charge level; charging or a rise
above it withdraws the low alert. Calls emit `CallState(state, contact)` and use a
single `|call` notification: urgent ringing with Mute, normal talking without it,
and withdrawal/idle on cancellation or disconnect. Other telephony events are
ignored. These features use event handling and one-shot deadlines only.

### Scripted fixtures

The file headers of `tools/fake-android.py` and `tools/fake-gtk-notifications.py`
document standalone usage. For an isolated walkthrough, give the phone its own
HOME and XDG_RUNTIME_DIR, start `fake-android.py run --log PATH`, then use
`fake-android.py send '{"command":"status"}'` (or notification, cancel, battery,
call, pair, accept, reject, disconnect, announce). `--accept-pairing` accepts our
outgoing requests; the `pair` command requests incoming approval. Commands travel
over `$XDG_RUNTIME_DIR/andromeda-fake-android.sock`, mode 0600. Identity and RSA
2048 credentials persist in the fake's private HOME. Received protocol packets
are recorded as JSON lines, intentionally including fixture contents.

The fake first invites the laptop to open TCP, making the fake the TLS client,
so Python's stdlib ssl can learn and pin the laptop's self-signed certificate.
Subsequent server-role handshakes (icon payloads and the optional `connect`
command) request and verify that certificate as a trusted leaf. The initial
handshake still verifies key possession and CN/identity binding; both directions
exchange authoritative inner v8 identities. There is no plaintext or test-only
TLS bypass. `connect` exercises phone-initiated TCP once the peer is known.
`fake-gtk-notifications.py --log PATH [--bus-address ADDRESS]` owns the tray name
on that private bus and logs Add/Remove dictionaries, replacing byte icons with
length and first-four-byte hex metadata.

`tools/connect-features-test.py` is the assertions helper invoked by the shell
rig, using Gio on its private bus. It covers app-name conflict/retry, key-bound
pair alert actions/withdrawal, startup requests, PNG transfer, offered actions,
reply/dismiss/cancel, battery/charging, Ring, call transitions/Mute/idle, oversized
and non-image payloads, InvalidArgs, disconnect/reconnect, and complete phone-off
withdrawal/name release. The existing Phase 0 and real kdeconnectd stages remain.

Additional socket-free Rust tests cover the mapper's exact wire types, bounds,
control stripping and eviction, action parsing/authorization and malformed tuple
arity, low thresholds, call transitions, total tray cap, payload task cancellation,
and a pinned TLS client reading PNG/JPEG, bad magic, short data, and mismatched
certificates over `tokio::io::duplex`. No crates or lockfile entries were added.

## Shell switch-over and nested walkthrough (1C-1)

From the repository root, `tools/install-connect.sh` runs
`cargo build --release --offline --locked`, installs to
`~/.local/libexec/andromeda-connectd`, and writes the developer Connect activation
file under `~/.local/share/dbus-1/services`. It never changes system files or
GSettings. The Meson/RPM install ships the hardened Connect user unit and the
two Wi-Fi Direct helper oneshots. The password-auth Wi-Fi Direct upgrade requires
those units and the per-UID polkit grant from **Fast transfers without shared Wi-Fi**
in setup or Swoop Share preferences.
PhoneService prefers `/usr/libexec/andromeda-connectd`, then that
user binary. Missing binaries produce “Phone Link needs the Andromeda Connect
service”. Activation uses D-Bus, not a Shell subprocess.

PhoneService reconciles the Phone service and desktop Exec to the selected binary.
For a developer install it also writes/reconciles the user Connect service Exec.
When the packaged binary is selected, it removes the user Connect service file
only if its Exec points at `~/.local/libexec/andromeda-connectd`; other overrides
and service files stay untouched.

Root methods `EnableFeature(s name)` and `DisableFeature(s name)` atomically
add/remove one feature, preserving concurrent changes to the others. They accept
only `phone` and `quick-share` (otherwise InvalidArgs), are idempotent, and share
the writable `Features` property's persistence and first-enable identity rules.
Actual changes emit `PropertiesChanged` for `Features`; the setter remains available.
Phone Link uses these methods for `phone`, keeping `quick-share` without a
Get/modify/Set race.
Extension disable removes `phone` for a real disable, retaining it during a
rebase. Existing Phone-name owners are sent `quit` once only when their unique
owner differs from Connect's. Once per Shell session, PhoneService imports
paired devices with certificates from the retained legacy GSettings schema;
AccessDenied is expected. It copies the old computer name only while DeviceName
still matches connectd's hostname1/default name. Preferences rename DeviceName;
adapter events update the entry only when DeviceName changed and no unapplied
edit is present.
The desktop file and Phone activation identity remain for Shell notifications.

Device `RejectPair()` rejects incoming requests and cancels outgoing ones by
sending `{pair:false}`, clearing the pending request and publishing empty
`PairState` / `VerificationKey`. Either direction can then pair again.
The adapter uses `RejectPairKey` with the key returned by `RequestPair` or the
cached `VerificationKey`. A cancel before the request replies uses the key
as soon as the reply arrives. With older daemons the adapter falls back to
`RejectPair()`. A failed reject restores outgoing progress. A failed
`RequestPair` call clears local
panel progress and queues the existing coalesced UI update, so it cannot leave
an empty-key request waiting forever.

Run `tools/phone-demo.sh` outside the sandbox. `tools/nested.sh` writes a Connect
activation file into its temporary data directory and sets `ANDROMEDA_CONNECTD`
to the worktree release binary, falling back to the developer install. This
nested-only override takes precedence in PhoneService and is ignored when absent
or not executable. All services use the private bus/HOME. The wallpaper says
“Phone Link (Connect)”.

`tools/fake-phone.sh` finds the nested shell HOME through `/proc` and reads
`.local/share/andromeda/connect/state.json` for its device ID. It runs
`fake-android.py run --only ID`, filtering both UDP and TCP identities before
linking; other computers' identities are ignored. Commands: `pair`, `accept`,
`reject`, `unpair`, `notify TITLE TEXT APP [ICON] [reply]`, `cancel ID`,
`battery LEVEL [charging] [low]`, `call ringing|talking|end NAME`, `offline`,
`online`, `status` (including the pending verification key). `notify` prints the remote ID for cancellation. The JSONL
log records fixture replies, cancellation and Locate; no real dconf is written.

Display-free regression suite: `tools/run-unit-tests.sh` (GJS and Node, including
Phone Link adapter/lifecycle/UI tests). D-Bus integration remains
`tools/connect-test.sh`; nested walkthrough and integration need a real private
bus outside the sandbox.


## Phone files (1C-2)

Device `MountFiles() -> (s uri, s password)` requires phone enabled and a paired,
linked device. It sends `kdeconnect.sftp.request {startBrowsing:true}` once;
concurrent callers share the same link-scoped request and ten-second deadline.
A one-shot deadline also guards each waiting D-Bus method, independently of other
controller work. Disconnect, link replacement, unpair and phone off discard the
pending request. Unsolicited replies are ignored. Errors are Failed with
`not connected`, `phone did not answer`, or `invalid answer`.

`features/sftp.rs` validates the reply's parsed IPv4/IPv6 address against the
actual TLS link peer, port 1739–1764, ASCII username (1–64, alphanumeric or `._-`),
printable ASCII password (1–256), and absolute path (at most 1024 Unicode scalar
values, no controls or `..` components). The URI brackets IPv6 and percent-encodes
UTF-8 path bytes except unreserved characters and `/`; incoming percent escapes
are literal path text, never interpreted as URI syntax. `multiPaths`/`pathNames`
are ignored. Credentials appear only in the method reply, never properties,
signals, persistent state or logs. KDE Connect provides no SFTP request token;
replies are bound to the current link generation and its outstanding request.

`lib/phoneFiles.js` uses GIO/GVfs with the one-time password, URI username and
PasswordSave.NEVER. It accepts only GVfs's translated unknown-host-key question,
its expected accept/cancel choices and the exact `[host]:port` endpoint (including
OpenSSH's repeated resolved-endpoint form). Changed-key and unrecognized prompts
abort; translations that reorder the placeholders also fail closed. This code
never invokes ssh-agent/ssh-add/ssh-keygen or edits `~/.ssh/known_hosts`; GVfs/SSH
retain their own normal host-key behavior. Actual prompts still need checking
against a real phone and the installed GVfs version.

The adapter keeps per-device mount information and cached snapshots. It discovers
the actual mount through `find_enclosing_mount_async`, handles ALREADY_MOUNTED,
and opens the mount root using the default file manager. External unmounts update
the cache without retrying. Auto-mount is attempted once per connection; another
attempt requires a new connection or a Files click. The tile is insensitive while
mounting and says “Files unavailable” for about four seconds on failure, without a
dialog. No symlink or by-name directory is created. New mounts start only in user
mode; locking leaves existing mounts intact and defers an as-yet unattempted mount
until unlock. Disconnect, unpair, turning off Phone Link or phone files, owner/device removal
and extension disable cancel outstanding calls/mounts and request a normal unmount. Busy mounts
are left alone. Reconnects wait for the previous attempt/unmount to finish so cleanup cannot
unmount a reused mount. Late successes are discovered and unmounted without restoring UI
state; mount errors are never logged because GIO can include private URI data.
The daemon owns no mount and exports neither FilesUri nor UnmountFiles (those
Phase 0 placeholders are superseded by the extension's real mount state).

Fake-phone controls (JSON through `fake-android.py send`):

```
{"command":"sftp","password":"fixture","path":"/storage/emulated/0"}
{"command":"sftp","wrongIp":true}
{"command":"sftp","noAnswer":true}
{"command":"sftp","delay":10.5}
{"command":"sftp"}
```

Each replaces the response configuration; omitted fields use the link's own
address, port 1739, user `kdeconnect`, a random password, and `/storage/emulated/0`.
`ip`, `port`, `user`, `password`, and `path` can be overridden for validation tests.
Delayed replies stay on their original link. The fixture runs no SFTP server.
`connect-features-test.py` checks unpaired/off errors, happy-path URI/password,
concurrent callers producing one request, wrong IP, no response, late response
and recovery. The GJS files test injects file/mount doubles: it performs no real
mount or bus access. Panel tests cover Files ready, pending and error states.

Phase 1C-2 validation: 47 Rust tests, clippy with `-D warnings`, rustfmt,
changed-JS ESLint, strict schema compilation, and phone tests pass. The full unit
suite returned 81 passed / 1 failed: performance-test.js timed out waiting for a
file-monitor update; sound-theme-wrapper-test.js passed with its inotify fallback.
The integration launcher built successfully but network setup failed in this
sandbox (`Cannot open netlink socket: Operation not permitted`). Private-bus/LAN
integration and the nested walkthrough remain unverified. A real phone is needed
for GVfs mounting, Files appearance, and phone keep-alive/battery cost measurement.


## Quick Share receive (2A)

`quickshare/` is the I/O-free `andromeda-connect-quickshare` crate, ported from
rqs_lib c9ac93f5 (GPL-3.0-only). `framing.rs` bounds length-prefixed frames;
`endpoint.rs` handles endpoint info, TXT encoding and instance names; `crypto.rs`
implements P-256 UKEY2 server/client states, the reference HKDF/PIN derivation and
AES-256-CBC/PKCS#7 + HMAC-SHA256 D2D channels; `payload.rs` checks chunk offsets,
sizes and LAST flags; `names.rs` sanitizes and numbers names; `wire.rs` builds the
Nearby/Sharing envelopes. Outgoing EC coordinates keep their 32-byte width with
an optional sign zero for rqs peers which cannot pad short coordinates; incoming
short coordinates are left-padded. Generated prost modules remain in `src/proto/`.
Crypto uses ring except for AES-CBC (`aes`/`cbc`). No dependency versions changed;
the daemon's lockfile entry now also depends on the existing quickshare/prost crates.

`daemon/src/quickshare/mod.rs` owns the service task and
`org.gnome.Andromeda.Connect1.QuickShare` interface on the Connect root.
`avahi.rs` publishes through the system bus, respecting `DBUS_SYSTEM_BUS_ADDRESS`,
subscribes to group state and Avahi owner changes before publication, retries one
collision/failure with a fresh endpoint id, and republishes when Avahi returns.
It opens no mDNS sockets. Bus disconnection and listener
failure use five-second recovery backoff; normal operation has no discovery poll.
`session.rs` implements inbound negotiation, explicit consent, keep-alives,
progress and cancellation. `download.rs` holds a directory fd for each file
transfer, checks statvfs space, and uses only fd-relative file operations after
opening Downloads. The phone controller also answers bounded Quick Share trust queries (2A-3).
Daemon browsing and sending are described under 2B below; extension UI remains 2C.

Enable `quick-share` in `Features`, then set `Visibility` to `everyone` or
`everyone-temporary` to listen/advertise. `hidden` is the default. Visibility and
its temporary Unix deadline are saved through the root state owner with the
existing private, atomic state-write rules. A temporary choice expires after ten
minutes, including across restart; enabling a feature does not reset it. Hiding
withdraws Avahi and closes the listener while existing sessions may finish.
Feature off cancels all sessions and removes their partial files. Root `Errors`
merges `quick-share: mdns-unavailable` or `listen-failed` with existing phone errors.

Limits:

- Four inbound sessions; 15 seconds through introduction, 60 seconds for consent,
  then a 30-second socket-read idle deadline. Protocol keep-alives run every ten
  seconds. Socket writes have a five-second deadline and preserve partial writes.
- Frames: 5 MiB before allocation. All declared BYTES payloads together: 1 MiB
  per session, including control frames and text. At most 16 unfinished BYTES
  payloads and 1024 distinct BYTES ids; repeated completed ids are rejected.
- At most 1000 files, nonnegative sizes with a checked sum. One shared reservation
  table keyed by the download directory's st_dev admits an offer only if statvfs
  free space minus all outstanding reservations minus the offer leaves 512 MiB.
  Reserve before consent, shrink as bytes are written, and release on every
  terminal path, including timeout, daemon shutdown and preparation failure.
  Recheck before writing, every 64 MiB, and at the last byte; crossing the floor
  or ENOSPC fails with `no-space`. File contents are never buffered as a whole.
- Names: basename after either slash, controls removed, trimmed, leading dot
  replaced with `_`, UTF-8 length capped at 200 bytes preserving the extension
  where it fits. Collisions receive numbered suffixes, with a 100,000-candidate
  search limit. Exclusive no-follow part files are created only after consent;
  completion fsyncs files and uses `renameat2(RENAME_NOREPLACE)`, then fsyncs the
  directory. A final-name race selects a new suffix. A file write or commit
  failure sends a sharing Cancel before Disconnection.
- Transfers require `AnswerTransfer(id, true)` unless the phone controller
  matches a trusted paired phone (2A-3); Wi-Fi credential offers
  receive `unsupported` without an IncomingTransfer signal. Text previews retain
  at most 128 sender-supplied Unicode characters. Inbound sessions which never
  published an offer emit no TransferChanged. They produce journal lines only
  when tracing is enabled.
  Shell ignores all unknown receive IDs, so pre-offer failures cannot displace
  real consent notifications. Later failures expose only fixed reasons, with
  no peer data in logs.

`DownloadDir` uses the literal absolute or `"$HOME/..."` value of
`XDG_DOWNLOAD_DIR` in `$XDG_CONFIG_HOME/user-dirs.dirs` (fallback `~/.config`),
otherwise `$HOME/Downloads`. No shell expansion or commands are evaluated.
Missing directories are created with mode 0755; symlinked final directories and
pre-existing part files are refused. Duplicate final names never overwrite data.

Test overrides, read only when set and in range (otherwise production defaults):

- `ANDROMEDA_CONNECT_QS_CONSENT_SECONDS`: integer 1–60; default 60 seconds.
- `ANDROMEDA_CONNECT_QS_PORT`: integer 1–65535; default ephemeral port 0 on
  `0.0.0.0`. The integration stage occupies a fixed port to check listen-failed
  and recovery, then reads the published port from fake Avahi.
- `ANDROMEDA_CONNECT_QS_TRACE=1` enables Quick Share diagnostics at daemon
  startup. Each received frame logs the transfer direction and any available
  numeric offline and sharing frame types. Each transfer logs its final fixed
  reason. The trace is off by default and includes no peer or payload data.

Run `tools/connect-test.sh --quickshare` from the repository root outside the
sandbox, or run the complete rig (which includes this stage). It creates a private
session bus and a separate system bus from a dbus-daemon config, all inside the
existing netns. `tools/fake-avahi.py` implements Avahi Server, Server2 and EntryGroup
methods and logs JSON lines. Its prepared browser and resolver also support 2B.
The launcher resolves `tools/quickshare-peer.sh path` before replacing HOME/cache
with the test fixture. If it is absent, the stage prints exactly
`SKIP quickshare interop: peer not built` and still checks publication, malformed
framing, owner/listener recovery, persistence, temporary expiry, feature off, and
hidden withdrawal.
With the peer it also checks matching PINs, accepted files, decline, timeout,
text, URL, and feature-off partial cleanup. The stage has a 180-second limit.

`cargo test --offline --locked` remains socket- and D-Bus-free: in-process UKEY2
and D2D tests check both roles and independent Python hmac/hashlib HKDF/PIN
vectors. Duplex sessions cover consent, premature file data, acceptance,
decline, feature off, no-space, text/URL, and Wi-Fi rejection. The daemon download
writer test covers the hostile sender name `../escape.txt` (the reference peer cannot
send it), duplicate/existing names, a final-name race, planted part symlinks,
short LAST payloads, and partial cleanup. The private-bus/reference-peer stage
and real Android interoperability must be run by Claude/maintainers outside the
sandbox; they have not been run in this implementation session.

## Quick Share Bluetooth scan (2A-2)

`daemon/src/quickshare/bluetooth.rs` uses BlueZ over the system bus. It has a
separate connection because Avahi's connection exists only while visible, and
scanning also runs while hidden. Both honor `DBUS_SYSTEM_BUS_ADDRESS`.
`BluetoothScan` is a writable boolean on the QuickShare interface, default true,
saved as `quickShareBluetoothScan` in `state.json`. Missing fields migrate to true;
non-booleans fail state validation. The root state owner persists changes using
the same private atomic writes as Visibility, preserving phone/name/feature state.
Changes emit PropertiesChanged. No JS, GSettings key or preferences row is added yet.

Scanning requires `quick-share` in Features, BluetoothScan true, and a powered
adapter. The first powered adapter in object-path order receives
`SetDiscoveryFilter({Transport: "le", UUIDs:
["0000fe2c-0000-1000-8000-00805f9b34fb"], DuplicateData: true})`, then
`StartDiscovery()`. This ships the spec's UUID filter: no real Pixel evidence is
available here to justify the Transport-only fallback. The daemon never sets
Powered, pairs or connects. Toggle off, feature off, power off, adapter changes
and shutdown stop our connection's discovery; other clients' sessions are retained.

ObjectManager InterfacesAdded/Removed, adapter Powered changes (including
invalidations), Device1 ServiceData changes and NameOwnerChanged drive the scanner.
Subscriptions precede the initial snapshot; calls/signals are pinned to the
current unique BlueZ owner. bluetoothd restart re-enumerates adapters and resumes.
Cached device data in the snapshot is ignored; fresh signals match full FE2C UUID
keys case-insensitively and require `ay` values inside `a{sv}` ServiceData.

Sightings have a global ten-second limit. While visible, a sighting triggers
Reset/AddService/Commit on the existing Avahi entry group, retaining the instance
name, endpoint id, port and exact TXT bytes. While hidden, it emits the argument-free
`NearbySharing()` signal, additionally limited to once per thirty seconds. The
limits store last-fired instants across setting/visibility/adapter changes; there
are no periodic ticks or rate-limit test overrides. Bluetooth failures never enter
root Errors or stop receiving; each error kind logs one generic warning per daemon
lifetime, with no names, addresses or service data. A failed system bus/watch can
retry on a configuration event; bluetoothd owner recovery needs no retry timer.

`tools/fake-bluez.py --log PATH [--bus-address ADDRESS] [--powered]` uses the private
system bus, exports ObjectManager at `/`, and starts with unpowered `/org/bluez/hci0`
unless `--powered` is given. Adapter1 has Powered rw, Discovering, discovery methods
and JSON call logs. Device1 ServiceData has the real `a{sv}` signature with full
UUID keys and `ay` variants. The test-only `org.andromeda.FakeBluez` interface at `/`
provides AddDevice/SetServiceData(s suffix, a{sv} data), RemoveDevice(s suffix),
SetPowered(b), AddAdapter(s suffix, b powered), RemoveAdapter(s suffix), and
SetFailure(s method, b fail). Device suffixes live under hci0; adapter suffixes
under `/org/bluez`. Interfaces register independently for the later 2B advertising fake.

The existing `tools/connect-test.sh --quickshare` stage adds scan gating/cleanup,
power and adapter changes, owner recovery, toggle persistence/PropertiesChanged,
non-FE2C and malformed data rejection, hidden NearbySharing, visible re-announcement
with identical registration data, a second sighting ignored within ten seconds,
and injected Bluetooth failures while the receive listener remains available.
Socket-free Rust tests cover UUID/type matching, migration/validation/persistence
and exact ten-/thirty-second boundaries. Private-bus execution and real Pixel
filter/interoperability checks remain for Claude/maintainers outside the sandbox.

## Quick Share trusted phones (2A-3)

Phone Link Device `QuickShareTrusted` is a writable boolean, default false.
Writes on unpaired devices return AccessDenied, including writes of false. The
controller saves changes as `quickShareTrusted` through the existing private,
atomic `devices/<id>.json` write path, then publishes PropertiesChanged. Missing
fields in older files load as false; non-booleans fail validation. New pairings
and legacy imports start false. Unpair removes the whole trust file.

Each offer uses at most three queries through the controller's bounded command
queue: after introduction, after preflight, and after publication. Each has a
oneshot reply and a one-second deadline. A full/closed queue, dropped reply or
timeout means untrusted. Only the
controller reads phone state: phone must be enabled and a device must be paired
and linked, with its actual link peer IP equal to the Quick Share TCP
peer IP. IPv4-mapped IPv6 is normalized on both sides; real IPv6 never authorizes
an IPv4 offer. The result uses the stored paired ID/name, never the Quick Share
sender's name for trust.

Every IncomingTransfer has `trusted` (boolean). Trusted offers additionally have
`device-id` and replace `device-name` with the paired name, passed through the
same peer-string sanitizer. They enter the existing acceptance/writer path
without AnswerTransfer; CancelTransfer still works. Limits, the space check
before IncomingTransfer, and Wi-Fi refusal apply equally to trusted offers.
When the address matches a paired, connected device with trust off, the offer
also carries `linked` true, `device-id` and the paired `device-name`. It keeps
`trusted` false and waits for AnswerTransfer.
There is no new logging of IDs, names or addresses, and no JS change.

Writer preparation and event-capacity reservation precede the final trust
recheck. The Offer event carries a oneshot acknowledgement: the publisher sends
it only after IncomingTransfer has been emitted on D-Bus. A trusted session
waits for that acknowledgement and rechecks the same paired device once more
before Accept, since trust can change while publication awaits. A failed
acknowledgement or post-publication revocation rejects; pre-publication trust
loss still falls back to consent. No other operation awaits between that last
trust check and the Accept write. Duplex tests hold/drop the acknowledgement
and revoke trust during publication to check the wire ordering and cleanup.

Shell watches `show-banners` live: turning DND on withdraws and re-posts all
outstanding consent notifications at HIGH, retaining Accept/Decline silently in
the message list. Turning DND off leaves existing notifications as they are.

The existing `--quickshare` stage now starts `fake-android.py` with a separate
HOME/runtime and performs real Phone Link TLS pairing. This keeps Avahi/BlueZ
and the private system bus in their existing stage. It checks unpaired property
writes, trust PropertiesChanged, private persisted state across a daemon restart,
and unpair/re-pair resetting trust even without the reference peer. With the peer,
sending to `10.99.0.1:<port>` uses the fake phone's source address and auto-accepts
with trusted metadata and identical file bytes; sending to `127.0.0.1:<port>`
still asks, and untrusting/re-pairing makes the matching address ask again.
Unit tests cover the matcher, fail-closed request handling, trust-file migration
and validation, automatic acceptance, cancellation, space checks and Wi-Fi refusal.
Offline checks pass (81 Rust tests); the private-bus/reference-peer stage remains
unrun here for Claude to execute outside the sandbox.

## Quick Share send (2B)

The QuickShare interface now provides `StartDiscovery()`, `StopDiscovery()`,
read-only `Discovering` (b), `DiscoveryFailed` (b) and `HiddenNearby` (u),
`SendFiles(s nearbyId, as paths) -> s id`, and `SendText(s nearbyId, s text, b isUrl) -> s id`.
Sending and browsing require Quick Share to be enabled and work with Visibility
hidden and no receive listener.

Shell uses `PrepareFiles(s nearbyId, as paths) -> s id` on QuickShare or
`PrepareFiles(as paths) -> s id` on Device. It confirms the prepared ID with
`QuickShare.StartTransfer(s id)`. File preparation has a 10-second deadline,
and a prepared ID expires after five seconds without confirmation.

`discovery.rs` uses `org.freedesktop.Avahi.Server2` to prepare an INET browser for
`_FC9F5ED42C8A._tcp` and resolve items. It subscribes before Start and validates
instance names and TXT `n` using the existing bounded endpoint decoder. Discovery
skips our published instance. Up to 32 receivers appear through ObjectManager at
`/org/gnome/Andromeda/Connect/nearby/<id>`
with `org.gnome.Andromeda.Connect1.Nearby` and constant `Id`, `Name`, `Type`
properties. Names use 2A's peer-string helper (Cc/Cf stripping, trim, 64 characters,
Unknown device fallback); Type uses the existing endpoint type mapping. ItemRemove
withdraws the corresponding advertisement. Bluetooth Classic inquiry runs on a
separate BlueZ client. Results with the same endpoint ID share a target, with LAN
preferred while both are present. Stop, feature off, caller loss or expiry removes
all objects and invalidates their IDs. Established transfers retain their target.
Browser failures remove only LAN results and report
`Errors["quick-share"] = "mdns-unavailable"`. `DiscoveryFailed` becomes true
when LAN browsing has failed and Classic inquiry is unavailable too. The LAN
worker retries during the same discovery window. Browser recovery or the end of
the discovery attempt clears its error.

A nameless endpoint with the visibility bit set contributes only to `HiddenNearby`.
Discovery counts each Avahi instance name once, up to 32. The count decreases
when `ItemRemove` removes the last resolved advertisement for that name.
It resets when the LAN browser or discovery ends. Count changes emit `PropertiesChanged`.
Discovery exports named endpoints regardless of the visibility bit.

One bus caller owns discovery. Repeating Start from that caller is idempotent
and keeps the original deadline; another caller receives Failed while it is in
use. Stop is idempotent. A narrow NameOwnerChanged subscription precedes checking
that the caller still exists. The one-shot cap is 120 seconds, including setup.
Test-only `ANDROMEDA_CONNECT_QS_DISCOVERY_SECONDS` accepts integers 1–120; unset or
out-of-range values use 120. The private-bus stage uses five seconds. Resolve and
other bus operations have two-second deadlines; separate signal drainers keep
replies readable. An overflowing browser queue restarts the LAN browser after backoff.

`advertising.rs` exports `org.bluez.LEAdvertisement1` on its own system-bus
connection and registers it on the first powered adapter with
LEAdvertisingManager1. Type is `broadcast`; ServiceData contains the full FE2C
UUID and the exact 24 bytes from rqs's `blea.rs`. Adapter power/interface changes
and bluetoothd owner changes update registration. Stop unregisters it before
removing the export and closing its bus connection. This never changes Powered
and is independent of BluetoothScan: scanning and advertising may run together,
and switching scanning off leaves an active sender advertisement registered.

`outbound.rs` ports the reference sender's ConnectionRequest (our endpoint info
and name), UKEY2 client, paired-key exchange, Introduction, receiver response,
512 KiB FILE chunks, empty LAST marker and Disconnection. It reuses the bounded
session wire and crypto code. A send allows up to 64 unexpected sharing and
offline frames across the session. Skipping a frame preserves the read-idle
deadline. A blocking worker opens the original selections before returning a
transfer ID. Absolute paths can name regular files or directories. Directory
walks keep up to 1000 regular files and 64 levels and skip symlinks. Directly
selected symlinks to regular files are allowed. The encoded introduction and
paired-key frames must fit the receiver's aggregate 1 MiB BYTES budget. Invalid
paths and oversized shares return `InvalidArgs`. Metadata keeps the opened fd's size and the given
path's basename. Replacing a path does not change the selected file; truncating
its contents fails the transfer. Appended bytes beyond the selected size are ignored.
Reads and fd cleanup run on a per-transfer blocking worker with back-pressure;
files are never buffered whole. MIME types come from a small built-in table for
jpg/jpeg/png/gif/webp/heic/mp4/mov/mp3/m4a/pdf/txt/zip/apk, with an octet-stream
fallback. SendText accepts up to 64 KiB of UTF-8, with URL metadata when requested.

Four outgoing slots include call-time file preparation, independently of the four
inbound slots; the fifth returns LimitsExceeded. Unknown nearby/transfer ids
return UnknownObject. TransferChanged reports connecting, waiting with `pin`,
transferring with `done`/`total` at most four times a second plus the final update,
then one terminal state. Failed sends include a fixed `error` reason such as
`connection-rejected` or `expected-response`. The receiver gets 60 seconds to
answer, independent of the receive-consent test override. CancelTransfer and
feature off cancel outbound work at any phase, joining the file worker before
the terminal signal. As in rqs, done means all payloads and LAST markers were
sent. The receiver sends no durable-receipt acknowledgement. No file paths,
names, PINs or payload contents enter daemon logs.

`fake-avahi.py` exposes test-only AddBrowseItem(s instance, s address, q port,
aay txt)/RemoveBrowseItem(s instance) on `org.andromeda.FakeAvahi` at `/`.
Prepared browsers emit ItemNew snapshots and AllForNow before Start replies,
plus live ItemNew/ItemRemove. ResolveService answers use those injected items.
`fake-bluez.py` adds LEAdvertisingManager1 to each adapter, records the exported
advertisement properties and logs Register/Unregister; Unregister does not call
Release, matching BlueZ. The daemon implements Release for BlueZ-initiated removal.

Socket-free tests cover sender PINs, chunk offsets/sizes/LAST, empty files,
text/URL, response states, the answer deadline, cancellation, descriptor lifetime,
truncation, MIME and input bounds. The existing `--quickshare` stage adds Nearby
ObjectManager lifecycle, HiddenNearby counting and cleanup, own/invalid instance
filtering, the two 32-instance caps, caller loss/expiry, powered BLE registration
and scan independence, outgoing limits/feature-off, and reference-peer receive
mode for identical files, PINs, decline, text/URL PAYLOAD and mid-send cancellation
while hidden. That stage is
left for Claude outside the sandbox; real Android interoperability is unverified.
No JS or 2C changes are included. No crate versions or lockfile entries changed.

## Phone Link send (2F)

`org.gnome.Andromeda.Connect1.Device.SendFiles(as paths) → s id` requires
`phone` and a paired, connected device. It uses the same call-time file opening
and no-follow folder walk as Quick Share `SendFiles`. Invalid selections return
`InvalidArgs`.

Files use their basenames, each with a `kdeconnect.share.request` carrying
the basename, size, payload port, `open: false` and the file's last-modified time
in milliseconds when available. The sender binds to the link's local address
on a port in 1739–1764, accepts one TCP connection, then acts as the TLS server.
The peer must present the paired certificate before it receives bytes. Connect
and idle limits are 30 seconds each. Every accepted connection gets a write
shutdown and a bounded transport drain. Up to four Phone Link sends can run
at once, including call-time file preparation.

Updates appear on the root `org.gnome.Andromeda.Connect1.QuickShare` signal
`TransferChanged(s id, s state, a{sv} info)`, including while `quick-share` is
off. Each carries `linked` (b, true) and `device-name` (s, the paired name).
States are `connecting`, `transferring` (`done` and `total` as t, across all
files), and one of `done`, `canceled`, or `failed` (with a fixed `error`
string). `CancelTransfer(s id)` on QuickShare also cancels Phone Link sends.
Turning Phone Link off, losing the link or unpairing cancels its pending sends.

The features stage checks phone-only D-Bus signaling and cancellation, validates
the order and metadata, and compares a binary file and an empty file received by
the fake phone. Rust duplex tests cover certificate mismatch, single acceptance,
connect and idle timeouts, cancellation, orderly close, and byte-identical files.
