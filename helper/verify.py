#!/usr/bin/python3 -I
"""Check the runtime files in a staged extension before it replaces GDM's copy."""

import argparse
import json
from pathlib import Path
import re
import sys

sys.dont_write_bytecode = True
if __package__:
    from .treehash import excluded, tree_files
else:
    # Isolated Python deliberately omits the script directory from sys.path.
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    from treehash import excluded, tree_files


# Tokenize strings before looking for imports, so comments and quoted examples
# of imports aren't mistaken for code. Re-exports use the same `from` syntax.
TOKENS = re.compile(
    r'(?P<comment>//[^\n]*|/\*[\s\S]*?\*/)'
    r'|(?P<string>\'(?:\\[\s\S]|[^\'\\])*\'|"(?:\\[\s\S]|[^"\\])*")'
    r'|(?P<template>`(?:\\[\s\S]|[^`\\])*`)'
    r'|(?P<word>[a-zA-Z_$][\w$]*)|(?P<punct>[^\s])'
)
PATH_TEMPLATE = re.compile(r'^\$\{\s*(?:[\w$]+\s*\.\s*)+path\s*\}/(.*)$', re.S)
INTERPOLATION = re.compile(r'\$\{[^{}]*\}')


def unescape(value):
    def replace(match):
        escape = match[1]
        if escape.startswith(('u', 'x')) and len(escape) > 1:
            return chr(int(escape[1:].strip('{}'), 16))
        return {'n': '\n', 'r': '\r', 't': '\t', 'b': '\b', 'f': '\f',
                'v': '\v', '0': '\0', '\n': '', '\r': '', '\r\n': ''}.get(escape, escape)

    return re.sub(r'\\(u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|\r\n|[\s\S])',
                  replace, value)


def references(text):
    """Yield (offset, path, relative_to_extension, has_interpolation)."""
    tokens = [match for match in TOKENS.finditer(text) if match.lastgroup != 'comment']
    for index, token in enumerate(tokens):
        if token.lastgroup == 'template':
            value = unescape(token[0][1:-1])
            if value.startswith('file://'):
                value = value[7:]
            match = PATH_TEMPLATE.fullmatch(value)
            if match:
                suffix = match[1]
                # Computed filenames (icons/${name}, for example) can only be
                # checked as a pattern. Literal suffixes must name a real file.
                pattern = INTERPOLATION.sub('*', suffix)
                yield token.start(), pattern, True, pattern != suffix

        if token.lastgroup != 'word' or token[0] not in ('import', 'from'):
            continue
        following = tokens[index + 1:index + 3]
        if token[0] == 'import' and following and following[0][0] == '(':
            following = following[1:]
        if not following or following[0].lastgroup not in ('string', 'template'):
            continue
        literal = following[0]
        value = unescape(literal[0][1:-1])
        if value.startswith(('./', '../')) and '${' not in value:
            yield literal.start(), value, False, False


def verify(root, stream=None):
    """Print every problem to stderr (or stream); return True when complete."""
    stream = sys.stderr if stream is None else stream
    root = Path(root).resolve()
    errors = []
    required_files = ('extension.js', 'metadata.json', 'stylesheet.css', 'prefs.js', 'schemas/gschemas.compiled',
                      'andromeda_pip.py', 'andromeda-model-server.py', 'data/model-server.json', 'lib/modelServer.js')
    # Login refresh can also verify an installed copy from before Dictation shipped.
    if (root / 'features/rambler.js').is_file():
        required_files += ('andromeda-rambler.py', 'rambler_cleanup.py', 'data/rambler-requirements.txt')
    if (root / 'lib/translationVoice.js').is_file():
        required_files += ('andromeda-voice.py', 'data/voice-requirements.txt')
    if (root / 'magic-pointer-local.js').is_file():
        required_files += tuple(f'local-answer/{name}.js' for name in ('answer', 'view', 'style', 'inputPrivacy'))
    for required in required_files:
        if not (root / required).is_file():
            errors.append(f'{required}: missing required runtime file')
    try:
        metadata = json.loads((root / 'metadata.json').read_text(encoding='utf-8'))
        if not isinstance(metadata, dict):
            raise ValueError('expected an object')
        for key in ('uuid', 'shell-version', 'settings-schema'):
            if not metadata.get(key):
                errors.append(f'metadata.json: missing {key}')
    except (OSError, ValueError, UnicodeError) as error:
        errors.append(f'metadata.json: {error}')
    try:
        files = tree_files(root)
    except (OSError, ValueError) as error:
        errors.append(str(error))
        files = []
    for relative in files:
        if relative.suffix != '.js':
            continue
        try:
            text = (root / relative).read_text(encoding='utf-8')
            for offset, reference, extension_path, pattern in references(text):
                base = root if extension_path else (root / relative).parent
                target = (base / reference).resolve()
                reason = None
                if not target.is_relative_to(root):
                    reason = 'outside the extension copy'
                elif excluded(target.relative_to(root)):
                    reason = 'excluded from the extension copy'
                elif pattern:
                    matches = base.glob(reference)
                    if not any(path.is_file() and path.resolve().is_relative_to(root)
                               and not excluded(path.relative_to(root)) for path in matches):
                        reason = 'no matching file in the extension copy'
                elif target.is_dir():
                    # A folder reference (an icon search path, for example) is
                    # complete when it ships at least one file.
                    if not any(path.is_file() and not excluded(path.relative_to(root))
                               for path in target.rglob('*')):
                        reason = 'empty folder in the extension copy'
                elif not target.is_file():
                    reason = 'missing file in the extension copy'
                if reason:
                    line = text.count('\n', 0, offset) + 1
                    errors.append(f'{relative}:{line}: {reference}: {reason}')
        except (OSError, ValueError, UnicodeError) as error:
            errors.append(f'{relative}: {error}')

    for error in errors:
        print(error, file=stream)
    return not errors


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('directory', type=Path)
    args = parser.parse_args()
    return 0 if verify(args.directory) else 1


if __name__ == '__main__':
    sys.exit(main())
