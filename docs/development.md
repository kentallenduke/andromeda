# Development

```sh
tools/run-unit-tests.sh && tools/lint.sh   # display-free unit tests, then ESLint, import and public-tree checks
tools/probe/runprobe.sh /tmp/out          # run the extension in a throwaway headless shell
PROBE_STEPS=systemWidgets tools/probe/runprobe.sh /tmp/system-widgets   # one probe step
```

The probe needs a session D-Bus. `PROBE_MODE=shots` saves screenshots, and `SESSION_MODE=gdm` runs
it as the login screen. The header of `tools/probe/runprobe.sh` lists the other modes. Runtime errors
appear in `journalctl -f -o cat /usr/bin/gnome-shell`.

- [`AGENTS.md`](../AGENTS.md): engineering rules, including the GNOME Shell pitfalls this project has hit
- [`docs/specs/`](specs/README.md): one spec per feature, and the workflow for changing them
- [VM testing](vm-testing.md) on Ubuntu, CachyOS, and Silverblue
- [`docs/branding/`](branding): the logo and README art, built by `tools/branding/make.py` from
  the galaxy on the About page

Some internal names, such as settings keys, file names and CSS classes, still use older names for
features (`magic-pointer`, `tote`, `quick-insert`, `chromeos-`).
