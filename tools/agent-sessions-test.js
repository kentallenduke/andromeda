import {AgentSessions, SESSION_LIMIT, agentChip, claudeSettled, parseAgentReport, processStart, sessionPlace,
    sessionState, sessionStatus, sessionTime, sessionTitle} from '../lib/agentSessions.js';

function equal(actual, expected, message) {
    if (JSON.stringify(actual) !== JSON.stringify(expected))
        throw new Error(`${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

const fixture = {v: 1, agent: 'claude', event: 'SessionStart', session: 'first', cwd: '/home/me/andromeda',
    title: null, background: false, pid: 123, start: 456789, ancestors: [100, 50], at: 500000};
const parse = values => parseAgentReport(JSON.stringify({...fixture, ...values}));
const worktrees = ['/tmp/first worktree', '/tmp/second worktree'];
equal(parse({}), {
    agent: 'claude', event: 'SessionStart', session: 'first', cwd: '/home/me/andromeda',
    title: null, background: false, question: false, pid: 123, start: 456789, ancestors: [100, 50], at: 500000,
    parent: 0, worktrees: [],
}, 'wire format');
equal([parse({question: true}).question, parse({question: 'true'}), parse({question: null})], [true, null, null], 'question flag');
const longest = '/' + '😀'.repeat(198) + ' ';
const eight = [longest, ...Array.from({length: 7}, (_, index) => `/tmp/tree-${index}`)];
const newFields = parse({parent: 100, worktrees: eight});
equal([newFields.parent, newFields.worktrees], [100, eight], 'parent pid and eight worktree paths preserved verbatim');
for (const parent of [-1, 1.5, 2 ** 53, '1', true, null, []])
    equal(parse({parent}), null, 'invalid parent');
for (const invalid of [0, 1, '/tmp', true, null, {}, [...eight, '/ninth'], [null], [1], [''], ['relative'],
    [longest + 'x'], ['/first\nsecond'], ['/first\rsecond'], ['/first\u2028second'], ['/nul\0'], ['/\ud800']])
    equal(parse({worktrees: invalid}), null, `invalid worktree list ${JSON.stringify(invalid)}`);
for (const bad of [
    '', '{', 'null', '[]', '9', ' '.repeat(8193), JSON.stringify({v: 1}),
    ...[
        {v: '1'}, {agent: 'gemini'}, {agent: '__proto__'}, {agent: {toString: null}},
        {event: 'Other'}, {event: ['SessionStart']}, {session: 4}, {session: ' \r\n '}, {cwd: 'relative'},
        {title: {}}, {background: 1}, {pid: -1}, {pid: 1.5}, {start: '456789'}, {start: -1},
        {start: 2 ** 53}, {at: -1}, {at: '5'}, {at: undefined}, {ancestors: null}, {ancestors: ['100']}, {ancestors: [0]},
        {cwd: '/' + 'é'.repeat(4100)},
    ].map(values => JSON.stringify({...fixture, ...values})),
])
    equal(parseAgentReport(bad), null, 'reject hostile or malformed report');
const clean = parse({title: ' ﷽\n<file>\0\u202e\u2028\ud800 ', cwd: '/' + '😀'.repeat(202), messages: ['private']});
equal(clean.title, '﷽ <file>', 'controls and lone surrogate are removed and markup stays literal');
equal(Array.from(clean.cwd).length, 200, 'clip at a Unicode character boundary');
equal(Object.hasOwn(clean, 'messages'), false, 'extra fields are discarded');

{
    const agy = new AgentSessions();
    const {session: started} = agy.apply(parse({agent: 'agy'}), 1);
    equal([started.key, started.state, sessionPlace(started)], ['agy:first', 'idle', 'Antigravity'], 'Antigravity report and name');
    agy.apply(parse({agent: 'agy', event: 'UserPromptSubmit', at: 500001}), 2);
    equal(agentChip(agy.ordered(), 2).agent, 'agy', 'working Antigravity chip');
    agy.apply(parse({agent: 'agy', event: 'Stop', question: true, at: 500002}), 3);
    equal(agentChip(agy.ordered(), 3).label, 'Antigravity needs you', 'Antigravity question label');
    agy.apply(parse({agent: 'agy', event: 'Stop', at: 500003}), 4);
    equal(agentChip(agy.ordered(), 4).label, 'Antigravity finished', 'Antigravity finish label');
}

for (const agent of ['codex', 'agy']) {
    const children = new AgentSessions();
    const childEvent = (event, extra) => children.apply(parse({agent, event, parent: 100, ...extra}), 1);
    equal([childEvent('SessionStart'), childEvent('Stop'), children.items], [null, null, []], 'child waits for a prompt');
    const {session: child, needsSound, doneSound} = childEvent('UserPromptSubmit', {title: 'Ignored for a child'});
    equal([child.state, child.parent, sessionTitle(child), needsSound, doneSound],
        ['working', 100, 'andromeda', false, false], 'child works under its folder name');
    const snapshot = JSON.stringify(child);
    for (const event of ['SessionStart', 'Stop', 'StopFailure', 'Interrupt', 'PermissionRequest', 'Notification', 'PostToolUse']) {
        equal(childEvent(event, {at: 500010, question: true, background: true, worktrees}), null, `child ignores ${event}`);
        equal(JSON.stringify(child), snapshot, `child ${event} leaves the session alone`);
    }
    equal(agentChip(children.ordered(), 1).state, 'working', 'child still counts as working after Stop');
    childEvent('SessionEnd');
    equal(children.items, [], 'child leaves on SessionEnd');
}

{
    const groups = new AgentSessions();
    let time = 0;
    const apply = (event, values) => groups.apply(parse({event, ...values}), ++time);
    const {session: parent} = apply('Stop', {worktrees});
    const otherFields = {agent: 'agy', session: 'other', pid: 124, parent: 999};
    const codexFields = {agent: 'codex', pid: 125, parent: parent.pid};
    const agyFields = {agent: 'agy', pid: 126, parent: parent.pid};
    const {session: other} = apply('UserPromptSubmit', otherFields);
    equal([parent.expanded, parent.children, other.children], [false, [], []], 'cards start closed and the unknown parent leaves a card');
    parent.dismissed = true;
    const {session: codex} = apply('UserPromptSubmit', codexFields);
    equal([parent.dismissed, parent.state, sessionState(parent), sessionStatus(parent)],
        [false, 'idle', 'working', 'Working with Codex'], 'a child brings a dismissed idle card back as working');
    const {session: agy} = apply('UserPromptSubmit', agyFields);
    equal(groups.ordered().map(session => session.key), [other.key, parent.key], 'the card keeps Claude’s recency, and the unknown parent gets a card');
    equal(parent.children.map(session => session.key), [codex.key, agy.key], 'child runs are oldest first');
    for (const [event, fields, raw, state, status, accessibleName] of [
        ['Interrupt', {}, 'idle', 'working', 'Working with 2 agents', 'Agents: 2 working'],
        ['Stop', {}, 'finished', 'working', 'Working with 2 agents', 'Agents: 2 working'],
        ['Stop', {background: true}, 'working', 'working', 'Working with 2 agents', 'Agents: 2 working'],
        ['Stop', {question: true}, 'waiting', 'waiting', 'Asked you a question', 'Agents: 1 needs you, 1 working'],
    ]) {
        apply(event, fields);
        const chip = agentChip(groups.ordered(), time);
        equal([parent.state, sessionState(parent), sessionStatus(parent), chip.state, chip.agent, chip.accessibleName],
            [raw, state, status, state, 'claude', accessibleName], `${raw} Claude counts as one card with its own tint`);
    }
    parent.expanded = true;
    equal([apply('Stop').doneSound, parent.messageUntil], [false, 0], 'a Stop with runs defers the sound and words');
    const {session: finished} = apply('Stop', {session: 'finished', pid: 127});
    groups.clearFinished(time);
    equal([groups.has(parent), groups.has(finished)], [true, false], 'clear finished keeps a finished Claude with a working run');
    equal(sessionTime(parent, parent.changedAt + 60000), '1 min', 'a working card uses working time');
    equal(apply('SessionEnd', codexFields), null, 'ending one of two runs announces nothing');
    equal(sessionStatus(parent), 'Working with Antigravity', 'ending one run leaves the other in the group');
    time += 6000;
    const ended = apply('SessionEnd', agyFields);
    equal([ended.session.key, ended.doneSound, parent.changedAt, parent.messageUntil, agentChip(groups.ordered(), time).label],
        [parent.key, true, time, time + 6000, 'Claude finished'], 'the last SessionEnd announces a fresh finish');
    equal(agentChip(groups.ordered(), time + 6000).label, '', 'the finish words last six seconds from the last run');
    equal([parent.expanded, parent.children, sessionStatus(parent)], [true, [], 'Finished'], 'ending the last run remembers expansion');
    apply('UserPromptSubmit', agyFields);
    equal([parent.expanded, parent.children.length], [true, 1], 'a new run takes the remembered expansion');
    groups.prune(session => session !== parent, time);
    equal(groups.ordered().map(session => session.key), [agy.key, other.key], 'a run gets its own card when its Claude disappears');
}

for (const [event, fields, seen, announces] of [
    ['Stop', {}, false, true],
    ['Stop', {}, true, false],
    ['Interrupt', {}, false, false],
    ['Stop', {question: true}, false, false],
    ['UserPromptSubmit', {}, false, false],
]) {
    const groups = new AgentSessions();
    const {session: parent} = groups.apply(parse({}), 0);
    groups.apply(parse({event: 'UserPromptSubmit', agent: 'agy', pid: 124, parent: parent.pid}), 1);
    groups.apply(parse({event, ...fields}), 2);
    parent.seen = seen;
    const {changedAt} = parent;
    const finished = groups.prune(session => session === parent, 7000);
    equal([finished.map(session => session.key), parent.changedAt, parent.seen, parent.children.length],
        [announces ? [parent.key] : [], announces ? 7000 : changedAt, seen, 0], `pruning the last run after ${event}, seen=${seen}`);
}

{
    const trees = new AgentSessions();
    const apply = (event, fields) => trees.apply(parse({event, ...fields}), 1);
    const gone = () => false;
    const {session: tree} = apply('SessionStart', {worktrees});
    equal(tree.worktrees, [], 'worktree paths start empty');
    const {needsSound, doneSound} = apply('Stop', {worktrees: worktrees.slice(0, 1)});
    equal([tree.state, tree.detail, sessionStatus(tree), needsSound, doneSound, agentChip(trees.ordered(), 1)],
        ['idle', 'worktrees', '1 worktree still open', false, false, null], 'open worktrees keep the card idle and quiet');
    apply('Stop', {worktrees});
    equal(sessionStatus(tree), '2 worktrees still open', 'a later Stop updates the count');
    apply('UserPromptSubmit');
    trees.pruneWorktrees(gone, 2);
    equal([tree.state, tree.worktrees], ['working', worktrees], 'a prompt preserves the paths while Claude works');
    apply('Stop', {worktrees, background: true, question: true});
    trees.pruneWorktrees(gone, 2);
    equal([tree.state, tree.detail, tree.worktrees], ['waiting', 'question', worktrees], 'a question takes priority');
    apply('Stop', {worktrees, background: true});
    trees.pruneWorktrees(gone, 2);
    equal([tree.state, tree.detail, tree.worktrees], ['working', 'background', []], 'background work continues after all worktrees are gone');
    equal(apply('Stop').doneSound, true, 'an ordinary Stop still sounds when it finishes the session');
    apply('Stop', {worktrees});
    trees.pruneWorktrees(path => path === worktrees[1], 2);
    equal([tree.worktrees, sessionStatus(tree), tree.changedAt], [[worktrees[1]], '1 worktree still open', 1],
        'losing one path updates the count and keeps the idle card');
    tree.dismissed = tree.seen = true;
    trees.pruneWorktrees(gone, 3);
    equal([tree.state, tree.detail, tree.worktrees, sessionStatus(tree), tree.changedAt, tree.seen, tree.dismissed,
        agentChip(trees.ordered(), 3).state], ['finished', '', [], 'Finished', 3, false, false, 'finished'],
        'losing the last path gives a fresh unseen finish');
    trees.seeFinished();
    trees.pruneWorktrees(gone, 4);
    equal([tree.changedAt, agentChip(trees.ordered(), 4)], [3, null], 'pruning again leaves the seen finish alone');
}

const stat = (state, start) => `123 (a tricky ) command) ${state} ${Array(18).fill(1).join(' ')} ${start} 22 23\n`;
equal(processStart(stat('S', 456789)), 456789, 'read field 22 after comm');
equal(processStart(stat('Z', 456789)), null, 'dead process');
equal(processStart(stat('S', 'bad')), null, 'malformed field');
equal(processStart('missing fields'), null, 'malformed stat');

const sessions = new AgentSessions();
let time = 0;
const send = (event, values) => sessions.apply(parse({event, ...values}), ++time);
const {session} = send('SessionStart');
equal(session.state, 'idle', 'start gives idle');
equal(agentChip(sessions.ordered(), time), null, 'idle is not counted');
equal(sessionTitle(session), 'andromeda', 'folder title fallback');
session.tabTitle = '✳️ [~/andromeda]';
equal(sessionTitle(session), '[~/andromeda]', 'leading decorations are removed');
send('UserPromptSubmit', {title: 'Tests'});
equal([session.state, sessionTitle(session)], ['working', 'Tests'], 'prompt and reported title');
equal(send('PostToolUse'), null, 'ordinary tool use keeps the current state');
equal(send('PermissionRequest').needsSound, true, 'first request plays sound');
session.seen = true;
equal(send('PermissionRequest').needsSound, true, 'another request in the same waiting state plays sound');
const {changedAt, sequence} = session;
equal([changedAt, session.seen], [time, false], 'another request renews the label and is unseen');
session.seen = true;
equal(sessions.apply(parse({event: 'Notification'}), changedAt + 5000), null, 'same-session notification within five seconds is ignored');
equal([session.changedAt, session.sequence, session.seen], [changedAt, sequence, true], 'paired notification leaves the request alone');
time = changedAt + 5000;
equal(send('Notification').needsSound, true, 'notification outside the window is a new request');
equal(agentChip(sessions.ordered(), time).label, 'Claude needs you', 'waiting label');
equal(agentChip(sessions.ordered(), time + 6000).label, '', 'waiting icon stays past six seconds');
send('PermissionRequest');
send('PostToolUse');
equal(session.state, 'working', 'tool use resumes a waiting session');
equal(send('Notification'), null, 'paired notification cannot send a resumed session back to waiting');
equal(send('Notification', {session: 'elsewhere'}).needsSound, true, 'notifications from another session are independent');
send('SessionEnd', {session: 'elsewhere'});
equal(send('Stop', {background: true}).doneSound, false, 'background work is not a finish');
equal([sessionStatus(session), sessionPlace(session, 'Desktop 2')], ['Working in the background', 'Claude Code, Desktop 2'], 'background status and place');
equal(send('Stop', {background: true, question: true}).needsSound, true, 'a question asks for attention, background work or not');
equal([session.state, sessionStatus(session)], ['waiting', 'Asked you a question'], 'question state and status');
equal(agentChip([session], time).label, 'Claude needs you', 'a question shows in the chip');
{
    const asking = new AgentSessions();
    const ask = at => asking.apply(parse({event: 'Stop', question: true, at}), at);
    const {session: asked} = ask(1);
    asked.seen = asked.dismissed = true;
    equal([ask(1).needsSound, asked.seen], [false, true], 'the same question twice is no news');
    equal([ask(2).needsSound, asked.seen, asked.dismissed], [true, false, false], 'the next question is news');
}
send('UserPromptSubmit');
equal(session.state, 'working', 'the answer resumes the session');
equal(send('StopFailure').needsSound, true, 'failure asks for attention');
equal([sessionStatus(session), sessionPlace(session)], ['Stopped with an error', 'Claude Code'], 'error status and place');
send('Interrupt');
equal(session.state, 'idle', 'interrupt returns to idle');
{
    const {needsSound, doneSound} = send('Stop');
    equal([session.state, needsSound, doneSound], ['finished', false, true], 'stop finishes and plays the done sound');
    equal(send('Stop').doneSound, false, 'a second stop is no news');
}
equal(sessionTime(session, session.changedAt + 59999), 'Just now', 'under a minute');
equal(sessionTime(session, session.changedAt + 180000), '3 min ago', 'finished minutes');
equal(sessionTime(session, session.changedAt + 7200000), '2 hr ago', 'finished hours');
equal(agentChip(sessions.ordered(), time).label, 'Claude finished', 'finish label');
sessions.seeFinished();
equal(agentChip(sessions.ordered(), time), null, 'seen finished session leaves the chip');
equal(sessions.has(session), true, 'seen finished row stays');
send('SessionEnd', {start: fixture.start - 1});
equal(sessions.has(session), true, 'stale SessionEnd cannot remove the current process');

// Background hooks overtake each other: the prompt of a fast turn arrives after its Stop.
equal(send('Stop', {session: 'fast', at: 600010}).session.state, 'finished', 'fast turn finishes');
equal(send('UserPromptSubmit', {session: 'fast', at: 600000}), null, 'a late prompt is ignored');
equal(send('UserPromptSubmit', {session: 'fast', at: 600020}).session.state, 'working', 'the next prompt counts');
send('SessionEnd', {session: 'fast', at: 600030});

const working = send('UserPromptSubmit', {agent: 'codex'}).session;
send('SessionStart', {session: 'idle'});
send('Stop', {session: 'older finish'});
send('Stop', {session: 'newer finish'});
send('PermissionRequest', {session: 'waiting'});
equal(sessions.ordered().map(row => row.key),
    ['claude:waiting', 'codex:first', 'claude:newer finish', 'claude:older finish', 'claude:first', 'claude:idle'], 'state order and recency');
equal(sessionTime(working, working.changedAt + 720000), '12 min', 'working minutes');
equal(agentChip(sessions.ordered(), time).accessibleName, 'Agents: 1 needs you, 1 working, 2 finished', 'chip priority and full state');
send('PermissionRequest', {agent: 'codex', session: 'other'});
equal(agentChip(sessions.ordered(), time).label, '2 agents need you', 'multiple waiting sessions');
equal(agentChip(sessions.ordered(), time + 6000).label, '2', 'waiting count after the label');
sessions.clearFinished(time);
equal(sessions.ordered().map(row => row.state), ['waiting', 'waiting', 'working', 'idle'], 'clear finished only');
send('SessionEnd', {agent: 'codex'});
equal(sessions.has(working), false, 'matching SessionEnd removes the row');
sessions.prune(row => row.state === 'idle', time);
equal(sessions.items.map(row => row.state), ['idle'], 'prune disappeared processes');

const replacement = send('UserPromptSubmit', {session: 'idle', start: fixture.start + 1}).session;
const restarted = send('UserPromptSubmit', {session: 'idle', start: fixture.start + 2}).session;
equal(sessions.has(replacement), false, 'process replacement invalidates actions from the old row');
equal(sessions.has(restarted), true, 'new process keeps the reused identity');
equal(agentChip(sessions.ordered(), time).agent, 'claude', 'chip takes the newest working agent');
send('UserPromptSubmit', {agent: 'codex'});
equal([agentChip(sessions.ordered(), time).agent, agentChip(sessions.ordered(), time).label],
    ['codex', '2'], 'newest working icon and total count');

const locked = new AgentSessions();
const old = locked.apply(parse({event: 'Stop', session: 'old'}), 100).session;
locked.setLocked(true, 100);
const finished = locked.apply(parse({event: 'Stop', agent: 'codex'}), 100).session;
locked.setLocked(true, 200);
locked.apply(parse({event: 'PermissionRequest', session: 'waiting'}), 300);
locked.setLocked(false, 20000);
equal(agentChip(locked.ordered(), 20000).label, 'Claude needs you', 'a request from lock gets words on unlock');
equal(locked.setLocked(false, 21000), false, 'another unlocked update does not renew the words');
equal(agentChip(locked.ordered(), 26000).label, '', 'request words expire after six seconds');
equal(agentChip(locked.ordered().slice(1), 23000).label, '2 agents finished', 'a finish from lock gets words on unlock');
equal(agentChip(locked.ordered().slice(1), 26000).label, '', 'finish words expire after six seconds');
equal([finished.changedAt, locked.ordered().slice(1).map(row => row.key)], [100, [finished.key, old.key]],
    'unlock preserves event time and order');
finished.seen = true;
equal(agentChip(locked.ordered().slice(1), 20000).label, '', 'unchanged finished session keeps only its icon');

// A finish is announced over the sessions still working, then they get the chip back.
const busy = new AgentSessions();
busy.apply(parse({event: 'Stop', session: 'unseen'}), 0);
busy.apply(parse({event: 'UserPromptSubmit', agent: 'codex'}), 1000);
const chipAt = at => {
    const chip = agentChip(busy.ordered(), at);
    return chip && [chip.state, chip.agent, chip.label, chip.deadline];
};
equal(chipAt(5999), ['finished', 'claude', 'Claude finished', 6000], 'a new finish is announced while another works');
equal(chipAt(6000), ['working', 'codex', '', 0], 'work takes the chip back after the words');
equal(agentChip(busy.ordered(), 6000).accessibleName, 'Agents: 1 working, 1 finished', 'the unseen finish stays in the full state');
busy.apply(parse({event: 'Stop', agent: 'codex'}), 7000);
equal(chipAt(13000), ['finished', 'codex', '', 0], 'the check stays once nothing works');
const failed = busy.apply(parse({event: 'PermissionRequest', session: 'asks'}), 14000).session;
equal(chipAt(30000), ['waiting', 'claude', '', 0], 'a waiting session comes first');

// A dismissed card comes back with news only.
failed.dismissed = true;
equal([busy.ordered().includes(failed), busy.has(failed), chipAt(30000)[0]], [false, true, 'finished'],
    'a dismissed card leaves the list and the chip, not the records');
busy.apply(parse({event: 'PostToolUse', session: 'asks'}), 31000);
equal([failed.state, busy.ordered().includes(failed)], ['working', true], 'a new state brings the card back');
failed.dismissed = true;
busy.apply(parse({event: 'UserPromptSubmit', session: 'asks'}), 32000);
equal(busy.ordered().includes(failed), true, 'a new prompt brings the card back');
busy.apply(parse({event: 'Stop', session: 'asks', background: true}), 33000);
failed.dismissed = true;
busy.apply(parse({event: 'Stop', session: 'asks', background: true}), 34000);
equal(busy.ordered().includes(failed), false, 'the same background state again is no news');

// Claude Code's own status ends a state whose last report was lost or is never sent.
const own = {pid: 123, sessionId: 'asks', procStart: '456789', status: 'idle', statusUpdatedAt: 100000};
const settled = (values, wall = 105000, time = 40000) => claudeSettled(JSON.stringify({...own, ...values}), failed, time, wall);
const broken = [{status: undefined}, {status: 'resting'}, {status: 'constructor'}, {pid: 124}, {procStart: '456790'}, {procStart: 456789},
    {sessionId: 'other'}, {statusUpdatedAt: undefined}, {statusUpdatedAt: null}, {statusUpdatedAt: '1'}];
equal(settled({}), ['finished', ''], 'idle for five seconds');
busy.apply(parse({event: 'Stop', session: 'asks', background: true, worktrees}), 35000);
equal(settled({}), ['idle', 'worktrees'], 'background work ends with worktrees open');
busy.pruneWorktrees(() => false, 35001);
equal(settled({}), ['finished', ''], 'background work settles directly to finished after the worktrees are gone');
busy.apply(parse({event: 'Stop', session: 'asks', background: true}), 36000);
for (const [values, wall] of [[{}, 104999], [{status: 'shell'}], [{status: 'busy'}], ...broken.map(values => [values])])
    equal(settled(values, wall), null, `keeps the background state: ${JSON.stringify(values)}`);
for (const json of ['', '{', 'null', '[]', '"idle"'])
    equal(claudeSettled(json, failed, 40000, 105000), null, 'unreadable status changes nothing');
busy.settle(failed, ['finished', ''], 40000);
equal([failed.state, failed.detail, failed.seen, busy.ordered()[0] === failed], ['finished', '', false, true], 'settled as a new finish');
equal(settled({}), null, 'a finished session stays finished');
// The request arrives 3 s before the wall time below.
busy.apply(parse({event: 'PermissionRequest', session: 'asks'}), 41000);
const answer = (values, at = 102000) => settled({statusUpdatedAt: at, ...values}, 105000, 44000);
equal(['waiting', 'busy', 'shell', 'idle'].map(status => answer({status})),
    [null, ['working', ''], ['working', 'background'], ['idle', '']], 'open, approved, over with a command running, canceled');
equal([answer({status: 'busy'}, 101999), answer({status: 'shell'}, 101999), answer({}, 101000), answer({}, 100999)],
    [null, null, ['idle', ''], null], 'a status from before the request is no answer, but a quick cancel can be');
for (const values of broken)
    equal(answer(values), null, `keeps the request: ${JSON.stringify(values)}`);
busy.settle(failed, ['idle', ''], 44000);
equal([failed.state, agentChip([failed], 44000)], ['idle', null], 'a canceled request leaves the chip');
busy.apply(parse({event: 'Stop', session: 'asks', question: true}), 41000);
equal(answer({}), null, 'a closing question waits for the next prompt');

const full = new AgentSessions();
for (let i = 0; i < SESSION_LIMIT; i++)
    full.apply(parse({session: `session${i}`, event: i % 2 === 0 ? 'UserPromptSubmit' : 'Stop'}), i);
full.apply(parse({session: 'overflow'}), SESSION_LIMIT);
equal(full.items.length, SESSION_LIMIT, 'session limit');
equal(full.items.some(row => row.key === 'claude:session0'), true, 'active session is retained');
equal(full.items.some(row => row.key === 'claude:session1'), false, 'oldest finished or idle session is evicted');
for (let i = 0; i < SESSION_LIMIT; i++)
    full.apply(parse({session: `active${i}`, event: 'PermissionRequest'}), SESSION_LIMIT + i + 1);
equal(full.items.every(row => row.state === 'working' || row.state === 'waiting'), true, 'active sessions replace idle records');
equal(full.apply(parse({session: 'beyond limit'}), 1000), null, 'a full set of active sessions is retained');

print('Agent sessions: wire format, process identity, grouped runs, worktrees, chip, dismissed cards, background check, ordering, bounds, titles and times PASS');
