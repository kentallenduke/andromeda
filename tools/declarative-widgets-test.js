import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import PangoCairo from 'gi://PangoCairo';
import {manifestBase, invalidManifests, invalidNodes, invalidUris, invalidCommands} from './widget-sdk-cases.js';

import {parseManifest, parseLayout, parseAction, pickLayout, relativePath, treeShape,
    ROLES, RADII, TYPE_SCALE, MAX_DOCUMENT, installLabel, mergeWidgets, missingWidget, CommandQueue} from '../lib/widgets/declarativeModel.js';
import {packageProcess, runCommand, userWidgetRoot, widgetCache, packageHelper} from '../lib/widgets/thirdPartyIO.js';
import {singleLineText} from '../lib/widgets/text.js';
import {noteAttributes} from '../lib/notesRender.js';
import {isUserSession} from '../lib/sessionMode.js';

const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const read = path => new TextDecoder().decode(root.resolve_relative_path(path).load_contents(null)[1]);
const plain = path => read(path).replace(/^import[^;]+;\n/gmu, '').replaceAll('export ', '')
    .replaceAll('import.meta.url', JSON.stringify(root.resolve_relative_path(path).get_uri()));
let checks = 0;
function assert(value, message) {
    if (!value) throw new Error(message);
    checks++;
}
function rejects(action, reason) {
    let error;
    try { action(); } catch (caught) { error = caught; }
    assert(error && (!reason || error.message.includes(reason)), `Reject ${reason ?? 'invalid input'}: ${error?.message}`);
}
async function rejectsAsync(action, reason) {
    let error;
    try { await action(); } catch (caught) { error = caught; }
    assert(error && (!reason || error.message.includes(reason)), `Reject ${reason}: ${error?.message}`);
}
const flush = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); };
const base = manifestBase;
const manifest = patch => parseManifest({...base, ...patch}, '/tmp/com.example.Test');
const text = value => ({type: 'text', text: value, style: 'title', color: 'onSurface'});
const doc = tree => ({format: 1, layouts: {'2x1': tree}});
const layout = tree => parseLayout(doc(tree));

assert(manifest().name === 'Test', 'valid manifest');
assert(manifest({future: {anything: true}}).future === undefined, 'unknown manifest keys ignored');
assert(manifest({group: ''}).group === 'Other widgets', 'empty group defaults');
assert(manifest({commands: {refresh: {argv: ['./refresh']}}}).commands.refresh.timeout === 10, 'command timeout default');
for (const id of ['a.b.c', 'A_b.c-d.3', `a.${'b'.repeat(124)}.c`]) {
    assert(parseManifest({...base, id}, id).id === id, 'reverse-DNS ids accepted to 128 characters');
}
for (const patch of invalidManifests)
    rejects(() => manifest(patch));
rejects(() => parseManifest(base, '/tmp/com.example.Other'), 'Folder name');
rejects(() => parseManifest('x'.repeat(MAX_DOCUMENT + 1), base.id), '256 KB');
assert(manifest({commands: {go: {argv: ['/usr/bin/printf', '%s', 'a; $(touch /tmp/nope)']}}}).commands.go.argv[2].includes('$'),
    'arguments are data, with no shell interpretation');
assert(manifest({refreshOn: ['add', 'unlock', 'resume', 'add']}).refreshOn.length === 3, 'event-only refresh list');
for (const path of ['layout.json', 'data/layout.json', './program']) assert(relativePath(path), 'relative package path');
for (const path of ['/tmp/a', '../a', 'a/../b', 'a\\b', 'a\0b', 'a//b']) assert(!relativePath(path), 'unsafe package path');

assert(Object.keys(RADII).join() === 'none,small,medium,large,full' && RADII.small === 8 && RADII.medium === 16 && RADII.large === 24,
    'radius tokens');
assert(Object.keys(TYPE_SCALE).join() === 'display,headline,title,body,label', 'fixed type scale');
for (const role of ROLES) assert(layout({...text('Role'), color: role}).layouts['2x1'].color === role, `${role} accepted`);
for (const radius of Object.keys(RADII)) assert(layout({...text('Radius'), radius}).layouts['2x1'].radius === radius, `${radius} accepted`);
for (const node of [{type: 'row', padding: 32, spacing: 32, children: [text('Row')]},
    {type: 'column', children: [{type: 'spacer'}, text('Column')]}, {type: 'stack', children: [{...text('Stack'), align: 'end', valign: 'center'}]},
    {type: 'icon', name: 'computer-symbolic', size: 96}, {type: 'icon', file: 'icon.svg', size: 12},
    {type: 'image', file: 'image.png', fit: 'cover', radius: 'large', width: 200, height: 100},
    {type: 'progress', value: 0, shape: 'linear'}, {type: 'progress', value: 1, shape: 'circular'},
    {type: 'button', label: 'Refresh', icon: 'view-refresh-symbolic', action: {type: 'refresh'}}])
    assert(layout(node).layouts['2x1'].type === node.type, `vocabulary: ${node.type}`);
for (const bad of invalidNodes) {
    const parsed = layout({type: 'column', children: [text('Safe'), bad]});
    assert(parsed.layouts['2x1'].children.length === 1 && parsed.warnings.length, 'bad subtree dropped, valid sibling retained');
}
rejects(() => layout({type: 'unknown'}), 'No renderable');
rejects(() => layout({...text('Hidden'), visible: false}), 'No renderable');
assert(layout({...text('<b>plain</b>'), css: 'color:red', markup: true}).layouts['2x1'].text === '<b>plain</b>', 'plain text, ignored CSS/markup');
const many = layout({type: 'column', children: Array.from({length: 201}, () => text('x'))});
assert(many.layouts['2x1'].children.length === 199 && many.warnings.includes('Layout exceeds 200 nodes'), '200-node budget');
let deep = text('deep');
for (let i = 0; i < 12; i++) deep = {type: 'column', children: [deep]};
assert(layout({type: 'row', children: [text('Safe'), deep]}).warnings.includes('Layout exceeds depth 12'), 'depth budget');
const images = layout({type: 'column', children: Array.from({length: 5}, () => ({type: 'image', file: 'photo.png'}))});
assert(images.layouts['2x1'].children.length === 4 && images.warnings.length, 'four-image budget per tree');
rejects(() => parseLayout(JSON.stringify(doc(text('x'))) + ' '.repeat(MAX_DOCUMENT)), '256 KB');
rejects(() => parseLayout({...doc(text('x')), background: 'primary'}), 'surface role');
rejects(() => parseLayout({...doc(text('x')), format: 2}), 'format');
assert(layout(text('x')).background === 'surfaceContainer', 'default surface');
const choices = {'1x1': text('small'), '2x1': text('wide'), '2x2': text('square'), '4x2': text('large')};
for (let w = 1; w <= 8; w++) for (let h = 1; h <= 8; h++) {
    const result = pickLayout(choices, w, h);
    const expected = w >= 4 && h >= 2 ? '4x2' : w >= 2 && h >= 2 ? '2x2' : w >= 2 ? '2x1' : '1x1';
    assert(result.key === expected, `layout choice at ${w}x${h}`);
}
assert(pickLayout({'4x2': text('fallback')}, 1, 1).scale === .25, 'smallest fallback scales down');
for (const uri of ['https://example.com', 'http://example.com', 'mailto:a@example.com', 'file:///tmp/a'])
    assert(parseAction({type: 'open-uri', uri}).uri === uri, 'allowed URI');
for (const uri of invalidUris)
    rejects(() => parseAction({type: 'open-uri', uri}));
for (const type of ['refresh', 'open-app']) assert(parseAction({type}).type === type, 'allowed action');
assert(parseAction({type: 'command', command: 'refresh'}).command === 'refresh', 'named command action');
for (const command of invalidCommands) rejects(() => parseAction({type: 'command', command}));
assert(treeShape(text('one')) === treeShape(text('two')), 'value changes preserve actor shape');
assert(treeShape(text('one')) !== treeShape({type: 'icon', name: 'one'}), 'type changes replace actors');
assert(installLabel(null) === 'Install' && installLabel({version: '2.0'}) === 'Replace version 2.0', 'install and replace labels');
assert(installLabel({version: '1.0'}) === 'Replace version 1.0', 'equal versions remain replaceable');
const builtin = {kind: 'clock'}, external = {kind: 'x:com.example.Test'};
assert(mergeWidgets([builtin], [external, builtin]).length === 2, 'registry merge without duplicate builtins');
const missing = missingWidget('x:com.example.Gone');
assert(missing.missing && missing.title === 'com.example.Gone' && missing.minSpans.join() === '1,1', 'missing-kind definition preserves kind');

// Fake subprocess and clock exercise the same adapter used by real instances.
const timers = new Map(), children = [];
let timerId = 0, accepted = 0;
class Process {
    constructor() { children.push(this); this.success = true; }
    communicate_utf8_async(_input, _cancel, callback) { this.callback = callback; }
    communicate_utf8_finish() { return [true, this.output ?? JSON.stringify(doc(text('Updated'))), '']; }
    get_successful() { return this.success; }
    send_signal(value) { this.signal = value; }
    finish() { this.callback(this, {}); }
}
const platform = {Gio: {SubprocessFlags: Gio.SubprocessFlags, SubprocessLauncher: class {
    set_cwd(folder) { this.folder = folder; }
    spawnv(argv) { const process = new Process(); process.cwd = this.folder; process.argv = argv; return process; }
}}, GLib: {PRIORITY_DEFAULT: 0, SOURCE_REMOVE: false,
    timeout_add_seconds(_priority, timeout, callback) { const id = ++timerId; timers.set(id, {timeout, callback}); return id; },
    source_remove: id => timers.delete(id)}};
let allowed = true;
const command = {argv: ['./refresh'], timeout: 3, output: 'layout'};
const errors = [];
const queue = new CommandQueue(() => runCommand('/tmp/com.example.Test', command, () => accepted++, () => allowed, platform), error => errors.push(error.message));
queue.request('refresh'); await flush();
assert(children.length === 1 && timers.size === 1 && children[0].cwd === '/tmp/com.example.Test', 'one process, cwd and timeout');
assert(children[0].argv[0] === 'python3' && children[0].argv[1] === '-I' && children[0].argv.at(-1) === '["./refresh"]', 'isolated bounded command supervisor, literal argv');
queue.request('refresh'); queue.request('refresh');
children[0].finish(); await flush();
assert(children.length === 2 && accepted === 1 && timers.size === 1, 'many requests coalesce into one queued rerun');
const [timeoutId, timeout] = [...timers][0]; timers.delete(timeoutId); timeout.callback();
assert(children[1].signal === 15, 'timeout terminates command group through supervisor');
children[1].success = false; children[1].finish(); await flush();
assert(errors.length === 1 && errors[0].includes('timed out') && accepted === 1 && timers.size === 0, 'timeout retains previous document and removes source');
queue.request('refresh'); await flush(); allowed = false; queue.cancel();
assert(children.at(-1).signal === 15 && !timers.size, 'lock cancels active command and removes timeout');
children.at(-1).finish(); await flush();
assert(accepted === 1 && errors.length === 1, 'canceled output cannot update the widget');
queue.request('refresh'); await flush();
assert(children.length === 3, 'no command in lock or greeter');
allowed = true; queue.request('refresh'); await flush(); queue.request('refresh'); queue.destroy();
children.at(-1).finish(); await flush();
assert(children.length === 4 && !timers.size && accepted === 1, 'disable kills active command and discards rerun');
let starts = 0;
const cancelledBeforeStart = new CommandQueue(() => { starts++; return {promise: Promise.resolve(), cancel() {}}; });
cancelledBeforeStart.request('refresh'); cancelledBeforeStart.cancel(); await flush();
assert(starts === 0, 'cancellation before the microtask starts cannot launch an orphan command');
cancelledBeforeStart.destroy();

// Evaluate the real renderer against strict actors; no Shell or display is started.
class Actor {
    constructor(...args) { this._init(...args); }
    _init(props = {}) {
        this.children = []; this.handlers = []; Object.assign(this, props);
        this.clutter_text = {set(props) { Object.assign(this, props); }};
    }
    connect(name, callback) { assert(!['map', 'unmap'].includes(name), 'GNOME 51 actor signal'); this.handlers.push({name, callback}); }
    connectObject(name, callback, owner) { this.connect(name, callback); this.handlers.at(-1).owner = owner; }
    add_accessible_state() {}
    remove_accessible_state() {}
    add_child(child) { this.children.push(child); child.parent = this; }
    get_first_child() { return this.children[0]; }
    destroy_all_children() { for (const child of [...this.children]) child.destroy(); }
    destroy() {
        if (this.dead) throw new Error('Disposed actor touched');
        for (const {callback} of this.handlers.filter(handler => handler.name === 'destroy')) callback(this);
        this.destroy_all_children(); this.dead = true;
        if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this), 1);
    }
    set_style(style) { this.style = style; }
    add_style_class_name(name) { this.style_class += ` ${name}`; }
    queue_relayout() {}
    queue_repaint() { this.repaints = (this.repaints ?? 0) + 1; }
    set_allocation(box) { this.allocation = box; }
    allocate(box) { this.vfunc_allocate(box); }
    set_size(width, height) { this.width = width; this.height = height; }
    set_scale(x, y) { this.scale = [x, y]; }
    set_position(x, y) { this.x = x; this.y = y; }
    contains(actor) { return actor === this || this.children.some(child => child.contains(actor)); }
}
const registerClass = (...args) => args.at(-1);
const st = {Widget: Actor, Label: Actor, DrawingArea: Actor, BoxLayout: Actor, Button: Actor, Icon: Actor,
    Side: {TOP: 0, RIGHT: 1, BOTTOM: 2, LEFT: 3}, ThemeContext: {get_for_stage: () => ({scale_factor: 1})}};
const clutter = {ActorAlign: {START: 0, CENTER: 1, END: 2, FILL: 3}, Orientation: {HORIZONTAL: 0, VERTICAL: 1},
    BinLayout: class {}, ActorBox: class {
        constructor(coords) { Object.assign(this, coords); }
        get_width() { return this.x2 - this.x1; }
        get_height() { return this.y2 - this.y1; }
    }};
const {checklistPreviewText, label, softLineBreaks, wrappedTextHeight} = new Function('St', 'GObject', 'Clutter', 'Pango', 'ModalDialog', 'singleLineText',
    `${plain('lib/widgets/localWidget.js')}; return {checklistPreviewText, label, softLineBreaks, wrappedTextHeight};`)(
    st, {registerClass}, clutter, Pango, {ModalDialog: Actor}, singleLineText);
const {allocateScaled, widgetContentScale} = new Function('Clutter',
    `${plain('lib/widgets/resizeLayout.js')}; return {allocateScaled, widgetContentScale};`)(clutter);
const fakeGLib = {PRIORITY_DEFAULT_IDLE: 0, SOURCE_REMOVE: false,
    idle_add(_priority, callback) { const id = ++timerId; timers.set(id, {callback}); return id; }, source_remove: id => timers.delete(id)};
const actorModule = new Function('isUserSession', 'global', 'St', 'GObject', 'Atk', 'Clutter', 'Gio', 'GLib', 'Pango', 'Shell', 'Main', 'ModalDialog',
    'accessible', 'column', 'label', 'openUri', 'loadImage', 'pickLayout', 'treeShape', 'RADII', 'TYPE_SCALE',
    'packageProcess', 'widgetCache', 'allocateScaled', 'widgetContentScale', 'RevealBounds', 'RoundedBoxClip', 'meterInk', 'paintMeter', 'liveAppIcon', 'singleLineText',
    'softLineBreaks', `${plain('lib/widgets/declarative.js')}; return {DeclarativeWidget, MissingWidget};`)(
    isUserSession, {stage: {}}, st, {registerClass}, {StateType: {HORIZONTAL: 1}}, clutter, Gio, fakeGLib, Pango,
    {AppSystem: {get_default: () => ({lookup_app: () => null})}}, {sessionMode: {currentMode: 'user'}}, {},
    actor => actor, props => new Actor(props), label, () => {}, () => {}, pickLayout, treeShape, RADII, TYPE_SCALE,
    packageProcess, widgetCache, allocateScaled, widgetContentScale, class {}, class {}, () => {}, () => {},
    (_app, size, fallback) => new Actor({icon_size: size, gicon: Gio.ThemedIcon.new(fallback)}), singleLineText,
    softLineBreaks);
const {DeclarativeWidget, MissingWidget} = actorModule;
const definition = {kind: external.kind, spans: [2, 1], document: layout({type: 'column', children: [text('Before'), {type: 'progress', value: .2}]})};
const view = new DeclarativeWidget({definition, preview: true, config: {}});
const originalTree = view._tree, originalText = view._tree.children[0].actor;
view._document = layout({type: 'column', children: [text('After'), {type: 'progress', value: .8}]}); view._sync();
assert(view._tree === originalTree && originalText.text === 'After' && view._tree.children[1].actor.node.value === .8,
    'same-shape document updates text and progress without actor churn');
view._document = layout({type: 'row', children: [text('Changed shape')]}); view._sync();
assert(originalTree.actor.dead && view._tree.actor !== originalTree.actor, 'changed shape replaces actors');
view._document = parseLayout({format: 1, layouts: {'2x1': text('Small'), '4x2': text('Large')}});
view._spans.w = 4; view._spans.h = 2; view._sync();
assert(view._selected.key === '4x2' && view._tree.actor.text === 'Large', 'resize reselects layout');
view.destroy(); assert(!timers.size, 'renderer destruction clears owned deferred work');

// Compute the paint layout with real Pango and a font sized in buffer pixels.
{
    const context = PangoCairo.FontMap.get_default().create_context();
    const font = (size, family) => {
        const description = Pango.FontDescription.from_string(family ?? 'Montserrat');
        description.set_absolute_size(size * Pango.SCALE);
        return description;
    };
    const pangoLayout = value => {
        const layout = Pango.Layout.new(context);
        layout.set_text(value, -1);
        return layout;
    };
    const attachText = (actor, fontSize, bufferScale, family) => {
        actor.get_theme_node = () => ({get_font: () => font(fontSize, family), get_content_box: box => new clutter.ActorBox(box),
            get_vertical_padding: () => 0, get_horizontal_padding: () => 0, get_border_width: () => 0});
        Object.assign(actor.clutter_text, {get_resource_scale: () => bufferScale, create_pango_layout: pangoLayout,
            allocate(box) { this.box = box; }, set_scale(x, y) { this.scale = [x, y]; }});
    };
    const paintLayout = (actor, width, height, fontSize, bufferScale, family) => {
        const layout = pangoLayout(actor.text);
        layout.set_font_description(font(fontSize * bufferScale, family));
        layout.set_attributes(actor.clutter_text.attributes ?? null);
        layout.set_width(Math.round(width * bufferScale) * Pango.SCALE);
        layout.set_height(Math.round(height * bufferScale) * Pango.SCALE);
        layout.set_wrap(Pango.WrapMode.WORD_CHAR);
        layout.set_ellipsize(Pango.EllipsizeMode.END);
        return layout;
    };
    const source = 'First line\r\nSecond line\nThird line\u2029Fourth line';
    const spans = [{start: 'First line\r\n'.length, end: 'First line\r\nSecond line'.length, style: 'bold'}];
    for (const [textScale, displayScale] of [[1.25, 1], [1.25, 1.6666667], [1.5, 1.6666667], [1.5, 2]]) {
        const family = 'Adwaita Sans', fontSize = 16 * textScale;
        const bufferScale = Math.ceil(displayScale); // Clutter rounds its text buffer scale up.
        const checklist = label(source, '', 2);
        const attrs = noteAttributes(checklist.text, spans);
        const width = 340;
        attachText(checklist, fontSize, bufferScale, family);
        checklist.text = checklistPreviewText(checklist, width, checklist.text, attrs);
        checklist.clutter_text.attributes = noteAttributes(checklist.text, spans);
        const height = wrappedTextHeight(checklist, width, 2);
        const rendered = paintLayout(checklist, width, height, fontSize, bufferScale, family);
        assert(rendered.get_text() === 'First line\u2060\u2028Second line…' && rendered.get_line_count() === 2 &&
            rendered.get_pixel_size()[1] <= height * bufferScale,
        `checklist preserves the first two hard lines and shows an ellipsis at ${textScale}×${displayScale}`);
        assert(checklistPreviewText(checklist, width, 'First\u2028Second', null) === 'First\u2028Second' &&
            checklistPreviewText(checklist, width, 'First\u2028\u2028Third', null) === 'First\u2028…',
        'checklist leaves two complete lines alone and retains an empty second line when there is more text');
    }
    for (const bufferScale of [1, 2]) {
        const checklist = label('Résumé\nChecklist\nMore', '', 2);
        const spans = [{start: 0, end: 6, style: 'h2'}, {start: 7, end: 16, style: 'h1'}];
        const attrs = checklist.clutter_text.attributes = noteAttributes(checklist.text, spans);
        const original = attrs.to_string();
        attachText(checklist, 21, bufferScale);
        const budget = wrappedTextHeight(checklist, 176, 2);
        const rendered = paintLayout(checklist, 176, budget, 21, bufferScale);
        assert(rendered.get_line_count() === 2 && rendered.is_ellipsized(),
            `formatted checklist keeps two whole lines at buffer scale ${bufferScale}`);
        assert(attrs.to_string() === original, 'checklist measurement preserves the live heading attributes');

        const display = new DeclarativeWidget({definition: {...definition,
            document: layout({type: 'text', text: 'gyp gyp gyp\ngyp gyp gyp\ngyp', style: 'display', maxLines: 2})}, preview: true});
        const root = display._tree.actor;
        attachText(root, 72, bufferScale);
        const cardBox = height => new clutter.ActorBox({x1: 0, y1: 0, x2: 176, y2: height});
        const renderedText = height => {
            display.allocate(cardBox(height));
            const {box, scale = [1, 1]} = root.clutter_text;
            return {layout: paintLayout(root, box.get_width(), box.get_height(), 72, bufferScale), scale};
        };
        const compact = renderedText(80);
        const [ink] = compact.layout.get_iter().get_line_extents();
        assert(compact.scale[1] < 1 && compact.layout.get_line_count() === 1 && compact.layout.is_ellipsized() &&
            (ink.y + ink.height) * compact.scale[1] <= 80 * bufferScale * Pango.SCALE && display.allocation.get_height() === 80,
            `compact SDK display label fits one whole ellipsized line at buffer scale ${bufferScale}`);
        const tall = renderedText(300);
        assert(tall.scale[1] === 1 && tall.layout.get_line_count() === 2 && tall.layout.is_ellipsized(),
            'a larger allocation restores the requested font size and preserves the two-line cap');
        display.destroy();
    }
}

const unavailable = new DeclarativeWidget({definition: {...definition, document: null, reason: 'broken'}, preview: true});
assert(unavailable._error.text === "Can't show this widget", 'bad input creates an error card'); unavailable.destroy();
const placeholder = new MissingWidget({config: {widgetName: 'Saved name'}}, missing);
assert(placeholder.children[0].text === "Saved name isn't installed", 'missing kind uses saved display name'); placeholder.destroy();
const providerDefinition = {kind: 'p:org.example.Tasks.desktop/today', provider: true, appId: 'org.example.Tasks.desktop',
    title: "Today's tasks", spans: [2, 2], fallbackIcon: 'application-x-addon-symbolic', registry: {
        observePreview: () => () => {}, observe() { throw new Error('Picker activated a provider'); },
    }};
const providerPreview = new DeclarativeWidget({definition: providerDefinition, preview: true});
assert(providerPreview.children.length === 1 && providerPreview._error.children.length === 2 &&
    providerPreview._error.children[1].text === "Today's tasks" && providerPreview._error.children[0].gicon instanceof Gio.Icon,
    'preview-less provider uses one allocated app-icon placeholder and never subscribes to a live instance');
providerPreview.destroy();
let providerInstance, releasedProvider = false;
providerDefinition.registry.observe = (_definition, instance, callback) => {
    providerInstance = instance; callback(layout(text('Provider layout')));
    return {destroy() { releasedProvider = true; }};
};
const providerView = new DeclarativeWidget({definition: providerDefinition,
    noteItem: {id: 'desktop-item', w: 2, h: 2, config: {providerInstance: 'opaque-instance'}}});
assert(providerInstance === 'opaque-instance' && providerView._tree.actor.text === 'Provider layout',
    'shared renderer subscribes using the opaque instance in saved config');
providerView.destroy(); assert(releasedProvider, 'destroying the provider view releases its subscription');
providerDefinition.registry.observe = (_definition, _instance, callback) => {
    callback(null, false, 'Invalid layout'); return {destroy() {}};
};
const invalidProvider = new DeclarativeWidget({definition: providerDefinition,
    noteItem: {w: 2, h: 2, config: {providerInstance: 'invalid-instance'}}});
assert(invalidProvider._error.text === "Can't show this widget", 'invalid provider output without a previous layout shows the shared error card');
invalidProvider.destroy();

// Virtual directories exercise precedence, optional monitors and scan coalescing.
class Signals {
    constructor(...args) { this._init(...args); }
    _init() { this.handlers = []; }
    connectObject(name, callback, owner) { this.handlers.push({name, callback, owner}); }
    disconnectObject(owner) { this.handlers = this.handlers.filter(handler => handler.owner !== owner); }
    emit(name, ...args) { for (const handler of this.handlers.filter(entry => entry.name === name)) handler.callback(this, ...args); }
}
const monitors = new Map();
const directories = new Map([[userWidgetRoot, ['com.example.Test', 'com.example.Bad']],
    ['/usr/local/share/andromeda/widgets', ['com.example.Test']], ['/usr/share/andromeda/widgets', []]]);
const documents = new Map();
const installCalls = [];
let inspected = 0, scanStarts = 0, holdScans = false, monitorFailure = false, prepareError = null;
const scanGates = [];
documents.set(`${userWidgetRoot}/com.example.Test`, {manifest: JSON.stringify(base), layout: JSON.stringify(doc(text('One'))), preview: JSON.stringify(doc(text('Preview')))});
documents.set('/usr/local/share/andromeda/widgets/com.example.Test', documents.get(`${userWidgetRoot}/com.example.Test`));
documents.set(`${userWidgetRoot}/com.example.Bad`, {manifest: JSON.stringify({...base, id: 'com.example.Bad', format: 8})});
const registryGio = Object.create(Gio);
registryGio.File = {new_for_path: path => ({path, monitor_directory() {
    if (monitorFailure) throw new Error('Unable to find default local file monitor type');
    const monitor = new Signals(); monitor.cancel = () => { monitor.cancelled = true; }; monitors.set(path, monitor); return monitor;
}})};
const registryIO = async (operation, args) => {
    if (operation === 'prepare') {
        if (prepareError) throw prepareError;
        return {...documents.get(args[0]), folder: documents.get(args[0])?.folder ?? args[0], temporary: '/tmp/widget-stage',
            sourceFolder: args[0].endsWith('.andromeda-widget') ? undefined : args[0]};
    }
    if (operation === 'install') {
        const [folder, destination, id] = args;
        installCalls.push(args);
        directories.set(destination, [...new Set([...directories.get(destination), id])]);
        documents.set(`${destination}/${id}`, {...documents.get(folder), linkedTo: args.includes('--link') ? folder : undefined});
        return {};
    }
    if (operation === 'read') throw new Error('No cache');
    if (operation === 'remove') { directories.set(userWidgetRoot, directories.get(userWidgetRoot).filter(id => id !== args[1])); return {}; }
    if (!documents.has(args[0])) throw new Error('Missing folder');
    inspected++;
    return documents.get(args[0]);
};
const {ThirdPartyRegistry} = new Function('Gio', 'GLib', 'GObject', 'ensureDirectory', 'enumerate', 'io',
    'parseManifest', 'parseLayout', 'WIDGET_ID', 'CommandQueue', 'DeclarativeWidget', 'packageProcess', 'runCommand', 'userWidgetRoot', 'widgetCache',
    `${plain('lib/widgets/thirdParty.js')}; return {ThirdPartyRegistry};`)(
    registryGio, {...fakeGLib, PRIORITY_DEFAULT: 0, timeout_add(_priority, delay, callback) {
        const id = ++timerId; timers.set(id, {delay, callback}); return id;
    }}, {Object: Signals, registerClass, TYPE_STRING: 1}, async () => {}, async folder => {
        if (folder.path === userWidgetRoot) {
            scanStarts++;
            if (holdScans) await new Promise(resolve => scanGates.push(resolve));
        }
        if (!directories.has(folder.path)) throw new Error('Missing directory');
        return directories.get(folder.path).map(name => ({get_name: () => name,
            get_file_type: () => documents.get(`${folder.path}/${name}`)?.linkedTo ? Gio.FileType.SYMBOLIC_LINK : Gio.FileType.DIRECTORY}));
    }, () => {}, parseManifest, parseLayout, /^[A-Za-z][A-Za-z0-9_-]*(\.[A-Za-z0-9_-]+){2,}$/, CommandQueue,
    DeclarativeWidget, registryIO, runCommand, userWidgetRoot, widgetCache);
const registry = new ThirdPartyRegistry();
registry.enable({lookup_app: () => null}); await registry.ready;
assert(registry.definitions.length === 2 && registry.definitions.find(entry => entry.kind === external.kind).user, 'user wins system clash');
assert(registry.definitions.find(entry => entry.kind.endsWith('.Bad')).reason.includes('format'), 'rejected manifest remains discoverable with reason');
assert(monitors.size === 5, 'one monitor per root and winning widget directory, none per file');
const live = registry.definitions.find(entry => entry.kind === external.kind);
let updates = 0, changes = 0, previews = 0;
const subscription = registry.observe(live, 'test-instance', () => updates++);
const releasePreview = registry.observePreview(live, () => previews++);
registry.connectObject('changed', () => changes++, {});
documents.get(live.folder).layout = JSON.stringify(doc(text('Two')));
registry._dirty.add(live.folder);
await registry._scan(false);
assert(registry.definitions.includes(live) && updates === 2 && previews === 1 && changes === 0, 'file update preserves definitions and notifies live actors in place');
const previousReads = inspected;
await registry._scan(false);
assert(inspected === previousReads, 'unchanged widget folders are not reread on an incremental scan');
const unavailableDefinition = registry.definitions.find(entry => entry.kind.endsWith('.Bad'));
await registry._scan();
assert(registry.definitions.includes(unavailableDefinition), 'unchanged rejected definitions retain Remove action identity');
const monitor = monitors.get(live.folder);
monitor.emit('changed'); monitor.emit('changed');
assert(timers.size === 1 && [...timers.values()][0].delay === 250, 'directory burst coalesces at 250 ms');
monitors.get(userWidgetRoot).emit('changed', {get_path: () => live.folder}, null, Gio.FileMonitorEvent.CREATED);
assert(monitor.cancelled, 'root replacement invalidates the old directory monitor');
await registry._scan();
assert(monitors.get(live.folder) !== monitor && !monitors.get(live.folder).cancelled, 'replacement reattaches one monitor to the new directory');
const beforeScans = scanStarts, beforeChanges = changes, beforeFullReads = inspected;
holdScans = true;
let firstFinished = false, queuedFinished = false;
const firstScan = registry.rescan();
const queuedScan = registry._scan(false);
const repeatedScan = registry.rescan();
firstScan.then(() => { firstFinished = true; });
queuedScan.then(() => { queuedFinished = true; });
assert(firstScan instanceof Promise && repeatedScan === queuedScan && firstScan !== queuedScan,
    'rescan returns a completion promise and overlapping requests share one queued scan');
assert(scanGates.length === 1 && !firstFinished && !queuedFinished && !timers.size,
    'explicit rescan starts immediately, clears debounce and uses no timer');
scanGates.shift()(); await flush();
assert(firstFinished && !queuedFinished && scanGates.length === 1 && changes === beforeChanges + 1,
    'first promise resolves after changed while the queued full scan is still pending');
holdScans = false; scanGates.shift()();
await Promise.all([firstScan, queuedScan, repeatedScan]);
assert(queuedFinished && scanStarts === beforeScans + 2 && inspected === beforeFullReads + 4 && changes === beforeChanges + 2,
    'burst runs exactly two scans, upgrades the queued incremental scan and emits changed before resolving');
let removed;
registry.connectObject('removed', (_registry, kind) => { removed = kind; }, {});
await registry.remove(live);
assert(removed === live.kind, 'explicit uninstall signals desktop instance removal');
await registry.rescan();
assert(!registry.definitions.includes(live) && registry.definitions.find(entry => entry.kind === live.kind)?.user === false,
    'rescan after removal drops the user definition and discovers the system fallback without monitor events');
subscription.destroy(); releasePreview();
holdScans = true;
const interruptedScan = registry.rescan(), discardedScan = registry.rescan(), changesAtDisable = changes;
registry.disable();
await discardedScan;
holdScans = false; scanGates.shift()(); await interruptedScan;
assert(changes === changesAtDisable, 'disable settles pending rescans without publishing a cancelled scan');
assert(!timers.size && [...monitors.values()].every(entry => entry.cancelled) && !registry.definitions.length,
    'disable cancels all directory monitors, sources and definitions');

// Failed monitors must not affect discovery, picker installs or removals.
{
monitorFailure = true;
const fallback = new ThirdPartyRegistry(), fallbackLogs = [];
fallback._log = message => fallbackLogs.push(message);
fallback.enable({lookup_app: () => null}); await fallback.ready;
await fallback.rescan();
assert(fallback.definitions.length === 2 && !fallback._monitors.size &&
    fallbackLogs.filter(message => message.includes('Unable to find default local file monitor type')).length === 3,
    'monitor creation failure is nonfatal and logged once per root across repeated scans');
const addedId = 'com.example.Added', addedKind = `x:${addedId}`, addedFolder = `/tmp/widget-stage/${addedId}`;
documents.set(addedFolder, {manifest: JSON.stringify({...base, id: addedId}),
    layout: JSON.stringify(doc(text('Installed'))), preview: JSON.stringify({...doc(text('Preview')), background: 'surfaceContainerHigh'})});
const cleaned = [], pickerWarnings = [];
const pickerClutter = {ActorAlign: {START: 0, CENTER: 1, END: 2, FILL: 3}, Orientation: {HORIZONTAL: 0, VERTICAL: 1},
    FixedLayout: class {}, TextDirection: {RTL: 1}, get_default_text_direction: () => 0};
const pickerMain = {layoutManager: {primaryMonitor: {}}, sessionMode: {currentMode: 'user'}};
const {WidgetPicker, PreviewViewport, INSTALL} = new Function('isUserSession', 'St', 'GObject', 'Atk', 'Clutter', 'Gio', 'GLib', 'Pango', 'Main', 'Switch',
    'thirdPartyWidgets', 'allWidgets', 'parseManifest', 'parseLayout', 'installLabel', 'DeclarativeWidget',
    'packageProcess', 'userWidgetRoot', 'widgetCache', 'deleteTree', 'console', 'global', 'TextRow',
    `${plain('features/widgetPicker.js')}; return {WidgetPicker, PreviewViewport, INSTALL};`)(
    isUserSession, {...st, Bin: Actor}, {registerClass}, {StateType: {HORIZONTAL: 1, CHECKED: 2}, Role: {SWITCH: 1}},
    pickerClutter, Gio, fakeGLib, Pango, pickerMain,
    class extends Actor {
        _init(state) { super._init(); this.state = state; }
    }, fallback, () => fallback.definitions,
    parseManifest, parseLayout, installLabel, DeclarativeWidget, registryIO, userWidgetRoot, widgetCache,
    async file => { cleaned.push(file.get_path()); }, {warn: message => pickerWarnings.push(message)},
    // The picker takes its Contacts subscription after its first painted frame.
    {stage: {connect: () => 1, disconnect() {}}}, Actor);
const picker = Object.create(WidgetPicker.prototype), refreshes = [];
const installRow = new Actor({checked: false, add_style_pseudo_class() { this.checked = true; },
    remove_style_pseudo_class() { this.checked = false; }});
Object.assign(picker, {_alive: true, _closing: false, _installerCancel: null, _scale: 1, _rows: new Map(), _installRow: installRow,
    feature: {_enabled: true, _extension: {path: '/ext'}}, _rightPane: {width: 350}, grid: new Actor(), previews: new Map(), right: {vadjustment: {}},
    _refresh() { refreshes.push({group: this.selectedApp, kinds: fallback.definitions.map(entry => entry.kind)}); }});
holdScans = true;
picker.open();
assert(scanGates.length === 1 && !refreshes.length, 'opening the picker starts a rescan and awaits its completion');
holdScans = false; scanGates.shift()(); await picker.ready;
// P2: the rescan no longer forces a rebuild; the registry's changed signal queues one coalesced refresh.
assert(!refreshes.length && !picker._refreshIdle, 'opening rescan alone does not rebuild the picker');
picker._queueRefresh(); picker._queueRefresh();
assert(picker._refreshIdle && timers.has(picker._refreshIdle), 'registry changes queue one coalesced refresh');
{ const id = picker._refreshIdle; const {callback} = timers.get(id); timers.delete(id); callback(); }
assert(refreshes.length === 1 && !picker._refreshIdle, 'picker refreshes once after its opening rescan');
fakeGLib.source_remove(picker._idle); picker._idle = 0;
picker.selectApp(INSTALL);
const preparing = picker._prepareInstall(Gio.File.new_for_path(addedFolder).get_uri());
assert(installRow.checked && picker.grid.children[0].children[0].text === 'Checking widget…', 'Install stays checked while the widget is checked');
await preparing;
assert(picker._installerCancel instanceof Gio.Cancellable && !picker._installerCancel.is_cancelled() && picker._staged,
    '_prepareInstall creates and stores a cancellable when called directly');
const installCard = picker.grid.children[0];
assert(installRow.checked && installCard.children[0].text === base.name, 'Install stays checked on the install confirmation card');
const developerRow = installCard.children.find(child => child.accessible_name === 'Developer mode');
assert(developerRow && developerRow.child.children.at(-1).state === false, 'folder install offers Developer mode off by default');
const viewport = installCard.children.find(child => child instanceof PreviewViewport);
const previewWidget = viewport.children[0];
assert(previewWidget.width === 192 && previewWidget.height === 96 && previewWidget.scale.join() === '1,1' &&
    viewport.width <= 240 && previewWidget.x === (viewport.width - 192) / 2 &&
    viewport.x_align === pickerClutter.ActorAlign.CENTER &&
    previewWidget.style_class.includes('andromeda-widget-local') && previewWidget.style_class.includes('andromeda-declarative-fill-surfaceContainerHigh'),
    'install preview uses the normal card surface, background role, 96 dp cells and centered viewport without upscaling');
const tallDefinition = {...previewWidget.definition, spans: [1, 8]};
const tall = new PreviewViewport(picker, tallDefinition, 240);
assert(tall.height === 240 && tall.children[0].height === 768 && tall.children[0].scale[0] === 240 / 768,
    'tall default spans scale by their largest dimension to fit within 240 dp');
tall.destroy();
const actions = installCard.children.at(-1), cancelButton = actions.children[0], installButton = actions.children.at(-1);
assert(actions.orientation === pickerClutter.Orientation.HORIZONTAL && cancelButton.label === 'Cancel' && installButton.label === 'Install' &&
    installButton.style_class.includes('primary') && [cancelButton, installButton].every(button => button.y_align === pickerClutter.ActorAlign.CENTER),
    'Cancel and primary Install share a horizontal row with Install last and centered buttons');
const css = read('stylesheet.css');
assert(/\.andromeda-widget-local\s*\{[^}]*border-radius: 28px/s.test(css) &&
    /\.andromeda-widget-install-actions \.andromeda-widget-create\s*\{[^}]*height: 40px;[^}]*margin-top: 0/s.test(css),
    'preview card has its normal radius and install actions override unequal heights and top margin');
const click = button => button.handlers.find(handler => handler.name === 'clicked').callback();
holdScans = true;
const installing = click(installButton); await flush();
assert(scanGates.length === 1 && picker._installing && !fallback.definitions.some(entry => entry.kind === addedKind),
    'successful install awaits the registry scan before selecting or refreshing');
holdScans = false; scanGates.shift()(); await installing;
assert(fallback.definitions.some(entry => entry.kind === addedKind) && refreshes.at(-1).group === 'group:Example tools' &&
    refreshes.at(-1).kinds.includes(addedKind) && !picker._installing && cleaned.includes('/tmp/widget-stage'),
    'install appears and its group is selected without a monitor event');
assert(installCalls.at(-1).length === 3 && !fallback.definitions.find(entry => entry.kind === addedKind).linkedTo,
    'Developer mode off uses staged copy installation');
picker._removeOptions([fallback.definitions.find(entry => entry.kind === addedKind)]);
click(picker.grid.children[0].children.find(child => child.label === 'Remove widget'));
holdScans = true;
const removing = click(picker.grid.children[0].children.find(child => child.label === 'Remove widget')); await flush();
assert(scanGates.length === 1 && picker._installing && fallback.definitions.some(entry => entry.kind === addedKind),
    'picker removal waits for a fresh scan before leaving the confirmation card');
holdScans = false; scanGates.shift()(); await removing;
assert(!fallback.definitions.some(entry => entry.kind === addedKind) && !refreshes.at(-1).kinds.includes(addedKind) && !picker._installing,
    'removal clears the definition and refreshes the picker without a monitor event');
await picker._prepareInstall(Gio.File.new_for_path(addedFolder).get_uri());
const linkedCard = picker.grid.children[0];
const linkedRow = linkedCard.children.find(child => child.accessible_name === 'Developer mode');
click(linkedRow);
assert(linkedRow.child.children.at(-1).state === true, 'Developer mode switch turns on');
click(linkedRow); click(linkedRow);
await click(linkedCard.children.at(-1).children.at(-1));
const linked = fallback.definitions.find(entry => entry.kind === addedKind);
assert(installCalls.at(-1).join() === [addedFolder, userWidgetRoot, addedId, '--link'].join() && linked.linkedTo === addedFolder,
    'Developer mode installs the source link and registry discovers symlink metadata');
let linkedUpdates = 0;
const linkedSubscription = fallback.observe(linked, 'linked-instance', () => linkedUpdates++);
documents.get(linked.folder).layout = JSON.stringify(doc(text('Linked edit')));
fallback._dirty.add(linked.folder);
await fallback._scan(false);
assert(linkedUpdates === 2 && linked.document.layouts['2x1'].text === 'Linked edit', 'linked directory edits reach live instance subscriptions');
linkedSubscription.destroy();
await picker._prepareInstall(Gio.File.new_for_path(addedFolder).get_uri());
assert(picker.grid.children[0].children.find(child => child.accessible_name === 'Developer mode').child.children.at(-1).state === false,
    'each install card resets Developer mode to off');
picker._cleanInstall();
documents.set('/tmp/test.andromeda-widget', {...documents.get(addedFolder), folder: addedFolder});
picker.selectApp(INSTALL);
picker._installerCancel = null;
await picker._prepareInstall('file:///tmp/test.andromeda-widget');
const archiveCard = picker.grid.children[0];
assert(!archiveCard.children.some(child => child.accessible_name === 'Developer mode'),
    'archive install card has no Developer mode switch');
const installsBeforeCancel = installCalls.length, cleanupsBeforeCancel = cleaned.length;
click(archiveCard.children.at(-1).children[0]);
assert(archiveCard.dead && picker.grid.children[0].children[0].text === 'Install a widget' && installRow.checked &&
    picker.selectedApp === INSTALL && picker._installing && !picker._staged && cleaned.length === cleanupsBeforeCancel + 1 &&
    installCalls.length === installsBeforeCancel, 'install-card Cancel cleans staging and returns to the checked start card');
picker.entry = {text: ''};
const featuredRow = new Actor({add_style_pseudo_class() { this.checked = true; },
    remove_style_pseudo_class() { this.checked = false; }});
picker._rows.set('Featured', featuredRow);
const abandonedPrepare = picker._prepareInstall('file:///tmp/test.andromeda-widget');
const abandonedCancellable = picker._installerCancel, cleanupsBeforeLeaving = cleaned.length;
picker.selectApp('Featured');
const featuredPreview = picker.grid.get_first_child();
assert(featuredRow.checked && !installRow.checked && picker._installerCancel === null && !abandonedCancellable.is_cancelled(),
    'selecting another row leaves the old prepare running and drops its cancellable');
await abandonedPrepare;
assert(cleaned.length === cleanupsBeforeLeaving + 1 && cleaned.at(-1) === '/tmp/widget-stage' && !picker._staged &&
    picker.grid.get_first_child() === featuredPreview && !picker._installing,
    'the abandoned prepare cleans its staging directory and preserves the selected preview');
picker.selectApp(INSTALL);
const sessionCallback = read('features/desktop.js').match(/Main\.sessionMode\.connectObject\('updated', (async \(\) => \{[\s\S]*?\n        \}), this\);/)[1];
const sessionEvents = [];
const onSessionUpdated = new Function('isUserSession', 'Main', 'thirdPartyWidgets', `return ${sessionCallback};`).call(
    {_enabled: true, _generation: 1, _syncInput() {}}, isUserSession, pickerMain,
    {rescan: () => fallback.rescan(), refresh: event => sessionEvents.push(event), cancelCommands: () => sessionEvents.push('cancel')});
holdScans = true;
const unlocking = onSessionUpdated();
assert(scanGates.length === 1 && !sessionEvents.length, 'session unlock awaits a full registry scan before refreshing commands');
pickerMain.sessionMode.currentMode = 'unlock-dialog'; await onSessionUpdated();
holdScans = false; scanGates.shift()(); await unlocking;
assert(sessionEvents.join() === 'cancel', 'relocking during an unlock scan cancels commands and suppresses the stale refresh');
pickerMain.sessionMode.currentMode = 'user'; await onSessionUpdated();
assert(sessionEvents.join() === 'cancel,unlock', 'session unlock refreshes widgets after discovery completes');
prepareError = new Error('Invalid package'); picker._installerCancel = null;
await picker._prepareInstall('file:///tmp/bad.andromeda-widget');
assert(picker._installerCancel instanceof Gio.Cancellable && installRow.checked &&
    picker.grid.children[0].children[0].text === "Can't install: Invalid package",
'preparation failure shows the inline error and keeps Install checked');
const installErrors = [];
picker._installError = error => { installErrors.push(error.message); };
picker._installerCancel.cancel();
await picker._prepareInstall('file:///tmp/bad.andromeda-widget');
assert(!installErrors.length, 'cancelled preparation exits without an error card or rejection');
picker._installerCancel = null;
picker._installError = () => { throw new Error('Error card unavailable'); };
await picker._prepareInstall('file:///tmp/bad.andromeda-widget');
assert(pickerWarnings.at(-1).includes('Error card unavailable'), 'preparation catch cannot reject even if rendering the error card fails');
picker.grid.destroy(); fallback.disable();
assert(!timers.size, 'picker and registry fallback leave no timers');
monitorFailure = false;
}

// Provider definitions share the registry and its lifecycle with folder widgets.
{
    const source = new Signals();
    let started = false, stopped = false, forwarded = 0;
    source.definitions = [];
    source.enable = (_apps, _allowed, create) => {
        started = typeof create === 'function'; source.definitions = [providerDefinition];
    };
    source.disable = () => { stopped = true; source.definitions = []; };
    const combined = new ThirdPartyRegistry();
    combined.enable({lookup_app: () => null}, () => true, source); await combined.ready;
    assert(started && combined.definitions.some(entry => entry.kind.startsWith('x:')) &&
        combined.definitions.includes(providerDefinition), 'one registry merges folder and provider definitions');
    combined.connectObject('changed', () => forwarded++, {});
    source.emit('changed'); assert(forwarded === 1, 'provider discovery changes reach desktop and picker registry listeners');
    combined.disable();
    assert(stopped && !source.handlers.length && !combined.definitions.length && !timers.size,
        'registry teardown also disables and disconnects providers');
}

// Real worker integration stays entirely under /tmp; no user data or dconf.
const temporary = GLib.dir_make_tmp('andromeda-widgets-test-XXXXXX');
try {
    const packed = root.resolve_relative_path('docs/widgets/samples/com.andromeda.sample.Hello.andromeda-widget').get_path();
    const staged = await packageProcess('prepare', [packed, `${temporary}/cache`]);
    const hello = parseManifest(staged.manifest, staged.folder);
    assert(hello.name === 'Hello' && Object.keys(parseLayout(staged.layout).layouts).length === 2, 'packed Hello stages and validates');
    await packageProcess('install', [staged.folder, `${temporary}/widgets`, hello.id]);
    await packageProcess('install', [staged.folder, `${temporary}/widgets`, hello.id]);
    const installed = await packageProcess('inspect', [`${temporary}/widgets/${hello.id}`]);
    assert(parseManifest(installed.manifest, installed.folder).version === hello.version, 'atomic install and equal-version replacement');
    await packageProcess('remove', [`${temporary}/widgets`, hello.id, `${temporary}/cache`]);
    assert(!Gio.File.new_for_path(`${temporary}/widgets/${hello.id}`).query_exists(null), 'uninstall removes folder');
    await packageProcess('cleanup', [staged.temporary, `${temporary}/cache`]);
    assert(!Gio.File.new_for_path(staged.temporary).query_exists(null), 'staging cleanup');
    const uptime = root.resolve_relative_path('docs/widgets/samples/com.andromeda.sample.Uptime').get_path();
    await rejectsAsync(() => runCommand(uptime, {argv: ['/usr/bin/python3', '-I', '-c', 'print("x" * (256 * 1024 + 1))'],
        timeout: 10, output: 'layout'}, () => { throw new Error('Oversized output accepted'); }, () => true).promise, 'failed');
    let retained = 'previous';
    await rejectsAsync(() => runCommand(uptime, {argv: ['/usr/bin/printf', '%s', 'not JSON'], timeout: 10, output: 'layout'},
        output => { const parsed = parseLayout(output); retained = parsed; }, () => true).promise);
    assert(retained === 'previous', 'bad command output retains the previous document');
    let commandDocument;
    await runCommand(uptime, {argv: ['./uptime.sh'], timeout: 10, output: 'layout'}, output => { commandDocument = parseLayout(output); }, () => true).promise;
    assert(commandDocument.layouts['2x1'].children[0].text.startsWith('Up '), 'real POSIX uptime command through bounded supervisor');
    const workerTests = `import importlib.util, pathlib, stat, zipfile, sys
sys.dont_write_bytecode = True
s = importlib.util.spec_from_file_location('widget_package', ${JSON.stringify(packageHelper)})
m = importlib.util.module_from_spec(s); s.loader.exec_module(m)
root = pathlib.Path(${JSON.stringify(temporary)})
bad = [('../bad', 1, 0), ('/absolute', 1, 0), ('a/../bad', 1, 0), ('a/link', 0, stat.S_IFLNK), ('a/big', 21 * 1024 * 1024, 0)]
for entry in bad:
    try: m.check_entries([entry])
    except ValueError: pass
    else: raise AssertionError(entry)
try: m.check_entries([(f'a/{n}', 1, 0) for n in range(501)])
except ValueError: pass
else: raise AssertionError('entry count')
for index, (name, size, mode) in enumerate(bad[:4]):
    path = root / f'bad-{index}.andromeda-widget'
    with zipfile.ZipFile(path, 'w') as archive:
        info = zipfile.ZipInfo(name); info.external_attr = mode << 16
        archive.writestr(info, 'x')
    try: m.prepare(path, root / 'cache')
    except ValueError: pass
    else: raise AssertionError(name)
assert not list((root / 'cache').glob('install-*'))
print('zip safety: 10 checks passed')`;
    const process = Gio.Subprocess.new(['python3', '-I', '-c', workerTests], Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE);
    const [, stdout, stderr] = process.communicate_utf8(null, null);
    assert(process.get_successful(), `safe extraction: ${stderr}`); print(stdout.trim());
    for (const name of ['Hello', 'Uptime', 'Disk']) {
        const folder = root.resolve_relative_path(`docs/widgets/samples/com.andromeda.sample.${name}`).get_path();
        const sample = await packageProcess('inspect', [folder]);
        assert(parseManifest(sample.manifest, folder).name === name && parseLayout(sample.layout).warnings.length === 0 &&
            parseLayout(sample.preview).warnings.length === 0, `${name} sample validates`);
    }
} finally {
    const process = Gio.Subprocess.new(['python3', '-I', '-c', 'import shutil,sys; shutil.rmtree(sys.argv[1])', temporary], Gio.SubprocessFlags.NONE);
    process.wait(null);
}

// Syntax and relative import checks cover every new module without importing GTK
// or Shell into this display-free process.
for (const path of ['lib/widgets/declarativeModel.js', 'lib/widgets/declarative.js', 'lib/widgets/thirdParty.js',
    'lib/widgets/thirdPartyIO.js', 'widget-installer.js']) {
    new Function(plain(path));
    assert(true, `${path} parses as an ES module body`);
}
print(`declarative-widgets: ${checks} checks passed`);
