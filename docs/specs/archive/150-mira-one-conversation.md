# 150 Mira: one conversation in the menu and the window, kept chats, a window like Claude's

**Removed by spec 151**

**Goal (user, 2026-12-18):** "We should redesign the app as it's limited and also very disconnected from the top bar. Use Fable to decide how we want to integrate the top bar Mira with the app Mira,
and also look at the UI UX strengths of Claude web and see if we can integrate that in Mira (like history, connections, etc)."
Decided by Fable (2026-12-18). Mockups (light and dark): https://claude.ai/artifact/QbyfLAZXqfMZpWggkigRWm **Approved by the user (2026-12-18):** the mockups ("I like this"), the four defaults under Answers, the thinking outline (section 6) and conversation mode (section 7). All of it ships in v56; v56 waits for it.

**Changes spec 142:** "The list lives only in the window: closing clears it, nothing is saved" (The pill and the app), "Closing forgets the conversation" (phase 5b), "The list isn't taken along" (phase 5b known limit) and
"`Opened`: … this one closes" (phase 3b-2). Everything else in 142 and 148 holds. Spec 148's "nothing is logged" and "titles never written to disk" hold unchanged.

## What the user sees
- **One Mira in three sizes.** The pill (Super+M, one quick thing), the menu under the top bar icon, and the window show **one current conversation**. A request sent in the menu shows in the window, and the other way round, live.
- **Open in a window** takes the menu's rows along. The menu, opened while the window is open or within 10 minutes of the last turn, shows the conversation where it was.
- **Chats are kept** on this computer, in a sidebar in the window: New chat, search, Pinned, Today, Yesterday, Earlier. A Temporary chat keeps nothing.
- **The field shows who answers** (a chip: Local model, Claude, ChatGPT, Gemini) and has a `+` menu for a part of the screen, a picture and connected apps, so nobody has to remember the phrases.

## Not in it
Projects; artifacts or a side panel; branching; automatic memory across chats; a second settings UI (the window links to Mira's existing page, spec 144); full-duplex voice. Web assistants' answers
(Gemini, ChatGPT and Claude in their own windows) stay in those assistants and are never kept by Mira.

## 1. One conversation, owned by the Shell
**Why the Shell:** it is the only process that always runs while Mira is on, it already makes every outcome, and it holds the live buttons (Undo, Cancel, jobs). The window stays a viewer that starts when opened and quits when closed.
Rejected: the GTK app as a service (the menu would wait on a second process, memory held all day); a file as the live channel (two writers, and private turns would touch disk).

**`lib/miraConversation.js`** (pure, no GI imports): `class MiraConversation` with `id` (string, `GLib.uuid_string_random()` passed in), `started`, `temporary` (bool), `turns`, `append(turn)`, `update(turnId, fields)`, `snapshot()` (JSON-safe copy), `lastTime()`.
A turn: `{id, time, via, request: {text, private, keep}, answer: {kind, mood, title, subtitle, button, actId, text, model, private, keep}}`. `via` is `menu`, `window`, `pill`, `voice`, `glint` or `routine`. `text` is a local answer's full text, filled when its turn ends.
- Every request from the pill, the menu, the window, Glint and a routine goes through `VoiceFeature._run` and is appended. The menu and the window are two views of it.
- **Ends** on `New chat`. A chat without a picture also ends 10 minutes after its last turn while the window is closed (checked when a view opens; no timer). The pill's turn joins it, so its Undo is reachable from the menu.
- **Live buttons follow the conversation, not the window.** Today `MiraService._lostOwner` (`features/miraService.js`) forgets every answer and `Act` id when the window's name goes away; they move to the conversation and are forgotten when it ends. At most 50 `Act` ids per conversation, as today.
- **Local answers stream only in the window** (142 phase 17 B, one renderer). The window reports each finished turn to the Shell (`LocalStage` stage `turn`: text, model line, `private`). The menu shows such an answer as a 3-line plain-text preview with `Open`, which opens the window there.
  A window started cold is given the thread's turns, so a follow-up keeps its context. St has no markdown or code view, and streaming inside a grabbed popup means relayouts: not in the menu.
- **Window:** single window, quits on close (no change). It no longer closes on `Opened`: the turn stays as `Asked Gemini` (title), `The answer is in Gemini's window` (second line).
- Known limit: closing the window stops a local answer that is still streaming; the part received is kept.
- Known limit: the sidebar's `Routines` link opens Mira's page at the Calendar row next to the Routines group, because Routines has no searchable row of its own.

**Bus** (`lib/miraBus.js`), added to the interface:
```xml
<method name="Conversation"><arg type="s" direction="out" name="json"/></method>
<method name="NewChat"><arg type="b" direction="in" name="temporary"/></method>
<method name="OpenChat"><arg type="s" direction="in" name="id"/><arg type="b" direction="out" name="opened"/></method>
<method name="DeleteChat"><arg type="s" direction="in" name="id"/></method>
<method name="PinChat"><arg type="s" direction="in" name="id"/><arg type="b" direction="in" name="pinned"/></method>
<method name="RenameChat"><arg type="s" direction="in" name="id"/><arg type="s" direction="in" name="title"/></method>
<method name="SetAssistant"><arg type="s" direction="in" name="assistant"/></method>
<signal name="Turn"><arg type="s" name="json"/></signal>
<signal name="State"><arg type="a{sv}" name="state"/></signal>
```
`Turn` carries a new or changed turn of the current conversation, `Conversation` the whole of it (the window asks once at start, then follows `Turn`). `State`: `assistant` (s), `connected` (as), `history` (b), `temporary` (b), `localOnly` (b), sent at start and on change.
Titles are at most 80 characters; JSON at most 256 KiB, else `InvalidArgs`. Same caller check as today.

## 2. Kept chats
- **Where:** `~/.local/share/andromeda/mira/chats/<id>.json` and `index.json` (`[{id, title, started, updated, pinned}]`). Files 0600, the folder 0700. **The Shell is the only writer**: async, once per finished turn, never per token, write to `.tmp` then rename.
  The window reads the files for the sidebar and search, and changes them only through the bus. It watches `index.json` with a plain `Gio.FileMonitor` (never `Gtk.DirectoryList`, gotchas).
- **Which chats:** only one with at least one question. Command-only chats ("Open Files", "Set a 10 minute timer") are never written.
- **Title:** the first question, at most 60 characters, cut at a word. Rename in the row's menu.
- **Two flags, default-deny.** `private` keeps its meaning (never sent online without asking). New `keep`, set only by the code that makes the turn, default false.
  - Kept: what the user typed, pasted or said (pasted text stays `private: true`, so a reopened chat still never sends it); results of fixed-phrase commands and timers; local model answers, Claude's help, web search and second opinions to those questions; the model line.
  - **Never kept:** anything read from mail, calendar, Drive or files (also event and mail titles); the brief and offers; file-search and job results; plan steps (they can name windows); Glint's pictures and selections; the clipboard; audio;
    any answer whose thread saw one of these. Such a turn keeps the user's words and one dim line: `This answer wasn't kept`.
- **How long:** setting `Keep chats` with `30 days` (default), `90 days`, `Until I delete them`. Pinned chats never expire. At most 200 chats, oldest unpinned first. Pruned in `enable()` and after a write; no timer.
- **Temporary chat:** a toggle on an empty chat, in the window and the menu. Nothing of it is written. The header says `Temporary chat`, the sidebar doesn't list it. ("Private" already means "never sent".)
- **Delete:** per chat (row menu, with Undo for 5 s); `Delete all chats` on Mira's page, with a confirmation; Reset all, Remove Mira and the uninstaller delete the folder.
- **Reopening** a chat makes it the current conversation; its `Act` ids are gone (buttons show as done, no Undo). The local thread is re-seeded from the kept turns.

**New privacy text** (replaces 142's "nothing is saved"): "Mira keeps chats on this computer while `Keep chats` is on: your words and her answers to them. Never what she read from your mail, calendar, files or screen, and never audio. Nothing is kept in a Temporary chat. Nothing goes to the journal."
Known limit: plain JSON at rest, like browser history. Old chats reach a model only when the user reopens one and asks again.

**Keys:** `voice-history` (b, true), `voice-history-days` (i, 30; 0 = until deleted). Rows on Mira's page in a new group `Chats`, after `Questions`: `Keep chats` (switch), `Keep them for` (30 days, 90 days, Until I delete them), `Delete all chats…`.

## 3. The window
libadwaita 1.10.0, GTK 4.24.2 (checked on Fedora 45).
- `Adw.OverlaySplitView` (the conversation first, the sidebar second) with an `Adw.Breakpoint` at `max-width: 640sp` that sets `collapsed`; `sp` makes Large Text collapse it earlier by itself.
- **Wide** (opens at 880 × 640, then its last size): sidebar 240 (min 220, max 280), conversation in an `Adw.Clamp` of 720. **Narrow** (under 640sp, minimum 360 × 360): today's look, the sidebar slides over from the header button. Maximize allowed.
  Size and maximized state in `~/.local/state/andromeda/mira-window.json`, written on close. The Shell still places the first window (142 phase 3b-2), now at this size.
- **Header:** sidebar toggle (Ctrl+Shift+S, tooltip `Show chats`), the 28 px face, the chat's title (or `Mira`, or `Temporary chat`), `New chat` (Ctrl+N, `list-add-symbolic`, tooltip `New chat`), and on an empty chat the Temporary toggle.
- **Sidebar** (`Adw.Sidebar`): `New chat`, search (Ctrl+K; matches titles and kept text), sections `Pinned`, `Today`, `Yesterday`, `Earlier`, then `Running` (Mira's jobs, while any run). Row menu: `Pin`/`Unpin`, `Rename…`, `Delete`.
  Footer links `Routines`, `Connected apps`, `Settings` open Mira's page (spec 144) at that group. Empty: `Your chats will show here`, second line `They stay on this computer. Turn this off in Settings.`
- **Empty chat:** the 88 px greeting face (142, Fable option A), `Good morning, ${name}` (first word of the real name, `GLib.get_real_name()`; `Good morning` when it is empty or `Unknown`; morning 5:00–11:59, `Good afternoon` 12:00–17:59, `Good evening` else),
  then "What can I do for you?", then 148's suggestions as chips (the fixed four when 148's suggestions are off). The field stays at the bottom, as in the menu.
- **Rows** as today. New: `Copy` on every answer; `Edit` on the last request only (puts it back in the field, the old turn stays). `Try again`, `Ask instead` and the code blocks' `Copy` stay.
- Files: `mira/sidebar.js`, `mira/conversation.js` (rows and the empty chat, taken out of `window.js`), `mira/window.js` keeps the frame, the field and the bus.

## 4. The field, and the menu
**Field** (window and menu):
- **`+`** opens a menu: `Ask about part of the screen` (Glint's picker; the window hides while picking), `Add a picture…` (only with a model on this computer that sees pictures. The picture, its answers and everything asked after it in that chat never leave this computer: a model server on another computer is refused with `Pictures stay on this computer`; `Ask instead` opens the assistant empty, spec 148 part E), `Search Gmail…`, `Search Drive…`, `Search my calendar…`, `Search the web`.
  A search item puts a removable chip in the field (`Gmail ×`); the next request runs as that search (148 part D, part E `web`). An app that is off shows `Connect Gmail…` and opens Settings at `Connected apps`. Hidden with the other Claude tools where `claudeToolsShown` is false.
- **Who answers:** a chip before the microphone with the assistant's mark and name: `Local model`, `Claude`, `ChatGPT`, `Gemini`. Its menu writes `voice-assistant` (one truth with Settings); each row has a second line: `On this computer` or `Sent to ${name}`. A small cloud mark shows on the chip when questions leave the computer.

Known limit: after a picture, that chat can't use a model server on another computer until New chat; Glint selections are not local-only and follow spec 13 (`Your selections are sent to HOST`).
- Known limit: a picture request that fails before the Shell accepts it leaves an ordinary chat, so a typed follow-up can use online help. Only the typed text can go out.
- Attaching a picture makes the whole chat local-only until New chat. The flag survives closing the window and reopening a kept chat.
  The `Local model` chip is disabled, online requests are refused, and **Ask instead** opens the chosen assistant with an empty prompt.
- Known limit, **blocks a public release** (reviews of c2b998b23 and c6dca23f3): a question asked from the Super+M pill while a picture answer is streaming in the window, or after it finished, starts a new local handoff, which closes the picture's renderer; the picture answer stops and later follow-ups lose the picture. Fix: route the pill's follow-ups through the active renderer, and answer `One question at a time` while it is busy.
- Known limit: in conversation mode, a picture that is over 50 MB or can't be decoded shows its error but leaves listening paused until the user speaks or taps the microphone.
- Known limit: locking the screen while a large picture is still decoding can let that picture's question go out after unlock, in the same chat.
- Known limit: if Mira turns off just as **Ask instead** hands a Glint selection to the Shell, the D-Bus call can fail before the Shell owns the files, and the selection PNGs stay until Glint's next capture prunes them or the session ends.

**Menu** (spec 142 phase 5b, same 420 surface and style, no blur):
- Header: face, title, `New chat`, `Open in a window`.
- Opened with a current conversation (window open, or last turn under 10 minutes): the conversation, newest at the bottom, at most its last 20 turns. Else the greeting, the chips and up to 3 recent chats under them (title, time); a recent chat opens in the window.
- The field with the `+` and the who-answers chip. In the menu each of them opens its list **inside the menu**, in place of the conversation, with a back button at its top (no popover over a grabbed menu); picking an item or Esc closes the list.
  A local answer shows as its preview (above). The Temporary toggle on an empty chat, as in the window.

## 5. Contracts shared by the builds
Every build uses exactly these names, so they can run at the same time.

**Turn** (`lib/miraConversation.js`, sent as JSON by `Turn` and `Conversation`):
`{id, time, via, kind, request, answer}`. `id` `'t1'`, `'t2'`… per conversation. `time` wall-clock ms. `via`: `menu`, `window`, `pill`, `voice`, `glint`, `routine`, `conversation`.
`kind`: `command` (fixed phrases, timers, settings, apps, desks), `question` (local model, Claude's help, web search, second opinions), `handoff` (a web assistant's own window), `plan`, `files`, `job`, `connected`, `brief`, `offer`, `help` (the online-help card).
`request`: `{text, private, keep}` or `null` (brief, offer). `answer`: `{mood, title, subtitle, button, actId, text, model, private, keep, ask, pending}`; `actId` is 0 without a button, `pending` is true until the answer is final.
**`keep` is set where the turn is made (build A):** `command`, `question`, `handoff`: request and answer `true`, except an answer whose thread saw mail, calendar, Drive, files, a picture, a selection or the clipboard (`private` from that source), which is `false`.
`plan`, `files`, `job`, `connected`: request `true`, answer `false`. `brief`, `offer`, `help`: `false`. A turn from Glint with a picture: request `true` (its words), answer `false`.
**Conversation** JSON: `{id, started, temporary, emoji, turns}` (`emoji` from section 10, `''` until picked).

**Kept chat on disk** (`lib/miraHistory.js`, `lib/miraHistoryStore.js`): folder `GLib.get_user_data_dir()/andromeda/mira/chats` (0700), files 0600.
- `<id>.json`: `{v: 1, id, title, emoji, started, updated, pinned, turns}` plus `localOnly: true` for a local-only chat. Each turn is `{id, time, via, kind, request, answer}` with `request` `{text, private}` or `null`, and `answer` `{mood, title, subtitle, text, model, private}`, `{notKept: true}` or `null`. Nothing else is written (no `actId`, `button`, `keep`).
- `index.json`: `{v: 1, chats: [{id, title, emoji, started, updated, pinned}]}`, newest `updated` first.
- `lib/miraHistory.js` (pure, no GI): `HISTORY_MAX = 200`, `TITLE_MAX = 60`; `hasQuestion(turns)`; `keptTurn(turn)`; `chatTitle(text)` (cut at a word, `…` when cut); `chatRecord(conversation, {title, emoji, pinned, updated})` (`null` for a temporary chat or one without a question);
  `indexEntry(record)`; `upsertIndex(index, entry)`; `removeFromIndex(index, id)`; `setPinned(index, id, pinned)`; `renameInIndex(index, id, title)`; `pruneIndex(index, now, days, max)` → `{index, removed}` (`days` 0: no age limit; pinned never by age or count);
  `groupChats(index, todayStart)` → `[{name: 'pinned'|'today'|'yesterday'|'earlier', title: 'Pinned'|'Today'|'Yesterday'|'Earlier', chats}]` without empty groups; `chatMatches(record, query)` (case-insensitive, title and kept text); `parseIndex(text)`, `parseChat(text)` (`null` or an empty index for anything malformed).
- `lib/miraHistoryStore.js` (Gio only, async, Promise-based like the other `lib/` stores): `historyDir()`, `readIndex()`, `readChat(id)`, `writeChat(record)`, `writeIndex(index)` (both write `.tmp` then rename), `deleteChat(id)`, `deleteAllChats()`. Ids are checked against `^[A-Za-z0-9-]{1,64}$` before any path is made.

**GTK widgets** (new files, no bus, no settings, signals only):
- `mira/sidebar.js` `MiraSidebar`: `setGroups(groups, currentId)` (each chat `{id, title, emoji}`; the emoji, when not `''`, before the title in a label of the row's font), `setRunning([{id, title, progress}])`, `setSearching(bool)`; signals `new-chat`, `open-chat(s)`, `pin-chat(s, b)`, `rename-chat(s, s)`, `delete-chat(s)`, `search-changed(s)`, `open-settings(s)` (`routines`, `connected`, `settings`). Rename asks in an `Adw.AlertDialog` with an entry (`Rename chat`, buttons `Cancel`, `Rename`).
- `mira/composerExtras.js`: `MiraPlusButton` (`setItems({picture, gmail, drive, calendar, web})`, each `'on'|'off'|'hidden'`; signal `picked(s)`: `region`, `picture`, `gmail`, `drive`, `calendar`, `web`, `connect-gmail`, `connect-drive`, `connect-calendar`), `MiraWhoChip` (`setAssistant(s)`, `setCompact(b)`; signal `chosen(s)`: `local`, `claude`, `chatgpt`, `gemini`), `MiraScopeChip` (`setScope(s)`; signal `removed`).
- `mira/thinkingRow.js` `MiraThinkingRow` (section 6): constructor `{size}` (20 in the window), `setStatus(text)`, `finish()` → Promise resolved when faded.

**Bus additions** as in section 1, plus `Converse(b on)` (method), `Mode(s state)` (signal: `off`, `listening`, `thinking`, `speaking`) for section 7, and `RunScoped(s text, s scope, b private)` (method, `scope` `gmail`, `drive`, `calendar`, `web`; same result as `Run`).

## 6. Mira thinking: her outline under your message (user, 2026-12-18)
- Right after a request is sent from the window or the menu, a row under it shows **Mira as an outline**: stroke only, no fill, `drawMira(..., {line: ink})` from `lib/miraFace.js`, mood `thinking` (v55's Soft thinking smile: the tilt, the looking around and the soft smile, the same `MiraFace` timeline).
- **Size (user, 2026-12-18):** window 20 px, menu 16 px. The outline's stroke scales with it but is never under 1.5 px (logical), so it stays visible at scale 1: `drawMira` takes `{line, minStroke: 1.5}`. The outline is centered vertically on the status label's first line; the row's height comes from the 13 px label, so Large Text grows it. Ink: the window's text color (`widget.get_color()`) at alpha 0.75; in the menu the theme node's foreground at alpha 0.75. Beside it, 13 px dim, what is happening: `Mira is thinking` for commands and plans,
  `Your local model is thinking`, `Asking Claude…`, `Claude is looking in your Gmail…` (148's texts), `Asking Gemini…` until a web assistant's window is there. It replaces the spinner rows that show these texts today.
- It fades in over 150 ms, starting 120 ms after sending, so a command that is done at once never shows it. The answer, an error or a canceled request replaces it: the outline fades out over 150 ms and the answer's first content fades in at the same top, so nothing jumps. Without animations or with reduced motion: no fades, and the face holds the thinking pose still.
- Only the newest pending request has it. While it shows, the header face (window) and the menu's header face stay `resting`, so only one Mira moves.
- Drawing as `MiraFaceActor` and the window's face do now: only while mapped, at most 60 times a second, nothing on the lock screen, `cr.$dispose()` after each draw.

## 7. Conversation mode (user, 2026-12-18; the last build)
- **Start:** one tap on `Talk with Mira` (icon `icons/mira-conversation-symbolic.svg`: five rounded bars, the listening face's equalizer, 16 px), a button just before the microphone in the window's field and in the typing pill. From the pill it opens Mira's window with the mode on.
- **Loop**, half-duplex: listen (phase 14's auto-send ends the turn when she hears you're done) → the request runs as typed text would, `via: 'conversation'` → she speaks the answer (phase 8, sentence by sentence) → 300 ms later she listens again. A turn with nothing to say listens again at once.
  The microphone is never open while she speaks. Answers that show as text in her window are spoken, also Claude's, ChatGPT's and Gemini's (second opinions, help, connected apps); a web assistant's own window is not read.
- **Cutting her off:** the shortcut, a tap on the microphone or on `Talk with Mira` while she speaks stops her (142's stop rules) and she listens again.
- **Ends** on Esc, a tap on `Talk with Mira` while she listens, the window closing, the screen locking, Mira turned off, and 8 s of listening without speech starting. Then `Conversation ended` shows once as a dim line in the list.
- **While on:** `Talk with Mira` is filled with the accent; the field's hint is `Listening…`, `Mira is thinking`, `Mira is speaking` (`Mode` signal); the face follows as today. Typing still works and pauses listening until sent.
- **Models stay loaded** while the mode is on: the speech helper (phase 14) and the voice (phase 8) don't exit between turns; both are released within 2 s after it ends. One mode at a time; Dictation and the pill's hold-to-talk are refused while it runs, with 142's busy message.
- Turns are kept as text like typed ones (`via: 'conversation'`). Audio is never kept.
- Full-duplex (talking over her) stays out.
- Known limit: starting a conversation while Dictation is downloading a language other than English stops that download; start it again on Dictation's page.
- Privacy text (142) gains: "In a conversation with Mira the microphone is on while she listens, from her turn to yours, and off while she speaks."

## 8. Builds (all in v56)
Run at the same time where they share no files. Codex reviews every diff; probes through `tools/probe/select.sh`.
| Build | Who | Owns | Waits for |
|---|---|---|---|
| A. One conversation | Codex | `lib/miraConversation.js` + test, `features/voice.js` (turn making, `kind`/`keep`), `features/miraService.js`, `features/miraMenu.js` (resume, Open in a window carries rows), `lib/miraBus.js`, `mira/window.js` (snapshot + `Turn`, no closing on `Opened`), `mira/localAnswer.js` (report and re-seed turns) | — |
| B. Kept chats store + settings | Neon | `lib/miraHistory.js`, `lib/miraHistoryStore.js` + tests, schema keys, `settings/addons/voice.js` group `Chats`, `lib/settingsIndex.js`, `lib/settingsReset.js`, Remove Mira and the uninstaller deleting the folder | — |
| C. Window widgets | Neon | `mira/sidebar.js`, `mira/composerExtras.js`, `mira/thinkingRow.js`, `icons/mira-conversation-symbolic.svg` | — |
| D. Conversation mode, Shell side | Codex | `features/miraConverse.js` (new), speech and voice keep-alive, `Converse`/`Mode` on the bus object, the pill's `Talk with Mira` | — (merges with A by hand where both touch `lib/miraBus.js`) |
| E1. Shell integration | Codex | history writer in the Shell (`features/miraHistoryWriter.js`: write per finished turn, prune in `enable()`, watch `index.json` and start a new file id when it disappears), chat methods, `State`/`SetAssistant`/`RunScoped`, the menu's New chat, recents, preview, `+` and who lists, thinking outline in the menu | A, B |
| F. "Hey Mira" | Codex (runtime), manager (training, gates) | section 11's files | — |
| E2. Window integration | Codex | `mira/window.js` and `mira/conversation.js`: section 9's window parts, split view, header, greeting, sidebar wiring (reads with `lib/miraHistoryStore.js`, changes through the bus), Undo toast on delete (5 s, the bus call waits), composer extras, thinking row, Copy and Edit, size in `~/.local/state/andromeda/mira-window.json`, Temporary toggle, `Talk with Mira` | A, B, C, D, 148-web-mouth |

## 9. Carries 148 Rev 2 and 142 phase 18 (user, 2026-12-18)
The branch `148-web-mouth` is part of this spec and ships with it in v56. Where they overlap, this spec's window wins.
- **Kept as built** (merged before E2): 148 Rev 2's logic: Claude helps by itself with web search (`lib/miraHelp.js` `helpPolicy`, `features/miraHelp.js`, `features/miraWork.js` `localHelp` with `web: true`, `WEB_RE`/`LOCAL_RE`, `MIRA_PROMPT` in `lib/localModel.js`),
  and 142 phase 18's pure helpers `writingLevel(t)` / `writingDuration(words)` in `lib/miraFace.js` and `LocalAnswer`'s `writing(words)` option.
- **Rebuilt in E2's window** (its `mira/window.js` changes are dropped): the silent mouth on the header face while text appears (142 phase 18's timings, levels, holds and stops, unchanged), `Searched the web` and `Claude helped with this` lines under Claude's answer with the Claude mark,
  and no card while Claude is asked by itself: the thinking outline (section 6) says `Asking Claude…` instead. Mockups: https://claude.ai/artifact/9ixS8zW9WU3DYWf5jrridy.
- When the outline is showing, the header face rests (section 6); the mouth moves only while answer text appears, which is after the outline has gone.

## 10. A face for each chat (user, 2026-12-18)
- **One emoji per chat,** from the curated table below, picked **once**, in the same step that titles the chat (the first time it is written, from the first question's text), stored on the chat (`emoji` in the chat file and its index entry, `''` for none) and never changed, also not by Rename. No model call: `chatEmoji(text)` in `lib/miraChatEmoji.js` (pure) matches keywords.
  Nothing matches: `''`, and the chat shows Mira's face. The current conversation carries it too (`Conversation` JSON gains `emoji`).
- **Matching:** lowercase the text and split it into words (letters and digits). A keyword matches a whole word; one ending in `*` matches words that start with it; a keyword of several words matches them in a row. Each emoji scores one point per keyword that matches; the highest score wins, a tie goes to the one earlier in the table; 0 points gives `''`.
- **Where:** in the window's title spot, before the chat title, and before each chat in the sidebar (`setGroups` chats gain `emoji`). Recents in the menu: none (the menu stays plain).
- **Mira's face takes the title spot while she is active:** listening, thinking (the face rests there while the outline moves under the message, section 6), speaking, and writing an answer (142 phase 18's mouth keeps working there). When she is idle again it cross-fades back to the chat's emoji. `Gtk.Stack` crossfade, 150 ms each way; GTK drops the fade when animations are off.
- **Temporary chat:** a **dashed** Mira outline, standing still (`drawMira(cr, size, resting picture, {line: ink, dashed: true})`, no ticks), so it never looks like the thinking outline, which is solid and moving. While Mira listens, thinks, speaks or writes, her moving face takes the title spot in a Temporary chat too, as in any chat; the dashed outline comes back when she rests (decided 2026-12-18 at build E2's spec check).
- **A new, empty chat:** the greeting face on the page as today, and Mira's face in the title spot once the greeting face has gone.
- **Size:** the emoji is a label with the title's font at `font-size: 1.25em` (color emoji font), so Large Text grows it; the face and the dashed outline are drawn at that label's height (at least 24 px), so all three take the same spot without a jump.

| Emoji | Keywords |
|---|---|
| ✈️ | flight*, flying, airport*, trip*, travel*, vacation*, itinerar* |
| 🏨 | hotel*, airbnb, resort*, booking* |
| 🗺️ | map*, route*, direction*, navigat* |
| 🏔️ | hik*, mountain*, trail*, camping |
| 🏖️ | beach*, ocean, surf* |
| 🚗 | car, cars, driving, road trip, mileage, tire* |
| 🚆 | train*, rail*, subway, metro |
| 🚲 | bike*, bicycle*, cycling |
| 🍳 | cook*, recipe*, cast iron, skillet*, fry*, frying, breakfast |
| 🍰 | bake, baking, cake*, dessert*, cookie* |
| 🍕 | pizza*, restaurant*, takeout, dinner*, lunch* |
| ☕ | coffee, espresso, latte* |
| 🍷 | wine*, cocktail*, beer* |
| 🥗 | diet*, calorie*, nutrition*, salad*, protein* |
| 🍎 | fruit*, vegetable* |
| 🛒 | grocer*, shopping list |
| 💻 | code, coding, program*, function*, bug*, compil*, script*, python, javascript, typescript, rust, git, github, regex* |
| 🐧 | linux, fedora, gnome, kernel*, systemd, bash, terminal*, shell |
| 🖥️ | monitor*, display*, dpi, resolution*, scale |
| 🌐 | website*, browser*, html, css, url*, domain* |
| 🔒 | password*, security, encrypt*, vpn, 2fa |
| 📱 | phone*, android, iphone, smartphone* |
| 🎮 | game*, gaming, steam, xbox, playstation, nintendo |
| 🤖 | ai, llm*, claude, chatgpt, gemini, prompt* |
| 🔌 | battery, batteries, charg*, usb, cable* |
| 📶 | wifi, router*, network*, bluetooth |
| 🖨️ | print*, scanner* |
| 💾 | backup*, rsync, disk*, storage, ssd*, ebusy |
| 📈 | stock*, invest*, portfolio*, crypto* |
| 💰 | budget*, money, saving*, salary, price*, cost* |
| 🧾 | tax*, invoice*, receipt*, refund* |
| 💼 | job*, career*, interview*, resume*, coworker* |
| 📧 | email*, mail, inbox, newsletter* |
| 📅 | calendar*, schedul*, appointment*, tomorrow morning |
| 📝 | note*, summar*, essay*, draft*, outline*, writing |
| 📊 | spreadsheet*, excel, chart*, statistic* |
| ⚖️ | law*, legal, contract*, lease* |
| 🏠 | house*, home, rent*, mortgage*, apartment* |
| 🔧 | repair*, plumb*, diy, wrench* |
| 🪴 | plant*, garden*, seed*, lawn* |
| 🧹 | clean*, laundry, chore* |
| 🛋️ | furniture, couch*, sofa*, decor* |
| 🔥 | furnace*, thermostat*, heating |
| 🩺 | doctor*, symptom*, medic*, health*, fever* |
| 💊 | pill*, dose*, dosage*, vitamin*, prescription* |
| 🏥 | hospital*, insurance, clinic* |
| 🏃 | running, workout*, exercis*, gym, fitness, marathon* |
| 🧘 | yoga, meditat*, stress*, sleep* |
| 🦷 | teeth, tooth, dentist* |
| 📚 | book*, novel*, author*, reading list |
| 🎓 | school*, class*, exam*, homework, study, studying, college*, universit* |
| 🧮 | math*, calculat*, equation*, percent*, convert* |
| 🔬 | science, physics, chemistr*, biolog*, experiment* |
| 🌍 | history, historic*, countr*, capital*, geograph* |
| 🗣️ | translat*, language*, spanish, french, german, japanese, grammar |
| 🌌 | space, planet*, galax*, nasa, moon* |
| 🎵 | music, song*, playlist*, album*, guitar*, piano* |
| 🎬 | movie*, film*, netflix, tv |
| 📷 | photo*, camera*, picture*, image* |
| 🎨 | draw*, paint*, design*, color*, art, artist* |
| ⚽ | soccer, football, basketball, baseball, hockey, sport* |
| 🎁 | gift*, present*, birthday*, christmas, holiday* |
| 🎉 | party, parties, celebrat*, wedding*, anniversar* |
| ❤️ | love, relationship*, dating, date night |
| 👶 | baby, babies, kid, kids, child*, toddler*, parenting |
| 🐶 | dog*, pupp*, pet, pets, vet |
| 🐱 | cat, cats, kitten* |
| ☀️ | weather, forecast*, temperature*, rain*, snow*, sunny |
| ⏱️ | timer*, alarm*, remind*, countdown* |
| 🕰️ | time zone*, timezone*, clock* |
| 💡 | idea*, brainstorm*, suggestion* |
| 🧩 | puzzle*, riddle*, trivia, quiz* |
| ♟️ | chess, board game*, dice |
| 🧳 | packing, luggage, suitcase* |
| 🚀 | launch*, startup*, rocket* |
| 📦 | package*, shipping, deliver*, tracking number* |
| 🪞 | mirror* |
| 🌙 | dream*, bedtime |

## 11. "Hey Mira", opt-in (user, 2026-12-18; build F)
Changes 142's "no wake word, no open microphone": an opt-in wake word, off by default.
- **What it does:** with `Listen for "Hey Mira"` on, a small detector listens on the microphone in its own helper process. Only after it hears "Hey Mira" does speech recognition start, exactly as holding the shortcut does today (the pill, its listening face, phase 14's auto-send). Audio is never saved, logged or sent; the detector keeps at most its 2 s ring buffer in memory.
  A false wake only opens the listening pill, which closes by itself when no speech starts (phase 14's rules).
- **Detector:** openWakeWord's method (Apache-2.0 code): its `melspectrogram.onnx` and `embedding_model.onnx` feature models (Apache-2.0, Google's speech embedding) plus **our own** `hey_mira.onnx` classifier, run with `onnxruntime` on 16 kHz mono in 80 ms frames. Threshold 0.995 (set for precision, see below), at least 2 consecutive frames over it, then 2 s refractory.
  OpenWakeWord's pretrained phrase models (CC BY-NC-SA 4.0) are never downloaded or used.
- **Training `hey_mira.onnx`** (`tools/wake-word/`, run by the manager on the desktop, not at install): positives are synthetic "Hey Mira" clips from Piper voices (piper-sample-generator, MIT; voices trained on LibriTTS-R, CC BY 4.0), with speed, pitch and room variations; negatives and background only from data whose license allows shipping the trained model: LibriSpeech (CC BY 4.0), Common Voice (CC0; not used in v56, see below), MUSAN speech and noise (CC BY 4.0) and MUSAN's `rfm` music (CC BY 3.0), with near misses ("hey Maria", "hey Nina", "Mirror", "Hey Mia", "Myra", "Hamira") synthesized the same way.
  Not used: ACAV100M features and FMA music (non-commercial or mixed licenses). Each license is checked at its source page before download and recorded, with the dataset version, in `NOTICE.md`. The model is checked into `data/wake/hey_mira.onnx` (under 500 KB); the two feature models are downloaded with phase 7's speech download (pinned URL and SHA-256) and removed with it.
- **Key** `voice-wake-word` (b, false). Row on Mira's page, group `Talking`, after the shortcut row: `Listen for "Hey Mira"`, subtitle `The microphone stays on while you're signed in, and its indicator shows. Nothing is saved or sent.` Insensitive until the speech download is done (phase 7), with the same `Set up` button.
- **Listens only when:** the key is on, Mira is on, the screen is unlocked, the session is active, and none of these holds, re-checked on each change (signals, no polling): another app is recording or in a call (any audio source-output stream that isn't Andromeda's, from `Gvc.MixerControl`), a monitor is in fullscreen, Power Saver is on, the lid is closed (UPower `LidIsClosed`), Mira is already listening or speaking, conversation mode or Dictation runs. Paused, the helper closes the microphone; it exits after 30 s paused and starts again when needed.
- **Gates before merge (desktop):** on average under 3% of one core while listening (`pidstat` over 10 min of silence and 10 min of speech), and at most 1 false wake per hour of podcast/TV audio played into a virtual source (`pw-loopback` or a null sink, 2 h of material). The laptop battery check is owed by the user.
- **As trained and gated (2026-12-18, coordinator's rules for the v56 release):** Common Voice was not used (its downloads need a Mozilla Data Collective sign-in), so the speech negatives are 3,800 LibriSpeech dev-clean clips. A first model with MUSAN speech and noise only woke 27.6 times an hour on music. The shipped model adds MUSAN's royalty-free music (`rfm`: Kevin MacLeod, CC BY 3.0, credited in `NOTICE.md`) as negatives; MUSAN's other music (FMA, Jamendo, hd-classical: share-alike, no-derivatives or FMA licenses) is used only to count false wakes. The threshold is set for precision at **0.995** (coordinator: up to about 30% missed wakes is fine, the user says it again).
  - False wakes, offline (`tools/wake-word/false_wakes.py`, replacing the `pw-loopback` playback): 0.49 an hour on 2 h of held-out music where the threshold was chosen, 1.00 an hour on the next 4 h, **0.83 an hour over 6 h**. No podcast/TV set was available; music is the harder case for this model.
  - Recall: 297 of 300 held-out synthetic clips with speeds and voice noise unlike training. Real voices are not measured; the laptop voice check is owed by the user.
  - CPU: **1.45% of one core** over 10 min of real-time 80 ms frames (`tools/wake-word/cpu_gate.py`, the detector without the GStreamer capture; `pidstat` isn't installed, and the system Python 3.15 has no `onnxruntime` wheel, so the gate ran the shipped `load_detector` under Python 3.12).
  - **Rest after a quiet wake:** a wake that hears no words (live or final) within 4 s makes the Shell ignore wakes for 60 s, so music that keeps sounding like "Hey Mira" can't reopen the pill again and again.
  - Known limit in the training script: each `rfm` track is repeated before the 10% validation split, so a track can feed both training and the checkpoint check. The gate numbers above come from separate held-out music and aren't affected; the next training run splits by track first.
  - The packaged build only recommends `python3-onnxruntime`; without it the row shows the missing-dependency state.
- **Files:** `andromeda-mira-wake.py` (new helper: capture, features, classifier, prints `wake` lines on stdout; capture like the speech helper's), `features/miraWake.js` (Shell: start, stop, the conditions above, starting speech on `wake`), schema key, row in `settings/addons/voice.js`, `tools/wake-word/` (training script and README), tests `tools/mira-wake-test.js` (conditions, start/stop, no restart storms) and `tools/mira-wake-test.py` (frame logic with a stub model).
- Privacy text (142) gains: "With "Hey Mira" on, the microphone stays open while you're signed in and the screen is unlocked; a small model on this computer listens only for those two words, and nothing is kept or sent."

## Tests
- `tools/mira-conversation-test.js`: append, update, snapshot, 10-minute end, 50 `Act` ids, the pill's turn, temporary, `kind` and `keep` for every producer.
- `tools/mira-history-test.js`: keep rule per kind (mail, Drive, calendar, files, plan, Glint picture, clipboard never kept), command-only chats not written, titles, 200 limit, pinned exempt, 30/90/0 days, temporary writes nothing, groups, search, malformed files.
- `tools/mira-history-store-test.js`: write-then-rename, 0600/0700, bad ids refused, delete all; temporary directory removed even on failure.
- `tools/voice-feature-test.js`: menu → window carries the rows, window → menu shows them, `Act` survives the window closing, `Opened` no longer closes the window, lock and `disable()` with both open; conversation mode: loop, half-duplex, cut-off, each way it ends, models released.
- Probe step `voice`: menu request shows in the window; Open in a window keeps the rows; the thinking outline shows and is replaced; the sidebar collapses under 640sp and with Large Text; everything inside the monitor at scale 1, 1.667 and 2.

## Answers (user, 2026-12-18: yes to all four)
1. Kept chats on by default, 30 days, also for people who already use Mira, with the line in the empty sidebar saying where they are and how to turn it off.
2. Chats with pasted text are kept; it is still never sent online without asking.
3. Long answers only in the window, with a 3-line preview in the menu.
4. No automatic memory; a user-written `About you` row can come later if asked.
