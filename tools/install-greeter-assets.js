// The admin helper validates greeter palettes here under the installing user's uid.
import Gio from 'gi://Gio';
import System from 'system';

const here = Gio.File.new_for_uri(import.meta.url).get_parent();

if (['--validate', '--check-image'].includes(ARGV[0])) {
    let library = here.get_child('greeterTheme.js');
    if (here.get_basename() === 'tools' && !library.query_exists(null))
        library = here.get_parent().get_child('lib/greeterTheme.js');
    const {GREETER_ROLES, GREETER_OPTIONAL_ROLES, validateShellTheme, greeterImageFits} =
        await import(library.get_uri());
    if (ARGV[0] === '--check-image')
        System.exit(greeterImageFits(Gio.File.new_for_path(ARGV[1])) ? 0 : 1);
    const [, bytes] = Gio.File.new_for_path('/dev/stdin').load_contents(null);
    const text = new TextDecoder().decode(bytes);
    let data;
    try {
        data = JSON.parse(text);
    } catch (error) {
        if (!(error instanceof SyntaxError))
            throw error;
    }
    const roles = data?.version === 1
        ? [...GREETER_ROLES, ...GREETER_OPTIONAL_ROLES.filter(role => Object.hasOwn(data, role))]
        : null;
    if (!roles?.every(role => typeof data[role] === 'string' && /^#[0-9a-f]{6}$/i.test(data[role]))) {
        print('null');
        System.exit(0);
    }

    // Let the unprivileged reader decode the URI directly to filesystem bytes.
    const palette = {version: 1, ...Object.fromEntries(roles.map(role => [role, data[role]]))};
    const theme = validateShellTheme(data.theme);
    if (theme)
        palette.theme = theme;
    if (typeof data.blur === 'boolean')
        palette.blur = data.blur;
    const uri = data.wallpaperUri;
    print(JSON.stringify([palette, typeof uri === 'string' && uri.startsWith('file:') ? uri : '']));
} else {
    const [source, destination] = ARGV;
    if (!source || !destination)
        throw new Error('Usage: install-greeter-assets.js <palette-export> <destination>');
    let helper = here.get_child('andromeda-admin');
    if (!helper.query_exists(null))
        helper = here.get_parent().resolve_relative_path('helper/andromeda-admin');
    Gio.Subprocess.new(['python3', '-I', helper.get_path(), '--copy-greeter-assets',
        source, destination], Gio.SubprocessFlags.NONE).wait_check(null);
}
