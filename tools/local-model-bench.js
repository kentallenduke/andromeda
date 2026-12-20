#!/usr/bin/gjs -m
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import System from 'system';

import {ask, findServer, GLINT_PROMPT, listModels, pickModel} from '../lib/localModel.js';
import {localModelSettings} from '../lib/localModelHandoff.js';

const [folder, ...names] = ARGV;
if (!folder) {
    printerr('Usage: gjs -m tools/local-model-bench.js <folder of PNGs> [model…]');
    System.exit(2);
}

const extension = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const settings = localModelSettings(extension);
const server = await findServer(settings);
const models = await listModels(server);
const chosen = (names.length ? names : [settings.get_string('local-model-name')]).map(name => {
    if (names.length && !models.some(model => model.id === name))
        throw new Error(`Model is not installed: ${name}`);
    return pickModel(models, {name, vision: true});
});
const files = Gio.File.new_for_commandline_arg(folder).enumerate_children('standard::name,standard::type',
    Gio.FileQueryInfoFlags.NONE, null);
const images = [];
try {
    for (let file; (file = files.next_file(null));) {
        if (file.get_file_type() === Gio.FileType.REGULAR && /\.png$/i.test(file.get_name()))
            images.push(files.get_child(file));
    }
} finally {
    files.close(null);
}
if (!images.length) {
    printerr('The folder contains no PNG files.');
    System.exit(1);
}
let failed = false;
for (const image of images.sort((a, b) => a.get_basename().localeCompare(b.get_basename()))) {
    const [bytes] = image.load_bytes(null);
    for (const model of chosen) {
        const start = GLib.get_monotonic_time();
        let first = 0;
        try {
            const answer = await ask({server, model, messages: [{role: 'system', content: GLINT_PROMPT},
                {role: 'user', content: 'What is shown in this image?', images: [bytes], localOnly: true}],
                onDelta: text => {
                    if (!first && /[\p{L}\p{N}]/u.test(text))
                        first = GLib.get_monotonic_time();
                }});
            const words = answer.trim().split(/\s+/).filter(Boolean).length;
            const rate = first ? words / Math.max(0.001, (GLib.get_monotonic_time() - first) / 1e6) : 0;
            print(`${image.get_basename()} | ${model.id} | ${first ? ((first - start) / 1e6).toFixed(2) + ' s' : '—'} to first word | ${rate.toFixed(2)} words/s\n${answer}\n`);
        } catch (error) {
            failed = true;
            printerr(`${image.get_basename()} | ${model.id} | ${error.message}`);
        }
    }
}
System.exit(failed ? 1 : 0);
