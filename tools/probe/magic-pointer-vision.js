#!/usr/bin/gjs -m
// Deterministic local JSON-lines peer; no Python, model downloads, or inference runtime.
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';

const [report, rectangle, unavailable, classification] = ARGV;
const rect = JSON.parse(rectangle);
const requests = [];
const loop = new GLib.MainLoop(null, false);
const input = new Gio.DataInputStream({base_stream: new GioUnix.InputStream({fd: 0, close_fd: false})});
print(JSON.stringify(unavailable === 'true' ? {ready: false, reason: 'OpenVINO not installed (fixture)'}
    : {ready: true, device: 'CPU', requested: 'npu', fallback: true,
        reason: 'Intel NPU found, but this OpenVINO build has no NPU support',
        availableDevices: ['CPU'], deviceName: 'Probe CPU'}));
function read() {
    input.read_line_async(GLib.PRIORITY_DEFAULT, null, (stream, result) => {
        const [line] = stream.read_line_finish_utf8(result);
        if (line === null) {
            loop.quit();
            return;
        }
        const request = JSON.parse(line);
        const entry = {...request};
        if (request.op === 'encode') {
            try {
                const file = Gio.File.new_for_path(request.path);
                entry.mode = file.query_info('unix::mode', Gio.FileQueryInfoFlags.NONE, null)
                    .get_attribute_uint32('unix::mode') & 0o777;
                const [, bytes] = file.load_contents(null);
                const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
                entry.width = header.getUint32(16);
                entry.height = header.getUint32(20);
            } catch (error) {
                // Closing can delete a capture before this peer reads its request.
                print(JSON.stringify({op: 'error', id: request.id, reason: error.message}));
                read();
                return;
            }
        }
        requests.push(entry);
        GLib.file_set_contents(report, JSON.stringify(requests));
        if (request.op === 'clear') {
            read();
            return;
        }
        let classify = {category: 'picture', delay: 80};
        if (request.op === 'classify' && classification) {
            const [, bytes] = GLib.file_get_contents(classification);
            classify = JSON.parse(new TextDecoder().decode(bytes));
        }
        GLib.timeout_add(GLib.PRIORITY_DEFAULT, request.op === 'classify' ? classify.delay : 80, () => {
            print(JSON.stringify(request.op === 'encode' ? {op: 'encoded', id: request.id, ms: 1,
                textLines: [[rect.x, rect.y, rect.width, rect.height]]}
                : request.op === 'classify' ? {op: 'classified', id: request.id,
                    key: classify.staleKey ? `${request.key}:stale` : request.key,
                    category: classify.category, confidence: .9, coverage: .5, ms: 1}
                : {op: 'segmented', id: request.id, rect, ms: 1}));
            read();
            return GLib.SOURCE_REMOVE;
        });
    });
}
read();
loop.run();
input.close(null);
