# 53 — Third-party widgets, part 3: developer kit

Status: implemented, 2026-11-13. Depends on specs 51 and 52. Offline SDK and
regression suites pass; the `widgetSdk` nested-shell probe and independent
documentation read-through still need a session with D-Bus/display access.

## Goal

A developer can write, check and share a widget in an afternoon without reading our source.

## Contents

- `docs/widgets/README.md` (public, American English, no internal history): the package layout,
  manifest keys, layout document, full vocabulary with one example each, roles with light/dark
  swatches rendered from the default scheme, actions, limits, the D-Bus protocol (spec 52) with
  a gjs and a Python example, Flatpak permissions, and "how it looks" screenshots of the samples.
  Provider documentation must specify `--talk-name=org.gnome.Andromeda.Widgets` and ownership of
  the app's own bus name (the desktop id without `.desktop`, normally granted by Flatpak).
- `docs/widgets/layout.schema.json` and `manifest.schema.json`: JSON Schema (draft 2020-12) of format
  1, generated from or tested against `lib/widgets/declarativeModel.js` so the two can't drift
  (unit test: every sample passes both; every rejection case in the model test fails the schema).
- `tools/andromeda-widget` (gjs CLI, runs outside the Shell, imports only the pure model):
  - `validate <folder|file.andromeda-widget>` — same checks as the Shell, readable messages with
    JSON paths.
  - `pack <folder>` — validates, then writes `<id>.andromeda-widget` (zip, deterministic order).
  - `new <id> [--command]` — scaffolds a folder with manifest, two layout sizes and an optional
    refresh script.
- **Live preview while developing:** in the widget panel, a widget installed from a folder with
  **Install widget → folder** in developer mode (`dev` toggle on the install card, off by default)
  is installed as a symlink instead of a copy, so edits to its layout or manifest show on the
  desktop immediately (spec 51's monitors). The About card says "Linked to <folder>".
- Samples from specs 51 and 52 move under `docs/widgets/samples/` with a short README each.

## Not in scope

- An online catalog or store. Widgets are shared as files or come with apps.
- Any scripting inside the layout (conditions, loops, templates): logic stays in the command or app.

## Checks

- `gjs -m tools/widget-sdk-test.js`: schema vs model agreement, `pack` round trip installs through
  the spec 51 installer code path, `new` output validates.
- Read-through: a fresh agent given only `docs/widgets/README.md` writes a working weather-free
  "Pomodoro" widget (command + buttons) that validates and renders in a nested shell.
