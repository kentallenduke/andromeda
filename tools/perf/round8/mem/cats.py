#!/usr/bin/python3
# cats.py <stacks.txt> [<base.txt>]: live malloc bytes by category (requested bytes + 16 B per allocation), optionally minus a base dump.
import sys, re, subprocess, collections, os
sys.argv = [sys.argv[0]] + sys.argv[1:]
import importlib.util
CATS = [
    ('css themes (libcroco in St)', r'`cr_|st_theme_load|st_theme_constructed|parse_stylesheet'),
    ('js parser temp (LifoAlloc)', r'LifoAlloc'),
    ('js source text', r'gjs_string_get_char16_data|UTF8CharsToNewTwoByte|UTF8CharsToNewLatin1|SourceCompression|ScriptSource'),
    ('js bytecode, scripts, scopes, jit', r'ImmutableScriptData|ScriptData|JitScript|BaselineScript|IonScript|ScopeStencil|Stencil|jit::|BytecodeEmitter|SharedShape|PropMap|AtomChars|Atom|ImportEntry|IndirectBindingMap|ModuleObject'),
    ('js strings, typed arrays, buffers', r'JSRope|NewStringCopy|StringBuilder|ArrayBuffer|gjs_encode|gjs_string_to_utf8|Nursery|JSString|InflateString|js::.*String'),
    ('gio/glib byte buffers (streams, file contents, GBytes)', r'g_memory_output_stream|load_contents|g_bytes_new|g_bytes_unref_to_data|g_byte_array|g_input_stream_read|g_file_get_contents|gdk_pixbuf|glycin'),
    ('gobject instances, closures, signals, gjs wrappers', r'g_type_create_instance|closure|g_signal|g_object_|ObjectInstance|datalist|g_param|g_bsearch|weak_ref|toggle'),
    ('clutter / st / mutter actors and layout', r'libmutter|libst-51|clutter_|libshell'),
    ('mesa (shaders, GL objects)', r'libgallium|libEGL|libGL'),
    ('text: pango, harfbuzz, freetype, fontconfig, cairo', r'pango|harfbuzz|freetype|fontconfig|cairo'),
    ('glib other (hash tables, variants, strings, lists)', r'libglib|libgio|libgobject'),
    ('other js engine', r'libmozjs|libgjs'),
]
CATS = [(n, re.compile(r)) for n, r in CATS]
spec = importlib.util.spec_from_file_location('st', os.path.join(os.path.dirname(__file__), 'stacks.py'))
def cats(path):
    out = subprocess.run([sys.executable, os.path.join(os.path.dirname(__file__), 'stacks.py'), path, '--depth', '22', '-n', '100000000'], capture_output=True, text=True).stdout
    tot = collections.Counter(); cnt = collections.Counter()
    for line in out.split('\n')[2:]:
        m = re.match(r'\s*(-?[\d.]+) MB\s+(-?\d+)\s+(.*)', line)
        if not m: continue
        chain = m.group(3)
        for name, rx in CATS:
            if rx.search(chain): break
        else: name = 'other'
        tot[name] += float(m.group(1)); cnt[name] += int(m.group(2))
    return tot, cnt
t, c = cats(sys.argv[1])
if len(sys.argv) > 2:
    bt, bc = cats(sys.argv[2])
    for k in set(t) | set(bt): t[k] -= bt.get(k, 0); c[k] -= bc.get(k, 0)
print(f'{"MB+ovh":>8} {"MB req":>8} {"allocs":>9}  category')
rows = sorted(t, key=lambda k: -(t[k] + c[k] * 16 / 1048576))
for k in rows: print(f'{t[k] + c[k]*16/1048576:8.1f} {t[k]:8.1f} {c[k]:9d}  {k}')
print(f'{sum(t.values()) + sum(c.values())*16/1048576:8.1f} {sum(t.values()):8.1f} {sum(c.values()):9d}  TOTAL')
