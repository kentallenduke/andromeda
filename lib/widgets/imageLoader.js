import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import St from 'gi://St';

import {cancelImage, decodeImage} from './imageData.js';

export const WidgetImage = GObject.registerClass(
class WidgetImage extends St.Widget {
    _init(file, size, scale) {
        super._init({opacity: 0, content_gravity: Clutter.ContentGravity.RESIZE_ASPECT,
            request_mode: Clutter.RequestMode.CONTENT_SIZE});
        this._alive = true;
        this._file = file;
        this._size = size * scale;
        this._scale = scale;
        this.connect('notify::mapped', () => this._sync());
        this.connect('notify::visible', () => this._sync());
        this.connect('destroy', () => { this._alive = false; this._cancel(); });
    }

    _cancel() {
        cancelImage(this._pending);
        this._pending = null;
    }

    _sync() {
        if (!this._alive || !this.mapped || !this.visible) {
            this._cancel();
            return;
        }
        if (this.content || this._pending)
            return;
        const cancellable = this._pending = new Gio.Cancellable();
        decodeImage(this._file, this._size, cancellable).then(({bytes, width, height, stride, alpha}) => {
            if (!this._alive || this._pending !== cancellable || cancellable.is_cancelled())
                return;
            const content = St.ImageContent.new_with_preferred_size(width / this._scale, height / this._scale);
            if (!content.set_bytes(global.stage.context.get_backend().get_cogl_context(), bytes,
                alpha ? Cogl.PixelFormat.RGBA_8888 : Cogl.PixelFormat.RGB_888, width, height, stride))
                return;
            this.content = content;
            this.opacity = 255;
        }).catch(() => { /* Leave the icon/previous photo visible on decode failure. */ }).finally(() => {
            if (this._pending === cancellable) this._pending = null;
        });
    }
});

export const loadImage = (file, size, scale) => new WidgetImage(file, size, scale);
