# 140 Add-ons page and the Agents add-on: agent status in the top bar

User decisions 2026-12-16: mockups approved; the agent chip, desktop access (spec 141) and Claude Code or Codex as an engine for Glint (later) form **one add-on, Agents**, each part with its own switch. Andromeda
draws the UI and enforces the limits; the part that talks to agents runs outside GNOME Shell. Made by us, released with Andromeda, private connection: no store, no public API. Mockup: https://claude.ai/artifact/PY8SXuvHqgPVQGyZnZmWzn (first row).

Goal: someone running several coding agents sees at a glance which are working, which wait for them and which are done, and one click goes to the right terminal tab.

## Checked before this spec (2026-12-16, on the user's desktop)
- **Finding the tab.** Ptyxis 50.1 calls `org.gtk.Notifications.RemoveNotification('org.gnome.Ptyxis', <tab uuid>)` on the Shell each time a tab gets focus, and has the app action `focus-tab-by-uuid` (s), which selects the tab. The first was seen live, the second read in its source. The Shell's stock `GtkNotificationDaemon.RemoveNotificationAsync` gets the call.
- **What agents report.** Claude Code 2.1.349 and Codex 0.177.4 both run hooks with JSON on stdin (`session_id`, `cwd`, `hook_event_name`) for session start and end, a sent prompt, a permission request, tool use, stop and interrupt.
- **Connecting.** One plugin folder works for both: `plugin marketplace add <folder>`, then `claude plugin install` / `codex plugin add andromeda-agents@andromeda`; tried with throwaway config folders, and for Claude Code removing it leaves no trace but empty keys. Codex keeps its own copy per plugin version and runs a new or changed hook only after the user trusts it in `/hooks`. Not tried: a live Codex session.

## Parts
| Part | Where |
|---|---|
| Add-ons page | `prefsPages.js`, `lib/addons.js`, `settings/addons/agents.js` |
| Chip, popup, session list | `features/agents.js`, `lib/agentSessions.js` (pure), only created while the add-on is on |
| Reporter | `addons/agents/report.py` (Python standard library only), run by the agents' hooks |
| Connecting | `lib/agentPlugin.js` (Gio only, importable from GTK and `lib/uninstall.js`): writes the plugin, builds the command lines, reads the state |
| Plugin | Written by Connect to `~/.local/share/andromeda/agents/` (`GLib.get_user_data_dir()`): `.claude-plugin/marketplace.json`, and `plugin/` with `.claude-plugin/plugin.json`, `.codex-plugin/plugin.json`, `hooks/hooks.json` and a copy of `report.py` |

**Why the plugin is written, not shipped:** `helper/treehash.py` leaves every dot folder out of installs and hashes, and installed helpers from older versions check updates with the same list, so it doesn't change. The folder's path also stays the same when Andromeda moves between a user and a system install. `hooks.json` names `report.py` by its absolute path, shell-quoted, so it needs no plugin-root variable and Codex's cached copy runs
the current reporter. `features/agents.js` rewrites changed files when it's enabled, only if the folder exists. The plugin version changes only when `hooks.json` does, because Codex then asks for trust again.

## Settings
Keys: `addon-agents` (b, false), `agents-chip` (b, true), `agents-sound` (b, true).

> Replaced by spec 144 (2026-12-17): no Add-ons page, each feature has its own Settings page.

**Add-ons page**, after Glint, icon `application-x-addon-symbolic`. One group with one row: Agents, "See what Claude Code and Codex are doing, in the top bar", button **Add**, or **Open** once added. When it isn't added and `claude` or `codex` is installed, the subtitle is `See what ${names} are doing, in the top bar. Both are on this computer`, or for one `See what ${name} is doing, in the top bar. It's on this computer`. Add sets
`addon-agents`, opens the subpage and connects nothing. Programs are looked up in `PATH`, `~/.local/bin`, `~/.npm-global/bin` and `/usr/local/bin`.

**The list of add-ons: `lib/addons.js`.** The page is drawn from `ADDONS`, an array with one entry per add-on, and knows nothing about Agents. A second add-on (Voice, spec 142) adds an entry and its own page module, nothing else here:
```js
{id: 'agents', title: 'Agents', subtitle: 'See what Claude Code and Codex are doing, in the top bar',
    icon: 'andromeda-agents-symbolic', key: 'addon-agents', page: '../settings/addons/agents.js'}
```
- `key` is a boolean setting, default false: added or not. The feature in `extension.js` that belongs to it follows that key, as other features follow theirs.
- `page` is a module, imported when the row is opened, so a missing dependency of one add-on can't break the page. It exports `createPage(context)`, returning the content (`Adw.PreferencesPage`), and may export `async found(context)`, returning the subtitle for a computer where the add-on isn't added, or `null`, `async add(context)`, run before `key` is turned on (a rejection shows its message in the row and adds nothing), and `async remove(context)`, run before
  `key` is turned off; a rejection keeps the add-on and shows its message. `context` is `{settings, path, switchRow, window, cancellable}`; `switchRow(key, title, subtitle)` is `PreferencesPages._switch`.
- The page draws the row, **Add**/**Open**, the subpage with its title and the **Remove** button with the confirmation. Entries are only ours: there is no folder scan and nothing is loaded from the user's home.

**Agents subpage** (`settings/addons/agents.js`)**:**
- *Connected agents*: a row each for Claude Code and Codex. Not installed: insensitive, "Not installed". Otherwise the button **Connect** with "Adds an Andromeda plugin to Claude Code"; it writes the plugin folder and runs, without a shell, 60 s for all of it, spinner meanwhile: `plugin marketplace add <folder>` (skipped when `plugin marketplace list` already has `andromeda` at that folder), then `claude plugin install andromeda-agents@andromeda --scope user` or `codex plugin add andromeda-agents@andromeda`. Connected (the id is in `plugin list --json`, 10 s limit, read when the subpage opens): **Disconnect** (`claude plugin uninstall` / `codex plugin remove`, then `plugin marketplace remove andromeda`; "not installed" counts as done; the folder goes when neither is connected) and "Connected. Sessions started from now on show up".
  Failure: "Couldn't connect" plus the command's last line, as plain text. Codex: Rev 9 below.
- *Status*: "Show agents in the top bar" (`agents-chip`), "See which ones are working, finished or waiting for you"; "Play a sound when an agent needs you" (`agents-sound`).
- **Remove**, with a confirmation: disconnects both, then turns `addon-agents` off. If disconnecting fails, it says so and the add-on stays. Uninstalling Andromeda disconnects too: a best-effort step in `restoreUser()` of `lib/uninstall.js`, with `USER_STEPS` and `tools/uninstall-test.js` updated.

**Codex: no hang, no `/hooks` (Rev 9, 2026-12-17, user: "why is codex stuck?", "we shouldn't expect the user to know how to /hooks either").**
- Signed in, Codex 0.177.4 can wait forever for OpenAI's online plugin catalog (`remote_plugin`), so `plugin list --json` never ended. The check names our marketplace (`--marketplace andromeda`), which skips the catalog; `plugin add` gets `--disable remote_plugin`, only when `codex features list` has that feature, because an unknown one is an error.
- Connect also allows the plugin's hooks, through Codex's app server (`codex app-server`, JSON lines), as its own `/hooks` screen does: `hooks/list`, then `config/batchWrite` of `hooks.state` with each hook's `trusted_hash`, then `hooks/list` again to check. Only hooks of `andromeda-agents@andromeda`, and only if every command is one Andromeda writes; otherwise nothing is allowed and Connect fails. The row says so before the click: `Adds an Andromeda plugin to ${agent} and allows it to run`.
- Installed but not allowed (connected with v49 to v53, or Codex asks again): button **Allow**, "Codex needs your OK before the plugin can run"; it runs Connect again. If Codex can't be asked, the row shows Connected.
- Disconnect takes the permission back too (best effort). Both rows say "Connected. Sessions started from now on show up".

**Registrations.** Page name `add-ons`, after `glint` (update the order in `tools/settings-index-test.js`). `lib/settingsIndex.js`: `add-ons/agents` (action), `add-ons/agents-chip` and `add-ons/agents-sound` (both need `addon-agents`). `prefs-initial-page` accepts `add-ons/agents` and the two rows in `settings/window.js` and `lib/prefsWindow.js`, for any entry of `ADDONS`, not only Agents. `RESET_KEYS` gets `agents-chip` and
`agents-sound`; `addon-agents` goes in `KEPT`, so a reset can't leave plugins behind. `extension.js` registers `agents` in `user` and `unlock-dialog` modes under `addon-agents`. With `agents-chip` off there is no chip, popup or timer, but reports and the sound go on in the user session.

## Reporter
- Hooks: `SessionStart`, `UserPromptSubmit`, `PermissionRequest`, `Notification` (matcher `permission_prompt|elicitation_dialog`), `PostToolUse`, `Stop`, `StopFailure`, `Interrupt`, `SessionEnd`. An event an agent doesn't know must not break its plugin; if it does, ship one hooks file per agent. 5 s timeout each; `async` for Claude Code except `SessionEnd`.
- **It prints nothing, ever, and always exits 0.** Output of some hooks goes into the agent's conversation, and a failing one could block it.
- `PostToolUse` runs on every tool call, so its command first checks in `sh` for a file in `$XDG_RUNTIME_DIR/andromeda/agents/` and stops if there is none. The reporter creates a file named after the session id there on a permission request or the matching `Notification` (only if the id matches `[A-Za-z0-9_-]{1,64}`; others get no file) and deletes it on the next event of that session.
- It sends only: agent (`claude`/`codex`), event, session id, folder, session title if given, whether background tasks remain (Claude Code's `background_tasks` on `Stop`), whether the last message ends with a question (`question`, yes or no, worked out in the hook; the message itself is never sent), the agent's pid and start time, its ancestors' pids, and when the hook itself started (`at`, in the same ticks): hooks run in the background and can overtake each other, so a report older than the session's last one is ignored. **Never** prompts, answers, commands, tool input or the transcript path.
- The agent is the nearest ancestor process named `claude` or `codex`. No controlling terminal (`codex exec`, `claude -p` in a script, our own build runs), no session bus, or events from subagents (`agent_id` set, except permission requests): exit.
- Delivery: `gdbus call --session --timeout 2` to `org.gnome.Shell`, `/org/gnome/Shell/Extensions/Andromeda/Agents`, `org.gnome.Andromeda.Agents.Report(s)` with that JSON. No service of its own and no polling.

## Sessions: `lib/agentSessions.js` (pure)
- States: `working`, `waiting`, `finished`, `idle`. `SessionStart` gives idle (not in the count, listed last), `UserPromptSubmit` and a `PostToolUse` after waiting give working, a permission request or the notification gives waiting, `Stop` gives finished, or working with "Working in the background" if tasks remain, or waiting with "Asked you a question" when the last message ends with one (Rev 7, 2026-12-17, user: "the top bar agent should react to it"; also with tasks remaining), `StopFailure` gives
  waiting with "Stopped with an error", `Interrupt` gives idle, `SessionEnd` removes it. Unknown events are ignored.
- Every `PermissionRequest` makes the session unseen and can play the usual sound. A `Notification` from the same session and process within 5 s of that request is ignored.
- Input is untrusted: JSON over 8 KB, wrong types and unknown agents are dropped; strings are cut to 200 characters, one line, plain text; at most 32 sessions, the oldest idle or finished one leaves first.
- Order: waiting, working, finished, idle; newest change first. Times: `Just now` under a minute, `12 min`, `2 hr`; finished ones `3 min ago`.
- Title: the reported title, else the terminal tab's title learned below without its leading symbols, else the folder's name.
- A session whose process is gone (pid and start time from `/proc`) is removed. Checked when the popup opens, on every report, when a window closes, on unlock, and every 60 s only while the chip is visible.

## Finding the window and tab
- `features/agents.js` wraps `Main.notificationDaemon._gtkNotificationDaemon.RemoveNotificationAsync` while the add-on is on, keeps the tab id for `org.gnome.Ptyxis` per window (the focused Ptyxis window when the call arrives; if focus moves to another Ptyxis window within 100 ms, that one, because both orders occur) and always calls the stock method. If the stock method is missing, everything but tab jumping still works. Add it to the stock API check (spec 133).
- On `UserPromptSubmit` the user has just typed in that tab: if the focused window's pid is an ancestor of the agent, or (tmux) its app is in category `TerminalEmulator`, that window belongs to the session, and for Ptyxis so does that window's tab id. The 100 ms correction only changes the window's provisional current tab. A later prompt is what rebinds the session. While that tab is the current one, the window's title is the session's tab title.
- **Show**: activate the window, switching desks, then for a known Ptyxis tab `app.activate_action('focus-tab-by-uuid', …)` the way the stock daemon activates actions. Only a window known: the window. Nothing known: the agent's terminal app, found through the ancestors. Nothing at all: no Show button, and the row isn't a button.
- **A finish waits for a click (Rev 8, 2026-12-17, user: "I came back to this session and didn't see a checkmark", "when I click on the checkmark, then its top menu goes away").** The user can be away from the computer with the tab open, so focus never marks a finish as seen. A click or tap on the chip while it shows the check (words or not) marks every finished session seen and doesn't open the list: the chip leaves, or goes back to the sessions still working. A right click opens the list instead. Opening the list, also from the overflow menu, marks the finished sessions in it seen, and so does closing it for one that finished meanwhile (not when locking closes it), so the check is gone when it closes. A new prompt, the end of the session, dismissing its card and Clear finished end the check as before.

## Chip
- Top bar, right side, primary monitor: `agents` in `lib/panelOrder.js` between `tote` and `focus`. It overflows like any other item in every state and uses the panel's own arrival and departure; handled by compact mode, Large Text and right-to-left, and hidden with the bar in fullscreen like the other items. 24 logical px high at the default text size, fully rounded, 9.75 pt text (13 px at the default size) weight 600; the press and hover look of the other items.
- **Colors (Rev 4, 2026-12-17, user: "isn't orange like in the mockup", "make the chip color change depending on the service").** The fill is the service's color in every state (working, needs you, finished), the same on a dark and a light bar; text, icon, ring and check take its ink. With several sessions, the color is that of the agent whose icon the state would show, the newest one.
  | Service | Fill | Hover | Ink |
  |---|---|---|---|
  | Claude | `#F5C26B` (the mockup's orange) | `#F8D08C` | `#2A1B00` |
  | Codex (ChatGPT) | `#FFFFFF`, with an inner 1 px edge of black at 16% on a light bar | `#E6E6E6` | `#1F1F1F` |
  | Gemini | `#8AB4F8` | `#A8C7FA` | `#06214D` |

  The ring's track is black at 20%. The open chip has an inner 2 px ring of black at 30%; without a service color (an open list with nothing left) it is the plain open button, no ring. Gemini's color is ready, but the add-on has no Gemini sessions yet (`report.py` knows `claude` and `codex`). Since color no longer tells the states apart, the form does: ring = working, speech bubble = needs you, check = finished.
- **Nothing to show**: no waiting, working or unseen finished session: hidden.
- **Working**: 20 px ring around an 11 px agent icon, and the number of working sessions from 2 up. The ring turns once in 1.4 s, linear, on the compositor; still with animations off or on battery saver. Icon: the agent of the newest one.
- **Needs you**: `Claude needs you` or `Codex needs you` (`2 agents need you`) for 6 s, then the icon and the bubble, plus the number from 2 up. **Bubble (Rev 5, 2026-12-17, user picked option 2 of 4):** `andromeda-chat-bubble-symbolic` 16 px in the chip's ink, the whole time the chip shows needs you; the words come after it. Mark and bubble each sit in the middle of a 20 px box, 4 px apart. As the chip widens it uncovers the bubble and the words together. Shown until every waiting session has been answered, its card dismissed or its session ended, also for the tab on screen (Rev 8, 2026-12-17, user: "yes" to keeping it until answered); going to the tab doesn't clear it. `agents-sound` plays the sound theme's `message-new-instant` once per request, not in Do Not Disturb or for a session on screen.
- **Finished**: a check and `Claude finished`, `Codex finished` or `${count} agents finished` for 6 s, then the check alone until clicked or cleared, also for a session on screen (Rev 8, above). (The mockup let it disappear.)
- **Order (Rev 6, 2026-12-17, user: "why is the top bar showing a checkmark when there are active claude sessions?")**: needs you, then a finish during its 6 s of words, then working, then the check of an unseen finish. So the check alone only shows when nothing is working.
- Width changes 250 ms, `STANDARD_DECELERATE`; a new service's color applies at once; none with animations off. Accessible name: the full state, such as `Agents: 1 needs you, 2 working`.

- **Alignment (Rev 2, 2026-12-16)**: the pill and the button's hover or open highlight are the same shape: 6 px `hpadding` (4 px in the compact bar) like Glint and Focus, and the pill is `1.636em` high (`1.538em` compact), so it grows with Large Text. An icon-only pill is 32 x 24 (`min-width: 2.182em`, spec 06 Rev 2026-12-17) with the icon or ring in its exact middle; the empty label is hidden from the start.

## Popup
Quick Settings' surface (glass included), 388 logical px wide, radius 32, padding 16, spacing 8; opens and closes like the calendar's (`addSoftShadow`, `quietFocus`, `configureShadeReveal`, the glass registration). Header "Agents" 12 pt weight 600 and a settings button to the subpage. Rows: radius 22, padding 10 x 12, spacing 12; a 40 px round plate with the agent's 20 px icon (with the ring while working), the title (one line, ellipsized),
then two lines of 9 pt: the state (`Working`, `Working in the background`, `Needs you`, `Asked you a question`, `Stopped with an error`, `Finished` or `Idle`) and the place (`Claude Code`, or `Claude Code, ${desk}` with a known window); waiting rows use the amber tint and the **Show** button (44 px), others the time, 9 pt. The whole row does the same as Show. **Clear finished** at the end only when there are any. Over 6 rows it scrolls, capped at the measured height of 6 rows. Arrow keys and Tab as in other Andromeda popups. Opening it marks finished sessions seen (Rev 8), never waiting ones. Seen takes away the chip's check, never the row: a finished row stays until it is dismissed, Clear finished, a new prompt or the end of its session.

**Dismiss (Rev 6, 2026-12-17, user: "there should be an 'x' just like notifications").** Every card (since Rev 10 not a working one, below) has the notifications' dismiss button (`notificationDismissButton`, 18 px) 4 px from its top corner, shown on hover and keyboard focus. Every card takes the focus; Tab goes from it to the button, and Delete dismisses the focused card. It takes only that card away, from the list and from the chip's state and count, and never touches the session. The card comes back with news: another state, another request or a new prompt. The Show button keeps 6 px more from the edge to stay clear of it.

**Dismiss motion (Rev 11, 2026-12-18, user: "closing agent notifications in the tray doesn't slide out like the notification tray").** The x and Delete run the tray's own dismiss button motion (`makeSwipeDismissable` with `gestures: false`): the card flies out toward the end edge with its fade, 200 ms, STANDARD_ACCELERATE, no motion multiplier. Then its slot closes over `ANIMATION_TIME` (200 ms, scaled by the animation speed setting) with STANDARD; when the slot reaches zero the card is dismissed as before and the list's 8 px spacing goes in that same step. Without animations or reduced motion it goes at once. From the click on, the card doesn't open its terminal and a second click does nothing; when its slot starts closing, the focus moves to the next card (else the one before, else the gear) and the six-row height cap counts it after the cards that stay, so the popup doesn't grow while a card leaves. Closing the popup, a lock or a rebuilt row during the motion still dismisses it, and the half-gone card is removed then, also with the popup closed. Cards aren't swiped by hand.

**No dismiss while working (Rev 10, 2026-12-17, user: "should the close button show up if there's an active claude session going, or only show when the task is finished?").** A card that says `Working` or `Working in the background` has no dismiss button, on hover, focus or touch, and Delete does nothing on it; Tab goes on to the next card. The x read as "stop this session", and dismissing the only working session took the chip away. Cards that need you, finished or are idle keep it. The button comes and goes with the state, also under a still pointer; if it had the focus when work started, its card takes the focus.

**Tint (Rev 6, 2026-12-17, user: "not tinted like the other cards").** The popup takes the theme's panel color like the other popups. Its neutral grays were unconditional in `stylesheet.css`, which overrides the generated Shell sheet, so they now count only under `andromeda-static-dark` / `-light` (theme colors off), as for the calendar. The white at 9% / 50% of the rows lets the tint through.

**Look (Rev 3, 2026-12-16, user: "doesn't visually match the mockup").** The mockup's values count where v49 differed. `Dark / light`:
- Rows white at 9% / 50%, plates white at 13% / 75%, waiting row `#F5C26B` at 18% / `#FBE7C2`. The surface stays Quick Settings' own.
- State line weight 600 in `#F5C26B` / `#7A4B00` while it needs you, `#8AE8BF` / `#0F6B47` when finished, else the secondary ink. Claude's mark `#D97757`; Codex follows the text.
- Show in the accent color, padding 0 18. Settings button: `andromeda-settings-symbolic` 18 px, 44 x 36, no fill until hovered. Clear finished 36 px high, 10.5 pt, weight 500. Title 10.5 pt, weight 600. Header padding 0 4 4 8.
- Working ring: a 30% arc over a faint full circle, 2 px thick. 40 px around the whole plate in the accent color; 20 px in the chip in the chip's ink.
- Chip: waiting icon 14 px. Its colors are Rev 4's, above.
- Settings: the group is called "Status", its first row explains itself, and Claude's mark keeps its color.

## Lost reports (Rev 6, 2026-12-17)
A session stayed on "Working in the background" with nothing running, because the `Stop` that should have ended it never counted. Each `_prune()` (popup opened, a report, a window closed, unlock, every 60 s while the chip shows) now also reads Claude Code's own status for such sessions, `~/.claude/sessions/<pid>.json`: `busy`, `shell` (a background command runs) or `idle`. `idle` for 5 s with the same pid, process start and session id makes the session finished. This is for Claude Code sessions only; Codex has no such file. The file is undocumented: if it is missing, unreadable or has an unknown status, nothing changes and the label waits for the next report, as before.

**Answers (Rev 8, 2026-12-17).** Approving a request isn't reported until its command ends, and canceling one with Esc never is. Claude Code's status file knows both (seen live in 2.1.352): `waiting` while the request is open, then `busy`, `shell` or `idle`. A status dated after the request (`idle`: up to 1 s before its report arrived, for a quick Esc) makes the session working, working in the background or idle. A `Gio.FileMonitor` on `~/.claude/sessions`, started with the first Claude Code report, reads it at once; no timer. A closing question and an error wait for the next prompt, because Claude Code is idle then anyway.

## Teardown and modes
The report receiver, sessions, daemon wrapper and tab IDs stay active during lock. Locking closes the popup, removes the chip and stops its timers and sounds. Reports received on the lock screen keep updating sessions without marking them seen or playing a sound. After unlock, the chip shows the current state and gives waiting or finished changes from the lock period their usual six seconds of text, without replaying a sound. `disable()` and turning the add-on off restore the stock method, disconnect signals, destroy the chip and unexport the report receiver. Sessions live in memory and come back with their next event after Shell restarts.

## Checks
- Unit: `tools/agent-sessions-test.js` (states, order, limits, hostile input, titles, times), `tools/agents-report-test.py` (every event for both agents from fixtures, nothing private in the output, silence, exit 0 without a bus, without a terminal, with broken JSON), `tools/addons-test.js` (lookup, command lines, connected or not, failures, removal).
- Probe `agents` at scale 1, 1.667, 2 and Large Text: each chip state, the popup in light, dark and glass, overflow, a fake window and tab id, seen, Clear finished, add-on off and on again. Never the real `claude` or `codex`.
- Registered: `agents-report-test.py` in `PYTHON_TESTS` (`tools/unit_suite.py`), the `agents` area in `tools/probe/coverage.json`, and the patched daemon in `tools/stock-check/check.py`.
- Icons: new `icons/andromeda-agent-claude-symbolic.svg` and `icons/andromeda-agent-codex-symbolic.svg` from `icons/assistants/`, and `icons/andromeda-agents-symbolic.svg` for the add-on.
- By hand after a logout: two Claude Code tabs and one Codex tab in Ptyxis; Show on each.

## Known limits
- The list's 8 px spacing goes in one step when the dismissed card leaves; St can't ease one gap of a BoxLayout's spacing (Rev 11).
- News that arrives during the 400 ms of a dismiss motion is dismissed with the card; the next news brings it back (Rev 11).
- With 7 or more cards, two quick dismissals in list order can make the popup briefly grow, then shrink: once the first slot is gone the six-card path counts the second closing slot (Rev 11).
- A click on the dismiss button or Delete in the instant between an agent starting work and the popup showing it still dismisses the card (Rev 10); it comes back with its next news.
- On a touchscreen a tap on a card with a terminal opens it, so its dismiss button can't be reached by touch; Clear finished can. Notifications behave the same.
- At 200% text GNOME's own 15 em menu minimum makes the popup 440 px wide instead of 388, and fewer than six rows can fit before the list scrolls. Nothing is cut off; only the probe's exact width and row checks, which run up to 125%, would fail there.
- Exact tabs only in Ptyxis; other terminals get the window. A tab is known after the first prompt sent in it, so a resumed session needs one prompt first.
- Settings removing the plugin folder in the same moment as the Shell refreshes it at sign-in can leave the folder behind; nothing runs it.
- Agents started before connecting don't report until restarted.
- An agent killed while it waits leaves its marker file until the user signs out; until then every tool call of any session starts the reporter, which costs a moment and changes nothing.
- Any program of the same user can send a fake report. It can only add a row with plain text.
- Codex has no status file, so an approved Codex command keeps the bubble until the command ends.
- A question counts only when it's the end of the last message, so one asked earlier in the message shows as finished; a closing "Anything else?" counts too. Every turn that ends with a question is news, so an agent that asks again without an answer plays the sound again. A question that needs no reply keeps the bubble until the card is dismissed. A question makes no marker file: the answer's `UserPromptSubmit` ends it.

## Rev — Plugin 1.1.1: hooks stay silent (2026-12-18, v56)
- The PostToolUse hook runs `report.py` only when the file exists, as the other hooks already did; with a waiting session and no `report.py`, Python wrote an error to the agent.
- Every hook sends `report.py`'s output and errors to /dev/null, so a missing `python3` or a Disconnect between the check and the run stays silent too.
- `tools/addons-test.js` runs the hooks with its own runtime dir and a waiting marker, and once more with `report.py` present and no `python3` on PATH.
- Known limit: an agent that connected with 1.1.0 keeps that copy until it reloads its plugins or is connected again. The old hook only speaks when a session is waiting and `report.py` was removed, which takes a Disconnect.
