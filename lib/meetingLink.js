const PROPERTIES = ['X-GOOGLE-CONFERENCE', 'CONFERENCE', 'URL', 'LOCATION', 'DESCRIPTION'];

function acceptedLink(url) {
    const match = /^https:\/\/([a-z0-9.-]+)(\/[^?#]*)/iu.exec(url);
    if (!match || /[\\\p{Cc}]/u.test(url))
        return false;
    const host = match[1].toLowerCase(), path = match[2];
    if (!host.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/u.test(label)) ||
        /\/(?:\.|%2e){1,2}(?:\/|$)/iu.test(path))
        return false;
    const domain = name => host === name || host.endsWith(`.${name}`);
    if (host === 'meet.google.com')
        return /^\/[a-z0-9][a-z0-9-]*$/iu.test(path);
    if (domain('zoom.us') || domain('zoomgov.com'))
        return /^\/(?:j|my|w|s)\/[^/]/u.test(path);
    if (host === 'teams.microsoft.com' || host === 'teams.cloud.microsoft')
        return /^\/(?:l\/meetup-join|meet)\/[^/]/u.test(path);
    if (host === 'teams.live.com')
        return /^\/meet\/[^/]/u.test(path);
    return domain('webex.com') && (path === '/j.php' || /^\/(?:meet|join|wbxmjs|m)\/[^/]/u.test(path));
}

export function meetingLink(ical) {
    const values = new Map();
    const components = [];
    for (const line of ical.replace(/\r?\n[ \t]/gu, '').split(/\r?\n/u)) {
        // Parameter values may be quoted and contain a colon. Only the property value carries the link.
        const [, rawName, value] = /^([\w-]+)(?:;(?:[^":]|"[^"]*")*)?:(.*)$/u.exec(line) ?? [];
        const name = rawName?.toUpperCase();
        if (name === 'BEGIN')
            components.push(value.toUpperCase());
        else if (name === 'END')
            components.pop();
        else if (PROPERTIES.includes(name) && (!components.length || components.at(-1) === 'VEVENT')) {
            const text = value.replace(/\\([nN,;\\])/gu, (_match, char) => /n/iu.test(char) ? '\n' : char)
                .replace(/&amp;/giu, '&');
            for (const [candidate] of text.matchAll(/\bhttps:\/\/[^\s<>"']+/giu)) {
                const url = candidate.replace(/[.,;:!?)\]}]+$/u, '');
                if (acceptedLink(url)) {
                    if (!values.has(name))
                        values.set(name, url);
                    break;
                }
            }
        }
    }
    for (const name of PROPERTIES) {
        if (values.has(name))
            return values.get(name);
    }
    return null;
}
