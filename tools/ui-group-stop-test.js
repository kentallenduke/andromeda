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
const uiGroup = {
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
    connectObject(signal, callback, owner) {
        assert(signal === 'notify::last-child', 'connect to last-child changes');
        notify = callback;
        signalOwner = owner;
    },
    disconnectObject(owner) {
        assert(owner === signalOwner, 'disconnect the owner that connected the signal');
        notify = null;
    },
};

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
assert(restacks.length === 2 && restacks[1] === stop && uiGroup.get_last_child() === stop,
    'raising a widget synchronously restores the stop');

notify();
assert(restacks.length === 2 && uiGroup.get_last_child() === stop, 'a notification with the stop last does nothing');

uiGroup.set_child_above_sibling(plain, null);
assert(restacks.length === 3 && uiGroup.get_last_child() === plain, 'a raised plain actor stays above the stop');

owner.disable();
assert(!notify && stop.destroyed && owner._stop === null, 'disable disconnects and destroys the stop');

print('UiGroup stop: PASS');
