# Andromeda OS cursors

The Andromeda cursor theme uses the original Graphite artwork. Its shapes have a
near-black fill (`#1F1F1F`) and a white rim. The Orbit and action badges use
`#3F63C8`, and the can't-drop cursor uses `#BA1A1A`.

| File | Contents |
|---|---|
| `svg/` | One SVG master per shape on a 32-unit grid (`viewBox="0 0 32 32"`). |
| `cursors.json` | Hotspots in grid units, aliases for CSS and X11 names and toolkit hashes, and flags for animation and shipping. |
| `build.py` | Renders the masters with librsvg, adds the shadow and writes Xcursor files and alias symlinks. |

## Build and install

The repository's Meson build generates the theme by default. Build it from the
repository root with `meson setup build --prefix=/usr` and `meson compile -C build`.
Meson installs `index.theme`, `cursor.theme` and `cursors/` under
`/usr/share/icons/Andromeda`. For a standalone rebuild, run
`python3 cursors/build.py --out /tmp/Andromeda`. Use `--accent '#RRGGBB'` to
recolor the accent or `--sheet /tmp/cursor-sheet.png` to render a contact sheet.

## Format and sizes

Mutter 51 loads cursor themes through libXcursor, so Andromeda ships Xcursor
files like Adwaita. The SVG masters are rendered at nominal sizes 24, 32, 40,
48, 64, 72, 80, 96, 128, 160 and 192 px. These cover
the five accessibility sizes (24, 32, 48, 64 and 96 px) at scales 1, 1.667 and 2.
LibXcursor picks the closest nominal size.

The wait and progress cursors animate one orbit per 1.2 seconds in 30 frames of
40 ms. Animated sizes stop at 96 px, and larger requests scale those frames.
The renderer adds a 55% black drop shadow, blurred by 1.5 grid units and offset
down by 1.75 units. It fades out over the last 1.5 units of the canvas, so
shapes that reach the edge show no hard cut in their shadow.

`magic-pointer.svg` is kept as a master for the extension and has `"ship": false`.
Names absent from the theme fall back to Adwaita (`Inherits=Adwaita`).
