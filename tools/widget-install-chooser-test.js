// Source-isolated picker actors and a controllable child process; no Shell or GTK session.
import {environment, plain, Signals} from './widget-test-utils.js';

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
            this.clutter_text = new Signals({set(values) { Object.assign(this, values); }});
            this.pseudoClasses = new Set();
            this.text ??= '';
            if (properties.child) this.add_child(properties.child);
        }
        add_constraint() {}
        set_pivot_point() {}
        set_primary_icon() {}
        set_child(child) { this.add_child(child); }
        insert_child_at_index(child, index) { this.children.splice(index, 0, child); child.parent = this; }
        destroy_all_children() { for (const child of [...this.children]) child.destroy(); }
        add_style_class_name() {}
        remove_style_class_name() {}
        add_style_pseudo_class(name) { this.pseudoClasses.add(name); }
        remove_style_pseudo_class(name) { this.pseudoClasses.delete(name); }
        hide() { this.alive(); this.visible = false; focus = null; events.push('hide'); }
        show() { this.alive(); this.visible = true; events.push('show'); }
        grab_key_focus() { this.alive(); focus = this; events.push('focus'); }
        ease(properties) { properties.onComplete?.(); }
        get_transition() { return null; }
    }
    class ScrollView extends Actor {
        _init(properties) { super._init(properties); this.vadjustment = {value: 0}; }
    }
    class Child {
        constructor(argv) { this.argv = argv; this.pid = String(4000 + children.length); this.exits = 0; children.push(this); }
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
            FileIcon: class { constructor(properties) { Object.assign(this, properties); } },
            Subprocess: {new(argv, flags) {
                assert(flags === 3, 'chooser launches the helper with output pipes');
                if (spawnError) throw spawnError;
                return new Child(argv);
            }}},
        St: {...bindings.St, Widget: Actor, BoxLayout: Actor, Button: Actor, Label: Actor,
            Icon: Actor, Bin: Actor, Entry: Actor, ScrollView,
            PolicyType: {NEVER: 0, AUTOMATIC: 1}, ThemeContext: {get_for_stage: () => theme}},
        Clutter: {...bindings.Clutter, FixedLayout: class {}, BinLayout: class {}, BindConstraint: class {},
            BindCoordinate: {SIZE: 0}, Orientation: {VERTICAL: 1}, ActorAlign: {CENTER: 0, END: 1},
            get_default_text_direction: () => 0, TextDirection: {RTL: 1}},
        Atk: {StateType: {HORIZONTAL: 1}, Role: {DIALOG: 1}},
        Pango: {EllipsizeMode: {NONE: 0}, WrapMode: {WORD_CHAR: 0}}, TextRow: Actor,
        Shell: {ActionMode: {POPUP: 1}}, Main: main,
        global: {...bindings.global, focus_manager: {
            add_group: actor => groups.add(actor), remove_group: actor => groups.delete(actor)}},
        wantsLightClass: () => false, connectShellStyle() {}, disconnectShellStyle() {},
        allWidgets: () => [], thirdPartyWidgets: registry, weatherClient: () => null, focusAvailability: new Signals(),
        contactsSource: {ref: () => () => {}}, addSoftShadow() {},
        registerGlassProvider: () => ({update: null}), unregisterGlassProvider() {},
        easeActor() {}, motionTime: value => value, STANDARD_DECELERATE: [],
    });
    // Packaging and install-card rendering are covered by declarative-widgets-test.js.
    WidgetPicker.prototype._prepareInstall = uri => prepared.push(uri);
    const inlineCard = WidgetPicker.prototype._inlineCard;
    WidgetPicker.prototype._inlineCard = function (title) {
        if (title.startsWith("Can't install:")) errors.push(title);
        return inlineCard.call(this, title);
    };
    env.settings.enable_animations = false;
    const feature = {_enabled: true, _extension: {path: '/ext'}, _dialogs: new Set()};
    const picker = new WidgetPicker(feature).open();
    env.tick(0);
    picker._installRow.emit('clicked', 1);
    const startCard = picker.grid.children[0];
    assert(!children.length && startCard.children[0].text === 'Install a widget', 'the start card opens without a chooser');
    events.length = 0;
    const handlers = () => display.signals.filter(signal => signal.signal === 'window-created');
    const choose = kind => startCard.children[kind === 'file' ? 2 : 3].emit('clicked', 1);
    const start = (kind = 'file') => {
        events.length = 0;
        const grab = picker._grab;
        choose(kind);
        const child = children.at(-1);
        assert(child.argv.join() === `gjs,-m,/ext/widget-installer.js,${kind}`, `the ${kind} tile passes one argument to the helper`);
        assert(!picker.visible && !picker._grab && !grabs.size && !grab.signals.length,
            'starting the chooser hides the whole picker and releases its grab and grab signals');
        assert(events.indexOf('pop') < events.indexOf('hide'), 'the modal grab is popped before hiding');
        assert(handlers().length === 1 && picker._chooserWindowId,
            'one window-created handler is tracked on the picker');
        assert(!env.timers.size && !env.laters.size && !env.idles.size, 'the chooser waits without polling or timers');
        return child;
    };
    const restored = () => {
        assert(picker.visible && grabs.has(picker._grab) && grabs.size === 1,
            'completion shows the picker and reacquires exactly one modal grab');
        assert(focus === (picker.entry ?? picker.closeButton), 'completion restores picker key focus');
        assert(!picker._chooser && !handlers().length, 'completion clears the child and window-created handler');
        assert(picker._installRow.pseudoClasses.has('checked'), 'completion keeps Install checked');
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
        choose, startCard, handlers, setSpawnError: error => { spawnError = error; }, setRevokeGrab: () => { revokeGrab = true; }};
}

{
    const f = fixture(), child = f.start();
    f.choose('folder');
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
    const next = f.start('folder');
    next.complete();
    f.restored();
    assert(f.prepared.length === 1, 'canceling a later chooser does not repeat the previous selection');
    assert(f.picker.grid.children[0] === f.startCard && !f.startCard.destroyed, 'chooser cancel restores the same start card');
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
    f.choose('file');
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

// Exercise the helper's window contract without a display or session bus.
const runHelper = new Function('Gtk', 'Gio', 'GLib', 'ARGV', 'print', plain('widget-installer.js'));
const packageUri = 'file:///tmp/Hello.andromeda-widget';
for (const [kind, response, uri] of [
    ['file', 'choose', packageUri], ['file', 'activate', packageUri], ['folder', 'choose', 'file:///tmp/Hello'],
    ['folder', 'cancel', null], ['file', 'close', null],
]) {
    const replies = [], events = [];
    let window;
    class Application extends Signals {
        run(args) {
            assert(!args.length && this.flags === 1, 'the helper consumes its mode and keeps NON_UNIQUE');
            this.emit('activate');
            assert(events.join() === 'hold,present' && window.application === this, 'a held application presents its own window');
            const {child: chooser, header, defaultWidget} = window;
            const choose = header.end, cancel = header.start;
            assert(window.title === `Choose widget ${kind}` && window.default_width === 760 && window.default_height === 520 &&
                chooser instanceof FileChooserWidget && chooser.action === (kind === 'file' ? 1 : 2),
            `the ${kind} window contains the expected chooser`);
            assert(cancel.label === 'Cancel' && choose.label === 'Choose' && choose.cssClass === 'suggested-action' &&
                defaultWidget === choose, 'the header packs Cancel at the start and the default Choose button at the end');
            assert(kind === 'file' ? chooser.filters.length === 1 && chooser.filters[0].name === 'Andromeda widgets' &&
                chooser.filters[0].pattern === '*.andromeda-widget' : !chooser.filters.length, 'only the file chooser filters packages');
            choose.emit('clicked');
            assert(!replies.length && events.join() === 'hold,present', 'Choose waits for a selection');
            chooser.file = {get_uri: () => uri ?? packageUri};
            if (response === 'choose') choose.emit('clicked');
            if (response === 'activate') chooser.activate_file();
            if (response === 'cancel') cancel.emit('clicked');
            if (response === 'close') assert(window.emit('close-request') === true, 'close-request handles window closure');
            window.emit('close-request');
        }
        hold() { events.push('hold'); }
        release() { events.push('release'); }
        quit() { events.push('quit'); }
    }
    class ApplicationWindow extends Signals {
        constructor(properties) { super(properties); window = this; }
        set_titlebar(header) { this.header = header; }
        set_default_widget(button) { this.defaultWidget = button; }
        set_child(child) { this.child = child; }
        present() { events.push('present'); }
        destroy() { events.push('destroy'); }
    }
    class HeaderBar {
        pack_start(button) { this.start = button; }
        pack_end(button) { this.end = button; }
    }
    class Button extends Signals {
        add_css_class(name) { this.cssClass = name; }
    }
    class FileChooserWidget extends Signals {
        constructor(properties) { super(properties); this.filters = []; this.file = null; }
        add_filter(filter) { this.filters.push(filter); }
        get_file() { return this.file; }
        activate_file() { window.defaultWidget.emit('clicked'); }
    }
    class FileFilter extends Signals {
        add_pattern(pattern) { this.pattern = pattern; }
    }
    runHelper({Application, ApplicationWindow, HeaderBar, Button, FileChooserWidget, FileFilter,
        FileChooserAction: {OPEN: 1, SELECT_FOLDER: 2}},
        {ApplicationFlags: {NON_UNIQUE: 1}}, {set_prgname() {}, set_application_name() {}}, [kind], reply => replies.push(reply));
    assert(replies.join() === JSON.stringify(uri) && events.join() === 'hold,present,destroy,release,quit',
        `the ${kind} chooser sends one JSON reply and quits on ${response}`);
}

print(`widget install chooser: ${checks} checks passed`);
