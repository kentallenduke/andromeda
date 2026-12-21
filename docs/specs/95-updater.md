# 95: Updater

User request (2026-11-29): an Andromeda updater "so that I can easily apply the updates from one PC to
another". The user picked GitHub as the transport and three surfaces: Settings › About on the PC that gets the
update, a top-bar chip like Swoop Share's (user: "don't do anything with the quick settings. Similar to swoop
share, it should be a chip on the top bar with a notification card that says update available"), and a
"Publish update" group on the PC that sends it.

Mockups: `docs/specs/95-updater-mockups.html` (screen IDs R1–R6, N1–N4, S1–S4 below refer to it).

The user went to sleep before picking between the open options. **Fable pick overnight 11-29, user can
revise:** every decision marked *(F)* below came from that pass.

## Terms

- **Receiving PC:** a packaged install made by `install.sh` (spec 93). The one-line installer uses
  `$HOME/.local/share/andromeda-source` regardless of `XDG_DATA_HOME`. The updater and privileged helper
  resolve the same checkout and its `build/` directory from the user's passwd home.
- **Sending PC:** Andromeda running from a git checkout (the live extension directory is a symlink into a
  worktree, or a user-dir copy that has a `.git`) with Developer mode on.
- **Channels** *(F)*: `stable` = public repo `https://github.com/kentallenduke/andromeda.git`, branch `stable`;
  `dev` = private repo `https://github.com/kentallenduke/andromeda-dev.git`, branch `stable`;
  `branch` = the private repo, branch from the `update-branch` key. Both URLs are constants in the worker;
  GSettings holds only the enum and the branch name, so a dconf write can't point a root install at another
  repository.

## Not in scope tonight *(F)*

- **Public publishing (S4)** is deferred: it's the one irreversible action and can't be tested unattended
  without pushing to the real public repo. The sender offers Dev (and the current branch) only; the Public
  choice is not shown. A later revision adds it with `tools/publish-public.sh`.
- Automatic installs. The updater checks automatically and installs only when the user clicks *(F)*.
- Rollback / version history (user didn't pick it).
- Quick Settings: nothing changes there (user rule above).

## Where the receive side is off *(F)*

The updater's receive side (chip, timer, R screens) runs only when all of these hold; otherwise About shows one
row instead of the Updates group and the chip never appears:

| Condition | About row |
|---|---|
| The extension directory is a real directory under `/usr/share/gnome-shell/extensions` (not a symlink, not in `~/.local`) | "Updates come from your git checkout" (sending PCs) |
| `build-info.json` is present in the extension directory | "Run the installer once to turn on updates" + copyable one-line command |
| `<passwd home>/.local/share/andromeda-source/.git` exists | same as above |
| Not an atomic system (`/run/ostree-booted` absent, `/usr` writable per install.sh's test) | "Updates aren't available on atomic systems" |
| The `install-update` polkit action and helper subcommand exist (`checkPolkitAction` result `registered`) | "Run the installer once to turn on updates" |

The one-line command is the README's `curl -fsSL …/install.sh | bash`. Session mode: `user` only; no chip,
timer or check on the lock or login screen. A running update keeps going across a lock.

## Installed version: `build-info.json`

Meson generates `build/build-info.json` at every compile and installs it into the extension directory:
`{"commit": "<full sha>", "date": "<commit ISO date>", "ref": "<branch or tag>", "origin": "<remote URL>"}`.
Use the installed file's mtime for the install time. In a dev checkout, the generated file stays in `build/`.

The Shell reads it once in `enable()` and caches the commit ("running commit"). A different commit on disk
can show "Log out to finish" even without an installed record. Download, Build, Install, failed and
ready-to-install phases take precedence. After the running and installed commits match, an installed
record left by the worker shows as up to date.

## The worker: `/usr/libexec/andromeda/andromeda-update` *(F)*

One non-root Python program (`#!/usr/bin/python3 -I`, like `andromeda-admin`), installed by Meson, source
`helper/andromeda-update`. Subcommands:

- `check [--channel C] [--branch B]` — takes a separate check lock for the whole command and reads current
  state after acquiring it. The state lock stays free during Git calls, so Cancel can still run. A check
  exits nonzero if a job is already running or the state changes before the check can save its result.
  Reads channel/branch from GSettings when not given. Runs
  `git ls-remote <url> refs/heads/<branch>` with `GIT_TERMINAL_PROMPT=0` and a 20 s timeout; Stable clears
  credential helpers (`-c credential.helper=`); Dev and Branch pass
  `-c credential.helper= -c 'credential.helper=!gh auth git-credential'` for that one call. Never runs
  `gh auth setup-git` or `gh api`. If the sha equals the installed commit: phase `idle`. Otherwise a ref-only
  `git fetch <url> +refs/heads/<branch>:refs/andromeda-update/<channel>` in andromeda-source (no reset, the
  working tree is untouched), then builds the change list (below) and writes phase `available`. When a
  check finds the same target after a failed run or a deferred Install, it keeps that phase and its details.
  If `gh` is missing or signed out, the phase stays as it was and the check reports `github-auth`. About
  shows the sign-in row for Dev/Branch. Checks never fall back to Stable.
- `start <sha>` — verifies the displayed SHA against `state.target` under the state lock, then runs
  `systemd-run --user --unit=andromeda-update --collect --same-dir --setenv=PATH=$PATH <worker> run <sha>`.
  The fixed unit name admits one job at a time. For a matching target and active unit, `start` exits 0.
  If the target has changed, the command exits nonzero, leaves state as it was, and the UI shows the
  current offer for review.
- `run <sha>` — the job inside the unit. Build and deferred Install hold the same job lock from start to
  finish, including direct `run` invocations. The job checks the target and phase under the state lock before
  writing progress or replacing the log:
  1. **Download:** `git reset --hard <sha>` in andromeda-source. The job uses the reviewed SHA even if
     the fetched ref moved.
  2. **Build:** run the *new* checkout's `install.sh --build-only` (below). The installed worker is always one
     version older than the tree it builds, so it never hard-codes vendor or Meson steps. Progress: Meson's
     `[n/m]` lines give the percent inside Build.
  3. **Install:** At 95%, verify that both `build/build-info.json` and the checkout HEAD match the reviewed
     SHA. A mismatch or missing commit reports `failed` with `error: "build-mismatch"` before any password
     prompt or installed-file changes. Then run `pkexec /usr/libexec/andromeda/andromeda-admin install-update`.
     Exit 126/127 (dismissed, no agent, locked) leaves `ready-to-install` at 95% and requires another Install
     click. Successful `pkexec` advances progress to 99%.
  4. **Done:** verifies that the installed `build-info.json` contains the target SHA. If it matches, runs
     `systemctl --user daemon-reload` and `try-restart andromeda-connectd.service` as the user, then reports
     `installed` at 100%. A missing or different commit reports `failed` with `error: "install-mismatch"`.
- `install <sha>` — from `ready-to-install`, verifies the displayed SHA and launches the same unit with
  `run <sha> --install-only` to rerun Install and Done.
- `cancel` — `systemctl --user stop andromeda-update` while the phase is Download or Build; refused once
  Install started (the root child ignores SIGTERM/SIGHUP while installing).
- `reconcile` — run at Shell `enable()` and by prefs on open: if state says a running phase but the unit isn't
  active, the phase goes back to `available` (or `ready-to-install` if Build had finished) with
  `error: "interrupted"`. A logout or Shell crash mid-build is harmless; the incremental build makes the retry
  fast.

Shell and prefs spawn the worker through `Gio.Subprocess` with explicit argv. `disable()` removes the chip,
monitor and timer and terminates an in-flight automatic check. On SIGTERM, the check kills its active
subprocess group and discards any pending result. The user unit keeps running across Settings closure,
screen lock and feature disable.

### `install.sh --build-only`

New flag: skip dependencies, the root check stays, skip checkout, `cd` to the source directory (the script's
own directory when run from a checkout, else the default source path), run `tools/vendor-connect.sh`,
`meson setup build --prefix=/usr [--reconfigure]`, `meson compile -C build`, and stop. Prints one line per step
as today. `--dry-run` works with it.

## State file *(F)*

`${XDG_STATE_HOME:-~/.local/state}/andromeda/update/state.json`, written only by the worker (tmp file +
rename), with `update.log` beside it (the full output of the last run, truncated at start). An override
`ANDROMEDA_UPDATE_STATE_DIR` (env) points both reader and worker elsewhere, for tests and the probe.
The worker executable override `ANDROMEDA_UPDATE_WORKER` and the source directory override
`ANDROMEDA_UPDATE_SOURCE_DIR` require `ANDROMEDA_UPDATE_TESTING=1`.

```json
{"schema": 1, "phase": "idle|available|downloading|building|installing|ready-to-install|installed|failed",
 "percent": 62, "channel": "dev", "installed": "<sha>", "target": "<sha>", "targetDate": "<ISO>",
 "changes": ["Smooth wheel scrolling in the app drawer", "…"], "moreChanges": 3, "ancestor": true,
 "step": "build", "error": null | "github-auth" | "interrupted" | "network" | "<step>-failed" | "build-mismatch" | "install-mismatch",
 "checkError": null, "failedAt": null, "buildDuration": 250.3,
 "steps": {"download": {"start": "<ISO>", "end": "<ISO>"}, "build": {"start": "<ISO>", "end": null}},
 "logTail": ["last", "lines"], "checked": "<ISO>", "publisher": "<hostname or null>"}
```

Progress writes are throttled to whole-percent changes. `lib/updateState.js` (no St, no Gtk, so Shell and prefs
share it) reads and validates the file and wraps a `Gio.FileMonitor` on the directory (rename-safe); no polling.
Each started step records its start time and records an end time when it finishes. Retrying only Install
keeps Download and Build's timings. `buildDuration` retains the last successful build duration in seconds
for the ETA. The worker writes `failedAt` when a run fails. Checks preserve that timestamp and the job error
for the same failed target, with any later check error in `checkError`.

### Change list

`git log --format=%s installed..target` in andromeda-source after the fetch. Folding: drop subjects that
contain "review fix" or start with "spec" / "Merge"; strip a leading `NN:`, `NN Rev N:` or `spec NN Rev N:`
prefix; capitalize the first letter; keep the first 8, count the rest in `moreChanges` ("and 3 more").
If `installed` is not an ancestor of `target` (channel switch, Undo on the sender, a squashed public commit):
`ancestor: false`, `changes` = the target commit's subject and body lines, and the action reads
"Switch to <short sha>" instead of "Update".

## Root step: `andromeda-admin install-update` *(F)*

New subcommand plus polkit action `io.github.kentallenduke.Andromeda.install-update` ("Install the Andromeda
update", `auth_admin` everywhere, no `auth_admin_keep`; `exec.path` = the admin helper, `argv1` =
`install-update`). Not pkexec of meson, which gives a generic prompt and takes any directory.

Checks, all before anything is written:
- The user is `PKEXEC_UID` resolved through `pwd`, never `$HOME`/env.
- The build dir is exactly `<that user's home>/.local/share/andromeda-source/build` (XDG_DATA_HOME isn't
  trusted here; spec 93's default path). `realpath` equals the literal path (no symlink in any component);
  the dir, `build/meson-info/` and the source dir are owned by that uid and not group/world-writable.
- `build/meson-info/intro-projectinfo.json` names project `andromeda`; `intro-buildoptions.json` has
  prefix `/usr`.

Then `meson install -C <build> --no-rebuild` (never compiles as root) with a scrubbed environment
(`PATH=/usr/bin:/usr/sbin`, `LANG=C.UTF-8`, `HOME=/root`), SIGTERM/SIGHUP ignored while it runs, then
`chown -R <uid>:<gid> build`. Exit code = meson's.

**Frozen contract:** version N's helper installs N+1, so the subcommand's CLI (no arguments) and checks
don't change; anything version-specific goes in N+1's Meson install scripts. The trust model equals
`sudo meson install` (meson.build already runs tree scripts as root); the password is the gate.

`lib/adminHelper.js` gains `updateInstallAvailable(cancellable)` → `checkPolkitAction(INSTALL_UPDATE_ACTION)`
`registered` plus the helper marker check used elsewhere.

## GSettings

New keys in the main schema (no prefs toggle beyond R1/R6 rows):
- `update-channel` enum `stable|dev|branch`, default `stable`.
- `update-branch` string, default `''`; only used by `branch`; validated with `git check-ref-format --branch`
  before use (the worker rejects invalid names).
- `update-auto-check` boolean, default `true`.
- `update-last-check` int64 (unix seconds), default 0.
- `update-later` string, default `''`: the target sha the user hid with Later.

## Checking schedule

When the receive side is on and `update-auto-check` is true: one check about 60 s after `enable()` (sign-in),
then an hourly check (Rev 1; was daily) using a one-shot `GLib.timeout_add_seconds`. The worker writes `update-last-check` after
saving a check result. The Shell remembers the completion time of each uncancelled automatic attempt,
including failures, and schedules the next check 1 hour after the later of these timestamps. A screen
lock cancels the in-flight automatic check and leaves it due. The check retries on unlock.

## Shell: top-bar chip (N1–N4)

New feature `updater` (`features/updater.js`, modes `['user']`, no toggle key; always on, like the other
"simpler preferences" features). The chip copies Swoop Share's: `QuickShareChip` (or a shared base split out
of `features/quickSharePanelBase.js` without behavior change), class `andromeda-share-chip` +
`andromeda-share-chip-pill`, 14 px icon + label, added just left of the Quick Settings container, spec 88
arrival (grow + fade) and leave. Clicking toggles a card under the top bar built from
`lib/notificationCardContent.js` (`NotificationCardContent`, `notificationIconCircle`,
`styleNotificationCardAction`, `notificationDismissButton`), same look as the Swoop Share receive card (36 px
radius, actions right-aligned). The card opens **only on click** *(F)*. Escape or a click outside closes it.
Hidden in fullscreen (spec 24 guard, `trackFullscreen`).

| Phase | Chip | Card title / body | Actions |
|---|---|---|---|
| `available` (target ≠ `update-later`) | download icon, "Update" | "Update available" / "7 changes: <first change>, and 6 more." (non-ancestor: "Switch to e34283c") | What's New (opens Tips › What’s new, or Settings › About if Tips fails to launch), Later, **Update** |
| `downloading`/`building` | spinner, "Updating 62%" (tabular digits, width reserved for "Updating 100%") | "Updating Andromeda" / "Downloading" or "Building · about N minutes left" + progress bar | Details (About), Cancel |
| `installing` | spinner, "Updating 95%" | "Installing" | Details |
| `ready-to-install` | download icon, "Install" | "Ready to install" / "Enter your password to finish the update." | Later, **Install** |
| `installed` or build-info ≠ running commit, subject to the phase precedence above | log-out icon, "Log out to finish" | "Update installed" / "Log out and back in to start the new version. Save your work first." | Later (closes the card; the chip stays), **Log Out** |
| `failed` | error icon, "Update failed" (accent colors, no red bar) | "Update failed" / "The build failed. Your installed version wasn't changed." | dismiss ×, Details, **Try Again** |
| `idle`, or `available` with target = `update-later` | no chip | | |

Later on `available` writes the target to `update-later` (the chip comes back for a newer commit or the next
sign-in, when `update-later` is cleared). Log Out uses the stock session end dialog (unsaved-work prompt).
The failure chip's dismiss button hides that attempt, identified by its target and `failedAt`. Later checks,
including GitHub authentication errors, keep it dismissed. A new failed attempt can show the chip again.
"About N minutes" comes from the last successful build's duration (stored in state), else omitted.
Accessible names: "Andromeda update available", "Andromeda updating, 62 percent", etc.

## Prefs: Settings › About › Updates (R1–R6)

A new group "Updates" between the About header and Details (Details is unchanged, Version easter egg kept).
Built on `lib/updateState.js` through a small view model (`lib/updateView.js`, no Gtk) so rows are unit-tested.

- **R1 up to date:** status row "Andromeda is up to date" / "<version-name> · <Channel> · checked 5 minutes
  ago", suffix "Check Now" (spinner while `check` runs). Rows "Update channel" (combo Stable/Dev; Branch… only
  with Developer mode on *(F)*, opening an entry row validated as above) and "Check for updates
  automatically" (switch, subtitle "Every hour and when you sign in").
- **R2 available:** accent icon, "Update available" / "7 changes · Dev · published <relative time>", suffix
  pill "Update" (or "Switch") and "Check Now"; expander "What's new" with the folded list, "and 3 more", and the
  `installed → target` short shas + channel in a dim monospace line.
- **R3 updating:** title + "Building · about 2 minutes left", Cancel (until Install), progress bar, steps
  Download/Build/Install (asks for your password)/Done with check, spinner or empty circle, the duration
  beside each completed step and live elapsed time beside the active step, and a
  "Show details" expander with the last 3 log lines.
- **R3b** is the stock polkit dialog; nothing to build.
- **R4 installed:** "Update installed" / "Log out and back in to start the new version. Save your work first."
  + Log Out (calls `org.gnome.SessionManager.Logout(0)`); rows "Running now" / "After you log out" with
  version + short sha.
- **R5 failed:** error icon, "The build failed" (or download/install), "Your installed version wasn't
  changed.", Try Again; log tail block; "Copy full log" row with the log path and Copy. A verification failure
  uses "The installed version doesn't match the update."
- **R6 auth:** with Dev/Branch and a `github-auth` check error, a warning banner row "Dev needs this PC signed in
  to GitHub. Run gh auth login in a terminal, then Check Now." + Copy Command.
- `ready-to-install`: like R2 with "Ready to install", an "Install" pill and "Check Now".
- Prefs calls `reconcile` on open and spawns `check`/`start <sha>`/`install <sha>`/`cancel`. Update, Switch,
  Try Again and Install pass the SHA shown in the interface. Prefs leaves the unit running when closed.

Copy: American English, plain verbs (Update, Install, Try Again, Log Out, Check Now).

## Prefs: Publish update (S1–S3, Dev only tonight)

Shown in About under the Developer mode row only when Developer mode is on **and** the extension directory
resolves into a git checkout (`git -C <realpath> rev-parse --show-toplevel` succeeds). Logic in
`tools/publish-dev.sh` (also usable from a terminal) so prefs only runs a script. Every command resolves
`git remote get-url --push --all origin` and requires exactly one push URL for
`github.com/kentallenduke/andromeda-dev` (HTTPS or SSH, optional `.git`). With `PUBLISH_DEV_TESTING=1`,
`PUBLISH_DEV_TEST_REMOTE` can name a local bare repository by absolute path or `file:` URL.

- `tools/publish-dev.sh status` → JSON: current branch, HEAD SHA, validated push URL, upstream SHA from
  `git ls-remote <push-url> refs/heads/<branch>`, unpublished commit subjects (upstream SHA to HEAD, after
  fetching from the same URL), dirty flag.
- `tools/publish-dev.sh publish` → refuses a dirty tree or a detached HEAD; runs `tools/run-unit-tests.sh` and
  `tools/lint.sh` (status lines on stdout); then `git push --porcelain <push-url> <reviewed-sha>:refs/heads/<branch>`
  (plain, never force). Success requires porcelain output confirming that SHA and destination ref. Prints
  the SHA that the push replaced (or "new branch").
- `tools/publish-dev.sh undo <old-sha> <new-sha>` → `git push --force-with-lease=<branch>:<new-sha> <push-url>
  <old-sha>:refs/heads/<branch>` *(F)*, so it can't discard someone else's push. Not offered when the push
  created the branch.

UI: **S1** rows "This PC" (`<checkout dir name> · <branch> · <short sha>`), "Publish to" (Dev; label shows
the branch — Dev publishes the branch the live checkout is on *(F)*), expander "Not on GitHub yet · N
commits" (raw subjects, first 3 + "… N more"), pill "Publish" (insensitive with "Nothing to publish" when 0, or
"Commit or stash your changes first" when dirty). If origin fails validation, S1 disables Publish and
shows "This checkout's origin isn't the Dev repository." **S2** steps Unit tests / Lint / Push with counts; a failure
stops before Push with an error banner + Copy Log. **S3** "Published to Dev" / "<short sha> · just now. Your
other PCs see it at their next check, or now with Check Now." + an `Adw.Toast` "Published to Dev" with Undo
(10 s). After Undo: toast "Publish undone".

The receiver's "published <time>" uses the target commit's committer date; `publisher` stays null tonight.

## Rev 1 (11-29): check every hour

USER 11-29: the automatic check runs once an hour, not once a day. Only the interval changes: still one
check about 60 s after sign-in, a one-shot timeout (no polling loop), the same lock/unlock and failure rules,
1 hour after the later of `update-last-check` and the last uncancelled attempt. An hourly check is one
`git ls-remote` of a single ref; it fetches only when the sha differs from the installed build. The About ›
Updates switch subtitle reads "Every hour and when you sign in". Tests: the schedule test asserts the
1-hour interval and that a failed or lock-cancelled check stays due as before.

## Testing

- **Python unit tests** (`tools/update-worker-test.py`, `tools/admin-install-update-test.py`, added to
  `tools/run-unit-tests.sh`): local bare repos as remotes (URL constants overridable only by an env var that the
  test sets, `ANDROMEDA_UPDATE_TEST_REMOTES`, ignored unless `ANDROMEDA_UPDATE_TESTING=1`), `systemd-run`,
  `pkexec`, `gh` and `meson` stubbed through PATH; phases, folding, non-ancestor, auth error, cancel,
  reconcile, 126/127 → ready-to-install; root-helper path validation (symlink component, wrong owner,
  group-writable, wrong prefix, wrong project) without root (checks are functions taking uid/paths).
- **JS unit tests** for `lib/updateState.js` and `lib/updateView.js` (every phase → rows/chip text).
- `tools/publish-dev.sh` test against a temp bare repo (publish, undo with lease, undo refused after a third
  push, dirty refusal).
- **Probe** step `updateChip` (`tools/probe/coverage.json`): fixture state files through
  `ANDROMEDA_UPDATE_STATE_DIR`, with the receive-side gate forced on by a probe-only hook; checks the chip
  appears left of Quick Settings with the arrival, each phase's label and card text, card opens only on click,
  Later hides it, no chip in fullscreen, no CRITICALs; screenshots at `PROBE_SCALE=1|1.6666667|2` and with
  Large Text.
- `glib-compile-schemas --strict --dry-run schemas/`; `meson setup` dry build to check `build-info.json` and
  the policy action land in the install tree (`tools/package-test.sh` if it covers it).

## Owed in the morning (needs sudo, a logout or the live install)

1. Run `install.sh` once on the desktop to install the new worker, helper subcommand and polkit action.
2. A real update on the desktop: chip → Update → password → Log Out → R1 shows the new commit. First check
   whether pkexec from the `systemd --user` unit reaches the Shell's polkit agent; if not, every update needs
   the Install click (`ready-to-install`).
3. Build environment: if cargo/rustc come from `~/.cargo/bin` via a shell profile, the unit's PATH misses them.
4. A Dev publish + Undo from the laptop.
5. Whether the packaged login-screen copy needs a refresh after an update (if so, it must join the same root
   step, under one password).

## Questions for the user

- **Public "What's new":** the public repo is one squashed commit, so there is no range to log. Suggested: each
  public publish becomes a child of the previous public commit with the folded notes as its message (a
  fast-forward push the receiver can log). That puts commit subjects on the public repo and ends the
  one-commit convention.
- Any of the *(F)* picks above.

## Rev (2026-12-01): "After you log out" names the installed version (user report)
User screenshot after updating 1.0 Beta 4 → 4.1 in-session, then opening Settings: "Running now  1.0 Beta 4 · 7ef6845"
(right) and "After you log out  1.0 Beta 4 · e91849e" (wrong: should be 1.0 Beta 4.1). `UpdatePreferences` starts
`installedVersion` from the running extension's in-memory metadata and rereads the on-disk `metadata.json` only in
`_refreshBuild()` when `build-info.json` changes while the page is open; an update installed before the page opened
never reaches it.

- On start, after reading the on-disk build commit, load the on-disk `metadata.json` once (same async read and
  fallback as `_refreshBuild`) and set `installedVersion` from its `version-name` (else `version`), then render.
  Keep `versionName` (Running now) from the Shell's `GetRunningBuild` / in-memory metadata as today.
- A later `build-info.json` change keeps working as now.
- About rereads both files after connecting the directory monitor and coalesces changes to either file, so a later `metadata.json` copy refreshes the installed name even when the commit stays the same.
- **Test:** update-prefs-test: running metadata "1.0 Beta 4", on-disk metadata "1.0 Beta 4.1", on-disk build commit
  differs from the running commit before the page opens → the installed row reads "1.0 Beta 4.1 · <short>" and the
  running row "1.0 Beta 4 · <short>".

## Rev 2 (2026-12-01): check again while an update waits for logout (user request, Beta 4.1.3)
USER 12-01: "if an update gets installed but is sat on pending log off, allow the user to check for updates again. It
should apply the new update if the updater finds a newer build." The worker already compares against the on-disk
`build-info.json`, allows `check` in the `installed` phase and `start` from `available`, and installs over a pending
build; only `lib/updateView.js` blocks it: `phaseOf` returns `installed` whenever running ≠ disk, so About has no Check
Now and a newer `available` result never shows.

- `phaseOf`: when running ≠ disk commit, an `available` state whose `target` differs from the disk commit stays
  `available` (chip "Update", card, About R2, Update/Switch actions as today; "What's new" lists disk → target, which
  the worker already computes). Any other phase there is `installed` as today. Precedence of the running phases,
  `failed` and `ready-to-install` is unchanged.
- Later on that newer offer (`target === update-later`) shows the "Log out to finish" chip and card instead of no
  chip, because the pending build still needs a logout.
- About R4 (`installed`): the status row's actions become **Log Out** (primary), then **Check Now**, with `busy`
  while a check runs (same spinner as R1). A check that finds nothing newer leaves R4 as it is (worker writes
  `idle`; disk ≠ running still derives `installed`).
- After the newer update installs, R4 and the chip show `installed` again and "After you log out" names the newer
  build (Rev 2026-12-01 above).
- No worker, schema or chip-layout change. The hourly automatic check already runs in this state, so the chip also
  turns into "Update" on its own when a newer build is published.
- **Tests** (`tools/update-view-test.js`): running ≠ disk + `available` (target ≠ disk) → chip "Update", About title
  "Update available"; same with `laterTarget === target` → chip "Log out to finish"; running ≠ disk + `available`
  with target === disk → `installed`; R4 status actions "Log Out|Check Now" and `busy` follows `checking`; the
  existing installed/idle assertions keep passing.

## Rev 3 (2026-12-01): Branch falls back to Dev while Developer mode is off (user: "fix the old edge case")
Rev 2 review found: with `update-channel` = `branch` and Developer mode then turned off, About's Check Now shows
"Choose an update channel first" and never runs, while the hourly automatic check still uses the hidden branch, and
R1's channel menu (Stable/Dev only) shows no matching choice.

Rule: **Branch applies only while Developer mode (`extension-guard-developer-mode`) is on. With it off, the effective
channel is `dev`** (private repo, branch `stable`). The stored `update-channel`/`update-branch` keys are not
rewritten, so turning Developer mode back on restores Branch.

- Worker `check_target`: only when the channel came from GSettings (no `--channel`), a stored `branch` with Developer
  mode off becomes `dev` (and the stored branch is ignored). An explicit `--channel branch` is unchanged. In testing,
  `get_setting` reads the env var `ANDROMEDA_UPDATE_` + the key without its `update-` prefix, uppercased, `-` → `_`
  (so `ANDROMEDA_UPDATE_EXTENSION_GUARD_DEVELOPER_MODE`); booleans parse `'true'` → True, anything else → the default
  (False). Outside testing, `gsettings get` as today.
- Prefs (`lib/updatePreferences.js`): one helper gives the effective channel (`branch` + Developer mode off → `dev`);
  `_render` passes it as `channel` (Developer mode on + `editBranch` still shows `branch`), and Check Now passes
  `--channel <effective>` (and `--branch` only when the effective channel is `branch`). Remove the "Choose an update
  channel first." refusal; keep "Apply the branch name, then Check Now." while a branch edit is open.
- So R1 shows Dev selected and "· Dev ·" in its subtitle, and the auth row (R6) follows Dev.
- A check after the fallback may offer a non-ancestor target ("Switch to <short sha>"); installing still needs the
  user's click.
- **Tests:** `tools/update-worker-test.py`: settings channel `branch` + branch `release/new` + Developer mode false →
  `ls-remote` of the dev URL `refs/heads/stable` and state channel `dev`; same with Developer mode true → `release/new`
  on the dev URL; `--channel branch --branch release/new` with Developer mode false still checks `release/new`.
  `tools/update-prefs-test.js` (or the existing prefs dispatch test): stored `branch` + Developer mode off → Check Now
  dispatches `check --channel dev` with no `--branch`, no error; Developer mode on → `--channel branch --branch <b>`.
- **Known limit (review, accepted):** a Branch offer already found while Developer mode was on stays shown until the
  next successful Dev check replaces it (within an hour, or Check Now); a failed Dev check (e.g. expired `gh` sign-in)
  leaves it. Installing it still needs the user's click, and it comes from the same private repo.

## Rev 4 (2026-12-05): same files, different commit = up to date (user report)
User reinstalled from the private stable checkout (`b2d865d`) and About showed "Update available · 1 change ·
Stable" with Switch to `d4e0b03`. That is the public squashed copy of the same release: both commits have git tree
`c1f94d08`. The worker compares commit SHAs only, so every install built from the private repo is offered its own
public twin (and the reverse on the Dev channel).

Rule: **the installed build is up to date when the target commit's git tree equals the installed build's git tree**,
whatever the commit SHAs are.

- `packaging/build-info.py`: add `"tree"`, the output of `git rev-parse HEAD^{tree}` in the same `.git`-exists
  branch as `commit` (null otherwise, and null if git fails). Key order: commit, tree, date, ref, origin.
- Worker (`helper/andromeda-update`): `build_tree(path)` beside `build_commit`, same validation (`SHA.fullmatch`,
  else None). In `find_target`, after the fetch and `rev-parse` of the target: if the installed tree is known and
  `git rev-parse --verify <target>^{tree}` equals it, return None (same result as `sha == installed`, so the state goes
  back to idle and a stale `available`/`failed` offer for that target clears). The `sha == installed` early return
  before the fetch stays.
- A build-info without `tree` (every install before this rev) keeps today's commit-only behavior; nothing else
  changes. No prefs, shell or schema changes.
- Known limit (accepted): if private stable is ahead of public stable (public published only when asked), a private
  install is still offered the older public commit as "Switch"; installing it needs the user's click.
- **Tests:** `tools/update-worker-test.py`: (1) installed build-info `{commit: X, tree: T}`, remote branch at a
  different commit Y whose tree is T → check leaves phase `idle`, no target; (2) same with an existing `available`
  state for Y → back to idle; (3) Y with a different tree → `available` with `ancestor: false` as today; (4) build-info
  without `tree` → `available` as today. A packaging test (existing build-info test if there is one, else in
  `tools/package-test.sh` or a small check in `tools/update-worker-test.py`) that `build-info.py` on a git checkout writes
  `tree` == `git rev-parse HEAD^{tree}`, and null outside a checkout.

## Rev 5 (2026-12-06): one stable branch, released from master (user)
User: "kill off the Dev branch: the stable branch will be the only one, which pulls from master." Picked (of three
options): **drop the private repo's `stable` branch.** `andromeda-dev` keeps `master` (full history, where sessions
merge); no more cherry-picks to a second stable. Each release copies master's tree onto the public repo's `stable`
as one squashed commit. Release 1.0 Beta 7.1 is the last push to `andromeda-dev` `stable`, so a PC still on the
Dev channel updates once into this rev; the branch is deleted after that.

**Channels.** `stable` (public repo, branch `stable`) and `branch` (private repo, branch from `update-branch`,
Developer mode only). The `dev` channel is gone.
- Worker (`helper/andromeda-update`): `CHANNELS = ('stable', 'branch')`. A `dev` channel, stored or from
  `--channel dev`, is read as `stable` with no error and no `gh` check. Rev 3's fallback (stored `branch` with
  Developer mode off) now gives `stable`, not `dev`. The state file records the effective channel. The `dev` URL
  constant is renamed `private`, because only `branch` uses it now.
- Schema: keep the `dev` nick in the `update-channel` enum so stored values stay valid, and say in the key's
  description that it is obsolete and read as `stable`. Don't write the key to migrate it.
- `lib/updateState.js` `CHANNELS = ['stable', 'branch']`; a state or setting with `dev` normalizes to `stable`.
- `lib/updateView.js`: drop `dev` from `CHANNEL_NAMES` and from the R1 combo, which becomes Stable (+ Branch… with
  Developer mode on). R6 (auth) shows only for Branch, with the copy "Branch needs this PC signed in to GitHub. Run
  gh auth login in a terminal, then Check Now."
- `lib/updatePreferences.js` `effectiveChannel`: `dev` → `stable`; `branch` with Developer mode off → `stable`.
- `lib/settingsIndex.js`: drop the `dev` keyword from the update-channel entry.

**Publish update (S1–S3)** stays: it pushes the checkout's current branch (normally `master`) to `andromeda-dev`,
and a PC with Branch = that branch picks it up.
- `tools/publish-dev.sh status|publish`: when the current branch is `stable`, `publish` refuses with "Stable is
  released to the public repository with tools/release-stable.sh." and `status` returns it as a new JSON field
  `blocked` (string or null). Prefs show it like the origin error (Publish insensitive).
- S3 copy: "<short sha> · just now. PCs on Branch <branch> see it at their next check, or now with Check Now."
  "Publish to" and the toast keep "Dev" (it names the private repo).

**Release: `tools/release-stable.sh`** (terminal only, no UI). Usage:
`tools/release-stable.sh [--dry-run] [--yes] "<version-name>: <summary>"`.
1. Refuse unless the checkout is clean, on `master`, and `HEAD` equals `git ls-remote origin refs/heads/master`
   (master must be pushed to `andromeda-dev` first, so the public tree has a private twin for Rev 4's tree match).
2. Run `tools/check-public.sh`; stop on any hit.
3. `git fetch --no-tags <public-url> stable`. Refuse if `HEAD^{tree}` equals `FETCH_HEAD^{tree}` ("Public stable
   already has this tree.").
4. `git commit-tree HEAD^{tree} -p FETCH_HEAD -m <message>` with author and committer `Kent Duke
   <10662332+kentallenduke@users.noreply.github.com>`. Use commit-tree, not `add -A`: it keeps vendored files that
   `.gitignore` matches. Print the new SHA and `git diff --stat FETCH_HEAD <new>`.
5. Without `--yes`, ask "Push to public stable? [y/N]" on `/dev/tty`. `--dry-run` stops before asking.
6. `git push --porcelain <public-url> <new>:refs/heads/stable`, a plain push and never a force push. Confirm the
   porcelain line as `publish-dev.sh` does, then print the public SHA.
The public URL is a constant (`https://github.com/kentallenduke/andromeda.git`). With `RELEASE_STABLE_TESTING=1`,
`RELEASE_STABLE_TEST_PUBLIC` and `RELEASE_STABLE_TEST_ORIGIN` may name local bare repositories by absolute path.

**Tests.**
- `tools/update-worker-test.py`:
  - a stored `dev` setting checks the public URL `refs/heads/stable` without `gh`, and the state channel is `stable`.
  - `--channel dev` behaves the same.
  - Rev 3's case (stored branch, Developer mode off) now checks the public stable.
- `tools/update-state-test.js`, `tools/update-view-test.js`, `tools/update-prefs-test.js`: no Dev row, `dev` →
  `stable`, R6 only for Branch, effective channel cases.
- `tools/publish-dev-test.py`: branch `stable` → publish refused with the message; status `blocked` set; on
  `master`, `blocked` is null.
- New `tools/release-stable-test.py` (add it to `tools/unit_suite.py` beside `publish-dev-test.py`), with local
  bare repos:
  - Refusals: a dirty tree, not on master, HEAD ≠ origin master, a check-public hit (a planted file containing one of its scratch-path patterns), and
    the same tree.
  - `--dry-run` pushes nothing.
  - `--yes` pushes one commit whose tree is master's, whose parent is the old public stable, and whose author is
    the noreply address.

**Review fixes**

- Release passes the captured master commit to `tools/check-public.sh` so the scan sees every published file,
  including files omitted from the checkout. Without a commit argument, the script scans the working tree as before.
- Saved Dev offers in `available`, `ready-to-install`, or `failed` become idle Stable state with the target, changes
  and error cleared. Running updates keep their progress, and stale Start and Install requests are refused.
- Release fetches `refs/heads/stable` explicitly so a tag named `stable` cannot supply the release parent.
- The fast-forward push leases `refs/heads/stable` against the fetched parent and keeps porcelain confirmation.
  If public stable moves before the push, the release fails and preserves the remote tip.

## Rev 6 (2026-12-07): "Andromeda was updated" notification (user request)
User: "when updating to a new build, add a notification saying andromeda was just updated, with \"whats new\" and
dismiss button". The first sign-in on a new version posts one notification; it never repeats for that version.

**When.** The running version is the in-memory `metadata['version-name']`, else `metadata.version`, as a string
(the same value `GetRunningBuild` reports). A new key remembers the last version that ran:
- `last-run-version` (`s`, default `''`): "Last Andromeda version that ran in this account". Shell-only state, no
  prefs row, no settings-index entry (like `tips-seen-version`).

Pure rule in `lib/updateNotice.js`: `updateNotice(lastVersion, runningVersion, setupStage)` returns
`{notify, remember}`:
- running version `''`: nothing (`notify: false, remember: false`).
- same as `lastVersion`: nothing.
- `lastVersion === ''` and `setupStage !== 'finished'`: a fresh install; remember silently (first-run setup is the
  welcome).
- `lastVersion === ''` and setup finished: an existing user's first update onto this rev; notify.
- otherwise (any other change, including a downgrade or a dev checkout's version bump): notify.
`remember` is true whenever the version differs. The Shell writes `last-run-version` when it posts (or skips) the
notice, not when the user dismisses it, so ignoring it never brings it back at the next sign-in.

Works on every install type (packaged, dev checkout, the receive side off): it doesn't depend on
`updateReceiveGate`. It doesn't run on the login screen (gdm mode) and doesn't fire again across a lock or unlock.

**Feature.** New always-on feature `update-notice` (`features/updateNotice.js`, `UpdateNoticeFeature`), modes
`['user', 'unlock-dialog']` so a lock doesn't take the notice down, no toggle key (add it to `_featureKey`'s
always-on list in `extension.js`). `enable()` decides with the rule; if it notifies, it posts after Shell startup:
if `Main.layoutManager._startingUp`, wait for `startup-complete`, then a 3 s `GLib.timeout_add_seconds`, so the
banner doesn't land during the login animation. `disable()` removes the source/timer and destroys the
notification source.

**Notification** (`MessageTray`, like `features/sessionRestore.js` `_notify`):
- Source title "Andromeda", icon `icons/andromeda-app-about.svg` (the About art) as a `Gio.FileIcon`.
- Title "Andromeda was updated". Body from `lib/whatsNew.js` `RELEASES`, the entry whose `version` equals the
  running version: "<version> · <first item title>" plus ", and N more" when it has N > 0 further items, e.g.
  "1.0 Beta 7.1 · Swoop Share has its own folder, and 8 more". No matching entry: "Now on <version>".
  The body string comes from a pure `updateNoticeBody(runningVersion, releases)` in `lib/updateNotice.js`.
- Urgency NORMAL, not transient, not resident: the banner shows once, then the notification stays in the tray
  until the user dismisses it or acts.
- Actions, in order: **What's New** opens Explore › What's new exactly like the updater card's What's New (Tips
  launcher `--whats-new`, Settings › About if Explore fails to launch within 5 s), then the notification is
  destroyed. **Dismiss** destroys the notification. Clicking the notification body does the same as What's New.
- Share the updater's launch-and-fallback code instead of copying it: move `UpdaterFeature._openWhatsNew`
  (`features/updater.js`) into a helper both features call, keeping its 5 s wait and its cleanup in `disable()`.
  The updater card's behavior doesn't change.

**Tests.** Unit test for `updateNotice` (each row above) and `updateNoticeBody` (match with 0 / several extra items,
no match). Probe step (`tools/probe/updater.js` or a new `tools/probe/updateNotice.js`, listed in
`tools/probe/coverage.json`): with `last-run-version` set to an older value, re-run the feature's check and assert
one notification titled "Andromeda was updated" with actions What's New and Dismiss and that the key now holds the
running version; then destroy it and restore the key.

## Rev 7 (2026-12-07): notification title "Update installed" (user request)
User, with a screenshot of the banner cut to "Andromeda ...": "Title of the card should be \"Update installed\"".
The Rev 6 notification's title becomes **"Update installed"** (was "Andromeda was updated"); the source title stays
"Andromeda", so the header still names the app. Body, actions and timing don't change. The probe step looks for the
new title.

## Rev 8 (2026-12-09): What's New shows the update's notes (user request, Beta 11)
User: "If the user clicks on \"what's new\" on the update chip, it should not point to the Explore page with the
current build, it should go to the Explore page with the new update build." Until now the card's What's New ran the
installed `tips/main.js --whats-new`, which imports the installed `lib/whatsNew.js`, so it listed what the user
already has.

**Timing.** The fix lives in the installed worker, Shell and Explore. Updating from Beta 10 to Beta 11 still shows
Beta 10's notes; the update's own notes show from the first update offered to a Beta 11 install.

**Worker: notes as JSON, never as code.** When a check finds a target (`describe_target`), the worker reads
`git show <target>:lib/whatsNew.js` in andromeda-source (the target is already fetched). Nothing from the target
commit is ever executed or imported. The worker:
1. Refuses a file over 256 KiB (no notes; not a check error).
2. Parses it with a strict literal parser in Python (no `eval`, no JS engine): optional leading comments and
   whitespace, then exactly `export const RELEASES = <array>;` and nothing after but whitespace and comments.
   Values: arrays and objects (identifier or quoted keys, trailing commas allowed), single- or double-quoted strings
   with the escapes `\\ \' \" \n \t \uXXXX`, numbers, `true`, `false`, `null`. Anything else (template literals,
   identifiers as values, spreads, calls, imports) fails the parse.
3. Keeps only the known fields, each a string: release `version`, `date` (optional); item `title`, `subtitle`,
   `icon`, `tip` (each optional except `title`). A release needs `version` and a non-empty `items` list. At most the
   first 20 releases and 30 items per release.
4. Writes `{"schema": 1, "target": "<sha>", "releases": [...]}` to `whats-new-<target>.json` in the update state
   directory (tmp file + rename, mode 0600), then deletes every other `whats-new-*.json` there.

A check that finds no target (idle) deletes them all. A missing file, failed parse or empty result writes
nothing, logs one line to stderr, and is not a check error. No state.json key: the name comes from `state.target`.

**Shell.** `lib/updateState.js` gains `updateReleasesFile(target, directory = updateStateDirectory())`, which
returns the file's path when `target` is a commit and the file exists, else `null`. The card's What's New
(phase `available`) passes it to `launchTips.whatsNew(...).open(releasesPath)`, which adds `--releases <path>`
after `--whats-new`. The Rev 6 "Update installed" notification is unchanged: after an install the disk already
holds the new build, so its plain `--whats-new` is right.

**Explore.** New option `--releases PATH`. `tips/main.js` reads the file with Gio (at most 256 KiB),
`JSON.parse`s it, and passes it through `updateReleases(json, installedVersion)` in `tips/model.js`: it validates
the shape above (schema 1, string fields only, the same 20/30 caps) and keeps only releases whose `version` is
newer than the installed `NEWEST_RELEASE.version` (the same `localeCompare(..., 'en', {numeric: true})` as
`shouldMarkReleaseSeen`). If the file is missing, unreadable, invalid or has no newer release, Explore logs one
line and opens the installed notes, as before. This also applies when Explore is already open: the running
instance gets the command line and rebuilds the page.

Update mode on the What's new page: the hero shows the newest update version, the dim line reads "Available to
install" (was "Updated <date>"), the first group is titled "New in this update" (was "New in this version"), and
the group below, "Also in this update", lists any other newer releases (in place of "Earlier versions", hidden if
there are none). "See tip" links stay only for tips the installed build has (`visibleTips`). Showing the page in
update mode doesn't write `tips-seen-version`. `--whats-new` without `--releases` returns the page to the
installed notes. Home's "What's new in …" link and the New badges keep using the installed notes.

## Rev 9 (2026-12-10) — Dev channel and nightly promotion

[Spec 122](122-dev-channel.md) supersedes the channel visibility and Developer mode rules above. Public beta
keeps the `stable` value, and Dev uses `branch` with master as its default. About checks private repository
access when it opens. Verified installs record their commit, time and channel for the nightly preparation job.

## Rev 10 (2026-12-11): the channel can always be switched back (user report)
User report with a screenshot: after picking Dev, About shows "Update available · Dev · Switch" and no way back to
Public beta. Cause: `lib/updateView.js` adds the **Update channel** row (and the Dev **Branch** row) only in the
`idle` phase. Picking Dev finds a Dev build at once, the phase becomes `available`, and the row disappears.

- Show the Update channel row in `idle`, `available` and `ready-to-install`, below the status row and the What's new
  row, with the same options (Public beta, and Dev with private-repository access). The Branch row follows it when
  Dev is selected, as in `idle`.
- In `downloading`, `building` and `installing` show the row too, insensitive (an install can't change channel
  midway). Other phases (errors, restart needed) show it sensitive.
- Changing the channel while an offer is shown drops that offer and checks the newly selected channel, exactly as a
  change in `idle` does today (`_channelRow` writes the key and re-renders; make sure the pending offer from the old
  channel is not kept: verify how the state/worker reacts to a channel change and fix it if it keeps the old target).
- Switching back from Dev to Public beta on a machine running a Dev build offers the Public beta build with the
  existing "Switch" action (it isn't an ancestor). No new strings.

### Tests
- Unit (`tools/` test that covers `lib/updateView.js`): the channel row exists in every phase listed above, is
  insensitive only while downloading/building/installing, and the Branch row follows Dev in `available`.
- Unit: a channel change while `available` from Dev leads to a check of Public beta and no stale Dev target.

### Review fixes

Each offer records its channel and, for Dev, its branch. The worker checks both against current settings under
the state lock before accepting Update or Install and when the job starts. About and the Shell chip hide stale
offers immediately. Changing the channel or applying a different Dev branch starts a check that continues if About
closes, and the check clears any stale offer before contacting GitHub. If the access check fails or times out,
About keeps the saved Dev choice visible so Public beta can be selected. Failed checks in the idle state show
`Could not check for updates.` and keep Check Now. Direct Meson upgrades remove the retired promotion preferences
module from the previous install and its manifest. The preferences probe uses offers for the selected source
and waits for the channel check before applying a branch.

## *Rev 11 (2026-12-11)* Dev is the only channel for now
User 2026-12-11: "Cut public beta for now, only have dev which is just master. Once we're ready, we'll stage public beta,
and that'll be the channel users will be on", then "keep the channel switching logic, we'll need that later".

- `update-channel` defaults to `branch` (Dev), and `update-branch` stays empty, which is `master`.
- About hides the Update channel and Branch rows, and Settings search has no entry for them. One constant,
  `CHANNEL_CHOICE` in `lib/updateView.js`, turns them back on.
- All of Rev 10's switching code, keys, worker options and tests stay. The tests turn the choice on.
- Uninstall waits for a running check as well as a running update, and pauses About's channel and branch listeners
  before it resets settings.
- To stage Public beta: set `CHANNEL_CHOICE` to true, default the key to `stable`, and feed `stable` from the latest
  published GitHub release instead of the tip of the public branch. Also fix then: a channel change made just as an
  update starts is saved but not checked until the next check.

## *Rev 12 (2026-12-12)* Updates within one version
User 2026-12-12, with a screenshot of the Quick Settings build name ("Andromeda Nightly 12122026-1 · f0ba57055"):
"Also allow updates on the same version, but on the right side with the commit ID, that should change".

An update is a new commit; the version name may stay the same. The worker already offers, builds and verifies by
commit, and the Quick Settings build name already shows the running commit. Three places still look at the version
name only:

- **"Update installed" notification (Rev 6).** `last-run-version` now remembers the running build: the version name,
  then a space and the full running commit when the install has one (`nightly-12132026 <sha>`). A checkout without
  `build-info.json` keeps the bare version name. A different build notifies, the same one stays silent. The commit is the
  one captured when the Shell loaded the extension (`lib/buildLabel.js`), not a fresh read of the disk.
  When only the commit changed, the body is the version name and the first nine characters of the commit
  (`nightly-12132026 · 1a2b3c4d5`), because the version's first note is probably old news. Otherwise the body is as in
  Rev 6. A value saved before this rev (bare version) with the same version name notifies once.
- **What's New for an offered update (Rev 8).** Notes for the installed version count too, but only the items the
  installed notes for that version don't have (compared by title and subtitle). No such item: that release is left out.
  Newer releases are unchanged. New badges and `tips-seen-version` stay per version.
- **Commit length.** The updater's short commits (About and the chip card) show nine characters, like the Quick Settings
  build name, so the two can be compared.

Tests: the notice rule and both bodies; release notes with the same version (new items, no new items, changed
subtitle); a worker check and install where only the commit differs and `metadata.json` stays the same; the Quick
Settings build name for two commits of one version. The notice probe step also covers a changed commit.

Review decisions: a commit whose files are identical to the installed ones is still not offered (Rev 4), because there is
nothing to install. Explore left open across two updates compares with the notes it started with, which match the build
that is still running.

## *Rev 12 (2026-12-21)* Public Beta 1 stages the Release channel
User 2026-12-21: "with this one, we can do the public beta now. For public beta, make it 'release' on the updater, then remove
the label at the bottom of the quick settings (reserve that one for dev)".

- The `stable` channel is named **Release** in About (`CHANNEL_NAMES.stable`); the enum value on disk stays `stable`.
- `update-channel` defaults to `stable`, so a new install follows public releases. `CHANNEL_CHOICE` is true again: About
  shows the Update channel row with Release, and Dev only after the private-repository access check (Rev 10). A saved
  `branch` value stays Dev; the user's own machine keeps Dev by choosing it once in About.
- Known limit: the Release channel still follows the tip of the public `stable` branch, not the latest GitHub release
  (Rev 11's note). Publish to public `stable` only for releases; a docs-only push there is offered as an update.
- Known limit: a public install from before Public Beta 1 has the old `branch` default and can't reach the private Dev
  repository, so its updater reports a check failure until the user runs the install command once.
- Review (2026-12-21): `tools/release-stable.sh` refuses a public tree whose `version-name` starts with `nightly-` and a
  `--version-name` with characters other than letters, digits, spaces and `. + -`. Known limits, rare: switching from
  Release to Dev drops What's New notes for nightlies (Explore compares names, and "Public Beta N" sorts after every
  `nightly-` name; only the owner switches); a channel change made as an update starts is saved but not checked (Rev 11).
