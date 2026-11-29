// Data rules shared by the session-bus adapter and display-free tests.
import {MAX_DOCUMENT, parseLayout, relativePath} from './declarativeModel.js';

const WIDGET_ID = /^[A-Za-z0-9_-]{1,32}$/;
const DESKTOP_ID = /^[A-Za-z_][A-Za-z0-9_-]*(\.[A-Za-z_][A-Za-z0-9_-]*)+\.desktop$/;
const require = (condition, message) => { if (!condition) throw new Error(message); };

export function providerKind(desktop, widget) {
    require(DESKTOP_ID.test(desktop) && WIDGET_ID.test(widget), 'Invalid provider kind');
    return `p:${desktop}/${widget}`;
}

export function parseDesktopWidgets(desktop, keyFile) {
    require(DESKTOP_ID.test(desktop), 'Invalid provider desktop id');
    if (!keyFile.get_boolean('Desktop Entry', 'DBusActivatable')) return [];
    const ids = keyFile.get_string('Desktop Entry', 'X-Andromeda-Widgets').split(';');
    if (ids.at(-1) === '') ids.pop();
    require(ids.length > 0 && ids.length <= 8 && new Set(ids).size === ids.length && ids.every(id => WIDGET_ID.test(id)),
        'Expected up to 8 unique widget ids');
    return ids.map(widgetId => {
        const group = `X-Andromeda-Widget ${widgetId}`;
        require(keyFile.has_group(group), `Missing ${group}`);
        const [keys] = keyFile.get_keys(group);
        const get = key => keys.includes(key) ? (['Name', 'Description'].includes(key)
            ? keyFile.get_locale_string(group, key, null) : keyFile.get_string(group, key)) : null;
        const name = get('Name'), description = get('Description') ?? '';
        require(typeof name === 'string' && name.length > 0 && [...name].length <= 40 && !name.includes('\0'), 'Invalid widget Name');
        require([...description].length <= 120 && !description.includes('\0'), 'Invalid widget Description');
        const spans = key => {
            const value = get(key) ?? (key === 'Spans' ? '2x2' : get('Spans') ?? '2x2');
            require(/^[1-8]x[1-8]$/.test(value), `Invalid ${key}`);
            return value.split('x').map(Number);
        };
        const size = spans('Spans'), min = spans('MinSpans'), max = spans('MaxSpans');
        require(size.every((n, i) => min[i] <= n && n <= max[i]), 'minSpans ≤ spans ≤ maxSpans required');
        const preview = get('Preview');
        require(preview === null || relativePath(preview), 'Preview must stay inside the app data directory');
        return {kind: providerKind(desktop, widgetId), widgetId, busName: desktop.slice(0, -8),
            appId: desktop, title: name, description, spans: size, minSpans: min, maxSpans: max, preview};
    });
}

export function ownsInstance(sender, owner) {
    return typeof sender === 'string' && sender.startsWith(':') && sender === owner;
}

export function checkUpdateSize(json) {
    require(typeof json === 'string' && json.length <= MAX_DOCUMENT &&
        new TextEncoder().encode(json).length <= MAX_DOCUMENT, 'Document exceeds 256 KB');
    return json;
}

export function providerImagePath(uri, roots) {
    if (typeof uri !== 'string' || uri.length > 4096 || !uri.startsWith('file:///') || /[?#\0]/.test(uri)) return null;
    let path;
    try { path = decodeURIComponent(uri.slice(7)); } catch (_) { return null; }
    if (path.includes('\0') || path.includes('\\') || path.split('/').some(part => part === '..' || part === '.')) return null;
    return roots.some(root => path.startsWith(`${root.replace(/\/$/, '')}/`)) ? path : null;
}

export function parseProviderLayout(json, roots) {
    return parseLayout(checkUpdateSize(json), {imagePath: uri => providerImagePath(uri, roots) !== null});
}

export function activationParams(config, token) {
    require(typeof token === 'string', 'Invalid activation token');
    return {...config, 'activation-token': token};
}

// All time is monotonic milliseconds. A quiet instance has no source at all.
export class UpdateLimiter {
    constructor({now, schedule, cancel, apply, report = () => {}}) {
        Object.assign(this, {_now: now, _schedule: schedule, _cancel: cancel, _apply: apply, _report: report});
        this._apps = new Map(); this._instances = new Map();
    }

    push(app, instance, value) {
        const now = this._now();
        let budget = this._apps.get(app);
        if (!budget) { budget = {times: [], until: 0}; this._apps.set(app, budget); }
        if (now < budget.until) return false;
        budget.times = budget.times.filter(time => time > now - 60000);
        budget.times.push(now);
        if (budget.times.length > 60) {
            budget.until = now + 60000; budget.times = [];
            for (const [id, state] of this._instances) if (state.app === app) this.remove(id);
            this._report(app);
            return false;
        }
        let state = this._instances.get(instance);
        if (!state) { state = {app, last: -Infinity, timer: 0}; this._instances.set(instance, state); }
        if (now - state.last >= 1000) {
            if (state.timer) this._cancel(state.timer);
            state.timer = 0; state.pending = undefined; state.last = now;
            this._apply(instance, value);
        } else {
            state.pending = value;
            if (!state.timer) state.timer = this._schedule(1000 - (now - state.last), () => {
                state.timer = 0; state.last = this._now();
                const pending = state.pending; state.pending = undefined;
                this._apply(instance, pending);
            });
        }
        return true;
    }

    remove(instance) {
        const state = this._instances.get(instance);
        if (state?.timer) this._cancel(state.timer);
        this._instances.delete(instance);
    }

    destroy() {
        for (const id of this._instances.keys()) this.remove(id);
        this._apps.clear();
    }
}
