# Sample Counter provider

This GTK4/libadwaita app declares a counter widget in its desktop file. It implements
GetLayout, Activate, InstanceAdded, InstanceRemoved, and Configure, and pushes layouts
with Update. The +/− actions use the saved step size; Customize opens a step-size window.
There are no refresh timers. Closing the settings window returns the current step size.

Install into a test session's private data directory with:

```sh
XDG_DATA_HOME=/path/to/test-session/data ./run.sh
```

The test session and its session bus must already use that same XDG_DATA_HOME so app
and D-Bus service discovery can find the files. The script only installs files; it does
not start a Shell or the provider. Add Counter from Sample Counter in the widget picker.
Try +/−, Customize, resizing, and light/dark. A later login should render the cached
layout without starting the app. Delete the installed desktop file to check the missing
app placeholder (or remove the app's directory, desktop file, and D-Bus service file to
uninstall the sample fully).

For Flatpak providers, allow `--talk-name=org.gnome.Andromeda.Widgets` and own your app's
bus name, matching the desktop id without `.desktop` (normally granted by Flatpak).
Images must be local file URIs inside the app's data directory, XDG cache directory,
or its Flatpak cache directory. Picker previews are data files, never provider calls.

From the repository root, the installer is
`docs/widgets/samples/provider/run.sh`. It resolves the app and preview relative to
its own directory, so it also works from another working directory.

The [developer guide](../../README.md) explains the protocol. `minimal.js` and
`provider.py` are smaller Gio.Application examples sharing `provider.xml`; both own
`org.example.Counter`, so run only one at a time. Use the guide's desktop/service
declarations with the actual absolute path to your chosen script. The Python
example needs PyGObject; the GJS example needs GJS. The GTK sample installed by
`run.sh` uses the separate `org.andromeda.SampleCounter` ID.
