import {plainName} from './agentAccess.js';

export const STOPPED_MS = 4000;
export const NAME_WAIT_MS = 300;
export const X11_LIGHT_MS = 10000;

const AGENT_NAMES = {claude: 'Claude', codex: 'Codex'};
const UNNAMED = {kind: 'unnamed', name: 'A program'};
const MODIFIERS = new Map([
    ['control', 'Ctrl'], ['ctrl', 'Ctrl'], ['ctl', 'Ctrl'], ['primary', 'Ctrl'], ['super', 'Super'],
    ['alt', 'Alt'], ['mod1', 'Alt'], ['shift', 'Shift'], ['hyper', 'Hyper'], ['meta', 'Meta'],
]);
const KEY_LABELS = new Map([['Escape', 'Esc'], ['Return', 'Enter'], ['Delete', 'Del'], ['space', 'Space']]);

// The caller can supply its keysym lookup before registering the binding.
export function acceleratorKeys(value, isKey = () => true) {
    if (typeof value !== 'string' || value !== value.trim())
        return null;
    const match = /^((?:<[a-zA-Z0-9]+>)*)([a-zA-Z0-9]+(?:_[a-zA-Z0-9]+)*)$/.exec(value);
    if (!match || match[2].toLowerCase() === 'disabled' || !isKey(match[2]))
        return null;
    const [, modifiers, key] = match;
    const keys = new Set();
    for (const [, name] of modifiers.matchAll(/<([^>]+)>/g)) {
        const label = MODIFIERS.get(name.toLowerCase());
        if (!label)
            return null;
        keys.add(label);
    }
    const label = KEY_LABELS.get(key) ?? (key.length === 1 ? key.toUpperCase() : key.replaceAll('_', ' '));
    return [...keys, label];
}

export function isControlType(name) {
    return name === 'MetaRemoteDesktopSessionHandle';
}

export function isCastType(name) {
    return name === 'MetaScreenCastSessionHandle';
}

export function busName(node) {
    return /^\d+_\d+$/.test(node) ? `:${node.replace('_', '.')}` : null;
}

export function ownedTokens(tokens) {
    return tokens.filter(token => !token.startsWith('gtk'));
}

function unescapeSystemd(segment) {
    return segment.replace(/(?:\\x[0-9a-fA-F]{2})+/g, match => {
        const bytes = Uint8Array.from(match.match(/[0-9a-fA-F]{2}/g), hex => parseInt(hex, 16));
        return new TextDecoder().decode(bytes);
    });
}

export function scopeApp(cgroup) {
    const line = cgroup.split('\n').find(entry => entry.startsWith('0::'));
    if (!line)
        return null;
    const segment = line.slice(3).trim().split('/').filter(Boolean).at(-1);
    if (!segment)
        return null;
    const unit = unescapeSystemd(segment);
    const match = /^app-(flatpak|gnome)-(.+)-\d+\.scope$/.exec(unit) ||
        /^app-(?:(flatpak|gnome)-)?(.+)@[^@]+\.service$/.exec(unit);
    if (!match)
        return null;
    const id = match[2].replace(/\.desktop$/, '');
    return id ? {id, flatpak: match[1] === 'flatpak'} : null;
}

export function identify(owners) {
    const agents = new Set(owners.map(owner => owner.agent).filter(agent => Object.hasOwn(AGENT_NAMES, agent)));
    if (agents.size === 1) {
        const [agent] = agents;
        return {kind: agent, name: AGENT_NAMES[agent]};
    }
    if (agents.size > 1 || owners.length !== 1)
        return {...UNNAMED};
    const [owner] = owners;
    if (owner.app && !owner.app.terminal && !owner.runtime)
        return {kind: 'app', name: owner.app.name};
    if (owner.program === 'Xwayland')
        return {kind: 'x11', name: 'X11 apps'};
    return {...UNNAMED};
}

export function controlTexts(sessions) {
    if (sessions.length > 1) {
        const count = sessions.length;
        return {
            title: `${count} programs are using your desktop`,
            short: `${count} programs`,
            ended: 'Desktop control ended',
            tint: 'other',
        };
    }
    const [{kind, name}] = sessions;
    const label = plainName(name, 24) || UNNAMED.name;
    return {
        title: kind === 'x11' ? 'X11 apps can control your desktop' : `${label} is using your desktop`,
        short: label,
        ended: kind === 'x11' ? 'X11 access ended' : kind === 'unnamed' ? 'Desktop control ended' : `${label}’s access ended`,
        tint: kind === 'claude' || kind === 'codex' ? kind : 'other',
    };
}

export function accessText({kind, screen}) {
    if (kind === 'x11')
        return 'An older app asked for this. Access stays open for every X11 app until you press Stop.';
    if (screen)
        return 'It can see your screen and use the pointer and keyboard. It may also read what you copy.';
    return 'It can use the pointer and keyboard. It may also read what you copy.';
}

export function startedText(ms) {
    const minutes = Math.floor(ms / 60000);
    return minutes < 1 ? 'Started just now' : `Started ${minutes} min ago`;
}

export function lightFor(sessions, {agentWorking = false} = {}) {
    return sessions.some(session => session.kind === 'claude' || session.kind === 'codex' ||
        session.kind === 'unnamed' || (session.kind === 'x11' && (agentWorking || session.ageMs < X11_LIGHT_MS)))
        ? 'on' : 'off';
}

export class ControlSessions {
    constructor() {
        this._sessions = new Map();
        this._claims = new Map();
        this._lastCast = null;
    }

    get sessions() {
        return [...this._sessions.values()];
    }

    cast(handle) {
        this._lastCast = handle;
    }

    endTurn() {
        this._lastCast = null;
    }

    control(handle, screen = false) {
        const cast = this._lastCast;
        const session = {handle, cast, screen: screen || !!cast, owners: [], kind: UNNAMED.kind, name: UNNAMED.name};
        this._lastCast = null;
        this._sessions.set(handle, session);
        return session;
    }

    remove(handle) {
        const session = this._sessions.get(handle);
        if (session) {
            this._sessions.delete(handle);
            this._claims.delete(session);
            return session;
        }
        if (this._lastCast === handle)
            this._lastCast = null;
        for (const live of this._sessions.values()) {
            if (live.cast === handle) {
                live.cast = null;
                live.screen = false;
            }
        }
        return null;
    }

    handles() {
        const sessions = this.sessions;
        return [...sessions.map(session => session.handle), ...sessions.map(session => session.cast).filter(Boolean)];
    }

    claim(session, keys) {
        this._claims.set(session, [...keys]);
    }

    claimed(session) {
        const keys = new Set();
        for (const other of this._sessions.values()) {
            if (other === session)
                continue;
            const owned = this._claims.get(other);
            if (owned) {
                for (const key of owned)
                    keys.add(key);
            }
        }
        return keys;
    }

    ownsAll(handles) {
        const owned = new Set(this.handles());
        let count = 0;
        for (const handle of handles) {
            count++;
            if (!owned.has(handle))
                return false;
        }
        return count > 0;
    }
}
