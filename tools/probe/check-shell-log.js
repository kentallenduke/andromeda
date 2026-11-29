import GLib from 'gi://GLib';
import System from 'system';

import {shellErrorLines} from './probe-ext/shellLog.js';

const [path, pattern] = ARGV;
const [, bytes] = GLib.file_get_contents(path);
const contents = new TextDecoder().decode(bytes);
const errors = shellErrorLines(contents, pattern ? new RegExp(pattern)
    : /JS ERROR|CRITICAL|already disposed|Finalizing Gjs_FixedFrame|(Gdk|Gtk)-WARNING.*runtime check failed/,
{ignoreStockShutdown: !pattern});
if (errors.length) {
    print(errors.join('\n'));
    System.exit(1);
}
