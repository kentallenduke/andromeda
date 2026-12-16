#!/usr/bin/python3 -I
"""Read or press the Firmware updates page of the Settings window with the given PID, over AT-SPI.

usage: firmware-page.py PID wait TEXT | firmware-page.py PID click BUTTON
`click` prefers a button in an open dialog over the page behind it.
"""
import sys
import time

import gi

gi.require_version('Atspi', '2.0')
from gi.repository import Atspi, GLib  # noqa: E402

pid, action, text = int(sys.argv[1]), sys.argv[2], sys.argv[3]


def showing(node):
    return node.get_state_set().contains(Atspi.StateType.SHOWING)


def nodes(node, dialog=False):
    # Skip hidden pages. Reading all of Settings takes longer than a progress step lasts.
    if node and (node.get_role() == Atspi.Role.APPLICATION or showing(node)):
        dialog = dialog or node.get_role() == Atspi.Role.DIALOG
        yield dialog, node
        for index in range(node.get_child_count()):
            yield from nodes(node.get_child_at_index(index), dialog)


def matches(node):
    return node.get_name() == text and (action == 'wait' or (
        node.get_role() == Atspi.Role.BUTTON and node.get_state_set().contains(Atspi.StateType.SENSITIVE)))


desktop = Atspi.get_desktop(0)
deadline = time.monotonic() + 14
while time.monotonic() < deadline:
    try:
        apps = [desktop.get_child_at_index(index) for index in range(desktop.get_child_count())]
        found = [(dialog, node) for app in apps if app and app.get_process_id() == pid
                 for dialog, node in nodes(app) if matches(node)]
        found.sort(key=lambda item: not item[0])
        if found and (action == 'wait' or found[0][1].get_action_iface().do_action(0)):
            sys.exit(0)
    except GLib.Error:
        pass  # A widget went away while the tree was being read.
    time.sleep(0.1)
seen = [(dialog, node.get_role_name(), node.get_name()) for app in apps if app and app.get_process_id() == pid
        for dialog, node in nodes(app) if node.get_role() in (Atspi.Role.BUTTON, Atspi.Role.DIALOG)]
sys.exit(f'{action} {text!r}: not found. Dialogs and buttons: {seen}')
