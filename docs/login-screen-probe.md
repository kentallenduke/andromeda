# Login screen verification (spec 07, Rev 2)

The GDM deployment hold remains in place. Do not run the installer. Run these probes
from a normal terminal with D-Bus available; they use a temporary HOME and the keyfile
settings backend, without changing real users, PAM credentials or the system greeter.

```sh
gjs -m tools/probe/greeter-assets-test.js
SESSION_MODE=gdm tools/probe/runprobe.sh /tmp/andromeda-gdm-check
PROBE_MODE=shots SESSION_MODE=gdm tools/probe/runprobe.sh /tmp/andromeda-gdm-shots
PROBE_GREETER_ASSETS=1 PROBE_MODE=shots SESSION_MODE=gdm tools/probe/runprobe.sh /tmp/andromeda-gdm-assets
```

Both GDM runs check the real stock LoginDialog with two GObject stub users. Only the
authentication boundary is stubbed: no real login or session starts. Checks cover 190px
avatars, the 48px gap and centered row, initials, focus rings, horizontal scrolling, Other
user and Accessibility placement, stock menus, session selection, password shapes,
messages, Sign in, Back, the username prompt, blur, palette fallback, and disable/reenable.
The regular user-mode probe also checks that `login-screen` is absent from its registry.

Require `extension: state=1 error=`, every step marked PASS, `DONE`, and no JS ERROR or
CRITICAL lines in `shell.log`. A failure must be investigated before deployment.

The shots runs save:

- `gdm-users.png`: two users and the bottom controls.
- `gdm-password.png`: shared password bouncer, Session button and an error message.
- `gdm-username.png`: stock Other user prompt in the same layout.
- `gdm-palette-fallback.png` or `gdm-palette-exported.png`: the active asset path.
- `gdm-qs.png`: Andromeda quick settings panel with the greeter layout behind it.

The default run redirects the asset reader to an absent directory in the temporary HOME,
so it deterministically tests the neutral palette and stock wallpaper. The fixture run
provides an olive palette and a PPM image there. The redirect environment variable
`ANDROMEDA_PROBE_GREETER_DIR` is honored only with `PROBE_SESSION=gdm` and `PROBE_OUT`.
The feature otherwise reads `/usr/share/andromeda/greeter/{wallpaper,palette.json}`.

The palette JSON has `version: 1` and six `#rrggbb` dark roles: `primary`, `onPrimary`,
`onSurface`, `onSurfaceVariant`, `surfaceContainerHigh`, and `error`. The session export at
`~/.cache/andromeda/greeter-palette.json` also includes `wallpaperUri`; the installer uses
that URI to copy the corresponding image, then omits it from the installed JSON.

Authentication hardware, real PAM failures, screen reader interaction, multi-monitor
placement and the actual GDM account still need manual verification. No runtime probe or
screenshots were produced in the Codex sandbox because it has no D-Bus session.
