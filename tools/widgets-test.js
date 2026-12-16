// Exercise the real registry and shared clock without loading Shell actors.
import {shellStyleBindings} from './shell-style-test-utils.js';
import './motion-test-utils.js';
import Cairo from 'cairo';
import Pango from 'gi://Pango';
import PangoCairo from 'gi://PangoCairo';
import Rsvg from 'gi://Rsvg';
import {Hct, SchemeTonalSpot, SchemeVibrant, SchemeNeutral, hexFromArgb, argbFromRgb} from '../lib/material-color-utilities/index.js';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import {editWhileFocused} from '../lib/entryFocus.js';
import {missingWidget} from '../lib/widgets/declarativeModel.js';
import * as notesFormatting from '../lib/notesFormatting.js';
import {NOTE_COLORS, noteSurface} from '../lib/noteColors.js';
import {noteAttributes} from '../lib/notesRender.js';
import {NotesModel, migrateWidgetItems} from '../lib/notesModel.js';
import {arrange, canAddWidget, DESKTOP_PITCH, DesktopStore, io, MAX_WIDGET_COPIES, overlaps, widgetCount} from '../lib/desktopStore.js';
import {deleteTree} from '../lib/desktopActions.js';
import {addDays, dayStart, eventsOnDay, monthCells, monthLayout, sameDay} from '../lib/widgets/calendarData.js';
import {StopwatchState, TimerState, TimeDigits, elapsedText} from '../lib/widgets/clockState.js';
import {AlarmState, nextAlarmRing, localDate} from '../lib/widgets/alarmState.js';
import {LocalFilesSource, fileRule, filesSource, localFolder, onThisDay, parseRecents} from '../lib/widgets/localFiles.js';
import {ContactsSource, contactActions, contactLayout, contactTileLayout, contactRecord} from '../lib/widgets/contactsData.js';
import * as contactsData from '../lib/widgets/contactsData.js';
import {decodeImage, imagePixels} from '../lib/widgets/imageData.js';
import {quantizePixbuf, seedColors} from '../lib/widgets/imagePalette.js';
import {pixbufFromImage, withImageFallback} from '../lib/widgets/imagePixbuf.js';
import {greeterDimensionsFit} from '../lib/greeterTheme.js';
import {cookiePoints} from '../lib/focusProgress.js';
import {glanceTexts} from '../lib/glance.js';
import {glanceJoinTestApi} from './glance-test-utils.js';
import {mergePeripherals, peripheralBatteryText, peripheralIcon, upowerPeripheral} from '../lib/peripheralBattery.js';
import {coverRangeCrop, imageByteLimit, orientationSwapsAxes, sampleDimensions} from '../lib/widgets/imageSizing.js';
import {writeArtFixture, writeMediaArtFixtures} from './probe/probe-ext/mediaArtFixture.js';
import {singleLineText} from '../lib/widgets/text.js';
import {syncTextAlignment} from '../lib/textDirection.js';
import {isUserSession} from '../lib/sessionMode.js';
const {motionTime} = globalThis;
const noteStores = Gio.File.new_for_path(GLib.dir_make_tmp('andromeda-widget-note-stores-XXXXXX'));
const registryStub = {definitions: [], users: [], connectObject(name, callback, owner) { this.users.push({name, callback, owner}); },
    disconnectObject(owner) { this.users = this.users.filter(user => user.owner !== owner); },
    emit(name) { for (const user of this.users.filter(user => user.name === name)) user.callback(); },
    rescans: 0, async rescan() { this.rescans++; await this.onRescan?.(); },
    async remove(definition) { await this.onRemove?.(definition); }};

const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const read = path => new TextDecoder().decode(root.resolve_relative_path(path).load_contents(null)[1]);
const widgetTextLayout = () => {
    const text = plain(read('lib/widgets/localWidget.js'));
    return text.slice(text.indexOf('function wrappedLineHeight('), text.indexOf('const WrappedLabel')) +
        text.slice(text.indexOf('function softLineBreaks('), text.indexOf('function label('));
};
const calendarLabelImport = /import \{label\} from '\.\/localWidget\.js'/u;
const plain = source => (source.includes("import {checklistPreviewText, softLineBreaks, wrappedTextHeight}") ? widgetTextLayout() : '') +
    (source.includes('import {singleLineText}') ? plain(read('lib/widgets/text.js')) : '') +
    (source.includes("import {label as widgetLabel}") ? `function widgetLabel(text, style_class) { return new St.Label({text, style_class}); }\n` : '') +
    (calendarLabelImport.test(source) ? `function calendarLabel(text, style_class) {
        const actor = new St.Label({text, style_class});
        actor.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        return actor;
    }\n` : '') +
    (source.includes("from './upNextData.js'") ? plain(read('lib/widgets/upNextData.js')) : '') +
    (source.includes("from './resizeLayout.js'") ? plain(read('lib/widgets/resizeLayout.js')) : '') +
    (source.includes("from '../analogDial.js'") ? plain(read('lib/analogDial.js')) : '') +
    source.replace(/^import[^;]+;\n/gmu, '').replaceAll('export ', '')
        .replace(calendarLabelImport.test(source) ? /\blabel\(/g : /$^/g, 'calendarLabel(');
const loadFadeNoteScroll = glib => new Function('GLib', 'St',
    `${plain(read('lib/widgets/note.js')).match(/function fadeNoteScroll\([\s\S]*?\n\}/)[0]}; return fadeNoteScroll;`)(glib, {ScrollBar});
let checks = 0;
function assert(value, message) {
    if (!value)
        throw new Error(message);
    checks++;
}
for (const separator of ['\r\n', '\r', '\n', '\v', '\f', '\u0085', '\u2028', '\u2029']) {
    assert(singleLineText(`First \t${separator}\u00a0Second  line`) === 'First Second  line',
        `single-line display flattens ${JSON.stringify(separator)} and adjacent whitespace`);
}
assert(singleLineText('One\r\n \n\u2029\tTwo') === 'One Two', 'consecutive breaks produce one space');
assert(singleLineText('  Already on\t one line  ') === '  Already on\t one line  ' && singleLineText('') === '',
    'single-line display preserves horizontal spacing and empty strings');

class Widget {
    constructor(context) { this.context = context; }
}
let weather = false;
const desktopWidgetSource = ['lib/widgetDefinitions.js', 'lib/desktopWidgets.js'].map(path => plain(read(path))).join('\n');
const {WIDGETS, CLOCK_FACES, clockFace, widgetResize, widgetDefinition} = new Function('missingWidget', 'registryStub', 'ClockWidget', 'BatteryWidget', 'CalendarWidget',
    'WeatherWidget', 'weatherAvailable', 'NotesWidget', 'ChronographWidget', `const CalendarView = CalendarWidget;
    const BallWidget = ClockWidget, EyesWidget = ClockWidget, FlyWidget = ClockWidget, CatWidget = ClockWidget;
    const DiskSpaceWidget = ClockWidget, SystemMonitorWidget = ClockWidget, NetworkMonitorWidget = ClockWidget;
    const NowPlayingWidget = ClockWidget, VolumeMixerWidget = ClockWidget;
    const FocusWidget = ClockWidget, focusFeature = () => null;
    const QuickTogglesWidget = ClockWidget;
    const ScreenshotsWidget = ClockWidget, ClipboardWidget = ClockWidget;
    const SunWidget = ClockWidget, MoonWidget = ClockWidget;
    const AlarmWidget = ClockWidget, FilesWidget = ClockWidget, FileActionsWidget = ClockWidget, ContactsWidget = ClockWidget,
        PhotosWidget = ClockWidget, UpNextWidget = ClockWidget, GlanceWidget = ClockWidget, contactsAvailable = () => true;
    const MissingWidget = ClockWidget;
    const thirdPartyWidgets = registryStub, mergeWidgets = (ours, extra) => [...ours, ...extra];
    ${desktopWidgetSource}\nreturn {WIDGETS, CLOCK_FACES, clockFace, widgetResize, widgetDefinition};`)(
    missingWidget, registryStub, Widget, Widget, Widget, Widget, () => weather, Widget, Widget);
const desktopSource = read('features/desktop.js'), widgetNotices = [];
const WidgetHost = new Function('GLib', 'Main', 'allWidgets', 'arrange', 'overlaps', 'desktopChanged', 'MAX_WIDGET_COPIES', 'canAddWidget', 'widgetCount', 'widgetDefinition',
    `return class DesktopFeature {
    ${desktopSource.match(/    _changed\([\s\S]*?\n    \}/)[0]}
    ${desktopSource.slice(desktopSource.indexOf('    static MAX_WIDGET_COPIES ='), desktopSource.indexOf('    _queueWidgetAdd('))}
    };`)(GLib, {notify: text => widgetNotices.push(text)}, () => [...pickerModule.WIDGETS, ...registryStub.definitions], arrange, overlaps, () => {},
    MAX_WIDGET_COPIES, canAddWidget, widgetCount, kind => pickerModule.WIDGETS.find(w => w.kind === kind) ?? registryStub.definitions.find(w => w.kind === kind));
const expected = {
    screenshots: [[4, 2], [2, 2], [8, 4], false],
    clipboard: [[4, 2], [2, 2], [4, 4], false],
    'now-playing': [[4, 2], [2, 2], [6, 3], false],
    'volume-mixer': [[4, 2], [2, 2], [4, 4], false],
    'quick-toggles': [[4, 1], [2, 1], [8, 2], false],
    'bouncy-ball': [[1, 1], [1, 1], [1, 1], true],
    eyes: [[1, 1], [1, 1], [2, 2], true],
    fly: [[1, 1], [1, 1], [1, 1], true],
    'sleepy-cat': [[2, 2], [1, 1], [2, 2], true],
    'disk-space': [[2, 2], [2, 1], [4, 2], false],
    'system-monitor': [[2, 2], [2, 2], [4, 4], false],
    'network-monitor': [[2, 2], [2, 1], [4, 2], false],
    sun: [[2, 2], [2, 1], [4, 2], false],
    moon: [[2, 2], [1, 1], [2, 2], false],
    'clock-analog': [[2, 2], [1, 1], [4, 4], true],
    'clock-digital': [[2, 2], [1, 1], [6, 6], false],
    'clock-stacked': [[2, 2], [1, 1], [6, 6], false],
    'clock-cities': [[5, 2], [1, 1], [6, 6], false],
    'clock-stopwatch': [[2, 2], [2, 2], [3, 3], true],
    'clock-timer': [[2, 2], [2, 2], [4, 4], false],
    'clock-alarm': [[2, 2], [2, 2], [4, 4], false],
    'digital-clock': [[2, 1], [2, 1], [4, 2], false],
    battery: [[4, 2], [2, 1], [8, 8], false],
    calendar: [[2, 2], [2, 2], [4, 4], false],
    'calendar-schedule': [[2, 2], [2, 2], [8, 8], false],
    'calendar-month': [[4, 4], [3, 3], [8, 8], false],
    weather: [[4, 2], [2, 1], [8, 4], false],
    'weather-freeform': [[2, 2], [2, 1], [8, 8], false],
    note: [[4, 3], [1, 1], [8, 8], false],
    'note-collection': [[4, 3], [2, 2], [8, 8], false],
    'note-capture': [[4, 1], [2, 1], [8, 8], false],
    'up-next': [[4, 5], [3, 4], [4, 6], false],
    focus: [[2, 2], [2, 2], [4, 2], false],
    'recent-files': [[2, 2], [2, 2], [8, 8], false],
    'file-actions': [[4, 1], [4, 1], [8, 8], false],
    'file-collections': [[3, 3], [3, 3], [8, 8], false],
    'contacts-favorites': [[4, 1], [4, 1], [8, 8], false],
    contact: [[2, 2], [2, 2], [2, 2], true],
    photos: [[2, 2], [2, 2], [8, 8], false],
    'photos-on-this-day': [[2, 2], [2, 2], [8, 8], false],
    'at-a-glance': [[4, 1], [4, 1], [8, 2], false],
};
assert(WIDGETS.length === 41 && new Set(WIDGETS.map(w => w.kind)).size === 41, 'forty-one distinct registered widgets');
for (const kind of ['search-bar', 'countdown']) {
    const definition = widgetDefinition(kind);
    assert(definition.missing && definition.kind === kind && definition.create({}).context,
        `${kind}: saved items use the existing removable missing-widget path`);
}
for (const widget of WIDGETS) {
    const fallback = {Clock: 'alarm-symbolic', Calendar: 'x-office-calendar-symbolic',
        Weather: 'weather-few-clouds-symbolic', Battery: 'battery-symbolic', Notes: 'andromeda-note-category-symbolic',
        Files: 'folder-symbolic', Contacts: 'avatar-default-symbolic', Photos: 'image-x-generic-symbolic',
        'Up next': 'andromeda-upcoming-symbolic', 'At a Glance': 'weather-few-clouds-symbolic', Toys: 'applications-games-symbolic',
        System: 'computer-symbolic', Media: 'audio-x-generic-symbolic',
        'Quick settings': 'preferences-system-symbolic',
        Focus: 'andromeda-focus-symbolic',
        Sky: 'weather-clear-symbolic',
        Screenshots: 'image-x-generic-symbolic', Clipboard: 'edit-paste-symbolic'};
    assert(widget.fallbackIcon === fallback[widget.app], `${widget.kind}: registry provides an installed-app-independent icon`);
    assert(JSON.stringify([widget.spans, widget.minSpans, widget.maxSpans, widget.keepAspect]) ===
        JSON.stringify(expected[widget.kind]), `${widget.kind}: exact default, minimum, maximum and aspect`);
    assert(widget.spans.every((span, i) => Number.isInteger(span) && span >= widget.minSpans[i] &&
        span <= widget.maxSpans[i]), `${widget.kind}: default fits constraints`);
}
// Documented provider minima (Rev 8/9/10) with later compact GNOME overrides
// for clocks/notes (Rev 22/23), contact cards (Rev 28), and local toys/system widgets.
const minimumSizes = {
    'bouncy-ball': [80, 80], eyes: [80, 80], fly: [80, 80],
    'disk-space': [176, 80], 'system-monitor': [176, 176],
    'clock-analog': [80, 80], 'clock-digital': [80, 80], 'clock-stacked': [80, 80], 'clock-cities': [80, 80],
    'clock-stopwatch': [110, 110], 'clock-timer': [176, 176], 'clock-alarm': [176, 176], 'digital-clock': [176, 80],
    battery: [110, 48], calendar: [176, 176], 'calendar-schedule': [110, 110], 'calendar-month': [250, 250],
    weather: [160, 50], 'weather-freeform': [160, 50], note: [80, 80], 'note-collection': [110, 110],
    'note-capture': [140, 48], 'up-next': [220, 340], 'recent-files': [176, 176], 'file-actions': [368, 80],
    'file-collections': [272, 272], 'contacts-favorites': [368, 80], contact: [176, 176],
    photos: [176, 176], 'photos-on-this-day': [60, 100], 'at-a-glance': [368, 80],
};
for (const definition of WIDGETS) {
    const content = definition.minSpans.map(span => 80 + (span - 1) * DESKTOP_PITCH);
    // Kinds added later without a documented content minimum (spec 61 handy widgets)
    // are sized by their own specs; only documented minima are audited here.
    assert(!minimumSizes[definition.kind] || minimumSizes[definition.kind].every((minimum, i) => content[i] >= minimum),
        `${definition.kind}: minimum spans meet its minimum content size on the 104dp grid`);
}
assert(WIDGETS.filter(w => w.app === 'Clock').length === 8, 'Clock has eight previews, including Alarm and the saved Simple kind');
assert(WIDGETS.filter(w => w.app === 'Toys').length === 4 && WIDGETS.filter(w => w.app === 'Toys').every(w => !w.opens),
    'Toys groups four app-less widgets in the picker');
assert(CLOCK_FACES.join() === 'scallop,numbers,minimal,clover', 'chooser order and saved face names');
{
    const ball = {type: 'widget', kind: 'bouncy-ball', w: 2, h: 2, col: 3, row: 2,
        config: {ballSize: 'large', ballColor: 'blue', extra: true}};
    const config = ball.config;
    assert(migrateWidgetItems([ball]) && ball.w === 1 && ball.h === 1 && ball.col === 3 && ball.row === 2 &&
        ball.config === config, 'restored ball cards become 1×1 without changing position or saved ball settings');
    assert(!migrateWidgetItems([ball]), 'fixed ball-card migration is idempotent');
}
const analog = widgetDefinition('clock-analog');
for (const face of CLOCK_FACES) {
    const config = {face, extra: 'retained'};
    const context = {settings: {}, scale: 2, monitor: {}, config};
    const created = analog.create(context).context;
    assert(created.face === face && created.kind === analog.kind && created.config === config &&
        created.settings === context.settings && created.scale === 2 && created.monitor === context.monitor,
    `${face}: persisted face reaches the clock with its host context`);
}
for (const config of [undefined, null, {}, {face: ''}, {face: 'future'}, {face: 1}, {face: {toString: null}}, {face: '__proto__'}])
    assert(clockFace(config) === 'scallop' && analog.create({config}).context.face === 'scallop', 'invalid face falls back');
const weatherWidget = widgetDefinition('weather');
assert(weatherWidget.previewSize.join() === '364,180' && widgetDefinition('weather-freeform').previewSize.join() === '150,150',
    'weather previews declare source dimensions independently of desktop spans');
assert(!weatherWidget.available(), 'unavailable weather is omitted');
weather = true;
assert(weatherWidget.available(), 'weather availability is live');

for (const scale of [1, 1.667, 2]) {
    const g = {cell: 96 * scale, dx: 139.37 * scale, dy: 117.19 * scale,
        paddingX: 20 * scale, paddingY: 20 * scale, columns: 8, rows: 8};
    for (const definition of WIDGETS) {
        const original = {col: 2, row: 1, w: definition.spans[0], h: definition.spans[1]};
        for (const edge of ['left', 'right', 'top', 'bottom']) {
            const initial = widgetResize(original, definition, g, edge, 0).bounds;
            const horizontal = edge === 'left' || edge === 'right';
            const sign = edge === 'left' || edge === 'top' ? -1 : 1;
            const direction = definition.spans[horizontal ? 0 : 1] < definition.maxSpans[horizontal ? 0 : 1] ? 1 : -1;
            const moved = widgetResize(original, definition, g, edge, 7.125 * sign * direction).bounds;
            const axis = horizontal ? 0 : 1;
            const fixed = definition.keepAspect ? definition.minSpans.every((span, i) => span === definition.maxSpans[i])
                : definition.minSpans[axis] === definition.maxSpans[axis];
            assert(Math.abs(moved[horizontal ? 'width' : 'height'] - initial[horizontal ? 'width' : 'height'] -
                (fixed ? 0 : 7.125 * direction)) < 1e-8,
                `${definition.kind}/${edge}/${scale}: frame follows sub-cell pointer motion without rounding`);
            if (definition.keepAspect)
                assert(Math.abs(moved.width / moved.height - initial.width / initial.height) < 1e-8,
                    `${edge}/${scale}: frame preserves its pixel aspect with unequal fractional pitches`);
            for (const delta of [-100000, 100000]) {
                const {bounds, cell} = widgetResize(original, definition, g, edge, delta);
                assert(cell.w >= definition.minSpans[0] && cell.h >= definition.minSpans[1] &&
                    cell.w <= definition.maxSpans[0] && cell.h <= definition.maxSpans[1],
                `${definition.kind}/${edge}/${scale}: candidate respects registry spans`);
                assert(bounds.x >= g.paddingX - 1e-8 && bounds.y >= g.paddingY - 1e-8 &&
                    bounds.x + bounds.width <= g.paddingX + g.cell + (g.columns - 1) * g.dx + 1e-8 &&
                    bounds.y + bounds.height <= g.paddingY + g.cell + (g.rows - 1) * g.dy + 1e-8,
                `${definition.kind}/${edge}/${scale}: continuous frame stays inside the grid`);
            }
        }
    }
}

let clocks = 0;
class Signals {
    constructor() { this.users = new Set(); }
    connectObject(...args) {
        const owner = args.pop();
        for (let i = 0; i < args.length; i += 2)
            this.users.add({name: args[i], callback: args[i + 1], owner});
    }
    disconnectObject(owner) { for (const user of this.users) if (user.owner === owner) this.users.delete(user); }
    emit() { for (const {callback} of [...this.users]) callback(); }
}
let clock, settings;
const shared = new Function('GnomeDesktop', 'Gio', 'GObject', 'St', 'Pango',
    `${plain(read('lib/widgets/clock.js'))}\nreturn {watchClock, timeFormat};`)(
    {WallClock: class extends Signals { constructor() { super(); clocks++; clock = this; } }},
    {Settings: class extends Signals { constructor() { super(); settings = this; } get_string() { return '12h'; } }},
    {registerClass: klass => klass}, {DrawingArea: class {}}, {Weight: {NORMAL: 400}});
let updates = 0;
const first = {}, second = {};
const releaseFirst = shared.watchClock(first, () => updates++);
const releaseSecond = shared.watchClock(second, () => updates++);
assert(clocks === 1 && clock.users.size === 2, 'all clocks and previews share one WallClock');
clock.emit(); settings.emit();
assert(updates === 4 && shared.timeFormat() === '%-I:%M', 'minute and format changes reach every live clock');
releaseFirst(); releaseFirst(); clock.emit();
assert(updates === 5 && clock.users.size === 1, 'release is idempotent and disconnects its owner');
releaseSecond();
assert(!clock.users.size && !settings.users.size, 'last release disconnects all clock and settings signals');
const releaseThird = shared.watchClock({}, () => {});
assert(clocks === 2, 'a later preview acquires a new shared clock after the last release');
releaseThird();

// Construct the picker against St's scrollable contract, without a Shell/display.
// Rejecting a plain Widget here catches the constructor failure seen in the probe.
const actorGObject = {registerClass: klass => klass, ConnectFlags: GObject.ConnectFlags};
class Actor {
    constructor(...args) { this._init(...args); }
    _init(props = {}) {
        this.children = [];
        this.signals = [];
        this.pseudoClasses = new Set();
        Object.assign(this, {width: 0, height: 0, x: 0, y: 0, scale_x: 1, scale_y: 1, text: '', visible: true}, props);
        this.clutter_text = {set(values) { Object.assign(this, values); }, set_attributes() {}, connectObject() {}};
        if (props.child)
            this.add_child(props.child);
    }
    connect(name, callback) {
        if (name === 'map' || name === 'unmap')
            throw new Error(`No signal '${name}' on ClutterActor`);
        const id = this._nextSignalId = (this._nextSignalId ?? 0) + 1;
        this.signals.push({name, callback, id});
        return id;
    }
    disconnect(id) {
        assert(this.signals.some(signal => signal.id === id), 'disconnect requires a live handler');
        this.signals = this.signals.filter(signal => signal.id !== id);
    }
    connect_after(name, callback) { this.signals.push({name, callback, after: true}); }
    connectObject(...args) {
        const owner = args.pop();
        for (let i = 0; i < args.length;) {
            const name = args[i++], callback = args[i++];
            const after = args[i] === GObject.ConnectFlags.AFTER;
            if (after)
                i++;
            this.signals.push({name, callback, owner, after});
        }
    }
    disconnectObject(owner) { this.signals = this.signals.filter(signal => signal.owner !== owner); }
    emit(name, ...args) {
        const signals = [...this.signals].filter(s => s.name === name);
        for (const signal of signals.filter(s => !s.after)) signal.callback(this, ...args);
        this.defaultHandlers?.[name]?.();
        for (const signal of signals.filter(s => s.after)) signal.callback(this, ...args);
    }
    add_child(actor) { this.children.push(actor); }
    remove_child(actor) { this.children = this.children.filter(child => child !== actor); }
    insert_child_at_index(actor, index) { this.children.splice(index, 0, actor); }
    set_child_at_index(actor, index) {
        this.children = this.children.filter(child => child !== actor);
        this.children.splice(index, 0, actor);
    }
    set_child(actor) { this.add_child(actor); }
    get_children() { return this.children; }
    get_first_child() { return this.children[0]; }
    get_child_at_index(index) { return this.children[index]; }
    destroy_all_children() { for (const child of this.children) child.destroy(); this.children = []; }
    destroy() {
        if (this.destroyed)
            throw new Error('actor destroyed twice');
        this.destroyed = true;
        this.destroy_all_children();
        this.emit('destroy');
    }
    contains(actor) { return this === actor || this.children.some(child => child.contains(actor)); }
    queue_repaint() {}
    queue_relayout() {}
    add_accessible_state() {}
    set_style(style) { this.style = style; }
    add_style_class_name() {}
    get_parent() { return this.parent ?? null; }
    get_text_direction() { return this.text_direction ?? 0; }
    set_text_direction(direction) { this.text_direction = direction; }
    has_style_class_name(name) { return String(this.style_class ?? '').split(/\s+/).includes(name); }
    remove_style_class_name() {}
    add_style_pseudo_class(name) { this.pseudoClasses.add(name); }
    remove_style_pseudo_class(name) { this.pseudoClasses.delete(name); }
    add_constraint() {}
    add_action_full(name, phase, action) { (this.actions ??= []).push(Object.assign(action, {name, phase})); }
    set_primary_icon() {}
    set_pivot_point() {}
    grab_key_focus() {}
    set_position(x, y) { Object.assign(this, {x, y}); }
    set_size(width, height) { Object.assign(this, {width, height}); }
    set_scale(x, y) { Object.assign(this, {scale_x: x, scale_y: y}); }
    set_clip(x, y, width, height) { this.clip = {x, y, width, height}; }
    ease(props) {
        this.animations ??= [];
        this.animations.push(props);
        Object.assign(this, Object.fromEntries(Object.entries(props).filter(([key]) => key !== 'onComplete')));
        if (!props.duration)
            props.onComplete?.();
    }
    get_transition(name) { this.transitions ??= new Map(); if (!this.transitions.has(name)) this.transitions.set(name, {}); return this.transitions.get(name); }
    remove_all_transitions() { this.animations = []; }
    create_pango_layout(value) {
        const layout = Pango.Layout.new(PangoCairo.FontMap.get_default().create_context());
        layout.set_text(value, -1);
        return layout;
    }
    get_theme_node() { return {get_font: () => Pango.FontDescription.from_string('Montserrat 14')}; }
    has_key_focus() { return false; }
    get_transformed_position() { return [this.x, this.y]; }
    get_transformed_size() { return [this.width * this.scale_x, this.height * this.scale_y]; }
    show() { this.visible = true; }
    hide() { this.visible = false; }
}

class Button extends Actor {
    emit(name, ...args) {
        if (name === 'clicked' && (args.length !== 1 || !Number.isInteger(args[0])))
            throw new Error('St.Button::clicked requires one integer button number');
        super.emit(name, ...args);
    }
}

let sampleUnit = 3;
const sampleGio = {Settings: class {
    constructor(props) { assert(props.schema_id === 'org.gnome.GWeather4', 'sample reads the live GWeather unit schema'); }
    get_enum(key) { assert(key === 'temperature-unit', 'sample reads the live temperature preference'); return sampleUnit; }
}};
const sampleGWeather = {TemperatureUnit: {DEFAULT: 1, CENTIGRADE: 3, FAHRENHEIT: 4, KELVIN: 2,
    to_real: unit => unit === 1 ? 3 : unit}};
const weatherModel = new Function('Gio', 'GWeather', 'GLib', 'St', 'GObject', 'Pango',
    `${plain(read('lib/widgets/weather.js'))}; return {sampleWeather, previewWeather};`)(
    sampleGio, sampleGWeather, GLib, {Widget: Actor}, {registerClass: klass => klass}, Pango);
{
    const now = GLib.DateTime.new_local(2026, 11, 12, 23, 30, 0);
    for (const [unit, current, high, low, hours] of [[1, '21°', '24°', '15°', '21,22,22,20'],
        [3, '21°', '24°', '15°', '21,22,22,20'], [4, '70°', '75°', '59°', '70,72,72,68'],
        [2, '294°', '297°', '288°', '294,295,295,293']]) {
        sampleUnit = unit;
        const data = weatherModel.sampleWeather(now);
        assert(data.sample && data.location === 'Your city' && data.condition === 'Partly cloudy' &&
            data.temperature === current && data.high === high && data.low === low && !data.attribution,
        `${unit}: fixed sample values follow GWeather units and have no attribution`);
        assert(data.hourly.map(entry => Math.round(entry.value)).join() === hours &&
            data.hourly.every((entry, i) => entry.date.to_unix() === now.add_hours(i).to_unix()),
        'four sample hours use the real clock across midnight');
        assert(data.daily.map(entry => entry.date.format('%a')).join() ===
            [0, 1, 2].map(i => now.add_days(i).format('%a')).join(), 'sample weekdays include today and the next two local days');
        assert([data.info, ...data.hourly.map(e => e.info), ...data.daily.map(e => e.info)]
            .every(info => root.resolve_relative_path(`icons/weather/${info.get_icon_name()}.svg`).query_exists(null) &&
                info.get_symbolic_icon_name() === `${info.get_icon_name()}-symbolic`),
        'every sample condition is accepted by the live weather icon mapping');
    }
    sampleUnit = 3;
    assert(weatherModel.sampleWeather(now).daily.map(e => `${e.high}/${e.low}`).join() === '24/15,23/14,25/16',
        'daily sample ranges retain the specified values');
    for (const client of [null, {available: false}, {available: true, hasLocation: false},
        {available: true, hasLocation: true, info: {is_valid: () => false}}]) {
        assert(weatherModel.previewWeather(client, true, now).sample, 'missing or failed preview data always has a sample');
        assert(weatherModel.previewWeather(client, false, now) === null, 'desktop weather never acquires sample data');
    }
}

// Match DBusEventSource: changing the range replaces the cache and emits changed
// synchronously, with _curRequest* set before listeners can extend the range.
{
    const begin = new Date(2026, 10, 10), end = new Date(2026, 10, 11);
    const appointment = {date: new Date(2026, 10, 10, 14), end: new Date(2026, 10, 10, 15), summary: 'Today event'};
    class EventSource extends Signals {
        constructor() { super(); this.requests = []; this.events = []; }
        requestRange(from, to) {
            if (+from === +this._lastRequestBegin && +to === +this._lastRequestEnd)
                return;
            this.requests.push([from, to]);
            this._curRequestBegin = this._lastRequestBegin = from;
            this._curRequestEnd = this._lastRequestEnd = to;
            this.events = [];
            if (this.silent)
                return;
            this.emit();
            this.events = [appointment].filter(event => event.date < this._curRequestEnd &&
                event.end > this._curRequestBegin);
            this.emit();
        }
        getEvents(from, to) { return this.events.filter(event => event.date < to && event.end > from); }
    }
    let now = GLib.DateTime.new_local(2026, 11, 10, 12, 0, 0);
    const ticks = new Set();
    const dateMenu = {_eventSource: new EventSource()};
    const Calendar = new Function('St', 'Clutter', 'GLib', 'GObject', 'Atk', 'Pango', 'Main', 'watchClock', 'timeFormat',
        `${plain(read('lib/widgets/calendar.js'))}\nreturn CalendarWidget;`)(
        {Widget: Actor, BoxLayout: Actor, Label: Actor, ScrollView: Actor, PolicyType: {NEVER: 0, AUTOMATIC: 1}}, {Orientation: {VERTICAL: 1}},
        {DateTime: {new_now_local: () => now,
            new_from_unix_local: seconds => GLib.DateTime.new_from_unix_local(seconds)}},
        {registerClass: klass => klass}, {StateType: {HORIZONTAL: 0}}, {EllipsizeMode: {END: 0}},
        {panel: {statusArea: {dateMenu}}},
        (_owner, callback) => { ticks.add(callback); return () => ticks.delete(callback); }, () => '%H:%M');
    const source = dateMenu._eventSource;
    const laterMonth = [new Date(2026, 11, 1), new Date(2027, 0, 1)];
    let popupMonth = laterMonth;
    const popupOwner = {};
    // Stock Calendar's changed listener runs before the widget's listener.
    source.connectObject('changed', () => source.requestRange(...popupMonth), popupOwner);
    const originalRequest = source.requestRange;
    source.requestRange(...laterMonth);
    const today = new Calendar();
    assert(!ticks.size && source.users.size === 1 && source.requestRange === originalRequest,
        'unmapped Today acquires no clock, event subscription or range override');
    today.mapped = true; today.emit('notify::mapped');
    const covers = (from, to) => source._curRequestBegin <= from && source._curRequestEnd >= to;
    const hasToday = () => today._events.children[0]?.children[1]?.text === appointment.summary;
    assert(covers(begin, end) && covers(...laterMonth) && hasToday(),
        'Today initially extends the popup range and renders its event');
    for (const month of [[new Date(2026, 9, 1), new Date(2026, 10, 1)], laterMonth]) {
        popupMonth = month;
        source.requestRange(...month);
        assert(covers(begin, end) && covers(...month) && hasToday(),
            'browsing an earlier or later popup month keeps both that month and today in the shared cache');
    }
    const count = source.requests.length;
    source.emit();
    assert(source.requests.length === count && hasToday(), 'covered source changes do not request or recurse again');
    const sharedRequest = source.requestRange;
    const preview = new Calendar();
    preview.mapped = true; preview.emit('notify::mapped');
    preview.destroy();
    assert(source.requestRange === sharedRequest && hasToday(), 'closing a preview retains range sharing for the desktop widget');
    // A vanished service clears _lastRequest* while retaining its current range.
    source._lastRequestBegin = source._lastRequestEnd = null;
    source._curRequestBegin = laterMonth[0];
    source._curRequestEnd = laterMonth[1];
    source.emit();
    assert(covers(begin, end) && covers(...laterMonth), 'cache reset still preserves the current popup month');
    source.silent = true;
    originalRequest.call(source, ...laterMonth);
    now = now.add_minutes(1);
    for (const tick of ticks)
        tick();
    assert(covers(begin, end) && covers(...laterMonth), 'minute tick repairs range changes that emitted no signal');
    now = GLib.DateTime.new_local(2026, 11, 11, 0, 0, 0);
    for (const tick of ticks)
        tick();
    assert(covers(new Date(2026, 10, 11), new Date(2026, 10, 12)) && today._day.text === '11',
        'midnight advances the requested day while retaining the popup month');
    const retainedRequest = source.requestRange.bind(source);
    dateMenu._eventSource = new EventSource();
    now = now.add_minutes(1);
    for (const tick of ticks)
        tick();
    assert(source.users.size === 1 && source.requestRange === originalRequest && dateMenu._eventSource.users.size === 1,
        'source replacement disconnects the old widget watch and restores its source method');
    source.disconnectObject(popupOwner);
    retainedRequest(...laterMonth);
    assert(+source._curRequestBegin === +laterMonth[0] && +source._curRequestEnd === +laterMonth[1],
        'retained range wrappers fall through to stock after their last widget releases');
    today.visible = false; today.emit('notify::visible');
    assert(!ticks.size && !dateMenu._eventSource.users.size && dateMenu._eventSource.requestRange === originalRequest,
        'hiding Today releases the clock, event source and range wrapper immediately');
    now = now.add_days(1);
    today.visible = true; today.emit('notify::visible');
    assert(ticks.size === 1 && dateMenu._eventSource.users.size === 1 && today._day.text === '12',
        'showing Today reacquires one subscription and refreshes after a hidden midnight');
    today.mapped = false; today.emit('notify::mapped');
    assert(!ticks.size && !dateMenu._eventSource.users.size && dateMenu._eventSource.requestRange === originalRequest,
        'unmapping Today also releases every shared resource');
    today.destroy();
    assert(!ticks.size && !dateMenu._eventSource.users.size && dateMenu._eventSource.requestRange === originalRequest,
        'Today releases source signals, the minute watch and range sharing on destroy');
}

class Scrollable extends Actor {}
class ScrollBar extends Actor {}
function addScrollbars(scroll, adjustment = new Actor({value: 0})) {
    scroll.vadjustment = adjustment;
    scroll.add_child(new ScrollBar({adjustment: new Actor(), opacity: 255}));
    scroll.add_child(new ScrollBar({adjustment, opacity: 255}));
}
const fadeNoteScroll = loadFadeNoteScroll(GLib);
class ScrollView extends Actor {
    _init(props) { super._init(props); addScrollbars(this); }
    set_child(actor) {
        if (!(actor instanceof Scrollable))
            throw new Error('ScrollView child must implement StScrollable');
        this.insert_child_at_index(actor, 0);
    }
}
class LiveWidget extends Actor {
    _init(context) { super._init(); this.context = context; }
}
class Layout {
    constructor(props) { Object.assign(this, props); }
}
const theme = new Signals(), widgetSettings = new Signals(), client = new Signals();
const groups = new Set(), grabs = new Set(), idles = new Map();
let nextIdle = 0;
let workArea;
const monitor = {index: 0, x: 0, y: 0, width: 1536, height: 960};
const stage = new Actor({width: 1536, height: 960});
const layoutManager = new Signals();
Object.assign(layoutManager, {primaryMonitor: monitor, uiGroup: new Actor(), getWorkAreaForMonitor: () => workArea});
const main = {sessionMode: Object.assign(new Signals(), {currentMode: 'user'}), layoutManager, getStyleVariant: () => 'dark',
    pushModal() { const grab = new Signals(); grab.is_revoked = () => false; grabs.add(grab); return grab; },
    popModal(grab) { grabs.delete(grab); }};
const installedApps = new Map();
const contactBookState = {available: false, users: new Set()};
const pickerContacts = {ref(callback) { contactBookState.users.add(callback); callback(); return () => contactBookState.users.delete(callback); }};
const focusAvailability = new Actor();
let focusEnabled = false;
let pickerTextDirection = 0;
const helpLaunches = [], helpResults = [], focusScrolls = [];
const launchContext = {};
class TextRow extends Scrollable {}
const pickerModule = new Function('isUserSession', 'registryStub', 'Gio', 'St', 'Clutter', 'GLib', 'GObject', 'Atk', 'Pango', 'Shell', 'Main', 'global',
    'weatherClient', 'addSoftShadow', 'ClockWidget', 'BatteryWidget', 'CalendarWidget', 'WeatherWidget', 'weatherAvailable',
    'NotesWidget', 'ChronographWidget', 'IconPlate', 'setTimelineBezier', 'contactsSource', 'contactsAvailable', 'missingWidget',
    'focusAvailability', 'focusFeature', 'ensureActorVisibleInScrollView', 'TextRow',
    `${shellStyleBindings}\nconst CalendarView = CalendarWidget;
    const BallWidget = ClockWidget, EyesWidget = ClockWidget, FlyWidget = ClockWidget, CatWidget = ClockWidget;
    const DiskSpaceWidget = ClockWidget, SystemMonitorWidget = ClockWidget, NetworkMonitorWidget = ClockWidget;
    const NowPlayingWidget = ClockWidget, VolumeMixerWidget = ClockWidget;
    const FocusWidget = ClockWidget;
    const QuickTogglesWidget = ClockWidget;
    const ScreenshotsWidget = ClockWidget, ClipboardWidget = ClockWidget;
    const SunWidget = ClockWidget, MoonWidget = ClockWidget;
    const AlarmWidget = ClockWidget, FilesWidget = ClockWidget, FileActionsWidget = ClockWidget, ContactsWidget = ClockWidget,
        PhotosWidget = ClockWidget, UpNextWidget = ClockWidget, GlanceWidget = ClockWidget;
    ${plain(read('lib/widgetDrag.js'))}\nconst thirdPartyWidgets = registryStub, mergeWidgets = (ours, extra) => [...ours, ...extra];
    const MissingWidget = ClockWidget;
    ${desktopWidgetSource}\n${plain(read('features/widgetPicker.js'))}
    return {WIDGETS, WidgetPicker, ClockFaceChooser, showWidgetPicker, setShellVariant};`)(
    isUserSession, registryStub, {FileIcon: class { constructor(props) { Object.assign(this, props); } },
        ThemedIcon: class { constructor(props) { Object.assign(this, props); } },
        File: {new_for_path: path => ({path})},
        AppInfo: {launch_default_for_uri_async(uri, context, cancellable, callback) {
            helpLaunches.push({uri, context, cancellable, callback});
        }, launch_default_for_uri_finish: result => helpResults.push(result)}},
    {Widget: Actor, BoxLayout: Scrollable, Viewport: Scrollable, ScrollView, Label: Actor, Button, Bin: Actor,
        Entry: Actor, Icon: Actor, PolicyType: {NEVER: 0, AUTOMATIC: 1},
        ThemeContext: {get_for_stage: () => theme}, Settings: {get: () => widgetSettings}},
    {FixedLayout: Layout, BinLayout: Layout, FlowLayout: Layout, BindConstraint: Layout, BindCoordinate: {SIZE: 0},
        ActorBox: class extends Layout { get_width() { return this.x2 - this.x1; } },
        LongPressGesture: class extends Actor { get_point_event() { return this.event; } }, EventPhase: {CAPTURE: 1}, BUTTON_PRIMARY: 1,
        Orientation: {HORIZONTAL: 0, VERTICAL: 1}, ActorAlign: {CENTER: 0, END: 1, START: 2, FILL: 3}, TextDirection: {RTL: 1},
        get_default_text_direction: () => pickerTextDirection,
        AnimationMode: {EASE_OUT_CUBIC: 0}},
    {idle_add(_priority, callback) { idles.set(++nextIdle, callback); return nextIdle; },
        source_remove(id) { idles.delete(id); }},
    {registerClass: klass => klass}, {StateType: {HORIZONTAL: 0}, Role: {DIALOG: 0}}, Pango,
    {ActionMode: {POPUP: 0}, AppSystem: {get_default: () => ({lookup_app: id => installedApps.get(id)})}}, main,
    {stage, display: new Signals(), focus_manager: {add_group: actor => groups.add(actor), remove_group: actor => groups.delete(actor)},
        create_app_launch_context(timestamp, workspace) {
            assert(timestamp === 0 && workspace === -1, 'widget help uses the default app launch context');
            return launchContext;
        }},
    () => client, () => {}, LiveWidget, LiveWidget, LiveWidget, LiveWidget, () => weather, LiveWidget, LiveWidget,
    class extends Actor { _init(app, diameter) { super._init({app, diameter}); } },
    (transition, ...points) => { transition.bezier = points; }, pickerContacts, () => contactBookState.available, missingWidget,
    focusAvailability, () => focusEnabled, (view, actor) => focusScrolls.push({view, actor}), TextRow);
const flushIdles = () => {
    for (const [id, callback] of [...idles]) {
        idles.delete(id);
        callback();
    }
};
{
    let clockChanged = null, clockReleased = false, measurementScale = 1;
    const weatherClient = new Signals();
    Object.assign(weatherClient, {available: true, hasLocation: true, updates: 0,
        update() { this.updates++; },
        info: {is_valid: () => true, get_forecast_list: () => [], get_value_temp: () => [true, 20],
            get_value_temp_min: () => [true, 15], get_value_temp_max: () => [true, 25],
            get_conditions: () => 'Clear', get_location: () => ({get_city_name: () => 'Here'})}});
    const Weather = new Function('St', 'Clutter', 'GLib', 'GObject', 'Atk', 'Pango', 'Main', 'GWeather', 'weatherGicon', 'watchClock', 'Gio', 'global',
        `${plain(read('lib/widgets/weather.js'))}\nreturn WeatherWidget;`)(
        {Widget: Actor, DrawingArea: Actor, BoxLayout: Actor, Label: Actor, Icon: Actor,
            ThemeContext: {get_for_stage: () => ({scale_factor: measurementScale})}},
        {Orientation: {VERTICAL: 1}, ActorAlign: {CENTER: 0}},
        {DateTime: GLib.DateTime, TimeZone: GLib.TimeZone, dpgettext2: GLib.dpgettext2,
            idle_add(_priority, callback) { idles.set(++nextIdle, callback); return nextIdle; },
            source_remove(id) { idles.delete(id); }},
        {registerClass: klass => klass}, {StateType: {HORIZONTAL: 0}}, Pango,
        {panel: {statusArea: {dateMenu: {_weatherItem: {_weatherClient: weatherClient}}}}},
        sampleGWeather, () => ({}), (_owner, changed) => {
            clockChanged = changed; return () => { clockReleased = true; };
        }, sampleGio, {stage: {}});
    const previews = ['weather', 'weather-freeform'].map(kind => new Weather({kind, preview: true}));
    for (const preview of previews)
        assert(!preview._data.sample && preview._data.temperature === '20°', 'configured previews prefer live data');
    const widget = new Weather();
    let measured = 0;
    widget.create_pango_layout = value => { measured++; return Actor.prototype.create_pango_layout.call(widget, value); };
    const width = widget._measure('21°', 24);
    assert(widget._measure('21°', 24) === width && measured === 1, 'weather reuses the exact Pango ink measurement');
    widget._measure('22°', 24); widget._measure('21°', 25); widget._measure('21°', 24, Pango.Weight.BOLD);
    assert(measured === 4, 'weather cache distinguishes text, size and weight');
    measurementScale = 2; widget._measure('21°', 24);
    assert(measured === 5, 'weather cache distinguishes display scales');
    for (const [owner, signal] of [[widget, 'style-changed'], [widget._drawing, 'style-changed'], [widget, 'resource-scale-changed']]) {
        const before = measured;
        owner.emit(signal); widget._measure('21°', 24);
        assert(measured === before + 1, `${signal} invalidates cached weather measurements`);
    }
    for (let i = 0; i < 300; i++) widget._measure(String(i), 24);
    assert(widget._measurements.size <= 256, 'weather measurement storage stays bounded during resizing');
    widget.emit('notify::mapped');
    assert(!idles.size, 'unmapped weather does not request an update');
    widget.mapped = true;
    widget.emit('notify::mapped'); widget.emit('notify::mapped');
    assert(idles.size === 1, 'weather maps with one deferred update and no unsupported map signal');
    widget.mapped = false;
    widget.emit('notify::mapped'); flushIdles();
    assert(!weatherClient.updates, 'weather unmapped before its idle skips the update');
    widget.mapped = true; widget.emit('notify::mapped'); flushIdles();
    assert(weatherClient.updates === 1, 'mapped weather updates its shared client');
    weatherClient.info.get_value_temp = () => [true, 21]; clockChanged();
    assert(widget.accessible_name.includes('21°'), 'shared wall clock resamples forecasts and watches GNOME hour format');
    weatherClient.info.is_valid = () => false; weatherClient.emit();
    assert(widget.accessible_name === 'Weather unavailable', 'failed forecast keeps a configured location');
    for (const preview of previews)
        assert(preview._data.sample && preview.accessible_name === 'Sample weather' && preview._icons[0]._icon.gicon,
            'both weather preview kinds display accessible samples on a failed reading');
    weatherClient.hasLocation = false; weatherClient.emit();
    assert(widget.accessible_name.includes('Set a location'), 'missing location retains the setup hint');
    for (const preview of previews) {
        assert(preview._data.sample && preview.accessible_name === 'Sample weather', 'unconfigured previews stay populated');
        preview.destroy();
    }
    widget.emit('notify::mapped'); widget.destroy();
    assert(!idles.size && !weatherClient.users.size && clockReleased, 'weather destroy removes its idle, client subscription and shared clock watch');
}
const feature = {constructor: WidgetHost, widgetCount: WidgetHost.prototype.widgetCount, _store: {items: []},
    _enabled: true, _settings: {}, _extension: {path: '/ext'}, _dialogs: new Set(), added: [],
    addWidget(definition, config, origin) { this.added.push({kind: definition.kind, config, origin}); }};
const finiteGeometry = actor => [actor.width, actor.height, actor.x, actor.y, actor.scale_x, actor.scale_y].every(Number.isFinite) &&
    actor.children.every(finiteGeometry);
theme.scale_factor = 1;
const fullArea = {x: 0, y: 32, width: 1536, height: 880};
workArea = fullArea;
weather = true;
let initialRefreshes = 0;
const pickerRefresh = pickerModule.WidgetPicker.prototype._refresh;
pickerModule.WidgetPicker.prototype._refresh = function () { initialRefreshes++; return pickerRefresh.call(this); };
const picker = pickerModule.showWidgetPicker(feature);
assert(initialRefreshes === 1 && !contactBookState.users.size, 'constructor builds once using current availability without acquiring Contacts');
flushIdles();
stage.emit('after-paint');
assert(!contactBookState.users.size && !picker._contactsIdle, 'an unrelated stage paint before the card maps cannot acquire Contacts');
picker.mapped = picker.card.mapped = true;
picker.card.opacity = 255;
stage.emit('after-paint');
assert(!picker._contactsPaint && picker._contactsIdle && !contactBookState.users.size,
    'first visible card paint disconnects its one-shot handler and queues acquisition off the paint stack');
flushIdles();
assert(contactBookState.users.size === 1, 'Contacts subscribes after the first painted frame');
flushIdles();
pickerModule.WidgetPicker.prototype._refresh = pickerRefresh;
function trackStyleClasses(actor) {
    actor.add_style_class_name = name => {
        if (!actor.has_style_class_name(name))
            actor.style_class = [actor.style_class, name].filter(Boolean).join(' ');
    };
    actor.remove_style_class_name = name => {
        if (actor.has_style_class_name(name))
            actor.style_class = actor.style_class.split(/\s+/).filter(style => style !== name).join(' ');
    };
}
trackStyleClasses(picker);
for (const [variant, expected] of [[true, true], [false, true], [null, false]]) {
    pickerModule.setShellVariant(variant);
    flushIdles();
    assert(picker.has_style_class_name('andromeda-widget-light') === expected,
        `The open widget picker updates its light class for palette ${variant}`);
}
{
    const previews = [...picker.previews.values()], rows = [...picker._rows.values()], gridRows = [...picker.grid.children];
    const key = picker._refreshKey;
    picker._queueRefresh(); picker._queueRefresh(); registryStub.emit('changed');
    assert(idles.size === 1, 'a burst of notifications queues exactly one refresh');
    flushIdles();
    assert(!idles.size && picker._refreshKey === key && previews.every((preview, i) => preview === [...picker.previews.values()][i]) &&
        rows.every((row, i) => row === [...picker._rows.values()][i]) && gridRows.every((row, i) => row === picker.grid.children[i]),
    'unchanged structural inputs retain every row and preview without leaving work at rest');
    contactBookState.available = true;
    for (const callback of contactBookState.users) callback();
    flushIdles();
    assert(picker._rows.has('Contacts') && previews.every((preview, i) => preview === [...picker.previews.values()][i]) &&
        gridRows.every((row, i) => row === picker.grid.children[i]) && picker._rows.get('Featured') === rows[0],
    'Contacts availability reconciles only the sidebar while the Featured grid and row stay intact');
    contactBookState.available = false;
    for (const callback of contactBookState.users) callback();
    flushIdles();
    picker._dragging = true;
    picker.entry.text = 'clock'; picker._queueRefresh();
    assert(picker._refreshPending && !idles.size, 'dragging retains invalidation without running a refresh loop');
    picker._dragging = false; picker._queueRefresh(); flushIdles();
    assert(picker.previews.size === 1 && picker.previews.get('clock-analog') === previews[0],
        'pending query invalidation reuses the surviving preview after dragging ends');
    picker.entry.text = ''; picker._queueRefresh(); flushIdles();
}

assert(registryStub.rescans === 1, 'opening the picker explicitly rescans the third-party registry');
assert(picker.cardWidth === 900 && picker.cardHeight === 720 && finiteGeometry(picker), 'picker has finite spec dimensions');
assert([...picker._rows.keys()].join() === 'Featured,At a Glance,Battery,Calendar,Clipboard,Clock,Files,Media,Notes,Photos,Quick settings,Screenshots,Sky,System,Toys,Up next,Weather', 'spec row names are the selection keys; unavailable Contacts is hidden');
{
    // Design pass 2026-11-11: previews in a row share a bottom edge; search and Create share a row.
    const weatherFrame = picker.previews.get('weather').viewport, noteFrame = picker.previews.get('note').viewport;
    const tallest = picker.previews.get('up-next').viewport._previewHeight;
    const margin = Number(/margin-top: ([\d.]+)px/.exec(weatherFrame.style)?.[1]);
    const noteMargin = Number(/margin-top: ([\d.]+)px/.exec(noteFrame.style)?.[1]);
    assert(Math.abs(margin - (tallest - weatherFrame._previewHeight)) < 0.01 &&
        Math.abs(noteMargin - (tallest - noteFrame._previewHeight)) < 0.01, 'short previews are pushed down so the row\'s titles line up');
    assert(picker.entry.x_expand && picker.left.children[0] === picker.entry && !('createChip' in picker),
        'search has the first row of the left pane to itself (no New note chip)');
}
for (const app of ['Clock', 'Calendar', 'Weather', 'Battery']) {
    const icon = picker._rows.get(app).children[0].children[0].children[0];
    assert(app === 'Battery' ? icon.gicon.file.path.endsWith('/icons/andromeda-battery-category-symbolic.svg')
        : icon.gicon.names[0] === WIDGETS.filter(widget => widget.app === app)[0].fallbackIcon &&
            icon.gicon.names.at(-1) === 'application-x-addon-symbolic',
        `${app}: picker row passes the registry fallback to St.Icon`);
}
const rows = {Featured: 'clock-analog,battery,calendar,weather,note,up-next', Battery: 'battery', Calendar: 'calendar,calendar-schedule,calendar-month',
    Clock: 'clock-analog,clock-digital,clock-stacked,clock-cities,clock-stopwatch,clock-timer,clock-alarm,digital-clock', Notes: 'note,note-collection,note-capture',
    Toys: 'bouncy-ball,eyes,fly,sleepy-cat', System: 'disk-space,system-monitor,network-monitor', Media: 'now-playing,volume-mixer', 'Quick settings': 'quick-toggles', Screenshots: 'screenshots', Clipboard: 'clipboard', Sky: 'sun,moon', Weather: 'weather,weather-freeform'};
for (const [app, expectedKinds] of Object.entries(rows)) {
    const previous = [...picker.previews.values()];
    picker._rows.get(app).emit('clicked', 1);
    assert(picker.selectedApp === app && [...picker.previews.keys()].join() === expectedKinds,
        `${app}: row builds exactly its live previews`);
    assert(previous.every(preview => picker.previews.get(preview.definition.kind) === preview || preview.destroyed) && finiteGeometry(picker), `${app}: only removed previews are released and geometry stays finite`);
    if (app === 'Clock')
        assert(picker.previews.get('clock-cities').viewport._previewHeight ===
            picker.previews.get('clock-stopwatch').viewport._previewHeight,
        'Digital cities gives its square cards the same preview height as the neighboring clocks');
}
assert(!picker._rows.has('Focus'), 'picker omits Focus when the feature is disabled');
focusEnabled = true;
focusAvailability.emit('changed', feature._extension);
flushIdles();
picker.selectApp('Focus');
assert(picker._rows.has('Focus') && picker.previews.get('focus').definition.previewSize.join() === '192,192',
    'enabling Focus reveals its square preview in an open picker');
focusEnabled = false;
focusAvailability.emit('changed', feature._extension);
flushIdles();
assert(!picker._rows.has('Focus') && !picker.previews.has('focus'), 'disabling Focus removes its row and preview');
contactBookState.available = true;
for (const callback of [...contactBookState.users]) callback();
flushIdles();
picker.selectApp('Contacts');
assert(picker._rows.has('Contacts') && [...picker.previews.keys()].join() === 'contact,contacts-favorites',
    'an available EDS book reveals Individual contact and Favorite contacts in the open picker');
picker.selectApp('Weather');
for (const kind of ['weather', 'weather-freeform']) {
    const view = picker.previews.get(kind).viewport.children[0];
    const definition = widgetDefinition(kind);
    assert(view.width === definition.previewSize[0] * theme.scale_factor && view.height === definition.previewSize[1] * theme.scale_factor,
        `${kind}: picker allocates source preview pixels independently of desktop cell spans`);
}
contactBookState.available = false;
for (const callback of [...contactBookState.users]) callback();
flushIdles();
assert(!picker._rows.has('Contacts') && picker.selectedApp === 'Weather', 'losing the last EDS book hides its picker entries without disturbing other apps');
picker.selectApp('unknown');
assert(picker.selectedApp === 'Weather', 'unknown app cannot change the selected row');
weather = false;
client.emit();
flushIdles();
assert(picker._rows.has('Weather') && picker.selectedApp === 'Weather' && picker.previews.has('weather') &&
    !picker.previews.get('weather').addButton.reactive && picker.previews.get('weather').viewport.children[0].context.preview &&
    picker.previews.get('weather').accessible_name === 'Weather: Set a location',
    'unavailable Weather stays discoverable with a disabled location hint');
picker.previews.get('weather').emit('clicked', 1);
assert(!picker.destroyed && !feature.added.length, 'unavailable Weather cannot be added');
picker.entry.text = '  SIMPLE ';
picker._refresh();
assert([...picker._rows.keys()].join() === 'Featured,Clock' && [...picker.previews.keys()].join() === 'digital-clock',
    'search switches to the app for a non-featured widget');
picker.entry.text = 'no matches';
picker._refresh();
assert(picker.previews.size === 0 && picker.grid.children.length === 1, 'empty search has a message without throwing');
picker.entry.text = '';
picker._refresh();
picker.selectApp('Clock');
picker.previews.get('clock-analog').addButton.emit('clicked', 1);
flushIdles();
const chooser = [...feature._dialogs][0];
assert(picker.destroyed && chooser instanceof pickerModule.ClockFaceChooser && [...chooser.faces.keys()].join() === CLOCK_FACES.join(),
    'analog Add closes the picker and opens the four-face chooser');
assert(!feature.added.length && finiteGeometry(chooser), 'analog is not placed until a face is chosen');
chooser.faces.get('scallop').emit('clicked', 1);
assert(chooser.destroyed && feature.added.at(-1).kind === 'clock-analog' && feature.added.at(-1).config.face === 'scallop',
    'Scallop selection adds the analog with its saved face');
let changedFace;
const changeFace = new pickerModule.ClockFaceChooser(feature, {face: 'scallop', extra: 'kept'}, config => { changedFace = config; }).open();
flushIdles();
changeFace.faces.get('numbers').emit('clicked', 1);
assert(changeFace.destroyed && changedFace.face === 'numbers' && changedFace.extra === 'kept' && feature.added.length === 1,
    'Change face retains other config and calls back without adding a second widget');
for (const [app, kind] of [['Battery', 'battery'], ['Calendar', 'calendar']]) {
    const next = pickerModule.showWidgetPicker(feature);
    flushIdles();
    next.selectApp(app);
    next.previews.get(kind).emit('clicked', 1);
    assert(next.destroyed && feature.added.at(-1).kind === kind, `${app}: preview click adds the registered kind`);
}
for (const bounds of [[NaN, NaN, 0, 0], [20, 30, 0, 120], [20, 30, 120, 0],
    [NaN, Infinity, 120, 120], [20, 30, 120, 120]]) {
    const next = pickerModule.showWidgetPicker(feature);
    flushIdles();
    next.selectApp('Notes');
    const viewport = next.previews.get('note').viewport;
    // A preview clicked immediately after selectApp may not have an allocation.
    viewport.get_transformed_position = () => bounds.slice(0, 2);
    viewport.get_transformed_size = () => bounds.slice(2);
    next.previews.get('note').emit('clicked', 1);
    const origin = feature.added.at(-1).origin;
    assert(bounds.every(Number.isFinite) && bounds[2] > 0 && bounds[3] > 0
        ? Object.values(origin).join() === bounds.join() : origin === null,
    'zero-size or non-finite preview bounds use the default drop; allocated previews retain their origin');
}
// Rev 31: the host guards every add path; picker state changes keep the live preview.
{
    const host = Object.assign(new WidgetHost(), {_enabled: true, _ready: true,
        _settings: {get_boolean: () => true}, _extension: {path: '/ext'}, _dialogs: new Set(), _actors: new Map(),
        _store: {items: [{type: 'file', kind: 'note'}, {type: 'app', kind: 'note'}], changes: 0,
            changed() { this.changes++; }},
        searches: 0, clears: 0, renders: 0, geometryCalls: 0, drags: 0,
        _freeCell() { this.searches++; return {col: 0, row: 0}; },
        _geometry() { this.geometryCalls++; return {columns: 100, rows: 100}; },
        _clearWidgetAdd() { this.clears++; this._widgetAdd = null; },
        _queueRender() { this.renders++; }, select() {},
        beginWidgetPreviewDrag() { this.drags++; return false; }});
    const note = pickerModule.WIDGETS.find(widget => widget.kind === 'note');
    const clock = pickerModule.WIDGETS.find(widget => widget.kind === 'clock-analog');
    const notices = widgetNotices.length;
    assert(host.widgetCount('note') === 0, 'Rev 31: file and app items with the same kind do not count');
    for (const definition of [note, clock]) {
        for (let i = 0; i < 5; i++)
            assert(host.addWidget(definition), `Rev 31: ${definition.kind} copy ${i + 1} adds independently`);
    }
    const snapshot = JSON.stringify(host._store.items), pending = host._widgetAdd;
    const activity = () => [host._store.changes, host.searches, host.clears, host.renders, host.geometryCalls].join();
    const before = activity();
    assert(!host.addWidget(note) && widgetNotices.length === notices + 1 &&
        widgetNotices.at(-1) === 'You can have up to 5 of each widget' &&
        JSON.stringify(host._store.items) === snapshot && host._widgetAdd === pending && activity() === before,
    'Rev 31: sixth add only shows the limit notice, without cell search, store changes or animation changes');
    assert(!host.addWidget(clock, {face: 'numbers'}, null, {col: 0, row: 0}) && activity() === before &&
        JSON.stringify(host._store.items) === snapshot && widgetNotices.at(-1) === 'You can have up to 5 of each widget',
    'Rev 31: explicit drag placement and face configs cannot bypass the guard or look up geometry');
    assert(host.addWidget(pickerModule.WIDGETS.find(widget => widget.kind === 'battery')) && host.widgetCount('battery') === 1,
        'Rev 31: another kind still adds when notes and analog clocks are full');
    const external = {...note, kind: 'x:com.example.Limit', thirdParty: true};
    const provider = {...external, kind: 'app:com.example.Limit', provider: true};
    registryStub.definitions = [external, provider];
    for (const definition of [external, provider]) {
        for (let i = 0; i < 5; i++)
            assert(host.addWidget(definition), `Rev 31: ${definition.kind} copy ${i + 1} has its own count`);
        assert(!host.addWidget(definition) && host.widgetCount(definition.kind) === 5,
            `Rev 31: ${definition.kind} refuses its sixth copy`);
    }
    registryStub.definitions = [];
    const next = pickerModule.showWidgetPicker(host); flushIdles();
    next.selectApp('Clock');
    next.previews.get('clock-analog').emit('clicked', 1);
    assert(host._dialogs.size === 1 && !next._closing, 'Rev 31: a capped analog cannot open its face chooser');
    next.selectApp('Notes');
    const preview = next.previews.get('note'), viewport = preview.viewport;
    const row = next._rows.get('Notes');
    assert(preview.opacity === 97 && !preview.reactive && !preview.can_focus &&
        !preview.addButton.reactive && !preview.addButton.can_focus && preview.details.children[1].text === '5 on desktop' &&
        preview.accessible_name === `Notes ${note.title}: 5 already on the desktop` && viewport.children[0].context.preview,
    'Rev 31: a full kind keeps its live preview with disabled opacity, focus, Add and accessible count');
    assert(row.children[0].children[1].children[1].text === '3 widgets' && next.previews.get('note-collection').reactive,
        'Rev 31: the app row count and other kinds stay available');
    const hold = preview.actions[0];
    const shouldHandle = hold.signals.find(signal => signal.name === 'should-handle-sequence').callback;
    const pickerActivity = activity();
    preview.emit('clicked', 1); preview.addButton.emit('clicked', 1);
    next.drag(preview, hold); hold.emit('recognize');
    assert(!shouldHandle(hold, {}) && !host.drags && !next._closing && activity() === pickerActivity && host.widgetCount('note') === 5,
    'Rev 31: capped previews reject clicks and both drag entry paths');
    const current = next.previews.get('note'), live = current.viewport.children[0];
    host._store.items.splice(host._store.items.findIndex(item => item.type === 'widget' && item.kind === 'note'), 1);
    host._changed(); flushIdles();
    assert(next.previews.get('note') === current && current.viewport.children[0] === live && !live.destroyed &&
        current.opacity === 255 && current.reactive && current.can_focus && current.addButton.reactive &&
        current.addButton.can_focus && current.details.children[1].text === '4 × 3' &&
        current.accessible_name === `Add Notes ${note.title}` && shouldHandle(hold, {}),
    'Rev 31: removal refreshes the cached preview and restores its size text, focus, clicks and drag gesture');
    current.emit('clicked', 1);
    assert(next.destroyed && host.widgetCount('note') === 5, 'Rev 31: the re-enabled preview adds its fifth copy');

    const cat = pickerModule.WIDGETS.find(widget => widget.kind === 'sleepy-cat');
    assert(cat.maxCopies === 1 && cat.title === 'Sleepy cat' && cat.description === 'A cat that naps on your desktop',
        'spec 68: registry defines the one-copy cat');
    assert(host.addWidget(cat) && !host.addWidget(cat) && host.widgetCount(cat.kind) === 1 &&
        widgetNotices.at(-1) === 'You can have only one Sleepy cat', 'spec 68: host refuses a second cat with its own notice');
    const cats = pickerModule.showWidgetPicker(host); flushIdles(); cats.selectApp('Toys');
    const catPreview = cats.previews.get(cat.kind);
    assert(!catPreview.reactive && !catPreview.can_focus && catPreview.opacity === 97 &&
        catPreview._sizeLabel.text === '1 of 1' && !catPreview.addButton.reactive,
        'spec 68: limited cat preview shows 1 of 1 and disables Add');
    const catActivity = activity();
    catPreview.emit('clicked', 1); catPreview.addButton.emit('clicked', 1); cats.drag(catPreview, catPreview.actions[0]);
    assert(activity() === catActivity && !host.drags && !cats._closing, 'spec 68: picker clicks and drag cannot add a second cat');
    cats.destroy();

    const directory = Gio.File.new_for_path(GLib.dir_make_tmp('andromeda-widget-limit-XXXXXX'));
    const file = directory.get_child('desktop.json');
    const items = Array.from({length: 7}, (_, index) => ({type: 'widget', kind: 'note', id: `note-${index}`,
        col: index * 4, row: 0, w: 4, h: 3, config: {text: `Note ${index}`}}));
    file.replace_contents(JSON.stringify({version: 1, items}), null, false, Gio.FileCreateFlags.NONE, null);
    const store = new DesktopStore(file);
    await store.load();
    host._store = store;
    const loaded = JSON.stringify(store.items), revision = store._revision;
    assert(store.items.length === 7 && store.items.every((item, index) => item.id === items[index].id) &&
        host.widgetCount('note') === 7 && !host.addWidget(note) && JSON.stringify(store.items) === loaded && store._revision === revision,
    'Rev 31: an imported store retains all seven notes and only refuses new additions');
    store.flush(); file.delete(null); directory.delete(null);
}

// Rev 35: trim old layouts in store order, preserving notes and other saved text.
{
    const directory = Gio.File.new_for_path(GLib.dir_make_tmp('andromeda-widget-trim-XXXXXX'));
    const file = directory.get_child('desktop.json');
    const limitedKinds = ['sleepy-cat', 'fly', 'clock-analog', 'bouncy-ball', 'disk-space', 'x:missing', 'app:missing', '__proto__', 'constructor', undefined];
    const keptKinds = ['note', 'note-collection', 'note-capture', 'x:text', 'app:text', 'unknown-text', 'fly-with-text'];
    const items = [{type: 'app', kind: 'fly', app: 'one.desktop'}, {type: 'file', kind: 'fly', name: 'kept.txt'}];
    for (let index = 0; index < 7; index++) {
        for (const kind of [...limitedKinds, ...keptKinds]) {
            // A string in a ball setting must also be disposable during trimming.
            const config = kind === 'x:text' ? {nested: [{text: `Saved ${index}`}]} :
                kind === 'app:text' ? {providerConfig: {custom: `Saved ${index}`}} :
                kind === 'unknown-text' ? {custom: {memo: `Saved ${index}`}} :
                kind === 'fly-with-text' ? {text: `Saved ${index}`} :
                kind === 'clock-analog' ? {face: 'numbers'} :
                kind === 'bouncy-ball' ? {ballColor: 'red', ballSize: 'medium', lowGravity: index === 6 ? 'true' : true} :
                kind === 'disk-space' ? {disk: 'system', diskName: 'System'} :
                ['x:missing', 'app:missing'].includes(kind) ? {widgetName: 'Missing widget', providerInstance: `instance-${index}`} : {};
            items.push({type: 'widget', kind, id: `${kind}-${index}`, col: index, row: 0, w: 1, h: 1, config});
        }
    }
    // Already past 31 Rev 36's one-time My Computer migration, so load() adds no place item here.
    file.replace_contents(JSON.stringify({version: 1, grid: 3, computerSeeded: true, items}), null, false, Gio.FileCreateFlags.NONE, null);
    const store = new DesktopStore(file, {lookupWidget: widgetDefinition});
    try {
        await store.load();
        const expected = items.filter(item => item.type !== 'widget' || keptKinds.includes(item.kind) ||
            Number(item.id.slice(item.id.lastIndexOf('-') + 1)) < (widgetDefinition(item.kind)?.maxCopies ?? 5));
        assert(store.items.map(item => item.id ?? item.type).join() === expected.map(item => item.id ?? item.type).join(),
            'Rev 35: loading keeps the first five per kind, including missing kinds, without changing store order');
        for (const kind of limitedKinds)
            assert(widgetCount(store.items, kind) === (widgetDefinition(kind)?.maxCopies ?? 5) &&
                !canAddWidget(store.items, kind, widgetDefinition(kind)), `spec 68: ${kind} trims to its own limit`);
        for (const kind of keptKinds)
            assert(widgetCount(store.items, kind) === 7 && !canAddWidget(store.items, kind), `Rev 35: ${kind} keeps all saved text and blocks new copies`);
        assert(store._revision > 0 && store._timeout, 'Rev 35: trimming schedules a save even on a current-grid layout');
        store.flush();
        const saved = JSON.parse(new TextDecoder().decode(file.load_contents(null)[1]));
        assert(JSON.stringify(saved.items) === JSON.stringify(store.items), 'Rev 35: trimmed layout is persisted');
        const restored = new DesktopStore(file, {lookupWidget: widgetDefinition});
        await restored.load();
        assert(JSON.stringify(restored.items) === JSON.stringify(store.items) && restored._revision === 0,
            'Rev 35: reloading the trimmed layout preserves notes and needs no further save');
        restored.flush();
    } finally {
        store.flush(); file.delete(null); directory.delete(null);
    }
}

for (const scale of [1, 2, NaN, undefined, 0, -1, Infinity]) {
    theme.scale_factor = scale;
    for (const area of [fullArea, {x: -100, y: 20, width: 600, height: 500}, {x: 0, y: 0, width: 1, height: 1},
        {x: NaN, y: Infinity, width: NaN, height: 0}, null]) {
        workArea = area;
        const next = pickerModule.showWidgetPicker(feature);
        const faces = new pickerModule.ClockFaceChooser(feature, {}, () => {});
        assert(next.cardWidth > 0 && next.cardHeight > 0 && next._previewSize >= 100 && next._previewSize <= 240 &&
            finiteGeometry(next) && finiteGeometry(faces), `scale ${scale}: invalid work areas and sizes stay finite`);
        if (area?.width === 600) {
            const s = Number.isFinite(scale) && scale >= 1 ? scale : 1;
            assert(next.cardWidth === Math.min(900 * s, 600 - 96 * s) && next.cardHeight === Math.min(720 * s, 500 - 96 * s) &&
                next.card.x === -100 + 48 * s && next.card.y === 20 + 48 * s,
            `scale ${scale}: card clamps and centers in the available work area`);
        }
        next.close(); faces.close();
    }
}
layoutManager.primaryMonitor = null;
stage.width = NaN; stage.height = 0;
const noMonitor = pickerModule.showWidgetPicker(feature);
assert(noMonitor.cardWidth === 900 && noMonitor.cardHeight === 720 && finiteGeometry(noMonitor),
    'missing monitor, work area, stage allocation and scale fall back to spec size');
noMonitor.close();
assert(!feature._dialogs.size && !groups.size && !grabs.size && !idles.size && !client.users.size,
    'closing every picker and chooser releases dialogs, focus groups, modal grabs, idles and weather watches');

{
    let built = 0;
    const external = {kind: 'x:com.example.Test', thirdParty: true, user: true, app: 'Clock', groupKey: 'group:Clock',
        title: 'Example', description: 'Searchable description', fallbackIcon: 'application-x-addon-symbolic',
        spans: [2, 1], minSpans: [1, 1], maxSpans: [4, 2], manifest: {group: 'Clock'},
        create() { built++; return new Actor(); }};
    const rejected = {...external, kind: 'x:com.example.Bad', title: 'Broken', reason: 'Invalid format', description: 'Invalid format',
        available: () => false};
    const systemWidget = {...external, kind: 'x:com.example.System', user: false, app: 'System widgets', groupKey: 'group:System widgets'};
    registryStub.definitions = [external, rejected, systemWidget];
    const next = pickerModule.showWidgetPicker(feature); flushIdles();
    assert(built === 0 && [...next._rows.keys()].slice(-2).join() === 'group:Clock,group:System widgets',
        'third-party rows follow builtins and previews stay lazy, even with matching group names');
    assert(next._apps.children.includes(next._rows.get(systemWidget.groupKey)), 'system-root groups have no Remove overflow');
    const install = next._apps.children.at(-1);
    assert(install.children[0].children[1].children[0].text === 'Install widget' &&
        install.children[0].children[1].children[1].text === 'From a file or folder', 'Install widget row ends the list');
    next.selectApp('group:Clock');
    assert(built === 1 && next.previews.size === 2 && !next.previews.get(rejected.kind).addButton.visible,
        'selected external group builds one live preview and a rejected entry without Add');
    const originalPreview = next.previews.get(external.kind), rejectedPreview = next.previews.get(rejected.kind);
    const gridRow = next.grid.children[0];
    registryStub.emit('changed'); registryStub.emit('changed'); flushIdles();
    assert(built === 1 && next.previews.get(external.kind) === originalPreview && next.grid.children[0] === gridRow,
        'forced unchanged registry notifications keep third-party preview actors and rows');
    external.title = 'Updated example'; registryStub.emit('changed'); flushIdles();
    assert(originalPreview.destroyed && built === 2 && next.previews.get(rejected.kind) === rejectedPreview && next.grid.children[0] === gridRow,
        'metadata changes replace only the affected preview and keep its row and unchanged neighbor');
    external.title = 'Example'; external.spans = [3, 1]; registryStub.emit('changed'); flushIdles();
    assert(built === 3 && next.previews.get(external.kind).definition.spans[0] === 3,
        'span changes invalidate preview construction');
    const currentPreview = next.previews.get(external.kind);
    external.create = () => { built++; return new Actor(); }; registryStub.emit('changed'); flushIdles();
    assert(currentPreview.destroyed && built === 4, 'a changed creation function invalidates construction even with unchanged metadata');
    const order = [next.previews.get(external.kind), next.previews.get(rejected.kind)];
    registryStub.definitions = [rejected, external, systemWidget]; registryStub.emit('changed'); flushIdles();
    assert([...next.previews.values()].every((preview, i) => preview === [order[1], order[0]][i]) &&
        next.grid.children[0].children[0] === order[1] && next.grid.children[0].children[1] === order[0] && built === 4,
    'registry reordering moves existing previews without rebuilding either actor');
    registryStub.definitions = [external, rejected, systemWidget]; registryStub.emit('changed'); flushIdles();
    assert(next._apps.children.map(actor => [...next._rowCache.values()].find(cached => cached.actor === actor)?.row ?? actor)
        .every((row, i) => row === [...next._rows.values(), next._installRow][i]), 'reconciled sidebar actors follow their model order');
    const columns = next._columns;
    next._columns = 2;
    const extras = [0, 1, 2].map(index => ({...external, kind: `x:com.example.Extra${index}`}));
    const definitions = [external, rejected, ...extras];
    registryStub.definitions = [...definitions, systemWidget]; registryStub.emit('changed'); flushIdles();
    const actors = definitions.map(definition => next.previews.get(definition.kind)), builds = built;
    const gridRows = [...next.grid.children];
    const permutation = [3, 1, 2, 4, 0];
    registryStub.definitions = [...permutation.map(index => definitions[index]), systemWidget]; registryStub.emit('changed'); flushIdles();
    assert(next.grid.children.flatMap(row => row.children).every((actor, i) => actor === actors[permutation[i]]) &&
        built === builds && next.grid.children.every((row, i) => row === gridRows[i]),
    'multirow reordering retains actors and rows while updating actual child positions');
    registryStub.definitions = [definitions[2], definitions[4], definitions[0], systemWidget]; registryStub.emit('changed'); flushIdles();
    assert(actors[1].destroyed && actors[3].destroyed && gridRows[2].destroyed && next.grid.children.length === 2 &&
        next.grid.children.flatMap(row => row.children).every((actor, i) => actor === [actors[2], actors[4], actors[0]][i]),
    'removing entries destroys only removed previews and surplus rows after survivors move');
    const replacement = {...external};
    registryStub.definitions = [replacement, rejected, systemWidget]; registryStub.emit('changed'); flushIdles();
    assert(actors[0].destroyed && next.previews.get(external.kind).definition === replacement,
        'replaced definitions invalidate actors and action closures even when metadata and factory match');
    next._columns = columns;
    registryStub.definitions = [external, rejected, systemWidget]; registryStub.emit('changed'); flushIdles();
    const wrapper = next._apps.children.find(group => group.children.includes(next._rows.get('group:Clock')));
    install.emit('clicked', 1);
    wrapper.children[1].emit('clicked', 1);
    assert(next._installing && next.grid.children[0].children[0].text === 'Manage widgets' &&
        next._rows.get('group:Clock').pseudoClasses.has('checked') && !install.pseudoClasses.has('checked'),
    'trailing overflow opens per-widget Remove actions with its own row checked');
    const manage = next.grid.children[0];
    manage.children[1].emit('clicked', 1);
    assert(next.grid.children[0].children[0].text === 'Remove Example? It will disappear from your desktop.', 'Remove requires a concrete confirm card');
    next.grid.children[0].children[1].emit('clicked', 1);
    assert(next._rows.get('group:Clock').pseudoClasses.has('checked'), 'canceling removal keeps the group checked');
    let resolveRemoval, rejectRemoval;
    registryStub.onRemove = () => new Promise((resolve, reject) => { resolveRemoval = resolve; rejectRemoval = reject; });
    const confirmRemoval = () => {
        wrapper.children[1].emit('clicked', 1);
        next.grid.get_first_child().children[1].emit('clicked', 1);
        return next.grid.get_first_child().children.at(-1).signals.find(signal => signal.name === 'clicked').callback();
    };
    const failedRemoval = confirmRemoval();
    wrapper.children[1].emit('clicked', 1);
    const newManageCard = next.grid.get_first_child();
    rejectRemoval(new Error('Remove failed'));
    await failedRemoval;
    assert(next._installing && next.grid.get_first_child() === newManageCard,
        'a stale removal failure preserves a new Manage widgets card in the same group');
    const completedRemoval = confirmRemoval();
    install.emit('clicked', 1);
    const installCard = next.grid.get_first_child();
    registryStub.onRescan = () => {
        registryStub.definitions = [systemWidget];
        registryStub.emit('changed');
    };
    resolveRemoval();
    await completedRemoval;
    assert(next._installing && next.grid.get_first_child() === installCard && idles.size === 1,
        'a stale removal success preserves the Install card and leaves the registry refresh queued');
    flushIdles();
    assert(!next._rows.has('group:Clock') && next.grid.get_first_child() === installCard,
        'the registry refresh updates the sidebar and preserves the Install card');
    registryStub.onRemove = registryStub.onRescan = null;
    registryStub.definitions = [external, rejected, systemWidget];
    next.entry.text = 'searchable description'; next._refresh();
    assert(next._rows.has('group:Clock') && !next._rows.has('Clock'), 'search includes external descriptions');
    next.close();
    assert(!registryStub.users.length, 'picker destruction disconnects registry notifications');
    registryStub.definitions = [];
}

{
    let completeScan;
    registryStub.onRescan = () => new Promise(resolve => { completeScan = resolve; });
    const next = pickerModule.showWidgetPicker(feature); flushIdles();
    const preview = next.previews.values().next().value;
    let refreshes = 0;
    next._refresh = function () { refreshes++; return pickerRefresh.call(this); };
    registryStub.emit('changed'); registryStub.emit('changed');
    completeScan(); await next.ready;
    assert(idles.size === 1, 'scan completion updates only through the coalesced changed signal');
    flushIdles();
    assert(refreshes === 1 && next.previews.values().next().value === preview,
        'forced scan notification performs one structural check and preserves unchanged previews');
    next.destroy(); registryStub.onRescan = null;
}

// Close, disable and lock all destroy picker-owned caches through the host's dialog set.
for (const phase of ['before paint', 'after paint', 'subscribed']) {
    let finishScan;
    registryStub.onRescan = () => new Promise(resolve => { finishScan = resolve; });
    const next = pickerModule.showWidgetPicker(feature); flushIdles();
    if (phase !== 'before paint') {
        next.mapped = next.card.mapped = true; next.card.opacity = 255;
        stage.emit('after-paint');
        if (phase === 'subscribed') flushIdles();
    }
    next._queueRefresh();
    const stale = [...idles.values()];
    const previews = [...next.previews.values()], rows = [...next._rows.values()];
    next.destroy();
    assert(!idles.size && !stage.signals.length && !contactBookState.users.size && !next.previews.size && !next._rowCache.size &&
        !next._definitions && !next._previewOrder.length && previews.every(actor => actor.destroyed) && rows.every(actor => actor.destroyed),
    `${phase}: destruction releases refresh/acquisition sources, paint handler, subscription and cached actors`);
    finishScan(); await next.ready;
    for (const callback of stale) callback();
    registryStub.emit('changed');
    assert(!idles.size && !contactBookState.users.size && !next.previews.size,
        `${phase}: late scan completions and stale queued callbacks cannot revive a destroyed picker`);
    registryStub.onRescan = null;
}
{
    const next = pickerModule.showWidgetPicker(feature); flushIdles();
    next.mapped = next.card.mapped = true; next.card.opacity = 255;
    stage.emit('after-paint');
    main.sessionMode.currentMode = 'unlock-dialog'; flushIdles();
    assert(!contactBookState.users.size, 'deferred Contacts acquisition refuses a locked or login session');
    next.destroy(); main.sessionMode.currentMode = 'user';
}

const css = read('stylesheet.css');
for (const [selector, values] of [
    ['picker-header', ['min-height: 40px', 'margin: 16px 24px']],
    ['picker-title', ['font-size: 18pt']],
    ['app-row', ['min-height: 80px', 'padding: 0 16px']],
    ['app-title', ['font-size: 12pt']], ['app-subtitle', ['font-size: 10.5pt']],
    ['preview', ['padding: 0 4px', 'border: 3px', 'border-radius: 18px']],
    ['preview-title', ['font-size: 10.5pt']], ['detail', ['font-size: 10.5pt']],
    ['preview-content', ['spacing: 8px']], ['preview-details', ['padding: 0 4px']],
    ['add', ['padding: 11px 8px', 'border-radius: 50px']], ['add-content', ['spacing: 8px']],
    ['create', ['min-height: 52px']],
    ['install-tile', ['padding: 0 20px 0 14px', 'border-radius: 24px']],
    ['install-note', ['padding: 0 4px']], ['install-link-label', ['font-size: 10.5pt', 'font-weight: 500']],
]) {
    const rule = css.match(new RegExp(`\\.andromeda-widget-${selector} \\{([^}]+)\\}`))[1];
    assert(values.every(value => rule.includes(value)), `${selector}: source sizes/padding/type are applied`);
}
assert(/\.andromeda-widget-install-tile > \.andromeda-widget-app-content\s*\{\s*-andromeda-row-min-height: 76px;/u.test(css) &&
    !/\.andromeda-widget-install-tile\s*\{[^}]*\bmin-height:/u.test(css),
'the Install tile gets its 76 px floor from the content row');
for (const [category, glyph] of [['battery', 'bolt'], ['note', 'sticky_note_2']]) {
    const svg = read(`icons/andromeda-${category}-category-symbolic.svg`);
    const upstream = read(`tools/icons/vendor/material-symbols-svg-400-0.48.3/outlined/${glyph}-fill.svg`);
    assert(svg.includes('width="24" height="24" viewBox="0 0 960 960"') &&
        svg.includes('fill="#bebebe" transform="translate(0 960)"') &&
        svg.match(/ d="([^"]+)"/u)[1] === upstream.match(/ d="([^"]+)"/u)[1],
    `${category}: symbolic category icon uses the bundled Material Symbols path`);
}

// Exercise timers against the actual analog actor, including every chooser face.
{
    const timers = new Map(), watchers = new Set();
    let timerId = 0, wallTime = 1234500;
    const Clock = new Function('St', 'GLib', 'GObject', 'Atk', 'GnomeDesktop', 'Gio', 'Pango', 'PangoCairo', 'Cairo', 'global',
        `${plain(read('lib/widgets/clock.js'))}\nreturn ClockWidget;`)(
        {ThemeContext: {get_for_stage: () => ({scale_factor: 1})}, DrawingArea: class extends Actor {
            queue_repaint() { this.repaints = (this.repaints ?? 0) + 1; }
        }},
        {DateTime: GLib.DateTime, get_real_time: () => wallTime * 1000,
            timeout_add(_priority, delay, callback) { timers.set(++timerId, {delay, callback}); return timerId; },
            source_remove: id => timers.delete(id)},
        {registerClass: klass => klass}, {StateType: {HORIZONTAL: 0}},
        {WallClock: class extends Signals { constructor() { super(); watchers.add(this); } }},
        {Settings: class extends Signals { get_string() { return '24h'; } }},
        {SCALE: Pango.SCALE, Weight: {NORMAL: 400, MEDIUM: 500, HEAVY: 900}}, {show_layout() {}}, {LineCap: {ROUND: 0}}, {stage: {}});
    for (const face of CLOCK_FACES) {
        wallTime = 1234500;
        const actor = new Clock({face});
        assert(!timers.size, `${face}: constructed but unmapped analog has no timer`);
        actor.get_theme_node = () => ({lookup_color: () => [true, {red: 0, green: 0, blue: 0, alpha: 255}],
            get_font: () => ({copy: () => ({set_family() {}, set_absolute_size() {}, set_weight() {}})})});
        actor.create_pango_layout = () => ({set_font_description() {}, get_size: () => [10 * Pango.SCALE, 10 * Pango.SCALE],
            get_pixel_extents: () => [{x: 0, y: 0, width: 10, height: 10}]});
        const paint = seconds => {
            const geometry = [];
            const cr = {translate() {}, scale() {}, curveTo() {}, moveTo() {}, lineTo: (...point) => geometry.push(point),
                arc: (...arc) => geometry.push(arc), closePath() {}, newPath() {}, fillPreserve() {}, fill() {}, setSourceRGBA() {},
                setLineCap() {}, setLineWidth() {}, stroke() {}, strokePreserve() {}, save() {}, rotate: angle => geometry.push(['rotation', angle]), newSubPath() {}, restore() {}};
            actor._analog(cr, 176, 176, GLib.DateTime.new_local(2026, 11, 10, 9, 30, seconds));
            return JSON.stringify(geometry);
        };
        assert(paint(10) !== paint(11), `${face}: painted seconds geometry advances within the same minute`);
        actor.mapped = true; actor.emit('notify::mapped');
        assert(timers.size === 1 && timers.get(actor._seconds).delay === 500,
            `${face}: mapping starts one timer aligned to the next whole second`);
        const before = actor.repaints;
        const [id, timer] = [...timers][0];
        timers.delete(id); wallTime += timer.delay; timer.callback();
        assert(actor.repaints === before + 1 && timers.size === 1 && timers.get(actor._seconds).delay === 1000,
            `${face}: a second repaints and schedules the next aligned one-shot`);
        actor.visible = false; actor.emit('notify::visible');
        assert(!timers.size, `${face}: hidden actor stops ticking even if mapped`);
        actor.visible = true; actor.emit('notify::visible');
        assert(timers.size === 1, `${face}: showing restarts seconds`);
        actor.mapped = false; actor.emit('notify::mapped');
        assert(!timers.size, `${face}: unmapping stops seconds`);
        actor.mapped = true; actor.emit('notify::mapped'); actor.destroy();
        assert(!timers.size, `${face}: destroy removes its pending seconds source`);
    }
    const digital = new Clock({kind: 'clock-digital'});
    digital.mapped = true; digital.emit('notify::mapped');
    assert(!timers.size, 'digital clocks retain their shared minute-only clock');
    digital.destroy();
    assert([...watchers].every(watch => !watch.users.size), 'all analog/digital clock watches released');
}

// St's fixed layout reports child extents unless the viewport overrides its request.
for (const scale of [1, 1.667, 2]) {
    theme.scale_factor = scale; workArea = {x: 0, y: 0, width: 1920 * scale, height: 1080 * scale};
    const next = pickerModule.showWidgetPicker(feature);
    for (const app of ['Battery', 'Clock', 'Notes']) {
        next.selectApp(app);
        for (const preview of next.previews.values()) {
            const viewport = preview.viewport;
            const widget = viewport.children[0];
            const content = preview.children[0];
            const [minimum, natural] = viewport.vfunc_get_preferred_height(-1);
            assert(minimum === natural && Math.abs(natural - widget.height * widget.scale_y) < 1e-6 &&
                Math.abs(viewport.vfunc_get_preferred_width(-1)[1] - next._previewSize * scale) < 1e-6,
            `${scale}/${preview.definition.kind}: viewport reserves the transformed content size`);
            assert(content.children[0] === viewport && content.children[1] === preview.details &&
                content.children[2] === preview.addButton && preview.details.children.length === 3 &&
                preview.details.children[2].width < viewport.width,
            `${scale}/${preview.definition.kind}: bounded multiline details and reserved Add follow the preview in normal flow`);
        }
    }
    next.close();
}
installedApps.set('org.gnome.clocks.desktop', {name: 'installed Clocks'});
const iconsPicker = pickerModule.showWidgetPicker(feature);
const clockPlate = iconsPicker._rows.get('Clock').children[0].children[0];
assert(clockPlate.app === installedApps.get('org.gnome.clocks.desktop') && clockPlate.diameter === 48,
    'installed Clock uses IconPlate at the source MEDIUM size');
assert(iconsPicker._rows.get('Featured').children[0].children[0].children[0].gicon.file.path === '/ext/icons/andromeda-widgets-symbolic.svg',
    'Featured uses the widget glyph in the primary/onPrimary container');
for (const [app, category, classes, size] of [
    ['Notes', 'note', 'andromeda-widget-app-icon', 28], ['Battery', 'battery', 'andromeda-widget-app-icon', 28],
]) {
    const circle = iconsPicker._rows.get(app).children[0].children[0];
    assert(circle.style_class === classes && circle.child.icon_size === size &&
        circle.child.gicon.file.path === `/ext/icons/andromeda-${category}-category-symbolic.svg`,
    `${app} uses its category glyph and the specified circle and icon size`);
}
assert(!css.includes('.andromeda-widget-app-icon.note') && !css.includes('.andromeda-widget-app-icon.battery'),
    'Notes and Battery have no custom circle colors in either theme');
iconsPicker.close();
installedApps.clear();

for (const [direction, linkIndex, page] of [[0, 0, 'INSTALL.md'], [1, 1, 'README.md']]) {
    pickerTextDirection = direction;
    const next = pickerModule.showWidgetPicker(feature); flushIdles();
    const row = next._installRow;
    row.emit('clicked', 1);
    const [card] = next.grid.children;
    const [heading, intro, file, folder, note, links] = card.children;
    assert(row.can_focus && row.pseudoClasses.has('checked') && [...next._rows.values()].every(other => !other.pseudoClasses.has('checked')) &&
        next.previews.size === 0 && !next._chooser, 'selecting Install checks only its row and shows a card without spawning a helper');
    assert(card.style_class === 'andromeda-widget-install-card' && heading.text === 'Install a widget' &&
        intro.text === 'Add a widget someone shared with you, or one you’re making.' && intro.clutter_text.line_wrap,
    'Install starts with a heading and wrapping introduction on the inline card');
    for (const [tile, title, subtitle, glyph] of [
        [file, 'Widget file', 'A packaged .andromeda-widget file', 'package-x-generic-symbolic'],
        [folder, 'Widget folder', 'A folder with manifest.json, for widgets you’re making', 'folder-symbolic'],
    ]) {
        const [circle, names, arrow] = tile.child.children;
        assert(tile.can_focus && tile.x_expand && tile.style_class === 'andromeda-widget-install-tile' &&
            tile.child instanceof TextRow && tile.child.style_class === 'andromeda-widget-app-content' &&
            circle.style_class === 'andromeda-widget-featured-icon' && circle.child.icon_name === glyph && circle.child.icon_size === 24 &&
            names.children[0].text === title && names.children[1].text === subtitle && names.children[1].clutter_text.line_wrap &&
            arrow.icon_name === 'go-next-symbolic' && arrow.icon_size === 16, `${title} has the correct focusable tile, text and icons`);
    }
    assert(note.text === 'Only install widgets from people you trust. Widgets that run programs list them before you install.' &&
        note.clutter_text.line_wrap && note.has_style_class_name('andromeda-widget-local-detail'), 'install note wraps in the detail style');
    assert(links.children.map(link => link.accessible_name).join() === 'How to install widgets,Make your own widget' &&
        links.children[0].child.children[0].gicon.names[0] === 'help-browser-symbolic' &&
        links.children[1].child.children[0].gicon.file.path.endsWith('/andromeda-widgets-symbolic.svg') && links.children.every(link => {
            const [icon, name, open] = link.child.children;
            return link.can_focus && icon.icon_size === 16 && name.clutter_text.line_wrap &&
                open.gicon.file.path.endsWith('/andromeda-open-symbolic.svg') && open.icon_size === 14 && open.opacity === 161;
        }), 'the help row has two focusable links with labeled leading and trailing icons');
    for (const control of [file, folder, ...links.children]) {
        const calls = focusScrolls.length;
        control.emit('key-focus-in');
        assert(focusScrolls.length === calls + 1 && focusScrolls.at(-1).view === next.right && focusScrolls.at(-1).actor === control,
            `${control.accessible_name} scrolls into the right pane on keyboard focus`);
    }
    links.get_theme_node = () => ({get_length: () => 4});
    links.set_allocation = () => {};
    links.set_text_direction(direction);
    for (const link of links.children) {
        link.get_preferred_width = () => [40, 180];
        link.get_preferred_height = width => [30, width < 180 ? 50 : 30];
        link.allocate = box => { link.box = box; };
    }
    assert(links.vfunc_get_preferred_height(400).join() === '30,30' && links.vfunc_get_preferred_height(350).join() === '64,64' &&
        links.vfunc_get_preferred_height(150).join() === '104,104', 'the link row reserves space for stacked links and wrapped labels');
    links.vfunc_allocate({get_width: () => 400});
    assert(links.children.map(link => link.box.x1).join() === (direction ? '220,36' : '0,184'),
        'links follow the reading direction when they fit on one line');
    links.vfunc_allocate({get_width: () => 150});
    assert(links.children.every(link => link.box.x1 === 0 && link.box.x2 === 150) && links.children[1].box.y1 === 54,
        'stacked links fit the pane and follow the first link’s wrapped height');
    next.entry.text = 'no widgets match this'; next._refresh();
    assert(row.pseudoClasses.has('checked') && next.grid.children[0] === card, 'search refreshes preserve the selected Install card');
    next.entry.text = ''; next._refresh();
    next._rows.get('Notes').emit('clicked', 1);
    assert(!row.pseudoClasses.has('checked') && next._rows.get('Notes').pseudoClasses.has('checked') && card.destroyed &&
        next.previews.has('note'), 'selecting another row clears Install and restores previews');
    row.emit('clicked', 1);
    next.grid.children[0].children.at(-1).children[linkIndex].emit('clicked', 1);
    const launch = helpLaunches.at(-1);
    assert(helpLaunches.length === linkIndex + 1 && launch.uri === `https://github.com/kentallenduke/andromeda/blob/stable/docs/widgets/${page}` &&
        launch.context === launchContext && launch.cancellable === null && next.destroyed, 'help opens its public URI and closes the picker');
    launch.callback(null, page);
    assert(helpResults.at(-1) === page, 'the help launch completes even after the picker closes');
}
pickerTextDirection = 0;

// Picker recognition shares Rev 13's native timer/slop; clicks and scrolling retain their paths.
{
    theme.scale_factor = 1; workArea = fullArea;
    widgetSettings.drag_threshold = 8;
    widgetSettings.enable_animations = true;
    let started = 0, activated = 0, handoff;
    feature.beginWidgetPreviewDrag = (definition, config, origin, press) => {
        started++; handoff = {definition, config, origin, press};
        return lifted => { activated++; handoff.lifted = lifted; };
    };
    for (const area of ['viewport', 'details', 'addButton']) {
        const picker = pickerModule.showWidgetPicker(feature); flushIdles();
        picker.selectApp('Clock');
        const preview = picker.previews.get('clock-digital');
        const hold = preview.actions.find(action => action.name === 'andromeda-widget-hold');
        const press = {get_source: () => preview[area]};
        const shouldHandle = hold.signals.find(signal => signal.name === 'should-handle-sequence').callback;
        assert(hold.long_press_duration_ms === 400 && hold.cancel_threshold === 8 && hold.phase === 1 &&
            hold.required_button === 1 && shouldHandle(hold, press), `${area}: capture-phase hold covers the whole card with native 400ms timing/slop`);
        const before = started;
        // Native LongPressGesture cancels on an early release or a scroll crossing its slop.
        // There is deliberately no JS timer or motion-based fallback to start a drag.
        assert(started === before && !picker._dragging, 'a press or quick scrolling motion does not lift before native recognition');
        hold.emit('recognize');
        assert(started === before + 1 && !picker._closing && activated === before && handoff.press === press &&
            handoff.definition.kind === 'clock-digital' && Object.keys(handoff.config).length === 0 &&
            preview.animations.at(-1).duration === motionTime(100) && preview.scale_x === 1.05,
        'recognition takes over input and cues 1.05 scale before closing, with the click-add config');
        picker._refresh(); picker.selectApp('Weather');
        assert(!preview.destroyed && picker.selectedApp === 'Clock', 'data/category refresh cannot destroy the source during its lift cue');
        const adds = feature.added.length;
        preview.addButton.emit('clicked', 1); preview.emit('clicked', 1);
        assert(feature.added.length === adds && !picker._closing, 'recognized holds suppress both nested Add and card clicks');
        preview.animations.at(-1).onComplete();
        assert(picker._closing && !picker.destroyed && activated === before, 'lift completes before the existing picker close animation');
        picker.card.animations.at(-1).onComplete();
        assert(picker.destroyed && activated === before + 1 && handoff.lifted,
            'the fresh drag preview takes over only after picker destruction');
    }
    let destroyedDrag = 0;
    feature.endWidgetPreviewDrag = (cancelled, immediate) => { assert(cancelled && immediate, 'destroying the source cancels synchronously'); destroyedDrag++; };
    const abandoned = pickerModule.showWidgetPicker(feature); flushIdles();
    abandoned.previews.get('clock-analog').actions[0].emit('recognize');
    abandoned.destroy();
    assert(destroyedDrag === 1, 'unexpected source destruction cannot strand the drag modal during its lift cue');
    delete feature.endWidgetPreviewDrag;
    weather = false;
    const picker = pickerModule.showWidgetPicker(feature); flushIdles(); picker.selectApp('Weather');
    const preview = picker.previews.get('weather'), hold = preview.actions[0];
    const before = started;
    assert(!hold.signals.find(signal => signal.name === 'should-handle-sequence').callback(hold, {}),
        'unavailable weather rejects native holds while still rendering its preview');
    hold.emit('recognize');
    assert(started === before && !picker._dragging, 'late recognition cannot lift an unavailable kind');
    picker.destroy(); delete feature.beginWidgetPreviewDrag;
    widgetSettings.enable_animations = false;
}

// Dialog transitions keep the modal until exit ends and suppress late accepts on disable.
widgetSettings.enable_animations = true;
const animatedPicker = pickerModule.showWidgetPicker(feature); flushIdles();
assert(animatedPicker.card.animations[0].duration === 100 && animatedPicker.card.animations[1].duration === 300 &&
    animatedPicker.card.animations[1].translation_y === 0 &&
    animatedPicker.card.get_transition('translation-y').bezier.join() === '0.05,0.7,0.1,1', 'source dialog enter fades in 100 ms and slides in 300 ms');
const addedBeforeExit = feature.added.length;
animatedPicker.selectApp('Notes'); animatedPicker.previews.get('note').emit('clicked', 1);
const exit = animatedPicker.card.animations;
assert(!animatedPicker.destroyed && feature.added.length === addedBeforeExit && exit[0].duration === 50 &&
    exit[1].duration === 150 && exit[1].translation_y === -20 * animatedPicker._scale &&
    animatedPicker.card.get_transition('translation-y').bezier.join() === '0.3,0,1,1',
    'source dialog exit completes its 50 ms fade / 150 ms slide before adding');
exit[1].onComplete();
assert(animatedPicker.destroyed && feature.added.length === addedBeforeExit + 1, 'exit completion releases the modal then places');
const cancelled = pickerModule.showWidgetPicker(feature); flushIdles();
cancelled.selectApp('Notes'); cancelled.previews.get('note').emit('clicked', 1);
const lateFinish = cancelled.card.animations.at(-1).onComplete;
cancelled.destroy(); lateFinish();
assert(feature.added.length === addedBeforeExit + 1 && !feature._dialogs.size && !grabs.size,
    'destroy during exit cancels the add and releases the grab');
widgetSettings.enable_animations = false;
const reduced = pickerModule.showWidgetPicker(feature); flushIdles();
assert(reduced.card.animations.every(animation => animation.duration === 0), 'reduced motion gives dialog enter zero durations');
reduced.selectApp('Notes'); reduced.previews.get('note').emit('clicked', 1);
assert(reduced.destroyed && feature.added.at(-1).kind === 'note', 'reduced motion completes exit and add synchronously');

// The real note actor uses IM focus, debounces edits and flushes without reading disposed children.
{
    let focus = null, time = 0, id = 0;
    const timers = new Map(), saves = [];
    const stage = new Actor();
    stage.get_event_actor = event => event.actor ?? null;
    stage.get_key_focus = () => focus;
    stage.set_key_focus = actor => {
        const previous = focus; focus = actor; previous?.emit('key-focus-out');
    };
    class Entry extends Actor {
        _init(props) {
            super._init(props);
            this.clutter_text = new Actor();
            this.hint = new Actor({text: props.hint_text});
            this.hint.clutter_text.set = values => Object.assign(this.hint.clutter_text, values);
            this.buffer = new Actor();
            Object.assign(this.clutter_text, {editable: false, has_key_focus: () => focus === this.clutter_text,
                cursor_position: 0, selection_bound: 0,
                set_attributes(attrs) { this.attributes = attrs; }, has_preedit: () => false, get_buffer: () => this.buffer,
                set_selection(start, end) { this.cursor_position = start; this.selection_bound = end; },
                set_cursor_position(position) { this.cursor_position = position; },
                grab_key_focus: () => { stage.set_key_focus(this.clutter_text); this.clutter_text.emit('key-focus-in'); }});
            this.add_child(this.clutter_text);
        }
        get_hint_actor() { return this.hint; }
        destroy() {
            if (focus === this.clutter_text) stage.set_key_focus(null);
            super.destroy();
        }
        set text(value) {
            assert(!this.clutter_text?.editable || focus === this.clutter_text, 'note text changes only with input-method focus');
            this._text = value; this.clutter_text?.emit('text-changed');
        }
        get text() { return this._text ?? ''; }
    }
    const noteSettings = new Actor();
    const Note = new Function('env', `const {St, Clutter, GLib, GObject, Atk, global, Gio, Pango, Main,
        NOTE_COLORS, noteSurface, noteAttributes, changeText, formatRange, length, lineRange, movePosition, noteKeyEdit,
        stylesAt, textChange, toggleBullets, chars, replaceRange} = env;
        ${shellStyleBindings}\n${plain(read('lib/widgets/note.js')).replaceAll('import.meta.url', JSON.stringify(root.resolve_relative_path('lib/widgets/note.js').get_uri()))}\nreturn NoteWidget;`)({
        St: {BoxLayout: Scrollable, ScrollView, ScrollBar, Entry, Button, Icon: Actor, Settings: {get: () => noteSettings},
            PolicyType: {NEVER: 0, AUTOMATIC: 1}},
        Clutter: {ActorAlign: {START: 0}, Orientation: {VERTICAL: 1},
            KEY_Escape: 27, KEY_Return: 13, KEY_KP_Enter: 14, KEY_ISO_Enter: 15, KEY_BackSpace: 8,
            KEY_8: 56, KEY_asterisk: 42, KEY_space: 32, KEY_End: 65367, KEY_Home: 65360, keysym_to_unicode: key => key,
            ModifierType: {CONTROL_MASK: 4, SHIFT_MASK: 1}, EVENT_STOP: true, EVENT_PROPAGATE: false,
            BUTTON_PRIMARY: 1, EventType: {BUTTON_PRESS: 1, TOUCH_BEGIN: 2, KEY_PRESS: 3}},
        GLib: {idle_add(_priority, callback) { timers.set(++id, {deadline: time, callback}); return id; },
            timeout_add(_priority, delay, callback) { timers.set(++id, {deadline: time + delay, callback}); return id; },
            source_remove: id => timers.delete(id)}, GObject: actorGObject,
        Atk: {StateType: {HORIZONTAL: 0}}, global: {stage}, Gio, Pango, Main: {sessionMode: new Signals(), getStyleVariant: () => 'light'},
        NOTE_COLORS, noteSurface, noteAttributes, ...notesFormatting});
    const tick = ms => {
        time += ms;
        for (const [id, timer] of [...timers]) {
            if (timer.deadline <= time) { timers.delete(id); timer.callback(); }
        }
    };
    const note = new Note({config: {text: 'Saved', extra: true}, saveConfig: config => saves.push(config)});
    note.contains = actor => actor === note || actor === note.entry || actor === note.entry.clutter_text;
    const text = note.entry.clutter_text;
    assert(!text.editable && !text.single_line_mode && text.line_wrap && text.activatable &&
        note.entry.text === 'Saved', 'note restores text before input focus and configures a multiline editor');
    note.entry.emit('button-press-event', {get_button: () => 1});
    assert(text.editable && focus === text, 'clicking a note enables editing only after key focus');
    note.entry.text = 'First'; tick(300); note.entry.text = 'First\nSecond'; tick(499);
    assert(!saves.length && timers.size === 1, 'successive edits restart the 500 ms debounce');
    tick(1);
    assert(saves.length === 1 && saves[0].text === 'First\nSecond' && saves[0].extra, 'debounce saves config.text with other config retained');
    note.entry.text = 'Still editing';
    for (const type of [1, 2]) {
        stage.emit('captured-event', {type: () => type, get_source: () => null, actor: text});
        assert(text.editable && focus === text && timers.size === 1 && saves.length === 1,
            'an inside press or touch with no event source keeps input focus and the pending save');
    }
    note.entry.text = 'Escape'; text.emit('key-press-event', {get_key_symbol: () => 27, get_state: () => 0});
    assert(!text.editable && !focus && !timers.size && saves.at(-1).text === 'Escape', 'Escape ends editing and flushes');
    note.entry.emit('button-press-event', {get_button: () => 1}); note.entry.text = 'Outside';
    stage.emit('captured-event', {type: () => 1, get_source: () => null, actor: new Actor()});
    assert(!text.editable && !focus && saves.at(-1).text === 'Outside', 'outside press ends editing and flushes');
    note.entry.emit('button-press-event', {get_button: () => 1}); note.entry.text = 'Client';
    stage.emit('captured-event', {type: () => 2, get_source: () => null});
    assert(!focus && saves.at(-1).text === 'Client', 'a client touch with no stage actor safely ends editing and flushes');
    note.entry.emit('button-press-event', {get_button: () => 1}); note.entry.text = 'Disable'; note.destroy();
    assert(!timers.size && saves.at(-1).text === 'Disable' && !stage.signals.length, 'destroy flushes pending text and removes timeout/stage watch');
    focus = null;
    const preview = new Note({});
    assert(!preview.entry.reactive && !preview.entry.can_focus && !preview.entry.clutter_text.editable,
        'picker notes cannot edit or save');
    preview.destroy();

    const hardLines = 'First line\r\nSecond line\nThird line\u2029Fourth line';
    const hardLineSpans = [{start: 'First line\r\n'.length, end: 'First line\r\nSecond line'.length, style: 'bold'}];
    const checklistPreview = new Note({checklistItem: true, config: {text: hardLines, spans: hardLineSpans},
        saveConfig: config => saves.push(config)});
    const checklistText = checklistPreview.entry.clutter_text;
    checklistPreview.entry.get_theme_node = () => ({get_font: () => Pango.FontDescription.from_string('Adwaita Sans 20px')});
    checklistText.get_resource_scale = () => 2;
    checklistText.get_stage = () => stage;
    let checklistWidth = 340;
    checklistText.allocation = {get_width: () => checklistWidth};
    const beforePreview = checklistPreview.entry.text, beforeSaves = saves.length;
    checklistText.emit('notify::width');
    assert(timers.size === 1 && checklistPreview.entry.text === beforePreview, 'checklist defers preview changes out of allocation');
    tick(0);
    const cappedPreview = 'First line\u2060\u2028Second line…';
    assert(checklistPreview.entry.text === cappedPreview, 'checklist width notification caps the rendered text');
    checklistWidth = 66;
    checklistText.emit('notify::width');
    tick(0);
    assert(checklistPreview.entry.text.endsWith('…') && !checklistPreview.entry.text.includes('Second line'),
        'narrow checklist rows count wraps toward the two-line limit');
    checklistWidth = 340;
    checklistText.emit('notify::width');
    tick(0);
    assert(checklistPreview.entry.text === cappedPreview, 'growing the checklist recomputes the preview from the full text');
    checklistPreview.beginEditing();
    assert(checklistText.editable && checklistPreview.entry.text === hardLines &&
        checklistText.attributes.get_attributes()[0].start_index === hardLineSpans[0].start,
    'checklist editing restores the hard breaks and span offsets');
    checklistPreview.endEditing();
    assert(checklistPreview.entry.text === cappedPreview && saves.length === beforeSaves,
        'checklist restores the preview without saving its synthetic ellipsis');
    checklistText.emit('resource-scale-changed');
    checklistPreview.destroy();
    assert(!timers.size, 'destroying a checklist cancels a queued preview refresh');

    const rich = new Note({config: {text: 'alpha', spans: []}, saveConfig: config => saves.push(config)});
    rich.beginEditing();
    const richText = rich.entry.clutter_text;
    richText.set_selection(-1, -1);
    richText.emit('activate');
    assert(rich.entry.text === 'alpha\n', 'native Return activation inserts a newline after IM filtering');
    rich.entry.text += 'beta';
    richText.set_selection(-1, -1);
    richText.emit('key-press-event', {get_key_symbol: () => 14, get_state: () => 0});
    assert(rich.entry.text === 'alpha\nbeta\n', 'KP Enter fallback inserts a newline');
    richText.emit('key-press-event', {get_key_symbol: () => 13, get_state: () => 1});
    assert(rich.entry.text.endsWith('\n\n'), 'Shift Enter inserts a newline');
    richText.set_selection(0, 5);
    richText.emit('captured-event', {type: () => 3, get_key_symbol: () => 98, get_state: () => 4});
    assert(rich._config.spans[0].style === 'bold' && rich._config.spans[0].end === 5,
        'Ctrl B formats the selection before ancestor key bindings');
    richText.has_preedit = () => true;
    const composing = rich.entry.text;
    richText.emit('activate');
    assert(rich.entry.text === composing, 'composing Return stays with the input method');
    richText.has_preedit = () => false;
    rich.endEditing(); rich.destroy();
    assert(!timers.size, 'ending and destroying an edit removes focus and save sources');

    // Reproduce Rev 21's key-by-key nested input through the real buffer and
    // capture handlers. Native printable keys consume the event before bubbling.
    const typedNote = new Note({saveConfig: config => saves.push(config)});
    typedNote.beginEditing();
    const typedText = typedNote.entry.clutter_text;
    const press = (key, modifiers = 0) => {
        const event = {type: () => 3, get_key_symbol: () => key, get_state: () => modifiers};
        return typedText.signals.filter(s => s.name === 'captured-event').some(s => s.callback(typedText, event));
    };
    const type = value => {
        for (const character of value) {
            if (press(character.codePointAt(0))) continue;
            const [start, end] = typedNote._range();
            assert(start === end, 'fixture inserts at a collapsed cursor');
            const before = notesFormatting.chars(typedNote.entry.text);
            typedNote.entry.buffer.emit('inserted-text', start, character, 1);
            typedNote.entry.text = [...before.slice(0, start), character, ...before.slice(end)].join('');
            typedText.set_selection(start + 1, start + 1);
        }
    };
    const endLine = () => {
        typedNote._keyPress({get_key_symbol: () => 65367, get_state: () => 0});
        typedText.set_selection(-1, -1);
        typedText.emit('activate');
    };
    for (const [value, shortcut, style] of [['Groceries', 98, 'bold'], ['milk and bread', 105, 'italic'], ['call the bakery', 117, 'underline']]) {
        const start = notesFormatting.length(typedNote.entry.text);
        type(value);
        assert(!typedNote._config.spans.some(span => span.end > start), `${value}: a new line begins plain`);
        typedText.set_selection(start, -1);
        assert(press(shortcut, 4), `${style}: captured shortcut is consumed`);
        endLine();
    }
    for (const [marker, title, style] of [['#', 'Weekend', 'h1'], ['##', 'Plans', 'h2']]) {
        const start = notesFormatting.length(typedNote.entry.text);
        type(`${marker} ${title}`);
        assert(typedNote.entry.text.endsWith(title) && !typedNote.entry.text.includes(marker) &&
            typedNote._config.spans.some(span => span.style === style && span.start === start && span.end === start + title.length),
        `${marker} and a separately typed space remove the marker and format the heading`);
        endLine();
    }
    type('first item');
    press(56, 5); endLine(); type('second item');
    assert(typedNote.entry.text.endsWith('• first item\n• second item') &&
        !typedNote._config.spans.some(span => span.end > typedNote.entry.text.indexOf('• first item')),
    'bullets continue after the headings with no leaked inline or heading styles');
    typedNote.endEditing();
    typedNote.entry.get_theme_node = () => ({get_foreground_color: () => 'theme ink'});
    typedNote.entry.defaultHandlers = {'style-changed': () => { typedText.attributes = null; typedText.color = 'stock ink'; }};
    typedNote.entry.emit('style-changed');
    assert(typedText.attributes.to_string() === noteAttributes(typedNote.entry.text, typedNote._config.spans).to_string() &&
        typedText.attributes.get_attributes().length >= 7 && typedText.color === 'theme ink',
    'settled note restores all spans and ink after the native theme handler');
    typedNote.beginEditing();
    typedText.set_selection(-1, -1);
    press(98, 4); type(' still bold');
    assert(typedNote._config.spans.some(span => span.style === 'bold' && span.end === notesFormatting.length(typedNote.entry.text)),
        'toggling without a selection keeps the style for ordinary typing');
    typedNote.endEditing(); typedNote.destroy();

    const selectionOnly = new Note({config: {text: 'word'}, saveConfig: config => saves.push(config)});
    selectionOnly.beginEditing();
    selectionOnly.entry.clutter_text.set_selection(0, 4); selectionOnly.format('italic');
    selectionOnly._keyPress({get_key_symbol: () => 65367, get_state: () => 0});
    selectionOnly.entry.clutter_text.set_selection(4, 4);
    selectionOnly.entry.buffer.emit('inserted-text', 4, ' suffix', 7);
    selectionOnly.entry.text = 'word suffix';
    assert(selectionOnly._config.spans.length === 1 && selectionOnly._config.spans[0].end === 4,
        'a style toggled on a selection does not extend to a suffix typed after End');
    selectionOnly.endEditing(); selectionOnly.destroy();

    const excerpt = noteAttributes('Groceries', [{start: 0, end: 40, style: 'bold'}]).get_attributes()[0];
    assert(excerpt.start_index === 0 && excerpt.end_index === 9,
        'collection and QS excerpts clip a stored span at the displayed text boundary');
    let shared = 'Shared', edits = 0, flushes = 0;
    const observers = new Set();
    const store = {notes: {get: () => null}, noteId: () => null, noteText: () => shared,
        updateNoteForItem({text}) { shared = text; edits++; for (const observer of observers) observer(); },
        watchNotes(observer) { observers.add(observer); return () => observers.delete(observer); },
        flush() { flushes++; }};
    const desktop = new Note({noteStore: store});
    const quick = new Note({noteStore: store});
    quick.entry.clutter_text.grab_key_focus();
    quick.entry.clutter_text.cursor_position = 3;
    quick.entry.clutter_text.selection_bound = 1;
    desktop.entry.text = 'Changed from desktop';
    assert(quick.entry.text === desktop.entry.text && edits === 1 && !timers.size &&
        quick.entry.clutter_text.has_key_focus() && quick.entry.clutter_text.cursor_position === notesFormatting.length(shared) &&
        quick.entry.clutter_text.selection_bound === notesFormatting.length(shared),
    'shared edits update both actors without focus/selection changes or a second debounce/write');
    quick.entry.text = 'Changed from QS';
    assert(desktop.entry.text === quick.entry.text && edits === 2, 'QS edits update desktop through the same store');
    quick.endEditing();
    assert(flushes > 0 && !focus, 'ending a shared edit flushes the store');
    quick.destroy();
    desktop.destroy();
    assert(!observers.size && !stage.signals.length, 'shared editors disconnect store and stage observers on destruction');
    const actual = new DesktopStore(noteStores.get_child('actor-notes.json'));
    const item = {type: 'widget', kind: 'note', config: {text: 'aaa'}};
    actual.items.push(item); actual.changed();
    const revision = actual._revision;
    const first = new Note({noteStore: actual, noteItem: item});
    const second = new Note({noteStore: actual});
    assert(actual._revision === revision && actual.notes.notes.length === 1 && !actual._noteNotifyIdle,
        'desktop creation with the real store and an existing QS observer does not write or dispatch recursively');
    actual.updateNote(item.config.noteId, {spans: [{start: 1, end: 2, style: 'underline'}]});
    second.beginEditing(); second.entry.clutter_text.set_selection(2, 2);
    first.entry.buffer.emit('inserted-text', 0, 'a', 1);
    first.entry.text = 'aaaa';
    assert(actual.notes.get(item.config.noteId).spans[0].start === 2 && second._config.spans[0].start === 2 &&
        second.entry.clutter_text.cursor_position === 3 && second.entry.clutter_text.selection_bound === 3,
    'real buffer positions shift repeated-text spans and the other focused view selection together');
    actual.updateNote(item.config.noteId, {color: 'fog'});
    assert(actual.notes.get(item.config.noteId).color === 'fog' && second._config.color === 'fog',
        'menu color updates persist through the real model and update both views');
    second.beginEditing();
    item.config.locked = true; actual.changed();
    const beforeLock = actual.notes.get(item.config.noteId).text;
    first.beginEditing(); second.beginEditing();
    first.entry.emit('button-press-event', {get_button: () => 1});
    second.entry.emit('button-press-event', {get_button: () => 1});
    first.format('bold'); second.format('bullet');
    for (const editor of [first, second]) {
        editor.entry.clutter_text.emit('activate');
        editor.entry.clutter_text.emit('key-press-event', {get_key_symbol: () => 98, get_state: () => 4});
    }
    assert(first.locked && second.locked && !focus && !first.entry.reactive && !second.entry.can_focus &&
        !first.entry.clutter_text.editable && !second.entry.clutter_text.editable &&
        actual.notes.get(item.config.noteId).text === beforeLock,
    'locking a desktop note ends both edits and blocks click, beginEditing, Return and formatting in desktop and QS');
    assert(!first._toolbar && !first._palette && !first._dots, 'notes have no editing toolbar or color dots');
    item.config.locked = false; actual.changed(); second.beginEditing();
    assert(second.entry.can_focus && second.entry.clutter_text.editable, 'unlock restores shared Quick note editing');
    first.endEditing(); second.endEditing(); first.destroy(); second.destroy(); actual.flush();
    assert(!actual._noteListeners.size && !actual._noteNotifyIdle && !noteSettings.signals.length,
        'real-store editor teardown removes every model/theme observer and deferred notification');

    class CheckButton extends Button {
        _init(props) { super._init(props); if (props.label !== undefined) this.add_child(new Actor({text: props.label})); }
        get child() { return this.children[0]; }
        set child(_actor) {}
    }
    class CheckLayout extends Scrollable {
        vfunc_get_preferred_height() { return this.preferredHeight; }
    }
    const CheckNotes = new Function('St', 'GObject', 'Clutter', 'Gio', 'GLib', 'Atk', 'Pango', 'Main', 'ModalDialog',
        'NoteWidget', 'followInk', 'fadeNoteScroll', 'global', 'noteSurface', 'noteAttributes', 'checklistItemState', 'checklistPatch', 'desktopHost', 'widgetDefinition',
        `${shellStyleBindings}\n${plain(read('lib/widgets/noteViews.js')).replaceAll('import.meta.url', JSON.stringify(root.resolve_relative_path('lib/widgets/noteViews.js').get_uri()))}; return NotesWidget;`)(
        {Widget: Actor, BoxLayout: CheckLayout, Label: Actor, Button: CheckButton, Icon: Actor, Entry, ScrollView,
            PolicyType: {NEVER: 0, AUTOMATIC: 1}, Settings: {get: () => noteSettings}},
        actorGObject, {Orientation: {VERTICAL: 1, HORIZONTAL: 0}, ActorAlign: {START: 0}, BinLayout: class {}},
        Gio, GLib, {StateType: {HORIZONTAL: 0}}, Pango, {sessionMode: new Signals(), getStyleVariant: () => 'light'}, {ModalDialog: Actor},
        Note, () => {}, fadeNoteScroll, {stage}, noteSurface, noteAttributes, notesFormatting.checklistItemState, notesFormatting.checklistPatch, () => null, () => null);
    // Rev 24: model BoxLayout's inherited expansion when assigning surplus
    // height, using the real row tree, editors and CSS spacing/padding.
    {
        const css = read('stylesheet.css');
        const rule = name => css.match(new RegExp(`\\.${name} \\{([^}]+)\\}`))[1];
        const length = (name, property) => Number(rule(name).match(new RegExp(`${property}: ([\\d.]+)px`))[1]);
        const gap = length('andromeda-widget-checklist', 'spacing');
        const rowHeight = length('andromeda-widget-checklist-row', 'min-height');
        const textX = length('andromeda-widget-checklist-item', 'width') + length('andromeda-widget-checklist-row', 'spacing');
        const expands = actor => actor.y_expand ?? actor.children.some(expands);
        const store = new DesktopStore(noteStores.get_child('packed-checklist.json'));
        store._save = () => {};
        for (const count of [1, 2, 8]) {
            const note = store.createNote(true);
            store.updateNote(note.id, {text: Array.from({length: count}, (_, i) => `Item ${i + 1}`).join('\n')});
            const item = {type: 'widget', kind: 'note', config: {noteId: note.id}};
            store.items = [item]; store.changed();
            for (const quickNote of [false, true]) {
                const view = new CheckNotes({kind: 'note', noteStore: store, noteItem: quickNote ? null : item, quickNote});
                for (const scale of [1, 1.667, 2]) {
                    const rows = view._checklist.children;
                    const natural = (rows.length * rowHeight + (rows.length - 1) * gap) * scale;
                    const available = Math.max(320 * scale, natural);
                    const height = view._checklist.y_align === 0 ? natural : available;
                    const expanding = rows.filter(expands).length;
                    let y = 0;
                    rows.forEach((row, i) => {
                        const rh = rowHeight * scale + (expands(row) ? (height - natural) / expanding : 0);
                        assert(Math.abs(y - i * (rowHeight + gap) * scale) < 1e-6 && rh === rowHeight * scale,
                            `${count}/${scale}/${i}: checklist rows stay at natural height and pack from the top`);
                        assert(row.children.length === 2 && !row.y_expand && !row.children[1].y_expand,
                            'existing and new-item rows each have a checkbox column and a non-expanding editor');
                        const entry = row.children[1].entry;
                        assert(entry.style_class === 'andromeda-widget-note-entry' &&
                            !/padding: 8px/.test(rule('andromeda-widget-checklist-entry')) && textX === 28,
                        'item and draft text share the same text inset after the checkbox column');
                        y += rh + gap * scale;
                    });
                    assert(rows.at(-1) === view._newItemRow && rows.at(-1).children[1] === view._newItem &&
                        rows.at(-1).children[0].text === '+' && Math.abs(y - (count + 1) * (rowHeight + gap) * scale) < 1e-6,
                    'the new-item row sits directly below the last item with a plus in the checkbox column');
                }
                if (quickNote) {
                    assert(!view._header.visible && view.entry === view._newItem.entry, 'Quick note uses the packed list and exposes its draft entry');
                    view.beginEditing();
                    assert(focus === view.entry.clutter_text && focus.editable, 'Quick note focuses its live checklist draft');
                    view.endEditing();
                    item.config.locked = true; store.changed();
                    view.beginEditing();
                    assert(view.locked && !focus && !view.entry.can_focus, 'locking a desktop note also locks the shared Quick note checklist');
                    item.config.locked = false; store.changed();
                }
                view.destroy();
            }
        }
        store.flush();
    }
    const lists = new DesktopStore(noteStores.get_child('checklist-actor.json'));
    const list = lists.createNote(true);
    const listItem = {type: 'widget', kind: 'note', config: {noteId: list.id}};
    lists.items.push(listItem); lists.changed();
    const card = new CheckNotes({kind: 'note', noteStore: lists, noteItem: listItem});
    const quickList = new Note({noteStore: lists});
    card.beginEditing();
    const draft = card._newItem, draftText = draft.entry.clutter_text;
    assert(focus === draftText && draftText.editable && !card._body.visible,
        'an empty checklist begins editing in its new-item entry');
    draft.entry.text = '😀 first';
    draftText.set_selection(0, 2); draft.format('bold');
    draftText.emit('activate');
    assert(list.checklist.length === 1 && list.checklist[0].text === '😀 first' && !list.checklist[0].checked &&
        focus === draftText && !draft.entry.text && quickList.entry.text === '☐ 😀 first',
    'Enter adds the first unchecked item, updates Quick note and keeps focus for the next');
    const firstId = list.checklist[0].id, row = card._checkRows.get(firstId);
    assert(list.spans.some(span => span.start === 2 && span.end === 4 && span.style === 'bold'),
        'new-item keyboard formatting is stored at the checklist mirror offset');
    draft.entry.text = 'Second'; draftText.emit('activate');
    assert(list.checklist.length === 2 && card._checkRows.get(firstId) === row && focus === draftText,
        'successive Enter presses retain the existing item editor and new-item focus');
    row._editor.beginEditing();
    const itemText = row._editor.entry.clutter_text;
    row._editor.entry.text = 'Edited first';
    assert(list.checklist[0].id === firstId && list.checklist[0].text === 'Edited first' &&
        card._checkRows.get(firstId) === row && focus === itemText && quickList.entry.text.startsWith('☐ Edited first'),
    'inline edits preserve item identity, the focused actor and the shared Quick note');
    row._toggle.emit('clicked', 1);
    assert(list.checklist[0].checked && card._checkRows.get(firstId) === row,
        'completion toggles preserve the inline text editor');
    row._editor.entry.text = '-'; itemText.set_selection(-1, -1);
    itemText.emit('key-press-event', {get_key_symbol: () => 32, get_state: () => 0});
    row._editor.format('bullet');
    assert(row._editor.entry.text === '-', 'checklist text does not acquire a second bullet marker');
    row._editor.entry.text = '';
    assert(list.checklist.length === 2, 'blank existing items survive while the checklist is being edited');
    itemText.emit('activate');
    assert(focus === draftText && list.checklist.length === 2, 'Enter from an existing item focuses the new-item entry');
    draft.entry.text = 'Third';
    card.endEditing();
    assert(list.checklist.map(entry => entry.text).join() === 'Second,Third' && !focus && !draftText.editable,
        'ending checklist editing commits the draft and removes blank items');
    assert(!draft.entry.get_hint_actor().clutter_text.line_wrap &&
        draft.entry.get_hint_actor().clutter_text.ellipsize === Pango.EllipsizeMode.END &&
        draftText.ellipsize === Pango.EllipsizeMode.END,
    'checklist hints fit a single line and unfocused item text ellipsizes');
    let rowHeight, rowMinimum, gap;
    card._newItemRow.get_preferred_height = width => card._newItemRow.vfunc_get_preferred_height(width);
    card._newItemRow.get_theme_node = () => ({get_min_height: () => rowMinimum});
    card._checklist.get_theme_node = () => ({get_length: () => gap});
    draft.entry.get_preferred_height = () => [rowHeight, rowHeight];
    const adjustment = card._checkScroll.vadjustment;
    const layoutDraft = (scale, height) => {
        card._layoutDraft({header: {height: 0}, body: {width: 56 * scale, height: height * scale}});
        while (card._draftIdle)
            GLib.MainContext.default().iteration(false);
    };
    for (const scale of [1, 2]) {
        rowHeight = rowMinimum = 32 * scale;
        card._newItemRow.preferredHeight = [rowMinimum, rowMinimum];
        gap = 4 * scale;
        layoutDraft(scale, 56);
        assert(card._newItemRow.visible, 'the standard 1x1 checklist keeps its draft in the scroll layout');
        rowHeight = 38 * scale;
        layoutDraft(scale, 56);
        assert(!card._newItemRow.visible, 'the compact checklist hides an unfocused draft that cannot fit a whole row');
        Object.assign(adjustment, {lower: 0, upper: 122 * scale, page_size: 56 * scale, value: 0});
        card.beginEditing();
        layoutDraft(scale, 56);
        assert(card._newItemRow.visible && focus === draftText && adjustment.value === 66 * scale,
            'editing a compact checklist reveals, focuses and scrolls to its draft');
        card.endEditing();
        assert(!card._newItemRow.visible && !focus, 'ending editing hides the draft again');
        layoutDraft(scale, 80);
        assert(card._newItemRow.visible, 'the draft returns when the card has room for a whole row');
    }
    card.beginEditing(); draft.entry.text = 'Composing';
    draftText.has_preedit = () => true;
    const itemCount = list.checklist.length;
    draftText.emit('activate');
    assert(list.checklist.length === itemCount && focus === draftText, 'checklist Return leaves input-method composition native');
    draftText.has_preedit = () => false;
    listItem.config.locked = true; lists.changed();
    card.beginEditing();
    assert(!focus && !draftText.editable && !draft.visible && list.checklist.at(-1).text === 'Composing' &&
        [...card._checkRows.values()].every(entry => !entry._editor.entry.can_focus && !entry._toggle.reactive),
    'locking a checklist commits the current draft, releases focus and blocks every inline control');
    listItem.config.locked = false; lists.changed();
    card.beginEditing(); draft.entry.text = 'Saved on teardown';
    card.destroy(); quickList.destroy(); lists.flush();
    assert(list.checklist.at(-1).text === 'Saved on teardown' && !lists._noteListeners.size && !timers.size &&
        !stage.signals.length && !noteSettings.signals.length,
    'checklist teardown saves its draft and releases every editor, observer and idle');

    // Rev 20: real chooser labels and capture/collection creation through the
    // asynchronous desktop placement contract, using the real inline editors.
    {
        class Box extends Scrollable {
            _init(props) { super._init(props); this.layout_manager = new Layout({}); }
        }
        class Label extends Actor {}
        class NoteButton extends Button {
            _init(props) {
                super._init(props);
                if (props.label !== undefined) {
                    // GNOME 51's labelled button child is not an St.Label.
                    const child = new Actor({text: props.label});
                    delete child.clutter_text;
                    this.add_child(child);
                }
            }
            get child() { return this.children[0]; }
            set child(_actor) {}
        }
        class Dialog extends Actor {
            _init(props) { super._init(props); this.contentLayout = new Box({}); this.add_child(this.contentLayout); }
            setButtons(buttons) { this.buttons = buttons; }
            open() { this.opened = true; }
            close() { this.destroy(); }
        }
        const store = new DesktopStore(noteStores.get_child('rev20-notes.json'));
        const host = {_actors: new Map(), pending: null, addWidget(definition, config, _origin, _cell, _drag, editing) {
            const item = {type: 'widget', kind: definition.kind, config};
            store.items.push(item); store.changed();
            this.pending = {item, editing};
            return true;
        }};
        const Notes = new Function('St', 'GObject', 'Clutter', 'Gio', 'GLib', 'Atk', 'Pango', 'Main', 'ModalDialog',
            'NoteWidget', 'followInk', 'fadeNoteScroll', 'global', 'noteSurface', 'noteAttributes', 'checklistItemState', 'checklistPatch', 'desktopHost', 'widgetDefinition',
            `${shellStyleBindings}\n${plain(read('lib/widgets/noteViews.js'))}; return NotesWidget;`.replaceAll('import.meta.url',
                JSON.stringify(root.resolve_relative_path('lib/widgets/noteViews.js').get_uri())))(
            {Widget: Actor, BoxLayout: Box, Label, Button: NoteButton, Entry, Icon: Actor, ScrollView,
                PolicyType: {NEVER: 0, AUTOMATIC: 1}, Settings: {get: () => noteSettings},
                ThemeContext: {get_for_stage: () => ({scale_factor: 1})}},
            actorGObject, {Orientation: {VERTICAL: 1, HORIZONTAL: 0}, ActorAlign: {START: 0},
                BinLayout: class {}, ActorBox: class { constructor(props) { Object.assign(this, props); } }},
            Gio, GLib, {StateType: {HORIZONTAL: 0}}, Pango,
            {sessionMode: new Signals(), getStyleVariant: () => 'light', layoutManager: {primaryMonitor: {height: 960}}},
            {ModalDialog: Dialog}, Note, () => {}, fadeNoteScroll, {stage}, noteSurface, noteAttributes,
            notesFormatting.checklistItemState, notesFormatting.checklistPatch, () => host, () => ({kind: 'note'}));
        const views = [];
        const place = () => {
            const {item, editing} = host.pending;
            host.pending = null;
            const view = new Notes({kind: 'note', noteStore: store, noteItem: item});
            views.push(view); host._actors.set(item, {_content: view});
            if (editing) view.beginEditing();
            return view;
        };
        for (const kind of ['note-capture', 'note-collection']) {
            const source = new Notes({kind, noteStore: store});
            views.push(source);
            for (const checklist of [false, true]) {
                stage.set_key_focus(null);
                source._buttons[checklist ? 1 : 0].emit('clicked', 1);
                assert(host.pending?.editing && !focus, `${kind}/${checklist}: creation requests editing after placement`);
                const view = place();
                const created = store.notes.get(view._id());
                const editor = checklist ? view._newItem : view._body;
                assert(Array.isArray(created.checklist) === checklist && focus === editor.entry.clutter_text && focus.editable,
                    `${kind}/${checklist}: the placed note has the correct type and an editable focused entry`);
                editor.entry.text = checklist ? 'Buy bread' : 'Ready to type';
                editor.entry.clutter_text.set_selection(-1, -1);
                editor.entry.clutter_text.emit('activate');
                if (checklist) {
                    assert(created.checklist.length === 1 && created.checklist[0].text === 'Buy bread' &&
                        focus === editor.entry.clutter_text && focus.editable && !editor.entry.text,
                    `${kind}: Return adds a real checklist item and keeps the new-item cursor`);
                    view._checkRows.get(created.checklist[0].id)._toggle.emit('clicked', 1);
                    assert(created.checklist[0].checked && store.notes.text(created.id) === '☑ Buy bread',
                        `${kind}: ticking the created checklist persists its completion`);
                } else {
                    editor.flush();
                    assert(store.notes.text(created.id) === 'Ready to type\n', `${kind}: new note typing and Return persist`);
                }
                view.endEditing();
            }
        }
        const single = views.find(view => view._kind === 'note');
        for (const source of [single, ...views.filter(view => ['note-capture', 'note-collection'].includes(view._kind))]) {
            (source._kind === 'note' ? source._chooseButton : source._buttons[3]).emit('clicked', 1);
            const dialog = [...source._dialogs][0];
            const rows = dialog.contentLayout.children[1].children[0].children;
            assert(dialog.opened && rows.length === store.notes.notes.length && rows.every(row => row.child instanceof Label &&
                row.child.clutter_text.ellipsize === Pango.EllipsizeMode.END && row.child.x_align === 0),
            `${source._kind}: chooser opens with an explicit ellipsized, start-aligned label for every note`);
            const chosen = [...store.notes.notes].sort((a, b) => b.updated - a.updated)[0].id;
            rows[0].emit('clicked', 1);
            assert(dialog.destroyed && !source._dialogs.size && !host.pending,
                `${source._kind}: choosing a note closes the dialog and reuses its desktop widget`);
            if (source._kind === 'note') {
                assert(source._id() === chosen, 'the single note header pins the chosen record');
            } else {
                const item = store.items.find(item => item.config.noteId === chosen);
                const view = host._actors.get(item)._content;
                const editor = store.notes.get(chosen).checklist ? view._newItem : view._body;
                assert(focus === editor.entry.clutter_text && focus.editable, 'Find a note edits the chosen record in place');
            }
        }
        const compact = views.find(view => view._kind === 'note' && !store.notes.get(view._id()).checklist);
        assert(!compact.layout_manager, 'the single note has no automatic box layout to overwrite its body allocation');
        compact.set_allocation = box => { compact.allocation = box; };
        for (const actor of [compact._header, compact._body, compact._checkScroll])
            actor.allocate = box => { actor.allocation = box; };
        for (const scale of [1, 1.667, 2]) {
            for (const [width, height] of [[176, 176], [206, 66]]) {
                compact.get_theme_node = () => ({get_length: () => 8 * scale, get_content_box: () => ({
                    x1: 12 * scale, y1: 12 * scale, x2: (width - 12) * scale, y2: (height - 12) * scale,
                    get_width: () => (width - 24) * scale, get_height: () => (height - 24) * scale})});
                compact._header.get_preferred_height = () => [28 * scale, 28 * scale];
                compact.vfunc_allocate({});
                const body = compact._body.allocation;
                assert(body.x1 >= 0 && body.y1 >= 0 && body.x2 <= width * scale && body.y2 <= height * scale &&
                    Math.abs(body.x2 - body.x1 - (width - 24) * scale) < 1e-6 && body.y2 >= body.y1,
                `${width}x${height}/${scale}: the note body stays inside the card even at a short height`);
            }
        }
        for (const view of views) view.endEditing();
        for (const view of views) view.destroy();
        store.flush();
        assert(!store._noteListeners.size && !timers.size && !stage.signals.length,
            'chooser and creation paths release all note subscriptions and editor sources');
    }
    focus = null;
}

// UPower transport fixtures exercise enumeration, ordering, hotplug and teardown.
const proxies = [];
let enumerateCall = null;
const transport = {Cancellable: Gio.Cancellable, DBusCallFlags: Gio.DBusCallFlags,
    DBus: {system: {call(...args) { enumerateCall = args; }}}, DBusProxy: {
    makeProxyWrapper() {
        return class {
            constructor(_bus, _name, path, ready, cancellable) {
                Object.assign(this, {path, ready, cancellable, IsPresent: true, Type: 2,
                    Percentage: 50, handlers: new Map(), signals: new Map()});
                proxies.push(this);
            }
            connectObject(name, callback) { this.handlers.set(name, callback); }
            disconnectObject() { this.handlers.clear(); }
            connectSignal(name, callback) { this.signals.set(name, callback); return name; }
            disconnectSignal(name) { this.signals.delete(name); }
            EnumerateDevicesRemote(callback) { this.enumerate = callback; }
            run_dispose() { this.disposed = true; }
        };
    },
}};
let hidppStarts = 0, hidppStops = 0;
const hidpp = class {
    devices = [];
    start() { hidppStarts++; }
    stop() { hidppStops++; }
};
const battery = new Function('Gio', 'GLib', 'logError', 'HidppBattery', 'mergePeripherals', 'upowerPeripheral',
    `${plain(read('lib/asyncProxy.js'))}\n${plain(read('lib/batteryModel.js'))}\nreturn batteryModel;`)(
    transport, GLib, error => { throw error; }, hidpp, mergePeripherals, upowerPeripheral);
let batteryChanges = 0;
const releaseBattery = battery.ref(() => batteryChanges++);
for (const proxy of proxies)
    proxy.ready(proxy, null);
assert(enumerateCall?.[3] === 'EnumerateDevices', 'devices are enumerated on the connection, not the proxy');
enumerateCall.at(-1)({call_finish: () => ({deepUnpack: () => [['/mouse', '/laptop', '/ac', '/absent', '/unknown']]})}, null);
for (const proxy of proxies.slice(3)) {
    Object.assign(proxy, proxy.path === '/mouse' ? {Type: 5, Percentage: 30, PowerSupply: false}
        : proxy.path === '/ac' ? {Type: 1} : proxy.path === '/absent' ? {IsPresent: false}
            : proxy.path === '/unknown' ? {Percentage: NaN} : {});
    proxy.ready(proxy, null);
}
assert(battery.devices.map(p => p.path ?? p.id).join() === '/laptop,/mouse',
    'laptop comes first, display aggregate is not duplicated, absent and percentage-less devices are filtered');
const beforeHotplug = batteryChanges;
battery.upower.signals.get('DeviceAdded')(battery.upower, '', ['/keyboard']);
const keyboard = proxies.at(-1);
Object.assign(keyboard, {Type: 6, Percentage: 70, PowerSupply: false});
keyboard.ready(keyboard, null);
assert(battery.devices.at(-1).id === keyboard.path && batteryChanges > beforeHotplug, 'hotplug notifies live widgets');
keyboard.Percentage = 69;
keyboard.handlers.get('g-properties-changed')();
assert(battery.devices.at(-1).Percentage === 69, 'peripheral percentage changes are live');
battery.upower.signals.get('DeviceRemoved')(battery.upower, '', ['/keyboard']);
assert(keyboard.disposed && !keyboard.handlers.size && !battery.devices.some(device => device.id === keyboard.path),
    'removal releases its watch');
const staleAdd = battery.upower.signals.get('DeviceAdded');
const upower = battery.upower;
const releaseSecondBattery = battery.ref(() => {});
releaseBattery();
assert(hidppStarts === 1 && hidppStops === 0 && battery.upower === upower, 'HID++ and UPower share the model lifetime');
releaseSecondBattery();
assert(hidppStops === 1, 'last release stops HID++');
const count = proxies.length;
staleAdd(upower, '', ['/late']);
assert(proxies.length === count && !upower.signals.size && proxies.every(p => p.disposed && !p.handlers.size),
    'last release disconnects every device and hotplug signal; stale signals cannot recreate watches');
const releasePending = battery.ref(() => {});
const pendingRoot = proxies.at(-1);
releasePending();
pendingRoot.ready(pendingRoot, null);
assert(!pendingRoot.enumerate && pendingRoot.disposed, 'late initialization cannot enumerate after disable');


// State survives a fresh actor without persisting or scheduling on every tick.
{
    let now = 1000000;
    const clock = () => now;
    let sw = new StopwatchState({}, clock);
    sw.lap();
    assert(!sw.running && sw.value() === 0 && !sw.laps.length, 'idle stopwatch ignores lap');
    sw.toggle(); now += 1250; sw.lap(); now += 2750;
    assert(sw.value() === 4000 && sw.laps[0] === 1250, 'running stopwatch records elapsed lap');
    sw = new StopwatchState(JSON.parse(JSON.stringify(sw.snapshot())), clock);
    now += 2000;
    assert(sw.value() === 6000, 'stopwatch restoration includes time hidden or between actors');
    sw.toggle(); now += 10000;
    assert(!sw.running && sw.value() === 6000, 'pause freezes stopwatch');
    sw.toggle(); now += 4000; sw.toggle();
    assert(sw.value() === 10000, 'resume retains elapsed time');
    sw.reset();
    assert(sw.value() === 0 && !sw.running && !sw.laps.length, 'reset clears stopwatch and laps');
    let timer = new TimerState({}, clock);
    timer.setDuration(60000); timer.toggle(); now += 12000; timer.toggle();
    assert(!timer.running && timer.value() === 48000, 'timer pause keeps remaining duration');
    now += 5000; timer.toggle(); now += 8000;
    timer = new TimerState(JSON.parse(JSON.stringify(timer.snapshot())), clock);
    assert(timer.running && timer.value() === 40000, 'timer restoration retains its deadline');
    now += 50000;
    assert(timer.value() === 0 && timer.finish() && !timer.finish(), 'overdue timer finishes exactly once');
    timer = new TimerState(timer.snapshot(), clock);
    assert(timer.finished && !timer.finish(), 'restoration cannot repeat completion');
    timer.toggle();
    assert(timer.running && timer.value() === 60000, 'start after completion repeats last duration');
    timer.reset(); timer.setDuration(NaN);
    assert(timer.duration === 60000 && !timer.running, 'invalid duration keeps last duration');
    assert(elapsedText(999) === '00:00' && elapsedText(999, true) === '00:01' &&
        elapsedText(3600000) === '01:00:00' && elapsedText(360000000) === '100:00:00',
    'source chronometer formats mm:ss then hh:mm:ss; countdown rounds up');
    for (const [old, expected] of [['numeral', 'numbers'], ['numerical', 'numbers'], ['day', 'minimal']])
        assert(clockFace({face: old}) === expected, `migrate ${old} without losing the selected face`);
}



// Render real Cairo/Pango ink without a Shell or display, and test the actual
// generated dynamic CSS over warm/cool seeds and all supported palette styles.
{
    let roles, previewFill;
    const styles = new Map();
    const source = read('features/dynamicColor.js');
    const colorHelpers = source.slice(source.indexOf('const hex ='), source.indexOf('const hover =')) +
        source.slice(source.indexOf('const argbOf ='), source.indexOf('// The dock'));
    const bubbles = source.slice(source.indexOf('const TILE_ALPHA ='), source.indexOf('// Material 3 baseline ink'));
    const rules = source.slice(source.indexOf('function widgetRules('), source.indexOf('function desksRules('));
    const makeRules = new Function('hexFromArgb', 'argbFromRgb', 'rule',
        `${colorHelpers}\n${bubbles}\n${rules}; return widgetRules;`)(hexFromArgb, argbFromRgb, (selector, properties) => {
            styles.set(selector, properties);
            if (selector === '.andromeda-widget.andromeda-widget.andromeda-widget')
                roles = properties;
            if (selector.includes('.andromeda-widget-face-backdrop.'))
                previewFill = properties['background-color'];
            return '';
        });
    const luminance = value => {
        const channels = value.slice(1).match(/../g).slice(0, 3).map(v => parseInt(v, 16) / 255)
            .map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
        return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
    };
    const contrast = (a, b) => (Math.max(luminance(a), luminance(b)) + 0.05) /
        (Math.min(luminance(a), luminance(b)) + 0.05);
    const RenderClock = new Function('St', 'GObject', 'Cairo', 'Pango', 'PangoCairo', 'global',
        `${plain(read('lib/widgets/clock.js'))}; return ClockWidget;`)(
        {DrawingArea: Actor, ThemeContext: {get_for_stage: () => ({scale_factor: 1.667})}},
        {registerClass: klass => klass}, Cairo, Pango, PangoCairo, {stage: {}});
    {
        const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, 368, 176), cr = new Cairo.Context(surface);
        const fallbackClock = new Function('St', 'GObject', 'Pango', 'PangoCairo', 'global',
            `${plain(read('lib/widgets/clock.js'))}; return ClockWidget;`)(
            {DrawingArea: Actor, ThemeContext: {get_for_stage: () => ({scale_factor: 1})}},
            {registerClass: klass => klass}, Pango, PangoCairo, {stage: {}});
        const card = Object.create(fallbackClock.prototype), fills = [];
        card._kind = 'clock-cities'; card._cities = [];
        card.get_theme_node = () => ({get_font: () => Pango.FontDescription.from_string('Montserrat 14'),
            lookup_color: () => [true, {red: 255, green: 255, blue: 255, alpha: 255}]});
        card.create_pango_layout = value => { const l = PangoCairo.create_layout(cr); l.set_text(value, -1); return l; };
        const fill = cr.fill.bind(cr);
        cr.fill = () => { fills.push(cr.pathExtents()); fill(); };
        card._digital(cr, 368, 176, GLib.DateTime.new_local(2026, 11, 13, 9, 30, 0));
        assert(fills.length === 1 && fills[0].join() === '0,0,368,176',
            'cities without saved cities paint one full-card digital clock');
        cr.$dispose();
    }
    for (const Scheme of [SchemeTonalSpot, SchemeVibrant, SchemeNeutral]) {
        for (const seed of [0xff8c914e, 0xff365fc9, 0xffdbc26b, 0xff233b03]) {
            for (const dark of [false, true]) {
                const scheme = new Scheme(Hct.fromInt(seed), dark, 0, '2025', 'phone');
                makeRules(scheme, scheme);
                const style = name => styles.get(`.andromeda-widget-${name}`.repeat(3));
                const excerptInk = style('note-excerpt').color;
                const rowFill = [...styles].find(([selector]) => selector.includes('.andromeda-widget-note-list-row'))[1];
                assert(excerptInk === hexFromArgb(scheme.onSurfaceVariant) &&
                    contrast(excerptInk, rowFill['background-color']) >= 4.5,
                `${Scheme.name}/${seed}/${dark}: collection excerpts use readable onSurfaceVariant ink`);
                const reset = [...styles].find(([selector]) => selector.includes('.andromeda-widget-control.reset'))[1];
                assert(reset.color === hexFromArgb(scheme.onSecondaryContainer) &&
                    reset['background-color'] === hexFromArgb(scheme.secondaryContainer) &&
                    contrast(reset.color, reset['background-color']) >= 4.5,
                `${Scheme.name}/${seed}/${dark}: both Reset buttons use contrasting onSecondaryContainer ink`);
                for (const color of NOTE_COLORS.filter(color => color.light)) {
                    const surface = noteSurface(color.id, !dark);
                    const fill = surface.match(/background-color: (#[\da-f]+);/)[1];
                    const ink = surface.match(/ color: (#[\da-f]+);/)[1];
                    assert(contrast(ink, fill) >= 4.5, `${color.id}/${dark}: custom note excerpt contrast is at least 4.5`);
                }
                assert(roles['-widget-face'] === hexFromArgb(scheme.secondaryPalette.tone(dark ? 20 : 95)),
                    'face fill retains the source secondary95/20 role');
                assert(contrast(roles['-widget-face'], previewFill) >= 1.2,
                    `${Scheme.name}/${seed}/${dark}: chooser backdrop keeps the dial silhouette visible`);
                for (const [ink, fill] of [['numeral', 'face'], ['dateText', 'face'], ['dayText', 'numeral'], ['weatherText', 'weatherFill'], ['onSurface', 'surfaceContainer'], ['onSurface', 'surfaceVariant'], ['onPrimaryContainer', 'primaryContainer'], ['onTertiaryContainer', 'tertiaryContainer'], ['onPrimary', 'primary']])
                    assert(contrast(roles[`-widget-${ink}`], roles[`-widget-${fill}`]) >= 4.5,
                        `${Scheme.name}/${seed}/${dark}: ${ink} contrast is at least 4.5`);
                assert(roles['-widget-weatherFill'] === hexFromArgb(scheme.secondaryPalette.tone(dark ? 20 : 95)) &&
                    roles['-widget-weatherForecast'] === hexFromArgb(scheme.secondaryPalette.tone(dark ? 40 : 90)) &&
                    roles['-widget-weatherSecondary'] === hexFromArgb(scheme.neutralVariantPalette.tone(dark ? 60 : 50)),
                'weather background, daily panel and outline match the reference colors');
                assert(contrast(roles['-widget-weatherSecondary'], roles['-widget-weatherFill']) >= 3,
                    'source weather outline remains readable on its background');
                if (Scheme !== SchemeTonalSpot || seed !== 0xff8c914e)
                    continue;
                const size = Math.round(176 * 1.667), gap = 24;
                const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, 4 * (size + gap), size + gap * 2);
                const cr = new Cairo.Context(surface);
                for (const [i, face] of CLOCK_FACES.entries()) {
                    const actor = Object.create(RenderClock.prototype);
                    let paintRole, handInk = [];
                    actor._face = face;
                    actor.get_theme_node = () => ({get_font: () => Pango.FontDescription.from_string('Montserrat 14'),
                        lookup_color: role => {
                            paintRole = role;
                            const v = roles[role] ?? roles['-widget-onSurface'];
                            const [red, green, blue] = v.slice(1).match(/../g).slice(0, 3).map(v => parseInt(v, 16));
                            return [true, {red, green, blue, alpha: 255}];
                        }});
                    actor.create_pango_layout = value => {
                        const layout = PangoCairo.create_layout(cr);
                        layout.set_text(value, -1);
                        return layout;
                    };
                    const fill = Cairo.Context.prototype.fill.bind(cr), stroke = Cairo.Context.prototype.stroke.bind(cr);
                    const record = (method, extents) => {
                        if (['-widget-hourHand', '-widget-minuteHand', '-widget-secondHand'].includes(paintRole)) {
                            cr.save(); cr.identityMatrix();
                            const [x1, y1, x2, y2] = extents();
                            cr.restore();
                            handInk.push({role: paintRole, points: [[x1, y1], [x2, y1], [x1, y2], [x2, y2]].map(([x, y]) =>
                                [x - (i * (size + gap) + gap / 2 + size / 2), y - gap - size / 2])});
                        }
                        method();
                    };
                    cr.fill = () => record(fill, () => cr.pathExtents());
                    cr.stroke = () => record(stroke, () => cr.strokeExtents());
                    const fillPreserve = Cairo.Context.prototype.fillPreserve.bind(cr);
                    let checkContour = face === 'scallop' || face === 'clover';
                    cr.fillPreserve = () => {
                        if (checkContour && paintRole === '-widget-face') {
                            checkContour = false;
                            const [lobes, depth] = face === 'scallop' ? [12, 0.07] : [4, 0.13];
                            for (let i = 0; i < lobes * 2; i++) {
                                const angle = i * Math.PI / lobes;
                                const radius = ((i % 2 === 0 ? 1 : 1 - depth) * size) / 2;
                                const inside = r => cr.inFill(r * Math.sin(angle), -r * Math.cos(angle));
                                assert(inside(radius - 1) && !inside(radius + 1),
                                    `${face}: dial radius at angle ${angle} matches its lobe peak or valley`);
                            }
                        }
                        fillPreserve();
                    };
                    cr.save(); cr.translate(i * (size + gap) + gap / 2, gap);
                    for (let seconds = 0; seconds < 60; seconds++) {
                        handInk = [];
                        paintRole = null;
                        cr.setOperator(Cairo.Operator.CLEAR); cr.rectangle(0, 0, size, size); cr.fill();
                        cr.setOperator(Cairo.Operator.OVER);
                        cr.setSourceRGB(...previewFill.slice(1).match(/../g).map(v => parseInt(v, 16) / 255));
                        cr.rectangle(0, 0, size, size); cr.fill();
                        actor._analog(cr, size, size, GLib.DateTime.new_local(2026, 11, 11, 10, 8, seconds));
                        assert(handInk.length >= 3 && handInk.every(hand => hand.points.every(([x, y]) => Math.hypot(x, y) < size / 2)),
                            `${face}/${seconds}: all hand ink bounds stay within the full dial diameter: ${JSON.stringify(handInk)}`);
                        if (face !== 'scallop' && seconds === 0) {
                            const rod = handInk.filter(hand => hand.role === '-widget-secondHand')[0];
                            const tip = Math.min(...rod.points.map(p => p[1])) / size;
                            assert(Math.abs(tip + 0.4563731724) < 1e-4,
                                `${face}: seconds rod matches the source inset + cutout and leaves a 4.363% diameter gap`);
                        }
                        const bounds = [...actor._numeralBounds, ...actor._dateBounds ? [actor._dateBounds] : []];
                        for (const b of bounds)
                            assert(b.x >= -size / 2 && b.y >= -size / 2 && b.x + b.width <= size / 2 &&
                                b.y + b.height <= size / 2, `${face}/${seconds}/${dark}: date and numeral ink is unclipped`);
                        assert(actor._dateGlyphBounds.flat().every(([x, y]) => Math.hypot(x, y) < actor._dialRadius),
                            `${face}/${seconds}/${dark}: rotated date glyph corners stay inside the dial`);
                        if (face === 'minimal') {
                            const b = actor._dateBounds;
                            assert(b.x >= size * (136 / 182 - 0.5) && b.x + b.width <= size * (172 / 182 - 0.5) &&
                                b.y >= -size * 12 / 182 && b.y + b.height <= size * 12 / 182,
                            'Day text ink fits the actual visible date window');
                        }
                        assert(['scallop', 'minimal'].includes(face) ? !!actor._dateBounds : !actor._dateBounds,
                            `${face}: date presence follows the source layout`);
                        cr.restore(); cr.save(); cr.translate(i * (size + gap) + gap / 2, gap);
                    }
                    cr.restore();
                }
                const output = GLib.getenv('WIDGETS_TEST_OUT');
                if (output) {
                    GLib.mkdir_with_parents(output, 0o700);
                    surface.writeToPNG(`${output}/widgets-faces-${dark ? 'dark' : 'light'}.png`);
                }
                cr.$dispose();
            }
        }
    }
}



// Rev 22: the same pure geometry used by painting, measured with real fonts but
// no Cairo or display, covers every registry span and native/fractional scale.
{
    let paintScale = 1;
    const {clockLayout, analogDateLayout, ClockWidget: Clock, setFormat} = new Function('St', 'GObject', 'Pango', 'PangoCairo', 'GLib', 'global',
        `${plain(read('lib/widgets/clock.js'))}; return {clockLayout, analogDateLayout, ClockWidget,
            setFormat: format => { clockSettings = {get_string: () => format}; }};`)(
        {DrawingArea: Actor, ThemeContext: {get_for_stage: () => ({scale_factor: paintScale})}},
        {registerClass: klass => klass}, Pango, PangoCairo, GLib, {stage: {}});
    const context = PangoCairo.FontMap.get_default().create_context(), metrics = new Map();
    const measure = (value, size, date = false) => {
        const key = `${value}/${size}/${date}`;
        if (!metrics.has(key)) {
            const layout = Pango.Layout.new(context), font = Pango.FontDescription.from_string('Montserrat');
            font.set_absolute_size(size * Pango.SCALE);
            font.set_weight(date ? Pango.Weight.MEDIUM : Pango.Weight.NORMAL);
            layout.set_font_description(font); layout.set_text(value, -1);
            const [b] = layout.get_pixel_extents();
            metrics.set(key, {width: b.width, height: b.height, bearing: b.x, advance: layout.get_size()[0] / Pango.SCALE});
        }
        return metrics.get(key);
    };
    const corners = b => [[b.x, b.y], [b.x + b.width, b.y], [b.x, b.y + b.height], [b.x + b.width, b.y + b.height]];
    const separate = (a, b) => a.x + a.width <= b.x + 1e-6 || b.x + b.width <= a.x + 1e-6 ||
        a.y + a.height <= b.y + 1e-6 || b.y + b.height <= a.y + 1e-6;
    const separatePolygons = (a, b) => [...a, ...b].some((point, i) => {
        const polygon = i < a.length ? a : b, index = i % a.length;
        const next = polygon[(index + 1) % polygon.length], axis = [next[1] - point[1], point[0] - next[0]];
        const project = p => p[0] * axis[0] + p[1] * axis[1];
        return Math.max(...a.map(project)) <= Math.min(...b.map(project)) + 1e-6 ||
            Math.max(...b.map(project)) <= Math.min(...a.map(project)) + 1e-6;
    });
    const check = (layout, width, height, scale, message) => {
        assert(layout, `${message}: a readable layout exists`);
        const {card, date, times, heading} = layout;
        assert(date.fontSize >= 13 * scale - 1e-6 && times.every(b => b.fontSize >= date.fontSize * 1.6 - 1e-6),
            `${message}: date keeps its 13dp floor and time its 1.6x minimum`);
        assert(card.x >= 0 && card.y >= 0 && card.x + card.width <= width + 1e-6 && card.y + card.height <= height + 1e-6,
            `${message}: painted card fits the allocation`);
        const boxes = [date, ...times, ...heading ? [heading] : []];
        for (const b of boxes) {
            assert(corners(b).every(([x, y]) => x >= 0 && y >= 0 && x <= card.width && y <= card.height &&
                Math.hypot(Math.max(0, Math.abs(x - card.width / 2) - (card.width / 2 - card.radius)),
                    Math.max(0, Math.abs(y - card.height / 2) - (card.height / 2 - card.radius))) <= card.radius + 1e-6),
            `${message}: text clears the card's rounded outline`);
            assert(boxes.every(other => b === other || separate(b, other)), `${message}: date, time and heading do not overlap`);
        }
    };
    for (const scale of [1, 1.667, 2]) {
        for (const definition of WIDGETS.filter(w => ['clock-digital', 'clock-stacked', 'digital-clock', 'clock-cities'].includes(w.kind))) {
            for (let cols = definition.minSpans[0]; cols <= definition.maxSpans[0]; cols++) {
                for (let rows = definition.minSpans[1]; rows <= definition.maxSpans[1]; rows++) {
                    for (const [cell, dx, dy] of [[96, 96, 96], [96, 139.37, 117.19], [80, 96, 96]]) {
                        const width = (cell + (cols - 1) * dx) * scale, height = (cell + (rows - 1) * dy) * scale;
                        for (const [date, time] of [['Fri, Nov 13', '23:59'], ['Wed, Sep 30', '9:30'], ['mer., sept. 30', '11:58']]) {
                            const times = definition.kind === 'clock-stacked' ? time.split(':') : [time];
                            const layout = clockLayout(definition.kind, width, height, scale, date, times, measure);
                            const message = `${definition.kind}/${cols}x${rows}/${scale}/${cell}/${time}/${date}`;
                            check(layout, width, height, scale, message);
                            assert(layout.date.value.replaceAll('\n', ' ') === date, `${message}: full date survives fitting`);
                            assert(layout.date.fontSize >= layout.times[0].fontSize * 0.32 - 1e-6,
                                `${message}: date scales with the time above its floor`);
                        }
                        if (definition.kind === 'clock-cities') {
                            const columns = Math.min(8, Math.max(1, Math.floor(width / (96 * scale))));
                            const cityRows = Math.min(2, Math.max(1, Math.floor(height / (96 * scale))), Math.ceil(8 / columns));
                            const side = Math.min(width / columns, height / cityRows) - 8 * scale;
                            for (const date of ['Fri', 'PM · Wed'])
                                check(clockLayout('clock-city', side, side, scale, date, ['23:59'], measure, 'San Francisco'),
                                    side, side, scale, `saved city/${cols}x${rows}/${scale}/${date}`);
                        }
                    }
                }
            }
        }
        const analog = widgetDefinition('clock-analog');
        for (let span = analog.minSpans[0]; span <= analog.maxSpans[0]; span++) {
            for (const cell of [80, 96]) {
                const diameter = (cell + (span - 1) * 96) * scale;
                for (const face of ['scallop', 'minimal']) {
                    for (let second = 0; second < 60; second++) {
                        const center = second * Math.PI / 30 + Math.PI, value = face === 'minimal' ? '30' : 'Wed 30';
                        const layout = analogDateLayout(face, diameter, scale, value, center, measure);
                        const message = `${face}/${span}/${scale}/${second}`;
                        assert(layout.fontSize >= 12 * scale, `${message}: analog date keeps its 12dp floor`);
                        if (face === 'minimal') {
                            const b = layout.date, w = layout.window;
                            assert(b.x >= w.x && b.y >= w.y && b.x + b.width <= w.x + w.width && b.y + b.height <= w.y + w.height &&
                                corners(w).every(([x, y]) => Math.hypot(x, y) < diameter / 2), `${message}: enlarged date fits its dial window`);
                        } else {
                            const polygons = [];
                            for (const glyph of layout.glyphs) {
                                const bounds = measure(glyph.glyph, layout.fontSize, true);
                                const points = corners({x: -bounds.width / 2, y: -bounds.height / 2, ...bounds}).map(([x, y]) =>
                                    [glyph.x + x * Math.cos(glyph.rotation) - y * Math.sin(glyph.rotation),
                                        glyph.y + x * Math.sin(glyph.rotation) + y * Math.cos(glyph.rotation)]);
                                assert(points.every(([x, y]) => Math.hypot(x, y) < diameter / 2), `${message}: rotated date glyph stays inside the dial`);
                                // Perimeter order is needed for separating-axis checks.
                                if (bounds.width && bounds.height) polygons.push([points[0], points[1], points[3], points[2]]);
                            }
                            assert(polygons.every((a, i) => polygons.slice(i + 1).every(b => separatePolygons(a, b))),
                                `${message}: measured arc spacing keeps glyphs from overlapping`);
                        }
                    }
                }
            }
        }
    }
    // Paint the actual minimum cards too: text() must not silently shrink a
    // date after the geometry has reserved its space. Optional PNGs are useful
    // for inspecting the light/dark cards without launching a nested Shell.
    for (const scale of [1, 1.667, 2]) {
        paintScale = scale;
        for (const dark of [false, true]) {
            const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, Math.ceil(880 * scale), Math.ceil(160 * scale));
            const cr = new Cairo.Context(surface);
            let x = 0;
            for (const kind of ['clock-digital', 'clock-stacked', 'digital-clock', 'clock-cities', ...CLOCK_FACES]) {
                const analog = CLOCK_FACES.includes(kind);
                const definition = widgetDefinition((analog ? 'clock-analog' : kind));
                const width = (96 * definition.minSpans[0] - 16) * scale, height = (96 * definition.minSpans[1] - 16) * scale;
                const actor = Object.create(Clock.prototype);
                actor._kind = analog ? 'clock-analog' : kind; actor._face = kind; actor._cities = [];
                actor.get_theme_node = () => ({get_font: () => Pango.FontDescription.from_string('Montserrat 14'),
                    lookup_color: role => {
                        const value = role === '-widget-face' ? dark ? '#332d41' : '#f6edff'
                            : role === '-widget-dayText' ? dark ? '#4f378b' : '#eaddff' : dark ? '#e6e0e9' : '#4f378b';
                        const [red, green, blue] = value.slice(1).match(/../g).map(v => parseInt(v, 16));
                        return [true, {red, green, blue, alpha: 255}];
                    }});
                actor.create_pango_layout = value => { const layout = PangoCairo.create_layout(cr); layout.set_text(value, -1); return layout; };
                cr.save(); cr.translate(x, 24 * scale);
                for (const format of ['12h', '24h']) {
                    cr.save();
                    setFormat(format);
                    const now = GLib.DateTime.new_local(2026, 11, 13, 23, 58, 0);
                    if (analog) {
                        actor._analog(cr, width, height, now);
                        if (kind === 'minimal')
                            assert(actor._dateBounds.fontSize >= 12 * scale, `${kind}/${scale}/${format}: painted date keeps the floor`);
                    } else {
                        const times = kind === 'clock-stacked' ? [format === '24h' ? '23' : '11', '58'] : [format === '24h' ? '23:58' : '11:58'];
                        const layout = clockLayout(kind, width, height, scale, 'Fri, Nov 13', times, measure);
                        actor._digital(cr, width, height, now);
                        check({...layout, date: actor._dateBounds, times: actor._timeBounds}, width, height, scale,
                            `${kind}/${scale}/${format}/${dark}: actual painted ink`);
                    }
                    cr.restore();
                }
                textForCaption(actor, kind, cr);
                cr.restore(); x += width + 16 * scale;
            }
            const output = GLib.getenv('WIDGETS_TEST_OUT');
            if (output) {
                GLib.mkdir_with_parents(output, 0o700);
                surface.writeToPNG(`${output}/widgets-clock-minimum-${scale}-${dark ? 'dark' : 'light'}.png`);
            }
            cr.$dispose();
        }
    }
    function textForCaption(actor, kind, cr) {
        const layout = actor.create_pango_layout(kind.replace('clock-', ''));
        const font = Pango.FontDescription.from_string('Sans'); font.set_absolute_size(9 * paintScale * Pango.SCALE);
        layout.set_font_description(font);
        cr.setSourceRGB(0.5, 0.5, 0.5); cr.moveTo(0, -18 * paintScale); PangoCairo.show_layout(cr, layout);
    }
    // These St labels already have native-size fonts. Guard the CSS and their
    // minimum allocations so a future shared detail style cannot shrink dates.
    for (const [kind, selector] of [['calendar', 'weekday'], ['at-a-glance', 'local-title'], ['at-a-glance', 'glance-date']]) {
        const size = Number(css.match(new RegExp(`\\.andromeda-widget-${selector} \\{[^}]*font-size: ([\\d.]+)pt`))[1]) * 4 / 3;
        const definition = widgetDefinition(kind);
        for (const scale of [1, 1.667, 2]) {
            for (let cols = definition.minSpans[0]; cols <= definition.maxSpans[0]; cols++) {
                for (let rows = definition.minSpans[1]; rows <= definition.maxSpans[1]; rows++) {
                    const width = (96 * cols - 16 - 24 - (kind === 'at-a-glance' ? 16 : 0)) * scale * (kind === 'at-a-glance' ? 0.32 : 1);
                    const b = measure(kind === 'calendar' ? 'Wednesday' : selector === 'glance-date' ? '2026' : 'Wed, Sep 30', size * scale, true);
                    assert(size >= 13 && b.width <= width && b.height <= (rows * 96 - 16 - 24) * scale,
                        `${kind}/${selector}/${cols}x${rows}/${scale}: native date font stays readable and fits`);
                }
            }
        }
    }
}

// Rev 18/19: keypad models and wall-clock recurrence use real GLib timezone data.
{
    const digits = new TimeDigits();
    for (const key of ['1', '3', '0']) digits.key(key);
    assert(digits.timerText === '00h 01m 30s' && digits.duration(1) === 90000, 'timer digits fill from the right');
    digits.key('Backspace');
    assert(digits.timerText === '00h 00m 13s', 'Backspace removes the last keypad digit');
    for (const key of ['x', ':', '4', '5', '6', '7', '8']) digits.key(key);
    assert(digits.digits === '134567', 'non-digits are ignored and timer input stops at six digits');
    for (const [input, expected] of [['90', 90000], ['7500', 4500000], ['999999', 359999000], ['', 60000], ['0', 60000]]) {
        const entry = new TimeDigits();
        [...input].forEach(key => entry.key(key));
        assert(entry.duration(60000) === expected, `${input}: timer normalises, caps, or retains the previous duration`);
    }
    for (const [input, twelve, pm, expected] of [['2359', false, false, {hour: 23, minute: 59}],
        ['1230', true, false, {hour: 0, minute: 30}], ['1230', true, true, {hour: 12, minute: 30}],
        ['730', true, true, {hour: 19, minute: 30}], ['2500', false, false, null],
        ['1261', true, true, null], ['0', true, false, null], ['', false, false, null], ['0', false, false, {hour: 0, minute: 0}]]) {
        const entry = new TimeDigits(4);
        [...input].forEach(key => entry.key(key));
        assert(JSON.stringify(entry.alarm(twelve, pm)) === JSON.stringify(expected), `${input}/${twelve}/${pm}: alarm entry parses valid 12/24-hour time`);
    }
    const alarmDigits = new TimeDigits(4);
    [...'12345'].forEach(key => alarmDigits.key(key));
    assert(alarmDigits.alarmText === '12:34', 'alarm input caps at four digits and formats hh:mm');

    const ny = GLib.TimeZone.new_identifier('America/New_York'), la = GLib.TimeZone.new_identifier('America/Los_Angeles');
    const epoch = iso => GLib.DateTime.new_from_iso8601(iso, null).to_unix() * 1000;
    let now = epoch('2026-11-13T06:00:00-05:00'), zone = ny;
    const saved = {hour: 7, minute: 0, enabled: true, repeat: 'once', snoozeUntil: 0};
    let alarm = new AlarmState(saved, () => now, () => zone);
    assert(alarm.deadline === epoch('2026-11-13T07:00:00-05:00'), 'alarm schedules later today');
    assert(nextAlarmRing(saved, epoch('2026-11-13T08:00:00-05:00'), ny) === epoch('2026-11-14T07:00:00-05:00'),
        'a newly set past time schedules tomorrow');
    assert(nextAlarmRing({...saved, repeat: 'weekdays'}, epoch('2026-11-13T08:00:00-05:00'), ny) === epoch('2026-11-16T07:00:00-05:00'),
        'weekdays skip the weekend');
    assert(nextAlarmRing({...saved, hour: 2, minute: 30}, epoch('2027-03-14T00:00:00-05:00'), ny) === epoch('2027-03-14T03:00:00-04:00'),
        'spring-forward 02:30 moves to the next valid local time');
    zone = la; alarm.recompute();
    assert(alarm.deadline === epoch('2026-11-13T07:00:00-08:00'), 'timezone changes preserve the local alarm time');
    zone = ny; alarm.recompute(); now = alarm.deadline;
    assert(alarm.check() === 'ring' && alarm.enabled && alarm.ringing && alarm.deadline === null && alarm.check() === null,
        'once stays armed while ringing without scheduling a second ring');
    alarm.snooze();
    assert(alarm.enabled && alarm.deadline === now + 600000 && alarm.snapshot().snoozeUntil === now + 600000,
        'snooze persists an absolute ten-minute deadline');
    alarm = new AlarmState(alarm.snapshot(), () => now, () => zone);
    now = alarm.deadline;
    assert(alarm.check() === 'ring' && alarm.enabled && !alarm.snoozeUntil, 'snooze survives reconstruction and stays armed until stopped');
    alarm = new AlarmState({...saved, repeat: 'daily'}, () => now, () => zone);
    now = alarm.deadline;
    assert(alarm.check() === 'ring' && alarm.enabled && alarm.deadline === now + 86400000, 'daily alarm schedules the next local day');
    now = alarm.deadline + 60001;
    assert(alarm.check() === 'missed' && alarm.missed === now - 60001 && alarm.deadline > now,
        'a ring missed by more than one minute is not replayed');
    now = epoch('2027-03-13T07:00:00-05:00');
    alarm = new AlarmState({...saved, repeat: 'daily'}, () => now, () => zone);
    assert(alarm.deadline - now === 23 * 3600000, 'daily recurrence follows the local day across DST');
    now = epoch('2026-11-13T07:01:01-05:00');
    alarm = new AlarmState(saved, () => now, () => zone, epoch('2026-11-13T07:00:00-05:00'));
    assert(alarm.check() === 'missed' && !alarm.enabled, 'persisted pending deadline detects a one-shot missed during logout');
}

// Execute real widget, entry, notification and sound scheduling with controlled
// clocks/signals. No Shell, display, sound playback, settings writes or D-Bus.
{
    let now = 1234500, timerId = 0, saved = {}, sounds = 0, format = '24h', alarmZone = GLib.TimeZone.new_utc();
    const timers = new Map(), notices = [], watches = new Set(), tokens = [], soundNames = [];
    const glib = {PRIORITY_DEFAULT: 0, PRIORITY_DEFAULT_IDLE: 0, SOURCE_REMOVE: false, SOURCE_CONTINUE: true,
        get_real_time: () => now * 1000, get_user_data_dir: GLib.get_user_data_dir, get_system_data_dirs: GLib.get_system_data_dirs,
        timeout_add(_priority, delay, callback) { timers.set(++timerId, {delay, callback}); return timerId; },
        idle_add(_priority, callback) { timers.set(++timerId, {delay: 0, callback}); return timerId; },
        source_remove: id => timers.delete(id)};
    const testStage = new Actor();
    Object.assign(testStage, {get_key_focus() { return this.focus; }, get_event_actor: event => event.target,
        set_key_focus(actor) {
            const previous = this.focus;
            this.focus = actor;
            previous?.emit('key-focus-out'); actor?.emit('key-focus-in'); this.emit('notify::key-focus');
        }});
    class Entry extends Actor {
        _init(props) {
            super._init(props);
            this.clutter_text = new Actor();
            this.add_child(this.clutter_text);
            this.clutter_text.grab_key_focus = () => testStage.set_key_focus(this.clutter_text);
            this.clutter_text.has_key_focus = () => testStage.focus === this.clutter_text;
        }
        set text(value) {
            assert(!this.clutter_text?.editable || testStage.focus === this.clutter_text,
                'editable entry text changes only with input-method focus');
            this._value = value;
        }
        get text() { return this._value; }
    }
    const clutter = {EventType: {KEY_PRESS: 1, BUTTON_PRESS: 2, TOUCH_BEGIN: 3},
        EVENT_STOP: true, EVENT_PROPAGATE: false, KEY_Return: 65293, KEY_KP_Enter: 65421, KEY_Escape: 65307,
        KEY_BackSpace: 65288, KEY_Tab: 65289, KEY_ISO_Left_Tab: 65056,
        keysym_to_unicode: key => key, ModifierType: {CONTROL_MASK: 4, MOD1_MASK: 8},
        ActorBox: class {constructor(props) { Object.assign(this, props); }}};
    const st = {Widget: Actor, DrawingArea: Actor, Entry, Button, Icon: Actor,
        ThemeContext: {get_for_stage: () => ({scale_factor: 1})}};
    const gobject = {registerClass: klass => klass}, atk = {StateType: {HORIZONTAL: 0}};
    const globals = {stage: testStage, display: {get_sound_player: () => ({play_from_theme(name, _title, token) {
        sounds++; soundNames.push(name); tokens.push(token);
    }})}};
    const TimeEntry = new Function('St', 'GObject', 'Clutter', 'GLib', 'global', 'TimeDigits',
        `${plain(read('lib/widgets/timeEntry.js'))}; return TimeEntry;`)(st, actorGObject, clutter, glib, globals, TimeDigits);
    class Notification extends Actor {
        _init(props) { super._init(props); this.actions = []; }
        addAction(label, callback) {
            this.actions.push({label, activate: () => { callback(); this.destroy(); }});
        }
        action(label) { return () => this.actions.find(action => action.label === label).activate(); }
    }
    class Source extends Actor {
        _init(props) { super._init(props); this.notifications = []; }
        addNotification(notification) {
            this.notifications.push(notification); notices.push(notification);
            notification.connect('destroy', () => {
                const index = this.notifications.indexOf(notification);
                assert(index >= 0, 'notification is removed from its Clock source exactly once');
                this.notifications.splice(index, 1);
                if (!this._inDestruction && !this.notifications.length) this.destroy();
            });
        }
        destroy() {
            this._inDestruction = true;
            while (this.notifications.length) this.notifications[0].destroy();
            super.destroy();
        }
    }
    class SoundSettings extends Signals {
        constructor(values) { super(); this.values = values; }
        get_boolean(key) { assert(key in this.values, `known ring key ${key}`); return this.values[key]; }
        change(key, value) {
            this.values[key] = value;
            for (const {name, callback} of [...this.users])
                if (name === `changed::${key}`) callback();
        }
    }
    const soundSettings = new SoundSettings({'event-sounds': true});
    const ringGio = {Cancellable: Gio.Cancellable, Settings: class {
        constructor({schema_id}) {
            assert(schema_id === 'org.gnome.desktop.sound', 'ring reads desktop sound settings');
            return soundSettings;
        }
    }};
    let ringSound = 'alarm-clock-elapsed';
    const soundLookups = [];
    const WidgetRing = new Function('Gio', 'GLib', 'Main', 'MessageTray', 'global', 'themeSound',
        `${plain(read('lib/widgets/ringing.js'))}; return WidgetRing;`)(ringGio, glib, {messageTray: {add() {}}},
        {Source, Notification, Urgency: {CRITICAL: 2}, PrivacyScope: {SYSTEM: 0}}, globals,
        (name, fallback) => { soundLookups.push([name, fallback]); return ringSound; });
    const Chronograph = new Function('St', 'GObject', 'Atk', 'Gio', 'GLib', 'StopwatchState', 'TimerState',
        'global', 'elapsedText', 'TimeEntry', 'WidgetRing',
        `${plain(read('lib/widgets/chronograph.js')).replaceAll('import.meta.url', JSON.stringify(root.resolve_relative_path('lib/widgets/chronograph.js').get_uri()))}; return ChronographWidget;`)(
        st, gobject, atk, Gio, glib, StopwatchState, TimerState, globals, elapsedText, TimeEntry, WidgetRing);
    const Alarm = new Function('St', 'GObject', 'Atk', 'Clutter', 'GLib', 'PopupMenu', 'AlarmState', 'localDate',
        'global', 'timeFormat', 'watchClock', 'TimeEntry', 'WidgetRing', 'Pango', 'ink', 'rounded', 'text',
        `${plain(read('lib/widgets/alarm.js'))}; return AlarmWidget;`)(st, gobject, atk, clutter, glib, {Switch: Actor},
        class extends AlarmState {constructor(config, _now, _zone, pending) {
            super(config, () => now, () => alarmZone, pending);
        }}, localDate, globals, () => format === '24h' ? '%H:%M' : '%-I:%M',
        (_owner, callback) => { watches.add(callback); return () => watches.delete(callback); }, TimeEntry, WidgetRing,
        Pango, () => {}, () => {}, () => {});
    const fire = id => {
        const source = timers.get(id);
        assert(!!source, 'scheduled source exists');
        const result = source.callback();
        if (result !== true) timers.delete(id);
    };
    const key = (entry, symbol) => entry.clutter_text.emit('captured-event', {
        type: () => clutter.EventType.KEY_PRESS, get_key_symbol: () => typeof symbol === 'string' ? symbol.charCodeAt(0) : symbol,
        get_state: () => 0,
    });
    const type = (entry, digits) => [...digits].forEach(digit => key(entry, digit));
    const outside = actor => testStage.emit('captured-event', {type: () => clutter.EventType.BUTTON_PRESS, target: actor});
    const save = config => { saved = config; };
    const assertReset = actor => assert(actor._reset.style_class.includes(' reset') &&
        actor._reset.child.icon_size === actor._toggle.child.icon_size && actor._reset.child.gicon instanceof Gio.FileIcon &&
        actor._reset.child.gicon.get_file().get_basename() === 'andromeda-reset-symbolic.svg',
    'Reset uses the same-sized bundled FileIcon in timer and stopwatch');
    let actor = new Chronograph({kind: 'clock-stopwatch', config: {other: true}, saveConfig: save});
    assertReset(actor);
    actor._toggle.emit('clicked', 1);
    assert(actor.state.running && !timers.size && saved.other, 'hidden stopwatch starts without scheduling and retains config');
    actor.mapped = true; actor.emit('notify::mapped');
    assert(timers.size === 1 && timers.get(actor._tick).delay === 500, 'mapped stopwatch uses an aligned one-shot');
    now += 1750; actor._lap.emit('clicked', 1);
    assert(actor.state.laps[0] === 1750 && saved.state.laps[0] === 1750, 'Lap action persists its elapsed value');
    actor.visible = false; actor.emit('notify::visible');
    assert(!timers.size, 'hiding stopwatch removes its tick');
    actor.destroy(); now += 1250;
    actor = new Chronograph({kind: 'clock-stopwatch', config: saved, saveConfig: save});
    assert(actor.state.value() === 3000 && !timers.size, 'actor reconstruction retains running stopwatch without a hidden timer');
    actor.mapped = true; actor.emit('notify::mapped'); actor.destroy();
    assert(!timers.size, 'stopwatch destroy releases every source');
    actor = new Chronograph({kind: 'clock-timer', config: {other: true}, saveConfig: save});
    assertReset(actor);
    assert(actor._digitsButton instanceof Button && actor._digitsButton.visible && actor.containsInput(actor._digitsButton),
        'setup digits are an own St.Button control');
    actor._digitsButton.emit('clicked', 1);
    assert(actor._entry.editing && actor._entry.clutter_text.editable && !actor._digitsButton.visible,
        'clicking digits opens the keypad and enables editing after focus');
    type(actor._entry, '130'); key(actor._entry, clutter.KEY_Return);
    assert(actor.state.duration === 90000 && saved.state.duration === 90000 && saved.other, 'Enter commits custom duration and persists config');
    actor._digitsButton.emit('clicked', 1); type(actor._entry, '3'); key(actor._entry, clutter.KEY_Escape);
    assert(actor.state.duration === 90000 && !actor._entry.editing, 'Escape restores the previous duration');
    actor._digitsButton.emit('clicked', 1); type(actor._entry, '3'); outside(new Actor());
    assert(actor.state.duration === 3000 && saved.state.duration === 3000, 'click outside commits the timer entry');
    actor._digitsButton.emit('clicked', 1); type(actor._entry, '5'); testStage.set_key_focus(new Actor());
    fire(actor._entry._focusIdle);
    assert(actor.state.duration === 5000 && !actor._entry.clutter_text.editable, 'focus leaving the widget commits with IM editing disabled');
    actor._digitsButton.emit('clicked', 1); type(actor._entry, '3'); actor._toggle.emit('clicked', 1);
    assert(actor.state.running && saved.state.duration === 3000 && saved.state.deadline === now + 3000 && !actor._digitsButton.visible,
        'Start commits and starts the custom duration; running digits open Clocks');
    assert(timers.size === 1 && timers.get(actor._deadline).delay === 3000, 'unmapped timer keeps exactly one deadline');
    now += 3000; fire(actor._deadline);
    assert(actor.state.finished && notices.length === 1 && sounds === 1 && actor._toggle.accessible_name === 'Stop' &&
        actor.accessible_name === 'Timer, Time’s up' && !actor._digitsButton.visible && timers.size === 1,
        'the timer reaches zero by its own source, rings, posts once and exposes Stop');
    assert(notices[0].title === 'Timer finished' && notices[0].urgency === 2 && notices[0].source.title === 'Clock' &&
        soundNames[0] === 'alarm-clock-elapsed' && notices[0].privacyScope === 0,
    'timer uses a critical system Clock notification and the installed alarm sound');
    assert(JSON.stringify(soundLookups) === JSON.stringify([['alarm-clock-elapsed', 'complete']]),
        'timer resolves its alarm sound through the current theme at playback');
    assert(timers.get(actor._ring._repeat).delay === 7000, 'ring repeat waits seven seconds so 6.1-second alarms do not overlap');
    ringSound = 'complete';
    now += 7000; fire(actor._ring._repeat);
    assert(sounds === 2 && soundNames.at(-1) === 'complete' && soundLookups.length === 2,
        'timer sound repeats after seven seconds and resolves the current theme again');
    ringSound = 'alarm-clock-elapsed';
    notices[0].action('Stop')();
    assert(!actor._ring.active && !timers.size && tokens.at(-1).is_cancelled(), 'notification Stop cancels repeat and in-flight sound');
    actor._toggle.emit('clicked', 1); actor._toggle.emit('clicked', 1);
    assert(!actor._digitsButton.visible, 'paused digits are not an own control');
    actor._reset.emit('clicked', 1);
    assert(actor.state.remaining === 3000 && actor._digitsButton.visible, 'Reset returns to the last custom duration');
    actor._presets[0].emit('clicked', 1); actor._toggle.emit('clicked', 1); actor._addMinute.emit('clicked', 1);
    assert(actor.state.duration === 360000 && actor.state.value() === 360000, 'presets and +1 minute retain their behavior');
    actor.destroy();
    assert(!timers.size && !testStage.signals.length, 'timer destroy releases deadlines, editing idles and stage watches');
    now += 361000;
    actor = new Chronograph({kind: 'clock-timer', config: saved, saveConfig: save});
    assert(actor.state.finished && notices.length === 2 && actor._ring.active, 'overdue restored timer rings once');
    actor._toggle.emit('clicked', 1);
    assert(!actor._ring.active && !actor.state.running && !timers.size, 'widget Stop silences a finished timer');
    actor.destroy();
    actor = new Chronograph({kind: 'clock-timer', config: saved, saveConfig: save});
    assert(notices.length === 2 && !actor._ring.active, 'reconstruction does not notify a completed timer twice'); actor.destroy();
    const preview = new Chronograph({kind: 'clock-timer'});
    preview._toggle.emit('clicked', 1);
    assert(!preview.state.running && !timers.size && notices.length === 2, 'timer picker has no live controls or deadlines'); preview.destroy();

    now = GLib.DateTime.new_from_iso8601('2026-11-13T06:59:58Z', null).to_unix() * 1000;
    let alarm = new Alarm({config: {other: true, alarm: {hour: 7, minute: 0, enabled: true}}, saveConfig: save});
    assert(!alarm.mapped && timers.size === 1 && timers.get(alarm._deadline).delay === 2000,
        'unmapped alarm has one deadline and rings without a per-second tick');
    now += 2000; fire(alarm._deadline);
    assert(alarm._ring.active && alarm._nextText() === 'Ringing' && saved.alarm.enabled && saved.other && notices.at(-1).title === 'Alarm',
        'alarm rings by its own deadline and remains armed for Snooze');
    notices.at(-1).action('Snooze')();
    assert(!alarm._ring.active && saved.alarm.snoozeUntil === now + 600000 && timers.size === 1 && tokens.at(-1).is_cancelled(),
        'Snooze cancels sound and persists a single ten-minute deadline');
    alarm.destroy();
    alarm = new Alarm({config: saved, saveConfig: save}); now += 600000; fire(alarm._deadline);
    assert(alarm._ring.active && saved.alarm.enabled, 'snoozed alarm survives widget reconstruction and rings again');
    notices.at(-1).destroy();
    assert(!alarm._ring.active && !timers.size, 'dismissing the alarm notification stops its sound loop');
    alarm._timeButton.emit('clicked', 1); type(alarm._entry, '2500'); key(alarm._entry, clutter.KEY_Return);
    assert(alarm.state.hour === 7 && !alarm.state.enabled, 'invalid alarm time keeps previous time and enabled state');
    alarm._timeButton.emit('clicked', 1); type(alarm._entry, '1234'); key(alarm._entry, clutter.KEY_Escape);
    assert(alarm.state.hour === 7 && !alarm._entry.editing, 'Escape cancels alarm editing');
    alarm._timeButton.emit('clicked', 1); type(alarm._entry, '815'); outside(new Actor());
    assert(saved.alarm.hour === 8 && saved.alarm.minute === 15 && saved.alarm.enabled, 'alarm outside commit persists the time and turns on');
    alarm._repeatButton.emit('clicked', 1);
    assert(saved.alarm.repeat === 'daily', 'repeat control cycles Once to Every day');
    format = '12h'; [...watches].forEach(callback => callback());
    alarm._timeButton.emit('clicked', 1); type(alarm._entry, '930');
    const pillWidth = 176, pillHeight = 176;
    alarm.children.forEach(child => { child.allocate = box => { child.box = box; }; });
    alarm.set_allocation = () => {};
    alarm.vfunc_allocate({get_width: () => pillWidth, get_height: () => pillHeight});
    const pill = alarm._periodButton.box, digits = alarm._entry.box;
    assert(pill.y2 - pill.y1 === 32 && Math.abs((pill.y1 + pill.y2) / 2 - (digits.y1 + digits.y2) / 2) < 1e-6 &&
        pill.x1 >= digits.x2 && pill.y1 >= digits.y1 && pill.y2 <= digits.y2,
    '12-hour keypad uses a separate 32dp AM/PM pill centered beside the digits');
    testStage.set_key_focus(alarm._periodButton); alarm._periodButton.emit('clicked', 1);
    assert(testStage.get_key_focus() === alarm._entry.clutter_text && alarm._entry.clutter_text.editable,
        'AM/PM toggle restores input-method focus to the keypad');
    key(alarm._entry, clutter.KEY_Return);
    assert(saved.alarm.hour === 21 && saved.alarm.minute === 30 && alarm._timeText() === '9:30 PM', '12-hour entry uses the AM/PM own control');
    now = alarm.state.deadline; fire(alarm._deadline);
    assert(alarm._ring.active && saved.alarm.enabled && alarm.state.deadline > now && timers.size === 2,
        'daily ring keeps one next-ring source and one sound source');
    now += 60000; fire(alarm._ring._repeat);
    assert(!alarm._ring.active && tokens.at(-1).is_cancelled() && timers.size === 1, 'one-minute limit stops repeated sound');
    now = alarm.state.deadline + 61000; [...watches].forEach(callback => callback());
    assert(!alarm._ring.active && alarm._nextText() === 'Missed 9:30 PM' && timers.size === 1, 'clock signal marks a missed ring and schedules the next day');
    alarm.emit('button-press-event');
    assert(!alarm._nextText().startsWith('Missed'), 'a click clears the missed label');
    now = alarm.state.deadline; fire(alarm._deadline); alarm._stopButton.emit('clicked', 1);
    assert(!alarm._ring.active && timers.size === 1, 'widget Stop silences a repeating alarm without disabling recurrence');
    alarm._toggleButton.emit('clicked', 1);
    assert(!saved.alarm.enabled && !timers.size && alarm._toggleButton.accessible_name === 'Alarm off', 'switch turns the alarm off and removes its deadline');
    alarm._repeatButton.emit('clicked', 1); alarm._repeatButton.emit('clicked', 1);
    assert(saved.alarm.repeat === 'once', 'repeat cycles Every day through Weekdays back to Once');
    alarm._timeButton.emit('clicked', 1); testStage.set_key_focus(new Actor());
    assert(!!alarm._entry._focusIdle, 'focus exit is deferred to settle the focused control');
    alarm.destroy();
    assert(!timers.size && !watches.size && !testStage.signals.length, 'alarm teardown removes clock watches, deadlines, entry sources and stage watches');
    alarm = new Alarm({config: {alarm: {hour: 22, enabled: true}}, saveConfig: save});
    now = alarm.state.deadline; fire(alarm._deadline); alarm.destroy();
    assert(!timers.size && tokens.at(-1).is_cancelled(), 'destroy during ringing removes all sources and cancels sound');
    const alarmPreview = new Alarm({config: {alarm: {hour: 22, enabled: true}}});
    assert(alarmPreview._timeText() === '7:00 AM' && !alarmPreview.state.enabled && !timers.size,
        'live picker preview always shows 7:00 AM off and never arms an alarm');
    alarmPreview.destroy();
    assert(!watches.size, 'alarm preview releases its shared clock');
    now = GLib.DateTime.new_from_iso8601('2026-11-13T06:00:00Z', null).to_unix() * 1000;
    alarm = new Alarm({config: {alarm: {hour: 7, enabled: true}}, saveConfig: save});
    const oldDeadline = alarm.state.deadline, noticeCount = notices.length;
    alarmZone = GLib.TimeZone.new_identifier('America/New_York'); now = oldDeadline;
    [...watches].forEach(callback => callback());
    assert(alarm.state.deadline === now + 5 * 3600000 && notices.length === noticeCount &&
        saved.alarmTimezone === 'America/New_York', 'clock signal rebases a timezone change before checking the old deadline');
    alarm.destroy();
    alarm = new Alarm({config: {...saved, alarmDeadline: oldDeadline, alarmTimezone: 'UTC'}, saveConfig: save});
    assert(!alarm._ring.active && alarm.state.deadline > now, 'enable recalculates a saved deadline from a different timezone');
    alarm.destroy(); alarmZone = GLib.TimeZone.new_utc();

    // Exercise the lock card's actual builder with the real notification actions.
    // Its existing dialog gesture must exempt these buttons from unlocking.
    const lockCode = read('features/lockScreen.js');
    const method = lockCode.slice(lockCode.indexOf('    _buildRow(row, state) {'), lockCode.indexOf('    _layoutRow(state, expanded) {'));
    class LockActor extends Actor { get_children() { return this.children; } }
    const buildRow = new Function('St', 'Clutter', 'Pango', 'GObject', 'stable', 'stableTree', 'NotificationTitleLayout',
        'notificationPill', 'syncNotificationPill', 'reserveNotificationPill', 'syncTextAlignment',
        `return ({${method}})._buildRow;`)(
        {Widget: LockActor, BoxLayout: LockActor, Label: LockActor, Icon: LockActor, Button, Bin: LockActor, PolicyType: {AUTOMATIC: 1}},
        {Orientation: {VERTICAL: 1}, ActorAlign: {START: 0, END: 1, CENTER: 2}, BinLayout: class {}, TextDirection: {LTR: 0, RTL: 1}}, Pango,
        {BindingFlags: {SYNC_CREATE: 1}}, actor => actor, () => {}, class {},
        () => ({box: new Actor(), chevron: new Actor(), count: new Actor()}), () => {}, () => {}, syncTextAlignment);
    alarm = new Alarm({config: {alarm: {hour: 22, enabled: true}}, saveConfig: save});
    now = alarm.state.deadline; fire(alarm._deadline);
    const notification = notices.at(-1), source = notification.source;
    Object.assign(source, {unseenCount: 1, bind_property() {}});
    const row = new LockActor(), state = {source, obj: {detailed: true}, notifications: new Set(),
        timestamps: [], motion: {stop() {}}, expanded: false};
    buildRow.call({dialog: {_notificationsBox: {_scrollView: {}}},
        _disconnectNotifications() {}, _syncRowTimes() {}, _layoutRow() {}}, row, state);
    assert(state.ringButtons.map(button => button.accessible_name).join() === 'Snooze,Stop',
        'lock card exposes the clock notification Snooze and Stop actions');
    const gesture = lockCode.slice(lockCode.indexOf('        this._notificationClicks ='), lockCode.indexOf('        Main.screenShield?.connectObject'));
    const callbacks = [];
    const locked = {_rows: new Map([[row, state]]), _mediaCards: new Map()};
    new Function('dialog', 'Clutter', 'global', gesture).call(locked,
        {get_actions: () => [{connectObject(_signal, callback) { callbacks.push(callback); }}]},
        {ClickGesture: Object, PickMode: {REACTIVE: 0}}, {stage: {get_actor_at_pos: () => state.ringButtons[1]}});
    assert(callbacks[0](null, {get_coords: () => [0, 0]}) === false, 'Stop in a lock card cannot start the unlock gesture');
    state.ringButtons[1].emit('clicked', 1);
    assert(!alarm._ring.active && !timers.size, 'lock-screen Stop invokes the notification action and silences the alarm');
    row.destroy(); alarm.destroy();

    // Every permitted alarm span and scale allocates controls inside the card,
    // and the Cairo text fits its own digits/label/next-ring rectangles.
    const paintHelpers = new Function('St', 'GObject', 'Pango', 'PangoCairo',
        `${plain(read('lib/widgets/clock.js'))}; return {ink, rounded, text};`)(st, gobject, Pango, PangoCairo);
    const alarmFactory = new Function('St', 'GObject', 'Atk', 'Clutter', 'GLib', 'PopupMenu', 'AlarmState', 'localDate',
        'global', 'timeFormat', 'watchClock', 'WidgetRing', 'Pango', 'ink', 'rounded', 'text',
        `${plain(read('lib/widgets/alarm.js'))}; return AlarmWidget;`);
    let bounds = [];
    for (const scale of [1, 1.667, 2]) {
        const paintSt = {...st, ThemeContext: {get_for_stage: () => ({scale_factor: scale})}};
        const PaintAlarm = alarmFactory(paintSt, gobject, atk, clutter, glib, {Switch: Actor}, AlarmState, localDate,
            globals, () => '%H:%M', () => () => {}, WidgetRing, Pango, paintHelpers.ink, paintHelpers.rounded,
            (...args) => { const b = paintHelpers.text(...args); if (args[2]) bounds.push(b); });
        for (let columns = 2; columns <= 4; columns++) {
            for (let rows = 2; rows <= 4; rows++) {
                const width = (80 + (columns - 1) * 96) * scale, height = (80 + (rows - 1) * 96) * scale;
                const card = new PaintAlarm();
                card.set_allocation = () => {};
                card.children.forEach(child => { child.allocate = box => { child.box = box; }; });
                card.vfunc_allocate({get_width: () => width, get_height: () => height});
                assert(card.children.every(child => !child.visible || child.box.x1 >= 0 && child.box.y1 >= 0 &&
                    child.box.x2 <= width && child.box.y2 <= height), 'alarm child allocations stay in the card at every span/scale');
                const cr = new Cairo.Context(new Cairo.ImageSurface(Cairo.Format.ARGB32, Math.ceil(width), Math.ceil(height)));
                card.get_theme_node = () => ({get_font: () => Pango.FontDescription.from_string('Montserrat 14'),
                    lookup_color: () => [true, {red: 255, green: 255, blue: 255, alpha: 255}]});
                card.create_pango_layout = value => { const l = PangoCairo.create_layout(cr); l.set_text(value, -1); return l; };
                card._drawing.get_surface_size = () => [width, height]; card._drawing.get_context = () => cr;
                bounds = []; card._paint();
                assert(bounds.length === 3 && bounds.every(b => b.x >= 0 && b.y >= 0 &&
                    b.x + b.width <= width / scale && b.y + b.height <= height / scale), 'alarm time, suffix and label ink stay inside the card');
                card.destroy();
            }
        }
    }

    const fallbackRing = new Function('Gio', 'GLib', 'Main', 'MessageTray', 'global', 'themeSound',
        `${plain(read('lib/widgets/ringing.js'))}; return WidgetRing;`)(
        ringGio, glib, {messageTray: {add() {}}},
        {Source, Notification, Urgency: {CRITICAL: 2}, PrivacyScope: {SYSTEM: 0}}, globals, (_name, fallback) => fallback);
    const ring = new fallbackRing(new Actor(), () => {});
    ring.start('Timer finished', 'Test');
    assert(soundNames.at(-1) === 'complete', 'missing alarm sound falls back to complete');
    ring.destroy();
    assert(!timers.size && tokens.at(-1).is_cancelled(), 'fallback ring teardown removes its sole source and cancels playback');
    assert(!soundSettings.users.size, 'stopped rings release desktop sound settings');
    for (const [control, key] of [[soundSettings, 'event-sounds']]) {
        let changes = 0, snoozed = 0;
        const silent = new WidgetRing(new Actor(), () => changes++);
        const count = sounds, lookups = soundLookups.length;
        control.change(key, false);
        silent.start('Silent alarm', 'Test', () => snoozed++);
        assert(silent.active && changes === 1 && sounds === count && soundLookups.length === lookups &&
            notices.at(-1).actions.map(action => action.label).join() === 'Snooze,Stop',
        `${key}: silent ring still posts its banner and actions without a theme lookup`);
        now += 7000; fire(silent._repeat);
        assert(silent.active && sounds === count, `${key}: repeat stays visual and silent`);
        control.change(key, true);
        now += 7000; fire(silent._repeat);
        assert(sounds === count + 1, `${key}: repeat reads the key live`);
        const token = tokens.at(-1);
        control.change(key, false);
        assert(token.is_cancelled() && silent.active, `${key}: off cancels in-flight sound without stopping the ring`);
        now += 60000; fire(silent._repeat);
        assert(!silent.active && !timers.size && changes === 2 && !soundSettings.users.size,
            `${key}: silent ring keeps its 60-second auto-stop and cleans up settings signals`);
        silent.start('Silent alarm', 'Test', () => snoozed++);
        notices.at(-1).action('Snooze')();
        assert(snoozed === 1 && !silent.active && !timers.size, `${key}: silent Snooze still acts`);
        silent.start('Silent timer', 'Test');
        notices.at(-1).action('Stop')();
        assert(!silent.active && !timers.size, `${key}: silent Stop still acts`);
        control.change(key, true);
        silent.destroy();
    }
}


// Paint the real cards with Cairo/Pango and allocate their real child tree at
// every allowed span, including unequal desktop cell pitches and native scale 2.
// Check ink against controls and card outlines, not just the rectangular actor.
{
    let scale = 1, painted = [];
    const st = {Widget: Actor, DrawingArea: Actor, Button, Icon: Actor,
        ThemeContext: {get_for_stage: () => ({scale_factor: scale})}};
    const helpers = new Function('St', 'GObject', 'Pango', 'PangoCairo',
        `${plain(read('lib/widgets/clock.js'))}; return {ink, rounded, text};`)(st,
        {registerClass: klass => klass}, Pango, PangoCairo);
    const arc = new Function('St', 'GObject', `${plain(read('lib/widgets/clock.js'))}; return dateArc;`)(
        st, {registerClass: klass => klass});
    for (let seconds = 0; seconds < 60; seconds++) {
        const center = seconds * Math.PI / 30 + Math.PI;
        const glyphs = arc('Fri 13', center, 65, 17.6);
        const middle = (glyphs[2].rotation + glyphs[3].rotation) / 2;
        assert(Math.cos(middle) >= -1e-6, `${seconds}: date baseline stays upright on either half of the dial`);
        if (Math.cos(center) < -0.5)
            assert(glyphs.every((g, i) => !i || g.x > glyphs[i - 1].x), `${seconds}: lower arc reads left to right`);
    }
    const text = (...args) => {
        const bounds = helpers.text(...args);
        if (args[2])
            painted.push({value: args[2], ...bounds});
        return bounds;
    };
    const {ChronographWidget: Chronograph, chronographLayout: layout} = new Function('St', 'GObject', 'Atk', 'Gio',
        'GLib', 'Clutter', 'Pango', 'StopwatchState', 'TimerState', 'elapsedText', 'ink', 'rounded', 'text', 'global', 'WidgetRing',
        `${plain(read('lib/widgets/chronograph.js')).replaceAll('import.meta.url', JSON.stringify(root.resolve_relative_path('lib/widgets/chronograph.js').get_uri()))}; return {ChronographWidget, chronographLayout};`)(
        st, {registerClass: klass => klass}, {StateType: {HORIZONTAL: 0}}, Gio,
        {get_real_time: () => 1000000000}, {ActorBox: class {constructor(props) { Object.assign(this, props); }}},
        Pango, StopwatchState, TimerState, elapsedText, helpers.ink, helpers.rounded, text, {stage: {}},
        class { active = false; destroy() {} });
    const boundary = (b, radius) => {
        const r = Math.min(radius, b.width / 2, b.height / 2), points = [];
        for (let corner = 0; corner < 4; corner++) {
            const cx = b.x + (corner === 0 || corner === 3 ? b.width - r : r);
            const cy = b.y + (corner < 2 ? b.height - r : r);
            for (let i = 0; i <= 8; i++) {
                const angle = (corner + i / 8) * Math.PI / 2;
                points.push([cx + r * Math.cos(angle), cy + r * Math.sin(angle)]);
            }
        }
        return points;
    };
    const inside = (x, y, b, radius) => {
        const r = Math.min(radius, b.width / 2, b.height / 2);
        return Math.hypot(Math.max(b.x + r - x, x - (b.x + b.width - r), 0),
            Math.max(b.y + r - y, y - (b.y + b.height - r), 0)) <= r + 1e-7;
    };
    const overlap = (a, b, radius) => {
        const r = Math.min(radius, b.width / 2, b.height / 2);
        return Math.hypot(Math.max(a.x - (b.x + b.width - r), b.x + r - (a.x + a.width), 0),
            Math.max(a.y - (b.y + b.height - r), b.y + r - (a.y + a.height), 0)) < r - 1e-7;
    };
    const attach = (actor, cr) => {
        actor.get_theme_node = () => ({get_font: () => Pango.FontDescription.from_string('Montserrat 14'),
            lookup_color: role => {
                const rgb = {'-widget-face': [51, 45, 65], '-widget-surfaceContainer': [33, 31, 38],
                    '-widget-weatherFill': [51, 45, 65], '-widget-weatherText': [234, 221, 255],
                    '-widget-weatherSecondary': [147, 143, 153], '-widget-weatherForecast': [98, 91, 113]}[role] ?? [234, 221, 255];
                return [true, {red: rgb[0], green: rgb[1], blue: rgb[2], alpha: 255}];
            }});
        actor.create_pango_layout = value => {
            const pango = PangoCairo.create_layout(cr);
            pango.set_text(value, -1);
            return pango;
        };
    };
    let count = 0;
    const output = GLib.getenv('WIDGETS_TEST_OUT');
    const gallery = output ? new Cairo.ImageSurface(Cairo.Format.ARGB32, 1440, 1100) : null;
    const icons = gallery ? Object.fromEntries(['play', 'pause', 'reset', 'lap'].map(name => [name,
        Rsvg.Handle.new_from_file(root.resolve_relative_path(`icons/andromeda-${name}-symbolic.svg`).get_path())])) : {};
    for (const timer of [false, true]) {
        for (let w = 2; w <= (timer ? 4 : 3); w++) {
            for (let h = 2; h <= (timer ? 4 : 3); h++) {
                if (!timer && w !== h)
                    continue;
                for (scale of [1, 1.667, 2]) {
                    for (const spaced of [false, true]) {
                        const width = 80 + (w - 1) * (spaced ? 139.37 : 96);
                        const height = 80 + (h - 1) * (spaced ? 117.19 : 96);
                        for (const state of ['idle', 'running', 'paused']) {
                            const running = state === 'running';
                            const config = timer ? {state: {duration: 300000, remaining: state === 'paused' ? 240000 : 300000,
                                deadline: running ? 1300000 : null}} : {state: {elapsed: 123000, laps: [60000], startedAt: running ? 999000 : null}};
                            const actor = new Chronograph({kind: timer ? 'clock-timer' : 'clock-stopwatch', config});
                            const l = layout(timer, width, height, running, timer && state === 'idle');
                            if (timer && state === 'idle' && !(height - 36 < 150 && width >= 360)) {
                                const inset = Math.max(12 * l.factor, Math.min(width, height) * 0.06);
                                assert(l.digits.x === inset && l.digits.width === width - 2 * inset,
                                    'timer setup uses the full digit row above its bottom controls');
                            }
                            actor.set_allocation = () => {};
                            const record = child => {
                                child.allocate = box => { child.box = box; };
                                child.children.forEach(record);
                            };
                            actor.children.forEach(record);
                            actor.vfunc_allocate({get_width: () => width * scale, get_height: () => height * scale});
                            assert(Math.abs(actor._toggle.box.x1 / scale - l.x - l.toggle.x) < 1e-8 &&
                                Math.abs((actor._toggle.box.y2 - actor._toggle.box.y1) / scale * actor._toggle.scale_y - l.toggle.height) < 1e-8,
                            'child allocation and Cairo layout use the same units and source control size');
                            const controls = timer ? [l.toggle, l.reset, ...running ? [l.addMinute] : [],
                                ...state === 'idle' ? l.presets : []] : [l.toggle, l.toolbar];
                            const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, Math.ceil(width * scale), Math.ceil(height * scale));
                            const cr = new Cairo.Context(surface);
                            attach(actor, cr);
                            actor._drawing.get_surface_size = () => [width * scale, height * scale];
                            actor._drawing.get_context = () => cr;
                            painted = [];
                            actor._paint();
                            if (timer && state === 'idle') {
                                const entryCr = new Cairo.Context(new Cairo.ImageSurface(Cairo.Format.ARGB32,
                                    Math.ceil(width * scale), Math.ceil(height * scale)));
                                attach(actor, entryCr);
                                actor._entry = {editing: true, text: '00h 00m 00s'};
                                actor._drawing.get_context = () => entryCr;
                                const longUnits = helpers.text(entryCr, actor, '00h 00m 00s', 0, 0, 80 * l.factor, 'onSurface', Pango.Weight.LIGHT,
                                    {maxWidth: l.digits.width, maxHeight: l.digits.height});
                                painted = []; actor._paint();
                                const entry = painted[0];
                                assert(entry.width <= l.digits.width + 1e-6 && entry.height <= l.digits.height + 1e-6 &&
                                    entry.fontSize <= 80 * l.factor && entry.fontSize >= longUnits.fontSize,
                                `${w}x${h}/${scale}: compact unit labels preserve digit size within the timer row`);
                                assert(Math.abs(entry.width - l.digits.width) < 1e-6 ||
                                    Math.abs(entry.height - l.digits.height) < 1e-6 || entry.fontSize === 80 * l.factor,
                                'timer entry shrinks only until a digit-row bound fits');
                                if (entry.height < l.digits.height - 1e-6 && entry.fontSize < 80 * l.factor)
                                    assert(entry.fontSize > longUnits.fontSize * 1.15,
                                        'compact units leave visibly larger digits when the entry is limited by width');
                            }
                            for (const b of controls) {
                                assert(boundary(b, Math.min(b.width, b.height) / 2).every(([x, y]) => inside(x, y,
                                    {x: 0, y: 0, width: l.width, height: l.height}, l.radius)),
                                `${timer}/${w}x${h}/${scale}/${state}: full rounded control is inside its card`);
                                if (!timer)
                                    assert(boundary(b, Math.min(b.width, b.height) / 2).every(([x, y]) =>
                                        Math.hypot(x - l.radius, y - l.radius) <= l.radius - 8 + 1e-6),
                                    `${w}x${h}/${scale}/${state}: stopwatch controls leave at least 8px inside the dial edge`);
                            }
                            for (const b of painted) {
                                assert(boundary(b, 0).every(([x, y]) => inside(x, y,
                                    {x: 0, y: 0, width: l.width, height: l.height}, l.radius)),
                                `${timer}/${w}x${h}/${state}: ${b.value} ink stays inside the surface`);
                                assert(controls.every(control => !overlap(b, control, Math.min(control.width, control.height) / 2)),
                                    `${timer}/${w}x${h}/${state}: ${b.value} ink does not collide with controls`);
                            }
                            if (gallery && scale === 1.667 && !spaced &&
                                ((!timer && w === 2) || (timer && (w === 2 && h === 2 || w === 4 && h === 2 || w === 4 && h === 4)))) {
                                const out = new Cairo.Context(gallery);
                                const x = count % 3 * 480, y = Math.floor(count++ / 3) * 270;
                                const zoom = Math.min(440 / width, 250 / height);
                                out.translate(x + 10, y + 10); out.scale(zoom, zoom);
                                out.save(); out.scale(1 / scale, 1 / scale);
                                out.setSourceSurface(surface, 0, 0); out.paint();
                                out.restore(); out.translate(l.x, l.y);
                                // Cairo stand-ins for native St button backgrounds; icon
                                // artwork is the same SVG used by the real actor children.
                                const button = (b, label, primary = false) => {
                                    out.save(); out.translate(b.x, b.y);
                                    helpers.rounded(out, b.width, b.height, Math.min(b.width, b.height) / 2);
                                    out.setSourceRGB(...(primary ? [0.92, 0.87, 1] : [1, 0.85, 0.89])); out.fill();
                                    if (icons[label]) {
                                        icons[label].render_document(out, new Rsvg.Rectangle({x: (b.width - 24) / 2,
                                            y: (b.height - 24) / 2, width: 24, height: 24}));
                                    } else if (label) {
                                        const labelActor = {};
                                        attach(labelActor, out);
                                        labelActor.get_theme_node = () => ({get_font: () => Pango.FontDescription.from_string('Montserrat 12'),
                                            lookup_color: () => [true, {red: 60, green: 40, blue: 70, alpha: 255}]});
                                        helpers.text(out, labelActor, label, b.width / 2, b.height / 2, 12);
                                    }
                                    out.restore();
                                };
                                button(l.toggle, running ? 'pause' : 'play', true);
                                if (timer) {
                                    button(l.reset, 'reset');
                                    if (running)
                                        button(l.addMinute, '+1m');
                                    if (state === 'idle')
                                        l.presets.forEach((b, i) => button(b, `${[5, 10, 30, 45][i]}m`));
                                } else {
                                    button(l.toolbar, '');
                                    const icon = (b, name) => icons[name].render_document(out, new Rsvg.Rectangle({
                                        x: l.toolbar.x + b.x + (b.width - 24) / 2, y: l.toolbar.y + b.y + (b.height - 24) / 2,
                                        width: 24, height: 24}));
                                    icon(l.reset, 'reset');
                                    if (running)
                                        icon(l.lap, 'lap');
                                }
                                out.$dispose();
                            }
                            actor.destroy();
                        }
                    }
                }
            }
        }
    }
    if (gallery)
        gallery.writeToPNG(`${output}/widgets-card-ink.png`);

    const Weather = new Function('St', 'GObject', 'Pango', 'ink', 'rounded', 'text', 'timeFormat', 'global', 'Clutter',
        `${plain(read('lib/widgets/weather.js'))}; return WeatherWidget;`)(st,
        {registerClass: klass => klass}, Pango, helpers.ink, helpers.rounded, text, () => '%H:%M', {stage: {}},
        {ActorBox: class {constructor(props) { Object.assign(this, props); }}});
    const views = [
        [false, false, 176, 80, 'mini', 0, 0], [false, false, 182, 182, 'square', 0, 0],
        [false, false, 368, 176, 'medium', 4, 0], [false, false, 400, 328, 'large', 4, 3],
        [true, false, 182, 182, 'stadium', 0, 0], [true, false, 180, 60, 'freeform-mini', 0, 0],
        [true, false, 364, 182, 'pill', 0, 0],
        [false, true, 364, 180, 'medium', 3, 0], [true, true, 150, 150, 'stadium', 0, 0],
    ];
    const weatherGallery = output ? new Cairo.ImageSurface(Cairo.Format.ARGB32, 1440, 1100) : null;
    for (scale of [1, 1.667, 2]) {
        const actor = Object.create(Weather.prototype);
        actor.set_allocation = () => {};
        const measurement = new Cairo.Context(new Cairo.ImageSurface(Cairo.Format.ARGB32, 1, 1));
        attach(actor, measurement);
        const date = GLib.DateTime.new_local(2026, 11, 12, 12, 0, 0);
        actor._data = {temperature: '22°', high: '25°', low: '17°', location: 'Testville', condition: 'Sunny',
            hourly: Array.from({length: 4}, () => ({value: 22, date})),
            daily: Array.from({length: 3}, () => ({high: 25, low: 17, date}))};
        for (const [index, [freeform, preview, w, h, mode, hourly, daily]] of views.entries()) {
            actor._freeform = freeform; actor._preview = preview;
            // These source-composition cases stay at the default font scale; Rev 23 below covers span scaling.
            actor._spans = {w: freeform ? 2 : 4, h: 2};
            const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, Math.ceil(w * scale), Math.ceil(h * scale));
            const cr = new Cairo.Context(surface);
            actor._drawing = {get_surface_size: () => [w * scale, h * scale], get_context: () => cr,
                allocate(box) { this.box = box; }};
            actor._icons = Array.from({length: 8}, () => ({allocate(box) { this.box = box; }}));
            actor.vfunc_allocate({get_width: () => w * scale, get_height: () => h * scale});
            const layout = actor._layout(w * scale, h * scale);
            painted = [];
            actor._paint();
            assert(layout.mode === mode && actor._paintedForecast.hourly === hourly && actor._paintedForecast.daily === daily,
                `${scale}/${w}x${h}: ${mode}/${preview} selects its source layout`);
            const ranges = freeform ? mode === 'pill' ? 1 : 0 : 1 + daily;
            assert(painted.filter(b => b.value === 'Thu').length === daily &&
                painted.filter(b => b.value === '25°').length === ranges &&
                painted.filter(b => b.value === '17°').length === ranges,
            'only the source views with a range paint high/low; large also paints each weekday');
            assert(layout.icons.every(([x, y, iw, ih], i) => {
                const box = actor._icons[i].box;
                return x >= 0 && y >= 0 && x + iw <= w && y + ih <= h &&
                    Math.abs(box.x1 - x * scale) < 1e-6 && Math.abs(box.y2 - (y + ih) * scale) < 1e-6;
            }), `${mode}/${scale}: allocated icons agree with painted layout and remain inside the widget`);
            assert(actor._inkBounds.every(b => b.x >= 0 && b.y >= 0 && b.x + b.width <= w && b.y + b.height <= h),
                `${mode}/${scale}: Pango ink stays inside the card`);
            if (!freeform && mode !== 'mini') {
                const location = layout.labels.find(label => label.value === 'Testville');
                assert(location.size === (preview ? 14 : 16) && location.ellipsize &&
                    Math.abs(location.x + actor._measure('Testville', location.size) / 2 -
                        (layout.group.x + layout.group.width - 16)) < 1e-6,
                'location uses the live/preview size, end alignment and ellipsis');
                assert(layout.labels.some(label => label.value === 'Sunny') === (mode !== 'square'),
                    'square omits condition; medium and large include it below the location');
                const high = layout.labels.findLast(label => label.value === '25°');
                const low = layout.labels.findLast(label => label.value === '17°');
                assert(Math.abs(low.x - actor._measure('17°', low.size) / 2 -
                    (high.x + actor._measure('25°', high.size) / 2) - 8) < 1e-6,
                'current high/low have an 8 dp gap rather than percentage anchors');
            }
            if (hourly) {
                const temperatures = layout.labels.filter(label => label.role === 'weatherSecondary' && label.value === '22°');
                assert(temperatures.length === hourly && temperatures.every(label => label.size === (preview ? 16 : 18)) &&
                    layout.labels.filter(label => label.value === '12').every(label => label.size === (preview ? 12 : 14)),
                'live hourly typography is 18/14; picker is 16/12');
                assert(layout.icons.slice(1, hourly + 1).every(rect => rect[2] === 30 && rect[3] === 30),
                    'hourly icons retain the source 30 dp size');
            }
            if (daily) {
                const first = layout.icons[5], second = layout.icons[6];
                assert(layout.panel[0] === layout.group.x + 16 && Math.abs(layout.panel[2] - (layout.group.width - 32)) < 1e-6 &&
                    Math.abs(second[1] - first[1] - 35) < 1e-6 &&
                    Math.abs(first[0] - (layout.group.x + 28 + (layout.group.width - 86) * 9 / 13)) < 1e-6,
                'daily panel uses 16 dp outer / 12 dp inner insets, 5 dp row gaps and 9:2:2 weights');
            }
            if (freeform && mode === 'stadium') {
                const rect = layout.icons[0], side = Math.min(w, h);
                assert(Math.abs(rect[0] + rect[2] / 2 - w / 2) < 1e-6 &&
                    rect[2] <= side * 0.28 && layout.labels[0].maxWidth <= side * 0.58,
                'stadium live/preview content is centered inside the inscribed area');
            }
            if (weatherGallery && scale === 1) {
                const out = new Cairo.Context(weatherGallery);
                const x = index % 3 * 480, y = Math.floor(index / 3) * 370;
                out.setSourceSurface(surface, x, y); out.paint();
                for (const [i, [ix, iy, iw, ih]] of layout.icons.entries()) {
                    if (!iw || !ih) continue;
                    const name = ['clear', 'few-clouds', 'overcast', 'showers', 'storm', 'snow', 'fog', 'clear'][i];
                    const svg = Rsvg.Handle.new_from_file(root.resolve_relative_path(`icons/weather/weather-${name}.svg`).get_path());
                    svg.render_document(out, new Rsvg.Rectangle({x: x + ix, y: y + iy, width: iw, height: ih}));
                }
                out.$dispose();
            }
        }
        actor._freeform = actor._preview = false;
        assert(!actor._layout(0, 0).labels.length && actor._layout(0, 0).icons.every(rect => rect.every(value => value === 0)),
            'empty initial allocation skips text measurement and leaves all icons empty');
        actor._data.attribution = 'Weather from a real provider';
        for (const [w, h, mode] of [[290, 160, 'mini'], [290, 180, 'medium'], [290, 280, 'medium'], [290, 290, 'large']]) {
            const layout = actor._layout(w * scale, h * scale);
            const footer = layout.labels.find(label => label.value === actor._data.attribution);
            assert(layout.mode === mode && !!footer === (mode !== 'mini') && (!footer || footer.size === 10),
                `${mode}/${h}: source attribution has its own bottom row only when the composition fits`);
            const current = layout.labels.find(label => label.value === '22°' && label.weight === Pango.Weight.MEDIUM);
            assert(mode === 'mini' || current.y - current.size * 0.6 >= 46,
                `${mode}/${h}: attribution and daily panel leave current temperature clear of the header icon`);
        }
        delete actor._data.attribution;
        // Long provider strings must ellipsize, while temperatures stay numeric.
        actor._freeform = actor._preview = false;
        actor._data.location = 'A very long city name that must stay on one line';
        actor._data.condition = 'Thunderstorms with heavy rain and hail';
        actor._data.temperature = '-105°';
        const long = actor._layout(290 * scale, 180 * scale);
        assert(long.labels.filter(label => label.ellipsize).length === 2 &&
            long.labels.find(label => label.value === '-105°').ellipsize === false,
        'only city and condition ellipsize; long signed temperatures scale to fit without losing their value');
        measurement.$dispose();
    }
    if (weatherGallery)
        weatherGallery.writeToPNG(`${output}/widgets-weather-audit.png`);
}

// All weather SVGs use one filled, colored canvas and render at the source icon sizes.
for (const file of root.resolve_relative_path('icons/weather').enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null)) {
    const path = `icons/weather/${file.get_name()}`, svg = read(path);
    assert(svg.includes('viewBox="0 0 48 48"') && !/stroke=|<filter/.test(svg), `${path}: filled original artwork without outlines or blur`);
    const handle = Rsvg.Handle.new_from_file(root.resolve_relative_path(path).get_path());
    for (const size of [30, 32, 60]) {
        const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, size, size), cr = new Cairo.Context(surface);
        assert(handle.render_document(cr, new Rsvg.Rectangle({x: 0, y: 0, width: size, height: size})), `${path}: renders at ${size} dp`);
        cr.$dispose();
    }
}

// Rev 30: one original action set with identical rounded 8x8 plus geometry.
{
    let plus;
    for (const name of ['event', 'task', 'document']) {
        const path = `icons/andromeda-${name}-new-symbolic.svg`, svg = read(path);
        const d = svg.match(/id="plus"[^>]*d="([^"]+)"/u)?.[1];
        assert(d && (!plus || plus === d) && svg.includes('viewBox="0 0 24 24"') &&
            !/stroke=|<filter/u.test(svg) && (svg.match(/fill="#bebebe"/gu) ?? []).length === 2,
        `${name}: recolorable filled outline and identical plus without theme fallback`);
        plus = d;
        const handle = Rsvg.Handle.new_from_file(root.resolve_relative_path(path).get_path());
        const [valid, ink] = handle.get_geometry_for_layer('#plus', new Rsvg.Rectangle({x: 0, y: 0, width: 24, height: 24}));
        assert(valid && ink.x === 14 && ink.y === 14 && ink.width === 8 && ink.height === 8, `${name}: plus is 8x8 centered at 18,18`);
        for (const scale of [1, 1.667]) {
            const size = Math.ceil(24 * scale), surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, size, size), cr = new Cairo.Context(surface);
            assert(handle.render_document(cr, new Rsvg.Rectangle({x: 0, y: 0, width: 24 * scale, height: 24 * scale})),
                `${name}: action glyph renders at scale ${scale}`);
            cr.$dispose();
        }
    }
}

// Rev 25: the replay artwork renders as a centered, filled symbolic glyph at
// native and enlarged control sizes, without relying on an icon theme.
{
    const handle = Rsvg.Handle.new_from_file(root.resolve_relative_path('icons/andromeda-reset-symbolic.svg').get_path());
    const [ok, ink] = handle.get_geometry_for_layer(null, new Rsvg.Rectangle({x: 0, y: 0, width: 24, height: 24}));
    assert(ok && ink.width >= 14 && ink.height >= 14 && ink.x >= 0 && ink.y >= 0 &&
        ink.x + ink.width <= 24 && ink.y + ink.height <= 24 &&
        Math.abs(ink.x + ink.width / 2 - 12) <= 1 && Math.abs(ink.y + ink.height / 2 - 12) <= 1,
    'Reset has centered optical bounds inside its 24dp icon canvas');
    for (const size of [24, 40, 48]) {
        const viewport = new Rsvg.Rectangle({x: 0, y: 0, width: size, height: size});
        const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, size, size), cr = new Cairo.Context(surface);
        assert(handle.render_document(cr, viewport), `Reset renders at ${size} dp`);
        cr.$dispose();
    }
}

// St.Icon's centered natural-size texture must scale with its owned wrapper.
{
    const Icon = new Function('St', 'GObject', 'Clutter', 'global',
        `${plain(read('lib/widgets/weather.js'))}; return WeatherIcon;`)(
        {Widget: Actor, ThemeContext: {get_for_stage: () => ({scale_factor: 2})}},
        {registerClass: klass => klass}, {ActorBox: class {constructor(props) { Object.assign(this, props); }}}, {stage: {}});
    const actor = Object.create(Icon.prototype);
    actor._size = 60;
    actor.set_allocation = () => {};
    actor._icon = {allocate(box) { this.box = box; }, set_scale(x, y) { this.scale = [x, y]; }};
    actor.gicon = 'test-icon';
    for (const size of [0, 32, 60, 120]) {
        actor.vfunc_allocate({get_width: () => size * 2, get_height: () => size * 2});
        assert(actor._icon.gicon === 'test-icon' && actor._icon.box.x2 === 120 &&
            actor._icon.scale.every(value => value === size / 60),
        `${size}: icon texture scales to its drawing box at native scale 2 without restyling`);
    }
}

// Weather provider adaptation: do not invent high/low or forecast entries.
{
    const localizedCondition = new Function('St', 'GObject', 'GLib',
        `${plain(read('lib/widgets/weather.js'))}; return weatherCondition;`)(
        {Widget: Actor}, {registerClass: klass => klass}, {dpgettext2(domain, context, value) {
            assert(domain === 'libgweather-4.0' && context === 'sky conditions' && value === 'Unknown',
                'unknown label uses GWeather\'s gettext domain and context');
            return 'Inconnues';
        }});
    assert(localizedCondition({get_conditions: () => 'Inconnues', get_sky: () => 'Clair'}) === 'Clair',
        'localized Unknown falls back to the sky summary');
    const data = new Function('St', 'GObject', 'GLib', 'GWeather', 'Pango',
        `${plain(read('lib/widgets/weather.js'))}; return weatherData;`)(
        {Widget: Actor}, {registerClass: klass => klass}, GLib, {TemperatureUnit: {DEFAULT: 0}}, Pango);
    const now = GLib.DateTime.new_local(2026, 11, 11, 12, 0, 0), t = now.to_unix();
    const info = (value, timestamp) => ({is_valid: () => true, get_value_temp: () => [true, value],
        get_value_temp_max: () => [false, 0], get_value_temp_min: () => [false, 0],
        get_value_update: () => [true, timestamp], get_location: () => ({get_city_name: () => 'Here'}),
        get_conditions: () => '-', get_sky: () => 'Clear', get_forecast_list: () => []});
    const current = info(0, t);
    for (const condition of ['Unknown', '', ' ', '-']) {
        current.get_conditions = () => condition;
        assert(data(current, now).condition === 'Clear', `${JSON.stringify(condition)} condition falls back to sky`);
    }
    current.get_sky = () => 'Unknown';
    assert(data(current, now).condition === '', 'unknown conditions and sky omit the summary instead of drawing Unknown');
    current.get_conditions = () => 'Light rain';
    assert(data(current, now).condition === 'Light rain', 'real condition takes precedence over sky');
    current.get_conditions = () => '-'; current.get_sky = () => 'Clear';
    let result = data(current, now);
    assert(result.temperature === '0°' && result.high === '–' && result.low === '–' && !result.hourly.length,
        'zero temperature is valid; missing forecasts do not invent a range');
    current.get_forecast_list = () => [info(-5, t - 3600), info(0, t + 300), info(1, t + 600),
        info(2, t + 3900), info(3, t + 7500), info(4, t + 11100),
        info(10, t + 86400), info(18, t + 90000), info(NaN, t + 93600)].reverse();
    result = data(current, now);
    assert(result.condition === 'Clear' && result.location === 'Here' && result.high === '4°' && result.low === '-5°',
        'condition fallback and high/low use the correct local day');
    assert(result.hourly.map(entry => entry.value).join() === '0,2,3,4' && result.daily.length === 1 &&
        result.daily[0].high === 18 && result.daily[0].low === 10,
    'sort and sample four future hours, aggregate future daily high/low, discard invalid data');
    current.get_attribution = () => 'Weather from <a href="https://example.test">A &amp; B</a>';
    assert(data(current, now).attribution === 'Weather from A & B', 'provider footer uses actual GWeather attribution with markup removed');
    const liveClient = {available: true, hasLocation: true, info: current};
    const preview = weatherModel.previewWeather(liveClient, true, now);
    assert(!preview.sample && preview.temperature === '0°' && !preview.attribution &&
        weatherModel.previewWeather(liveClient, false, now).attribution === 'Weather from A & B',
    'previews prefer real readings but omit attribution, while desktop attribution stays intact');
    current.get_value_temp_max = () => [true, 7]; current.get_value_temp_min = () => [true, -8];
    assert(data(current, now).high === '7°' && data(current, now).low === '-8°', 'valid provider ranges take precedence over sampled ranges');
    current.get_location = () => ({get_city_name: () => 'Tokyo', get_timezone_str: () => 'Asia/Tokyo'});
    const utc = GLib.DateTime.new_from_iso8601('2026-11-11T23:00:00Z', null);
    const overnight = info(8, utc.add_hours(16).to_unix());
    const noon = info(19, utc.add_hours(28).to_unix());
    const invalid = {...info(99, utc.add_hours(29).to_unix()), is_valid: () => false};
    current.get_forecast_list = () => [overnight, noon, invalid];
    result = data(current, utc);
    assert(result.daily.length === 1 && result.daily[0].date.format('%F') === '2026-11-13' &&
        result.daily[0].date.get_hour() === 12 && result.daily[0].info === noon &&
        result.daily[0].low === 8 && result.daily[0].high === 19,
    'days use the selected city time zone, prefer a sample nearest noon for the icon and discard invalid forecasts');
    assert(result.hourly.map(entry => entry.date.get_hour()).join() === '0,12',
        'hour labels use real forecast timestamps in the chosen city, without inventing intervening hours');
    assert(data({is_valid: () => false}, now) === null, 'unavailable weather preserves its empty state');
}

// Rev 9: migrate real small JSON stores, including the no-widget Quick note path.
{
    const directory = Gio.File.new_for_path(GLib.dir_make_tmp('andromeda-widget-notes-XXXXXX'));
    const file = directory.get_child('desktop.json');
    const legacy = {version: 1, items: [
        {id: 'battery-old', type: 'widget', kind: 'battery', col: 3, row: 2, w: 2, h: 2, config: {extra: true}},
        {id: 'note-old', type: 'widget', kind: 'note', col: 0, row: 0, w: 2, h: 1, config: {text: 'Original\nSecond line', extra: 7}},
        {id: 'note-extra', type: 'widget', kind: 'note', col: 5, row: 0, w: 2, h: 2, config: {text: 'Independent'}},
    ]};
    file.replace_contents(JSON.stringify(legacy), null, false, Gio.FileCreateFlags.NONE, null);
    const store = new DesktopStore(file);
    await store.load();
    const [battery, first, second] = store.items;
    assert(battery.config.presentation === 'rows' && battery.config.extra && battery.w === 2 && battery.h === 2 &&
        battery.col === 3 && battery.row === 2, 'ring migration retains its span, position and other config');
    assert(first.h === 2 && first.config.extra === 7 && store.noteText(first) === 'Original\nSecond line' &&
        first.config.noteId !== second.config.noteId, 'old note text migrates to independent records with other config intact');
    assert(!migrateWidgetItems(store.items), 'widget migration is idempotent');
    let notifications = 0;
    const unwatch = store.watchNotes(() => notifications++);
    store.updateNoteForItem({text: 'From Quick Settings'});
    assert(first.config.text === 'From Quick Settings' && store.noteText(second) === 'Independent' && notifications === 1,
        'Quick note still edits the first pinned note, without rebuilding the host or touching extra notes');
    const list = store.createNote(true);
    store.updateNote(list.id, {title: 'Shopping', text: 'Apples\n☑ Bread'});
    const [apple, bread] = list.checklist;
    assert(apple.text === 'Apples' && !apple.checked && bread.checked && store.notes.text(list.id) === '☐ Apples\n☑ Bread',
        'checklist parses text and serializes its real completion state');
    store.toggleNoteItem(list.id, apple.id);
    store.pinNote(first, list.id);
    assert(store.noteText() === '☑ Apples\n☑ Bread' && first.config.text === store.noteText(),
        'pinning a checklist updates the linked Quick note and config.text mirror');
    store.updateNoteForItem({text: 'Apples\nBread\nMilk'});
    assert(list.checklist[0].id === apple.id && list.checklist[0].checked && list.checklist[1].id === bread.id &&
        !list.checklist[2].checked, 'plain Quick note edits retain matching checklist ids and checks');
    store.updateNote(list.id, {isChecklist: false});
    assert(list.checklist === null && list.text === 'Apples\nBread\nMilk', 'converting a checklist preserves its content');
    store.items = [];
    store.changed();
    assert(store.noteText() === list.text, 'removing the last pinned widget keeps its Quick note record');
    const next = {id: 'new-widget', type: 'widget', kind: 'note', config: {pinned: true, locked: true}};
    store.items.push(next);
    store.changed();
    assert(next.config.noteId === list.id && store.noteText(next) === list.text, 'a new first widget adopts the retained Quick note');
    store.flush();
    const before = JSON.stringify(store.notes.notes);
    const restored = new DesktopStore(file);
    await restored.load();
    assert(JSON.stringify(restored.notes.notes) === before && restored.items[0].config.noteId === list.id &&
        restored.noteText() === list.text && restored.items[0].config.pinned && restored.items[0].config.locked,
        'ids, titles, bodies, lists, pin/lock and the Quick note link round trip without duplicate migration');
    restored.deleteNote(list.id);
    assert(!restored.notes.get(list.id) && restored.items[0].config.noteId !== list.id,
        'deleting a record repairs pinned and Quick note references');
    restored.flush(); store.flush(); unwatch();
    file.delete(null); directory.delete(null);
    const model = new NotesModel([{id: 'one', text: 'A'}, {id: 'one', text: 'B'}, null, {text: 'No id'}]);
    assert(model.notes.length === 1 && model.text('one') === 'A' && !model.remove('missing'),
        'malformed and duplicate records cannot overwrite an existing note');
}

// Real Notes view construction: live data, read-only previews, capture actions,
// checklist focus stability and ownership of dialogs/subscriptions.
{
    class Box extends Scrollable {
        _init(props) { super._init(props); this.layout_manager = {}; }
    }
    class NoteButton extends Button {
        _init(props) { super._init(props); if (props.label !== undefined) this.add_child(new Actor({text: props.label})); }
        get child() { return this.children[0]; }
        set child(_actor) {}
    }
    const followInk = new Function(`${plain(read('lib/widgets/note.js')).match(/function followInk\([\s\S]*?\n\}/)[0]}; return followInk;`)();
    class InkLabel extends Actor {
        get_theme_node() { return {get_foreground_color: () => this.ink}; }
    }
    let titleFocus = null;
    const titleStage = {set_key_focus(actor) {
        const previous = titleFocus; titleFocus = actor; previous?.emit('key-focus-out');
    }};
    class TitleEntry extends Actor {
        _init(props) {
            super._init(props);
            this.hint = new Actor({text: props.hint_text});
            const text = this.clutter_text = new Actor({editable: false});
            text.has_key_focus = () => titleFocus === text;
            text.grab_key_focus = () => { titleStage.set_key_focus(text); text.emit('key-focus-in'); };
            text.set_selection = () => {};
            this.add_child(text);
        }
        get_hint_actor() { return this.hint; }
        set text(value) {
            assert(!this.clutter_text?.editable || titleFocus === this.clutter_text, 'title changes require input-method focus');
            this._text = value;
        }
        get text() { return this._text ?? ''; }
    }
    class Body extends Box {
        _init(context) { super._init({}); this.entry = new Actor(); this.add_child(this.entry); this.setText(context.config?.text ?? ''); }
        setText(text) { this.entry.text = text; }
        setConfig(config) { this.setText(config.text); }
        beginEditing() { this.edits = (this.edits ?? 0) + 1; }
        endEditing() {}
    }
    class Dialog extends Actor {
        _init(props) { super._init(props); this.contentLayout = new Box({}); this.add_child(this.contentLayout); }
        setButtons(buttons) { this.buttons = buttons; }
        setInitialKeyFocus(actor) { this.focus = actor; }
        open() { this.opened = true; }
        close() { this.destroy(); }
    }
    let clipboardRequests = 0;
    const addedNotes = [];
    const host = {_actors: new Map(), addWidget: (definition, config) => {
        addedNotes.push({kind: definition.kind, ...config});
        store.items.push({id: `added-${addedNotes.length}`, type: 'widget', kind: definition.kind, config: {...config}});
        return true;
    }};
    let noteScale = 1.667;
    const Notes = new Function('St', 'GObject', 'Clutter', 'Gio', 'GLib', 'Atk', 'Pango', 'Main', 'ModalDialog', 'NoteWidget', 'followInk', 'fadeNoteScroll', 'global', 'noteSurface', 'noteAttributes',
        'checklistItemState', 'checklistPatch',
        'desktopHost', 'widgetDefinition',
        `${shellStyleBindings}\n${plain(read('lib/widgets/noteViews.js')).replaceAll('import.meta.url', JSON.stringify(root.resolve_relative_path('lib/widgets/noteViews.js').get_uri()))}; return NotesWidget;`)(
        {Widget: Actor, BoxLayout: Box, Label: InkLabel, Button: NoteButton, Entry: TitleEntry, Icon: Actor, ScrollView,
            PolicyType: {NEVER: 0, AUTOMATIC: 1}, ClipboardType: {CLIPBOARD: 0},
            Clipboard: {get_default: () => ({get_text(_type, callback) { clipboardRequests++; callback(null, 'Clipboard note'); }})},
            Settings: {get: () => ({connectObject() {}, disconnectObject() {}})},
            ThemeContext: {get_for_stage: () => ({scale_factor: noteScale})}},
        actorGObject, {Orientation: {VERTICAL: 1, HORIZONTAL: 0}, ActorAlign: {START: 0, END: 1, CENTER: 2, FILL: 3}, BinLayout: class {},
            ActorBox: class { constructor(props) { Object.assign(this, props); } }, KEY_Escape: 27, EVENT_STOP: true, EVENT_PROPAGATE: false},
        Gio, GLib, {StateType: {HORIZONTAL: 0}}, Pango, {sessionMode: new Signals(), getStyleVariant: () => 'light', layoutManager: {primaryMonitor: {width: 2560, height: 1600}}},
        {ModalDialog: Dialog}, Body, followInk, fadeNoteScroll, {stage: titleStage}, noteSurface, noteAttributes,
        notesFormatting.checklistItemState, notesFormatting.checklistPatch, () => host, () => ({kind: 'note'}));
    const store = new DesktopStore(noteStores.get_child('notes-view.json'));
    const note = store.createNote(true);
    const noteTitle = 'A\r\n list';
    store.updateNote(note.id, {title: noteTitle, text: 'First\nSecond'});
    const item = {id: 'pin', type: 'widget', kind: 'note', config: {noteId: note.id}};
    store.items.push(item); store.changed();
    const single = new Notes({kind: 'note', noteStore: store, noteItem: item});
    const collection = new Notes({kind: 'note-collection', noteStore: store});
    const capture = new Notes({kind: 'note-capture', noteStore: store});
    single.set_allocation = () => {};
    for (const child of [single._header, single._body, single._checkScroll])
        child.allocate = box => { child.box = box; };
    for (const scale of [1, 1.667, 2]) {
        noteScale = scale;
        single.get_theme_node = () => ({get_length: () => 8 * scale, get_content_box: () => ({
            x1: 12 * scale, y1: 12 * scale, x2: 164 * scale, y2: 164 * scale, get_width: () => 152 * scale, get_height: () => 152 * scale})});
        single._header.get_preferred_height = () => [28 * scale, 28 * scale];
        for (const checklist of [false, true]) {
            single._body.visible = !checklist;
            single._checkScroll.visible = checklist;
            single.vfunc_allocate({});
            const body = (checklist ? single._checkScroll : single._body).box;
            assert(Math.abs(body.x1 / scale - 12) < 1e-6 && Math.abs(body.x2 / scale - 164) < 1e-6 &&
                Math.abs(body.y1 / scale - 48) < 1e-6 && Math.abs(body.y2 / scale - 164) < 1e-6,
            `compact note/${scale}/${checklist}: editor fills the 152x116 content area below its header`);
        }
    }
    assert(single._title.text === 'A list' && single._checkButtons.length === 2 && !single._body.visible &&
        collection._list.children.length === 1 && capture._buttons.length === 5, 'three real Notes view trees render local title/checklist/collection/toolbar data');
    assert(collection._list.children[0].child.children[0].text === single._title.text && store.notes.get(note.id).title === noteTitle,
        'the single note and collection row flatten their titles while preserving the note title');
    // Rev 24.12: the full-size actions retain equal circles and optical sizes.
    // Rev 27 below exercises the bounded column and its compact overflow.
    {
        const toolbar = collection._toolbar;
        const css = read('stylesheet.css');
        const rule = css.match(/\.andromeda-widget-note-action \{([^}]+)\}/)[1];
        const size = property => Number(rule.match(new RegExp(`(?:^|; )${property}: (\\d+)px`))[1]);
        const width = size('width'), height = size('height');
        const gap = Number(css.match(/\.andromeda-widget-capture \{ spacing: (\d+)px/)[1]);
        assert(!(toolbar instanceof ScrollView) && !toolbar.x_expand && toolbar.y_align === 0 && !toolbar.y_expand,
            'collection actions use a bounded column without a competing scrollbar');
        for (const scale of [1, 1.667, 2]) {
            for (const available of [152, 248, 728]) {
                const natural = (5 * height + 4 * gap) * scale;
                const surplus = Math.max(0, available * scale - natural);
                const expanding = collection._sideButtons.filter(button => button.y_expand).length;
                const boxes = collection._sideButtons.map((button, i) => ({width: width * scale,
                    height: height * scale + (button.y_expand ? surplus / expanding : 0), y: i * (height + gap) * scale}));
                assert(boxes.every((box, i) => box.width === 40 * scale && box.height === 40 * scale &&
                    Math.abs(box.y - i * 48 * scale) < 1e-6) &&
                    collection._sideButtons.every(button => !button.x_expand && button.child.icon_size === 20),
                `${available}/${scale}: five equal circles and glyphs stay packed with 8dp gaps`);
            }
        }
        assert(toolbar.children[4].child.gicon.get_file().get_basename() === 'andromeda-quick-note-symbolic.svg',
            'Quick note uses the unpadded note glyph, rather than the small picker category badge');
        const excerpt = collection._list.children[0].child.children[1];
        excerpt.ink = '#cac4d0'; excerpt.emit('style-changed');
        assert(excerpt.clutter_text.color === '#cac4d0', 'excerpt copies its resolved foreground to ClutterText on restyle');
        store.updateNote(note.id, {color: 'fog'});
        const colored = collection._list.children[0].child.children[1];
        assert(colored.style === 'color: inherit;', 'custom excerpts inherit their note row ink over the default dynamic ink');
        colored.ink = '#202124'; colored.emit('style-changed');
        assert(colored.clutter_text.color === '#202124', 'custom row foreground also reaches the actual excerpt text');
        store.updateNote(note.id, {color: 'default'});
    }
    // Rev 24: collection excerpts use one naturally packed multiline label.
    {
        const row = collection._list.children[0], content = row.child;
        assert(!row.y_expand && !content.y_expand && content.children[1].text === '☐ First\n☐ Second',
            'collection checklist excerpts keep natural height under their title');
        for (const scale of [1, 1.667, 2]) {
            const layout = Pango.Layout.new(PangoCairo.FontMap.get_default().create_context());
            const font = Pango.FontDescription.from_string('Montserrat');
            font.set_absolute_size(14 * scale * Pango.SCALE); layout.set_font_description(font);
            layout.set_text(content.children[1].text, -1);
            assert(layout.get_line_count() === 2 && layout.get_pixel_size()[1] < 48 * scale,
                'collection checklist lines remain adjacent at every device scale');
        }
    }
    const checkbox = single._checkButtons[0];
    checkbox.emit('clicked', 1);
    assert(note.checklist[0].checked && single._checkButtons[0] === checkbox && checkbox.child.text.startsWith('☑'),
        'checkbox toggles persist without replacing the focused button');
    const preview = new Notes({kind: 'note', noteStore: store, noteItem: item, preview: true});
    const count = store.notes.notes.length;
    preview._checkButtons[0].emit('clicked', 1); preview._buttons[0].emit('clicked', 1);
    const previewCapture = new Notes({kind: 'note-capture', noteStore: store, preview: true});
    for (const button of previewCapture._buttons) button.emit('clicked', 1);
    assert(note.checklist[0].checked && store.notes.notes.length === count && !preview._dialogs.size && !clipboardRequests && !addedNotes.length &&
        !preview._checkButtons[0].reactive && !previewCapture._buttons[0].can_focus,
    'live previews cannot toggle, create, open a dialog or read the clipboard');
    capture._buttons[1].emit('clicked', 1);
    assert(store.notes.notes.length === count + 1 && Array.isArray(store.notes.notes.at(-1).checklist) && !capture._dialogs.size &&
        addedNotes.length === 1 && addedNotes[0].kind === 'note' && addedNotes[0].noteId === store.notes.notes.at(-1).id,
    'New checklist creates a local record and puts it on the desktop as a note widget (no editor dialog)');
    collection._list.children[0].emit('clicked', 1);
    assert(addedNotes.length === 1, 'opening a note that already has a desktop widget edits that widget instead of adding one');
    host._actors.set(item, {_content: single});
    item.config.locked = true; store.changed();
    single._body.edits = 0;
    single._checkButtons[0].emit('clicked', 1);
    collection._list.children[0].emit('clicked', 1); single.beginEditing(); single.beginRenaming();
    assert(single._lock.visible && !single._body.edits && !single._renaming && !single._checkButtons[0].reactive &&
        note.checklist[0].checked && !single._chooseButton.can_focus,
    'locked header shows a glyph and blocks editNote, beginEditing, checklist edits, note chooser and rename');
    item.config.locked = false; store.changed();
    single.beginRenaming();
    const title = single._titleEntry, titleText = title.clutter_text;
    assert(title.get_hint_actor().clutter_text.ellipsize === Pango.EllipsizeMode.END &&
        titleText.ellipsize === Pango.EllipsizeMode.END, 'note title entry and hint use end ellipsization');
    assert(title.visible && titleText.editable && titleFocus === titleText && !single._chooseButton.visible,
        'Rename overlays the title and becomes editable only with input focus');
    title.text = 'Renamed'; titleText.emit('activate');
    assert(note.title === 'Renamed' && !title.visible && !titleText.editable && !titleFocus,
        'Enter persists the title and releases IM focus');
    single.beginRenaming(); title.text = 'Cancelled';
    titleText.emit('key-press-event', {get_key_symbol: () => 27});
    assert(note.title === 'Renamed' && !single._renaming, 'Escape cancels inline title edits');
    single.beginRenaming(); title.text = '  '; titleStage.set_key_focus(null);
    assert(note.title === '' && single._title.text === 'Note', 'focus-out commits an empty title with the Note fallback');
    single.beginRenaming(); title.text = 'Must not save'; item.config.locked = true; store.changed();
    assert(note.title === '' && !single._renaming && !titleFocus, 'locking cancels an active rename');
    capture.destroy();
    previewCapture.destroy(); preview.destroy(); collection.destroy(); single.destroy(); store.flush();
    assert(!store._noteListeners.size && !store._timeout, 'destroying Notes views releases every store observer and save debounce');
}

// Civil month arithmetic and event boundaries, including leap years and DST.
{
    const leap = monthCells(new Date(2024, 1, 10), 1);
    assert(leap.length === 42 && leap[0].getDay() === 1 && leap.filter(date => date.getMonth() === 1).length === 29,
        'month grid has six complete locale-ordered weeks including leap day');
    assert(monthCells(new Date(2026, 10, 1), 0)[0].getDate() === 1, 'Sunday-start months have no spurious leading week');
    const start = dayStart(new Date(2026, 2, 8, 16));
    assert(addDays(start, 1).getHours() === 0 && addDays(start, 1).getDate() === 9 && sameDay(start, new Date(2026, 2, 8, 3)),
        'civil day addition retains midnight across DST');
    const events = [{summary: 'All day', allDay: true, date: start, end: addDays(start, 1)},
        {summary: 'Ends at midnight', date: addDays(start, -1), end: start},
        {summary: 'Spans midnight', date: new Date(2026, 2, 8, 23), end: new Date(2026, 2, 9, 2)}];
    assert(eventsOnDay(events, start).map(event => event.summary).join() === 'All day,Spans midnight' &&
        eventsOnDay(events, addDays(start, 1)).map(event => event.summary).join() === 'Spans midnight',
        'exclusive end dates put all-day and multi-day dots on the correct days');
}

// Real Battery and Calendar actors: mapped-only subscriptions, shared EDS
// ranges, native child allocation, and actual Pango ink at all allowed spans.
{
    let scale = 1;
    class BatteryIcon extends Actor {
        get_style() { return this.style; }
        set_style(style) {
            this.styleChanges = (this.styleChanges ?? 0) + 1;
            super.set_style(style);
        }
    }
    const st = {Widget: Actor, BoxLayout: Scrollable, DrawingArea: Actor, Label: Actor, Icon: BatteryIcon, Button, ScrollView,
        PolicyType: {NEVER: 0, AUTOMATIC: 1}, ThemeContext: {get_for_stage: () => ({scale_factor: scale})}};
    const clutter = {Orientation: {VERTICAL: 1}, ActorBox: class {constructor(props) {Object.assign(this, props);}}};
    const helpers = new Function('St', 'GObject', 'Pango', 'PangoCairo',
        `${plain(read('lib/widgets/clock.js'))}; return {ink, rounded, text};`)(st, {registerClass: klass => klass}, Pango, PangoCairo);
    const {shareCalendarRange} = new Function('St', 'GObject',
        `${plain(read('lib/widgets/calendar.js'))}; return {shareCalendarRange};`)(st, {registerClass: klass => klass});
    const ticks = new Set();
    const now = new Date(2026, 10, 11, 12);
    class Source extends Signals {
        constructor() { super(); this.requests = 0; }
        requestRange(begin, end) { this._curRequestBegin = begin; this._curRequestEnd = end; this.requests++; this.emit(); }
        getEvents() { return [{date: new Date(2026, 10, 11, 14), end: new Date(2026, 10, 11, 15), summary: 'Appointment'}]; }
    }
    const source = new Source(), original = source.requestRange;
    const Calendar = new Function('St', 'GObject', 'Clutter', 'GLib', 'Pango', 'Atk', 'Shell', 'Main', 'global',
        'shareCalendarRange', 'addDays', 'dayStart', 'eventsOnDay', 'monthCells', 'monthLayout', 'sameDay',
        'ink', 'rounded', 'text', 'timeFormat', 'watchClock',
        `${plain(read('lib/widgets/calendarViews.js'))}; return CalendarView;`)(st, {registerClass: klass => klass}, clutter,
        GLib, Pango, {StateType: {HORIZONTAL: 0}}, {util_get_week_start: () => 1}, {}, {stage: {}}, shareCalendarRange,
        addDays, dayStart, eventsOnDay, monthCells, monthLayout, sameDay, helpers.ink, helpers.rounded, helpers.text,
        () => '%H:%M', (_actor, callback) => { ticks.add(callback); return () => ticks.delete(callback); });
    const context = {eventSource: source, now: () => now, saveConfig() {}, openCalendar() {}};
    const schedule = new Calendar({...context, kind: 'calendar-schedule'});
    const month = new Calendar({...context, kind: 'calendar-month'});
    assert(!source.requests && !ticks.size && !source.users.size, 'unmapped calendar views have no range requests or clock/source watches');
    for (const actor of [schedule, month]) { actor.mapped = true; actor.emit('notify::mapped'); }
    assert(ticks.size === 2 && source._curRequestBegin <= month._cells[0] && source._curRequestEnd >= schedule._end,
        'month and schedule coordinate one source cache');
    const requests = source.requests;
    source.emit();
    assert(source.requests === requests && schedule._events.children.some(row => row.child?.children?.[0]?.text === 'Appointment'),
        'source changes render real event chips without a request loop');
    source.requestRange(new Date(2027, 1, 1), new Date(2027, 2, 1));
    assert(source._curRequestBegin <= month._begin && source._curRequestEnd >= new Date(2027, 2, 1),
        'stock date menu browsing retains both widget ranges');
    month._changeMonth(-1);
    assert(month._shown.getMonth() === 9 && source._curRequestBegin <= month._begin, 'month navigation requests the displayed month');
    const model = {devices: [{Type: 2, Percentage: 87, State: 1, Model: 'This device'},
        {kind: 'mouse', Percentage: 12, State: 1, Model: 'A very long mouse name that needs an ellipsis'},
        {kind: 'keyboard', Percentage: 99, State: 5, Model: 'Keyboard'}, {kind: 'headphones', Percentage: 0, State: 2, Model: 'Headphones'}],
    users: new Set(), ref(callback) { this.users.add(callback); return () => this.users.delete(callback); }};
    const Battery = new Function('St', 'GObject', 'Clutter', 'Pango', 'Atk', 'global', 'batteryModel',
        'peripheralBatteryIcon', 'peripheralBatteryText', 'ink', 'rounded', 'text', 'Gio', 'GLib',
        `${plain(read('lib/widgets/battery.js')).replaceAll('import.meta.url', JSON.stringify(root.resolve_relative_path('lib/widgets/battery.js').get_uri()))}; return BatteryWidget;`)(st, {registerClass: klass => klass}, clutter,
        Pango, {StateType: {HORIZONTAL: 0}}, {stage: {}}, model, kind => peripheralIcon(kind, () => true),
        peripheralBatteryText, helpers.ink, helpers.rounded, helpers.text, Gio,
        {idle_add(_priority, callback) { idles.set(++nextIdle, callback); return nextIdle; },
            source_remove(id) { idles.delete(id); }});
    const battery = new Battery();
    assert(!model.users.size, 'an unmapped Battery widget does not acquire UPower');
    battery.mapped = true; battery.emit('notify::mapped');
    assert(model.users.size === 1 && battery._devices.length === 4, 'mapped Battery includes real host and peripheral reports');
    assert(battery._icons.map(actor => actor.icon_name).join() ===
        'computer-symbolic,input-mouse-symbolic,input-keyboard-symbolic,audio-headphones-symbolic',
    'Battery widget uses device kind icons');
    {
        const colors = {'-widget-onSurface': 233, '-widget-onPrimaryContainer': 86, '-widget-onTertiaryContainer': 32};
        battery.get_theme_node = () => ({lookup_color: (name, inherit) => {
            assert(inherit && name in colors, `Battery icon resolves ${name} from the widget palette`);
            return [true, {red: colors[name], green: 0, blue: 0, alpha: 255}];
        }});
        battery.set_allocation = () => {};
        for (const child of battery.children)
            child.allocate = () => {};
        const allocate = width => battery.vfunc_allocate({get_width: () => width, get_height: () => 176});
        const styles = actors => actors.map(icon => icon.style);
        const cssInk = red => `color: rgba(${red}, 0, 0, 1);`;
        allocate(420);
        allocate(176);
        assert([...battery._icons, ...battery._charges].every(icon => !icon.style),
            'Battery defers all icon restyling out of allocation');
        flushIdles();
        assert(styles(battery._icons).join('|') === [86, 233, 32, 233].map(cssInk).join('|') &&
            styles(battery._charges).join('|') === [cssInk(86), cssInk(233), cssInk(32), ''].join('|'),
        'Battery device icons and bolts each use the ink under their centers in the latest allocation');
        allocate(420); flushIdles();
        assert(battery._icons[1].style === cssInk(32) && battery._charges[0].style === cssInk(233) &&
            battery._icons[1].styleChanges === 2 && battery._charges[0].styleChanges === 2 &&
            battery._icons[0].styleChanges === 1 && battery._charges[2].styleChanges === 1,
        'Battery updates only the icons whose centers cross the fill edge on resize');
        colors['-widget-onTertiaryContainer'] = 44;
        battery.emit('style-changed'); flushIdles();
        assert(battery._icons[1].style === cssInk(44) && battery._charges[2].style === cssInk(44) &&
            battery._icons[0].styleChanges === 1, 'Battery refreshes changed palette ink for icons with the same role');
    }
    const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, 1600, 1600);
    for (const [actor, min, max] of [[battery, [2, 1], [8, 8]], [month, [3, 3], [8, 8]]]) {
        for (const s of [1, 1.667, 2]) {
            scale = s;
            for (let cols = min[0]; cols <= max[0]; cols++) {
                for (let rows = min[1]; rows <= max[1]; rows++) {
                    const w = 80 + (cols - 1) * 96, h = 80 + (rows - 1) * 96;
                    const cr = new Cairo.Context(surface);
                    actor.get_theme_node = () => ({get_font: () => Pango.FontDescription.from_string('Montserrat 14'),
                        lookup_color: () => [true, {red: 200, green: 190, blue: 220, alpha: 255}]});
                    actor.create_pango_layout = value => { const l = PangoCairo.create_layout(cr); l.set_text(value, -1); return l; };
                    actor.set_allocation = () => {};
                    const boxes = [];
                    for (const child of actor.children)
                        child.allocate = box => boxes.push(box);
                    actor.vfunc_allocate({get_width: () => w * s, get_height: () => h * s});
                    assert(boxes.every(b => b.x1 >= 0 && b.y1 >= 0 && b.x2 <= w * s + 1e-6 && b.y2 <= h * s + 1e-6),
                        `${actor === battery ? 'Battery' : 'Month'}/${cols}x${rows}/${s}: every child fits its card`);
                    actor._drawing.get_surface_size = () => [w * s, h * s];
                    actor._drawing.get_context = () => cr;
                    actor._paint();
                    assert(actor._inkBounds.every(b => b.x >= 0 && b.y >= 0 && b.x + b.width <= w && b.y + b.height <= h),
                        `${cols}x${rows}/${s}: real Pango ink fits inside the provider card`);
                    if (actor === battery && rows === 1)
                        assert(actor._rows.length === 1, 'compact Battery adapts to a single horizontal host row');
                }
            }
        }
    }
    battery.visible = false; battery.emit('notify::visible');
    assert(!model.users.size, 'hidden Battery releases its model watch');
    const styleIdle = battery._iconStyleIdle;
    battery.destroy(); schedule.destroy(); month.destroy();
    assert(styleIdle && !idles.has(styleIdle), 'Battery destroy removes its pending icon restyle');
    assert(!ticks.size && !source.users.size && source.requestRange === original && !model.users.size,
        'destroy restores the event source method and releases all widget watches');
}

// Real part B actors: map/unmap ownership, previews, file/folder actions,
// selected contacts, photo decoding/fades and native allocation at every span.
{
    class LocalActor extends Actor {
        _init(props = {}) {
            super._init(props);
            this.layout_manager ??= {};
            this.clutter_text.has_key_focus = () => false;
        }
        add_child(child) { super.add_child(child); child.parent = this; }
        destroy_all_children() { for (const child of [...this.children]) child.destroy(); this.children = []; }
        destroy() {
            if (this.parent) this.parent.children = this.parent.children.filter(child => child !== this);
            super.destroy();
        }
        get_children() { return this.children; }
        get_n_children() { return this.children.length; }
        get_last_child() { return this.children.at(-1); }
        insert_child_at_index(child, index) { this.children.splice(index, 0, child); child.parent = this; }
        insert_child_below(child, sibling) { this.insert_child_at_index(child, this.children.indexOf(sibling)); }
        add_effect() {}
        set_allocation(box) { this.box = box; }
        has_allocation() { return !!this.box; }
        allocate(box) { this.box = box; }
        get_preferred_width() { return [0, 0]; }
        get_preferred_height() { return [0, 16 * scale]; }
        set_clip() {}
        get_theme_node() { assert(this.mapped, 'contact avatar theme lookup requires a mapped actor'); return {}; }
    }
    class LocalButton extends Button {
        _init(props = {}) {
            super._init(props.label ? {...props, child: new LocalActor({text: props.label})} : props);
        }
        allocate(box) { this.box = box; }
        get_preferred_width() { return [0, this.preferredWidth ?? 0]; }
        get_preferred_height() { return this.child?.get_preferred_height() ?? [0, 0]; }
    }
    class LocalIcon extends LocalActor {
        vfunc_resource_scale_changed() { this.renderScale = scale; }
    }
    class Dialog extends LocalActor {
        _init(props) { super._init(props); this.contentLayout = new LocalActor(); this.add_child(this.contentLayout); }
        setButtons(buttons) { this.buttons = buttons; }
        setInitialKeyFocus() {}
        open() {}
        close() { if (!this.delayDestroy) this.destroy(); }
    }
    let scale = 1, timerId = 0;
    const timers = new Map(), ticks = new Set(), users = new Set(), decoded = [];
    const glib = {DateTime: GLib.DateTime, PRIORITY_DEFAULT: 0, PRIORITY_DEFAULT_IDLE: 0, PRIORITY_HIGH_IDLE: 100, SOURCE_REMOVE: false,
        get_home_dir: GLib.get_home_dir, get_user_special_dir: GLib.get_user_special_dir, UserDirectory: GLib.UserDirectory,
        build_filenamev: GLib.build_filenamev,
        timeout_add_seconds(_priority, _delay, callback) { timers.set(++timerId, callback); return timerId; },
        timeout_add(_priority, _delay, callback) { timers.set(++timerId, callback); return timerId; },
        idle_add(_priority, callback) { timers.set(++timerId, callback); return timerId; }, source_remove(id) { timers.delete(id); }};
    const st = {IconTheme: {new: () => ({has_icon: () => false})}, Widget: LocalActor, Bin: LocalActor, DrawingArea: LocalActor, BoxLayout: LocalActor, Icon: LocalIcon, Label: LocalActor, Button: LocalButton,
        ScrollView: LocalActor, Entry: LocalActor, PolicyType: {NEVER: 0, AUTOMATIC: 1},
        ThemeContext: {get_for_stage: () => ({scale_factor: scale})}, Settings: {get: () => ({enable_animations: true})},
        TextureCache: {get_default: () => ({load_file_async() { throw new Error('Widget images must not use the singleton texture cache'); },
            load_gicon() { throw new Error('Contacts must use circular avatar actors'); }})}};
    const clutter = {Orientation: {VERTICAL: 1}, ActorAlign: {CENTER: 0, FILL: 1}, TextDirection: {RTL: 1}, BinLayout: class {},
        ActorBox: class {constructor(props) {Object.assign(this, props);}}, AnimationMode: {EASE_IN_OUT_QUAD: 0}};
    const gobject = {registerClass: klass => klass}, atk = {StateType: {HORIZONTAL: 0}, Role: {REDUNDANT_OBJECT: 1}};
    const shell = {panel: {statusArea: {}}, getStyleVariant: () => 'dark', layoutManager: {primaryMonitor: {x: 0, y: 0, width: 2560, height: 1600},
        uiGroup: new LocalActor(), findMonitorForActor: () => null}};
    shell.layoutManager.uiGroup.set_child_above_sibling = () => {};
    const queries = [];
    const pendingFolder = {is_native: () => true, get_path: () => '/pending',
        query_info_async(_attributes, _flags, _priority, cancellable, callback) { queries.push({cancellable, callback}); },
        query_info_finish: () => ({get_file_type: () => Gio.FileType.DIRECTORY})};
    const loadImage = () => { const image = new LocalActor(); decoded.push(image); return image; };
    const ui = new Function('St', 'GObject', 'Clutter', 'Gio', 'GLib', 'Atk', 'Pango', 'Main', 'ModalDialog', 'localFolder', 'global',
        'RoundedBoxClip', 'RevealBounds', 'loadImage', 'editWhileFocused', `${shellStyleBindings}\n${plain(read('lib/widgets/localWidget.js'))};
        return {LocalCard, PathDialog, accessible, avatar, button, column, fileRow, fileThumbnail, hoverTooltips, iconButton, label, openUri, setShellVariant};`)(
        st, gobject, clutter, Gio, glib, atk, Pango, shell, {ModalDialog: Dialog},
        value => value === '/pending' ? pendingFolder : localFolder(value), {stage: {}}, class {}, class {}, loadImage, editWhileFocused);
    for (const count of [1, 2, 3, 4]) {
        for (const [width, height] of [[368, 80], [498.11, 80], [752, 176]]) {
            const l = contactLayout(width, height, count);
            assert(l.header.y + l.header.height / 2 === height / 2 && l.tiles.every((tile, i) =>
                tile.width === l.tiles[0].width && tile.y === 12 && tile.height === height - 24 &&
                tile.x + tile.width <= l.header.x - 12 + 1e-6 && (!i || Math.abs(tile.x - l.tiles[i - 1].x - tile.width - 8) < 1e-6)),
            `${count}: favorites have equal tiles and a centered chooser inside the padding`);
            for (const tile of l.tiles) {
                const person = contactTileLayout(tile.width, tile.height);
                assert(person.avatar.y >= 0 && person.name.y + person.name.height <= tile.height &&
                    Math.abs(person.avatar.y - (tile.height - person.name.y - person.name.height)) < 1e-6 &&
                    person.avatar.y + person.avatar.height + 4 === person.name.y,
                'each avatar/name pair is centered together with a four-pixel gap');
            }
        }
    }
    const accepted = [];
    const chooser = new ui.PathDialog('Folder', '/pending', value => accepted.push(value));
    chooser.delayDestroy = true;
    chooser.buttons[1].action();
    chooser.buttons[1].action();
    assert(queries[0].cancellable.is_cancelled(), 'a newer folder validation cancels the previous request');
    queries[0].callback(pendingFolder, {});
    assert(!accepted.length, 'an older folder result cannot accept over a newer validation');
    chooser.buttons[0].action();
    assert(queries[1].cancellable.is_cancelled() && chooser._alive && chooser._closing,
        'Cancel cancels folder validation at the start of the close animation');
    queries[1].callback(pendingFolder, {});
    chooser.buttons[1].action();
    assert(!accepted.length && queries.length === 2, 'closing folder dialogs ignore completed queries and further activation');
    chooser.destroy();
    const files = new Function('St', 'GObject', 'Clutter', 'Gio', 'GLib', 'Atk', 'Main', 'filesSource', 'localFolder', 'specialFolder', 'global',
        ...Object.keys(ui), `${plain(read('lib/widgets/files.js'))}; return {FilesWidget, FileActionsWidget, collectionGroups};`)(
        st, gobject, clutter, Gio, glib, atk, shell, filesSource, localFolder, name => `/home/test/${name}`, {stage: {}}, ...Object.values(ui));
    // A fresh GJS process is necessary: GLib caches HOME and user-dirs.dirs.
    // Exercise exactly the nested sample layout, with no Shell or session bus.
    const sampleHome = Gio.File.new_for_path(GLib.dir_make_tmp('andromeda-collections-XXXXXX'));
    const removeSample = file => {
        if (file.query_file_type(Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null) === Gio.FileType.DIRECTORY) {
            const entries = file.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
            let info;
            while ((info = entries.next_file(null))) removeSample(file.get_child(info.get_name()));
            entries.close(null);
        }
        file.delete(null);
    };
    try {
        const flags = Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE;
        const setup = Gio.Subprocess.new([root.resolve_relative_path('tools/nested-sample-data.sh').get_path(), sampleHome.get_path()], flags);
        const [, , setupError] = setup.communicate_utf8(null, null);
        assert(setup.get_successful(), `sample file setup: ${setupError}`);
        const script = sampleHome.get_child('counts.js');
        script.replace_contents(`import GLib from 'gi://GLib';
import {LocalFilesSource, specialFolder} from ${JSON.stringify(root.resolve_relative_path('lib/widgets/localFiles.js').get_uri())};
const groups = (${files.collectionGroups.toString()})();
const counts = await Promise.all(groups.map(group => new Promise((resolve, reject) => {
    const source = new LocalFilesSource(group.folder, {rule: group.rule});
    const timeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 5000, () => {
        reject(new Error('Collection scan timed out')); return GLib.SOURCE_REMOVE;
    });
    const release = source.ref(() => {
        if (source.loading) return;
        GLib.source_remove(timeout);
        const result = {id: group.id, folder: group.folder, count: source.records.length,
            names: source.records.map(record => record.name), error: source.error};
        release();
        result.released = !source._monitors.length && !source._cancellable;
        resolve(result);
    });
})));
print(JSON.stringify(counts));
`, null, false, Gio.FileCreateFlags.NONE, null);
        const launcher = new Gio.SubprocessLauncher({flags});
        launcher.setenv('HOME', sampleHome.get_path(), true);
        launcher.setenv('XDG_CONFIG_HOME', sampleHome.get_child('.config').get_path(), true);
        launcher.setenv('XDG_DATA_HOME', sampleHome.get_child('.local/share').get_path(), true);
        const scan = launcher.spawnv(['gjs', '-m', script.get_path()]);
        const [, output, error] = scan.communicate_utf8(null, null);
        assert(scan.get_successful() && !error, `isolated collection scan completes without warnings: ${error}`);
        const counts = Object.fromEntries(JSON.parse(output).map(group => [group.id, group]));
        assert(counts.downloads.folder === sampleHome.get_child('Downloads').get_path() && counts.downloads.count === 3 &&
            counts.downloads.names.sort().join() === 'Archive.tar.gz,Screenshot.png,Ticket.txt',
        'Downloads resolves XDG_DOWNLOAD_DIR and counts all three real sample files');
        assert(counts.images.folder === counts.downloads.folder && counts.images.count === 1 && counts.images.names[0] === 'Screenshot.png',
            'Recent images scans the same Downloads directory and counts its PNG');
        assert(counts.pictures.count === 7 && Object.values(counts).every(group => !group.error && group.released),
            'Pictures retains its seven top-level items and all collection monitors are released');
    } finally {
        removeSample(sampleHome);
    }
    const Contacts = new Function('St', 'GObject', 'Clutter', 'Gio', 'Main', 'ModalDialog', 'contactActions', 'contactLayout', 'contactTileLayout', 'contactsSource',
        'RoundedBoxClip', 'RevealBounds', 'global', ...Object.keys(ui), `${plain(read('lib/widgets/contacts.js'))}; return ContactsWidget;`)(
        st, gobject, clutter, Gio, shell, {ModalDialog: Dialog}, contactActions, contactLayout, contactTileLayout, {}, class {}, class {}, {stage: {}}, ...Object.values(ui));
    const Photos = new Function('St', 'GObject', 'Clutter', 'Gio', 'GLib', 'Atk', 'Pango', 'filesSource', 'onThisDay', 'specialFolder',
        'watchClock', 'RoundedBoxClip', 'RevealBounds', 'global', 'loadImage', ...Object.keys(ui), `${plain(read('lib/widgets/photos.js'))}; return PhotosWidget;`)(
        st, gobject, clutter, Gio, glib, atk, Pango, filesSource, onThisDay, () => '/home/test/Pictures',
        (_owner, callback) => { ticks.add(callback); return () => ticks.delete(callback); }, class {}, class {}, {stage: {}}, loadImage, ...Object.values(ui));
    const {shareCalendarRange} = new Function('St', 'GObject', `${plain(read('lib/widgets/calendar.js'))}; return {shareCalendarRange};`)(
        st, gobject);
    const renderIdles = new Map();
    const dashboardGLib = {...glib,
        idle_add(priority, callback) {
            if (priority !== glib.PRIORITY_HIGH_IDLE)
                return glib.idle_add(priority, callback);
            renderIdles.set(++timerId, callback);
            return timerId;
        },
        source_remove(id) { if (!renderIdles.delete(id)) glib.source_remove(id); },
    };
    const flushRenders = () => {
        for (const [id, callback] of [...renderIdles]) { renderIdles.delete(id); callback(); }
    };
    const {DeskIcon} = new Function('GLib', 'GObject', 'St', `${plain(read('lib/deskIcon.js'))}; return {DeskIcon};`)(glib, gobject, st);
    const glanceSource = new Signals();
    let glanceUsers = 0, focusOpens = 0;
    const retainGlanceSource = () => {
        glanceUsers++;
        return {source: glanceSource, release: () => glanceUsers--};
    };
    const setGlance = (state, now = new Date(0), meetingLink = null) => {
        glanceSource.current = {state, now, meetingLink, ...glanceTexts(state, {formatTime: () => '10:00'})};
        glanceSource.emit('changed');
    };
    const glanceJoin = glanceJoinTestApi(st, clutter, Pango);
    const joinedMeetings = [];
    const dashboardUi = {...ui, openUri: uri => joinedMeetings.push(uri)};
    const dashboard = new Function('St', 'GObject', 'Clutter', 'Gio', 'GioUnix', 'GLib', 'Atk', 'Main', 'global', 'shareCalendarRange', 'addDays', 'dayStart', 'Pango',
        'openCalendar', 'timeFormat', 'watchClock', 'filesSource', 'editNote', 'weatherClient', 'previewWeather', 'weatherGicon', 'AnimationUtils', 'appMenuIcon', 'DeskIcon', 'cookiePoints',
        'retainGlanceSource', 'glanceFocusRing', 'focusFeature',
        ...Object.keys(glanceJoin), ...Object.keys(dashboardUi), `${plain(read('lib/widgets/dashboard.js')).replaceAll('import.meta.url', JSON.stringify(root.resolve_relative_path('lib/widgets/dashboard.js').get_uri()))}; return {UpNextWidget, GlanceWidget, nextEvents};`)(
        st, gobject, clutter, Gio, GioUnix, dashboardGLib, atk, shell, {stage: {}}, shareCalendarRange, addDays, dayStart, Pango, () => {}, () => '%H:%M',
        (_owner, callback) => { ticks.add(callback); return () => ticks.delete(callback); }, filesSource, () => {}, () => null,
        weatherModel.previewWeather, info => info.get_icon_name(), {adjustAnimationTime: ms => ms}, name => new Gio.ThemedIcon({name: `andromeda-${name}-symbolic`}), DeskIcon, cookiePoints,
        retainGlanceSource, () => new LocalActor(), () => ({openSettings() { focusOpens++; }}),
        ...Object.values(glanceJoin), ...Object.values(dashboardUi));
    const now = new Date(2026, 10, 11, 9);
    const photos = [0, 1].map(i => ({name: `Photo ${i}`, uri: `file:///photo${i}.png`, mime: 'image/png', size: 1000,
        date: +new Date(2024, 10, 11) / 1000}));
    const source = {records: [...photos], loading: false, available: true,
        ref(callback) { users.add(callback); callback(); return () => users.delete(callback); }};
    const opened = [], saved = [];
    const context = {saveConfig: config => saved.push(config), filesSource: () => source, openUri: uri => opened.push(uri),
        searchFiles: () => opened.push('search'), now: () => now, config: {extra: true}};
    const recent = new files.FilesWidget({...context, kind: 'recent-files'});
    const collections = new files.FilesWidget({...context, kind: 'file-collections'});
    const actions = new files.FileActionsWidget(context);
    assert(!users.size && !timers.size, 'unmapped file actors perform no source IO or polling');
    for (const actor of [recent, collections]) { actor.mapped = true; actor.emit('notify::mapped'); }
    recent._body.children[0].emit('clicked', 1);
    assert(opened.at(-1) === photos[0].uri, 'a recent-file button opens the selected file URI');
    recent._body.get_last_child().emit('clicked', 1);
    assert(opened.at(-1) === localFolder('~').get_uri() &&
        recent._header.children.filter(child => child.visible && child instanceof LocalButton).length === 1,
    'Recent files keeps Search beside its title and opens Files from its content action');
    collections._body.children[0].children[0].emit('clicked', 1);
    assert(collections._folder && collections._back.visible, 'collection tiles drill into their real folder');
    collections._back.emit('clicked', 1);
    assert(!collections._folder && !collections._back.visible, 'Back restores rule-based collection groups');
    actions._buttons[3].emit('clicked', 1);
    assert(opened.at(-1) === 'search' && !actions.containsInput(actions), 'file search uses the host drawer action and leaves background draggable');
    const preview = new files.FileActionsWidget({...context, preview: true});
    const before = opened.length;
    preview._buttons.forEach(control => control.emit('clicked', 1));
    assert(opened.length === before && !preview._dialogs.size, 'file action previews cannot launch apps, create folders or open dialogs');
    const contacts = {...source, records: [{id: 'a', name: 'Alex', email: 'alex@example.com', favorite: true, avatar: new Gio.ThemedIcon({name: 'avatar-default-symbolic'})},
        {id: 'b', name: 'Sam', phone: '+15551234', favorite: false}]};
    const defaults = new Contacts({...context, kind: 'contacts-favorites', contactsSource: contacts,
        uriHandler: scheme => scheme === 'mailto'});
    const favorites = new Contacts({...context, kind: 'contacts-favorites', contactsSource: contacts,
        config: {contactIds: ['b']}, uriHandler: () => null});
    defaults.mapped = favorites.mapped = true;
    defaults.emit('notify::mapped'); favorites.emit('notify::mapped');
    assert(defaults._selected()[0].id === 'a' && favorites._selected()[0].id === 'b',
        'EDS favorites are the default; explicit saved choices override them');
    defaults._favoriteRow.children[0].emit('clicked', 1);
    const identity = [...defaults._dialogs][0];
    assert(identity.contentLayout.style.includes('padding: 16px') &&
        identity.contentLayout.children[0].x_align === clutter.ActorAlign.CENTER &&
        identity.contentLayout.children[0].y_align === clutter.ActorAlign.CENTER &&
        identity.contentLayout.children[1].style === 'text-align: center;' && identity.buttons[0].label === 'Close',
    'contact dialog keeps the avatar and centered name in a padded vertical card above its button row');
    identity.buttons[1].action();
    assert(opened.at(-1) === 'mailto:alex%40example.com', 'favorite contact dialog uses the installed mailto handler');
    favorites._favoriteRow.children[0].emit('clicked', 1);
    const noHandler = [...favorites._dialogs][0];
    assert(noHandler.buttons.length === 1 && noHandler.buttons[0].label === 'Close',
        'favorites without communication handlers keep the Close action');
    noHandler.close();
    // The sole chooser keeps multi-selection, its four-contact limit and Cancel.
    const choices = {...contacts, records: Array.from({length: 5}, (_, i) => ({id: `c${i}`, name: `Person ${i}`}))};
    const choosing = new Contacts({...context, kind: 'contacts-favorites', contactsSource: choices, config: {contactIds: []}});
    choosing._chooseButton.emit('clicked', 1);
    const chooserDialog = [...choosing._dialogs][0], chooserList = chooserDialog.contentLayout.children[1].children[0];
    const checkChooserRows = (list, selected) => {
        assert(list.children.length === choices.records.length, 'chooser renders every available contact');
        list.children.forEach((control, i) => {
            const row = control.children[0], [picture, name, check] = row.children;
            const contact = choices.records[i], checked = selected.includes(contact.id);
            assert(control.x_expand && control.x_align === clutter.ActorAlign.FILL && row.x_expand,
                'chooser buttons and their row contents fill the width from the title edge');
            assert(picture.width === 40 && picture.height === 40 && name.text === contact.name && !name.text.includes('✓') &&
                name.x_expand && name.y_align === clutter.ActorAlign.CENTER,
            'chooser names stay unchanged and vertically centered beside their 40 px avatars');
            assert(row.children.length === 3 && check.icon_name === 'object-select-symbolic' && check.icon_size === 16 &&
                check.visible && check.opacity === (checked ? 255 : 0) && check.y_align === clutter.ActorAlign.CENTER,
            'every chooser row reserves a centered trailing check icon, including unselected rows');
            assert(control.accessible_name === `${contact.name}${checked ? ', selected' : ''}`,
                'chooser accessible names announce the current selection');
        });
    };
    checkChooserRows(chooserList, []);
    for (let i = 0; i < 5; i++) chooserList.children[i].emit('clicked', 1);
    checkChooserRows(chooserList, ['c0', 'c1', 'c2', 'c3']);
    chooserDialog.buttons[1].action();
    assert(choosing._selected().length === 4 && choosing._config.contactIds.join() === 'c0,c1,c2,c3',
        'chooser saves at most four selected contacts');
    choosing._chooseButton.emit('clicked', 1);
    const cancelled = [...choosing._dialogs][0], cancelledList = cancelled.contentLayout.children[1].children[0];
    checkChooserRows(cancelledList, ['c0', 'c1', 'c2', 'c3']);
    cancelledList.children[0].emit('clicked', 1);
    checkChooserRows(cancelledList, ['c1', 'c2', 'c3']);
    cancelled.buttons[0].action();
    assert(choosing._selected().length === 4, 'Cancel preserves the saved favorites');
    choosing.destroy();

    // Rev 28: individual actors use their own layout/actions, never the favorites path.
    {
        const subscriptions = new Set(), dayChanges = new Set(), commands = [], uris = [], writes = [], photos = [], warnings = [];
        let date = new Date(2026, 10, 14, 23, 59), failIndividual = false;
        const app = {get_commandline: () => '/usr/bin/gnome-contacts %U', get_string: () => null,
            launch: () => commands.push(['activate'])};
        const gio = {AppInfoCreateFlags: Gio.AppInfoCreateFlags, AppInfo: {create_from_commandline(command) {
            const [, argv] = GLib.shell_parse_argv(command);
            if (failIndividual && argv.includes('--individual')) throw new Error('test launch failure');
            return {launch: () => commands.push(argv)};
        }}};
        const portraitSt = {...st, TextureCache: {get_default: () => ({load_gicon(_theme, _icon, size, scale) {
            assert(size === 768 && scale >= 1, 'individual portrait loads a bounded GIcon through TextureCache');
            const image = new LocalActor();
            image.content = {get_preferred_size: () => [true, 640, 320]};
            photos.push(image); return image;
        }})}};
        const bindings = {St: portraitSt, GObject: gobject, Clutter: clutter, Gio: gio, GLib,
            GioUnix: {DesktopAppInfo: {new: () => app}}, Main: shell, ModalDialog: {ModalDialog: Dialog},
            ...contactsData, ...ui, RoundedBoxClip: class {}, RevealBounds: class {},
            console: {warn: message => warnings.push(message)},
            watchClock: (_owner, callback) => { dayChanges.add(callback); return () => dayChanges.delete(callback); },
            global: {stage: {}, create_app_launch_context: () => ({})}};
        const model = new Function(...Object.keys(bindings), `${plain(read('lib/widgets/contacts.js'))};
            return {ContactsWidget, openContact};`)(...Object.values(bindings));
        const person = {id: 'book:person', name: 'Jamie', phone: '+1 (555) 010-0100', email: 'jamie@example.com',
            birthday: {month: 11, day: 14}, individualId: 'known-folks-id', avatar: new Gio.ThemedIcon({name: 'avatar-default-symbolic'})};
        const book = {records: [person], available: true, ref(callback) {
            subscriptions.add(callback); callback(); return () => subscriptions.delete(callback);
        }};
        const card = new model.ContactsWidget({kind: 'contact', contactsSource: book, config: {contactIds: [person.id]},
            now: () => date, uriHandler: () => true, openUri: uri => uris.push(uri), saveConfig: config => writes.push(config)});
        assert(!subscriptions.size && !dayChanges.size && !card._hasPhoto,
            'unmapped individual card owns no source, clock or texture request');
        card.mapped = true; card.emit('notify::mapped');
        assert(subscriptions.size === 1 && dayChanges.size === 1 && card._hasPhoto && card._birthdayChip.visible,
            'mapped birthday card acquires one book and the shared day-change signal');
        for (const factor of [1, 1.667]) {
            scale = factor;
            for (const [width, height] of [[176, 176], [220, 240]]) {
                card.vfunc_allocate({get_width: () => width * factor, get_height: () => height * factor});
                const name = card._personName.box, chip = card._birthdayChip.box;
                const [call, message] = card._actions.children.map(control => control.box);
                assert(Math.abs(name.x1 - 16 * factor) <= 1 && Math.abs(name.y1 - 16 * factor) <= 1 &&
                    Math.abs(name.x2 - (width - 16) * factor) <= 1 &&
                    chip.x1 === name.x1 && Math.abs(chip.y2 - chip.y1 - 40 * factor) <= 1 &&
                    Math.abs(call.y1 - chip.y2 - 8 * factor) <= 1,
                `${factor}/${width}: name and birthday chip use the Pixel insets and clear gap above the controls`);
                assert(Math.abs(call.x1 - 16 * factor) <= 1 && Math.abs(call.x2 - call.x1 - 56 * factor) <= 1 &&
                    Math.abs(call.y2 - call.y1 - 56 * factor) <= 1 &&
                    Math.abs(message.x1 - call.x2 - 8 * factor) <= 1 &&
                    Math.abs(call.y2 - (height - 16) * factor) <= 1,
                `${factor}/${width}: 56 dp call/message discs stay 8 dp apart and 16 dp from the bottom`);
                const photo = card._photo.box;
                assert(photo.x1 <= 1e-6 && photo.y1 <= 1e-6 && photo.x2 >= width * factor - 1e-6 && photo.y2 >= height * factor - 1e-6 &&
                    Math.abs(photo.x1 + photo.x2 - width * factor) < 1e-6 &&
                    Math.abs(photo.y1 + photo.y2 - height * factor) < 1e-6,
                'portrait cover-crops both axes around the center');
            }
        }
        scale = 1;
        card._cardButton.emit('clicked', 1);
        assert(commands.at(-1).join() === '/usr/bin/gnome-contacts,--individual,known-folks-id',
            'plain card click launches Contacts with the individual id, stripping URI placeholders');
        book.records.push({...person, id: 'other-book:person', email: 'JAMIE@example.com'});
        card._cardButton.emit('clicked', 1);
        assert(commands.at(-1).join() === '/usr/bin/gnome-contacts,--email,jamie@example.com',
            'personas linked by a shared email use Contacts email lookup across books');
        book.records.pop();
        card._actions.children.forEach(control => control.emit('clicked', 1));
        assert(uris.join() === 'tel:+15550100100,sms:+15550100100' && commands.length === 2,
            'call and message buttons launch only their scheme handlers, without opening the contact card');
        const oldPhoto = card._photo;
        date = new Date(2026, 10, 15, 0, 0);
        for (const callback of dayChanges) callback();
        assert(!card._birthdayChip.visible && card._photo === oldPhoto,
            'local midnight hides Today without reloading the portrait or starting a timer');
        person.avatar = null; card._render();
        card.vfunc_allocate({get_width: () => 220, get_height: () => 240});
        const monogram = card._photo.box, control = card._actions.children[0].box;
        assert(!card._hasPhoto && !card._scrim.visible && card._photo.text === 'J' &&
            monogram.x2 - monogram.x1 >= 64 && monogram.x2 - monogram.x1 <= 220 * 0.4 && monogram.y2 <= control.y1,
            'no-photo card has an upper monogram at least 64 dp, bounded above its buttons, with no scrim');
        card.chooseContact();
        const chooser = [...card._dialogs][0];
        assert(chooser.contentLayout.children[0].text === 'Choose a contact' && chooser.buttons.length === 1,
            'individual chooser offers a single choice and Cancel');
        chooser.contentLayout.children[1].children[0].children[0].emit('clicked', 1);
        assert(writes.at(-1).contactIds.join() === person.id && chooser.destroyed,
            'one chooser row saves one selected contact and releases the modal');
        card.visible = false; card.emit('notify::visible');
        assert(!subscriptions.size && !dayChanges.size, 'hidden individual releases book and shared clock');
        card.visible = true; card.emit('notify::visible');
        card.chooseContact();
        const retainedChooser = [...card._dialogs][0];
        const retainedClick = card._cardButton.signals.find(signal => signal.name === 'clicked').callback;
        const retainedDayChange = [...dayChanges][0];
        card.destroy();
        assert(retainedChooser.destroyed && !subscriptions.size && !dayChanges.size && photos.every(photo => photo.destroyed),
            'destroy releases contact subscriptions, portrait actors and an open chooser');
        const count = commands.length;
        card._launchContact = () => { throw new Error('disabled card must never launch'); };
        retainedClick();
        date = new Date(2026, 10, 16);
        retainedDayChange();
        card.chooseContact();
        assert(commands.length === count, 'retained contact callbacks do nothing after destruction');
        model.openContact({email: 'jamie@example.com'});
        assert(commands.at(-1).join() === '/usr/bin/gnome-contacts,--email,jamie@example.com', 'missing individual id uses email');
        failIndividual = true;
        model.openContact(person);
        assert(commands.at(-1).includes('--email') && warnings.length === 1, 'individual launch failure falls back to email');
        failIndividual = false;
        model.openContact({});
        assert(commands.at(-1)[0] === 'activate', 'contact without an id or email activates Contacts');
        const flatpak = {get_commandline: () => '/usr/bin/flatpak run --branch=stable --command=gnome-contacts org.gnome.Contacts @@u %U @@',
            get_string: key => key === 'X-Flatpak' ? 'org.gnome.Contacts' : null};
        model.openContact(person, flatpak);
        assert(commands.at(-1).join() === 'flatpak,run,org.gnome.Contacts,--individual,known-folks-id',
            'Flatpak contact options reach the application outside the exported @@ URI forwarder');
        const empty = new model.ContactsWidget({kind: 'contact', contactsSource: book, saveConfig() {}});
        empty._cardButton.emit('clicked', 1);
        assert(empty._personName.text === 'Choose a contact' && empty._dialogs.size === 1,
            'unchosen card opens the single-contact chooser');
        empty.destroy();
        const sample = new model.ContactsWidget({kind: 'contact', preview: true, contactsSource: {records: []}});
        sample._cardButton.emit('clicked', 1);
        assert(sample._selected()[0].name === 'Jamie' && !sample._dialogs.size && !sample._cardButton.reactive,
            'individual picker preview has a sample contact and cannot launch or choose');
        sample.destroy();
        assert(defaults._selected()[0].id === 'a' && favorites._config.contactIds.join() === 'b' &&
            !defaults._single && !favorites._single, 'individual rendering and chooser leave Favorite contacts unchanged');
    }
    const photo = new Photos({...context, kind: 'photos-on-this-day'});
    assert(!photo._timer && !ticks.size, 'unmapped photos own neither a rotation timeout nor a clock watch');
    photo.mapped = true; photo.emit('notify::mapped');
    assert(photo._records.length === 2 && timers.size === 1 && ticks.size === 1, 'mapped On this day selects dated photos and arms one slow rotation');
    const texture = photo._images[0]._texture;
    texture.content = {get_preferred_size: () => [true, 640, 480]}; texture.emit('notify::content');
    assert(photo._images[0].opacity === 255, 'decoded photo becomes visible through the owned fade wrapper');
    const decodedBefore = decoded.length;
    source.records = source.records.map(record => ({...record}));
    photo._update();
    assert(decoded.length === decodedBefore, 'metadata refresh of an unchanged current photo reuses the texture');
    source.records[0] = {...source.records[0], modified: 42};
    photo._update();
    assert(decoded.length === decodedBefore + 1 && photo._current.modified === 42,
        'overwriting the current URI with a new modification time reloads its image');
    const replacement = photo._images.at(-1)._texture;
    replacement.content = texture.content; replacement.emit('notify::content');
    const rotation = timers.get(photo._timer); timers.delete(photo._timer); rotation();
    assert(photo._images.length === 2 && photo._current.uri === photos[1].uri, 'rotation keeps the old image while the next one decodes');
    const next = photo._images[1]._texture;
    next.content = texture.content; next.emit('notify::content');
    assert(photo._images[1].animations.at(-1).duration === 1600, 'a successful decode starts the slow cross-fade');
    photo.visible = false; photo.emit('notify::visible');
    assert(!photo._timer && !ticks.size && !photo._unref && photo._images.length === 1, 'hiding photos cancels sources and settles owned transitions');
    photo.visible = true; photo.emit('notify::visible');
    const event = {summary: 'Review', date: new Date(2026, 10, 11, 10), end: new Date(2026, 10, 11, 11)};
    const eventSource = new Signals();
    Object.assign(eventSource, {hasCalendars: true, events: [event], requests: [], _lastRequestBegin: null, _lastRequestEnd: null, requestRange(begin, end) {
        // GNOME 51's DBusEventSource suppresses identical requests before reloading.
        if (+begin === +this._lastRequestBegin && +end === +this._lastRequestEnd) return;
        this._lastRequestBegin = this._curRequestBegin = begin; this._lastRequestEnd = this._curRequestEnd = end;
        this.requests.push({begin, end});
        if (this.reloadOnRequest) { this.events = []; this.emit('changed'); }
    }, getEvents() { return this.events; }});
    const originalRange = eventSource.requestRange;
    const dashboardActor = new dashboard.UpNextWidget({...context, eventSource, noteStore: null});
    const glance = new dashboard.GlanceWidget({...context, eventSource});
    const glancePreview = new dashboard.GlanceWidget({...context, preview: true, eventSource});
    assert(glance._temperature.text === 'Set Weather location' && !glance._icon.visible,
        'desktop At a Glance retains its missing-location line');
    assert(glance._shortDay.accessible_role === atk.Role.REDUNDANT_OBJECT &&
        glance._day.accessible_role !== atk.Role.REDUNDANT_OBJECT,
    'only the abbreviated date label is redundant for screen readers');
    assert(glancePreview._temperature.text === '21°' && glancePreview._icon.visible &&
        glancePreview._weatherButton.accessible_name === 'Sample weather',
    'At a Glance preview displays sample weather before mapping');
    glancePreview.mapped = true; glancePreview.emit('notify::mapped');
    assert(glancePreview._weatherButton.accessible_name === 'Sample weather', 'At a Glance keeps its sample while mapped');
    glancePreview.destroy();
    const failedGlance = new dashboard.GlanceWidget({...context,
        client: {available: true, hasLocation: true, info: {is_valid: () => false}}});
    assert(failedGlance._temperature.text === 'Weather unavailable' && !failedGlance._icon.visible,
        'a placed At a Glance retains its failed-reading line');
    failedGlance.destroy();
    for (const actor of [dashboardActor, glance]) { actor.mapped = true; actor.emit('notify::mapped'); }
    assert(dashboardActor._state.events[0] === event && glance._event === event && eventSource.users.size === 2,
        'Up next and At a Glance share the coordinated EDS source');
    const winner = {...event, id: 'review'};
    const other = {...event, id: 'other', summary: 'Workshop', date: new Date(+event.date + 30 * 60_000)};
    const openedGlanceEvents = [];
    const placements = [{w: 4, h: 1}, {w: 8, h: 2}].map(noteItem => new dashboard.GlanceWidget({
        ...context, settings: {}, saveConfig() {}, noteItem, eventSource, openCalendar: date => openedGlanceEvents.push(date),
    }));
    const [compact, tall] = placements;
    eventSource.events = [winner, other];
    setGlance({kind: 'event-soon', event: winner, minutes: 10});
    for (const actor of placements) { actor.mapped = true; actor.emit('notify::mapped'); }
    assert(glanceUsers === 2 && compact._glancePill.visible && compact._weatherButton.visible &&
        compact._pillStatus.text === 'In 10 min' && !compact._headlineLayout.visible,
    '4×1 At a Glance keeps its weather and replaces the event section with the countdown pill');
    assert(tall._headlineLayout.visible && !tall._glancePill.visible && tall._headline.text === 'Review in 10 min' &&
        tall._footerEvent.text === 'Workshop 10:30' && tall._footerWeatherButton.visible &&
        tall._footerDate.text === tall._day.text,
    '8×2 At a Glance shows the headline, date, weather and next other event');
    for (const mapped of [false, true]) { tall.mapped = mapped; tall.emit('notify::mapped'); }
    assert(tall._headlineLayout.visible && tall._footerEvent.text === 'Workshop 10:30',
        'remapping with a live state retains the glance source before the first synchronous event update');
    let stockTaps = 0;
    shell.panel.statusArea.dateMenu = {_eventsItem: {reactive: true, vfunc_clicked: () => stockTaps++}};
    const joinControls = [compact._pillJoin, tall._headlineJoin];
    assert(joinControls.every(join => !join.visible), 'the event appears before its Join lookup finishes');
    const link = 'https://zoom.us/j/123?pwd=abc';
    setGlance({kind: 'event-soon', event: winner, minutes: 10}, now, link);
    for (const [i, widget] of placements.entries()) {
        const join = joinControls[i];
        const eventButton = i ? widget._headlineButton : widget._glancePill;
        assert(join.visible && join.can_focus && join.accessible_name === 'Join Review' &&
            !eventButton.contains(join) && widget.containsInput(join) && widget.blocksWidgetDrag(join) &&
            !widget.blocksWidgetDrag(eventButton), 'Join has independent input handling in each layout');
        join.emit('clicked', 1);
    }
    assert(joinedMeetings.length === 2 && joinedMeetings.every(uri => uri === link) && !stockTaps && !openedGlanceEvents.length,
        'both Join buttons launch the link without activating the event');
    setGlance({kind: 'event-soon', event: {...winner, summary: ''}, minutes: 10}, now, link);
    assert(joinControls.every(join => join.accessible_name === 'Join meeting'), 'untitled meetings have a fallback name');
    setGlance({kind: 'event-soon', event: winner, minutes: 10}, now);
    assert(joinControls.every(join => !join.visible), 'an event without a link hides Join in both layouts');
    for (const control of [compact._glancePill, tall._headlineButton]) control.emit('clicked', 1);
    assert(stockTaps === 2 && !openedGlanceEvents.length, 'both event layouts do what the calendar card does');
    shell.panel.statusArea.dateMenu._eventsItem.reactive = false;
    for (const control of [compact._glancePill, tall._headlineButton]) control.emit('clicked', 1);
    assert(openedGlanceEvents.length === 2 && openedGlanceEvents.every(date => date === winner.date),
        'without a calendar app both event layouts open the winning event date');
    delete shell.panel.statusArea.dateMenu;
    setGlance({kind: 'focus', phase: 'focus', minutes: 5, endTime: +event.date * 1000, fraction: 0.5});
    assert(compact._pillTitle.text === 'Focus' && compact._pillStatus.text === '5 min left' &&
        tall._headlineDetail.text === 'Ends at 10:00' && tall._footerEvent.text === 'Review 10:00',
    'Focus uses its own status without suppressing the next calendar event');
    setGlance(null);
    setGlance({kind: 'focus', phase: 'focus', minutes: 5, endTime: +event.date * 1000, fraction: 0.5},
        new Date(+winner.date + 30_000));
    assert(tall._footerEvent.text === 'Workshop 10:30',
        'the footer filters at the instant the one-shot changed state, not at the last minute tick');
    tall._headlineButton.emit('clicked', 1);
    assert(focusOpens === 1, 'the Focus headline opens Focus settings');
    setGlance(null);
    assert(placements.every(actor => actor._eventButton.visible && actor._weatherButton.visible &&
        !actor._headlineLayout.visible && !actor._glancePill.visible), 'an empty glance restores the regular layout at both spans');
    for (const actor of placements) actor.destroy();
    assert(!glanceUsers && !glanceSource.users.size, 'destroy disconnects and releases the live glance source');
    eventSource.events = [event];
    eventSource.emit('changed');
    assert(dashboard.nextEvents([{...event, end: now}, event], now).length === 1, 'next-event selection drops events ending at the current time');
    let changes = 0;
    const redraw = dashboardActor._render.bind(dashboardActor);
    dashboardActor._render = () => { const before = dashboardActor._renderKey; redraw(); if (before !== dashboardActor._renderKey) changes++; };
    const actors = [...dashboardActor.children];
    assert(!dashboardActor._renderKey && dashboardActor._renderIdle, 'Up next retains unpainted actors until its first combined update');
    const firstIdle = dashboardActor._renderIdle;
    dashboardActor._queueRender(); eventSource.emit('changed');
    assert(dashboardActor._renderIdle === firstIdle && renderIdles.size === 1, 'startup callbacks share one high-priority idle');
    flushRenders();
    assert(changes === 1 && actors.every((actor, i) => dashboardActor.children[i] === actor), 'first paint updates persistent actors exactly once');
    source.loading = true; dashboardActor._queueRender();
    source.loading = false; dashboardActor._queueRender(); eventSource.emit('changed');
    flushRenders();
    assert(changes === 1, 'retained files and event loading do not invalidate unchanged visible state');
    dashboardActor._queueRender();
    const canceledRender = dashboardActor._renderIdle;
    dashboardActor.mapped = false; dashboardActor.emit('notify::mapped');
    assert(!dashboardActor._renderIdle && !renderIdles.has(canceledRender), 'unmapping removes its pending render');
    dashboardActor.mapped = true; dashboardActor.emit('notify::mapped');
    assert(renderIdles.has(dashboardActor._renderIdle) && changes === 1, 'remapping schedules a fresh update');
    flushRenders();
    assert(changes === 1, 'an unchanged remap preserves the render key and actors');
    const retainedRecords = source.records, retainedCountdown = dashboardActor._countdown;
    const fileUsers = users.size, clockUsers = ticks.size;
    for (const actor of [dashboardActor, glance]) { actor.mapped = false; actor.emit('notify::mapped'); }
    assert(!eventSource.users.size && eventSource.requestRange === originalRange &&
        users.size === fileUsers - 1 && ticks.size === clockUsers - 2 &&
        !dashboardActor._releases.length && !glance._releases.length && !glance._idle && !renderIdles.size,
    'overview unmap releases calendar ranges, file watches, clocks and idles');
    source.records = []; source.loading = true;
    eventSource.events = []; eventSource.isLoading = true;
    for (const actor of [dashboardActor, glance]) { actor.mapped = true; actor.emit('notify::mapped'); }
    flushRenders();
    assert(dashboardActor._records.length === 2 && dashboardActor._records[0] === retainedRecords[0],
        'Up next keeps Recent while a remapped source is loading without records');
    assert(dashboardActor._state.events[0] === event && dashboardActor._eventTitle.text === 'Review' &&
        dashboardActor._countdown === retainedCountdown && glance._event === event && glance._eventTitle.text === 'Review' && changes === 1,
    'Up next and At a Glance retain cached events across a loading remap without changing the badge or title');
    source.records = [{...retainedRecords[0], name: 'Refreshed file'}]; source.loading = false;
    eventSource.events = [{...event, summary: 'Refreshed event'}]; eventSource.isLoading = false;
    eventSource.emit('changed'); flushRenders();
    assert(dashboardActor._records[0].name === 'Refreshed file' && dashboardActor._eventTitle.text === 'Refreshed event' &&
        glance._eventTitle.text === 'Refreshed event', 'completed file and calendar refreshes replace the retained data');
    source.records = []; eventSource.events = [];
    eventSource.emit('changed'); flushRenders();
    assert(!dashboardActor._records.length && !dashboardActor._countdown && dashboardActor._eventTitle.text === 'No upcoming events' &&
        glance._eventTitle.text === 'No upcoming events', 'completed empty results clear retained files and calendar events');
    source.records = retainedRecords; eventSource.events = [event];
    eventSource.emit('changed'); flushRenders();
    const beforeRangeReload = changes;
    eventSource.reloadOnRequest = true;
    dashboardActor._eventsWatch.refresh(); flushRenders();
    assert(!eventSource.isLoading && !eventSource.events.length && dashboardActor._state.events[0] === event &&
        glance._event === event && changes === beforeRangeReload,
    'GNOME 51 synchronous range clearing preserves both calendar views even without an isLoading flag');
    for (const actor of [dashboardActor, glance]) { actor.mapped = false; actor.emit('notify::mapped'); }
    for (const actor of [dashboardActor, glance]) { actor.mapped = true; actor.emit('notify::mapped'); }
    flushRenders();
    assert(dashboardActor._state.events[0] === event && glance._event === event && changes === beforeRangeReload,
        'an outstanding stock range reload retains events when both watches unmap and remap');
    eventSource.reloadOnRequest = false;
    eventSource.emit('changed'); flushRenders();
    assert(!dashboardActor._state.events.length && !glance._event,
        'a later completed empty calendar update still clears a retained range snapshot');
    eventSource.events = [event]; eventSource.emit('changed'); flushRenders();
    eventSource.reloadOnRequest = true;
    dashboardActor._eventsWatch.refresh();
    eventSource.reloadOnRequest = false;
    for (const tick of [...ticks]) tick();
    flushRenders();
    assert(!dashboardActor._state.events.length && !glance._event,
        'the existing minute clock settles a stock empty reload when it emits no completion signal');
    eventSource.events = [event]; eventSource.emit('changed'); flushRenders();
    const edits = [], calendarDates = [];
    let documents = 0, refreshes = 0;
    source.refresh = () => refreshes++;
    const taskStore = {notes: new NotesModel(), watchNotes: () => () => {},
        createNote(checklist) { return this.notes.create({checklist: checklist ? [] : null}); }};
    const taskText = 'First line\r\nSecond line\nThird line \u2029\tFourth line';
    const task = taskStore.notes.create({checklist: [{text: taskText}]});
    const up = new dashboard.UpNextWidget({...context, eventSource, noteStore: taskStore,
        editNote: (_store, id) => edits.push(id), openCalendar: date => calendarDates.push(date), newDocument: () => documents++});
    up.mapped = true; up.emit('notify::mapped');
    flushRenders();
    assert(up._actions[0].child.gicon instanceof Gio.FileIcon && up._actions[0].child.gicon.get_file().query_exists(null),
        'New event uses the bundled calendar-plus glyph');
    assert(up._actions[1].child.gicon instanceof Gio.FileIcon &&
        up._actions[1].child.gicon.get_file().get_basename() === 'andromeda-task-new-symbolic.svg' &&
        up._actions[1].child.gicon.get_file().query_exists(null), 'New task uses the bundled check-circle with plus');
    assert(up._actions[2].child.gicon instanceof Gio.FileIcon &&
        up._actions[2].child.gicon.get_file().get_basename() === 'andromeda-document-new-symbolic.svg', 'New document uses the matching bundled page-plus glyph');
    const tooltip = shell.layoutManager.uiGroup.children.at(-1);
    const newEvent = up._actions[0];
    assert(tooltip.style_class === 'andromeda-widget-tooltip' && !tooltip.visible && newEvent.track_hover &&
        up._refreshButton.track_hover, 'Up next icon buttons carry a hidden hover tooltip');
    trackStyleClasses(up);
    trackStyleClasses(tooltip);
    up.add_style_class_name('andromeda-widget-light');
    ui.setShellVariant(false);
    Object.assign(newEvent, {x: 100, y: 500, width: 56, height: 56, hover: true, mapped: true});
    tooltip.get_preferred_width = () => [0, 80];
    const beforeHover = timerId;
    newEvent.emit('notify::hover');
    assert(!tooltip.visible && timers.has(beforeHover + 1), 'Up next tooltips wait for a hover delay');
    timers.get(beforeHover + 1)(); timers.delete(beforeHover + 1);
    assert(tooltip.visible && tooltip.text === 'New event' && tooltip.x === 88 && tooltip.y === 564,
        'Up next tooltip names the hovered button, centered below it');
    assert(!tooltip.has_style_class_name('andromeda-widget-tooltip-light'),
        'A dark palette uses the dark tooltip style under a widget with the permanent light class');
    ui.setShellVariant(true);
    newEvent.emit('notify::hover');
    timers.get(timerId)(); timers.delete(timerId);
    assert(tooltip.has_style_class_name('andromeda-widget-tooltip-light'),
        'The light palette gives the next tooltip its light style');
    ui.setShellVariant(null);
    newEvent.emit('clicked', 1);
    assert(!tooltip.visible, 'Clicking hides the Up next tooltip');
    const beforeLeave = timerId;
    newEvent.emit('notify::hover');
    newEvent.hover = false; newEvent.emit('notify::hover');
    assert(timerId === beforeLeave + 1 && !timers.has(beforeLeave + 1) && !tooltip.visible,
        'Leaving an Up next button before the delay cancels its tooltip');
    const pillAlignment = control => {
        const row = control.child, title = control._rowTitle;
        return row.x_expand && row.x_align === clutter.ActorAlign.FILL && title.x_expand &&
            title.x_align === clutter.ActorAlign.FILL && title.min_width === 0 && title.clutter_text.ellipsize === Pango.EllipsizeMode.END;
    };
    assert([up._taskButton, ...up._fileButtons].every(pillAlignment),
        'task and recent pill contents fill their buttons with expanding, ellipsized labels');
    up._taskButton.emit('clicked', 1);
    assert(edits.at(-1) === task.id, 'Up next opens the selected checklist in editNote');
    assert(up._taskText.text === 'Next task: First line Second line Third line Fourth line' &&
        up._taskButton.accessible_name === up._taskText.text && taskStore.notes.get(task.id).checklist[0].text === taskText,
        'Up next flattens the task pill and its accessible name while preserving the stored checklist item');
    const pillLayout = Pango.Layout.new(PangoCairo.FontMap.get_default().create_context());
    const pillFont = Pango.FontDescription.from_string('Sans');
    pillLayout.set_text(up._taskText.text, -1);
    pillLayout.set_ellipsize(up._taskText.clutter_text.ellipsize);
    for (const scale of [1, 1.667, 2]) {
        pillLayout.set_width(Math.round(120 * scale) * Pango.SCALE);
        for (const textScale of [1.25, 1.5]) {
            pillFont.set_absolute_size(14 * textScale * scale * Pango.SCALE);
            pillLayout.set_font_description(pillFont);
            assert(pillLayout.get_line_count() === 1 && pillLayout.is_ellipsized(),
                `Up next task pill ellipsizes on one line at ${scale}× display and ${textScale}× text`);
        }
    }
    const eventSummary = 'Project review\u2028 Room 4';
    event.summary = eventSummary;
    eventSource.emit('changed'); flushRenders();
    assert(up._eventTitle.text === 'Project review Room 4' && glance._eventTitle.text === up._eventTitle.text &&
        event.summary === eventSummary, 'Up next and At a Glance flatten their event rows while preserving the event summary');
    up._actions[0].emit('clicked', 1); up._actions[1].emit('clicked', 1); up._actions[2].emit('clicked', 1);
    assert(calendarDates.at(-1) === now && documents === 1 && taskStore.notes.get(edits.at(-1)).checklist.length === 0,
        'Up next actions open today, create an empty checklist and launch a new document');
    task.checklist[0].checked = true; up._render(); up._taskButton.emit('clicked', 1);
    assert(up._taskText.text === 'No tasks' && edits.at(-1) !== task.id && taskStore.notes.get(edits.at(-1)).checklist.length === 0,
        'No tasks creates and edits an empty checklist');
    assert(pillAlignment(up._taskButton), 'No tasks retains the same leading circle and expanding text layout');
    const timerCount = timers.size, requestsBeforeRefresh = eventSource.requests.length;
    up._refreshButton.emit('clicked', 1);
    assert(refreshes === 1 && eventSource.requests.length === requestsBeforeRefresh + 1 && timers.size === timerCount &&
        up._refreshButton.child.animations.at(-1).rotation_angle_z === 360 && up._refreshButton.child.animations.at(-1).duration === 300,
    'Refresh forces the shared calendar range, refreshes recents and eases one turn with no new timer');
    event.summary = ''; up._render();
    assert(up._eventTitle.text === 'Untitled event', 'an untitled event retains its countdown and event state');
    event.summary = 'Review'; up._render();
    let paints = 0;
    up._badge.queue_repaint = () => paints++;
    up._render(); up._render();
    assert(paints === 0, 'unchanged minute/source updates do not repaint the badge');
    now.setMinutes(1); up._render();
    assert(paints === 1 && up._countdown.number === '59' && up._countdown.unit === 'min', 'countdown changes repaint once');
    now.setMinutes(0);
    const previewNext = new dashboard.UpNextWidget({...context, eventSource, noteStore: taskStore, preview: true, newDocument: null});
    const watched = [users.size, ticks.size, eventSource.users.size].join();
    previewNext.mapped = true; previewNext.emit('notify::mapped');
    flushRenders();
    assert([users.size, ticks.size, eventSource.users.size].join() === watched &&
        previewNext._badge.accessible_name === '2 days' && previewNext._eventTitle.text === 'Team lunch' &&
        previewNext._eventTime.text === '12:30 PM' && previewNext._taskText.text === 'Next task: Reply to Sam' &&
        previewNext._records.length === 2 && previewNext._actions.every(control => !control.reactive && !control.can_focus),
    'picker preview supplies the complete sample without subscribing or activating controls');
    const icons = [up._badgeIcon, up._refreshButton.child, up._taskButton._circleIcon,
        ...up._fileButtons.map(button => button._circleIcon), ...up._actions.map(button => button.child)];
    assert(icons.every(icon => icon instanceof DeskIcon), 'all Up next icons defer their scale-driven texture replacement');
    const firstIconIdle = timerId;
    for (const resourceScale of [1.667, 2]) {
        scale = resourceScale;
        for (const icon of icons) icon.vfunc_resource_scale_changed();
    }
    assert(timerId === firstIconIdle + icons.length && icons.every(icon => icon.renderScale === undefined),
        'scale changes during traversal schedule one idle per icon without replacing textures synchronously');
    for (const [i, icon] of icons.entries()) {
        const id = firstIconIdle + i + 1;
        const refresh = timers.get(id);
        timers.delete(id);
        assert(refresh() === GLib.SOURCE_REMOVE && icon.renderScale === 2,
            'Up next icon refresh reads the latest scale outside traversal');
    }
    scale = 1;
    up.vfunc_allocate({get_width: () => 392, get_height: () => 496});
    assert(!up._recent.visible && up._fileButtons.every(control => !control.visible && !control.can_focus && !control.reactive) &&
        renderIdles.has(up._renderIdle), 'allocating Recent rows defers mapping and input to an idle');
    flushRenders();
    assert(up._recent.visible && up._fileButtons.every(control => control.visible && control.can_focus && control.reactive),
        'visible file rows receive pointer and keyboard input after layout');
    const recentHeight = up._recent.get_preferred_height;
    up._recent.get_preferred_height = () => [0, 30];
    up.vfunc_allocate({get_width: () => 392, get_height: () => 470});
    flushRenders();
    assert(up._recent.visible && up._fileButtons[0].can_focus && !up._fileButtons[1].visible,
        'a larger Recent heading drops only the second row when one still fits');
    up._recent.get_preferred_height = recentHeight;
    up.vfunc_allocate({get_width: () => 392, get_height: () => 496});
    flushRenders();
    up.vfunc_allocate({get_width: () => 272, get_height: () => 368});
    assert(up._fileButtons.every(control => control.visible && control.can_focus && control.reactive &&
        control.clip_to_allocation && control.box.y2 === control.box.y1),
    'dropping Recent rows gives them empty clipped allocations and defers unmapping');
    flushRenders();
    assert(!up._recent.visible && up._fileButtons.every(control => !control.visible && !control.can_focus && !control.reactive),
        'dropped file rows leave the stage and have no keyboard or pointer targets at minimum size');
    up._context.noteItem = {w: 3, h: 4};
    up.vfunc_allocate({get_width: () => 368, get_height: () => 800});
    assert(up._title.box.y1 === 12 && up._actions.every(control => control.box.y2 === 788),
        'a tall minimum-span card anchors its header and actions to the card instead of a capped content box');
    for (const card of [up, previewNext]) {
        card._context.noteItem = card === up ? {w: 4, h: 5} : undefined;
        for (const scaleValue of [1, 1.667, 2]) {
            scale = scaleValue;
            card.vfunc_allocate({get_width: () => 392 * scaleValue, get_height: () => 496 * scaleValue});
            flushRenders();
            assert(card._fileButtons.every(control => control.visible && control.box.y2 > control.box.y1) &&
                card._badge.scale_x === 1 && (card._badge.box.x2 - card._badge.box.x1) / scaleValue >= 140,
            '4x5 live cards and previews keep both Recent rows and a badge of at least 140dp at each scale');
            assert(Math.abs((card._badge.box.x2 - card._badge.box.x1) / scaleValue - 392 * 0.37) < 1e-6 &&
                Math.abs((card._refreshButton.box.x2 - card._refreshButton.box.x1) / scaleValue - 32) < 1e-6 &&
                Math.abs((card._refreshButton.box.y2 - card._refreshButton.box.y1) / scaleValue - 32) < 1e-6 &&
                [card._taskButton, ...card._fileButtons].every(control =>
                    Math.abs((control.box.y2 - control.box.y1) / scaleValue - 44) < 1e-6) &&
                card._actions.every(control => Math.abs((control.box.y2 - control.box.y1) / scaleValue - 56) < 1e-6),
            'native actor allocations use the 37% badge, 32dp refresh, 44dp pills and 56dp action buttons');
            const last = card._fileButtons[1].box;
            assert(Math.abs((card._badge.box.y1 - card._title.box.y2) - (card._actions[0].box.y1 - last.y2)) < 1e-6,
                '4x5 actors retain the centered middle block');
        }
    }
    assert(css.includes('.andromeda-widget-up-next-pill { padding: 6px 8px;') &&
        css.includes('.andromeda-widget-up-next-circle { width: 32px; height: 32px;') &&
        css.includes('.andromeda-widget-up-next-refresh.andromeda-widget-local-action { width: 32px; height: 32px;'),
    'St preferred sizes match 44dp pills with 32dp circles and a 32dp refresh button');
    const paintBadge = new Function('ink', 'text', 'Pango', 'cookiePoints',
        `return ({${read('lib/widgets/dashboard.js').match(/^    _paintBadge\([\s\S]*?^    \}/mu)[0]}})._paintBadge;`)(
        (cr) => cr.setSourceRGBA(0.4, 0.3, 0.8, 1), (...args) => paintedText.push(args), Pango, cookiePoints);
    const paintedText = [];
    for (const size of [120, 392 * 0.37]) {
        const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, Math.ceil(size), Math.ceil(size));
        paintBadge.call({_countdown: {number: '2', unit: 'days'}, _badge: {
            get_surface_size: () => [size, size], get_context: () => new Cairo.Context(surface)}});
        const [number, unit] = paintedText.splice(0);
        assert(Math.abs(number[5] - size * 0.30) < 1e-6 && Math.abs(unit[5] - size * 0.15) < 1e-6,
            'painted badge number and unit scale to 30% and 15% of its new height');
    }
    scale = 1;
    up._taskButton._circleIcon.vfunc_resource_scale_changed();
    const pendingIcon = timerId;
    up.destroy(); previewNext.destroy();
    assert(!timers.has(pendingIcon) && !renderIdles.size,
        'destroy cancels pending icon updates and Recent row input changes');

    const definitions = [[recent, [2, 2], [8, 8]], [collections, [3, 3], [8, 8]], [actions, [4, 1], [8, 8]],
        [favorites, [4, 1], [8, 8]], [photo, [2, 2], [8, 8]],
        [dashboardActor, [3, 4], [4, 6]], [glance, [4, 1], [8, 2]]];
    for (const s of [1, 1.667, 2]) {
        scale = s;
        for (const [actor, min, max] of definitions) {
            for (let cols = min[0]; cols <= max[0]; cols++) {
                for (let rows = min[1]; rows <= max[1]; rows++) {
                    const w = (80 + (cols - 1) * DESKTOP_PITCH) * s, h = (80 + (rows - 1) * DESKTOP_PITCH) * s;
                    actor.vfunc_allocate({get_width: () => w, get_height: () => h});
                    assert(actor.children.every(child => !child.visible || child.box && child.box.x1 >= 0 && child.box.y1 >= 0 &&
                        child.box.x2 <= w + 1e-6 && child.box.y2 <= h + 1e-6 && child.box.x2 >= child.box.x1 && child.box.y2 >= child.box.y1),
                    `${actor.constructor.name}/${cols}x${rows}/${s}: owned child allocations stay inside the card`);
                }
            }
        }
    }
    for (const actor of [recent, collections, actions, preview, defaults, favorites, photo, dashboardActor, glance]) actor.destroy();
    assert(!users.size && !timers.size && !ticks.size && !eventSource.users.size && eventSource.requestRange === originalRange,
        'part B teardown releases file/contact sources, timers, weather idles, clocks and EDS range overrides');
    assert(!renderIdles.size, 'part B teardown also removes all pending dashboard idles');
}

// Rev 10: real GLib XBEL/vCards and asynchronous Gio IO, without a Shell,
// contacts service, user's recents, settings changes or external launches.
{
    const bookmarks = new GLib.BookmarkFile();
    const visited = GLib.DateTime.new_from_iso8601('2026-11-11T09:00:00Z', null);
    for (const [uri, privateEntry, timestamp] of [['file:///one.txt', false, visited],
        ['file:///two.txt', false, visited.add_hours(1)], ['file:///private.txt', true, visited.add_hours(2)],
        ['https://example.com/remote.txt', false, visited.add_hours(3)]]) {
        bookmarks.set_mime_type(uri, 'text/plain');
        bookmarks.set_is_private(uri, privateEntry);
        bookmarks.set_visited_date_time(uri, timestamp);
        bookmarks.add_application(uri, 'andromeda-test', 'true %u');
    }
    assert(parseRecents(bookmarks.to_data()).map(entry => entry.uri).join() === 'file:///two.txt,file:///one.txt',
        'XBEL recents are local, non-private and ordered by visit time');
    assert(parseRecents('<xbel version="1.0"/>').length === 0, 'an empty XBEL file has a clear empty result');
    assert(localFolder('~/Pictures').get_path() === `${GLib.get_home_dir()}/Pictures` && localFolder('file:///home/test').get_path() === '/home/test',
        'folder configuration normalizes tilde and native file URIs');
    const records = [
        {name: 'Photo', mime: 'image/jpeg', modified: 10, date: +new Date(2024, 10, 11) / 1000},
        {name: 'PDF', mime: 'application/pdf', modified: 20, date: +new Date(2025, 10, 10) / 1000},
        {name: 'Folder', mime: 'inode/directory', directory: true, modified: 2, date: +new Date(2026, 10, 11) / 1000},
        {name: 'Leap day', mime: 'image/png', modified: 30, date: +new Date(2024, 1, 29) / 1000},
    ];
    assert(fileRule(records, 'images').map(record => record.name).join() === 'Folder,Leap day,Photo',
        'image rules preserve folder drill-down and order files by recency');
    assert(fileRule(records, 'documents').map(record => record.name).join() === 'Folder,PDF', 'document rules use MIME types');
    assert(onThisDay(records, new Date(2026, 10, 11)).map(record => record.name).join() === 'Photo',
        'On this day requires the same local month/day and an earlier year');
    assert(onThisDay(records, new Date(2028, 1, 29))[0].name === 'Leap day' && !onThisDay(records, new Date(2027, 1, 28)).length,
        'leap-day photos do not appear on February 28');
    const {default: EBookContacts} = await import('gi://EBookContacts?version=1.2');
    const card = EBookContacts.Contact.new_from_vcard('BEGIN:VCARD\nVERSION:3.0\nUID:person-1\nFN:Alex Rivera\n' +
        'EMAIL:alex@example.com\nTEL:+1 (555) 123-4567\nX-FOLKS-FAVOURITE:true\nPHOTO;ENCODING=b;TYPE=PNG:aGVsbG8=\nEND:VCARD');
    const contact = contactRecord(card, 'book-1');
    assert(contact.id === 'book-1:person-1' && contact.name === 'Alex Rivera' && contact.favorite && contact.avatar instanceof Gio.BytesIcon,
        'real EDS vCard extracts stable per-book identity, Folks favorite and embedded avatar');
    assert(contactActions(contact, () => null).length === 0, 'no contact actions appear without installed handlers');
    assert(contactActions(contact, scheme => scheme === 'mailto').map(action => action.uri).join() === 'mailto:alex%40example.com',
        'email action is escaped and requires a mailto handler');
    assert(contactActions(contact, () => true)[1].uri === 'tel:+15551234567', 'call action sanitizes a telephone number');
    const empty = contactRecord(EBookContacts.Contact.new_from_vcard('BEGIN:VCARD\nVERSION:3.0\nUID:x\nFN:Empty\nEND:VCARD'), 'b');
    assert(!empty.avatar && !empty.favorite && !contactActions(empty, () => true).length, 'missing avatar/addresses get honest fallback state');

    // Rev 28: real vCard birthdays and Folks-compatible stable identities.
    {
        for (const value of ['1990-11-14', '--11-14', '19901114']) {
            const parsed = contactRecord(EBookContacts.Contact.new_from_vcard(
                `BEGIN:VCARD\nVERSION:3.0\nUID:person-1\nFN:Jamie\nBDAY:${value}\nEND:VCARD`), 'book-1');
            assert(JSON.stringify(parsed.birthday) === JSON.stringify({month: 11, day: 14}), `${value}: BDAY month and day survive EDS parsing`);
            assert(parsed.sourceUid === 'book-1' && parsed.contactUid === 'person-1' &&
                parsed.individualId === 'db1f662f09b5ae4bf164ce3d3e9427f87b282a28',
            'known Folks EDS persona UID eds:book-1:person-1 hashes to its individual id');
        }
        assert(contactsData.contactIndividualId('book:one\\two', 'person:three\\four') === 'f1e4535d4ff21b1eeb029b693659ac968f3836b9',
            'Folks UID escaping doubles backslashes and escapes component colons before SHA-1');
        for (const invalid of ['', '2026-02-29', '1900-02-29', '2026-04-31', '--02-30', '--00-14', '--11-00',
            '--13-01', '0000-01-01', '20261132', '2026-1-14', '2026-11-14T12:00:00Z'])
            assert(contactsData.contactBirthday(invalid) === null, `${invalid}: malformed or impossible birthday is ignored`);
        for (const leap of ['2000-02-29', '--02-29', '20240229'])
            assert(contactsData.contactBirthday(leap).day === 29, 'valid leap birthdays retain February 29');
        const person = {phone: '+1 (555) #*123', email: 'a@example.com'};
        const actions = contactsData.individualContactActions;
        assert(actions(person, () => true).map(action => action.name).join() === 'Call,Message' &&
            actions(person, () => true)[1].uri === 'sms:+1555%23*123', 'phone contacts prefer call/message, sanitizing and escaping the same number');
        for (const scheme of ['tel', 'sms', 'mailto'])
            assert(actions(person, candidate => candidate === scheme).map(action => action.name).join() ===
                ({tel: 'Call', sms: 'Message', mailto: ''})[scheme], `${scheme}: phone actions require their own scheme handlers`);
        assert(actions({email: 'a@example.com'}, () => true)[0].uri === 'mailto:a%40example.com' &&
            !actions({email: 'a@example.com'}, () => false).length && !actions({}, () => true).length,
        'email-only contacts get one handled Email action; missing data or handlers get none');
        assert(contactActions(person, () => true).map(action => action.name).join() === 'Email,Call',
            'Favorite contacts retains its original Email/Call actions');
        const entry = widgetDefinition('contact');
        assert(entry.title === 'Individual contact' && entry.description === 'View details and reach out to a specific contact' &&
            entry.app === 'Contacts' && entry.available() && entry.keepAspect && entry.spans.join() === '2,2' &&
            entry.minSpans.join() === '2,2' && entry.maxSpans.join() === '2,2', 'Individual contact picker metadata and fixed 2×2 bounds');
    }

    const directory = Gio.File.new_for_path(GLib.dir_make_tmp('andromeda-widget-files-XXXXXX'));
    const textFile = directory.get_child('report.txt'), imageFile = directory.get_child('photo.png');
    const hiddenFile = directory.get_child('.private.txt'), alias = directory.get_child('linked.png'), album = directory.get_child('Album');
    textFile.replace_contents('Report', null, false, Gio.FileCreateFlags.NONE, null);
    imageFile.replace_contents('fake png; metadata only', null, false, Gio.FileCreateFlags.NONE, null);
    hiddenFile.replace_contents('hidden', null, false, Gio.FileCreateFlags.NONE, null);
    alias.make_symbolic_link(imageFile.get_path(), null);
    album.make_directory(null);
    const inside = album.get_child('inside.png');
    inside.replace_contents('another image metadata fixture', null, false, Gio.FileCreateFlags.NONE, null);
    const complete = source => new Promise((resolve, reject) => {
        const timeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 5000, () => { reject(new Error('file source timed out')); return GLib.SOURCE_REMOVE; });
        let release;
        const changed = () => {
            if (source.loading) return;
            GLib.source_remove(timeout);
            resolve(() => release());
        };
        release = source.ref(changed);
    });
    try {
        const source = new LocalFilesSource(directory.get_path());
        assert(!source._monitors.length && !source._cancellable, 'file source constructor performs no IO');
        const release = await complete(source);
        assert(source.records.length === 3 && source.records[0].directory && !source.records.some(record => record.name.startsWith('.') || record.name === 'linked.png'),
            'Gio directory enumeration excludes hidden/symlink files and preserves folders');
        // GIO only hands out inotify monitors while the user has inotify instances left;
        // on a machine that has run out (many nested shells) it polls or fails instead.
        let inotify = false;
        try {
            const probe = directory.monitor_directory(Gio.FileMonitorFlags.NONE, null);
            inotify = probe.constructor.$gtype.name === 'GInotifyFileMonitor';
            probe.cancel();
        } catch { /* no local file monitor type: inotify exhausted */ }
        if (inotify)
            assert(source._monitors.length === 2 && !source.error, 'a mapped source watches its folder and parent without polling');
        else
            print('widgets: SKIP folder-monitor check, inotify is exhausted on this machine (not a widget failure)');
        release(); release();
        assert(!source._monitors.length && !source._cancellable && !source._idle, 'last release cancels monitors/IO and is idempotent');
        const photos = new LocalFilesSource(directory.get_path(), {photos: true});
        const releasePhotos = await complete(photos);
        assert(photos.records.map(record => record.name).sort().join() === 'inside.png,photo.png', 'photo source reads nested local albums, with no symlink traversal');
        releasePhotos();
        const recent = new LocalFilesSource();
        const xbel = directory.get_child('recents.xbel');
        const local = new GLib.BookmarkFile();
        for (const file of [textFile, directory.get_child('deleted.txt')]) {
            local.set_mime_type(file.get_uri(), 'text/plain'); local.add_application(file.get_uri(), 'test', 'true %u');
        }
        xbel.replace_contents(local.to_data(), null, false, Gio.FileCreateFlags.NONE, null);
        recent._start = function () { this._file = xbel; this.refresh(); };
        const releaseRecent = await complete(recent);
        assert(recent.records.length === 1 && recent.records[0].uri === textFile.get_uri(), 'real XBEL loading drops deleted entries after async metadata validation');
        releaseRecent();
        const recentRecords = recent.records, recentCallbacks = [];
        const unrefRecent = recent.ref(() => recentCallbacks.push([...recent.records]));
        assert(recent.records.length === 1 && recent.records === recentRecords && recentCallbacks[0]?.length === 1,
            'a stopped Recent source immediately reuses its records and its first callback is non-empty');
        const finishRecent = await complete(recent);
        finishRecent(); unrefRecent();
        xbel.replace_contents('<xbel version="1.0"/>', null, false, Gio.FileCreateFlags.NONE, null);
        const clearRecent = await complete(recent);
        assert(!recent.records.length, 'a completed empty Recent scan replaces the retained records');
        clearRecent(); xbel.delete(null);
        const cancelled = new LocalFilesSource(directory.get_path());
        let changes = 0;
        const stop = cancelled.ref(() => changes++); stop();
        const before = changes;
        await new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 20, () => { resolve(); return GLib.SOURCE_REMOVE; }));
        assert(changes === before && !cancelled.records.length, 'late Gio completion cannot publish into an unmapped source');
        assert(filesSource(directory.get_path()) === filesSource(directory.get_path()), 'mapped consumers share the same folder source');
        const cached = filesSource(directory.get_path());
        const unref = await complete(cached), retained = cached.records;
        unref();
        assert(!cached._monitors.length && !cached._cancellable && !cached._idle && cached.records === retained,
            'last shared release retains only file data while stopping monitors, IO and debounce timers');
        textFile.delete(null);
        const restarted = filesSource(directory.get_path()), callbacks = [];
        assert(restarted !== cached && restarted.records.length === 3 && restarted.records === retained,
            'a new shared source is seeded with the last stopped records before it is referenced');
        const unrefRestarted = restarted.ref(() => callbacks.push([...restarted.records]));
        assert(restarted.loading && restarted.records === retained && callbacks[0]?.length === 3,
            'the first callback during a shared restart retains all records while the new scan loads');
        const finishRestarted = await complete(restarted);
        assert(restarted.records.length === 2 && !restarted.records.some(record => record.uri === textFile.get_uri()),
            'the completed background scan replaces cached files and removes deleted entries');
        finishRestarted(); unrefRestarted();
        assert(!filesSource(directory.get_path(), {photos: true}).records.length && !filesSource(album.get_path()).records.length,
            'stopped file records are isolated by folder and source options');
        textFile.replace_contents('Report', null, false, Gio.FileCreateFlags.NONE, null);
    } finally {
        for (const file of [textFile, imageFile, hiddenFile, alias, inside, album]) file.delete(null);
        directory.delete(null);
    }

    // EDS callbacks are controlled here; no user's address book is opened.
    class Emitter {
        constructor() { this.signals = new Map(); this.next = 0; }
        connect(name, callback) { this.signals.set(++this.next, {name, callback}); return this.next; }
        disconnect(id) { this.signals.delete(id); }
        emit(name, value) { for (const signal of [...this.signals.values()]) if (signal.name === name) signal.callback(this, value); }
    }
    const registry = new Emitter(), view = new Emitter();
    const heldRegistry = Object.assign(new GObject.Object(), {list_sources: () => [{get_uid: () => 'book'}], check_enabled: () => true,
        connect: registry.connect.bind(registry), disconnect: registry.disconnect.bind(registry)});
    Object.assign(view, {start() { this.emit('objects-added', [card]); }, stop() { this.stopped = true; }});
    const client = {get_view(_query, _token, callback) { callback(this, {}); }, get_view_finish() { return [true, view]; }};
    const load = async () => [{default: {SOURCE_EXTENSION_ADDRESS_BOOK: 'Address Book', SourceRegistry: {
        new(_token, callback) { callback(null, {}); }, new_finish() { return heldRegistry; },
    }}}, {default: {BookClient: {connect(_book, _wait, _token, callback) { callback(null, {}); }, connect_finish() { return client; }}}}];
    const contacts = new ContactsSource(load);
    const releaseContacts = contacts.ref(() => {});
    for (let i = 0; i < 12; i++) await Promise.resolve();
    assert(contacts.available && contacts.records[0]?.name === 'Alex Rivera' && view.signals.size === 3, 'an EDS book view supplies live contacts and availability');
    view.emit('objects-removed', ['person-1']);
    assert(!contacts.records.length, 'EDS removals update contact cards without polling');
    releaseContacts();
    assert(view.stopped && !view.signals.size && !registry.signals.size && !contacts.available, 'last EDS release stops views, registry watches and availability');
    let resolveLoad;
    const late = new ContactsSource(() => new Promise(resolve => { resolveLoad = resolve; }));
    const releaseLate = late.ref(() => {}); releaseLate();
    resolveLoad(await load());
    for (let i = 0; i < 12; i++) await Promise.resolve();
    assert(!late.available && !late._registry && !late._views.length, 'late EDS startup cannot reconnect a released source');
}

// Image decoding stays in bounded helper processes; Shell actors own cancellation.
{
    const firstPixel = image => GLib.Bytes.new_from_bytes(image.bytes, 0, 3).get_data();
    const startsRed = image => {
        const [red, green] = firstPixel(image);
        return red === 255 && green === 0;
    };
    // Some builds route even XPM through glycin, which needs D-Bus outside this sandbox.
    const file = Gio.File.new_for_path(GLib.build_filenamev([GLib.dir_make_tmp('andromeda-widget-image-XXXXXX'), 'photo.xpm']));
    file.replace_contents(`/* XPM */\nstatic char *photo[] = {"40 20 1 1", "a c #ff0000",\n${
        Array.from({length: 20}, () => `"${'a'.repeat(40)}"`).join(',\n')}};`, null, false, Gio.FileCreateFlags.NONE, null);
    let nativeImage;
    try { nativeImage = await decodeImage(file, 8, new Gio.Cancellable()); } catch (error) {
        if (!/D-Bus error:.*Operation not permitted/su.test(error.message)) throw error;
        print('widgets: native image decode unavailable (glycin requires D-Bus access outside this sandbox); testing helper transport with raw pixels');
    }
    if (nativeImage)
        assert(nativeImage.width === 8 && nativeImage.height === 4 && startsRed(nativeImage),
            'real helper decodes a local image into bounded aspect-preserving raw pixels');

    // Exercise the helper's sizing even when the sandbox blocks glycin.
    const runSizing = new Function('GdkPixbuf', 'Gio', 'GioUnix', 'globalThis', 'greeterDimensionsFit',
        'coverRangeCrop', 'imageByteLimit', 'orientationSwapsAxes', 'sampleDimensions',
        'quantizePixbuf', 'seedColors', 'printerr', 'System', plain(read('lib/widgets/imageDecode.js')));
    let orientation = null;
    const pixbuf = (width, height) => {
        const image = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, false, 8, width, height);
        image.fill(0xff0000ff);
        if (orientation)
            image.set_option('orientation', orientation);
        return image;
    };
    let opens = 0, defaultDecodes = 0, resizes = 0, pixelDecodes = 0;
    let metadata = ['xpm', 40, 20];
    let cropSource, loaderSize;
    const scaled = (width, height) => {
        const [, w, h] = metadata;
        const scale = Math.min(width === -1 ? Infinity : width / w, height === -1 ? Infinity : height / h);
        return pixbuf(Math.max(1, Math.round(w * scale)), Math.max(1, Math.round(h * scale)));
    };
    const sizing = {
        Colorspace: GdkPixbuf.Colorspace,
        InterpType: GdkPixbuf.InterpType,
        Pixbuf: {
            get_file_info: () => metadata,
            new: (...args) => GdkPixbuf.Pixbuf.new(...args),
            new_from_bytes(...args) {
                const image = GdkPixbuf.Pixbuf.new_from_bytes(...args);
                return {save_to_streamv(output, format, keys, values) {
                    output.write_all({image, format, keys, values});
                }};
            },
            new_from_stream: () => cropSource,
            new_from_stream_at_scale(_stream, width, height) { return scaled(width, height); },
            new_from_file_at_scale(_path, width, height, preserve) {
                defaultDecodes++;
                assert(preserve, 'the helper requests aspect-preserving scaling');
                return scaled(width, height);
            },
        },
        PixbufLoader: class {
            connect(signal, prepare) {
                assert(signal === 'size-prepared', 'shrink mode listens for the decoded dimensions');
                this.prepare = prepare;
            }
            write_bytes() {
                if (!this.written) {
                    this.prepare(this, ...metadata.slice(1));
                    pixelDecodes++;
                }
                this.written = true;
            }
            set_size(width, height) {
                resizes++;
                loaderSize = this.size = [width, height];
            }
            close() { this.closed = true; }
            get_pixbuf() {
                assert(this.written && this.closed, 'the loader is fed and closed before taking its pixbuf');
                const [width, height] = this.size ?? metadata.slice(1);
                if (!cropSource)
                    return pixbuf(width, height);
                return cropSource.width === width && cropSource.height === height ? cropSource
                    : cropSource.scale_simple(width, height, GdkPixbuf.InterpType.BILINEAR);
            }
        },
    };
    let inputBytes = null, inputFile = file;
    const sizingIO = {FileType: Gio.FileType, FileQueryInfoFlags: Gio.FileQueryInfoFlags, File: {
        new_for_uri(uri) {
            const source = Gio.File.new_for_uri(uri);
            return {
                is_native: () => source.is_native(), get_path: () => source.get_path(),
                query_info(...args) {
                    const info = source.query_info(...args);
                    if (inputBytes !== null) info.set_size(inputBytes);
                    return info;
                },
                read: token => { opens++; return source.read(token); },
            };
        },
    }};
    const helperDecode = (size, ...mode) => {
        const writes = [];
        let stderr;
        runSizing(sizing, sizingIO, {OutputStream: class { write_all(bytes) { writes.push(bytes); } }},
            {ARGV: [inputFile.get_uri(), String(size), ...mode]}, greeterDimensionsFit, coverRangeCrop,
            imageByteLimit, orientationSwapsAxes, sampleDimensions, quantizePixbuf, seedColors,
            message => { stderr = message; }, {exit(code) {
                assert(code === 1, 'The child reports rejected input with exit status 1');
                throw new Error(stderr);
            }});
        if (mode[0] === 'cover-jpeg') {
            assert(writes.length === 1, 'cover export sends only the encoder output');
            return writes[0];
        }
        const header = JSON.parse(new TextDecoder().decode(writes[0]));
        return writes.length === 1 ? header : {...header, bytes: new GLib.Bytes(writes[1])};
    };
    const enlarged = helperDecode(80);
    assert(enlarged.width === 80 && enlarged.height === 40 && defaultDecodes === 1 && opens === 0,
        'default widget decoding still scales up through the file decoder');
    const small = helperDecode(80, 'shrink');
    assert(small.width === 40 && small.height === 20 && opens === 1 && resizes === 0,
        'shrink mode opens a small image once and preserves its native size');
    const large = helperDecode(8, 'shrink');
    assert(large.width === 8 && large.height === 4 && opens === 2 && resizes === 1 && defaultDecodes === 1,
        'shrink mode opens a large image once and caps its long side during size preparation');
    metadata = ['png', 3000, 3750];
    let coverError;
    try {
        helperDecode(5600, 'cover', '6400', 'raw');
    } catch (error) {
        coverError = error;
    }
    assert(coverError?.message === 'The greeter wallpaper dimensions are too large' && opens === 2,
        'a 5600×6400 display crop exceeds the greeter pixel budget before the decode stream opens');

    // The 8K case tests sizing and the crop rectangle without allocating either raster.
    metadata = ['png', 4096, 4096];
    let cropRect;
    cropSource = {
        width: 4096, height: 4096,
        new_subpixbuf(...rect) {
            cropRect = rect;
            return {width: rect[2], height: rect[3], has_alpha: false, scale() {}};
        },
    };
    const createPixbuf = sizing.Pixbuf.new;
    sizing.Pixbuf.new = (_space, alpha, _bits, width, height) => ({
        width, height, has_alpha: alpha, rowstride: width * 3, get_pixels: () => new Uint8Array(0),
    });
    const squareCover = helperDecode(7680, 'cover', '4320', 'raw');
    sizing.Pixbuf.new = createPixbuf;
    assert(squareCover.width === 7680 && squareCover.height === 4320 && cropRect.join() === '0,896,4096,2304',
        'a 7680×7680 intermediate within the edge limit is center-cropped when it exceeds the pixel budget');

    const checkEncoder = (width, height, cover) => {
        const {image, format, keys, values} = helperDecode(width, 'cover-jpeg', String(height));
        assert(format === 'jpeg' && keys.join() === 'quality' && values.join() === '92' &&
            image.width === cover.width && image.height === cover.height && image.read_pixel_bytes().equal(cover.bytes),
        'the quality-92 encoder receives exactly the old cover dimensions and pixels');
    };
    metadata = ['png', 1024, 4096];
    cropSource = pixbuf(1024, 4096);
    const portraitCover = helperDecode(2560, 'cover', '1600', 'raw');
    assert(portraitCover.width === 2560 && portraitCover.height === 1600,
        'a 1024×4096 portrait is center-cropped before scaling to cover 2560×1600');
    checkEncoder(2560, 1600, portraitCover);
    cropSource = null;
    metadata = ['png', 40, 20];
    // Beta 9.0.1 media and wallpaper callers send the same raw sample request.
    const legacySample = helperDecode(112, 'sample', '112', 'raw', '112');
    assert(legacySample.recognized === true && legacySample.width === 40 && legacySample.height === 20 &&
        legacySample.stride === 120 && legacySample.alpha === false && !('seed' in legacySample) &&
        legacySample.bytes.equal(new GLib.Bytes(pixbuf(40, 20).get_pixels())),
        'the previous release still receives the recognized sample header and unchanged pixel payload');
    metadata = [null, 0, 0];
    const unrecognizedSample = helperDecode(112, 'sample', '112', 'raw', '112');
    assert(JSON.stringify(unrecognizedSample) === '{"width":0,"height":0,"recognized":false}',
        'the previous release still receives a header-only reply for unrecognized samples');
    metadata = ['png', 40, 20];
    const seed = helperDecode(112, 'seed', '112', 'raw');
    assert(seed.seed === 0xffff0000 && Object.keys(seed).join() === 'seed',
        'the image helper quantizes the sample and returns only the seed');
    const normalCover = helperDecode(400, 'cover', '300');
    const rawNormalCover = helperDecode(400, 'cover', '300', 'raw');
    assert(normalCover.width === 600 && normalCover.height === 300 &&
        normalCover.bytes.equal(rawNormalCover.bytes),
        'a normal greeter cover keeps the same uncropped dimensions and pixels');
    checkEncoder(400, 300, normalCover);
    metadata = ['png', 3000, 60];
    cropSource = pixbuf(3000, 60);
    cropSource.new_subpixbuf(1440, 0, 120, 60).fill(0x00ff00ff);
    const cropped = helperDecode(400, 'cover-crop', '200');
    const pixelBytes = (image, x, y) => {
        const offset = y * image.stride + x * (image.alpha ? 4 : 3);
        return GLib.Bytes.new_from_bytes(image.bytes, offset, 3).get_data();
    };
    const pixel = (image, x, y) => pixelBytes(image, x, y).join();
    assert(cropped.width === 400 && cropped.height === 200 &&
        pixel(cropped, 0, 0) === '0,255,0' && pixel(cropped, 399, 199) === '0,255,0',
        'a 3000×60 image crops to its center 120×60 before scaling to the 400×200 card');
    const sameSize = helperDecode(120, 'cover-crop', '60');
    assert(sameSize.stride === 360 && sameSize.bytes.get_size() === 360 * 60,
        'a same-size crop sends compact rows even when its source rows are much wider');

    metadata = ['jpeg', 160, 90];
    orientation = '6';
    cropSource = pixbuf(160, 90);
    cropSource.new_subpixbuf(80, 0, 80, 90).fill(0x0000ffff);
    const rotated = helperDecode(400, 'cover-crop', '200');
    assert(rotated.width === 400 && rotated.height === 200 &&
        pixel(rotated, 200, 0) === '255,0,0' && pixel(rotated, 200, 199) === '0,0,255',
        'cover crop chooses its source region after rotation');
    cropSource = null;
    const assertSize = (image, width, height) => assert(image.width === width && image.height === height,
        `expected ${width}×${height}, got ${image.width}×${image.height}`);
    const orientedCover = helperDecode(400, 'cover', '200');
    assertSize(orientedCover, 400, 711);
    checkEncoder(400, 200, orientedCover);
    assertSize(helperDecode(400, 'cover', '200', 'raw'), 400, 225);
    assertSize(helperDecode(400, 'box', '200', 'orient', '400'), 113, 200);
    assertSize(helperDecode(400, 'box', '-1', 'orient', '400'), 400, 711);
    assertSize(helperDecode(400, 'box', '-1', 'raw'), 400, 225);
    assertSize(helperDecode(400), 225, 400);
    assertSize(helperDecode(80, 'shrink'), 45, 80);
    const [sampleWidth, sampleHeight] = sampleDimensions(160, 90, 112);
    assertSize(helperDecode(112, 'sample'), sampleHeight, sampleWidth);
    assertSize(helperDecode(112, 'sample', '112', 'raw'), sampleWidth, sampleHeight);
    const info = helperDecode(1, 'info', '1', 'orient', '1');
    assert(JSON.stringify(info) === '{"width":160,"height":90,"recognized":true}',
        'the previous release still receives a header-only size reply');
    orientation = null;
    metadata = ['xpm', 40, 20];
    const greeter = helperDecode(8, 'greeter-shrink');
    assert(greeter.width === 8 && greeter.height === 4, 'greeter shrink scales artwork within the native bounds');
    const priorDecodes = pixelDecodes;
    for (const dimensions of [[8193, 4], [4097, 8192]]) {
        metadata = ['png', ...dimensions];
        let shrinkError;
        try {
            helperDecode(1024, 'greeter-shrink');
        } catch (error) {
            shrinkError = error;
        }
        assert(shrinkError?.message === 'The greeter wallpaper dimensions are too large' && pixelDecodes === priorDecodes,
            `${dimensions.join('×')} exceeds the greeter native bounds and is rejected before pixel decoding`);
    }
    metadata = ['png', 8193, 4];
    const ordinary = helperDecode(1024, 'shrink');
    assert(ordinary.width === 1024 && ordinary.height === 1, 'ordinary shrink still accepts oversized native dimensions');
    metadata = ['xpm', 40, 20];
    const withinImageBounds = (...mode) => {
        try {
            helperDecode(8, ...mode);
            return true;
        } catch (error) {
            if (error.message !== 'Image exceeds file bounds') throw error;
            return false;
        }
    };
    inputBytes = 40 * 1024 * 1024;
    assert(withinImageBounds(), 'the default helper mode accepts a 40 MiB image');
    inputBytes++;
    assert(['shrink', 'greeter-shrink', 'info', 'sample', 'box', 'png', 'cover-crop'].every(mode => !withinImageBounds(mode)) && !withinImageBounds(),
        'all non-cover helper modes reject images above 40 MiB');
    inputBytes = 128 * 1024 * 1024;
    assert(withinImageBounds('cover') && withinImageBounds('cover-jpeg'), 'both cover modes accept the 128 MiB export limit');
    inputBytes++;
    assert(!withinImageBounds('cover') && !withinImageBounds('cover-jpeg'), 'both cover modes reject images over the export limit');
    inputBytes = null;
    metadata = ['png', 100000, 250];
    assertSize(helperDecode(400, 'cover-crop', '200', 'orient', '304'), 400, 200);
    assert(loaderSize.join() === '81920,205', 'the pixel budget preserves the short edge of an extremely wide source');
    metadata = ['png', 100000, 700];
    const panoramaOpens = opens;
    let panoramaError;
    try {
        helperDecode(400, 'cover-crop', '200', 'orient', '304');
    } catch (error) {
        panoramaError = error;
    }
    assert(panoramaError?.message === 'Image exceeds decoded dimensions' && opens === panoramaOpens,
        'a media source above 64 Mi pixels is rejected before opening the loader');
    for (const minWidth of ['0', '401', '304.5']) {
        let sizeError;
        try {
            helperDecode(400, 'cover-crop', '200', 'orient', minWidth);
        } catch (error) {
            sizeError = error;
        }
        assert(sizeError?.message === 'Invalid image size' && opens === panoramaOpens,
            `invalid minimum width ${minWidth} is rejected before opening the loader`);
    }

    for (const [width, height, rect, outHeight] of [
        [5120, 2560, [0, 0, 5120, 2560], 200],
        [3000, 3000, [0, 513, 3000, 1974], 263],
        [30000, 400, [14600, 0, 800, 400], 200],
    ]) {
        const [crop, w, h] = coverRangeCrop(width, height, 304, 400, 200);
        assert(crop.join() === rect.join() && w === 400 && h === outHeight,
            `the ${width}×${height} source crops to ${rect} at 400×${outHeight}`);
    }

    const wideArt = file.get_parent().get_child('wide-art.png');
    const squareArt = file.get_parent().get_child('square-art.png');
    const regularArt = file.get_parent().get_child('regular-art.png');
    const [wide, squareArtPixels] = writeMediaArtFixtures(wideArt.get_path(), squareArt.get_path());
    const regular = writeArtFixture(regularArt.get_path(), 1280, 720, [
        [0, 0, 1280, 720, 0x000000ff],
        [0, 0, 16, 16, 0xff0000ff],
        [1264, 0, 16, 16, 0x00ff00ff],
        [0, 704, 16, 16, 0x0000ffff],
        [1264, 704, 16, 16, 0xffff00ff],
    ]);
    const red = '255,0,0', green = '0,255,0', blue = '0,0,255', yellow = '255,255,0';
    const assertPixels = (image, samples) => {
        for (const [x, y, color] of samples)
            assert(pixel(image, x, y) === color, `expected ${color} at ${x},${y}, got ${pixel(image, x, y)}`);
    };

    const tallArt = file.get_parent().get_child('tall-art.png');
    const tall = writeArtFixture(tallArt.get_path(), 1000, 5000, [
        [0, 0, 1000, 5000, 0xff0000ff],
        [0, 2187, 1000, 313, 0x00ff00ff],
        [0, 2500, 1000, 312, 0x0000ffff],
    ]);
    const checkTallCover = image => {
        assertSize(image, 2560, 1600);
        assertPixels(image, [[0, 0, green], [1280, 400, green], [1280, 1200, blue], [2559, 1599, blue]]);
    };
    inputFile = tallArt;
    metadata = ['jpeg', 5000, 1000];
    orientation = '6';
    cropSource = tall.rotate_simple(GdkPixbuf.PixbufRotation.COUNTERCLOCKWISE);
    cropSource.set_option('orientation', orientation);
    checkTallCover(helperDecode(2560, 'cover', '1600'));
    orientation = null;

    const fixtureCases = [
        [wideArt, wide, 400, 200, 304, 200, image => {
            assertPixels(image, [[2, 100, green], [45, 100, green], [51, 100, blue], [200, 100, blue],
                [348, 100, blue], [354, 100, yellow], [397, 100, yellow], [200, 2, '255,255,255'], [200, 197, '0,0,0']]);
            assert(pixel(image, 0, 100) !== red && pixel(image, 399, 100) !== red, 'wide crop excludes red columns');
        }],
        ...[[668, 334, 507, 80], [800, 400, 608, 96]].map(([width, height, minWidth, edge]) =>
            [wideArt, wide, width, height, minWidth, height, image =>
                assertPixels(image, [[edge - 1, height / 2, green], [edge + 1, height / 2, blue],
                    [width - edge - 2, height / 2, blue], [width - edge + 1, height / 2, yellow]])]),
        [squareArt, squareArtPixels, 400, 200, 304, 263, image => {
            assertPixels(image, [[200, 2, green], [200, 28, green], [200, 35, blue], [200, 228, blue],
                [200, 235, yellow], [200, 260, yellow]]);
            assert(pixel(image, 200, 0) !== red && pixel(image, 200, 262) !== red, 'square crop excludes red rows');
        }],
        [regularArt, regular, 400, 200, 304, 225, image =>
            assertPixels(image, [[0, 0, red], [399, 0, green], [0, 224, blue], [399, 224, yellow]])],
    ];
    let nativeMedia = true;
    for (const [source, original, width, height, minWidth, outHeight, checkPixels] of fixtureCases) {
        inputFile = source;
        metadata = ['png', original.width, original.height];
        cropSource = original;
        const image = helperDecode(width, 'cover-crop', String(height), 'orient', String(minWidth));
        assertSize(image, width, outHeight);
        checkPixels(image);
        if (nativeMedia) {
            const native = await decodeImage(source, width, new Gio.Cancellable(), {mode: 'cover-crop', height, minWidth})
                .catch(error => {
                    if (!/D-Bus error:.*Operation not permitted/su.test(error.message)) throw error;
                    return null;
                });
            if (native) {
                assertSize(native, width, outHeight);
                checkPixels(native);
            } else {
                nativeMedia = false;
            }
        }
    }
    print(nativeMedia ? 'widgets: native media crop fixtures PASS'
        : 'widgets: native media crop fixtures unavailable (glycin requires D-Bus access outside this sandbox)');
    if (nativeMedia)
        checkTallCover(await decodeImage(tallArt, 2560, new Gio.Cancellable(), {mode: 'cover', height: 1600}));

    const largeSquare = file.get_parent().get_child('large-square.png');
    // A one-bit surface makes a 36 Mpx PNG with contrasting bands in a few KiB.
    const square = new Cairo.ImageSurface(Cairo.Format.A1, 6000, 6000);
    const cr = new Cairo.Context(square);
    cr.rectangle(0, 0, 6000, 1200);
    cr.rectangle(0, 4800, 6000, 1200);
    cr.fill();
    cr.$dispose();
    square.writeToPNG(largeSquare.get_path());
    const squareBytes = largeSquare.query_info('standard::size', Gio.FileQueryInfoFlags.NONE, null).get_size();
    assert(squareBytes < 8 * 1024 * 1024 && !greeterDimensionsFit(6000, 6000),
        'the large square fits in a media snapshot and exceeds greeter dimensions');
    inputFile = largeSquare;
    metadata = ['png', 6000, 6000];
    cropSource = pixbuf(400, 400);
    cropSource.fill(0x000000ff);
    cropSource.new_subpixbuf(0, 0, 400, 80).fill(0xffffffff);
    cropSource.new_subpixbuf(0, 320, 400, 80).fill(0xffffffff);
    const squareHasEdgeBands = image =>
        pixelBytes(image, 0, 0)[0] > 200 && pixelBytes(image, 0, 131)[0] < 20 && pixelBytes(image, 0, 262)[0] > 200;
    const squareOpens = opens;
    const boundedSquare = helperDecode(400, 'cover-crop', '200', 'orient', '304');
    assertSize(boundedSquare, 400, 263);
    assert(opens === squareOpens + 1 && loaderSize.join() === '400,400',
        'large square media art uses one bounded decode before cropping');
    assert(squareHasEdgeBands(boundedSquare), 'the narrow-aspect crop retains both edge bands of the square');
    const nativeSquare = await decodeImage(largeSquare, 400, new Gio.Cancellable(), {mode: 'cover-crop', height: 200, minWidth: 304})
        .catch(error => {
            if (!/D-Bus error:.*Operation not permitted/su.test(error.message)) throw error;
            print('widgets: native 6000×6000 media crop unavailable (glycin requires D-Bus access outside this sandbox)');
            return null;
        });
    if (nativeSquare) {
        assertSize(nativeSquare, 400, 263);
        assert(squareHasEdgeBands(nativeSquare), 'the native square crop retains both edge bands');
        print('widgets: native 6000×6000 media crop PASS');
    }
    if (nativeImage) {
        const shrink = {shrink: true};
        const nativeSmall = await decodeImage(file, 80, new Gio.Cancellable(), shrink);
        const nativeLarge = await decodeImage(file, 8, new Gio.Cancellable(), shrink);
        assert(nativeSmall.width === 40 && nativeSmall.height === 20 && nativeLarge.width === 8 && nativeLarge.height === 4,
            'the real helper preserves small images and scales large ones in shrink mode');
        const metadata = await decodeImage(file, 1, new Gio.Cancellable(), {mode: 'info'});
        assert(metadata.recognized && metadata.width === 40 && metadata.height === 20,
            'the real helper reports the encoded image dimensions');
        const cover = await decodeImage(file, 1920, new Gio.Cancellable(), {mode: 'cover', height: 1080});
        assert(cover.width === 2160 && cover.height === 1080, 'the real helper scales a 2:1 source to cover 1920×1080');
        const rawCover = await decodeImage(file, 1920, new Gio.Cancellable(), {mode: 'cover', height: 1080, orient: false});
        assert(rawCover.width === cover.width && rawCover.height === cover.height && rawCover.bytes.equal(cover.bytes),
            'normal greeter covers keep the original uncropped raster and exact pixels');
        const png = await decodeImage(file, 1, new Gio.Cancellable(), {mode: 'png'});
        const roundTrip = await decodeImage(png, 40, new Gio.Cancellable(), {mode: 'box', height: -1, orient: false});
        assert(roundTrip.width === 40 && roundTrip.height === 20 &&
            startsRed(roundTrip), 'the real helper preserves the full-size image in its PNG reply');
    }

    const exif = root.resolve_relative_path('tools/fixtures/exif-orientation-6.jpg');
    const exifDecode = (size, options) => decodeImage(exif, size, new Gio.Cancellable(), options);
    const exifBox = await exifDecode(400, {mode: 'box', height: 200}).catch(error => {
        if (!/D-Bus error:.*Operation not permitted/su.test(error.message)) throw error;
        return null;
    });
    if (exifBox) {
        assert(Math.abs(exifBox.width - 112.5) <= 1 && exifBox.height === 200,
            'an EXIF 90° JPEG fits the intended bounding box after rotation');
        const exifCover = await exifDecode(400, {mode: 'cover', height: 200});
        assert(exifCover.width === 400 && Math.abs(exifCover.height - 711) <= 1,
            'an EXIF 90° JPEG covers both target dimensions after rotation');
        const output = Gio.MemoryOutputStream.new_resizable();
        pixbufFromImage(exifCover).save_to_streamv(output, 'jpeg', ['quality'], ['92'], null);
        output.close(null);
        const {jpeg} = await exifDecode(400, {mode: 'cover-jpeg', height: 200});
        assert(jpeg.equal(output.steal_as_bytes()), 'the helper JPEG matches the former quality-92 export byte for byte');
        const exifCrop = await exifDecode(400, {mode: 'cover-crop', height: 200});
        assert(exifCrop.width === 400 && exifCrop.height === 200 &&
            pixelBytes(exifCrop, 0, 0)[0] > 200 && pixelBytes(exifCrop, 0, 199)[2] > 200,
        'the EXIF fixture is rotated and center-cropped');
        assertSize(await exifDecode(400), 225, 400);
        assertSize(await exifDecode(80, {mode: 'shrink'}), 45, 80);
        assertSize(await exifDecode(112, {mode: 'sample'}), sampleHeight, sampleWidth);
        assertSize(await exifDecode(1, {mode: 'info'}), 160, 90);
        const png = await exifDecode(1, {mode: 'png'});
        assertSize(await decodeImage(png, 160, new Gio.Cancellable(), {mode: 'box', height: -1, orient: false}), 160, 90);
    }

    const fixture = file.get_parent().get_child('transport.js');
    fixture.replace_contents(`import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';
const [uri, size, mode, heightArg, orientation, minWidth] = globalThis.ARGV;
const input = Gio.File.new_for_uri(uri);
const name = input.get_basename();
const dir = GLib.get_tmp_dir();
if (dir !== GLib.getenv('TMPDIR') || GLib.mkdir_with_parents(dir + '/nested', 0o700) !== 0)
    throw new Error('Missing private temp directory');
GLib.file_set_contents(dir + '/nested/copy', 'temporary input');
GLib.file_set_contents(input.get_parent().get_child(name + '.tmpdir').get_path(), dir);
if (name === 'cancel')
    new GLib.MainLoop(null, false).run();
if (name === 'fail')
    throw new Error('Fixture failed after copying input');
const width = mode === 'cover' ? 2160 : Number(size), height = width / 2, stride = width * 3;
const output = new GioUnix.OutputStream({fd: 1, close_fd: false});
const seedReplies = {seedNull: {seed: null}, seedString: {seed: '4294901760'}, seedFraction: {seed: 0.5},
    seedNegative: {seed: -1}, seedOverflow: {seed: 0x100000000}, seedExtra: {seed: 0xffff0000, width: 1}};
const seedMode = mode === 'seed' && name !== 'old-helper';
const header = seedMode ? seedReplies[name] ?? {seed: 0xffff0000} : {width, height, stride, alpha: false};
output.write_all(new TextEncoder().encode(JSON.stringify(header) + '\\n'), null);
const pixels = new Uint8Array(stride * height);
for (let i = 0; i < pixels.length; i += 3) pixels[i] = 255;
pixels[1] = new Map([['shrink', 1], ['cover', 2], ['greeter-shrink', 3]]).get(mode) ?? 0;
if (mode === 'cover-crop') {
    if (heightArg !== '100' || orientation !== 'orient')
        throw new Error('Unexpected crop arguments');
    pixels[2] = Number(minWidth);
}
if (!seedMode || name === 'seedWithPayload')
    output.write_all(pixels, null);`, null, false, Gio.FileCreateFlags.NONE, null);
    const transportSource = plain(read('lib/widgets/imageData.js')).replace(/^const helper = .*;\n/mu, '');
    const transportFactory = new Function('Gio', 'GLib', 'GObject', 'imageByteLimit', 'deleteTree', 'io', 'helper',
        'console = globalThis.console', `${transportSource}; return {decodeImage, cancelImage};`);
    const makeTransport = (gio, glib, cleanup, asyncIO, script, logger) =>
        transportFactory(gio, glib, GObject, imageByteLimit, cleanup, asyncIO, script, logger);
    const transport = makeTransport(Gio, GLib, deleteTree, io, fixture.get_path());
    const transportDecode = transport.decodeImage;
    const image = await transportDecode(file, 8, new Gio.Cancellable());
    assert(image.width === 8 && image.height === 4 && startsRed(image),
        'real subprocess transport returns validated raw pixels asynchronously');
    const marker = name => file.get_parent().get_child(`${name}.tmpdir`);
    const tempDir = name => Gio.File.new_for_path(new TextDecoder().decode(marker(name).load_contents(null)[1]));
    const successDir = tempDir(file.get_basename());
    assert(!successDir.query_exists(null), 'successful helpers remove their private temp tree');
    const seedReply = await transportDecode(file, 112, new Gio.Cancellable(), {mode: 'seed', orient: false});
    assert(seedReply.seed === 0xffff0000 && Object.keys(seedReply).join() === 'seed',
        'the transport reads the seed reply without expecting pixels');
    const shrunk = await transportDecode(file, 8, new Gio.Cancellable(), {shrink: true});
    assert(firstPixel(shrunk)[1] === 1 && !tempDir(file.get_basename()).equal(successDir),
        'the transport passes the shrink argument and gives each helper a fresh directory');
    const greeterShrunk = await transportDecode(file, 8, new Gio.Cancellable(), {mode: 'greeter-shrink'});
    assert(firstPixel(greeterShrunk)[1] === 3, 'the transport passes the greeter shrink mode to the child');
    const cover = await transportDecode(file, 1920, new Gio.Cancellable(), {mode: 'cover', height: 1080});
    assert(cover.width === 2160 && cover.height === 1080 && firstPixel(cover)[1] === 2 && !('pixels' in cover),
        'the cover response can exceed the ordinary 2048-pixel limit');
    const rawReply = await transportDecode(file, 8, new Gio.Cancellable(), {mode: 'cover-jpeg'}).catch(error => error);
    assert(rawReply.message === 'Invalid cover JPEG', 'an old helper pixel reply cannot become cover.jpg');
    for (const [minWidth, expected] of [[undefined, 200], [151.2, 152], [201, 200], [0, 1]]) {
        const crop = await transportDecode(file, 200, new Gio.Cancellable(), {mode: 'cover-crop', height: 100, minWidth});
        assert(firstPixel(crop)[2] === expected, 'the transport passes the bounded minimum crop width as the sixth argument');
    }

    const [encoded] = await io(file, 'load_bytes_async', 'load_bytes_finish', null);
    const stagedDirs = [];
    const staging = makeTransport(Gio, GLib, async (directory, token) => {
        stagedDirs.push(directory);
        const input = directory.get_child('input');
        const info = input.query_info('unix::mode', Gio.FileQueryInfoFlags.NONE, null);
        assert((info.get_attribute_uint32('unix::mode') & 0o077) === 0 && input.load_bytes(null)[0].equal(encoded),
            'staging copies the original image bytes into a private file');
        await deleteTree(directory, token);
    }, io, fixture.get_path());
    const nonNative = {is_native: () => false, read_async: (...args) => file.read_async(...args),
        read_finish: result => file.read_finish(result)};
    for (const input of [encoded, nonNative]) {
        const staged = await staging.decodeImage(input, 8, new Gio.Cancellable(), {mode: 'box', height: -1, orient: false});
        assert(staged.width === 8 && !stagedDirs.at(-1).query_exists(null),
            'bytes and non-native streams decode via a snapshot that is removed after use');
    }

    const warnings = [];
    const logger = {warn: message => warnings.push(message)};
    const vanished = makeTransport(Gio, GLib, async (directory, token) => {
        await deleteTree(directory, token);
        await deleteTree(directory, token);
    }, io, fixture.get_path(), logger);
    const afterMissing = await vanished.decodeImage(file, 8, new Gio.Cancellable());
    assert(afterMissing.width === 8 && startsRed(afterMissing) && !warnings.length,
        'an already removed temp tree preserves successful pixels without warning');

    const cleanupFailure = 'Fixture cleanup failed';
    const noisy = makeTransport(Gio, GLib, async (directory, token) => {
        await deleteTree(directory, token);
        throw new Error(cleanupFailure);
    }, io, fixture.get_path(), logger);
    const afterWarning = await noisy.decodeImage(file, 8, new Gio.Cancellable());
    assert(afterWarning.width === 8 && startsRed(afterWarning) && warnings.length === 1 && warnings[0].includes(cleanupFailure),
        'a cleanup failure warns and preserves successful pixels');
    const failedDecode = await noisy.decodeImage(file.get_parent().get_child('fail'), 8, new Gio.Cancellable()).catch(error => error);
    assert(failedDecode.message.includes('Fixture failed after copying input') && !tempDir('fail').query_exists(null) &&
        warnings.length === 2 && warnings[1].includes(cleanupFailure), 'a cleanup failure warns and preserves the original decode error');
    const runningToken = new Gio.Cancellable();
    const running = noisy.decodeImage(file.get_parent().get_child('cancel'), 2560, runningToken,
        {mode: 'cover-jpeg', height: 1600}).catch(error => error);
    let cancelDir, cancelledDecode;
    try {
        const deadline = GLib.get_monotonic_time() + 5000000;
        while (!marker('cancel').query_exists(null) && GLib.get_monotonic_time() < deadline) {
            await new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 20, () => {
                resolve(); return GLib.SOURCE_REMOVE;
            }));
        }
        assert(marker('cancel').query_exists(null), 'the cancellable helper started and copied the input');
        cancelDir = tempDir('cancel');
        assert(cancelDir.resolve_relative_path('nested/copy').query_exists(null), 'the active helper has a temporary input copy');
    } finally {
        noisy.cancelImage(runningToken);
        cancelledDecode = await running;
    }
    assert(cancelledDecode.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED) && !cancelDir.query_exists(null) &&
        warnings.length === 3 && warnings[2].includes(cleanupFailure), 'a cleanup failure warns and preserves running cancellation');

    const requests = Array.from({length: 6}, () => {
        const token = new Gio.Cancellable();
        const result = transportDecode(file, 8, token).then(() => false, () => true);
        transport.cancelImage(token);
        return result;
    });
    assert((await Promise.all(requests)).every(Boolean), 'active and queued image decodes reject after cancellation');
    const afterCancel = await transportDecode(file, 4, new Gio.Cancellable());
    assert(afterCancel.width === 4 && afterCancel.height === 2, 'canceling queued helpers leaves both decoder slots reusable');
    const busy = [], started = [];
    const blocked = makeTransport({File: Gio.File, IOErrorEnum: Gio.IOErrorEnum,
        SubprocessFlags: Gio.SubprocessFlags, SubprocessLauncher: class {
        setenv() {}
        unsetenv() {}
        spawnv(argv) {
            started.push(argv[4]);
            return {communicate_async(_input, _token, callback) { busy.push(() => callback(this, {})); },
                communicate_finish() { return [true, new GLib.Bytes(new TextEncoder().encode('{"width":1,"height":1,"stride":3,"alpha":false}\nred'))]; },
                get_successful: () => true};
        }
    }}, GLib, deleteTree, io, '/unused');
    const firstJob = blocked.decodeImage(file, 4, new Gio.Cancellable());
    const secondJob = blocked.decodeImage(file, 5, new Gio.Cancellable());
    const thirdJob = blocked.decodeImage(file, 6, new Gio.Cancellable());
    const queuedToken = new Gio.Cancellable();
    let queuedError;
    blocked.decodeImage(file, 7, queuedToken).catch(error => { queuedError = error; });
    const lastJob = blocked.decodeImage(file, 8, new Gio.Cancellable());
    queuedToken.cancel();
    await Promise.resolve();
    assert(queuedError?.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED) && started.join() === '4,5',
        'direct cancellation rejects a queued decode while both slots remain busy');
    busy.splice(0).forEach(finish => finish());
    await Promise.all([firstJob, secondJob]);
    assert(started.join() === '4,5,6,8', 'queued decodes start in order after a cancelled job is removed');
    busy.splice(0).forEach(finish => finish());
    await Promise.all([thirdJob, lastJob]);
    let failed = false;
    try { imagePixels(new TextEncoder().encode('{"width":999999,"height":1,"stride":4,"alpha":true}\nxxxx')); } catch (_) { failed = true; }
    assert(failed, 'the Shell-side image transport rejects invalid pixel bounds');
    const bad = file.get_parent().get_child('bad.png');
    bad.replace_contents('not an image', null, false, Gio.FileCreateFlags.NONE, null);
    failed = false;
    try { await decodeImage(bad, 8, new Gio.Cancellable()); } catch (_) { failed = true; }
    assert(failed, 'corrupt images fail without returning content');
    try {
        const seedToken = new Gio.Cancellable();
        const requestSeed = async name => (await transportDecode(file.get_parent().get_child(name), 112, seedToken,
            {mode: 'seed', orient: false})).seed;
        assert(await requestSeed('seedNull') === null, 'an explicit null is a valid seed reply');
        for (const name of ['old-helper', 'seedExtra', 'seedWithPayload']) {
            assert(await withImageFallback(name, seedToken, () => requestSeed(name), () => 'stream') === 'stream',
                `${name} triggers the stream fallback for an invalid seed reply`);
        }
        for (const name of ['seedString', 'seedFraction', 'seedNegative', 'seedOverflow']) {
            const error = await requestSeed(name).catch(reason => reason);
            assert(error instanceof Error && error.message === 'Invalid image seed' && !error.imageRejected,
                `${name} is rejected as a malformed seed reply`);
        }
    } finally {
        await deleteTree(file.get_parent(), null);
    }

    const pending = [];
    const uploads = [];
    const Image = new Function('St', 'GObject', 'Clutter', 'Cogl', 'Gio', 'global', 'decodeImage', 'cancelImage',
        `${plain(read('lib/widgets/imageLoader.js'))}; return WidgetImage;`)(
        {Widget: Actor, ImageContent: {new_with_preferred_size: (width, height) => ({width, height,
            set_bytes(...args) { uploads.push(args); return true; }})}},
        {registerClass: klass => klass}, {ContentGravity: {RESIZE_ASPECT: 0}, RequestMode: {CONTENT_SIZE: 0}},
        {PixelFormat: {RGBA_8888: 0, RGB_888: 1}}, Gio,
        {stage: {context: {get_backend: () => ({get_cogl_context: () => ({})})}}},
        (_file, _size, cancellable) => new Promise(resolve => pending.push({cancellable, resolve})), token => token?.cancel());
    const actor = new Image(Gio.File.new_for_path('/unused'), 40, 2);
    assert(!pending.length, 'unmapped image actors do not start a decoder');
    actor.mapped = true; actor.emit('notify::mapped');
    assert(pending.length === 1, 'mapping starts one owned decoder');
    actor.mapped = false; actor.emit('notify::mapped');
    assert(pending[0].cancellable.is_cancelled(), 'unmapping cancels an in-flight image decode');
    actor.mapped = true; actor.emit('notify::mapped');
    pending[0].resolve(image);
    for (let i = 0; i < 4; i++) await Promise.resolve();
    assert(!actor.content, 'a late canceled image cannot replace the remapped request');
    const largeBytes = {
        get_size: () => 512 * 256 * 4,
        get_data() { throw new Error('widget upload read the large byte buffer'); },
        toArray() { throw new Error('widget upload read the large byte buffer'); },
    };
    pending[1].resolve({bytes: largeBytes, width: 512, height: 256, stride: 2048, alpha: true,
        get pixels() { throw new Error('widget upload read the lazy pixels'); }});
    for (let i = 0; i < 4; i++) await Promise.resolve();
    assert(actor.content?.width === 256 && actor.content.height === 128 && actor.opacity === 255 &&
        uploads.length === 1 && uploads[0][1] === largeBytes && uploads[0].slice(2).join() === '0,512,256,2048',
    'a current decode uploads the original bytes at the logical preferred size');
    actor.destroy();
    const gone = new Image(Gio.File.new_for_path('/unused'), 40, 1);
    gone.mapped = true; gone.emit('notify::mapped'); gone.destroy();
    assert(pending[2].cancellable.is_cancelled(), 'destruction cancels the owned helper request');
    pending[2].resolve(image);
    for (let i = 0; i < 4; i++) await Promise.resolve();
    assert(!gone.content, 'image completion never touches a disposed actor');
}

// Rev 23: resize layouts use the real allocators at min/default/max spans.
{
    let scale = 1;
    class ResizeActor extends Actor {
        allocate(box) { this.box = box; this.vfunc_allocate?.(box); }
        set_allocation(box) { this.box = box; }
        add_effect(effect) { (this.effects ??= []).push(effect); }
        get_preferred_height() { return [0, 140 * scale]; }
    }
    class Box {
        constructor(props) { Object.assign(this, props); }
        get_width() { return this.x2 - this.x1; }
        get_height() { return this.y2 - this.y1; }
    }
    class Bounds {}
    class Clip { constructor(radius, options) { Object.assign(this, {radius, ...options}); } }
    const st = {Widget: ResizeActor, DrawingArea: ResizeActor, BoxLayout: ResizeActor, Label: ResizeActor,
        Icon: ResizeActor, Button: ResizeActor, Entry: ResizeActor, ScrollView: ResizeActor,
        PolicyType: {NEVER: 0, AUTOMATIC: 1}, ThemeContext: {get_for_stage: () => ({scale_factor: scale})}};
    const bindings = {St: st, Clutter: {ActorBox: Box, BinLayout: class {}, ActorAlign: {CENTER: 0}, Orientation: {VERTICAL: 1}, TextDirection: {RTL: 1}},
        Atk: {StateType: {HORIZONTAL: 0}}, GObject: {registerClass: klass => klass}, GLib, Gio, Pango,
        global: {stage: {}}, ModalDialog: {ModalDialog: ResizeActor}, RevealBounds: Bounds, RoundedBoxClip: Clip,
        timeFormat: () => '%H:%M', filesSource};
    const load = (path, exports, extra = {}) => {
        const scope = {...bindings, ...extra};
        return new Function(...Object.keys(scope), `${plain(read(path)).replaceAll('import.meta.url',
            JSON.stringify(root.resolve_relative_path(path).get_uri()))}; return {${exports}};`)(...Object.values(scope));
    };
    const {widgetContentScale, glanceRowLayout} = load('lib/widgets/resizeLayout.js', 'widgetContentScale, glanceRowLayout');
    {
        const layout = (fullDate, weatherNeed, eventNeed, eventMin = 0) =>
            glanceRowLayout({width: 344, gap: 8, shortDate: 80, fullDate, weatherNeed, eventNeed, eventMin});
        const usualWeather = 219 * 23 / 68;
        const fits = layout(109, 74, 124);
        assert(!fits.short && fits.date === 109 && fits.gap === 8 && fits.weather === usualWeather &&
            fits.event === 219 - usualWeather, 'At a Glance preserves every section width when both needs fit');
        const cold = layout(109, 77, 124);
        assert(!cold.short && cold.date === 109 && cold.weather === 77 && cold.event === 142,
            'At a Glance lends about 3 px to the temperature beside Fri, Dec 11');
        const time = layout(142, 60, 124);
        assert(!time.short && time.date === 142 && time.weather === 62 && time.event === 124,
            'At a Glance lends spare weather width to the status beside Wed, Sep 30');
        const narrow = layout(92, 76, 152);
        assert(!narrow.short && narrow.date === 100 && narrow.gap === 8 && narrow.weather === 76 && narrow.event === 152,
            'At a Glance gives up part of the usual date share and keeps the weekday with 8 px to spare');
        const wide = layout(142, 63, 124);
        assert(wide.short && wide.date === 80 && wide.gap === 8 && wide.weather === 248 * 23 / 68 &&
            wide.event === 248 - wide.weather, 'At a Glance drops the weekday when 2h 10m left cannot fit beside it');
        const tight = glanceRowLayout({width: 344, gap: 8, fullDate: 142, shortDate: 84,
            weatherNeed: 81, eventNeed: 165, eventMin: 0});
        assert(tight.short && tight.date === 84 && tight.gap === 7 && tight.weather === 81 && tight.event === 165,
            'At a Glance gives each gap 7 px to fit the short date, temperature and status');
        const meeting = layout(142, 77, 180, 90);
        const reserve = layout(142, 77, 218, 190);
        assert(meeting.short && meeting.weather === 77 && meeting.event === 179 &&
            reserve.short && reserve.weather === 66 && reserve.event === 190,
        'At a Glance gives weather its need when the meeting status cannot fit and preserves the Join reserve');
        const missing = layout(142, null, 124);
        assert(missing.short && missing.date === 80 && missing.weather >= 186 * 23 / 68 && missing.event >= 124,
            'At a Glance keeps the placeholder share and drops the weekday when the usual shares fall just short');
        const missingWithLongStatus = layout(145, null, 152);
        assert(missingWithLongStatus.short && missingWithLongStatus.date === 80 &&
            missingWithLongStatus.weather >= 183 * 23 / 68 && missingWithLongStatus.event >= 152,
        'At a Glance keeps room for the weather placeholder beside a long status');
        // The spec's rules hold over a grid of widths, so no other edge case can jump or cut a number that fits.
        const keys = ['date', 'gap', 'weather', 'event'], broken = [];
        const sweep = (fullDate, shortDate, weatherNeed, eventMin) => {
            const usual = {date: Math.min(344 - eventMin, Math.max(fullDate, 328 * 0.32))};
            usual.gap = Math.min(8, (344 - usual.date - eventMin) / 4);
            const usualRest = 344 - usual.date - usual.gap * 2;
            usual.weather = Math.min(usualRest - eventMin, usualRest * 23 / 68);
            usual.event = usualRest - usual.weather;
            const need = weatherNeed ?? usual.weather, full = Math.min(fullDate, usual.date);
            const fullGap = Math.min(8, (344 - full - eventMin) / 4), shortWidth = Math.min(shortDate, full),
                halfGap = Math.min(4, (344 - shortWidth - eventMin) / 4);
            const rest = 344 - shortWidth - halfGap * 2;
            let last = null, switches = 0;
            for (let eventNeed = Math.max(eventMin, 40); eventNeed <= 340; eventNeed++) {
                const row = glanceRowLayout({width: 344, gap: 8, fullDate, shortDate, weatherNeed, eventNeed, eventMin});
                const off = (key, value) => Math.abs(row[key] - value) > 1e-9;
                const fits = rest >= need + eventNeed;
                const wrong = [
                    need <= usual.weather && eventNeed <= usual.event &&
                        (row.short || keys.some(key => row[key] !== usual[key])) && 'usual shares',
                    row.short !== (full + fullGap * 2 + need + eventNeed > 344) && 'weekday',
                    !row.short && off('gap', Math.min(8, (344 - row.date - eventMin) / 4)) && 'gaps before weekday',
                    fits && (row.weather < need - 1e-9 || row.event < eventNeed - 1e-9) && 'cut',
                    !fits && (off('date', shortWidth) || off('gap', halfGap) ||
                        off('weather', Math.min(need, rest - eventMin))) && 'rest',
                    off('event', 344 - row.date - row.gap * 2 - row.weather) && 'sum',
                    last?.short === row.short && keys.some(key => Math.abs(row[key] - last[key]) > 2) && 'jump',
                ].filter(Boolean);
                if (wrong.length)
                    broken.push(`${fullDate}/${shortDate}/${weatherNeed}/${eventNeed}/${eventMin}: ${wrong.join(', ')}`);
                if (last && last.short !== row.short)
                    switches++;
                last = row;
            }
            if (switches > 1)
                broken.push(`${fullDate}/${shortDate}/${weatherNeed}/${eventMin}: ${switches} weekday switches`);
        };
        for (const fullDate of [92, 109, 142, 160]) {
            for (const shortDate of [fullDate - 58, 84]) {
                for (const weatherNeed of [null, 12, 60, 77, 81, 110])
                    [0, 90, 190, 230, 264, 300].forEach(eventMin => sweep(fullDate, shortDate, weatherNeed, eventMin));
            }
        }
        assert(!broken.length, `At a Glance row rules hold over the grid (${broken.length} broken): ${broken.slice(0, 3).join('; ')}`);
    }
    const {chronographLayout} = load('lib/widgets/chronograph.js', 'chronographLayout');
    const {AlarmWidget: Alarm, alarmLayout} = load('lib/widgets/alarm.js', 'AlarmWidget, alarmLayout');
    const {BatteryWidget: Battery, batteryRows} = load('lib/widgets/battery.js', 'BatteryWidget, batteryRows');
    const {CalendarWidget: Today} = load('lib/widgets/calendar.js', 'CalendarWidget');
    const {CalendarView: Schedule} = load('lib/widgets/calendarViews.js', 'CalendarView');
    const {WeatherWidget: Weather} = load('lib/widgets/weather.js', 'WeatherWidget');
    const ui = load('lib/widgets/localWidget.js', 'LocalCard, accessible, avatar, button, column, iconButton, label, openUri');
    const {UpNextWidget: UpNext} = load('lib/widgets/dashboard.js', 'UpNextWidget', {...ui, cookiePoints});
    const {PhotosWidget: Photos} = load('lib/widgets/photos.js', 'PhotosWidget', ui);
    const {singleNoteLayout} = load('lib/widgets/noteViews.js', 'singleNoteLayout');
    const devices = [{Type: 2, Percentage: 85}, {Type: 5, Percentage: 33, State: 1}];
    const inside = (b, w, h) => b.x >= -1e-6 && b.y >= -1e-6 && b.width >= 0 && b.height >= 0 &&
        b.x + b.width <= w + 1e-6 && b.y + b.height <= h + 1e-6;
    const overlap = (a, b) => a.x < b.x + b.width - 1e-6 && b.x < a.x + a.width - 1e-6 &&
        a.y < b.y + b.height - 1e-6 && b.y < a.y + a.height - 1e-6;
    const visual = actor => ({x: actor.box.x1 / scale, y: actor.box.y1 / scale,
        width: actor.box.get_width() * actor.scale_x / scale, height: actor.box.get_height() * actor.scale_y / scale});
    const owned = () => new ResizeActor();
    for (scale of [1, 1.667, 2]) {
        for (const kind of ['clock-timer', 'clock-alarm', 'battery', 'calendar', 'calendar-schedule',
            'weather', 'weather-freeform', 'up-next', 'note', 'photos', 'photos-on-this-day']) {
            const definition = widgetDefinition(kind);
            for (const [cols, rows] of [definition.minSpans, definition.spans, definition.maxSpans]) {
                const spans = {w: cols, h: rows};
                const w = 80 + (cols - 1) * DESKTOP_PITCH, h = 80 + (rows - 1) * DESKTOP_PITCH;
                const factor = Math.max(1, Math.min(2, cols / definition.spans[0], rows / definition.spans[1]));
                const id = `${kind}/${cols}x${rows}/${scale}`;
                assert(widgetContentScale(w, h, ...definition.spans, spans) === factor, `${id}: exact span scale stays within 1–2`);
                const allocation = new Box({x1: 0, y1: 0, x2: w * scale, y2: h * scale});
                if (kind === 'clock-timer') {
                    for (const running of [false, true]) {
                        const layout = chronographLayout(true, w, h, running, !running, spans);
                        const controls = [layout.reset, layout.toggle, ...running ? [layout.addMinute] : layout.presets];
                        assert(controls.every(b => inside(b, w, h)) && controls.every((a, i) =>
                            controls.slice(i + 1).every(b => !overlap(a, b))), `${id}: timer controls never overlap`);
                        assert(layout.reset.x < layout.toggle.x && layout.reset.y === layout.toggle.y &&
                            layout.toggle.height === 48 * factor, `${id}: Reset and Start share a scaled row`);
                    }
                } else if (kind === 'clock-alarm') {
                    const alarm = Object.create(Alarm.prototype);
                    Object.assign(alarm, {_spans: spans, _twelveHour: true, state: {hour: 7, minute: 0},
                        _drawing: owned(), _timeButton: owned(), _entry: owned(), _periodButton: owned(),
                        _toggleButton: owned(), _stopButton: owned(), _repeatButton: owned()});
                    for (const hour of [7, 11, 23]) {
                        alarm.state.hour = hour;
                        const layout = alarm._layout(w, h);
                        const controls = [layout.toggle, layout.repeat, layout.digits, layout.period, layout.label, layout.next];
                        assert(controls.every(b => inside(b, w, h)) && controls.every((a, i) =>
                            controls.slice(i + 1).every(b => !overlap(a, b))), `${id}: alarm groups and controls stay separate`);
                        assert(Math.abs(layout.digits.x + (layout.period.x + layout.period.width - layout.digits.x) / 2 - w / 2) < 1e-6 &&
                            Math.abs(layout.period.x - layout.digits.x - layout.digits.width - 8 * factor) < 1e-6,
                        `${id}: measured time and AM/PM form one centered group`);
                    }
                    alarm.vfunc_allocate(allocation);
                    assert(alarm._repeatButton.scale_x === factor && inside(visual(alarm._repeatButton), w, h),
                        `${id}: native alarm text and padding scale with controls`);
                    assert(alarmLayout(w, h, false, spans).period.width === 0, `${id}: 24-hour layout reserves no suffix`);
                } else if (kind === 'battery') {
                    const battery = Object.create(Battery.prototype);
                    Object.assign(battery, {_spans: spans, _devices: devices, _drawing: owned(),
                        _icons: devices.map(owned), _charges: devices.map(owned)});
                    battery.vfunc_allocate(allocation);
                    const layout = batteryRows(w, h, devices, spans);
                    assert(layout.every(b => b.factor === factor && inside(b, w, h)), `${id}: battery bars and text share the scale`);
                    assert(Math.abs(visual(battery._icons[0]).width - 22 * factor) < 1e-6 && inside(visual(battery._icons[0]), w, h),
                        `${id}: native battery icons scale with row text`);
                } else if (kind === 'calendar') {
                    const today = Object.create(Today.prototype);
                    Object.assign(today, {_spans: spans, _group: owned()});
                    today.get_theme_node = () => ({get_content_box: () => new Box({x1: 12 * scale, y1: 12 * scale,
                        x2: (w - 12) * scale, y2: (h - 12) * scale})});
                    today.vfunc_allocate(allocation);
                    const group = visual(today._group);
                    assert(inside(group, w, h) && Math.abs(group.y + group.height / 2 - h / 2) < 1e-6 &&
                        Math.abs(group.x - 12 * factor) < 1e-6 && today._group.scale_x === factor,
                    `${id}: Today centers and scales its weekday, day, events and padding together`);
                } else if (kind === 'up-next') {
                    const card = Object.create(UpNext.prototype);
                    Object.assign(card, {_context: {noteItem: spans}, _title: owned(), _refreshButton: owned(),
                        _badge: owned(), _badgeIcon: owned(), _eventButton: owned(), _taskButton: owned(),
                        _recent: owned(), _fileButtons: [owned(), owned()], _records: [{}, {}],
                        _actions: Array.from({length: 3}, () => Object.assign(owned(), {visible: true}))});
                    card.vfunc_allocate(allocation);
                    assert([card._badge, card._eventButton, card._taskButton, ...card._fileButtons, ...card._actions]
                        .every(actor => inside(visual(actor), w, h)), `${id}: Up next composition fits its scaled card`);
                } else if (kind === 'calendar-schedule') {
                    const card = Object.create(Schedule.prototype);
                    Object.assign(card, {_spans: spans, _month: false, _context: {noteItem: spans},
                        _header: owned(), _controls: [owned()], _drawing: owned(), _scroll: owned()});
                    card.vfunc_allocate(allocation);
                    assert(inside(visual(card._scroll), w, h) && card._scroll.scale_x === factor,
                        `${id}: rows, fonts and padding scale in one bounded scroll group`);
                } else if (kind.startsWith('weather')) {
                    const weather = Object.create(Weather.prototype);
                    Object.assign(weather, {_spans: spans, _preview: false, _freeform: kind === 'weather-freeform',
                        _data: weatherModel.sampleWeather(), _icons: Array.from({length: 8}, owned), _drawing: owned()});
                    const layout = weather._layout(w * scale, h * scale);
                    weather.vfunc_allocate(allocation);
                    assert(layout.factor === factor && layout.icons.every(([x, y, width, height]) =>
                        inside({x, y, width, height}, w, h)), `${id}: weather icons grow within the card`);
                    assert(layout.labels.every(label => label.y >= label.size / 2 && label.y + label.size / 2 <= h),
                        `${id}: weather text stays inside its composed group`);
                    if (weather._freeform) {
                        const [x, y, iw, ih] = layout.icons[0], temperature = layout.labels[0];
                        assert(Math.hypot(x + iw / 2 - temperature.x, y + ih / 2 - temperature.y) <= 140 * factor,
                            `${id}: the moon stays beside the temperature`);
                    } else if (cols === definition.maxSpans[0] && rows === definition.maxSpans[1]) {
                        assert(layout.labels.find(label => label.value === 'Your city').size === 16 * factor &&
                            layout.icons[0][2] === 30 * factor, `${id}: maximum weather text and icons double`);
                    }
                } else if (kind === 'note') {
                    const layout = singleNoteLayout(w * scale - 24 * scale, h * scale - 24 * scale, 28 * scale, 8 * scale, scale);
                    assert((rows === 1 ? layout.header.height === 0 : layout.header.height === 28 * scale) &&
                        layout.body.height > 0 && Math.abs(layout.body.y + layout.body.height - (h - 24) * scale) < 1e-6,
                    `${id}: compact note hides its title and gives the body the available height`);
                } else {
                    const photo = new Photos({kind});
                    photo.vfunc_allocate(allocation);
                    assert(photo.effects.length === 2 && photo.effects[0] instanceof Bounds && photo.effects[1] instanceof Clip &&
                        photo.effects[1].local && photo.effects[1].radius === 28 * scale,
                    `${id}: one actor-local rounded clip follows the shared photo/caption bounds`);
                    assert(photo._caption.box.x1 === 0 && photo._caption.box.x2 === w * scale && Math.abs(photo._caption.box.y2 - h * scale) < 1e-6 &&
                        photo._surface.box.x2 === w * scale && photo._surface.box.y2 === h * scale,
                    `${id}: the flat scrim covers both bottom corners before the common clip`);
                    photo.destroy();
                }
            }
        }
        for (const size of [40, 48, 64, 76]) {
            for (const contact of [null, {avatar: new Gio.ThemedIcon({name: 'avatar-default-symbolic'})}]) {
                const avatar = ui.avatar(contact, size);
                assert(avatar.width === size * scale && avatar.height === size * scale && avatar.clip_to_allocation &&
                    avatar.effects[0] instanceof Bounds && avatar.effects[1] instanceof Clip && avatar.effects[1].local &&
                    avatar.effects[1].radius >= size * scale / 2 && avatar.children[0].icon_size === size,
                `${size}/${scale}: every fallback/photo avatar clips the glyph and background to one circle`);
                avatar.destroy();
            }
        }
    }
    const css = read('stylesheet.css');
    assert(/\.andromeda-widget-photo-caption \{[^}]*border-radius: 0;/.test(css), 'caption corners come solely from the photo card clip');
    assert(/\.andromeda-widget-note-title \{ font-size: 13.5pt;/.test(css) &&
        /\.andromeda-widget-note-entry \{[^}]*font-size: 13.5pt;/.test(css), 'compact notes keep normal title/body typography');
}

// Rev 23: a note scrollbar appears during scrolling, then hides; teardown owns both sources.
{
    let next = 0;
    const sources = new Map();
    const glib = {PRIORITY_DEFAULT: 0, PRIORITY_DEFAULT_IDLE: 0, SOURCE_REMOVE: false,
        idle_add(_priority, callback) { sources.set(++next, callback); return next; },
        timeout_add(_priority, _delay, callback) { sources.set(++next, callback); return next; },
        source_remove(id) { sources.delete(id); }};
    const fade = loadFadeNoteScroll(glib);
    const run = () => { const [id, callback] = sources.entries().next().value; sources.delete(id); callback(); };
    for (const duringIdle of [false, true]) {
        const scroll = new ScrollView(), adjustment = scroll.vadjustment, classes = new Set();
        const [horizontal, vertical] = scroll.get_children();
        scroll.add_style_class_name = name => classes.add(name);
        scroll.remove_style_class_name = name => classes.delete(name);
        fade(scroll);
        assert(vertical.opacity === 0 && horizontal.opacity === 255 && !classes.has('scrolling') && !sources.size,
            'The note starts with its vertical scrollbar transparent and no fade source');
        adjustment.value = 10; adjustment.emit('notify::value');
        assert(!classes.has('scrolling') && sources.size === 1, 'adjustment changes defer scrollbar restyling out of allocation');
        if (!duringIdle) {
            run(); assert(vertical.opacity === 255 && classes.has('scrolling'), 'scrolling reveals the thumb');
            run(); assert(vertical.opacity === 0 && !classes.has('scrolling') && !sources.size, 'the thumb hides after scrolling stops');
            adjustment.value = 20; adjustment.emit('notify::value'); run();
        }
        scroll.destroy();
        assert(!sources.size, 'destroy cancels a pending show or hide');
        adjustment.value = 30; adjustment.emit('notify::value');
        assert(!sources.size, 'a late adjustment signal after destroy schedules nothing');
    }
    // ModalDialog tears down a ScrollView's native children in its default
    // destroy handler. Emulate that boundary and SignalTracker's later owner
    // hook; calling either disconnect API on the disposed adjustment must fail.
    class Adjustment extends Actor {
        disconnect(id) { assert(!this.disposed, 'cannot disconnect a disposed St.Adjustment'); super.disconnect(id); }
        disconnectObject(owner) { assert(!this.disposed, 'cannot disconnectObject a disposed St.Adjustment'); super.disconnectObject(owner); }
        connectObject(...args) {
            super.connectObject(...args);
            const owner = args.at(-1);
            owner.connect_after('destroy', () => this.disconnectObject(owner));
        }
    }
    for (const duringIdle of [false, true]) {
        const dialog = new Actor(), view = new Actor(), adjustment = new Adjustment({value: 0});
        addScrollbars(view, adjustment);
        // The widget picker's destroy_all_children disposes the adjustment before the
        // ScrollView's destroy signal runs; teardown must not touch it at all.
        view.defaultHandlers = {destroy() { adjustment.disposed = true; }};
        dialog.add_child(view);
        fade(view);
        adjustment.value = 10; adjustment.emit('notify::value');
        if (!duringIdle) run();
        adjustment.disposed = true;
        dialog.destroy();
        assert(adjustment.disposed && !sources.size && !view.signals.some(signal => signal.after),
            'chooser close leaves no fade source or late SignalTracker disconnector');
    }
}

// Rev 24: delayed EDS delivery invalidates custom containers, and event times
// honor clock-format without changing the deliberately suffix-free clock faces.
{
    let format = '12h';
    class RelayoutActor extends Actor {
        queue_relayout() { this.relayouts = (this.relayouts ?? 0) + 1; }
    }
    const st = {Widget: RelayoutActor, DrawingArea: Actor, BoxLayout: Scrollable, Label: Actor, Button,
        Icon: Actor, ScrollView, PolicyType: {NEVER: 0, AUTOMATIC: 1}};
    const gobject = {registerClass: klass => klass};
    const clock = new Function('GnomeDesktop', 'Gio', 'GObject', 'St',
        `${plain(read('lib/widgets/clock.js'))}; return {watchClock, timeFormat};`)(
        {WallClock: Signals}, {Settings: class extends Signals {get_string() { return format; }}}, gobject, st);
    const now = GLib.DateTime.new_local(2026, 11, 13, 0, 0, 0);
    const current = () => new Date(now.to_unix() * 1000);
    const source = new Signals();
    Object.assign(source, {events: [], hasCalendars: true,
        requestRange(begin, end) { this._curRequestBegin = begin; this._curRequestEnd = end; this.emit(); },
        getEvents(begin, end) { return this.events.filter(event => event.date < end && event.end > begin); }});
    const original = source.requestRange;
    const env = {St: st, GObject: gobject, Atk: {StateType: {HORIZONTAL: 0}, Role: {REDUNDANT_OBJECT: 1}},
        Clutter: {Orientation: {VERTICAL: 1}, ActorAlign: {CENTER: 0}, BinLayout: class {}}, Pango,
        GLib: {DateTime: {new_now_local: () => now, new_from_unix_local: GLib.DateTime.new_from_unix_local},
            idle_add: () => 0},
        Shell: {util_get_week_start: () => 0}, Main: {panel: {statusArea: {dateMenu: {_eventSource: source}}}},
        GioUnix: {DesktopAppInfo: {new: () => null}}, global: {stage: {}}, ...clock,
        addDays, dayStart, eventsOnDay, monthCells, monthLayout, sameDay,
        LocalCard: Actor, column: props => new Scrollable(props),
        label: (value, style_class) => new Actor({text: value, style_class, opacity: 255}),
        accessible: actor => actor, button: (name, child, action, active) => {
            const actor = new Button({accessible_name: name, child, reactive: active});
            actor.connect('clicked', () => { if (active) action(); });
            return actor;
        }, weatherClient: () => null, previewWeather: () => null};
    const load = (path, exports) => {
        const scope = {...env};
        if (path === 'lib/widgets/calendarViews.js') delete scope.accessible;
        return new Function(...Object.keys(scope), `${plain(read(path)).replaceAll('import.meta.url', JSON.stringify(root.resolve_relative_path(path).get_uri()))}; return {${exports}};`)(...Object.values(scope));
    };
    const {CalendarWidget, shareCalendarRange} = load('lib/widgets/calendar.js', 'CalendarWidget, shareCalendarRange');
    env.shareCalendarRange = shareCalendarRange;
    const {CalendarView} = load('lib/widgets/calendarViews.js', 'CalendarView');
    env.openCalendar = () => {};
    const {GlanceWidget, eventTime} = load('lib/widgets/dashboard.js', 'GlanceWidget, eventTime');
    const today = new CalendarWidget();
    const schedule = new CalendarView({kind: 'calendar-schedule', eventSource: source, now: current});
    const opened = [];
    const glance = new GlanceWidget({saveConfig() {}, eventSource: source, now: current,
        openCalendar: date => opened.push(date)});
    for (const actor of [today, schedule, glance]) { actor.mapped = true; actor.emit('notify::mapped'); }
    assert(today._events.children[0].text === 'No events today' && schedule._events.children[1].text === 'No events today',
        'Today and Schedule map before the calendar server delivers events');
    glance._eventButton.emit('clicked', 1);
    assert(glance._eventTitle.text === 'No upcoming events' && +opened.at(-1) === +current(),
        'No upcoming events opens Calendar at today');
    const revisions = [today.relayouts, schedule.relayouts];
    for (const [hour, suffix] of [[1, 'AM'], [13, 'PM']]) {
        const event = {summary: `Arrived ${suffix}`, date: new Date(2026, 10, 13, hour, 54),
            end: new Date(2026, 10, 13, hour + 1, 54)};
        source.events = [event]; source.emit();
        assert(today.relayouts > revisions[0] && schedule.relayouts > revisions[1] &&
            today._events.children[0].children[1].text === event.summary &&
            schedule._events.children.some(row => row.child?.children[0]?.text === event.summary),
        'an event arriving in the same minute rebuilds and queues layout on both mapped calendars');
        const expected = `1:54 ${suffix}`;
        assert(today._events.children[0].children[0].text === expected &&
            schedule._events.children[1].child.children[1].text === expected && eventTime(event, current()) === expected &&
            glance._eventTime.text === expected && clock.timeFormat() === '%-I:%M',
        'Today, Schedule, Up next and At a Glance keep AM/PM while the clock face stays compact');
        glance._eventButton.emit('clicked', 1);
        assert(opened.at(-1) === event.date, 'At a Glance opens the arriving event date');
        format = '24h'; source.emit();
        assert(eventTime(event, current()) === `${hour.toString().padStart(2, '0')}:54` &&
            !today._events.children[0].children[0].text.includes(suffix), '24-hour events omit AM/PM');
        assert(eventTime({...event, allDay: true}, current()) === 'All day', 'all-day events keep their label');
        format = '12h';
    }
    source.events = []; source.emit(); glance._eventButton.emit('clicked', 1);
    assert(+opened.at(-1) === +current(), 'removing the next event restores the today action');
    // Rev 25: weather shares the date typography and resize scale; its matching
    // icon/text group stays centered, bounded and clear of the other sections.
    {
        let scale = 1;
        st.ThemeContext = {get_for_stage: () => ({scale_factor: scale})};
        env.Clutter.ActorBox = class {
            constructor(props) { Object.assign(this, props); }
            get_width() { return this.x2 - this.x1; }
            get_height() { return this.y2 - this.y1; }
        };
        glance.set_allocation = () => {};
        for (const actor of [glance._dateButton, glance._weatherButton, glance._eventButton])
            actor.allocate = box => { actor.box = box; };
        const {_dayRow: row, _day: day, _shortDay: shortDay} = glance;
        const [fullLabel, shortLabel] = row.get_children();
        assert(row.layout_manager instanceof env.Clutter.BinLayout && fullLabel === day && shortLabel === shortDay &&
            day.opacity === 255 && shortDay.opacity === 0,
        'At a Glance puts both dates in the same bin and starts with the full date painted');
        let opacityWrites = 0;
        for (const actor of [day, shortDay]) {
            let {opacity} = actor;
            Object.defineProperty(actor, 'opacity', {
                get: () => opacity,
                set(value) { opacity = value; opacityWrites++; },
            });
        }
        const eventText = glance._eventButton.child;
        glance._eventTime.parent = eventText;
        let statusWidth = 0;
        for (const actor of [glance._eventButton, eventText, glance._eventTime])
            actor.get_preferred_width = () => [0, statusWidth];
        glance._dateButton.get_preferred_width = () => [0, 142];
        shortDay.get_preferred_width = () => [0, 80];
        const box = new env.Clutter.ActorBox({x1: 0, y1: 0, x2: 368, y2: 80});
        for (const [width, short, writes] of [[0, false, 0], [130, true, 2], [130, true, 2], [0, false, 4]]) {
            statusWidth = width;
            glance.vfunc_allocate(box);
            assert(day.opacity === (short ? 0 : 255) && shortDay.opacity === (short ? 255 : 0) &&
                day.visible && shortDay.visible && opacityWrites === writes,
            'At a Glance switches the painted date only when needed and keeps both labels visible to layout');
        }
        const layout = Pango.Layout.new(PangoCairo.FontMap.get_default().create_context());
        const preferred = actor => {
            layout.set_text(actor.text, -1);
            return [0, layout.get_pixel_size()[0]];
        };
        glance._shortDay.get_preferred_width = () => preferred(glance._shortDay);
        glance._dateButton.get_preferred_width = () => preferred(glance._day);
        const typography = read('stylesheet.css').match(/\.andromeda-widget-local-title \{ font-size: ([\d.]+)pt; [^}]*font-weight: (\d+);/);
        const fontSize = Number(typography[1]) * 4 / 3;
        assert(glance._temperature.style_class === glance._day.style_class && fontSize >= 16 &&
            glance._icon.icon_size === Math.round(fontSize * 1.3),
        'temperature uses the date line font size/weight and a matching 1.3x icon');
        assert(glance._weather.x_align === 0 && glance._weather.y_align === 0 &&
            glance._icon.y_align === 0 && glance._temperature.y_align === 0 && !glance._temperature.x_expand,
        'weather centers the icon/text pair together and aligns their vertical centers');
        const visual = actor => ({x: actor.box.x1, y: actor.box.y1,
            right: actor.box.x1 + (actor.box.x2 - actor.box.x1) * actor.scale_x,
            bottom: actor.box.y1 + (actor.box.y2 - actor.box.y1) * actor.scale_y});
        for (scale of [1, 1.667, 2]) {
            const font = Pango.FontDescription.from_string('Montserrat');
            font.set_absolute_size(fontSize * scale * Pango.SCALE); font.set_weight(Number(typography[2])); layout.set_font_description(font);
            for (let cols = 4; cols <= 8; cols++) {
                for (let rows = 1; rows <= 2; rows++) {
                    glance.vfunc_allocate({get_width: () => (cols * 96 - 16) * scale, get_height: () => (rows * 96 - 16) * scale});
                    const b = glance._weatherButton.box;
                    const factor = Math.min(cols / 4, rows, 2);
                    const date = visual(glance._dateButton), weather = visual(glance._weatherButton), event = visual(glance._eventButton);
                    assert(Math.abs(glance._weatherButton.scale_x - factor) < 1e-6 && Math.abs(glance._dateButton.scale_x - factor) < 1e-6 &&
                        date.right < weather.x && weather.right < event.x && event.right <= (cols * 96 - 16) * scale &&
                        weather.y >= 0 && weather.bottom <= (rows * 96 - 16) * scale,
                    `${cols}x${rows}/${scale}: date, weather and event scale together in separate bounded sections`);
                    for (const value of ['7°', '72°', '-20°', '104°', '-40°']) {
                        layout.set_text(value, -1);
                        const [width, height] = layout.get_pixel_size();
                        assert(width + (glance._icon.icon_size + 4) * scale <= b.x2 - b.x1 &&
                            Math.max(height, glance._icon.icon_size * scale) <= b.y2 - b.y1,
                            `${cols}x${rows}/${scale}/${value}: At a Glance fits temperature and icon without spilling`);
                    }
                }
            }
        }
    }
    for (const actor of [today, schedule, glance]) actor.destroy();
    assert(!source.users.size && source.requestRange === original, 'calendar teardown releases the shared source and range');
}

// Rev 24: actual Pango ink and icon corners fit the blob's inscribed circle,
// including every allowed span, device scale, negative and three-digit value.
{
    let scale = 1;
    const st = {Widget: Actor, ThemeContext: {get_for_stage: () => ({scale_factor: scale})}};
    const {WeatherWidget} = new Function('St', 'GObject', 'Pango', 'global', 'timeFormat',
        `${plain(read('lib/widgets/weather.js'))}; return {WeatherWidget};`)(st, {registerClass: klass => klass}, Pango, {stage: {}}, () => '%H:%M');
    const painter = new Function('St', 'GObject', 'Pango', 'PangoCairo',
        `${plain(read('lib/widgets/clock.js'))}; return text;`)({DrawingArea: Actor}, {registerClass: klass => klass}, Pango, PangoCairo);
    const actor = Object.create(WeatherWidget.prototype);
    actor.create_pango_layout = Actor.prototype.create_pango_layout;
    actor.get_theme_node = () => ({get_font: () => Pango.FontDescription.from_string('Montserrat 14'),
        lookup_color: () => [false], get_foreground_color: () => ({red: 255, green: 255, blue: 255, alpha: 255})});
    const cr = new Cairo.Context(new Cairo.ImageSurface(Cairo.Format.ARGB32, 1, 1));
    const date = GLib.DateTime.new_local(2026, 11, 13, 12, 0, 0);
    for (scale of [1, 1.667, 2]) {
        for (const kind of ['weather-freeform', 'weather']) {
            const definition = widgetDefinition(kind);
            for (let cols = definition.minSpans[0]; cols <= definition.maxSpans[0]; cols++) {
                for (let rows = definition.minSpans[1]; rows <= definition.maxSpans[1]; rows++) {
                    const w = 80 + (cols - 1) * DESKTOP_PITCH, h = 80 + (rows - 1) * DESKTOP_PITCH;
                    Object.assign(actor, {_freeform: kind === 'weather-freeform', _preview: false, _spans: {w: cols, h: rows}});
                    for (const value of ['7°', '72°', '-20°', '104°', '-40°']) {
                        actor._data = {temperature: value, high: value, low: value, location: 'London', condition: 'Clear',
                            hourly: Array.from({length: 4}, () => ({value: parseFloat(value), date})),
                            daily: Array.from({length: 3}, () => ({high: parseFloat(value), low: parseFloat(value), date}))};
                        const layout = actor._layout(w * scale, h * scale);
                        for (const label of layout.labels.filter(label => label.value === value)) {
                            const {x, y, size, weight, maxWidth, maxHeight} = label;
                            const b = painter(cr, actor, value, x, y, size, 'weatherText', weight, {maxWidth, maxHeight});
                            assert(b.x >= 0 && b.y >= 0 && b.x + b.width <= w + 1e-6 && b.y + b.height <= h + 1e-6,
                                `${kind}/${cols}x${rows}/${scale}/${value}: temperature stays inside its card`);
                            if (layout.mode === 'stadium') {
                                const radius = Math.min(w, h) * 78 / 182;
                                for (const [x, y] of [[b.x, b.y], [b.x + b.width, b.y], [b.x, b.y + b.height], [b.x + b.width, b.y + b.height]])
                                    assert(Math.hypot(x - w / 2, y - h / 2) <= radius,
                                        `${cols}x${rows}/${scale}/${value}: temperature ink is inside the blob`);
                            }
                        }
                        if (layout.mode === 'stadium') {
                            const [x, y, iw, ih] = layout.icons[0], radius = Math.min(w, h) * 78 / 182;
                            for (const [ix, iy] of [[x, y], [x + iw, y], [x, y + ih], [x + iw, y + ih]])
                                assert(Math.hypot(ix - w / 2, iy - h / 2) <= radius, 'weather icon is inside the blob');
                        }
                    }
                }
            }
        }
    }
    cr.$dispose();
}

// Rev 24: a Once alarm remains armed through repeated snoozes and retires only
// when its final ring is stopped; missed alarms still retire immediately.
{
    let now = 1000;
    const alarm = new AlarmState({hour: 7, minute: 0, enabled: true, repeat: 'once'},
        () => now, () => GLib.TimeZone.new_utc(), now);
    for (let ring = 0; ring < 3; ring++) {
        assert(alarm.check() === 'ring' && alarm.enabled && alarm.ringing && alarm.deadline === null,
            'Once has one active ring and stays armed for Snooze');
        assert(alarm.check() === null, 'clock updates cannot start another notification during a ring');
        if (ring < 2) {
            alarm.snooze();
            assert(alarm.enabled && !alarm.ringing && alarm.deadline === now + 600000, 'Snooze arms a ten-minute deadline');
            now = alarm.deadline;
        }
    }
    alarm.stop();
    assert(!alarm.enabled && !alarm.ringing && alarm.deadline === null && !alarm.snapshot().enabled,
        'Stop or notification dismissal retires the final Once ring');
}

// Rev 25: the stopwatch dial and its centered control stack share one layout,
// including the transformed toolbar subtree and fitted long-hour Cairo ink.
{
    let scale = 1, painted = [];
    class StopwatchActor extends Actor {
        allocate(box) { this.box = box; }
        set_allocation(box) { this.box = box; }
    }
    class StopwatchButton extends Button {
        allocate(box) { this.box = box; }
    }
    class Box {
        constructor(props) { Object.assign(this, props); }
        get_width() { return this.x2 - this.x1; }
        get_height() { return this.y2 - this.y1; }
    }
    const st = {Widget: StopwatchActor, DrawingArea: StopwatchActor, Button: StopwatchButton, Icon: StopwatchActor,
        ThemeContext: {get_for_stage: () => ({scale_factor: scale})}};
    const helpers = new Function('St', 'GObject', 'Pango', 'PangoCairo',
        `${plain(read('lib/widgets/clock.js'))}; return {ink, rounded, text};`)(
        st, {registerClass: klass => klass}, Pango, PangoCairo);
    const text = (...args) => {
        const bounds = helpers.text(...args);
        if (args[2]) painted.push(bounds);
        return bounds;
    };
    const {ChronographWidget: Stopwatch, chronographLayout: layout} = new Function('St', 'GObject', 'Atk', 'Gio',
        'GLib', 'Clutter', 'Pango', 'StopwatchState', 'TimerState', 'elapsedText', 'ink', 'rounded', 'text', 'global',
        `${plain(read('lib/widgets/chronograph.js')).replaceAll('import.meta.url',
            JSON.stringify(root.resolve_relative_path('lib/widgets/chronograph.js').get_uri()))}; return {ChronographWidget, chronographLayout};`)(
        st, {registerClass: klass => klass}, {StateType: {HORIZONTAL: 0}}, Gio,
        {get_real_time: () => 1000000000}, {ActorBox: Box}, Pango, StopwatchState, TimerState, elapsedText,
        helpers.ink, helpers.rounded, text, {stage: {}});
    const corners = b => [[b.x, b.y], [b.x + b.width, b.y], [b.x, b.y + b.height], [b.x + b.width, b.y + b.height]];
    const inside = (b, r) => b.width >= 0 && b.height > 0 &&
        corners(b).every(([x, y]) => Math.hypot(x - r, y - r) <= r + 1e-6);
    const separate = (a, b) => a.x + a.width <= b.x + 1e-6 || b.x + b.width <= a.x + 1e-6 ||
        a.y + a.height <= b.y + 1e-6 || b.y + b.height <= a.y + 1e-6;
    const close = (a, b) => Math.abs(a - b) < 1e-6;
    const visual = (actor, parent = null) => {
        const ancestor = parent ? visual(parent) : {x: 0, y: 0};
        const factor = parent?.scale_x ?? 1;
        return {x: ancestor.x + actor.box.x1 / scale * factor, y: ancestor.y + actor.box.y1 / scale * factor,
            width: actor.box.get_width() / scale * actor.scale_x * factor,
            height: actor.box.get_height() / scale * actor.scale_y * factor};
    };
    const definition = widgetDefinition('clock-stopwatch');
    const sizes = [[150, 150, null]]; // Picker preview as well as every supported span.
    for (let w = definition.minSpans[0]; w <= definition.maxSpans[0]; w++) {
        for (let h = definition.minSpans[1]; h <= definition.maxSpans[1]; h++) {
            for (const [pitchX, pitchY] of [[96, 96], [DESKTOP_PITCH, DESKTOP_PITCH], [139.37, 117.19]])
                sizes.push([80 + (w - 1) * pitchX, 80 + (h - 1) * pitchY, {w, h}]);
        }
    }
    for (scale of [1, 1.667, 2]) {
        for (const [width, height, spans] of sizes) {
            const settled = layout(false, width, height, false, false, spans);
            for (const state of ['idle', 'running', 'paused']) {
                const running = state === 'running';
                const l = layout(false, width, height, running, false, spans);
                const id = `${width}x${height}/${scale}/${state}`;
                assert(l.width === Math.min(width, height) - 16 && l.height === l.width &&
                    close(l.x + l.radius, width / 2) && close(l.y + l.radius, height / 2), `${id}: dial fills and centers in the padded card`);
                assert(inside(l.digits, l.radius) && inside(l.toolbar, l.radius) && inside(l.toggle, l.radius),
                    `${id}: entire digit and control rectangles stay inside the dial`);
                assert([l.digits, l.toolbar, l.toggle].every(b => close(b.x + b.width / 2, l.radius)),
                    `${id}: digits, pill and primary button are horizontally centered`);
                assert(l.digits.y - l.toolbar.y - l.toolbar.height >= 8 - 1e-6 &&
                    l.toggle.y - l.digits.y - l.digits.height >= 8 - 1e-6 && separate(l.toolbar, l.toggle),
                `${id}: both controls leave at least 8dp clear of the digits`);
                assert(JSON.stringify(l.digits) === JSON.stringify(settled.digits) &&
                    JSON.stringify(l.toggle) === JSON.stringify(settled.toggle), `${id}: state changes preserve digit and primary-button positions`);
                if (width === height && [176, 272].includes(width))
                    assert(l.toggle.height === (width === 176 ? 48 : 72), `${id}: buttons grow from 48dp at 2x2 to 72dp at 3x3`);
                const actor = new Stopwatch({kind: 'clock-stopwatch', noteItem: spans,
                    config: {state: {elapsed: 123000, startedAt: running ? 1000000 : null, laps: [60000]}}});
                actor.vfunc_allocate(new Box({x1: 0, y1: 0, x2: width * scale, y2: height * scale}));
                for (const [child, expected, parent] of [[actor._toggle, l.toggle, null], [actor._toolbar, l.toolbar, null],
                    [actor._reset, {...l.reset, x: l.toolbar.x + l.reset.x, y: l.toolbar.y}, actor._toolbar],
                    ...running ? [[actor._lap, {...l.lap, x: l.toolbar.x, y: l.toolbar.y}, actor._toolbar]] : []]) {
                    const b = visual(child, parent);
                    assert(close(b.x, l.x + expected.x) && close(b.y, l.y + expected.y) &&
                        close(b.width, expected.width) && close(b.height, expected.height), `${id}: native child transforms match the painted layout`);
                }
                assert(close(actor._reset.scale_x * actor._toolbar.scale_x, l.factor) &&
                    close(actor._lap.scale_x * actor._toolbar.scale_x, l.factor) && close(actor._toggle.scale_x, l.factor),
                `${id}: all three glyphs scale once, with the same optical size`);
                const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, Math.ceil(width * scale), Math.ceil(height * scale));
                actor._drawing.get_surface_size = () => [width * scale, height * scale];
                for (const dark of [false, true]) {
                    const scheme = new SchemeTonalSpot(Hct.fromInt(0xff8c914e), dark, 0, '2025', 'phone');
                    actor.get_theme_node = () => ({get_font: () => Pango.FontDescription.from_string('Montserrat 14'),
                        lookup_color: role => {
                            const color = scheme.secondaryPalette.tone(role === '-widget-face' ? dark ? 20 : 95 : dark ? 90 : 20);
                            return [true, {red: color >>> 16 & 255, green: color >>> 8 & 255, blue: color & 255, alpha: 255}];
                        }});
                    for (const elapsed of state === 'idle' ? [0] : [3599000, 3600000, 360000000]) {
                        actor.state = new StopwatchState({elapsed, startedAt: running ? 1000000 : null, laps: [60000]}, () => 1000000);
                        const cr = new Cairo.Context(surface);
                        actor.create_pango_layout = value => { const p = PangoCairo.create_layout(cr); p.set_text(value, -1); return p; };
                        actor._drawing.get_context = () => cr;
                        painted = []; actor._paint();
                        assert(painted.length === 2 && painted.every(b => inside(b, l.radius) && separate(b, l.toolbar) && separate(b, l.toggle)),
                            `${id}/${dark}/${elapsed}: real digit and lap-count ink stays on the dial, clear of both controls`);
                        const digits = painted[0];
                        assert(digits.x >= l.digits.x - 1e-6 && digits.y >= l.digits.y - 1e-6 &&
                            digits.x + digits.width <= l.digits.x + l.digits.width + 1e-6 &&
                            digits.y + digits.height <= l.digits.y + l.digits.height + 1e-6,
                        `${id}/${dark}/${elapsed}: long hours shrink within the inscribed middle band`);
                    }
                }
                actor.destroy();
            }
        }
    }
    const css = read('stylesheet.css');
    assert(/\.andromeda-widget-chronograph \.andromeda-widget-control StIcon \{ -st-icon-style: symbolic; \}/u.test(css),
        'file-backed stopwatch glyphs use their button ink through symbolic rendering');
    const luminance = color => {
        const c = color.slice(1).match(/../gu).map(v => parseInt(v, 16) / 255)
            .map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
        return c[0] * 0.2126 + c[1] * 0.7152 + c[2] * 0.0722;
    };
    const contrast = (a, b) => (Math.max(luminance(a), luminance(b)) + 0.05) /
        (Math.min(luminance(a), luminance(b)) + 0.05);
    const fallback = css.match(/\.andromeda-widget-toolbar \{([^}]+)\}/u)[1];
    assert(contrast(fallback.match(/background-color: (#[a-f\d]+)/u)[1], fallback.match(/; color: (#[a-f\d]+)/u)[1]) >= 4.5,
        'fallback pill ink has at least 4.5:1 contrast');
    const source = read('features/dynamicColor.js');
    let toolbarColors;
    const makeRules = new Function('hexFromArgb', 'argbFromRgb', 'rule',
        source.slice(source.indexOf('const hex ='), source.indexOf('const hover =')) +
        source.slice(source.indexOf('const argbOf ='), source.indexOf('// The dock')) +
        source.slice(source.indexOf('const TILE_ALPHA ='), source.indexOf('// Material 3 baseline ink')) +
        source.slice(source.indexOf('function widgetRules('), source.indexOf('function desksRules(')) + '; return widgetRules;')(
        hexFromArgb, argbFromRgb, (selector, properties) => {
            if (selector.includes('.andromeda-widget-toolbar') && properties.color &&
                properties['background-color'] !== 'transparent') toolbarColors = properties;
            return '';
        });
    for (const Scheme of [SchemeTonalSpot, SchemeVibrant, SchemeNeutral]) {
        for (const seed of [0xff8c914e, 0xff365fc9]) {
            for (const dark of [false, true]) {
                const scheme = new Scheme(Hct.fromInt(seed), dark, 0, '2025', 'phone');
                makeRules(scheme, scheme);
                assert(contrast(toolbarColors.color, toolbarColors['background-color']) >= 4.5,
                    `${Scheme.name}/${seed}/${dark}: dynamic pill ink has at least 4.5:1 contrast`);
            }
        }
    }
    const glyph = Rsvg.Handle.new_from_file(root.resolve_relative_path('icons/andromeda-lap-symbolic.svg').get_path());
    const [valid, bounds] = glyph.get_geometry_for_layer(null, new Rsvg.Rectangle({x: 0, y: 0, width: 24, height: 24}));
    assert(valid && bounds.width >= 14 && bounds.width <= 18 && bounds.height >= 14 && bounds.height <= 18 &&
        bounds.x >= 3 && bounds.x + bounds.width <= 21 && bounds.y >= 3 && bounds.y + bounds.height <= 21 &&
        /fill-rule="evenodd"/u.test(read('icons/andromeda-lap-symbolic.svg')),
    'solid lap silhouette keeps a centered optical footprint comparable to Play and Pause');
}

// Rev 26: timer header/preset geometry is shared by allocation and painting,
// including a repaint between a span write and the following allocation.
{
    let scale = 1, painted = [], now = 1000000;
    class TimerActor extends Actor {
        allocate(box) { this.box = box; }
        set_allocation(box) { this.box = box; }
    }
    class TimerButton extends Button {
        allocate(box) { this.box = box; }
    }
    class Box {
        constructor(props) { Object.assign(this, props); }
        get_width() { return this.x2 - this.x1; }
        get_height() { return this.y2 - this.y1; }
    }
    const st = {Widget: TimerActor, DrawingArea: TimerActor, Button: TimerButton, Icon: TimerActor,
        ThemeContext: {get_for_stage: () => ({scale_factor: scale})}};
    const helpers = new Function('St', 'GObject', 'Pango', 'PangoCairo',
        `${plain(read('lib/widgets/clock.js'))}; return {ink, rounded, text};`)(
        st, {registerClass: klass => klass}, Pango, PangoCairo);
    const {ChronographWidget: Timer, chronographLayout: layout} = new Function('St', 'GObject', 'Atk', 'Gio',
        'GLib', 'Clutter', 'Pango', 'TimerState', 'elapsedText', 'ink', 'rounded', 'text', 'global', 'WidgetRing',
        `${plain(read('lib/widgets/chronograph.js')).replaceAll('import.meta.url',
            JSON.stringify(root.resolve_relative_path('lib/widgets/chronograph.js').get_uri()))}; return {ChronographWidget, chronographLayout};`)(
        st, {registerClass: klass => klass}, {StateType: {HORIZONTAL: 0}}, Gio,
        {get_real_time: () => now * 1000}, {ActorBox: Box}, Pango, TimerState, elapsedText, helpers.ink, helpers.rounded,
        (...args) => { const b = helpers.text(...args); painted.push({value: args[2], ...b}); return b; },
        {stage: {}}, class { destroy() {} });
    const separate = (a, b) => a.x + a.width <= b.x + 1e-6 || b.x + b.width <= a.x + 1e-6 ||
        a.y + a.height <= b.y + 1e-6 || b.y + b.height <= a.y + 1e-6;
    const visual = actor => ({x: actor.box.x1 / scale, y: actor.box.y1 / scale,
        width: actor.box.get_width() * actor.scale_x / scale, height: actor.box.get_height() * actor.scale_y / scale});

    const timer = new Timer({kind: 'clock-timer', noteItem: {w: 2, h: 2},
        config: {state: {duration: 1000, deadline: now + 1000}}});
    const box = new Box({x1: 0, y1: 0, x2: 176, y2: 176});
    timer.vfunc_allocate(box);
    const runningWidth = timer._cardLayout.digits.width;
    const drawing = timer._drawing;
    const paint = () => { timer._paintedLayout = timer._cardLayout; };
    paint();
    let repaints = 0;
    drawing.queue_repaint = () => { repaints++; paint(); };
    now += 1000;
    assert(timer.state.finish(), 'the running timer reaches its deadline');
    timer.vfunc_allocate(box);
    assert(timer._cardLayout.digits.width > runningWidth && repaints === 1,
        'allocating the finished timer repaints its wider digits at the same size');
    timer.vfunc_allocate(box);
    assert(repaints === 1, 'an identical timer allocation does not repaint');
    drawing.allocate = resized => {
        const changed = drawing.box.get_width() !== resized.get_width() || drawing.box.get_height() !== resized.get_height();
        drawing.box = resized;
        if (changed)
            paint();
    };
    timer.vfunc_allocate(new Box({x1: 0, y1: 0, x2: 200, y2: 176}));
    assert(timer._paintedLayout === timer._cardLayout && repaints === 1,
        'a timer resize that paints during allocation does not queue a second repaint');
    timer.destroy();

    const definition = widgetDefinition('clock-timer');
    for (scale of [1, 1.667, 2]) {
        for (let cols = definition.minSpans[0]; cols <= definition.maxSpans[0]; cols++) {
            for (let rows = definition.minSpans[1]; rows <= definition.maxSpans[1]; rows++) {
                for (const [dx, dy] of [[96, 96], [DESKTOP_PITCH, DESKTOP_PITCH], [139.37, 117.19]]) {
                    const w = 80 + (cols - 1) * dx, h = 80 + (rows - 1) * dy;
                    const spans = {w: cols, h: rows}, id = `${cols}x${rows}/${scale}/${dx}`;
                    const actor = new Timer({kind: 'clock-timer', noteItem: spans});
                    actor.vfunc_allocate(new Box({x1: 0, y1: 0, x2: w * scale, y2: h * scale}));
                    const l = layout(true, w, h, false, true, spans), presets = actor._presets.map(visual);
                    assert(presets.every(b => separate(l.label, b) && b.y - l.label.y - l.label.height >= 8 * l.factor - 1e-6),
                        `${id}: timer label has a full gap above every allocated preset`);
                    actor.get_theme_node = () => ({get_font: () => Pango.FontDescription.from_string('Montserrat 14'),
                        lookup_color: () => [true, {red: 255, green: 255, blue: 255, alpha: 255}]});
                    actor._drawing.get_surface_size = () => [w * scale, h * scale];
                    for (const stale of [false, true]) {
                        // Simulate the store changing before the next frame's
                        // allocation; controls still occupy the previous boxes.
                        if (stale) Object.assign(spans, {w: cols === 2 ? 4 : 2, h: rows === 2 ? 4 : 2});
                        const cr = new Cairo.Context(new Cairo.ImageSurface(Cairo.Format.ARGB32,
                            Math.ceil(w * scale), Math.ceil(h * scale)));
                        actor.create_pango_layout = value => { const p = PangoCairo.create_layout(cr); p.set_text(value, -1); return p; };
                        actor._drawing.get_context = () => cr;
                        painted = []; actor._paint();
                        const label = painted.find(b => b.value === 'Timer');
                        assert(label && presets.every(b => separate(label, b)) && label.y >= l.label.y - 1e-6 &&
                            label.y + label.height <= l.label.y + l.label.height + 1e-6,
                        `${id}/${stale}: painted timer label stays in its allocated header above the presets`);
                    }
                    actor.destroy();
                }
            }
        }
    }
}

// Rev 26: resolve each button's foreground, rather than only the toolbar's:
// an explicit child color overrides an inherited on-colour even at dark tones.
{
    const foreground = (css, reset, inherited) => {
        let color = inherited, specificity = -1;
        for (const match of css.matchAll(/([^{}]+)\{([^{}]+)\}/gu)) {
            const ink = match[2].match(/(?:^|;)\s*color:\s*([^;]+);?/u)?.[1].trim();
            if (!ink) continue;
            for (const selector of match[1].trim().split(/,\s*/u)) {
                const parts = selector.trim().split(/\s+/u), leaf = parts.at(-1);
                if (!leaf.includes('.andromeda-widget-control') || /[:>#]/u.test(selector)) continue;
                const classes = [...selector.matchAll(/\.([\w-]+)/gu)].map(m => m[1]);
                if (!classes.every(name => ['andromeda-widget-control', 'andromeda-widget-toolbar', ...reset ? ['reset'] : []].includes(name)))
                    continue;
                if (classes.length >= specificity) {
                    specificity = classes.length;
                    color = ink === 'inherit' ? inherited : ink;
                }
            }
        }
        return color;
    };
    const luminance = color => {
        const c = color.slice(1).match(/../gu).map(v => parseInt(v, 16) / 255)
            .map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
        return c[0] * 0.2126 + c[1] * 0.7152 + c[2] * 0.0722;
    };
    const contrast = (a, b) => (Math.max(luminance(a), luminance(b)) + 0.05) /
        (Math.min(luminance(a), luminance(b)) + 0.05);
    const css = read('stylesheet.css'), fallback = css.match(/\.andromeda-widget-toolbar \{([^}]+)\}/u)[1];
    const fallbackInk = fallback.match(/; color: (#[a-f\d]+)/u)[1];
    assert(foreground(css, false, fallbackInk) === foreground(css, true, fallbackInk) &&
        contrast(fallbackInk, fallback.match(/background-color: (#[a-f\d]+)/u)[1]) >= 4.5,
    'fallback Lap and Reset inherit the same contrasting pill ink');
    const source = read('features/dynamicColor.js');
    const makeRules = new Function('hexFromArgb', 'argbFromRgb', 'rule',
        source.slice(source.indexOf('const hex ='), source.indexOf('const hover =')) +
        source.slice(source.indexOf('const argbOf ='), source.indexOf('// The dock')) +
        source.slice(source.indexOf('const TILE_ALPHA ='), source.indexOf('// Material 3 baseline ink')) +
        source.slice(source.indexOf('function widgetRules('), source.indexOf('function desksRules(')) + '; return widgetRules;')(
        hexFromArgb, argbFromRgb, (selector, properties) => `${selector} {${Object.entries(properties).map(([k, v]) => `${k}: ${v};`).join('')}}`);
    for (const Scheme of [SchemeTonalSpot, SchemeVibrant, SchemeNeutral]) {
        for (const seed of [0xff8c914e, 0xff365fc9]) {
            for (const dark of [false, true]) {
                const scheme = new Scheme(Hct.fromInt(seed), dark, 0, '2025', 'phone'), rules = makeRules(scheme, scheme);
                const expectedInk = hexFromArgb(scheme.onSecondaryContainer);
                const lap = foreground(rules, false, expectedInk), reset = foreground(rules, true, expectedInk);
                assert(lap === expectedInk && reset === expectedInk && contrast(lap, hexFromArgb(scheme.secondaryContainer)) >= 4.5,
                    `${Scheme.name}/${seed}/${dark}: both glyphs resolve to onSecondaryContainer at 4.5:1 or better`);
            }
        }
    }
    const fill = name => read(`icons/andromeda-${name}-symbolic.svg`).match(/fill="([^"]+)"/u)[1];
    assert(fill('lap') === fill('reset') && fill('lap') === '#2e3436',
        'Lap and Reset SVG paths both use the symbolic foreground palette');
}

// Rev 27: overnight QA regressions, using real widget constructors/allocators
// and Cairo/Pango without a display, D-Bus services or folder monitors.
{
    let scale = 1;
    class Box {
        constructor(props) { Object.assign(this, props); }
        get_width() { return this.x2 - this.x1; }
        get_height() { return this.y2 - this.y1; }
    }
    class QAActor extends Actor {
        _init(props = {}) { super._init(props); this.layout_manager = {}; }
        allocate(box) { this.box = box; }
        set_allocation(box) { this.box = box; }
        get_preferred_width() { return [0, this.preferredWidth ?? 40 * scale]; }
        get_preferred_height() { return [0, this.preferredHeight ?? 280 * scale]; }
        add_effect(effect) { (this.effects ??= []).push(effect); }
        get_theme_node() {
            return {get_length: () => 8 * scale, get_content_box: box => new Box({x1: 12 * scale, y1: 12 * scale,
                x2: box.get_width() - 12 * scale, y2: box.get_height() - 12 * scale})};
        }
    }
    class Entry extends QAActor {
        _init(props) {
            super._init(props);
            this.clutter_text = new QAActor();
            Object.assign(this.clutter_text, {get_buffer: () => new QAActor(), set_attributes() {}, has_key_focus: () => false});
            this.hint = new QAActor();
            this.hint.clutter_text.set = props => Object.assign(this.hint.clutter_text, props);
        }
        get_hint_actor() { return this.hint; }
        get_theme_node() {
            return {get_horizontal_padding: () => 0, get_vertical_padding: () => 0, get_border_width: () => 0,
                get_content_box: box => new Box({...box})};
        }
        vfunc_get_preferred_height() { return [20, 20]; }
        vfunc_allocate(box) {
            this.set_allocation(box);
            this.hint.allocation = new Box({...box, y2: box.y1 + 20});
        }
    }
    class Dialog extends QAActor {
        _init(props) { super._init(props); this.contentLayout = new QAActor(); this.add_child(this.contentLayout); }
        setButtons(buttons) { this.buttons = buttons; }
        open() {}
        close() { this.destroy(); }
    }
    class Clip { constructor(radius, options) { Object.assign(this, {radius, ...options}); } }
    const st = {IconTheme: {new: () => ({has_icon: () => false})}, Widget: QAActor, Bin: QAActor, BoxLayout: QAActor, Label: QAActor, Icon: QAActor, DrawingArea: QAActor,
        Button: QAActor, Entry, ScrollView: QAActor, PolicyType: {NEVER: 0, AUTOMATIC: 1}, Side: {TOP: 0, RIGHT: 1, BOTTOM: 2, LEFT: 3},
        ThemeContext: {get_for_stage: () => ({scale_factor: scale})}, Settings: {get: () => new Signals()}};
    const roles = [], painted = [];
    const scope = {St: st, GObject: actorGObject, Gio, GioUnix, GLib, Pango, Atk: {StateType: {HORIZONTAL: 0}},
        Clutter: {ActorBox: Box, Orientation: {VERTICAL: 1}, ActorAlign: {START: 0, CENTER: 1, FILL: 2}, TextDirection: {RTL: 1}, BinLayout: class {}},
        Main: {sessionMode: new Signals(), getStyleVariant: () => 'light', layoutManager: {primaryMonitor: {height: 1600}}},
        global: {stage: new QAActor()}, ModalDialog: {ModalDialog: Dialog}, Shell: {util_get_week_start: () => 0},
        RoundedBoxClip: Clip, RevealBounds: class {}, localFolder, specialFolder: name => `/tmp/${name}`,
        addDays, dayStart, eventsOnDay, monthCells, monthLayout, sameDay,
        filesSource, noteAttributes, noteSurface, followInk() {}, fadeNoteScroll() {},
        timeFormat: () => '%H:%M', watchClock: () => () => {}, openCalendar() {}, editNote() {}, weatherClient: () => null, previewWeather: () => null,
        appMenuIcon: name => new Gio.ThemedIcon({name: `andromeda-${name}-symbolic`}),
        loadImage: () => new QAActor(), ink: (_cr, _actor, role) => roles.push(role),
        text: (_cr, _actor, value, x, y, size, role, weight) => { painted.push({value, size, role, weight}); return {}; }};
    const load = (path, exports, extra = {}, style = false) => {
        const env = {...scope, ...extra};
        return new Function(...Object.keys(env), `${style ? shellStyleBindings : ''}
            ${plain(read(path)).replaceAll('import.meta.url', JSON.stringify(root.resolve_relative_path(path).get_uri()))}
            return {${exports}};`)(...Object.values(env));
    };
    // Use real Cairo paths for fills; the ink spy records the selected roles.
    const {rounded} = load('lib/widgets/clock.js', 'rounded');
    scope.rounded = rounded;
    const {BatteryWidget, batteryRows} = load('lib/widgets/battery.js', 'BatteryWidget, batteryRows', {
        peripheralBatteryText,
        text: (cr, _actor, value, x, y, size, role) => {
            painted.push({value, role, clip: cr.clipExtents()});
            return {};
        },
    });
    const {CalendarWidget} = load('lib/widgets/calendar.js', 'CalendarWidget');
    const {CalendarView} = load('lib/widgets/calendarViews.js', 'CalendarView');
    const ui = load('lib/widgets/localWidget.js', 'LocalCard, accessible, button, column, fileRow, fileThumbnail, iconButton, label, openUri');
    const {FilesWidget} = load('lib/widgets/files.js', 'FilesWidget', ui);
    const {DeskIcon} = load('lib/deskIcon.js', 'DeskIcon');
    const {UpNextWidget, GlanceWidget} = load('lib/widgets/dashboard.js', 'UpNextWidget, GlanceWidget', {...ui, DeskIcon, cookiePoints});
    const {WeatherWidget} = load('lib/widgets/weather.js', 'WeatherWidget');
    class NoteScrollView extends QAActor {
        _init(props) { super._init(props); addScrollbars(this); }
    }
    const {NoteWidget} = load('lib/widgets/note.js', 'NoteWidget', {St: {...st, ScrollView: NoteScrollView, ScrollBar}}, true);
    const {NotesWidget, noteCollectionLayout} = load('lib/widgets/noteViews.js', 'NotesWidget, noteCollectionLayout',
        {NoteWidget}, true);
    const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, 1, 1);
    const batterySurface = new Cairo.ImageSurface(Cairo.Format.ARGB32, 420, 176);
    const devices = [{Type: 2, Percentage: 90}, {Type: 5, Percentage: 15, Model: 'Mouse'}];
    const battery = Object.create(BatteryWidget.prototype);
    Object.assign(battery, {_devices: devices, _spans: {w: 4, h: 2}, _drawing: {
        get_surface_size: () => [420, 176], get_context: () => new Cairo.Context(batterySurface)}});
    battery._paint();
    assert(roles.filter(role => role.endsWith('Container')).join() === 'surfaceContainer,primaryContainer,tertiaryContainer',
        'Rev 27: the real battery painter selects primaryContainer for Type 2 and tertiaryContainer for accessories');
    for (const [i, [name, level, fillRole]] of [['This device', '90%', 'onPrimaryContainer'], ['Mouse', '15%', 'onTertiaryContainer']].entries()) {
        const {x, y, width, height, device} = battery._rows[i];
        const edge = x + width * device.Percentage / 100;
        for (const value of [name, level]) {
            const labels = painted.filter(label => label.value === value);
            assert(labels.length === 2 &&
                labels[0].role === fillRole && labels[0].clip.join() === [x, y, edge, y + height].join() &&
                labels[1].role === 'onSurface' && labels[1].clip.join() === [edge, y, x + width, y + height].join(),
            `Battery ${value}: use container ink up to the fill edge and onSurface over the remaining track`);
        }
    }
    assert(battery._inkBounds.length === 4, 'Battery keeps one ink bound per name or percentage label');
    const store = {notes: {notes: [], get: () => null}, watchNotes: () => () => {}, flush() {}};
    const collection = new NotesWidget({kind: 'note-collection', noteStore: store});
    for (scale of [1, 1.667, 2]) {
        for (const pitch of [96, DESKTOP_PITCH, 128]) {
            for (let cols = 2; cols <= 8; cols++) {
                for (let rows = 1; rows <= 8; rows++) {
                    const w = 80 + (cols - 1) * pitch, h = 80 + (rows - 1) * pitch;
                    for (const reports of [[devices[0]], devices]) {
                        const bars = batteryRows(w, h, reports, {w: cols, h: rows});
                        const f = Math.max(1, Math.min(2, cols / 4, rows / 2));
                        assert(bars.every((bar, i) => bar.height <= 56 * f && bar.y >= 10 * f - 1e-6 &&
                            bar.y + bar.height <= h - 10 * f + 1e-6 && (!i ||
                                Math.abs(bar.y - bars[i - 1].y - bars[i - 1].height - 2 * f) < 1e-6)),
                        'Rev 27: single and multiple battery rows obey the scaled 56dp cap and stack without stretching');
                        assert(Math.abs((bars[0].y + bars.at(-1).y + bars.at(-1).height) / 2 - h / 2) < 1e-6,
                            'Rev 27: the packed battery group is vertically centered at every span and device scale');
                    }
                }
            }
        }
        for (const [w, h] of [[176, 176], [240, 240], [368, 272], [752, 752]]) {
            collection.vfunc_allocate(new Box({x1: 0, y1: 0, x2: w * scale, y2: h * scale}));
            const layout = noteCollectionLayout(w - 24, h - 24);
            const buttons = [...collection._sideButtons.slice(0, layout.buttons.length), ...layout.more ? [collection._moreButton] : []];
            assert(buttons.length >= 4 && buttons.every((button, i) => {
                const b = button.box;
                return Math.abs(b.x2 - b.x1 - b.y2 + b.y1) < 1e-6 && b.x2 - b.x1 >= 32 * scale - 1e-6 &&
                    b.x2 - b.x1 <= 40 * scale + 1e-6 && b.y2 <= (h - 24) * scale + 1e-6 &&
                    (!i || b.y1 >= buttons[i - 1].box.y2 + 4 * scale - 1e-6);
            }), `Rev 27/${w}x${h}/${scale}: real collection actions fit with equal circles and packed gaps`);
            assert(collection._listScroll.clip_to_allocation &&
                collection._listScroll.box.x2 + 8 * scale <= collection._toolbar.box.x1 + 1e-6 &&
                !(collection._toolbar instanceof ScrollView),
            'Rev 27: the scrollbar is clipped inside the list and cannot paint over the action column');
            assert(collection._sideButtons.slice(layout.buttons.length).every(button => !button.can_focus &&
                !button.box.get_width() && !button.clip.width),
            'Rev 27: actions moved into overflow do not leave hidden keyboard or pointer targets');
        }
        collection.vfunc_allocate(new Box({x1: 0, y1: 0, x2: 176 * scale, y2: 176 * scale}));
        collection._moreButton.emit('clicked', 1);
        const dialog = [...collection._dialogs][0];
        assert(dialog.contentLayout.children.slice(1).map(button => button.label).join() === 'Find a note,Quick note',
            'Rev 27: Find and Quick note remain reachable in the compact collection overflow');
        dialog.close();
        const today = new CalendarWidget(), schedule = new CalendarView({kind: 'calendar-schedule'});
        const recent = new FilesWidget({kind: 'recent-files'}), next = new UpNextWidget();
        for (const card of [today, schedule, recent])
            assert(card._scroll.style_class.split(' ').includes('andromeda-widget-list-scroll'),
                'Rev 27: Today, Schedule and Recent files construct the shared fade ScrollView');
        assert(next._scroll === null, 'Rev 29: Up next replaces scrolling rows with a bounded composition');
        today.vfunc_allocate(new Box({x1: 0, y1: 0, x2: 176 * scale, y2: 176 * scale}));
        assert(today._group.clip_to_allocation && today._scroll.min_height === 0 && today._scroll.y_expand &&
            today._group.box.y2 * today._group.scale_y <= 164 * scale + 1e-6,
        'Rev 27: an overfull Today group scrolls its events inside the padded bottom edge');
        for (const card of [today, schedule, recent, next]) card.destroy();
        for (const [iw, ih] of [[160, 40], [40, 160], [80, 80]]) {
            const thumb = ui.fileThumbnail({uri: 'file:///unused.jpg', mime: 'image/jpeg', size: 0}, 88);
            Object.assign(thumb._image, {preferredWidth: iw * scale, preferredHeight: ih * scale});
            thumb.vfunc_allocate(new Box({x1: 0, y1: 0, x2: 88 * scale, y2: 88 * scale}));
            const b = thumb._image.box;
            assert(b.x1 <= 0 && b.y1 <= 0 && b.x2 >= 88 * scale && b.y2 >= 88 * scale &&
                Math.abs(b.get_width() / b.get_height() - iw / ih) < 1e-6 &&
                Math.abs(b.x1 + b.x2 - 88 * scale) < 1e-6 && Math.abs(b.y1 + b.y2 - 88 * scale) < 1e-6 &&
                thumb.clip_to_allocation && thumb.effects[1].local,
            'Rev 27: landscape, portrait and square thumbnails cover-crop centrally inside their rounded tile');
            thumb.destroy();
        }
        const glanceForSpan = (w, h) => Object.assign(Object.create(GlanceWidget.prototype), {
            _context: {noteItem: {w, h}}, _dateButton: new QAActor(),
            _day: new QAActor({opacity: 255}), _shortDay: new QAActor({opacity: 0}),
            _weatherButton: new QAActor(), _icon: {visible: false}, _eventButton: new QAActor({preferredWidth: 0}),
            _eventTime: new QAActor({parent: new QAActor()}),
        });
        for (const pitch of [96, DESKTOP_PITCH, 128, 160]) {
            const w = 80 + 7 * pitch, h = 80 + 3 * pitch;
            const weather = Object.create(WeatherWidget.prototype);
            Object.assign(weather, {_spans: {w: 8, h: 4}, _preview: false, _freeform: false,
                _data: weatherModel.sampleWeather(), _measure: (value, size) => value.length * size * 0.6});
            const {group, labels, icons, factor} = weather._layout(w * scale, h * scale);
            assert(factor === 2 && Math.abs(group.x + group.width / 2 - w / 2) < 1e-6 &&
                Math.abs(group.y + group.height / 2 - h / 2) < 1e-6 && group.width <= 368 * factor &&
                labels.find(label => label.value === 'Your city').size === 16 * factor && icons[0][2] === 30 * factor,
            'Rev 27: large Weather centers a bounded composition and doubles its text and icons on loose grids');
            const glance = glanceForSpan(8, 2);
            glance.vfunc_allocate(new Box({x1: 0, y1: 0, x2: w * scale, y2: (80 + pitch) * scale}));
            const first = glance._dateButton.box, last = glance._eventButton.box;
            const right = last.x1 + last.get_width() * 2;
            assert(glance._dateButton.scale_x === 2 && glance._weatherButton.scale_x === 2 &&
                Math.abs((first.x1 + right) / 2 - w * scale / 2) < 1e-6 &&
                Math.abs(first.y1 + first.get_height() - (80 + pitch) * scale / 2) < 1e-6 && right - first.x1 <= 736 * scale,
            'Rev 27: large At a Glance keeps its three scaled sections together in the card center');
        }
        const glance = glanceForSpan(4, 1);
        const box = new Box({x1: 0, y1: 0, x2: 368 * scale, y2: 80 * scale});
        for (const [preferred, expected] of [[80, 328 * 0.32 * scale], [160, Math.ceil(160 * scale)], [400, 344 * scale]]) {
            glance._dateButton.preferredWidth = preferred * scale;
            glance.vfunc_allocate(box);
            assert(Math.abs(glance._dateButton.box.get_width() - expected) < 1e-6 &&
                Math.abs(glance._eventButton.box.x2 - 356 * scale) < 1e-6,
            'At a Glance keeps the standard proportions or grants the date its full width first');
        }
    }
    const note = new NoteWidget();
    const hint = note.entry.get_hint_actor().clutter_text;
    assert(hint.line_wrap && hint.line_wrap_mode === Pango.WrapMode.WORD_CHAR && hint.ellipsize === Pango.EllipsizeMode.END &&
        note.entry.clutter_text.ellipsize === Pango.EllipsizeMode.END,
    'single-note and Quick note text and hints wrap with end ellipsization');
    const hintActor = note.entry.get_hint_actor();
    hintActor.get_preferred_height = width => [20, width < 100 ? 40 : 20];
    assert(note.entry.vfunc_get_preferred_height(56)[1] === 40 && note.entry.vfunc_get_preferred_height(120)[1] === 20,
        'a narrow paragraph hint reserves its wrapped height without growing a roomy entry');
    note.entry.vfunc_allocate(new Box({x1: 0, y1: 0, x2: 56, y2: 40}));
    assert(hintActor.box.get_height() === 40, 'the 1x1 note hint is allocated both of its wrapped lines');
    note.destroy(); collection.destroy();
    const month = new CalendarView({kind: 'calendar-month'});
    month._drawing.get_surface_size = () => [368 * scale, 368 * scale];
    month._drawing.get_context = () => new Cairo.Context(surface);
    painted.length = 0; month._paint();
    const days = painted.filter(label => /^\d+$/u.test(label.value));
    assert(days.length === 42 && days.every(day => day.size === 13 && day.weight === Pango.Weight.NORMAL) &&
        days.some(day => day.role === 'onSurfaceVariant') && days.some(day => day.role === 'onPrimary'),
    'Rev 27: Month matches the popup 13dp regular day numbers, dimmed days and accented today');
    month.destroy();
    const css = read('stylesheet.css');
    assert(/\.andromeda-widget-list-scroll \{ -st-vfade-offset: 32px; \}/u.test(css) &&
        ['schedule-events', 'local-body'].every(name =>
            new RegExp(`\\.andromeda-widget-${name} \\{[^}]*padding-bottom: 12px;`, 'u').test(css)),
    'Rev 27: shared list fades use 32px and schedule/local children reserve bottom padding for the last row');
}

// Rev 27 (7–8): resolve dynamic paint over the later fallback sheet, exercise
// square row plates, and measure proportional arc lettering with real Pango.
{
    const dynamic = read('features/dynamicColor.js');
    const makeRules = new Function('hexFromArgb', 'argbFromRgb', 'rule',
        dynamic.slice(dynamic.indexOf('const hex ='), dynamic.indexOf('const hover =')) +
        dynamic.slice(dynamic.indexOf('function rgba('), dynamic.indexOf('// The dock')) +
        dynamic.slice(dynamic.indexOf('const TILE_ALPHA ='), dynamic.indexOf('// GNOME marks days')) +
        dynamic.slice(dynamic.indexOf('function desktopIconRules('), dynamic.indexOf('function desksRules(')) +
        '; return scheme => desktopIconRules(scheme, scheme) + widgetRules(scheme, scheme);')(
        hexFromArgb, argbFromRgb, (selector, props) => `${selector} {${Object.entries(props).map(([k, v]) => `${k}: ${v};`).join('')}}`);
    const resolve = (css, classes) => {
        const values = {}, ranks = {};
        for (const [, selectors, body] of css.matchAll(/([^{}]+)\{([^{}]+)\}/gu)) {
            for (const selector of selectors.trim().split(/,\s*/u)) {
                if (/[:>#]/u.test(selector)) continue;
                const names = [...selector.matchAll(/\.([\w-]+)/gu)].map(m => m[1]);
                if (!names.length || !names.every(name => classes.includes(name))) continue;
                for (const [, name, value] of body.matchAll(/([\w-]+):\s*([^;]+);/gu)) {
                    if (names.length < (ranks[name] ?? -1)) continue;
                    ranks[name] = names.length; values[name] = value.trim();
                }
            }
        }
        return values;
    };
    const luminance = color => {
        const c = color.slice(1).match(/../gu).map(v => parseInt(v, 16) / 255)
            .map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
        return c[0] * 0.2126 + c[1] * 0.7152 + c[2] * 0.0722;
    };
    const contrast = (a, b) => (Math.max(luminance(a), luminance(b)) + 0.05) /
        (Math.min(luminance(a), luminance(b)) + 0.05);
    for (const Scheme of [SchemeTonalSpot, SchemeVibrant, SchemeNeutral]) {
        for (const seed of [0xff8c914e, 0xff365fc9]) {
            for (const level of [-1, 0, 1]) {
                for (const dark of [false, true]) {
                    const scheme = new Scheme(Hct.fromInt(seed), dark, level, '2025', 'phone'), rules = makeRules(scheme);
                    const sheet = rules + read('stylesheet.css');
                    const toggle = resolve(sheet, ['andromeda-widget-control', 'primary', 'stopwatch',
                        ...dark ? [] : ['andromeda-desktop-light']]);
                    const face = hexFromArgb(scheme.secondaryPalette.tone(dark ? 20 : 95));
                    assert(contrast(toggle.color, toggle['background-color']) >= 4.5 &&
                        contrast(toggle['background-color'], face) >= 3,
                    'Rev 27: stopwatch disc and glyph meet contrast in both schemes at every contrast setting');
                    if (!dark)
                        assert(toggle['background-color'] === hexFromArgb(scheme.primary) && toggle.color === hexFromArgb(scheme.onPrimary),
                            'Rev 27: the light stopwatch resolves primary/onPrimary over fallback CSS');
                    const halo = resolve(sheet, ['andromeda-desktop-widget-frame-halo']);
                    assert(halo.border === (dark ? '0' : '1px solid white') && halo['background-color'] === 'transparent' &&
                        halo['border-radius'] === '33px' && !halo['box-shadow'],
                    'Rev 28: the concentric halo paints only a white border in light mode');
                    for (const name of ['widget-frame', 'resize-handle']) {
                        const ring = resolve(sheet, [`andromeda-desktop-${name}`]);
                        const color = ring[name === 'widget-frame' ? 'border-color' : 'background-color'];
                        if (dark) {
                            assert(!rules.includes(`.andromeda-desktop-${name}.andromeda-desktop-${name}`) &&
                                ring['box-shadow'] === 'none', 'Rev 27: dark selection paint keeps its fallback unchanged');
                        } else {
                            assert(color === hexFromArgb(scheme.onSurface) &&
                                ring['box-shadow'] === (name === 'widget-frame' ? 'none' : '0 0 0 1px white') &&
                                contrast(color, '#ffffff') >= 3, 'Rev 28: light selection uses dark ink with the frame halo drawn separately');
                            for (const wallpaper of ['#fafafa', '#ddd8e7', '#777777', '#212121', '#000000'])
                                assert(Math.max(contrast(color, wallpaper), contrast('#ffffff', wallpaper)) >= 3,
                                    'Rev 27: ring/dot ink or halo clears 3:1 on light, dark and midtone wallpapers');
                        }
                    }
                }
            }
        }
    }
    for (const light of ['andromeda-desktop-light', 'andromeda-widget-light']) {
        const toggle = resolve(read('stylesheet.css'), ['andromeda-widget-control', 'primary', 'stopwatch', light]);
        assert(contrast(toggle.color, toggle['background-color']) >= 4.5 && contrast(toggle['background-color'], '#f5eff7') >= 3,
            'Rev 27: light desktop and picker fallback stopwatch discs also meet contrast');
    }
    let scale = 1;
    class PlateActor extends Actor { add_effect() {} }
    const st = {Widget: PlateActor, DrawingArea: Actor, BoxLayout: Actor, Button, Label: Actor, Icon: Actor,
        ThemeContext: {get_for_stage: () => ({scale_factor: scale})}};
    const ui = new Function('St', 'GObject', 'Atk', 'Clutter', 'Gio', 'Pango', 'RevealBounds', 'RoundedBoxClip', 'ModalDialog', 'global',
        `${plain(read('lib/widgets/localWidget.js'))}; return {fileRow, fileThumbnail};`)(
        st, {registerClass: klass => klass}, {StateType: {HORIZONTAL: 0}},
        {Orientation: {VERTICAL: 1}, ActorAlign: {CENTER: 2}}, Gio, Pango, class {}, class {}, {ModalDialog: Actor}, {stage: {}});
    const clocks = new Function('St', 'GObject', 'Pango',
        `${plain(read('lib/widgets/clock.js'))}; return {dateArc, analogDateLayout, measureText};`)(
        st, {registerClass: klass => klass}, Pango);
    class PaintedButton extends Button {
        add_style_class_name(name) { this.style_class += ` ${name}`; }
    }
    const Stopwatch = new Function('St', 'GObject', 'Atk', 'Gio', 'GLib', 'StopwatchState', 'elapsedText',
        `${plain(read('lib/widgets/chronograph.js')).replaceAll('import.meta.url',
            JSON.stringify(root.resolve_relative_path('lib/widgets/chronograph.js').get_uri()))}; return ChronographWidget;`)(
        {...st, Button: PaintedButton}, {registerClass: klass => klass}, {StateType: {HORIZONTAL: 0}}, Gio,
        {get_real_time: () => 0}, StopwatchState, elapsedText);
    const stopwatch = new Stopwatch({kind: 'clock-stopwatch', saveConfig() {}});
    assert(stopwatch._toggle.style_class.split(' ').includes('stopwatch') &&
        !stopwatch._reset.style_class.split(' ').includes('stopwatch'),
    'Rev 27: only the real stopwatch Play/Pause disc opts into its contrasting paint');
    stopwatch.destroy();
    const actor = new Actor(), measure = (...args) => clocks.measureText(actor, ...args);
    for (scale of [1, 1.667, 2]) {
        for (const record of [{name: 'Report.pdf', mime: 'application/pdf'}, {name: 'Documents', mime: 'inode/directory', directory: true}]) {
            const rowButton = ui.fileRow(record, () => {}, true), plate = rowButton.child.children[0];
            assert(plate.width === 56 * scale && plate.height === 56 * scale && plate.x_align === 2 && plate.y_align === 2 &&
                !plate.x_expand && !plate.y_expand, 'Rev 27: shared Recent files/Up next plate stays a square at the row height');
            rowButton.destroy();
        }
        for (const diameter of [80, 96, 176]) {
            for (const value of ['Fri 13', 'Wed 30']) {
                const layout = clocks.analogDateLayout('scallop', diameter * scale, scale, value, Math.PI, measure);
                const metrics = [...value].map(glyph => measure(glyph, layout.fontSize, true));
                const stretch = layout.radius / (layout.radius - Math.max(...metrics.map(m => m.height)) / 2);
                const origins = layout.glyphs.map((g, i) => (g.rotation - 2 * Math.PI) * -layout.radius -
                    (metrics[i].bearing + metrics[i].width / 2) * stretch);
                assert(metrics[3].width === 0 && metrics[3].advance > 0, 'Rev 27: Pango measures a space advance despite empty ink');
                for (let i = 1; i < origins.length; i++)
                    assert(Math.abs(origins[i] - origins[i - 1] - metrics[i - 1].advance * stretch) < 1e-6,
                        'Rev 27: arc origins follow measured advances with one uniform curvature adjustment, including i and spaces');
            }
        }
    }
}

// Rev 27 (9–10): MessageTray Action.activate invokes its callback, then destroys
// the nonresident notification. Keep that order and the real owner callbacks.
{
    let now = 0, next = 0, scale = 1, saved, duringSnooze = false;
    const timers = new Map(), notices = [], tokens = [], sources = [];
    class Box {
        constructor(props) { Object.assign(this, props); }
        get_width() { return this.x2 - this.x1; }
        get_height() { return this.y2 - this.y1; }
    }
    class RingActor extends Actor {
        allocate(box) { this.box = box; }
        set_allocation(box) { this.box = box; }
    }
    class AlarmEntry extends RingActor {
        _init() { super._init({visible: false}); }
    }
    class AlarmButton extends Button { allocate(box) { this.box = box; } }
    class Action {
        constructor(label, callback) { this.label = label; this._callback = callback; }
        activate() { this._callback(); }
    }
    class Notification extends Actor {
        _init(props) { super._init(props); this.actions = []; }
        addAction(label, callback) {
            const action = new Action(label, () => { callback(); if (!this.resident) this.destroy(); });
            this.actions.push(action);
            return action;
        }
    }
    class Source extends Actor {
        _init(props) { super._init(props); this.notifications = []; sources.push(this); }
        addNotification(notification) {
            this.notifications.push(notification); notices.push(notification);
            notification.connect('destroy', () => {
                const index = this.notifications.indexOf(notification);
                assert(index >= 0, 'Rev 27: MessageTray removes each notification exactly once');
                this.notifications.splice(index, 1);
                if (!this._inDestruction && !this.notifications.length) this.destroy();
            });
        }
        destroy() {
            this._inDestruction = true;
            while (this.notifications.length) this.notifications[0].destroy();
            super.destroy();
        }
    }
    const glib = {PRIORITY_DEFAULT: 0, SOURCE_REMOVE: false, SOURCE_CONTINUE: true,
        get_real_time: () => now * 1000, get_user_data_dir: GLib.get_user_data_dir, get_system_data_dirs: GLib.get_system_data_dirs,
        timeout_add(_priority, delay, callback) { timers.set(++next, {delay, callback}); return next; },
        source_remove: id => timers.delete(id)};
    const ringGio = {Cancellable: Gio.Cancellable, Settings: class extends Signals {
        get_boolean(key) { assert(key === 'event-sounds', 'known alarm sound key'); return true; }
    }};
    const globals = {stage: new Actor(), display: {get_sound_player: () => ({play_from_theme(_name, _title, token) { tokens.push(token); }})}};
    const st = {Widget: RingActor, DrawingArea: RingActor, Button: AlarmButton, Icon: RingActor,
        ThemeContext: {get_for_stage: () => ({scale_factor: scale})}};
    const gobject = {registerClass: klass => klass};
    const WidgetRing = new Function('Gio', 'GLib', 'Main', 'MessageTray', 'global', 'themeSound',
        `${plain(read('lib/widgets/ringing.js'))}; return WidgetRing;`)(ringGio, glib, {messageTray: {add() {}}},
        {Source, Notification, Urgency: {CRITICAL: 2}, PrivacyScope: {SYSTEM: 0}}, globals, name => name);
    const Alarm = new Function('St', 'GObject', 'Atk', 'Clutter', 'GLib', 'PopupMenu', 'AlarmState', 'localDate', 'WidgetRing',
        'TimeEntry', 'watchClock', 'timeFormat', 'Pango', 'global',
        `${plain(read('lib/widgets/alarm.js'))}; return AlarmWidget;`)(st, gobject, {StateType: {HORIZONTAL: 0}},
        {ActorBox: Box, EVENT_PROPAGATE: false}, glib, {Switch: RingActor},
        class extends AlarmState {constructor(config, _now, _zone, pending) { super(config, () => now, () => GLib.TimeZone.new_utc(), pending); }},
        localDate, WidgetRing, AlarmEntry, () => () => {}, () => '%-I:%M', Pango, globals);
    const fire = id => {
        const timer = timers.get(id); timers.delete(id); timer.callback();
    };
    const save = config => {
        if (duringSnooze)
            assert(config.alarm.enabled && config.alarm.snoozeUntil === now + 600000 && config.alarmDeadline === now + 600000,
                'Rev 27: Snooze persists only the armed ten-minute state, never a transient Stop');
        saved = config;
    };
    for (const repeat of ['once', 'daily', 'weekdays']) {
        for (const finish of ['Stop', 'dismiss']) {
            now = GLib.DateTime.new_from_iso8601('2026-11-13T06:59:58Z', null).to_unix() * 1000;
            let alarm = new Alarm({config: {alarm: {enabled: true, hour: 7, repeat}}, saveConfig: save});
            for (let snooze = 0; snooze < 2; snooze++) {
                now = alarm.state.deadline; fire(alarm._deadline);
                const notice = notices.at(-1), token = tokens.at(-1);
                assert(alarm._ring.active && alarm.state.ringing && saved.alarm.enabled,
                    `Rev 27/${repeat}: scheduled alarm rings and stays enabled`);
                duringSnooze = true;
                notice.actions.find(action => action.label === 'Snooze').activate();
                duringSnooze = false;
                assert(!alarm._ring.active && !alarm.state.ringing && token.is_cancelled() && notice.destroyed &&
                    notice.source.destroyed && alarm.state.deadline === now + 600000 && timers.size === 1 &&
                    timers.get(alarm._deadline).delay === 600000, `Rev 27/${repeat}: notification Snooze stops sound and arms exactly ten minutes`);
                alarm.destroy();
                assert(!timers.size, 'Rev 27: teardown releases the snooze deadline');
                alarm = new Alarm({config: saved, saveConfig: save});
                assert(alarm.state.deadline === now + 600000 && timers.size === 1,
                    `Rev 27/${repeat}: snooze survives widget reconstruction`);
            }
            now = alarm.state.deadline; fire(alarm._deadline);
            const notice = notices.at(-1);
            if (finish === 'Stop') notice.actions.find(action => action.label === 'Stop').activate();
            else notice.destroy();
            assert(!alarm._ring.active && !alarm.state.ringing && tokens.at(-1).is_cancelled() &&
                (repeat === 'once' ? !saved.alarm.enabled && alarm.state.deadline === null && !timers.size
                    : saved.alarm.enabled && alarm.state.deadline > now && timers.size === 1),
            `Rev 27/${repeat}/${finish}: only final Once stop/dismiss retires the alarm; repeats remain scheduled`);
            alarm.destroy();
        }
    }
    const definition = widgetDefinition('clock-alarm');
    const overlap = (a, b) => a.x1 < b.x2 && b.x1 < a.x2 && a.y1 < b.y2 && b.y1 < a.y2;
    for (scale of [1, 1.667, 2]) {
        for (let w = definition.minSpans[0]; w <= definition.maxSpans[0]; w++) {
            for (let h = definition.minSpans[1]; h <= definition.maxSpans[1]; h++) {
                const alarm = new Alarm({noteItem: {w, h}, saveConfig: save});
                for (const editing of [false, true]) {
                    alarm._entry.editing = alarm._entry.visible = editing; alarm._update();
                    alarm.vfunc_allocate(new Box({x1: 0, y1: 0, x2: (w * 96 - 16) * scale, y2: (h * 96 - 16) * scale}));
                    const area = alarm._details;
                    assert(area.reactive && !(area instanceof Button) && !alarm.ownControl(area) && !alarm.containsInput(area) &&
                        !alarm.ownControl(null) && !alarm.containsInput(null) &&
                        area.box.get_height() >= 40 * scale &&
                        [alarm._timeButton, alarm._periodButton, alarm._toggleButton, alarm._repeatButton, alarm._entry]
                            .every(control => !control.visible || !overlap(area.box, control.box)),
                    'Rev 27: label/next-ring band is plain card space separate from every visible alarm control');
                    for (const control of [alarm._timeButton, alarm._periodButton, alarm._toggleButton, alarm._repeatButton, alarm._entry])
                        assert(alarm.ownControl(control) === !!control.visible && alarm.containsInput(control) === !!control.visible,
                            'Rev 27: alarm input ownership follows control visibility while editing');
                }
                alarm._ring.active = true; alarm._update();
                assert(alarm.ownControl(alarm._stopButton) && !alarm.ownControl(alarm._toggleButton) &&
                    !alarm.ownControl(alarm._details), 'Rev 27: ringing keeps Stop local and leaves the details band plain');
                alarm._ring.active = false;
                alarm.destroy();
            }
        }
    }
    assert(!timers.size && sources.every(source => source.destroyed), 'Rev 27: all alarm deadlines, notifications and sources are released');
}

// Rev 28: both color modes inherit the dynamic widget palette, including hover ink.
{
    const source = read('features/dynamicColor.js'), rules = [];
    const makeRules = new Function('hexFromArgb', 'argbFromRgb', 'rule',
        source.slice(source.indexOf('const hex ='), source.indexOf('const hover =')) +
        source.slice(source.indexOf('const argbOf ='), source.indexOf('// The dock')) +
        source.slice(source.indexOf('const TILE_ALPHA ='), source.indexOf('// Material 3 baseline ink')) +
        source.slice(source.indexOf('function widgetRules('), source.indexOf('function desksRules(')) + '; return widgetRules;')(
        hexFromArgb, argbFromRgb, (selector, properties) => { rules.push({selector, properties}); return ''; });
    const luminance = color => {
        const c = color.slice(1).match(/../gu).map(v => parseInt(v, 16) / 255)
            .map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
        return c[0] * 0.2126 + c[1] * 0.7152 + c[2] * 0.0722;
    };
    const contrast = (a, b) => (Math.max(luminance(a), luminance(b)) + 0.05) /
        (Math.min(luminance(a), luminance(b)) + 0.05);
    for (const Scheme of [SchemeTonalSpot, SchemeVibrant, SchemeNeutral]) {
        for (const seed of [0xffdbc26b, 0xff365fc9]) {
            for (const dark of [false, true]) {
                rules.length = 0;
                const scheme = new Scheme(Hct.fromInt(seed), dark, 0, '2025', 'phone');
                makeRules(scheme, scheme);
                const surface = rules.find(rule => rule.selector.includes('widget-individual') && !rule.selector.includes('has-photo'));
                const photo = rules.find(rule => rule.selector.includes('widget-individual') && rule.selector.includes('has-photo'));
                assert(surface.properties['background-color'] === hexFromArgb(scheme.primaryContainer) &&
                    surface.properties.color === hexFromArgb(scheme.onPrimaryContainer) &&
                    photo.properties['background-color'] === 'transparent' && photo.properties.color === '#ffffff',
                `${Scheme.name}/${dark}: fallback uses primaryContainer ink, while the portrait has a transparent surface and white name`);
                const controls = rules.filter(rule => rule.selector.includes('widget-contact-action') && rule.properties.color);
                assert(controls.length === 6 && controls.every(rule => contrast(rule.properties.color, rule.properties['background-color']) >= 4.5),
                    `${Scheme.name}/${dark}: birthday chip, action discs and hover ink have at least 4.5:1 contrast`);
            }
        }
    }
}

await deleteTree(noteStores, null);
print(`widgets: ${checks} checks passed`);
