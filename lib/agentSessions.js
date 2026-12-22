export const AGENTS_PATH = '/org/gnome/Shell/Extensions/Andromeda/Agents';
export const AGENTS_INTERFACE = 'org.gnome.Andromeda.Agents';
export const AGENTS_XML = `<node>
    <interface name="${AGENTS_INTERFACE}">
        <method name="Report"><arg name="report" type="s" direction="in"/></method>
        <method name="Call">
            <arg name="tool" type="s" direction="in"/>
            <arg name="arguments" type="s" direction="in"/>
            <arg name="result" type="s" direction="out"/>
        </method>
        <method name="Access"><arg name="on" type="b" direction="out"/></method>
        <method name="Recent"><arg name="json" type="s" direction="out"/></method>
    </interface>
</node>`;

export const AGENT_NAMES = {claude: 'Claude Code', codex: 'Codex', agy: 'Antigravity'};
export const SESSION_LIMIT = 32;
export const CHIP_MESSAGE_MS = 6000;

const PRIORITY = ['waiting', 'working', 'finished', 'idle'];
const EVENTS = new Set(['SessionStart', 'UserPromptSubmit', 'PermissionRequest', 'Notification',
    'PostToolUse', 'Stop', 'StopFailure', 'Interrupt', 'SessionEnd']);
const REPORT_LIMIT = 8192;
const WORKTREE_LIMIT = 8;
const PERMISSION_NOTIFICATION_MS = 5000;
const SETTLED_MS = 5000;
const REPORT_DELAY_MS = 1000;
const positiveInteger = value => Number.isSafeInteger(value) && value > 0;
const nonNegativeInteger = value => Number.isSafeInteger(value) && value >= 0;

function oneLine(text) {
    return Array.from(text.replace(/[\p{Cc}\p{Bidi_Control}\p{Cs}\u2028\u2029]+/gu, ' ').trim())
        .slice(0, 200).join('');
}

function worktreePath(path) {
    return typeof path === 'string' && path.startsWith('/') && Array.from(path).length <= 200 &&
        !/[\0\n\v\f\r\u001c-\u001e\u0085\u2028\u2029\p{Cs}]/u.test(path);
}

export function parseAgentReport(json) {
    if (typeof json !== 'string' || json.length > REPORT_LIMIT || new TextEncoder().encode(json).length > REPORT_LIMIT)
        return null;
    let report;
    try {
        report = JSON.parse(json);
    } catch {
        return null;
    }
    if (!report || report.v !== 1 || typeof report.agent !== 'string' ||
        !Object.hasOwn(AGENT_NAMES, report.agent) || !EVENTS.has(report.event) ||
        typeof report.session !== 'string' || typeof report.cwd !== 'string' || !report.cwd.startsWith('/') ||
        (report.title !== null && typeof report.title !== 'string') ||
        typeof report.background !== 'boolean' || !['boolean', 'undefined'].includes(typeof report.question) || !positiveInteger(report.pid) ||
        !nonNegativeInteger(report.start) || !nonNegativeInteger(report.at) ||
        !Array.isArray(report.ancestors) || !report.ancestors.every(positiveInteger))
        return null;
    const {agent, event, background, question = false, pid, start, ancestors, at, parent = 0, worktrees = []} = report;
    const session = oneLine(report.session);
    if (!session || !nonNegativeInteger(parent) || !Array.isArray(worktrees) ||
        worktrees.length > WORKTREE_LIMIT || !worktrees.every(worktreePath))
        return null;
    return {agent, event, session, cwd: oneLine(report.cwd), title: report.title === null ? null : oneLine(report.title),
        background, question, pid, start, ancestors, at, parent, worktrees};
}

export function processStart(stat) {
    // comm can contain spaces and parentheses. Fields after its final ')' start at field 3.
    const end = stat.lastIndexOf(')');
    if (end < 0)
        return null;
    const fields = stat.slice(end + 1).trim().split(/\s+/);
    if (fields[0] === 'Z' || fields[0] === 'X' || !/^\d+$/.test(fields[19]))
        return null;
    const start = Number(fields[19]);
    return Number.isSafeInteger(start) ? start : null;
}

// Claude Code keeps its own status in ~/.claude/sessions/<pid>.json: 'waiting' while a request is open, 'busy', 'shell'
// while only a background command runs, or 'idle'. The file is undocumented, so anything unexpected in it leaves the
// session as it is. Returns the state and detail of a session whose next report was lost or is never sent.
export function claudeSettled(json, session, now, wallTime) {
    let status;
    try {
        status = JSON.parse(json);
    } catch {
        return null;
    }
    if (!status || status.pid !== session.pid || status.procStart !== `${session.start}` ||
        session.key !== `claude:${status.sessionId}` || !positiveInteger(status.statusUpdatedAt))
        return null;
    const age = wallTime - status.statusUpdatedAt;
    if (session.state === 'working' && session.detail === 'background') {
        if (status.status === 'idle' && age >= SETTLED_MS)
            return session.worktrees.length ? ['idle', 'worktrees'] : ['finished', ''];
        return null;
    }
    if (session.state !== 'waiting' || session.detail)
        return null;
    // Approving or canceling a request isn't reported. A status from before the request says nothing about it.
    const waited = now - session.changedAt;
    switch (status.status) {
    case 'busy':
        return age <= waited ? ['working', ''] : null;
    case 'shell':
        return age <= waited ? ['working', 'background'] : null;
    case 'idle':
        // A quick Esc can come before the request's own report. Claude Code isn't idle just before a request.
        return age <= waited + REPORT_DELAY_MS ? ['idle', ''] : null;
    default:
        return null;
    }
}

function statusFor({event, background, question, worktrees}) {
    switch (event) {
    case 'SessionStart':
    case 'Interrupt':
        return 'idle';
    case 'PermissionRequest':
    case 'Notification':
    case 'StopFailure':
        return 'waiting';
    case 'Stop':
        // A question waits for an answer even while something still runs in the background.
        if (question)
            return 'waiting';
        if (background)
            return 'working';
        return worktrees.length ? 'idle' : 'finished';
    case 'UserPromptSubmit':
    case 'PostToolUse':
        return 'working';
    default:
        return null;
    }
}

export class AgentSessions {
    constructor() {
        this._sessions = new Map();
        this._sequence = 0;
        this._lockSequence = null;
    }

    get items() {
        return [...this._sessions.values()];
    }

    // The sessions with a card. One whose card was dismissed stays known until it has something new.
    ordered() {
        return this.items.filter(session => !session.grouped && !session.dismissed)
            .sort((a, b) => PRIORITY.indexOf(sessionState(a)) - PRIORITY.indexOf(sessionState(b)) || b.sequence - a.sequence);
    }

    _syncGroups(now) {
        const parents = new Map();
        const finishing = [];
        for (const session of this._sessions.values()) {
            if (session.children.length && session.state === 'finished' && !session.seen)
                finishing.push(session);
            session.children = [];
            if (session.agent === 'claude' && !session.parent)
                parents.set(session.pid, session);
        }
        for (const session of this._sessions.values()) {
            const parent = parents.get(session.parent);
            session.grouped = !!parent;
            if (parent) {
                parent.children.push(session);
                parent.dismissed = false;
            }
        }
        for (const parent of parents.values()) {
            parent.children.sort((a, b) => a.sequence - b.sequence);
            if (parent.children.length && parent.state === 'finished')
                parent.messageUntil = 0;
        }
        const finished = finishing.filter(session => !session.children.length);
        for (const session of finished)
            this._change(session, 'finished', '', now);
        return finished;
    }

    has(session) {
        return this._sessions.get(session.key) === session;
    }

    get locked() {
        return this._lockSequence !== null;
    }

    setLocked(locked, now) {
        if (locked === this.locked)
            return false;
        if (locked) {
            this._lockSequence = this._sequence;
        } else {
            for (const session of this._sessions.values()) {
                if (session.sequence > this._lockSequence && !(session.state === 'finished' && session.children.length))
                    session.messageUntil = now + CHIP_MESSAGE_MS;
            }
            this._lockSequence = null;
        }
        return true;
    }

    apply(report, now) {
        const key = `${report.agent}:${report.session}`;
        const previous = this._sessions.get(key);
        const sameProcess = previous && previous.pid === report.pid && previous.start === report.start;
        if (report.event === 'SessionEnd') {
            if (sameProcess) {
                this._sessions.delete(key);
                const [session] = this._syncGroups(now);
                if (session)
                    return {session, needsSound: false, doneSound: true};
            }
            return null;
        }
        if (report.parent && report.event !== 'UserPromptSubmit')
            return null;
        // Background hooks can overtake each other: a prompt must not undo the Stop that followed it.
        if (sameProcess && report.at < previous.at)
            return null;
        if (report.event === 'PostToolUse' && (!sameProcess || previous.state !== 'waiting'))
            return null;
        if (report.event === 'Notification' && sameProcess && previous.permissionAt !== null &&
            now - previous.permissionAt <= PERMISSION_NOTIFICATION_MS)
            return null;

        const state = statusFor(report);
        if (!previous && this._sessions.size === SESSION_LIMIT) {
            const oldest = this.items.filter(item => ['idle', 'finished'].includes(sessionState(item)))
                .sort((a, b) => a.sequence - b.sequence)[0];
            if (!oldest)
                return null;
            this._sessions.delete(oldest.key);
        }

        const session = sameProcess ? previous : {key, agent: report.agent, pid: report.pid,
            start: report.start, parent: report.parent, worktrees: [], title: null, tabTitle: '', permissionAt: null,
            children: [], expanded: false};
        if (report.event === 'PermissionRequest')
            session.permissionAt = now;
        if (report.event === 'Stop')
            session.worktrees = report.worktrees;
        const detail = report.event === 'StopFailure' ? 'error' :
            report.event === 'Stop' ? ({waiting: 'question', working: 'background', idle: 'worktrees'}[state] || '') : '';
        const changed = session.state !== state || session.detail !== detail ||
            report.event === 'PermissionRequest' || report.event === 'Notification' ||
            (detail === 'question' && report.at > previous.at);
        if (changed)
            this._change(session, state, detail, now);
        if (report.event === 'UserPromptSubmit')
            session.dismissed = false;
        session.cwd = report.cwd;
        session.ancestors = report.ancestors;
        session.at = report.at;
        if (!session.parent)
            session.title = report.title || session.title;
        this._sessions.set(key, session);
        if (!sameProcess)
            this._syncGroups(now);
        return {session, needsSound: changed && state === 'waiting', doneSound: changed && sessionState(session) === 'finished'};
    }

    _change(session, state, detail, now) {
        Object.assign(session, {state, detail, changedAt: now, sequence: ++this._sequence, seen: false,
            dismissed: false, messageUntil: state === 'finished' && session.children.length ? 0 : now + CHIP_MESSAGE_MS});
    }

    // The report that should have ended this state never came.
    settle(session, [state, detail], now) {
        this._change(session, state, detail, now);
    }

    prune(alive, now) {
        const size = this._sessions.size;
        for (const session of this._sessions.values()) {
            if (!alive(session))
                this._sessions.delete(session.key);
        }
        return size !== this._sessions.size ? this._syncGroups(now) : [];
    }

    pruneWorktrees(exists, now) {
        for (const session of this._sessions.values()) {
            const idle = session.state === 'idle' && session.detail === 'worktrees';
            if (!idle && !(session.state === 'working' && session.detail === 'background'))
                continue;
            session.worktrees = session.worktrees.filter(path => exists(path));
            if (idle && !session.worktrees.length)
                this._change(session, 'finished', '', now);
        }
    }

    seeFinished() {
        for (const session of this._sessions.values()) {
            if (sessionState(session) === 'finished')
                session.seen = true;
        }
    }

    clearFinished(now) {
        this.prune(session => sessionState(session) !== 'finished', now);
    }
}

export function sessionState(session) {
    const {state, children} = session;
    return children.length && (state === 'idle' || state === 'finished') ? 'working' : state;
}

export function sessionTitle(session) {
    const tabTitle = oneLine(session.tabTitle).replace(/^(?:[\p{S}\p{Mark}\u200d]+\s+)+/u, '');
    return session.title || tabTitle || session.cwd.split('/').filter(Boolean).at(-1) || '/';
}

export function sessionTime(session, now) {
    const minutes = Math.floor((now - session.changedAt) / 60000);
    if (minutes < 1)
        return 'Just now';
    const finished = sessionState(session) === 'finished';
    if (minutes < 60)
        return finished ? `${minutes} min ago` : `${minutes} min`;
    const hours = Math.floor(minutes / 60);
    return finished ? `${hours} hr ago` : `${hours} hr`;
}

export function sessionStatus(session) {
    const state = sessionState(session);
    const {children} = session;
    if (state === 'working' && children.length)
        return children.length === 1 ? `Working with ${AGENT_NAMES[children[0].agent]}` : `Working with ${children.length} agents`;
    if (state === 'idle' && session.detail === 'worktrees') {
        const count = session.worktrees.length;
        return count === 1 ? '1 worktree still open' : `${count} worktrees still open`;
    }
    return {
        working: session.detail === 'background' ? 'Working in the background' : 'Working',
        waiting: {error: 'Stopped with an error', question: 'Asked you a question'}[session.detail] ?? 'Needs you',
        finished: 'Finished',
        idle: 'Idle',
    }[state];
}

export function sessionPlace(session, desk) {
    const agent = AGENT_NAMES[session.agent];
    return desk ? `${agent}, ${desk}` : agent;
}

export function agentChip(sessions, now) {
    const waiting = sessions.filter(session => sessionState(session) === 'waiting');
    const finished = sessions.filter(session => sessionState(session) === 'finished' && !session.seen);
    const working = sessions.filter(session => sessionState(session) === 'working');
    // A finish has its six seconds, then gives way to the sessions still working.
    const announced = finished.find(session => now < session.messageUntil);
    const newest = waiting[0] || announced || working[0] || finished[0];
    if (!newest)
        return null;

    const {agent, messageUntil} = newest;
    const state = sessionState(newest);
    const count = {waiting: waiting.length, finished: finished.length, working: working.length}[state];
    const shortName = agent === 'claude' ? 'Claude' : AGENT_NAMES[agent];
    const deadline = state !== 'working' && now < messageUntil ? messageUntil : 0;
    let label = count > 1 && state !== 'finished' ? `${count}` : '';
    if (deadline && state === 'waiting')
        label = count === 1 ? `${shortName} needs you` : `${count} agents need you`;
    if (deadline && state === 'finished')
        label = count === 1 ? `${shortName} finished` : `${count} agents finished`;

    const parts = [
        waiting.length ? waiting.length === 1 ? '1 needs you' : `${waiting.length} need you` : '',
        working.length ? `${working.length} working` : '',
        finished.length ? `${finished.length} finished` : '',
    ].filter(Boolean);
    return {state, agent, label, deadline, accessibleName: `Agents: ${parts.join(', ')}`};
}
