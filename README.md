<p align="center">
  <img src="docs/branding/banner.svg" alt="Andromeda: an Android-style desktop for GNOME, with colors taken from your wallpaper" width="880">
</p>

<p align="center">
  <img src="https://img.shields.io/badge/GNOME_Shell-51-4a86cf?logo=gnome&logoColor=white" alt="GNOME Shell 51">
  <img src="https://img.shields.io/badge/tested_on-Fedora_45-51a2da?logo=fedora&logoColor=white" alt="Tested on Fedora 45">
  <img src="https://img.shields.io/badge/license-GPL--3.0-3186ff" alt="License: GPL-3.0">
  <img src="https://img.shields.io/badge/status-beta-7473fe" alt="Status: beta">
</p>

Andromeda is a GNOME Shell extension that gives GNOME an Android-style desktop. It restyles the top
bar, Quick Settings, notifications, lock screen and overview, colors them from your wallpaper, and
adds a taskbar, an app drawer and a few new tools. Almost everything can be turned off in its
preferences.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/desktop-dark.webp">
  <img src="docs/screenshots/desktop-light.webp" alt="The Andromeda desktop: the Up next widget on the left, Computer, Home, Documents and Andromeda Settings on the right, the top bar above and the taskbar below, all tinted violet to match the Prism &amp; Ember wallpaper">
</picture>

<p align="center">
  <a href="https://kentallenduke.github.io/andromeda/#tour"><img src="docs/screenshots/promo-poster.webp" alt="Video tour: Glint asks Gemini about a photo of the Andromeda galaxy, right on the desktop" width="880"></a><br>
  <a href="https://kentallenduke.github.io/andromeda/#tour"><b>▶ Watch the 70-second tour</b></a>
</p>

> [!NOTE]
> **Early release (v1.0 beta).** Fedora 45 with GNOME 51 is fully supported and the most tested, on my
> own laptop and desktop. Andromeda also works on Ubuntu 26.10, CachyOS, Arch and Fedora Silverblue.
> It patches GNOME Shell internals, so expect rough edges, and expect each new GNOME release to need
> a new version.
>
> **Feature-complete.** From version 58 on, Andromeda gets bug fixes, performance work and polish,
> but no new features.

**Contents:** [How this was built](#how-this-was-built) · [Features](#features) ·
[Requirements](#requirements) · [Install](#install) · [Uninstall](#uninstall) · [Privacy](#privacy) ·
[Development](#development) · [License](#license) · [FAQ](FAQ.md)

## How this was built

Andromeda was built with AI coding agents, and I want that to be clear before you install it.

- **What I did:** I chose every feature, wrote or approved the spec for each one, and set its design.
  I decided what ships and when. I read a lot of the code, and I also judge changes by testing them.
  I've spent hundreds of hours testing it myself on my laptop and my desktop, at different
  display scales and with an external monitor, to make it as stable as I can.
- **What the AI did:** Anthropic's Claude Code turned my requests into specs, planned the work and
  checked each change. OpenAI's Codex wrote most of the code and reviewed changes. Together they
  wrote nearly all of the code and most of the documentation.
- **How it is checked:** before a change is merged, it runs through unit tests, ESLint and a headless
  GNOME Shell probe that loads the extension, exercises the feature and takes screenshots.
  [`AGENTS.md`](AGENTS.md) holds the rules the agents follow, including every GNOME Shell pitfall the
  project has run into, and [`docs/specs/`](docs/specs/README.md) has the spec for each feature.

**The real work is GNOME's.** Andromeda is an AI-assisted project, but everything it stands on was
made by real people: GNOME Shell, Mutter, GTK, GLib and the rest of the GNOME platform are built and
maintained by GNOME's developers, designers, translators and volunteers. Andromeda only restyles and
extends what they made. If you enjoy it, please send your donations and thanks to GNOME, not to this
project: [donate to the GNOME Foundation](https://donate.gnome.org/).

Andromeda isn't on extensions.gnome.org and won't be submitted there: its
[review guidelines](https://gjs.guide/extensions/review-guidelines/review-guidelines.html) don't
accept AI-generated code. Please report bugs here on GitHub, not to the GNOME extension reviewers or
the GNOME Shell developers. The bug report form asks for your system info, which you can copy from
the **System info** row in Andromeda Settings > About.

## Features

### Tools

| Tool | What it does |
|---|---|
| **Glint** | Point at or drag across anything on screen, then ask Gemini, ChatGPT or Claude about it. You can also wiggle the cursor to start it. |
| **Drop-in** | Insert emoji, symbols and files into what you're typing. |
| **Clipboard history** | Open recent copies at the pointer. |
| **Stash** | Recent screenshots, downloads and pinned files in the top bar. Can add Pin and Unpin to the Files menu. |
| **Markup** | Mark up a screenshot before you save or copy it: pen, arrows, boxes and redaction. |

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/tool-glint.webp" alt="Animation: Glint starts with Super+G, a drag selects the Up next widget, and the question What should I prepare for this meeting is typed for Claude"></td>
    <td width="50%"><img src="docs/screenshots/tool-dropin.webp" alt="Animation: in Text Editor, Drop-in opens with Super+Q while typing a packing list and inserts a sun and a camera emoji found by search"></td>
  </tr>
  <tr>
    <td align="center">Glint</td>
    <td align="center">Drop-in</td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/tool-clipboard.webp" alt="Animation: clipboard history opens at the pointer with Super+V and pastes a hotel name, then a booking reference, into a note"></td>
    <td><img src="docs/screenshots/tool-stash.webp" alt="Animation: a photo arrives in Downloads, Stash opens from the top bar and the photo is pinned"></td>
  </tr>
  <tr>
    <td align="center">Clipboard history</td>
    <td align="center">Stash</td>
  </tr>
  <tr>
    <td colspan="2" align="center"><img src="docs/screenshots/tool-markup.webp" width="50%" alt="Animation: an area of the screen is selected for a screenshot, Markup opens, and a red arrow and a yellow box are drawn over the Pictures folder in Files"></td>
  </tr>
  <tr>
    <td colspan="2" align="center">Markup</td>
  </tr>
</table>

### Desktop

- Colors for the shell and apps generated from your wallpaper
- Taskbar and app drawer
- Named desks, with a redesigned overview
- Quarter tiling by dragging windows to the screen corners
- Redesigned Quick Settings, calendar and weather, notifications, on-screen displays and shell dialogs
- Lock screen with a large clock, and an optional matching login screen and boot animation
- Touchpad and touchscreen gestures

<table>
  <tr>
    <td width="33%"><img src="docs/screenshots/quick-settings.webp" alt="Quick Settings open over the desktop, with large tiles for Wi-Fi, dark theme, Focus, Swoop Share and a quick note"></td>
    <td width="33%"><img src="docs/screenshots/calendar.webp" alt="The calendar open from the top bar over the bare wallpaper, with the month, the weather and today's events side by side"></td>
    <td width="33%"><img src="docs/screenshots/app-drawer.webp" alt="The app drawer, with a search field above a grid of apps"></td>
  </tr>
  <tr>
    <td align="center">Quick Settings</td>
    <td align="center">Calendar</td>
    <td align="center">App drawer</td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/overview.webp" alt="The desks overview: desk thumbnails along the top and the open windows of Desk 1 laid out below"></td>
    <td><img src="docs/screenshots/lock-screen.webp" alt="The lock screen with a large two-line clock"></td>
    <td><img src="docs/screenshots/desktop-dark.webp" alt="The same desktop in the dark theme"></td>
  </tr>
  <tr>
    <td align="center">Desks</td>
    <td align="center">Lock screen</td>
    <td align="center">Dark theme</td>
  </tr>
</table>

Change the wallpaper and the shell's colors follow:

<table>
  <tr>
    <td width="33%"><img src="docs/screenshots/colors-m31.webp" alt="Quick Settings and the Up next widget in warm amber over a photo of the Andromeda galaxy"></td>
    <td width="33%"><img src="docs/screenshots/colors-palouse.webp" alt="Quick Settings and the Up next widget in soft teal over a photo of rolling green hills"></td>
    <td width="33%"><img src="docs/screenshots/colors-earth.webp" alt="Quick Settings and the Up next widget in deep blue over a photo of Earth from space"></td>
  </tr>
</table>

<sub>Screenshots show the desktop with Prism &amp; Ember, a time-of-day wallpaper from Andromeda OS (afternoon, and night for the dark theme). Photos: Palouse hills by
<a href="https://commons.wikimedia.org/wiki/File:PalouseHillsFromSteptoeButteMay2017-10.jpg">Caleb Riston</a> (CC BY 4.0),
the Andromeda galaxy by <a href="https://commons.wikimedia.org/wiki/File:Andromeda_Galaxy_2025.png">Brody Wesner</a> (CC0),
Earth by <a href="https://images.nasa.gov/details/art002e023506">NASA / Artemis II</a>.</sub>

<p align="center">
  <img src="docs/screenshots/quick-settings-edit.webp" width="420" alt="Animation: in Quick Settings, Edit tiles opens; Dark theme and Do Not Disturb are made small with their resize handles, Screenshot is added from the available tiles, and Back shows the panel with the new layout">
  <br><sub>Quick Settings tiles can be made small or wide, added, removed and reordered.</sub>
</p>

<table>
  <tr>
    <td width="33%"><img src="docs/screenshots/tiling.webp" alt="Animation: Files is dragged into the top-left corner and Text Editor into the bottom-right corner, and each fills a quarter of the screen"></td>
    <td width="33%"><img src="docs/screenshots/desks-rename.webp" alt="Animation: in the desks overview, Desk 1 is renamed by typing a new name under its thumbnail"></td>
    <td width="33%"><img src="docs/screenshots/round-corners.webp" alt="Files, Text Editor and Calculator side by side, all with round corners"></td>
  </tr>
  <tr>
    <td align="center">Quarter tiling</td>
    <td align="center">Named desks</td>
    <td align="center">Round corners for every app</td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/notifications.webp" alt="The notification list open from the bell in the top bar, with three notifications from Priya Patel, Sam Chen and a calendar reminder"></td>
    <td><img src="docs/screenshots/osd-volume.webp" alt="The volume on-screen display in the top-right corner"></td>
    <td><img src="docs/screenshots/taskbar-menu.webp" alt="The right-click menu of Files on the taskbar, with favorite folders, New Window, Remove from Taskbar, Add to home screen, App info and Close"></td>
  </tr>
  <tr>
    <td align="center">Notifications</td>
    <td align="center">On-screen displays</td>
    <td align="center">Taskbar menu</td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/login-users.webp" alt="The optional matching login screen, with two users, Alex Rivera and Sam Chen, and an Other user button"></td>
    <td><img src="docs/screenshots/login-password.webp" alt="The login screen asking Alex Rivera for a password, with Back and Sign in buttons"></td>
    <td><img src="docs/screenshots/boot-animation.webp" alt="Animation: the boot screen, a thin white bar on black that fills and fades out"></td>
  </tr>
  <tr>
    <td align="center">Login screen (optional)</td>
    <td align="center">Signing in</td>
    <td align="center">Boot animation (optional)</td>
  </tr>
</table>

<p align="center">
  <img src="docs/screenshots/update-pills.webp" alt="The top bar with two pills, Update Andromeda and Update Fedora">
  <br><sub>Updates for Andromeda and for your system show up as pills in the top bar.</sub>
</p>

### Phone Link and Swoop Share

**Phone Link** shows your Android phone's battery and notifications and can make its files available
in Files. It needs the KDE Connect app on the phone. **Swoop Share** sends and receives files with
nearby devices. It works with Quick Share on Android phones and Windows PCs, and with LocalSend on iPhone.
See the [Andromeda Connect guide](connect/README.md).

With your permission, setup can open ufw for Phone Link (TCP `1716–1764`, UDP `1716`) and Swoop Share
(TCP `24860–24867` and `53317–53320`, UDP `53317`).

On Android 15 or later, your phone hides sign-in codes from KDE Connect. To let KDE Connect and
this computer read those codes, enable USB debugging once and run
`adb shell appops set org.kde.kdeconnect_tp RECEIVE_SENSITIVE_NOTIFICATIONS allow`.
Run the same command with `ignore` in place of `allow` to hide the codes again.

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/phone-link.webp" alt="Phone Link open from the taskbar: the phone at 78% and charging, connected, with Locate and Files buttons, and a message from the phone shown as a notification"></td>
    <td width="50%"><img src="docs/screenshots/swoop-share.webp" alt="Swoop Share sending two photos, with a phone, a tablet and two computers listed as nearby devices"></td>
  </tr>
  <tr>
    <td align="center">Phone Link</td>
    <td align="center">Swoop Share</td>
  </tr>
</table>

### Widgets

Right-click the desktop and choose **Browse widgets** to add clocks, weather, Focus, files and more.
You can also install widgets from a file or folder, or make your own from JSON, with no JavaScript:

- [Install a widget](docs/widgets/INSTALL.md): install, share and remove widgets, and a five-minute
  first widget
- [Build an Andromeda widget](docs/widgets/README.md): the full reference, including app widgets over
  D-Bus

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/widgets-picker.webp" alt="The Widgets picker over the desktop, with categories on the left and analog, digital, stopwatch and timer clocks on the right"></td>
    <td width="50%"><img src="docs/screenshots/widgets-desktop.webp" alt="The desktop with the Up next, clock, weather, photo and month calendar widgets"></td>
  </tr>
  <tr>
    <td align="center">Browse widgets</td>
    <td align="center">Widgets on the desktop</td>
  </tr>
</table>

### Keyboard shortcuts

| Action | Shortcut |
|---|---|
| Glint | `Super` + `G` |
| Drop-in | `Super` + `Q` |
| Clipboard history | `Super` + `V` |
| Calendar and notifications | `Super` + `C` or `Super` + `M` |
| Dictation (Beta, off by default; English, German, Spanish, French, Italian, Dutch, Portuguese, Japanese and Chinese) | Tap the mic in app drawer search, hold `Super` + `D`, or pick Dictate in Drop-in |
| Switch to the previous or next desk | `Super` + `Ctrl` + `[` or `]` |
| Move the focused window to the previous or next desk | `Super` + `Shift` + `[` or `]` |

## Requirements

| | |
|---|---|
| **GNOME Shell** | 51 or later. This release lists GNOME 51 in its extension metadata. |
| **Login manager** | GDM. Andromeda turns itself off under another login manager. |
| **Distribution** | Fedora 45 is fully supported and the most tested. Ubuntu 26.10, CachyOS, Arch and Fedora Silverblue also work. Setup tells you what isn't available. |
| **Language** | Tested in English (US). Andromeda's own text is English only. Right-to-left languages such as Arabic, Hebrew and Persian are supported and mirror the layout. See the [FAQ](FAQ.md#does-it-work-in-my-language). |
| **Runtime packages** | `gjs`, `gtk4`, `libadwaita`, `python3`, `polkit`, `dconf`, and `webkitgtk6.0` for Glint's fallback window |
| **To build** | `meson` 1.3 or later, `glib2-devel`, `python3`, `gjs`, `cargo`, `rust`, `gcc`, `python3-cairo`, `python3-gobject`, `librsvg2`, `python3-numpy`, `python3-pillow` |

Glint works best with a Chromium-based browser installed as a system package or Flatpak, such as
Chromium, Google Chrome, Brave, Microsoft Edge or Vivaldi. Snap versions can't be used,
and neither can Firefox. On Ubuntu, setup can install Chromium from Flathub for Glint. Where
WebKit is available as a fallback, Glint uses a basic window that may have trouble with some sites.

## Install

Fedora 45 is fully supported and the most tested. Andromeda also works on Ubuntu 26.10, which ships
GNOME 51, and on CachyOS, Arch and Fedora Silverblue, but Fedora gets the most support. Ubuntu 26.04 LTS
ships GNOME 50 and is unsupported.

```sh
curl -fsSL https://raw.githubusercontent.com/kentallenduke/andromeda/stable/install.sh | bash
```

For source installs, the installer uses `dnf`, `pacman` or `apt-get` to install the build packages. On Fedora it also
tries to install OpenVINO for on-device vision, and on Ubuntu it tries to install Flatpak so setup can get Chromium for
Glint. It checks out the `stable` branch in
`~/.local/share/andromeda-source`, builds Andromeda and installs it to `/usr` with `sudo`.
The installer ends by asking you to log out and back in. After a first install, Andromeda's
setup walks you through the rest and offers a restart at the end.
Run the same command again to update. To undo it, see [Uninstall](#uninstall).

The optional boot animation is available on Fedora, Ubuntu 26.10 or later, and CachyOS with Plymouth installed.

On atomic Fedora systems such as Silverblue and Bazzite, the same command layers a matching release RPM and asks you to restart.
Atomic Fedora works too, but the boot animation is unavailable there.

### From a checkout

```sh
bash install.sh --check-version &&
sudo dnf install meson glib2-devel python3 gjs cargo rust gcc \
    python3-cairo python3-gobject librsvg2 python3-numpy python3-pillow &&
tools/vendor-connect.sh &&
meson setup build --prefix=/usr &&
sudo meson install -C build
```

After the version check passes, you can also install `python3-openvino` for on-device vision in Magic Pointer and Glint.

Log out and back in, because GNOME on Wayland can't load a new extension in place. Then enable
**Andromeda** in the Extensions app, or run:

```sh
gnome-extensions enable andromeda@kent
```

A first-run setup walks you through the main choices. Everything can be changed later in
Andromeda's preferences, opened from the Extensions app.

Andromeda sets a system default of minimize, maximize and close on window title bars.
Each account's own button layout takes precedence.

Andromeda Outline is the default wallpaper and appears in the wallpaper picker.

An RPM spec is in `packaging/andromeda.spec`.

## Uninstall

```sh
curl -fsSL https://raw.githubusercontent.com/kentallenduke/andromeda/stable/install.sh | bash -s -- --uninstall
```

Run it in a terminal in your GNOME session. It does the same as **Uninstall** in Andromeda Settings > About: it
restores your GNOME settings, the login screen and the boot animation, deletes your Andromeda data and removes the
installed files. It asks for your password once. From a checkout, run `./install.sh --uninstall`.

If other accounts use Andromeda, choose **Keep for Them** to clean up just your account, or
**Remove for Everyone** to restore the login screen and boot animation and remove a direct install.
Use **Uninstall** in each account that wants its data and settings restored before removing the
system files. On a direct install with a manifest, **Uninstall** also removes the system files,
including the Andromeda OS sound theme. Setup packages stay installed, and the finish dialog
lists any packages setup recorded.

On atomic Fedora, follow **Uninstall** with `sudo rpm-ostree uninstall andromeda` and restart.
For the RPM package on regular Fedora, run `sudo dnf remove andromeda` after using **Uninstall**. For other packages,
use the package manager that installed them. If a Meson install has no manifest or automatic
cleanup fails, run `sudo ninja -C build uninstall` in the folder you installed from. The one-line install uses
`~/.local/share/andromeda-source/build` as its Meson build folder. After Ninja removes the
window button and wallpaper defaults, rebuild the system schema cache with
`sudo glib-compile-schemas /usr/share/glib-2.0/schemas`. Then remove
`/etc/firefox/policies/policies.json` if it only holds Andromeda Stash's entry. Also remove
`/usr/share/backgrounds/andromeda/andromeda-outline.xml` and the rest of
`/usr/share/gnome-shell/extensions/andromeda@kent` and `/usr/share/icons/Andromeda`.
The install scripts create these files.
If `/usr/lib/systemd/user/org.gnome.Shell@.service.d/50-andromeda-malloc.conf` starts with
`# Andromeda managed`, remove it too.

If you delete the installed files without using **Uninstall**, each account keeps its Andromeda
settings and files. RPM removal through DNF also restores the login screen and boot animation. Reinstalling
Andromeda brings back the **Uninstall** button.

## Privacy

Andromeda has no accounts, analytics or telemetry, and there's no Andromeda server collecting
anything about you. It goes online or talks to other devices only for the things below.

- **Update checks** ask GitHub, at `github.com/kentallenduke/andromeda`, for a newer Andromeda
  every hour and when you sign in, on installs built from source by the one-line installer. The check doesn't
  include anything about you, though GitHub sees your IP address, as with any website you visit.
  You can turn it off with **Check for updates automatically** in
  Andromeda Settings > About.
- **Weather** comes from GNOME's own weather service, the same one GNOME's clock uses. GNOME asks
  MET Norway (the Norwegian Meteorological Institute), OpenWeatherMap and aviation weather reports
  (METAR) for the weather at your weather location. Andromeda adds no weather sources of its own.
- **Album art** for what's playing is downloaded from the address your music app provides.
- **Glint** sends what you select to the assistant you chose, on that assistant's website and under
  your account there. You sign in to it in a separate window.
- **Glint's on-device vision** downloads its models from Hugging Face on first use, and checks each
  one against a pinned hash. After that, it runs on your computer. No model weights ship with
  Andromeda.
- **Web suggestions** in the app drawer send what you type to your search engine. They're off by
  default.
- **Phone Link** talks to your phone over your local network, with an encrypted connection, after
  you pair them and compare a verification key on both screens. Your phone's notifications and
  battery level come to this computer. Its files show up in Files only while **Show my phone's files
  in Files** is on.
- **Swoop Share** sends and receives files directly with nearby devices over your local network.
  When Bluetooth is on, it also scans for nearby devices that are sharing, so it can tell you about
  them. You can turn that scan off in Andromeda's Devices preferences. You're hidden by default, and
  you compare a PIN before accepting a file, unless it comes from a paired phone you've marked as
  trusted. Its logs never record device names or addresses, PINs or file names.
- **Dictation** is off by default. Turning it on downloads a speech engine from the Python Package
  Index (about 320 MB) and a speech model from Hugging Face: English (about 260 MB) or a larger
  multilingual model (about 830 MB) for German, Spanish, French, Italian, Dutch, Portuguese,
  Japanese and Chinese (Simplified and Traditional). After that, your speech is turned into text on
  your computer and never leaves it. The microphone is on only while you dictate, and transcripts
  are never written to logs.
- **Clipboard history and Stash** are kept on your computer.

## Development

```sh
tools/run-unit-tests.sh && tools/lint.sh   # display-free unit tests, then ESLint, import and public-tree checks
tools/probe/runprobe.sh /tmp/out          # run the extension in a throwaway headless shell
PROBE_STEPS=systemWidgets tools/probe/runprobe.sh /tmp/system-widgets   # one probe step
```

The probe needs a session D-Bus. `PROBE_MODE=shots` saves screenshots, and `SESSION_MODE=gdm` runs
it as the login screen. The header of `tools/probe/runprobe.sh` lists the other modes. Runtime errors
appear in `journalctl -f -o cat /usr/bin/gnome-shell`.

- [`AGENTS.md`](AGENTS.md): engineering rules, including the GNOME Shell pitfalls this project has hit
- [`docs/specs/`](docs/specs/README.md): one spec per feature, and the workflow for changing them
- [VM testing](docs/vm-testing.md) on Ubuntu, CachyOS, and Silverblue
- [`docs/branding/`](docs/branding): the logo and README art, built by `tools/branding/make.py` from
  the galaxy on the About page

Some internal names, such as settings keys, file names and CSS classes, still use older names for
features (`magic-pointer`, `tote`, `quick-insert`, `chromeos-`).

## License

Andromeda's own code is GPL-3.0-or-later. The combined distribution with the Quick Share protocol
port is GPL-3.0-only, as required by the port's license. See [`LICENSE`](LICENSE) and
[`NOTICE.md`](NOTICE.md) for the license text and third-party terms.

Andromeda is an independent project. It is not affiliated with or endorsed by Google, OpenAI,
Anthropic, or the GNOME Foundation. Android, ChromeOS, Gemini, ChatGPT, Claude and GNOME are
trademarks of their respective owners.

Shout-out to Justin W, Shane C, Brynn N, Kevin D and Kaden B for helping contribute to the project. Thank you!
