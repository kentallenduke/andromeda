// Bind the real motion helpers for source-isolated, display-free GJS tests.
import Gio from 'gi://Gio';

const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const source = new TextDecoder().decode(root.resolve_relative_path('lib/motion.js').load_contents(null)[1]);
const names = [...source.matchAll(/^export (?:class|const|function) (\w+)/gm)].map(match => match[1]);
const bindings = new Function('Clutter', 'St', 'setTimelineBezier',
    source.replace(/^import .*;\n/gm, '').replace(/^export /gm, '') + `\nreturn {${names.join(',')}};`)(
    {AnimationMode: {CUBIC_BEZIER: 3}}, {Settings: {get: () => ({slow_down_factor: 1})}},
    (transition, ...points) => { transition.bezier = points; });
Object.assign(globalThis, bindings);
globalThis.adjustAnimationTime = ms => ms;
