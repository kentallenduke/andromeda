import {DESK_MODEL_WINDOW_LIMIT, MODEL_DESK_NAME_LIMIT} from './deskModel.js';

export const MAX_DESKS = 14;
const MAX_GROUPS = 8;

function uniqueName(raw, used) {
    let base = raw.replace(/[\p{Cc}\p{Cf}\p{Cs}]/gu, ' ').trim().replace(/\s+/gu, ' ') || 'Group';
    if (/^Desk(top)? \d+$/i.test(base))
        base = `Group ${base}`;
    const characters = [...base];
    for (let number = 1; ; number++) {
        const suffix = number === 1 ? '' : ` ${number}`;
        const name = `${characters.slice(0, MODEL_DESK_NAME_LIMIT - suffix.length).join('').trimEnd()}${suffix}`;
        if (!/^Desk(top)? \d+$/i.test(name) && !used.has(name.toLowerCase())) {
            used.add(name.toLowerCase());
            return name;
        }
    }
}

function linkedWindows(pairs) {
    const linked = new Map();
    for (const [left, right] of pairs) {
        const component = new Set([...(linked.get(left) ?? [left]), ...(linked.get(right) ?? [right])]);
        for (const window of component)
            linked.set(window, component);
    }
    return linked;
}

// Assign at most eight groups to distinct desks. Maximize the number of windows
// kept in place, then prefer the matches that preserve a user's name.
function matchDesks(groups, desks, windows) {
    const size = Math.max(desks.length, groups.length);
    const weights = groups.map(group => {
        const counts = Array(size).fill(0);
        for (const id of group.windows)
            counts[windows.get(id).desk]++;
        return counts.map((count, index) => count * (MAX_GROUPS * 2 + 1) +
            (desks[index]?.custom ? 2 * Number(count > 0) : 1));
    });
    let best = new Map([[0, {score: 0, desks: []}]]);
    for (let desk = 0; desk < size; desk++) {
        const next = new Map(best);
        for (const [used, assignment] of best) {
            for (const [group, scores] of weights.entries()) {
                const bit = 1 << group;
                if (used & bit)
                    continue;
                const mask = used | bit;
                const score = assignment.score + scores[desk];
                if (!next.has(mask) || score > next.get(mask).score) {
                    const matching = assignment.desks.slice();
                    matching[group] = desk;
                    next.set(mask, {score, desks: matching});
                }
            }
        }
        best = next;
    }
    return best.get((1 << groups.length) - 1).desks;
}

export function planTidyDesks(desks, windows, pairs, groups) {
    const byId = new Map(windows.map(window => [window.id, window]));
    const eligible = new Set(windows.slice(0, DESK_MODEL_WINDOW_LIMIT).filter(window => !window.pinned).map(window => window.id));
    const mentioned = new Map();
    groups.forEach(({windows: ids}, index) => {
        for (const id of ids) {
            if (eligible.has(id) && !mentioned.has(id))
                mentioned.set(id, index);
        }
    });
    const linked = linkedWindows(pairs);
    const repaired = groups.map(({name}) => ({name, windows: []}));
    for (const [id, group] of mentioned) {
        const component = linked.get(id);
        // A missing or ineligible member stays on its desk, so keep its whole pair.
        if (!component) {
            repaired[group].windows.push(id);
        } else if ([...component].every(member => mentioned.has(member))) {
            const first = Math.min(...[...component].map(member => mentioned.get(member)));
            repaired[first].windows.push(id);
        }
    }
    const accepted = repaired.filter(group => group.windows.length).slice(0, MAX_GROUPS);
    const matches = matchDesks(accepted, desks, byId);
    const rows = desks.map(({name}) => ({name, rename: false, windows: []}));
    const used = new Set(desks.map(({name}) => name.toLowerCase()));
    const destinations = new Map();
    accepted.forEach((group, index) => {
        const desk = matches[index];
        const preserve = desks[desk]?.custom && group.windows.some(id => byId.get(id).desk === desk);
        // Keep the desk's current name if the model independently chose it.
        if (!preserve && group.name.trim().toLowerCase() !== desks[desk]?.name.toLowerCase()) {
            const name = uniqueName(group.name, used);
            rows[desk] = {name, rename: true, windows: []};
        }
        for (const id of group.windows)
            destinations.set(id, desk);
    });
    const moves = [];
    for (const {id, desk: from} of windows) {
        const to = destinations.get(id) ?? from;
        rows[to].windows.push(id);
        if (from !== to)
            moves.push({id, from, to});
    }
    return {rows, moves, changed: moves.length > 0 || rows.some(row => row.rename)};
}

export function planTidyUndo({moves, names, created}, liveWindows, liveDesks, pairs, followers) {
    const targets = new Map(moves.filter(({id, from}) => liveWindows.has(id) && liveDesks.has(from))
        .map(({id, from}) => [id, from]));
    const linked = linkedWindows(pairs);
    for (const [id, target] of targets) {
        const component = linked.get(id);
        if (component && [...component].some(member => liveWindows.has(member) &&
            (targets.get(member) ?? liveWindows.get(member)) !== target)) {
            for (const member of component)
                targets.delete(member);
        }
    }
    const occupied = new Set([...liveWindows].map(([id, desk]) => targets.get(followers.get(id) ?? id) ?? desk));
    return {
        moves: [...targets].filter(([id, desk]) => liveWindows.get(id) !== desk),
        names: names.filter(({desk}) => liveDesks.has(desk)),
        remove: created.filter(desk => liveDesks.has(desk) && !occupied.has(desk)).reverse(),
    };
}
