import GLib from 'gi://GLib';
import Meta from 'gi://Meta';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {isUserSession} from './sessionMode.js';

const REVEAL_OWNER = 'quick-settings';
let activeRequest = null;
let requestSerial = 0;

export function quickSettingsOpenSerial() {
    return requestSerial;
}

export function cancelQuickSettingsOpen(owner) {
    if (activeRequest?.owner === owner)
        activeRequest.release();
}

export function cancelQuickSettingsReveal(fullscreenFront) {
    if (activeRequest?.fullscreenFront === fullscreenFront)
        activeRequest.release();
}

export function openQuickSettings(owner, extension, then) {
    requestSerial++;
    activeRequest?.release();

    const {panel, layoutManager, sessionMode} = Main;
    const indicator = panel.statusArea.quickSettings;
    const menu = indicator?.menu;
    if (!menu)
        return;

    const index = layoutManager.primaryIndex;
    const front = extension?._features?.get('fullscreen-front');
    const fullscreenFront = isUserSession(sessionMode) && index >= 0 &&
        front?.isMutterFullscreen(index) ? front : null;
    const open = () => {
        menu.open();
        then?.();
    };
    if (!fullscreenFront) {
        if (!indicator.mapped || !indicator.reactive)
            return;
        if (panel.translation_y === 0) {
            open();
            return;
        }
    }

    const laters = global.compositor.get_laters();
    let mapTimeoutId = 0;
    let laterId = 0;
    const clearMapTimeout = () => {
        if (mapTimeoutId)
            GLib.source_remove(mapTimeoutId);
        mapTimeoutId = 0;
    };
    const stopWaiting = () => {
        indicator.disconnectObject(request);
        panel.disconnectObject(request);
        clearMapTimeout();
        if (laterId)
            laters.remove(laterId);
        laterId = 0;
    };
    const release = () => {
        if (activeRequest !== request)
            return;
        activeRequest = null;
        stopWaiting();
        menu.disconnectObject(request);
        layoutManager.disconnectObject(request);
        sessionMode.disconnectObject(request);
        fullscreenFront?.setRevealMonitors(REVEAL_OWNER, []);
    };
    const request = {owner, fullscreenFront, release};
    const openReadyMenu = () => {
        if (!indicator.mapped || !indicator.reactive ||
            (fullscreenFront && extension._features?.get('fullscreen-front') !== fullscreenFront)) {
            release();
            return;
        }
        stopWaiting();
        try {
            open();
        } finally {
            if (!fullscreenFront || !menu.isOpen)
                release();
        }
    };

    activeRequest = request;
    menu.connectObject('open-state-changed', (_menu, isOpen) => {
        if (!isOpen)
            release();
    }, 'destroy', release, request);
    layoutManager.connectObject('monitors-changed', release, request);
    sessionMode.connectObject('updated', release, request);
    let hasMapped = indicator.mapped;
    fullscreenFront?.setRevealMonitors(REVEAL_OWNER, [index]);
    if (hasMapped && panel.translation_y === 0) {
        openReadyMenu();
        return;
    }

    const queueOpen = () => {
        if (!indicator.mapped) {
            if (hasMapped)
                release();
            return;
        }
        hasMapped = true;
        clearMapTimeout();
        if (panel.translation_y !== 0 || laterId)
            return;
        // Let mapping and any top bar slide finish so BoxPointer sees the final anchor.
        laterId = laters.add(Meta.LaterType.BEFORE_REDRAW, () => {
            laterId = 0;
            if (panel.translation_y === 0)
                openReadyMenu();
            return GLib.SOURCE_REMOVE;
        });
    };
    indicator.connectObject('notify::mapped', queueOpen, request);
    panel.connectObject('notify::translation-y', queueOpen, request);
    if (!indicator.mapped) {
        mapTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, () => {
            mapTimeoutId = 0;
            release();
            return GLib.SOURCE_REMOVE;
        });
    }
    queueOpen();
}
