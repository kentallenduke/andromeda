import Gio from 'gi://Gio';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {GlassRenderer} from '../lib/glass.js';
import {setGlassRegistry} from '../lib/glassRegistration.js';
import {getShadeReveal} from '../lib/shadeReveal.js';

export class FrostedGlassFeature {
    constructor(extension) {
        this._extension = extension;
    }

    enable() {
        this._renderer = null;
        this._hosts = new Map();
        this._themeContext = St.ThemeContext.get_for_stage(global.stage);
        this._sheet = Gio.File.new_for_path(`${this._extension.path}/frosted-glass.css`);
        this._theme = null;
        St.Settings.get().connectObject('notify::high-contrast', () => this._sync(), this);
        this._extension.powerSaver.subscribe(this, () => this._sync());
        this._sync();
    }

    _sync() {
        const power = this._extension.powerSaver;
        const wanted = power.ready && !power.active && !St.Settings.get().high_contrast;
        if (wanted === !!this._renderer)
            return;
        if (!wanted) {
            this._stop();
            return;
        }
        this._loadSheet();
        this._themeContext.connectObject('changed', () => this._loadSheet(), this);
        // The lock screen covers a fullscreen window, whose monitor still counts as fullscreen.
        this._renderer = new GlassRenderer(this._themeContext, layout => Main.sessionMode.isLocked ||
            !Main.layoutManager.monitors.some(monitor =>
                monitor.x === layout.x && monitor.y === layout.y && monitor.inFullscreen));
        setGlassRegistry(this);
        this._renderer.warm(Main.uiGroup, Main.layoutManager.primaryMonitor);
    }

    _loadSheet() {
        const theme = this._themeContext.get_theme();
        if (this._theme === theme)
            return;
        const previous = this._theme;
        this._theme = theme;
        previous?.unload_stylesheet(this._sheet);
        if (!theme.get_custom_stylesheets().some(file => file.equal(this._sheet)))
            theme.load_stylesheet(this._sheet);
    }

    _stop() {
        if (!this._renderer)
            return;
        this._themeContext.disconnectObject(this);
        setGlassRegistry(null);
        this._renderer.destroy();
        this._renderer = null;
        this._theme.unload_stylesheet(this._sheet);
        this._theme = null;
    }

    addProvider(provider) {
        provider.update = (host, describe) => this._update(provider, host, describe);
        provider.collect(provider.update);
    }

    removeProvider(provider) {
        provider.update = null;
        for (const [host, entry] of this._hosts) {
            if (entry.provider === provider)
                this._remove(host, entry);
        }
    }

    effectFor(host) {
        return this._hosts.get(host)?.render.effect ?? null;
    }

    _update(provider, host, describe) {
        const entry = this._hosts.get(host);
        if (!describe) {
            if (entry?.provider === provider)
                this._remove(host, entry);
            return;
        }
        if (entry)
            return;
        const config = describe();
        if (!config || !host.get_stage())
            return;
        if (config.menu)
            config.onFillChanged = effect => getShadeReveal(config.menu)?.syncGlass(effect);
        const render = this._renderer.add(host, config);
        if (!render)
            return;
        const actors = new Set([host, ...(config.lifetime ? [config.lifetime] : config.sources.map(source => source.actor))]);
        const next = {provider, render, actors, onDetach: config.onDetach};
        this._hosts.set(host, next);
        for (const actor of actors)
            actor.connectObject('destroy', () => this._remove(host, next, actor), next);
        config.onFillChanged?.(render.effect);
        config.onAttach?.(render.effect);
    }

    _remove(host, entry, dyingActor = null) {
        this._hosts.delete(host);
        for (const actor of entry.actors) {
            if (actor !== dyingActor)
                actor.disconnectObject(entry);
        }
        this._renderer.remove(host, entry.render, dyingActor);
        entry.onDetach?.();
    }

    disable() {
        this._extension.powerSaver.unsubscribe(this);
        St.Settings.get().disconnectObject(this);
        this._stop();
    }
}
