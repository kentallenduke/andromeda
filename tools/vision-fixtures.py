#!/usr/bin/env python3
"""Render the two vision-test.py screenshots sequentially, using real Adwaita widgets."""
import sys
from pathlib import Path
import traceback

import gi
gi.require_version("Gtk", "4.0")
gi.require_version("Adw", "1")
gi.require_version("Gsk", "4.0")
gi.require_version("Graphene", "1.0")
from gi.repository import Adw, Gio, GLib, Graphene, Gsk, Gtk

out = Path(sys.argv[1])

CSS = b"""
.page { background: #fafafb; color: #222226; }
.sidebar { background: #ebebed; }
.card-box { background: #ffffff; border-radius: 12px; }
.bubble { background: #dfe7fb; border-radius: 18px; }
.composer { background: #eff0f3; border-radius: 26px; }
.t { font-size: 15px; }
.s { font-size: 13px; color: #6a6a70; }
.h { font-size: 24px; font-weight: 700; }
.b { font-size: 15px; }
"""


def label(text, cls):
    widget = Gtk.Label(label=text, xalign=0)
    widget.add_css_class(cls)
    return widget


def box(fixed, cls, x, y, width, height):
    widget = Gtk.Box()
    widget.add_css_class(cls)
    widget.set_size_request(width, height)
    fixed.put(widget, x, y)


def settings_page(fixed):
    box(fixed, "sidebar", 0, 0, 240, 690)
    for i, name in enumerate(["Network", "Bluetooth", "Displays", "Sound", "Power",
                              "Top bar", "Keyboard", "Privacy", "About"]):
        fixed.put(label(name, "t"), 28, 60 + i * 48)
    fixed.put(label("Top bar", "h"), 300, 44)
    box(fixed, "card-box", 280, 120, 680, 300)
    rows = [("Show the battery percentage", "Displays the charge next to the icon", 141),
            ("Show the weekday in the clock", "Adds the short day name before the time", 241),
            ("Automatic date and time", "Uses the network to keep the clock correct", 341)]
    for title, subtitle, y in rows:
        fixed.put(label(title, "t"), 304, y)
        fixed.put(label(subtitle, "s"), 304, y + 26)
    first = Gtk.Switch(active=True)
    fixed.put(first, 841, 155)
    for y in (255, 355):
        fixed.put(Gtk.Switch(), 841, y)
    fixed.put(label("Changes apply to every desk and are saved right away.", "s"), 304, 450)
    button = Gtk.Button(label="Restore defaults")
    fixed.put(button, 304, 490)
    return [(first, 865, 168)]


def chat_page(fixed):
    fixed.put(label("New conversation", "h"), 28, 40)
    fixed.put(label("Today, shared from your screen", "s"), 28, 80)
    box(fixed, "bubble", 200, 180, 305, 54)
    fixed.put(label("Summarize this settings page for me", "b"), 228, 196)
    lines = ["This page controls what appears in the top bar.",
             "Three switches change the clock and battery.",
             "The first switch shows the battery percentage",
             "beside the status icon, so you can read the",
             "charge level without opening the menu at all.",
             "",
             "The second switch adds the short day name",
             "before the time, which helps on a wide panel.",
             "The third switch keeps the clock correct by",
             "asking the network for the date and the time.",
             "That means it follows you when you travel.",
             "",
             "All three changes are applied to every desk",
             "and they are saved as soon as you flip them."]
    for i, text in enumerate(lines):
        if text:
            fixed.put(label(text, "b"), 36, 281 + i * 26)
    box(fixed, "composer", 20, 760, 490, 60)
    fixed.put(label("Ask a follow-up question", "b"), 48, 780)
    return []


def snap(renderer, content, name, width, height):
    paintable = Gtk.WidgetPaintable.new(content)
    snapshot = Gtk.Snapshot()
    paintable.snapshot(snapshot, width, height)
    area = Graphene.Rect().init(0, 0, width, height)
    node = snapshot.to_node()
    if node is None:
        return False
    texture = renderer.render_texture(node, area)
    path = out / name
    path.parent.mkdir(parents=True, exist_ok=True)
    if not texture.save_to_png(str(path)):
        raise RuntimeError(f"Could not save {path}")
    print(path, texture.get_width(), texture.get_height())
    return True


def main():
    # Without NON_UNIQUE a concurrent run hands off to the first one and exits 0 having drawn nothing.
    app = Adw.Application(application_id="org.andromeda.VisionFixtures",
                          flags=Gio.ApplicationFlags.NON_UNIQUE)
    renderer = Gsk.CairoRenderer.new()
    window = None
    failed = False
    sources = set()

    def fail(error):
        nonlocal failed
        failed = True
        traceback.print_exception(error)
        app.quit()

    def later(delay, callback):
        def run():
            sources.discard(source)
            try:
                callback()
            except Exception as error:
                fail(error)
            return GLib.SOURCE_REMOVE
        source = GLib.timeout_add(delay, run)
        sources.add(source)

    def on_activate(app):
        try:
            provider = Gtk.CssProvider()
            provider.load_from_data(CSS, len(CSS))
            jobs = iter([("appshots2/app-page-top-bar-normal.png", 1010, 690, settings_page),
                         ("webshot4/app-webgemini-normal.png", 530, 850, chat_page)])
            app.hold()

            def next_page():
                nonlocal window
                job = next(jobs, None)
                if job is None:
                    app.quit()
                    return
                name, width, height, build = job
                window = Gtk.Window(application=app, default_width=width, default_height=height,
                                    decorated=False)
                if not renderer.is_realized():
                    Gtk.StyleContext.add_provider_for_display(window.get_display(), provider,
                                                              Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION)
                    if not renderer.realize_for_display(window.get_display()):
                        raise RuntimeError("Could not realize the screenshot renderer")
                fixed = Gtk.Fixed()
                fixed.add_css_class("page")
                fixed.set_size_request(width, height)
                centres = build(fixed)
                window.set_child(fixed)
                for widget, x, y in centres:
                    natural_w = widget.measure(Gtk.Orientation.HORIZONTAL, -1)[1]
                    natural_h = widget.measure(Gtk.Orientation.VERTICAL, -1)[1]
                    fixed.move(widget, x - natural_w / 2, y - natural_h / 2)
                window.present()

                def shoot():
                    nonlocal window
                    # With no Broadway client attached, the first draw has no fixed deadline.
                    if not snap(renderer, fixed, name, width, height):
                        later(100, shoot)
                        return
                    window.destroy()
                    window = None
                    later(0, next_page)

                later(100, shoot)

            next_page()
        except Exception as error:
            fail(error)

    app.connect("activate", on_activate)
    later(15000, lambda: fail(TimeoutError("Screenshot generation timed out")))
    try:
        status = app.run([])
    finally:
        for source in sources:
            GLib.source_remove(source)
        if window is not None:
            window.destroy()
        if renderer.is_realized():
            renderer.unrealize()
    return 1 if failed else status


if __name__ == "__main__":
    sys.exit(main())
