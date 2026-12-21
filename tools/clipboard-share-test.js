import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {clipboardImageExtension, clipboardShareable, shareClipboardItem} from '../lib/clipboardShare.js';
import {setQuickShareEntry, shareQuickShareUris} from '../lib/quickShareEntry.js';

function equal(actual, expected, name) {
    if (JSON.stringify(actual) !== JSON.stringify(expected))
        throw new Error(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

for (const [mime, extension] of [['image/png', 'png'], ['image/jpeg', 'jpg'], ['image/svg+xml', 'svg'],
    ['image/x-icon', 'ico'], ['image/...', 'img']])
    equal(clipboardImageExtension(mime), extension, mime);

const files = count => ({type: 'files', uris: Array.from({length: count}, (_, i) => `file:///tmp/${i}`)});
for (const [name, item, expected] of [
    ['text', {type: 'text', text: ' a '}, true],
    ['whitespace', {type: 'text', text: ' \n\t'}, false],
    ['password', {type: 'text', text: 'a', sensitive: true}, false],
    ['image', {type: 'image', mime: 'image/png'}, true],
    ['1000 files', files(1000), true],
    ['1001 files', files(1001), false],
    ['another host', {type: 'files', uris: ['file:///tmp/a', 'sftp://host/b']}, false],
    ['a file URI on another host', {type: 'files', uris: ['file://server/tmp/a']}, false],
    ['a name that is not UTF-8', {type: 'files', uris: ['file:///tmp/%ff']}, false],
])
    equal(clipboardShareable(item), expected, name);

const root = Gio.File.new_for_path(GLib.dir_make_tmp('andromeda-clipboard-share-XXXXXX'));
const directory = root.get_child('share');
const names = () => [...directory.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null)]
    .map(info => info.get_name());
const shared = [];
let busy = false;
const image = {type: 'image', mime: 'image/png', bytes: new GLib.Bytes(new Uint8Array([1, 2, 3]))};
const at = second => GLib.DateTime.new_local(2026, 12, 21, 16, 5, second);
const loop = new GLib.MainLoop(null, false);
let failure = null;

async function run() {
    equal(await shareClipboardItem(image, {directory}), false, 'no entry refuses');
    setQuickShareEntry({busy: () => busy, share: (selection, keyboard) => {
        shared.push([selection, keyboard]);
        return true;
    }});
    equal(await shareClipboardItem({type: 'text', text: ' https://example.com/a '}, {keyboard: true}), true, 'link is accepted');
    equal(shared.pop(), [{text: ' https://example.com/a ', isUrl: true, size: 23}, true], 'link goes out unchanged');
    equal(await shareClipboardItem({type: 'text', text: 'a', sensitive: true}), false, 'password refused');

    equal(await shareClipboardItem(image, {directory, now: at(1)}), true, 'image is accepted');
    const first = directory.get_child('Copied image 2026-12-21 16-05-01.png').get_path();
    equal(shared.pop(), [{paths: [first], size: 3}, false], 'image goes out as one file');
    let asked = 0;
    setQuickShareEntry({busy: () => { asked++; return busy; }, share: (selection, keyboard) => {
        shared.push([selection, keyboard]);
        return true;
    }});
    equal([await shareQuickShareUris(['sftp://host/a']), asked], [false, 0], 'a refused URI leaves a running send alone');
    busy = true;
    equal(await shareClipboardItem(image, {directory, now: at(2)}), false, 'busy refuses');
    equal(names(), ['Copied image 2026-12-21 16-05-01.png'], 'a refused image leaves the open send alone');
    busy = false;
    equal(await shareClipboardItem(image, {directory, now: at(3)}), true, 'next image is accepted');
    equal(names(), ['Copied image 2026-12-21 16-05-03.png'], 'only the last image is kept');
    shared.length = 0;

    const spaced = directory.get_child('a b.txt');
    spaced.replace_contents('text', null, false, Gio.FileCreateFlags.NONE, null);
    equal(await shareClipboardItem({type: 'files', uris: [spaced.get_uri()]}), true, 'file is accepted');
    equal(shared.pop()[0].paths, [spaced.get_path()], 'file goes out by its decoded path');
    const link = directory.get_child('link');
    link.make_symbolic_link(spaced.get_path(), null);
    equal(await shareClipboardItem({type: 'files', uris: [link.get_uri()]}), true, 'link to a file is accepted');
    shared.pop();
    equal(shared.length, 0, 'one selection per share');
}

run().catch(error => (failure = error)).finally(() => {
    setQuickShareEntry(null);
    try {
        for (const name of names())
            directory.get_child(name).delete(null);
        directory.delete(null);
    } catch {
        // An early failure leaves no directory.
    }
    root.delete(null);
    loop.quit();
});
loop.run();
if (failure)
    throw failure;
print('clipboard-share: ok');
