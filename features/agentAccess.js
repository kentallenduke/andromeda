import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Mtk from 'gi://Mtk';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {ensureActorVisibleInScrollView} from 'resource:///org/gnome/shell/misc/animationUtils.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {isClipboardSecret} from './clipboard.js';
import {AgentPermissions, AgentRequestQueue, BUSY, CALL_MS, CANNOT_ASK, CHANGED, CONTENT_NOTICE,
    DECLINED, DEFAULT_GRANTS, GRANT_OFF, GRANTS, PROMPT_MS, RECENT_LIMIT, TEXT_LIMIT, chooseCaller, cutList, cutText,
    fileAllowed, filePath, findApp, parseCall, pictureSize, plainName, promptAcceptsInput, promptDeadline,
    savedGrants, unpackGrantValues} from '../lib/agentAccess.js';
import {AGENT_NAMES, processStart} from '../lib/agentSessions.js';
import {callerProcesses, processStat} from '../lib/callerProcess.js';
import {isControlType} from '../lib/remoteControl.js';
import {io} from '../lib/desktopStore.js';
import {isHiddenPlayerWindow} from '../lib/hiddenWindows.js';
import {SelectedText} from '../lib/selectedText.js';
import {isUserSession} from '../lib/sessionMode.js';
import {ShellActions} from '../lib/shellActions.js';
import {addDialogShadow} from '../lib/softShadow.js';
import {withCoveredCorners} from '../lib/windowCorners.js';

const CLIPBOARD = Meta.SelectionType.SELECTION_CLIPBOARD;
const TEXT_BYTES = TEXT_LIMIT * 4 + 4;
const TEXT_TYPES = ['text/plain;charset=utf-8', 'UTF8_STRING', 'text/plain'];
const NO_CLIPBOARD = 'The clipboard holds no text';
const UNAVAILABLE = 'Desktop access is off or the desktop is locked';
const USER_NO = 'The user declined';
const MISSING_WINDOW = 'That window is no longer available';
const FILE_REFUSED = 'That path is not a readable document Andromeda can open';
const now = () => Math.floor(GLib.get_monotonic_time() / 1000);
const refuse = text => ({ok: false, text});
const success = text => ({ok: true, text});
const fromDesktop = (text, truncated) => success(`${CONTENT_NOTICE}\n${cutText(text, truncated)}`);
const actionResult = (done, text, failure = 'That action is no longer available') =>
    done ? success(text) : refuse(failure);
const executableType = type => Gio.content_type_is_a(type, 'application/x-executable');
const agentName = key => Object.hasOwn(AGENT_NAMES, key) ? AGENT_NAMES[key] : key;
const sessionState = new WeakMap();

async function resolveFile(path, cancellable) {
    const resolver = Gio.Subprocess.new(['/usr/bin/realpath', '-ez', '--', path],
        Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
    let bytes;
    try {
        [, bytes] = await io(resolver, 'communicate_async', 'communicate_finish', null, cancellable);
    } catch (error) {
        resolver.force_exit();
        throw error;
    }
    if (!resolver.get_successful())
        return null;
    const canonical = new TextDecoder('utf-8', {fatal: true}).decode(bytes.get_data()).slice(0, -1);
    if (!filePath(canonical, '/'))
        return null;

    const file = Gio.File.new_for_path(canonical);
    const info = await io(file, 'query_info_async', 'query_info_finish',
        'standard::type,standard::content-type,access::can-read,unix::mode',
        Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, GLib.PRIORITY_DEFAULT, cancellable);
    const contentType = info.get_content_type() || 'application/octet-stream';
    const properties = {
        path: canonical,
        regular: info.get_file_type() === Gio.FileType.REGULAR,
        readable: info.get_attribute_boolean('access::can-read'),
        mode: info.get_attribute_uint32('unix::mode'),
        types: [contentType],
        executableType: executableType(contentType),
        shebang: false,
    };
    if (!fileAllowed(properties))
        return null;
    // Guess from the bytes too: a filename can make GIO prefer an extension over the file's magic.
    const stream = await io(file, 'read_async', 'read_finish', GLib.PRIORITY_DEFAULT, cancellable);
    try {
        const data = (await io(stream, 'read_bytes_async', 'read_bytes_finish',
            4096, GLib.PRIORITY_DEFAULT, cancellable)).get_data();
        const [type] = Gio.content_type_guess(null, data);
        properties.types.push(type);
        properties.executableType ||= executableType(type);
        properties.shebang = data[0] === 35 && data[1] === 33;
        return fileAllowed(properties) ? file : null;
    } finally {
        await io(stream, 'close_async', 'close_finish', GLib.PRIORITY_DEFAULT, null);
    }
}

function windowTexture(window) {
    // Mutter paints only the window actor at its resource scale, including fractional scale.
    // The frame leaves out the invisible shadow margins of the buffer.
    const actor = window.get_compositor_private();
    const content = actor?.mapped
        ? withCoveredCorners(() => actor.paint_to_content(new Mtk.Rectangle(window.get_frame_rect()))) : null;
    return content?.get_texture();
}

function fitTexture(texture) {
    const [width, height] = pictureSize(texture.get_width(), texture.get_height());
    if (width === texture.get_width() && height === texture.get_height())
        return texture;
    const context = texture.get_context();
    const image = Cogl.Texture2D.new_with_size(context, width, height);
    const framebuffer = Cogl.Offscreen.new_with_texture(image);
    framebuffer.allocate();
    framebuffer.orthographic(0, 0, width, height, -1, 1);
    framebuffer.clear4f(Cogl.BufferBit.COLOR, 0, 0, 0, 0);
    const pipeline = Cogl.Pipeline.new(context);
    pipeline.set_layer_texture(0, texture);
    pipeline.set_layer_filters(0, Cogl.PipelineFilter.LINEAR, Cogl.PipelineFilter.LINEAR);
    framebuffer.draw_textured_rectangle(pipeline, 0, 0, width, height, 0, 0, 1, 1);
    framebuffer.flush();
    return image;
}

function box(styleClass) {
    const actor = new St.BoxLayout({style_class: styleClass, orientation: Clutter.Orientation.VERTICAL});
    actor.add_accessible_state(Atk.StateType.VERTICAL);
    return actor;
}

function symbolicIcon(extension, name, styleClass) {
    const file = Gio.File.new_for_path(`${extension.path}/icons/andromeda-${name}-symbolic.svg`);
    return new St.Icon({gicon: new Gio.FileIcon({file}), style_class: styleClass, y_align: Clutter.ActorAlign.CENTER});
}

function label(text, styleClass) {
    const actor = new St.Label({text, style_class: styleClass, x_expand: true});
    actor.clutter_text.line_wrap = true;
    actor.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
    actor.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
    return actor;
}

const GRANT_ICONS = {selection: 'capture-text', names: 'desks', apps: 'files-apps', files: 'file-shortcut', switch: 'open'};

const AccessDialog = GObject.registerClass(
class AccessDialog extends ModalDialog.ModalDialog {
    _init(extension, key, title, body, first, complete) {
        super._init({styleClass: 'andromeda-dialog', shouldFadeOut: false});
        const surface = this.dialogLayout._dialog;
        surface.add_style_class_name('andromeda-agent-access');
        addDialogShadow(surface);
        this._lightbox._radialEffect = false;
        this._lightbox._fadeFactor = 0.38;
        this._lightbox.style = 'background-color: black;';
        const radial = this._lightbox.get_effect('radial');
        if (radial)
            radial.enabled = false;

        let switches = [];
        if (first) {
            const emblem = new St.Bin({style_class: 'andromeda-agent-access-emblem', x_align: Clutter.ActorAlign.CENTER});
            emblem.add_accessible_state(Atk.StateType.HORIZONTAL);
            const icon = key === 'claude' || key === 'codex' ? `agent-${key}` : 'agents';
            emblem.set_child(symbolicIcon(extension, icon, key === 'claude' ? 'andromeda-agents-claude' : ''));
            this.contentLayout.add_child(emblem);
        }
        this.heading = label(title, 'andromeda-agent-access-title');
        this.contentLayout.add_child(this.heading);
        this.contentLayout.add_child(label(body, 'andromeda-agent-access-body'));
        if (first) {
            const card = box('andromeda-agent-access-card');
            switches = GRANTS.map(([grant, title, description], index) => {
                const state = DEFAULT_GRANTS.includes(grant);
                const row = new St.Button({style_class: 'andromeda-agent-access-row', can_focus: true,
                    reactive: true, toggle_mode: true, checked: state, accessible_role: Atk.Role.TOGGLE_BUTTON,
                    accessible_name: `${title}. ${description}`, x_expand: true});
                const line = new St.BoxLayout({style_class: 'andromeda-agent-access-row-content', x_expand: true});
                line.add_accessible_state(Atk.StateType.HORIZONTAL);
                line.add_child(symbolicIcon(extension, GRANT_ICONS[grant], 'andromeda-agent-access-row-icon'));
                const words = box('andromeda-agent-access-row-labels');
                words.x_expand = true;
                words.add_child(label(title, 'andromeda-agent-access-row-title'));
                words.add_child(label(description, 'andromeda-agent-access-detail'));
                line.add_child(words);
                const toggle = new PopupMenu.Switch(state);
                toggle.y_align = Clutter.ActorAlign.CENTER;
                toggle.reactive = false;
                line.add_child(toggle);
                row.set_child(line);
                row.connect('notify::checked', () => { toggle.state = row.checked; });
                if (index)
                    card.add_child(new St.Widget({style_class: 'andromeda-agent-access-divider', x_expand: true}));
                else
                    row.add_style_class_name('andromeda-agent-access-first');
                if (index === GRANTS.length - 1)
                    row.add_style_class_name('andromeda-agent-access-last');
                card.add_child(row);
                return [grant, row];
            });
            const scroll = new St.ScrollView({child: card, overlay_scrollbars: true,
                style_class: 'andromeda-agent-access-scroll', hscrollbar_policy: St.PolicyType.NEVER,
                vscrollbar_policy: St.PolicyType.AUTOMATIC});
            scroll.add_accessible_state(Atk.StateType.VERTICAL);
            this.contentLayout.add_child(scroll);
            for (const [, row] of switches) {
                row.connect('key-focus-in', () => {
                    if (row.has_allocation())
                        ensureActorVisibleInScrollView(scroll, row);
                });
            }
            const footer = box('andromeda-agent-access-footer');
            footer.add_child(label("Andromeda asks you each time before it shares a window or your clipboard. It never shares your notifications.",
                'andromeda-agent-access-note'));
            footer.add_child(label('Change this any time in Andromeda Settings.', 'andromeda-agent-access-note'));
            this.contentLayout.add_child(footer);
        }

        const respond = (allowed, grants = []) => {
            if (promptAcceptsInput(this.openedAt, now()))
                complete(allowed, grants);
        };
        this.denyButton = this.addButton({label: "Don't allow", key: Clutter.KEY_Escape, action: () => respond(false)});
        this.allowButton = this.addButton({label: first ? 'Allow' : 'Allow once',
            action: () => respond(true, switches.filter(([, row]) => row.checked).map(([grant]) => grant))});
        this.allowButton.add_style_class_name('andromeda-agent-access-allow');
        this.setInitialKeyFocus(this.denyButton);
        const theme = St.ThemeContext.get_for_stage(global.stage);
        const setSpacing = () => { this.buttonLayout.layout_manager.spacing = 8 * theme.scale_factor; };
        theme.connectObject('notify::scale-factor', setSpacing, this);
        setSpacing();
        this.connect('captured-event', (_dialog, event) => {
            if (promptAcceptsInput(this.openedAt, now()))
                return Clutter.EVENT_PROPAGATE;
            return [Clutter.EventType.KEY_PRESS, Clutter.EventType.KEY_RELEASE, Clutter.EventType.BUTTON_PRESS,
                Clutter.EventType.BUTTON_RELEASE, Clutter.EventType.TOUCH_BEGIN, Clutter.EventType.TOUCH_END,
                Clutter.EventType.SCROLL].includes(event.type()) ? Clutter.EVENT_STOP : Clutter.EVENT_PROPAGATE;
        });
    }
});

export class AgentAccess {
    constructor(extension, settings, ownWindow, toolUsed) {
        this._extension = extension;
        this._settings = settings;
        this._ownWindow = ownWindow;
        this._toolUsed = toolUsed;
    }

    enable() {
        this._enabled = true;
        this._queue = new AgentRequestQueue();
        if (!sessionState.has(this._extension))
            sessionState.set(this._extension, {recent: [], permissions: new AgentPermissions()});
        ({recent: this._recent, permissions: this._permissions} = sessionState.get(this._extension));
        this._active = this._prompt = null;
        this._pumpId = 0;
        this._clipboardVersion = 0;
        this._mcpPath = GLib.build_filenamev([GLib.get_user_data_dir(), 'andromeda', 'agents', 'plugin', 'mcp.py']);
        this._actions = new ShellActions(this._extension, this._settings);
        this._actions.enable();
        this._selected = new SelectedText();
        this._selected.enable();
        this._selection = global.display.get_selection();
        this._selection.connectObject('owner-changed', (_selection, type) => {
            if (type === CLIPBOARD)
                this._clipboardVersion++;
        }, this);
        this._settings.connectObject('changed::agents-access', () => {
            if (!this.access())
                this._permissions.clearProcesses();
            this.sync();
        },
            'changed::addon-agents', () => this.sync(), 'changed::agents-grants', () => this.sync(), this);
        global.display.connectObject('in-fullscreen-changed', () => this._syncPrompt(), this);
        this._controller = global.backend.get_remote_access_controller();
        this._controller?.connectObject('new-handle', (_controller, handle) => {
            if (this._prompt && isControlType(GObject.type_name_from_instance(handle)))
                this._finish(this._prompt.request, refuse(CANNOT_ASK));
        }, this);
        Main.layoutManager.connectObject('monitors-changed', () => this._syncPrompt(),
            'system-modal-opened', () => this._syncPrompt(), this);
    }

    access() {
        return this._settings.get_boolean('agents-access');
    }

    recent() {
        return JSON.stringify(this._recent);
    }

    _available() {
        return this._enabled && this.access() && this._settings.get_boolean('addon-agents') &&
            isUserSession(Main.sessionMode) && !Main.sessionMode.isLocked && !Main.screenShield?.locked;
    }

    _fullscreen() {
        return Main.layoutManager.monitors.some(monitor => monitor.inFullscreen);
    }

    _grants(caller) {
        const choice = this._permissions.processChoice(caller);
        if (choice === false || !caller.persistent)
            return choice;
        return savedGrants(unpackGrantValues(this._settings.get_value('agents-grants')), caller.key);
    }

    sync() {
        for (const request of this._queue.requests) {
            if (!this._available()) {
                this._finish(request, refuse(UNAVAILABLE));
            } else if (request.caller) {
                const {grant} = request.definition;
                const grants = this._grants(request.caller);
                if ((request.approved && grants === null) || (grant && grants && !grants.includes(grant)))
                    this._finish(request, refuse(GRANT_OFF));
            }
        }
    }

    call(tool, json, invocation) {
        const respond = result => invocation.return_value(new GLib.Variant('(s)', [JSON.stringify(result)]));
        if (!this._available()) {
            respond(refuse(UNAVAILABLE));
            return;
        }
        const parsed = parseCall(tool, json);
        if (parsed.error) {
            respond(refuse(parsed.error));
            return;
        }
        const request = {...parsed, respond, cancellable: new Gio.Cancellable(), deadline: now() + CALL_MS,
            caller: null, approved: false, watch: 0, timer: 0};
        if (!this._queue.add(request)) {
            respond(refuse(BUSY));
            return;
        }

        try {
            const sender = invocation.get_sender();
            const bus = invocation.get_connection();
            request.watch = Gio.bus_watch_name_on_connection(bus, sender, Gio.BusNameWatcherFlags.NONE, null,
                () => this._finish(request, refuse('The calling process left the bus')));
            request.timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, CALL_MS, () => {
                request.timer = 0;
                this._finish(request, refuse('The desktop request timed out'));
                return GLib.SOURCE_REMOVE;
            });
            bus.call('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus',
                'GetConnectionUnixProcessID', new GLib.Variant('(s)', [sender]), new GLib.VariantType('(u)'),
                Gio.DBusCallFlags.NONE, 5000, request.cancellable, (connection, result) => {
                    try {
                        const [pid] = connection.call_finish(result).deepUnpack();
                        if (this._queue.requests.has(request))
                            this._identify(request, pid);
                    } catch {
                        this._finish(request, refuse("Couldn't identify the calling process"));
                    }
                });
        } catch {
            this._finish(request, refuse("Couldn't identify the calling process"));
        }
    }

    _identify(request, pid) {
        const processes = callerProcesses(pid, this._mcpPath);
        const caller = chooseCaller(processes, this._mcpPath);
        if (!caller) {
            this._finish(request, refuse("Couldn't identify the calling process"));
            return;
        }
        caller.start = processes.find(process => process.pid === caller.pid).start;
        caller.ancestors = processes.map(process => process.pid);
        if (!this._queue.identify(request, caller)) {
            this._finish(request, refuse(BUSY));
            return;
        }
        request.approved = Array.isArray(this._grants(caller));
        this._schedule();
    }

    _schedule() {
        if (!this._enabled || this._active || this._pumpId || !this._queue.next)
            return;
        this._pumpId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._pumpId = 0;
            const request = this._queue.next;
            if (request) {
                this._active = request;
                this._advance(request);
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _finish(request, result) {
        if (!this._queue.remove(request))
            return;
        if (request.timer)
            GLib.source_remove(request.timer);
        if (request.watch)
            Gio.bus_unwatch_name(request.watch);
        request.cancellable.cancel();
        try {
            if (this._prompt?.request === request)
                this._closePrompt();
            if (result.ok) {
                this._recent.unshift({agent: request.caller.key, tool: request.tool, time: Date.now()});
                this._recent.splice(RECENT_LIMIT);
                this._toolUsed(request);
            }
        } finally {
            if (this._active === request) {
                if (request.tool === 'read_selection')
                    this._selected.cancelRead();
                this._active = null;
            }
            request.respond(result);
            this._schedule();
        }
    }

    _advance(request) {
        try {
            const {caller, definition} = request;
            if (!this._current(request))
                return;
            if (processStart(processStat(caller.pid)) !== caller.start) {
                this._finish(request, refuse('The calling process has ended'));
                return;
            }
            const grants = this._grants(caller);
            if (grants === false) {
                this._finish(request, refuse(USER_NO));
            } else if (!definition.grant && this._permissions.isCoolingDown(caller.key, now())) {
                this._finish(request, refuse(DECLINED));
            } else if (grants === null) {
                this._ask(request, true);
            } else if (definition.grant) {
                if (grants.includes(definition.grant))
                    this._execute(request);
                else
                    this._finish(request, refuse(GRANT_OFF));
            } else {
                this._ask(request, false);
            }
        } catch {
            this._finish(request, refuse('The desktop request could not be completed'));
        }
    }

    _window(id, caller) {
        const windows = global.display.get_tab_list(Meta.TabList.NORMAL_ALL_MRU, null)
            .filter(window => !window.skip_taskbar && !isHiddenPlayerWindow(window));
        if (id !== undefined)
            return windows.find(window => window.get_stable_sequence() === id);
        return windows.find(window => !caller.ancestors.includes(window.get_pid()) && !this._ownWindow(caller, window));
    }

    _describe(request) {
        const {tool, args, caller, definition} = request;
        const agent = agentName(caller.key);
        const body = definition.reads ? `${agent} asks for this once. What it gets may be sent to its online service.`
            : `${agent} asks for this once.`;
        if (tool === 'see_window' || tool === 'close_window') {
            const window = this._window(args.id, caller);
            if (!window)
                return {error: MISSING_WINDOW};
            if (tool === 'see_window' && window.minimized)
                return {error: 'That window is minimized'};
            if (tool === 'see_window' && !window.get_compositor_private()?.mapped)
                return {error: "That window isn't showing. It may be on another desk"};
            const name = plainName(window.get_title() || '') || 'Untitled window';
            const title = tool === 'see_window' ? `Let ${agent} see “${name}”?` : `Let ${agent} close “${name}”?`;
            return {title, body, window, id: window.get_stable_sequence()};
        }
        if (tool === 'read_clipboard')
            return {title: `Let ${agent} read your clipboard?`, body, clipboardVersion: this._clipboardVersion};
        if (tool === 'set_volume')
            return {title: `Let ${agent} set the volume to ${args.percent}%?`, body};
        if (tool === 'set_dark_style')
            return {title: args.on ? `Let ${agent} turn on dark style?` : `Let ${agent} turn off dark style?`, body};
        return {title: args.on ? `Let ${agent} turn on Do Not Disturb?` : `Let ${agent} turn off Do Not Disturb?`, body};
    }

    _ask(request, first) {
        if (this._underControl() || this._fullscreen() || Main.modalCount || global.stage.get_grab_actor()) {
            this._finish(request, refuse(CANNOT_ASK));
            return;
        }
        const agent = agentName(request.caller.key);
        const details = first ? {title: `Let ${agent} use your desktop?`,
            body: 'Choose what it can use. Anything it reads may be sent to its online service.'} : this._describe(request);
        if (details.error) {
            this._finish(request, refuse(details.error));
            return;
        }
        const prompt = {request, first, details, dialog: null, timer: 0};
        const dialog = new AccessDialog(this._extension, request.caller.key, details.title, details.body, first,
            (allowed, grants) => this._answer(prompt, allowed, grants));
        this._prompt = prompt;
        prompt.dialog = dialog;
        dialog.openedAt = now();
        if (!dialog.open()) {
            this._finish(request, refuse(CANNOT_ASK));
            return;
        }
        const deadline = promptDeadline(dialog.openedAt, request.deadline);
        prompt.timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, Math.max(1, deadline - now()), () => {
            prompt.timer = 0;
            // A call that had waited in the queue can run out before the user had the full minute.
            if (now() >= dialog.openedAt + PROMPT_MS)
                this._recordDenial(prompt);
            this._finish(request, refuse(USER_NO));
            return GLib.SOURCE_REMOVE;
        });
    }

    _closePrompt() {
        const {dialog, timer} = this._prompt;
        this._prompt = null;
        if (timer)
            GLib.source_remove(timer);
        if (dialog.state === ModalDialog.State.CLOSED)
            dialog.destroy();
        else
            dialog.close();
    }

    _syncPrompt() {
        if (this._prompt && (this._underControl() || this._fullscreen() || Main.modalCount > 1))
            this._finish(this._prompt.request, refuse(CANNOT_ASK));
    }

    _underControl() {
        if (this._extension._features.get('agent-control')?.active)
            return true;
        const stock = Main.panel.statusArea.screenSharing;
        return !!stock && [...stock._handles].some(handle => isControlType(GObject.type_name_from_instance(handle)));
    }

    controlChanged() {
        this._syncPrompt();
    }

    _recordDenial({request: {caller}, first}) {
        if (first)
            this._permissions.choose(caller, false);
        else
            this._permissions.refused(caller.key, now());
    }

    _answer(prompt, allowed, grants) {
        if (this._prompt !== prompt)
            return;
        const {request, first, details} = prompt;
        this.sync();
        this._syncPrompt();
        if (this._prompt !== prompt)
            return;
        if (now() >= promptDeadline(prompt.dialog.openedAt, request.deadline) || !allowed) {
            this._recordDenial(prompt);
            this._finish(request, refuse(USER_NO));
            return;
        }
        try {
            const {caller} = request;
            if (processStart(processStat(caller.pid)) !== caller.start) {
                this._finish(request, refuse('The calling process has ended'));
                return;
            }
            this._closePrompt();
            if (!this._current(request))
                return;
            if (first) {
                if (caller.persistent) {
                    const values = unpackGrantValues(this._settings.get_value('agents-grants'));
                    const updated = {...values, [caller.key]: grants};
                    if (!this._settings.set_value('agents-grants', new GLib.Variant('a{sas}', updated))) {
                        this._finish(request, refuse("Couldn't save your desktop permissions"));
                        return;
                    }
                } else {
                    this._permissions.choose(caller, grants);
                }
                request.approved = true;
                if (this._queue.requests.has(request))
                    this._advance(request);
            } else {
                this._permissions.allowed(caller.key);
                this._execute(request, details);
            }
        } catch {
            this._finish(request, refuse('The desktop request could not be completed'));
        }
    }

    _current(request) {
        if (!this._queue.requests.has(request))
            return false;
        if (!this._available()) {
            this._finish(request, refuse(UNAVAILABLE));
        } else if (now() >= request.deadline) {
            this._finish(request, refuse('The desktop request timed out'));
        } else {
            const {caller, definition: {grant}} = request;
            const grants = this._grants(caller);
            if (request.approved && (!grants || (grant && !grants.includes(grant)))) {
                this._finish(request, refuse(GRANT_OFF));
                return false;
            }
            return true;
        }
        return false;
    }

    _execute(request, details) {
        if (!this._current(request))
            return;
        const grants = this._grants(request.caller);
        if (!grants || (request.definition.grant && !grants.includes(request.definition.grant))) {
            this._finish(request, refuse(GRANT_OFF));
            return;
        }
        request.approved = true;
        this._perform(request, details).then(result => {
            if (this._current(request))
                this._finish(request, result);
        }).catch(() => this._finish(request, refuse('The desktop request could not be completed')));
    }

    async _perform(request, details) {
        const {tool, args, cancellable} = request;
        const actions = this._actions;
        switch (tool) {
        case 'read_selection': {
            const result = await this._selected.read({maxChars: TEXT_LIMIT, anyAge: true});
            return result ? fromDesktop(result.text, result.truncated) : refuse('There is no selected text');
        }
        case 'list_windows':
            return success(`${CONTENT_NOTICE}\n${cutList(actions.listWindows().map(({id, title, appName, desk, focused}) =>
                ({id, title, appName, desk: desk === null ? null : desk + 1, focused})))}`);
        case 'list_desks':
            return success(cutList(actions.listDesks().map(desk => ({...desk, index: desk.index + 1}))));
        case 'open_app': {
            const {app, suggestions} = findApp(actions.listApps(), args.name);
            if (app) {
                request.appName = app.name;
                return actionResult(actions.openApp(app.id), 'Opened the app');
            }
            return refuse(suggestions.length ? `No exact match. Matching apps: ${suggestions.join(', ')}` : 'No matching app');
        }
        case 'open_file':
            return this._openFile(request);
        case 'switch_window':
            return actionResult(actions.activateWindow(args.id), 'Switched windows', MISSING_WINDOW);
        case 'switch_desk':
            return actionResult(actions.activateDesk(args.index - 1), 'Switched desks', 'That desk is no longer available');
        case 'read_clipboard':
            return this._readClipboard(details.clipboardVersion, cancellable);
        case 'see_window':
        case 'close_window': {
            const {window, id} = details;
            if (this._window(id, request.caller) !== window)
                return refuse(CHANGED);
            if (tool === 'close_window')
                return actionResult(actions.closeWindow(id), 'Asked the window to close');
            return this._seeWindow(window);
        }
        case 'set_dark_style':
            return actionResult(actions.setDarkStyle(args.on), args.on ? 'Turned on dark style' : 'Turned off dark style');
        case 'set_do_not_disturb':
            return actionResult(actions.setDoNotDisturb(args.on), args.on ? 'Turned on Do Not Disturb' : 'Turned off Do Not Disturb');
        case 'set_volume':
            return actionResult(actions.setVolume(args.percent / 100), `Set the volume to ${args.percent}%`);
        }
        return refuse('Unknown desktop tool');
    }

    async _openFile(request) {
        let file;
        try {
            const path = filePath(request.args.path, GLib.get_home_dir());
            file = path && await resolveFile(path, request.cancellable);
        } catch {
            return refuse(FILE_REFUSED);
        }
        if (!file || !this._current(request))
            return refuse(FILE_REFUSED);
        try {
            const launched = await io(Gio.AppInfo, 'launch_default_for_uri_async', 'launch_default_for_uri_finish',
                file.get_uri(), global.create_app_launch_context(0, -1), request.cancellable);
            return actionResult(launched, 'Opened the file');
        } catch {
            return refuse("Couldn't open that file with its default app");
        }
    }

    async _readClipboard(version, cancellable) {
        if (version !== this._clipboardVersion)
            return refuse(CHANGED);
        const types = St.Clipboard.get_default().get_mimetypes(St.ClipboardType.CLIPBOARD) ?? [];
        const mime = TEXT_TYPES.find(type => types.includes(type));
        if (!mime || types.some(type => type.toLowerCase() === 'x-kde-passwordmanagerhint'))
            return refuse(NO_CLIPBOARD);
        const stream = Gio.MemoryOutputStream.new_resizable();
        try {
            await io(this._selection, 'transfer_async', 'transfer_finish', CLIPBOARD, mime, TEXT_BYTES, stream, cancellable);
            stream.close(null);
            if (version !== this._clipboardVersion)
                return refuse(CHANGED);
            const bytes = stream.steal_as_bytes();
            const text = new TextDecoder().decode(bytes.get_data());
            return text && !isClipboardSecret(text) ? fromDesktop(text, bytes.get_size() === TEXT_BYTES) : refuse(NO_CLIPBOARD);
        } catch {
            return refuse(version !== this._clipboardVersion ? CHANGED : NO_CLIPBOARD);
        } finally {
            if (!stream.is_closed())
                stream.close(null);
        }
    }

    async _seeWindow(window) {
        if (window.minimized)
            return refuse('That window is minimized');
        const texture = windowTexture(window);
        if (!texture)
            return refuse(MISSING_WINDOW);
        const stream = Gio.MemoryOutputStream.new_resizable();
        try {
            const image = fitTexture(texture);
            await Shell.Screenshot.composite_to_stream(image, 0, 0, -1, -1, 1, null, 0, 0, 1, stream);
            stream.close(null);
            return {ok: true, image: GLib.base64_encode(stream.steal_as_bytes().get_data()), text: CONTENT_NOTICE};
        } finally {
            if (!stream.is_closed())
                stream.close(null);
        }
    }

    disable() {
        this._enabled = false;
        if (this._pumpId)
            GLib.source_remove(this._pumpId);
        this._pumpId = 0;
        this.sync();
        this._settings.disconnectObject(this);
        this._controller?.disconnectObject(this);
        global.display.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        this._selection.disconnectObject(this);
        this._selected.disable();
        this._actions.disable();
        this._selection = this._selected = this._actions = null;
    }
}
