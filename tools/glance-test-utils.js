import Gio from 'gi://Gio';

import {singleLineText} from '../lib/widgets/text.js';

export function glanceJoinTestApi(St, Clutter, Pango) {
    const file = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().resolve_relative_path('lib/glanceSource.js');
    const source = new TextDecoder().decode(file.load_contents(null)[1]);
    const helpers = source.slice(source.indexOf('export function glanceJoinButton'), source.indexOf('const GlanceSource'))
        .replaceAll('export function', 'function');
    return new Function('St', 'Clutter', 'Pango', 'stable', 'singleLineText',
        `${helpers}; return {glanceJoinButton, syncGlanceJoinButton};`)(
        St, Clutter, Pango, actor => { actor.add_accessible_state(); return actor; }, singleLineText);
}
