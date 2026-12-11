import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';

import {isUserSession} from '../sessionMode.js';
import {accessible, column, label, openUri, softLineBreaks} from './localWidget.js';
import {loadImage} from './imageLoader.js';
import {pickLayout, treeShape, RADII} from './declarativeModel.js';
import {packageProcess, widgetCache} from './thirdPartyIO.js';
import {allocateScaled, widgetContentScale} from './resizeLayout.js';
import {liveAppIcon} from '../appIdentity.js';
import {RevealBounds, RoundedBoxClip} from '../roundedClip.js';
import {meterInk, paintMeter} from './systemDrawing.js';
import {singleLineText} from './text.js';

const align = value => ({start: Clutter.ActorAlign.START, center: Clutter.ActorAlign.CENTER,
    end: Clutter.ActorAlign.END, fill: Clutter.ActorAlign.FILL})[value] ?? Clutter.ActorAlign.FILL;
const inkClass = role => `andromeda-declarative-ink-${role}`;
const fillClass = role => `andromeda-declarative-fill-${role}`;

const DeclarativeImage = GObject.registerClass(
class DeclarativeImage extends St.Widget {
    _init(node, definition, scale) {
        super._init({clip_to_allocation: true, x_expand: true, y_expand: true,
            width: (node.width ?? 96) * scale, height: (node.height ?? 96) * scale});
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
        this.node = node;
        this._alive = true;
        this._definition = definition;
        this._scale = scale;
        this.add_effect(new RevealBounds());
        this._clip = new RoundedBoxClip((RADII[node.radius] ?? 0) * scale, {local: true});
        this.add_effect(this._clip);
        this.connect('destroy', () => { this._alive = false; this._cancellable.cancel(); });
        this.reload();
    }

    reload() {
        this._cancellable?.cancel();
        this._image?.destroy(); this._image = null;
        const cancellable = this._cancellable = new Gio.Cancellable();
        const definition = this._definition, scale = this._scale;
        const operation = definition.provider ? 'provider-asset' : 'asset';
        const args = definition.provider ? [JSON.stringify(definition.imageRoots), this.node.file]
            : [definition.folder, `${widgetCache}/${definition.manifest.id}`, this.node.file];
        packageProcess(operation, args, cancellable)
            .then(({path}) => {
                if (!this._alive || cancellable.is_cancelled() || this._cancellable !== cancellable) return;
                const deviceScale = Math.max(1, Math.ceil(scale));
                this._image = loadImage(Gio.File.new_for_path(path), Math.min(1024, Math.floor(2048 / deviceScale)), deviceScale);
                this.add_child(this._image);
            }).catch(() => { /* An unavailable image leaves the native surface visible. */ });
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        if (!this._image) return;
        const w = box.get_width(), h = box.get_height();
        const iw = this._image.get_preferred_width(-1)[1], ih = this._image.get_preferred_height(-1)[1];
        const factor = iw > 0 && ih > 0 ? (this.node.fit === 'cover' ? Math.max : Math.min)(w / iw, h / ih) : 1;
        const width = iw > 0 ? iw * factor : w, height = ih > 0 ? ih * factor : h;
        this._image.allocate(new Clutter.ActorBox({x1: (w - width) / 2, y1: (h - height) / 2,
            x2: (w + width) / 2, y2: (h + height) / 2}));
    }
});

const DeclarativeProgress = GObject.registerClass(
class DeclarativeProgress extends St.DrawingArea {
    _init() {
        super._init({x_expand: true, y_expand: true});
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
        this.connect('repaint', () => paintMeter(this, (cr, w, h) => {
            if (!this.node) return;
            const circular = this.node.shape === 'circular';
            const s = St.ThemeContext.get_for_stage(global.stage).scale_factor;
            const stroke = Math.min(8 * s, w / 4, h / 4);
            cr.setLineWidth(stroke);
            cr.setLineCap(1);
            const path = fraction => {
                if (circular) cr.arc(w / 2, h / 2, Math.max(0, (Math.min(w, h) - stroke) / 2),
                    -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * fraction);
                else { cr.moveTo(stroke / 2, h / 2); cr.lineTo(stroke / 2 + (w - stroke) * fraction, h / 2); }
            };
            meterInk(cr, this, this.node.track); path(1); cr.stroke();
            if (this.node.value > 0) { meterInk(cr, this, this.node.color ?? 'primary'); path(this.node.value); cr.stroke(); }
        }));
        this.connect('style-changed', () => this.queue_repaint());
    }
});

export const DeclarativeWidget = GObject.registerClass(
class DeclarativeWidget extends St.Widget {
    _init(context = {}) {
        super._init({style_class: `andromeda-widget andromeda-widget-local andromeda-declarative ${fillClass('surfaceContainer')}`, x_expand: true,
            y_expand: true, clip_to_allocation: true});
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._alive = true;
        this._context = context;
        this.definition = context.definition;
        this._spans = context.noteItem ?? {w: this.definition.spans[0], h: this.definition.spans[1]};
        this._scale = context.scale ?? St.ThemeContext.get_for_stage(global.stage).scale_factor;
        this._buttons = new Set();
        this._dialogs = new Set();
        this._document = context.preview ? this.definition.previewDocument ?? this.definition.document : this.definition.document;
        this._sync();
        if (context.preview && this.definition.registry)
            this._releasePreview = this.definition.registry.observePreview(this.definition, (document, assets) => {
                if (this._alive) { this._document = document; this._sync(assets); }
            });
        if (!context.preview && (this.definition.manifest || this.definition.provider)) {
            const instance = this.definition.provider ? context.noteItem?.config?.providerInstance : context.noteItem?.id;
            if (/^[A-Za-z0-9_-]{1,128}$/.test(instance ?? ''))
                this._subscription = this.definition.registry.observe(this.definition, instance, (document, assets, reason) => {
                    if (this._alive) { this._document = document; this._reason = reason; this._sync(assets); }
                });
            if (context.added && this.definition.manifest?.refreshOn.includes('add') && this.definition.manifest.commands.refresh) this.refresh();
        }
        this.connect('destroy', () => {
            this._alive = false;
            if (this._later) GLib.source_remove(this._later);
            this._later = 0;
            this._subscription?.destroy();
            this._releasePreview?.();
            for (const dialog of this._dialogs) dialog.destroy();
            this._dialogs.clear();
        });
    }

    _sync(assets = false) {
        const selected = this._document && pickLayout(this._document.layouts, this._spans.w, this._spans.h);
        try {
            if (!selected) throw new Error(this._reason || this.definition.reason || 'No layout');
            this.style_class = `andromeda-widget andromeda-widget-local andromeda-declarative ${fillClass(this._document.background)}`;
            if (this._context.preview) this.add_style_class_name('andromeda-widget-in-preview');
            const shape = treeShape(selected.tree);
            if (!this._tree || this._shape !== shape) {
                this.destroy_all_children(); this._buttons.clear();
                this._tree = this._build(selected.tree);
                if (selected.tree.type === 'text') this._tree.actor.fitFirstLine = true;
                this.add_child(this._tree.actor);
                this._shape = shape;
            }
            this._selected = selected;
            this._update(this._tree, selected.tree);
            if (assets) {
                const reload = record => {
                    if (record.actor instanceof DeclarativeImage) record.actor.reload();
                    record.children.forEach(reload);
                };
                reload(this._tree);
            }
            this.queue_relayout();
        } catch (error) {
            this.destroy_all_children(); this._buttons.clear(); this._tree = null;
            const placeholder = this.definition.provider && !this._document && !this._reason;
            const message = label('');
            message.text = placeholder ? this.definition.title : "Can't show this widget";
            message.clutter_text.line_wrap = true;
            this._error = message;
            if (placeholder) {
                const app = Shell.AppSystem.get_default().lookup_app(this.definition.appId);
                this._error = accessible(new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL,
                    x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER}));
                const icon = liveAppIcon(app, 32, this.definition.fallbackIcon);
                icon.x_align = Clutter.ActorAlign.CENTER;
                icon.y_align = Clutter.ActorAlign.START;
                this._error.add_child(icon);
                this._error.add_child(message);
            }
            this.add_child(this._error);
            if (!this._reported && !this.definition.provider) { this._reported = true; console.warn(`Andromeda widget ${this.definition.kind}: ${error.message}`); }
        }
    }

    _build(node) {
        let actor;
        const record = {node, children: []};
        try {
            switch (node.type) {
            case 'row': case 'column':
                actor = accessible(new St.BoxLayout({orientation: node.type === 'row'
                    ? Clutter.Orientation.HORIZONTAL : Clutter.Orientation.VERTICAL, min_width: 0, min_height: 0}));
                break;
            case 'stack': actor = accessible(new St.Widget({layout_manager: new Clutter.BinLayout()})); break;
            case 'text': actor = label('', '', node.maxLines); break;
            case 'icon':
                if (node.file) actor = new DeclarativeImage({...node, width: node.size, height: node.size, fit: 'contain'}, this.definition, this._scale);
                else actor = new St.Icon({icon_name: node.name, icon_size: node.size});
                break;
            case 'image': actor = new DeclarativeImage(node, this.definition, this._scale); break;
            case 'progress': actor = new DeclarativeProgress(); break;
            case 'button': {
                record.content = accessible(new St.BoxLayout({style_class: 'andromeda-widget-add-content'}));
                if (node.icon) record.content.add_child(new St.Icon({icon_name: node.icon, icon_size: 20}));
                record.label = label('');
                record.content.add_child(record.label);
                actor = new St.Button({child: record.content, reactive: !this._context.preview,
                    can_focus: !this._context.preview});
                actor.connect('clicked', () => this._action(record.node.action));
                this._buttons.add(actor);
                break;
            }
            default: actor = accessible(new St.Widget());
            }
            record.actor = actor;
            for (const child of node.children ?? []) {
                const entry = this._build(child);
                record.children.push(entry); actor.add_child(entry.actor);
            }
            return record;
        } catch (error) { actor?.destroy(); throw error; }
    }

    _update(record, node, stacked = false) {
        const actor = record.actor;
        record.node = node;
        const role = node.color ?? (node.type === 'icon' || node.type === 'progress' ? 'primary' : 'onSurface');
        const classes = ['andromeda-declarative-node', inkClass(role)];
        if (node.background) classes.push(fillClass(node.background));
        if (node.radius) classes.push(`andromeda-declarative-radius-${node.radius}`);
        if (node.type === 'text') classes.push(`andromeda-declarative-type-${node.style}`, `andromeda-declarative-weight-${node.weight}`);
        if (node.type === 'button') {
            classes.push(`andromeda-declarative-button-${node.style}`);
            if (node.style === 'filled') classes.push('andromeda-widget-add');
            if (node.style === 'tonal') classes.push('andromeda-widget-toy-chip');
        }
        actor.style_class = classes.join(' ');
        actor.visible = node.visible !== false;
        actor.x_align = align(node.align); actor.y_align = align(node.valign);
        actor.x_expand = node.expand ?? (node.type === 'spacer' || stacked);
        actor.y_expand = node.expand ?? (node.type === 'spacer' || stacked);
        if (node.children) actor.set_style(`padding: ${node.padding}px; spacing: ${node.spacing}px;`);
        if (node.type === 'text') {
            actor.maxLines = node.maxLines;
            actor.text = node.maxLines > 1 ? softLineBreaks(node.text) : singleLineText(node.text);
            actor.clutter_text.set({line_wrap: node.maxLines > 1, single_line_mode: node.maxLines === 1,
                ellipsize: Pango.EllipsizeMode.END,
                line_alignment: {start: Pango.Alignment.LEFT, center: Pango.Alignment.CENTER, end: Pango.Alignment.RIGHT}[node.align] ?? Pango.Alignment.LEFT});
            actor.queue_relayout();
        } else if (node.type === 'button') {
            record.label.text = singleLineText(node.label ?? '');
            actor.accessible_name = record.label.text || (node.action.type === 'refresh' ? 'Refresh'
                : node.action.type === 'open-uri' ? 'Open link' : 'Activate widget action');
        } else if (node.type === 'progress') {
            actor.node = node;
            actor.set_style(node.shape === 'circular' ? 'min-width: 48px; min-height: 48px;' : 'min-width: 24px; min-height: 8px;');
            actor.queue_repaint();
        } else if (node.type === 'image' || node.type === 'icon' && node.file) {
            actor.node = node;
            actor.set_size((node.width ?? node.size ?? 96) * this._scale, (node.height ?? node.size ?? 96) * this._scale);
            actor._clip.set_uniform_float('clipRadius', 1, [(RADII[node.radius] ?? 0) * this._scale]);
        } else if (node.type === 'icon') {
            actor.icon_size = node.size;
        } else if (node.type === 'divider') {
            actor.add_style_class_name(fillClass('outlineVariant'));
            actor.set_style('min-height: 1px;'); actor.x_expand = true;
        }
        record.children.forEach((child, index) => this._update(child, node.children[index], node.type === 'stack'));
    }

    _action(action) {
        if (!this._alive || this._context.preview || !isUserSession(Main.sessionMode)) return;
        if (this.definition.provider && action && action.type !== 'activate') this._subscription?.retry?.();
        if (this.definition.provider && action?.type === 'activate') {
            const context = global.create_app_launch_context(global.get_current_time(), -1);
            const info = Shell.AppSystem.get_default().lookup_app(this.definition.appId)?.get_app_info();
            const token = info ? context.get_startup_notify_id(info, []) ?? '' : '';
            this._subscription?.activate?.(action.id, token);
        } else if (action?.type === 'command' || action?.type === 'refresh')
            this._subscription?.request?.(action.type === 'refresh' ? 'refresh' : action.command);
        else if (action?.type === 'open-uri') openUri(action.uri);
        else if (action?.type === 'open-app') Shell.AppSystem.get_default().lookup_app(this.definition.appId ?? this.definition.manifest?.app)?.activate();
    }

    activate() {
        this._action(this._document?.action ?? (this.definition.manifest?.app || this.definition.provider ? {type: 'open-app'} : null));
    }

    hasCardAction() { return !!this._document?.action || !!this.definition.manifest?.app || !!this.definition.provider; }

    canConfigure() { return !!this._subscription?.canConfigure?.(); }

    prepareMenu() { return this._subscription?.prepareMenu?.() ?? Promise.resolve(false); }

    configure() { this._subscription?.configure?.(); }

    refresh() { this._action({type: 'refresh'}); }

    containsInput(actor) { return [...this._buttons].some(button => button.contains(actor)); }

    about() {
        if (!this._alive || this._context.preview) return;
        const manifest = this.definition.manifest;
        const dialog = new ModalDialog.ModalDialog({styleClass: 'andromeda-note-dialog', destroyOnClose: true});
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        dialog.contentLayout.width = Math.min(420 * scale, (Main.layoutManager.primaryMonitor?.width ?? 640 * scale) - 64 * scale);
        dialog.contentLayout.add_style_class_name('andromeda-widget');
        dialog.contentLayout.add_style_class_name('andromeda-widget-surface');
        const content = column({style_class: 'andromeda-widget-install-card'});
        for (const text of [manifest.name, manifest.author ?? '', `Version ${manifest.version || 'unknown'}`,
            this.definition.linkedTo ? `Linked to ${this.definition.linkedTo}` : this.definition.folder,
            ...Object.values(manifest.commands).map(command => command.argv.join(' '))]) {
            const line = label('');
            line.text = text;
            line.clutter_text.set({line_wrap: true, ellipsize: Pango.EllipsizeMode.NONE});
            content.add_child(line);
        }
        const scroll = accessible(new St.ScrollView({style_class: 'vfade',
            hscrollbar_policy: St.PolicyType.NEVER, vscrollbar_policy: St.PolicyType.AUTOMATIC}));
        scroll.set_style(`max-height: ${Math.min(480, (Main.layoutManager.primaryMonitor?.height ?? 720 * scale) / scale - 160)}px;`);
        scroll.set_child(content); dialog.contentLayout.add_child(scroll);
        dialog.setButtons([{label: 'Close', key: Clutter.KEY_Escape, action: () => dialog.close()}]);
        this._dialogs.add(dialog);
        dialog.connect('destroy', () => this._dialogs.delete(dialog));
        dialog.open();
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const key = pickLayout(this._document?.layouts ?? {}, this._spans.w, this._spans.h)?.key;
        if (key !== this._selected?.key && !this._later) {
            this._later = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                this._later = 0;
                if (this._alive) this._sync();
                return GLib.SOURCE_REMOVE;
            });
        }
        const s = this._scale, w = box.get_width() / s, h = box.get_height() / s;
        const child = this._tree?.actor ?? this._error;
        if (!child) return;
        const spans = this._selected?.spans ?? [2, 1];
        const factor = widgetContentScale(w, h, ...spans, this._spans) * (this._selected?.scale ?? 1);
        allocateScaled(child, {x: 0, y: 0, width: w, height: h}, s, factor);
    }
});

export const MissingWidget = GObject.registerClass(
class MissingWidget extends St.Widget {
    _init(context, definition) {
        super._init({style_class: 'andromeda-widget andromeda-widget-local', layout_manager: new Clutter.BinLayout(),
            x_expand: true, y_expand: true});
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
        const message = label('');
        message.text = `${context.config?.widgetName || definition.title} isn't installed`;
        message.clutter_text.line_wrap = true;
        this.add_child(message);
    }
});
