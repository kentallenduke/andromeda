// No display or Shell: gjs -m tools/quiet-hover-test.js
import {trackPointerInside} from '../lib/quietHover.js';

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

const child = {};
const sibling = {};
const outside = {};
const signals = new Map();
const root = {
    mapped: true, reactive: true, visible: true,
    contains(actor) { return [this, child, sibling].includes(actor); },
    connectObject(...args) {
        assert(args.pop() === this, 'the root owns its crossing and lifecycle connections');
        for (let i = 0; i < args.length; i += 2)
            signals.set(args[i], args[i + 1]);
    },
};
const stage = {get_event_actor: event => event.target};
const changes = [];
const reset = trackPointerInside(root, stage, inside => {
    assert(root._pointerInside === inside, 'the callback sees the new state');
    changes.push(inside);
});
const enter = target => assert(signals.get('enter-event')(root, {target}) === false, 'enter propagates');
const leave = related => assert(signals.get('leave-event')(root, {get_related: () => related}) === false, 'leave propagates');
const notify = property => signals.get(`notify::${property}`)();

enter(outside);
assert(!root._pointerInside && changes.length === 0, 'an enter targeting an external actor is ignored');
enter(root);
assert(root._pointerInside && changes.length === 1, 'entry from outside onto the root sets the field');
enter(child);
leave(sibling);
assert(root._pointerInside && changes.length === 1, 'crossings between descendants keep the field set');
leave(outside);
assert(!root._pointerInside && changes.length === 2, 'leaving for an external actor clears the field');
enter(child);
assert(root._pointerInside && changes.length === 3, 'entry from outside onto a child sets the field');
root.visible = false;
notify('visible');
enter(child);
assert(!root._pointerInside && changes.length === 4, 'hide resets the field and blocks entry');

root.visible = true;
enter(child);
root.mapped = false;
notify('mapped');
assert(!root._pointerInside && changes.length === 6, 'unmap clears the field even if the actor stays visible');
root.mapped = true;
enter(child);
root.reactive = false;
reset();
enter(child);
assert(!root._pointerInside && changes.length === 8, 'the quiet input gate resets the field and blocks entry');
root.reactive = true;
enter(root);
leave(null);
assert(!root._pointerInside && changes.length === 10, 'leaving without a related actor clears the field');

print('quiet hover: crossings, hide, unmap and input reset PASS');
