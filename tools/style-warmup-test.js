// Exercise the shared queue without a Shell, using a clock and idle monitor we control.
import Gio from 'gi://Gio';

const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const source = new TextDecoder().decode(root.resolve_relative_path('lib/styleWarmup.js').load_contents(null)[1]);
const load = new Function('GLib', 'Meta', 'St', 'Main', 'global',
    `${source.replace(/^import .*;\n/gm, '').replaceAll('export ', '')}
    return {register: addStyleWarmup, addIdleWarmup, holdStyleWarmup, releaseStyleWarmup, WarmupOrder};`);

function assert(value, message) {
    if (!value)
        throw new Error(message);
}

class Emitter {
    signals = [];

    connectObject(...args) {
        const owner = args.pop();
        for (let i = 0; i < args.length; i += 2)
            this.signals.push({name: args[i], callback: args[i + 1], owner});
    }

    disconnectObject(owner) {
        this.signals = this.signals.filter(signal => signal.owner !== owner);
    }

    emit(name) {
        for (const signal of this.signals) {
            if (signal.name === name)
                signal.callback(this);
        }
    }
}

function fixture() {
    const idles = new Map(), watches = new Map(), trace = [];
    const stage = {};
    const theme = new Emitter(), display = new Emitter();
    const overview = Object.assign(new Emitter(), {visible: false, visibleTarget: false, animationInProgress: false});
    const layout = Object.assign(new Emitter(), {_startingUp: false, monitors: [{inFullscreen: false}, {inFullscreen: false}]});
    const main = {overview, layoutManager: layout, modalCount: 0, sessionMode: new Emitter()};
    let idleTime = 0, now = 0, nextId = 0;
    const glib = {
        PRIORITY_LOW: 300, SOURCE_CONTINUE: true, SOURCE_REMOVE: false,
        get_monotonic_time: () => now,
        idle_add(priority, callback) {
            assert(priority === this.PRIORITY_LOW && !idles.size, 'one low-priority idle source');
            idles.set(++nextId, callback);
            return nextId;
        },
        source_remove(id) { assert(idles.delete(id), 'remove a live idle source'); },
    };
    const monitor = {
        get_idletime: () => idleTime,
        add_idle_watch_full(ms, callback, flags) {
            assert(ms === 1000 && flags === 1 && !watches.size, 'one uninhibitable one-second watch');
            watches.set(++nextId, {callback, fired: false});
            return nextId;
        },
        remove_watch(id) { assert(watches.delete(id), 'remove a live idle watch'); },
    };
    class Actor extends Emitter {
        mapped = false;
        stage = stage;
        destroyed = false;

        constructor(name, ...children) {
            super();
            this.name = name;
            this.children = children;
        }

        get_stage() { return this.stage; }
        get_n_children() {
            assert(!this.destroyed, `read children of destroyed ${this.name}`);
            return this.children.length;
        }

        get_child_at_index(index) {
            assert(index < this.get_n_children(), `child index out of range for ${this.name}`);
            return this.children[index];
        }

        destroy() {
            this.emit('destroy');
            for (const child of this.children)
                child.destroy();
            this.destroyed = true;
        }
    }
    class Widget extends Actor {
        cost = 0;
        onStyle = () => {};

        ensure_style() {
            assert(!this.destroyed, `warmed destroyed ${this.name}`);
            trace.push(this.name);
            now += this.cost;
            this.onStyle();
        }
    }
    const st = {Widget, ThemeContext: {get_for_stage: () => theme}};
    const warmup = load(glib, {IdleMonitorWatchFlags: {UNINHIBITABLE: 1}}, st, main,
        {stage, display, backend: {get_core_idle_monitor: () => monitor}});
    const idleFor = ms => {
        idleTime = ms;
        const watch = [...watches.values()][0];
        if (watch && !watch.fired && ms >= 1000) {
            watch.fired = true;
            watch.callback();
        }
    };
    const slice = () => {
        assert(idles.size === 1, 'expected an idle source');
        const [[id, callback]] = idles;
        if (!callback())
            idles.delete(id);
    };
    return {...warmup, idles, watches, trace, theme, main, layout, display, overview, stage, Actor, Widget, idleFor, slice};
}

{
    const {register, idles, watches, trace, Widget, idleFor, slice} = fixture();
    const handle = register(new Widget('root'));
    handle.queue();
    idleFor(999);
    slice();
    assert(!trace.length && !idles.size && handle.pending, 'the queue waits for a full second without polling');
    idleFor(1000);
    slice();
    assert(trace.join() === 'root' && !handle.pending && !idles.size, 'the idle watch resumes queued work');
    handle.queue();
    idleFor(0);
    const fired = [...watches.keys()][0];
    slice();
    assert(!watches.has(fired) && !idles.size && handle.pending, 'a reset idle clock rearms the fired watch');
    idleFor(1000);
    slice();
    assert(trace.join() === 'root,root', 'the new watch resumes after the reset');
    handle.remove();
}

{
    const {register, holdStyleWarmup, releaseStyleWarmup, idles, trace, Widget, idleFor, slice} = fixture();
    const first = {}, second = {};
    const root = new Widget('root', new Widget('leaf'));
    const handle = register(root);
    handle.queue();
    holdStyleWarmup(first);
    holdStyleWarmup(second);
    idleFor(1000);
    slice();
    assert(!trace.length && !idles.size && handle.pending, 'a scheduled slice exits without styling while held');
    handle.queue();
    releaseStyleWarmup(first);
    assert(!idles.size && handle.pending, 'queued work stays paused until the last hold is released');
    releaseStyleWarmup(second);

    root.onStyle = () => holdStyleWarmup(first);
    slice();
    assert(trace.join() === 'root' && !idles.size && handle.pending, 'a hold acquired during styling ends the slice');
    releaseStyleWarmup(first);
    slice();
    assert(trace.join() === 'root,leaf' && !idles.size && !handle.pending,
        'releasing the last hold resumes at the saved position');
    handle.remove();
}

for (const [name, block] of [
    ['startup', ({layout}) => { layout._startingUp = true; return () => { layout._startingUp = false; layout.emit('startup-complete'); }; }],
    ...['visible', 'visibleTarget', 'animationInProgress'].map(key => [key, ({overview}) => {
        overview[key] = true;
        return () => { overview[key] = false; overview.emit('hidden'); };
    }]),
    ['modal', ({main}, _root, handle) => { main.modalCount = 1; return () => { main.modalCount = 0; handle.queue(); }; }],
    ['locked', ({main}) => {
        main.sessionMode.isLocked = true;
        return () => { main.sessionMode.isLocked = false; main.sessionMode.emit('updated'); };
    }],
    ['fullscreen', ({layout, display}) => {
        layout.monitors[1].inFullscreen = true;
        return () => { layout.monitors[1].inFullscreen = false; display.emit('in-fullscreen-changed'); };
    }],
    ['mapped root', (_fixture, root, handle) => { root.mapped = true; return () => { root.mapped = false; handle.queue(); }; }],
    ['off-stage root', ({stage}, root, handle) => { root.stage = null; return () => { root.stage = stage; handle.queue(); }; }],
    ['client gate', () => () => {}],
]) {
    const env = fixture();
    const root = new env.Widget('root');
    let allowed = name !== 'client gate';
    const handle = env.register(root, () => allowed);
    const unblock = block(env, root, handle);
    env.idleFor(1000);
    handle.queue();
    env.slice();
    assert(!env.trace.length && !env.idles.size && handle.pending, `${name} pauses the queue without polling`);
    unblock();
    if (!allowed) {
        allowed = true;
        handle.queue();
    }
    env.slice();
    assert(env.trace.join() === 'root' && !handle.pending, `${name} permits warming again`);
    handle.remove();
}

{
    const {register, idles, trace, Actor, Widget, idleFor, slice} = fixture();
    const leaf = new Widget('leaf');
    const branch = new Widget('branch', leaf);
    const root = new Widget('root', new Actor('non-St', branch), new Widget('sibling'));
    root.cost = branch.cost = 1000;
    const handle = register(root);
    handle.queue();
    idleFor(1000);
    slice();
    assert(trace.join() === 'root,branch' && handle.pending && idles.size === 1, 'the slice stops after 2 ms');
    slice();
    assert(trace.join() === 'root,branch,leaf,sibling' && !handle.pending, 'the next slice resumes in depth-first order');

    trace.length = 0;
    handle.queue();
    slice();
    root.children[0].children.pop().destroy();
    slice();
    assert(trace.join() === 'root,branch,sibling' && !handle.pending, 'a removed subtree does not prevent completion');
    handle.remove();
}

{
    const {register, idles, trace, Widget, main, overview, idleFor, slice} = fixture();
    const leaf = new Widget('leaf');
    const root = new Widget('root', leaf);
    const handle = register(root);
    root.onStyle = () => { main.modalCount = 1; };
    handle.queue();
    idleFor(1000);
    slice();
    assert(trace.join() === 'root' && !idles.size && handle.pending, 'a restyle can close a gate mid-slice');
    main.modalCount = 0;
    leaf.onStyle = () => { leaf.onStyle = () => {}; handle.queue(); };
    root.onStyle = () => {};
    overview.emit('hidden');
    slice();
    assert(trace.join() === 'root,leaf,root,leaf' && !handle.pending, 'requeue during a restyle restarts the walk');
    handle.remove();
}

{
    const {register, idles, watches, trace, theme, layout, display, overview, main, Widget, idleFor, slice} = fixture();
    const first = new Widget('first'), second = new Widget('second');
    let allowed = false;
    const a = register(first, () => allowed), b = register(second);
    b.queue();
    a.queue();
    idleFor(1000);
    slice();
    assert(trace.join() === 'second' && a.pending && !b.pending, 'a blocked tree does not prevent later trees warming');
    allowed = true;
    for (const signal of ['changed', 'notify::scale-factor']) {
        trace.length = 0;
        theme.emit(signal);
        assert(a.pending && b.pending && idles.size === 1, `${signal} queues all trees on one source`);
        slice();
        assert(trace.join() === 'first,second' && !a.pending && !b.pending, 'trees warm in registration order');
    }
    a.queue();
    first.destroy();
    assert(!a.pending && !first.signals.length && watches.size === 1, 'destroying a root drops its entry');
    a.queue();
    slice();
    assert(!a.pending && !idles.size && trace.join() === 'first,second', 'a removed handle cannot queue work');
    b.queue();
    b.remove();
    assert(!b.pending && !watches.size && !idles.size && [second, theme, layout, display, overview, main.sessionMode]
        .every(emitter => !emitter.signals.length), 'the last removal disconnects every signal and removes both sources');
    const last = new Widget('last');
    const c = register(last);
    last.onStyle = () => last.destroy();
    c.queue();
    slice();
    assert(!c.pending && !watches.size && !idles.size, 'destroying the last root during a restyle tears down the queue');
}

{
    const {addIdleWarmup, idles, theme, Widget, idleFor, slice} = fixture();
    let count = 0;
    const handle = addIdleWarmup(new Widget('controls'), () => true, () => ++count < 2);
    handle.queue();
    handle.queue();
    slice();
    assert(handle.pending && !count && !idles.size, 'construction waits for input idle');
    idleFor(1000);
    slice();
    assert(handle.pending && count === 1, 'one construction unit per dispatch');
    slice();
    assert(!handle.pending && count === 2 && !idles.size, 'construction stops at completion');
    theme.emit('changed');
    assert(!handle.pending, 'a restyle alone never rebuilds a tree');
    handle.queue();
    handle.cancel();
    slice();
    assert(!handle.pending && count === 2 && !idles.size, 'handoff cancels the queued slice');
    handle.remove();
}

{
    const {register, addIdleWarmup, WarmupOrder, idles, theme, Widget, trace, idleFor, slice} = fixture();
    const style = (name, order) => register(new Widget(name), () => true, order);
    const build = (name, order) => {
        let piece = 0;
        return addIdleWarmup(new Widget(name), () => true, () => {
            trace.push(`${name} ${++piece}`);
            return piece % 2 === 1;
        }, order);
    };
    const edit = build('edit', WarmupOrder.QUICK_SETTINGS_EDIT);
    const overview = build('overview', WarmupOrder.OVERVIEW);
    const calendar = style('calendar', WarmupOrder.CALENDAR);
    const search = build('search', WarmupOrder.SEARCH_ROWS);
    const drawer = style('drawer', WarmupOrder.DRAWER);
    const qs = build('QS styles', WarmupOrder.QUICK_SETTINGS);
    const handles = [edit, overview, calendar, search, drawer, qs];
    handles.forEach(handle => handle.queue());
    idleFor(1000);
    while (idles.size)
        slice();
    assert(trace.join() === 'QS styles 1,QS styles 2,drawer,search 1,search 2,calendar,overview 1,overview 2,edit 1,edit 2',
        'style and construction entries finish in priority order even when registered and queued in reverse');
    trace.length = 0;
    edit.queue();
    slice();
    theme.emit('changed');
    qs.queue();
    while (idles.size)
        slice();
    assert(trace.join() === 'edit 3,QS styles 3,QS styles 4,drawer,calendar,edit 4',
        'new higher-priority work runs before the next editor slice');
    handles.forEach(handle => handle.remove());
}

print('style warm-up: PASS (idle, gates, holds, slices, mutation, invalidation and teardown)');
