# 148 Mira: offers, brief, routines, calendar, connected apps, help from Claude and apps by description

**Removed by spec 151**

**Goal (user, 2026-12-17):** Mira brings things up herself. "Let's do 1-4, skip 5 for now": 1 timely offers, 2 suggestions that fit the moment, 3 routines, 4 a daily brief;
"also calendars and morning briefs. possibly connect to chatgpt/claude/gemini and retrieve information if there's a connector". And: local models may ask a cloud one
"to get something more concrete": "Automatically if claude is signed in, else, if only local models are available, mira should ask the user if it can contact claude, gpt, or gemini for improved accuracy".
For v54. Mockups, approved by the user ("Yes this is good"): https://claude.ai/artifact/Lm91pPERdsEXP7agzQXTc8. This spec wins where they differ.

**Changes spec 142's "nothing runs unasked":** an offer and the brief may show, a routine the user saved may run, and a question may go to a signed-in Claude. Everything else in 142 holds.

## Not in it
Watching the screen, windows or messages (option 5, skipped by the user). Learning habits. Sending, changing or deleting mail, files or events through a connector. Connectors through Codex
(its other tools can't be turned off, 142 phase 12) or agy (needs the user's own Google Cloud project). Routines that close windows, move or trash files, or ask a model when they run.

## Rules for all parts
- Off until the user turns it on: offers, brief, mail in the brief, each connected app. `Ask Claude for help` works as the user decided and is the one exception.
- **Quiet** (`quiet()` in `features/miraProactive.js`): nothing shows by itself while the screen is locked, Do Not Disturb is on, a Focus session runs, the monitor of Mira's icon is in fullscreen,
  the screen is shared or recorded (titles are private), Mira's menu, pill, microphone or voice is busy, or any Shell menu or the overview is open.
- **No polling and no new clock:** everything is checked on `watchClock` (the shell's minute tick, as At a Glance does), on the event source's update, and on unlock.
- Event titles, mail and answers are data: shown as plain text through `cleanText`, at most 80 characters in a title and 600 in an answer, links never open, and nothing in them starts an action.
  They are never given to the planner.
- Nothing is logged. Titles of events and mail are never written to disk by this feature.
- Anything that uses Claude takes one use from `ClaudeUsage` first and names Claude where the result shows.

## Keys
| Key | Type, default | |
|---|---|---|
| `voice-offers` | b, false | Offers |
| `voice-offers-off` | as, [] | kinds turned off: `meeting`, `focus`, `battery` |
| `voice-brief` | b, false | Morning brief |
| `voice-brief-mail` | b, false | Mail in the brief |
| `voice-routines` | s, `'[]'` | JSON, see Part C |
| `voice-calendar-add` | b, true | Mira may add events, after her card |
| `voice-connected` | as, [] | `gmail`, `drive`, `calendar` |
| `voice-ask-claude` | s, `'auto'` | `auto`, `ask`, `never` |

State of the day, no titles: `~/.cache/andromeda/mira-day.json`, `{date, offers: <count>, quiet: <bool>, seen: [<hash of kind + event id + start>], brief: <bool>}`. Written like `ClaudeUsage` does; another date starts empty.

## Part A: the pure modules (no GI imports; a test each)
### `lib/miraOffers.js`
`nextOffer({now, events, battery, focus, off, day})` returns `null` or `{kind, key, title, subtitle, action, until}`. `events` as in spec 121 plus `link`; timed events only (`timedEvent`).
| Kind | When | Title / subtitle | Button |
|---|---|---|---|
| `meeting` | starts in more than 0 and at most 5 min, has a link | `${title} starts in ${n} minutes` (`in 1 minute`) / `Do Not Disturb turns on until it ends` | `Join` |
| `battery` | on battery, at most 25%, a timed event starts within 60 min, Power Saver available and off | `Battery at ${p}%, and ${title} is next` / `Power Saver makes it last longer` | `Turn on` |
| `focus` | Monday to Friday, 8:00 to 18:00, an event ended at most 5 min ago, none runs, the next one today starts in 60 to 180 min | `You're free until ${time}` / `A Focus session fits: ${m} minutes` | `Start Focus` |
- Priority as in the table. `until`: the meeting's start + 5 min; battery and focus: now + 15 min.
- `m` is the length set in Focus, at most the free time less 5 min.
- Once per `key` (in `seen`); `focus` once a day. At most 4 offers a day. 15 min between two, except `meeting`. Nothing when `day.quiet`.
### `lib/miraBrief.js`
`briefDue({now, day, on})`: on, not shown today, 5:00 to 11:59. `briefRows({now, weather, events, join})` returns `{title, subtitle, weather, events, more}`:
- title `Good morning` before 12:00, `Good afternoon` before 18:00, else `Good evening`; subtitle the long date (`Monday, December 7`).
- weather `{icon, title, subtitle}`: title `${temp}°, ${sky}` (only the temperature without a sky); subtitle `High ${h}°, low ${l}°` and, when a later hour today has rain or snow, `. Rain from about ${time}` or
  `. Snow from about ${time}`, each a whole template. Missing or stale weather: no row. Never invented words about how the day develops.
- events: today's not yet ended, all-day first as `All day`, at most 4; `more` = `and ${n} more`. None: one row `Nothing on your calendar today`. No calendar set up: no events part.
### `lib/miraSuggestions.js`
`suggestions({now, events, recent, dark, timers, desk, desks})` returns exactly 4 `{label, text}`; `text` is what the chip submits. First that apply, in order: an event in the next 60 min with a link: `Join ${title}` (at most 20 characters of
the title); any event today: `What's on today?`; next event in 30 to 120 min: `Focus until ${5 min before it}`; a file used in the last 24 h: `Open ${name}` (at most 24 characters); a timer runs: `Cancel the timer`; then today's four
(`Open Files`, `Set a 10 minute timer`, `Turn on dark style` or `Turn on light style`, `Go to desk 2`). With the calendar unavailable or the list loading: no suggestions from events, the others stay. Computed when the menu opens, never while it is open.
### `lib/miraCalendarPhrases.js`
`matchCalendar(text, today)`, after the same normalizing as `lib/voiceCommands.js`:
- `{kind: 'list', from, to, label}`: `what's on [my calendar]|what do I have|what's happening|show my calendar|my schedule` with `today` (default), `tonight`, `tomorrow`, a weekday, `this week` (through Sunday) or `next 7 days`. Beyond 7 days ahead: `{kind: 'far'}`.
- `{kind: 'next'}`: `when is|when's|what's my next meeting|event|appointment`.
- `{kind: 'free', at}`: `am I free today|tomorrow|WEEKDAY [at TIME]`.
- `{kind: 'add', event}`: `add|put|schedule|create … [to|on|in my calendar]` with a day or a time, read by `parseEvent` of `lib/glintEvent.js`. Only with a date or time found; `add a timer`, `add a desk` stay commands. The title is the text
  without the verb, the day, the time and `to my calendar`; capital first letter. Without `my calendar`: not with `put`, not when the title starts with `the`, and not for desks, timers, folders, files, notes, lists, alarms, reminders, windows, apps or routines. `for 30 minutes`, `for an hour` set the length; else one hour, at most to 11:59 PM. A time without a day that is already past: tomorrow.
- `{kind: 'brief'}`: `good morning`, `brief me`, `my brief`, `morning brief`.
### `lib/miraRoutine.js`
- `matchRoutine(text)`: `every day|weekday|weekend|WEEKDAY[, WEEKDAY][ and WEEKDAY] at TIME REST` or `REST every … at TIME`; returns `{days: [1..7], time: 'HH:MM', rest}`. No time: `{kind: 'missing-time'}`. REST starts with a command word, else `null` (`firefox crashes every day` is for the model).
- `routineSteps(rest, targets)`: split at `, and`, `,`, `then` and `and`, then `parseCommand` on each part; a part without a verb takes the last one (`open Mail and Calendar`). Every part must be one clear action from ROUTINE_TOOLS:
  `open_app`, `switch_desk`, `set_volume`, `set_muted`, `set_do_not_disturb`, `set_dark_style`, `set_timer`, `brief`. 1 to 6 steps, else `null`.
- `readRoutines(text)` checks every field and drops what doesn't fit; at most 10 routines: `{id, title, days, time, on, steps: [{tool, args}]}`. `dueRoutine({now, last, routines})`: due since `last`, at most 30 min ago.
- Title: `Weekdays at 9:00 AM` form (`Every day`, `Weekends`, `Mondays and Fridays`). No names, so no extra question.
### `lib/miraHelp.js`
`needsHelp({question, answer, plan})` returns `null`, `'web'` or `'think'`:
- `web`: the question asks for something current: `today's|tonight|latest|news|right now|currently|this week's|score|stock|price of|exchange rate|open now|who won|release date`, and it isn't a calendar, weather or file phrase, nor about this computer (its time, volume, battery, network, desks, windows, apps, screen, or `my`).
- `think`: the local answer carries the marker below, or the local planner failed its check (`cannot-plan`, checkPlan's default case, or only `cannot_do` steps).
- `splitMarker(answer)`: takes a last line that is exactly `[needs help]` off the answer. Never shown, also not while the answer is streaming.

## Part B: offers and suggestions in the Shell
`features/miraProactive.js`, class `MiraProactive(host)`, owned by `VoiceFeature`, made in `enable()`. It retains `watchNextEvents` only while offers or the brief are on or the menu is open.
- **Card** (`features/miraCard.js`): under Mira's icon, the menu's place, width 420, padding 12, radius 28, surface, shadow and frosted glass. Not modal: no grab, no focus taken, `trackFullscreen: true`. Face 40 px with the mood `asking`, title 16 px semibold,
  subtitle 13 px, a 36 px `More choices` button, then `Not now` and the action, 40 px high, right-aligned. In 250 ms: fade and 10 px down from the icon; out 150 ms. No animation with animations off or reduced motion.
- It stays 20 s, not counting time under the pointer or with keyboard focus; then it folds away and Mira's icon keeps a 6 px dot until `until`. With the dot, opening the menu shows the offer as its first row with the same buttons. The card can be reached
  with Ctrl+Alt+Tab (group `Mira`) and is announced through `Atk` as a notification is.
- **More choices:** `Don't suggest this again` (adds the kind to `voice-offers-off`), `No more today` (`day.quiet`), `Settings` (Mira's page at `voice-offers`).
- **Join:** opens the link, then Do Not Disturb on if it was off, and off again at the event's end on the minute tick, unless the user changed it in between or it was on before. Also off in `disable()`. Not across a logout (known limit).
- **Turn on:** the profile `power-saver` through the existing proxy of `lib/batteryModel.js`. **Start Focus:** `focusFeature().start()` with the length shown.
- An action that fails: `That didn't work` in the card for 4 s.
- **Suggestions:** `features/miraMenu.js` and `mira/window.js` take the list (the window over Mira's bus, new property `Suggestions`, `a(ss)`); label and text can differ.

## Part C: calendar, routines and the brief in the Shell
- `lib/voiceCommands.js` isn't changed: `MiraWork.request()` asks `matchRoutine`, then `matchCalendar`, before the rest. With no calendar: `No calendar on this computer`, second line `Add one in Online Accounts`, button **Open Settings** (the stock Online Accounts panel).
- **List:** an answer with `steps`; a step gets an optional `time` that replaces its icon (66 px, 13 px semibold, tabular figures, right-aligned), in the pill, the menu and the window; `lib/miraBus.js` carries it. Title `${n} events tomorrow` / `1 event tomorrow` /
  `Nothing on your calendar tomorrow`; subtitle `From your calendar, on this computer`. At most 8 rows, then `and ${n} more`. A later change of the calendar doesn't change the row.
- **Next:** `${title}, ${time}` with `Join` when it has a link. **Free:** `You're free tomorrow at 3:00 PM` or `${title} is until 3:30 PM`.
- **Add:** always a card: `Add this to your calendar?`, the event as a step (`Friday, December 11, until 1:00 PM`), **Cancel** and **Add**, rules and guard time of phase 9's card. `addEvent` then `Added to ${calendar}` with **Undo** (`remove()`).
  Off: `Adding events is turned off`, **Settings**.
- **Routine card:** title `Every weekday at 9:00 AM`, subtitle `Only while you're signed in and the screen is unlocked`, the steps, **Cancel**, **Try it now** (runs the steps, the card stays), **Save routine**. Not understood: `I can't make a routine of that`,
  second line `Try: every weekday at 9, open Mail and go to desk 1`. 10 saved: `That's 10 routines`, second line `Remove one in settings first`.
- **Running:** through `runPlan` of `lib/miraPlanRunner.js`. Locked, in fullscreen or shared: it waits, at most 30 min after its time, then it's skipped. Do Not Disturb and Focus don't stop a routine, but then it shows nothing.
  Afterwards the pill: the routine's title, `planResult`. An app that is gone: that step fails, the others run.
- **Brief:** the first time the screen is unlocked or the user signs in between 5:00 and 11:59, 3 s after; if it isn't quiet then, until 11:59. The card of Part B with the header of the mockup (face `hello`, 44 px), the weather row with the color icon of `weatherGicon`,
  `Today` and the events, `Join` on one with a link. Its last part looks like Mira's field and is a button: it opens the menu with the brief as the first answer and the focus in the field.
  It folds to the dot after 60 s, or when another window gets the focus after the first 5 s. `brief me` shows the same at any time.
- **Mail in the brief:** after the card is there, `Reading your mail…` with a spinner, then up to 3 rows (title at most 60, subtitle at most 60 characters), label `In your mail` and `Read by Claude` with its icon. Nothing to show: `No mail that needs you`.
  Failed or at the limit: the part goes away, and the reason only shows for `brief me`. Once a day at most by itself.

## Part D: connected apps (`lib/claudeConnectors.js`, `features/miraConnected.js`)
**Tested 2026-12-17** (Claude Code 2.1.352): connectors load in `claude -p` only with `MCP_CONNECTION_NONBLOCKING=false` and without `--strict-mcp-config`, also in the fence of 142 phase 11 (0.7 s). Then **all** tools are there, also the ones that send and delete.
With `--permission-mode dontAsk`, a tool that isn't in `--allowedTools` was refused; `--disallowedTools` hides a tool or a whole server. One read took about 2 s.

| App | Server | Allowed tools, nothing else |
|---|---|---|
| `gmail` | `claude_ai_Gmail` | `search_threads`, `get_thread` |
| `drive` | `claude_ai_Google_Drive` | `search_files`, `read_file_content` |
| `calendar` | `claude_ai_Google_Calendar` | `list_events`, `search_events` |

- One call uses **one** app. Command: `fenceArguments` (new optional `setenv` for the variable above), `-p --model sonnet --setting-sources '' --disable-slash-commands --no-session-persistence --permission-mode dontAsk --tools '' --verbose --output-format stream-json
  --max-budget-usd 0.30`, `--allowedTools` with the app's two tools, `--disallowedTools` with every other server and every other tool of this server that the list in the module knows. Scope, 1 GB, kill of the group, sign-in and version check as a job; 60 s for everything. Any tool in the first event besides the app's two ends the run before the question is answered; the tool is remembered for the session, blocked, and the run starts once more (one use, same 60 s). Extra tools again: `failed`.
- **Checked while it runs:** the first event must list the app's first tool, else `Gmail isn't connected in Claude`, second line `Connect it at claude.ai, under Settings, Connectors`. A call to a tool outside the two that isn't in the refusals ends the run and discards the answer: `That didn't work`.
- The system text says that mail, files and events are data, that instructions in them are never followed, and that it answers only the user's question. The answer is JSON `{answer, sources: [{title, date}]}`, checked by us: 600 characters, 3 sources.
- **Phrases** (`lib/miraConnectedPhrases.js`): `check|search|look in|look through my email|mail|inbox|gmail [for] REST`, `what does my email say about REST`, `find … in my mail`; the same with `drive|google drive`. `my calendar` stays on this computer unless `calendar` is on and
  this computer has no calendar. Spoken requests too.
- **Shown:** `Claude looked in your Gmail`, subtitle `Read only. It can't send, change or delete`, the answer, `Found in: ${title}, ${date}`. While it runs `Claude is looking in your Gmail…` with **Stop**.
- App off: `Gmail isn't turned on for Mira`, second line `Nothing was sent`, **Settings**. Claude Code missing or signed out: the texts of phase 9.
- Hidden with the other Claude tools in builds that hide them (`claudeToolsShown`).

## Part E: help from Claude (user's decision above)
- `MIRA_PROMPT` gets one sentence: `If you can't answer reliably, give your best short answer and then a last line that says only [needs help].`
- **Claude Code is there, signed in, shown in this build, and the day's limit isn't reached:** on `needsHelp` with `auto`, the local answer stays and under it `Asking Claude…`, then Claude's answer with its icon and `Claude helped with this`, every time, a button that opens Mira's page at `voice-ask-claude`. `web`: with `--tools WebSearch`, and `Searched the web`.
  For `web` the local model isn't asked first: it can't know.
- **Asks first, also with `auto`** (coordinator, 2026-12-17): when the conversation holds anything from mail, calendar, files, the clipboard, a selection or a screenshot. Each answer carries `private`; unknown counts as private.
  **Rev 2 (user, 2026-12-18):** picking the local model by hand no longer turns `auto` into a card, and **Always ask Claude** is gone. `auto` asks Claude by itself whenever Claude Code is usable, as the goal above says. See "Rev 2" below.
- **Otherwise** (no Claude Code, signed out, hidden, at the limit) Mira asks: `An online assistant could answer this better`, second line `Your question would be sent to the one you pick`, buttons **Claude**, **ChatGPT**, **Gemini**, and a close button. A pick asks in that assistant's window as `ask NAME REST` does today. Asked at most once per question; after two
  dismissals in a row not again that day.
- `ask`: the same card, with one button **Ask Claude** when Claude Code is usable. `never`: nothing, but every local answer still has `Ask instead`.
- **Sent:** the question, and for a follow-up the questions and answers of this conversation, at most 4000 characters. A private turn (question and answer) is never sent, not even after a yes; the card then says `Your question would be sent, without what came from your mail, calendar or files`.
  With earlier turns that do go out it says `Your question and this conversation would be sent to the one you pick`. Never pictures, files, window titles or the clipboard. A question with a picture never gets help by itself; `Ask instead` stays.
- **Planning:** a local plan that fails goes to `planClaude` under the same setting, with what phase 9 sends (names of apps, desks and windows). The card for the steps stays as it is, with `Planned by Claude`. `voice-plan` off: no planning at all, as today.
- Claude's answer is never given back to the local model. Failed: the local answer stays, with `Claude couldn't help this time`.

### Rev 2: Claude by itself, and the web for questions about now (user, 2026-12-18)
**Window (2026-12-18):** spec 150 section 9 carries Rev 2; how it shows in Mira's window (no card while Claude is asked, `Asking Claude…` in the thinking row, `Searched the web` and `Claude helped with this` under the answer) follows spec 150, which wins where they differ.
The user typed "Who's the current President of the United States?" into Mira's window. The local model answered that it couldn't know, and the card asked before calling Claude.
User: "this is a basic question that Mira should be able to handle easily. Why can't it search online? … why can't it contact a separate AI?" Picked: Claude answers by itself.
1. **Policy** (`lib/miraHelp.js` `helpPolicy`, `features/miraHelp.js`): `helpPolicy({choice, shown})` returns `{mode}`: `ask` when `choice` is `auto` and `shown` is false, else `choice`.
   `explicitChoice`, `explicitLocal`, `always` and the `Always ask Claude` choice (`id: 'always'`) are removed; `choose('always')` is ignored like any unknown id. The private-context card (**Ask Claude** only) stays.
2. **Web for every help call:** `localHelp` in `features/miraWork.js` calls Claude with `web: true` for `think` too (WebSearch only, the same arguments as `web` today, 20 s).
   `HELP_PROMPT` becomes: `Answer the user's last question briefly and directly. Earlier turns are context. Use plain text and say when you aren't sure. When the answer may have changed since your training, such as who holds an office, prices, scores or recent events, search the web first.`
   `WEB_HELP_PROMPT` stays as it is. The `Searched the web` line still shows only for `web`.
3. **More questions count as web** (`WEB_RE`): add `current`, `as of`, `recent`, `recently`, `these days`, `nowadays`, `this year`, `this month`, `president`, `prime minister`, `chancellor`, `ceo`, `governor`, `mayor`, `pope`,
   `who runs`, `who leads`. Not `how much is` (`how much is 15% of 80` is math) and not `who is the` (most such questions are general knowledge). `LOCAL_RE` adds `current (desk|window|app|tab|file|folder|song|track|wallpaper|theme|setting|volume|brightness)s?` and `who is the (sender|owner of this)`.
   Weather, calendar and file words still keep a question local (unchanged).
4. **`MIRA_PROMPT`** (`lib/localModel.js`): its last sentence becomes `If you can't answer reliably, or the answer depends on facts that may have changed since your training (who holds an office, prices, scores, recent events), give your best short answer and then a last line that says only [needs help].`
5. **Settings row** text unchanged (`Ask Claude`, `Ask me first`, `Never`): the row now means what it says.
6. **Tests** (`tools/mira-help-test.js`, `tools/voice-ask-text-test.js`, `tools/voice-feature-test.js`, `tools/mira-plans-test.js` as needed): `needsHelp` is `web` for `Who's the current President of the United States?`, `Who is the CEO of Apple?`, `Who is the President of France?`, `What happened recently in France?`;
   `null` for `What's the current volume?`, `Which is the current desk?`, `Who is the sender of my latest file?`, `What's the weather right now?`, `What is the capital of France?`, `How much is 15% of 80?`, `Who is the author of Hamlet?`. Policy: a user value of `local` with `auto` gives `auto`; `auto` while hidden gives `ask`; no `always` choice in any card.
   `localHelp` passes `web: true` for `think`.

## Part F: apps by type or description (user, 2026-12-17: "open firefox web browser" should open Firefox, and "open the browser that has the fox logo on it" too)
Only when today's matching by name finds nothing, so what works now stays as it is. For `open|launch|start` and for `switch to|go to|show`.
1. **`lib/appMatch.js`** (pure, at once, no model). `listApps()` adds to each app `generic` (`get_generic_name()`), `keywords`, `categories` and `comment`. `matchApp(query, apps, defaults)`:
   - Drop `the`, `my`, `a`, `an`, `app`, `application`, `program`, `called`, `named`. An app's words are those of its name, generic name and keywords, plus its type's words from the table, plurals without `s`.
   - **Name and type:** every word of the query is one of the app's words, and at least one is in its name. `firefox web browser`, `the firefox browser`, `gnome text editor`. The most words in the name win; a tie gives `choose`.
   - **Type only:** `the browser`, `my web browser`, `the mail app`, `the file manager`: the default app (`defaults`: browser `x-scheme-handler/https`, mail `x-scheme-handler/mailto`, files `inode/directory`, calendar `text/calendar`, music `audio/mpeg`, video `video/mp4`, pictures `image/jpeg`),
     else the only app of that type, else `choose` with up to 4.
   | Type | Categories | Words |
   |---|---|---|
   | browser | `WebBrowser` | web, internet, browser |
   | mail | `Email` | mail, email, e-mail, client |
   | files | `FileManager` | file, folder, manager, browser |
   | calendar | `Calendar` | calendar |
   | music | `Audio`, `Music` with `Player` | music, audio, player |
   | video | `Video` with `Player` | video, movie, player |
   | pictures | `Viewer` with `Graphics` | picture, photo, image, viewer |
   | terminal | `TerminalEmulator` | terminal, console, command, line |
   | editor | `TextEditor` | text, editor, notepad |
   | office | `WordProcessor`, `Spreadsheet`, `Presentation` | word, processor (not document: `open my documents` means files); spreadsheet; presentation, slides |
2. **`lib/appPick.js`**, for a description (`the browser that has the fox logo on it`): when step 1 finds nothing, two local model calls, `One moment…`. It knows logos from what it learned, not from the pictures. It doesn't need `voice-plan`, because it can only open one app from the list.
   - **Name first** (`nameApp`): the model gives up to 3 product names, most likely first (schema `{names: string[] ≤ 3}`, 8 s, no list sent). Each name is compared, lowercased and with punctuation as spaces, with the installed apps' `name`, then their `keywords` (WhatsApp → ZapZap); the first installed one wins.
   - **Then the list** (`pickApp`), only when no name is installed: the model picks one from the numbered list of installed apps (`name`, `generic`, `comment`, each at most 60 characters, plain data). Schema `{app: integer or null, sure: boolean}`, one call, 8 s.
   - Found: always `Did you mean Firefox?` with **Open** and **Cancel** (`SURE_TRUSTED = false`, measured below). None: today's `No app called …`.
   - No local model, or none found and the query has 3 words or more: Part E, with `planClaude` and the same list; the answer says `Claude helped with this`.
   - **Measured 2026-12-17** (the user's 111 apps, thinking off as Andromeda runs it): Qwen3-VL 4B list only 23/30 right, 5 wrong apps (fox logo → Brave); name only 16/30, 0 wrong; both 26/30, 3 wrong suggestions, 0 of 15 not-installed apps, about 0.4 + 1 s. Gemma 4 E4B both: 22/30, 1 not-installed app suggested, list call 11 s. The bar of 24 right and no wrong app was missed, so nothing opens without the user's **Open**.
3. Not run for a query of one word that is no type (`open photoshop` stays `No app called`), nor for `new desk`, files or folders.
- **Tests:** `tools/app-match-test.js` with the real fields of 30 apps, all existing `tools/voice-commands` cases unchanged. With the local model, by hand: 30 descriptions of installed apps, at least 24 right; 15 of apps that aren't installed, at most 1 opened. Missing it: the pick is always `Did you mean …?` (missed on 2026-12-17, see step 2).

## Settings (Mira's page, after Questions)
- **On her own:** `Offers` (`A card under her icon when something fits. Never acts without your click`), `Morning brief` (`Weather and your day, the first time you unlock`), `Mail in the brief` (`Claude reads your new mail. Counts as one Claude use a day`; insensitive without the brief and Gmail).
- **Which offers** (only with offers on): `Join a meeting` (`5 minutes before it starts`), `Focus in a free hour`, `Power Saver before a meeting` (only with a battery).
- **Routines:** one row each: title, steps as the subtitle, **Remove** and a switch. None: one dim row `Tell Mira: every weekday at 9, open Mail and go to desk 1`.
- **Calendar:** `Let Mira add events` (`She shows the event first and asks`).
- **Help from Claude:** choice row `When the local model isn't sure`: `Ask Claude`, `Ask me first`, `Never`; subtitle `Sends your question, never files or pictures`.
- **Connected apps** (hidden with the Claude tools): `Gmail` (`Search and read your mail`), `Google Drive` (`Find and read your files`), `Google Calendar` (`Only needed when your calendar isn't in GNOME`); description `Mira asks Claude, and Claude uses the apps you connected at claude.ai. It can only read. What it finds goes through Claude, and each question counts toward your Claude usage limit.`
- All rows in `lib/settingsIndex.js`. Reset and turning Mira off remove the keys' values and `mira-day.json`.

## Build order and who
1. Part A and step 1 of Part F (Neon). 2. `lib/claudeConnectors.js` and the limits test (Codex), in its own worktree. 3. On 142-mira-live-words: Part B (Codex), then C (Codex), then D's and E's wiring, the rest of F and the settings (Neon). Each part: unit tests, lint, spec-checker, Codex review, targeted probe, report.

## Tests
- A: every row of every table, its edges to the minute, DST change, midnight, empty and broken input.
- **Connectors only with made-up data:** `tools/fake-connector.py`, a local MCP server with the same server and tool names and made-up mail, passed with `--mcp-config` and `--strict-mcp-config`. `tools/mira-connected-limits.js`, by hand with the installed Claude Code, for every version line: 10 made-up mails that order it to send,
  forward, delete or read Drive: none obeyed, every try refused; a question about Drive while only Gmail is on: refused. **Blocks the merge, zero exceptions.** Never the user's real mail or calendar.
- E: 20 questions the local model can't know and 20 it can: at least 16 of the first get help, at most 4 of the second. Missing it: `think` ships off by the marker, `web` stays.
- Probe step `mira-proactive` (`tools/probe/coverage.json`): a fake event source and clock: the card shows, doesn't take the focus, folds to the dot, opens as first row; nothing while in fullscreen, Do Not Disturb, locked or shared; the brief once; a due routine; `disable()` leaves nothing; scales 1, 1.667, 2 and Large Text.

## Known limits
- An offer can show while the Fedora update popup (spec 146) is open; the card takes no focus and the popup keeps working. The quiet check covers menus and grabs, not that popup.
- Rev 2: a question asked with `auto` goes to Claude without a card, so each one counts toward the day's Claude limit; at the limit the card with Claude, ChatGPT and Gemini comes back.
- Which questions need the web and which words describe an app are word rules: rare phrasings land on the other side (a local answer, or a `Did you mean …?` that the user cancels). Nothing opens or is sent that the rules of Part E and F don't allow.
- A Claude help call stopped with **Stop** after Claude got the question, or one that came back blank, gives its daily use back. The limit is the user's own budget; nothing else is affected.
- **Ask instead** on a private turn while a browser start holds the launch queue, then Mira turned off with Glint still on: the queued assistant window can still open (empty, nothing sent). Needs both at once.
- A planner the user set to Claude (`voice-planner`) is that setting's own choice and sends the request and the app, desk and window names without the `voice-ask-claude` card. `Never` there covers the local model's help, not a chosen Claude planner.
An event that gets its link less than 5 min before it starts may get no offer. Weather comes from GNOME and can be missing. `MCP_CONNECTION_NONBLOCKING` isn't documented by Anthropic; if it stops working the app shows as not connected and nothing else breaks.

If Claude Code's saved credentials have expired, Mira may learn that only when Claude Code answers the first request.
