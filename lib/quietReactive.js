import GObject from 'gi://GObject';

// St mirrors reactive into :insensitive, which restyles the whole subtree.
// Use this only on containers without :insensitive styling or track_hover.
// JS notify::reactive handlers on the actor are also silent for this change.
export function setReactiveQuiet(actor, reactive) {
    if (actor.reactive === reactive)
        return;
    const match = {signalId: 'notify', detail: 'reactive'};
    GObject.signal_handlers_block_matched(actor, match);
    try {
        actor.reactive = reactive;
    } finally {
        GObject.signal_handlers_unblock_matched(actor, match);
    }
}
