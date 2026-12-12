export const RELEASES = [
    {
        version: 'nightly-12122026',
        date: 'December 12, 2026',
        items: [
            {
                title: 'Notifications at the top right on the lock and sign-in screens',
                subtitle: 'Banners on the lock screen and the sign-in screen now show in the same corner as on your desktop',
                icon: 'bell-symbolic',
            },
            {
                title: 'Reduce motion stays as you set it',
                subtitle: 'If the system stops while app colors refresh, your Reduce motion setting comes back the next time you sign in',
                icon: 'andromeda-settings-symbolic',
            },
        ],
    },
    {
        version: 'nightly-12112026',
        date: 'December 11, 2026',
        items: [
            {
                title: 'Local models in Glint',
                subtitle: 'Ask a model you run yourself with Ollama, LM Studio or llama.cpp',
                icon: 'magic-pointer-symbolic',
            },
            {
                title: 'Rewrite selected text',
                subtitle: 'Press Super+Shift+W to fix or rephrase text with your own local model',
                icon: 'andromeda-quick-note-symbolic',
            },
            {
                title: 'Tidy desks with your local model',
                subtitle: 'Group your open windows into named desks, with a preview first',
                icon: 'magic-pointer-symbolic',
            },
            {
                title: 'Join meetings from At a Glance',
                subtitle: 'A Join button appears in the calendar and the widget when your next event has a Meet, Zoom, Teams or Webex link',
                icon: 'x-office-calendar-symbolic',
            },
            {
                title: 'Find open windows from the app drawer',
                subtitle: 'Search the drawer for a window by its title or app, on any desk',
                icon: 'apps-grid-symbolic',
            },
            {
                title: 'Snippets in Quick Insert',
                subtitle: 'Save text you type often and insert it from the More menu or by searching',
                icon: 'andromeda-quick-note-symbolic',
            },
            {
                title: 'Private while you share',
                subtitle: 'Notification banners stay hidden while you share or record your screen, and one banner tells you how many arrived',
                icon: 'bell-symbolic',
            },
            {
                title: 'Compact bars for small screens',
                subtitle: 'The top bar and taskbar shrink on screens up to 800 pixels tall, or everywhere with Bar size set to Compact',
                icon: 'andromeda-settings-symbolic',
            },
            {
                title: 'Andromeda Outline is the wallpaper',
                subtitle: 'The betta is centered and a little smaller, and Prism & Ember is gone for now',
                icon: 'andromeda-palette-symbolic',
            },
        ],
    },
    {
        version: '1.0 Beta 11',
        date: 'December 10, 2026',
        items: [
            {
                title: 'At a Glance comes to the top bar',
                subtitle: 'When an event is about to start, the clock, calendar, desktop widgets and lock screen show it in place of the weather',
                icon: 'andromeda-clock-symbolic',
            },
            {
                title: 'Switching between light and dark is quicker',
                subtitle: 'The Shell recolors once instead of several times, about 0.2 seconds instead of 1 second in our tests',
                icon: 'andromeda-palette-symbolic',
            },
            {
                title: 'New Keyboard and Accessibility menus',
                subtitle: 'Both follow the Googlebook design, and the accessibility panel scrolls when it doesn\'t fit',
                icon: 'andromeda-keyboard-symbolic',
            },
            {
                title: 'Swoop Share sends copied text',
                subtitle: 'Send what you copied to a phone, and panels and chips hold up better when you cancel or the Shell restarts',
                icon: 'andromeda-quick-share-symbolic',
            },
            {
                title: 'The desk button follows your touchpad',
                subtitle: 'The desk button and taskbar pill follow a touchpad swipe as it happens, the desk menu scrolls with arrows and holds up to 14 desks, and switching desks with an auto-hiding taskbar plays its animation',
                icon: 'desk-switcher-symbolic',
            },
            {
                title: 'Large Text reaches the top bar',
                subtitle: 'The top bar, battery, bell, Focus chip, Glint and setup pill grow with Large Text, and one-icon highlights stay round',
                icon: 'andromeda-settings-symbolic',
            },
            {
                title: 'Andromeda feels quicker',
                subtitle: 'Menus, the window picker, Quick Switch and Quick Settings get their styles ready before they open, and first drags no longer stall',
                icon: 'apps-grid-symbolic',
            },
            {
                title: 'Smaller touches',
                subtitle: 'Andromeda Outline is the beta\'s wallpaper, install widgets from the picker, ChromeOS order in the status area, recording chips that never collapse, softer charger sounds that ring out, the update card shows its own notes, and Glint works in Flatpak Chromium',
                icon: 'andromeda-widgets-symbolic',
            },
        ],
    },
    {
        version: '1.0 Beta 10',
        date: 'December 9, 2026',
        items: [
            {
                title: 'Andromeda feels quicker',
                subtitle: 'The taskbar, Alt+Tab, folders, Phone Link, Drop-in and the top bar no longer restyle everything inside them when you point at them or maximize a window',
                icon: 'apps-grid-symbolic',
            },
            {
                title: 'Changing colors and tracks stalls less',
                subtitle: 'A new wallpaper palette is prepared in the background, and the media card picks colors from cover art without stuttering',
                icon: 'andromeda-palette-symbolic',
            },
            {
                title: 'Quick Settings tiles animate on the lock and login screens',
                subtitle: 'Tiles move the same way they do in your session',
                icon: 'andromeda-lock-symbolic',
            },
            {
                title: 'Top bar highlights and tooltips are steadier',
                subtitle: 'The clock\'s hover highlight matches its click highlight, and tooltips no longer blank out when you move quickly between icons',
                icon: 'andromeda-clock-symbolic',
            },
            {
                title: 'Reduce Motion stays on',
                subtitle: 'It is turned back on correctly after an app is recolored to match your wallpaper',
                icon: 'andromeda-settings-symbolic',
            },
        ],
    },
    {
        version: '1.0 Beta 9.0.1',
        date: 'December 8, 2026',
        items: [
            {
                title: 'Restarting and powering off fade out smoothly',
                subtitle: 'The login screen fades its sign-in parts before going dark, and leaving your session fades windows, icons and widgets first, then the bars and wallpaper',
                icon: 'andromeda-lock-symbolic',
            },
            {
                title: 'The Focus ring in the top bar is easier to see',
                subtitle: 'It sits on a soft accent circle',
                icon: 'andromeda-focus-symbolic',
            },
            {
                title: 'The Focus page in Quick Settings fits inside its panel again',
                subtitle: 'Its last rows no longer hang below the box',
                icon: 'andromeda-focus-symbolic',
            },
            {
                title: 'Top bar icons are spaced like the Googlebook',
                subtitle: 'Round 24 px highlights, 12 px apart, and Glint fills the same circle',
                icon: 'andromeda-more-horiz-symbolic',
            },
            {
                title: 'Quick Settings icons stay on the lock screen',
                subtitle: 'Wi-Fi, Bluetooth and Power Mode no longer show an empty pill when the screen is locked',
                icon: 'andromeda-lock-symbolic',
            },
        ],
    },
    {
        version: '1.0 Beta 9',
        date: 'December 8, 2026',
        items: [
            {
                title: 'Focus has a new look',
                subtitle: 'A scalloped timer dial with a wavy progress ring, rounded rows, and a tomato for Pomodoro',
                icon: 'andromeda-focus-symbolic',
            },
            {
                title: 'A Focus widget for the desktop',
                subtitle: 'Start, extend or finish a focus session and see the timer from a square or wide widget',
                icon: 'andromeda-widgets-symbolic',
            },
            {
                title: 'A progress bar when your computer starts',
                subtitle: 'It fills as the system loads, then fades into the login screen, which fades in from black',
                icon: 'andromeda-lock-symbolic',
            },
            {
                title: 'Restarting, shutting down and updates use the same screen',
                subtitle: 'Restarting and shutting down show the bar looping with "Restarting..." or "Shutting down...", and updates fill it as they install',
                icon: 'andromeda-refresh-symbolic',
            },
            {
                title: 'Hot corners glow white in light and dark style',
                subtitle: 'The bloom now shows clearly on the default wallpaper',
                icon: 'andromeda-hot-corners-symbolic',
            },
            {
                title: 'Top bar icons highlight in a circle',
                subtitle: 'Clipboard, Stash, notifications and the other one-icon buttons highlight in a round circle instead of a wide oval',
                icon: 'andromeda-more-horiz-symbolic',
            },
            {
                title: 'A softer bell and new charger sounds',
                subtitle: 'The bell is a short low bump instead of a ping, and plugging in and unplugging play soft pure tones',
                icon: 'bell-symbolic',
            },
            {
                title: 'Setup no longer seems to freeze at the end',
                subtitle: 'It shows a Swoop Share visibility step and no longer warns when visibility applies after the restart',
                icon: 'andromeda-quick-share-symbolic',
            },
        ],
    },
    {
        version: '1.0 Beta 8.0.5',
        date: 'December 8, 2026',
        items: [
            {
                title: 'Right-to-left languages mirror the app drawer',
                subtitle: 'In Arabic, Hebrew and Persian, the grid, recent apps and folders mirror, and arrow keys follow what you see',
                icon: 'apps-grid-symbolic',
            },
            {
                title: 'The widget gallery and Up next mirror in right-to-left languages',
                subtitle: 'Arrow keys work in the widget gallery too',
                icon: 'andromeda-widgets-symbolic',
            },
            {
                title: 'Notifications and music line up by their own language',
                subtitle: 'Titles, messages and artists align by the direction of their text, and the top bar music pill scrolls the same way',
                icon: 'bell-symbolic',
            },
        ],
    },
    {
        version: '1.0 Beta 8.0.4',
        date: 'December 8, 2026',
        items: [
            {
                title: 'Uninstall Andromeda from a terminal',
                subtitle: 'Add --uninstall to the install command to return to stock GNOME at any time',
                icon: 'andromeda-trash-symbolic',
            },
            {title: 'Uninstall removes everything Andromeda added', subtitle: '', icon: 'andromeda-trash-symbolic'},
            {
                title: 'Andromeda is on as soon as you log back in',
                subtitle: 'The installer no longer asks to restart; setup offers it when it finishes',
                icon: 'andromeda-refresh-symbolic',
            },
            {
                title: 'Restart means restart now',
                subtitle: "Restarting from setup or after an uninstall no longer opens GNOME's restart dialog",
                icon: 'andromeda-refresh-symbolic',
            },
            {
                title: 'Copy your system info from About',
                subtitle: 'Paste it into a bug report so it shows your device, system and displays',
                icon: 'andromeda-copy-symbolic',
            },
        ],
    },
    {
        version: '1.0 Beta 8.0.3',
        date: 'December 8, 2026',
        items: [
            {
                title: 'Hot corners bloom in your accent color',
                subtitle: 'Each corner plays a soft glow led by one ring that grows out of that corner',
                icon: 'andromeda-hot-corners-symbolic',
            },
            {
                title: 'Desk names in the overview look like the desk menu',
                subtitle: 'Each name sits on a pill, and hovering it makes room for a pencil to rename the desk',
                icon: 'desk-switcher-symbolic',
            },
            {title: 'Expanded notifications show their whole title', subtitle: '', icon: 'bell-symbolic'},
            {title: 'The battery tooltip lists your connected mice and headsets', subtitle: '', icon: 'andromeda-battery-category-symbolic'},
            {title: 'Bluetooth sits between the headset and Wi-Fi in the top bar', subtitle: '', icon: 'andromeda-bluetooth-on-symbolic'},
            {title: 'New file templates line up with Folder in the desktop menu', subtitle: '', icon: 'andromeda-note-add-symbolic'},
            {title: 'The update notification now reads "Update installed"', subtitle: '', icon: 'andromeda-refresh-symbolic'},
        ],
    },
    {
        version: '1.0 Beta 8.0.2',
        date: 'December 7, 2026',
        items: [
            {title: 'The login screen adjusts cleanly when the display scale changes', subtitle: '', icon: 'andromeda-lock-symbolic'},
        ],
    },
    {
        version: '1.0 Beta 8.0.1',
        date: 'December 7, 2026',
        items: [
            {
                title: 'Rename desks right in the overview',
                subtitle: 'Desk names are fields under each card, and right-clicking a card opens its menu',
                icon: 'desk-switcher-symbolic',
            },
            {
                title: 'Open links from phone notifications',
                subtitle: 'A phone notification with a web link gets an Open button',
                icon: 'phone-symbolic',
            },
            {title: 'Menu sections open in an inset tray with an icon on every row', subtitle: '', icon: 'andromeda-open-with-symbolic'},
            {title: 'Pop-up notifications swipe away with a shorter stroke', subtitle: '', icon: 'bell-symbolic'},
            {title: 'The battery icon matches the other top bar icons', subtitle: '', icon: 'andromeda-battery-category-symbolic'},
            {title: 'Hot corners show a ripple when they fire', subtitle: '', icon: 'andromeda-hot-corners-symbolic'},
            {title: 'Signing in picks your account faster', subtitle: '', icon: 'andromeda-lock-symbolic'},
            {title: 'Glint setup answers the keyboard right away', subtitle: '', icon: 'magic-pointer-symbolic'},
        ],
    },
    {
        version: '1.0 Beta 8',
        date: 'December 7, 2026',
        items: [
            {
                title: 'Andromeda tells you when it was updated',
                subtitle: 'After an update, a notification offers a quick look at what changed',
                icon: 'andromeda-refresh-symbolic',
            },
            {
                title: 'Top bar tooltips glide between items',
                subtitle: 'Moving across the top bar slides one tooltip along and cross-fades its text, like the taskbar labels',
                icon: 'andromeda-clock-symbolic',
            },
            {title: "Glint's outline fades out when you press Esc", subtitle: '', icon: 'magic-pointer-symbolic'},
            {title: 'Alt+Tab switches windows faster', subtitle: '', icon: 'andromeda-keyboard-symbolic'},
        ],
    },
    {
        version: '1.0 Beta 7.1.1',
        date: 'December 6, 2026',
        items: [
            {title: "Uninstall also removes Andromeda's sound files from your home folder", subtitle: '', icon: 'andromeda-trash-symbolic'},
        ],
    },
    {
        version: '1.0 Beta 7.1',
        date: 'December 6, 2026',
        items: [
            {
                title: 'Swoop Share has its own folder',
                subtitle: 'Received files go to Downloads > Swoop Share, with a tile and a sidebar row in Files',
                icon: 'andromeda-quick-share-symbolic',
            },
            {
                title: 'Touchpad scrolling follows your fingers',
                subtitle: 'The app drawer and its folders move with your fingers and keep gliding when you flick',
                icon: 'apps-grid-symbolic',
            },
            {
                title: 'Desk previews light up when you drag a window over them',
                subtitle: 'In the overview, a ring shows which desk the window will move to',
                icon: 'desk-switcher-symbolic',
            },
            {
                title: 'The microphone and keyboard-light icons move',
                subtitle: 'Muting drains the microphone and crosses it out with a little nod, and the keyboard light\'s rays light up a pair at a time',
                icon: 'andromeda-microphone-symbolic',
            },
            {title: 'Scroll bars show how much there is to scroll', subtitle: '', icon: 'bell-symbolic'},
            {title: 'The desk menu fades out when the desk button leaves', subtitle: '', icon: 'desk-switcher-symbolic'},
            {title: "The overview's blurred wallpaper fades along with the desktop", subtitle: '', icon: 'andromeda-palette-symbolic'},
            {title: 'Keep display on has the same gap under its subtitle as Active apps', subtitle: '', icon: 'andromeda-settings-symbolic'},
            {title: 'Updates come from one Stable channel', subtitle: '', icon: 'andromeda-refresh-symbolic'},
        ],
    },
    {
        version: '1.0 Beta 7.0.2',
        date: 'December 6, 2026',
        items: [
            {
                title: 'A new Settings icon',
                subtitle: 'Bigger and easier to spot on the taskbar, in the app drawer and in menus',
                icon: 'andromeda-settings-symbolic',
            },
            {
                title: 'Prism & Ember keeps up with dark mode',
                subtitle: 'The wallpaper fades to each new image in about a minute instead of lagging up to an hour',
                icon: 'andromeda-palette-symbolic',
            },
            {
                title: 'Tips is now Explore',
                subtitle: 'The same tips and release notes, with a new rocket icon',
                icon: 'andromeda-tips-symbolic',
            },
            {
                title: 'The desk button moves',
                subtitle: 'Its cards shuffle when you switch desks and fan out when you open the desk menu',
                icon: 'desk-switcher-symbolic',
            },
            {
                title: 'The hidden galaxy on About is now interactive',
                subtitle: 'Spin and tilt it, zoom into its core, hold for a black hole, or tap the core three times',
                icon: 'andromeda-about-symbolic',
            },
            {title: 'The current-desk outline is the same 3 px weight everywhere', subtitle: '', icon: 'desk-switcher-symbolic'},
            {title: 'About This Computer and Explore keep their own icon colors', subtitle: '', icon: 'andromeda-about-symbolic'},
        ],
    },
    {
        version: '1.0 Beta 7.0.1',
        date: 'December 6, 2026',
        items: [
            {
                title: 'Pick your own theme color',
                subtitle: 'Settings > Appearance > Theme colors: choose Custom color and drag the hue slider',
                icon: 'andromeda-palette-symbolic',
            },
            {
                title: 'Sounds has its own page in Settings',
                subtitle: 'Settings pages are tidier, with fewer rows on Top Bar and Appearance',
                icon: 'andromeda-settings-symbolic',
            },
            {
                title: 'Taskbar app numbers',
                subtitle: 'Hold Super to see which number opens each pinned app with Super+1 to 9',
                icon: 'andromeda-keyboard-symbolic',
            },
            {
                title: 'Reset all settings',
                subtitle: 'At the bottom of About, next to Run setup again and Uninstall',
                icon: 'andromeda-reset-symbolic',
            },
            {title: 'Settings search: Enter opens the top result', subtitle: '', icon: 'andromeda-settings-symbolic'},
            {title: 'Settings icons in menus no longer show as a gray tile', subtitle: '', icon: 'andromeda-settings-symbolic'},
        ],
    },
    {
        version: '1.0 Beta 7',
        date: 'December 6, 2026',
        items: [
            {
                title: 'Andromeda Settings is its own app',
                subtitle: 'A sidebar like GNOME Settings and one search across every page',
                icon: 'andromeda-settings-symbolic',
            },
            {
                title: 'Lock screen clock styles',
                subtitle: 'Pick a clock face, color and size in Settings > Lock & Login',
                icon: 'andromeda-lock-symbolic',
            },
        ],
    },
    {
        version: '1.0 Beta 6',
        date: 'December 6, 2026',
        items: [
            {
                title: 'Snap windows to quarters from the keyboard',
                subtitle: 'Super+Left or Right fills a half; Super+Up or Down from there makes it a quarter',
                icon: 'andromeda-tile-top-left-symbolic',
                tip: 'keyboard-quarters',
            },
            {
                title: 'Top bar tooltips match the taskbar',
                subtitle: 'Light tooltips in light mode, dark in dark mode',
                icon: 'andromeda-clock-symbolic',
            },
            {
                title: 'Uninstall shows its progress',
                subtitle: 'A window with a progress meter while Andromeda removes itself',
                icon: 'andromeda-trash-symbolic',
            },
            {
                title: 'Dictation, now in setup',
                subtitle: 'Talk instead of typing: hold Super+D or pick Dictate in Drop-in. Experimental, and it all runs on this computer',
                icon: 'andromeda-microphone-symbolic',
                tip: 'dictation',
            },
            {
                title: 'Tips',
                subtitle: "This app, now called Explore, with tips for Andromeda's features",
                icon: 'andromeda-tips-symbolic',
            },
            {
                title: 'Keyboard shortcuts in Settings',
                subtitle: "See and change Andromeda's and GNOME's shortcuts in one place",
                icon: 'andromeda-keyboard-symbolic',
            },
            {
                title: 'Setup has new illustrations',
                subtitle: "Each setup page shows what the feature does, in your wallpaper's colors",
                icon: 'andromeda-about-symbolic',
            },
        ],
    },
    {
        version: '1.0 Beta 5.0.3',
        date: 'December 6, 2026',
        items: [
            {title: 'The installer ends by asking you to log out', subtitle: '', icon: 'andromeda-open-symbolic'},
        ],
    },
    {
        version: '1.0 Beta 5.0.2',
        date: 'December 5, 2026',
        items: [
            {title: 'The taskbar right-click menu grows to fit its longest item', subtitle: '', icon: 'andromeda-more-horiz-symbolic'},
            {title: 'App drawer: “Your own order” explains how to start one', subtitle: '', icon: 'apps-grid-symbolic'},
        ],
    },
];
