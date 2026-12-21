"""Map changed source and stylesheet rules to named probe steps."""

from bisect import bisect_left
from collections import defaultdict
from fnmatch import fnmatchcase
from functools import lru_cache
import json
from pathlib import Path
import re
import subprocess
from tempfile import NamedTemporaryFile

ROOT = Path(__file__).resolve().parents[2]
PROBE_DIR = 'tools/probe/probe-ext'
PROBE = f'{PROBE_DIR}/extension.js'
COVERAGE = ROOT / 'tools/probe/coverage.json'
BUDGET = 240
CALL = re.compile(r'''\bstep\s*\(\s*['"]([^'"\n]+)['"]''')
IDENTIFIER = r'[a-zA-Z_$][\w$]*'
FUNCTION = re.compile(rf'^(?:export )?(?:async )?function\*?\s+({IDENTIFIER})\s*\(', re.M)
FUNCTION_BODY = re.compile(r'\s*\{')
STEP_BODY = re.compile(r'''^( +)await [^\n]*?\bstep\(['"]([^'"\n]+)['"],[^\n]*'''
                       r'''(?:\n(?:\1 +[^\n]*|(?=\n)))*(?:\n\1}\);)?''', re.M)
# Helpers declared at the top of run(); step() and check() are the harness itself, used by every step.
# Known limit: an edit inside a wrapper selects every step that uses the wrapper, even one whose arguments
# never reach the edited branch (withTaskbarProbeScale's taskbarPosition guard, a default parameter).
RUN_WRAPPER = re.compile(r'^    (?:const|let) (?!(?:step|check)\b)(\w+) = (?:async )?(?:\([^)\n]*\)|\w+) =>[^\n]*\n'
                         r'|^    (?:async )?function (?!(?:step|check)\b)(\w+)\([^\n]*\n', re.M)
PROBE_IMPORT = re.compile(r'^import[ \t]+([^;{\n]*?(?:\{[^}]*\})?)\s+from\b', re.M)
PROBE_IMPORT_SOURCE = re.compile(r'''(?:\s|/\*.*?\*/|//[^\n]*)*['"]([^'"\n]+)['"]''', re.S)
PROBE_EXPORT = re.compile(r'^export\s*\{([^}]+)\}\s*;', re.M)
PROBE_VARIABLE = re.compile(r'^(?:export )?(?:const|let)\s+', re.M)
JS_LITERAL = r'''//[^\n]*|/\*.*?\*/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`|''' + (
    r'''(?:(?<=[=(,;:!\[?])|(?<=\breturn))\s*/(?![/*])'''
    r'''(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\[\\\n])+/[a-z]*''')
JS_TEXT = re.compile(JS_LITERAL, re.S)
JS_INTERPOLATION = re.compile(JS_LITERAL + r'|[{}]', re.S)
JS_TEMPLATE = re.compile(r'(?:\\.|[^\\`$]|\$(?!\{))*(?:`|\$\{)', re.S)
JS_DELIMITER = re.compile(r'[(){}\[\],;=:]')
JS_LOCAL = re.compile(r'[{}]|\b(?:const|let|var|function\*?)\s+(?=[a-zA-Z_$\[{])')
JS_NAME = re.compile(IDENTIFIER)
JS_REFERENCE = re.compile(
    rf'(?<=[{{,])\s*{IDENTIFIER}\s*(?=:)|'
    rf'(?P<member>(?<!\.)\.(?!\.)\s*)?(?<![\w$])(?P<name>{IDENTIFIER})(?![\w$])'
    r'(?P<call>\s*(?:\?\.\s*)?\()?',
)
MODE = re.compile(r"^    if \((?:mode === '([\w-]+)'(?: \|\| mode === '[\w-]+')*|"
                  r"Main\.sessionMode\.currentMode === 'gdm')\)(?: \{\n(.*?)^    }|\n(        [^\n]+))",
                  re.M | re.S)
MODE_GUARD = re.compile(r'^(?P<indent> +)if \((?P<condition>[^\n]*?(?:\n(?P=indent) +(?=\S)[^\n]*?)*?)'
                        r'(?:\n(?P=indent))?\)(?P<brace> \{)?[ \t]*$', re.M)
MODE_VALUE = re.compile(r'''(?<![\w.])mode\s*===\s*['"]([\w-]+)['"]''')
MODE_PARAMETER = re.compile(r'(?:^|,)\s*mode\s*(?=[,=]|$)')
HUNK = re.compile(r'^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@', re.M)
RULE = re.compile(r'([^{}]+)\{[^{}]*\}')
CLASS = re.compile(r'\.([\w-]+)')
IMPORT = re.compile(r'''(?:\bfrom\s*|\bimport\s*(?:\(\s*)?)['"\x60]([^'"\x60\n]+)''')
STATIC_IMPORT = re.compile(
    r'''^[ \t]*(?:import|export)\s+(?:[^;'"]*?\bfrom\s*)?['"](\.[^'"\n]+)['"]''', re.M)
FEATURE_ENTRY = re.compile(
    r'''^[ \t]*\[\s*['"][^'"]+['"]\s*,\s*\[\s*['"]([^'"]+)['"][^\]]*\]\s*,\s*\[([^\]]*)\]''', re.M)
SIZE = re.compile(r'\b(?:scale_factor|set_size|translation_\w+|allocate\w*|[a-z_]*_allocate|get_preferred_\w+)\b'
                  r'|\b(?:\w+_)?(?:width|height)\s*(?::|[+\-*/]?=(?!=))')
TEXT = re.compile(r'\bSt\.Label\b|\b(?:font[\w-]*|text[-_]scal[\w-]*|text-[\w-]+'
                  r'|letter-spacing|line-height|bold[\s_-]*text|_saveOriginals)\b', re.I)
TEXT_CLASS = re.compile(r'(?:^|-)(?:font|label|text|title|subtitle)(?:-|$)')
OVERVIEW_ONLY = set('overviewPrebuild overviewStateRace desksRev3 desksDrag desksWindowDrag desksPreviewHover overviewSnap desksNewDeskPill '
                    'desksCardScale desksPreviewFade desksLeftWall overviewDeskExit overviewExitShift deskLabel deskSwipeFollow snapAssist snapLanding deskAi'.split())
GDM_MODES = ('gdm', 'gdm-card')
GDM_STARTUP = 'startupModules'
QUARTER_WORK_AREA_MODE = 'quarter-work-area'
LANES = {
    's1': ('1', '1366x768', '1'),
    's1667': ('1.6666667', '2560x1600', '1'),
    's2': ('2', '2560x1600', '1'),
    'lt': ('1.6666667', '2560x1600', '1.25'),
}
# Only with --scales, never in a plan or sweep: 1.5 needs a 3840x2160 output.
EXTRA_LANES = {'s15': ('1.5', '3840x2160', '1')}


def git(*args, quiet=False):
    return subprocess.run(['git', *args], cwd=ROOT, check=True, stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL if quiet else None,
                          encoding='utf-8', errors='surrogateescape').stdout


def write_coverage(path, data):
    # Keep one row per field so a timing refresh is easy to review.
    lines = ['{', f'  "broad": {json.dumps(data["broad"])},', '  "areas": {']
    for name, area in data['areas'].items():
        fields = ',\n'.join(f'      {json.dumps(key)}: {json.dumps(value)}' for key, value in area.items())
        lines.extend([f'    {json.dumps(name)}: {{', fields, '    },'])
    lines[-1] = lines[-1].rstrip(',')
    lines.extend(['  }', '}', ''])
    with NamedTemporaryFile(mode='w', dir=path.parent, delete=False) as temp:
        temp.write('\n'.join(lines))
    target = Path(temp.name)
    target.chmod(path.stat().st_mode & 0o777 if path.exists() else 0o644)
    target.replace(path)


def ignored(path):
    if path.endswith('.md') or path.startswith(('docs/', 'prefs/')):
        return True
    if path.startswith('tools/'):
        return not (path.startswith('tools/probe/probe-ext/') or
                    (path.startswith('tools/probe/') and path.count('/') == 2 and path.endswith('.js')))
    return path in ('prefsPages.js', 'prefsGalaxy.js', 'prefsShortcuts.js', 'lib/shortcutCatalog.js')


def changed_files(base):
    """Compare either the merge base with HEAD or an explicit range, plus local changes."""
    if '...' in base:
        left, right = base.split('...', 1)
        left = git('merge-base', left, right or 'HEAD').strip()
    elif '..' in base:
        left, right = base.split('..', 1)
    else:
        left, right = git('merge-base', base, 'HEAD').strip(), 'HEAD'
    changes = {}
    for before, after in [(left or 'HEAD', right or 'HEAD'), ('HEAD', None)]:
        args = ['diff', '--no-renames', before] + ([after] if after else [])
        for path in git(*args, '--name-only', '-z', '--').split('\0'):
            if path and not ignored(path):
                changes.setdefault(path, []).append((before, after, args))
    for path in git('ls-files', '--others', '--exclude-standard', '-z').split('\0'):
        if path and not ignored(path):
            changes[path] = [(None, None, None)]
    return changes


def contents(path, rev):
    if rev:
        try:
            return git('show', f'{rev}:{path}', quiet=True)
        except subprocess.CalledProcessError:
            return ''
    file = ROOT / path
    return file.read_text(errors='replace') if file.is_file() else ''


def probe_file(path):
    return path.startswith(f'{PROBE_DIR}/') and path.endswith('.js')


def probe_sources(rev):
    if rev:
        paths = git('ls-tree', '-r', '--name-only', '-z', rev, '--', PROBE_DIR).split('\0')
    else:
        paths = (path.relative_to(ROOT).as_posix() for path in (ROOT / PROBE_DIR).rglob('*.js'))
    return sorted(path for path in paths if probe_file(path))


@lru_cache(maxsize=256)
def probe_code(source):
    """Blank comments and literals while keeping offsets and template expressions."""
    parts, end = [], 0

    def blank(first, last):
        nonlocal end
        parts.extend((source[end:first], re.sub(r'[^\n]', ' ', source[first:last])))
        end = last

    def scan(pos, depth=0):
        while match := (JS_INTERPOLATION if depth else JS_TEXT).search(source, pos):
            pos = match.end()
            if match[0] == '{':
                depth += 1
            elif match[0] == '}':
                depth -= 1
                if not depth:
                    return pos
            else:
                blank(*match.span())
                if match[0] == '`':
                    while text := JS_TEMPLATE.match(source, pos):
                        pos = text.end()
                        if text[0].endswith('`'):
                            blank(text.start(), pos)
                            break
                        blank(text.start(), pos - 1)
                        pos = scan(pos, 1)
        return len(source)

    scan(0)
    return ''.join(parts) + source[end:]


def named_bindings(source):
    for item in source.split(','):
        names = item.split()
        if names:
            yield names[0], names[-1]


def probe_imports(path, source):
    code = probe_code(source)
    bindings = {}
    for match in PROBE_IMPORT.finditer(code):
        specifier = PROBE_IMPORT_SOURCE.match(source, match.end())
        if not specifier:
            continue
        target = local_import(path, specifier[1]) or specifier[1]
        clause = match[1].strip()
        if not clause.startswith(('{', '*')):
            default, _, clause = clause.partition(',')
            bindings[default.strip()] = (target, 'default')
            clause = clause.strip()
        for original, local in named_bindings(clause.strip('{}')):
            bindings[local] = (target, original)
    return bindings


def js_delimiters(source, start=0):
    depth = 0
    for match in JS_DELIMITER.finditer(source, start):
        token = match[0]
        if not depth:
            yield match
        if token in '([{':
            depth += 1
        elif token in ')]}':
            if not depth:
                break
            depth -= 1


def binding_names(source):
    """Read simple and destructured names from a declaration or parameter list."""
    start = 0
    commas = [match.start() for match in js_delimiters(source) if match[0] == ',']
    for end in (*commas, len(source)):
        part = source[start:end].strip().removeprefix('...').lstrip()
        start = end + 1
        for match in js_delimiters(part):
            if match[0] == '=':
                part = part[:match.start()].rstrip()
                break
            if match[0] == ':':
                part = part[match.end():].lstrip()
                break
        if part.startswith(('{', '[')):
            end = next((match.start() for match in js_delimiters(part, 1) if match[0] in ']}'), None)
            if end is not None:
                yield from binding_names(part[1:end])
        elif name := JS_NAME.match(part):
            yield name[0]


def probe_functions(code):
    for match in FUNCTION.finditer(code):
        first = match.end()
        last = next((item for item in js_delimiters(code, first) if item[0] == ')'), None)
        if last is not None and (body := FUNCTION_BODY.match(code, last.end())):
            end = next((item.end() for item in js_delimiters(code, body.end()) if item[0] == '}'), None)
            if end is not None:
                yield match[1], (match.start(), first, last.start(), end)


def variable_bindings(code, start):
    for match in js_delimiters(code, start):
        if match[0] in ',;)]}':
            binding = code[start:match.start()]
            first = start + len(binding) - len(binding.lstrip())
            for name in binding_names(binding):
                yield name, first, match.end()
            if match[0] != ',':
                break
            start = match.end()


def probe_variables(code):
    for declaration in PROBE_VARIABLE.finditer(code):
        for name, start, end in variable_bindings(code, declaration.end()):
            first = declaration.start() if not code[declaration.end():start].strip() else start
            yield name, first, end, start


def probe_references(code, names, parameters=()):
    # Record each block's local names before resolving references, including calls
    # that precede a nested function declaration.
    shadows = defaultdict(list)
    scopes = [(0, set(parameters))]
    for match in JS_LOCAL.finditer(code):
        if match[0] == '{':
            scopes.append((match.start(), set()))
        elif match[0] == '}':
            if len(scopes) > 1:
                start, locals_ = scopes.pop()
                for name in names & locals_:
                    shadows[name].append((start, match.end()))
        elif match[0].startswith('function'):
            scopes[-1][1].add(JS_NAME.match(code, match.end())[0])
        else:
            scopes[-1][1].update(name for name, _, _ in variable_bindings(code, match.end()))
    for start, locals_ in scopes:
        for name in names & locals_:
            shadows[name].append((start, len(code)))

    for match in JS_REFERENCE.finditer(code):
        name = match['name']
        pos = match.start('name')
        if name in names and not match['member'] and not any(start <= pos < end for start, end in shadows[name]):
            yield name, bool(match['call']), pos


def css_classes(source, ranges):
    # Preserve line offsets while excluding classes in comments and strings.
    source = re.sub(r'''/\*.*?\*/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*' ''',
                    lambda m: re.sub(r'[^\n]', ' ', m[0]), source, flags=re.S | re.X)
    classes, offset, line = set(), 0, 1
    for rule in RULE.finditer(source):
        line += source.count('\n', offset, rule.start())
        first = line + rule[1].count('\n', 0, len(rule[1]) - len(rule[1].lstrip()))
        last = line + rule[0].count('\n')
        if any(start <= last and first < start + count for start, count in ranges if count):
            classes.update(CLASS.findall(rule[1]))
        offset = rule.start()
    return classes


def mode_guards(source):
    for guard in MODE_GUARD.finditer(source):
        condition = guard['condition']
        modes = set(MODE_VALUE.findall(condition))
        if condition == "Main.sessionMode.currentMode === 'gdm'":
            modes.add('gdm')
        if not modes:
            continue
        # Probe bodies are indented, including continuation lines of unbraced statements.
        indent = len(guard['indent'])
        following = re.compile(rf'^ {{0,{indent}}}\S', re.M).search(source, guard.end() + 1)
        end = following.start() if following else len(source)
        if following and guard['brace'] and following[0].endswith('}'):
            end = following.end()
        start = guard.start()
        yield start, start + len(source[start:end].rstrip()), condition, modes


def overlaps(source, ranges, start, end):
    if not ranges:
        return False
    first = source.count('\n', 0, start) + 1
    last = source.count('\n', 0, end - 1) + 1
    return any(start <= last and first < start + count for start, count in ranges if count)


def changed_probe_steps(rev, edits, import_edits):
    # Resolve against the same revision as the edited line ranges.
    sources = {path: contents(path, rev) for path in probe_sources(rev)}
    codes = {path: probe_code(source) for path, source in sources.items()}
    functions = {(path, name): span for path, code in codes.items() for name, span in probe_functions(code)}
    variables = {(path, name): (start, end, value) for path, code in codes.items()
                 for name, start, end, value in probe_variables(code)}
    exports = {(path, exported): (path, local) for path, code in codes.items()
               for match in PROBE_EXPORT.finditer(code) for local, exported in named_bindings(match[1])}
    run = functions.pop((PROBE, 'run'), None)
    if not run:
        return set(), {}
    run_start, _, _, run_end = run

    bindings = {path: {name: exports.get(target, target) for name, target in probe_imports(path, source).items()}
                for path, source in sources.items()}
    declarations = functions.keys() | variables.keys()
    for path, name in declarations:
        bindings[path][name] = (path, name)
    for path, names in bindings.items():
        bindings[path] = {name: target for name, target in names.items()
                          if target in declarations or name in import_edits.get(path, ())}

    def targets(path, refs):
        for name, _, _ in refs:
            target = bindings[path][name]
            # A helper passed as a callback is a dependency too.
            if target in variables or target in functions:
                yield target

    changed = set()
    callers = defaultdict(set)
    for (path, name), (start, first, last, end) in functions.items():
        code = codes[path]
        refs = list(probe_references(code[first:end], bindings[path].keys(), binding_names(code[first:last])))
        if (overlaps(code, edits.get(path, ()), start, end) or
                any(local in import_edits.get(path, ()) for local, _, _ in refs)):
            changed.add((path, name))
        for target in targets(path, refs):
            callers[target].add((path, name))
    for (path, name), (start, end, value) in variables.items():
        code = codes[path]
        refs = list(probe_references(code[value:end], bindings[path].keys()))
        if (overlaps(code, edits.get(path, ()), start, end) or
                any(local in import_edits.get(path, ()) for local, _, _ in refs)):
            changed.add((path, name))
        for target in targets(path, refs):
            if target != (path, name):
                callers[target].add((path, name))

    step_bodies = list(STEP_BODY.finditer(sources[PROBE], run_start, run_end))
    refs = list(probe_references(codes[PROBE][run_start:run_end], bindings[PROBE].keys()))
    offsets = [run_start + offset for _, _, offset in refs]
    def span_refs(start, end):
        return refs[bisect_left(offsets, start):bisect_left(offsets, end)]

    def span_touched(start, end, refs_in_span):
        return (overlaps(sources[PROBE], edits.get(PROBE, ()), start, end) or
                any(name in import_edits.get(PROBE, ()) for name, _, _ in refs_in_span))

    # Wrappers declared in run() (checkedTaskbarStep, ...) pass their own references to the steps that use them.
    wrappers = {}
    for match in RUN_WRAPPER.finditer(sources[PROBE], run_start, run_end):
        end = match.end()
        for line in re.finditer(r'[^\n]*\n', sources[PROBE][end:run_end]):
            if not re.match(r'(?: {5}|\n)|    [})\]]', line[0]):
                break
            end = match.end() + line.end()
            if re.match(r'    [})\]]', line[0]):
                break
        wrapper_refs = span_refs(match.start(), end)
        wrappers[match[1] or match[2]] = [set(targets(PROBE, wrapper_refs)),
                                          span_touched(match.start(), end, wrapper_refs), sources[PROBE][match.start():end]]
    for _ in wrappers:
        for name, wrapper in wrappers.items():
            for other, (other_targets, other_touched, _) in wrappers.items():
                if other != name and re.search(rf'(?<![.\w$]){other}\b', wrapper[2]):
                    wrapper[0] |= other_targets
                    wrapper[1] = wrapper[1] or other_touched

    # Steps inside a wrapper's callback (withTaskbarProbeScale(..., async () => {...})) use it too.
    enclosing = defaultdict(list)
    for name in wrappers:
        for call in re.finditer(rf'^( +)[^\n]*(?<![.\w$]){name}\(', sources[PROBE][run_start:run_end], re.M):
            start = end = run_start + call.start()
            for line in re.finditer(r'[^\n]*\n', sources[PROBE][start:run_end]):
                if line.start() and not line[0].startswith(call[1] + ' ') and line[0].strip():
                    if re.match(rf'{call[1]}[}})\]]', line[0]):
                        end = start + line.end()
                    break
                end = start + line.end()
            enclosing[name].append((start, end))

    step_calls, touched = [], set()
    for match in step_bodies:
        refs_in_step = span_refs(*match.span())
        step_targets = set(targets(PROBE, refs_in_step))
        used = [wrapper for name, wrapper in wrappers.items()
                if re.search(rf'(?<![.\w$]){name}\b', match[0]) or
                any(start < match.start() < end for start, end in enclosing[name])]
        for wrapper_targets, _, _ in used:
            step_targets |= wrapper_targets
        step_calls.append((match[2], step_targets))
        if span_touched(*match.span(), refs_in_step) or any(touched_wrapper for _, touched_wrapper, _ in used):
            touched.add(match[2])

    def calling_steps(changed):
        pending = list(changed)
        while pending:
            new = callers[pending.pop()] - changed
            changed.update(new)
            pending.extend(new)
        return {name for name, targets in step_calls if targets & changed}

    touched.update(calling_steps(changed))
    guarded, dispatcher, helpers = defaultdict(set), defaultdict(set), defaultdict(set)
    for path in edits.keys() | {PROBE}:
        source = sources.get(path, '')
        for start, end, condition, modes in mode_guards(source):
            changed_guard = overlaps(source, edits.get(path, ()), start, end)
            if path == PROBE and run_start <= start < run_end:
                steps = {match[2] for match in step_bodies if match.start() < end and start < match.end()}
                # A leading !mode branch already runs these steps in an ordinary lane.
                if condition.lstrip().startswith('!mode ||'):
                    if changed_guard:
                        touched.update(steps)
                    continue
                for mode in modes:
                    dispatcher[mode].update(steps)
                    if changed_guard:
                        guarded[mode].update(steps)
            elif changed_guard:
                # A helper's mode parameter describes a variant, independent of PROBE_MODE.
                functions_in_guard = {key for key, (first, params, body, last) in functions.items()
                                      if key[0] == path and first <= start < last
                                      and not MODE_PARAMETER.search(source[params:body])}
                if functions_in_guard:
                    for mode in modes:
                        helpers[mode].update(functions_in_guard)
    for mode, names in helpers.items():
        guarded[mode].update(calling_steps(names))
    for mode, steps in guarded.items():
        if not steps:
            steps.update(dispatcher[mode])
    return touched, guarded


def diff_details(changes):
    edits, classes, added_steps, touched = [], set(), set(), set()
    guarded = defaultdict(set)
    probe_edits = defaultdict(lambda: defaultdict(list))
    probe_import_edits = defaultdict(lambda: defaultdict(set))
    for path, pairs in changes.items():
        if not path.endswith(('.js', '.mjs', '.css')):
            continue
        for before, after, args in pairs:
            patch = git(*args, '--no-ext-diff', '--no-textconv', '-U0', '--', path) if args else ''
            hunks = [match.groups() for match in HUNK.finditer(patch)]
            edits.extend(line[1:] for line in patch.splitlines()
                         if line.startswith(('+', '-')) and not line.startswith(('+++ ', '--- ')))
            if args is None:
                edits.append(contents(path, None))
            if path != 'stylesheet.css' and not probe_file(path):
                continue
            if path == PROBE:
                old = probe_dispatch(before) if args else ''
                current = probe_dispatch(after)
                added_steps.update(set(CALL.findall(current)) - set(CALL.findall(old)))
            if probe_file(path):
                old = probe_imports(path, contents(path, before)) if args else {}
                current = probe_imports(path, contents(path, after))
                rebound = {name for name in old.keys() | current.keys() if old.get(name) != current.get(name)}
            for side, rev in ((0, before), (2, after)) if args else ((2, None),):
                ranges = [(int(h[side]), int(h[side + 1] or 1)) for h in hunks] if args else [(1, float('inf'))]
                if not any(count for _, count in ranges):
                    continue
                if path == 'stylesheet.css':
                    classes.update(css_classes(contents(path, rev), ranges))
                else:
                    probe_edits[rev][path].extend(ranges)
                    probe_import_edits[rev][path].update(rebound & (old if side == 0 else current).keys())
    for rev, ranges in probe_edits.items():
        steps, modes = changed_probe_steps(rev, ranges, probe_import_edits[rev])
        touched.update(steps)
        for mode, roots in modes.items():
            guarded[mode].update(roots)
    return '\n'.join(edits), classes, added_steps, touched, guarded


def local_import(path, specifier):
    if specifier.startswith('.'):
        resolved = (ROOT / path).parent.joinpath(specifier).resolve()
        return resolved.relative_to(ROOT).as_posix() if resolved.is_relative_to(ROOT) else None
    if specifier.startswith('file://${'):
        return specifier.partition('}/')[2]
    return None


def greeter_import_changed(changes):
    if 'extension.js' in changes:
        return True
    if not any(path.endswith(('.js', '.mjs')) for path in changes):
        return False
    source = contents('extension.js', None)
    registry = source.partition('const FEATURES = [')[2].partition('\n];')[0]
    pending = [f'features/{path}' for path, modes in FEATURE_ENTRY.findall(registry)
               if re.search(r'''['"]gdm['"]''', modes)]
    # Match the startup probe's graph: the entry point also loads runtime libs
    # lazily, while the registered GDM features contribute their static imports.
    imports = set(STATIC_IMPORT.findall(source))
    imports.update(item for item in IMPORT.findall(source) if item.startswith('./lib/'))
    pending.extend(local_import('extension.js', item) for item in imports)
    seen = set()
    while pending:
        path = pending.pop()
        if path in changes:
            return True
        if path is None or path in seen:
            continue
        seen.add(path)
        pending.extend(local_import(path, item) for item in STATIC_IMPORT.findall(contents(path, None)))
    return False


def importers():
    result = defaultdict(set)
    files = set(git('ls-files', '-co', '--exclude-standard', '-z').split('\0'))
    for path in files:
        if not path.endswith('.js') or ignored(path):
            continue
        for item in IMPORT.findall(contents(path, None)):
            target = local_import(path, item)
            if target and target.startswith('lib/'):
                result[target].add(path)
    return result


def mapped_areas(changes, areas, classes):
    names, direct = set(), set()
    reverse = importers() if any(path.startswith('lib/') for path in changes) else {}
    for path in changes:
        pending, seen = [path], set()
        while pending:
            candidate = pending.pop()
            if candidate in seen:
                continue
            seen.add(candidate)
            hits = {name for name, area in areas.items()
                    if any(fnmatchcase(candidate, glob) for glob in area['globs'])}
            names.update(hits)
            if candidate == path:
                direct.update(hits)
            pending.extend(reverse.get(candidate, ()))
    css = set()
    for cls in classes:
        matches = [(len(prefix), name) for name, area in areas.items() for prefix in area['css']
                   if cls.startswith(prefix)]
        if matches:
            longest = max(length for length, _ in matches)
            css.update(name for length, name in matches if length == longest)
    return names | css, bool(css), direct | css


def probe_dispatch(rev=None):
    return contents(PROBE, rev).partition('async function run() {')[2].partition('\n}\n')[0]


def probe_metadata(run=None):
    if run is None:
        run = probe_dispatch()
    order = {name: i for i, name in enumerate(CALL.findall(run))}
    mode_only = {}
    normal = run
    for match in MODE.finditer(run):
        mode_only.update((name, match[1] or 'gdm') for name in CALL.findall(match[2] or match[3]))
        normal = normal.replace(match[0], '')
    for name in CALL.findall(normal):
        mode_only.pop(name, None)
    startup = next((name for name in (GDM_STARTUP, *order) if 'startup' in name.lower() and name in order), None)
    if not startup:
        startup = next((name for name in ('animationScale', *CALL.findall(normal)) if name in order), None)
    return order, mode_only, startup


def step_closure(roots, steps):
    added, stack = set(roots), list(roots)
    while stack:
        name = stack.pop()
        if name not in steps:
            raise ValueError(f'Add probe step {name} to coverage.json or remove its stale reference')
        for need in steps[name]['needs']:
            if need not in added:
                added.add(need)
                stack.append(need)
    return added


def step_supported(area, lane):
    return (lane in area.get('lanes', {**LANES, **EXTRA_LANES}) and
            ('text_scale' not in area or area['text_scale'] == float({**LANES, **EXTRA_LANES}[lane][2])))


def run_steps(mode, roots, steps):
    if roots and mode in GDM_MODES:
        roots = roots | {GDM_STARTUP}
    return step_closure(roots, steps)


def plan(base, override, only=None):
    data = json.loads(COVERAGE.read_text())
    changes = changed_files(base)
    if not changes and not only:
        return None
    edits, classes, new, touched, guarded = diff_details(changes)
    areas = data['areas']
    names, css_hit, direct = mapped_areas(changes, areas, classes)
    registry_changed = 'extension.js' in changes
    # Glass spans several unrelated surfaces. Keep each surface's existing targeted checks.
    broad = (len(names - {'frosted-glass'}) > 4 or ('stylesheet.css' in changes and not css_hit)
             or registry_changed or 'metadata.json' in changes)
    run = probe_dispatch()
    order, inferred_modes, startup = probe_metadata(run)
    if guarded.get('gdm'):
        # A renamed GDM call can leave its old name in the diff's guarded routes.
        live_gdm = {name for match in MODE.finditer(run) if match[1] is None
                    for name in CALL.findall(match[2] or match[3])}
        guarded['gdm'].intersection_update(live_gdm)
        if not guarded['gdm']:
            del guarded['gdm']
    steps = {name: area for area in areas.values() for name in area['steps'] if name in order}
    for name, mode in inferred_modes.items():
        if name in steps and not steps[name]['modes']:
            steps[name] = steps[name] | {'modes': [mode]}
    new &= order.keys()
    # A step whose own module changed checks that change: run it (and budget it like a new
    # step) even in a broad plan.
    new |= {name for name in steps if f'tools/probe/{name}.js' in changes}
    for name in (new | {startup}) - steps.keys() - {None}:
        mode = inferred_modes.get(name)
        steps[name] = dict(modes=[mode] if mode else [], scaled=False, needs=[], secs={name: 30})
    selected = set(data['broad']) if broad else {step for name in names for step in areas[name]['steps']}
    # A broad plan's fixed set can miss the areas the diff edits directly; list them for --steps.
    own = {step for name in direct for step in areas[name]['steps']} if broad else set()
    if 'frosted-glass' in names:
        selected.update(areas['frosted-glass']['steps'])
    # Title coverage shares the taskbar-position mapping. Keep the dedicated run
    # in broad plans when the taskbar or its title logic is edited directly.
    if ((not broad and 'taskbar-position' in names) or
            changes.keys() & {'features/taskbar.js', 'lib/taskbarTitles.js'}):
        selected.update(areas['taskbar-titles']['steps'])
    if registry_changed:
        guarded['unlock-animation'].add('unlockAnimation')
    selected = (selected | new | touched) & order.keys()
    for roots in guarded.values():
        roots.intersection_update(order)
        selected.update(roots)
    lanes = override or ['s1667']
    if override is None and selected:
        if any(path.endswith('.css') for path in changes) or SIZE.search(edits):
            lanes.append('s2')
        if (TEXT.search(edits) or any(TEXT_CLASS.search(name) for name in classes) or
                any('text_scale' in steps[name] for name in selected)):
            lanes.append('lt')
    budget = BUDGET
    if only:
        # Explicit steps: run exactly these (and what they need), unbudgeted.
        unknown = only - order.keys()
        if unknown:
            raise ValueError(f'Unknown probe steps: {", ".join(sorted(unknown))}')
        selected, guarded, own, budget = set(only), {}, set(), float('inf')
        broad = registry_changed = False
        # Without --scales, each step runs on s1667 or else the first lane it supports.
        lanes = override or sorted({next((lane for lane in ('s1667', *LANES) if step_supported(steps[name], lane)), 's1667')
                                    for name in only}, key=list(LANES).index)
    if not selected and not guarded:
        if not startup:
            raise ValueError('No startup step found in the probe')
        selected.add(startup)
    gdm_startup = not only and (GDM_STARTUP in touched or greeter_import_changed(changes))
    return names, broad, new, make_lanes(lanes, selected, new, steps, order, startup, guarded, gdm_startup,
                                        registry_changed, budget), sorted(own & order.keys())


def unscheduled(only, lanes):
    """Requested steps that no lane runs."""
    ran = {step for _, runs, _ in lanes for _, steps, _ in runs for step in steps}
    return sorted(set(only) - ran)


def make_lanes(lanes, selected, new, steps, order, startup, guarded, gdm_startup, registry_changed,
               budget=BUDGET):
    plans = []
    mode_slots = 2
    # The quarter fixture needs its own display, even across multiple scale lanes.
    plain_modes = {'', QUARTER_WORK_AREA_MODE}
    routed = set().union(*guarded.values())
    routes = defaultdict(set, {mode: roots.copy() for mode, roots in guarded.items()})
    for name in selected - routed:
        routes[next(iter(steps[name]['modes']), '')].add(name)
    for lane in lanes:
        scaled = lane in ('s2', 'lt')
        eligible = {name for name, area in steps.items()
                    if step_supported(area, lane) and (not scaled or area['scaled'])}
        deferred, groups = set(), defaultdict(set)
        unfiltered = {mode for mode, roots in guarded.items() if not roots and not scaled}
        for mode, roots in routes.items():
            if mode in unfiltered:
                groups[mode] = set()
                continue
            for name in roots & eligible:
                if step_closure({name}, steps) <= eligible:
                    groups[mode].add(name)
                else:
                    deferred.add(name)

        required_mode = None
        if gdm_startup and lane == lanes[0]:
            required_mode = next((mode for mode in GDM_MODES if mode in groups), 'gdm')
            if required_mode not in unfiltered:
                groups[required_mode].add(GDM_STARTUP)
        required = {(required_mode, GDM_STARTUP)}
        if registry_changed and 'unlockAnimation' in groups.get('unlock-animation', ()):
            required.add(('unlock-animation', 'unlockAnimation'))
        if 'quarterWorkArea' in groups.get(QUARTER_WORK_AREA_MODE, ()):
            required.add((QUARTER_WORK_AREA_MODE, 'quarterWorkArea'))
        required_modes = {mode for mode, _ in required}

        def seconds(mode, roots):
            if mode in unfiltered:
                return 30
            return sum(steps[name]['secs'][name] for name in run_steps(mode, roots, steps))

        # Prioritize registry timing checks, then edited guards and new steps.
        modes = sorted((name for name in groups if name not in plain_modes),
                       key=lambda name: (name not in required_modes, name not in guarded,
                                         not bool(groups[name] & new), -len(groups[name]), name))
        for mode in modes[mode_slots if budget == BUDGET else len(modes):]:
            deferred.update(groups.pop(mode) or {mode})

        def total():
            return sum(seconds(mode, roots) for mode, roots in groups.items())

        while total() > budget:
            candidates = [(mode in guarded, name in new, -steps[name]['secs'][name], name, mode)
                          for mode, roots in groups.items() for name in roots
                          if (mode, name) not in required and
                          name not in step_closure(roots - {name}, steps)]
            *_, name, mode = min(candidates)
            groups[mode].remove(name)
            deferred.add(name)

        if budget == BUDGET and not any(groups.values()) and not unfiltered.intersection(groups):
            smoke = {'s2': {'qsEdit', 'overviewSnap'}, 'lt': {'largeTextSurfaces'}}
            for name in sorted(smoke.get(lane, {startup}) & steps.keys(), key=order.get):
                if (step_closure({name}, steps) <= eligible and
                        seconds('', groups[''] | {name}) <= budget):
                    groups[''].add(name)
        ordered = [(mode, sorted(run_steps(mode, roots, steps), key=order.get), seconds(mode, roots))
                   for mode, roots in sorted(groups.items()) if roots or mode in unfiltered]
        mode_slots -= sum(mode not in plain_modes for mode, _, _ in ordered)
        plans.append((lane, ordered, sorted(deferred)))
    return plans
