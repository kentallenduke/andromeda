import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

function equal(actual, expected, message) {
    assert(JSON.stringify(actual) === JSON.stringify(expected),
        `${message}: got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
}

const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const themeSource = new TextDecoder().decode(root.resolve_relative_path('browser/firefox-theme.js').load_contents(null)[1]);
const backgroundSource = new TextDecoder().decode(root.resolve_relative_path('browser/background.js').load_contents(null)[1]);
const loadTheme = new Function('globalThis', themeSource);
const loadBoth = new Function('globalThis', `${backgroundSource}\n${themeSource}`);

const settle = () => new Promise(resolve => GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
    resolve();
    return GLib.SOURCE_REMOVE;
}));

function event() {
    const listeners = [];
    return {listeners, addListener: fn => listeners.push(fn), emit: value => listeners.forEach(fn => fn(value))};
}

function fakeFirefox({initialTheme = {colors: null, images: null, properties: null}, reportFormat = 'hex',
    delayEvents = false, rejectNext = null} = {}) {
    const timers = new Map();
    const ports = [];
    const updates = [];
    const queued = [];
    let resets = 0;
    let now = 0;
    let nextId = 0;
    let reject = rejectNext;

    function formatFrame(hex) {
        const r = parseInt(hex.slice(1, 3), 16);
        const g = parseInt(hex.slice(3, 5), 16);
        const b = parseInt(hex.slice(5, 7), 16);
        if (reportFormat === 'rgb')
            return `rgb(${r}, ${g}, ${b})`;
        if (reportFormat === 'array')
            return [r, g, b];
        return hex.toUpperCase();
    }

    const onUpdated = event();
    const deliver = payload => {
        if (delayEvents)
            queued.push(payload);
        else
            onUpdated.emit(payload);
    };
    const api = {
        theme: {
            onUpdated,
            async getCurrent() {
                return initialTheme;
            },
            async update(theme) {
                updates.push(theme);
                if (reject === 'update') {
                    reject = null;
                    throw new Error('rejected update');
                }
                const reported = {...theme.colors, frame: formatFrame(theme.colors.frame)};
                deliver({theme: {colors: reported, properties: theme.properties}});
            },
            async reset() {
                resets++;
                if (reject === 'reset') {
                    reject = null;
                    throw new Error('rejected reset');
                }
                deliver({theme: {colors: null, images: null, properties: null}});
            },
        },
        runtime: {
            connectNative(name) {
                equal(name, 'io.github.kentallenduke.andromeda_stash', 'native host name');
                const connection = {
                    messages: [], onMessage: event(), onDisconnect: event(), closed: false,
                    postMessage(data) {
                        assert(!this.closed, 'posted to an open port');
                        this.messages.push(data);
                    },
                    disconnect() {
                        this.closed = true;
                        this.onDisconnect.emit();
                    },
                };
                ports.push(connection);
                return connection;
            },
        },
    };
    const globals = {
        browser: api,
        setTimeout(fn, delay) {
            const id = ++nextId;
            timers.set(id, {fn, delay, time: now + delay});
            return id;
        },
        clearTimeout: id => timers.delete(id),
    };
    loadTheme(globals);
    return {
        api, ports, updates, timers, queued,
        set rejectNext(value) { reject = value; },
        flushOne() { onUpdated.emit(queued.shift()); },
        get resets() { return resets; },
        async advance(ms) {
            const deadline = now + ms;
            for (;;) {
                const next = [...timers.entries()].sort((a, b) => a[1].time - b[1].time)[0];
                if (!next || next[1].time > deadline)
                    break;
                const [id, {fn, time}] = next;
                now = time;
                timers.delete(id);
                fn();
                await settle();
            }
            now = deadline;
        },
    };
}

const lightTheme = {dark: false, colors: {frame: '#1a2b3c', toolbar: '#2a3b4c'}};
const darkTheme = {dark: true, colors: {frame: '#0a1b2c', toolbar: '#102030'}};

// 1. Default theme tinted, all three color formats recognized without an update loop.
for (const reportFormat of ['hex', 'rgb', 'array']) {
    const ff = fakeFirefox({reportFormat});
    await settle();
    equal(ff.ports.length, 1, `${reportFormat}: connects on start`);
    equal(ff.ports[0].messages, [{type: 'theme-subscribe'}], `${reportFormat}: subscribes`);
    ff.ports[0].onMessage.emit({type: 'theme', theme: lightTheme});
    await settle();
    equal(ff.updates, [{
        colors: lightTheme.colors,
        properties: {color_scheme: 'system', content_color_scheme: 'system'},
    }], `${reportFormat}: applies theme once without update loop`);
    equal(ff.resets, 0, `${reportFormat}: no reset`);
}

// 2. Null resets once; per-window onUpdated ignored; user picking a theme later and returning to default.
{
    const ff = fakeFirefox({reportFormat: 'rgb'});
    await settle();
    ff.ports[0].onMessage.emit({type: 'theme', theme: null});
    await settle();
    equal(ff.resets, 0, 'null with nothing applied does not reset');

    ff.ports[0].onMessage.emit({type: 'theme', theme: lightTheme});
    await settle();
    equal(ff.updates.length, 1, 'initial tint applied');

    ff.api.theme.onUpdated.emit({windowId: 1, theme: {colors: {frame: '#ff0000'}}});
    ff.ports[0].onMessage.emit({type: 'theme', theme: darkTheme});
    await settle();
    equal(ff.updates.length, 2, 'per-window theme update does not mark foreign');
    equal(ff.updates[1].colors, darkTheme.colors, 'dark theme applied');

    ff.ports[0].onMessage.emit({type: 'theme', theme: null});
    ff.ports[0].onMessage.emit({type: 'theme', theme: null});
    await settle();
    equal(ff.resets, 1, 'null resets once');

    ff.ports[0].onMessage.emit({type: 'theme', theme: lightTheme});
    await settle();
    equal(ff.updates.length, 3, 're-tinted after null');

    // User picks a custom theme later.
    ff.api.theme.onUpdated.emit({theme: {colors: {frame: '#ff0000'}}});
    ff.ports[0].onMessage.emit({type: 'theme', theme: darkTheme});
    await settle();
    equal(ff.updates.length, 3, 'user theme picked later is left alone');
    equal(ff.resets, 1, 'never calls reset for user theme');

    // User switches back to default theme.
    ff.api.theme.onUpdated.emit({theme: {colors: null}});
    await settle();
    equal(ff.updates.length, 4, 'returning to default re-applies wanted theme');
    equal(ff.updates[3].colors, darkTheme.colors, 'latest wanted theme applied when default returns');

    // External reset while applied re-applies wanted theme.
    ff.api.theme.onUpdated.emit({theme: {colors: null}});
    await settle();
    equal(ff.updates.length, 5, 'external null while applied re-applies wanted theme');
}

// 3. User theme already active at start (colors, images, or properties-only Light/Dark) is left alone.
for (const [label, initialTheme] of [
    ['colors', {colors: {frame: '#aa00bb'}, images: null, properties: null}],
    ['properties-only Dark', {colors: null, images: null, properties: {color_scheme: 'dark'}}],
    ['images-only', {colors: null, images: {theme_frame: 'bg.png'}, properties: null}],
]) {
    const ff = fakeFirefox({initialTheme});
    await settle();
    ff.ports[0].onMessage.emit({type: 'theme', theme: lightTheme});
    ff.ports[0].onMessage.emit({type: 'theme', theme: null});
    ff.ports[0].onMessage.emit({type: 'theme', theme: darkTheme});
    await settle();
    equal(ff.updates.length, 0, `${label}: user theme at start is never overwritten`);
    equal(ff.resets, 0, `${label}: user theme at start is never reset`);

    ff.api.theme.onUpdated.emit({theme: {colors: null, images: null, properties: null}});
    await settle();
    equal(ff.updates.length, 1, `${label}: default theme restored applies latest wanted`);
    equal(ff.updates[0].colors, darkTheme.colors, `${label}: applies darkTheme after default returns`);
}

// 3b. Built-in Light/Dark theme (properties only) picked later is treated as foreign and never reset.
{
    const ff = fakeFirefox();
    await settle();
    ff.ports[0].onMessage.emit({type: 'theme', theme: lightTheme});
    await settle();
    equal(ff.updates.length, 1, 'tinted initially');
    ff.api.theme.onUpdated.emit({theme: {colors: null, images: null, properties: {color_scheme: 'light'}}});
    ff.ports[0].onMessage.emit({type: 'theme', theme: darkTheme});
    ff.ports[0].onMessage.emit({type: 'theme', theme: null});
    await settle();
    equal(ff.updates.length, 1, 'built-in Light theme picked later is not overwritten');
    equal(ff.resets, 0, 'built-in Light theme picked later is never reset');
}

// 3c. Delayed events: two quick updates, update then reset, user theme picked between them, rejected update.
{
    // Two quick updates with delayed events in order: neither looks foreign, and subsequent reset still works.
    const ff = fakeFirefox({delayEvents: true, reportFormat: 'rgb'});
    await settle();
    ff.ports[0].onMessage.emit({type: 'theme', theme: lightTheme});
    ff.ports[0].onMessage.emit({type: 'theme', theme: darkTheme});
    await settle();
    equal(ff.updates.length, 2, 'two quick updates sent');
    ff.flushOne();
    ff.flushOne();
    ff.ports[0].onMessage.emit({type: 'theme', theme: null});
    await settle();
    equal(ff.resets, 1, 'delayed events from two quick updates did not mark foreign');
    ff.flushOne();
    await settle();
    equal(ff.updates.length, 2, 'delayed reset event did not re-apply');

    // Update then reset with delayed events.
    ff.ports[0].onMessage.emit({type: 'theme', theme: lightTheme});
    ff.ports[0].onMessage.emit({type: 'theme', theme: null});
    await settle();
    equal([ff.updates.length, ff.resets], [3, 2], 'update then reset queued');
    ff.flushOne();
    ff.flushOne();
    await settle();
    equal([ff.updates.length, ff.resets], [3, 2], 'delayed update then reset events do not loop or mark foreign');

    // User theme picked between two updates.
    ff.ports[0].onMessage.emit({type: 'theme', theme: lightTheme});
    await settle();
    ff.queued.length = 0;
    ff.api.theme.onUpdated.emit({theme: {colors: null, images: null, properties: {color_scheme: 'dark'}}});
    ff.ports[0].onMessage.emit({type: 'theme', theme: darkTheme});
    await settle();
    equal(ff.updates.length, 4, 'user theme picked while update is pending marks foreign');
    ff.api.theme.onUpdated.emit({theme: {colors: null, images: null, properties: null}});
    await settle();
    equal(ff.updates.length, 5, 'returning to default after foreign applies latest wanted');
    ff.flushOne();
    await settle();

    // Rejected update removes its pending entry so a later matching user theme is detected as foreign.
    const rej = fakeFirefox({delayEvents: true, rejectNext: 'update'});
    await settle();
    rej.ports[0].onMessage.emit({type: 'theme', theme: lightTheme});
    await settle();
    equal(rej.updates.length, 1, 'rejected update attempted');
    rej.api.theme.onUpdated.emit({theme: {colors: {frame: lightTheme.colors.frame}}});
    rej.ports[0].onMessage.emit({type: 'theme', theme: darkTheme});
    await settle();
    equal(rej.updates.length, 1, 'rejected update entry was removed so matching user theme marks foreign');
    equal(rej.resets, 0, 'no reset for foreign theme after rejected update');
}

// 4. Port lost and unavailable: resets theme to null and schedules one 60 s reconnect timer.
{
    const ff = fakeFirefox();
    await settle();
    ff.ports[0].onMessage.emit({type: 'theme', theme: lightTheme});
    await settle();
    equal(ff.updates.length, 1, 'tinted before disconnect');

    ff.ports[0].disconnect();
    await settle();
    equal(ff.resets, 1, 'lost port resets applied theme');
    equal(ff.timers.size, 1, 'one reconnect timer scheduled');
    equal([...ff.timers.values()][0].delay, 60000, 'reconnect delay is 60 s');

    await ff.advance(59999);
    equal(ff.ports.length, 1, 'does not reconnect before 60 s');
    await ff.advance(1);
    equal(ff.ports.length, 2, 'reconnects at 60 s');
    equal(ff.ports[1].messages, [{type: 'theme-subscribe'}], 're-subscribes on reconnect');

    ff.ports[1].onMessage.emit({type: 'theme', theme: darkTheme});
    await settle();
    equal(ff.updates.length, 2, 'applies theme after reconnect');

    ff.ports[1].onMessage.emit({type: 'unavailable'});
    await settle();
    assert(ff.ports[1].closed, 'unavailable closes the port');
    equal(ff.resets, 2, 'unavailable resets applied theme');
    equal(ff.timers.size, 1, 'unavailable schedules one reconnect timer');
    await ff.advance(60000);
    equal(ff.ports.length, 3, 'reconnects 60 s after unavailable');
}

// 5. background.js and firefox-theme.js share one global scope without colliding.
{
    const noopEvent = () => ({addListener() {}});
    const noopApi = {
        alarms: {onAlarm: noopEvent(), async get() { return null; }, create() {}, async clear() {}},
        downloads: {onCreated: noopEvent(), onChanged: noopEvent(), onErased: noopEvent(), async search() { return []; }},
        runtime: {onStartup: noopEvent(), connectNative: () => ({onMessage: noopEvent(), onDisconnect: noopEvent(), postMessage() {}, disconnect() {}})},
        theme: {onUpdated: noopEvent(), async getCurrent() { return {colors: null}; }, async update() {}, async reset() {}},
    };
    loadBoth({browser: noopApi, setTimeout() { return 1; }, clearTimeout() {}});
    await settle();
}

print('Firefox theme add-on checks PASS');
