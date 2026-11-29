// No Shell or display: gjs -m tools/ready-notifications-test.js
import Gio from 'gi://Gio';

const assert = (condition, message) => {
    if (!condition)
        throw new Error(message);
};

const disconnected = [];
const connected = [];
const display = {
    disconnectObject: owner => disconnected.push(owner),
    connectObject: (...args) => connected.push(args),
};
const handled = [];
const handler = {
    _onWindowDemandsAttention(display, window) {
        handled.push({handler: this, display, window});
    },
};

const destroyed = [];
const sources = [];
class Source {
    destroy() {
        destroyed.push(this);
        sources.splice(sources.indexOf(this), 1);
    }
}
class WindowAttentionSource extends Source {}
const first = new WindowAttentionSource();
const second = new WindowAttentionSource();
const other = new Source();
sources.push(first, other, second);

let trayReads = 0;
const trayConnections = new Map();
const Main = {
    windowAttentionHandler: handler,
    messageTray: {
        getSources() {
            trayReads++;
            return [...sources];
        },
        connectObject(signal, callback, owner) {
            trayConnections.set(owner, {signal, callback});
        },
        disconnectObject(owner) {
            trayConnections.delete(owner);
        },
        add(source) {
            sources.push(source);
            for (const {signal, callback} of trayConnections.values()) {
                if (signal === 'source-added')
                    callback(this, source);
            }
        },
    },
};
const file = Gio.File.new_for_uri(import.meta.url).get_parent()
    .resolve_relative_path('../features/readyNotificationsBlock.js');
const source = new TextDecoder().decode(file.load_contents(null)[1]);
const Feature = new Function('Main', 'global',
    source.replace(/^import .*;\n/gm, '').replace('export class ', 'return class '))(Main, {display});

const feature = new Feature({});
feature.enable();
assert(disconnected.length === 1 && disconnected[0] === handler, 'enable disconnects only the stock handler');
assert(trayReads === 1 && destroyed.length === 2 && destroyed.includes(first) && destroyed.includes(second) &&
    sources.length === 1 && sources[0] === other, 'enable destroys every attention source and preserves other sources');

const addedAttention = new WindowAttentionSource();
Main.messageTray.add(addedAttention);
assert(destroyed.includes(addedAttention), 'adding an attention source while enabled destroys it synchronously');
const addedOther = new Source();
Main.messageTray.add(addedOther);
assert(!destroyed.includes(addedOther), 'adding a non-attention source while enabled preserves it');

feature.disable();
const addedAfterDisable = new WindowAttentionSource();
Main.messageTray.add(addedAfterDisable);
assert(!destroyed.includes(addedAfterDisable), 'adding an attention source after disable preserves it');
assert(connected.length === 1 && connected[0].length === 5, 'disable reconnects both signals in one call');
const [attentionSignal, onAttention, urgentSignal, onUrgent, owner] = connected[0];
assert(attentionSignal === 'window-demands-attention' && urgentSignal === 'window-marked-urgent' &&
    owner === handler, 'disable restores both stock signal names and tracks the callbacks on the handler');
const window = {};
onAttention(display, window);
onUrgent(display, window);
assert(handled.length === 2 && handled.every(call =>
    call.handler === handler && call.display === display && call.window === window),
    'both restored callbacks call the stock method with the handler as receiver');

feature.disable();
assert(connected.length === 1, 'a second disable does nothing');

delete Main.windowAttentionHandler;
feature.enable();
feature.disable();
assert(trayReads === 1 && disconnected.length === 1 && connected.length === 1 && destroyed.length === 3,
    'enable without a handler leaves the display and tray alone');
print('PASS: ready notification filtering and stock signal restoration');
