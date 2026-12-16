import Cogl from 'gi://Cogl';
import GObject from 'gi://GObject';

export function registerShader(klass, declarations, body) {
    // Cogl keys programs by snippet identity. Keep one per GObject type.
    let snippet;
    Object.defineProperty(klass.prototype, 'vfunc_get_static_snippet', {value() {
        if (!snippet) {
            snippet = Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, declarations, null);
            snippet.set_replace(body);
        }
        return snippet;
    }});
    return GObject.registerClass(klass);
}
