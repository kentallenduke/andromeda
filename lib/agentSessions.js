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
const PERMISSION_NOTIFICATION_MS = 5000;
const SETTLED_MS = 5000;
const REPORT_DELAY_MS = 1000;
const positiveInteger = value => Number.isSafeInteger(value) && value > 0;

function oneLine(text) {
    return Array.from(text.replace(/[\p{Cc}\p{Bidi_Control}\p{Cs}\u2028\u2029]+/gu, ' ').trim())
        .slice(0, 200).join('');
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
        !Number.isSafeInteger(report.start) || report.start < 0 ||
        !Number.isSafeInteger(report.at) || report.at < 0 ||
        !Array.isArray(report.ancestors) || !report.ancestors.every(positiveInteger))
        return null;
    // A reporter from before Rev 7 doesn't send question.
    const {agent, event, background, question = false, pid, start, ancestors, at} = report;
    const session = oneLine(report.session);
    if (!session)
        return null;
    return {agent, event, session, cwd: oneLine(report.cwd), title: report.title === null ? null : oneLine(report.title),
        background, question, pid, start, ancestors, at};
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
    if (session.state === 'working' && session.detail === 'background')
        return status.status === 'idle' && age >= SETTLED_MS ? ['finished', ''] : null;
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

function statusFor({event, background, question}) {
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
        return background ? 'working' : 'finished';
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
        return this.items.filter(session => !session.dismissed).sort((a, b) => PRIORITY.indexOf(a.state) - PRIORITY.indexOf(b.state) || b.sequence - a.sequence);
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
                if (session.sequence > this._lockSequence)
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
            if (sameProcess)
                this._sessions.delete(key);
            return null;
        }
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
            const oldest = this.items.filter(item => item.state === 'idle' || item.state === 'finished')
                .sort((a, b) => a.sequence - b.sequence)[0];
            if (!oldest)
                return null;
            this._sessions.delete(oldest.key);
        }

        const session = sameProcess ? previous : {key, agent: report.agent, pid: report.pid,
            start: report.start, title: null, tabTitle: '', permissionAt: null};
        if (report.event === 'PermissionRequest')
            session.permissionAt = now;
        const detail = report.event === 'StopFailure' ? 'error' :
            state === 'waiting' && report.event === 'Stop' ? 'question' :
                report.event === 'Stop' && report.background ? 'background' : '';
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
        session.title = report.title || session.title;
        this._sessions.set(key, session);
        return {session, needsSound: changed && state === 'waiting', doneSound: changed && state === 'finished'};
    }

    _change(session, state, detail, now) {
        Object.assign(session, {state, detail, changedAt: now, sequence: ++this._sequence, seen: false,
            dismissed: false, messageUntil: now + CHIP_MESSAGE_MS});
    }

    // The report that should have ended this state never came.
    settle(session, [state, detail], now) {
        this._change(session, state, detail, now);
    }

    prune(alive) {
        for (const session of this._sessions.values()) {
            if (!alive(session))
                this._sessions.delete(session.key);
        }
    }

    seeFinished() {
        for (const session of this._sessions.values()) {
            if (session.state === 'finished')
                session.seen = true;
        }
    }

    clearFinished() {
        for (const session of this._sessions.values()) {
            if (session.state === 'finished')
                this._sessions.delete(session.key);
        }
    }
}

export function sessionTitle(session) {
    const tabTitle = oneLine(session.tabTitle).replace(/^(?:[\p{S}\p{Mark}\u200d]+\s+)+/u, '');
    return session.title || tabTitle || session.cwd.split('/').filter(Boolean).at(-1) || '/';
}

export function sessionTime(session, now) {
    const minutes = Math.floor((now - session.changedAt) / 60000);
    if (minutes < 1)
        return 'Just now';
    if (minutes < 60)
        return session.state === 'finished' ? `${minutes} min ago` : `${minutes} min`;
    const hours = Math.floor(minutes / 60);
    return session.state === 'finished' ? `${hours} hr ago` : `${hours} hr`;
}

export function sessionStatus(session) {
    return {
        working: session.detail === 'background' ? 'Working in the background' : 'Working',
        waiting: {error: 'Stopped with an error', question: 'Asked you a question'}[session.detail] ?? 'Needs you',
        finished: 'Finished',
        idle: 'Idle',
    }[session.state];
}

export function sessionPlace(session, desk) {
    const agent = AGENT_NAMES[session.agent];
    return desk ? `${agent}, ${desk}` : agent;
}

export function agentChip(sessions, now) {
    const waiting = sessions.filter(session => session.state === 'waiting');
    const finished = sessions.filter(session => session.state === 'finished' && !session.seen);
    const working = sessions.filter(session => session.state === 'working');
    // A finish has its six seconds, then gives way to the sessions still working.
    const announced = finished.find(session => now < session.messageUntil);
    const newest = waiting[0] || announced || working[0] || finished[0];
    if (!newest)
        return null;

    const {state, agent, messageUntil} = newest;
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
