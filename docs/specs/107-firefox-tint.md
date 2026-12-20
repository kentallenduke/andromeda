# 107 Firefox live tint

User (2026-12-01): liked the wallpaper tint in Firefox, asked for it to change live and for a selected tab that stands out.
Stopped the same day to save credits; started again 2026-12-16 ("Lets implement firefox live tint").

Firefox reads GTK colors once, at start, and GTK has one color for both the tab strip and the selected tab. The Stash add-on already runs in
Firefox and already talks to the Shell, so it also sets Firefox's theme.

## What the user sees
- Wallpaper, light/dark, color style or contrast changes: Firefox recolors within a second of other apps, without a restart.
- The selected tab is a clear step away from the strip, in horizontal and vertical tabs.
- "Wallpaper colors in apps" off, high contrast on, or Andromeda off: Firefox goes back to its own look.
- A Firefox theme the user picked is never replaced. Only Firefox's default theme is tinted.
- Websites keep following the system's light/dark setting. No new key and no Settings row: `dynamic-color-apps` covers it.

## Theme message
JSON string, or `""` for "no tint": `{"dark": bool, "colors": {<Firefox key>: "#rrggbb"}}`. Built by the pure function
`browserTheme(roles, dark)` in `lib/browserTheme.js` (roles are the ARGB ints `_applyApps` receives).

| Firefox keys | Light role | Dark role |
|---|---|---|
| `frame`, `frame_inactive`, `sidebar` | surfaceContainerHigh | surfaceContainer |
| `toolbar` | surfaceContainerLow | surfaceContainerHigh |
| `tab_selected` | surfaceContainerLowest | surfaceContainerHighest |
| `toolbar_field`, `toolbar_field_focus` | surfaceContainerHigh | surfaceContainerLow |
| `popup` | surfaceContainerLow | surfaceContainerHigh |
| `ntp_background` | surface | surface |
| `ntp_card_background` | surfaceContainerLowest | surfaceContainerHigh |
| `tab_text`, `bookmark_text`, `toolbar_field_text`, `toolbar_field_text_focus`, `popup_text`, `sidebar_text`, `ntp_text` | onSurface | onSurface |
| `tab_background_text`, `icons` | onSurfaceVariant | onSurfaceVariant |
| `tab_line`, `toolbar_field_border_focus`, `icons_attention` | primary | primary |
| `toolbar_field_highlight`, `popup_highlight`, `sidebar_highlight` | primaryContainer | primaryContainer |
| `toolbar_field_highlight_text`, `popup_highlight_text`, `sidebar_highlight_text` | onPrimaryContainer | onPrimaryContainer |
| `toolbar_top_separator`, `toolbar_bottom_separator`, `popup_border`, `sidebar_border` | outlineVariant | outlineVariant |

## Shell
- `lib/browserTheme.js` also holds the current string: `publishBrowserTheme(text)` (does nothing when unchanged), `currentBrowserTheme()`, and
  `setBrowserThemeSink(callback | null)`, in the style of `setToteDownloadSink`. No GI imports.
- `features/dynamicColor.js` publishes
  - in `_applyApps`, straight after its first guard: `""` when `inputs.highContrast`, else the JSON for the scheme where
    dark is `color-scheme === 'prefer-dark'` (not `gtk3Dark`);
  - `""` in `_removeApps` after its greeter guard, and in `disable()` unless it is the greeter.
- `lib/toteDownloads.js`: `STASH_INTERFACE_XML` gains `<method name="GetTheme"><arg type="s" direction="out" name="theme"/></method>` and
  `<signal name="ThemeChanged"><arg type="s" name="theme"/></signal>`.
- `features/tote.js`: the object handler dispatches on the method name (today it treats every call as `SetDownloads`). `GetTheme` returns
  `(s)`. While the bus is open the sink broadcasts `ThemeChanged` (`emit_signal(null, …)`). The sink is removed in `_closeDownloadBus`.

## Both native hosts
Firefox from Flatpak runs `browser/stash-sandbox-host.py`. Firefox installed any other way runs `stash-browser-host.js` (GJS). Both answer `theme-subscribe` the same way, with the same messages and the same checks on the theme; the section below describes the first one.
In the GJS host a connection that subscribed is a theme connection: it never sends `SetDownloads`, not even the empty one on exit.

## Native host (`browser/stash-sandbox-host.py`)
- `{"type":"theme-subscribe"}` from the browser turns this host process into a theme host: it adds a match for `ThemeChanged` from
  `BUS_NAME`, calls `GetTheme`, and writes `{"type":"theme","theme":{…}|null}` for the reply and for each signal. It never calls `SetDownloads`,
  including at EOF, where it just exits.
- The owner disappearing writes `{"type":"theme","theme":null}`; a new owner calls `GetTheme` again. An error reply or a 5 s timeout counts as
  null; `UNAVAILABLE` errors keep today's handling.
- Text from the bus is checked before it is forwarded: at most 8 KiB, an object with a bool `dark` and `colors` holding only the keys in the table
  with `#rrggbb` values. Anything else is null. An unchanged theme isn't written twice.
- The download path behaves exactly as before. A theme host blocks in `select()` with no timeout when idle: no polling.

## Add-on
- New `browser/firefox-theme.js`, listed after `background.js` in `manifest.firefox.json` only. The whole file is one block (`{ … }`), because
  background scripts share top-level names. The Chromium manifest, `background.js` and the CRX don't change.
- `manifest.firefox.json`: permission `theme`, version `1.0.4`, description `Shows this browser's downloads in Andromeda's Stash while they are
  in progress, and matches Firefox to your wallpaper colors.` The manifests may now have different versions: drop the equality check in
  `tools/check-browser-packages.py`, and package the extra file for Firefox only (`helper/browser_packages.py`).
- Its own native port, separate from the downloads port: `connectNative(host)`, then `{type:'theme-subscribe'}`.
- State: `wanted` (last theme or null), `applied` (last colors we set or null), `foreign` (the user has a theme of their own).
  - At start, before connecting: `theme.getCurrent()`; `foreign` is true when `colors`, `images` or `properties` is set. Firefox's default theme has none of them; its built-in Light and Dark themes have only `properties`, and picking one is the user's choice too.
  - On `{type:'theme'}`: store `wanted`, then apply. Apply does nothing while `foreign`; with a theme it calls
    `theme.update({colors, properties: {color_scheme: 'system', content_color_scheme: 'system'}})`; with null and something applied it calls `theme.reset()`.
  - `theme.onUpdated` without a `windowId`: every `update()` and `reset()` of ours is remembered, in order, until its event arrives. An event that matches the oldest one waiting or a later one (same normalized `frame`, or an empty theme for a reset) is ours; it and the ones before it are forgotten.
    Any other event is the user's: a theme with `colors`, `images` or `properties` means `foreign = true`, `applied = null`, and never `reset()` for it. An empty theme means the default is back: `foreign = false`, apply `wanted` again.
    If `update()` or `reset()` is rejected, its entry is removed. Firefox may report `frame` as `rgb(r, g, b)` or `[r, g, b]` instead of `#rrggbb`.
  - Port lost or `{type:'unavailable'}`: theme back to null, and one reconnect timer of 60 s.

## Tests
- `tools/browser-theme-test.js`: every key in the table for a light and a dark role set, and the holder (unchanged text, sink replaced, null sink).
- `tools/stash-sandbox-host-test.py`: subscribe → reply → signal → forwarded frames; a wrong sender's signal is ignored; invalid payloads become null; owner lost and back;
  error reply; EOF makes no `SetDownloads` call; the existing download tests stay unchanged.
- `tools/firefox-theme-test.js`: loads the add-on file with a fake `browser` (as `tools/browser-downloads-test.js` does): default theme tinted, the user's theme left alone at
  start and when picked later, back to default, null resets once, reconnect after a lost port, no update loop, and all three color formats.

## Before the add-on is signed (PENDING)
The user signs 1.0.4 only after its code is reviewed, because Mozilla accepts a version number once. Until then Andromeda ships with the signed 1.0.3 add-on and the tint does nothing; installs and updates must keep working, and nothing announces the tint.
- `verify_package` (`helper/browser_packages.py`), Firefox only:
  - same version in the xpi and the manifest: today's full comparison;
  - xpi version lower: `tools/check-browser-packages.py` prints `PENDING: andromeda-stash.xpi is signed 1.0.3; the 1.0.4 sources need Mozilla signing` (versions filled in) and exits 0, but only if every non-manifest file in the xpi matches its source byte for byte, the xpi
    has no file the sources don't, the gecko id is the same and the COSE signature is there;
  - xpi version higher, or anything else different: fail, as today.
- Versions compare as numbers (1.0.10 is above 1.0.4). Chromium has no PENDING state.
- Everything that installs the xpi names and describes the version that is inside it, not the manifest's. `tools/package-test.sh` prints that version in its final PASS line.
- A unit test fails if What's New mentions the Firefox tint while the two versions differ.

## Known limits
- Until the signed 1.0.4 is in the repo, Firefox isn't tinted live.
- If another add-on gives a single Firefox window its own theme, the next wallpaper change replaces it: Firefox drops per-window themes whenever the whole browser's theme is updated.
- The colors travel through Stash's add-on and service, so Firefox isn't tinted while Stash is off.
- If the Shell's service is replaced in the few milliseconds while a connection subscribes, that connection can miss later color changes until the browser restarts or the service goes away.
- Firefox starts with its GTK colors and changes when the add-on connects, usually within a second.
- One small host process stays running while Firefox is open.
