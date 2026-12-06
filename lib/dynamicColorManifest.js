export const SHELL_SNAPSHOT_VERSION = 3;
export const EVENT_DOT_NAME = /^calendar-dot-[a-fA-F0-9]{6}\.svg$/;

export function parseShellManifest(bytes, variant) {
    try {
        const data = JSON.parse(new TextDecoder().decode(bytes));
        if (data.version === SHELL_SNAPSHOT_VERSION && data.variant === variant &&
            typeof data.config?.generator === 'string' && /^[a-f0-9]{64}$/.test(data.config.generator) &&
            Number.isInteger(data.seed) && data.seed >= 0 && data.seed <= 0xffffffff &&
            typeof data.id === 'string' && /^[a-f0-9]{64}$/.test(data.id) &&
            Array.isArray(data.dots) && data.dots.every(name => typeof name === 'string' && EVENT_DOT_NAME.test(name)))
            return data;
    } catch {
        // A malformed snapshot is treated like a missing one.
    }
    return null;
}
