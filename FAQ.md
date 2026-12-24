# Andromeda FAQ

## Was this made with AI?

Yep. AI coding agents wrote nearly all of the code. My part was choosing the features, setting the
designs, reading the code to make sure it made sense, deciding what ships and testing it. The README's
[How this was built](README.md#how-this-was-built) section explains who did what.

## On a scale of 1 to 10, how much AI slop is this?

11.

Jokes aside, here are the numbers, including the ones that don't flatter it:

- **It's big.** The extension is well over 100,000 lines of JavaScript. That's far more than most GNOME
  extensions, and a person writing it by hand would have written less code. Agents don't get tired
  of typing.
- **A lot was thrown away.** Hundreds of thousands of lines were written and then deleted along
  the way. Some features were built in full and then dropped because they didn't feel right.
- **I don't read every line.** I read a lot of the code, but with this much of it, I also judge
  changes by using and testing them.

What keeps it from going off the rails:

- Every feature has a written spec, and every change runs through unit tests, ESLint and a headless
  GNOME Shell that loads the extension, uses the feature and takes screenshots.
- I've spent hundreds of hours using and testing it on my laptop and my desktop, at different
  display scales and with an external monitor.
- [`AGENTS.md`](AGENTS.md) and [`docs/st-gjs-gotchas.md`](docs/st-gjs-gotchas.md) list every GNOME
  Shell pitfall the project has hit, so the agents don't walk into the same one twice.

## Who should I thank?

GNOME. Not me, and not the robots. Andromeda is an AI-assisted project, but everything it stands on
was made by real people: GNOME Shell, Mutter, GTK, GLib and the rest of the GNOME platform. The real
work is theirs. Andromeda doesn't take donations. If you enjoy it, please
[donate to the GNOME Foundation](https://donate.gnome.org/).

## Is Andromeda made by Google?

No. It's an independent project that recreates some Android and ChromeOS ideas on GNOME. It isn't
affiliated with or endorsed by Google, the GNOME Foundation or any AI company.

## Why is it called Andromeda?

I wanted a name that sounds like "Android-style desktop" without borrowing any of Google's
trademarks. Andromeda was also the reported codename for Google's plan to bring ChromeOS and Android
together, which is roughly what this project does on GNOME. Also, it's a galaxy. Who doesn't like
space and exploring the final frontier?

## Why isn't it on extensions.gnome.org?

The extensions.gnome.org
[review guidelines](https://gjs.guide/extensions/review-guidelines/review-guidelines.html) don't
accept AI-generated code, and this is very much that. So Andromeda won't be submitted there. Install
it from this repository instead.

## Where do I report bugs?

Right here, in GitHub issues. Please don't report Andromeda bugs to the GNOME Shell developers or
the extension reviewers. Andromeda patches GNOME Shell internals, so a bug you see with it turned on
may not exist in stock GNOME. My mess goes to me, not to them.

## Which systems does it run on?

Fedora 45 with GNOME 51 is fully supported and the most tested. Andromeda also works on Ubuntu 26.10,
which ships GNOME 51, and on CachyOS, Arch and Fedora Silverblue, but Fedora gets the most support.
Ubuntu 26.04 LTS ships GNOME 50 and is unsupported. Each new GNOME major version needs an updated Andromeda release.

## Does it work in my language?

Andromeda is mainly tested with the system language set to English (US). Its own menus and settings
are in English only, whatever your language. GNOME's own text still shows in your language.

Right-to-left languages such as Arabic, Hebrew and Persian are supported. The top bar, Quick
Settings, notifications, taskbar, menus, app drawer and widgets all mirror, and text from apps, like
notification titles and song names, lines up by its own language. This was checked in Hebrew. Other
languages may have small problems. If something breaks for you, please open an issue and say which
language you use.

## Can I stream my phone's apps to my computer?

Not right now. Googlebooks can open your phone's apps in a window, but the only way I found to do that
here is a tool like scrcpy, which needs Android's wireless debugging (ADB). That makes your phone less
secure: developer options have to stay on, and a computer paired through ADB can control the phone,
install apps and read a lot of what's on it. I don't want Andromeda asking you to open that door.

It also didn't work that well when I tried it. Phone apps had scaling problems in a desktop window, and
with two open at once, the windows went black. Wireless debugging also turns itself off when the phone
restarts or changes networks, and some banking and work apps complain while developer options are on.

[Phone Link](docs/install.md#phone-link-and-swoop-share) doesn't need any of that. It handles notifications
and replies, incoming call alerts, battery level, finding your phone and browsing its files.

## Does it send my data anywhere?

No analytics, no telemetry, and no Andromeda server collecting anything. Some features do go online,
like update checks, weather and Glint. The [privacy page](docs/privacy.md) lists every
one, and what each sends.

## Why does a moving picture show up when I step away?

That's the screen saver. It starts after 15 minutes without use while your computer is plugged in, and waits while a
video plays. Pick another picture, change the time or turn it off in Andromeda Settings > **Screen Saver**. The
[screen saver guide](docs/screen-saver.md) shows all 13.

## Does the screen saver lock my computer?

Yes, 5 seconds after the picture is fully showing. Come back sooner and you don't need your password. You can turn off
**Lock after 5 seconds** in Andromeda Settings > **Screen Saver**.

## Where does the News widget get its headlines?

Google News receives the selected topic, your system language and region, and the place you enter for
Local news. You can also use **Customize** to enter your own HTTPS RSS or Atom feed. The widget sends
nothing until you add it and it is visible. Selecting a headline opens it in your browser.

## Where does the Stocks widget get its prices?

Stocks uses Twelve Data with your own free key for personal, non-commercial use. It sends your key,
the symbols and exchanges on your watchlist, and names or symbols you search for in **Customize**.
Nothing is sent until you add the widget. The key stays in your system keyring and can be removed
by clearing the key field and choosing **Done**. Selecting a stock opens Google Finance in your browser.

## Can I remove it cleanly?

Yes. **Uninstall** in Andromeda Settings > About restores your GNOME settings, the login screen and
the boot animation, then removes Andromeda. The [install guide](docs/install.md#uninstall)
has the details.

## Troubleshooting

### I installed it, but nothing changed

Log out and back in. GNOME on Wayland can't load a new extension in place, and the
same goes for updates. If it still doesn't show up, open the Extensions app and check that the main
switch at the top is on and that **Andromeda** is turned on. You can also turn it on in a terminal:

```sh
gnome-extensions enable andromeda@kent
```

### The Extensions app shows an error, or says Andromeda isn't compatible

Check your GNOME version with `gnome-shell --version`. Andromeda requires GNOME 51 or later.
GNOME Shell loads the extension when its major version appears in the extension metadata.
Andromeda also requires GDM as the login manager.

### Something looks broken or stopped working

Sorry about that. Run this in a terminal to see Andromeda's errors since you last started your
computer:

```sh
journalctl -b -o cat /usr/bin/gnome-shell | grep -i andromeda
```

Then [open an issue](https://github.com/kentallenduke/andromeda/issues) with those lines and what
you were doing. Add your system info too: in Andromeda Settings > About, click the copy button on
the **System info** row and paste it in. Logging out and back in clears most problems in the
meantime.

### My desktop is unusable and I need to turn Andromeda off

Deep breath. If you can open a terminal, run `gnome-extensions disable andromeda@kent`.

If you can't:

1. Press `Ctrl` + `Alt` + `F3` to reach a text console.
2. Sign in with your username and password.
3. Run the same command.
4. Press `Ctrl` + `Alt` + `F2` (or `F1`) to go back to your desktop.

This works while your GNOME session is still running. To turn Andromeda back on later, use the
Extensions app.

### How do I update?

Run the install command from the README again, then log out and back in.

### Glint can't open my assistant, or opens a basic window

Glint needs a Chromium-based browser installed as a system package or Flatpak, such as Chromium, Google
Chrome, Brave, Microsoft Edge or Vivaldi. Snap versions can't be used, and neither can
Firefox. Without one, Glint uses a basic WebKit window, where some assistant sites may not work
well.

### On-device vision isn't available

It needs OpenVINO. The installer tries to install it for you. If that failed, run
`sudo dnf install python3-openvino`, then log out and back in. Its models download the first time you
use it.

### The login screen, boot animation or sound options are missing

The boot animation is available on Fedora, Ubuntu 26.10 or later, and CachyOS with Plymouth installed.
The same install command layers a matching Andromeda RPM on atomic Fedora systems such as Silverblue and Bazzite.
Atomic Fedora works too, including the login screen, but the boot animation is unavailable there.

### Phone Link or Swoop Share can't see my device

With your permission, setup can open ufw for Phone Link (TCP `1716–1764`, UDP `1716`) and Swoop Share
(TCP `24860–24867` and `53317–53320`, UDP `53317`).

### I want my old GNOME back

Fair enough, no hard feelings. Use **Uninstall** in Andromeda Settings > About, or the uninstall
command in the README. Both restore your GNOME settings, the login screen and the boot animation.
Turning Andromeda off in the Extensions app also stops it, but keeps the GNOME settings it changed.
