# 29 First-run setup

User request 2026-11-07: "Let's start drawing mockups for the initial setup when users run it for the first time. Let's create a new GNOME extension, called andromeda-test, that creates a fake setup flow that does nothing (for testing). When the user installs the extension for the first time, nothing should be changed or applied. A notification should pop up saying the user must run the start up process. On one of the mockups, there should be a recommended button, which uses all of the defaults, or custom, which allows some customizations. One of the pages should be to enable lock/login screen customizations, which will ask the user to authenticate. The very end of the card should say to reboot to apply changes. When the user clicks the reboot button, then the extension actually enables the changes and applies the plymouth and login/lock customizations."

**Board:** "First-run setup" (`project/FirstRunFlow.dc.html`). The board uses the olive mockup theme. The test extension doesn't: see Colors.

This spec covers the test extension only. Andromeda itself doesn't gain the setup or a "nothing applies until setup" gate yet. Spec 09's "First-time setup: to do" stays the list of what the real one must do.

## The test extension

It does nothing to the computer. It lives in `tools/andromeda-test/`, which the GDM copy and packages already exclude:
- `metadata.json`: uuid `andromeda-test@kent`, name `Andromeda Test`, description `A fake Andromeda first-run setup that changes nothing`, shell-version `["50","51"]`, session-modes `["user"]`, version 1, no settings-schema.
- `extension.js`, `setupDialog.js`, `stylesheet.css`.

**Hard limits**, because it runs on the user's real session:
- No GSettings writes, to any schema. No `Gio.Settings` at all.
- Never runs `andromeda-admin`, `gdm-install.sh`, `plymouth-set-default-theme`, `systemctl`, `shutdown` or any logind or SessionManager reboot call.
- The only subprocess is `pkexec /usr/bin/true`, for the real password prompt.
- The only file it writes is its own state file. Every "apply" is text on the last card.

It doesn't import from `andromeda@kent` or depend on it being enabled.

## State

`GLib.get_user_state_dir()/andromeda-test/state.json`: `{"stage": "new"|"ready"|"finished", "choices": {...}}`. A missing or unreadable file means `new`. `ready` means the user reached the last card and pressed Later; `choices` then holds the switches. Write with `Gio.File.replace_contents` after creating the directory; a failed write logs and carries on.

## Entry points

**Notification.** On `enable()`, unless the stage is `finished`, show one notification, deferring until `Main.layoutManager` has finished startup. A module-level flag keeps it to once per shell run, as a user-mode extension is disabled and enabled again around the lock screen. Source title `Andromeda`, icon `computer-symbolic`, urgency HIGH.
- Stage `new`: title `Finish setting up Andromeda`, body `Andromeda is installed but not turned on. Run setup to start using it.`, actions `Not now` and `Start setup`.
- Stage `ready`: title `Restart to finish setting up Andromeda`, body `Your choices are saved. Andromeda turns on when you restart from setup.`, actions `Not now` and `Continue setup`.

Activating the notification or its second action opens the dialog. `Not now` only dismisses it.

**Top bar button** (user request 2026-11-07: "The notification went away. There should be a way to restore it."). The notification can be dismissed and times out, so a labeled pill stays in the top bar until setup is finished, at the left of the right-hand box. It has no dismiss. Left click opens the dialog directly, on the same page the notification would. It doesn't bring the notification back; it replaces the need for it.

Label by stage: `new` `Set up Andromeda`, `ready` `Finish setup`. A `computer-symbolic` icon at 16 before the label, spacing 6, padding 0 10, height 24, radius 12, `-st-accent-color` with `-st-accent-fg-color`.

The real setup removes the button when setup finishes. The test keeps it, reading `Run setup again` in stage `finished`, so it can be rerun. Test only: right click opens a menu with `Reset test`, which deletes the state file, closes the dialog and shows the `new` notification again, so a first install can be replayed without logging out.

## The dialog

A `ModalDialog.ModalDialog` with `styleClass: 'andromeda-test-dialog'`, `destroyOnClose: true`. Hide its `buttonLayout`; the card draws its own buttons, as a `St.Button` row in `contentLayout`. Only one exists at a time. Escape closes it, except during Applying. `setInitialKeyFocus` goes to the primary button on every page.

Fixed card size on every page so it doesn't jump: **560x520**, radius 28, padding 40, content spacing 16. Sizes in CSS px, so they scale with the shell.

Pages, using the board's text exactly. Counter text at the top of the numbered pages, 12 px, weight 600:

| Page | Counter | Back goes to |
|---|---|---|
| Welcome | none | no Back; `Not now` closes |
| Checking your computer | none | Welcome |
| Choose | none | Checking your computer |
| Look (Custom) | 4 of 7 | Choose |
| Tools (Custom) | 5 of 7 | Look |
| Lock and login | 4 of 5, or 6 of 7 | Choose, or Tools |
| Restart | 5 of 5, or 7 of 7 | Lock and login |
| Applying | none | no buttons |
| Test finished | none | no Back |

**Scrolling** (user request 2026-11-07: "the setup is missing a scrollbar"). Any page's body scrolls when it doesn't fit. The scrollbar takes its own space beside the rows, not over them, so nothing sits under it, and it has its own rules so it shows with or without Andromeda's theme: 6 wide, an 8 gap from the rows, radius 3, the thumb in the accent color and a faint track.

**Checking your computer** (user request 2026-11-07: "There needs to be a compatibility checker on one of the flows. This extension works with GNOME 51, but untested with older versions. Also should check if the necessary packages are installed"). After Welcome, on both paths. These checks are real, and read-only: `GLib.file_test` and `GLib.find_program_in_path`, nothing spawned, no package manager asked, so it holds on any distribution. They run each time the page opens and on Check again. Four rows, each a 28 px status circle, title and subtitle, no switch:

| Row | Passes when | Otherwise |
|---|---|---|
| GNOME version | Major 51: `GNOME 51`, `Supported` | Major 50: caution, `GNOME 50`, `Works, but Andromeda is built and tested mainly for GNOME 51` Anything else: **error**, `GNOME <n>`, `Needs GNOME 50 or 51` |
| Linux distribution, from `/etc/os-release` | `ID=fedora` and `VERSION_ID=45`: `<NAME> <VERSION_ID>`, `Fully supported`. `ID=ubuntu`, `cachyos` or `arch`, or the layered atomic Fedora RPM: `Works. Fedora 45 gets the most testing` (Rev 23) | Anything else: caution, `This distribution hasn't been tested`. Title from `NAME` and `VERSION_ID`. A missing or unreadable file counts as anything else, titled `Unknown distribution` |
| Required packages | Typelibs `Gtk-4.0` and `Adw-1`; programs `python3`, `pkexec`, `dconf`: `GTK 4, Libadwaita, Python 3, Polkit and dconf are installed` | **Error**: `Missing: <names>` |
| Magic Pointer | Native Chromium browser: `Uses <browser name>`. Otherwise, typelib `WebKit-6.0`, and not Ubuntu: `Works best with a Chromium browser` | Without either usable engine: caution, `Needs a Chromium browser or webkitgtk6.0` |
| Boot animation | `ID=fedora`, and the program, directory and `two-step.so` as the helper's `plymouth_status` checks: `Plymouth is installed` | Not Fedora: caution, `Only available on Fedora`. Fedora without Plymouth: caution, `Needs plymouth` |

Missing labels, Fedora's package names: `gtk4`, `libadwaita`, `python3`, `polkit`, `dconf`. Typelibs are looked for in `/usr/lib64/girepository-1.0`, `/usr/lib/girepository-1.0` and `/usr/lib/x86_64-linux-gnu/girepository-1.0`. For the distribution and boot animation rows only the plain `ID` counts, so a Fedora or Ubuntu derivative is "anything else". Magic Pointer also checks `ID_LIKE`, as Ubuntu derivatives inherit the AppArmor rule.

Status circles differ in shape as well as color: `object-select-symbolic` on green, `dialog-warning-symbolic` on amber, `window-close-symbolic` on red.

Hard requirements (user request 2026-11-07) are GNOME 50 or 51, and the required packages. Buttons and note:
- All pass: Back, Next.
- Any caution: small note `You can continue, but anything with a caution may not work.`, Back, Check again, Next.
- An error: the red note, Back, Check again, Next insensitive. Setup can't get past this page. The note is `Setup can't continue unless GNOME 50 or 51 is running.`, `Setup can't continue until the missing packages are installed.`, or both failing `Setup can't continue unless GNOME 50 or 51 is running and the missing packages are installed.`

**The check is the gate, not `metadata.json`** (user decision 2026-11-07: "some users will force the extension to load by modifying the extension's json, so this check will gate it"). `shell-version` stays `["50", "51"]`. GNOME refuses other versions by itself, but users can get past that by editing `metadata.json` or setting `disable-extension-version-validation`, and this check is what stops them. So it can't be skippable: a `ready` resume, which normally opens on Restart, opens on this page instead if a hard requirement now fails.

**Magic Pointer off the table on Ubuntu** (user request 2026-11-07: "For Ubuntu, because of the bwrap issue, block magic pointer from being enabled (with a warning) and also block plymouth edits"). Ubuntu's AppArmor rule on unprivileged user namespaces can stop `bwrap`, which WebKitGTK's sandbox uses. On Tools, whenever the check row isn't passing, the Magic Pointer switch shows off and insensitive with the row's subtitle, and the dry-run list reads `Set magic-pointer-enabled to false`. Plymouth is already covered by the next paragraph. The real setup can't stop there: the extension itself must keep Magic Pointer off, and preferences must not offer it, on these systems.

**Atomic systems** (user request 2026-11-07). Fedora Silverblue, Bazzite and the like keep `/usr` read-only, so the helper can't write the login copy, the Plymouth theme or the Ocean theme. Detected by `/run/ostree-booted`, which should be confirmed on a real install, not by name: Silverblue reports `ID=fedora`. On these:
- The distribution row is a caution whatever the name, with `Atomic systems aren't fully supported. Login, boot and sound changes are off`, ahead of the Tested, Ubuntu and untested texts.
- Login screen look, Boot animation and Ocean sound theme are off and insensitive, with `Not available on atomic systems`, and left out of the password decision, Restart, Applying and the dry-run list. Lock screen look stays available.

Layering these as an RPM is the way to real support later, and is its own project.

**Boot animation off the table** (user request 2026-11-07: "For all distros except Fedora, disable bootanimation changes"). When the Boot animation row isn't passing, on Lock and login its switch shows off and insensitive, with the same subtitle as the check row, and it's left out of the password decision, the Restart summary, the Applying steps and the dry-run list on every path. Recommended's subtitle drops `boot animation`.

Test only: the top bar's right-click menu has switches, none saved: `Pretend old GNOME and a missing package` (GNOME 49, missing `dconf`), `Pretend Ubuntu` (`Ubuntu 26.10`), `Pretend another distribution` (`Arch Linux`), and `Pretend atomic` (`Fedora Linux 45`, atomic). The last three turn each other off.

**Choose:** two big selectable cards, full width, radius 20, padding 20, then Back and Next (user request 2026-11-07). Recommended starts selected. Pressing a card only selects it: the selected one is the primary color and the other the row color, and it has the radio button role with the checked state. Next goes on: Recommended resets every switch to its default, so going back and choosing it again loses Custom's edits; Custom keeps them. Recommended keeps a badge in either state: a white pill, as wide as its content, with a `starred-symbolic` icon at 12, spacing 4, and `Best for most people`.

**Ocean sound theme** (user request 2026-11-07: "There should be a toggle in Look where you can install the Ocean sound theme. The sound theme itself shouldn't be a requirement. With Recommended setting, ocean sound theme should be installed"). A switch at the end of Look, default on, so Recommended installs it too. Title `Ocean sound theme`, subtitle `Sounds for signing in and out. Installed when you restart`. It isn't on the check page, and nothing blocks without it. If `/usr/share/sounds/ocean/stereo/desktop-logout.oga` already exists, the row is hidden and it's treated as nothing to do. Installing goes through the helper, so a pending install counts as a system change:
- `needs password` means the look switch, the boot animation switch or a pending Ocean install is on. Restart's small text, its lock icon and the prompt all follow that.
- Lock and login, both off but Ocean pending: `You'll still be asked for your password at Restart now, to install the Ocean sound theme. You can turn these on later in preferences.`
- Restart gets a row `Ocean sound theme`. Its rows are compact, 40 tall, so four fit.
- Applying gets a step `Installing the Ocean sound theme`, 2 s, before the boot animation's.
- The dry-run list gets `Install ocean-sound-theme`.

**Color strength** (user request 2026-11-07: "add the options to change the strength of the tint, like vivid, regular, muted, and custom. When custom is set, you can adjust individual color strengths for shell and apps"). Three dropdowns on Look, after Wallpaper colors, built like the app drawer icon's. Color strength offers Vivid, Regular, Muted, Custom. Shell color strength and App color strength offer Vivid, Regular, Muted, and show only while it's Custom. All three hide while Wallpaper colors is off. Labels map to the keys preferences already use: Vivid `vivid`, Regular `standard`, Muted `neutral`, Custom `custom`. Preferences still says Standard and Neutral.

**No Desktop page** (user request 2026-11-07): Custom doesn't offer the taskbar, always-show, app drawer, desks or quarter tiling. They stay at their defaults, all on, on both paths.

**Switches and defaults.** Rows are 56 min-height, spacing 2 between them, the group's outer corners radius 20, each a `St.Button` holding title, optional 12 px subtitle and a `PopupMenu.Switch`. Clicking anywhere on a row toggles it. The key each row would set goes in the dry-run list:

| Page | Row | Key | Default |
|---|---|---|---|
| Look | Wallpaper colors | `dynamic-color-enabled` | on |
| Look | Color strength | `dynamic-color-style` | Regular |
| Look | Shell color strength | `dynamic-color-shell-style` | Regular, only with Custom |
| Look | App color strength | `dynamic-color-apps-style` | Regular, only with Custom |
| Look | Circles behind app icons | `app-icon-circles` | on |
| Look | Bold text | `bold-text-enabled` | off |
| Look | App drawer button icon | `launcher-icon` | Grid |
| Look | Ocean sound theme | not a setting, see above | on |
| Tools | Magic Pointer | `magic-pointer-enabled` | on |
| Tools | Quick Insert | `quick-insert-enabled` | on |
| Tools | Clipboard history | `clipboard-enabled` | on |
| Tools | Tote | `tote-enabled` | on |
| Tools | Web suggestions in search | `drawer-web-suggestions` | off, always opt-in |

App drawer button icon is a dropdown (user request 2026-11-07): the row shows the current value and a `pan-down-symbolic` chevron, and clicking it opens a `PopupMenu` under the value, its right edge at the chevron, with the same nine choices as preferences, in the same order, the current one checked: Grid, Fedora, Ubuntu, openSUSE, Arch Linux, Bazzite, Universal Blue, SteamOS, Framework.

**Lock and login.** Three switch rows, all default on (split 2026-11-07, because only the login half touches system files):
- `Lock screen look`, `Your colors and clock when the screen is locked`, key `lock-screen-enabled`. Runs in the user's own session, so it needs no password and works everywhere.
- `Login screen look`, `Your colors and clock, for everyone on this computer`, the helper's `install`.
- `Boot animation`, `A progress bar and fade to black while the computer starts`.

No password is asked for here (user decision 2026-11-07). Buttons Back and Next. The note:
- Login screen or boot animation on: `These change system files, so you'll be asked for your password when you press Restart now. Nothing changes before then.`
- Neither, but Ocean pending: `You'll still be asked for your password at Restart now, to install the Ocean sound theme. You can turn the others on later in preferences.`
- Nothing pending: `You won't need a password. You can turn the others on later in preferences.`

**Restart.** Body `Nothing has changed yet. Restarting turns on Andromeda and applies:`, then a row for `Andromeda desktop, with the default settings` (`with your settings` on the Custom path), one for each lock and login switch that's on. Small text: `You'll be asked for your password, then applying takes about a minute. Your open apps will close, so save your work first.`, or with both switches off `Your open apps will close, so save your work first.` Buttons Back, `Later` and `Restart now`, the last with a `changes-prevent-symbolic` lock icon while a password will be needed.
- Later: saves stage `ready` with the choices, and closes. Continue setup reopens on this card.
- Restart now, both switches off: straight to Applying.
- Restart now, at least one on: the password prompt. The button is insensitive and reads `Waiting…` while `pkexec /usr/bin/true` runs, with `Gio.Subprocess` and `wait_check_async` under a `Gio.Cancellable`, which `destroy()` cancels; ignore any result after that. Success goes to Applying.
- Failure, canceled or wrong password: stay here, with the red note `You didn't enter your password, so nothing changed and your computer hasn't restarted. Try again, or go back and turn these off.` in place of the body, and `Restart now` reading `Try again`. Going Back clears the note. Later or Back while waiting cancels the wait.

The prompt is the shell's real polkit dialog, so its text differs from the board, which shows what the real helper's policy would say.

**Applying.** Title and body from the board, then the squiggle meter, then a row with the current step on the left and `n of N` on the right, 13 px, secondary text. No buttons, and Escape does nothing.

Steps, only those that apply: `Turning on Andromeda`, always; `Setting up the lock and login screens`, if that switch is on; `Setting up the boot animation`, if that switch is on. The test fakes them on a timer, with weights 1.5 s, 2.5 s and 4 s, moving linearly, as the boot animation's initramfs rebuild is the real wait. Save stage `finished` when the last one ends, then Test finished. The timer is a `Clutter.Timeline` or GLib source, stopped in `destroy()`.

**Progress bar** (user request 2026-11-07: "use the Android 17 progress bar"). Use a wavy Material 3 linear progress indicator. This replaces the earlier taper and sine. A `St.DrawingArea` subclass, full width, 16 tall, `progress` from 0 to 1. The drawing is a pure function in `squiggle.js`, so it renders to a PNG without a shell. Every size is multiplied by the theme context's `scale_factor`. [Material `LinearDrawingDelegate.java`](https://github.com/material-components/material-components-android/blob/master/lib/java/com/google/android/material/progressindicator/LinearDrawingDelegate.java)
- **Sizes**: stroke 4, amplitude 3, wavelength 40, gap 4, stop dot 4.
- **Wave shape**: not a sine. Each half wave is a cubic Bezier between trough and crest with control points 48% of the way along horizontally, flat at both ends. It starts in a trough at the left edge, 3 below the center.
- **Whole waves**: the wavelength used is `width / floor(width / 40)`, so a whole number fits the full width.
- **Ends**: stroke round caps, kept inside the bar: from `x = 2` to `head = max(2, width * progress - 2)`. No taper, so the head sits wherever the wave is.
- **Amplitude**: 0 below 10% and above 90%, full between. On crossing either, it animates over 500 ms, on with standard easing `cubic-bezier(0.2, 0, 0, 1)`, off with emphasized accelerate `cubic-bezier(0.3, 0, 0.8, 0.15)`. It doesn't follow progress. Start at 0.
- **Motion**: The wave scrolls toward the end at half a wavelength per second, `WAVE_SPEED = 0.5`, while the amplitude is nonzero. The user chose motion on 2026-11-07 so the bar looks active during the initramfs rebuild.
- **Track**: from `width * progress + 4 + 2` to `width - 2`, straight, stroke 4, round caps, the accent at 28% alpha, standing in for Android's secondaryContainer as there's no palette at first run. Skipped once its start passes its end.
- **Stop dot**: radius 2, centered at `width - 2`, on top of the track's end, in the accent. Always drawn, at 100% too.

Applying's progress comes from one `Clutter.Timeline` with `actor` set to the meter, so the head moves in step with the frames. At the end the meter holds for 400 ms before Test finished; that source is removed in `destroy()`. Only repaint from these, never relayout.

**Test finished.** The dry-run list in monospace, built from the choices:
- `Set <key> to <value>` for each row in the switch table that differs from Andromeda's default, or `Use all of Andromeda's defaults` if none does.
- `Turn on Andromeda`
- `andromeda-admin install`, if the look switch is on.
- `andromeda-admin plymouth-enable`, if the boot animation switch is on.
- `systemctl reboot`

The board's short version of this list is a sketch; follow the list here. Buttons `Run again` (back to Welcome with defaults) and `Close`. The list may need its own `St.ScrollView`, as the card doesn't grow.

The Couldn't finish card on the board is for the real setup; the test can't fail, so it doesn't draw it.

## Colors

At first run nothing is applied, so there's no wallpaper palette yet. The card follows the GNOME color scheme and accent, not the olive of the board: `.andromeda-test-dark` is added at open when `St.Settings.get().color_scheme` is `PREFER_DARK`.

| | Light | Dark |
|---|---|---|
| Card | `#f7f7f8` | `#1e1e22` |
| Row, quiet button | `#e9e9ec` | `#2c2c31` |
| Text | `#1b1b1f` | `#e5e5ea` |
| Secondary text | `#55555c` | `#b0b0b8` |
| Green note | `#d7e8c0` on `#1f3d0a` | `#27401a` on `#d7e8c0` |
| Red note | `#ffdad6` on `#6e0b0b` | `#5c1a16` on `#ffdad6` |

Primary button and the Recommended button: `-st-accent-color` with `-st-accent-fg-color`. Rules are scoped under `.andromeda-test-dialog` and each one sets its own colors, so they hold whether or not Andromeda's theme is loaded. Keep to the St gotchas in AGENTS.md: one `font-family` at most, no blurred `box-shadow` on anything resized, `orientation` not `vertical`.

## enable() and disable()

`disable()` closes and destroys the dialog, cancels `pkexec`'s wait, removes GLib sources, destroys the panel button and removes the notification source if it's still there. `enable()` only shows the notification and adds the panel button.

## Trying it

Nested, no logout: `tools/nested.sh --setup-test`. Links `tools/andromeda-test` into the throwaway home and adds its uuid to `enabled-extensions` next to Andromeda's. On the real session: link it into `~/.local/share/gnome-shell/extensions/andromeda-test@kent`, log out and in, then `gnome-extensions enable andromeda-test@kent`.

Unverified in a shell (no probes while prototyping). To check:
1. A first enable shows the notification and changes nothing else. `dconf dump /org/gnome/shell/extensions/andromeda/` and the Plymouth theme are the same afterwards.
2. Recommended: Welcome, Choose, Lock and login with the notice and no prompt, Restart now, the real prompt, Applying with the moving squiggle, Test finished. The computer doesn't restart.
3. Canceling the prompt shows the red note on the Restart card, and Try again prompts again. With both switches off there's no prompt.
4. Custom: all pages, and the dry-run list reflects changed switches.
5. Later, then log out and in: the `ready` notification, and Continue setup keeps the choices.
6. The top bar button is there after dismissing the notification, and opens setup. Its label follows the stage. Right click, Reset test replays the first notification.
7. Dark and light, with the accent color on the primary buttons.

## What the real setup has to do

Decided by the user 2026-11-07:
- **The hard requirements gate Andromeda itself, on every enable**, not only during setup. If GNOME is upgraded to an unsupported version after setup, or someone forces the extension to load, no feature starts and a notification says why. This check has to run before any feature module is imported, from a module with only stable imports, because a feature that fails to import on an unsupported shell would fail the whole load and the user would never see the message.
- **The gate.** Andromeda stays inactive until setup finishes. It applies everything on enable today, so this needs a real gate in `extension.js`, and `Restart now` is what opens it. Not built yet.
- **One password prompt, at Restart now**, never on the Lock and login page, which only warns about it. So all the admin work runs from that one prompt, and the policy's `auth_admin_keep` timeout no longer matters.
- **The wait is fine.** `plymouth-enable` rebuilds the initramfs, about a minute, so Applying runs before the reboot with the squiggle showing where it's at, and stops on failure (the Couldn't finish card).

Still open for the real one: the helper has to report its steps so the meter can follow them, and the initramfs step has no progress of its own, so inside it the meter creeps towards that step's end rather than measuring it.

Not strictly needed: the login copy applies at logout, per the README. The restart is what the user asked for, and it's the one step that shows the boot animation too.

## Ubuntu (assessed 2026-11-07 from the code, not run on Ubuntu)

Not supported as it stands. Ubuntu runs the shell in session mode `ubuntu`, with `parentMode: user`. Shell loads the extension, as `_extensionSupportsSessionMode` also accepts the parent, but `_wantsFeature` in `extension.js` only compares `currentMode`, so no feature starts. 26 more `currentMode` comparisons across `features/` and `lib/` have the same problem where they test for `user`.

To do before claiming support, in order:
1. Treat `ubuntu` as `user` everywhere: one helper reading `currentMode` or `parentMode`.
2. Detect Ubuntu's own `ubuntu-dock` and `ding` system extensions, on in that mode, and turn them off in setup, as the dock conflicts with the taskbar.
3. Helper: Plymouth uses `update-alternatives` and `update-initramfs` on Ubuntu, and `two-step.so` isn't on the helper's Fedora paths. GDM paths need checking on a real install.
4. Packaging: a `.deb` or the extensions site, not only the RPM; package names differ (`gir1.2-webkit-6.0`, and so on).
5. Magic Pointer: Ubuntu's AppArmor restriction on unprivileged user namespaces can break `bwrap`, which WebKitGTK's sandbox uses.
6. Yaru's shell theme replaces the stock one, so every St selector needs a look.

26.10 ships GNOME 51. 26.04 LTS ships GNOME 50, which is the check page's caution state.

## CachyOS (assessed 2026-11-07 from the code and web sources, not run there)

Arch-based and rolling, with GNOME an installer option; its GNOME ISO was dropped in 2024. Rev 23: the distribution row says it works; it still gets no boot animation. Should work: session mode is plain `user`, the helper's paths and the typelib check include `/usr/lib`, and nothing suggests the AppArmor problem Ubuntu has, though that's unconfirmed. Known problems:
- **Login screen, fixed in the helper (user decision 2026-11-07).** The Arch wiki says the `gdm` dconf profile isn't shipped there and must be created by hand, so the greeter would never have read our settings. The helper now creates it if it's missing. See spec 09. Unconfirmed on a real Arch install.
- **Rolling GNOME** will reach 52 ahead of `shell-version`, so the extension stops loading until it's listed.
- Packages: `webkitgtk-6.0` and the others have Arch names, and only an RPM is built. The uninstall hint says `dnf`.

## Rev 2: the gate and the real setup (2026-11-07)

User request 2026-11-07: "start on the spec 29 gate". `tools/andromeda-test` is the approved reference for every page, text, size, color and the squiggle; the real setup reuses its code and differs only where this section says. Decisions below marked (Claude) were made overnight while the user slept; they can be changed.

### Files

- `lib/compatibility.js`: the check page's rows, ported from `tools/andromeda-test/compatibility.js`. Imports **only** `gi://GLib` and `gi://Gio` (spec 79's `gdmRunning()` system-bus check). `runChecks({shellVersion, pretend})` takes the shell version as a string, so the shell passes `Config.PACKAGE_VERSION` and preferences pass theirs (`resource:///org/gnome/Shell/Extensions/js/misc/config.js`). It also exports `oceanSoundInstalled()` and `hardRequirementsMet(result)`. `pretend` comes from the environment variable `ANDROMEDA_PRETEND`, read only by the callers: a comma list of `requirements`, `ubuntu`, `other`, `atomic` (same meanings as the test's menu switches) and `no-gdm` (spec 79). Probes and `tools/nested.sh` use it; nothing else sets it.
- `setup/squiggle.js`, `setup/setupDialog.js`: moved from the test, renamed classes `andromeda-setup-*` (style classes too), with the changes below. The test extension keeps its own copies, untouched, so it stays a standalone reference.
- `setup/setupGate.js`: the notification, the top bar pill and opening the dialog (the test's `extension.js` logic), plus Restart now's real work.
- Stylesheet rules from `tools/andromeda-test/stylesheet.css` go into `stylesheet.css`, renamed to `.andromeda-setup-*`, still scoped and setting their own colors, since Andromeda's theme isn't running at first run.

### State (Claude)

Two schema keys, no preferences rows (they are state, like `magic-pointer-setup-done`):
- `setup-stage` (s, default `'new'`, choices `new`, `ready`, `finished`).
- `setup-choices` (s, default `''`): the choices as JSON, written on Later and on Restart now; `normalizeChoices` reads it.

**Existing installs** count as set up: on enable, if `setup-stage` has no user value (`get_user_value` is null) and any of `magic-pointer-setup-done`, `desks-saved-count`, `desks-saved-dynamic`, `tote-last-seen`, `drawer-web-suggestions-asked`, `charging-sound-theme-original`, `bold-text-original` has one, write `setup-stage='finished'` and carry on as today. Only running features write those, never preferences, so a user who opened preferences before setup still gets setup. This keeps the user's own session, which has all of them, unchanged.

### extension.js

1. **Stable imports only, at the top**: `gi://GLib`, `gi://Gio`, `gi://St`, the shell's `extension.js`, `main.js`, `extensionUtils.js`, `config.js`, and `./lib/compatibility.js`. `greeterCover.js`, `desksSettings.js`, the runtime modules and everything else become dynamic imports, made only after the check passes. The top-level `await loadRuntime()` becomes conditional on the check (and keeps skipping GDM); in user mode it also waits for nothing else, so DesktopStartup still patches in enable()'s synchronous stack. A failed dynamic import is caught and logged, and counts like a failed hard requirement for the notification, with body `Andromeda couldn't start. See the system log for details.`
2. **Compatibility gate, every enable, every mode.** If `hardRequirementsMet` is false, no feature, runtime module or greeter cover starts. In `user` mode only, one notification per shell run (module-level flag, as the test): source `Andromeda`, icon `computer-symbolic`, urgency HIGH, title `Andromeda is turned off`, body `Andromeda needs GNOME 50 or 51.`, `Andromeda needs these packages: <names>.`, or both sentences. No actions besides the default dismiss. disable() removes the source.
3. **Setup gate**, `user` and `unlock-dialog` modes only, never `gdm` (the greeter has no setup of its own: its copy only exists after a user's setup installed it). If `setup-stage` isn't `finished` after the migration above: no feature, runtime or cover starts; in `user` mode `SetupGate` starts (imported dynamically), in `unlock-dialog` nothing does, so the lock screen is stock. `changed::setup-stage` doesn't start features live: Andromeda turns on at the restart, as the card says.
4. **Magic Pointer blocked** where the check's Magic Pointer row isn't passing (Ubuntu or derivatives, or no WebKit-6.0): `_wantsFeature('magic-pointer')` is false whatever the key says. Compute the check once per enable.

### Setup gate and dialog differences from the test

- Notification, pill and dialog follow the test exactly, except: no right-click menu at all (no Reset test, no Pretend switches); the pill is removed when the stage becomes `finished`; there's no `Run setup again`.
- Pretend values come from `ANDROMEDA_PRETEND`.
- Choices start from `setup-choices` when it parses, else defaults. Later writes `setup-choices` and `setup-stage='ready'`.
- Rows whose key exists in the schema use the schema's default as the "default" (they match the test's table today; if they ever differ, the schema wins).
- Ubuntu/no WebKit: Magic Pointer switch off and insensitive, as in the test. Atomic: login look, boot animation and Ocean off and insensitive, as in the test. Not Fedora: boot animation off and insensitive.
- **Test finished is replaced** by the real end: there is no dry-run list page.

### Restart now (real)

Steps, in order, only those that apply. Turning on Andromeda is last, so a failure leaves Andromeda off with nothing half applied:

| Step text | Work | Weight |
|---|---|---|
| `Setting up the lock and login screens` (if Login screen look is on) | helper `install` | 2.5 s |
| `Installing the Ocean sound theme` (if pending) | helper `ocean-install` | 2 s |
| `Setting up the boot animation` (if on) | helper `plymouth-enable` | 4 s (the initramfs, about a minute) |
| `Turning on Andromeda` | write every choice to its key (`lock-screen-enabled` included; Ocean isn't a key), then `setup-stage='finished'` | 1.5 s |

**One password prompt** covers all helper steps: one `pkexec <extension dir>/gdm-install.sh setup [--login] [--ocean] [--plymouth] hide-volume=<b> clock-left=<b>` (`hide-volume` and `clock-left` from the user's current keys, as preferences pass them for `install`). With no helper step there's no prompt. Run it with `Gio.Subprocess` (stdout piped), read stdout line by line with `Gio.DataInputStream.read_line_async`, all under the dialog's `Gio.Cancellable`, which `destroy()` cancels.

**Helper `setup` action** (new, in `helper/andromeda-admin`, `gdm-install.sh` passes it through): runs `install`, then `ocean-install`, then `plymouth-enable`, each only if its flag is given, printing and flushing `STEP <login|ocean|plymouth>` before and `OK <name>` after each. On failure it prints `FAIL <name> <one-line message>` and exits non-zero. Rollback: if `plymouth-enable` fails (it already restores the previous theme) and this run installed the login copy that wasn't configured before, the login part is uninstalled again, so "Nothing else was changed" holds. **Ocean is not fatal** (Claude): its failure prints `WARN ocean <message>` and the run goes on; the theme isn't a requirement. `ocean-install` (also its own action) installs the `ocean-sound-theme` package with the first of `dnf install -y`, `pacman -S --noconfirm --needed`, `apt-get install -y` found, and does nothing if `/usr/share/sounds/ocean/stereo/desktop-logout.oga` exists. `setup` takes the same `--dest/--no-dconf/--no-greeter` test mode as the others, and in test mode `ocean-install` only records what it would run. Extend `tools/helper-test.sh` with: all three flags; plymouth failing after a fresh login install (login removed); plymouth failing with login already configured before (login kept); ocean failing (run succeeds, WARN line).

**Meter**: the same `Clutter.Timeline` squiggle, but progress follows the helper: each step owns a span of the bar in proportion to its weight. While a step runs, progress eases towards 90% of its span with a time constant of the weight (`span * 0.9 * (1 - exp(-t / weight))`), so the long initramfs creeps rather than stalling; on `OK` it moves to the span's end over 300 ms. `n of N` and the step text follow `STEP` lines. Only repaint, never relayout.

**Failure**: the board's **Couldn't finish** card. Title `Couldn't finish setup`, body `<What> couldn't be set up. Nothing else was changed, and your computer hasn't restarted.`, where What is `The login screen`, `The boot animation` or `Andromeda` (key writes failing), followed by the helper's message in 12 px secondary text. Buttons `Later` (save `ready`, close) and `Try again` (back to Restart). A canceled or failed password prompt (pkexec exit 126 or 127 before any `STEP` line) keeps the test's behavior: the red note on Restart.

**Restart**: after `Turning on Andromeda`, the meter holds 400 ms, then the computer restarts (Claude): `org.freedesktop.login1.Manager.Reboot(false)` on the system bus, async. If logind refuses (for example another user is signed in), fall back to `org.gnome.SessionManager.Reboot()` on the session bus, which shows GNOME's restart dialog. If both fail, close the dialog and show a notification `Restart to finish setting up Andromeda`, body `Andromeda turns on when you restart.`.

**Dry run**: when `ANDROMEDA_SETUP_DRY_RUN=1` is in the shell's environment (the probe and `tools/nested.sh --setup` set it), Restart now never runs pkexec, the helper or a reboot: each helper step is faked on a timer of its weight (`ANDROMEDA_SETUP_DRY_RUN_FAIL=login|ocean|plymouth` makes that one fail, for the Couldn't finish card), `Turning on Andromeda` writes the keys for real (they're the sandbox's keyfile), and the reboot is replaced by logging `Andromeda setup: dry run, would reboot` and closing the dialog. `console.log` each would-be command, so a probe can check them.

### Preferences

- While `setup-stage` isn't `finished`, the first page starts with an `Adw.Banner`-style group: `Andromeda turns on after setup. Use Set up Andromeda in the top bar.` Settings stay editable; setup's own choices overwrite those it covers at Restart now.
- Magic Pointer page: when the check's Magic Pointer row isn't passing, `Use Magic Pointer` is insensitive and off-looking with the row's subtitle (don't write the key).
- Boot animation row: insensitive with `Only available on Fedora` off Fedora, `Not available on atomic systems` on atomic. Login screen rows: insensitive with `Not available on atomic systems` on atomic.

### Testing

- `tools/probe/runprobe.sh` writes `setup-stage='finished'` to its keyfile, so every existing mode runs as today.
- `PROBE_MODE=setup` (new): keyfile without `setup-stage`, `ANDROMEDA_SETUP_DRY_RUN=1`. Checks: no feature starts and nothing is patched (taskbar, QS, dynamic color absent); notification and pill present; Recommended and Custom paths through every page; Later writes `ready` and the choices; Restart now runs the fake steps with `n of N`, writes the keys and `finished`, logs the would-be reboot; `ANDROMEDA_SETUP_DRY_RUN_FAIL=plymouth` shows Couldn't finish and leaves `ready`; `ANDROMEDA_PRETEND=requirements` shows the turned-off notification and starts nothing; `ANDROMEDA_PRETEND=ubuntu` with `setup-stage='finished'` starts everything except Magic Pointer; the migration (a state key set, no stage) starts features; disable() leaves no actor, source or notification. Shots of each page in light and dark under `PROBE_MODE=shots` too.
- `SESSION_MODE=gdm` with no `setup-stage`: the greeter still starts its features.
- `tools/nested.sh --setup`: keyfile `setup-stage='new'`, `ANDROMEDA_SETUP_DRY_RUN=1`, for the user to click through.

## Rev 3: setup installs what Andromeda uses (2026-11-13)

User request 2026-11-13: "Ocean sound theme should be installed by default", then, approving every proposal from the setup review: "Ideally our extension should install the packages during the installation process". Decisions marked (Claude) can be changed. Don't edit `lib/chargingSound.js` or `features/chargingSound.js` (another branch is changing them); only import from them.

### Packages step (replaces the Ocean step)

Setup installs the packages Andromeda's features use, in the same single password prompt as the login screen and boot animation.

| Id | Installed when | dnf | pacman | apt-get | Already there if |
|---|---|---|---|---|---|
| `ocean` | always (no switch) | `ocean-sound-theme` | `ocean-sound-theme` | `ocean-sound-theme` | `/usr/share/sounds/ocean/stereo/desktop-logout.oga` |
| `tesseract` | always (screen capture's text recognition) | `tesseract tesseract-langpack-eng` | `tesseract tesseract-data-eng` | `tesseract-ocr tesseract-ocr-eng` | `tesseract` in PATH |
| `sshfs` | Phone Link chosen and available | `fuse-sshfs` | `sshfs` | `sshfs` | `sshfs` in PATH |
| `chromium` | Glint chosen and available, no Chromium-family browser found (`findInstalledChromium()`), not Ubuntu or a derivative (its `chromium` is a Snap shim), and the new `Install Chromium for Glint` switch on | `chromium` | `chromium` | `chromium` | `findInstalledChromium()` |

- **Availability** (`lib/compatibility.js`, GLib only): `packagesAvailable` is true when not atomic and one of `dnf`, `pacman`, `apt-get` is in PATH; `packagesReason` is `Not available on atomic systems` or `No supported package manager`. The pending list is computed in the dialog (`_pendingPackages()`, ids in the table's order) from the choices and these checks; it's empty when packages aren't available.
- **Password**: a non-empty pending list counts as a system change, exactly as the Ocean install did (`_needsPassword()`, Restart's lock icon and small text).
- **Helper** (`helper/andromeda-admin`): `--ocean` and the `ocean-install` action are replaced by `--packages=<ids>` on `setup` and a `packages-install <ids>` action, ids comma-separated. The helper maps ids to the table's package names itself and **rejects any id not in its allowlist** (argparse error); no package name ever comes from the caller. It skips ids already present by the table's last column, then runs one transaction with the first of `dnf install -y`, `pacman -S --noconfirm --needed`, `apt-get install -y` (apt-get runs `apt-get update` first, its failure ignored). If the transaction fails, it retries each remaining id alone, so one missing package (for example `ocean-sound-theme` not in a distro's repos) doesn't stop the others. Protocol: `STEP packages` before; `OK packages` if everything is present afterwards, else `WARN packages <ids that failed>: <one-line message>`. **Never fatal**, as Ocean was. Order in `setup`: login, packages, plymouth. Test mode records the commands it would run in `<dest>-packages-command.json` (a list of argv lists), as `ocean-install` did.
- **Gate** (`setup/setupGate.js`): the step is `{name: 'packages', weight: 6000}` with text `Installing the Ocean sound theme` when the list is just `ocean`, else `Installing apps and sounds`. The stdout regex takes `packages` in place of `ocean`. Dry run logs `would run andromeda-admin packages-install <ids>`; `ANDROMEDA_SETUP_DRY_RUN_FAIL=packages` emits the WARN path (the run goes on), not the failed card.
- **Restart summary**: one row per pending id after the login and boot rows: `Ocean sound theme`, `Text recognition for screenshots`, `Phone file browsing (sshfs)`, `Chromium browser for Glint`.
- **System page note**: with lock and login both off but packages pending: `You'll still be asked for your password at Restart now, to install apps and sounds Andromeda uses. You can turn the others on later in preferences.`

### Ocean: selected, and a bundled copy

- **Selected for the user** (gap found 2026-11-13: only the greeter's dconf picked Ocean; the user session kept `freedesktop`, so only the logout sound was Ocean). In `Turning on Andromeda`, if an Ocean theme is present (system or the user copy below), work out the user's base theme: `theme-name` itself, or, when it is `andromeda` or a legacy wrapper (`inheritsTheme` from `lib/chargingSound.js`), the `charging-sound-theme-original` key. If `theme-name` has no user value, or the base is `''` or `freedesktop`, write `org.gnome.desktop.sound theme-name='ocean'`. A user who picked another theme keeps it. The charging-sound feature, when on, re-wraps `ocean` by itself on `changed::theme-name`, so nothing else is needed.
- **Bundled copy** for atomic systems, distros without the package, or a failed install: ship the upstream KDE Ocean theme in the extension as `sounds/ocean/` (`index.theme`, `stereo/*.oga`, and each `.license` file; about 2.4 MB). Copy it from `/usr/share/sounds/ocean` on this machine, which is the upstream REUSE tree, not an RPM. Add the licenses (CC0-1.0, BSD-2-Clause, CC-BY-SA-4.0) to `NOTICE.md` and the spec file's `License:`; make sure `meson.build`/`packaging/extension-files.py` install the directory. In `Turning on Andromeda`, when the system copy is still missing, copy the bundled theme to `~/.local/share/sounds/ocean` (skip if that directory exists) with a marker file `.andromeda-managed`, then select it as above. No password.
- `lib/compatibility.js`: `oceanSoundPath()` returns the first existing `sounds/ocean/stereo/desktop-logout.oga` under `GLib.get_user_data_dir()` then `GLib.get_system_data_dirs()`, or null. `lib/sessionExit.js` plays that instead of its hard-coded `/usr/share` path (computed lazily, as the duration is). The packages step's "already there" check stays system-only, because the greeter needs the system copy.
- **Uninstall** (`lib/` uninstall code, spec 28): remove `~/.local/share/sounds/ocean` only if it has the marker; if `theme-name` is then `ocean` and no system Ocean exists, reset `theme-name`.

### Look

Rows in order: `Wallpaper colors`; `Color strength` (Vivid / Regular / Muted, no Custom); `Themed icons`, `App icons take the wallpaper colors` (`themed-icons`, hidden while Wallpaper colors is off); `Circles behind app icons`; `Taskbar position` (`taskbar-position`: Bottom / Left / Right, an options row like Color strength); `Apps on the desktop`, `Apps, files and folders on the home screen` (`desktop-icons-enabled`); `Widgets`, `Clock, weather and more on the home screen` (`desktop-widgets-enabled`). Removed: `Shell color strength`, `App color strength`, the `custom` style, `Bold text` and the Ocean switch (`oceanSound` leaves the choices; `normalizeChoices` drops a saved `custom` style or `oceanSound` and uses defaults). Defaults come from the schema, as before.

### Tools

- `Phone Link`: when a conflict is found (below) the subtitle is `<GSConnect|KDE Connect> is running. Turn it off to use Phone Link`; the switch stays usable.
- `Install Chromium for Glint`, `Glint works best in Chromium. Downloads the browser at Restart` (choice `installChromium`, not a schema key, default on): directly after Glint, visible only while Glint is on and the `chromium` id would apply.
- `Pin to Stash in Files`, `Adds Pin to Stash and Unpin from Stash to the Files context menu` (choice `toteScripts`, not a schema key, default on): directly after Stash, visible only while Stash is on, `nautilus` is in PATH and nautilus-python is installed (spec 60 2E Rev 1: no Scripts fallback). `Turning on Andromeda` installs them with `lib/toteScripts.js` (same calls as the preferences row); failure there logs a warning and doesn't fail setup. Add to home screen is installed separately when desktop icons are on and nautilus-python is installed.

### Check page

- `Required packages`: hidden when the extension is a packaged install (`paths.json`, written by meson, exists in the extension directory) and nothing is missing.
- `Phone Link`: a conflict makes it `warn` with the Tools subtitle above. Detect it with `phoneConflict(owners, enabledExtensions)`; move that function and its constants out of `lib/phoneService.js` into a GLib-only module both can import, if importing `phoneService.js` from setup would pull in more. Owners come from one async `ListNames` on the session bus when the dialog opens; the check page re-renders when it answers, and `Check again` repeats it. No sync D-Bus calls.
- `Glint`: with no Chromium browser and the `chromium` id possible, subtitle `Setup can install Chromium for it` (state `ok`).

### Packaging

`packaging/andromeda.spec`: `webkitgtk6.0` moves from `Requires` to `Recommends`; add `Recommends: ocean-sound-theme fuse-sshfs`; keep `python3-openvino` (Glint vision) and `tesseract tesseract-langpack-eng` (screen capture) as Recommends.

### Testing

- `tools/helper-test.sh`: allowlist rejection; per-manager package names; already-present ids skipped; whole-transaction failure falling back to per-id with a WARN naming only the failed ids; `setup --login --packages=... --plymouth` protocol order; a packages failure never rolls back login or blocks plymouth.
- `tools/setup-test.js`: pending list for each combination (atomic, no manager, Ubuntu with no browser, Glint off, Phone off, everything present); step text for `ocean` alone vs more; Ocean selection rule (no user value, `freedesktop`, wrapped with original `freedesktop`, wrapped with original `oxygen` kept, other theme kept); bundled copy only when the system copy is missing, with marker; `normalizeChoices` dropping `custom` and `oceanSound`; Restart rows.
- Probe `PROBE_MODE=setup` steps updated for the new rows and the packages dry-run line (Claude runs it; probes are batched).


**2026-11-14 (spec 31 Rev 29):** the `nautilus-python` package and its `Computer view in Files` summary row are removed with the Computer view.

## Rev 4: Quick Share on, Phone Link opt-in, phone files (2026-11-18)
Spec 60 Phase 5A is the source: a `Quick Share` row first on Tools (default on), Phone Link after it
with the KDE Connect subtitle and **setup default off** (schema default unchanged), and `Show my
phone's files in Files` (`phone-files-enabled`) after it, visible only while Phone Link is on.
`sshfs` is pending only when Phone Link and the files row are both on.


## Rev 5: setup installs the Andromeda OS sound theme instead of Ocean (2026-11-19)
User, 2026-11-19: "because we have a new sound theme, reflect the sound theme changes during the initial
extension install". The Andromeda OS theme (26 sounds + 29
`.disabled` markers, `Inherits=freedesktop`, every sound synthesized by us) has been this desktop's
`theme-name` since 2026-11-18, but it was installed by hand (`install_theme.py`); the extension still
bundled, installed and selected KDE Ocean (Rev 3). This Rev replaces Ocean with Andromeda OS
everywhere setup, the login screen and uninstall touch it. Decisions are Claude's (user asleep, asked
for my recommendation); the user can change them.

### The bundled theme
- The extension bundles the built theme in `sounds/andromeda-os/`:
  `index.theme`, `stereo/*.oga`, `stereo/*.disabled` (libcanberra treats `<name>.disabled` as "play
  nothing", which keeps the freedesktop fallback silent for the 29 sounds the user removed). About
  0.6 MB. Licensing: our own work under the repo's GPL-3.0-or-later; add one REUSE sidecar
  `sounds/andromeda-os/index.theme.license` (`SPDX-FileCopyrightText: 2026 Andromeda contributors`,
  `SPDX-License-Identifier: GPL-3.0-or-later`) covering the directory, and a NOTICE.md row.
- **Ocean leaves the extension**: delete `sounds/ocean/`, its NOTICE.md row and license texts, and the
  Ocean licenses in `packaging/andromeda.spec` `License:`. `meson.build` / `packaging/extension-files.py`
  install `sounds/andromeda-os/` (with the `.disabled` files; check the extension-files allowlist accepts
  that suffix) in the extension directory, and the RPM/meson install also places a copy at
  `$datadir/sounds/andromeda-os` so the greeter and every user find it system-wide. The spec file drops
  `ocean-sound-theme` from `Recommends`.

### Setup (`setup/oceanTheme.js` → `setup/soundTheme.js`)
- `installBundledSoundTheme(path)`: as `installBundledOcean`, for `andromeda-os`: skip when a system copy
  exists (`/usr/share` or `/usr/local/share` `sounds/andromeda-os/index.theme`) or the user copy
  exists; else stage-copy `sounds/andromeda-os` (`index.theme`, the `.license`, `stereo/*.oga`,
  `stereo/*.disabled`, nothing else) to `~/.local/share/sounds/andromeda-os` with the
  `.andromeda-managed` marker, atomically (stage + move, cleanup on failure), as Rev 3.
- `selectSoundTheme(settings, sound)`: the base theme is worked out as Rev 3 (`theme-name`, or
  `charging-sound-theme-original` when it is the `andromeda` wrapper / a legacy wrapper). Write
  `theme-name='andromeda-os'` when `theme-name` has no user value or the base is `''`, `freedesktop`
  **or `ocean`** (Ocean was Andromeda's own default until this Rev, so an Andromeda-picked Ocean
  upgrades; this can't tell it from a user who chose Ocean themselves, accepted). Any other theme is the
  user's choice and stays.
- `Turning on Andromeda` calls `setupSoundTheme(path, settings)` where it called `setupOcean`; failure
  stays a warning (`Andromeda setup: sound theme: ...`), never fatal.
- **Packages step**: the `ocean` id is removed (helper allowlist, `_pendingPackages()`, step text,
  Restart rows, helper-test, setup-test). The step text is always `Installing apps and sounds` → since no
  sound package remains, rename it `Installing apps`; the Restart summary row for sounds goes away. The
  dialog's `Ocean sounds` "included" line becomes `Andromeda sounds`. `oceanSoundInstalled` is removed
  from setup.

### Login screen (`helper/andromeda-admin`)
- The greeter dconf block writes `theme-name='andromeda-os'` instead of `'ocean'`.
- `setup --login` (and `gdm-install.sh configure`, which uses the same helper path) also installs the
  theme system-wide when `/usr/share/sounds/andromeda-os/index.theme` is missing: copy the extension's
  `sounds/andromeda-os` to `/usr/local/share/sounds/andromeda-os` (root-owned 0755/0644, no symlinks
  followed, the same allowlist of names as the user copy, `.andromeda-managed` marker, `restorecon` when
  available), because the greeter can't read the user's home. If the greeter's data dirs on this
  distro don't include `/usr/local/share` (check `XDG_DATA_DIRS` defaults in gdm's session env; GLib's
  default is `/usr/local/share:/usr/share`), fall back to `/usr/share` on non-atomic systems only.
  Protocol: inside the existing `login` step, a failure is a `WARN`, not fatal (the greeter then plays
  its fallback).
- Uninstall's login-screen removal (spec 28) deletes the system copy only when it has the marker,
  and the dconf block goes with the rest of Andromeda's greeter keys.

### Running code that named Ocean
- `lib/compatibility.js`: `soundThemePath(name, roots)` generalizes `oceanSoundPath`;
  `andromedaSoundPath()` = first `sounds/andromeda-os/stereo/desktop-logout.oga` under the user then
  system data dirs. Keep `oceanSoundPath` only where legacy cleanup needs it.
- `lib/sessionExitSound.js`: the sign-out sound falls back to Andromeda OS's `desktop-logout`
  (installed copy, else the extension's bundled file) instead of Ocean's.
- `lib/soundThemeWrapper.js`: the parent mapping `freedesktop` → `ocean` becomes `freedesktop` →
  `andromeda-os` when an Andromeda OS copy exists (else unchanged).
- `lib/shellSounds.js`: the comment/alias logic that protected Ocean's alias applies to whatever base
  theme is selected; check it still works with `andromeda-os` (its own `.disabled` markers must win
  over the freedesktop fallback).
- `lib/uninstall.js`: new step `Bundled sound theme` removes `~/.local/share/sounds/andromeda-os` only
  with the marker, then resets `theme-name` if it is `andromeda-os` and no system copy exists. Keep
  `removeBundledOcean` for installs from before this Rev.

### Testing
- Unit: setup-test (selection rule incl. `ocean` → `andromeda-os`, other theme kept, bundled copy only
  when no system/user copy, `.disabled` copied, marker), uninstall-test, sound-theme-wrapper-test,
  session-exit-sound-test, screenshot-sound-test, sound-theme-test, helper-test.sh (greeter dconf
  value, system copy with marker, WARN on failure, no `ocean` id), package-test.sh (files installed,
  `.disabled` kept).
- Probe `PROBE_MODE=setup` dry run; `tools/probe/probe-ext/soundToggles.js` expectations that name
  Ocean.

### Rev 5 review notes

- Setup installs a marked per-user copy unless a package copy without `.andromeda-managed` is in
  `GLib.get_system_data_dirs()`. It preserves existing user copies and selects the theme only after
  finding a usable copy on the session search path. Uninstall removes marked user copies and resets
  the selection when no searchable copy remains.
- The helper reuses an existing `/usr/share` theme, including a package copy, or installs a marked
  copy there on a writable `/usr` without probing the greeter. On read-only `/usr` it uses
  `/usr/local/share` only if the greeter search path can be confirmed and emits a `WARN` otherwise.
- If Plymouth fails after an already configured login screen completes its login step, the helper
  restores its previous sound-theme dconf value and removes any system theme copy created by that
  run. The existing login setup stays configured.
- The atomic preview says that login screen, boot animation and package changes are off and that
  sounds still install per user, matching the Recommended choice.
- Delta review (2026-11-19, Claude's verdicts): selection now needs a usable user copy or an unmarked
  (package) system copy, else setup keeps the current theme and warns (fixed). Not changed: a GDM
  search path without `/usr/share` (GNOME Shell can't run without it), an admin editing greeter dconf
  during setup's Plymouth step (needs a helper-wide lock; rare), and read-only `/usr/share` before the
  fallback (greeter assets already need it; login-screen setup is unavailable on atomic systems).

## Rev 6: setup installs Quick Share Wi-Fi Direct (2026-11-20)
User, after running `sudo tools/install-wifi-direct.sh` by hand for spec 60 3C Rev 7: "We need to somehow add this
to the andromeda installer so that users don't have to know to run this command." Decision (user): a setup
checkbox, **on** by default, granted in the admin prompt setup already asks for. Spec 60 3C Rev 5–7 own the
Wi-Fi Direct design; this Rev only changes how its pieces get installed.

**What Wi-Fi Direct needs on a machine** (today only `tools/install-wifi-direct.sh` installs all of it):
1. root: `andromeda-wifi-direct`, `andromeda-wifi-direct-access`, `49-andromeda-wifi-direct.rules` in
   `/usr/libexec/andromeda` — already part of `andromeda-admin`'s bundle (`stage_bundle`);
2. root: the polkit policy (already in the bundle);
3. root: `/etc/NetworkManager/conf.d/50-andromeda-quickshare.conf` + `nmcli general reload conf` — **missing** from
   the bundle (meson installs the file for packaged installs);
4. root: the grant (`andromeda-wifi-direct-access grant` for the user) and the grant migration
   (`migrate-wifi-direct`);
5. user: `andromeda-wifi-direct-add.service` / `-del.service` in the user's systemd search path + daemon-reload —
   **missing** outside meson and the dev script.

**Changes**
1. **`andromeda-admin wifi-direct-install`** (new action, root, one transaction like the others): stage/refresh the
   bundle (as `install` does) so the Wi-Fi Direct helpers are current, install the NetworkManager drop-in (same
   bytes as `data/NetworkManager/50-andromeda-quickshare.conf`, mode 0644, root-owned; skip if a packaged copy with
   the same content exists), reload NetworkManager's configuration, run `migrate-wifi-direct`, and with
   `--grant` grant the invoking user (`PKEXEC_UID`, never an argument). Idempotent; on failure roll back what it
   wrote, like the other actions. `status --json` reports `wifiDirect: {helperVersion, dropIn, granted}`.
2. **Setup:** the Tools page's Quick Share row gets a child checkbox **Fast transfers without shared Wi-Fi**
   (subtitle "Lets this computer join the phone's own Wi-Fi for a moment. You can turn it off in Settings."),
   visible while Quick Share is on, **on** by default; hidden with a reason when the hardware/backend can't do it
   (no Wi-Fi device with AP/P2P support, NetworkManager backend not wpa_supplicant — reuse connectd's/the helper's
   checks via `status`). When checked, setup adds `--wifi-direct` to its single `andromeda-admin setup` call, which
   runs `wifi-direct-install --grant` inside the same transaction; step text "Setting up fast Quick Share", weight
   about 800. Failure of this step fails setup like the others (Check page shows it).
3. **User units without root:** connectd installs (or refreshes, by content) the two unit files into
   `$XDG_DATA_HOME/systemd/user/` at startup when the extension isn't a packaged install with units in the system
   path, and calls systemd's `Reload` over D-Bus once if it changed anything. Units are generated from
   `data/systemd/user/*.service` shipped with the extension (paths resolved to the installed helper). Nothing is
   written when the system copy (meson prefix) exists. Removed when the extension is uninstalled? Not possible from
   an extension; connectd removes them only when the Wi-Fi Direct grant is revoked and Quick Share is off.
4. **Preferences:**
   - **Allow…** (today `pkexec andromeda-wifi-direct-access grant`) runs `andromeda-admin wifi-direct-install
     --grant` when any piece is missing (fresh install that skipped setup, setup run before Rev 6), so it always works
     from a single prompt; otherwise keeps today's direct grant.
   - **Update…**: when the installed helper's `version` is lower than the version shipped with the extension, the
     Wi-Fi Direct row shows "Update needed to finish faster" with **Update…** → `wifi-direct-install` (no grant
     change). Until then Direct keeps working in the legacy order (spec 60 3C Rev 7 A6). Never prompts on its own.
5. **`tools/install-wifi-direct.sh`** becomes a thin developer wrapper: `sudo andromeda-admin wifi-direct-install
   --grant --source <checkout>` (plus the user units through connectd's logic or the same files), so there is one
   install path to maintain. `meson install` stays as is for packaged installs.
6. **Uninstall/revoke:** revoke (Preferences) keeps today's behavior; `andromeda-admin uninstall` (if present)
   removes the drop-in and reloads NetworkManager too.

**Tests:** package-test (staged `wifi-direct-install`, drop-in content/mode, idempotence, rollback on a failing
reload, grant only for `PKEXEC_UID`), admin-helper-test for the new action and `status --json`, setup gate tests for
the checkbox (default on, hidden reasons, `--wifi-direct` in argv only when checked and Quick Share on), prefs tests
for Allow…/Update… routing, connectd unit-file install test (writes once, reloads once, nothing when a system copy
exists). Real check (user): fresh `setup` run on a test account or `andromeda-admin wifi-direct-install --grant`
via Preferences on this machine, then a Pixel transfer.

### Rev 6 review decisions (Claude, 2026-11-20)

- A1. Setup keeps the system pieces and shows a Check-page warning if it cannot grant permission, and migrates the known older grant for the same user.
- A5. Allow and revoke use the root-owned access helper when installed pieces are current, and checkout elevation is reserved for first install or update.
- B2. Setup hides the checkbox when the bundle is missing and atomic or read-only /usr requires Andromeda's system package.
- B3. Setup and Preferences check the installed package helper's command support and ask for a package update when it lacks Wi-Fi Direct installation.

## Rev 7: no checkout code as root for fast Quick Share (2026-11-21, Mythos audit N1)
`mythos-audit/findings-1121-quickshare.md` N1 (high, H2 from 11-19 reopened): on a checkout install
(the extension folder is user-owned), `makeAdminArgv` sends `wifi-direct-install` and
`setup --wifi-direct` to `pkexec <extension>/gdm-install.sh` instead of the root-owned
`/usr/libexec/andromeda-admin`. Any process running as the user can edit that script or
`helper/andromeda-admin`, or raise the version `helper/andromeda-wifi-direct version` prints so that
Preferences offers **Update…**. Root then runs the edited file, and the same run installs the checkout's
`andromeda-wifi-direct` as the helper that the promptless grant runs.
- **Every** administrator call from the extension (Preferences Allow…/Update…, setup with or without
  `--wifi-direct`) uses the installed root-owned helper (`installedAdminArgv`). The
  `refreshCheckout` path that runs `<extension>/gdm-install.sh` under pkexec is removed.
- When no root-owned helper is installed yet, or the checkout ships a newer Wi-Fi Direct helper version
  than the installed one, the extension never raises a prompt for it. Preferences shows the row text "Update needed to
  finish faster" with the secondary line "Run `sudo tools/install-wifi-direct.sh` in the Andromeda folder"
  (a selectable label, no button). Setup leaves the Wi-Fi Direct step out and shows the same line on its Check page.
  - Packaged installs (meson, root-owned extension) are unchanged: the root-owned helper is current by definition.
- The installed helper's version is read from the installed helper only (`/usr/libexec/andromeda/andromeda-wifi-direct
  version`), never from the checkout copy, except to detect "checkout is newer" for the text above.
- `helper/andromeda-admin` `check_bundle_bootstrap`: remove the `wifi_direct` exemption, so pkexec can never
  bootstrap over an existing bundle. The first install of a missing bundle keeps today's rules.
- `tools/install-wifi-direct.sh` (run by the user with sudo, an explicit trust act) keeps working and is the only
  way a checkout's helper reaches root.
- Tests: admin-helper/prefs/setup gate tests are updated. They check:
  - argv is the installed entry point for every action on a checkout install;
  - nothing ever runs `gdm-install.sh` under pkexec from the extension;
  - the "Run sudo …" text when the checkout is newer or no helper is installed;
  - `check_bundle_bootstrap` refuses `wifi_direct` bootstrap over an existing bundle;
  - package-wifi-direct-test still passes.
- Real check: none needed beyond the user's normal logout. This machine already has the root-owned helper (11-20),
  so Allow… and the transfers keep working.
- **Review round 1 (Codex review of 5c4a8708, 2026-11-21):**
  - **Read-only `/usr`** (atomic systems): when the bundle needs installing and `bundleInstallable` is false, show the
    system-package message (Rev 6 B2), not the sudo line. This holds with or without an installed helper to query.
  - **Fresh checkout without a helper:**
    - Setup doesn't list packages it can't install in the Restart summary.
    - It doesn't show the password notice.
    - The Chromium install option is hidden.
    - The Check page shows "Run sudo ./gdm-install.sh in the extension folder to install the administrator helper"
      before Restart.
    - The existing warning stays, for a helper that disappears after the check.
  - **Manual installer with an older packaged access helper:** `andromeda-admin` resolves and validates `SUDO_UID`
    itself on the explicit sudo path, instead of passing it to the access helper's `requesting_uid()`, which takes no
    argument in older packages. `PKEXEC_UID` lookup for the graphical path is unchanged.
- **Scope narrowed (Rev 7 review round 2; fable-solver decision, Claude, 2026-11-21).** The "every administrator call
  needs an installed helper" rule bought no security: with no helper, `sudo ./gdm-install.sh` runs the same
  user-writable checkout as root as the pkexec bootstrap does, and H2 / spec 09 Rev 2 accepted that first install as a
  trust act. It also broke fresh-checkout setup (review round 2, findings 1, 4 and 5). The rule is now: **once any
  root-owned Andromeda piece exists under `/usr/libexec`, no prompt the extension raises runs checkout code. When
  nothing exists, the spec 09 Rev 2 fix C first-install bootstrap is unchanged.**
  1. **One argv builder** (`lib/adminHelper.js`):
     - a resolved helper → the installed entry point with `--source`;
     - nothing installed (no bundle dir, no entry point, no marker, no packaged hint) → `pkexec <ext>/gdm-install.sh`,
       for every action, as before Rev 7;
     - anything else → the existing "damaged" `AdminHelperError`.
  2. **The legacy Wi-Fi-only bundle** (the three Wi-Fi Direct files, no admin entry point) counts as installed and
     never leads to a checkout argv:
     - Allow uses the access helper when the pieces are current, otherwise shows the `sudo tools/install-wifi-direct.sh` line;
     - the builder is called without the legacy flag; `wifiDirectStatus` may keep it to tell the states apart.
  3. **Helper exists:**
     - status comes from the installed helper only;
     - the checkout version is read only to choose the text;
     - checkout newer, or Wi-Fi Direct pieces missing → "Update needed to finish faster" plus the sudo line, no button;
     - setup leaves the step out;
     - no Update button, no `updateWifiDirect`.
  4. **Nothing installed:**
     - `wifiDirectStatus` reads the checkout helper's `status --json` as the user, unprivileged;
     - an installable bundle means no reason, so setup offers the step;
     - read-only `/usr` → "Needs Andromeda's system package";
     - Preferences Allow bootstraps through the checkout.
  5. **Kept from the Rev 7 commits:**
     - the `check_bundle_bootstrap` exemption removal;
     - `tools/install-wifi-direct.sh` without the `PKEXEC_UID` spoof;
     - `wifi_direct_sudo_uid` in `andromeda-admin`;
     - the `WIFI_DIRECT_REPAIR` text;
     - the read-only `/usr` message;
     - the `SUDO_UID` fix.
  6. **Removed:**
     - `ADMIN_HELPER_REQUIRED`, `adminMissing` / `_adminMissing` and every gate on them;
     - the "Administrator helper" Check row;
     - `adminStatusArgv`;
     - the dry-run argv special case in `setupGate.js`.

     These files return to master (d88d8719) except for the Wi-Fi Direct edits: `setup/setupDialog.js` (drop only
     `_wifiDirectRefresh`), `setup/setupGate.js`, `lib/uninstall.js`, `tools/uninstall-test.js`,
     `tools/gdm-prefs-test.js`, `tools/settings-index-test.js`, `tools/setup-test.js`, and the three non-Wi-Fi call
     sites in `prefsPages.js`.
     `helper/andromeda-wifi-direct-access` goes back to master byte for byte (the unused `requesting_uid(caller=None)`
     parameter goes, so that root-owned file's hash doesn't change); adjust `tools/helper-test.sh`.
  7. **Still needed, small:**
     - Preferences offers a new grant only after a successful status check; otherwise it shows the reason and keeps
       Revoke (review round 2, finding 2).
     - The unprivileged status and version probes get a ~5 s deadline and `force_exit` on cancel. pkexec runs never
       get this (review round 2, finding 3).
  8. **Tests:**
     - helper present → the installed entry point for every action, including the legacy Wi-Fi-only state (throws or
       shows the manual line, never names `gdm-install.sh`);
     - nothing installed → `pkexec <ext>/gdm-install.sh` for `setup --login --wifi-direct` and for
       `wifi-direct-install --grant`;
     - `tools/helper-test.sh`: with `PKEXEC_UID` set and an empty destination, `setup --wifi-direct` and
       `wifi-direct-install --grant` succeed and create the bundle;
     - run admin-helper, setup, phone-prefs, gdm-prefs, uninstall, settings-index, `helper-test.sh` and
       `package-test.sh -Dconnect=disabled`.
- **Review round 3 (Codex review of 59165d9c, Claude 2026-11-21).** None of the five findings reopens N1: every path
  runs the installed root-owned helper or the first-install bootstrap.
  - Fix now:
    - (1) Fresh checkout on writable `/usr`: keep the helper's hardware/backend reason (no NetworkManager, no capable
      Wi-Fi device) and leave the step out when one is present, as at base.
    - (2) An installed bundle with `dropIn: false` counts as incomplete: show the manual sudo line and offer no
      graphical Allow. Revoke stays.
    - (3) A checkout `version` probe that exists but times out or prints garbage is an error: show the reason and
      offer no new grant. Revoke stays.
  - Deferred (morning list):
    - (4) A process group for the unprivileged probes, so a hung Plymouth child dies with the probe.
    - (5) Repair text for a checkout-installed helper from before Rev 6 that returns no `wifiDirect` field.

## Rev 8: one page per choice, and Andromeda turns on without a restart (2026-11-21)

User request 2026-11-21: "I'd like the setup to be more simplified, instead of offering a customized setup, we should
default to recommended, but then have slides like the Googlebook OOBE where we dedicate a whole page for a feature
(i.e. magic pointer, nearby share, etc, specifically things that should be opt in opt out. None of the core andromeda
features should be given a choice, they should be installed by default, including sound." The user then agreed to
nine UX additions (accessibility on Welcome, a Glint try-it, internet and power checks, a failure report, phone
pairing with a QR code, Quick Share visibility, a Light/Dark/Auto page, progress dots, and turning on without a
forced restart). Their concern about the last one: "I originally thought rebooting is good because some require
admin and andromeda changes a ton of things under the hood." Answer, checked in the code: polkit rules and packages
work at once, GDM reads its copy the next time the greeter starts, Plymouth at the next boot, so a restart only shows
those two; it isn't needed for them to be right. The Restart now button stays on Done for that.

**Board:** whiteboard "Andromeda Setup" (https://claude.ai/artifact/Dp1jYmyx7mFyrQCagrHAba): three walkthrough
embeds, a live still of every page and a restart study. Its strings are the strings below.

**Superseded:** the Choose page and its Recommended/Custom cards, the Look, Tools, System and Restart pages, the
`custom` choice, the page counters, Rev 4's Phone Link setup default of off, and the reboot at the end of Applying.
Everything else in Revs 2-7 stands: the gate, the hard requirements and the check rows, the Ubuntu/atomic/non-Fedora
rules, the one pkexec call and its STEP protocol (with the change in "The helper" below), the sound theme, the
squiggle meter and Rev 7's no-checkout-code-as-root.

### Decisions (user 2026-11-21)
- Opt pages, each with No thanks / Turn on: Glint, Quick Share, Phone Link, Web suggestions. Defaults: all on except
  Web suggestions. Wi-Fi Direct and LocalSend ride along with Quick Share and have no page.
- Core, never asked: the desktop (taskbar, drawer, desks, menus, Quick Settings), lock screen look, login screen look,
  boot animation, sounds, the Andromeda cursor theme (spec 80), clipboard history, Stash, Drop-in, the Files
  integration, and the packages those need. Where one can't install here (Ubuntu, atomic, not Fedora, no Plymouth),
  it's skipped and Ready says so.
- Done: Done is the primary button, Restart now secondary. Battery: a warning only, never a block. Look: previews
  live, and the pick stays if setup is quit. Quick Share visibility default: Hidden.
- A failed phone pairing plays `quick-share-failed`, the same sound as a failed Quick Share transfer.
- Look/Tools keys the old pages set (wallpaper colors, color strength, themed icons, icon circles, taskbar position,
  desktop icons, widgets, launcher icon, Drop-in, clipboard, Stash) keep their schema defaults and stay in
  preferences. Setup no longer writes them, except `bold-text-enabled` from the accessibility sheet.

### Pages, in order
| # | Page | Shown when | Dot |
|---|---|---|---|
| 1 | Welcome | always | yes |
| 2 | Check | a hard requirement fails, or any row isn't green (Revs 1-7 rows, plus power below) | no |
| 3 | Glint | Glint isn't locked by its check row (Rev 1 Ubuntu rule, no engine) | yes |
| 4 | Quick Share | always (the connect daemon is required by spec 80; if `phoneLinkStatus` reports the daemon missing, skip) | yes |
| 5 | Phone Link | the connect daemon is available (`phoneLinkStatus`) | yes |
| 6 | Web suggestions | always | yes |
| 7 | Look | always | yes |
| 8 | Ready | always | no |
| 9 | Applying | after Turn on Andromeda | no |
| 10 | Connect your phone | Phone Link is on and the daemon answers after turn-on | no |
| 11 | Done | always last | no |

A skipped page counts as its default for an available feature and off for a locked one. Back skips hidden pages too.
A `ready` resume opens on Ready (or Check if a hard requirement now fails), as today.

### The card
Today's card is a fixed 480x440 content box (`stylesheet.css` ~4371). Rev 8:
- Content box 720 wide, `min-height` 480, growing with its labels' preferred sizes (never a constant, so Large Text
  grows it), up to the primary monitor's work area minus 48 on each side. Beyond that the page body scrolls in an
  `St.ScrollView` (Rev 1's scrollbar rules) and the button bar stays put. Below 816 logical px of work-area width,
  the illustration column hides. Check at scales 1, 1.667 and 2, with Large Text (AGENTS.md).
- Layout of a feature page: a text column (44 px icon circle, title 30/38 weight 450, body 15, note 12.5 in the
  secondary color) and, 32 to its right, a 290x290 illustration with radius 24. Button bar at the bottom: Back as a
  text button on the left, a spacer, then the secondary and primary buttons (pill, 40 tall). Initial key focus is the
  button that matches the page's default (Turn on, except No thanks on Web suggestions).
- **Progress dots** at the top right of Welcome and the choice pages: 6 px dots, 6 apart, the current one a 16x6 pill
  in the accent. The count is fixed when the dialog opens (Welcome plus the choice pages that will show). The dot row
  has the accessible name `Step <n> of <m>` and a persistent Atk state (AGENTS.md).
- The card follows `color-scheme` live (today it's chosen once, `setupDialog.js` ~269): add or remove
  `andromeda-setup-dark` on `St.Settings` `notify::color-scheme`. Defer the restyle to an idle (AGENTS.md).

### Welcome and Accessibility
Welcome: title `Welcome to Andromeda`, body `A Googlebook-style desktop for GNOME. Setup takes a couple of minutes,
and you can keep working when it's done.` Buttons: `Accessibility` (left, with
`preferences-desktop-accessibility-symbolic`), `Not now`, `Get started`. Illustration: the galaxy (three dashed
orbits turning, a soft center glow).

Accessibility opens a sheet that slides up over the bottom of the card (300 ms, emphasized decelerate), title
`Accessibility` and a `Done` button, with three switch rows. Each applies at once and stays if setup is quit:
- `Large Text`, `Bigger text everywhere, starting now`: `org.gnome.desktop.interface text-scaling-factor` 1.25 on;
  reset the key off. If the value was already not 1.0 when setup opened, the switch starts on and off resets it.
- `Bold text`, `Heavier text, easier to read`: writes `bold-text-enabled` now. The card goes bold with a style class
  at once; the rest of the shell follows at turn-on, when the runtime's bold-text feature starts.
- `Reduce motion`, `Fewer animations`: `org.gnome.desktop.interface enable-animations` false. The card then has no
  page slides, the sheet appears without sliding, and every illustration shows its still frame.
Escape closes the sheet first, then the dialog.

Rev 8a (2026-11-22, spec 37 Rev 3): Welcome also shows a `Beta` pill right of its icon circle.

### Check
Rev 1-7 rows, shown only as the table says. New row:
- **Power**, from UPower's display device: on battery, caution `Running on battery, <n>%`, `Plug in your computer.
  Setup takes about a minute.` Plugged in or no battery: no row. Never blocks.
Buttons: Back, Check again, and Next (`Continue anyway` while there's a caution). A red row keeps Next insensitive.

### Glint
Title `Glint`. Body `Wiggle the pointer over anything on screen to ask an assistant about it, or act on text, links
and images.` Note `What you point at is sent to the assistant you pick, under your account there.`, plus ` Setup
installs Chromium if you need it.` when Chromium will be installed (Rev 3 rule). Key `magic-pointer-enabled`;
`installChromium` follows Glint (no separate choice).

Illustration, a 5 s loop: a browser window with text lines and a picture; the pointer comes in, wiggles over one word
(five reversals), a ring in the accent at 18% fill grows around it with a small sparkle, the word highlights, three
chips (`Explain`, `Translate`, `Ask`) slide up under the window, the pointer taps `Explain`, everything fades and it
starts again.

**Try it.** A hint under the art, `Wiggle your pointer here to try it`. Motion events on the illustration only (it's
reactive; no polling, AGENTS.md): five x-direction reversals within 700 ms switch it to the "you" state for 3.5 s
(the drawn pointer hides, the ring follows the real pointer, the highlight and chips show). The hint is also a
button (`Show me` for keyboard and screen-reader users) that plays the "you" state centered. No network, and nothing
from `magicPointer.js` (the runtime isn't loaded).

### Quick Share
Title `Quick Share`. Body `Send files to and from nearby Android phones, computers and iPhones (with LocalSend). Uses
Bluetooth and Wi-Fi.` Under it, caption `WHO CAN SEE THIS COMPUTER` and two radio rows: `Hidden`, `Asks you when
someone nearby shares` (default), and `Everyone nearby`. Key `quick-share-enabled`; the visibility is saved in
`setup-choices` as `quickShareVisibility` (`hidden` or `everyone`) and applied after turn-on with
`lib/quickShareService.js` `setVisibility` (the daemon's `quick_share_visibility`; no GSettings key). Wi-Fi Direct
is installed with Quick Share whenever its probe says it can be (Rev 6), and is otherwise skipped silently; a failed
install shows on Done.

Illustration, a 4.2 s loop: a laptop on the left and a phone on the right, side by side and not overlapping. Two soft
rings pulse from the phone, a photo card leaves the phone and arcs over to land in the middle of the laptop screen,
then a received card with a green check slides in on the laptop screen. Nothing leaves the laptop's screen.

### Phone Link
Title `Phone Link`. Body `See your Android phone's battery, notifications and files from the taskbar.` Note `Scan the
code to get the KDE Connect app while setup finishes. You'll pair at the end.`; when KDE Connect or GSConnect runs
(Rev 4 `phoneConflict`), the note is the existing conflict text instead. Keys `phone-enabled` and, with it,
`phone-files-enabled` (on; `sshfs` joins the packages as in Rev 3).

Illustration: a QR code on a white plate above a small laptop with a dashed link. The QR encodes
`https://kdeconnect.kde.org/download.html` (checked 2026-11-21: decodes with zxing, the page answers 200). It's a
fixed matrix, version 3 (29x29), error correction M, generated with segno 1.6.6; keep it as a constant with that
note, rows top to bottom, 841 bits big-endian in hex (padded to 844 bits):
`feb22bfc1632906ea70ebb74fb95dbaf032ec1394107faaaafe00cd2009ff3d4bc4ab88da7f26889f3b5eb956698b0f079d1feedbd46ac3062353b9a39474e4985b4e3e673dabd27cdfacdff00679c63fbd56b105baf11bab49fd5d77f206e9c556f04de0edfea19900`
Draw it with Cairo rectangles on a 4-module quiet zone, each module a whole number of physical pixels so it stays
sharp at 1.667. Test: the matrix's three finder patterns, both timing patterns and its format bits (ECC M) check out.

### Web suggestions
Title `Web suggestions in search`. Body `Get suggestions from your search engine as you type in the app drawer.` Note
`What you type is sent to your search engine. Apps and files are always searched on this computer.` Key
`drawer-web-suggestions`, default off. Illustration: a search field typing `weather`, then three suggestions fade in.

### Look
Title `Choose a look`, body `Auto switches to dark at sunset and back at sunrise.` Three selectable tiles (radio
role), each a small desktop preview and a label: `Light`, `Dark`, `Auto` (default). Picking one previews live:
Light writes `dark-theme-schedule` `none` and `color-scheme` `prefer-light`; Dark `none` and `prefer-dark`; Auto
`sunset` and puts `color-scheme` back to its value when setup opened (the runtime's dark-theme feature takes over at
turn-on). The card restyles with it (see The card).

### Ready
Title `Ready to turn on`, body `Change anything later in Andromeda's settings.` Two columns:
- `ALWAYS INSTALLED`, check rows: `Andromeda desktop`, `Lock and login screens`, `Boot animation`, `Sounds and
  cursors`. An item that can't install here is left out, and a line under the columns says `Not available on this
  computer: <items>` with the check page's reason.
- `YOUR CHOICES · TAP TO CHANGE`: Glint, Quick Share (`On · Hidden` / `On · Everyone`), Phone Link (when shown), Web
  suggestions and Look, each with its value. Tapping a row opens that page; going on from there returns through the
  pages to Ready.
Note: `You'll enter your password once, to set up the login screen, boot animation and the apps Andromeda needs.
Nothing restarts.` When Wi-Fi Direct is a pending step, the note reads `You'll enter your password once to set up
Andromeda and grant Swoop Share Wi-Fi Direct access. Nothing restarts.` Plus, when they apply:
`Connect to the internet to install <packages>.` (packages pending and
`Gio.NetworkMonitor` reports no full connectivity) and the battery caution text. Neither blocks. Buttons: Back,
`Later` (saves `ready`, as today), and `Turn on Andromeda` with the lock icon while a password will be asked.

### Applying, and turning on in place
Title `Setting up Andromeda`, body `This takes about a minute. Andromeda turns on by itself when it's done.` The meter
and `n of N` as before. Steps, only those that apply: `Installing <apps>` (packages), `Setting up the login screen`,
`Setting up Quick Share` (Wi-Fi Direct), `Setting up the boot animation`, `Installing sounds and cursors`, and last
`Turning on Andromeda`.

**Turning on** replaces the reboot (Fable review, checked in the code):
- After the helper and `_writeChoices`, from an idle (never inside a dialog map or unmap), start the runtime through
  the path `extension.js` already takes when the stage is `finished` and `runtime` is null (~189-214: `loadRuntime()`
  then `_enableFeatures()`), then `await extension.featureReady()` with a 20 s timeout. The meter's last step follows
  it. Startup-only code is already inert mid-session (`extension.js` ~293 `StartupChrome`, `desktopStartup.js` ~16,
  `greeterCover.js` ~159).
- The gate and the dialog must outlive the start: don't go through `disable()`/`enable()` (`SetupGate.destroy()` kills
  the dialog, `setupGate.js` ~567). At turn-on, drop the gate's session-mode `updated` handler (`extension.js` ~180);
  destroy the gate when Done closes.
- A start failure must not reach `_runtimeFailure` while the card is up (it calls `disable()`, `extension.js` ~243):
  catch it, and Done reads `Andromeda couldn't turn on`, `Restart to finish setting up.`, with `Restart now` primary.
  The stage is already `finished`, so the next login takes the normal path.
- Cursor theme: when `/usr/share/icons/Andromeda/cursor.theme` exists, save the current
  `org.gnome.desktop.interface cursor-theme` into a new key `cursor-theme-original` (s, default '', no row, like
  `charging-sound-theme-original`) and set `Andromeda`. Uninstall puts the original back when the value is still
  `Andromeda`.
- Files: run `nautilus -q` only when Files has no open window (`Shell.AppSystem` app `org.gnome.Nautilus`, zero
  windows); otherwise Done adds the note `Close and reopen Files to see Andromeda's additions.`
- If the first frames after turn-on show trouble under the open modal (CRITICALs, a stuck grab), the fallback is to
  hide the card but keep the lightbox during the start, then show it again for the next page. Probe this first.

**What's fatal.** Only locked settings (Rev 2 check, before any work) and a runtime start failure. Everything else is
a report item on Done and Andromeda still turns on: a failed helper step, a WARN, and a dismissed or wrong password
(then every admin step is reported as not done, with one Try again).

### The helper
`andromeda-admin setup` runs its steps independently: a Plymouth failure no longer rolls back the login install
(`helper/andromeda-admin` ~1415), and a FAIL in one step doesn't stop the next. Each step still prints `STEP`, then
`OK`, `WARN` or `FAIL <step> <detail>`; the helper exits 0 once every requested step has reported, and non-zero only
for a usage or protocol error. The gate maps FAIL lines to report items instead of failing setup. Steps' argument
shapes don't change. `tools/admin-helper-test.js` and `tools/helper-test.sh` cover the new rules.

### Connect your phone
After turn-on, when Phone Link is on and the daemon answers. Title `Connect your phone`, body `Open KDE Connect on your
phone and tap <this computer's name>. Your phone and computer need to be on the same Wi-Fi.` A list of reachable,
unpaired devices from `lib/phoneDevices.js`; tapping one calls `pair(id, onFailure)` and the row reads `Tap Pair on
your phone`, then `Connected` with a green check when it's paired. No answer in 30 s, a refusal or an error: the row
reads `Couldn't pair` with `Try again`, and setup plays `quick-share-failed` through the same player and gates as
`features/quickShare.js` `_playSound` (~430). With no device after 20 s, a hint: `Make sure KDE Connect is open on
your phone and it's on the same Wi-Fi.` (no sound). Buttons `Skip` and `Next` (sensitive once paired). It never
blocks Done.

8d review fixes:
- A request from the phone (`pairing.state === 'incoming'`, the flow the body describes) shows on its row as
  `Wants to pair · Key 1a2b 3c4d` (the last 8 hex digits split 4+4, as `features/phone/panel.js`) with inline
  `Reject` and `Accept` buttons instead of sending a new request; `Accept` calls `acceptPair(id, key)` and the row
  then reads `Tap Pair on your phone` until paired, `Reject` calls `cancelPair(id)` and returns the row to idle with no
  sound. A request the phone withdraws before Accept also returns to idle with no sound; one that fails after Accept is
  `Couldn't pair` with the sound.
- The 30 s timeout calls `cancelPair(id)` before showing `Couldn't pair`, so the phone's prompt goes away.
- A row whose device is no longer reachable is removed, failed or not; the hint depends on there being no reachable
  unpaired device, and `Try again` shows only on a reachable device.
- On a rerun the page shows when Phone Link stays on, the daemon answers and no phone is paired (not only when Phone
  Link was just turned on).
- Closing the dialog (Escape, Skip, Next, Done) clears the page's signals and timers when closing starts, not at
  destroy, so nothing updates or sounds during the fade.

Known limits (accepted 11-21, after three review rounds): the daemon expires every pending pair request after 30 s
(`connect/daemon/src/pairing.rs` deadline; the controller tick sends `pair:false` and republishes), which is the
backstop for each of these.
- `RejectPair` is unqualified, so a timeout or Skip in the same D-Bus round trip as the phone replacing its request
  declines the newer one; the user taps again.
- A Skip before the first `PairState` publish of a tapped request doesn't cancel it; the phone's prompt lasts until
  expiry.
- A failed `RejectPair` keeps an outgoing request masked by `cancelledKey` until expiry (shared with Phone Link).
Follow-ups: F1 (JS) `cancelPair` clears its `cancelledKey` and refreshes on failure; F2 (daemon, with the next connectd
rebuild) `RejectPair(expected_key)` mirroring `AcceptPair`, and `RequestPair` returns the key so `PhoneDevices` can
finish a cancel asked for before the reply.

#### Rev 8e (2026-11-23): pairing follow-ups F1 and F2
User 11-23: "setup followup is unknown, work on this." The three known limits above are removed with the Rev 8e daemon.
The old daemon's limits apply until `tools/install-connect.sh` installs the Rev 8e daemon.
- **Daemon (F2).** `RequestPair` returns `(s)`, the verification key of the request it just sent (the same value
  `VerificationKey` publishes next). New method `RejectPairKey(s expected_key)` (same caller check as `RejectPair`):
  it rejects only while the pending request's key equals `expected_key`; otherwise it fails with
  `request changed` and leaves the newer request alone. `RejectPair()` stays, unchanged, for older callers.
- **JS (`lib/phoneDevices.js`, shared by setup and the Phone Link panel).** `pair()` keeps the key `RequestPair`
  returns. `cancelPair()` uses `RejectPairKey(key)` with the known key (the request's key from `pair()`, or the cached
  `VerificationKey` for an incoming or older request); a cancel asked for before `RequestPair` replies is remembered
  and sent with the returned key as soon as the reply arrives. Against an older daemon (`UnknownMethod`, or `RequestPair`
  returning `()`), it falls back to today's `RejectPair()` (F1 still applies).
- **F1.** When the reject call fails, `cancelPair()` clears its `cancelledKey` and republishes the device, so the
  outgoing progress row comes back instead of staying masked until expiry. `request changed` counts as a failure
  for this (the newer request stays visible). `onFailure` still runs.
- The 30 s daemon expiry stays as the backstop. Setup's Connect-your-phone page and the Phone Link panel keep
  their current texts and sounds; no UI change.
- Tests: daemon unit tests (key returned, matching key rejects, stale key refused and leaves the request,
  no pending request); `tools/phone-devices-test.js` (cancel before reply, stale key, failure clears the mask,
  old-daemon fallback); `tools/connect-callers-test.py` covers `RejectPairKey` like `RejectPair`.

##### Review fixes

- An empty key makes cancellation succeed without a D-Bus call when idle and use legacy `RejectPair()` while a request is pending.
- A deferred cancel is dropped successfully if its request ended or a newer `pair()` call replaced it before the reply.
- Reject in setup and the Phone Link panel sends the key displayed when the action was rendered.
- Outgoing KDE Connect timestamps advance per device with `max(now, last + 1)`, including across reconnects, using the existing wire field. If `last + 1` is more than 60 s ahead, the timestamp resets to `now`.
- Setup and the Phone Link panel keep Reject and Accept insensitive until the key arrives, and the daemon publishes state and key changes in one `PropertiesChanged` signal.
- A deferred cancel survives a late idle update from the previous request. A `PairState` update can mark the new request ended only after it has been announced as `outgoing`.
- Phone Link Cancel uses the device ID and key from the rendered action. With an empty key, it cancels only if that device has no incoming request. It clears only that device's pending progress.

Known limit: a request the phone sends with the same timestamp as the outgoing request it just declined has the same key, so a cancel still in flight for the outgoing one declines it; the phone user taps again (30 s expiry is the backstop).
Known limit: if request A's first `outgoing` and its `idle` updates both reach the Shell only after the user retried (B) and cancelled B before B's reply, B can be taken for ended and its queued cancel dropped; the phone prompt then lasts until the 30 s expiry.
Known limit: if the phone drops and reconnects before the panel refreshes during an outgoing request, the panel keeps 'Waiting for your phone' until Cancel.

### Done
Title `Andromeda is on`. Body `Everything is set up and running.` plus ` Restart when you're ready to see the new login
screen and boot animation.` when either was installed this run. Report rows, one per item that didn't finish, e.g.
`Chromium wasn't installed` / `No internet connection` with `Try again` (re-runs the one pkexec call with only the
failed helper steps, back through Applying without the turn-on step). Features that failed to start (from the
`featureReady()` rejection) get one row without Try again: `Some parts didn't start: <names>`, `Restart to try again`.
Buttons `Restart now` (secondary; logind reboot as Rev 2) and `Done` (primary, initial focus), which closes the card
onto the running desktop. For later retries the existing preference rows (login screen, boot animation, Wi-Fi Direct
access) already exist; no new rows.

### Run setup again
A row in the Uninstall group of preferences (`prefsPages.js` ~1001): `Run setup again`, `Choose Glint, Quick Share,
Phone Link, web suggestions and the look again`, button `Run setup…`. It sets a new key `setup-rerun-requested` (b,
default false, no row; an action, not a toggle). The running extension (user mode) watches it, resets it to false and
opens the dialog in rerun mode: choices start from the current settings, Applying runs only the admin steps not done
yet (helper `status`), there's no turn-on step, and Done reads `Your changes are saved.`

### State
`setup-choices` becomes `{glint, quickShare, quickShareVisibility, phone, webSuggestions, look}` plus the derived
`wifiDirect`, `installChromium`, `phoneFiles` and `toteScripts`. `normalizeChoices` reads old saves: a `custom` flag
and the old Look/Tools keys are ignored, and anything missing takes the defaults above.

### Illustrations
Each one is a pure Cairo drawing function of `(cr, width, height, t)` in a new `setup/illustrations.js`, like
`squiggle.js`, so they render to PNG without a shell. A `St.DrawingArea` per page repaints from a `Clutter.Timeline`
(actor set to the drawing area) only while its page is showing, and stops otherwise. Never relayout from it. Sizes are
logical and multiplied by the theme context's `scale_factor`; positions are rounded to whole pixels. Reduce motion
(or `enable-animations` false) shows each one's still frame: the Glint chips and highlight showing, the Quick Share
photo landed, the search suggestions shown.

### Phases, one commit each
- **8a** Flow and state: pages, the card, dots, Welcome and the accessibility sheet, Check's power row, the four
  choice pages with plain illustration placeholders, Look, Ready, `setup-choices`, Run setup again. Still reboots at
  the end, as today.
- **8b** Turning on in place, the helper's independent steps, Done with the report and Try again, the cursor theme and
  `cursor-theme-original`, the Files rule.
- **8c** Illustrations, the Glint try-it, the QR code, Quick Share visibility applied after turn-on.
- **8d** Connect your phone, with the failure sound.

### Testing
- `tools/setup-test.js`: page order and skipping (no connect daemon, Glint locked, all green vs a caution), defaults
  per page, `normalizeChoices` with old saves, Ready's rows and its "not available" line, the internet and battery
  notes, the fatal/report split, Try again's step list, rerun mode, the QR matrix checks, the illustrations' still
  frames rendering to a PNG.
- `tools/admin-helper-test.js` and `tools/helper-test.sh`: independent steps and the exit rule.
- Probe `PROBE_MODE=setup` (dry run) at scales 1, 1.667 and 2 with Large Text: no CRITICAL while the runtime starts
  under the card, `featureReady()` resolves, the card's geometry doesn't change across turn-on, the dialog stays
  modal, Done closes onto the taskbar; with `ANDROMEDA_SETUP_DRY_RUN_FAIL=login` Done shows the report row.
  Update every probe assertion that names Recommended, Custom, Look, Tools, System or Restart.

## Security lows (2026-11-23)

N5. First-run setup makes one `pkexec` call for all pending administrator steps. When
`setup --wifi-direct` is selected, the same call installs the permanent grant for the requesting
account. The installed setup policy names the login screen, boot animation, required apps and
Swoop Share Wi-Fi Direct access. On a fresh checkout without the installed policy, Ready names
the grant before the standard `pkexec` prompt. Login-screen installation and refresh leave grant
creation to setup, the dedicated Wi-Fi Direct action in Preferences and the explicit sudo installer.
Preferences can install the helper first if it is missing, then use the dedicated grant action.
This supersedes the graphical `wifi-direct-install --grant` described in Revs 6 and 7.
Before launching the grant, Preferences waits for Polkit to enumerate the dedicated action
with the installed access helper's path and the `grant` argument. Checks are at least 250 ms
apart and the wait is cancellable. If Polkit cannot confirm the action within five seconds,
Preferences shows an error and does not launch the grant.

If polkit is unreachable while the Wi-Fi Direct grant waits for its action (up to 5 s), the change fails with 'Try again' rather than retrying; no grant is created.

## Rev 9: the login screen's sound theme copy follows the extension (2026-11-28)

User, 2026-11-28: "The new sound theme didn't get applied over to the login screen despite running the gdm
configure command." Rev 5 made the helper install the system copy once: `install_greeter_sound_theme` returns as
soon as any `sounds/andromeda-os/index.theme` exists, so a copy the helper made itself is never updated and the
greeter keeps the sounds from the first install.

- A copy is **the helper's own** when its directory isn't a symlink and holds a regular `.andromeda-managed`
  file (a symlinked marker doesn't count). `install`, `configure` and `setup --login` replace the helper's own copy with the
  bundled theme on every run: the same descriptor-relative copy, name allowlist, modes, ownership and marker as
  Rev 5, staged next to the target and swapped in by the `Transaction`, then `restorecon`. A replaced copy holds
  only what the bundle holds (a sound dropped from the bundle goes away). A failed copy leaves the old one in
  place and stays the `WARN login sound theme: ...` of Rev 5.
- A copy **without** the marker belongs to a package (or the user) and is never touched, as before.
- Where: an unmarked `/usr/share` copy still ends the step. Otherwise the target is `/usr/share`, or
  `/usr/local/share` on a read-only `/usr` after the greeter search path check, exactly as Rev 5; a marked copy at
  the target is replaced, an unmarked one with an `index.theme` is left alone, and anything else there is still
  `Cannot install over an existing sound theme directory`.
- Uninstall is unchanged (it removes marked copies only).
- This computer's `/usr/share/sounds/andromeda-os` was put there by hand on 2026-11-18 (`install_theme.py
  --system`, no marker), so the helper rightly leaves it alone; the user removes it once and `configure` then
  installs a marked copy that follows the extension.

### Testing
`tools/helper-test.sh`: a marked copy with old contents and an extra file is replaced by `configure` and by
`setup --login` (bytes equal the bundle, marker present, the extra file gone, no staging directory left); an
unmarked copy is byte-for-byte untouched; a copy that fails midway leaves the old marked copy; the read-only
`/usr` case replaces a marked `/usr/local/share` copy. The Plymouth-failure loop's `marked` case now expects the
bundled theme.

### Rev 9 review notes (2026-11-28, Claude's verdicts)
- Skipped: a Ctrl+C between the two renames inside `Transaction.apply()` leaves the old theme under its backup name
  and no theme at the target. The window is the same one every helper replacement has (the extension copy too), and
  the next `configure` installs a fresh copy because the target is missing.
- Skipped: a hard-linked marker counts as the helper's own. Only root can create one in a root-owned system
  directory, so it isn't a boundary.

## Rev 10: the login screen gets the Andromeda cursor on a first install (2026-11-29)

Found on the desktop's packaged install: the session uses the Andromeda cursor, but
`/etc/dconf/db/gdm.d/90-andromeda` has no `[org/gnome/desktop/interface]` section, so the login screen keeps Adwaita.
Cause: `_run()` starts the helper (`setup --login`) first, and the helper copies the installing user's
`cursor-theme`, which is still the stock value. The `themes` step selects `Andromeda` only afterwards
(`_writeChoices` → `_selectCursorTheme`). The laptop never showed it because its cursor was set by hand before any
`configure`.

- On a first run (not a rerun, not a Try again) whose helper steps include `login`, select the cursor theme
  (`_selectCursorTheme`, unchanged rules: only when `/usr/share/icons/Andromeda/cursor.theme` exists, save
  `cursor-theme-original` once) **before** the helper starts, then wait until dconf has written the
  value, because the helper reads the user's database. Since 2026-12-15 the wait is `whenStored()` with a 5 s limit:
  `Gio.Settings.sync()` blocks Shell until dconf answers (spec 20 Rev 14b). During it the button says `Waiting…`, and
  Back, Cancel or closing the dialog stops setup as at the password prompt. After 5 s the helper starts anyway and the log gets a
  warning. There is no wait when the cursor wasn't changed. A failure there is the same report item as today ("The cursor
  theme wasn't selected"), and setup goes on.
- The later call in `_writeChoices` stays; it does nothing when the value is already `Andromeda`.
- If the operation ends before `_writeChoices` runs (`_fail`, the dialog is closed or `cancel()` runs mid-run) and
  this operation changed the cursor, put the original back and clear `cursor-theme-original`, but only while the
  value is still `Andromeda`. A dismissed password prompt or a helper that can't start doesn't end the operation (it
  adds the Try again item and setup still turns on), so the cursor stays, as it did before this revision.
- The helper is unchanged. A computer that already finished setup gets the cursor at its next `configure`
  (`sudo ./gdm-install.sh configure`), which reads the current session value.

### Testing
`tools/setup-test.js`: with the cursor theme installed, the cursor is `Andromeda` and synced at the moment the helper
is launched (the fake launcher records it); without `login` in the steps, or on a rerun, it isn't selected early; a
cancel or `_fail` before `_writeChoices` restores the original and clears
`cursor-theme-original`; a value the user changed meanwhile isn't touched.

### Rev 10 review notes (2026-11-29, Claude's verdicts)
- Fixed: cancelling after the early selection wrote the old effective value back as an explicit setting, so an
  unset `cursor-theme` stopped following the default. Rollback now resets the key when it was unset.
- Skipped: a distribution whose schema default is already `Andromeda` leaves the key unset, and the helper reads only
  the user's database, so GDM would keep Adwaita. No distribution ships that default; Andromeda OS would set the
  greeter cursor in its own image.

## Rev 11: setup restores fast transfers after Uninstall on a packaged install (2026-12-05)

User, after Uninstall in Settings and turning Andromeda back on (desktop, packaged install): Swoop Share fast
transfers were off. "This needs to be part of the initial setup."

**What happened.** Uninstall runs `andromeda-admin purge`, which (not `--package-erase`) removes the Wi-Fi Direct
grant rule and `/etc/NetworkManager/conf.d/50-andromeda-quickshare.conf`. The package's helper files stay. The
setup that followed ran `setup --login --plymouth` with no Wi-Fi Direct step: `wifiDirectStatus()`
(`lib/adminHelper.js` ~372) counts `installed && !dropIn` on a packaged helper as a broken package
(`packageReason = WIFI_DIRECT_PACKAGE_REQUIRED`, reason "Reinstall Andromeda to repair fast transfers"), so
`_wifiDirect()` in `setup/setupDialog.js` is false and the step is skipped. Settings' **Allow…** is blocked by the
same status, and `wifiDirectAccessArgv()` (~308) throws the manual-installer text for any `installed && !dropIn`.
Yet `andromeda-admin wifi-direct-install` (and `setup --wifi-direct`) already rewrites the drop-in on a packaged
layout (`helper/andromeda-admin` `wifi_direct_install`, the `DROP_IN_CONTENTS` block), so nothing needs a reinstall.

**Change (JS only, no helper change).**
1. `wifiDirectStatus()`: on a package-owned helper, a status with `installed: true`, `dropIn: false` and
   `optionalSetupGrant: true` is restorable, not broken: `packageReason: null`, `manualInstall: false`,
   `reason: status.reason` (null from a current helper), plus a new field `dropInRestore: true`.
   `installed: false` on a package keeps today's result ("Reinstall Andromeda to repair fast transfers",
   `WIFI_DIRECT_PACKAGE_REQUIRED`). A packaged helper without `optionalSetupGrant` (older helper) keeps today's
   result too. Checkout and no-helper paths are unchanged.
2. `wifiDirectAccessArgv(…, allowed = true, status)`: when `status.dropInRestore`, return
   `admin(extensionPath, 'wifi-direct-install')` (same as the bundle-install path) instead of throwing at the
   `installed && !dropIn` check. Revoke is unchanged.
3. Setup: no code change expected. With the status above, `_wifiDirect()` is true, `_wifiDirectStep()` is true
   (not granted), the ready page shows the existing Wi-Fi Direct password note, the gate runs the existing
   `wifi-direct` step ("Setting up Swoop Share") and the helper call carries `--wifi-direct`. Confirm in a test.
4. Settings (prefsPages.js phone page): no code change expected; `canGrant` is true for this status, so
   **Allow…** is enabled and runs `wifi-direct-install`. Confirm in a test.

**Restore only an absent file, only for a packaged extension (review fixes).** The helper reports `dropIn: false`
for a missing, edited or untrusted (symlink, wrong owner) drop-in alike, so `dropInRestore` also requires:
- the drop-in path `/etc/NetworkManager/conf.d/50-andromeda-quickshare.conf` is absent: a Gio `query_info` with
  `NOFOLLOW_SYMLINKS` fails with `NOT_FOUND` (a dangling symlink is present, not absent). Read it through an
  injectable option (default a real query) so tests can fake it. An edited or symlinked file keeps today's result,
  so setup never overwrites an administrator's config;
- `helper.packagedExtension` is true: a development checkout on a machine with the packaged helper keeps today's
  result.

**Not changed.** Uninstall still removes the drop-in (spec 80: remove/purge drop it with the rest).

**Follow-up (not in this Rev).** **Allow…** in Settings runs `wifi-direct-install` through
`/usr/libexec/andromeda-admin`, whose polkit message is "Authentication is required to update the login screen",
then the separate grant prompt. Same as the existing checkout bundle-install path. A fix needs its own polkit action
and exec path (a packaged policy change).

**Tests.** `tools/admin-helper-test.js`: the packaged `missingDropIn` case (~651) now expects
`packageReason === null`, `!manualInstall`, `dropInRestore`, and `wifiDirectAccessArgv(..., true, status)` ending in
`wifi-direct-install`; packaged `missing` (installed false) still expects the reinstall text; the old helper without
`optionalSetupGrant` (~657) keeps its current expectation. `tools/setup-test.js`: a packaged status with
`installed: true, dropIn: false, optionalSetupGrant: true, granted: false` makes `_wifiDirectStep()` true and puts
`--wifi-direct` in the setup argv. `tools/phone-prefs-test.js`: that status leaves **Allow…** sensitive and a click
runs the `wifi-direct-install` argv.
- Follow-up (review 2, accepted risk): the absent-file check runs before authentication, and
  `wifi_direct_install` replaces any non-matching drop-in, so a custom drop-in created between the check and the
  password prompt would be replaced. Same as every existing `wifi-direct-install` caller. A fix needs a helper mode
  that writes the drop-in only when absent (`O_EXCL`-style) and reports a conflict otherwise.

## Rev 12: a first install ends with Restart now only (2026-12-05)

User, after a reinstall: "it said at the very end to either continue or reboot. it should only offer the ability to
reboot because of so many things that changed." A first install changes the login screen, the boot animation, the
cursor and sound themes, browser policies (Stash), polkit, NetworkManager and the firewall; open apps and the greeter
only pick all of that up after a restart. Andromeda itself still turns on live (Rev 8 unchanged).

**Done page (`setup/setupDialog.js` `_donePage`), first install (`!this._rerun`):**
- Buttons: `Restart now` only, primary, initial focus. No `Done`. Esc does nothing on this page (the card stays
  until the restart); other pages keep their Esc behavior.
- Body when start succeeded: `Everything is set up. Restart your computer to finish, so the login screen, boot
  animation and open apps all use Andromeda.` (replaces `Everything is set up and running.` and the
  ` Restart when you're ready…` suffix). Body when start failed stays `Restart to finish setting up.`
- Report rows, `Try again` and the files note stay as they are.
- When the restart call failed (`_rebootFailed`), keep the note `Your computer couldn't restart. Restart it from the
  power menu.` and show `Done` (secondary) next to `Restart now` (primary), so the card can always be closed.
- Rerun (`this._rerun`) is unchanged: `Your changes are saved.` and `Done` only.

**Restart (`setup/setupGate.js` `_reboot`):** call `org.gnome.SessionManager.Reboot` on the session bus first, so GNOME
shows its restart dialog (apps with unsaved work, Cancel, countdown); fall back to logind `Reboot(false)` only when
the session manager call fails; when both fail, show the failure state as above. On success the card closes as
today. Dry run unchanged (logs `Andromeda setup: dry run, would reboot` and closes).

**Tests:** `tools/setup-test.js`: first-install Done page has exactly one action, `Restart now`, focused; the new body
text; Esc doesn't close it; after a simulated reboot failure both `Restart now` and `Done` show; rerun still shows
`Done` only; `_reboot` tries SessionManager before logind and falls back on error. Update the probe's
`PROBE_MODE=setup` expectations (`tools/probe/probe-ext/`) if any of them pressed `Done` on a first install.

**Later button (user, 2026-12-05, replaces "Restart now only" above).** Asked whether a way to continue should stay,
the user agreed to a quieter one: the first-install Done page shows `Restart now` (primary, initial focus) and
`Later` (secondary). `Later` and Esc close the card. After a reboot failure, the note shows and `Later` stays the
secondary button (no separate `Done`). Rerun unchanged (`Done` only).

**Restart call (review 1 fixes).** GNOME's restart dialog counts down 60 s and the session manager replies only after
the user confirms or cancels, so:
- Call `org.gnome.SessionManager.Reboot` with no client timeout (`GLib.MAXINT32`; `-1` means GIO's 25 s default),
  still cancellable when setup tears down.
- Fall back to logind `Reboot(false)` only when the session manager isn't on the bus: `ServiceUnknown`,
  `NameHasNoOwner` or `UnknownMethod`. Any other error means the user cancelled (or GNOME refused): never reboot.
  Clear the operation and show the Done page again with `Restart now` reactive and focused, and `Later`; no failure
  note.
- Both calls failing for the "not available" reasons keeps the failure note as above.

**Restart call (review 2 fixes, replaces the three bullets above).** Stock `ModalDialog` adds itself to
`modalDialogGroup` when it is constructed and never raises on `open()`, and Main builds GNOME's `EndSessionDialog` at
startup: the setup card, created later, painted (with its dimming) above the restart dialog and covered its Cancel.
And a D-Bus client can't take a sent `Reboot` back: Later or Esc only dropped the local wait. So:
- `Restart now` first asks the bus daemon `NameHasOwner('org.gnome.SessionManager')` (answers at once, nothing sent to
  GNOME yet). From the click until the answer the card is locked like Applying: `Restart now` and `Later`
  insensitive, Esc ignored (`_lockRestart`; any `_showPage` unlocks).
- SessionManager on the bus: close the card (same path as `Later`: modal released, gate finished), and only on the
  dialog's `closed` signal send `org.gnome.SessionManager.Reboot` with no callback (GIO then sets "no reply
  expected"), no timeout and no cancellable. GNOME's dialog owns confirm and cancel; a cancel or a refusal leaves the
  user in the session exactly as `Later` does, and the card never comes back. Teardown before `closed` (disable(),
  lock) destroys the card without that signal, so nothing is sent and nothing is left to call back.
- SessionManager not on the bus (no owner, or the query failed): logind `Reboot(false)` while the card is still
  open. Accepted: close. Failed: Done again in place with the failure note, `Restart now` and `Later`. The card is
  only closed once a restart is in GNOME's or logind's hands, so there is no reopening from saved state (closing Done
  destroys the gate and the report rows live only on the dialog).
- Dropped: the `UnknownMethod` fallback (gnome-session 51 exports `Reboot`; a session manager that owns the name but
  refuses counts as a refusal) and re-showing Done after a GNOME cancel.
- Dry run unchanged. Tests: `tools/setup-test.js` covers the lock, the query, close-before-send, the no-reply
  `Reboot`, both teardown points, the logind fallback and its failure state.
- Follow-ups (review 3, accepted): after a failed turn-on (`stopSetupRuntime()` dropped the session-mode handler), a
  lock during the ~250 ms close fade still sends the requested `Reboot` (the user asked for it); the report's
  `Try again` stays clickable during the one bus round trip and does nothing (the gate already has an operation).

## Rev 13: Googlebook-style illustrations (2026-12-06)

User: "The illustrations are not great, and the beginning animated illustration doesn't look like andromeda", then,
on mockups that drew the desktop: "they're misleading with our current implementation. Also, let's make the
illustrations the Googlebook style in their OOBE". Picked on the mockup canvas: the five scenes below, Welcome "B".

**Style (all five).** Like Googlebook's setup wizard art: one rounded tile, a few big flat shapes in tones of one
color, thick rounded bars for text, no literal UI, no words. A scene shows only what the feature does today; it never
draws a panel, a menu or a flow. Nothing changes in the card: the art stays 290 x 290 logical px with a 24 px radius,
in the same column, with the same `Wiggle your pointer here to try it` button under Glint.

**Colors.** Five tones of `state.accent` (`-andromeda-illustration-accent`, fallback `#3584e4`), by hue with the
accent's saturation scaled as `k = min(1, saturation / 0.7)` (HSL):

| tone | use | dark (s, l) | light (s, l) |
|---|---|---|---|
| `bg` | the tile | 0.19k, 0.09 | 0.5k, 0.93 |
| `deep` | big shapes | 0.42k, 0.34 | 0.76k, 0.87 |
| `mid` | details on them | 0.48k, 0.6 | 0.63k, 0.72 |
| `hi` | the bright tone | k, 0.88 | 0.45k, 0.5 |
| `ink` | on `hi` | 0.48k, 0.22 | white |

`state.onAccent` and `-andromeda-illustration-on-accent` are removed. Shapes of the same tone never touch: a shape
that can cross another keeps a gap (the Glint sparkle strokes 7 px of the tone under it).

**Motion.** Every scene is a cycle of its `DURATIONS` entry with the last frame equal to the first, so there is no
visible restart: `welcome` 12000, `glint` 6000, `quickShare` 6000, `phone` 6000 (new: it was still), `webSuggestions`
6000. Things settle with a damped spring (`1 - e^(-7p) cos(9p)`), travel on `cubic-bezier(0.45, 0, 0.15, 1)`, fade in
while they grow or slide (never through a clip, never from a dot), and answer a launch or a landing with a short
ring-out (`1.9 e^(-5x) sin(10x)`).

- **Welcome.** A flat two-armed galaxy at the logo's tilt (-28 degrees, flattened to 0.55): arms in `mid` with three
  `hi` stars each, loose `mid` stars between them (mirrored half a turn apart), a scalloped 8-lobe `hi` core that
  turns the other way. It makes half a turn per cycle over two layers of soft hills (`deep`, and `deep` mixed 40%
  toward `bg`) that move through three silhouettes and back; five `hi` sparkles twinkle, placed outside everything
  the arms sweep. The entrance plays once when the page opens (hills come up 0-1.2 s; the galaxy rises from below
  the tile, behind them, 0.3-1.6 s, and opens 0.5-2.3 s; sparkles pop 1.3-2.8 s), so the scene needs the time since
  the page opened, not the time within the current cycle.
- **Glint.** A pointer curves onto a picture and wiggles, leaning into each turn; a sparkle appears beside it, the
  picture gives a little and gets an outline, and a question bar with a sparkle rises and is typed a word at a time.
  With `state.point` (the try-it) the result shows at the user's own pointer and no pointer is drawn. The sparkle
  stays on the tile near the right, top and bottom edges, sitting on the pointer's other side near the right edge.
- **Swoop Share.** A photo pops up on a laptop, winds up, swoops to a phone (stretched along its path, with a short
  tail), lands with two ripples and is taken in; then a document swoops back. The sender leans back, the receiver
  gives, the phone floats. The files fade in from half size and fade out as they are taken in. One file at a time;
  the next appears while the last is taken in.
- **Phone Link.** The QR code, drawn exactly as before (still, whole physical pixels, 4-module quiet zone, 164 px white
  box, now at 16,16). Corner marks close in on it, a phone beside it leans in and gets a download badge (the code only
  gets the app), then a battery chip and a notification chip fade in under the code.
- **Web suggestions.** A search field is typed a word at a time; three suggestions marked with a globe drop in and
  settle one after another, and the last one in leaves first.

**Stills** (reduce motion, or `t === null`): Welcome at 12 s, Glint 4.5 s, Swoop Share 2.68 s (photo landed), Phone
Link 4 s, Web suggestions 3.6 s.

**Code.**
- `setup/illustrations.js`: the five scenes, same exports (`SIZE`, `DURATIONS`, `ILLUSTRATIONS` with keys `welcome`,
  `glint`, `quickShare`, `phone`, `webSuggestions`) and the same `(cr, width, height, t, state)` contract; easing from
  `lib/easing.js` `cubicBezier`. A scale that reaches 0 is skipped, never passed to Cairo (an invalid matrix puts the
  context in an error state).
- `setup/setupDialog.js` `SetupIllustration` keeps a clock that survives an unmap during the page visit, so
  Welcome's entrance plays once per visit. The timeline stops while unmapped, and the first paint of a new timeline
  is at the clock, not the still. The state drops `onAccent` and the code still repaints on `stage-views-changed`.
- `stylesheet.css`: drop `-andromeda-illustration-on-accent`.
- `tools/probe/coverage.json`: `setup/illustrations.js` and the `andromeda-setup` CSS prefix select `first-run-setup`.

**Testing.**
- `tools/setup-test.js`: stills render to PNG (as today); for every scene, light and dark, every 1/30 s over one
  cycle plus `t = 0`, the Cairo context status stays SUCCESS and nothing throws; each scene's frame at `t = d` equals
  its frame at `t = 2d` byte for byte (Welcome: 12 s and 24 s); Glint with `state.point` renders; the QR module
  checks stay. In light and dark, Glint's try-it shows `hi` pixels inside the tile near pointers at `[273, 120]`
  and `[150, 4]`, and Welcome at `t = 0` has no `mid` or `hi` pixels.
- `tools/setup-illustrations-render.js` keeps working with the new durations.
- Probe `PROBE_MODE=setup` at 1, 1.667 and 2: no CRITICAL, illustration geometry unchanged (290 x scale).

## Rev 14: a Dictation page (2026-12-06)

User 2026-12-06: "add a What's New card for dictation, also, this should show up in the first install page", and
picked: the page defaults to **No thanks**, like Web suggestions. This lifts spec 103 Rev 2 G's "no setup card while
Experimental" (spec 103 Rev 3). The What's New card is spec 113's.

### Page
- New choice page `dictation` after `webSuggestions`, before `look` (`OPT_PAGES` order), with a progress dot:
  - Title `Dictation`, icon `andromeda-microphone-symbolic`.
  - Release tag `Experimental` beside the icon: the Welcome `releaseTag` pill (`andromeda-setup-beta`), passed
    through `_featurePage`.
  - Body `Talk instead of typing. Hold Super+D, or pick Dictate in Drop-in, and clean text is typed where you're
    typing.`
  - Note `Speech is turned into text on this computer and never sent anywhere. Turning it on downloads the speech
    engine and its English model, about 600 MB.` (v56: the engine is about 320 MB and the model about 250 MB; Mira's 690 adds her voice.)
- `CHOICE_KEYS.dictation = 'rambler-enabled'` and `defaultChoices().dictation = false`. Initial focus then goes to
  No thanks through the existing `!defaultChoices()[page]`, and Turn on / No thanks behave as on every choice page.
  - `normalizeChoices`, `choiceSettings`, `currentChoices` (Run setup again shows the current value) and the
    Ready summary row (`Dictation`, `On` / `Off`) pick it up through `OPT_PAGES` and `CHOICE_KEYS`. Add no special
    case beyond the summary title.
- Saved `setup-choices` from before Rev 14 have no `dictation`: it normalizes to `false`, so a resumed setup shows
  the page with No thanks focused.
- Turning it on only writes `rambler-enabled` while Applying. RamblerFeature's own enable path (spec 103 Rev 1)
  installs the engine in the background and posts its one-time "Dictation is ready" notice. Setup neither waits for
  nor shows that install, and it adds no package.

### When it shows
`runChecks` (`lib/compatibility.js`) returns `dictationAvailable`, which is true only when both hold:
- `/proc/sys/kernel/arch` reads `x86_64`.
- The `python3` on PATH resolves, following symlinks, to a file named `python3.15`. The wheels in
  `data/rambler-requirements.txt` are cp315 x86_64. Name the version once, as an exported constant
  `RAMBLER_PYTHON = 'python3.15'` next to the check, with a comment pointing at that file.

`_choiceAvailable('dictation')` returns it. When the page is hidden, the choice counts as off (the Rev 8 rule) and
gets no dot and no Ready row. Add a `parsePretend` flag `no-dictation` that sets it false, for tests. Dictation gets
no Check page row.

### Illustration: `dictation`
This is Rev 13's style, tones and motion rules. `DURATIONS.dictation = 6000`, still at 4.2 s. Coordinates are on the
290 tile.
- **Field.** A rounded field (`deep`, x 34-256, y 72-124, radius 18). A `hi` caret (4 x 26, radius 2) starts at x 52,
  vertically centered, and blinks 500 ms on, 500 ms off, starting on at t = 0. It doesn't blink while words type in
  (3.0-3.7 s).
- **Pill.** 0.2-0.7 s: a `hi` pill (132 x 48, radius 24, centered at x 145, y 206) fades in, grows from 0.6 with the
  damped spring and rises 12 px.
  - Inside, an `ink` mic at its left: a capsule 10 x 18 plus a stand arc and a 2 px foot.
  - Then five `ink` level bars, 6 wide, 6 apart, radius 3. Each bar's height is
    `8 + 18 * |sin(2π(t / 700 + i * 0.23))|` from 0.7 s to 2.6 s. Outside that window the bars are 8 high.
- **Release.** At 2.6 s the pill answers with the ring-out (`1.9 e^(-5x) sin(10x)` on its scale, ±6%), then fades
  and shrinks to 0.6 by 3.0 s. It is never drawn at scale 0.
- **Words.** Three `mid` word bars (widths 54, 38 and 64; 14 tall, radius 7, gap 8) start at x 52 and appear at 3.0,
  3.2 and 3.4 s. Each fades in while it slides 8 px from the left on `cubic-bezier(0.45, 0, 0.15, 1)` over 300 ms.
  The caret moves to 8 px after the last bar shown.
- **Loop.** 5.2-5.8 s: the words fade out and the caret slides back to x 52. The frame at 6000 equals the frame at 0
  (field and caret only, no pill).
- Add `dictation` to `ILLUSTRATIONS` and `DURATIONS`. `tools/setup-illustrations-render.js` renders it with the
  others.

### Testing
- `tools/setup-test.js`:
  - The Rev 13 loops cover `dictation`: every 1/30 s in light and dark with Cairo SUCCESS, `t = 6000` equal to
    `t = 12000` byte for byte, and a still PNG.
  - `defaultChoices().dictation === false`.
  - `choiceSettings` maps `dictation` to `rambler-enabled`.
  - `normalizeChoices` of an old saved object (no `dictation`) gives `false`.
  - With `no-dictation` the dot pages leave out `dictation`; without it they list it between `webSuggestions` and
    `look`.
- `lib/compatibility.js` test (wherever `runChecks` is tested today): `dictationAvailable` with a fake arch file
  and a fake `python3` symlink in a temp PATH dir (`python3.15` → true, `python3.14` → false). Delete the temp dir
  even on failure.
- Probe: `PROBE_MODE=setup` and the setup probe steps walk the extra page (update any fixed page count or dot
  count). They must never click Turn on for Dictation: the probe keyfile has no venv, and an install would download.
  Shots of the Dictation page at scales 1, 1.667 and 2 and with Large Text: the `Experimental` pill and the note wrap
  with no clipping, and No thanks has focus.

## Rev 15: the Glint page shows Glint's icon (2026-12-06)

User, on the setup page: "the icon for glint uses a magnifying glass instead of the glint icon. Fix this."

- `OPT_PAGES.glint.icon` is `magic-pointer-symbolic` (the pointer with a sparkle that Glint's own setup card uses,
  `icons/magic-pointer-symbolic.svg`), in place of `edit-find-symbolic`.
- `_featurePage` loads a page icon from the extension's `icons/` folder as a `Gio.FileIcon` when its name starts with
  `andromeda-` (as today) or `magic-pointer-`; every other name stays a themed `icon_name`. Same 24 px size and the
  same `andromeda-setup-feature-icon` bin, so the symbolic icon is tinted like the Dictation microphone.
- Nothing else on the page changes (no pill, same text, same art).
- Test (`tools/setup-test.js`): the Glint page's icon is a `Gio.FileIcon` of `icons/magic-pointer-symbolic.svg` and the
  file exists; Swoop Share's icon is still the themed `send-to-symbolic`. Probe: `setupFirstRun` at 1.667 and 2.

## Rev 16: Swoop Share visibility at the end of setup (2026-12-08)

User, after a first install of 1.0 Beta 8.0.5 on the laptop: "the installer worked fine, but at the very end it froze
for a while and ended here", on a Done page with the row `Swoop Share visibility wasn't set`.

What happened (journal of 2026-12-08, checked in the code):
- `_setQuickShareVisibility` runs after the `andromeda` step completes, so the meter sat full at `n of n`
  `Turning on Andromeda` and its timeline was stopped. The service's first start (`andromeda-connectd` was activated
  at 13:13:17, Done showed at about 13:13:59) went through `StartServiceByName`, `EnableFeature('quick-share')` and the
  `Visibility` property set, each with a 15 s D-Bus timeout and no overall limit. That wait is the "freeze".
- One of those calls failed, and `lib/quickShareService.js` `_queue` swallowed the error (bare `catch`), so the
  journal has nothing. The cause is unknown.
- The choice was saved as `quickShareVisibilityPending` and applied at the next login (`_resumeSetupQuickShareVisibility`):
  after the restart the service reports `Visibility: 'everyone'` and the pending entry is gone. So the row was
  wrong: the setting was only late.

### Progress: a visible step
- When setup will apply visibility (`choices.quickShare`, not a dry run; first install and rerun alike), the step list
  ends with `{name: 'visibility', text: 'Setting Swoop Share visibility', weight: 1000}` after `andromeda` (first
  install) or after the helper steps (rerun). `n of N` counts it from the start.
- `_setQuickShareVisibility` starts and completes that step like the others, so the meter keeps moving while it waits.
  When the start failed (`result.startFailed`) the step never starts; Done shows `Andromeda couldn't turn on` as today.
- A rerun with no helper steps now shows the meter with this one step, instead of the bare Applying page.
- Review 1: the step's fill uses a 7000 ms time constant (`pace: 7000`; other steps keep `weight` as theirs), so it
  keeps moving through the 20 s limit. Attach failures (proxy creation, `GetManagedObjects`) are logged like `_queue`
  errors, and closing Done cancels an in-flight retry before starting a new one with the latest choice.

### A time limit
- The setup wait for visibility (`featureReady('quick-share')` plus the service calls) is limited to 20 s, measured
  from the step's start. It uses its own `Gio.Cancellable`, cancelled at the limit and whenever the operation's
  cancellable is cancelled. At the limit setup moves on to the next page. The service's queued work may still finish
  later; because its cancellable is cancelled it skips the property set (`setVisibility` already checks), and the
  retry below applies the choice.
- No change to the 15 s per-call D-Bus timeouts in `lib/quickShareService.js`.

### The choice is kept and retried
- `_writeChoices` saves `quickShareVisibilityPending` on a rerun too: `choices.quickShare && !this.dryRun ?
  choices.quickShareVisibility : undefined` for both, so a rerun's new choice also survives a failure. (Before, a rerun
  kept the old pending value.)
- `extension.js` `finishSetup(gate)`: after the gate is cleared, when the runtime is enabled, call
  `_resumeSetupQuickShareVisibility()`. That retries as soon as Done closes (it returns at once when nothing is
  pending). It already runs at every enable and session-mode change, so a failure there is retried at the next
  unlock or login.
- Accepted: a visibility the user changes from the Quick Share tile while a pending value is still saved can be
  overwritten by the next retry. The window is short (Done closing, or the next unlock or login).

### Done page rows
- Success: no row (unchanged).
- Failure or time limit, with the pending choice still saved in `setup-choices`:
  - First install: no row. The Done page already asks for a restart, and the retry applies the choice by the next
    login at the latest.
  - Rerun: row `Swoop Share visibility isn't set yet`, detail `Andromeda will set it the next time you sign in.`
    No `Try again` (as today for this row).
- Failure with no pending choice saved (it could not be written or was cleared by something else): the current row
  `Swoop Share visibility wasn't set`.

### Logging
- `lib/quickShareService.js` `_queue`: in the `catch`, when the service is still enabled and the context is current,
  and the error is not a `Gio.IOErrorEnum.CANCELLED`, `logError(error, 'Andromeda Quick Share')` before setting
  `_error`. The stack then shows which call failed. Nothing is logged after `disable()` or for a stale context.
- `setup/setupGate.js`: when the visibility step fails or hits the limit, `console.warn` one line:
  `Andromeda setup: Swoop Share visibility timed out after 20 s` or `Andromeda setup: Swoop Share visibility wasn't
  set` (the service's own log line has the cause). Errors thrown by `setSetupQuickShareVisibility` are still logged
  with `logError` as today.

### Testing
- `tools/setup-test.js` (extend the visibility block around the `"Swoop Share visibility wasn't set"` assertions):
  - The step list has `Setting Swoop Share visibility` last when Quick Share is chosen, on a first install and on a
    rerun; it is absent when Quick Share is off and in a dry run.
  - While `setSetupQuickShareVisibility` is pending the Applying page shows that step's label and `n of N`.
  - A visibility promise that never settles: after the 20 s limit (drive the gate's delay helper; no real 20 s wait),
    Done shows, the cancellable passed to `setSetupQuickShareVisibility` is cancelled, and the pending value is still
    in `setup-choices`; no row on a first install, the `isn't set yet` row with its detail on a rerun.
  - `false` and a thrown error: same rows as the time limit.
  - A failure when `setup-choices` has no pending value: the `wasn't set` row.
  - A rerun saves the new `quickShareVisibilityPending`; Quick Share off on a rerun saves none.
  - The existing opted-out case still never calls `setSetupQuickShareVisibility`.
- `tools/quick-share-test.js`: a queued action that throws logs once through `logError` (stub it) with
  `Andromeda Quick Share`; a `CANCELLED` error and an error after `disable()` log nothing.
- If `extension.js` has a host test for `finishSetup`, add the resume call there; otherwise cover it in the probe.
- Probe: `tools/probe/select.sh <base> --run`. `PROBE_MODE=setup` runs dry, so the new step must not appear there;
  update any fixed step count in `tools/probe/probe-ext/` that a non-dry path checks.

### Rev 16b: failures log as warnings (2026-12-08)
The two `logError` calls above (attach `catch` and `_queue` `catch`) printed as `GNOME Shell-CRITICAL`. In a probe
under load a `GetManagedObjects` call hit its 15 s D-Bus timeout at startup (the phone service timed out 0.2 s later),
and the probe's CRITICAL gate failed the run. Both now call `warnFailure(error)`, which prints
`console.warn('Andromeda Quick Share: <message>\n<stack>')`: the cause and the failing call still reach the journal,
at warning level. The conditions are unchanged (nothing for `CANCELLED`, after `disable()` or for a stale context).
`tools/quick-share-test.js` stubs `console` instead of `logError`.

## Rev 17: setup installs Flatpak Chromium where packages can't (user request 2026-12-09)
Spec 13 Rev AV lets Glint use a Flatpak Chromium browser. On atomic systems, on Ubuntu (whose `chromium` is a Snap shim) and with no supported package manager, setup can install one with no password. User decisions: from Flathub; setup leaves a marker; uninstall offers to remove only a Chromium setup installed (spec 28 Rev 9).

- **Availability** (`lib/compatibility.js` `runChecks`): new `flatpakChromiumAvailable`: `flatpak` is in PATH, `findInstalledChromium()` finds nothing (native or Flatpak, Rev AV), and `chromiumAvailable` is false. `chromiumAvailable` is unchanged. `magicReason`'s `Setup can install Chromium for it`, the Glint row's `ok` state and `_choiceAvailable('glint')` (`magicAvailable || chromiumAvailable` today) accept either one. `magicAvailable` itself is unchanged.
- **Choice:** none. As on the Glint page today, `installChromium` follows Glint (no separate choice, no switch, no Ready-page row). `_chromiumInstallable()` in `setup/setupDialog.js` is true for either path. The Restart row stays `Chromium browser for Glint`, and the Glint page keeps ` Setup installs Chromium if you need it.` *(Corrected 2026-12-09: an earlier wording said a switch shows; there has been none since the Glint page rule.)*
- **No password:** the Flatpak path isn't in `_pendingPackages()`, so on its own it doesn't make `_needsPassword()` true.
- **Step** (`setup/setupGate.js`, after the helper step, in the user session, `Gio.Subprocess`): `flatpak remote-add --user --if-not-exists flathub https://dl.flathub.org/repo/flathub.flatpakrepo`, then `flatpak install --user -y --noninteractive flathub org.chromium.Chromium`. Applying label `Installing Chromium for Glint…`, with a `pace` as in Rev 16, of 60000 ms (it downloads well over 100 MB). Dry run lists the two commands and runs neither.
- **Failure:** the Done page's existing `Chromium wasn't installed` row (`No internet connection` when `flatpak` reports a network error, otherwise its last stderr line) with `Try again`, which reruns only this step. Success, first try or retry, calls `refreshSetupGlint()` as the package path does.
- **Marker:** on success, append `org.chromium.Chromium` to `~/.local/state/andromeda/installed-flatpaks`, via new `readInstalledFlatpaks()` / `recordInstalledFlatpaks(ids)` in `lib/setupPackages.js`, which mirror the package pair (same file checks, same name filter). Nothing is written when the app was already installed before the step started.
- **Test only:** a new `ANDROMEDA_PRETEND` flag, `no-chromium`, makes `findInstalledChromium()` and `findChromiumBrowser()` return `null`, for probes and nested runs. Nothing else sets it.

### Testing
- `tools/setup-test.js`: `flatpakChromiumAvailable` on atomic, Ubuntu and no-manager systems, and false with `flatpak` missing, with any browser found, or where `chromiumAvailable` is true; no password with only the Flatpak path; the step's two argv lists; dry run runs nothing; marker written after a fresh install and not when already installed; Try again reruns only this step.
- Nested, `ANDROMEDA_PRETEND=atomic,no-chromium`, dry run: Glint shows its Chromium note, Ready has no Chromium row,
  and Applying includes Chromium without a password prompt.

## Rev 18: the setup pill follows Large Text (2026-12-09)

The top bar setup pill was a fixed 24px tall. Like every other top bar highlight (spec 120), it is now at least
24sp (`1.636em` of the panel font) and grows with Large Text, staying a full pill; its label keeps 9.75pt.
It fills the bar between 6px top and bottom margins, so below text scale 1 it stays as tall as the other
highlights (24px in the 36px bar). At text scale 1 it is unchanged. The setup probe checks that the pill matches the
panel's highlight height, and at scale 2 it requests the physical layout mode so St really runs at scale 2.

## Rev 19: Ubuntu gets Flatpak for Glint's Chromium (2026-12-14)

Rev 17 installs Chromium from Flathub on Ubuntu, but only when `flatpak` is in PATH. Ubuntu 26.10 doesn't ship it, so
in the VM setup never installed Chromium and told the user to find a browser. The Ubuntu message also came before
the Flatpak check, so it stayed the same with `flatpak` installed.

- **Installer:** the `apt-get` path in `install.sh` adds `flatpak` as an optional package, after the required ones. A failure
  prints the usual `Could not install optional package flatpak.` and the install continues.
- **Message:** `magicReason` checks `chromiumAvailable || flatpakChromiumAvailable` before Ubuntu. Ubuntu shows
  `Setup can install Chromium for it` with `flatpak`, and `Install Google Chrome or get Chromium from Flathub` without it.
- Uninstall leaves `flatpak` installed, like the other build packages. Rev 17's marker still covers Chromium itself.

### Testing
- `tools/install-test.py`: the `apt-get` commands, and a failed `flatpak` install warns and continues.
- `tools/setup-test.js`: both Ubuntu messages, with and without `flatpak`.
- Ubuntu 26.10 VM from the clean copy: the installer adds Flatpak, the check page shows the new message, setup installs
  Chromium, and Glint opens it.

**VM result (2026-12-14, Ubuntu 26.10, GNOME 51.0, clean copy):** the installer added Flatpak 1.18.4, the check page said
`Setup can install Chromium for it`, and setup installed Chromium 159 from Flathub after its one password prompt and wrote
the marker. After a restart Glint opened Gemini in that Chromium. File drops into it weren't checked.

## Rev 20: Restart now asks first when other people are signed in (2026-12-14)
`_reboot()` checks `othersSignedIn()` before logind. See spec 28 Rev 11.

## Firewall (spec 60 Firewall Rev, 2026-12-14)
With ufw on, the check page says that the firewall may block phones and the Ready page asks with a `Firewall` row that starts blocked. Only if
the person allows it does setup run a `firewall` admin step.

**Spec 77 Rev 5 (2026-12-14).** When GSConnect is only on as an extension the guard will turn off, setup says `Setup turns off GSConnect. Phone Link replaces it` and keeps the pairing page. See spec 77 R.

## Rev 21: Solid or Frosted glass on the Look page (2026-12-17)
"Choose a look" also asks for Solid or Frosted glass, with Solid selected. The Look pictures are 72 px high instead of 112. Layout, values
and behavior are in spec 136, "Finding it".

## Rev 22: a Mira page; no Agents page (2026-12-18, v56)

**Withdrawn by spec 151**
User: "we need to have Mira as part of the setup flow when installing andromeda. Also decide whether the agent should be a
part of it too. The illustration should be accurate to what Mira does and feel animated." Decided by Fable (the user
was away; the v56 coordinator routed the questions there). v56 waits for this Rev.

### Agents: no page
Agents only works with Claude Code or Codex installed, and Turn on alone shows an empty chip until each agent is
connected. Connecting edits the other tool's own config and allows Codex hooks, a consent that belongs on the Agents
page with its per-agent buttons, errors and Desktop access. Its Settings row already says when an agent is on this
computer. If the user wants one later: shown only when `findAgent()` finds an agent, default No thanks, Turn on writes
`addon-agents` only, and the note points to Agents' page for Connect.

### Mira page
- Choice page `mira` after `webSuggestions`, before `dictation` (`OPT_PAGES` order), with a progress dot, the
  `Experimental` pill and icon `andromeda-voice-symbolic` (bundled, loaded as a `Gio.FileIcon` like Dictation's).
- Title `Mira`. Body `Say or type what you want done. Mira opens apps, switches desks, changes the volume and the look,
  sets timers and answers questions. Tap Super+M to type, or hold it to talk.`
- Note `Typing works right away. To talk to her, or to get answers from a model on this computer, download them in
  Andromeda Settings, under Mira. Your voice never leaves this computer. Questions stay here too, unless you choose an
  online assistant or Mira asks Claude Code for help.` (`voice-ask-claude` defaults to `auto`, spec 148.)
- When `canRunLocalModel(local-model-server)` is false (spec 142 phase 6b), the note is `Typing works right away. To
  talk to her, download speech recognition in Andromeda Settings, under Mira. This computer can't run a local model,
  which needs 16 GB of memory, so choose Gemini, ChatGPT or Claude there for questions. Your voice never leaves this
  computer.`
- When `local-model-server` names a server on another computer, the note is `Typing works right away. To talk to her,
  download speech recognition in Andromeda Settings, under Mira. Your voice never leaves this computer. Questions go to
  your model server at ${host}, unless you choose an online assistant or Mira asks Claude Code for help.` (her Settings
  page says the same, `Questions are sent to ${host}`).
- The text promises nothing that is off by default on spec 150's branch (`voice-plan`, `voice-search`).
- **Default No thanks** (`defaultChoices().mira = false`): she is Experimental, takes Super+M from GNOME's notification
  list and can contact Claude, the reasons Dictation defaults to No thanks. Turn on stays the primary button; the
  default only moves the initial focus.
- **Shown** only while `addon-voice` is off (`_choiceAvailable('mira')`), on a first install and on Run setup again.
  No memory or speech-engine gate: typing and commands work on every computer.
- **Turn on** downloads nothing (spec 142 phase 7: "Add turns Mira on and downloads nothing"). While Applying,
  `_writeChoices` takes Super+M as her page's Turn on does, after every step that can fail or be cancelled and right
  before the delayed batch is applied with `addon-voice` true: `takeShortcut` with `shellShortcuts(settings)` (now in
  `lib/voiceShortcut.js`, shared with the uninstaller), on the live settings, only when `addon-voice` is off and setup
  isn't a dry run. With Andromeda's settings passed, `uses` also counts Andromeda's own shortcuts from
  `SHORTCUT_GROUPS` other than `voice-shortcut` (Drop-in on Super+M leaves Mira's shortcut empty, as on her page).
  A failed or cancelled write never reaches it, so nothing has to be given back.
  It also skips the shortcut when `addon-voice` is no longer writable at that moment (a policy lock while setup ran).
- **Setup never writes `addon-voice` false**: `choiceSettings` leaves the key out unless the choice is on. Turning her
  off deletes her speech model (phase 7) and, with spec 150, her kept chats; that is Remove on her page, with its
  dialog. A hidden page or No thanks on a rerun changes nothing.
- `setup-choices` gains `mira`; a save from before this Rev normalizes it to `false`. A `ready` resume opens on `mira`
  when she is off and the save has no boolean `mira`, before Dictation's resume rule.
- Ready gets a `Mira` On/Off row through `OPT_PAGES`; Applying gets no step; Done doesn't change.

### Illustration: `mira`
Rev 13's tile, tones and motion rules, with one literal element: **Mira's real face** from `lib/miraFace.js`
(`MiraFace` + `drawMira`, fill version) in her own per-mood colors (user 2026-12-16), so an orange accent never gives
an orange Mira. She sits on `bg`, never on `mid` or `hi`.
- `DURATIONS.mira = 8000`, still at 3.4 s (the Done nod, the words heard, the window open).
- Each frame builds a new `MiraFace({calm: true})` and replays the beats at or before the frame's time:
  300 `listening`, 1700 `thinking`, 2600 `done`, 3300 `resting`, 4300 `reading` (her face while you type),
  5500 `thinking`, 6500 `resting`; then `at(ms, {level})`. The level is 0.85, ramped 500-700 ms up and 1400-1600 ms
  down, 0 elsewhere (it must be 0 before Thinking, because a mood blends from the last level).
- Face 124 px at (32, 50), bobbing ±2 px on a 4 s sine.
- **Spoken command, 0-4 s:** a `deep` field (34, 208, 222 x 46, radius 23) rises 10 px and fades in 0.3-0.6 s with a
  `hi` microphone at its left; three `mid` word bars (52, 34, 58 wide, 14 tall, start x 82) appear at 0.7, 1.0 and 1.3,
  each sliding 8 px from the left over 300 ms. At 2.6 a `hi` window (174, 62, 88 x 84, radius 16; three `ink` dots, an
  `ink` rule and two `ink` bars) fades in while it springs from 0.6 to 1 around (218, 104), with the ring-out at 3.0.
  Field and window fade 3.5-3.9.
- **Typed question, 4-8 s:** the field again with no microphone; words (38, 56, 44, from x 58) appear at 4.5, 4.8 and
  5.1 with a `hi` caret after the last one (blinking 500 ms, not while words come in). At 6.5 a `deep` answer bubble
  (172, 60, 92 x 90, radius 20, a small tail toward her) rises 8 px and fades in; three `mid` lines (62, 70, 44 wide)
  appear at 6.5, 6.7 and 6.9. Everything fades 7.5-7.9, so 8 s equals 0 s.
- No scale reaches 0. Repaint and lifetime as every scene (`SetupIllustration`).

### Testing
- `tools/setup-test.js`: the Rev 13 loops cover `mira` (every 1/30 s, light and dark, Cairo SUCCESS; 8 s equals 16 s
  and 0 s byte for byte); with a red accent the still's face pixel at (66, 153) is blue; the frame at 1 s differs from
  0 s; defaults, page order, icon and pill; `choiceSettings` writes `addon-voice` only when on; an old save gives
  `mira: false` and resumes on `mira` while she is off; `_writeChoices` never takes the shortcut when the write fails,
  takes it once, and a rerun No thanks leaves her on. `tools/voice-shortcut-test.js`: `shellShortcuts(settings)` counts
  Drop-in on Super+M and never Mira's own key.
- Probe: `setupFirstRun` walks the extra page at scales 1, 1.667 and 2 and with Large Text, at 1366x768 too: the note
  wraps with no clipping, No thanks has focus, the Ready list fits or scrolls. Never Turn on Mira in a probe that
  downloads (it downloads nothing here).

### Known limits
- Where the speech engine can't install (not x86_64, or another Python), the body still says "hold it to talk"; her
  page explains it.
- If another binding owns Super+M, `takeShortcut` empties `voice-shortcut` and the body names a shortcut she doesn't
  have; her page shows the empty shortcut.
- A policy that locks `addon-voice` while Applying runs leaves Mira off and setup finished; nothing reports it.
  Not changed here; for the coordinator.

## Rev 23: the distribution row names the systems that work (user, 2026-12-20)

The user: Fedora is fully supported and the most tested; it also works on Ubuntu, CachyOS, Arch and Silverblue (README and
FAQ say the same since 2026-12-20). The distribution row in `lib/compatibility.js` (and its copy in `tools/andromeda-test/`):
- `ID=fedora`, `VERSION_ID=45`, not atomic: ok, `Fully supported` (was `Tested`).
- `ID=ubuntu`, `cachyos` or `arch` (not atomic), or the layered atomic Fedora RPM: ok, `Works. Fedora 45 gets the most testing`
  (was a caution: `Ubuntu isn't fully supported`, `This distribution hasn't been tested`, `Atomic Fedora support is in
  testing and hasn't been verified yet`).
- Atomic without the layered RPM and every other distribution: unchanged cautions.
Ubuntu 26.04 still fails the GNOME row (GNOME 50). Nothing reads the row's state; other rows still list what each system lacks.
- The layered case needs `ID=fedora`: a layered install with an unreadable `/etc/os-release` keeps the untested caution.
- Known limit: the setup preview in `tools/andromeda-test/` has no layered-RPM check, so on layered Silverblue the preview
  (nested test shells only, never a user's setup) still shows the atomic caution.
