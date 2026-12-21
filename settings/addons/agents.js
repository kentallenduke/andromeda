import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';

import {GRANTS, TOOLS, orderedGrants, savedGrants, unpackGrantValues} from '../../lib/agentAccess.js';
import {connect, disconnect, findAgent, hooksAllowed, isConnected, removePlugin} from '../../lib/agentPlugin.js';
import {AGENT_NAMES, AGENTS_INTERFACE, AGENTS_PATH} from '../../lib/agentSessions.js';
import {io} from '../../lib/desktopStore.js';

const CONNECTED_SUBTITLE = 'Connected. Sessions started from now on show up';
const AGENTS = [
    {
        id: 'claude',
        title: 'Claude Code',
    },
    {
        id: 'codex',
        title: 'Codex',
    },
    {
        id: 'agy',
        title: 'Antigravity',
    },
];
// The agents share the plugin folder, so only one change runs at a time. A started one finishes even if its page is left.
let changes = Promise.resolve();

const ACCESS_SUBTITLE = 'Each agent asks you first. Applies to agent sessions you start from now on';
const nameFor = key => Object.hasOwn(AGENT_NAMES, key) ? AGENT_NAMES[key] : key;
const getGrants = settings => unpackGrantValues(settings.get_value('agents-grants'));

// Claude's mark keeps its own color, the others follow the text.
function agentImage(path, key) {
    const icon = Object.hasOwn(AGENT_NAMES, key) ? `andromeda-agent-${key}-symbolic` : 'andromeda-agents-symbolic';
    return new Gtk.Image({pixel_size: 22, ...key === 'claude'
        ? {gicon: Gio.Icon.new_for_string(`${path}/icons/assistants/claude.svg`)} : {icon_name: icon}});
}

function grantPage(navigation, settings, key, cancellable) {
    const page = new Adw.PreferencesPage();
    const group = new Adw.PreferencesGroup({title: 'Desktop access'});
    const switches = GRANTS.map(([grant, title, subtitle]) => {
        const row = new Adw.SwitchRow({title, subtitle});
        group.add(row);
        return [grant, row];
    });
    const forget = new Adw.ButtonRow({title: 'Ask again next time'});
    group.add(forget);
    page.add(group);
    const view = new Adw.ToolbarView({content: page});
    view.add_top_bar(new Adw.HeaderBar());
    const navPage = new Adw.NavigationPage({title: nameFor(key), name: 'agents-grant', child: view});
    let syncing = false;
    const sync = () => {
        syncing = true;
        const grants = savedGrants(getGrants(settings), key);
        group.sensitive = grants !== null && settings.get_boolean('agents-access');
        for (const [grant, row] of switches)
            row.active = grants !== null && grants.includes(grant);
        syncing = false;
    };
    for (const [grant, row] of switches) {
        row.connect('notify::active', () => {
            if (syncing || !group.sensitive || cancellable.is_cancelled())
                return;
            const values = getGrants(settings);
            const grants = savedGrants(values, key);
            if (grants === null)
                return;
            const next = row.active ? [...grants, grant] : grants.filter(value => value !== grant);
            settings.set_value('agents-grants', new GLib.Variant('a{sas}', {...values, [key]: orderedGrants(next)}));
        });
    }
    forget.connect('activated', () => {
        if (cancellable.is_cancelled())
            return;
        const values = {...getGrants(settings)};
        delete values[key];
        if (settings.set_value('agents-grants', new GLib.Variant('a{sas}', values)))
            navigation.pop();
    });
    const notifications = ['agents-access', 'agents-grants'].map(key => settings.connect(`changed::${key}`, sync));
    const cancelId = cancellable.connect(() => {
        for (const id of notifications.splice(0))
            settings.disconnect(id);
    });
    navPage.connect('hidden', () => {
        for (const id of notifications.splice(0))
            settings.disconnect(id);
        cancellable.disconnect(cancelId);
    });
    sync();
    navigation.push(navPage);
}

async function fillRecent(group, empty, cancellable) {
    try {
        const bus = await io(Gio, 'bus_get', 'bus_get_finish', Gio.BusType.SESSION, cancellable);
        const result = await io(bus, 'call', 'call_finish', 'org.gnome.Shell', AGENTS_PATH, AGENTS_INTERFACE, 'Recent',
            null, new GLib.VariantType('(s)'), Gio.DBusCallFlags.NONE, 2000, cancellable);
        if (cancellable.is_cancelled())
            return;
        const [json] = result.deepUnpack();
        const access = JSON.parse(json);
        if (!Array.isArray(access))
            return;
        const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        const clock = desktop.get_string('clock-format') === '12h' ? '%-I:%M %p' : '%H:%M';
        const today = GLib.DateTime.new_now_local().format('%F');
        for (const {agent, tool, time} of access.slice(0, 50)) {
            if (!Object.hasOwn(TOOLS, tool) || typeof agent !== 'string' || !Number.isFinite(time))
                continue;
            const instant = GLib.DateTime.new_from_unix_local(Math.floor(time / 1000));
            const row = new Adw.ActionRow({use_markup: false});
            row.title = TOOLS[tool].recent(nameFor(agent));
            const day = instant.format('%F') === today ? '' : '%x ';
            row.add_suffix(new Gtk.Label({label: instant.format(`${day}${clock}`), css_classes: ['caption', 'dim-label']}));
            group.add(row);
            empty.visible = false;
        }
    } catch {
        // Agents may be off or the Shell may be starting.
    }
}

function desktopAccessGroups({page, settings, path, switchRow, cancellable}) {
    const group = new Adw.PreferencesGroup({title: 'Desktop access',
        description: 'These permissions apply to Andromeda tools. Agent programs can also run their own commands as you.'});
    const accessRow = switchRow('agents-access', 'Let agents use the desktop', ACCESS_SUBTITLE);
    accessRow.name = 'agents-access';
    group.add(accessRow);
    const rows = [];
    const sync = () => {
        for (const row of rows.splice(0))
            group.remove(row);
        if (!settings.get_boolean('agents-access'))
            return;
        const values = getGrants(settings);
        const keys = Object.keys(values).sort((a, b) => nameFor(a).localeCompare(nameFor(b)));
        for (const key of keys) {
            const grants = savedGrants(values, key);
            const names = GRANTS.filter(([grant]) => grants.includes(grant)).map(([, title]) => title);
            const row = new Adw.ActionRow({use_markup: false});
            row.title = nameFor(key);
            row.add_prefix(agentImage(path, key));
            row.subtitle = names.length ? names.map((name, index) => index ? name.toLowerCase() : name).join(', ')
                : 'Nothing allowed';
            const change = new Gtk.Button({label: 'Change', valign: Gtk.Align.CENTER});
            row.add_suffix(change);
            row.activatable_widget = change;
            change.connect('clicked', () => {
                const navigation = page.get_ancestor(Adw.NavigationView.$gtype);
                if (navigation)
                    grantPage(navigation, settings, key, cancellable);
            });
            group.add(row);
            rows.push(row);
        }
    };
    const observers = ['agents-access', 'agents-grants'].map(key => settings.connect(`changed::${key}`, sync));
    cancellable.connect(() => {
        for (const id of observers)
            settings.disconnect(id);
    });
    sync();
    const recent = new Adw.PreferencesGroup({title: 'Recent access'});
    const empty = new Adw.ActionRow({title: 'Nothing yet'});
    recent.add(empty);
    void fillRecent(recent, empty, cancellable);
    return [group, recent];
}

export async function found() {
    const installed = AGENTS.filter(agent => findAgent(agent.id)).map(agent => agent.title);
    if (!installed.length)
        return null;
    if (installed.length === 1)
        return `See what ${installed[0]} is doing, in the top bar. It's on this computer`;
    if (installed.length === 2)
        return `See what ${installed.join(' and ')} are doing, in the top bar. Both are on this computer`;
    return 'See what Claude Code, Codex and Antigravity are doing, in the top bar. All three are on this computer';
}

export function createGroups(context) {
    const {path, switchRow, cancellable} = context;
    const connectedGroup = new Adw.PreferencesGroup({title: 'Connected agents'});

    for (const agent of AGENTS) {
        const row = new Adw.ActionRow({use_markup: false});
        row.title = agent.title;
        row.add_prefix(agentImage(path, agent.id));

        const agentPath = findAgent(agent.id);
        const state = {connected: false, waiting: false, busy: false};

        if (!agentPath) {
            row.subtitle = 'Not installed';
            row.sensitive = false;
            connectedGroup.add(row);
            continue;
        }

        const disconnectedSubtitle = agent.id === 'agy' ? 'Adds an Andromeda plugin to Antigravity'
            : `Adds an Andromeda plugin to ${agent.title} and allows it to run`;
        row.subtitle = disconnectedSubtitle;
        const spinner = new Gtk.Spinner({valign: Gtk.Align.CENTER, visible: true, spinning: true});
        const button = new Gtk.Button({label: 'Connect', valign: Gtk.Align.CENTER, sensitive: false});
        const actions = new Gtk.Box({spacing: 8, valign: Gtk.Align.CENTER});
        actions.append(spinner);
        actions.append(button);
        row.add_suffix(actions);
        row.activatable_widget = button;

        const sync = () => {
            spinner.spinning = state.busy;
            spinner.visible = state.busy;
            button.sensitive = !state.busy;
            if (state.connected)
                button.label = 'Disconnect';
            else
                button.label = state.waiting ? 'Allow' : 'Connect';
        };

        state.busy = true;
        changes.then(() => isConnected(agent.id, agentPath, cancellable)).then(async installed => {
            // Connected before Andromeda asked Codex for this, or Codex wants to be asked again.
            const allowed = !installed || agent.id !== 'codex' ||
                await hooksAllowed(agentPath, cancellable).catch(() => true);
            if (cancellable.is_cancelled())
                return;
            state.connected = installed && allowed;
            state.waiting = !allowed;
            state.busy = false;
            if (state.waiting)
                row.subtitle = `${agent.title} needs your OK before the plugin can run`;
            else
                row.subtitle = installed ? CONNECTED_SUBTITLE : disconnectedSubtitle;
            sync();
        }).catch(() => {
            if (cancellable.is_cancelled())
                return;
            state.busy = false;
            sync();
        });

        button.connect('clicked', async () => {
            if (state.busy)
                return;
            state.busy = true;
            sync();
            const previous = changes;
            let finished;
            changes = new Promise(resolve => {
                finished = resolve;
            });
            await previous;
            if (!state.connected) {
                try {
                    await connect(agent.id, agentPath, path);
                    if (cancellable.is_cancelled())
                        return;
                    state.connected = true;
                    state.waiting = false;
                    row.subtitle = CONNECTED_SUBTITLE;
                } catch (error) {
                    if (cancellable.is_cancelled())
                        return;
                    const detail = error.message?.trim();
                    row.subtitle = detail ? `Couldn't connect: ${detail}` : "Couldn't connect";
                } finally {
                    finished();
                    if (!cancellable.is_cancelled()) {
                        state.busy = false;
                        sync();
                    }
                }
            } else {
                try {
                    await disconnect(agent.id, agentPath);
                    state.connected = false;
                    // A failed lookup is no reason to delete the folder the other agent may use.
                    const others = AGENTS.filter(other => other !== agent);
                    const inUse = await Promise.all(others.map(({id}) => isConnected(id, findAgent(id)).catch(() => true)));
                    if (!inUse.some(Boolean))
                        await removePlugin();
                    if (cancellable.is_cancelled())
                        return;
                    row.subtitle = disconnectedSubtitle;
                } catch (error) {
                    if (cancellable.is_cancelled())
                        return;
                    const detail = error.message?.trim();
                    row.subtitle = detail ? `Couldn't disconnect: ${detail}` : "Couldn't disconnect";
                } finally {
                    finished();
                    if (!cancellable.is_cancelled()) {
                        state.busy = false;
                        sync();
                    }
                }
            }
        });

        connectedGroup.add(row);
    }

    const topBarGroup = new Adw.PreferencesGroup({title: 'Status'});
    const chipRow = switchRow('agents-chip', 'Show agents in the top bar',
        'See which ones are working, finished or waiting for you');
    chipRow.name = 'agents-chip';
    const soundRow = switchRow('agents-sound', 'Play a sound when an agent needs you or finishes');
    soundRow.name = 'agents-sound';
    topBarGroup.add(chipRow);
    topBarGroup.add(soundRow);
    return [connectedGroup, topBarGroup, ...desktopAccessGroups(context)];
}

export async function remove({cancellable}) {
    await changes;
    const failures = [];
    for (const agent of AGENTS) {
        const agentPath = findAgent(agent.id);
        if (!agentPath)
            continue;
        try {
            // Always: a Connect that stopped halfway leaves only the marketplace behind.
            await disconnect(agent.id, agentPath, cancellable);
        } catch (error) {
            if (cancellable.is_cancelled())
                throw error;
            failures.push(error.message ? `${agent.title}: ${error.message}` : agent.title);
        }
    }
    if (failures.length)
        throw new Error(`Couldn't disconnect ${failures.join('; ')}`);
    await removePlugin();
}
