# [Task title]

## Spec

- [Spec path and section]

## Files you own / files you must not touch

- Own [files you may edit].
- Leave [other files and exclusions] alone.

## Code map

- [file:line] [Relevant entry point or helper to reuse]

## Exact values

- [Required names, values, units, and conditions]

## Rules

- Never change git state or run `gsettings`, a probe, or a nested shell.
- Allowed commands are `grep`, `sed`, `cat`, `ls`, `head`, `tail`, `wc`, `find`,
  `git diff`, `git log`, `git show`, `git status`, `git blame`, `tools/agy-test.sh`,
  `./tools/agy-test.sh`, `tools/run-unit-tests.sh`, `./tools/run-unit-tests.sh`,
  `tools/lint.sh`, and `./tools/lint.sh`. The harness also accepts the absolute worktree
  paths to the three test scripts. It refuses any other command.
- Checks run automatically when you stop, with up to three continuations for fixes. Fix failures and never weaken, skip, or delete a test.

## Style

- Match the surrounding code.
- Skip `?.`, `??`, and `??=` on fields always set in the constructor or `enable()`.
- Skip guards for impossible states. Use the simplest Gio call that works.

## Report

Use at most 30 lines. List what you did, what remains, and any uncertainties. Give the function and line number for each spec item.
