// Shell-free checks for the uiGroup stop and its synchronous restack.
import Gio from 'gi://Gio';

const assert = (condition, message) => {
    if (!condition)
        throw new Error(message);
};

class Actor {
    constructor(properties) {
        Object.assign(this, properties);
    }

    destroy() {
        this.destroyed = true;
    }
}

class Widget extends Actor {}

const plain = new Actor();
const widget = new Widget();
const children = [plain, widget];
const restacks = [];
let notify = null;
let signalOwner = null;
const uiGroup = Object.create({
    get_last_child() { return children.at(-1); },
    insert_child_above(actor, sibling) {
        assert(sibling === null, 'insertion places the actor above every child');
        children.push(actor);
        notify?.();
    },
    set_child_above_sibling(actor, sibling) {
        const index = children.indexOf(actor);
        assert(index >= 0, 'restacking moves an existing child');
        children.splice(index, 1);
        restacks.push(actor);
        this.insert_child_above(actor, sibling);
    },
    // Like Clutter, a child already just below the sibling stays where it is.
    set_child_below_sibling(actor, sibling) {
        const index = children.indexOf(actor);
        assert(index >= 0 && children.includes(sibling), 'restacking moves an existing child below an existing sibling');
        if (children[index + 1] === sibling)
            return;
        children.splice(index, 1);
        children.splice(children.indexOf(sibling), 0, actor);
        restacks.push(actor);
    },
    connectObject(signal, callback, owner) {
        assert(signal === 'notify::last-child', 'connect to last-child changes');
        notify = callback;
        signalOwner = owner;
    },
    disconnectObject(owner) {
        assert(owner === signalOwner, 'disconnect the owner that connected the signal');
        notify = null;
    },
});
const stockRaise = uiGroup.set_child_above_sibling;

const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const source = new TextDecoder().decode(root.resolve_relative_path('lib/uiGroupStop.js').load_contents(null)[1]);
const UiGroupStop = new Function('Clutter', 'St', 'Main', source.replace(/^import .*;\n/gm, '')
    .replace('export class ', 'return class '))({Actor}, {Widget}, {layoutManager: {uiGroup}});

const owner = new UiGroupStop();
owner.enable();
const stop = uiGroup.get_last_child();
assert(stop === owner._stop && stop.constructor === Actor && children.length === 3 &&
    stop.name === 'andromeda-ui-group-stop' && stop.width === 0 && stop.height === 0 && stop.reactive === false,
    'enable adds a plain zero-size, non-reactive last child');

uiGroup.set_child_above_sibling(widget, null);
assert(restacks.length === 0 && uiGroup.get_last_child() === stop,
    'raising the widget that is already just below the stop restacks nothing');

const second = new Widget();
children.unshift(second);
uiGroup.set_child_above_sibling(second, null);
assert(restacks.length === 1 && restacks[0] === second && children.at(-2) === second && uiGroup.get_last_child() === stop,
    'raising another widget moves it once, to just below the stop');

notify();
assert(restacks.length === 1 && uiGroup.get_last_child() === stop, 'a notification with the stop last does nothing');

uiGroup.set_child_above_sibling(plain, null);
assert(restacks.length === 2 && uiGroup.get_last_child() === plain, 'a raised plain actor stays above the stop');

uiGroup.set_child_above_sibling(widget, null);
assert(restacks.length === 4 && restacks[2] === widget && restacks[3] === stop && uiGroup.get_last_child() === stop,
    'raising a widget above a plain last child synchronously restores the stop');

owner.disable();
assert(!notify && stop.destroyed && owner._stop === null, 'disable disconnects and destroys the stop');
assert(!Object.hasOwn(uiGroup, 'set_child_above_sibling') && uiGroup.set_child_above_sibling === stockRaise,
    'disable restores the stock raise');

// Another extension's earlier override sees widget raises and stop restacks.
const outside = [];
const other = function (...args) {
    outside.push(args[0]);
    stockRaise.apply(this, args);
};
uiGroup.set_child_above_sibling = other;
owner.enable();
uiGroup.set_child_above_sibling(plain, null);
assert(outside.length > 0 && uiGroup.get_last_child() === plain, 'raises we do not handle reach an earlier override');
const priorStop = owner._stop;
const before = outside.length;
uiGroup.set_child_above_sibling(widget, null);
uiGroup.set_child_above_sibling(widget, null);
const [first, restoreFirst, next, restoreNext] = outside.slice(before);
assert(first === widget && restoreFirst === priorStop && next === widget && restoreNext === priorStop &&
    uiGroup.get_last_child() === priorStop, 'every widget raise reaches the earlier override and leaves the stop last');
owner.disable();
assert(uiGroup.set_child_above_sibling === other, 'disable restores an earlier override');

print('UiGroup stop: PASS');
