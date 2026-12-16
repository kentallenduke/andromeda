export const RELEASES = [
    {
        version: 'nightly-12152026-5',
        date: 'December 15, 2026',
        items: [
            {
                title: 'Frosted glass',
                subtitle: 'Frosted glass is back as a choice. Turn it on in Settings > Appearance to blur what\'s behind menus, panels and the taskbar. The taskbar turns solid when a maximized window or tiled windows fill the screen',
                icon: 'andromeda-palette-symbolic',
            },
            {
                title: 'Desk switcher on the taskbar',
                subtitle: 'The desk switcher now lives only on the taskbar. The desk name in the top bar and the Desk switcher setting are gone',
                icon: 'andromeda-desks-symbolic',
            },
            {
                title: 'Glint in screen capture',
                subtitle: 'Press Print Screen and click Glint to ask about what\'s on your screen',
                icon: 'magic-pointer-symbolic',
            },
            {
                title: 'Slimmer title bars',
                subtitle: 'Title bars are slimmer, and the Close button turns a soft red when you point at it',
                icon: 'andromeda-window-titles-symbolic',
            },
            {
                title: 'Volume keeps its place',
                subtitle: 'Muting now keeps the volume slider at its level in gray, and dragging the sliders on the Sound page changes the volume again',
                icon: 'andromeda-settings-symbolic',
            },
            {
                title: 'Brightness keys for monitors',
                subtitle: 'On a computer without a built-in screen, the brightness keys now change the brightness of monitors that support it',
                icon: 'andromeda-keyboard-symbolic',
            },
            {
                title: 'Media keys say when nothing is playing',
                subtitle: 'Press a media key with no player open, and Andromeda says "Nothing playing" instead of showing a warning sign',
                icon: 'andromeda-play-symbolic',
            },
            {
                title: 'Livelier on-screen displays',
                subtitle: 'Every on-screen display now animates, icons included. Touchpad, rotation lock and eject say what they are, and a keyboard\'s Do Not Disturb key works',
                icon: 'bell-symbolic',
            },
        ],
    },
    {
        version: 'nightly-12152026-4',
        date: 'December 15, 2026',
        items: [
            {
                title: 'GNOME 51 and later only',
                subtitle: 'Andromeda now needs GNOME 51. Ubuntu 26.10 is supported, but Ubuntu 26.04 LTS has GNOME 50 and no longer gets updates',
                icon: 'andromeda-desktop-symbolic',
            },
            {
                title: 'Boot animation on Ubuntu and CachyOS',
                subtitle: 'The Andromeda boot animation now works on Ubuntu 26.10, also with an encrypted disk, and on CachyOS with its own logo. Uninstalling brings back the original boot screen',
                icon: 'andromeda-lock-symbolic',
            },
            {
                title: 'Folders match your wallpaper on Ubuntu',
                subtitle: 'Ubuntu\'s orange folders change to the color closest to your wallpaper, and go back when you turn app colors off',
                icon: 'andromeda-folder-shortcut-symbolic',
            },
            {
                title: 'Magic Lamp',
                subtitle: 'Windows can now pour into their taskbar icon when you minimize them, and back out again. Turn it on in Settings > Home screen > Minimize effect',
                icon: 'andromeda-minimize-symbolic',
            },
            {
                title: 'Draw on screenshots with Gradia',
                subtitle: 'Edit on a screenshot opens Gradia when it\'s installed. If you only have an image viewer, Andromeda suggests Gradia once',
                icon: 'andromeda-screenshot-symbolic',
            },
            {
                title: 'Charge to 100% once',
                subtitle: 'If your laptop limits its charge, the Power Mode page in Quick Settings can fill the battery one time and then put the limit back. It also shows how much battery the last sleep used',
                icon: 'andromeda-battery-category-symbolic',
            },
            {
                title: 'Restart to firmware settings',
                subtitle: 'Hold Alt while the power menu in Quick Settings is open, and Restart takes you to your computer\'s firmware settings',
                icon: 'andromeda-power-performance-symbolic',
            },
            {
                title: 'Steadier tile editing',
                subtitle: 'When you edit Quick Settings, a small tile dragged past a wide one no longer jumps back and forth, and a tile lands where you drop it even if the list changes meanwhile',
                icon: 'andromeda-settings-symbolic',
            },
            {
                title: 'Safer sign out and power off',
                subtitle: 'If a shutdown is canceled or refused, your desktop always comes back instead of staying black, and a sign out you canceled can\'t open again by itself',
                icon: 'andromeda-lock-symbolic',
            },
            {
                title: 'Pinned apps stay pinned',
                subtitle: 'Pinning, unpinning or moving an app on the taskbar no longer drops pins of apps that are missing for now, and Undo puts an app back in its old place',
                icon: 'andromeda-pin-symbolic',
            },
            {
                title: 'Tidier title bars',
                subtitle: 'Buttons and icons line up in more apps, and Brave\'s title text follows your colors',
                icon: 'andromeda-window-titles-symbolic',
            },
            {
                title: 'Phone Link and Swoop Share',
                subtitle: 'On Ubuntu and CachyOS, allowing them through the firewall also recovers from an interrupted try and never overrides your own rules. Swoop Share can send a folder of up to 1000 files',
                icon: 'phone-symbolic',
            },
            {
                title: 'Better on Bazzite',
                subtitle: 'Andromeda turns off the Magic Lamp extension, because it has its own minimize animation. GSConnect\'s background service now quits right away, so Phone Link can reach your phone after you sign in',
                icon: 'andromeda-desktop-symbolic',
            },
            {
                title: 'Glint and fullscreen',
                subtitle: 'Glint closes when an app goes fullscreen or your monitors change, so it can\'t get stuck on top',
                icon: 'magic-pointer-symbolic',
            },
        ],
    },
    {
        version: 'nightly-12142026-2',
        date: 'December 14, 2026',
        items: [
            {
                title: 'Rewrite moved into Drop-in',
                subtitle: 'Select text and press Super+Q to fix, rephrase or shorten it with your local model, or type your own instruction. Super+Shift+W no longer does this',
                icon: 'andromeda-rename-symbolic',
            },
            {
                title: 'Smaller window buttons',
                subtitle: 'Close, minimize and maximize are smaller circles, and app title bars are a slimmer 38 px. Brave\'s frame and selected text follow your colors too',
                icon: 'andromeda-window-titles-symbolic',
            },
            {
                title: 'Glint lights up what you point at',
                subtitle: 'A soft glow follows the pointer while Glint is open, and a selection gets a ring and a halo in your assistant\'s color',
                icon: 'magic-pointer-chip-symbolic',
            },
            {
                title: 'A new Quick Settings layout',
                subtitle: 'New installs and Reset start with a tidier tile layout. VPN and Airplane Mode wait in the add list, and tiles from other extensions go before Active apps and Quick note',
                icon: 'andromeda-settings-symbolic',
            },
            {
                title: 'Faster search, less memory',
                subtitle: 'After you sign in, the first letter you type in the app drawer shows results in about half the time. GNOME Shell also gives back memory it no longer needs, about 70 MB on our test computer',
                icon: 'system-search-symbolic',
            },
            {
                title: 'Andromeda on Ubuntu',
                subtitle: 'Andromeda now runs on Ubuntu 26.04 LTS with GNOME 50. On Ubuntu, Super and the arrow keys tile windows again, and uninstalling brings back Ubuntu\'s dock, desktop icons and tray',
                icon: 'andromeda-desktop-symbolic',
            },
            {
                title: 'Ready for Bazzite',
                subtitle: 'On Bazzite, Andromeda turns off Logo Menu, Blur my Shell and GSConnect, offers to turn off Hot Edge, and lets Magic Lamp animate minimized windows. Uninstalling turns them back on',
                icon: 'andromeda-desktop-symbolic',
            },
            {
                title: 'Power off with care',
                subtitle: 'Power off and Restart show who else is signed in and wait for you instead of counting down. The lock screen now fades to black too, and your apps can reopen after you power off from it',
                icon: 'andromeda-lock-symbolic',
            },
            {
                title: 'Smaller touches',
                subtitle: 'Glint\'s settings recommend a local model for your graphics memory, and it stops a model that keeps repeating itself. The update screen no longer leaves a technical line above its message. The app drawer, Phone Link and desk pills take the bar\'s accent tint, and the lock screen\'s media card no longer shifts when you pause',
                icon: 'magic-pointer-symbolic',
            },
        ],
    },
    {
        version: 'nightly-12142026',
        date: 'December 14, 2026',
        items: [
            {
                title: 'The login screen is back',
                subtitle: 'GNOME 51.2 made the login screen fall back to GNOME\'s own look. Andromeda\'s login screen loads again',
                icon: 'andromeda-lock-symbolic',
            },
            {
                title: 'Type your password right away',
                subtitle: 'After you type a username at the login screen, the password field is ready for typing again. Going back also forgets a password you already entered',
                icon: 'andromeda-unlock-symbolic',
            },
        ],
    },
];
