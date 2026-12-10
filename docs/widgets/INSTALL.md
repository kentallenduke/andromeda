# Install a widget

Andromeda's desktop widgets come from three places: the built-in ones, widgets you
install from a file or folder, and widgets that installed apps provide. This page
covers the second kind: a widget someone sent you, or one you made yourself. To
build a widget, see [Build an Andromeda widget](README.md).

Widgets must be turned on: open Andromeda's preferences, go to **Home screen**, and
check that **Widgets** is on.

## From a `.andromeda-widget` file

A `.andromeda-widget` file is a packaged widget, ready to install.

1. Right-click the desktop and choose **Browse widgets**.
2. At the end of the list on the left, choose **Install widget**.
3. On the **Install a widget** card, choose **Widget file**, then pick the `.andromeda-widget` file.
4. Andromeda checks the widget and shows an install card with its name, author,
   version and a live preview. If the widget runs programs on your computer, the
   card lists each one. Read the list before you continue.
5. Choose **Install**. If you already have this widget, the button says
   **Replace version X** instead.
6. The panel selects the new widget. Choose **Add** to put it on your desktop.

Only install widgets from people you trust, especially ones that run programs.
A widget's layout can't run code, but its listed programs run as you.

## From a folder

A widget folder contains a `manifest.json` and a layout file. Its name is the
widget's ID, such as `com.example.Hello`.

Follow the steps above, but choose **Widget folder** in step 3 and pick the widget
folder itself, not the folder that contains it.

The install card for a folder also has a **Developer mode** switch, which is off
by default:

- **Off:** Andromeda copies the folder. Later changes to your folder don't affect
  the installed widget until you install it again.
- **On:** Andromeda links to your folder instead of copying it. When you save a
  change to the manifest or layout, the widget on your desktop updates within a
  moment. Keep the folder where it is; if you move or delete it, the widget stops
  working. The widget's **About this widget** card says **Linked to** and the path.

Use Developer mode while you're making a widget, and leave it off for widgets you
just want to use.

## Your first widget in five minutes

You need a checkout of the Andromeda repository, GJS and Python 3 (both come with
GNOME on most distributions). From the repository root:

```sh
tools/andromeda-widget new com.example.Hello
```

This makes a `com.example.Hello` folder with a working widget: a title and a
button that opens a website. Then:

1. Install the folder as described in [From a folder](#from-a-folder), with
   **Developer mode** on, and add it to your desktop.
2. Open `com.example.Hello/layout.json` in a text editor. Change `"text": "Hello"`
   to something else and save. The widget on your desktop changes to match.
3. Check your work at any time:

   ```sh
   tools/andromeda-widget validate com.example.Hello
   ```

   It prints `Valid: …` or lists each problem with its location, such as
   `layout.json: $.layouts["2x1"].children[1].value`.

For a widget that shows live information, start with `--command`:

```sh
tools/andromeda-widget new com.example.Status --command
```

This adds `refresh.sh`, a script that prints the widget's layout. The widget runs
it when you add it, after you unlock, after the computer wakes, and when you choose
**Refresh** from the widget's menu. Replace the sample data in the script with your
own.

[Build an Andromeda widget](README.md) describes every manifest key, layout node,
color role and action, and how apps can update widgets over D-Bus.

## Share a widget

To give a widget to someone else, pack it into one file:

```sh
tools/andromeda-widget pack com.example.Hello
```

This checks the widget and writes `com.example.Hello.andromeda-widget` in the
current folder. Run it from outside the widget folder so the package doesn't end
up inside itself. The other person installs it as described in
[From a `.andromeda-widget` file](#from-a-andromeda-widget-file).

## Install without the panel

The panel is the easiest way, but you can also copy a widget folder by hand:

| Location | Who sees it |
| --- | --- |
| `~/.local/share/andromeda/widgets/<id>/` | You |
| `/usr/local/share/andromeda/widgets/<id>/` | Everyone on this computer |
| `/usr/share/andromeda/widgets/<id>/` | Everyone; for distribution packages |

The folder name must be the widget's `id` from its manifest. The panel looks
in these locations each time it opens, so a copied widget shows up in
**Browse widgets** without logging out. If the same ID is in more than one place,
your own copy wins.

## Remove a widget

In **Browse widgets**, open the widget's group menu, using its trailing button,
a right-click or the Menu key, choose **Remove widget**, and confirm. This also
removes it from your desktop. For a widget installed in Developer mode, only the link is
removed; your folder stays.

Widgets under `/usr/local/share` or `/usr/share` are managed by whoever installed
them, and app widgets go away when you uninstall the app.

## If something goes wrong

- **"Can't install: …"** in the panel: the widget has a problem. The message
  names it; `tools/andromeda-widget validate` on the file or folder gives the
  full list.
- **A widget appears in the list but can't be added:** the reason is shown in
  place of its description.
- **A widget stops updating:** its program may be failing. Errors go to the
  journal:

  ```sh
  journalctl -f -o cat /usr/bin/gnome-shell
  ```

- **About this widget**, in the widget's menu on the desktop, shows where it's
  installed and which programs it runs.

## Samples

The repository has a few widgets to try under `docs/widgets/samples/`:

- `com.andromeda.sample.Hello.andromeda-widget`: a packaged widget, ready to
  install from a file.
- `com.andromeda.sample.Hello`, `com.andromeda.sample.Uptime` and
  `com.andromeda.sample.Disk`: folders to install, or to copy and change.
