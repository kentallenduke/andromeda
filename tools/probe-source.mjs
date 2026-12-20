import Gio from 'gi://Gio';

export function probeSource() {
    const root = Gio.File.new_for_uri(import.meta.url).get_parent().resolve_relative_path('probe/probe-ext');
    const entries = root.get_child('steps').enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
    const steps = [];
    try {
        for (let info; (info = entries.next_file(null));) {
            const name = info.get_name();
            if (name.endsWith('.js'))
                steps.push(`steps/${name}`);
        }
    } finally {
        entries.close(null);
    }
    const decoder = new TextDecoder();
    return ['extension.js', 'common.js', ...steps.sort()]
        .map(file => decoder.decode(root.resolve_relative_path(file).load_contents(null)[1])).join('\n');
}
