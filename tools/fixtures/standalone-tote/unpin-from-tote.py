#!/usr/bin/env python3
"""Nautilus script: Unpin from shelf. Selected files leave Tote's pinned row."""
import json
import os
import urllib.parse

PIN_FILE = os.path.expanduser("~/.local/share/tote/pins.json")


def selected_uris():
    raw = os.environ.get("NAUTILUS_SCRIPT_SELECTED_FILE_PATHS", "")
    paths = [line for line in raw.split("\n") if line]
    if not paths:
        uris = os.environ.get("NAUTILUS_SCRIPT_SELECTED_URIS", "")
        return [uri for uri in uris.split("\n") if uri.startswith("file://")]
    return ["file://" + urllib.parse.quote(path, safe="/") for path in paths]


def main():
    if not os.path.exists(PIN_FILE):
        return
    drop = set(selected_uris())
    if not drop:
        return
    try:
        with open(PIN_FILE, encoding="utf-8") as handle:
            pins = json.load(handle)
    except (OSError, json.JSONDecodeError):
        return
    if not isinstance(pins, list):
        return
    kept = [item for item in pins if item.get("uri") not in drop]
    temporary = PIN_FILE + ".tmp"
    with open(temporary, "w", encoding="utf-8") as handle:
        json.dump(kept, handle)
    os.replace(temporary, PIN_FILE)


if __name__ == "__main__":
    main()
