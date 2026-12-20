// No display, shell or session bus: gjs -m tools/quick-settings-test.js
import GObject from 'gi://GObject';
import {quietBluetoothDevices} from '../lib/bluetoothQuiet.js';
import {trackMirrorDrag, trackSliderDrag} from '../lib/sliderDrag.js';

const assert = (passed, message) => {
    if (!passed)
        throw new Error(message);
};

class Signals {
    constructor() { this.signals = []; }
    connect(name, callback) {
        assert(!['map', 'unmap', 'notify::style-pseudo-class'].includes(name), `invalid GNOME 51 signal ${name}`);
        const connection = {name, callback};
        this.signals.push(connection);
        return connection;
    }
    connect_after(name, callback) { return this.connect(name, callback); }
    connectObject(...args) {
        const owner = args.pop();
        while (args.length) {
            const [name, callback] = args.splice(0, 2);
            const after = args[0] === GObject.ConnectFlags.AFTER;
            if (after)
                args.shift();
            const connection = after ? this.connect_after(name, callback) : this.connect(name, callback);
            connection.owner = owner;
        }
    }
    emit(name, ...args) {
        const previous = this.emission;
        const emission = this.emission = {name, stopped: false};
        for (const s of [...this.signals].filter(s => s.name === name)) {
            s.callback(this, ...args);
            if (emission.stopped)
                break;
        }
        this.emission = previous;
        return emission.stopped;
    }
}

// The same JS value accessor is used by Shell 51 brightness callbacks and volume's
// _changeSlider. Pointer writes must win, including synchronous backend echoes.
class DragSlider extends Signals {
    constructor() { super(); this._value = 0.2; this._moveHandle = value => { this.value = value; }; }
    get value() { return this._value; }
    set value(value) { this._value = value; this.emit('notify::value'); }
    block_signal_handler() { this.blocked = true; }
    unblock_signal_handler() { this.blocked = false; }
}
for (const kind of ['brightness', 'volume']) {
    const slider = new DragSlider();
    const move = slider._moveHandle;
    let progress = slider.value;
    const animations = [];
    const item = kind === 'volume' ? {_sliderChangedId: 7} : {};
    const sync = animate => { progress = slider.value; animations.push(animate); };
    const drag = trackSliderDrag(slider, item, sync);
    slider.connectObject('notify::value', () => {
        if (!drag.motion)
            sync(true);
    }, item);
    drag.begin();
    slider._moveHandle(0.3);
    assert(animations.at(-1), `${kind}: press on track gets the initial ease`);
    for (let step = 1; step <= 10; step++) {
        const next = 0.3 + step * 0.05;
        slider._moveHandle(next);
        assert(progress === next && !animations.at(-1), `${kind}: each drag motion tracks directly`);
        slider.value = 0.1;
        assert(slider.value === next && progress === next, `${kind}: a late backend value cannot move the handle`);
    }
    slider.value = 0.45;
    drag.end();
    assert(slider.value === 0.45 && progress === 0.45 && animations.at(-1) && !slider.blocked,
        `${kind}: release applies only the latest backend value and restores the writer`);
    drag.begin();
    let echo = true;
    slider.connectObject('notify::value', () => {
        if (echo) { echo = false; slider.value = 0.12; }
    }, slider);
    slider._moveHandle(0.7);
    assert(slider.value === 0.7, `${kind}: a synchronous backend echo is deferred too`);
    drag.end();
    assert(slider.value === 0.12, `${kind}: synchronous echo is applied on release`);
    const retainedMove = slider._moveHandle;
    drag.destroy();
    assert(slider._moveHandle === move && !Object.hasOwn(slider, 'value'), `${kind}: teardown restores stock accessors`);
    retainedMove(0.9);
    assert(slider.value === 0.9, `${kind}: a retained wrapper delegates after disable`);
}

// The Sound page's slider is bound both ways to the item's own, which has the guard above.
{
    const BoundSlider = GObject.registerClass({
        Properties: {value: GObject.ParamSpec.double('value', null, null, GObject.ParamFlags.READWRITE, 0, 2, 0)},
    }, class BoundSlider extends GObject.Object {
        get value() { return this._value ?? 0; }
        set value(value) {
            if (this._value === value)
                return;
            this._value = value;
            this.notify('value');
        }
        _moveHandle(value) { this.value = value; }
        block_signal_handler(id) { GObject.signal_handler_block(this, id); }
        unblock_signal_handler(id) { GObject.signal_handler_unblock(this, id); }
    });
    const source = new BoundSlider(), row = new BoundSlider();
    source.value = 0.6;
    const writes = [];
    let released = 0, notified = 0;
    const item = {slider: source, stream: {}, _inDrag: false, _notifyVolumeChange() { notified++; }};
    item._sliderChangedId = source.connect('notify::value', () => writes.push(source.value));
    trackSliderDrag(source, item, () => {});
    source.bind_property('value', row, 'value', GObject.BindingFlags.SYNC_CREATE | GObject.BindingFlags.BIDIRECTIONAL);
    let onRelease = () => {};
    const drag = trackMirrorDrag(row, item, () => { released++; onRelease(); });
    drag.begin();
    assert(item._inDrag, 'a Sound page drag marks the stock item');
    row._moveHandle(0.5);
    const echo = value => {
        source.block_signal_handler(item._sliderChangedId);
        source.value = value;
        source.unblock_signal_handler(item._sliderChangedId);
    };
    echo(0.55);
    assert(row.value === 0.5, 'a late backend level cannot move a dragged Sound page slider');
    row._moveHandle(0);
    assert(writes.join() === '0.5,0' && source.value === 0, `each Sound page drag step reaches the volume: ${writes}`);
    onRelease = () => assert(row.value === 0, 'release reads the dragged level before a late one lands');
    drag.end();
    onRelease = () => {};
    assert(row.value === 0 && source.value === 0 && !item._inDrag && released === 1 && notified === 1,
        'release keeps the dragged level and notifies once');
    echo(0.3);
    assert(row.value === 0.3, 'backend levels reach the Sound page after release');
    drag.begin();
    drag.destroy();
    assert(!item._inDrag && !Object.hasOwn(row, 'value'), 'teardown during a drag releases the stock item');
}

{
    const client = new GObject.Object();
    const restore = quietBluetoothDevices(client);
    const replacement = client.emit = () => {};
    restore();
    assert(client.emit === replacement, 'cleanup leaves a newer override in place');
}
