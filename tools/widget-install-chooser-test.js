// Source-isolated picker actors and a controllable child process; no Shell or GTK session.
import {environment, Signals} from './widget-test-utils.js';

let checks = 0;
function assert(value, message) {
    if (!value) throw new Error(message);
    checks++;
}

function fixture() {
    const env = environment();
    const {bindings, display, layoutManager} = env;
    const grabs = new Set(), groups = new Set(), activated = [], children = [], events = [];
    let focus = null, spawnError = null, revokeGrab = false;
    class Actor extends env.Actor {
        _init(properties = {}) {
            super._init(properties);
            this.clutter_text = new Signals();
            this.text ??= '';
            if (properties.child) this.add_child(properties.child);
        }
        add_constraint() {}
        set_pivot_point() {}
        set_primary_icon() {}
        set_child(child) { this.add_child(child); }
        add_style_class_name() {}
        remove_style_class_name() {}
        hide() { this.alive(); this.visible = false; focus = null; events.push('hide'); }
        show() { this.alive(); this.visible = true; events.push('show'); }
        grab_key_focus() { this.alive(); focus = this; events.push('focus'); }
        ease(properties) { properties.onComplete?.(); }
        get_transition() { return null; }
    }
    class Child {
        constructor() { this.pid = String(4000 + children.length); this.exits = 0; children.push(this); }
        get_identifier() { return this.pid; }
        communicate_utf8_async(input, cancellable, callback) { this.callback = callback; }
        communicate_utf8_finish(result) {
            this.finished = true;
            if (result.error) throw result.error;
            return [true, result.stdout, result.stderr];
        }
        get_successful() { return this.successful; }
        force_exit() { this.exits++; }
        complete({uri = null, stdout = JSON.stringify(uri), stderr = '', successful = true, error} = {}) {
            this.successful = successful;
            this.callback(this, {stdout, stderr, error});
        }
    }
    const theme = new Signals({scale_factor: 1});
    layoutManager.primaryMonitor = {index: 0, x: 0, y: 0, width: 1920, height: 1080};
    const main = {...bindings.Main,
        activateWindow(window) { activated.push(window); },
        pushModal(actor, options) {
            assert(actor.visible && options.actionMode === 1, 'modal grab belongs to the visible picker');
            const grab = new Signals({is_revoked: () => revokeGrab});
            grabs.add(grab); events.push('push'); return grab;
        },
        popModal(grab) {
            assert(grabs.delete(grab), 'only a held grab is popped');
            events.push('pop');
        }};
    const registry = new Signals({async rescan() {}});
    const prepared = [], errors = [];
    const {WidgetPicker} = env.load('features/widgetPicker.js', 'WidgetPicker', {
        Gio: {...bindings.Gio, SubprocessFlags: {STDOUT_PIPE: 1, STDERR_PIPE: 2},
            Subprocess: {new(argv, flags) {
                assert(argv.join() === 'gjs,-m,/ext/widget-installer.js' && flags === 3,
                    'chooser launches the existing helper with output pipes');
                if (spawnError) throw spawnError;
                return new Child();
            }}},
        St: {...bindings.St, Widget: Actor, BoxLayout: Actor, Button: Actor, Label: Actor,
            Icon: Actor, Bin: Actor, Entry: Actor, ScrollView: Actor,
            PolicyType: {NEVER: 0, AUTOMATIC: 1}, ThemeContext: {get_for_stage: () => theme}},
        Clutter: {...bindings.Clutter, FixedLayout: class {}, BinLayout: class {}, BindConstraint: class {},
            BindCoordinate: {SIZE: 0}, Orientation: {VERTICAL: 1}, ActorAlign: {CENTER: 0, END: 1}},
        Atk: {StateType: {HORIZONTAL: 1}, Role: {DIALOG: 1}},
        Shell: {ActionMode: {POPUP: 1}}, Main: main,
        global: {...bindings.global, focus_manager: {
            add_group: actor => groups.add(actor), remove_group: actor => groups.delete(actor)}},
        isLightShell: () => false, connectShellStyle() {}, disconnectShellStyle() {},
        allWidgets: () => [], thirdPartyWidgets: registry, weatherClient: () => null, focusAvailability: new Signals(),
        contactsSource: {ref: () => () => {}}, addSoftShadow() {},
        easeActor() {}, motionTime: value => value, STANDARD_DECELERATE: [],
    });
    // Keep the real construction/destruction paths; preview rendering is covered by widgets-test.js.
    WidgetPicker.prototype._refresh = () => {};
    WidgetPicker.prototype._prepareInstall = uri => prepared.push(uri);
    WidgetPicker.prototype._inlineCard = message => errors.push(message);
    env.settings.enable_animations = false;
    const feature = {_enabled: true, _extension: {path: '/ext'}, _dialogs: new Set()};
    const picker = new WidgetPicker(feature).open();
    env.tick(0);
    events.length = 0;
    const handlers = () => display.signals.filter(signal => signal.signal === 'window-created');
    const start = () => {
        events.length = 0;
        const grab = picker._grab;
        picker._chooseInstall();
        assert(!picker.visible && !picker._grab && !grabs.size && !grab.signals.length,
            'starting the chooser hides the whole picker and releases its grab and grab signals');
        assert(events.indexOf('pop') < events.indexOf('hide'), 'the modal grab is popped before hiding');
        assert(handlers().length === 1 && picker._chooserWindowId,
            'one window-created handler is tracked on the picker');
        assert(!env.timers.size && !env.laters.size && !env.idles.size, 'the chooser waits without polling or timers');
        return children.at(-1);
    };
    const restored = () => {
        assert(picker.visible && grabs.has(picker._grab) && grabs.size === 1,
            'completion shows the picker and reacquires exactly one modal grab');
        assert(focus === (picker.entry ?? picker.closeButton), 'completion restores picker key focus');
        assert(!picker._chooser && !handlers().length, 'completion clears the child and window-created handler');
        assert(display.signals.filter(signal => signal.signal === 'workareas-changed').length === 1,
            'completion preserves the work-area close handler without duplicates');
    };
    const cleanup = () => {
        picker.destroy();
        assert(!display.signals.length && !layoutManager.signals.length && !theme.signals.length &&
            !registry.signals.length && !feature._dialogs.size && !groups.size && !grabs.size && !env.timers.size,
        'destroy releases all picker signals, dialogs, focus groups, grabs and sources');
    };
    return {picker, feature, children, activated, display, grabs, prepared, errors, start, restored, cleanup,
        handlers, setSpawnError: error => { spawnError = error; }, setRevokeGrab: () => { revokeGrab = true; }};
}

{
    const f = fixture(), child = f.start();
    f.picker._chooseInstall();
    assert(f.children.length === 1 && f.handlers().length === 1, 'a second request cannot launch another chooser');
    const other = new Signals({get_pid: () => Number(child.pid) + 1});
    f.display.emit('window-created', other);
    other.emit('shown');
    assert(!f.activated.length && !other.signals.length, 'another process window is not activated');
    const window = new Signals({get_pid: () => Number(child.pid)});
    f.display.emit('window-created', window);
    assert(!f.activated.length && window.signals.length === 1,
        'the helper window waits until it is shown (no stack position at creation)');
    window.emit('shown');
    assert(f.activated.length === 1 && f.activated[0] === window && !window.signals.length,
        'the shown helper window is activated once by its numeric pid');
    const late = new Signals({get_pid: () => Number(child.pid)});
    f.display.emit('window-created', late);
    child.complete({uri: 'file:///tmp/example.widget'});
    f.restored();
    assert(f.prepared.join() === 'file:///tmp/example.widget', 'a chosen URI still reaches _prepareInstall');
    assert(!late.signals.length, 'chooser exit drops a pending shown handler');
    f.display.emit('window-created', window);
    assert(f.activated.length === 1, 'completed chooser no longer activates windows');
    const next = f.start();
    next.complete();
    f.restored();
    assert(f.prepared.length === 1, 'canceling a later chooser does not repeat the previous selection');
    f.cleanup();
}

for (const result of [
    {},
    {successful: false, stderr: 'Chooser failed'},
    {error: new Error('Read failed')},
    {stdout: 'invalid JSON'},
]) {
    const f = fixture(), child = f.start();
    child.complete(result);
    f.restored();
    assert(child.finished && !f.prepared.length, 'canceled and failed choosers finish without preparing a widget');
    assert(f.errors.length === (Object.keys(result).length ? 1 : 0), 'chooser errors remain visible in the restored picker');
    f.cleanup();
}

{
    const f = fixture(), child = f.start();
    f.feature._enabled = false;
    for (const dialog of [...f.feature._dialogs]) dialog.destroy();
    assert(child.exits === 1 && !f.picker._chooser && !f.handlers().length,
        'destroy during a chooser force-exits the helper and disconnects its window handler');
    assert(f.picker._installerCancel.is_cancelled(), 'destroy cancels pending installer work');
    child.complete({uri: 'file:///tmp/too-late.widget'});
    assert(child.finished && !f.grabs.size && !f.prepared.length && !f.errors.length,
        'late child completion after destroy cannot restore or access disposed picker actors');
    f.cleanup();
}

{
    const f = fixture(), child = f.start();
    f.picker.close();
    assert(f.picker.destroyed && child.exits === 1 && !f.handlers().length,
        'closing the hidden picker destroys it and stops the helper immediately');
    child.complete();
    f.cleanup();
}

{
    const f = fixture();
    f.setSpawnError(new Error('Spawn failed'));
    f.picker._chooseInstall();
    f.restored();
    assert(f.errors.length === 1, 'spawn failure leaves a visible picker with an error');
    f.cleanup();
}

{
    const f = fixture(), child = f.start();
    f.picker.entry = null;
    child.complete();
    f.restored();
    f.display.emit('workareas-changed');
    assert(f.picker.destroyed, 'the restored work-area handler still closes the picker');
    f.cleanup();
}

{
    const f = fixture(), child = f.start();
    f.setRevokeGrab();
    child.complete({uri: 'file:///tmp/revoked.widget'});
    assert(f.picker.destroyed && !f.prepared.length && !f.handlers().length && !f.grabs.size,
        'a revoked replacement grab closes the picker without preparing a widget');
    f.cleanup();
}

print(`widget install chooser: ${checks} checks passed`);
