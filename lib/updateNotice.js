export function updateNotice(lastBuild, runningBuild, setupStage) {
    if (runningBuild === '' || runningBuild === lastBuild)
        return {notify: false, remember: false};
    return {notify: lastBuild !== '' || setupStage === 'finished', remember: true};
}

export function updateNoticeBody(lastBuild, runningVersion, runningCommit, releases) {
    const lastVersion = lastBuild.replace(/ (?:[a-f0-9]{40}|[a-f0-9]{64})$/, '');
    if (runningCommit && lastVersion === runningVersion)
        return `${runningVersion} · ${runningCommit.slice(0, 9)}`;

    const release = releases.find(({version}) => version === runningVersion);
    if (!release)
        return `Now on ${runningVersion}`;

    const [first] = release.items;
    const remaining = release.items.length - 1;
    return remaining > 0 ? `${runningVersion} · ${first.title}, and ${remaining} more` :
        `${runningVersion} · ${first.title}`;
}
