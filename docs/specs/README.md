# Andromeda redesign specs

One spec per feature. Each is meant to be handed to an agent on its own: read this README,
then the spec, then implement.

**Build order (2026-11-04):** the numbers no longer give it. Remaining work goes 17 (Tote
drag-out) → 10 (current taskbar/drawer revisions) → 12 (current overview revisions) →
13/22 (Magic Pointer and vision) → 07 (login screen/GDM).
Spec 09 now retains only the administrator helper and extension packaging; settings stay
in the extension preferences (`prefs.js` + `prefsPages.js`, opened through Extension Manager).
Spec 25 (shade reveal) is **restored** (2026-11-06): timed reveals for top bar menus; 3- and 4-finger swipes follow the fingers on the tray and Quick Settings.
Spec 11 (window layout menu) is **removed**; spec 26 (hot corners) is **removed** again (Rev 3, 2026-11-18; it was back as Rev 1-2 on 2026-11-17) (19, themed icons, is back as Rev 3 on 2026-11-11);
their files retain historical designs, not live work. Quarter tiling lives in spec 21.
Spec 10's taskbar blur/wallpaper clone, floating blurred pill and curved taskbar corners
are removed; the opaque taskbar, launcher pill and drawer remain live. Spec 12's ChromeOS
desks bar is removed; its current overview keeps GNOME's thumbnails and workspace cards.

Spec 36 (2026-11-12) replaces the stock app icon menu on the taskbar and in the drawer with Googlebook's items, and adds Manage Windows on click for apps with several windows.

Spec 42 (2026-11-12) replaces the stock workspace switcher dots with a sheet of desk cards and names (board WsRedesignB).

Specs 43–45 (Voice, Local AI, Local AI actions) were removed on 2026-11-13; see `docs/postmortems/voice.md`.

Spec 142 (2026-12-16) is a new, smaller Voice as an add-on at the user's request: hold a key, simple commands on this computer, questions to its own assistant, a local model by default (phase 6). Phases 9 to 12 add planning several steps, finding pictures and files, background jobs and second opinions. No wake word.

Spec 144 (2026-12-17) removes the Add-ons page at the user's request: Mira and Agents have their own pages in Andromeda Settings. "Add-on" in specs 140 to 142 means a feature that is off until turned on.

Spec 147 (2026-12-17) adds a top-bar indicator, a Stop shortcut and a fullscreen warning when a program controls the desktop.

Spec 103 (2026-11-30) adds Dictation (code name Rambler, after Gboard's feature on the Googlebook): hold Super+D, speak, let go, and rule-cleaned on-device Whisper text is typed into the focused field. Dictation ships as Experimental and off by default in 1.0 Beta 4. The gate for 1.0 is based on real use. Rev 5 (2026-12-18): with Mira on, Super+D uses Mira's pill, her local model tidies the text within a time budget behind an ordered meaning check, "Use my words" restores what was heard, and "scratch that", "make it shorter" and "make it more formal" fix the last dictation, with Undo.

Spec 48 (2026-11-13) adds two toy widgets in a new Toys group: a red Bouncy ball that bounces over the whole desktop with real physics (gravity, restitution, spin, throws, ball-to-ball collisions) and stops animating at rest, and Eyes that follow the pointer through mutter's cursor tracker, never by polling. Check: `gjs -m tools/toys-test.js`.

Spec 39 (2026-11-12) adds the phone pill after the launcher and a phone panel, backed by a bundled copy of GSConnect's daemon (KDE Connect protocol) under our own app ID. Section O (2026-11-30): a new phone notification fills the pill with its checked accent color for 1.2 s (150 ms in, 450 ms out) under spec 91's buzz and spec 85's glow. Section P (2026-12-07): a phone card whose text has exactly one web link gets an "Open <site>" button, and clicking the card opens it too, in the computer's browser.

Specs 51–53 (2026-11-13) let other developers add desktop widgets without running code in the Shell: 51 is a declarative layout format rendered by Andromeda, local widget folders (with optional commands) and Install/Remove in the widget panel; 52 lets apps ship widgets in their .desktop file and push updates over D-Bus; 53 is the developer kit (docs, JSON schema, `andromeda-widget validate/pack/new`, live preview).

Spec 59 (2026-11-14) designs the Quick Share tile, detail page and share entries; spec 60 (same day) is Andromeda Connect (`andromeda-connectd`), our own Rust service that replaces the bundled GSConnect daemon for Phone Link (Phase 1) and provides Quick Share (Phases 2–4). No Packet backend.

Spec 61 (2026-11-14) adds handy widgets: Now Playing and Volume mixer (A), Quick toggles (B; the Search bar was removed in Rev 1), Screenshots and Clipboard (C), Sunrise and sunset and Moon phase (E), Network monitor (F). All event-driven; only Now Playing's progress and the Network rates tick, and only while on screen. Rev 3 adds two-finger player swipes to Now Playing.

Spec 63 (2026-11-15) lets you drag desks in the overview's thumbnail strip: dragging past another desk reorders it (`reorder_workspace`), and holding over a desk for 500 ms prompts a combine that happens on release. Names travel with their desks. Window clones in thumbnails are no longer draggable.

Spec 64 (2026-11-15) restores apps on sign-in like ChromeOS (Ask every time by default; Always restore, Don't restore) and adds saved desks: Save as template, Save for later and a Saved desks library in the overview, with the 16-desk limit handled. Part A (restore) shipped; Part B (saved desks) was canceled at the user's request on 2026-11-15 and never merged.

Spec 62 (Bubbles toy widget) was removed on 2026-11-16 at the user's request.

Spec 86 (App bubbles) was merged and then removed on 2026-11-27 at the user's request (too much cross-cutting cost for what it added over minimize and Quick Switch); the whole merge was reverted, Glint answers included. The Mutter relayout gotcha it found stays in AGENTS.md.
Spec 138 (Google Drive in Files, through rclone) shipped in nightly-12162026 and was removed on 2026-12-16 at the user's request; the whole feature was reverted, Git history has it (90505349e). `lib/retiredGoogleDrive.js` takes a version 47 setup away at the next sign-in: service, mount, empty folder, its pins and bookmarks, keyring item, sign-in, cache and downloaded rclone; never the user's own rclone config or files. Known limits: a locked keyring keeps its item, a random password that opens nothing anymore; uninstalling while the sign-in cleanup is still stopping the service can report one failed step. Also only in contrived setups: another disk mounted inside Drive's own cache folder is emptied with it, a cleanup cut off by signing out can leave files in those folders, and uninstall removes everything under Andromeda's own folders. Remove that module when nobody can still update from version 47.

Spec 106 (2026-11-30) puts a dictionary in drawer search: an answer card from a bundled, offline Open English WordNet 2025 (`data/dictionary/oewn-2025.bin`, one file, read lazily and async) for "what is X", "define X" and similar, and for a lone word that matches no app or setting. Key `drawer-dictionary`. Check: `gjs -m tools/dictionary-test.js`.

Spec 87 (2026-11-28) shows downloads in Stash while they run, with a progress bar per row and a ring on the top bar button: Swoop Share receives (A), browser downloads through the Andromeda Downloads extension for the Chromium family and Firefox plus a native messaging host (B), and partial files in Downloads when no extension is installed (C).

Spec 127 (2026-12-12) redesigns Stash (direction A, Shelf): the shared menu panel of specs 118/119, captures as a mosaic that fills the width, two-line file rows with size and age, Copy, Pin and More on hover or focus, an item menu with its own surface, and a Clear button. It replaces the look in spec 08.

Spec 68 (2026-11-16) added the Sleepy cat toy widget. **Removed in v58** (user, 2026-12-19) together with the Fly toy (spec 49): the widget, its tests and probe step are gone ([archived spec](archive/68-sleepy-cat.md)), and a saved cat or Fly is dropped from the desktop layout when it loads (`REMOVED_WIDGETS` in `lib/desktopStore.js`).

Spec 65 (2026-11-15) adds an Andromeda Settings tile to the app drawer (a desktop entry that opens preferences) and Andromeda settings rows in drawer search, merged into the Settings section and opening preferences on that row. Rev 1 adds switches right in those results for rows with an on/off key, kept live from `changed::` and insensitive while a required key is off.

Spec 66 (2026-11-15) schedules the dark theme from sunset to sunrise (default) or at custom times. A manual toggle overrides until the next scheduled change. The stock Dark theme tile gets Android's subtitles. Replaces Night Theme Switcher. Rev 1 turns dark theme on and app animations off in Power Saver and restores both on exit. Rev 4 applies scheduled changes at once, including while the user is working.

Spec 67 (2026-11-15) adds a Keep display on tile (ChromeOS's name) that inhibits idle until turned off or for 30 min / 1 h / 2 h, released while locked. Replaces Caffeine.

Spec 69 (2026-11-16) puts ChromeOS's desk button on the top bar: the current desk's name after the clock, in place of GNOME's Activities dots, with previous/next arrows on hover, scroll to switch, and a drop-down of live desk cards plus New desk. Key `desk-label-enabled` (row Desk label) turns it off and brings GNOME's dots back. Removed 2026-12-15: the desk switcher lives only on the taskbar (spec 108 Rev 5).

Spec 71 (2026-11-18) strengthens the top bar scrim over busy wallpapers: when the bar region's adjacent-pixel luminance difference is at least 0.03 (star trails), the 70 dp SysUiScrim becomes a 96 dp black gradient at 55% with a smoothstep fade. Googlebook has no equivalent; it keeps the fixed SysUiScrim.

Spec 115 (2026-12-06) adds lock screen clock styles: ten original faces (Adwaita Sans/Mono, analog, weather, and bundled OFL Caveat and Fredoka), Android's nine clock colors with a tone slider (the Small size was removed in Rev 1, 2026-12-16), picked on the Lock & Login preferences page. Lock screen only; the login screen keeps the default clock.

[Spec 133](133-stock-api-check.md) (2026-12-14) is dev tooling: it checks Andromeda's stock Shell imports, patched methods and private-field writes against the stock JS of each supported GNOME version, lists what changed in the patched stock code between versions, and runs from a systemd user unit when gnome-shell updates. Nothing ships in the extension. Check: `python3 -I tools/stock-check/check.py`.

[Spec 121](121-at-a-glance.md) (2026-12-09) adds Android's At a Glance: when an event is 30 min away or under way, it replaces the weather on the top bar clock and on the lock screen's date row. It also gets a card in the calendar's Day view and a state in the At a Glance widget (a headline layout at two rows). Focus sessions show in the calendar and the widget. Key `glance-hide-details` (row "Hide event details") keeps titles off the top bar and the lock screen. Later revisions add flights with boarding passes, rain, tomorrow's first event, Map and Join buttons, dismissing, a second line, timers, alarms, phone battery and bookings (Rev 5, 6 and 8). Rev 7 adds an opt-in time to leave, the only part that goes online (key `glance-travel`, off by default). Check: `gjs -m tools/glance-test.js`.

Spec 01 Rev (2026-11-16) turns the full-width "N apps are active" row into a regular Active apps tile (board ActiveAppsTile) that moves, resizes and removes like any other tile.

Spec 74 (2026-11-20) builds Computer in Files as Andromeda's own clean-room work: a Computer page with drive groups, usage bars and pinned folders, storage breakdown with Free up space, eject help and drive health notifications, the phone as a drive, folder sizes, Copy path, sidebar customization and a hybrid column view with preview. Nobody reads the removed third-party plugin's code (see the spec's clean-room rule).

Spec 77 (2026-11-20) adds an extension guard. Extensions that duplicate an Andromeda feature or fight its shell (Dash to Dock, AppIndicator, Caffeine, User Themes, V-Shell, the lock-screen group and others; the uuid list is in the spec) can't be installed or enabled while Andromeda runs. Blocks for features with a switch (System tray, Clipboard history, Desktop icons, Phone Link, Media chip, Wiggle to start) lift while that switch is off, and About > Developer mode lifts them all after a warning and authentication (and each blocked extension asks again). Just Perfection, Blur my Shell, Vitals, Removable Drive Menu and Rounded Window Corners can be enabled, with a warning that they are untested. WallShader is compatible, Live Lock Screen is blocked as of 2026-12-24, and In Picture is blocked while Picture-in-Picture (spec 160) is on.

Spec 78 (2026-11-20) uninstalls apps the ChromeOS/Android way: Uninstall in the taskbar and app drawer menus, and an Apps page under Storage (spec 74), all through one Shell-owned backend (Flatpak, PackageKit with polkit) and one confirmation; core apps can't be removed and tests never remove real apps.

Spec 79 (2026-11-21) requires GDM: the RPM requires `gdm`, and in a session that didn't start from GDM (no `org.gnome.DisplayManager` on the system bus, so GNOME has no lock screen) Andromeda turns itself off with the existing "Andromeda is turned off" notification, and setup can't continue.

Spec 81 (2026-11-21) follows time-of-day slideshow wallpapers like ChromeOS's Chromebook Plus ones: dynamic color, the lock screen and the top bar sample the slideshow's current image (the fade's target from the moment a fade starts), and while both background keys point at a slideshow with light and dark images the dark theme follows it at once instead of spec 66's schedule. Fixes the wallpaper blur's GnomeBG slideshow constructor (`file`, not `filename`). Check: `gjs -m tools/wallpaper-slides-test.js`.

Spec 82 (2026-11-22) gives GTK 4 (libadwaita) and GTK 3 apps Googlebook window shapes through the app-theming `gtk.css` blocks: 16 px corners (GTK 3: top only), a 36 px title bar (42 px before Rev 9, 38 px in Rev 9), 30 px pill and circle header buttons, and window buttons as 20 px circles (spec 129 Rev 3). The extension leaves `button-layout` to GNOME. [Spec 93 Rev 6](93-one-line-install.md#rev-6-2026-11-30-minimize-maximize-and-close-by-default-on-every-install) sets the system default at install time. Key `app-window-shape` (row Googlebook windows), active only with Color apps. The app-name chip, its menu and the centered title can't be changed from CSS and are not attempted.

[Spec 161](161-daily-widgets.md) (2026-12-23) adds four widgets, with the feature freeze lifted for them: Screen time and Breaks from GNOME's Wellbeing data, Reminders from Google Tasks or a list on this computer, News from Google News or an RSS feed, and Stocks through the user's own free Twelve Data key. Check: `gjs -m tools/daily-widgets-test.js`.

[Spec 83](83-public-release.md) (2026-11-25) records the public release changes to source code, artwork, documentation, credits and licensing, and adds the public-source lint guard.

[Spec 84](84-secondary-top-bar.md) (2026-11-26) gives every secondary display a minimal top bar: the clock on the left (opening the calendar there) and one status pill mirroring the Quick Settings icons (opening Quick Settings there). Popups stay single and move to the clicked display; ink, scrim and opacity work per monitor. Key `secondary-top-bar-enabled`, no row. Phase 3 adds the desk label and desk-switch popup when desks span displays.

[Spec 85](85-taskbar-notification-dots.md) (2026-11-27) puts Android's notification dot on taskbar app icons while the app has notifications: a 9 px tertiary dot with a white ring at the icon's top right, scaling in and out over 300 ms, hidden while the icon's menu is open or it is dragged, and hidden during Do Not Disturb or a Focus session. Key `taskbar-notification-dots`, row "Notification dot on app icon". Rev 2 (2026-11-28): a soft tertiary glow fades in and out around the icon (1.25 s, once) when a new notification arrives for an app you're not in.

[Spec 88](88-top-bar-arrivals.md) (2026-11-28) animates items joining the right side of the top bar: their slot opens over 250 ms like the Swoop Share chip, so the items beside it slide over, and the item drops in with Stash's bounce. Rev 1: a leaving item fades out as a copy (Andromeda's, stock or other extensions') while its gap closes. No animation at startup, after unlock, with animations off or while the bar is hidden. Part of `panel-overflow-enabled`; no new key.

[Spec 89](89-redundant-share-apps.md) (2026-11-28) tells users once per install when Swoop Share or Phone Link covers an installed copy of Packet, LocalSend or KDE Connect, with an Uninstall action when available.

[Spec 91](91-taskbar-icon-motion.md) (2026-11-28) animates the taskbar's Apps pill (L1 Gather on drawer open and close) and Phone Link pill (P3 Hop on panel open and close, P4 connect and disconnect, P5 buzz on a new phone notification, P6 pairing), ported 1:1 from the approved preview; no key, always on. Rev 3 (2026-12-13): the Apps pill shows three dots and a lens, like Android 17, and L1 gathers them.

[Spec 98](98-status-icon-arrivals.md) (2026-11-29) animates status icons joining the Quick Settings pill like Android's StatusIconContainer: the icon's space opens over 200 ms (0.4, 0, 0.2, 1) so the pill and the items beside it slide over, and the icon fades in in place (200 ms after 50 ms). Leaving icons fade out as their space closes (150/200 ms). Primary top bar in the user session; part of `status-icons`, no new key.

[Spec 100](100-topbar-icon-motion.md) (2026-11-29) plays the spec 90 tile motions on the matching top bar icons: the bell on Do Not Disturb, Night Light, Keep display on, Airplane mode, VPN, Bluetooth, Wi-Fi/wired/mobile, Focus and the privacy indicators. Icons that come and go play the tile's on motion while their spec 98 space opens, and the off motion before they fade out as the space closes. No new key.

[Spec 92](92-copy-code.md) (2026-11-28) adds Android's Copy chip to notifications that hold a sign-in code (texts and emails from desktop apps and Phone Link): rule-based detection in `lib/copyCode.js`, the code kept out of clipboard history and cleared after 60 s. Key `notification-copy-code`, row "Copy button for codes". Codes the phone redacts (Android 15+) can't be recovered.

[Spec 96](96-status-icon-gaps.md) (2026-11-29) makes the gaps you see between top bar status icons equal: each glyph's empty side space is measured from its SVG (librsvg, cached), so neighbors sit 6 px apart glyph to glyph instead of box to box (battery to percentage stays 4 px). Main bar, lock and login screens and the secondary-display pill. Part of `status-icons`; no new key.

[Spec 97](97-axb35-power.md) (2026-11-29) gives the separate public AXB35 Power extension (EVO-X2 EC power budget, `../axb35-power`) Andromeda's look when both are on: its top bar icon gets an order slot between clipboard and system tray, the stock Power Mode icon hides while it is linked, and Andromeda's stylesheet and palette style its stable `axb35-power-*` classes. Without Andromeda it keeps stock GNOME styling. Part of `status-icons` and `dynamic-color`; no new key.

[Spec 101](101-slider-icon-motion.md) (2026-11-29) animates the volume and brightness slider icons in the OSD and Quick Settings: the sun turns half a turn from 0 to 100% and its rays shrink to dots as you dim (B2), and the speaker's waves grow in and fade out between the stock icons while the mute X draws in (V1), ported 1:1 from the approved preview; no key, always on. Rev 1: the headphone and headset icons thump outward at each volume step up and draw a slash on mute (H1). Rev 5 (2026-12-06): the microphone icon drains, draws the mute cross and nods (M4), and the keyboard light's rays light a pair at a time (K1), in the OSD and Quick Settings, including the Keyboard tile.

[Spec 102](102-icon-shapes.md) (2026-11-30) lets the plate behind app icons take one of five shapes, picked like the Pixel's Shape tab: Circle (default), Square, 4-sided cookie, 7-sided cookie and Arch, on the desktop, taskbar, app drawer and widget picker, with themed icons too. Cookies are drawn as cached physical-px masks; "full" icons sit on the shaped plate outside Circle. Key `app-icon-shape`, row "Icon shape"; the circles switch becomes "App icon backgrounds".

[Spec 104](104-shake-to-find-cursor.md) (2026-11-30) adds KDE-style shake to find cursor: shaking the pointer hides the real cursor and draws a copy that grows to 2x, then up to 5x (Rev 2; was 3x) while the shake continues, and eases back 500 ms after it stops. Rev 3 (v52) draws it from the cursor theme's larger image so it stays sharp. Session and lock screen; skipped in fullscreen and while Zoom or Glint is open. Key `cursor-shake-enabled` (row on the Glint page) is on by default unless the user chose Allow on Glint setup's wiggle screen; while it is on, Glint's Wiggle to start is off.

Spec 29 (first-run setup) covers `tools/andromeda-test`, a fake setup flow that changes nothing, and since Rev 2 the real setup and its gate in Andromeda.

**Mockups:** https://claude.ai/artifact/8J96nafY5NJpp9pD7WoDZE (one board per spec; the board
name is given in each spec). Mockups use the olive light theme; real colors come from
`features/dynamicColor.js`. Text in `[brackets]` on the mockups is placeholder.

Specs document Andromeda's visible behavior. They cite only public sources (AOSP, Chromium,
GNOME, Material, public videos and help pages); never a local copy of a proprietary system image.

**Public names (2026-11-09):** the user-visible names are Glint (Magic Pointer), Stash (Tote) and Drop-in (Quick Insert). Older specs and internal identifiers (file names, settings keys, the D-Bus name, CSS classes) keep the old names.

[Spec 105](105-screen-keyboard-theme.md) (2026-11-30) restyles the stock on-screen keyboard in Andromeda's colors, like Android's Material You keyboard: a surfaceContainer panel docked with 28 px top corners, light letter keys, secondaryContainer function keys (Enter included), primary for Shift/Caps Lock on, 12 px key corners, regular-weight labels; suggestions strip, accent popup and emoji panel too. Session, lock and login screens; no key. Swipe typing is not part of it.

[Spec 112](112-keyboard-shortcuts.md) (2026-12-06) adds a Keyboard page to preferences: Andromeda, desk, window, taskbar, system and accessibility shortcuts as keycap rows, an Edit shortcut dialog (add, remove, record with system shortcuts inhibited, conflict Replace, reset), GNOME custom shortcuts and Reset all. The typed shortcut entry rows on other pages become the same keycap rows.

[Spec 117](117-right-to-left.md) (2026-12-07) fixes right-to-left reading order, spacing, alignment and input in the app drawer, notifications, end-session dialogs, Quick Settings, top bar, taskbar and system tray. Rev 2 mirrors the app grid, the widget gallery and the Up next widget, and aligns app-supplied text by its own direction.

[Spec 118](118-keyboard-menu.md) (2026-12-09) turns the input-source (language) menu into the Googlebook Keyboard panel: a "Keyboard" header with layout and settings icon buttons, one rounded row per source with its short name, the current source filled with the accent, and IBus properties below in the same row shape. Always on, no key.

[Spec 119](119-a11y-menu.md) (2026-12-09) turns the top-bar accessibility menu into the Keyboard menu's Googlebook panel: an "Accessibility" header with a settings button, and one connected list of rows with an icon, the name and the stock switch, the icon in the accent while on. It extracts the panel shared with spec 118 into `lib/menuPanel.js`. Always on, no key.

[Spec 120](120-top-bar-large-text.md) (2026-12-09) makes the top bar follow Large Text: highlights are 24sp tall and the bar grows from 36px only when they need it.

[Spec 122](122-dev-channel.md) adds a Dev channel gated by private-repository access. Rev 5 removes scheduled nightly preparation from About and keeps release publishing manual.

[Spec 124](124-ubuntu-cachyos.md) (2026-12-10) brings Andromeda to Ubuntu and CachyOS. Section H makes Andromeda recognize Ubuntu's GNOME user session. Ubuntu remains untested pending the VM run.

[Spec 125](125-atomic-fedora.md) (2026-12-10) adds layered RPM installation for atomic Fedora. Silverblue and Bazzite are in testing and haven't been verified yet.

[Spec 126](126-rewrite-selected-text.md) (2026-12-10) rewrites selected text with a local model. Rev 1 (2026-12-14) moves it into Quick Insert and removes its own card and Super+Shift+W.

[Spec 128](128-clipboard-quiet-rows.md) (2026-12-12) redesigns the clipboard popup: the shared menu panel, a type icon or picture on every row, × and pin only on hover or selection, and number keys that paste an item directly. Super+C now opens on the newest copy even with pins. It replaces the look in spec 08.

[Spec 155](155-drawer-voice-and-translate.md) (2026-12-21, user lifted the freeze for it) puts a mic in the app drawer search box that runs Dictation into it, with a setup-style Dictation intro when Dictation is off; translates "translate … to …" in drawer search with the local model or a Google Translate row; and, opt-in, recognizes the spoken language at the drawer mic. Dictation is labeled Beta. Part F (2026-12-22) puts the local model setup right under the Google Translate row and shows the model in Settings with every assistant.

[Spec 156](156-drawer-search-scopes.md) (2026-12-21, user lifted the freeze for these six) adds a calculator and unit conversion answer card, clipboard history (never passwords), notes, keyboard shortcuts, recent downloads and desks by name to app drawer search.

[Spec 157](157-drawer-run-command.md) (2026-12-21, user lifted the freeze for this one) runs a terminal command typed in app drawer search, such as `claude`, in a terminal window; `>` in front always runs it.

[Spec 158](158-drawer-search-switches.md) (2026-12-21, user lifted the freeze for these three) adds switches for open windows, desks and keyboard shortcuts in app drawer search and groups every search switch under one Search results row.

[Spec 160](160-picture-in-picture.md) (2026-12-22, user lifted the freeze for this one) keeps a browser's Picture-in-Picture window on top and on every desk, and resizes it with two fingers, with Android's tilt while they twist. Replaces In Picture. Check: `gjs -m tools/picture-in-picture-test.js`.

## Workflow (per spec)

When a feature is removed for good, move its spec to `archive/`. Its number stays taken.

When writing or updating a spec, document Andromeda's visible behavior and cite only public
sources (AOSP, Chromium, GNOME, Material, public videos and help pages).

1. Implement the spec on a branch or as one commit: `git commit -m "<spec>: <summary>"`.
2. Run `tools/probe/runprobe.sh /tmp/probe-out`. It must print `extension: state=1 error=`,
   every step, `DONE`, and no `JS ERROR`/`CRITICAL` lines. Add probe steps for the new feature
   in `tools/probe/probe-ext/extension.js`.
3. Get a review against the spec: `tools/review.sh <base> docs/specs/NN-name.md` (Codex,
   read-only). Verify each finding against the code before acting on it.
4. The user logs out and in to try it (Wayland can't reload extensions in place). Skip the
   GDM copy while the hold below is in place.
5. Before each nightly push, run `tools/stock-check/run.sh` against the installed Shell and
   `python3 -I tools/stock-check/check.py` against every cached tree supported by `metadata.json`.
   Review the stock patch changes in the report printed by `run.sh`.

`tools/probe/select.sh <base>` schedules `startupModules` in GDM when `extension.js` or
a module in its greeter import graph changes. The graph follows the GDM feature registry,
the entry point's runtime library imports, and their transitive static imports. The selector
adds a single GDM run if needed, and every selected or sweep GDM run includes the check.

## The login screen has its own copy

Wallpaper and palette updates use `/var/lib/andromeda/greeter` after the helper creates it.
Only the user who configured GDM owns and updates that directory; another user's session
does not change the login wallpaper. The installed `/usr/share/andromeda/greeter` assets
remain the fallback. Updating the live files needs no administrator helper.

**On hold (2026-10-30):** don't run or suggest `sudo ./gdm-install.sh configure` until every
panel and edge case works in the user session, so a half-finished build can't break the login
screen. Test login-screen changes with `SESSION_MODE=gdm tools/probe/runprobe.sh <out>` only;
the user just logs out and in. The rest of this section applies once the hold is lifted.

**2026-11-26:** The user lifted the GDM hold by running configure.

GDM runs as the `gdm` user and only sees system-wide extensions. `helper/andromeda-admin`
installs its copy at `/usr/share/gnome-shell/extensions/andromeda@kent`; `gdm-install.sh`
is a compatibility wrapper for the preferences switches. That copy does not follow the
working tree:

- After any change to code or assets used on the login or lock screen (features registered
  with the `gdm` session mode, `lib/`, icons, sounds, stylesheet), re-run
  `sudo ./gdm-install.sh configure`, then log out. No reboot: GDM stops the greeter after
  login and starts a fresh one on logout, which loads the new copy.
- The helper copies the whole tree, using the shared exclusions in `helper/treehash.py`:
  `.git`, `docs`, `tools`, `helper`, `packaging`, `*.zip`,
  `schemas/gschemas.compiled`, `__pycache__`, `.andromeda-admin-copy` and the generated
  `gdm-helper-path` install configuration. New runtime files are included automatically.
  It stages beside the destination, compiles schemas, and verifies metadata, relative JS
  imports and extension-path template references before swapping the copy into place.
  A failed preparation leaves the installed copy untouched; failures during activation
  restore the previous copy and settings.
- `helper/andromeda-admin status --json` needs no root and reports `installed`,
  `gdmConfigured`, `helperOwned`, version, tree hash and path. GDM is configured only
  when its dconf file, locks file and greeter assets exist. Disabling removes those settings
  and assets, and removes the extension only if it has the helper's ownership marker.
  The hash covers sorted copied paths and file contents, excluding compiled schemas
  and the marker, so the working tree and installed copy can be compared directly.
- `tools/run-unit-tests.sh` also runs `tools/helper-test.sh` and `tools/package-test.sh` (about 2 minutes each, in
  parallel with the rest), so a helper or packaging change is checked with every quick check.
- `tools/helper-test.sh` checks the staged copy without root, including verification,
  matching hashes and rejection of a missing `lib/sessionExit.js`. Use
  `python3 -I helper/verify.py <copy>` to check an existing copy. Excluded development
  files are not scanned, but a runtime reference into an excluded directory is an error.

Follow `../../AGENTS.md`: respect enable()/disable() (everything created in enable is
destroyed and every signal disconnected in disable), prefer GNOME APIs, keep metadata.json
and the schema accurate, one GSettings key + prefs row per new feature toggle.

## Shared values

dp = logical px at scale 1 (GNOME scales them).

| Token | Value |
|---|---|
| Top bar height | 36 (Googlebook desktop status bar); its buttons and chips paint 24 (spec 06 Rev 2026-11-12g) |
| Panel (overlay) width | 376 |
| Panel corner radius | 36 |
| Panel padding | 16 |
| Panel shadow | `box-shadow: 0 10px 50px rgba(0,0,0,0.25)` |
| Popup shadow (QS, notifications, calendar, clipboard, tote) | the panel shadow above, radius 36 |
| Grouped list | outer corners 20 (lists, details rows) or 28 (cards/notifications), inner corners 0 (lists) or 4 (cards), gap 2 |
| Pill button | height 40 (48 touch area), radius 20, padding 0 20 |
| Switch | Android's 52×32 scaled 0.77 → 40×25 |
| Section title | 14px bold, padding 10px 18px |

These popup shadows are drawn by `lib/softShadow.js` because St truncates `box-shadow` at the blur radius.

## Color roles (already mapped in `features/dynamicColor.js`)

| Role | Googlebook source | Used for |
|---|---|---|
| panel | shade_panel_fallback: secondary tone 80 (dark: 20) | every panel, OSD, popup |
| tile | surfaceEffect1: neutral 98 (dark 6) at 54% over panel | tiles, notification cards, details rows, slider empty track |
| iconContainer | surfaceEffect2 | idle icon circle on dual-target tiles |
| accent | primary / onPrimary | on tiles (non-dual), selected rows, slider fill, switches |
| footer buttons | surfaceContainerHigh | notification footer, "Pair new device" etc. may use tile |
| chip highlight | secondary / onSecondary | top-bar chip while its popup is open |

Known color gaps to fix wherever touched: `.slider` uses secondaryContainer (should be accent
fill + tile track); stacked notifications darken (should all be tile, no stacking).

## Already decided

- `popup-blur-enabled` (default true) now only blurs the wallpaper on the lock and login screens and the overview; menus, panels and the taskbar have no blur (spec 40 Rev 2). Its "Blur" row in Appearance > Shapes was removed on 2026-11-15 at the user's request; the key stays, like the always-on keys under "Simpler preferences". Popup text, icons and dividers are neutral gray (popupInk).
- Spec 25 restores the Googlebook reveal for top bar menus and motion inside QS and the tray.
  Swipes remain act-once gestures; other popup motion uses GNOME defaults.
- Settings stay in the extension preferences; keep adding rows to prefsPages.js.
- Animation scale (`animation-scale`, double, default 1.0, range 0.25–2.0; a duration
  scale like Android's, 0.25 fastest) has a slider in Appearance > Animations under an
  Animations switch bound to GNOME's `enable-animations`. Quarter-step scales affect Andromeda and stock GNOME
  through the Shell slowdown factor; see spec 33 Rev 2.

## Simpler preferences (user request 2026-11-06)

These features stay, with no row in preferences, and all but Light overview are on by default. Their keys and the code that reads them stay as they are, so nothing changes in `extension.js`' feature registry and they can still be switched for debugging. Don't re-add a row without asking.

- Top Bar: `panel-overflow-enabled`, `pressed-pill-enabled`, `status-bar-enabled`, `panel-menu-reveal-enabled`, `desktop-menu-enabled`, `wifi-dialog-enabled`, `end-session-dialog-enabled`, `quick-settings-enabled`, `calendar-enabled`, `notifications-enabled`, `osd-enabled`, `osd-top-right-enabled`, `notification-swipe-enabled`, `battery-enabled`.
- Appearance: `overview-type-to-search`, `desks-enabled`, `workspace-corners-enabled`, `workspace-wall-enabled`, `dynamic-color-light-overview`, `desk-switcher-enabled` (spec 42), `wallpaper-parallax` (cleanup 3, 2026-11-18).
- Top Bar (cleanup 3): `clock-left-enabled`.
- Appearance (spec 73): `window-tiling-divider`.
- Appearance (spec 12 Rev 50): `window-tiling-overview-snap`.
- Top Bar and Taskbar (spec 24 Rev 16): `fullscreen-bar-slide-enabled`.
- Top Bar and Taskbar (spec 24 Rev 24): `fullscreen-front-window-enabled`.
- About (spec 131): `firmware-updates-enabled`.
- Extension guard (spec 77): `extension-guard-enabled`.
- Top Bar (spec 84): `secondary-top-bar-enabled`.
- Top Bar (spec 99): `ddc-brightness-enabled`.
- Top Bar (spec 147): `agent-control-enabled`.
- Taskbar (spec 110): `taskbar-shortcut-numbers`.
- Performance (spec 23 Rev 5): `gc-pacing-enabled`.
- Preferences cleanup 116 (2026-12-06): `desktop-menu-enabled`, `app-window-shape`, and `files-computer-on-launch`, which stays default `false` (Files opens on its usual page).

Schema: `desks-enabled` changes to default `true`. The other keys above already default to true, except `dynamic-color-light-overview`, which changes to default `false` (the user's choice: the overview stays dark). A value already saved as false stays false.

**Spec 10 (2026-12-16):** The app drawer and taskbar are always on. Their two keys stay in the schema for older running versions and are no longer read.

The updater (spec 95) runs in user sessions on eligible packaged installs and has no feature toggle.

`prefsPages.js`:
- Top Bar page. "Bar" keeps Clock on the left and Hide volume icon. "Menus" keeps Sound when signing out, Clipboard history, Quick Insert and Tote. The "Notifications" group goes entirely. "Battery" keeps "Charging animation" as a plain switch, since its expander's parent row is gone, and ChromeOS charging sound.
- Appearance page. "Desktop layout" keeps Googlebook taskbar, Always show Taskbar, Quarter tiling, Web search engine and Web suggestions; the last two bind `sensitive` to `taskbar-enabled` now, as nothing can change `app-drawer-enabled`. "Shapes and blur" keeps the blur row and Rounded screen corners. "Motion and text" goes.
- Bold text moves to "Wallpaper colors", straight after Contrast. It has nothing to do with wallpaper colors, so unlike the other rows in that group its `sensitive` is not bound to `dynamic-color-enabled`.

Unverified in a shell (no probes while prototyping).

**Layout picker exception (explicit user request 2026-11-14):** `window-tiling-layout-picker` gets a row in Appearance > Desktop layout (spec 47 Rev 2).

**Home screen (explicit user request 2026-11-10):** Desktop icons, Add new apps to home screen,
App icons in circles and Always show Taskbar move to the dedicated **Home screen** page from
Appearance; new Widgets, Trash icon and Icon labels switches and the read-only desktop folder
location join them. Expanded Home settings gains More home settings to open that page. See specs
31 and 16 Rev 7. The always-on features above still keep their keys without rows.

## Preferences cleanup 2 (user request 2026-11-06)

Continues "Simpler preferences": the same rule applies, keys and the code that reads them stay. It supersedes that section where they differ: `taskbar-enabled` and `window-tiling-quarters` lose their rows, and the Battery group becomes Sounds. A value already saved as false stays false, because no row can change it now.

Rows removed, keys kept, all default `true` (schema already has that): `battery-charging-animation`, `taskbar-enabled`, `window-tiling-quarters`. `_wantsFeature` keeps its taskbar dependency. Launcher icon, web search engine and web suggestions no longer bind `sensitive` to `taskbar-enabled`, since nothing could bring them back.

**Pages, in order (user request 2026-11-07):** Top Bar, so the window opens on it, Appearance, Magic Pointer (icon `input-mouse-symbolic`), Lock & Login. The Magic Pointer group moves out of Appearance, with no group title because the page has the name. `magic-pointer-enabled` keeps its "Use Magic Pointer" expander and its default `true`.

**Magic Pointer rows:** "On-device vision" and "Vision Python interpreter" go, with all of `_visionRows` and its device detection, so opening preferences no longer spawns the vision detector. Keys `magic-pointer-vision-device` (default `auto`, which already tries NPU, then GPU, then CPU) and `magic-pointer-vision-python` (default empty, meaning python3) stay and the overlay keeps reading them. `lib/magicPointerVision.js` is unchanged: the overlay and the probe use it. Only the prefs side stops using `visionStatusFile` and `visionSubtitle`.
At the user's request on 2026-11-09, a "Vision processor" row returned for debugging (see spec 22 Rev 3), still without device detection in preferences; the interpreter row stays removed.

**Sounds group** on the Top Bar page, replacing Battery. Rows in order:
- "Sound when signing in and out", key `session-exit-sound`, moved here from Menus. Subtitle: "Play a sound when you sign in, sign out, restart or power off". The key keeps its name so saved values survive; its schema summary changes to match.
- "ChromeOS charging sound", unchanged.

**Charging sound and Ocean (2026-11-13).** An empty saved original theme follows the system default, including the administrator's Ocean default on the login screen. GDM always follows that default: enabling the extension releases any explicit greeter theme, including an old `freedesktop` restore, and stopping charging sounds resets the theme key. Feature sync repeats greeter cleanup while charging sounds are off; user and unlock-dialog sessions only restore stale Andromeda or legacy wrappers and preserve explicit theme choices.

**The sign-in half.** Andromeda plays no sign-in sound today. GNOME does: `/usr/share/gnome/autostart/libcanberra-login-sound.desktop` (from libcanberra-gtk3) runs `canberra-gtk-play --id=desktop-login`, gated on `org.gnome.desktop.sound event-sounds`. Don't add a second player, it would play twice. With the key off, write a user override that hides that autostart entry; with it on, remove the override:
- Path: `GLib.get_user_config_dir()/autostart/libcanberra-login-sound.desktop`. Contents: `[Desktop Entry]`, `Type=Application`, `Name=GNOME Login Sound`, `Hidden=true`, `X-Andromeda-Managed=true`. gnome-session-service honors `Hidden`.
- Only ever delete a file containing `X-Andromeda-Managed=true`. A file the user made is left alone, and is not overwritten.
- Only in the `user` and `unlock-dialog` session modes, never `gdm`. Sync at `SessionExit.enable()` and on `changed::session-exit-sound`. Failures are logged and never block anything.
- gnome-session reads autostart before the shell starts, so the file has to outlive the session. At logout the shell just exits. A rebase also calls `disable()`, so remove the override only when the extension is really being turned off (`this.disablingExtension`, see `extension.js`), so that a disabled extension doesn't keep the sound muted. No GSettings write to `event-sounds`.

**Icon circles.** New key `app-icon-circles` (b, default `true`), row "Circles behind app icons" in Appearance > Shapes, subtitle "A white circle behind app icons on the taskbar and in the app drawer". Off: every `IconPlate` draws as today's `full` kind (no plate, icon at the full diameter, no glyph class, no device-scale raster) and live views switch at once. Classification stays cached and `view.kind` keeps reporting the classification, so turning it back on needs no reload. `lib/iconPlate.js` holds the state at module level with an exported `setIconCircles(enabled)` that updates every view in `views`. The taskbar feature calls it from enable and `changed::app-icon-circles`, and resets it to `true` in disable; the drawer needs the taskbar, so this covers both. The taskbar's circular `_iconShadow` hides while off, for existing and new buttons, since it would show a circle around a shape that isn't one.

Static checks only for now (no probes while prototyping).

## Preferences cleanup 3 (user request 2026-11-18)

User: "In Andromeda settings, remove ChromeOS charging sound and also remove the charging sound altogether. Wallpaper parallax should stay turned on by default, but remove its settings. For Clear desktop, change this to Reset to default layout. For lock screen, enable Clock on the Left by default but remove its setting."

- **Charging sound removed entirely.** Unlike the always-on rows above, the feature goes too: `features/chargingSound.js`, its `extension.js` registry entry, the `charging-sound-enabled` key, its Top Bar > Sounds row and search entry, `sounds/charging-started-*.ogg` (with their `sounds/README` and `NOTICE.md` lines) and `tools/charging-sound-test.js`. GNOME's own plug and unplug sounds come back. `charging-sound-theme-original` keeps its name (saved values must survive) because the sound theme wrapper, setup's Ocean step and uninstall still use it as the saved original theme; its summary no longer mentions charging. The wrapper's stale cleanup in `_syncFeatures` (including GDM's explicit-theme cleanup above) keeps running, now as if charging sounds were always off. This matches the sound scope rule: Andromeda changes only screenshot and sign in/out sounds.
- **Empty Trash sound removed entirely** (user, same day: "Remove the \"Empty trash\" sound toggle and feature since we don't have the empty trash sound anymore."). The Top Bar > Sounds "Empty Trash" row and its search entry go, with the `trash-sound-enabled` key, `features/eventSounds.js` and `lib/eventSounds.js` (Trash is their only client) and `tools/event-sounds-test.js`. Emptying the Trash (`lib/trash.js`, its dialog and confirmation) works as before, silently; any watch that existed only to time the sound goes with it. The probe's sound-toggle checks drop their Trash part.
- **Wallpaper parallax** (`wallpaper-parallax`, default `true`) joins the always-on keys: its Appearance > Desks row and search entry go; the key and feature stay.
- **Reset to default layout** replaces Clear desktop on the Home screen page: see spec 31 Rev 33.
- **Login screen clock.** The "Clock on the left" row in Lock & Login > Login screen goes (both the live and the unavailable placeholder group), with its search entry. The login screen always gets the clock on the left: `helper/andromeda-admin` writes `clock-left-enabled=true` to the gdm dconf file on every install, overriding an older `false`, and setup no longer passes the user's top bar value. The helper still accepts a `clock-left=` option so an older caller doesn't fail, and ignores its value. The user's own lock screen follows `clock-left-enabled` (default `true`).
- **Top bar clock** (user, same day: "Also hide Clock on the left option in the top bar as well"). `clock-left-enabled` (default `true`) joins the always-on keys: the Top Bar > Bar "Clock on the left" expander and its search entry go. Its child "Weather in top bar" (`clock-left-weather`) stays as a plain switch at the top of the Bar group, like "Charging animation" when its parent row went; its search entry drops `requires: ['clock-left-enabled']`.

## Defaults follow the user's setup (user request 2026-11-06)

"The current setup I have right now (all of the settings) should be the default." Compared `dconf dump` with the schema. Three settings change their default: `taskbar-enabled` to `true`, `magic-pointer-enabled` to `true`, `charging-sound-enabled` to `false`.

These saved values are state, not settings, and keep their empty defaults: `magic-pointer-setup-done` (a new user must still get first-run setup), `drawer-web-suggestions-asked`, `tote-recent`, `tote-pinned`, `tote-last-seen`, `desks-saved-count`, `desks-saved-dynamic`, `charging-sound-theme-original`, `bold-text-original`.

The one exception, by the user's decision: `drawer-web-suggestions` stays default `false`, so web suggestions stay opt-in through the drawer's prompt, as spec 10 says.


Spec 38 Rev 4 (2026-11-30) adds an opt-in Windows 11 mode to the taskbar (defaults keep the Googlebook look): "Center taskbar items" off lines the apps up from the left (top of a side bar) and opens the drawer above the launcher; "Show window titles" gives one button per window with its title on a bottom bar, falling back to one icon per app, then overflow, when they don't fit.

Spec 123 (2026-12-09) adds compact mode for small screens: a 28 dp top bar and a 36 dp taskbar (Windows 10 "small taskbar buttons" style, Googlebook layout kept). A "Bar size" row picks Automatic (default: compact on monitors 800 logical px tall or less), Normal or Compact. The taskbar never turns compact on its own because it is full. Window titles stay a separate toggle, off by default.

[Spec 129](129-window-buttons-hidden-bars.md) (2026-12-12) gives window buttons rounded glyphs and adds a "Window buttons" row that moves them to the left, and (Rev 2) a "Circle backgrounds" switch for either side. Rev 3 makes them 20 px circles and drops that switch; Rev 4 gives Close a soft red hover, with a 36 px title bar (spec 82 Rev 10). Its second part, "Hide bars when a window is maximized", shipped in version 40 and was removed on 2026-12-13; don't rebuild it.

[Spec 132](132-launch-feedback.md) (2026-12-13) answers a launch from the taskbar, by Super+number or a click: the icon hops, and if no window is there after 350 ms a ring turns around it and a window-sized card grows out of it, which the real window then replaces.

[Spec 130](130-icon-hover.md) (2026-12-13) makes icons in the drawer, on the desktop and in open folders grow to 1.1 on hover like the Googlebook instead of showing a fill, and removes the hover and pressed fills from taskbar app and window buttons, which don't grow. No key. Check: `gjs -m tools/icon-grow-test.js`.

[Spec 131](131-firmware-updates.md) (2026-12-13) adds ChromeOS's peripheral firmware updates on top of fwupd: a Firmware updates page under About for external devices, one install dialog with progress and reconnect prompts, and a notification for critical updates only. BIOS and other internal firmware stay in GNOME Software. Key `firmware-updates-enabled`, no row.

[Spec 134](134-magic-lamp-minimize.md) (2026-12-15) adds Magic Lamp, a minimize effect that pours the window into its taskbar icon and back in 400 ms, as a choice next to today's effect, now named Shrink. GNOME's own animation is a third choice (Rev 2). Magic Lamp is the default since Rev 1 (2026-12-16). Key `minimize-effect` (row "Minimize effect").

[Spec 135](135-battery-firmware.md) (2026-12-15) adds "Charge to 100% once" and the battery used during the last sleep to the Power Mode page in Quick Settings, and "Restart to firmware settings" to the power menu while Alt is held. State key `battery-charge-once`, no row. Check: `gjs -m tools/battery-care-test.js`.

[Spec 145](145-window-corners.md) (2026-12-17, planned for v54, not started) rounds the square corners of Chromium, GTK 3, Qt and other windows by putting back what was behind them, so text stays sharp. Key `round-window-corners`.

[Spec 136](136-frosted-glass.md) (2026-12-15) brings frosted glass back as a choice, off by default: menus, panels, banners, pop-ups, the app drawer and the taskbar blur what's behind them. Someone with Blur my Shell installed is told about it once. Key `frosted-glass-enabled` (tiles "Solid" and "Frosted glass" at the top of Appearance and in setup). Checks: `gjs -m tools/glass-test.js`, `PROBE_MODE=frosted-glass`.

[Spec 137](137-osd-motion.md) (2026-12-15) makes every on-screen display's icon move, also on a single press, and lets the bottom pill rise and open. Checks: `gjs -m tools/osd-icon-motion-test.js`, `gjs -m tools/osd-motion-test.js`, probe step `osdMotion`.

[Spec 162](162-screen-saver.md) (2026-12-23) adds a screen saver, on by default: 13 moving scenes with a small clock, the weather and the song, from idle or the lock screen. The scene pictures are a separate download. Key `screen-saver-enabled`. Check: `gjs -m tools/screen-saver-test.js`, probe step `screenSaver`.
