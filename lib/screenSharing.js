export class ScreenSharing {
    constructor(onStarted, onStopped) {
        this._onStarted = onStarted;
        this._onStopped = onStopped;
        this._handles = new Set();
    }

    get active() {
        return this._handles.size > 0;
    }

    enable(controller, statusArea) {
        this._controller = controller;
        if (!controller)
            return;

        controller.connectObject('new-handle', (_controller, handle) => this._addHandle(handle), this);
        // Quick Settings sets up its indicators asynchronously.
        const {screenSharing, quickSettings} = statusArea;
        for (const handles of [screenSharing?._handles, quickSettings?._remoteAccess?._handles]) {
            if (handles) {
                for (const handle of handles)
                    this._addHandle(handle);
            }
        }
    }

    _addHandle(handle) {
        if (this._handles.has(handle))
            return;

        const first = !this.active;
        this._handles.add(handle);
        this._recordingOnly = (first || this._recordingOnly) && handle.is_recording;
        handle.connectObject('stopped', () => {
            handle.disconnectObject(this);
            this._handles.delete(handle);
            if (!this.active)
                this._onStopped(this._recordingOnly);
        }, this);
        if (first)
            this._onStarted();
    }

    disable() {
        this._controller?.disconnectObject(this);
        this._controller = null;
        for (const handle of this._handles)
            handle.disconnectObject(this);
        this._handles.clear();
    }
}
