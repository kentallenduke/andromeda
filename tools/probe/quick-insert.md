# Drop-in Rev 2 probe

Run from the extension root outside the Codex sandbox (the shell probe needs D-Bus):

```sh
PROBE_MODE=quick-insert tools/probe/runprobe.sh /tmp/probe-quick-insert
PROBE_MODE=shots tools/probe/runprobe.sh /tmp/probe-quick-insert-shots
```

The full probe also runs the Drop-in checks. Expect `extension: state=1 error=`,
every Drop-in check, `DONE`, and no `ERROR`, `JS ERROR` or `CRITICAL` lines. Shots
include `quick-insert-zero.png`, `quick-insert-search.png` (query `lis`), and
`quick-insert-categories.png`.

`runprobe.sh` copies `fixtures/quick-insert/` into its temporary XDG data home. The four
`.ini` files map the real desktop IDs to independent object paths on
`org.gnome.Andromeda.QuickInsertProvider`. Fixture desktop files make discovery independent
of installed Flatpaks. A generated `dbus-1/services/*.service` activates
`quick-insert-provider.js` on the probe's private session bus when Drop-in opens.
It does not contact the real applications or write the user's dconf. Requests and
activations are recorded in `<outdir>/quick-insert-provider.json`.

The fixture returns 24 results per app, including long titles, email/phone/name contacts,
and `gicon`, serialized `icon`, and `icon-data` images. Special queries:

- `hang`: Weather never answers `GetInitialResultSet`; the other providers answer immediately.
- `hang-metas`: Weather never answers `GetResultMetas`.
- `error`: Weather returns a D-Bus error.
- `slow`: replies arrive after 500 ms, allowing the probe to cancel and reject stale results.

Checks cover pointer placement below, flipped above, and clamped at the right edge;
344 px surfaces and descendant widths; six category cells versus six plus More in search;
section order and result limits; local Calendar/Weather/world-clock data and the Contacts
prompt; provider query terms; Enter insertion in a real GTK4 entry; Shift+Enter and the
row end button activating the app without insertion; independent 1.5 s deadlines; next
keystroke cancellation; paste fallback history; and disabling twice with pending searches.

For a source check that needs neither D-Bus nor a display:

```sh
XDG_DATA_HOME="$PWD/tools/probe/fixtures/quick-insert" GSETTINGS_BACKEND=memory \
  gjs -m tools/probe/quick-insert-sources-check.js
```

Rev 2 layout choices: search previews use 40 px cells so all six characters and More fit
inside the 344 px surface; category cells remain 44 px with six per row. The category menu
scrolls on short work areas. Local empty-query rows have no search-provider result IDs,
so their end button/Shift+Enter launches the application; searched rows use
`ActivateResult(id, terms, timestamp)`. Bare `weather` uses the shell's location as its
provider term when available.
