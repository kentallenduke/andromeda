export const GLASS_CLASS = 'andromeda-glass';
export const GLASS_EFFECT = 'andromeda-glass';
export const GLASS_INK_CLASS = 'andromeda-glass-ink';

const providers = new Set();
let registry = null;

// The callback enumerates current surfaces only while the renderer is active.
// update(host, describe) adds a surface, and update(host, null) removes it.
export function registerGlassProvider(collect) {
    const provider = {collect, update: null};
    providers.add(provider);
    registry?.addProvider(provider);
    return provider;
}

export function unregisterGlassProvider(provider) {
    providers.delete(provider);
    registry?.removeProvider(provider);
}

export function setGlassRegistry(next) {
    if (registry) {
        for (const provider of providers)
            registry.removeProvider(provider);
    }
    registry = next;
    if (registry) {
        for (const provider of providers)
            registry.addProvider(provider);
    }
}

export function glassFor(actor) {
    return registry?.effectFor(actor) ?? null;
}
