# 157 Run a command from drawer search

User, 2026-12-21: lifted the feature freeze for this one item: typing a terminal command in the app drawer (`claude`) runs it.

## Matching (`lib/drawerCommands.js`, tested in `tools/drawer-commands-test.js`)

- `commandQuery(text, findProgram)` → `null` or `{command, forced}`. The text is trimmed. Control characters inside it never match.
- **Forced:** text starting with `>`; the rest, trimmed, is the command (empty → `null`). It isn't checked against PATH, so shell
  aliases, functions, pipes and builtins work.
- **Plain:** at least 2 characters and the first word is a program on the Shell's PATH (`GLib.find_program_in_path`). Case matters.
- `commandEnter(text)` → what Enter may do when the row shows:
  - `always`: forced.
  - `no-apps`: the text is one word, or its second word starts with `-`, `/`, `~` or `.` (`claude`, `claude --resume`, `ls ~/x`).
  - `never`: everything else, so `who is the president` and `find flights` still search; and the power commands `reboot`,
    `poweroff`, `halt`, `shutdown`, `systemctl`, `init`, `telinit`. A click, or moving to the row and pressing Enter there, still runs these.

## Row

- Provider `CommandScope` in `features/drawerScopes.js`; section `Command` right after Apps, before Desks; one row.
- Icon `utilities-terminal-symbolic`, title `Run <command>`, subtitle `Opens in a terminal`.
- Enter: a forced command comes first. A `no-apps` command runs when no app matches, after the translate and calculator cards
  and before every other result.
- Nothing runs while typing, only on Enter or a click.
- No row when: `drawer-commands` is off, the session mode has no run dialog (lock and login screens), the lockdown key
  `disable-command-line` is on, or no terminal is found.
- A query starting with `>` is never sent for web suggestions.

## Running

- Terminal: the program in `org.gnome.desktop.default-applications.terminal` `exec` when installed, else the first installed of
  `xdg-terminal-exec`, `ptyxis`, `kgx`, `gnome-terminal`, `konsole`, `kitty`, `alacritty`, `foot`, `wezterm`, `xterm`. Known terminals
  use the argument in `TERMINALS`; an unknown one uses the `exec-arg` key.
- `/bin/sh` runs `$SHELL -ic <command>` as a child, then `exec $SHELL -i`, from the Shell's folder (home): the user's own aliases and PATH work,
  and the window stays open on a prompt after the command ends, fails, has a syntax error or is stopped with Ctrl+C.
- Launched as an app with a startup token, so the window gets focus. Every `%` is doubled for GIO.

## Setting

Key `drawer-commands` (b, default true), row `Commands in search`, subtitle `Runs terminal commands you type, such as "htop". Start with
> to always run.` in Settings › App drawer after `Translate in search`.

## Probe step `drawerCommands` (coverage group `drawer-scopes`)

With a fake terminal script in the `exec` key: `sh` shows no more than one row; an unknown word shows none; `> ` text shows a row and Enter
runs it through the real launch; `who is the president` doesn't choose the command on Enter; the setting and lockdown hide the row.

## Known limits

- Aliases and functions need `>`: the drawer sees programs only.
- A program whose folder is added to PATH only in `.bashrc` needs `>` too.
- `> cd folder` and `> export …` don't carry over to the prompt that opens afterward.
- Turning on the lockdown key while the row is held down doesn't stop that one click.
- Turning job control off (`> set +m; …`) and then pressing Ctrl+C can close the window.
- The command isn't added to the shell's history.
- Common words that are programs (`time`, `yes`, `host`) run on Enter when no app matches.
