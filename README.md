<p align="center">
  <img src="docs/branding/banner.svg" alt="Andromeda: an Android-style desktop for GNOME, with colors taken from your wallpaper" width="880">
</p>

Andromeda is a GNOME Shell extension that gives GNOME an Android-style desktop, with colors taken from
your wallpaper. Almost everything can be turned off in its settings.

**[▶ Watch the tour](https://kentallenduke.github.io/andromeda/#tour)** ·
[Website](https://kentallenduke.github.io/andromeda/) · [FAQ](FAQ.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/desktop-dark.webp">
  <img src="docs/screenshots/desktop-light.webp" alt="The Andromeda desktop: a widget on the left, desktop icons on the right, the top bar above and the taskbar below, all tinted to match the violet betta fish wallpaper">
</picture>

> [!NOTE]
> **This is a beta.** It patches GNOME Shell internals, so expect rough edges. It's feature-complete:
> updates bring fixes and polish, not new features.

## Features

- **Desktop:** taskbar, app drawer, named desks, quarter tiling and [widgets](docs/widgets/INSTALL.md)
- **App drawer search:** more than apps. Get the weather, the time in any city, math, definitions, translations
  and short answers from Wikipedia, or find open windows and run commands
- **Look:** wallpaper colors, frosted glass, and a redesigned Quick Settings, calendar, notifications and lock screen
- **Screen saver:** [13 moving pictures](docs/screen-saver.md) for when you step away, from sand dunes to the
  Andromeda galaxy, or your own photos
- **Glint:** point at anything on screen and ask Gemini, ChatGPT or Claude about it
- **Clipboard history, Stash and Drop-in:** recent copies, recent files, and quick emoji and symbols
- **Phone Link:** your Android phone's battery, notifications and files, through KDE Connect
- **Swoop Share:** sends and receives files with
  nearby devices. It works with Quick Share on Android phones and Windows PCs, and with LocalSend on iPhone.

## Install

You need **GNOME 51** and **GDM**. Fedora 45 is the most tested. Ubuntu 26.10, CachyOS, Arch and Fedora
Silverblue also work.

```sh
curl -fsSL https://raw.githubusercontent.com/kentallenduke/andromeda/stable/install.sh | bash
```

Then log out and back in. Run the same command again to update.
[Requirements and manual install](docs/install.md) · [Troubleshooting](FAQ.md#troubleshooting)

## Uninstall

Choose **Uninstall** in Andromeda Settings > About, or run:

```sh
curl -fsSL https://raw.githubusercontent.com/kentallenduke/andromeda/stable/install.sh | bash -s -- --uninstall
```

Installed from a package, or on Silverblue? There's [one more step](docs/install.md#uninstall).

## Keyboard shortcuts

| Action | Shortcut |
|---|---|
| Glint | `Super` + `G` |
| Drop-in | `Super` + `Q` |
| Clipboard history | `Super` + `V` |
| Calendar and notifications | `Super` + `C` or `Super` + `M` |
| Dictation (beta, off by default) | Hold `Super` + `D` |
| Switch to the previous or next desk | `Super` + `Ctrl` + `[` or `]` |
| Move the focused window to the previous or next desk | `Super` + `Shift` + `[` or `]` |

## Privacy

No accounts, analytics or telemetry. Andromeda goes online only for things like update checks, weather and
the assistant you choose. [Everything it connects to](docs/privacy.md)

## How this was built

Andromeda was built with AI coding agents, and I want that to be clear before you install it. I chose
every feature, set the design, decided what ships and tested it on my own computers. Claude Code and
OpenAI's Codex wrote nearly all of the code and most of the documentation. Every change goes through
automated tests before it ships.

Because of that, it can't be on extensions.gnome.org, which doesn't accept AI-generated code. Please
[report bugs here](https://github.com/kentallenduke/andromeda/issues), not to GNOME.

**The real work is GNOME's.** If you enjoy Andromeda, please
[donate to the GNOME Foundation](https://donate.gnome.org/), not to this project.

Want to look inside? Start with the [development guide](docs/development.md).

Time to leave uses map data from [© OpenStreetMap contributors](https://www.openstreetmap.org/copyright),
driving directions from [routing.openstreetmap.de](https://routing.openstreetmap.de/), and public transit
directions from [Transitous](https://transitous.org/).

## License

Andromeda's own code is GPL-3.0-or-later. The combined distribution with the Quick Share protocol
port is GPL-3.0-only, as required by the port's license. See [`LICENSE`](LICENSE) and
[`NOTICE.md`](NOTICE.md) for the license text and third-party terms.

Andromeda is an independent project. It is not affiliated with or endorsed by Google, OpenAI,
Anthropic, or the GNOME Foundation. Android, ChromeOS, Gemini, ChatGPT, Claude and GNOME are
trademarks of their respective owners.

Shout-out to Justin W, Shane C, Brynn N, Kevin D and Kaden B for helping contribute to the project. Thank you!
