#!/usr/bin/env python3
"""Apply the role's tool rules to one agy PreToolUse payload."""

import json
import os
from pathlib import Path
import re
import shlex
import sys
import traceback


READ_ROLES = {'review', 'quick'}
BUILD_ROLES = {'build', 'fix'}
READ_TOOLS = {'read_file', 'view_file', 'list_dir', 'grep_search', 'find_by_name',
              'command_status', 'finish', 'wait', 'wait_5_seconds', 'list_permissions',
              'read_url_content', 'search_web', 'read_resource', 'list_resources'}
EDIT_TOOLS = {'edit_file', 'write_file', 'write_to_file', 'replace_file_content',
              'multi_replace_file_content', 'sed_file', 'notebook_edit', 'delete_file'}
PATH_ARGS = ('Path', 'TargetFile', 'AbsolutePath', 'FilePath')
SHELL_SYNTAX = re.compile(r"""'[^']*'|"(?:\\.|[^"\\])*"|\\[^\n]|&&|\|\||[;&|\n]|[<>()`$]""")
SHELL_SEPARATORS = {';', '&', '|', '&&', '||', '\n'}
DOUBLE_QUOTED = re.compile(r'\\.|([$`])')
# Plain sed is allowed for common reads. GNU sed --sandbox also allows more
# complex scripts while disabling execute and file-writing commands.
SED_ADDRESS = r'(?:\d+|\$|/(?:\\.|[^/\\])*/)'
SED_RANGE = rf'(?:{SED_ADDRESS}(?:,(?:{SED_ADDRESS}|\+\d+))?\s*!?\s*)?'
SED_READ = re.compile(rf'{SED_RANGE}(?:[pPdDnlNqQ=]|s([/#|:@%_~])'
                      r'(?:\\.|(?!\1)[^\\])*\1(?:\\.|(?!\1)[^\\])*\1[gp0-9]*)')


def protected_path(path):
    return (path.parts[:1] in {('.git',), ('.agents',)}
            or path.parts[:2] in {('tools', 'unit_suite.py'), ('tools', 'probe'),
                                  ('tools', 'run-unit-tests.sh'), ('tools', 'lint.sh')}
            or (len(path.parts) >= 2 and path.parts[0] == 'tools'
                and path.parts[1].startswith('agy-')))


def edit_denial(args, worktree):
    paths = [args[key] for key in PATH_ARGS if args.get(key)]
    if not paths:
        return 'edit is missing a worktree path'
    for path in paths:
        if not isinstance(path, str):
            return 'edit has an invalid worktree path'
        target = worktree / path
        resolved = target.resolve()
        if not resolved.is_relative_to(worktree):
            return 'edit path is outside the worktree'
        for candidate in (Path(os.path.abspath(target)), resolved):
            if candidate.is_relative_to(worktree) and protected_path(candidate.relative_to(worktree)):
                return 'edit path is protected by the harness'
    return None


def sed_denial(args):
    scripts = []
    sandbox = bool(args and args[0] == '--sandbox')
    options = True
    explicit_script = False
    while args:
        arg, *args = args
        if options and arg == '--':
            options = False
        elif options and arg.startswith('-') and arg != '-':
            if arg in ('--sandbox', '--quiet', '--silent', '--posix', '--regexp-extended',
                       '--unbuffered', '--null-data', '--binary') or re.fullmatch(r'-[nEruszb]+', arg):
                continue
            elif match := re.fullmatch(r'-(?:[nEruszb]*)([ef])(.*)|--(expression|file)(?:=(.*))?', arg):
                short, value, long, long_value = match.groups()
                value = value or long_value
                if value is None and args:
                    value, *args = args
                scripts.append(value if short == 'e' or long == 'expression' else None)
                explicit_script = True
            else:
                return 'sed option can write files or has unknown effects'
        elif not scripts and not explicit_script:
            scripts.append(arg)
    if not sandbox and any(script is None or not SED_READ.fullmatch(script.strip()) for script in scripts):
        return 'use sed --sandbox for scripts other than simple reads'
    return None


def allowed_commands(role, worktree):
    settings = 'read' if role in READ_ROLES else 'build'
    with (worktree / f'tools/agy-settings-{settings}.json').open(encoding='utf-8') as stream:
        entries = json.load(stream)['permissions']['allow']
    commands = [entry[len('command('):-1] for entry in entries if entry.startswith('command(')]
    if role in BUILD_ROLES:
        commands += [str(worktree / command) for command in commands if command.startswith('tools/')]
    return commands


def command_denial(line, commands):
    allowed = {tuple(command.split()) if command.startswith('git ') else (command,)
               for command in commands}
    outside_list = f'only these commands are allowed: {", ".join(commands)}'
    if not isinstance(line, str):
        return outside_list
    # Inspect each command in a pipeline or list, preserving quoted patterns and paths.
    syntax_error = 'shell line continuation' if '\\\n' in line else None
    boundaries = [0]
    for match in SHELL_SYNTAX.finditer(line):
        token = match[0]
        if token in SHELL_SEPARATORS:
            boundaries.extend(match.span())
        elif token[0] not in "'\"\\":
            syntax_error = 'shell expansion or redirection'
        elif token[0] == '"' and any(part[1] for part in DOUBLE_QUOTED.finditer(token)):
            syntax_error = 'shell expansion in double quotes'
    boundaries.append(len(line))
    try:
        segments = [words for start, end in zip(boundaries[::2], boundaries[1::2])
                    if (words := shlex.split(line[start:end]))]
    except ValueError:
        return outside_list
    if not segments or any(tuple(words[:2] if words[0] == 'git' else words[:1]) not in allowed
                           for words in segments):
        return outside_list
    if syntax_error:
        return syntax_error

    for name, *args in segments:
        if name == 'git':
            if any(arg == '--ext-diff' or (arg.startswith('--o') and
                   '--output'.startswith(arg.split('=', 1)[0])) for arg in args[1:]):
                return 'git option can write or run another command'
        if name == 'find' and set(args) & {
                '-delete', '-exec', '-execdir', '-ok', '-okdir', '-fprint', '-fprint0', '-fprintf', '-fls'}:
            return 'find action can write or run another command'
        if name == 'sed':
            reason = sed_denial(args)
            if reason:
                return reason
    return None


def decide(payload, role, worktree, log):
    if role not in READ_ROLES | BUILD_ROLES:
        return {'decision': 'allow'}
    call = payload['toolCall']
    tool = call['name']
    args = call.get('args', {})
    if tool in READ_TOOLS:
        return {'decision': 'allow'}
    if tool in EDIT_TOOLS and role in BUILD_ROLES:
        reason = edit_denial(args, Path(worktree).resolve())
    elif tool == 'run_command':
        reason = command_denial(args.get('CommandLine', ''), allowed_commands(role, Path(worktree)))
    else:
        reason = 'not available in this run' if role in READ_ROLES else 'not available in harness runs'
    if not reason:
        return {'decision': 'allow'}
    if log:
        try:
            short_args = (args.get('CommandLine', '') if tool == 'run_command' else
                          {key: args[key] for key in PATH_ARGS if key in args})
            with open(f'{log}.denied', 'a', encoding='utf-8') as stream:
                stream.write(f'{tool} {str(short_args).replace(chr(10), " ")[:200]}\n')
        except Exception:
            pass
    return {'decision': 'deny', 'reason': f'{reason}; continue without it.'}


def self_test():
    root = next(parent for parent in Path(__file__).resolve().parents
                if (parent / 'tools/agy-settings-build.json').is_file())
    current = str(root / 'extension.js')
    outside = str(root.parent / 'extension.js')
    cases = [
        ('', 'write_file', {'Path': outside}, 'allow'),
        ('', 'unknown_tool', {}, 'allow'),
        ('', 'run_command', {'CommandLine': 'node -v'}, 'allow'),
        ('build', 'read_file', {'Path': current}, 'allow'),
        ('review', 'replace_file_content', {'TargetFile': current}, 'deny'),
        ('review', 'edit_file', {'Path': current}, 'deny'),
        ('quick', 'run_command', {'CommandLine': "sed -n '1,10p' extension.js"}, 'allow'),
        ('review', 'run_command', {'CommandLine': 'sed -ni.bak 1p extension.js'}, 'deny'),
        ('quick', 'run_command', {'CommandLine': 'find . -exec ls {} +'}, 'deny'),
        ('review', 'run_command', {'CommandLine': 'cat extension.js > copy.js'}, 'deny'),
        ('quick', 'run_command', {'CommandLine': 'git blame extension.js'}, 'allow'),
        ('quick', 'run_command', {'CommandLine': 'tools/lint.sh'}, 'deny'),
        ('build', 'run_command', {'CommandLine': 'git blame extension.js'}, 'allow'),
        ('build', 'run_command', {'CommandLine': 'git checkout other'}, 'deny'),
        ('fix', 'run_command', {'CommandLine': './tools/probe/select.sh base'}, 'deny'),
        ('build', 'run_command', {'CommandLine': 'tools/run-unit-tests.sh && tools/lint.sh'}, 'allow'),
        ('build', 'run_command', {'CommandLine': "sed -i '1d' extension.js"}, 'deny'),
        ('build', 'run_command', {'CommandLine': 'echo x > .agents/hooks.json'}, 'deny'),
        ('build', 'run_command', {'CommandLine': 'cat extension.js >> .agents/hooks.json'}, 'deny'),
        ('fix', 'run_command', {'CommandLine': 'cat extension.js | tee copy.js'}, 'deny'),
        ('fix', 'run_command', {'CommandLine': 'find . -delete'}, 'deny'),
        ('build', 'run_command', {'CommandLine': 'cat "$(git status)"'}, 'deny'),
        ('fix', 'run_command', {'CommandLine': 'cat `git status`'}, 'deny'),
        ('build', 'write_file', {'Path': current}, 'allow'),
        ('build', 'edit_file', {'Path': current}, 'allow'),
        ('fix', 'edit_file', {'FilePath': current}, 'allow'),
        ('build', 'edit_file', {'Path': outside}, 'deny'),
        ('build', 'edit_file', {'Path': '.agents/hooks.json'}, 'deny'),
        ('build', 'edit_file', {}, 'deny'),
        ('fix', 'multi_replace_file_content', {'Path': current, 'AbsolutePath': outside}, 'deny'),
        ('build', 'sed_file', {'TargetFile': str(root / 'tools/unit_suite.py')}, 'deny'),
        ('fix', 'notebook_edit', {}, 'deny'),
    ]
    cases += [(role, 'unknown_tool', {}, 'deny') for role in sorted(READ_ROLES | BUILD_ROLES)]
    for script in ('tools/agy-test.sh', 'tools/run-unit-tests.sh', 'tools/lint.sh'):
        for command in (script, f'./{script}', shlex.quote(str(root / script))):
            cases.append(('fix', 'run_command', {'CommandLine': f'{command} --some-argument'}, 'allow'))
    reason = f'only these commands are allowed: {", ".join(allowed_commands("build", root))}'
    cases.append(('build', 'run_command', {'CommandLine': 'cat extension.js && node -v'}, 'deny', reason))
    # The log's parent is a file, so denial bookkeeping always fails here.
    log = root / 'tools/agy-settings-build.json' / 'unwritable'
    for role, tool, args, expected, *reasons in cases:
        payload = {'toolCall': {'name': tool, 'args': args}}
        result = decide(payload, role, root, log)
        if (result.get('decision') != expected or
                (reasons and result.get('reason') != f'{reasons[0]}; continue without it.')):
            print(f'FAIL: {role} {tool} {args}: expected {expected}, got {result}', file=sys.stderr)
            return 1
    print(f'Gate self-test: {len(cases)} passed')
    return 0


def main():
    if sys.argv[1:] == ['--self-test']:
        return self_test()
    role = os.environ.get('ANDROMEDA_AGY_ROLE', '')
    log = os.environ.get('ANDROMEDA_AGY_LOG', '')
    decision = {'decision': 'allow'}
    if role in READ_ROLES | BUILD_ROLES:
        try:
            decision = decide(json.load(sys.stdin), role, os.environ.get('ANDROMEDA_AGY_WORKTREE'), log)
        except Exception:
            decision = {'decision': 'deny', 'reason': 'harness could not check this tool; continue without it.'}
            if log:
                try:
                    with open(f'{log}.gate-errors', 'a', encoding='utf-8') as stream:
                        traceback.print_exc(file=stream)
                except Exception:
                    pass
    print(json.dumps(decision))
    return 0


if __name__ == '__main__':
    sys.exit(main())
