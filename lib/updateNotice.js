const COMMIT = / (?:[a-f0-9]{40}|[a-f0-9]{64})$/;

export function updateNotice(lastBuild, runningBuild, setupStage) {
    if (runningBuild === '' || runningBuild === lastBuild)
        return {notify: false, remember: false};
    // The Public Beta rename also counts as a same-name quiet fix (spec 122 Revs 8 and 10).
    const lastVersion = lastBuild.replace(COMMIT, '');
    const runningVersion = runningBuild.replace(COMMIT, '');
    const sameVersion = lastVersion === runningVersion ||
        (lastVersion === 'Public Beta 1' && runningVersion === 'Public Beta');
    if (lastVersion !== lastBuild && sameVersion && !lastVersion.startsWith('nightly-'))
        return {notify: false, remember: true};
    return {notify: lastBuild !== '' || setupStage === 'finished', remember: true};
}

export function updateNoticeBody(lastBuild, runningVersion, runningCommit, releases) {
    const lastVersion = lastBuild.replace(COMMIT, '');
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
