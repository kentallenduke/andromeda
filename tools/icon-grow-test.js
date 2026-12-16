// No display, Shell or D-Bus: gjs -m tools/icon-grow-test.js
import Gio from 'gi://Gio';

const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const read = path => new TextDecoder().decode(root.resolve_relative_path(path).load_contents(null)[1]);
const source = read('lib/iconGrow.js').replace(/^import .*;\n|^export /gm, '');
const hoverCurve = [0.05, 0.7, 0.1, 1];
const pressCurve = [1 / 3, 0, 2 / 3, 1 / 3];
const releaseCurve = [1 / 3, 2 / 3, 2 / 3, 1];
const load = new Function('GLib', 'St', 'easeActor', 'EMPHASIZED_DECELERATE', `${source}\nreturn addIconGrow;`);

let checks = 0;
function assert(value, message) {
    if (!value)
        throw new Error(message);
    checks++;
}

class Signals {
    constructor(...names) {
        this.names = new Set(names);
        this.handlers = new Set();
    }

    connectObject(...args) {
        const owner = args.pop();
        for (let i = 0; i < args.length; i += 2) {
            const [name, callback] = args.slice(i, i + 2);
            assert(this.names.has(name), `Unknown signal ${name}`);
            this.handlers.add({name, callback, owner});
        }
    }

    disconnectObject(owner) {
        for (const handler of this.handlers) {
            if (handler.owner === owner)
                this.handlers.delete(handler);
        }
    }

    emit(name) {
        for (const handler of [...this.handlers]) {
            if (handler.name === name && this.handlers.has(handler))
                handler.callback(this);
        }
    }
}

function fixture(animations = true) {
    const settings = Object.assign(new Signals('notify::enable-animations'), {enable_animations: animations});
    const item = Object.assign(new Signals('notify::pseudo-class', 'notify::mapped', 'destroy'), {
        mapped: true, hover: false, styles: new Set(),
        has_style_pseudo_class(name) { return this.styles.has(name); },
    });
    const eases = [];
    const idles = new Map();
    let sourceId = 0;
    let mapping = false;
    const glib = {
        PRIORITY_DEFAULT_IDLE: 200, SOURCE_REMOVE: false,
        idle_add(_priority, callback) {
            idles.set(++sourceId, callback);
            return sourceId;
        },
        source_remove(id) { assert(idles.delete(id), 'removes the pending idle'); },
    };
    const style = (name, present = true) => {
        item.styles[present ? 'add' : 'delete'](name);
        item.emit('notify::pseudo-class');
    };
    const makeIcon = () => Object.assign(new Signals('notify::mapped', 'destroy'), {
        scale_x: 1, scale_y: 1, mapped: true, transitions: new Set(),
        set_pivot_point(x, y) { this.pivot = [x, y]; },
        set_scale(x, y) {
            assert(!mapping && !this.destroyed, 'writes scale outside mapping and before dispose');
            this.scale_x = x;
            this.scale_y = y;
        },
        remove_transition(name) {
            assert(!mapping && !this.destroyed, 'stops scale outside mapping and before dispose');
            this.transitions.delete(name);
        },
        get_transition(name) { return this.transitions.has(name); },
        destroy() {
            this.emit('destroy');
            this.destroyed = true;
        },
    });
    let icon = makeIcon();
    const add = load(glib, {Settings: {get: () => settings}}, (actor, params, curve) => {
        assert(!mapping && item.mapped && actor.mapped, 'eases only on mapped actors, outside mapping');
        actor.transitions = new Set(['scale-x', 'scale-y']);
        eases.push({actor, from: actor.scale_x, ...params, curve});
    }, hoverCurve);
    const grow = add(item, () => icon);
    return {item, settings, grow, eases, style, idles,
        get icon() { return icon; },
        swap() {
            const previous = icon;
            previous.destroy();
            icon = makeIcon();
            grow.sync();
            return previous;
        },
        map(mapped, changeStyle = () => {}) {
            mapping = true;
            item.mapped = icon.mapped = mapped;
            changeStyle();
            icon.emit('notify::mapped');
            item.emit('notify::mapped');
            mapping = false;
        },
        flush() {
            for (const [id, callback] of idles) {
                idles.delete(id);
                assert(callback() === glib.SOURCE_REMOVE, 'mapping idle runs once');
            }
        },
        settle() {
            const {scale_x, scale_y} = eases.at(-1);
            icon.set_scale(scale_x, scale_y);
            icon.transitions.clear();
        },
    };
}

function checkEase(f, scale, duration, curve, label) {
    const ease = f.eases.at(-1);
    assert(ease?.scale_x === scale && ease.scale_y === scale && ease.duration === duration &&
        ease.curve.join() === curve.join(), label);
}

{
    const f = fixture();
    assert(f.icon.pivot.join() === '0.5,0.5', 'the icon grows around its center');
    f.style('hover');
    checkEase(f, 1.1, 300, hoverCurve, 'hover class grows the icon even while the hover property is false');
    assert(!f.item.hover, 'the fixture leaves the hover property false');
    f.style('focus');
    f.style('selected');
    f.style('active');
    assert(f.eases.length === 1, 'focus, selection and pressing an already hovered icon start no ease');
    f.style('hover', false);
    assert(f.eases.length === 1, 'leaving while pressed keeps the icon growing');
    f.style('active', false);
    checkEase(f, 1, 200, releaseCurve, 'release without hover uses the quadratic release curve');
    f.style('active');
    checkEase(f, 1.1, 200, pressCurve, 'press without hover uses the quadratic press curve');
    f.style('hover');
    f.style('active', false);
    assert(f.eases.length === 3, 'hovering and releasing a pressed icon keep its existing target');
    f.icon.set_scale(1.06, 1.06);
    f.style('hover', false);
    checkEase(f, 1, 300, hoverCurve, 'hover out uses the same emphasized curve as hover in');
    assert(f.eases.at(-1).from === 1.06, 'reversing starts at the current scale');
}

{
    const f = fixture();
    f.style('hover');
    const old = f.swap();
    assert(!old.handlers.size && !old.transitions.size && f.icon.scale_x === 1.1 && f.icon.scale_y === 1.1,
        'the replacement inherits the hovered scale and releases the old icon');
    assert(f.grow.setHeld(true) === 1.1 && f.icon.scale_x === 1 && !f.icon.transitions.size,
        'drag picks up the current scale and resets the source immediately');
    f.style('hover', false);
    f.style('active');
    assert(f.eases.length === 1 && f.icon.scale_x === 1, 'the source stays at rest throughout a drag');
    f.grow.setHeld(false);
    checkEase(f, 1.1, 200, pressCurve, 'drag end follows the current style');

    f.grow.setSuspended(true);
    f.icon.set_scale(0.4, 0.4);
    f.style('hover');
    assert(!f.icon.transitions.size && f.icon.scale_x === 0.4, 'the folder dissolve owns the plate while it runs');
    f.icon.set_scale(1, 1);
    f.grow.setSuspended(false);
    checkEase(f, 1.1, 300, hoverCurve, 'the plate follows hover when the folder dissolve ends');
    f.settle();
    f.grow.setHeld(true);
    f.grow.setHeld(false);
    checkEase(f, 1.1, 300, hoverCurve, 'resuming hover after a drag uses the hover curve');
}

{
    const f = fixture();
    f.map(false);
    assert(!f.idles.size, 'unmapping at rest queues no idle');
    f.map(true);
    assert(!f.idles.size, 'mapping at rest queues no idle');
    f.style('hover');
    checkEase(f, 1.1, 300, hoverCurve, 'hover received after mapping grows the icon');
    f.settle();
    f.map(false);
    assert(f.idles.size === 1, 'a grown icon queues one idle across both unmap signals');
    assert(f.icon.scale_x === 1.1, 'unmap leaves the actor alone during dispatch');
    f.flush();
    assert(f.icon.scale_x === 1 && f.eases.length === 1, 'unmap resets a hovered icon without easing');
    f.style('hover', false);
    f.map(true);
    f.flush();
    assert(f.icon.scale_x === 1, 'remap opens at rest');
    f.style('hover');
    f.settle();
    f.map(false, () => f.style('hover', false));
    const beforeRemap = f.eases.length;
    f.map(true, () => f.style('hover'));
    assert(f.eases.length === beforeRemap && f.idles.size === 1,
        'a quick remap defers new hover to the pending unmap idle');
    f.flush();
    checkEase(f, 1.1, 300, hoverCurve, 'the newly mapped icon follows hover after dispatch');
    assert(f.eases.length === beforeRemap + 1 && f.eases.at(-1).from === 1, 'remap resets the scale before easing hover');
    f.settle();
    f.style('hover', false);
    f.map(false);
    assert(f.idles.size === 1, 'unmapping during shrink queues one idle even with a resting target');
    f.flush();
    assert(!f.icon.transitions.size && f.icon.scale_x === 1, 'unmap finishes a shrinking icon');
    f.map(true);
    f.flush();
    f.style('hover');
    f.map(false);
    f.icon.destroy();
    f.item.emit('destroy');
    assert(!f.idles.size && !f.item.handlers.size && !f.settings.handlers.size && !f.icon.transitions.size,
        'destroy releases the idle, signals and transitions when children are disposed first');
}

{
    const f = fixture(false);
    f.style('active');
    assert(f.icon.scale_x === 1.1 && !f.eases.length, 'press scales instantly with animations off');
    f.style('active', false);
    assert(f.icon.scale_x === 1 && !f.eases.length, 'release restores scale instantly with animations off');
    f.settings.enable_animations = true;
    f.style('hover');
    f.settings.enable_animations = false;
    f.settings.emit('notify::enable-animations');
    assert(f.icon.scale_x === 1.1 && !f.icon.transitions.size, 'turning animations off finishes the current transition');
    f.style('hover', false);
    assert(f.icon.scale_x === 1 && f.eases.length === 1, 'hover out is instant with animations off');
    f.item.emit('destroy');
    assert(!f.icon.handlers.size, 'item-first destroy releases the icon signal');
}

print(`Icon hover growth passed ${checks} checks`);
