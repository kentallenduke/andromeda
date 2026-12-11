import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';

const PRIORITY = GLib.PRIORITY_DEFAULT;

export function sendJson(message, value) {
    message.set_status(200, null);
    message.set_response('application/json', Soup.MemoryUse.COPY, new TextEncoder().encode(JSON.stringify(value)));
}

export function sendChunks(message, type, chunks, {interval = 15, keepOpen = false} = {}) {
    message.set_status(200, null);
    const headers = message.get_response_headers();
    headers.set_content_type(type, null);
    headers.set_encoding(Soup.Encoding.CHUNKED);
    const body = message.get_response_body();
    body.set_accumulate(false);
    const bytes = chunks.map(chunk => new GLib.Bytes(typeof chunk === 'string' ? new TextEncoder().encode(chunk) : chunk));
    let source = 0;
    let index = 0;
    let closed = false;
    const disconnect = () => {
        closed = true;
        if (source)
            GLib.source_remove(source);
        source = 0;
    };
    message.connect('disconnected', disconnect);
    message.connect('finished', disconnect);
    source = GLib.timeout_add(PRIORITY, interval, () => {
        if (index < bytes.length) {
            body.append_bytes(bytes[index++]);
        } else if (keepOpen) {
            body.append_bytes(new GLib.Bytes(new TextEncoder().encode(': keepalive\n\n')));
        } else {
            body.complete();
            source = 0;
        }
        message.unpause();
        return source ? GLib.SOURCE_CONTINUE : GLib.SOURCE_REMOVE;
    });
    return () => closed;
}

export function loopbackServer(handler) {
    const server = new Soup.Server();
    server.add_handler(null, (_server, message, path) => handler(message, path));
    server.listen_local(0, Soup.ServerListenOptions.IPV4_ONLY);
    const url = `http://127.0.0.1:${server.get_uris()[0].get_port()}`;
    return {server, url};
}

export function requestJson(message) {
    return JSON.parse(new TextDecoder().decode(message.get_request_body().flatten().get_data()));
}

export function delta(content, extra = {}) {
    return `data: ${JSON.stringify({choices: [{delta: {content, ...extra}}]})}\r\n\r\n`;
}
