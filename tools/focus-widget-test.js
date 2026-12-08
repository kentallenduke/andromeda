// Display-free widget, its real visibility gate, and the Focus scheduler.
import * as model from '../lib/focusModel.js';
import * as data from '../lib/widgets/focusData.js';
import {environment, read, settle, Signals} from './widget-test-utils.js';

const {MINUTE, SECOND, FocusModel, timerSchedule} = model;
let checks = 0;
function assert(value, message) {
    if (!value) throw new Error(message);
    checks++;
}

const e = environment();
e.clutter.ActorAlign = {CENTER: 0};
const wallClock = new Signals();
e.bindings.Main.panel = {statusArea: {dateMenu: {_clock: wallClock}}};
class Actor extends e.Actor {
    _init(props = {}) {
        super._init(props);
        this.layout_manager = {};
        if (props.child)
            this.add_child(props.child);
    }
    contains(actor) { return this === actor || this.children.some(child => child.contains(actor)); }
    get_children() { return [...this.children]; }
    destroy_all_children() { for (const child of this.get_children()) child.destroy(); }
    hide() { this.visible = false; }
    set_scale(x, y) { this.scale_x = x; this.scale_y = y; }
    get_preferred_height() { return [0, this.height || 44]; }
}
class Dial extends Actor {
    setReady(minutes) { this.state = 'ready'; this.minutes = minutes; }
    setActive(session) { this.state = session.phase; this.remaining = session.remaining; }
    setEnding() { this.state = 'ending'; }
}
const {focusAvailability, focusFeature} = e.load('lib/focusAvailability.js', 'focusAvailability, focusFeature', {EventEmitter: Signals});
const {watchOnScreen} = e.load('lib/widgets/onScreen.js', 'watchOnScreen');
const drawing = e.load('lib/widgets/systemDrawing.js', 'allocateMeter, widgetScale');
const st = {...e.bindings.St, Widget: Actor, Button: Actor, Icon: Actor, Label: Actor, BoxLayout: Actor};
const {button} = e.load('lib/widgets/localWidget.js', 'button', {St: st, ModalDialog: {ModalDialog: Actor}});
const {FocusWidget} = e.load('lib/widgets/focus.js', 'FocusWidget', {
    ...drawing, ...model, ...data, watchOnScreen, focusAvailability, focusFeature, button,
    FocusDial: Dial, WIDGET_DIAL_DIAMETER: 176, St: st,
    accessible: actor => actor, column: () => new Actor(), softLineBreaks: text => text,
    label: text => new Actor({text}),
});

const extension = {_features: new Map()};
const span = {w: 2};
const widget = new FocusWidget({extension, noteItem: span});
const actions = () => widget._actions.get_children();
const steps = () => widget._steps.get_children();
const names = controls => controls.map(control => control.accessible_name).join(', ');
assert(!focusFeature(extension) && widget.accessible_name === 'Focus, 25 minutes' && names(actions()) === 'Start Focus' &&
    !actions()[0].reactive && !widget._dialButton.reactive, 'a missing Focus feature leaves the square ready controls insensitive');

const method = read('features/focus.js').match(/^    _schedule\(\) \{[\s\S]*?^    \}/mu)[0];
const schedule = new Function('timerSchedule', 'GLib', `return {${method}}._schedule;`)(timerSchedule, e.bindings.GLib);
let now = 0, opens = 0;
let formattedTime;
const session = new FocusModel(() => now);
const focus = {model: session, enabled: true, draftDuration: 25, now: () => now,
    clockTime(time) { formattedTime = time; return '2:47 PM'; },
    pomodoroIcon: {}, endingTitle: 'Great job! 🎉', _views: new Set(), _sources: new Map(), _schedule: schedule,
    addView(view) { this._views.add(view); }, removeView(view) { this._views.delete(view); this._schedule(); },
    viewVisibilityChanged() { this._schedule(); },
    _cancel(name) { e.bindings.GLib.source_remove(this._sources.get(name)); this._sources.delete(name); },
    sync() { for (const view of this._views) view.sync(); this._schedule(); },
    start() { session.start(this.draftDuration, this.options); this.sync(); },
    editDuration(minutes) { this.draftDuration = minutes; this.sync(); },
    extend() { session.extend(); this.sync(); },
    finish() { session.finish(); this.sync(); },
    skip() { session.skip(); this.sync(); }, openSettings() { opens++; }};
extension._features.set('focus', focus);
focusAvailability.emit('changed', extension);
assert(focusFeature(extension) === focus && focus._views.has(widget) && actions()[0].reactive, 'later enable attaches the existing widget');
const preview = new FocusWidget({preview: true, extension, noteItem: {w: 4}});
assert(focus._views.size === 1 && preview._dial.minutes === 25 && !preview._wide && !preview.countdownVisible(),
    'picker always gets a sample 2×2 dial without subscribing to Focus or visibility');
assert(wallClock.signals.length === 1, 'only the live widget follows the wall clock');
preview.destroy();

const click = control => {
    assert(widget.containsInput(control) && control.can_focus, `active input has its own focus and click target (${control.accessible_name})`);
    control.emit('clicked');
};
click(widget._dialButton);
click(actions()[0]);
assert(session.state === 'active' && opens === 1 && names(actions()) === 'Finish Focus', 'square Start opens no popup');
assert(widget.accessible_name === 'Focus is on, 25 minutes left' && widget._secondary.text === 'Until 2:47 PM', 'running copy and name');
assert(!widget.countdownVisible() && [...e.timers.values()][0].delay === 60000, 'off-screen countdown schedules a minute wakeup');

e.allocate(widget, 192, 192);
e.mapped(widget, true);
await settle();
e.flushIdle();
assert(widget.countdownVisible() && [...e.timers.values()][0].delay === 1000, 'exposing the widget switches to a second tick');
const cover = new Signals({minimized: false, showing_on_its_workspace: () => true, get_window_type: () => 0,
    get_frame_rect: () => ({x: 0, y: 0, width: 600, height: 600})});
e.workspace.list_windows = () => [cover];
now = session.endTime - 2 * MINUTE - 17 * SECOND;
e.display.emit('restacked');
e.flushIdle();
assert(widget.mapped && !widget.countdownVisible() && [...e.timers.values()][0].delay === 17000,
    'a covered widget wakes at the next minute boundary before the last minute');
const panel = {countdownVisible: () => true};
focus.addView(panel); focus.viewVisibilityChanged();
assert([...e.timers.values()][0].delay === 1000, 'a visible panel can still request seconds while the widget is covered');
focus.removeView(panel);
now = session.endTime - 17 * SECOND;
focus.sync();
assert(!widget.countdownVisible() && [...e.timers.values()][0].delay === 1000,
    'the last minute still ticks every second when the widget is covered');
cover.minimized = true;
cover.emit('notify::minimized');
e.flushIdle();
assert(widget.countdownVisible() && widget._dial.remaining === 17 * SECOND, 'revealing the widget refreshes the dial immediately');
click(actions()[0]);
assert(!e.timers.size && session.state === 'inactive', 'square Finish clears the tick');

for (const width of [3, 4]) {
    span.w = width;
    e.allocate(widget, width * 96, 192);
    e.flush();
    assert(widget._wide === (width === 4), `layout follows a live resize to ${width} cells`);
}
assert(names(steps()) === 'Reduce 5 minutes, Add 5 minutes' && names(actions()) === 'Start Focus', 'wide ready controls');
assert(steps().every(step => step.x_expand === false) && actions()[0].x_expand, 'only the wide action pill expands');
const previewEnd = formattedTime;
now += SECOND;
wallClock.emit('notify::clock');
assert(formattedTime === previewEnd, 'wall clock second notifications leave the ready preview alone');
now += MINUTE - now % MINUTE;
wallClock.emit('notify::clock');
assert(formattedTime === now + focus.draftDuration * MINUTE && !e.timers.size,
    'the next wall clock minute refreshes the ready preview without a Focus timer');
click(steps()[0]);
assert(focus.draftDuration === 20 && widget.accessible_name === 'Focus, 20 minutes', 'wide steps edit the shared draft');
focus.editDuration(1);
assert(!steps()[0].reactive && steps()[1].accessible_name === 'Add 1 minute', 'step names and lower limit follow the draft');
focus.editDuration(300);
assert(!steps()[1].reactive && steps()[0].accessible_name === 'Reduce 15 minutes', 'upper limit and large-duration step');
focus.editDuration(25);
focus.options = {pomodoro: true};
click(actions()[0]);
assert(names(actions()) === 'Add 10 minutes, Finish Focus' && widget._tomatoText.text === 'Round 1 of 4 · break next', 'wide running controls and tomato');
widget._header.get_preferred_height = () => [82, 82];
widget._actions.get_preferred_height = () => [44, 44];
widget._tomato.get_preferred_height = () => [21, 21];
e.allocate(widget, 416, 216);
e.flush();
assert(widget._tomato.visible, 'wide layout shows the tomato when all rows fit');
widget._header.get_preferred_height = () => [118, 118];
e.allocate(widget, 416, 216);
e.flush();
assert(!widget._tomato.visible && widget._actions.height === 44 && widget._header.scale_y >= 1,
    'a taller heading drops the tomato before compressing the other rows');
focus.skip();
assert(names(actions()) === 'Skip break, Stop Focus' && widget.accessible_name === 'Short break, 5 minutes left' &&
    widget._secondary.text === 'Back to focus at 2:47 PM' && widget._tomatoText.text === 'Round 2 of 4 next', 'wide short break');
click(actions()[0]);
assert(session.round === 2 && session.phase === 'focus', 'Skip advances the shared Pomodoro round');
session.round = 4;
focus.skip();
assert(widget._title.text === 'Long break' && widget._tomatoText.text === 'Round 1 of 4 next', 'long break wraps to round one');
span.w = 2;
widget.sync();
assert(names(actions()) === 'Stop Focus', 'square break exposes Stop Focus');
click(actions()[0]);

focus.options = {};
focus.start();
now = session.endTime;
session.update();
span.w = 4;
focus.sync();
assert(names(actions()) === 'Add 10 minutes, Done' && widget.accessible_name === focus.endingTitle &&
    widget._secondary.text === 'You can add more time, or end your focus session' && !e.timers.size, 'wide ending');
span.w = 2;
widget.sync();
assert(widget._dialButton.accessible_name === 'Done' && names(actions()) === 'Add 10 minutes', 'square ending');
click(actions()[0]);
assert(session.state === 'active' && session.remaining === 10 * MINUTE, 'square ending can extend the session');
now = session.endTime;
session.update();
focus.sync();
click(widget._dialButton);
assert(session.state === 'inactive' && opens === 1, 'the ending dial finishes instead of opening settings');

focus.enabled = false;
focusAvailability.emit('changed', extension);
assert(!focusFeature(extension) && !focus._views.size && !actions()[0].reactive, 'disable detaches the view and retires its inputs');
widget.destroy();
assert(!e.timers.size && !e.laters.size && !e.idles.size && !focusAvailability.signals.length && !wallClock.signals.length,
    'destroy releases the subscriptions and pending layout');
print(`Focus widget: ${checks} checks passed`);
