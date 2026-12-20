import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {assembleOcrText, cleanOcrText, ocrScaleMultiplier, parseOcrTsv} from './screenCapture.js';

export async function recognizeWords(pixbuf, rect, cancellable) {
    const empty = {text: '', words: []};
    const multiplier = ocrScaleMultiplier(pixbuf.width, pixbuf.height, rect.width);
    if (cancellable.is_cancelled() || !multiplier)
        return empty;
    const scale = pixbuf.width * multiplier / rect.width;
    const operation = new Gio.Cancellable();
    const output = Gio.MemoryOutputStream.new_resizable();
    let process;
    const stop = () => {
        operation.cancel();
        process?.force_exit();
    };
    let timeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 5000, () => {
        timeout = 0;
        stop();
        return GLib.SOURCE_REMOVE;
    });
    const cancelId = cancellable.connect(stop);
    try {
        if (multiplier > 1)
            pixbuf = pixbuf.scale_simple(pixbuf.width * multiplier, pixbuf.height * multiplier, GdkPixbuf.InterpType.BILINEAR);
        await new Promise((resolve, reject) => {
            pixbuf.save_to_streamv_async(output, 'png', [], [], operation, (_source, result) => {
                try {
                    GdkPixbuf.Pixbuf.save_to_stream_finish(result);
                    resolve();
                } catch (error) {
                    reject(error);
                }
            });
        });
        operation.set_error_if_cancelled();
        output.close(null);
        process = Gio.Subprocess.new(['tesseract', 'stdin', 'stdout', 'tsv'], Gio.SubprocessFlags.STDIN_PIPE |
            Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
        const tsv = await new Promise((resolve, reject) => {
            process.communicate_async(output.steal_as_bytes(), operation, (subprocess, result) => {
                try {
                    const [ok, stdout] = subprocess.communicate_finish(result);
                    if (!ok || !subprocess.get_successful())
                        throw new Error('Tesseract failed');
                    resolve(new TextDecoder().decode(stdout.get_data()));
                } catch (error) {
                    reject(error);
                }
            });
        });
        if (operation.is_cancelled())
            return empty;
        const words = parseOcrTsv(tsv, scale, rect.x, rect.y);
        return {text: cleanOcrText(assembleOcrText(words)), words};
    } catch (error) {
        if (!cancellable.is_cancelled())
            console.warn(timeout ? 'Glint text recognition failed' : 'Glint text recognition timed out');
        return empty;
    } finally {
        cancellable.disconnect(cancelId);
        if (timeout)
            GLib.source_remove(timeout);
        if (!output.is_closed())
            output.close(null);
    }
}
