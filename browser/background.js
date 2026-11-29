const api = globalThis.browser ?? globalThis.chrome;
const host = 'io.github.kentallenduke.andromeda_stash';
const terminalMs = 5000;
const disconnectAlarm = 'stash-disconnect-retry';
// Older versions used this name for both back-offs.
const unavailableAlarm = 'stash-reconnect';
const maxItems = 32;
const transitions = new Map();
// Firefox reports 0 of an unknown size for about a second after a resume; keep the last real counts.
const lastBytes = new Map();
const actions = ['pause', 'resume', 'cancel'];
let snapshot = null;
let port = null;
let updateTimer;
let retryTimer;
let useMinuteRetry = false;
let alarmPending = null;
let disconnectAlarmReady;
let syncing = false;
let pending = false;

function downloadName(item) {
    const basename = item.filename?.split('/').at(-1);
    if (basename)
        return basename;
    for (const url of [item.finalUrl, item.url]) {
        const path = url?.split(/[?#]/u, 1)[0].match(/^[a-z][\w+.-]*:\/\/[^/]*(\/.*)$/iu)?.[1];
        const segment = path?.split('/').at(-1);
        if (segment) {
            try {
                return decodeURIComponent(segment);
            } catch {
                // Try the original URL when the redirect URL has malformed escapes.
            }
        }
    }
    return 'Download';
}

// At most this long; a download that really restarted from zero then shows its real counts.
const resumeHoldMs = 3000;

function downloadBytes(item) {
    const counts = {received: item.bytesReceived, total: item.totalBytes > 0 ? item.totalBytes : 0};
    const last = lastBytes.get(item.id);
    if (item.state === 'in_progress' && !counts.received && !counts.total && last?.counts) {
        last.zeroSince ??= Date.now();
        if (Date.now() - last.zeroSince < resumeHoldMs)
            return last.counts;
        return counts;
    }
    if (counts.received || counts.total)
        lastBytes.set(item.id, {counts});
    return counts;
}

function downloadItem(item) {
    const active = item.state === 'in_progress' && !item.paused;
    return {
        id: String(item.id), name: downloadName(item), path: item.filename || '',
        ...downloadBytes(item),
        state: item.paused ? 'paused' : active ? 'active' : item.state === 'complete' ? 'done' : 'failed',
        canPause: active, canResume: !!item.paused && !!item.canResume, canCancel: active || !!item.paused,
        mime: item.mime || '',
    };
}

const ongoing = item => item.state === 'active' || item.state === 'paused';

function closePort() {
    const closing = port;
    port = null;
    closing?.disconnect();
}

async function scheduleRetryAlarm(name) {
    if (alarmPending)
        return;
    alarmPending = name;
    useMinuteRetry = true;
    try {
        await api.alarms.create(name, {delayInMinutes: 1});
    } catch {
        if (alarmPending === name)
            alarmPending = null;
    }
}

function retryPort() {
    if (retryTimer !== undefined || alarmPending || !snapshot.some(ongoing))
        return;
    if (useMinuteRetry) {
        disconnectAlarmReady = scheduleRetryAlarm(disconnectAlarm);
        return;
    }
    useMinuteRetry = true;
    retryTimer = globalThis.setTimeout(() => {
        retryTimer = undefined;
        requestSync();
    }, 5000);
}

async function nativeMessage(connection, message) {
    if (port !== connection)
        return;
    if (message?.type === 'unavailable') {
        void scheduleRetryAlarm(unavailableAlarm);
        closePort();
    } else if (message?.type === 'action' && actions.includes(message.action) &&
        typeof message.id === 'string' && /^\d{1,20}$/u.test(message.id)) {
        const id = Number(message.id);
        if (Number.isSafeInteger(id)) {
            try {
                await api.downloads[message.action](id);
            } catch {
                // The browser may have finished or removed the download in the meantime.
            }
        }
    }
}

async function publish(items) {
    snapshot = items;
    if (!items.some(ongoing)) {
        globalThis.clearTimeout(retryTimer);
        retryTimer = undefined;
        useMinuteRetry = false;
    }
    if (!items.length && alarmPending === disconnectAlarm) {
        alarmPending = null;
        await disconnectAlarmReady;
        await api.alarms.clear(disconnectAlarm).catch(() => {});
    }
    if (!port && (!items.length || alarmPending || retryTimer !== undefined))
        return;
    try {
        if (!port) {
            const connection = api.runtime.connectNative(host);
            port = connection;
            connection.onMessage.addListener(message => void nativeMessage(connection, message));
            connection.onDisconnect.addListener(() => {
                void api.runtime.lastError;
                if (port === connection) {
                    port = null;
                    retryPort();
                }
            });
        }
        port.postMessage({type: 'downloads', items});
        if (!items.length)
            closePort();
    } catch {
        closePort();
        retryPort();
    }
}

async function collect() {
    const now = Date.now();
    for (const [id, finished] of transitions) {
        if (finished + terminalMs <= now)
            transitions.delete(id);
    }
    const downloads = await Promise.all([
        api.downloads.search({state: 'in_progress'}),
        // Firefox reports paused items as interrupted, with USER_CANCELED.
        api.downloads.search({state: 'interrupted', paused: true}),
        api.downloads.search({endedAfter: new Date(now - terminalMs).toISOString(), orderBy: ['-endTime'], limit: maxItems}),
        // Firefox omits endTime, so use the onChanged timestamp for its terminal items.
        ...[...transitions.keys()].map(id => api.downloads.search({id})),
    ]);
    const unique = new Map(downloads.flat().map(item => [item.id, item]));
    const active = [];
    const terminal = [];
    const collectedAt = Date.now();
    for (const item of unique.values()) {
        if (item.paused || item.state === 'in_progress') {
            active.push(item);
            continue;
        }
        const endTime = Date.parse(item.endTime);
        const finished = Number.isFinite(endTime) ? endTime : transitions.get(item.id);
        if ((item.state === 'complete' || item.state === 'interrupted' && item.error !== 'USER_CANCELED') &&
            finished + terminalMs > collectedAt)
            terminal.push({item, finished});
    }
    const byStart = (a, b) => (Date.parse(a.startTime) - Date.parse(b.startTime)) || a.id - b.id;
    const selected = active.sort(byStart).slice(-maxItems);
    const terminalSlots = maxItems - selected.length;
    if (terminalSlots)
        selected.push(...terminal.sort((a, b) => b.finished - a.finished).slice(0, terminalSlots).map(({item}) => item));
    const listed = new Set(selected.map(item => item.id));
    for (const id of lastBytes.keys()) {
        if (!listed.has(id))
            lastBytes.delete(id);
    }
    return {
        items: selected.sort(byStart).map(downloadItem),
        expiry: Math.min(...terminal.map(({finished}) => finished + terminalMs)),
        polling: active.some(item => !item.paused),
    };
}

async function sync() {
    syncing = true;
    await alarmReady;
    globalThis.clearTimeout(updateTimer);
    let delay = snapshot?.some(item => item.state === 'active') ? 1000 : Infinity;
    while (pending) {
        pending = false;
        try {
            const {items, expiry, polling} = await collect();
            if (pending)
                continue;
            await publish(items);
            delay = Math.min(polling ? 1000 : Infinity, expiry - Date.now());
        } catch {
            // A later event or progress poll can retry the query.
        }
    }
    syncing = false;
    if (Number.isFinite(delay))
        updateTimer = globalThis.setTimeout(requestSync, Math.max(0, delay));
}

function requestSync() {
    pending = true;
    if (!syncing)
        void sync();
}

// Restore the back-off if an event wakes the worker before the alarm fires.
const alarmReady = Promise.all([api.alarms.get(unavailableAlarm), api.alarms.get(disconnectAlarm)]).then(([unavailable, disconnect]) => {
    alarmPending = unavailable?.name ?? disconnect?.name ?? null;
    useMinuteRetry = !!alarmPending;
}, () => {});
api.alarms.onAlarm.addListener(alarm => {
    if (alarm.name === disconnectAlarm || alarm.name === unavailableAlarm) {
        void alarmReady.then(() => {
            // An alarm can wake a worker after the browser has already removed it.
            if (alarmPending === alarm.name || (!alarmPending && snapshot === null)) {
                alarmPending = null;
                useMinuteRetry = true;
                requestSync();
            }
        });
    }
});
api.downloads.onCreated.addListener(requestSync);
api.downloads.onChanged.addListener(delta => {
    const state = delta.state?.current;
    if (state === 'complete' || state === 'interrupted') {
        transitions.set(delta.id, Date.now());
        if (transitions.size > maxItems)
            transitions.delete(transitions.keys().next().value);
    } else if (state === 'in_progress') {
        transitions.delete(delta.id);
    }
    requestSync();
});
api.downloads.onErased.addListener(id => {
    transitions.delete(id);
    requestSync();
});
api.runtime.onStartup.addListener(requestSync);
requestSync();
