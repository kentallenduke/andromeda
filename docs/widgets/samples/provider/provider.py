import json
from pathlib import Path
import sys
from gi.repository import Gio, GLib

XML = (Path(__file__).parent / 'provider.xml').read_text()

class Counter(Gio.Application):
    def __init__(self):
        super().__init__(application_id='org.example.Counter')
        self.counts = {}

    def layout(self, instance):
        return json.dumps({'format': 1, 'layouts': {'2x1': {
            'type': 'row', 'padding': 12, 'spacing': 8, 'children': [
                {'type': 'text', 'text': str(self.counts.get(instance, 0)), 'style': 'headline'},
                {'type': 'button', 'label': '+', 'action': {'type': 'activate', 'id': 'plus'}}]}}})

    def do_dbus_register(self, connection, path):
        if not Gio.Application.do_dbus_register(self, connection, path):
            return False
        info = Gio.DBusNodeInfo.new_for_xml(XML).interfaces[0]
        self.registration = connection.register_object(
            '/org/gnome/Andromeda/WidgetProvider', info, self.call, None, None)
        return True

    def do_dbus_unregister(self, connection, path):
        connection.unregister_object(self.registration)
        Gio.Application.do_dbus_unregister(self, connection, path)

    def call(self, connection, _sender, _path, _interface, method, parameters, invocation):
        args = parameters.unpack()
        instance = args[1]
        if method == 'GetLayout':
            invocation.return_value(GLib.Variant('(s)', (self.layout(instance),)))
            return
        if method == 'InstanceAdded' and instance not in self.counts:
            self.counts[instance] = 0
            self.hold()
        elif method == 'InstanceRemoved' and instance in self.counts:
            del self.counts[instance]
            self.release()
        elif method == 'Activate' and args[2] == 'plus':
            self.counts[instance] = self.counts.get(instance, 0) + 1
            connection.call('org.gnome.Andromeda.Widgets', '/org/gnome/Andromeda/Widgets',
                            'org.gnome.Andromeda.Widgets1', 'Update',
                            GLib.Variant('(ss)', (instance, self.layout(instance))), None,
                            Gio.DBusCallFlags.NO_AUTO_START, 5000, None, self.pushed)
        invocation.return_value(GLib.Variant('()', ()))

    def pushed(self, connection, result):
        try:
            connection.call_finish(result)
        except GLib.Error as error:
            print(error.message, file=sys.stderr)

    def do_activate(self):
        print('Add Counter from the widget panel.')

Counter().run(sys.argv)
