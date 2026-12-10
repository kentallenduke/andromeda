// Display-free checks for the St opacity guard and actor helper.
import Gio from 'gi://Gio';

import {dimWhenInsensitive} from '../lib/insensitiveOpacity.js';

const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const [, bytes] = root.get_child('stylesheet.css').load_contents(null);
const css = new TextDecoder().decode(bytes).replace(/\/\*[\s\S]*?\*\//g, ' ');
if (/(^|[;{\s])opacity\s*:/i.test(css))
    throw new Error('stylesheet.css declares opacity, which St ignores');

const assert = (condition, message) => {
    if (!condition)
        throw new Error(message);
};

for (const [reactive, fraction, dimmed] of [[true, 0.4, 102], [false, 0.38, 97]]) {
    let update;
    const actor = {reactive, connectObject(signal, callback, owner) {
        assert(signal === 'notify::reactive' && owner === this, 'Track reactivity for the actor lifetime');
        update = callback;
    }};
    dimWhenInsensitive(actor, fraction);
    assert(actor.opacity === (reactive ? 255 : dimmed), 'Sync the initial state with rounding');
    actor.reactive = !reactive;
    update();
    assert(actor.opacity === (reactive ? dimmed : 255), 'Sync on a reactivity change');
    actor.reactive = reactive;
    update();
    assert(actor.opacity === (reactive ? 255 : dimmed), 'Restore opacity on the reverse change');
}

print('St CSS opacity guard and actor helper: PASS');
