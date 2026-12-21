import GLib from 'gi://GLib';

import {SETTINGS_ID, watchSettingsStartup} from '../lib/settingsStartup.js';

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

function signals(name) {
    let listener = null;
    return {
        connectObject(signal, callback, owner) {
            assert(signal === name && !listener, `unexpected ${signal} connection`);
            listener = {callback, owner};
        },
        disconnectObject(owner) {
            assert(owner === listener?.owner, `wrong owner for ${name}`);
            listener = null;
        },
        emit(...args) {
            listener?.callback(this, ...args);
        },
        get connected() {
            return !!listener;
        },
    };
}

const drain = () => new Promise(resolve => GLib.idle_add(GLib.PRIORITY_LOW, () => {
    resolve();
    return GLib.SOURCE_REMOVE;
}));

function launch(alreadyStarting = false) {
    const app = Object.assign(signals('windows-changed'), {
        state: alreadyStarting ? 'starting' : 'stopped',
        get_id: () => SETTINGS_ID,
        get_n_windows() { return this.windows; },
        setWindows(count) {
            this.windows = count;
            this.emit();
        },
        windows: 0,
    });
    const system = Object.assign(signals('app-state-changed'), {
        lookup_app: id => id === SETTINGS_ID ? app : null,
    });
    const completed = [];
    const sequence = (id, done = false) => ({
        get_application_id: () => id,
        get_completed: () => done,
        complete() {
            completed.push(id);
            app.state = app.windows ? 'running' : 'stopped';
            system.emit(app);
        },
    });
    const path = `/apps/${SETTINGS_ID}`;
    const sequences = [sequence(null), sequence(`other.${SETTINGS_ID}`), sequence(path, true), sequence(path)];
    const stop = watchSettingsStartup(system, {get_startup_sequences: () => sequences}, 'starting');
    if (!alreadyStarting) {
        app.state = 'starting';
        system.emit(app);
    }
    return {app, system, completed, path, stop};
}

{
    const {app, system, completed, path, stop} = launch();
    await drain();
    assert(!completed.length, 'the first window has time to arrive');
    app.setWindows(1);
    app.setWindows(0);
    app.setWindows(1);
    await drain();
    assert(!completed.length, 'retracking a window preserves its activation token');
    app.setWindows(0);
    await drain();
    assert(completed.length === 1 && completed[0] === path && app.state === 'stopped',
        'an early close completes only the pending Settings sequence');
    assert(!app.connected, 'the state change disconnects the window watch');
    stop(false);
    assert(!system.connected, 'disable disconnects the system signal');
}

{
    const {app, system, completed, stop} = launch();
    app.setWindows(1);
    app.state = 'running';
    system.emit(app);
    app.setWindows(0);
    stop(true);
    assert(!completed.length, 'normal activation stays with Mutter');
}

for (const shutdown of [false, true]) {
    const {app, system, completed, stop} = launch(true);
    stop(shutdown);
    assert(!app.connected && !system.connected && completed.length === 1,
        'logout or lock finishes an in-flight launch with no window yet');
}

{
    const {app, completed, stop} = launch();
    app.setWindows(1);
    app.setWindows(0);
    stop(true);
    await drain();
    assert(completed.length === 1, 'shutdown drains an early close exactly once');
}

print('PASS: Settings activation, retracking, early close and shutdown');
