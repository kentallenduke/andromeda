# Wallpaper blur (spec 23 tasks 1–2)

`lib/wallpaperBlur.js` prepares a monitor crop once on the GPU, then shares that texture
between rounded consumers. The default reduction is ¼ in each dimension. Lock/login retain
the Kawase kernel at sigma 30; desks retain a Gaussian at sigma 17.8205. Kernel strength never
changes during an animation. Curtain and overview progress, and greeter sign-in, change
prepared-layer opacity. Notification samples include the curtain's dim before their fill.

The cache limits both referenced entries (16) and texture bytes (64 MiB), reserving space
for intermediate textures before preparation. It drops an entry on its last unref. Source
decoding uses the existing shared wallpaper decoder; its identity now includes mtime/size
when an etag is unavailable. File, placement, monitor and scale changes invalidate consumers
in a deferred idle. GDM reads the exported greeter wallpaper, with a neutral missing-export
fallback. XML slideshows prepare the current slide at slide boundaries; their continuous
transitions and live wallpaper damage do not trigger frame-by-frame blur.

`extension._wallpaperBlur.stats` exposes preparations, captures (always zero: no capture API
exists in this implementation), pending jobs, references, bytes, sources, watches and the
dimensions/strength/reference count of each retained texture. Disable cancels pending work,
disconnects signals and removes all remaining masks and textures.

## Checks run without a compositor

- `npm_config_cache=/tmp/andromeda-npm npm_config_offline=true tools/lint.sh`
- St 51 stylesheet parser with `GSETTINGS_BACKEND=memory`
- `glib-compile-schemas --strict --dry-run schemas/`
- `gjs -m tools/wallpaper-blur-test.js`: concurrent sharing, last unref, late decode and idle
  cancellation, entry/byte limits, coalesced invalidation, disable and re-enable, and real
  file identities. It also exercises real consumer refreshes, unchanged-identity retention
  and late descriptors. Shell objects and GPU preparation are substituted in this test.
- `gjs -m tools/lifecycle-test.js`
- `bash -n tools/probe/runprobe.sh` and `git diff --check`

## Runtime checks still required outside Codex

These probes were added/updated but have **not** been run. GPU rendering, pixel alignment,
visual parity and motion timing remain unverified.
The installed Glycin-backed image loader also requires D-Bus, so native image decoding could
not be exercised in the standalone sandbox test; it is exercised by the runtime probes.

```sh
PROBE_MODE=wallpaper-blur tools/probe/runprobe.sh /tmp/blur-1
PROBE_MODE=wallpaper-blur PROBE_SCALE=1.6666667 tools/probe/runprobe.sh /tmp/blur-fractional
PROBE_MODE=wallpaper-blur PROBE_SCALE=2 tools/probe/runprobe.sh /tmp/blur-2
PROBE_MODE=overview-perf tools/probe/runprobe.sh /tmp/blur-overview-perf
SESSION_MODE=gdm PROBE_GREETER_ASSETS=1 tools/probe/runprobe.sh /tmp/blur-gdm
SESSION_MODE=gdm tools/probe/runprobe.sh /tmp/blur-gdm-missing
PROBE_MODE=shots tools/probe/runprobe.sh /tmp/blur-shots
SESSION_MODE=gdm PROBE_GREETER_ASSETS=1 PROBE_MODE=shots tools/probe/runprobe.sh /tmp/blur-gdm-shots
```

The wallpaper fixture compares sampled pixels inside rounded cards with the same wallpaper
region, including fractional translation, resize and fade. It checks three consumers sharing
one preparation, password text updates, URI/content/placement invalidation and last unref.
It also compares the prepared crop with an independent sharp St wallpaper crop using the
linear center of a bilinear color fixture, which a symmetric blur preserves.
Lock notification checks count work across expand/collapse, swipe, bouncer progress and power
saving. Desks checks fixed sigma and progress opacity through gestures and five open/close
cycles, with unchanged preparation counts. GDM checks typing, curtain fades, sign-in ordering
and fixed sigma with zero final blur opacity. The focused user probe also disables/re-enables
the extension and checks every cache resource count is zero after disable.

Try the stronger blur at ⅛ separately, keeping scale/monitor/fixture identical:

```sh
PROBE_MODE=wallpaper-blur PROBE_BLUR_REDUCTION=8 tools/probe/runprobe.sh /tmp/blur-eighth
SESSION_MODE=gdm PROBE_GREETER_ASSETS=1 PROBE_MODE=shots PROBE_BLUR_REDUCTION=8 tools/probe/runprobe.sh /tmp/blur-gdm-eighth
```

Compare `wallpaper-blur-reference.png`, `gdm-password.png` and the regular lock/overview shots
with the ¼ results and the integration baseline. The ⅛ option is probe-only; it is not the
production default. Use real hardware for final blur quality and frame-time conclusions.
