# Privacy

Andromeda has no accounts, analytics or telemetry, and there's no Andromeda server collecting
anything about you. It goes online or talks to other devices only for the things below.

- **Update checks** ask GitHub, at `github.com/kentallenduke/andromeda`, for a newer Andromeda
  every hour and when you sign in, on installs built from source by the one-line installer. The check doesn't
  include anything about you, though GitHub sees your IP address, as with any website you visit.
  You can turn it off with **Check for updates automatically** in
  Andromeda Settings > About.
- **Fedora updates** are checked about every 6 hours while you're signed in, and downloaded in the background, through
  Fedora's own update service and the software sources set up on your computer. This waits while you're on a metered
  connection or in Power Saver. Updates are only installed when you restart or power off, and you can choose to skip
  them. The servers see your IP address, as when you update any other way. You can turn it off with **Update Fedora in
  the background** in Andromeda Settings > About.
- **Screen saver pictures** are downloaded from GitHub once you pick a screen saver that needs them,
  and again if an update brings new ones. The screen saver is on by default, with one that needs no download.
  The download doesn't include anything about you, though GitHub sees your IP address.
  Uninstall removes the downloaded pictures.
- **Weather** comes from GNOME's own weather service, the same one GNOME's clock uses. GNOME asks
  MET Norway (the Norwegian Meteorological Institute), OpenWeatherMap and aviation weather reports
  (METAR) for the weather at your weather location, or in a city you search for in the app drawer.
- **Weather warnings** ask the US National Weather Service, at `api.weather.gov`, for warnings at your weather location,
  rounded to about 1 km (half a mile). This happens about every 5 minutes, every 15 in Power Saver and every 30 on a metered
  connection, and not while your screen is locked. Nothing is sent if your weather location is outside the US and its
  territories, or if you haven't set one. The Weather Service sees your IP address and your Andromeda version. **Full alert** opens
  `forecast.weather.gov` for the same rounded location in your browser. It's on by default. You can turn it off with
  **Weather warnings** in Andromeda Settings > Top Bar.
- **Rain strength** asks MET Norway, at `api.met.no`, how much rain is coming when the forecast for the next hours has
  some, at most about every 30 minutes and not while your screen is locked. It sends your weather location, rounded the same
  way, your Andromeda version and a link to Andromeda's GitHub page so they can reach the project. MET Norway sees your IP
  address. The **Weather warnings** switch doesn't turn this off.
- **At a Glance** reads your calendar, and on the day of a flight any boarding passes in Downloads, on this
  computer only. Pressing **Map** on an event opens its address in GNOME Maps or, if that isn't installed,
  on openstreetmap.org in your browser. **Time to leave** is a separate, optional part of At a Glance.
- **Time to leave** is off by default. The **Travel time** button asks before anything is sent.
  Pressing **Travel time** when the feature is on sends the event's address to OpenStreetMap
  Nominatim (`nominatim.openstreetmap.org`) with a search area rounded to whole degrees when a start is known.
  Applying a starting address in Settings sends that address to Nominatim once. For places you've saved,
  Andromeda can check a route within three hours of an event and check again if your current location has moved.
  Driving sends the start and destination coordinates, rounded to three decimal places, to
  `routing.openstreetmap.de`. Public transit sends the same coordinates and the event's start time to
  Transitous (`api.transitous.org`). Those services see your IP address and may keep logs for a few days.
  Walking estimates are worked out on this computer. Switching the feature off or locking the screen stops its requests.
  **Current location** uses GNOME's own Location Services at street level. It can send nearby Wi-Fi networks
  to BeaconDB under GNOME's Location Services switch. Choose **An address** to use a fixed start instead.
  **Clear saved places** in Andromeda Settings > Top Bar > Time to leave clears saved places, the starting
  address and cached driving durations. Daily request counts and service waits are kept. Uninstalling removes
  the local travel file.
- **Album art** for what's playing is downloaded from the address your music app provides.
- **Glint** sends what you select to the assistant you chose, on that assistant's website and under
  your account there. You sign in to it in a separate window.
- **Glint's on-device vision** downloads its models from Hugging Face on first use, and checks each
  one against a pinned hash. After that, it runs on your computer. No model weights ship with
  Andromeda.
- **Web suggestions** in the app drawer send what you type to the search engine you chose, DuckDuckGo
  (the default) or Google. They're off by default.
- **Answers from Wikipedia** in the app drawer send the words, names and questions you look up to Wikipedia
  when you stop typing, also when a definition shows. If you ask for a definition, as in "define chicken" or
  "chicken meaning", the word is sent only if you go to the Wikipedia card beside it. They're off until you
  allow them. The definitions themselves come from a dictionary on your computer. While Wikipedia answers
  are off, looking one up sends nothing to Wikipedia.
- **News** fetches headlines only after you add the widget and while it is visible and online.
  Google News receives the selected topic, your system language and region, and the place you enter
  if you select Local. If you choose your own RSS or Atom feed, the widget requests that HTTPS address
  instead. The feed provider sees your IP address. Headlines are kept in memory for the current
  session. Opening a headline visits its link in your browser.
- **Stocks** uses Twelve Data after you add the widget. While it is visible, Twelve Data receives your
  watchlist symbols and exchange codes. It also receives any name or symbol you search for in Customize.
  Requests send your free API key in an HTTPS authorization header. Andromeda stores the key in your
  system keyring and keeps the prices in memory. Selecting a symbol opens Google Finance or a Google
  search in your browser.
- **Translations** in the app drawer run on your computer when you have a local model. Otherwise, choosing
  one opens Google Translate in your browser with your text. The voices that read translations aloud are
  downloaded from GitHub and the Python Package Index, then run on your computer.
- **Phone Link** talks to your phone over your local network, with an encrypted connection, after
  you pair them and compare a verification key on both screens. Your phone's notifications and
  battery level come to this computer. Its files show up in Files only while **Show my phone's files
  in Files** is on.
- **Swoop Share** sends and receives files directly with nearby devices over your local network.
  When Bluetooth is on, it also scans for nearby devices that are sharing, so it can tell you about
  them. You can turn that scan off in Andromeda's Devices preferences. You're hidden by default, and
  you compare a PIN before accepting a file, unless it comes from a paired phone you've marked as
  trusted. Its logs never record device names or addresses, PINs or file names.
- **Dictation** is off by default. Turning it on downloads a speech engine from the Python Package
  Index (about 320 MB) and a speech model from Hugging Face: English (about 260 MB) or a larger
  multilingual model (about 830 MB) for German, Spanish, French, Italian, Dutch, Portuguese,
  Japanese and Chinese (Simplified and Traditional). After that, your speech is turned into text on
  your computer and never leaves it. The microphone is on only while you dictate, and transcripts
  are never written to logs.
- **Clipboard history and Stash** are kept on your computer.
