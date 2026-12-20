{
    'use strict';

    const api = globalThis.browser;
    const host = 'io.github.kentallenduke.andromeda_stash';
    const reconnectMs = 60000;
    let ready = false;
    let wanted = null;
    let applied = null;
    let foreign = false;
    let port = null;
    let retryTimer;
    const pending = [];

    const hasEntries = value => !!value && typeof value === 'object' && Object.keys(value).length > 0;
    const hasTheme = theme => hasEntries(theme?.colors) || hasEntries(theme?.images) || hasEntries(theme?.properties);

    function toHex(r, g, b) {
        if (![r, g, b].every(n => Number.isInteger(n) && n >= 0 && n <= 255))
            return null;
        return `#${[r, g, b].map(n => n.toString(16).padStart(2, '0')).join('')}`;
    }

    function normalizeColor(value) {
        if (typeof value === 'string') {
            const trimmed = value.trim().toLowerCase();
            if (/^#[0-9a-f]{6}$/u.test(trimmed))
                return trimmed;
            const short = trimmed.match(/^#([0-9a-f])([0-9a-f])([0-9a-f])$/u);
            if (short)
                return `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`;
            const rgb = trimmed.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*[\d.]+)?\s*\)$/u);
            if (rgb)
                return toHex(Number(rgb[1]), Number(rgb[2]), Number(rgb[3]));
            return null;
        }
        if (Array.isArray(value) && value.length >= 3 && value.slice(0, 3).every(n => typeof n === 'number'))
            return toHex(value[0], value[1], value[2]);
        return null;
    }

    function apply() {
        if (foreign)
            return;
        if (wanted) {
            applied = wanted.colors;
            const entry = {frame: normalizeColor(wanted.colors.frame)};
            pending.push(entry);
            Promise.resolve(api.theme.update({
                colors: wanted.colors,
                properties: {color_scheme: 'system', content_color_scheme: 'system'},
            })).catch(() => {
                const index = pending.indexOf(entry);
                if (index !== -1)
                    pending.splice(index, 1);
            });
        } else if (applied) {
            applied = null;
            const entry = {reset: true};
            pending.push(entry);
            Promise.resolve(api.theme.reset()).catch(() => {
                const index = pending.indexOf(entry);
                if (index !== -1)
                    pending.splice(index, 1);
            });
        }
    }

    function scheduleReconnect() {
        if (retryTimer !== undefined)
            return;
        retryTimer = globalThis.setTimeout(() => {
            retryTimer = undefined;
            connect();
        }, reconnectMs);
    }

    function dropPort() {
        const closing = port;
        port = null;
        closing?.disconnect();
        wanted = null;
        apply();
        scheduleReconnect();
    }

    function connect() {
        if (port)
            return;
        try {
            const connection = api.runtime.connectNative(host);
            port = connection;
            connection.onMessage.addListener(message => {
                if (port !== connection)
                    return;
                if (message?.type === 'unavailable') {
                    dropPort();
                } else if (message?.type === 'theme') {
                    wanted = message.theme ?? null;
                    apply();
                }
            });
            connection.onDisconnect.addListener(() => {
                void api.runtime.lastError;
                if (port === connection) {
                    port = null;
                    wanted = null;
                    apply();
                    scheduleReconnect();
                }
            });
            connection.postMessage({type: 'theme-subscribe'});
        } catch {
            dropPort();
        }
    }

    api.theme.onUpdated.addListener(info => {
        if (!ready || info?.windowId !== undefined)
            return;
        const theme = info?.theme;
        const empty = !hasTheme(theme);
        const frame = empty ? null : normalizeColor(theme?.colors?.frame);
        const match = pending.findIndex(entry => entry.reset ? empty : frame !== null && entry.frame === frame);
        if (match !== -1) {
            pending.splice(0, match + 1);
            return;
        }
        if (!empty) {
            pending.length = 0;
            foreign = true;
            applied = null;
        } else if (foreign || applied) {
            foreign = false;
            applied = null;
            apply();
        }
    });

    Promise.resolve(api.theme.getCurrent()).then(current => {
        foreign = hasTheme(current);
    }, () => {
        foreign = false;
    }).then(() => {
        ready = true;
        connect();
    });
}
