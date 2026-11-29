#!/usr/bin/python3 -I
"""Checks that every relative named import resolves to an export (ESLint doesn't)."""
import pathlib, re, sys
root = pathlib.Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else pathlib.Path(__file__).resolve().parent.parent
skip = ('node_modules', 'lib/material-color-utilities', 'lib/qrcodegen')
imp = re.compile(r'import\s*\{([^}]*)\}\s*from\s*[\'"](\.[^\'"]+)[\'"]', re.S)
dyn = re.compile(r'const\s*\{([^}]*)\}\s*=\s*await\s+import\([\'"`](\.[^\'"`]+)[\'"`]\)', re.S)
def exports(path, seen=None):
    seen = seen or set()
    if path in seen:
        return set()
    seen.add(path)
    s = path.read_text()
    names = set(re.findall(r'export\s+(?:async\s+)?(?:const|let|var|function\*?|class)\s+([A-Za-z_$][\w$]*)', s))
    for group in re.findall(r'export\s+(?:const|let|var)\s*\{([^}]*)\}', s) + re.findall(r'export\s*\{([^}]*)\}', s):
        for part in group.split(','):
            part = part.strip()
            if part:
                names.add(part.split(' as ')[-1].strip())
    for spec in re.findall(r'export\s*\*\s*from\s*[\'"](\.[^\'"]+)[\'"]', s):
        target = (path.parent / spec).resolve()
        if target.exists():
            names |= exports(target, seen)
    if re.search(r'export\s+default', s):
        names.add('default')
    return names
bad = 0
for f in root.rglob('*.js'):
    rel = f.relative_to(root).as_posix()
    if any(rel.startswith(p) or f'/{p}' in rel for p in skip):
        continue
    text = f.read_text()
    for rx in (imp, dyn):
        for names, spec in rx.findall(text):
            target = (f.parent / spec).resolve()
            if not target.exists():
                print(f'{rel}: missing module {spec}'); bad += 1; continue
            have = exports(target)
            for name in names.split(','):
                name = name.strip().split(' as ')[0].strip()
                if name and name not in have:
                    print(f'{rel}: {spec} has no export {name}'); bad += 1
sys.exit(1 if bad else 0)
