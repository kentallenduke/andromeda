const COMMIT = / (?:[a-f0-9]{40}|[a-f0-9]{64})$/;

export function updateNotice(lastBuild, runningBuild, setupStage, lastRelease, runningRelease) {
    if (runningBuild === '' || (runningBuild === lastBuild && runningRelease === lastRelease))
        return {notify: false, remember: false, featureUpdate: false};
    // The Public Beta rename follows the same release number rule (spec 122 Rev 11).
    const lastVersion = lastBuild.replace(COMMIT, '');
    const runningVersion = runningBuild.replace(COMMIT, '');
    const sameVersion = lastVersion === runningVersion ||
        (lastVersion === 'Public Beta 1' && runningVersion === 'Public Beta');
    if (sameVersion && !runningVersion.startsWith('nightly-')) {
        const featureUpdate = runningRelease > lastRelease;
        return {notify: featureUpdate, remember: true, featureUpdate};
    }
    const notify = runningBuild !== lastBuild && (lastBuild !== '' || setupStage === 'finished');
    return {notify, remember: true, featureUpdate: false};
}

export function updateNoticeBody(lastBuild, runningVersion, runningCommit, releases, featureUpdate = false) {
    const lastVersion = lastBuild.replace(COMMIT, '');
    if (!featureUpdate && runningCommit && lastVersion === runningVersion)
        return `${runningVersion} · ${runningCommit.slice(0, 9)}`;

    const release = releases.find(({version}) => version === runningVersion);
    if (!release)
        return `Now on ${runningVersion}`;

    const [first] = release.items;
    const remaining = release.items.length - 1;
    return remaining > 0 ? `${runningVersion} · ${first.title}, and ${remaining} more` :
        `${runningVersion} · ${first.title}`;
}
