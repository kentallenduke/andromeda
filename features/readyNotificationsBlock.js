import * as Main from 'resource:///org/gnome/shell/ui/main.js';

function destroyAttentionSource(source) {
    if (source.constructor.name === 'WindowAttentionSource')
        source.destroy();
}

export class ReadyNotificationsBlockFeature {
    constructor(extension) {
        this._extension = extension;
    }

    enable() {
        const handler = Main.windowAttentionHandler;
        if (!handler)
            return;

        // The stock handler binds its callbacks at construction.
        global.display.disconnectObject(handler);
        this._handler = handler;
        for (const source of Main.messageTray.getSources())
            destroyAttentionSource(source);

        Main.messageTray.connectObject('source-added', (_tray, source) => destroyAttentionSource(source), this);
    }

    disable() {
        const handler = this._handler;
        if (!handler)
            return;

        Main.messageTray.disconnectObject(this);
        global.display.connectObject(
            'window-demands-attention', handler._onWindowDemandsAttention.bind(handler),
            'window-marked-urgent', handler._onWindowDemandsAttention.bind(handler),
            handler);
        this._handler = null;
    }
}
