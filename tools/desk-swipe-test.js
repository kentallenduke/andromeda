// No display, Shell or D-Bus: node tools/desk-swipe-test.js
/* global require, __dirname */
const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');

class Signals {
    handlers = new Map();

    connectObject(...args) {
        const owner = args.pop();
        const handlers = new Map();
        for (let i = 0; i < args.length; i += 2)
            handlers.set(args[i], args[i + 1]);
        this.handlers.set(owner, handlers);
    }

    disconnectObject(owner) { assert(this.handlers.delete(owner)); }

    emit(signal, ...args) {
        for (const handlers of this.handlers.values())
            handlers.get(signal)?.(this, ...args);
    }
}

const manager = Object.assign(new Signals(), {active: 0, get_active_workspace_index() { return this.active; }});
const tracker = new Signals();
const animation = {_swipeTracker: tracker, _switchData: null};
const Main = {wm: {_workspaceAnimation: animation}};
const source = fs.readFileSync(path.join(__dirname, '..', 'lib/deskSwipe.js'), 'utf8');
const DeskSwipeFollower = new Function('Main', 'global',
    `${source.replace(/^import .*;\n/gm, '').replace(/^export /gm, '')}\nreturn DeskSwipeFollower;`)(Main,
    {workspace_manager: manager});

const switchData = closestIndex => ({
    baseMonitorGroup: {findClosestWorkspace: progress => ({index: () => closestIndex(progress)})},
});
const update = progress => tracker.emit('update', progress);
const end = endProgress => tracker.emit('end', 180, endProgress);
let changes = 0;
const follower = new DeskSwipeFollower(() => changes++);
assert.equal(tracker.handlers.size + manager.handlers.size, 0, 'construction connects no signals');
follower.enable();
assert.equal(follower.index, 0);
update(0.51);
animation._switchData = {};
update(0.51);
assert.equal(changes, 0, 'frames with no base monitor group do nothing');

animation._switchData = switchData(Math.round);
update(0.49);
assert.equal(follower.index, 0);
assert.equal(changes, 1, 'the first frame records the switch');
update(0.51);
assert.equal(follower.index, 1, 'crossing halfway follows the next workspace');
assert.equal(changes, 2);
for (let i = 0; i < 30; i++)
    update(0.6 + i / 100);
assert.equal(changes, 2, 'frames on the same workspace queue nothing');

end(0);
assert.equal(follower.index, 0, 'a cancelled swipe shows its origin on release');
assert.equal(changes, 3);
update(0.49);
end(1);
assert.equal(follower.index, 1, 'a committed swipe uses the end progress');
assert.equal(changes, 4);
end(1);
assert.equal(changes, 4, 'the same end index queues nothing');

const finished = animation._switchData;
animation._switchData = null;
assert.equal(follower.index, 0, 'the active workspace takes over when switch data is cleared');
animation._switchData = finished;
assert.equal(follower.index, 0, 'a discarded override cannot return');

animation._switchData = switchData(progress => progress < -0.5 ? 1 : 0);
update(-0.51);
assert.equal(follower.index, 1, 'the RTL monitor group resolves negative progress');
// Vertical snap points are at 0, 0.4 and 1 in this layout.
animation._switchData = switchData(progress => progress < 0.2 ? 0 : progress < 0.7 ? 1 : 2);
assert.equal(follower.index, 0, 'a new switch invalidates the prior override');
update(0.25);
assert.equal(follower.index, 1, 'the vertical monitor group uses its own snap points');
update(0.8);
assert.equal(follower.index, 2);
manager.active = 1;
manager.emit('active-workspace-changed');
assert.equal(follower.index, 1, 'activation clears the override even while the switch data is current');

update(0.8);
assert.equal(follower.index, 2);
// With animations off, stock eases to the end and clears _switchData before our end handler runs.
const instant = changes;
const current = animation._switchData;
animation._switchData = null;
end(1);
assert.equal(changes, instant + 1, 'a switch stock finished before our end handler still refreshes');
assert.equal(follower.index, 1, 'and shows the active workspace after an instant cancel');
end(1);
assert.equal(changes, instant + 1, 'an end without switch data or override queues nothing');
animation._switchData = current;

update(0.8);
assert.equal(follower.index, 2);
follower.disable();
assert.equal(tracker.handlers.size, 0, 'disable disconnects update and end');
assert.equal(manager.handlers.size, 0, 'disable disconnects workspace activation');
assert.equal(follower.index, 1, 'disable clears the override');
const lastChange = changes;
update(0);
end(2);
assert.equal(changes, lastChange, 'a disabled follower queues nothing');

for (const unavailable of [undefined, {}]) {
    Main.wm._workspaceAnimation = unavailable;
    follower.enable();
    assert.equal(follower.index, manager.active, 'missing animation or tracker falls back to the active workspace');
    assert.equal(tracker.handlers.size, 0);
    follower.disable();
    assert.equal(manager.handlers.size, 0);
}

console.log('desk-swipe: PASS (halfway, duplicate frames, release, cancellation, instant cancel, stale data, activation, RTL, vertical, cleanup, missing privates)');
