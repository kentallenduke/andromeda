import GLib from 'gi://GLib';
import Meta from 'gi://Meta';

import {InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const LAG = 0.15;
// The wall (the edge pull, the bump and the carry out of them) moves the card through
// _container's translation, only a few dozen pixels, so it lags harder to show the same depth.
const WALL_LAG = 0.3;

export class WallpaperParallaxFeature {
    constructor(extension, settings) {
        this._extension = extension;
        this._settings = settings;
    }

    enable() {
        this._enabled = true;
        this._groups = new Map();
        this._later = 0;
        this._controller = Main.wm._workspaceAnimation;
        this._injections = new InjectionManager();
        const feature = this;
        // stock: ui/workspaceAnimation.js WorkspaceAnimationController
        this._injections.overrideMethod(Object.getPrototypeOf(this._controller), '_prepareWorkspaceSwitch',
            original => function (...args) {
                const result = original.apply(this, args);
                if (feature._enabled && this === feature._controller) {
                    feature._sync();
                    feature._queueSync();
                }
                return result;
            });
        this._sync();
        this._queueSync();
    }

    _queueSync() {
        if (!this._enabled || this._later)
            return;
        this._later = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._later = 0;
            this._sync();
            return GLib.SOURCE_REMOVE;
        });
    }

    _sync() {
        if (!this._enabled)
            return;
        for (const group of this._controller._switchData?.monitors ?? []) {
            if (!this._groups.has(group))
                this._attach(group);
            this._update(this._groups.get(group));
        }
    }

    _attach(group) {
        const record = {group, wallpapers: new Map()};
        this._groups.set(group, record);
        for (const workspace of group._workspaceGroups) {
            // WorkspaceBackground also holds desktop windows and the desktop icon clone.
            // Only its first child, the wallpaper, lags behind the card.
            const background = workspace._background?.get_first_child();
            if (!(background instanceof Meta.BackgroundGroup))
                continue;
            record.wallpapers.set(background, workspace);
            background.connectObject('destroy', () => record.wallpapers.delete(background), this);
        }
        group.connectObject('notify::progress', () => this._update(record),
            'destroy', () => this._detach(record, true), this);
        group._container.connectObject(
            'notify::translation-x', () => this._update(record),
            'notify::translation-y', () => this._update(record), this);
    }

    _update(record) {
        if (!this._enabled || !this._groups.has(record.group))
            return;
        const {group} = record;
        const vertical = global.workspace_manager.layout_rows === -1;
        const axis = vertical ? 'y' : 'x';
        const translation = vertical ? 'translation_y' : 'translation_x';
        for (const [background, workspace] of record.wallpapers) {
            const slide = workspace[axis] + group._container[axis];
            const wall = group._container[translation];
            const d = slide + wall;
            // A carry can pull against the slide; never lag past the card's edge or ahead of it.
            const lag = LAG * slide + WALL_LAG * wall;
            background[translation] = -(d >= 0 ? Math.min(Math.max(lag, 0), d) : Math.max(Math.min(lag, 0), d));
        }
    }

    _detach(record, destroying = false) {
        this._groups.delete(record.group);
        if (!destroying) {
            record.group.disconnectObject(this);
            record.group._container.disconnectObject(this);
            for (const background of record.wallpapers.keys()) {
                background.disconnectObject(this);
                background.translation_x = background.translation_y = 0;
            }
        }
        record.wallpapers.clear();
    }

    disable() {
        this._enabled = false;
        if (this._later)
            global.compositor.get_laters().remove(this._later);
        this._later = 0;
        this._injections?.clear();
        for (const record of this._groups?.values() ?? [])
            this._detach(record);
        this._groups?.clear();
        this._injections = this._controller = null;
    }
}
