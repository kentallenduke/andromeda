export function updateNotice(lastVersion, runningVersion, setupStage) {
    if (runningVersion === '' || runningVersion === lastVersion)
        return {notify: false, remember: false};
    return {notify: lastVersion !== '' || setupStage === 'finished', remember: true};
}

export function updateNoticeBody(runningVersion, releases) {
    const release = releases.find(({version}) => version === runningVersion);
    if (!release)
        return `Now on ${runningVersion}`;

    const [first] = release.items;
    const remaining = release.items.length - 1;
    const more = remaining > 0 ? `, and ${remaining} more` : '';
    return `${runningVersion} · ${first.title}${more}`;
}
