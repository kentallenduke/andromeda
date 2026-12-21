#!/usr/bin/env python3
"""Files context menu: Pin to Tote / Unpin from Tote. Needs nautilus-python."""
import json
import os
import time
import urllib.parse

from gi.repository import GObject, Nautilus

PIN_FILE = os.path.expanduser("~/.local/share/tote/pins.json")


def _load():
    try:
        with open(PIN_FILE, encoding="utf-8") as handle:
            data = json.load(handle)
            return data if isinstance(data, list) else []
    except (OSError, json.JSONDecodeError):
        return []


def _save(pins):
    os.makedirs(os.path.dirname(PIN_FILE), exist_ok=True)
    temporary = PIN_FILE + ".tmp"
    with open(temporary, "w", encoding="utf-8") as handle:
        json.dump(pins, handle)
    os.replace(temporary, PIN_FILE)


def _uri(path):
    return "file://" + urllib.parse.quote(path, safe="/")


class ToteMenu(GObject.GObject, Nautilus.MenuProvider):
    def get_file_items(self, *args):
        files = args[-1] if args else []
        paths = []
        for item in files:
            try:
                if item.is_gone() or item.is_directory():
                    continue
                location = item.get_location()
                path = location.get_path() if location is not None else None
            except Exception:
                continue
            if path:
                paths.append(path)
        if not paths:
            return []
        uris = [_uri(path) for path in paths]
        have = {pin.get("uri") for pin in _load()}
        all_pinned = all(uri in have for uri in uris)
        label = "Unpin from Tote" if all_pinned else "Pin to Tote"
        entry = Nautilus.MenuItem(
            name="Tote::pin",
            label=label,
            tip="Keep this file in Tote",
            icon="view-pin-symbolic",
        )
        entry.connect("activate", self._toggle, paths, all_pinned)
        return [entry]

    def get_background_items(self, *args):
        return []

    def _toggle(self, _item, paths, all_pinned):
        pins = _load()
        if all_pinned:
            drop = {_uri(path) for path in paths}
            _save([pin for pin in pins if pin.get("uri") not in drop])
            return
        have = {pin.get("uri") for pin in pins}
        now = int(time.time() * 1000)
        for path in paths:
            uri = _uri(path)
            if uri in have or len(pins) >= 6:
                continue
            pins.insert(0, {"uri": uri, "name": os.path.basename(path), "pinnedAt": now})
            have.add(uri)
        _save(pins)
