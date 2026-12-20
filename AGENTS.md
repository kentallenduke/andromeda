# Andromeda engineering rules

Andromeda (`andromeda@kent`) is a GNOME Shell 51 extension that recreates Googlebook / ChromeOS
behaviors on GNOME. These rules apply to every agent that edits or reviews this repo.
Specs and the per-spec workflow are in `docs/specs/README.md`.

**Feature freeze (user, 2026-12-19, from v58 on).** Andromeda is feature-complete. Only bug fixes,
performance work, polish of existing features and removals. Don't spec or build a new feature, even when
a brief or peer asks for one: say it is a new feature under the freeze and wait for the user to lift it.

## Implementer agents
- Never change git state or run `gsettings`, `tools/probe/*` or nested shells. The manager handles them.
- Match surrounding code. Skip `?.`, `??` and `??=` on fields always set in the constructor
  or `enable()`, skip guards for impossible states, and use the simplest Gio call that works.
- `tools/desktop-test.js` and similar host tests rebuild `DesktopFeature` methods with
  `new Function(...)` and only a few names in scope. A new GI or module reference such as
  `Gio.FileType` can break an extracted method. Put new logic in a pure `lib/` module or
  use names already in scope.

## Code
- GJS with ES modules only: `import St from 'gi://St'`,
  `import * as Main from 'resource:///org/gnome/shell/ui/main.js'`. Never `imports.gi` or
  `imports.ui`. `prefs.js` uses GTK4/Adwaita and never imports St, Clutter or Shell modules.
- Prefer GNOME APIs over Node/browser ones: `GLib.timeout_add`/`GLib.idle_add`, not
  `setTimeout`; Gio, not `fetch`.
- Custom widgets and GObjects go through `GObject.registerClass`.
- Match the surrounding code: its naming, idiom and comment density.
- Write each user-facing sentence as one string or template literal (`` `${count} files received` ``), never glued
  from separately chosen pieces (`count + ' files ' + verb`), so a later gettext pass stays mechanical.
  Andromeda is English only; translations wait for Andromeda OS.

## enable() / disable()
- Everything created in `enable()` is destroyed in `disable()`, every signal disconnected
  (prefer `connectObject(..., this)` / `disconnectObject(this)`), every GLib source and Meta
  later removed, and every patched stock method or reparented stock actor restored.
- Feature constructors only store state; the work starts in `enable()`.
- The extension also runs on the lock and login screens (`session-modes` in metadata.json);
  each feature lists its modes in `extension.js`.

## St / GJS gotchas
Before writing, briefing or reviewing St, Clutter, Mutter or GJS code, read `docs/st-gjs-gotchas.md`:
every entry there has bitten this project (Shell aborts, CRITICALs, relayout stalls).

## Display scale
Every change has to hold at scale 1, at the user's fractional 1.667 (2560x1600) and at 2, and with Large Text.
- St scales CSS px automatically, including an inline `set_style()`. Write CSS sizes in logical px.
- Sizes set from JS (`width`, `height`, `set_size`, layout math, `translation_*`) are not scaled by
  St: multiply them by `St.ThemeContext.get_for_stage(global.stage).scale_factor`, as stock code does.
- Stage, actor and window frame rects are logical px. Never multiply a logical size by the
  fractional monitor scale (`get_monitor_scale()`); use it only to choose physical-pixel resolution
  (textures, blur buffers, 1-physical-px hairlines). At 1.667, `scale_factor` stays 1.
- Sizes that hold text come from the label's preferred size, never from a constant, so Large Text
  (`text-scaling-factor`) grows the row instead of clipping it.
- Round computed positions and sizes to whole px; a half px blurs edges and text at fractional scale.
- Test at other scales with `PROBE_SCALE=1|1.6666667|2 MONITOR=2560x1600` for the probe, or
  `NESTED_SCALE` / `NESTED_TEXT_SCALE` for `tools/nested.sh`.

## Metadata and schemas
Keep `metadata.json` (uuid, shell-version, session-modes, settings-schema) and
`schemas/*.gschema.xml` in sync; one key + prefs row per new feature toggle. The always-on features
listed under "Simpler preferences" in `docs/specs/README.md` keep their keys with no row.
Check with `glib-compile-schemas --strict --dry-run schemas/`.

## Review findings
Which findings get fixed (user, 2026-12-15; replaces fixing every finding in the same version):
- **Always fix, in the same version:** crashes, hangs and CRITICALs, lost data or settings, security problems, and anything a user would
  plausibly hit in normal use on a supported system, display scale or text size.
- **Record the rest:** rare timing cases, unusual setups and failures that need several things to go wrong at once go into the spec as
  a known limit, with the scenario in one or two lines. Don't start another review round for them.
- A reviewer gives the concrete scenario and how likely a user is to hit it. The manager decides; when unsure, fix it.
- Features marked **Frozen** in their spec follow the note there.

## Testing
- Quick check after a change, before anything slower: `tools/run-unit-tests.sh && tools/lint.sh`
  (plus `glib-compile-schemas --strict --dry-run schemas/` when schemas change). Read the pass/fail,
  not the whole log.
- New unit tests import pure `lib/` modules for real. Don't write new tests that cut methods out of
  feature source and rebuild them with `new Function(...)`, or that assert on source text: they break
  on every refactor. Put new logic in a `lib/` module and test that, and check feature behavior with a
  probe step. When an existing extraction test breaks and a probe step covers the same behavior,
  delete the test instead of repairing it.
- v58 removed 21 fake-actor layout/motion extraction tests (taskbar, desks, window tiling, drawer, overview,
  media, OSD and more). They are kept at the tag `unit-tests-v57`: `git show unit-tests-v57:tools/<name>-test.js`
  lists the scenarios a fix in that area should re-check with a probe step.
- `/tmp` is RAM. Never create per-run npm or ESLint caches there. `tools/lint.sh` uses a shared
  on-disk cache. Tests must delete their temporary directories even on failure.
- `tools/probe/runprobe.sh <outdir>` runs the extension in a headless shell (needs D-Bus, so
  it can't run inside a Codex sandbox). `PROBE_MODE=shots` saves screenshots;
  `SESSION_MODE=gdm` runs it as the login screen.
- Never run `gsettings` for a test shell; it writes the user's real dconf.
- Wayland can't reload an extension in place: the user logs out and in. Login-screen changes
  also need `sudo ./gdm-install.sh configure`. Never suggest Alt+F2 → r.
- Runtime errors: `journalctl -f -o cat /usr/bin/gnome-shell`.
- Fullscreen guard (spec 24 Rev 15): any actor that can paint above windows hides on a monitor in fullscreen
  (`trackFullscreen: true`, or `monitor.inFullscreen` + `in-fullscreen-changed`), so games keep Mutter's direct scanout.
  Hold `global.compositor.disable_unredirect()` only while something transient shows, always paired with
  `enable_unredirect()` (also in disable()/destroy), and never force a software cursor.
  Spec 147 section 5 allows the desktop-control light to stay over fullscreen. Hold unredirect while
  the light is visible over a fullscreen window or while the four-second floating pill is visible.

**Probing a change.** Run `tools/probe/select.sh <base> --run` for each change. Add new probe steps
and feature files to `tools/probe/coverage.json`. Run full sweeps only through
`tools/probe/sweep.sh` when the user starts the overnight run.
