const SHA = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;

const isCommit = value => typeof value === 'string' && SHA.test(value);

export const DEV_ORIGIN_ERROR = "This checkout's origin isn't the Dev repository.";

export const PUBLISH_STEPS = [
    ['unit-tests', 'Unit tests'], ['lint', 'Lint'], ['push', 'Push'],
];

export function parsePublishStatus(output) {
    const status = JSON.parse(output);
    if (!status?.branch || typeof status.branch !== 'string' || !isCommit(status.head) ||
        typeof status.origin !== 'string' || status.upstream !== null && !isCommit(status.upstream) ||
        !Array.isArray(status.commits) || !status.commits.every(subject => typeof subject === 'string') ||
        typeof status.dirty !== 'boolean' || status.blocked !== null && typeof status.blocked !== 'string')
        throw new Error('Could not read the checkout status.');
    return status;
}

export function parsePublishLine(line) {
    const [type, id, status, value, branch, ...origin] = line.split('\t');
    if (type === 'step' && PUBLISH_STEPS.some(([step]) => step === id) &&
        ['active', 'complete', 'failed'].includes(status))
        return {type, id, status, count: value ?? ''};
    if (type === 'result' && id === 'published' && isCommit(value) && branch)
        return {type: id, old: isCommit(status) ? status : null, head: value, branch, origin: origin.join('\t')};
    if (type === 'result' && id === 'undone')
        return {type: id};
    return null;
}
