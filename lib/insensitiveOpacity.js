// Borrowed stock buttons can use a feature owner for explicit teardown.
export function dimWhenInsensitive(actor, opacity, owner = actor) {
    const dimmed = Math.round(opacity * 255);
    const sync = () => { actor.opacity = actor.reactive ? 255 : dimmed; };
    actor.connectObject('notify::reactive', sync, owner);
    sync();
}
