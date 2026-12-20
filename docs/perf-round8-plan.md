# Performance round 8: first-use delays, then memory

Designed by Fable on the laptop on 2026-12-13 and approved by the user the same day, to run on the desktop. Nothing is built.

Once warm, Andromeda answers within about 12 ms of stock GNOME. What still feels slow is the **first** use of things after
login, above all the first app drawer search. At rest it also uses 434 MB against stock's 249. This round takes first-use
delays, then memory. Warm Quick Settings and Alt+Tab are out of scope.

"Measured" and "inferred" are kept apart on purpose: every inferred cause has an experiment that runs before any code.

## Start here
- `git fetch`, then branch from the **current** `origin/master` and cherry-pick this branch's one commit to get the
  plan and its tools. Line numbers are from 2f9635f2b; find the function by name if they moved.
- Read `AGENTS.md`, `docs/st-gjs-gotchas.md`, and the round 6 and 7 Revs at the end of `docs/specs/23-performance.md`.
- Preflight: `gnome-shell --version`, CPU, monitors and scale, `codex --version`, one
  `PROBE_MODE=interaction-perf` smoke run. If Codex or the probe doesn't work there, fix that first.
- Codex writes the code, one change per commit, through `tools/codex-run.sh`. Use `CODEX_MODEL=gpt-6.3-astra` only
  where marked **Astra**; otherwise `gpt-6.2-sol`. Each kept change gets a Rev in `docs/specs/23-performance.md`.
- Merge and push to Dev only with the user's OK.

## Where we are (laptop, v39, headless 2560x1600 at 1.667, ms)
| First use | Andromeda | Stock | Andromeda, warm |
|---|---|---|---|
| Search, 1st / 2nd letter | 225 / 264 | none | 47 / 34 |
| App drawer | 165 (97-165) | none | 22 |
| Overview | 146 (107-164) | 85 | 26 |
| Date menu | 118 | 90 | 13 |
| Quick Settings | 115 | 75 | 18 |

**Likely shared cause:** St matches every fresh widget style against about 9,800 CSS selectors (stock 2,518), and a
first use creates hundreds of them inside the input handler. The selector counts are measured; the cost per style on
today's code is not. A parsed theme is 14 MB and the laptop has a 6 MB L3 cache, so the desktop may be much faster.

Caveat: "first" here comes after 12 test windows, a scale change and earlier scenarios in the same shell, so
it doesn't show what a user sees a few seconds after login. The spread between runs is also large.

## 1. Measure first
- **Benchmark:** a fresh shell per scenario (search, drawer, Quick Settings, date menu, overview) that acts once, at
  2 s and at 30 s after startup. Today's "first" runs in one shell after other scenarios, so it is already partly warm.
- **Probe changes (Sol):**
  - `tools/probe/runprobe.sh`: `PROBE_HOME` (reuse a home that has booted once, or 2 s measures palette generation),
    `PROBE_KEYS` (settings seeded before start), `PROBE_SHELL_ENV`.
  - `tools/probe/probe-ext/interactionPerf.js`: `PERF_FIRST=<scenario>`, `PERF_FIRST_DELAY_MS`; log when each idle
    warm-up queue finishes.
  - New `freshNode` step: 300 unique widgets, giving µs per fresh style for Andromeda and for stock.
  - `tools/perf/probe_report.py --first`: first repetition only, split into input handler and frame.
- **Baseline:** Andromeda 5 scenarios x 2 delays x 5 runs, stock 3 x 2 x 3 (68 runs, about 50 min), plus 3 memory
  runs each for Andromeda and stock.
- **Per change:** the affected scenario x 2 delays x 5 alternating pairs (20 runs).
- **Gates:** counts first (unstyled widgets at input, `style-changed` during the use, rows built), then ms: a better
  median, and better in at least 4 of 5 pairs.
- For small differences, alternate old and new code inside one shell. Check what ran before the measured action: a
  warmed-up baseline has pointed the wrong way before.
- The laptop's ms don't transfer to the desktop. Counts and the ratio to stock on the same machine do.

## 2. First-use work, in this order
**F1. Second search letter: stop rows restyling each other (Sol).**
- Evidence: nearly all the time is native, with no JavaScript running. Earlier counts show `:first-child` and
  `:last-child` moves restyling thousands of result actors. That this causes the 264 ms is inferred.
- Experiment first: one first-use search (after the probe changes) with `PERF_PSEUDO_COUNT=1 PERF_REPS=1`. Under 50
  restyled actors: drop F1 and profile the second letter once.
- Change: the existing `childStop()` (`features/appDrawer.js:121`) as first and last child of `_results` and of each
  group made in `_section` (4461).
- Watch: indexes in `_placeResultActor` (4548), `_searchLayout`, grid columns, CSS spacing.
- Target: 0 moves on mapped rows; 2nd letter within 20 ms of the 3rd.

**F2. First search letter: style the rows while idle (Astra).**
- Evidence: rows are already built while idle, but `_parkResultRow` (3399) keeps them off the stage, where
  `lib/styleWarmup.js` can't style them. Over half the profiled time is showing the results in `_flushResults`.
- Change: after the row warm-up, place a typical result set in the hidden `_results`, let the style queue walk it, then
  park it again. That real rows then reuse those styles is inferred.
- Keep: nothing visible, no focus change, the 64-row cap, a rerun after `_invalidateResultStyles`.
- Target: at most 2x the warm time. Stop if over 60% of what remains is the frame itself.

**F4. Date menu warm-up and queue order (Sol).**
- Evidence: the date menu has no style warm-up, and almost half its first open is showing the menu.
- Change: `addStyleWarmup` in `features/calendar.js`. New idle order: Quick Settings styles, drawer, search rows, F3,
  date menu, overview, and the Quick Settings edit page last (today it goes first and holds the others back).
- Target: 0 unstyled widgets at the first open, and the whole queue at most 15% longer.

**F3. Prepare pressed, checked and overview styles while idle (Astra, new `lib/themeNodeWarmup.js`).**
- Evidence: the top bar's `:overview` switch is 134 of 316 samples before the first overview paints; a button's
  `:active` is 51 of 259 in Quick Settings.
- Change: build and intern the future theme nodes in idle slices, so St finds them cached. That St reuses them is
  inferred, so test it first with an A/B inside one shell: the first switch must be at least 70% faster.
- Watch: never keep a node (a theme change disposes them); requeue after theme, scale or top bar changes.
- Target: first overview within 25 ms of stock at 30 s. If St doesn't reuse the nodes after one fix, drop F3.

**F5. Start warming right at login.** Only if acting at 2 s is still over 50 ms slower than at 30 s. It costs CPU during
login, so ask the user.

**F6. Cost per fresh style, experiment only.** Run `freshNode` as is and with half the stylesheet. At 150 µs or less, stop.
At 400 µs or more, trimming selectors becomes M4.

**Drawer.** Its first frame varies between 64 and 171 ms for an unknown reason: one Mutter-profiled pair decides. Don't keep
the drawer mapped while closed.

## 3. Theme and wallpaper pauses: one look each
- **Light/dark (about 185 ms):** log the time and stack of the 3 theme changes per switch.
- **Wallpaper color (100-150 or 265-360 ms):** nine changes in one shell, logging theme changes and
  `PROBE_GC_PROFILE=20` garbage collections.
- If an extra theme change or a collection explains the pause, fix it. Otherwise leave it out of this round.

## 4. Memory, after first-use
Known split of the gap (laptop, before round 7's fixes): about half was empty heap left by the startup peak, the rest
mostly parsed themes, objects and signal connections, and compiled JavaScript. No single feature but dynamic color stood out.

- **M1. New baseline** on a reused home: Andromeda and stock, with and without the allocator setting, 3 runs each.
- **M2. Allocator setting (Sol):** today glibc raises both thresholds as the Shell runs and keeps the freed memory.
  Fixing them stops that: `MALLOC_TRIM_THRESHOLD_=131072 MALLOC_MMAP_THRESHOLD_=131072`, 434 -> 364 MB on the laptop.
  - Compare off, this pair, and trim 131072 with mmap 1048576: 3 memory and 5 search runs each.
  - One laptop test had the second search letter slower with it (279 -> 320 ms, 3 of 3 runs), so test after F1.
  - Qualifies if it saves at least 50 MB and no first use is over 10% slower.
  - Ships as `50-andromeda-malloc.conf` in `org.gnome.Shell@user.service.d`: `/usr/lib/systemd/user` for the RPM,
    `~/.config/systemd/user` for `install.sh`, removed on uninstall. `enable()` unsets both variables so launched apps
    don't inherit them; confirm that with a launched app's `/proc/<pid>/environ`.
- **M3. Keep the second theme only when a switch is near (Astra):** saves about 17 MB. A switch it didn't expect shows
  about 0.5 s later.
- **M4. Fewer selectors**, only if F6 says so. A parsed theme is 14 MB against stock's 5.
- **M5. Count signal connections by owner** (26,600 in total). Fix only an owner above 5 MB.
- **M6. Wallpaper changes:** measure 20 in a row again with the copied patch; act only if memory keeps climbing.

## Tools in `tools/perf/round8/`

Removed in v58 (dead-code cleanup); recover them with `git show 7ef204771:tools/perf/round8/<file>`.
Copied from the laptop's rounds 3 to 7. They are measuring aids, not product code; don't add them to a release.

| File | Use |
|---|---|
| `ab.sh <outdir> <name> <checkout> [ENV=value]` | One timing run in a free probe slot; `AB_QUIET=1` takes the whole machine |
| `abfinal.sh <outdir> <before> <now>`, `medfinal.py <outdir>` | Before / now / stock in alternating rounds, and their medians |
| `allocator.sh <outdir> <checkout>`, `allocator-med.py <outdir>` | Allocator setting off and on; the checkout needs `probe-patch.diff` (applies to 2f9635f2b) |
| `keys.py <rundir>` | Search timing per letter, from runs with `PROBE_MUTTER_PROFILE=1` |
| `mem/` | Where the memory goes, by kind and by feature; see `mem/README.md` |

`MONITOR` and `PROBE_SCALE` default to the laptop's 2560x1600 at 1.667. Baseline at that size first, so counts compare
with the laptop, then once at the desktop's own size and scale. Keep run output under `~/ct`, never `/tmp`.

## Don't retry without new evidence
Menus kept mapped, the pressed-pill icon swap, desktop clone remapping, the desktop drag helper, one root class write at
startup, lazy-loading rare features, unloading sheets of retired themes (use after free), `malloc_trim` from JavaScript.

## Finished when
- **First use, at 30 s:** search letters 1 and 2 at most 2x warm; Quick Settings, date menu and overview within 20 ms of
  stock; drawer at most 2.5x warm; warm times unchanged within 2 ms.
- **Memory at rest:** at most stock + 130 MB, or + 90 MB with the allocator setting; startup peak not higher.
- **Limits:** 2 Codex rounds per item, 2 Fable runs, about 300 short probe runs (4-5 h of machine time), no full sweep.
  Report a missed target instead of adding rounds.

## Verification
- Per change: `tools/run-unit-tests.sh && tools/lint.sh`, `tools/probe/select.sh <base> --run`, the 20-run comparison,
  `spec-checker`, then `tools/review.sh`.
- F1-F3 also need before/after pictures of search at scale 1, 1.667 and 2 with Large Text, and a keyboard-only search.
- M2 also needs an install, sign-in and uninstall check.
- At the end: the full first-use set, one regular warm comparison with stock, 3 memory runs, then 20 search runs on the
  laptop to confirm the gain there.

## Questions for the user, when the numbers are in
1. Ship the allocator setting on by default? (M2; recommended if it passes)
2. Accept a slower unexpected light/dark switch for about 17 MB? (M3)
3. Spend CPU at login on earlier warming? (F5, only if needed)
