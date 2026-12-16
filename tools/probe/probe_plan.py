"""Map changed source and stylesheet rules to named probe steps."""

from collections import defaultdict
from fnmatch import fnmatchcase
import json
from pathlib import Path
import re
import subprocess
from tempfile import NamedTemporaryFile

ROOT = Path(__file__).resolve().parents[2]
PROBE = 'tools/probe/probe-ext/extension.js'
COVERAGE = ROOT / 'tools/probe/coverage.json'
BUDGET = 240
CALL = re.compile(r'''\bstep\s*\(\s*['"]([^'"\n]+)['"]''')
FUNCTION = re.compile(r'^(?:async )?function (\w+)\(([^)]*)\).*?^}', re.M | re.S)
STEP_BODY = re.compile(r'''^( +)await step\(['"]([^'"\n]+)['"],[^\n]*'''
                       r'''(?:\n(?:\1 +[^\n]*|(?=\n)))*(?:\n\1}\);)?''', re.M)
FUNCTION_CALL = re.compile(r'\b(\w+)\s*\(')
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


def changed_steps(source, ranges):
    def overlaps(start, end):
        first = source.count('\n', 0, start) + 1
        last = source.count('\n', 0, end - 1) + 1
        return any(start <= last and first < start + count for start, count in ranges if count)

    functions = {match[1]: match for match in FUNCTION.finditer(source)}
    run = functions.pop('run', None)
    if not run:
        return set(), {}
    step_bodies = list(STEP_BODY.finditer(source, *run.span()))
    calls = {name: set(FUNCTION_CALL.findall(match[0])) & functions.keys() for name, match in functions.items()}
    step_calls = [(match[2], set(FUNCTION_CALL.findall(match[0]))) for match in step_bodies]

    def calling_steps(changed):
        if not changed:
            return set()
        while True:
            callers = {name for name, targets in calls.items() if targets & changed}
            if callers <= changed:
                return {name for name, targets in step_calls if targets & changed}
            changed.update(callers)

    changed = {name for name, match in functions.items() if overlaps(*match.span())}
    touched = calling_steps(changed) | {match[2] for match in step_bodies if overlaps(*match.span())}
    guarded, dispatcher, helpers = defaultdict(set), defaultdict(set), defaultdict(set)
    for start, end, condition, modes in mode_guards(source):
        if run.start() <= start < run.end():
            steps = {match[2] for match in step_bodies if match.start() < end and start < match.end()}
            changed_guard = overlaps(start, end)
            # A leading !mode branch already runs these steps in an ordinary lane.
            if condition.lstrip().startswith('!mode ||'):
                if changed_guard:
                    touched.update(steps)
                continue
            for mode in modes:
                dispatcher[mode].update(steps)
                if changed_guard:
                    guarded[mode].update(steps)
        elif overlaps(start, end):
            # A helper's mode parameter describes a variant, independent of PROBE_MODE.
            functions_in_guard = {name for name, match in functions.items()
                                  if match.start() <= start < match.end() and not MODE_PARAMETER.search(match[2])}
            if not functions_in_guard:
                continue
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
            if path not in ('stylesheet.css', PROBE):
                continue
            old = contents(path, before) if args else ''
            current = contents(path, after)
            if path == PROBE:
                added_steps.update(set(CALL.findall(current)) - set(CALL.findall(old)))
            for side, source in [(0, old), (2, current)]:
                ranges = [(int(h[side]), int(h[side + 1] or 1)) for h in hunks] if args else [(1, float('inf'))]
                if source and any(count for _, count in ranges):
                    if path == PROBE:
                        steps, modes = changed_steps(source, ranges)
                        touched.update(steps)
                        for mode, roots in modes.items():
                            guarded[mode].update(roots)
                    else:
                        classes.update(css_classes(source, ranges))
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
    names = set()
    reverse = importers() if any(path.startswith('lib/') for path in changes) else {}
    for path in changes:
        pending, seen = [path], set()
        while pending:
            candidate = pending.pop()
            if candidate in seen:
                continue
            seen.add(candidate)
            names.update(name for name, area in areas.items()
                         if any(fnmatchcase(candidate, glob) for glob in area['globs']))
            pending.extend(reverse.get(candidate, ()))
    css = set()
    for cls in classes:
        matches = [(len(prefix), name) for name, area in areas.items() for prefix in area['css']
                   if cls.startswith(prefix)]
        if matches:
            longest = max(length for length, _ in matches)
            css.update(name for length, name in matches if length == longest)
    return names | css, bool(css)


def probe_dispatch():
    return contents(PROBE, None).split('async function run() {', 1)[1].split('\n}\n', 1)[0]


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
    return (lane in area.get('lanes', LANES) and
            ('text_scale' not in area or area['text_scale'] == float(LANES[lane][2])))


def run_steps(mode, roots, steps):
    if roots and mode in GDM_MODES:
        roots = roots | {GDM_STARTUP}
    return step_closure(roots, steps)


def plan(base, override):
    data = json.loads(COVERAGE.read_text())
    changes = changed_files(base)
    if not changes:
        return None
    edits, classes, new, touched, guarded = diff_details(changes)
    areas = data['areas']
    names, css_hit = mapped_areas(changes, areas, classes)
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
    if not selected and not guarded:
        if not startup:
            raise ValueError('No startup step found in the probe')
        selected.add(startup)
    gdm_startup = GDM_STARTUP in touched or greeter_import_changed(changes)
    return names, broad, new, make_lanes(lanes, selected, new, steps, order, startup, guarded, gdm_startup,
                                        registry_changed)


def make_lanes(lanes, selected, new, steps, order, startup, guarded, gdm_startup, registry_changed):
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
        for mode in modes[mode_slots:]:
            deferred.update(groups.pop(mode) or {mode})

        def total():
            return sum(seconds(mode, roots) for mode, roots in groups.items())

        while total() > BUDGET:
            candidates = [(mode in guarded, name in new, -steps[name]['secs'][name], name, mode)
                          for mode, roots in groups.items() for name in roots
                          if (mode, name) not in required and
                          name not in step_closure(roots - {name}, steps)]
            _, _, _, name, mode = min(candidates)
            groups[mode].remove(name)
            deferred.add(name)

        if not any(groups.values()) and not unfiltered.intersection(groups):
            smoke = {'s2': {'qsEdit', 'overviewSnap'}, 'lt': {'largeTextSurfaces'}}
            for name in sorted(smoke.get(lane, {startup}) & steps.keys(), key=order.get):
                if (step_closure({name}, steps) <= eligible and
                        seconds('', groups[''] | {name}) <= BUDGET):
                    groups[''].add(name)
        ordered = [(mode, sorted(run_steps(mode, roots, steps), key=order.get), seconds(mode, roots))
                   for mode, roots in sorted(groups.items()) if roots or mode in unfiltered]
        mode_slots -= sum(mode not in plain_modes for mode, _, _ in ordered)
        plans.append((lane, ordered, sorted(deferred)))
    return plans
