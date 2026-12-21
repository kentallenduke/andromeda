#!/usr/bin/env python3
"""Nautilus script: Pin to shelf. Selected files are added to Tote."""
import json
import os
import time
import urllib.parse

PIN_FILE = os.path.expanduser("~/.local/share/tote/pins.json")


def selected_paths():
    raw = os.environ.get("NAUTILUS_SCRIPT_SELECTED_FILE_PATHS", "")
    paths = [line for line in raw.split("\n") if line and os.path.isfile(line)]
    if paths:
        return paths
    uris = os.environ.get("NAUTILUS_SCRIPT_SELECTED_URIS", "")
    found = []
    for uri in uris.split("\n"):
        if uri.startswith("file://"):
            path = urllib.parse.unquote(uri[7:])
            if os.path.isfile(path):
                found.append(path)
    return found


def main():
    paths = selected_paths()
    if not paths:
        return
    os.makedirs(os.path.dirname(PIN_FILE), exist_ok=True)
    pins = []
    if os.path.exists(PIN_FILE):
        try:
            with open(PIN_FILE, encoding="utf-8") as handle:
                loaded = json.load(handle)
                if isinstance(loaded, list):
                    pins = loaded
        except (OSError, json.JSONDecodeError):
            pins = []
    have = {item.get("uri") for item in pins}
    now = int(time.time() * 1000)
    for path in paths:
        uri = "file://" + urllib.parse.quote(path, safe="/")
        if uri in have or len(pins) >= 6:
            continue
        pins.insert(0, {"uri": uri, "name": os.path.basename(path), "pinnedAt": now})
        have.add(uri)
    temporary = PIN_FILE + ".tmp"
    with open(temporary, "w", encoding="utf-8") as handle:
        json.dump(pins, handle)
    os.replace(temporary, PIN_FILE)


if __name__ == "__main__":
    main()
