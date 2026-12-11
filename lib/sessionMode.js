export function isUserSession(sessionMode) {
    return sessionMode.currentMode === 'user' || sessionMode.parentMode === 'user';
}

export function normalizeSessionMode(sessionMode) {
    return isUserSession(sessionMode) ? 'user' : sessionMode.currentMode;
}
