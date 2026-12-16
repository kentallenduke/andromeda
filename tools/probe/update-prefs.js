// Runs as a separate GTK process on the nested probe compositor.
import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';

import {io} from '../../lib/appColors.js';
import {PublishPreferences} from '../../lib/publishPreferences.js';
import {DEVELOPER_MODE_KEY, UpdatesPreferences} from '../../lib/updatePreferences.js';

const assert = (value, message) => { if (!value) throw new Error(message); };
const [root, runningBuild] = ARGV;
const stateDirectory = GLib.getenv('ANDROMEDA_UPDATE_STATE_DIR');
assert(stateDirectory && GLib.getenv('ANDROMEDA_UPDATE_TESTING') === '1' &&
    GLib.getenv('ANDROMEDA_UPDATE_FORCE_RECEIVE') === '1' &&
    GLib.getenv('ANDROMEDA_UPDATE_WORKER') === '/usr/bin/true' &&
    GLib.getenv('GSETTINGS_BACKEND') === 'memory' && GLib.getenv('GIT_ALLOW_PROTOCOL') === 'file',
'updater preferences probe requires isolated fixtures');
Adw.init();
const scale = Number(GLib.getenv('PROBE_TEXT_SCALE') || 1);
if (scale !== 1)
    Gtk.Settings.get_default().gtk_xft_dpi = Math.round(96 * 1024 * scale);

const schema = Gio.SettingsSchemaSource.new_from_directory(`${root}/schemas`, null, false)
    .lookup('org.gnome.shell.extensions.andromeda', false);
const settings = new Gio.Settings({settings_schema: schema});
const window = new Adw.PreferencesWindow({default_width: 640, default_height: 760});
const page = new Adw.PreferencesPage({title: 'About'});
window.add(page);

const waitFor = async (condition, message) => {
    for (let i = 0; i < 150; i++) {
        const value = condition();
        if (value)
            return value;
        await new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 25, () => {
            resolve();
            return GLib.SOURCE_REMOVE;
        }));
    }
    throw new Error(message);
};
const working = GLib.dir_make_tmp('andromeda-update-prefs-XXXXXX');
const installed = runningBuild || 'a'.repeat(40);
const target = 'b'.repeat(40);
const write = (path, value) => GLib.file_set_contents(path, JSON.stringify(value));
const state = (phase, more = {}) => {
    const channel = settings.get_string('update-channel');
    const branch = channel === 'branch' ? settings.get_string('update-branch') || 'master' : null;
    write(`${stateDirectory}/state.json`, {schema: 1, phase, channel, branch,
        installed, target, changes: ['A <raw> subject'], logTail: ['Last line'], ...more});
};
write(`${working}/build-info.json`, {commit: installed});
state('idle');
const updates = new UpdatesPreferences(working, settings, {'version-name': '1.0 Beta'});
const publisher = new PublishPreferences(working, settings);
page.add(updates.group);
page.add(publisher.group);
window.connect('close-request', () => {
    updates.destroy();
    publisher.destroy();
    return false;
});

try {
    window.present();
    await updates.ready;
    assert(updates.group.title === 'Updates', 'Updates group opens with the fake worker');
    const updateRow = id => updates.rows.find(row => row.id === id)?.widget;
    const title = () => updateRow('update-status')?.title;
    const buttons = widget => {
        const result = widget instanceof Gtk.Button ? [widget] : [];
        for (let child = widget.get_first_child(); child; child = child.get_next_sibling())
            result.push(...buttons(child));
        return result;
    };
    assert(title() === 'Andromeda is up to date', 'R1 status');
    const auto = updateRow('update-auto-check');
    auto.active = false;
    assert(!settings.get_boolean('update-auto-check'), 'R1 auto-check setting binds both ways');
    assert(!updateRow('update-channel') && !updateRow('update-branch'), 'R1 hides the channel choice while Dev is the only channel');
    updates.channelChoice = true;
    settings.set_string('update-channel', 'stable');
    await waitFor(() => !updates.checking, 'Public beta check did not settle');
    updates.devAccess = false;
    updates._render();
    let channel = updateRow('update-channel');
    assert(channel.model.get_n_items() === 1 && channel.selected === 0, 'R1 shows only Public beta without access');
    updates.devAccess = true;
    updates._render();
    channel = updateRow('update-channel');
    assert(channel.model.get_n_items() === 2, 'R1 exposes Dev with access');
    channel.selected = 1;
    await waitFor(() => updateRow('update-branch')?.sensitive, 'Channel check did not settle');
    const branch = updateRow('update-branch');
    assert(branch.text === 'master', 'Dev defaults to master');
    branch.text = 'topic/test-updates';
    branch.emit('entry-activated');
    await waitFor(() => settings.get_string('update-branch') === 'topic/test-updates', 'Branch did not apply');
    assert(settings.get_string('update-branch') === 'topic/test-updates', 'branch is saved after Git validation');
    await waitFor(() => updateRow('update-branch')?.sensitive, 'Branch check did not settle');
    state('idle', {error: 'github-auth'});
    await waitFor(() => updateRow('github-auth'), 'R6 auth banner');
    state('available');
    await waitFor(() => title() === 'Update available' && updateRow('changes'), 'R2 available and changes');
    assert(buttons(updateRow('update-status')).some(button => button.label === 'Check Now' && button.sensitive),
        'R2 keeps Check Now when an update is offered');
    state('building', {percent: 62, buildDuration: 300});
    await waitFor(() => updateRow('progress'), 'R3 progress');
    const details = updateRow('details');
    details.expanded = true;
    state('building', {percent: 63, logTail: ['Next line']});
    await waitFor(() => updateRow('progress').child.fraction === 0.63, 'R3 monitors progress');
    assert(details === updateRow('details') && details.expanded, 'updating keeps log details open');
    state('failed', {step: 'build', error: 'build-failed'});
    await waitFor(() => title() === 'The build failed' && updateRow('full-log'), 'R5 failure row and full log');
    state('ready-to-install');
    await waitFor(() => title() === 'Ready to install', 'ready-to-install state');
    assert(buttons(updateRow('update-status')).some(button => button.label === 'Check Now' && button.sensitive),
        'Ready to install keeps Check Now');
    write(`${working}/build-info.json`, {commit: target});
    state('installed', {installed: target});
    await waitFor(() => title() === 'Update installed' && updateRow('running')?.subtitle.endsWith(` · ${installed.slice(0, 9)}</tt>`) &&
        updateRow('installed')?.subtitle.endsWith(` · ${target.slice(0, 9)}</tt>`), 'R4 shows distinct running and installed commits');

    // Publishing is tested with a checkout and a file-only remote.
    const remote = `${working}/remote.git`;
    const checkout = `${working}/source`;
    const git = async (...args) => {
        const child = Gio.Subprocess.new(['git', '-C', working, ...args],
            Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE);
        const [, output, error] = await io(child, 'communicate_utf8_async', 'communicate_utf8_finish', null, null);
        assert(child.get_successful(), error);
        return output.trim();
    };
    await git('init', '--bare', remote);
    await git('init', '-b', 'master', checkout);
    const localGit = (...args) => git('-C', checkout, ...args);
    await localGit('remote', 'add', 'origin', remote);
    GLib.mkdir_with_parents(`${checkout}/tools`, 0o700);
    const script = Gio.File.new_for_path(`${root}/tools/publish-dev.sh`);
    script.copy(Gio.File.new_for_path(`${checkout}/tools/publish-dev.sh`), Gio.FileCopyFlags.NONE, null, null);
    await localGit('add', 'tools/publish-dev.sh');
    await localGit('commit', '-m', 'First');
    await git('--git-dir', remote, 'fetch', checkout, 'HEAD:refs/heads/master');
    await localGit('commit', '--allow-empty', '-m', 'Second');
    settings.set_boolean(DEVELOPER_MODE_KEY, false);
    publisher.path = checkout;
    assert(!publisher.group.visible, 'publish group is hidden when Developer mode is off');
    settings.set_boolean(DEVELOPER_MODE_KEY, true);
    await publisher.ready;
    assert(publisher.group.visible && publisher.rows[2]?.subtitle === "This checkout's origin isn't the Dev repository." &&
        !publisher.rows[2].activatable_widget.sensitive, 'S1 refuses a checkout with the wrong origin');
    settings.set_boolean(DEVELOPER_MODE_KEY, false);
    GLib.setenv('PUBLISH_DEV_TEST_REMOTE', remote, true);
    await localGit('switch', '-c', 'stable');
    settings.set_boolean(DEVELOPER_MODE_KEY, true);
    await publisher.ready;
    assert(publisher.rows[2]?.subtitle === 'Stable is released to the public repository with tools/release-stable.sh.' &&
        !publisher.rows[2].activatable_widget.sensitive, 'S1 blocks Dev publishing on stable');
    settings.set_boolean(DEVELOPER_MODE_KEY, false);
    await localGit('switch', 'master');
    settings.set_boolean(DEVELOPER_MODE_KEY, true);
    await publisher.ready;
    assert(publisher.group.visible && publisher.rows[2]?.subtitle === '1 commit', 'S1 shows the checkout and its change');
    assert(publisher.rows[3].activatable_widget.sensitive, 'S1 makes Publish available');
    print('updater preferences: Dev channel and publish review passed');
} finally {
    window.close();
}
