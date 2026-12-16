let directHosts = null;

export function getOffscreenRedirect(actor) {
    return directHosts?.get(actor) ?? actor.get_offscreen_redirect();
}

// Motion owns the value to restore while glass holds the actual redirect at 0.
export function setOffscreenRedirect(actor, value) {
    if (directHosts?.has(actor))
        directHosts.set(actor, value);
    else
        actor.set_offscreen_redirect(value);
}

export function redirectGlassHost(actor) {
    directHosts ??= new Map();
    directHosts.set(actor, actor.get_offscreen_redirect());
    actor.set_offscreen_redirect(0);
    return (restore = true) => {
        const redirect = directHosts.get(actor);
        directHosts.delete(actor);
        if (!directHosts.size)
            directHosts = null;
        if (restore)
            actor.set_offscreen_redirect(redirect);
    };
}
