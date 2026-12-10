// Bind the real helper to each source-isolated test's Main/St/GLib fakes.
import Gio from 'gi://Gio';

const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const source = new TextDecoder().decode(root.resolve_relative_path('lib/shellStyle.js').load_contents(null)[1]);
export const shellStyleBindings = `const {isLightShell, wantsLightClass, usesStaticColors, wantsLightShell, stockStyleVariant, setDynamicShell, setShellVariant, connectShellStyle, disconnectShellStyle} = (() => {
    const Meta = {LaterType: {BEFORE_REDRAW: 'before-redraw'}};
    const laters = typeof shellStyleLaters !== 'undefined' && shellStyleLaters || {
        add: (_type, callback) => GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, callback),
        remove: id => GLib.source_remove(id),
    };
    const global = {compositor: {get_laters: () => laters}};
    ${source.replace(/^import .*;\n/gm, '').replace(/^export /gm, '')}
    return {isLightShell, wantsLightClass, usesStaticColors, wantsLightShell, stockStyleVariant, setDynamicShell, setShellVariant, connectShellStyle, disconnectShellStyle};
})();`;

export function shellStyleTestApi(Main, St, GLib, laters) {
    return new Function('Main', 'St', 'GLib', 'shellStyleLaters', shellStyleBindings +
        '\nreturn {isLightShell, wantsLightClass, usesStaticColors, wantsLightShell, stockStyleVariant, setDynamicShell, setShellVariant, connectShellStyle, disconnectShellStyle};')(Main, St, GLib, laters);
}
