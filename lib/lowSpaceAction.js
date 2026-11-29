export const VOLUME_TITLE = 'Low Disk Space on “%s”';
const QUOTES = [['“', '”'], ['"', '"'], ['«', '»'], ['„', '“'], ['„', '”'], ['「', '」'], ['『', '』']];

export function isLowSpaceWarning(sender, housekeepingOwner, actions, hints) {
    if (!housekeepingOwner || sender !== housekeepingOwner ||
        hints.category !== 'device' || hints.urgency !== 2 || hints.transient !== true ||
        hints['image-path'] !== 'drive-harddisk-symbolic')
        return false;

    // GSD always offers Ignore. Examine is only present when Disk Usage Analyzer is installed.
    const ids = actions.filter((_item, index) => index % 2 === 0);
    return ids.includes('ignore') && (!ids.includes('examine') || hints['desktop-entry'] === 'org.gnome.baobab');
}

export function lowSpaceMount(summary, body, mounts, localTitle = VOLUME_TITLE) {
    // GSD 51 formats g_unix_mount_guess_name() into the title and body. Match
    // the installed translation first, then handle a daemon using another locale.
    const includesName = (text, name) => QUOTES.some(([open, close]) => text.includes(open + name + close));
    const matches = new Set(mounts.filter(({name}) => name &&
        (localTitle.replace(/%(?:1\$)?s/, () => name) === summary ||
            (includesName(summary, name) && includesName(body, name)))).map(({path}) => path));
    return matches.size === 1 ? matches.values().next().value : '/';
}
