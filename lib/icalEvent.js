export function* icalEventProperties(ical) {
    const components = [];
    for (const line of ical.replace(/\r?\n[ \t]/gu, '').split(/\r?\n/u)) {
        // A quoted parameter can contain a colon.
        const match = /^([\w-]+)(?:;(?:[^":]|"[^"]*")*)?:(.*)$/u.exec(line);
        if (!match)
            continue;
        const [, rawName, value] = match;
        const name = rawName.toUpperCase();
        if (name === 'BEGIN')
            components.push(value.toUpperCase());
        else if (name === 'END')
            components.pop();
        else if (!components.length || components.at(-1) === 'VEVENT')
            yield [name, value.replace(/\\([nN,;\\])/gu, (_match, char) => /n/iu.test(char) ? '\n' : char)];
    }
}
