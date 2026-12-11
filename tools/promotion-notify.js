import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import System from 'system';

const id = 'org.gnome.Andromeda.Promotion';
const settingsDirectory = '/usr/share/gnome-shell/extensions/andromeda@kent';
const application = new Gio.Application({application_id: id, flags: Gio.ApplicationFlags.HANDLES_COMMAND_LINE});

function action(name, activate, parameterType = null) {
    const item = new Gio.SimpleAction({name, parameter_type: parameterType});
    item.connect('activate', (_action, parameter) => {
        try {
            activate(parameter);
        } catch (error) {
            logError(error, 'Andromeda nightly');
        }
    });
    application.add_action(item);
}

application.connect('startup', () => {
    action('review', () => {
        const source = Gio.SettingsSchemaSource.new_from_directory(`${settingsDirectory}/schemas`,
            Gio.SettingsSchemaSource.get_default(), false);
        const schema = source.lookup('org.gnome.shell.extensions.andromeda', true);
        const settings = new Gio.Settings({settings_schema: schema});
        settings.set_string('prefs-initial-page', 'about/promotion-review');
        Gio.Settings.sync();
        Gio.Subprocess.new(['gjs', '-m', `${settingsDirectory}/settings/main.js`], Gio.SubprocessFlags.NONE);
    });
    action('publish', parameter => {
        const token = parameter.deep_unpack();
        if (/^[0-9a-f]{32}$/.test(token)) {
            Gio.Subprocess.new(['systemd-run', '--user', '--collect', '--unit=andromeda-promote-publish',
                '/usr/libexec/andromeda/promote.sh', 'publish', token], Gio.SubprocessFlags.NONE);
        }
    }, new GLib.VariantType('s'));
});

application.connect('command-line', (_app, commandLine) => {
    const [, command, title, body, token] = commandLine.get_arguments();
    if (command !== 'notify')
        return 1;
    const notice = Gio.Notification.new(title);
    notice.set_body(body);
    if (token) {
        notice.set_default_action('app.review');
        notice.add_button('Review', 'app.review');
        notice.add_button_with_target_value('Publish', 'app.publish', new GLib.Variant('s', token));
    }
    application.send_notification('nightly', notice);
    application.get_dbus_connection()?.flush_sync(null);
    return 0;
});

System.exit(application.run([System.programInvocationName, ...ARGV]));
