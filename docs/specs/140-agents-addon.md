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
- *Status*: "Show agents in the top bar" (`agents-chip`), "See which ones are working, finished or waiting for you"; "Play a sound when an agent needs you or finishes" (`agents-sound`, wording Rev 14).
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
- **Needs you**: `Claude needs you` or `Codex needs you` (`2 agents need you`) for 6 s, then the icon and the bubble, plus the number from 2 up. **Bubble (Rev 5, 2026-12-17, user picked option 2 of 4):** `andromeda-chat-bubble-symbolic` 16 px in the chip's ink, the whole time the chip shows needs you; the words come after it. Mark and bubble each sit in the middle of a 20 px box, 4 px apart. As the chip widens it uncovers the bubble and the words together. Shown until every waiting session has been answered, its card dismissed or its session ended, also for the tab on screen (Rev 8, 2026-12-17, user: "yes" to keeping it until answered); going to the tab doesn't clear it. `agents-sound` plays the sound theme's `message-new-instant` once per request, not in Do Not Disturb or for a session on screen; a question (`Asked you a question`) plays `agent-question` instead (Rev 12, below).
- **Finished**: a check and `Claude finished`, `Codex finished` or `${count} agents finished` for 6 s, then the check alone until clicked or cleared, also for a session on screen (Rev 8, above). (The mockup let it disappear.) `agents-sound` plays `agent-done` once per finish (Rev 14, below).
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

## Rev 12 — A question has its own sound (2026-12-20)
User: "come up with new sounds when agent has a question", then picked take 1 "Knock, then ask" of eight (glass-r12 board),
"for questions only".
- A session whose detail is `question` (its turn ended on a question) plays the theme event `agent-question` when
  `agents-sound` would play. Permission requests, `Notification` and errors keep `message-new-instant`. Same gates as
  before: Do Not Disturb, event sounds off, lock screen and a session on screen stay silent.
- `agent-question` is an Andromeda OS theme event, not a freedesktop name: `themeSound('agent-question',
  'message-new-instant')` falls back to the notification sound in any theme without it (spec 58 Rev 24).
- The sound: E5 struck twice (the theme's "needs you"), the second lifting to F#5, which rings open; 0.9 s, -16 LUFS
  like `message-new-instant`. Made by `~/Documents/AndromedaOS/branding/sounds/source/make_theme_glass_r12.py`
  (take 1, md5 ee8c54634901c8299dc75687430c669a).
- Known limit: the packaged install puts the new file in `/usr/share/sounds/andromeda-os`; until the next packaged
  install and sign-out a question plays the notification sound. `lib/soundTheme.js` caches a missed lookup until the
  theme changes, so a file added while the Shell already runs this code is heard after the next sign-out (Codex review,
  low: the package installs code and sound together and Wayland needs a sign-out for the code anyway).

## Rev 13 — Antigravity CLI (`agy`) (2026-12-20, v60, user lifted the feature freeze for this one item: "there should be an agy hook")
Agents learns a third agent, the Antigravity CLI (`agy`, checked with 1.6.1). Key `agy`; full name `Antigravity`, short name `Antigravity`
(`Antigravity needs you`, `Antigravity finished`). Desktop access (spec 141 MCP, spec 147 light) stays Claude Code and Codex only: the agy plugin has no MCP server.

**What agy offers (1.6.1, tested in a scratch project).** Hook events are only `SessionStart`, `PreToolUse`, `PostToolUse`, `PreInvocation`,
`PostInvocation` and `Stop`; there is no permission or notification event. Hooks get camelCase JSON on stdin: `hookEventName`, `conversationId`,
`cwd`, `transcriptPath`; `PreInvocation` adds `invocationNum` (0 = the model call that starts a turn; it fires before every model call);
`Stop` adds `terminationReason` (`NO_TOOL_CALL` normal, `ERROR`, `USER_CANCELED`, `MAX_INVOCATIONS`, `MAX_FORCED_INVOCATIONS`,
`MAX_TOKEN_BUDGET_EXCEEDED`, `TERMINAL_STEP_TYPE`, `TERMINAL_CUSTOM_HOOK`, `INJECTED_RESPONSE`) and `fullyIdle` (false while background tasks run).
The hook's parent process is `agy` itself. Hooks run **synchronously** (they hold the agent loop), and their stdout is parsed strictly; a hook that prints
nothing fails open. The transcript is JSON lines; the agent's reply is a line with `"source": "MODEL"`, `"type": "PLANNER_RESPONSE"` and the text in `content`.
`agy plugin install <dir>` copies only `plugin.json` and `hooks.json` into `~/.gemini/config/plugins/<name>/` (scripts are not copied, so hook commands use
absolute paths) and replaces an earlier copy; `agy plugin list --json` prints `[]` or `[{name, enabled, path, hooks}]`; `agy plugin uninstall <name>` also
succeeds when it isn't installed; `agy plugin enable <name>` turns a disabled one on.

**Plugin.** `lib/agentPlugin.js` writes two more files into the plugin folder: `plugin/agy/plugin.json` (`{"name": "andromeda-agents", "version", "description"}`,
same version bump as below) and `plugin/agy/hooks.json`: `{"andromeda-agents": {"SessionStart": [H], "PreInvocation": [H], "Stop": [H]}}`, each `H` =
`{"type": "command", "command": <safe command with the argument agy>, "timeout": 5}` (flat lists, no matcher; no `async`, agy has none). The command is the
existing safe command with ` agy` after the report path: `[ ! -f '<report.py>' ] || python3 -I '<report.py>' agy >/dev/null 2>&1; exit 0`. No `PreToolUse` or
`PostToolUse` hook: a PreToolUse hook that prints nothing **refuses the tool** in agy, and there is no waiting state to end mid-turn. `PLUGIN_VERSION` 1.1.1 → 1.2.0;
`DESCRIPTION` "Report Claude Code, Codex and Antigravity session status to Andromeda's top bar".

**Connect / Disconnect (agy).** `findAgent` knows `agy` (same search: PATH, `~/.local/bin`, `~/.npm-global/bin`, `/usr/local/bin`). Connected = `agy plugin list
--json` (10 s limit) has an entry named `andromeda-agents` with `enabled: true`. Connect writes the plugin folder as for the others, then `agy plugin install
<data>/andromeda/agents/plugin/agy`, then, if the list shows it with `enabled: false`, `agy plugin enable andromeda-agents`; 60 s for all of it, no shell, no
marketplace step. Disconnect: `agy plugin uninstall andromeda-agents` ("not installed" counts as done, as for the others). The plugin folder goes when none of
the three is connected. Uninstalling Andromeda disconnects agy too (`lib/uninstall.js`, the loop over agents). Row: title `Antigravity`, subtitle `Adds an
Andromeda plugin to Antigravity` / `Connected. Sessions started from now on show up` / `Not installed`, after Codex. `lib/addons.js` and `lib/settingsIndex.js`:
subtitle `See what Claude Code, Codex and Antigravity are doing, in the top bar`; keywords gain `antigravity`, `agy`, `gemini`.

**Reporter (`report.py agy`).** `AGENTS` gains `agy`, but only the argument picks it: without an argument the nearest `claude` or `codex` ancestor counts, as now,
so a Claude Code session inside agy (or the reverse) isn't claimed by the wrong one. With `agy` the nearest ancestor named `agy` (comm or `argv[0]` basename)
counts. The rule "no controlling terminal: exit" holds, so `agy -p` from a script or our own build runs (`tools/agy-run.sh`) never show. An agy payload is mapped
before the usual checks:
- `SessionStart` → `SessionStart`.
- `PreInvocation` with `invocationNum` 0 → `UserPromptSubmit`; any other `invocationNum`, or none: exit without a report.
- `Stop`: `terminationReason` `USER_CANCELED` → `Interrupt`; `ERROR`, `MAX_INVOCATIONS`, `MAX_FORCED_INVOCATIONS` or `MAX_TOKEN_BUDGET_EXCEEDED` → `StopFailure`;
  anything else (`NO_TOOL_CALL` and the rest, or missing) → `Stop` with `background` = `fullyIdle === false` and `question` = `_asks()` of the last reply in the
  transcript.
- Any other event: exit. Session id = `conversationId`, folder = `cwd`, no title (the tab title or the folder name is used, as for Codex).
- Last reply: only on a mapped `Stop`, and only when `transcriptPath` is absolute, under `$HOME/.gemini/`, ends in `.jsonl` and is a regular file; read at most the
  last 256 KiB, walk its lines from the end and take the first parsable line with `source` `MODEL`, `type` `PLANNER_RESPONSE` and a string `content`. Anything
  else: `question` false. Only the yes or no leaves the hook, as before; the transcript path is never sent.
- **Doesn't hold the agent.** For `agy` only, after stdin is read and the payload is built, the reporter forks: the parent exits 0 at once (agy waits for it), the
  child sends with `gdbus` as now and exits. The `at` tick already lets the Shell drop a report that arrives after a newer one.
- The waiting marker file is never made for agy (it has no permission event).

**Sessions and chip.** `lib/agentSessions.js` accepts `agy`; `AGENT_NAMES.agy = 'Antigravity'`; the short name `Antigravity`. `features/agents.js`: the icon set
and the name gain `agy`; the tint key is `agy`. The spec's Gemini color row becomes **Antigravity** (same values: fill `#8AB4F8`, hover `#A8C7FA`, ink `#06214D`);
`stylesheet.css` renames `andromeda-agents-tint-gemini` to `andromeda-agents-tint-agy` (every selector, also the light-bar and open/checked ones the Claude and Codex
tints have; add the missing ones by copying Claude's set with these values). Mark: new `icons/andromeda-agent-agy-symbolic.svg`, a four-point sparkle, 16 x 16,
one path `M8 1C8.6 4.8 11.2 7.4 15 8C11.2 8.6 8.6 11.2 8 15C7.4 11.2 4.8 8.6 1 8C4.8 7.4 7.4 4.8 8 1Z`, fill `#2e3436` like the other symbolic icons. On a card
it takes the secondary ink (Codex's rule), not a brand color.

**Checks.** `tools/agents-report-test.py`: each mapping above, the `invocationNum` filter, the transcript rules (outside `~/.gemini`, not `.jsonl`, a symlink,
over 256 KiB with the reply in the tail, no MODEL line, a trailing question), the fork (the parent returns before a `gdbus` stand-in that sleeps 2 s), and that
no argument still never picks `agy`. `tools/addons-test.js`: the agy `hooks.json` shape and command, and that the hook stays silent with `report.py` gone and
with no `python3`. `tools/agent-sessions-test.js`: `agy` reports accepted, names. `tools/uninstall-test.js`: agy disconnect step. Probe: a step that sends an
`agy` report over D-Bus and checks the chip text `Antigravity needs you` and the agy tint class.

**Known limits (Rev 13).**
- agy asks for permission without telling hooks, so an agy session waiting for your OK shows as working; only a turn that ends in a question shows as needs you.
- If another `Stop` hook makes agy continue the turn (`decision: continue`), the chip shows finished until agy's next turn starts, because a continued turn doesn't
  start at `invocationNum` 0.
- agy has no session-end event; a closed agy session leaves when its process is gone (the usual `/proc` check).
- The mark is a generic sparkle, not Antigravity's logo.
- Print mode is read from agy's arguments (`-p`, `--print`, `--prompt`, one or two dashes, also `=value`; the text after `-i` /
  `--prompt-interactive` is skipped). A flag that takes a value whose value looks like one (`--model -p`) can hide an interactive session, and one whose value is `--` (`--log-file -- -p`) can let a print run show; piping
  `--input-format stream-json` into agy from a terminal without `-p` also shows (Codex review, low: unusual command lines).
- If `agy plugin enable` succeeds but agy still lists the plugin as disabled, Connect says `Antigravity did not list the Andromeda plugin` rather than that it is
  turned off (Codex review, low: needs a broken agy).

## Rev 14 — A finish has its own sound (2026-12-20, user lifted the feature freeze for this one item)
User: "add multiple sounds to a sound board that is good for when the agent is done", then "do 1": take 1 "Answered" of
eight (glass-r13 board) and the go to wire it in. Until now a finish made no sound.
- A session that turns `finished` (a `Stop` with no question and no background work) plays the theme event `agent-done`
  when `agents-sound` would play: not in Do Not Disturb, with event sounds off, on the lock screen or for a session on
  screen. A second `Stop` without new work in between, a background `Stop` (`Working in the background`) and a finish
  found by the lost-report check (`claudeSettled`) stay silent. `AgentSessions.apply` returns `doneSound` beside
  `needsSound`.
- `agent-done` is an Andromeda OS theme event with no fallback: `themeSound('agent-done', null)`, so a theme without it
  stays silent as before instead of playing a notification sound on every finished turn.
- The `agents-sound` row reads "Play a sound when an agent needs you or finishes"; same key, same default.
- The sound: the question's F#5 settles to E5, then lands on an open A4 + E5 + A5 that rings closed: the answer to
  `agent-question`'s open F#5. 1.0 s, -18 LUFS, 2 dB under the "needs you" sounds (a finish is news, not a call). Made by
  `~/Documents/AndromedaOS/branding/sounds/source/make_theme_glass_r13.py` (take 1, md5 b78d529fe4fd4ce3f52cf7ead26a459b).
- Known limit: as in Rev 12, a finish stays silent until the packaged install puts the file in
  `/usr/share/sounds/andromeda-os` and the user signs out.
- Known limits (Codex review, rare; recorded per the review rules):
  - A turn whose `Stop` report overtakes its own `UserPromptSubmit` (a turn quicker than the hook's own start, after a
    finish) counts as the same finish: no chime and no new check. A model turn takes longer than a hook's start.
  - A prompt reported after a switch to another Ptyxis tab within the report's few milliseconds binds the session to
    the new tab, so its finish counts as on screen while that tab shows and stays silent (also for needs you, before Rev 14).
  - After Clear finished, a second `Stop` with no new work in between makes a new card and chimes again; Claude sends one
    `Stop` per turn.

## Rev 15 — Finished means finished; Codex and agy started by Claude show up (2026-12-22)
User: "the finished state for agents (claude) is finishing too quickly. It should say finished when it deletes its worktrees and nothing is running. If it's asking a
question, do the question one as usual. If it passes to codex, the codex session should be picked up", then "same thing goes with agy, if claude starts an agy instance it
should show up". A fix of what the feature already claims to show, so inside the freeze.

**Checked (2026-12-22, Claude Code 2.1.356, Codex 0.177.3, agy 1.6.2).**
- Claude's `Stop` lists running commands and monitors in `background_tasks`, and `~/.claude/sessions/<pid>.json` says `busy` while a background agent runs and `shell` while a
  command or monitor does. So running work already kept a session from finishing. The early finishes are turns that end with nothing running while the session's worktrees are open.
- `codex exec` runs the plugin's `SessionStart`, `UserPromptSubmit`, `Stop` and `SessionEnd` hooks with the session bus in their environment; `agy -p` runs `SessionStart`, `PreInvocation`
  and `Stop`. Started by Claude's Bash tool they have no controlling terminal (tty 0), which is why the reporter drops them, and Claude, with its terminal, is one of their ancestors.
- Matching the creation time of a worktree's admin folder with the session's own `worktree add` calls found exactly the right worktrees for 90 sessions, in 2 to 6 ms each. Reading
  the path out of the command would miss about one in nine (`$W`, loops).

**Open worktrees (Claude Code only).** On `Stop` the reporter counts the linked git worktrees this session created that still exist, and sends their folders, `worktrees`.
- From the transcript (`transcript_path`: absolute, `.jsonl`, a regular file, not a symlink, at most 256 MiB) take each `Bash` tool call whose command has `worktree add`, and each `EnterWorktree` call:
  its time window is the call's timestamp - 1 s to its result's timestamp + 2 s, or open-ended without a result. No such call: none, and nothing else is read.
- Repositories: for the folders those calls ran in (`cwd` on their lines), the repository around each and the ones directly inside it.
- A worktree counts when the mtime of `<repo>/.git/worktrees/<name>/commondir` (git writes it once) falls in a window and the path in its `gitdir` file exists.
- An unreadable item is skipped; any other failure gives none. No command and nothing else from the transcript leaves the hook; the folders go only to the Shell, as `cwd` does.

**States.** `Stop`: a question gives waiting, as before; else background work gives working, as before; else open worktrees give **idle with detail `worktrees`**; else finished. Idle
means no check, no sound and no place in the chip. The card says `1 worktree still open` or `${count} worktrees still open`. The session keeps the count of its last `Stop`, so
the lost-report check (`claudeSettled`) ends a background state the same way: worktrees open gives idle, none gives finished.

**Removed by someone else.** Another session often merges the work and removes the worktrees. So `worktrees` is the list of their folders (at most 8, 200 characters each), not only their number, and each `_prune()` drops the ones
whose `.git` file is gone. When an idle session has none left it becomes finished: the check shows, without a sound. No timer and no file monitor: the removing session's own reports and opening the popup run the check.
A `Stop` that arrives after the removal is checked as soon as it is applied.

**Codex and agy started by Claude.** When the nearest `codex` or `agy` has no controlling terminal, the reporter looks further up for a `claude` that has one. Found: it reports as usual, with `parent`
= that Claude's pid, also for agy's print mode. Not found: exit, as before. A `claude -p` never reports, and print mode with a terminal of its own stays out.
- (Rev 16 groups it in its Claude's card.) It gets a card and counts as working like any other session. Its title is its folder's name; Show and the desk are its Claude's window and tab. A prompt from it never binds a window.
- It never needs you, never says finished and makes no sound: its Claude carries on from there. `UserPromptSubmit` gives working and `SessionEnd` removes it. All its other events change nothing.
- 3 s after its own `Stop`, `StopFailure` or `Interrupt` a check removes it if its process is gone (agy has no `SessionEnd`); each run has its own 3 s, on one shared timer. It isn't removed on `Stop` itself, because a `Stop` hook such as the agy harness's test gate
  can send the agent back to work. The usual `/proc` checks cover a run that was killed.

**Wire.** `parent` (pid, 0 for none) and `worktrees` (an empty list for none) join the report; a report without them counts as none. `hooks.json` doesn't change, so the plugin version stays and Codex asks for nothing.

**Checks.** `tools/agents-report-test.py`: child Codex and child agy print mode under Claude with and without a terminal, `claude -p` under Claude, worktree counting with real `git worktree add`/`remove` in a
temporary repository (own, another session's, removed, `cwd` above the repository, hostile transcript paths). `tools/agent-sessions-test.js`: the states above, old reports, child events. Probe `agents`: the
card text with no chip, then finished; a child card with Show going to the parent's window, no finish at its end.

**Known limits.**
- A worktree made by a script the session ran, by a subagent, or before `/clear` isn't known to be the session's. Two sessions adding worktrees in the same seconds can both count them.
- A scheduled wakeup (`/loop`, a cron) isn't running work, so a session waiting for one can say finished.
- Codex work that goes through the Codex plugin's shared app server (`/codex:rescue`) has no Claude among its ancestors once the server is detached, so it doesn't show.
- `kill`ed agy runs without a `Stop` leave within 60 s, or with the next report.

## Rev 16 — Codex and agy runs grouped in their Claude's card (2026-12-22, the user lifted the feature freeze for this one item)
User: "if there's a claude session that opens up an agy and codex section, its card is a group that can collapse and expand?", then picked version A, "Rows in the card".
Replaces the separate cards of Rev 15; the reporter and the wire don't change.

**The group.** A run whose `parent` is the pid of a known Claude Code session has no card of its own: it is a row in that session's card, newest last. If that Claude isn't known (it started before the
add-on, or has ended), the run keeps its own card as in Rev 15.
- The group is one item everywhere: one card, one in the chip's count, one of the six cards. It has Claude's state, icon, tint and place in the order. A waiting Claude stays waiting while a run goes on.
  Only if Claude is idle or finished while a run still goes on does the group count, sort and read as working; it never shows a check then.
- The group finishes when its last run leaves and Claude had already finished: only then come the message, the check and the finish sound, through the usual gates.
- Status line while the group is working: `Working with ${name}` for one run (`Codex`, `Antigravity`), `Working with ${count} agents` for more. The other states keep their own text.
- A card with runs has no dismiss button and ignores Delete (Rev 10's rule: something is working). Clear finished leaves it.

**The arrow.** Only on a card with runs: a 32 px round button at the end of the row, after the time or Show, `andromeda-expand-more-symbolic` 18 px on the plate's fill, the card's own hover and focus looks. A click
opens or closes the group and never opens the terminal; a click anywhere else on the card does what it did.
- Closed at first. Open or closed is remembered per Claude session while it is known, also after its runs end and new ones start. It never opens or closes by itself. When the last run ends the arrow and rows go.
- The arrow turns 180 degrees and the rows are uncovered over 200 ms with STANDARD; at once with animations off or reduced motion.
- Keyboard: Tab goes from the card to the arrow and on, Shift+Tab back; Enter and Space work the arrow. Name `Show agents started by ${title}` / `Hide agents started by ${title}`, with the accessible
  expanded state. If the arrow had the focus when it goes, the card takes it.

**The rows.** Under a 1 px line across the card (black at 12% light, white at 10% dark), each 42 px high at the default text size and growing with Large Text: a 28 px plate with the agent's 14 px icon and the working ring,
18 px from the card's start edge; the agent's name (9.75 pt, 600) and the folder's name (9 pt, secondary, ellipsized) on one line; the time at the end. The last row has 5 px more below it. Rows aren't buttons.
The card's accessible name adds the status line only; an open row's text can be read on its own. All of it mirrors right to left.

**Height.** The list grows with an open group up to a fixed cap: the height of six closed cards and their five gaps, also when there are fewer cards (a missing card counts as the tallest one there). Only content taller
than that, or than a short work area allows, scrolls and gets the room for the scroll bar, whether from more cards or from open groups; otherwise the cards keep their width when a group opens. Opening a
group near the end scrolls its rows into view.

**Checks.** `tools/agent-sessions-test.js`: grouping, unknown parent, order, chip count and state for each Claude state, status text. Probe `agents`: closed and open card, the arrow by click and keyboard, a click on the arrow doesn't
activate the terminal, two runs ending one by one, remembered state, the cap with an open group, a run without a known Claude, no dismiss; at scale 1, 1.667, 2 and Large Text, with shots in light and dark.

**Known limits.**
- With two or more runs the closed card says only how many; the names don't fit beside the time and the arrow.
- A closed card doesn't show how long each run has been going.
