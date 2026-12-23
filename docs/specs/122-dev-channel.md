# Spec 122: Dev channel and scheduled promotion to the public beta

Status: written 2026-12-09. Phases 1–3 implemented 2026-12-10. First live promotion pending.

## Why

User 2026-12-09: "a Dev channel specifically for me where I make the changes, then every 1-2 weeks it automatically
updates the public beta." Andromeda is entering its public beta phase. Today every public release is cut by hand by a
coordinator session following the Beta 10 recipe. The goal is that the user lives on the newest work, and the public
beta moves on a steady rhythm without a hand-run release each time. The public beta only gets builds that have been
tested on real hardware and lived on the user's machine first.

## Today

- Spec 95 defines the updater channels. `stable` is the public repo `kentallenduke/andromeda`, branch `stable`. `dev`
  is obsolete and read as stable. `branch` is any branch of the private `kentallenduke/andromeda-dev`. It shows only
  with Developer mode on, and it reads through `gh auth git-credential`.
- The worker (`helper/andromeda-update`) runs as the user through `systemd-run --user` and installs through
  `pkexec andromeda-admin install-update`.
- `tools/release-stable.sh` squashes origin master's tree onto public `stable`. It fetches public stable fresh, uses
  commit-tree and pushes with `--force-with-lease`. The coordinator does the version bump, What's New, tags, the
  GitHub release and the README/FAQ testing-hours hold-back by hand.
- The full sweep (`tools/probe/sweep.sh`) needs nested GNOME shells and headless probes on this machine. It runs
  overnight when the user starts it.

## Channels after this spec

- **Public beta** (the `stable` enum value, unchanged on disk): public repo, branch `stable`. The default for
  everyone. Label "Public beta" until 1.0, then "Stable".
- **Dev** (the `branch` enum value, renamed in the UI): the private repo. Branch `master` by default; any other
  branch stays available for testing a branch. Shown only when `gh auth token --hostname github.com` succeeds and
  `git ls-remote` can read `andromeda-dev`; Developer mode is no longer required. On a machine without that
  access the row doesn't exist, so only the user ever sees it.
- No new GSettings enum values: `update-branch` defaults to `master` when empty and the channel is Dev. The schema
  default stays `''`.

## Promotion job

A systemd **user** timer on the user's machine: `andromeda-promote.timer`, weekly by default and set by
`promote-interval-days` (7 or 14). It runs `tools/promote.sh` in a dedicated worktree (`../wt-promote`, detached).
Never in `andromeda/`.

### Choosing a candidate

The newest commit on `andromeda-dev` master that meets all four gates:

1. **Swept.** A full sweep (`tools/probe/sweep.sh`, every lane) passed on that exact commit. Known flakes count as
   passed only when they appear in the flake list with a "passes alone" rerun recorded by the sweep. The sweep writes
   `~/.local/state/andromeda/sweeps/<sha>.json` with the lanes, counts and verdict. The promotion job reads only that
   file and never reruns the sweep.
2. **Lived on.** The user's machine installed it through the Dev channel at least `promote-soak-days` (default 3)
   ago, and hasn't installed an older commit since. The worker appends each install to
   `~/.local/state/andromeda/installs.jsonl` with the sha, time and channel.
3. **Not held.** `~/.config/andromeda/promote-hold` doesn't exist. Its first line, if present, is the reason shown in
   the notification. The prefs Dev section has a "Hold promotion" switch that writes and removes the file.
4. **New.** Its tree differs from public stable's tree.

If no commit qualifies, the job sends one notification ("No public beta this week: <first failed gate>") and exits.

### Preparing the release

In `../wt-promote`, from the candidate:

1. Bump: `metadata.json` version +1, version-name "1.0 Beta N" (N = the current beta + 1).
2. Release notes draft from the spec Revs and merge subjects since the last release tag, grouped as Added, Changed
   and Fixed. Lines come from each Rev's first sentence. Commits marked `tools:`, `docs:` and spec-only commits are
   left out. The same text becomes the What's New entry (`lib/whatsNew.js`, max 6 lines; the oldest
   entry is dropped so at most 4 remain, spec 113) and the GitHub release
   notes, which end with "Log out and log back in after updating."
3. Version tests updated, then the unit suite and lint under the heavy lock. A failure stops the job with a
   notification and the log path.
4. Hold-back: apply the README/FAQ testing-hours patch, as in the Beta 10 recipe.

Nothing is pushed yet.

### Publishing (tap to publish)

The job sends a desktop notification: "1.0 Beta N is ready", with the first 3 note lines and two actions.

- **Review**: opens a small prefs page with the full notes (editable text), the candidate sha, its sweep summary and
  soak time.
- **Publish**: runs the push sequence in order:
  1. push the bump and hold-back commits to `andromeda-dev` master;
  2. `release-stable.sh --yes`;
  3. the public tag through `git mktag` with the noreply tagger;
  4. dev tag `v1.0-betaN`;
  5. `gh release create`;
  6. revert the hold-back and push.

  Each step is idempotent and logged. A failure stops the sequence and the notification says which step.

If the notification is dismissed without Publish, the prepared release stays in `../wt-promote` until the next run,
which rebuilds it from a newer candidate if there is one.

**Later (not this spec's first version):** a `promote-auto` key that publishes without the tap once three cycles
have gone cleanly. It stays off until the user turns it on.

## Versioning (decided, USER 12-09; build names changed 12-10)

User 2026-12-10: builds are named `nightly-MMDDYYYY` for now, starting with `nightly-12112026` (spec 37 Rev 40), which takes
the place of 1.0 Beta 12. Read "1.0 Beta 12" and "1.0 Beta N" in this spec as the nightly name. Dev still mirrors Stable.

"Dev will mirror stable for now, both Dev and Stable should be Beta 12."
- Dev uses stable's scheme: `metadata.json` version + version-name "1.0 Beta N". No separate date or build numbering
  for Dev for now.
- When the Dev channel goes live, both Dev and Stable are labeled **1.0 Beta 12**. Each promotion then bumps
  N as in "Bump" above.

## Safety

- Only the user's machine runs the job. The timer unit installs only when the Dev row is visible (gh access to
  `andromeda-dev`), so other installs never get it.
- The job never force-pushes except `release-stable.sh`'s existing `--force-with-lease` on public stable.
- It never pushes while another git push to the same remote is running. A lock file in `$XDG_RUNTIME_DIR` makes it
  so.
- It never runs while the sweep or a probe runs. It takes `andromeda-heavy.lock` for its unit suite and gives up
  after 2 h of waiting.
- Uninstall (spec 28) removes the timer, the hold file and the state files. Turning the extension off leaves them.

## Files (expected)

- `helper/andromeda-update`: record installs, Dev default branch, gh-gated visibility.
- `lib/updatePreferences.js`: Dev row, "Hold promotion" switch, Review page.
- `tools/promote.sh`, `tools/release-notes.py` (new).
- `data/systemd/andromeda-promote.{service,timer}.in` (new, user units).
- `tools/probe/sweep.sh`: write the per-sha verdict file.
- Spec 28 uninstall list, `packaging/` install rules, schema keys `promote-interval-days`, `promote-soak-days`.

## Testing

- Unit:
  - candidate selection with fixture sweep and install files (every gate failing alone, soak boundary, rollback
    within the soak window);
  - notes generation from fixture logs;
  - promote.sh with a local bare repo standing in for both remotes (like `publish-dev-test.py`).
- No live public push in tests. The first real promotion is watched by a coordinator session.

## Order

After Beta 11 ships. Phase 1: Dev channel rename and visibility, plus install records. Phase 2: sweep verdict files.
Phase 3: promote.sh and the notes draft with tap to publish. Each phase is its own Rev and merge.

## Rev 1 (2026-12-10) — Dev channel and install history

About shows Public beta and, after a successful private-repository access check, Dev. The check runs asynchronously
when About opens and has five seconds total for the GitHub CLI token check and the read of Dev master. A machine
without the CLI has no Dev controls. Developer mode has no effect on Dev receipt. An empty branch means master,
and the old `dev` setting still resolves to Public beta. Successful verified updater installs append their SHA,
UTC time and channel to `${XDG_STATE_HOME:-~/.local/state}/andromeda/installs.jsonl`. Fetching and building
an update do not make a history entry.

## Rev 2 (2026-12-10) — Sweep verdicts

Only `tools/probe/sweep.sh` publishes the verdict file at the end of the sweep. The file records all four
lanes, their pass counts, failures, skips, and any known-flake reruns that passed alone. It records the exact
commit and the hardware result. An interrupted run, a changed HEAD, and `--no-hw` produce no verdict.
Dirty or failing full sweeps cannot qualify. An old completion stamp without a verdict does not qualify.

## Rev 3 (2026-12-10) — Weekly nightly preparation and publish

The installer lays down the user timer without enabling it. Extension startup and updates never enable it.
The Dev switch **Prepare a nightly every week** is off by default and is the only interface that enables the timer.
Its preparation interval can be one or two weeks. The Hold promotion switch keeps its reason in the hold file.
The timer prepares a draft. Only pressing **Publish** starts the push, tags, GitHub release, and documentation
restore. Review opens About with the candidate, the sweep results, the install date, and editable release notes.

The draft's local calendar day supplies `nightly-MMDDYYYY`, for example **nightly-12182026 is ready**.
The version number advances by one from the newer of Dev master and Public beta, and the RPM Release matches it.
The full nightly name is the version-name and the tag on both repositories. The channel labels stay **Public beta**
and **Dev**.
Draft notifications say “nightly.” The owner controls have no What's New item.

## Rev 4 (2026-12-10) — Implementation deviations

- The timer ships on all packaged installs. Only accounts with private-repository access see its switch in About.
  A persistent weekly systemd calendar event skips alternate weeks when the interval is set to 14 days.
- Preparation uses the detached `wt-promote` sibling of the installer's `andromeda-source` checkout.
  Uninstall removes the timer enrollment, state and hold file. It leaves that checkout for the owner to inspect.
- Scheduled publishing uses a recorded public squash with an exact lease. It does not call the manual release
  script, whose options and normal output are unchanged. When the candidate is behind master, Dev receives a
  version bump that preserves newer commits, with the exact release commit as a second parent. The private tag
  points to that release commit. Public beta gets only the tested candidate's tree with its release edits.
- Edits in Review change the GitHub release notes. The prepared release catalog retains at most six generated
  public changes from the validated draft, and excludes spec 122. Publish rechecks the hold, sweep and install
  gates before the first push. If a destination moved before publishing, a fresh draft is required.
- New and updated host tests use temporary local bare repositories and simulate publish transport. The first
  live notification, timer and publish sequence remain for the coordinator to watch.

## Channels and build names (USER 2026-12-10)

- **Dev** is the user's nightly builds, `nightly-MMDDYYYY`.
- **One public channel:** the public beta, which later becomes stable. Until Public Beta 1 it gets the same builds as Dev, nightly
  name included.
- From Public Beta 1 on, a public build never has a `nightly-` version-name, or it would show the build name and bug icon
  (spec 01). Until then Prepare and Publish give both repositories the nightly name; **change that before Public Beta 1**.

## Rev 5 (2026-12-11) — No Dev section in About (user request)
User request: "none of the Dev options should exist." Publishing stays a manual manager step
(`tools/publish-dev.sh`, `tools/release-stable.sh`), as for nightly-12112026 and nightly-12122026.

- **About:** remove the whole **Dev** section: Prepare a nightly every week, Preparation interval, Hold promotion and
  Nightly draft (`lib/promotionPreferences.js` and its use in `prefsPages.js`), its Settings search entries
  (`lib/settingsIndex.js`) and its probe/test coverage. The **Dev channel** itself (spec 95: Update channel = Dev,
  Branch row, private-repository access check) stays.
- **Promotion job:** the About switch was the only thing that enabled the timer (Rev 3), so stop shipping it: drop
  `andromeda-promote.service`/`.timer`, the promotion notifier (`promotion-notify.js`, its `.desktop` and D-Bus
  service) and the `/usr/libexec/andromeda/promote.sh`, `promote.py`, `release-notes.py` installs from `meson.build`,
  `packaging/andromeda.spec` and the installer, unless something still in use needs one of them (check: the updater's
  What's New notes, spec 95 Rev 8, may use `release-notes.py`; keep what is used and say so). The repository keeps
  `tools/promote.*` and their tests as manual tools.
- **Schema:** remove `promote-interval-days` and `promote-soak-days` and anything else only the Dev section used (no
  migrations before Public Beta 1). Keep metadata/schema in sync.
- **Uninstall** keeps removing an old promote timer enrollment, state and hold file, so machines that had it end
  clean.
- Tests: update every test that referenced the removed pieces; add a check that About has no Dev section rows.

## Rev 6 (2026-12-11): Public beta is on hold
User 2026-12-11: only Dev for now, which is `master` and no other branch. Public beta is staged later and becomes the
channel users are on. The channel code stays, and About hides the choice until then (spec 95 Rev 11).

## Rev 7 (2026-12-21): Public Beta 1
User 2026-12-21: version 63 becomes the public beta. Dev keeps `nightly-MMDDYYYY`; the public build gets its own
version-name, starting with **Public Beta 1**, so Quick Settings shows no build label there (spec 01: only `nightly-` names
get it). `tools/release-stable.sh --version-name "<name>"` writes the public commit with that name in `metadata.json` and on
the What's New entry that carries the Dev name, so the update notice still finds its entry; Dev master is unchanged. The
option refuses a `nightly-` name. The channel is labeled **Release** (spec 95 Rev 12), not "Public beta".

## Rev 8 (2026-12-21): What's New history and the next public name

User, 2026-12-21: "make the changelog history 3 for beta, and 10 for Dev". The user first asked for the public name
1.0.1, then corrected it the same day: "no it should be Public Beta 1, we need to somehow push the update silently".

- **Dev:** the catalog keeps the newest 10 What's New entries (was 4). `tools/tips-catalog-test.js` enforces 10, and a
  hand-made release entry drops what falls past 10. `tools/promote.py` (manual since Rev 5) uses `MAX_RELEASES = 10`.
- **Public:** `tools/release-stable.sh` keeps the newest 3 entries in the public tree's `lib/whatsNew.js`
  (`PUBLIC_RELEASES=3`). It trims on every public release, with or without `--version-name`; Dev's tree is
  never touched. The `--version-name` rename of the newest entry happens before the trim.
- **Public name:** the public build stays "Public Beta 1". Updates ship as new commits under that same name
  (spec 95 Rev 12).
- **Quiet public update** (user picked "Pill only", 2026-12-21): `tools/release-stable.sh --quiet --version-name "Public Beta 1"
  "<summary>"`.
  - The public tree takes Dev's code but keeps public stable's own `lib/whatsNew.js`: no new items and no relabeled entries.
    It is trimmed to its newest 3 entries; the published Public Beta 1 list has 4, so the first quiet update drops the
    oldest one.
  - `--quiet` needs `--version-name`, and the name must equal the current public stable's `version-name`; otherwise the
    script stops before committing.
  - The "Update Andromeda" pill still offers the update, because nothing installs without it (spec 95: no automatic
    installs).
- **No "Update installed" notice for a quiet update** (amends spec 95 Rev 12): `updateNotice()` in `lib/updateNotice.js`
  remembers the new build silently when the saved build has a commit, the version name is the same, and the name doesn't
  start with `nightly-`. Dev's same-name nightly updates still notify as in Rev 12.
- **Catalog check:** `tools/release-stable.sh` finds entries with a pattern, so a comment after an entry's closing `},`
  could make two entries count as one. After trimming, it reads the result with the update worker's `parse_releases`
  (`helper/andromeda-update`). If the counts differ, it stops without committing, as `tools/promote.py` already does.
- **Known limit:** `tools/promote.sh publish` still pushes Dev's tree to public stable unchanged: all 10 entries and the
  nightly name. It has been a manual tool since Rev 5 and isn't part of the release routine; public releases go through
  `tools/release-stable.sh` only.
- **Tests:**
  - `tools/promote-test.py`: ten entries in, nine kept plus the new one.
  - `tools/release-stable-test.py`: five entries in, three published, and Dev keeps all five. A quiet release keeps the
    published catalog and name; a different name, or no name, is refused.
  - `tools/update-notice-test.js`: a same-name public update stays quiet; a same-name nightly update notifies.
  - `tools/tips-catalog-test.js`: cap 10.

## *Rev 9* Quiet update with new What's New items (2026-12-21)
The user wants a quiet public update to still show its new items. `tools/release-stable.sh --quiet --add-items --version-name
"Public Beta 1" "<summary>"` keeps public stable's own catalog and name, as Rev 8, but puts the items of Dev's newest entry at the
top of public's newest entry (the "Public Beta 1" entry), before the items it already has. Other entries and the trim to 3 stay
as in Rev 8; there is still no "Update installed" notice (same name). `--add-items` without `--quiet` is refused, and the script
stops if either newest entry has no `items: [` block. Items the public entry already has are skipped, so a retried release
adds nothing twice (and then stops at the same-tree check); a missing or empty Dev catalog stops it. Known limit: the item
pattern reads hand-written entries only (`tools/promote.py`'s quoted `"items"` form is refused).
- Tests: `tools/release-stable-test.py` `test_quiet_add_items_puts_dev_items_first_in_the_public_entry`, `test_add_items_needs_quiet`.

## *Rev 10* The public name is "Public Beta" (2026-12-22)
User, 2026-12-22: "let's replace 'public beta 1' with 'public beta'". Rev 7 to 9 above keep the old name as history; from here on
every public release passes `--version-name "Public Beta"`. The GitHub release titles and texts were renamed the same day; the
existing tags (`public-beta-1`, `-v69`, `-v71`) stay, because links and downloads use them. New tags are `public-beta-v<version>`.
- **Renaming in a quiet update:** `tools/release-stable.sh --quiet --rename-from "Public Beta 1" --version-name "Public Beta"
  "<summary>"`, with or without `--add-items`. `--rename-from` must equal public stable's current `version-name`, otherwise the
  script stops before committing. It writes the new name in `metadata.json` and on the public What's New entry that carries the
  old name; everything else is as in Rev 8 and 9. It only goes with `--quiet`. Without it, a quiet release still refuses a new name.
- **Still quiet:** `updateNotice()` treats a saved "Public Beta 1" build as the same name as "Public Beta", so the update that
  carries the rename shows no "Update installed" notice.
- **When:** the next public update carries the new name. No public update is pushed for the name alone.
- **Tests:** `tools/release-stable-test.py` (rename with and without `--add-items`; a wrong `--rename-from`; without `--quiet`) and
  `tools/update-notice-test.js` (Public Beta 1 to Public Beta stays quiet; other name changes still notify).

## *Rev 11* A feature update under the same public name is announced (2026-12-23)
User, 2026-12-23: the version 73 update "shouldn't be a silent beta update, this is a new feature update". The public name stays
"Public Beta" (Rev 10), and `updateNotice()` stays silent when the name doesn't change, so the number in `metadata.json` decides:
- **Higher `version` than the last run, same public name:** a feature update. It posts "Update installed" with the newest What's New
  item, such as "Public Beta · <first item>, and 4 more" (not the commit). The "Public Beta 1" to "Public Beta" rename follows the same rule.
- **Same or lower `version`, same public name:** a quiet fix, silent as in Rev 8.
- `nightly-` builds and builds with another name are unchanged.
- The new key `last-run-release` (int, default 0, no Settings row) holds the last run's `metadata.json` version, saved together
  with `last-run-version`. Version 72 and older never saved it, so their first update to 73 or later is announced.
- **Releasing one:** raise `version`, add a What's New entry on Dev, then `tools/release-stable.sh --version-name "Public Beta" --yes
  "<summary>"` without `--quiet`. A quiet update never raises `version`.
- **Tests:** `tools/update-notice-test.js` (72 to 73, no saved number, same number, rename, body text) and the updateNotice probe steps.

## *Rev 12* Public What's New goes by day (2026-12-23)
User, 2026-12-23: "We have a lot of new features piling in the what's new for the beta. Should we break these up into dates?", then "yes" to
one entry per day. Until now each quiet update added its items to one "Public Beta" entry and kept its old date (33 items dated December 21 in
version 72), and a release without `--quiet` copied Dev's catalog, so public users saw `nightly-` names. Dev's own page doesn't change.

**The public catalog** (`lib/whatsNew.js` in the public tree) is always built from public stable's own catalog, never from a copy of Dev's.
`tools/public_whats_new.py` does it for `tools/release-stable.sh`, which no longer edits the catalog itself:
- It reads catalogs with the update worker's `parse_releases` (`helper/andromeda-update`) and writes them back in the style of
  `lib/whatsNew.js`: `export const RELEASES = [`, 4 spaces per level, single quotes, trailing commas, fields in their original order.
  A field value that isn't a string (or the `items` list) stops the release. Reading the result back must give the same data.
- **One entry per date.** Entries with the same `date` become one, items in order, newest first. An entry without a date is left alone.
- **What a release adds:** `--quiet` adds nothing; `--quiet --add-items` adds the items of Dev's newest entry; a release without `--quiet`
  adds the items of every Dev entry dated on or after public's newest date (all of them when public has no catalog). An item whose title
  public already lists is skipped, so a retry adds nothing.
- **Where they go:** into the entry with the Dev entry's date, before the items already there, or into a new entry in date order. A new
  entry, and an existing entry that gets items, takes the public name as its `version`. The newest entry must carry the public name.
- **Fixes last:** an item may have `kind: 'fix'`. Within an entry the script puts those after the others and otherwise keeps the order.
  `kind` has no other value and shows nowhere; the worker already drops it from the update notes. The catalog test accepts only `'fix'`.
- **Dev only:** an item may have `channel: 'dev'` (no other value) while its feature is held back from public. A public release never adds it and
  prints one line per item it held back: `Dev only, not in public What's New: <title>`. An entry left with no items isn't added. When the feature
  goes public, move the item without the flag to that release's new Dev entry, because older Dev entries aren't looked at again.
  Dev's page shows it like any other item. This covers the list only, not the code. A `--catalog` file with such an item is refused.
- **History:** the newest 7 entries, so 7 release days (`PUBLIC_RELEASES=7`, was 3). Dev keeps 10.
- `--rename-from` renames every entry that carries the old name. All other checks in Rev 8 to 11 stay.
- **`--catalog <file>`** (only with `--quiet`, not with `--add-items`) starts from this file instead of public stable's catalog, to correct
  the published list. The same rules then apply to it.

**The page** (`tips/`): in a public build (the newest entry's name doesn't start with `nightly-`) the older rows are titled with their date,
without a subtitle and without the build name, and their group is called "Earlier updates". The rows of "Also in this update" are titled the same way. An entry
without a date falls back to its name. Dev builds keep the name as title, the date as subtitle and "Earlier versions". The choice of texts is a
pure function in `tips/model.js`.

**Update notes** (`updateReleases()`): several entries can now carry the installed name, so an item counts as installed when any installed
entry with that name has it (it looked only at the first). `find()` in `updateNoticeBody()` still picks the newest day; no change.

**Old names in the list:** the December 21 and 22 entries keep `nightly-` names in the data. The page released with version 73 and before skips
those when it lists an update, so current users aren't offered old items as new. They leave with the 7-day limit.

**Checks before publishing:** `tools/check-public.sh` also scans the finished release commit, because a `--catalog` file isn't in Dev's tree. A list
without entries, or with an entry without items, is refused: Explore reads the first entry when it opens.

**Known limits:** (1) A new item that repeats a title from the day the same release drops is skipped, and running that release again would add
it. (2) The update notes read 30 items per day, so a fix added to a day that already has 30 shows only after the update. (3) `--quiet` doesn't
check that Dev's `version` stayed the same (Rev 11); a higher one shows "Update installed".

**Tests:** `tools/public-whats-new-test.py` imports the module (merge by date, both kinds of adding, retry, date order, fixes last, limit, rename,
quotes and backslashes, non-string values refused, no catalog yet). `tools/release-stable-test.py` keeps the end-to-end cases. `tools/tips-model-test.js`:
row texts for public and Dev, notes with several entries under one name. `tools/tips-catalog-test.js` runs on the public tree too, so
name plus date must be unique and newest first by date, then by name.
