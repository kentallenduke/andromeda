import GObject from 'gi://GObject';

export function editWhileFocused(entry, owner) {
    const text = entry.clutter_text;
    text.editable = false;
    text.connectObject('key-focus-in', () => { text.editable = true; },
        // ClutterText must release input-method focus while it is still editable.
        'key-focus-out', () => { text.editable = false; }, GObject.ConnectFlags.AFTER, owner);
    entry.connect('destroy', () => {
        // A text already being destroyed skips its key-focus-out signal.
        if (text.has_key_focus())
            text.get_stage().set_key_focus(null);
    });
}
