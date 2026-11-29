import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import {filesSource, onThisDay, specialFolder} from './localFiles.js';
import {loadImage} from './imageLoader.js';
import {PathDialog, accessible, button, column, iconButton, label, openUri} from './localWidget.js';
import {singleLineText} from './text.js';
import {watchClock} from './clock.js';
import {RevealBounds, RoundedBoxClip} from '../roundedClip.js';

export const PhotosWidget = GObject.registerClass(
class PhotosWidget extends St.Widget {
    _init(context = {}) {
        super._init({style_class: 'andromeda-widget andromeda-widget-local andromeda-widget-photos',
            x_expand: true, y_expand: true, clip_to_allocation: true});
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
        const s = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        this.add_effect(new RevealBounds());
        this.add_effect(new RoundedBoxClip(28 * s, {local: true}));
        this._alive = true;
        this._context = context;
        this._config = {...context.config};
        this._day = context.kind === 'photos-on-this-day';
        this._interactive = !context.preview && !!context.saveConfig;
        this._now = context.now ?? (() => new Date());
        this._sourceFactory = context.filesSource ?? filesSource;
        this._open = context.openUri ?? openUri;
        this._dialogs = new Set();
        this._records = [];
        this._index = 0;
        this._images = [];
        this._surface = accessible(new St.Widget({clip_to_allocation: true}));
        this.add_child(this._surface);
        this._caption = column({style_class: 'andromeda-widget-photo-caption'});
        this._name = label(this._day ? 'On this day' : 'Local photos', 'andromeda-widget-local-title');
        this._date = label('Choose a local photo folder', 'andromeda-widget-local-detail', 2);
        this._caption.add_child(this._name); this._caption.add_child(this._date);
        this._openButton = button('Open photo', accessible(new St.Widget()), () => {
            if (this._current) this._open(this._current.uri);
        }, this._interactive, 'andromeda-widget-photo-open');
        this.add_child(this._openButton);
        this.add_child(this._caption);
        this._choose = iconButton('Choose photo folder', 'folder-open-symbolic', () => {
            const dialog = new PathDialog('Choose a photo folder', this._config.folder ?? specialFolder('Pictures'), folder => {
                if (!this._alive) return;
                this._config = {...this._config, folder};
                context.saveConfig?.(this._config);
                this._index = 0;
                this._sync();
            }, {choices: [['Pictures', specialFolder('Pictures')]]});
            this._dialogs.add(dialog);
            dialog.connect('destroy', () => this._dialogs.delete(dialog));
            dialog.open();
        }, this._interactive);
        this.add_child(this._choose);
        this.connect('notify::mapped', () => this._sync());
        this.connect('notify::visible', () => this._sync());
        this.connect('destroy', () => {
            this._alive = false; this._release();
            for (const dialog of [...this._dialogs]) dialog.destroy();
            this._dialogs.clear();
        });
    }

    containsInput(actor) { return this._openButton.contains(actor) || this._choose.contains(actor); }

    _release() {
        this._unref?.(); this._unref = null;
        this._clock?.(); this._clock = null;
        if (this._timer) GLib.source_remove(this._timer);
        this._timer = 0;
        // Children are disposed before the parent's destroy notification.
        if (this._alive) {
            this._images.forEach(image => image.remove_all_transitions());
            this._trimImages();
        }
    }

    _sync() {
        this._release();
        if (!this._alive || !this.mapped || !this.visible)
            return;
        this._source = this._sourceFactory(this._config.folder ?? specialFolder('Pictures'), {photos: true});
        this._unref = this._source.ref(() => this._update());
        if (this._day)
            this._clock = watchClock(this, () => {
                const date = this._now().toDateString();
                if (date !== this._today) this._update();
            });
    }

    _update() {
        if (!this._alive || !this.mapped || !this.visible)
            return;
        this._today = this._now().toDateString();
        this._records = this._day ? onThisDay(this._source.records, this._now()) : this._source.records;
        this._index = Math.min(this._index, Math.max(0, this._records.length - 1));
        this._showPhoto(false);
        this._arm();
    }

    _trimImages() {
        while (this._images.length > 1)
            this._images.shift().destroy();
        if (this._images[0]) this._images[0].opacity = 255;
    }

    _showPhoto(animate) {
        const record = this._records[this._index];
        if (!record) {
            this._surface.destroy_all_children(); this._images = []; this._current = null;
            this._name.text = this._day ? 'On this day' : 'Local photos';
            this._date.text = this._source.loading ? 'Loading photos…' : this._source.error || (this._day
                ? 'No older photos for today' : 'No photos. Choose a folder.');
            return;
        }
        this._name.text = singleLineText(record.name);
        const date = GLib.DateTime.new_from_unix_local(record.date);
        this._date.text = `File date · ${date.format('%b %-d, %Y')}`;
        this.accessible_name = `${this._day ? 'On this day' : 'Local photos'}: ${record.name}, ${this._date.text}`;
        if (this._current?.uri === record.uri && this._current.modified === record.modified)
            return;
        this._current = record;
        this._trimImages();
        const s = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const texture = loadImage(Gio.File.new_for_uri(record.uri), 768, Math.ceil(s));
        const image = accessible(new St.Widget());
        image._texture = texture;
        image.add_child(texture);
        image.opacity = 0;
        this._surface.add_child(image); this._images.push(image);
        // Fade only after a successful decode. A missing/corrupt image leaves
        // the previous one visible, and the next mapped tick tries another.
        const ready = () => {
            if (!this._alive || !this.mapped || !this.visible || this._current !== record || !texture.content)
                return;
            image.queue_relayout();
            image.ease({opacity: 255, duration: animate && St.Settings.get().enable_animations ? 1600 : 0,
                mode: Clutter.AnimationMode.EASE_IN_OUT_QUAD,
                onComplete: () => { if (this._alive && this._images.includes(image)) this._trimImages(); }});
        };
        texture.connectObject('notify::content', ready, this);
        ready();
    }

    _arm() {
        if (this._timer) GLib.source_remove(this._timer);
        this._timer = 0;
        if (this._records.length < 2 || !this.mapped || !this.visible)
            return;
        this._timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 30, () => {
            this._timer = 0;
            if (this._alive && this.mapped && this.visible) {
                this._index = (this._index + 1) % this._records.length;
                this._showPhoto(true); this._arm();
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const s = St.ThemeContext.get_for_stage(global.stage).scale_factor, w = box.get_width(), h = box.get_height();
        const allocate = (actor, x, y, width, height) => actor.allocate(new Clutter.ActorBox({x1: x, y1: y, x2: x + width, y2: y + height}));
        allocate(this._surface, 0, 0, w, h);
        for (const image of this._images) {
            allocate(image, 0, 0, w, h);
            const [ok, iw, ih] = image._texture.content?.get_preferred_size() ?? [false, w, h];
            const scale = ok && iw && ih ? Math.max(w / iw, h / ih) : 1;
            const width = ok ? iw * scale : w, height = ok ? ih * scale : h;
            allocate(image._texture, (w - width) / 2, (h - height) / 2, width, height);
        }
        allocate(this._openButton, 0, 0, w, h);
        const caption = Math.min(h, Math.max(80 * s, Math.ceil(this._caption.get_preferred_height(w)[1])));
        allocate(this._caption, 0, h - caption, w, caption);
        allocate(this._choose, Math.max(0, w - 48 * s), 4 * s, Math.min(w, 44 * s), Math.min(44 * s, h - 4 * s));
    }
});
