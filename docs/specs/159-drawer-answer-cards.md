# 159 Time, weather and Wikipedia answers in drawer search, and spoken math

User, 2026-12-21: lifted the feature freeze for exactly these: time in a city with conversions, weather (own location and named cities),
Wikipedia answers, and math in words ("6 plus 3", also dictated). Mockups, approved ("yes to all": Weather A, Wikipedia A, Wikipedia asks
first): https://claude.ai/artifact/5xQRxWQR7wn6PDxvr2VBhe. Match the look; the numbers in the weather mockup are made up.

**Rev 1 (user, 2026-12-22):** the freeze is lifted for exactly one addition, section H: swipe from a definition to its Wikipedia article.

**Rev 2 (user, 2026-12-22):** a plain name such as `george washington` finds its article (section I), and a finger on a touchscreen swipes between the definition and
Wikipedia (section H, Touch).

**Rev 3 (user, 2026-12-23):** "Prefer wikipedia over dictionary in the app drawer": with Wikipedia on, a definition's article is looked up by itself and becomes the
selected card (section J). It replaces the rules in sections F, H and I that a definition wins and that its word isn't sent.

One answer card at most (a definition can have its Wikipedia card beside it, section H), in this order: translate, calculator, time, weather, dictionary, Wikipedia. A bare place name never shows a time or weather card (the dictionary may still define a word such as `berlin`).

## A. Spoken math (`lib/drawerCalculator.js`)

`calculate(query)` tries the query as today; when that gives `null` it tries `spokenMath(query)` (exported), which returns a symbol
expression or `null`, and calculates that. The card's subheading shows the symbols (`6 + 3 =`).
- Case-insensitive. Drop trailing `.`, `?`, `!`, `,` and one leading cue: `what is`, `what's`, `whats`, `how much is`, `calculate`.
- Operators: `plus` +, `minus` −, `times`, `multiplied by` ×, `divided by`, `over` ÷, `to the power of` ^, postfix `squared` ^2, `cubed` ^3,
  `percent`, `per cent` %, `<a> percent of <b>`, prefix `square root of`, `the square root of` → `sqrt(<number>)`, `point` between numbers.
- Number words: zero to nineteen, tens, `hundred`, `thousand`, `million`, `billion`, with optional `and` and hyphens
  (`one hundred and twenty-five` = 125), a leading `a` before hundred/thousand/million/billion, `negative` or `minus` before a number.
  Digits and words mix (`6 plus three`, `2 million times 3`).
- Every word must be used, otherwise `null`. A result needs an operator: `six`, `twenty one`, `one hundred` give `null`.
- `what is 6 + 3` and `6 + 3 =` also answer. Units take the same cues and trailing punctuation: `what is 5 feet in cm?`, `5 feet to centimeters.`.
- Must stay `null`: `one`, `two factor`, `times`, `over`, `the one plus`, `one plus`, `seven eleven`, `what is love`, `google plus`.

## B. Places (`lib/drawerPlaces.js`)

GWeather's own city list (`GWeather.Location.get_world()`), offline. Built once on the first `findPlace` call that needs it (about 30 ms), never at
login or when the drawer opens. No St, Clutter, Shell or Soup import.

`findPlace(text, countryCode = null)` → `null` or `{name, region, zone, location, sure}`.
- `text` is folded: NFKD without marks, lowercase, `.` removed, `-` and `,` to a space, single spaces, a leading `the ` dropped.
- `name` = city name; `region` = the country's name, and for the United States, Canada and Australia `<state>, <country>` when the parent level has a name;
  `zone` = the tz identifier; `location` = the `GWeather.Location` (or `null` for a zone abbreviation).
- Aliases: `nyc`, `new york city` → New York; `la` → Los Angeles; `sf` → San Francisco; `dc`, `washington dc` → Washington (America/New_York); `vegas` → Las Vegas;
  `philly` → Philadelphia; `rio` → Rio de Janeiro; `bombay` → Mumbai; `saigon` → Ho Chi Minh City; `peking` → Beijing; `delhi` → New Delhi. An alias whose city isn't in the list is `null`.
- Zone abbreviations (`location: null`, `region: ''`, `name` uppercase): `utc`, `gmt` → `UTC`; `et`, `est`, `edt` → America/New_York; `ct`, `cst`, `cdt` → America/Chicago;
  `mt`, `mst`, `mdt` → America/Denver; `pt`, `pst`, `pdt` → America/Los_Angeles; `bst` → Europe/London; `cet`, `cest` → Europe/Paris; `ist` → Asia/Kolkata; `jst` → Asia/Tokyo.
- Qualified: `<city> <country or state>` (`paris texas`, `portland maine`, `london canada`, `paris france`), also `usa`, `us`, `uk`. The qualifier must match.
- Several cities share a name. Pick, in order: the qualifier; the one whose zone's last part is the city name (`Europe/London`, `Europe/Paris`, `Australia/Sydney`) and,
  if several, the one in a zone whose area isn't `Pacific`; for `portland` Oregon, `birmingham` United Kingdom, `cambridge` and `manchester` United Kingdom, `san jose` California;
  the one in `countryCode`; the first in the list.
- `sure` is false only for a city whose name is also an everyday word (`nice`, `reading`, `bath`, `mobile`; list in the module) and that isn't a zone match, qualified or an alias. Checked against the real list: London → Europe/London (the list has London, Kiribati first).
- Countries: a country with one time zone resolves to the one listed city its zone is named after (`japan` → Tokyo, `india` → Kolkata; the card names the city, which needn't be the capital); otherwise `null`.
- Matching uses GWeather's English names, so questions work in any desktop language; the card shows the names in the desktop's language.
  Always `null` for text under 2 characters.

## C. Time (`lib/drawerTime.js`, pure; imports GLib and `drawerPlaces.js`)

`timeAnswer(query, {now, localZone, hour12, countryCode, find = findPlace})` → `null` or `{kind, title, subtitle, note, copy}`. `now` is unix seconds.
Trailing `.`, `?`, `!` are dropped; case-insensitive.
- **Now** (`kind: 'now'`): `time in|at <place>`, `current time in <place>`, `what time is it in <place>`, `what's|what is the time in <place>`, `<place> time` (only a `sure` place, so
  `reading time`, `nice time`, `bath time` don't match).
  - `title` `12:56 PM` (or `12:56`), `subtitle` `Tokyo, Japan · Tuesday, December 22` (region dropped when empty).
- **Convert** (`kind: 'convert'`): `<clock> [in] <place> in|to <place>`, `<clock> [in] <place>` (to local time), `<clock> to|in <place>` is the second form too: the time is that place's.
  Optional leading `what time is`, `what is`, `what's`. `here`, `my time`, `local time` mean local.
  - `<clock>`: `3pm`, `3 pm`, `3 p.m.`, `3:30 pm`, `15:30`, `noon`, `midnight`. A bare number isn't a clock. 0:00–23:59, or 1–12 with am/pm.
  - The date is today in the source place. `title` `10:00 AM in New York`; for local time `10:00 AM your time`. `subtitle` `3:00 PM in London =`.
  - A time the clocks skip gives what GLib gives.
- `note` (days across the date line: `In 2 days`, `2 days ago`; convert `2 days later`, `2 days earlier`): now → `Same time as you`, or `[Today|Tomorrow|Yesterday], <gap> ahead of you|behind you`; convert → `Same day|Next day|Previous day, <source> is <gap> ahead|behind` (source against target), or `Same time in both places`.
  `<gap>`: `1 hour`, `5 hours`, `5 hours 30 minutes`, `30 minutes`. Offsets are taken at the moment asked about, so daylight saving is right.
- `copy`: the clock time only (`12:56 PM`).
- Must stay `null`: `time`, `time in`, `lunch time`, `time machine`, `3 london`, `25:00 london`, `time in xyzzy`, `3pm`.

## D. Weather and Wikipedia questions (`lib/drawerQuestions.js`, pure)

- `weatherQuestion(query)` → `null` or `{place, bare}`, `place` the text to look up or `''` for the user's own location. Forms: `weather`, `forecast`, `weather forecast`, `weather|forecast|temperature in|for|at <place>`,
  `weather <place>`, `<place> weather|forecast` (`bare: true`: the caller needs a `sure` place, so `nice weather` shows nothing), `what's|what is|how's|how is the weather [like] [in <place>]`.
  A trailing `today`, `now`, `right now` is dropped, as is `.?!`. `tomorrow`, `tonight`, `this week`, a weekday and similar → `null`. `weather app`, `weather widget`, `weather settings` → `null`.
- `wikipediaQuestion(query)` → `null` or `{topic, cue}`. `who`: `who is|who's|whos|who was|who are|who were <topic>`; `wiki`: `wiki|wikipedia <topic>`, `<topic> wiki|wikipedia`;
  `what`: `what is|what's|whats|what are|what was|what were|tell me about <topic>`. One leading `a`, `an`, `the` is dropped for `what` only. Topic 2–80 characters, at most 8 words, at least one letter, no control characters.
  `null` for topics starting with `my`, `your`, `this`, `that`, `it`, `he`, `she`, `they`, `we`, `i`, `you`, `there` as a whole word, unless the cue is `wiki`.
- `titleVariants(topic)` → up to 3 different titles: as typed, every word capitalized, and capitalized with `a an and at by da de del der di for in la le of on or the to van von` in lowercase except as the first word.
  Letters after the first in a word stay as typed. `|`, `#`, `<`, `>`, `[`, `]`, `{`, `}` make it `[]`.
- `summaryAnswer(reply)` → `null` or `{title, description, text, thumbnail, url}` from the REST summary's parsed JSON. `null` unless `type` is `standard` and `title` and `extract` are non-empty strings.
  `text`: whole sentences up to 300 characters, at least one; a longer first sentence is cut at a word with `…`. `description` `''` when missing. `thumbnail` only for an `https:` URL whose host is `wikimedia.org` or ends in `.wikimedia.org`, else `null`.
  `url` `content_urls.desktop.page` only when `https:` and the host ends in `.wikipedia.org`, else `null` for the whole answer.

## E. Weather card

- Own location: the shell's weather client (`dateMenu._weatherItem._weatherClient`), as the calendar does. No location or service: no card.
- A named place: `findPlace(place, country)`, needs `location`. `new GWeather.Info` set up as stock `misc/weather.js` does (same application id, contact and providers).
  Asked for only after 500 ms without typing, one place at a time; kept 10 minutes, at most 4 places. Off or closing drops pending work; disable drops everything and disconnects.
- Header: colored weather icon 48, temperature (`word` style), `<City>, <region> · <condition>`; at the end, right-aligned, `High 48° · Low 39°` (weight 500) and `Feels like 42°`. Each part hides when the provider has no value. Without a daily range, high and low come from the current value and today's remaining forecasts, as in the calendar.
- 16 below, a 1 px divider and 14 below that, 6 equal columns: `Now`, then the next 5 forecasts at least an hour apart, time in the place's own zone; icon 32; temperature 12pt weight 500. 10.5pt times, 6 between.
- `Open Weather` (outlined button like `Open in Google Translate`) only when `org.gnome.Weather.desktop` is installed. Footer `MET Norway` or the provider's attribution when it gives another, as plain text.
- While a named place loads: header with the place name and `Getting the weather…`. Failure or 10 s: `Couldn't get the weather`; typing again retries.
- Units and 12/24-hour follow the system. Enter: a matching app first; else opens Weather when installed; else searches the web.

## F. Wikipedia card

- Key `drawer-wikipedia` (b, default **false**), `drawer-wikipedia-asked` (b, default false; state, no row). While off and not asked, a `wikipediaQuestion` shows the prompt in the card's place:
  `Get answers from Wikipedia?` / `What you search for is sent to Wikipedia` (Rev 2), `Turn on`, `No thanks`, built like the web suggestions prompt. Never both prompts: this one wins.
- `what` questions wait for the dictionary: a definition, and nothing is sent or asked. With `Dictionary in search` off they don't wait. `who` and `wiki` don't wait.
- Sent only after 500 ms without typing, never per letter. Besides these questions, only section H's headword and section I's plain names go to Wikipedia.
- Client `lib/wikipedia.js`, Soup 3 like `lib/webSuggestions.js` (no cookies, no cache on disk, timeout 5 s, user agent `Andromeda-GNOME-Shell`), errors silent and never logged with the query.
  1. `https://en.wikipedia.org/w/api.php?action=query&format=json&formatversion=2&redirects=1&prop=pageprops&ppprop=disambiguation&titles=<variants joined by |>`.
     Follow `normalized` then `redirects` for each variant in order; the first one with an existing page wins. A disambiguation page or none → no card. No guessing.
  2. `https://en.wikipedia.org/api/rest_v1/page/summary/<title, spaces as _, encodeURIComponent>` → `summaryAnswer`.
  3. The thumbnail, at most 2 MB, decoded off the main thread; the card shows without it and adds it when it arrives. Redirects may only go to `https:` on wikimedia.org or wikipedia.org.
  The last 8 answers stay in memory until disable or the key turns off. HTTP 429 or any other failure → no card.
- Look: `W` in the icon circle (serif, 24, drawn as a label), title, description, then the text (12pt, wraps); the photo at the end, 112 wide, 145 at most, its own shape up to that (cover crop), radius 16. No photo: the text takes the width.
  16 below: `Copy` (tonal) and `Open in Wikipedia` (outlined), 10 apart. Footer `Wikipedia · CC BY-SA 4.0`. Copy copies the text and the article link. Enter with the card first opens the article and closes the drawer.

## G. Time card, settings

- Time: the calculator card's shape with `andromeda-clock-symbolic`, `title`, `subtitle`, Copy, then `note` in the accent (10.5pt weight 600, 12 above), footer `Time zones on this computer`. The `now` card updates on the minute while it shows. Enter copies.
  A time or weather answer or a Wikipedia question hides the Commands row (`time in tokyo` and `who is …` start with a program's name); `time` alone keeps spec 157's behavior. A time question isn't sent for web suggestions or to Wikipedia, also while it is half typed or names an unknown place.
- Keys `drawer-time`, `drawer-weather` (b, default true). Rows in Settings › Appearance › App drawer › Search results, after Calculator: `Time zones in search` / `Shows the time in a city and converts times. Nothing is sent online.`;
  `Weather in search` / `Shows the forecast for your location or a city you name`; after Dictionary: `Wikipedia in search` / `Answers "who is" and "what is" questions. The question is sent to Wikipedia.`. Turning the row on or off also sets `asked`. Each has a settings index entry. Changes apply to results on screen.

## H. Definition and Wikipedia carousel (Rev 1)

Mockup A (Edge), picked by the user 2026-12-22: https://claude.ai/artifact/8TGbaLmB8W7giuDy51iHNX

- When: a dictionary card shows (plain word or question), `drawer-wikipedia` is on and `titleVariants(definition.word)` isn't empty. Otherwise the plain dictionary card,
  exactly as before; no prompt is added. `wiki <topic>` and `who` questions still show the Wikipedia card alone.
- **Rev 3: section J looks the article up by itself for most searches.** For the others nothing is sent until the user goes to the Wikipedia card: the lookup starts when the card is selected for good (a click, key or wheel step, or a swipe released toward it),
  not while fingers are still moving, and never for the visible edge. What is sent is the definition's headword (`chickens` sends `chicken`), through the client of section F.
- Layout, in logical px: the selected card takes the width minus 64; the other shows as a 56 wide edge, 8 between, radius 28 on both. Dictionary first, Wikipedia at the end; mirrored in RTL.
  Both cards are always laid out at the selected width, so text never wraps again during a slide; the edge is a mask over the card. The Wikipedia edge shows only the `W` mark, centered;
  the dictionary edge only the dictionary icon. Marks and card contents crossfade with the position.
- Height: the selected card's own height, interpolated with the position, whole px. While loading, the height stays at the definition's; when the article arrives it eases to its height in 200 ms.
- Motion as in the media widget: 300 ms standard curve for steps, fingers followed 1:1 as there, the same rubber band, velocity projection and release curve. No animation when animations are off or reduced.
  The pure helpers move from `features/media.js` to a `lib/` module that both use; the media widget doesn't change.
- Input: only horizontal scrolling moves the carousel (touchpad, a tilt wheel, Shift+wheel). A gesture keeps the axis it started on, and vertical scrolling does what it does
  over any other result (scrolls them, or pulls the drawer closed from the top). Fingers that rest for 1 s without a release return to the selected card.
  Clicking the edge selects that card.
- Touch (Rev 2): one finger dragged sideways anywhere on the carousel moves it, through `lib/touchSwipe.js` (its 16 px threshold and 1.5 axis ratio). The cards follow the finger 1:1:
  a full slide is the selected card's width minus the edge. Catches a slide in progress. On release it goes to the other card when the position plus 150 ms of velocity is at least 0.25
  of the way there, else back; same release curve as the touchpad. Nothing is sent before the release; a cancelled touch goes back to the selected card and sends nothing.
  Vertical drags still scroll the results or pull the drawer closed, and a tap still clicks. In a side drawer a sideways drag that starts on the carousel moves the carousel and doesn't close the drawer.
- Keys: the edge is a button (`Show Wikipedia article`, `Show definition`) after the selected card's own buttons. Right past the last button of the definition goes to the Wikipedia card and focuses it;
  Left on the Wikipedia card goes back (swapped in RTL). Up and Down leave the carousel. Enter from the search field opens the article once the user has gone to it; an untouched definition keeps
  its usual rank after commands and apps. Contents at rest behind an edge are hidden, and never focusable.
- Wikipedia card states: `Looking on Wikipedia…`; the card of section F, photo included; or `Couldn't get an article from Wikipedia` (no page, a disambiguation page, offline). Going to the card again after a failure retries.
- `Open in Wikipedia`, and a click anywhere on the card except Copy, open the article's own page in the default browser and close the drawer.
- A new search starts on the definition (section J may then move it). Another render of the same search (late providers, web suggestions, the photo) keeps the selected card, focus and any slide in progress.
  A new search, closing, turning the key off and disable cancel the lookup, timeline and timeouts.
- Settings subtitle: see section I.

## I. Plain names (Rev 2)

`bareTopic(query)` in `lib/drawerQuestions.js` → the topic or `null`. Spaces collapsed, trailing `.?!` dropped.
- 3 to 60 characters, 1 to 6 words, only letters, marks, digits, spaces and `. , ' ’ & -`, at least one word with two letters. A single word is letters only (inner `'` or `-` allowed).
  In several words, each word is letters, or at most 4 characters when it has a digit (`apollo 11`, `world war 2`, `f16 fighter`), so numbers and passwords stay here.
- `null` for every `wikipediaQuestion` and explicit dictionary cue (`define …`, `… meaning`), for one that starts with a clock time (`3pm xyzzy`), and for a first word that is personal (as in section D) or a question or request word:
  `how why when where which what who whose can could should would will do does did is are was were define translate search find open`.

When `drawer-wikipedia` is on, a query with a `bareTopic` and no answer of another kind is looked up like a `who` question (500 ms without typing, same client, same card, exact titles only, silent without an article), but:
- it is not sent when an app, a setting or the Commands row matches, nor before the dictionary has answered. A definition keeps its carousel, and section J looks up its headword instead.
- it never shows the prompt while the key is off, and doesn't hide the Commands row (it isn't a question).
- Enter from the search field does what it did without the card (usually the web search), because the card arrives late. Clicking the card, or focusing it and pressing Enter, opens the article.

Prompt subtitle: `What you search for is sent to Wikipedia`.
Settings subtitle: `Shows an article for people, places and things you search for, and beside definitions. Searches are sent to Wikipedia.`

## J. Wikipedia before the dictionary (Rev 3)

- When: a definition carousel (section H) shows for a search with a `query.wiki` topic, so a plain word (`bareTopic`) or a `what` question. An explicit dictionary cue (`define …`, `… meaning`,
  `definition of …`) asks for the definition: it stays selected and nothing is sent until the user goes to the article. With `drawer-wikipedia` off nothing changes.
- The definition shows at once, as before. The headword is looked up by itself once, 500 ms after the last letter, through the carousel's own lookup. For a plain word, an app or setting match still means
  no definition and nothing sent. A `what` question still shows the definition and sends the lookup even with a match. A Commands match doesn't stop it: only a word the dictionary knows is sent.
- An article found: its card is filled, then the carousel slides to it (the 300 ms step of section H; no animation when animations are off). The height follows the slide. It doesn't wait for the photo.
- No article, a disambiguation page or a failure: the definition stays, with no message. Going to the card then retries, as before.
- The slide never overrides the user: none once the carousel was used in this search (edge, keys, wheel, touchpad or touch, also a gesture that went back) or while keyboard focus is inside it. Copying the
  definition also counts as use. The article then waits behind its edge. Going to the card while the lookup runs shows `Looking on Wikipedia…` and sends no second request.
- `docs/privacy.md` says what is sent and when: words you look up go to Wikipedia when typing stops, and with a dictionary cue only when the user goes to the card. The prompt and the settings row didn't change.
- Enter from the search field acts on the card that shows, at the definition's usual rank after commands and apps. Only an article the user went to moves ahead of those.

## Known limits

- Many short everyday words (`set`, `mercury`) are disambiguation pages on Wikipedia, so they stay on the definition.
- Installing or removing an app while a definition shows restarts the search, so the carousel goes back to the definition.
- After an automatic slide, a sideways swipe that settles back on the article counts as choosing it. Enter from the search field then opens it ahead of commands and apps.

- A name that starts with a program's name (`cat stevens` where `cat` is installed) counts as a command and isn't looked up; `who is cat stevens` is.
- English questions and English Wikipedia only. Weather answers now and the next hours, not `tomorrow`.
- A place GWeather doesn't list has no card. Names shared by several cities may need the state or country.

## Checks

Unit tests with real imports: `tools/drawer-calculator-test.js` (extended), `tools/drawer-places-test.js`, `tools/drawer-time-test.js`, `tools/drawer-questions-test.js`. Probe step `drawerAnswers` (coverage group `drawer-scopes`) with fake Wikipedia and weather clients, never the network.
Section H: unit test for the layout and motion helpers; probe step `drawerAnswerCarousel` (same group, fake client).
Rev 3: probe step `drawerAnswerCarousel`: the automatic slide, no article, `define`, a used carousel, Enter's rank.
Rev 2: `bareTopic` and the touch release target in the unit tests; touch swipes in `drawerAnswerCarousel`, plain names in `drawerAnswers`.
