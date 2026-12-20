import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {streamPixbufFallback} from './widgets/imagePixbuf.js';

export const LOCAL_MODEL_IMAGE_SIZE = 1568;

export async function encodeImages(images, cancellable) {
    const encoded = [];
    for (let pixbuf of images.slice(0, 4)) {
        if (!(pixbuf instanceof GdkPixbuf.Pixbuf))
            pixbuf = await streamPixbufFallback(pixbuf, LOCAL_MODEL_IMAGE_SIZE, LOCAL_MODEL_IMAGE_SIZE, cancellable);
        const scale = Math.min(1, LOCAL_MODEL_IMAGE_SIZE / Math.max(pixbuf.width, pixbuf.height));
        if (scale < 1) {
            pixbuf = pixbuf.scale_simple(Math.max(1, Math.round(pixbuf.width * scale)),
                Math.max(1, Math.round(pixbuf.height * scale)), GdkPixbuf.InterpType.BILINEAR);
        }
        const output = Gio.MemoryOutputStream.new_resizable();
        try {
            await new Promise((resolve, reject) => {
                pixbuf.save_to_streamv_async(output, 'png', [], [], cancellable, (_source, result) => {
                    try {
                        GdkPixbuf.Pixbuf.save_to_stream_finish(result);
                        resolve();
                    } catch (error) {
                        reject(error);
                    }
                });
            });
            output.close(null);
            encoded.push(GLib.base64_encode(output.steal_as_bytes().get_data()));
        } finally {
            if (!output.is_closed())
                output.close(null);
        }
    }
    return encoded;
}
