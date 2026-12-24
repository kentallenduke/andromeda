import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';
import Gst from 'gi://Gst';
import GstApp from 'gi://GstApp';
import GstVideo from 'gi://GstVideo';
import System from 'system';

import {FILM_WIDTH, FILM_HEIGHT, FRAME_BYTES, RING_BYTES, FILM_READY, FILM_REQUEST,
    nextSlot, packPlanes} from './lib/screenSaver/film.js';

function pull(pipeline, sink) {
    const sample = sink.try_pull_sample(2 * Gst.SECOND);
    if (sample || !sink.is_eos())
        return sample;
    if (!pipeline.seek_simple(Gst.Format.TIME, Gst.SeekFlags.FLUSH | Gst.SeekFlags.KEY_UNIT, 0))
        throw new Error('Could not loop the film');
    return sink.try_pull_sample(2 * Gst.SECOND);
}

function decode(film, path) {
    Gst.init(null);
    const pipeline = Gst.parse_launch('filesrc name=source ! matroskademux ! vp9dec ! videoconvert ! ' +
        `video/x-raw,format=I420,width=${FILM_WIDTH},height=${FILM_HEIGHT} ! ` +
        'appsink name=sink max-buffers=1 sync=false');
    pipeline.get_by_name('source').location = film;
    const sink = pipeline.get_by_name('sink');
    if (!(sink instanceof GstApp.AppSink))
        throw new Error('Film appsink is unavailable');

    const ring = Gio.File.new_for_path(path).create_readwrite(Gio.FileCreateFlags.PRIVATE, null);
    const input = new Gio.DataInputStream({base_stream: new GioUnix.InputStream({fd: 0, close_fd: false})});
    const stdout = new GioUnix.OutputStream({fd: 1, close_fd: false});
    const encoder = new TextEncoder();
    const reply = line => stdout.write_all(encoder.encode(`${line}\n`), null);
    const output = ring.get_output_stream();
    const frame = new Uint8Array(FRAME_BYTES);
    try {
        ring.truncate(RING_BYTES, null);
        if (pipeline.set_state(Gst.State.PLAYING) === Gst.StateChangeReturn.FAILURE)
            throw new Error('Could not start the film');
        reply(FILM_READY);
        let slot = 0;
        let layout = null;
        for (;;) {
            const [request] = input.read_line_utf8(null);
            if (request === null)
                return;
            if (request !== FILM_REQUEST)
                throw new Error('Invalid film request');
            const sample = pull(pipeline, sink);
            if (!sample)
                throw new Error('Film frame unavailable');
            layout ??= GstVideo.VideoInfo.new_from_caps(sample.get_caps());
            const buffer = sample.get_buffer();
            const meta = GstVideo.buffer_get_video_meta(buffer);
            const [mapped, map] = buffer.map(Gst.MapFlags.READ);
            if (!mapped)
                throw new Error('Could not map film frame');
            try {
                const {offset, stride} = meta ?? layout;
                packPlanes(map.data, offset, stride, frame);
            } finally {
                buffer.unmap(map);
            }
            ring.seek(slot * FRAME_BYTES, GLib.SeekType.SET, null);
            output.write_all(frame, null);
            reply(slot);
            slot = nextSlot(slot);
        }
    } finally {
        pipeline.set_state(Gst.State.NULL);
        ring.close(null);
    }
}

try {
    const [film, path] = ARGV;
    if (!GLib.path_is_absolute(film) || !GLib.path_is_absolute(path))
        throw new Error('Film paths must be absolute');
    decode(film, path);
} catch (error) {
    printerr(error.message);
    System.exit(1);
}
