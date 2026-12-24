export const RELEASES = [
    {
        version: 'Public Beta',
        date: 'December 24, 2026',
        items: [
            {
                title: 'Weather warnings',
                subtitle: 'At a Glance now shows weather warnings from the US National Weather Service, such as floods, storms and tornadoes, with what to do. It covers places in the US and its territories; elsewhere nothing is shown or sent. To turn it off, go to Settings > Top Bar > Weather warnings',
                icon: 'weather-severe-alert-symbolic',
            },
            {
                title: 'Hide Glint from the top bar',
                subtitle: 'Turn off Show in top bar in Settings, under Glint. The shortcut and the wiggle still start it',
                icon: 'magic-pointer-cursor-symbolic',
            },
            {
                title: 'The screen saver is on by default',
                subtitle: 'It starts with Prism & Ember after 15 minutes, only while plugged in. Pick another picture or turn it off in Settings, under Screen Saver. Pictures download only when you pick one that needs them',
                icon: 'weather-clear-night-symbolic',
            },
            {
                title: 'Forest screen saver removed',
                subtitle: 'The other 13 pictures are still in Settings, under Screen Saver',
                icon: 'weather-clear-night-symbolic',
            },
            {
                title: 'Screen saver',
                subtitle: 'Moving pictures when you step away: landscapes that follow the time of day, planets, or your own photos, with the clock, weather and song on top',
                icon: 'weather-clear-night-symbolic',
            },
            {
                title: 'Screen time and Breaks widgets',
                subtitle: 'See your day, your week and when your next break is due',
                icon: 'andromeda-clock-symbolic',
            },
            {
                title: 'Reminders widget',
                subtitle: 'Tick off Google Tasks, or keep reminders on this computer',
                icon: 'andromeda-reminders-symbolic',
            },
            {
                title: 'News widget',
                subtitle: 'Headlines from Google News or your own feed',
                icon: 'andromeda-news-symbolic',
            },
            {
                title: 'Stocks widget',
                subtitle: 'Follow your watchlist with a free Twelve Data key',
                icon: 'andromeda-stocks-symbolic',
            },
            {
                title: 'Steady Seashore',
                subtitle: 'The camera no longer shakes in the Seashore screen saver',
                icon: 'weather-clear-night-symbolic',
                kind: 'fix',
            },
        ],
    },
    {
        version: 'Public Beta',
        date: 'December 23, 2026',
        items: [
            {
                title: 'Travel time asks first',
                subtitle: 'Events with an address now show a Travel time button, even before you turn on Time to leave. The first press tells you what is sent and lets you choose',
                icon: 'andromeda-location-symbolic',
            },
            {
                title: 'Know when to leave',
                subtitle: 'Turn on Time to leave in Settings, under Top Bar, then press Travel time on an event with an address. At a Glance tells you when to go, by car or public transit. The address is sent to OpenStreetMap, and rounded locations to online route services',
                icon: 'andromeda-location-symbolic',
            },
            {
                title: 'A much smarter At a Glance',
                subtitle: 'Rain on the way, the room for your next event, meetings that overlap and tomorrow\'s first event now show up beside the clock when they matter, with a second line when two things do',
                icon: 'x-office-calendar-symbolic',
            },
            {
                title: 'Flight day',
                subtitle: 'Your departure time shows from the morning. Keep the airline\'s boarding pass file (.pkpass) in Downloads to see your gate, seat and boarding time',
                icon: 'andromeda-flight-takeoff-symbolic',
            },
            {
                title: 'Wikipedia comes first in search',
                subtitle: 'Look up a word in the app drawer and its card moves to the Wikipedia article, with the definition one swipe back. With Wikipedia in search on, words you look up are sent to Wikipedia. Type define first to stay on the dictionary',
                icon: 'apps-search-symbolic',
            },
            {
                title: 'Find it on a map',
                subtitle: 'Events with an address have a Map button in At a Glance, next to Join for online meetings',
                icon: 'andromeda-location-symbolic',
            },
            {
                title: 'Timers, alarms and your phone',
                subtitle: 'A timer\'s last minutes, your next alarm and your linked phone\'s low battery before you head out show in At a Glance too',
                icon: 'andromeda-clock-symbolic',
            },
            {
                title: 'Hide what you have seen',
                subtitle: 'Close anything in At a Glance, and undo it if you change your mind',
                icon: 'andromeda-close-symbolic',
            },
            {
                title: 'Power Saver ends when you charge',
                subtitle: 'On some laptops, Power Saver from a low battery stayed on after you connected the charger. Your earlier power mode now comes back',
                icon: 'andromeda-power-balanced-symbolic',
                kind: 'fix',
            },
            {
                title: 'See charging in Power Saver',
                subtitle: 'The battery icon stays yellow and shows a bolt when you charge with Power Saver on',
                icon: 'andromeda-power-saver-symbolic',
                kind: 'fix',
            },
        ],
    },
    {
        version: 'nightly-12222026-4',
        date: 'December 22, 2026',
        items: [
            {
                title: 'Translate without the browser',
                subtitle: 'A translate search in the app drawer now leads to the local model it needs, and Glint settings show the download with every assistant. What you translate stays on this computer',
                icon: 'andromeda-translate-symbolic',
            },
            {
                title: 'Wikipedia answers for plain names',
                subtitle: 'Search for a name, such as "george washington", to find its article. On a touchscreen, swipe with a finger between a definition and Wikipedia',
                icon: 'apps-search-symbolic',
            },
            {
                title: 'Picture-in-Picture that stays with you',
                subtitle: 'Floating videos from Brave, Chrome, Chromium and Firefox stay on top and on every desk. Pinch with two fingers to resize them; they open again where you left them',
                icon: 'pip-symbolic',
            },
            {
                title: 'Agents finish when they are done',
                subtitle: 'Finished waits until Claude has nothing running and has cleaned up its worktrees. Codex and Antigravity runs that Claude starts sit inside its card, which you can open and close',
                icon: 'andromeda-agents-symbolic',
            },
            {
                title: 'Swipe from a definition to Wikipedia',
                subtitle: 'Look up a word in the app drawer, then swipe its card sideways for the Wikipedia answer',
                icon: 'apps-search-symbolic',
            },
            {
                title: 'Apps that need you are easier to spot',
                subtitle: 'They bounce higher with a soft red glow, and keep jumping into view when the taskbar is hidden or an app is fullscreen',
                icon: 'andromeda-bottom-panel-open-symbolic',
            },
            {
                title: 'Bigger widget handles',
                subtitle: 'The handles for resizing desktop widgets are bigger and easier to grab',
                icon: 'andromeda-resize-symbolic',
            },
            {
                title: 'New sign-in and sign-out sounds',
                subtitle: 'A warmer glass chime when you sign in, and a softer one to match when you sign out',
                icon: 'audio-volume-high-symbolic',
            },
            {
                title: 'Apps that need you keep hopping',
                subtitle: 'A taskbar icon that wants your attention hops again every few seconds until you go to it',
                icon: 'andromeda-bottom-panel-open-symbolic',
            },
            {
                title: 'Weather in search',
                subtitle: 'Type weather, or weather in Paris, in the app drawer for the forecast over the next hours',
                icon: 'weather-few-clouds-symbolic',
            },
            {
                title: 'Time anywhere',
                subtitle: 'Ask for the time in Tokyo, or type 3pm London to New York to convert it',
                icon: 'andromeda-clock-symbolic',
            },
            {
                title: 'Answers from Wikipedia',
                subtitle: 'Ask who is Ada Lovelace for a short answer in the app drawer. It asks you before it sends anything to Wikipedia',
                icon: 'apps-search-symbolic',
            },
            {
                title: 'Say your math',
                subtitle: '6 plus 3 works in the app drawer now, typed or dictated',
                icon: 'apps-search-symbolic',
            },
        ],
    },
    {
        version: 'nightly-12212026-7',
        date: 'December 21, 2026',
        items: [
            {
                title: 'Choose your search results',
                subtitle: 'Search results in the app drawer settings holds a switch for each kind of result, now with open windows, desks and keyboard shortcuts',
                icon: 'apps-search-symbolic',
            },
            {
                title: 'Hear your translations',
                subtitle: 'The translate card in the app drawer says the translation aloud with natural voices, shows how to read it in Latin letters, and opens Google Translate while your model is still loading',
                icon: 'andromeda-translate-symbolic',
            },
            {
                title: 'Run commands from the app drawer',
                subtitle: 'Type a command such as htop in search to run it in a terminal, or start with > to always run it',
                icon: 'apps-search-symbolic',
            },
            {
                title: 'Copy or send a screenshot',
                subtitle: 'The screenshot toolbar has new Copy and Swoop Share buttons, and every button has a tooltip',
                icon: 'andromeda-screenshot-symbolic',
            },
            {
                title: 'Swoop Share from the clipboard',
                subtitle: 'Send a text, image or file from your clipboard history straight to a nearby device',
                icon: 'andromeda-quick-share-symbolic',
            },
            {
                title: 'Send files to your phone',
                subtitle: 'The Phone Link card has a Send button that goes straight to your linked phone',
                icon: 'phone-symbolic',
            },
            {
                title: 'Clearer dictation',
                subtitle: 'Music and videos get quieter while you dictate through speakers, then come back when you finish',
                icon: 'andromeda-microphone-symbolic',
            },
            {
                title: 'Picture-in-Picture polish',
                subtitle: 'Picture-in-Picture video windows have a soft shadow and clean round corners',
                icon: 'pip-symbolic',
            },
            {
                title: 'Translate, more ways',
                subtitle: 'In the app drawer, "translate van in Chinese" and just \'van\' in Chinese work too, with a clearer translate icon',
                icon: 'andromeda-translate-symbolic',
            },
            {
                title: 'Dictation in other languages',
                subtitle: 'The drawer mic works again when Recognize other languages in search is on',
                icon: 'andromeda-microphone-symbolic',
            },
            {
                title: 'Rounded Picture-in-Picture',
                subtitle: 'Picture-in-Picture video windows get the same round corners as every other window',
                icon: 'pip-symbolic',
            },
            {
                title: 'Cleaner corners in Steam',
                subtitle: 'Steam and other older X11 apps no longer show a light square in their rounded corners',
                icon: 'andromeda-window-titles-symbolic',
            },
            {
                title: 'Smoother window previews',
                subtitle: 'The taskbar window preview fades away when you move to an app with no windows or click a preview, instead of vanishing',
                icon: 'andromeda-window-titles-symbolic',
            },
            {
                title: 'Matching tooltips',
                subtitle: 'Top bar tooltips take the same rounded pill shape as the taskbar\'s, and long ones wrap at the same width',
                icon: 'andromeda-bottom-panel-open-symbolic',
            },
            {
                title: 'Frosted widget picker',
                subtitle: 'The widget picker and its choosers sit on the same frosted glass as the rest of the shell',
                icon: 'andromeda-widgets-symbolic',
            },
            {
                title: 'Talk to search',
                subtitle: 'The app drawer\'s search box has a mic: tap it and say what you\'re looking for. Dictation, now in Beta, types it in',
                icon: 'andromeda-microphone-symbolic',
            },
            {
                title: 'Translate in search',
                subtitle: 'Type "translate good morning to Spanish" in the app drawer. Your local model translates it on this computer, or Google Translate opens in your browser',
                icon: 'andromeda-translate-symbolic',
            },
            {
                title: 'Answers in search',
                subtitle: 'The app drawer does math and unit conversions, and finds your clipboard history, notes, keyboard shortcuts, recent downloads and desks',
                icon: 'apps-search-symbolic',
            },
            {
                title: 'Speak another language',
                subtitle: 'In Settings, under Dictation, turn on Recognize other languages in search: the drawer mic offers a translation when it hears another language',
                icon: 'andromeda-translate-symbolic',
            },
            {
                title: 'Screenshots in your notes',
                subtitle: 'Save a screenshot to a note from the screenshot shelf, then find it in Notes and open it in the viewer',
                icon: 'andromeda-note-add-symbolic',
            },
            {
                title: 'Delete a note, with Undo',
                subtitle: 'Delete a note from the Notes list or the Note widget, and bring it back with Undo',
                icon: 'andromeda-trash-symbolic',
            },
            {
                title: 'Frosted glass in Alt+Tab',
                subtitle: 'The recent apps switcher gets frosted glass, and tiled windows keep their round corners',
                icon: 'andromeda-desktop-symbolic',
            },
        ],
    },
];
