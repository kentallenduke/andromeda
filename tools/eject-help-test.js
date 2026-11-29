// Run without Shell or a bus: gjs -m tools/eject-help-test.js
import {EjectHelp} from '../lib/ejectHelp.js';

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

class Signals {
    handlers = [];

    connectObject(signal, callback, owner) {
        this.handlers.push({signal, callback, owner});
    }

    disconnectObject(owner) {
        this.handlers = this.handlers.filter(handler => handler.owner !== owner);
    }

    emit(signal, ...args) {
        for (const handler of this.handlers) {
            if (handler.signal === signal)
                handler.callback(this, ...args);
        }
    }
}

class Button extends Signals {
    constructor(label, action) {
        super();
        this.label = label;
        this.action = action;
        this.reactive = true;
        this.can_focus = true;
    }

    destroy() {
        this.row.children.splice(this.row.children.indexOf(this), 1);
        this.emit('destroy');
        this.handlers = [];
    }
}

class ShellProcessesDialog extends Signals {
    choices = [];
    replies = [];
    buttonLayout = {
        children: [],
        insert_child_at_index(button, index) {
            button.row = this;
            this.children.splice(index, 0, button);
        },
    };

    update(message, pids, choices) {
        this.apps = pids.map(pid => tracker.get_app_from_pid(pid)).filter(Boolean);
        if (message === 'throw')
            throw new Error('stock update failed');
        if (choices.length !== this.choices.length || choices.some((choice, i) => choice !== this.choices[i])) {
            for (const button of [...this.buttonLayout.children])
                button.destroy();
            for (let i = 0; i < choices.length; i++) {
                const button = new Button(choices[i], () => this.replies.push(i));
                this.buttonLayout.insert_child_at_index(button, 0);
            }
        }
        this.choices = choices;
        return message;
    }

    destroy() {
        this.emit('destroy');
        this.handlers = [];
        for (const button of [...this.buttonLayout.children])
            button.destroy();
    }
}

const editor = {requests: 0, request_quit() { this.requests++; return false; }};
const viewer = {requests: 0, request_quit() { this.requests++; return true; }};
const appsByPid = new Map([[10, editor], [11, editor], [20, viewer]]);
const lookupCalls = [];
const tracker = Object.create({
    get_app_from_pid(pid) {
        assert(this === tracker, 'preserve the stock lookup receiver');
        lookupCalls.push(pid);
        return appsByPid.get(pid) ?? null;
    },
});
const group = new Signals();
group.children = [];
group.get_children = () => group.children;
const choices = ['Unmount Anyway', 'Cancel'];
const addDialog = () => {
    const dialog = new ShellProcessesDialog();
    group.children.push(dialog);
    group.emit('child-added', dialog);
    return dialog;
};
const buttons = dialog => dialog.buttonLayout.children;
const labels = dialog => buttons(dialog).map(button => button.label).join('|');
const originalUpdate = ShellProcessesDialog.prototype.update;
const originalLookup = tracker.get_app_from_pid;
let nextId = 0;
const timers = new Map();
const giveUp = () => {
    assert(timers.size === 1, 'expected one give-up timer');
    const [[id, callback]] = timers;
    timers.delete(id);
    callback();
};
const help = new EjectHelp(group, tracker, {
    createButton: action => new Button('', action),
    destroyButton: button => button.destroy(),
    startTimeout: (ms, callback) => {
        assert(ms === 10_000, 'give up after 10 seconds');
        timers.set(++nextId, callback);
        return nextId;
    },
    cancelTimeout: id => assert(timers.delete(id), 'only cancel a pending timeout'),
});

const existing = addDialog();
existing.update('Already open', [10], choices);
help.enable();
assert(labels(existing) === 'Close apps|Cancel|Unmount Anyway' && !buttons(existing)[0].reactive,
    'an already open dialog waits for its first observed stock update');
existing.update('Still busy', [10], choices);
assert(buttons(existing)[0].reactive, 'a stock refresh supplies the apps in an existing dialog');

const dialog = addDialog();
const pids = [10, 11, 20, 99];
lookupCalls.length = 0;
assert(dialog.update('Busy', pids, choices) === 'Busy', 'preserve the stock update result');
assert(lookupCalls.join() === pids.join(), 'app capture must reuse the single stock lookup per PID');
assert(tracker.get_app_from_pid === originalLookup && !Object.hasOwn(tracker, 'get_app_from_pid'),
    'restore the inherited tracker method');
assert(labels(dialog) === 'Close apps|Cancel|Unmount Anyway', 'prepend one button before both stock choices');
const close = buttons(dialog)[0];
dialog.update('Still busy', pids, choices);
assert(buttons(dialog)[0] === close && buttons(dialog).length === 3, 'reuse the button on ordinary updates');

close.action();
assert(editor.requests === 1 && viewer.requests === 1, 'request quit once per app, even with duplicate PIDs');
assert(close.label === 'Closing…' && !close.reactive && !close.can_focus, 'disable the button while closing');
close.action();
assert(timers.size === 1 && editor.requests === 1, 'ignore repeat activation while waiting');
assert(dialog.replies.length === 0, 'send no reply while blockers remain');

dialog.update('Fewer blockers', [10, 99], ['Eject Anyway', 'Cancel']);
const replacement = buttons(dialog)[0];
assert(replacement !== close && labels(dialog) === 'Closing…|Cancel|Eject Anyway' && !replacement.reactive,
    'a stock choice rebuild preserves exactly one button and its closing state');
assert(dialog.replies.length === 0, 'a shorter list must not select a stock choice');
giveUp();
assert(replacement.label === 'Close apps' && replacement.reactive && replacement.can_focus,
    'give up and re-enable when an app stays open');
replacement.action();
assert(editor.requests === 2 && viewer.requests === 1, 'a second attempt uses the latest list');

dialog.update('No reported blockers', [], choices);
giveUp();
assert(labels(dialog) === 'Close apps|Cancel|Unmount Anyway' && !buttons(dialog)[0].reactive,
    'an empty list leaves the dialog and stock choices alone');
assert(dialog.replies.length === 0, 'an empty PID list must not reply or force an unmount');
dialog.update('Unidentified blocker', [99], choices);
assert(!buttons(dialog)[0].reactive && dialog.replies.length === 0, 'an unknown PID cannot be quit or force-ejected');

try {
    dialog.update('throw', [10], choices);
    throw new Error('expected stock failure');
} catch (error) {
    assert(error.message === 'stock update failed', 'preserve a stock update exception');
    assert(tracker.get_app_from_pid === originalLookup && !Object.hasOwn(tracker, 'get_app_from_pid'),
        'restore the tracker even when stock update throws');
}

const closing = addDialog();
closing.update('Busy', [10], choices);
buttons(closing)[0].action();
closing.destroy();
group.children = group.children.filter(child => child !== closing);
assert(timers.size === 0, 'closing a stock dialog cancels the timer');

dialog.update('Busy again', [10], choices);
buttons(dialog)[0].action();
const savedUpdate = dialog.update.bind(dialog);
help.disable();
assert(ShellProcessesDialog.prototype.update === originalUpdate && tracker.get_app_from_pid === originalLookup,
    'disable restores the original methods');
assert(timers.size === 0 && group.handlers.length === 0 && dialog.handlers.length === 0,
    'disable removes the timer and signal handlers');
assert(labels(dialog) === 'Cancel|Unmount Anyway' && labels(existing) === 'Cancel|Unmount Anyway',
    'disable removes the feature button from every open dialog');
savedUpdate('Busy after disable', [10], choices);
assert(labels(dialog) === 'Cancel|Unmount Anyway', 'a previously bound override falls back to stock');
buttons(dialog)[0].action();
assert(dialog.replies.join() === '1', 'the stock Cancel choice keeps its original index');

print('eject-help: all tests passed');
