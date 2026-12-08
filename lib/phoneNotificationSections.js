import GLib from 'gi://GLib';

export const HIDDEN_PHONE_CODE_BODY = 'Code hidden by your phone. Open it on your phone.';

const MAX_BODY_LENGTH = 850;
const MAX_LINK_LENGTH = 2048;
const LINK_CLOSERS = {'(': ')', '[': ']', '{': '}'};
const bodySegmenter = new Intl.Segmenter();

export function isHiddenPhoneNotification(body) {
    return body?.trim().toLowerCase() === 'sensitive notification content hidden';
}

export function phoneNotificationApp(category) {
    const prefix = 'x-andromeda-phone-app:';
    return typeof category === 'string' && category.startsWith(prefix) ? category.slice(prefix.length).trim() : '';
}

export function foldPhoneNotificationBody(body) {
    // Invisible email preheader padding can wrap into blank lines.
    return (body ?? '')
        .replace(/[\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180e\u200b\u200e\u200f\u2060-\u2064\u3164\ufeff\uffa0]/gu, '')
        .replace(/[\s\u200c\u200d]+/gu, (run, offset, text) => {
            if (offset === 0 || offset + run.length === text.length)
                return '';
            return /\s/u.test(run) ? ' ' : run;
        });
}

function matchedLinkClosers(candidate) {
    const depth = {')': 0, ']': 0, '}': 0};
    const matched = new Set();
    for (let i = 0; i < candidate.length; i++) {
        const char = candidate[i];
        const closer = LINK_CLOSERS[char];
        if (closer) {
            depth[closer]++;
        } else if (depth[char]) {
            depth[char]--;
            matched.add(i);
        }
    }
    return matched;
}

function trimPhoneLink(candidate) {
    let matched;
    let end = candidate.length;
    while (end) {
        const char = candidate[end - 1];
        // Preserve a truncation marker even when it is followed by punctuation.
        if (char === '…' || char === '.' && candidate.slice(end - 3, end) === '...')
            return null;
        if (!/[.,;:!?'"’”]/u.test(char)) {
            if (!')]}'.includes(char))
                break;
            matched ??= matchedLinkClosers(candidate);
            if (matched.has(end - 1))
                break;
        }
        end--;
    }
    return candidate.slice(0, end);
}

export function findPhoneNotificationLink(title, body) {
    const text = `${foldPhoneNotificationBody(title)}\n${foldPhoneNotificationBody(body)}`;
    let link = null;
    for (const [, candidate] of text.matchAll(/(?:^|[\s<>"([{‘“'])((?:https?:\/\/|www\.)[^\s<>"“”‘’]+)/giu)) {
        const trimmed = trimPhoneLink(candidate);
        if (!trimmed)
            continue;
        const uri = /^www\./i.test(trimmed) ? `https://${trimmed}` : trimmed;
        if (uri.length > MAX_LINK_LENGTH || uri === link?.uri)
            continue;
        try {
            const parsed = GLib.Uri.parse(uri, GLib.UriFlags.NONE);
            const scheme = parsed.get_scheme();
            const hostname = parsed.get_host();
            if ((scheme !== 'http' && scheme !== 'https') || !hostname?.includes('.') || parsed.get_userinfo() !== null)
                continue;
            const host = GLib.hostname_to_ascii(hostname.toLowerCase());
            if (!host)
                continue;
            if (link)
                return null;
            link = {uri, host: host.replace(/^www\./, '')};
        } catch {
            // A malformed candidate is ignored.
        }
    }
    return link;
}

export function formatPhoneNotificationBody(body) {
    const folded = foldPhoneNotificationBody(body);
    // Match Message._limitString in GNOME Shell 51's js/ui/messageList.js.
    if (folded.length <= MAX_BODY_LENGTH)
        return folded;
    let graphemes = 0;
    for (const {index} of bodySegmenter.segment(folded)) {
        if (graphemes === MAX_BODY_LENGTH)
            return folded.slice(0, index);
        graphemes++;
    }
    return folded;
}

export function phoneNotificationStack(cards, expanded = false) {
    return {visible: expanded ? [...cards] : cards.slice(0, 1),
        plates: expanded ? 0 : Math.min(2, Math.max(0, cards.length - 1))};
}

// Descriptions use the deviceId/remoteId already supplied by PhoneNotifications.
// Preserve the computer's stock order; phone cards and sections use newest first.
export function splitPhoneNotifications(descriptions, devices) {
    const paired = new Map(devices.filter(device => device.paired).map(device => [device.id, device]));
    const computer = [];
    const sections = new Map();
    for (const description of descriptions) {
        const device = description.isPhoneSource && description.remoteId && description.remoteId !== 'pair-request'
            ? paired.get(description.deviceId) : null;
        if (!device) {
            computer.push(description);
            continue;
        }
        if (!sections.has(device.id))
            sections.set(device.id, {device, notifications: []});
        sections.get(device.id).notifications.push(description);
    }
    const newestFirst = (a, b) => b.timestamp - a.timestamp;
    const phones = [...sections.values()];
    for (const section of phones)
        section.notifications.sort(newestFirst);
    phones.sort((a, b) => newestFirst(a.notifications[0], b.notifications[0]));
    return {computer, phones};
}
