# 163 Weather warnings and rain strength
Status: approved by the user 2026-12-24 after mockups (feature freeze lifted for this spec only). Boards: https://claude.ai/artifact/KEY6q2aMPB7QBEz6ntpnr3
At a Glance shows US National Weather Service warnings, and the weather tells drizzle, rain and heavy rain apart, also in the Sky screen saver.
Builds on spec 121 (At a Glance), spec 162 (screen saver) and `lib/forecast.js` (the late-rain fix).

## 1. Weather warnings

### Service
- `https://api.weather.gov/alerts/active?point=<lat>,<lon>`, `Accept: application/ld+json` (`@graph`, no shapes). No key. The place is the one chosen in GNOME Weather, rounded to two decimals.
- User-Agent: `Andromeda/<version> (GNOME Shell extension)`. No link, name or address; the service says contact details are optional (read 2026-12-24). HTTPS only, no cookies, no cache, no redirects, 10 s timeout, replies up to 1 MB.
- Asked only when `glance-weather-alerts` is on, GNOME Weather has a place, unlocked, not on the login screen, online, and the place's country (`GWeather.Location.get_country()`) is one of US, PR, VI, GU, AS, MP. **The country is checked here, so a place abroad is never sent.**
- When: when those become true and the last good answer is over 5 min old, after a random 0 to 60 s so that many computers don't ask in the same second; then every 5 min plus a random 0 to 60 s, every 15 min in Power Saver, every 30 min on a metered network. The service asks for no more than one check every 30 s. A failure waits 5, 10, 20, then 30 min, or longer if `Retry-After` says so. 400 or 404 waits an hour plus a random 0 to 60 s, or longer if `Retry-After` says so; it never gives up. One coarse GLib timer, none while not allowed.
- After a resume from sleep or an unlock, or while checks fail, the last answer stays up until each alert's own end, so a failed check never looks like "no warnings"; it is refreshed as above. An answer for another place is dropped at once. Turning the switch off cancels the request and drops everything.
- No request, place or reply is ever logged, also not in an error. Nothing is saved to disk.

### Reading a reply (`lib/weatherAlerts.js`, pure)
Keep entries with `status` Actual, `messageType` Alert or Update, `urgency` other than Past (canceled or replaced), a string `event`, and a valid end in the future. `end` = `ends` or else `expires`; `start` = `onset` or else `effective`. Everything from the service is text, never markup, one line, and cut: event 60 characters.
- **id**: office, phenomenon, significance and number from `parameters.VTEC` (`KPHI.CF.W.0005`), else the event name. Updates keep the id.
- **level**:
  - `danger`: Tornado Warning, Flash Flood Warning, Extreme Wind Warning, Tsunami Warning, and any other Warning with severity Extreme and urgency Immediate
  - `warning`: any other event that ends in " Warning"
  - `notice`: events that end in " Watch" or " Advisory"
  - everything else is left out
- Same event name twice (two offices or zones): one alert, the earliest start and the latest end.
- **what**: the text after `* WHAT...` up to the next bullet, else the paragraph that starts with its time ("At 315 PM EST, ...", as in tornado and flash flood warnings), else the first paragraph that isn't a product code such as FFWMHX. **todo**: the instruction's first paragraph. Line breaks become spaces, each is cut to 260 characters at a sentence end, or at a word with "…".
- **hint**: a few words, only for the events below; otherwise none.

| Event | Hint | Event | Hint |
|---|---|---|---|
| Tornado Warning | take shelter now | Winter Storm Warning | travel may be difficult |
| Extreme Wind Warning | take shelter now | Blizzard Warning | avoid travel |
| Flash Flood Warning | move to higher ground | Ice Storm Warning | avoid travel |
| Tsunami Warning | move away from the coast | Snow Squall Warning | delay travel |
| Severe Thunderstorm Warning | go indoors | High Wind Warning | the power may go out |
| Coastal Flood Warning | roads may flood | Hurricane Warning | follow local orders |
| Flood Warning | don't drive through water | Storm Surge Warning | follow local orders |
| Coastal Flood Advisory | minor flooding | Extreme Heat Warning | stay cool, drink water |
| Dense Fog Advisory | drive slowly | Extreme Cold Warning | limit time outside |
| Red Flag Warning | fires can spread fast | Freeze Warning | protect plants |

The service object remembers, per id and in memory only: `seen` (when it first came in) and `begins` (its start when first seen). **The service moves `onset` forward on every update, so the later value is never used for the windows below.** A changed level counts as new.

### Model (`lib/glance.js`)
| Kind | Window | Clock | Lock | Rank |
|---|---|---|---|---|
| `alert-danger` | until the end, urgent | replace | replace | first |
| `alert-new` | a `warning`, for 30 min from `seen`, and for 30 min from `begins` when that is later than `seen` | replace | beside | after `flight-lands` |
| `alert` | a `warning`, the rest of the time until the end | beside | beside | after `weather` |
| `alert-notice` | a `notice`, until the end | none | none | after `flight-today` |

- Within a kind: the one that has begun first, then the earliest end. A later one can be the second line.
- Alerts are public: Hide event details changes nothing.
- Dismiss key: `['alert', id, level]`, expiry the end; it stays hidden while the alert's end is at or before the dismissed one. So it comes back when it is extended or gets a higher level, and only then or when a new one is issued.
- `nextGlanceEdge` covers every window edge. Between `seen` and `begins` the texts say "from", after it "until".

| Surface | Text |
|---|---|
| Top bar, replace | `${event} · until ${when}` or `${event} · from ${when}` |
| Top bar, beside the weather | the icon and `until ${when}` or `from ${when}` |
| Lock screen | `${event} until ${when}` / `from`; for danger in place of the weather, otherwise on the line below |
| Calendar card, large widget | `${event}` / `Until ${when} · ${hint}` (without a hint, only the time) |
| Small widget | the event without " Warning" / `Until ${when}` |

`${when}` is the hour as elsewhere (`1 PM`, `7:15 PM`), with the short weekday before it (`Fri 1 PM`) when it is more than 12 hours away and on another day. Icon: `weather-severe-alert-symbolic` in color like the other weather icons; for a tornado `weather-tornado-symbolic` in the text color.
Danger uses the urgent look of Boarding on every surface.

### Details
- The alert card has a **Details** button (label `Details`, accessible name `Details for ${event}`). A press on the card does the same.
- In the calendar the card opens in place: title and time as before without the hint, then **what**, then **What to do.** and **todo**, then `National Weather Service` and a **Full alert** button. The events below give way. It closes with the card's own row, when the menu closes, or when the alert ends or changes to another. The keyboard focus goes to Full alert and back to Details.
- If the text is taller than the room in the Day view, it scrolls inside the card. Nothing is cut at text size 1.5.
- `National Weather Service` and Full alert share the last row: the source at the start, the button at the end. The card is as tall as its text, and scrolls only when the panel has no more room.
- On the large widget, Details opens the calendar with the card open. The small widget has no Details button, so that the name fits; a press on its pill does the same.
- **Danger color:** `alert-danger` keeps the shape of the urgent look, but in Material's error container and its ink instead of the wallpaper's tertiary colors, so that a danger to life never takes the color of an ordinary card. Without wallpaper colors it is the stock pink.
- **Full alert** opens `https://forecast.weather.gov/MapClick.php?lat=<lat>&lon=<lon>` with the rounded place, only on a press.

### Settings (Top Bar page, a group "Weather warnings" above "Time to leave")
- Switch `Weather warnings`, subtitle `From the US National Weather Service`. Key `glance-weather-alerts` (b, **true**: the user wants warnings on by default, 2026-12-24).
- Description, one sentence per string: "Shows warnings for the place you chose in GNOME Weather. That place, rounded to about 1 km, is sent to weather.gov every few minutes, and the service sees your IP address. Nothing is sent while this is off, while the screen is locked, or for places outside the United States. Don't rely on it in an emergency: keep phone alerts on."

## 2. Rain strength
One strength per forecast hour: `drizzle` < `rain` < `heavy`, beside `snow` and `storm`.

| Strength | From |
|---|---|
| drizzle | GWeather's phenomenon is drizzle |
| heavy | more than 4 mm in that hour (below), or now: GWeather's rain with the qualifier heavy |
| rain | every other rain |

GNOME's forecast never says heavy, and the service's own "heavy rain" starts at 1 mm an hour, so heavy comes from the amount.

### Amounts (`lib/rainAmounts.js`)
- `https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=&lon=`, the service GNOME Weather already asks for this place, with the place rounded to two decimals. `properties.timeseries[].data.next_1_hours.details.precipitation_amount` belongs to the hour that STARTS at `time`.
- Asked only when unlocked, online, and an hour from now to 6 h ahead has rain that GWeather doesn't call drizzle or light. Never before the reply's `Expires`, and at least 30 min plus a random 0 to 5 min apart. Sends `If-Modified-Since` with the last reply's exact `Last-Modified`; a 304 keeps the amounts. A failure waits 30 min, or longer if `Retry-After` says so; 403 or 429 stops it for a day. In memory only. No timer of its own: it follows the weather client's `changed`.
- Without amounts, heavy hours read as rain. Nothing waits for them.
- User-Agent: `Andromeda/<version> (GNOME Shell extension; +https://github.com/kentallenduke/andromeda/issues)`. MET Norway's terms (2026-11-05) ask for a contact and may block a client without one; the user approved this link on 2026-12-24. **It goes to api.met.no only, never to weather.gov**, and a test checks that.
- Credit: the weather widget and the drawer's weather card already show the credit GWeather returns for MET Norway, which covers the amounts.

### Texts and icons
- At a Glance: `Drizzle at ${hour}`, `Rain at ${hour}`, `Heavy rain at ${hour}`, with the strength of the spell's first hour. The detail is `Until about ${hour}`; when the same spell gets stronger later, `${strength} from about ${hour}` with the first stronger hour (`Heavy from about 5 PM`, `Rain from about 5 PM`, `Storm from about 5 PM`).
- While it drizzles or rains and heavy rain or a storm starts within 2 h: `Heavy rain at ${hour}` or `Storm at ${hour}`. `Dry by` stays as it is and needs no strength.
- Dismissing one strength hides that one, as today for rain and snow.
- New icons in the shipped set's style: `icons/weather/weather-drizzle.svg` (five drops as dots) and `icons/weather/weather-showers-heavy.svg` (four long drops); rain keeps its icon. They are used for current and hourly weather in the top bar, calendar, widgets, drawer search and lock screen.
- The condition's words stay GWeather's own, except `Heavy rain` for heavy.

### Sky screen saver
- `WX`: `Drizzle: [.90, .3, 0, 0]`, `Rain: [.93, 1, 0, 0]` (unchanged), `'Heavy rain': [1, 2, 0, 0]`. A storm shows Heavy rain. No lightning: flashes don't belong on a screen saver.
- `uW.y` becomes the strength: .3 drizzle, 1 rain, 2 heavy. The shader is the approved one in the mockup. **At 1 the picture is the same as before**, pixel for pixel.
- The frame rate stays at 20, and the cost of heavy rain within 15% of rain.

## Checks
- Pure tests with saved replies in `tools/fixtures/weather/`: levels, ids, merging, texts with odd line breaks, wrong types, oversized and empty replies; the windows with a moved onset; `nextGlanceEdge` against a minute-by-minute scan; dismissal after an extension; strengths, spells that get stronger, 24-hour clock.
- Service tests with a stub: nothing is sent while off, locked, on the login screen, offline or abroad; the metered pace; backoff; a place change during a request; off during a request.
- Probe `spec163Alerts` with a stub in place of the network: each level on every surface, Details at scales 1, 1.667 and 2 and text 1.5, light and dark, nothing on `gdm`. Sky: a shot of each strength, and rain compared with the build before.
- By hand, once: a real warning on the user's place.

## Known limits
- US places only. Checks are 5 min apart, so this is not an emergency alert.
- The place in GNOME Weather is often a city or an airport. A coast or valley a few kilometers away can have a warning that isn't shown.
- An alert that is reissued under a new number counts as new.
- Heavy rain needs the amount, so right after sign-in the first minutes can say rain.
