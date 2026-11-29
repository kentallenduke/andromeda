// Used by install.sh: prints "unset" when the user never chose a title bar button layout
// (no user value; a system dconf default doesn't count) and the key is writable, else "set".
import Gio from 'gi://Gio';

const settings = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'});
const unset = settings.get_user_value('button-layout') === null && settings.is_writable('button-layout');
print(unset ? 'unset' : 'set');
