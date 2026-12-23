import {ANDROMEDA, MUTTER_KEYS} from './shortcutCatalog.js';

const glintShortcut = {schema: ANDROMEDA, key: 'magic-pointer-shortcut'};
const clipboardShortcut = {schema: ANDROMEDA, key: 'clipboard-shortcut'};
const dropInShortcut = {schema: ANDROMEDA, key: 'quick-insert-shortcut'};
const dictationShortcut = {schema: ANDROMEDA, key: 'rambler-shortcut'};

export const GLINT_SHAKE_STEP = 'Press the shortcut to start Glint.';

export function isTipVisible(tip, settings) {
    const {featureKey} = tip;
    if (!featureKey)
        return true;
    const keys = Array.isArray(featureKey) ? featureKey : [featureKey];
    return keys.every(key => settings.get_boolean(key));
}

export const TIPS = [
    {
        id: 'glint',
        title: 'Glint',
        summary: 'Wiggle the pointer over anything to ask about it, or act on text, links and images.',
        body: 'Wiggle the pointer over anything on screen to ask an assistant about it, or act on text, links and images.',
        steps: [
            {text: 'Wiggle the pointer over a photo, a paragraph or a link. Or press the shortcut.', shortcut: glintShortcut},
            {text: 'Glint outlines what is under the pointer. Click to pick it.'},
            {text: 'Choose a suggestion, or type your own question.'},
        ],
        scene: 'glint',
        icon: 'magic-pointer-symbolic',
        shortcut: glintShortcut,
        featureKey: 'magic-pointer-enabled',
        tryIt: 'glint',
    },
    {
        id: 'swoop-share',
        title: 'Swoop Share',
        summary: 'Send files to Android phones, Windows PCs and iPhones nearby.',
        body: 'Works with Quick Share on Android phones and Windows PCs, and with LocalSend on iPhone.',
        steps: [
            {text: 'Right-click a file in Files and choose Send to Nearby Device…'},
            {text: 'Pick a nearby device.'},
        ],
        scene: 'quickShare',
        icon: 'andromeda-quick-share-symbolic',
        featureKey: 'quick-share-enabled',
        tryIt: 'swoop-share',
    },
    {
        id: 'phone-link',
        title: 'Phone Link',
        summary: "See your phone's battery, notifications and files from the taskbar.",
        body: "See your Android phone's battery, notifications and files from the taskbar.",
        steps: [
            {text: 'Install and open KDE Connect on your Android phone. Connect both devices to the same Wi-Fi network.'},
            {text: 'Open Phone Link on the taskbar. Under Phones nearby, click Pair next to your phone.'},
            {text: 'Check that the verification keys match, then accept the request on your phone.'},
        ],
        scene: 'phone',
        icon: 'phone-symbolic',
        featureKey: 'phone-enabled',
        tryIt: 'phone-link',
    },
    {
        id: 'web-suggestions',
        title: 'Web suggestions',
        summary: 'Get suggestions from your search engine as you type in the app drawer.',
        body: 'Get suggestions from your search engine as you type in the app drawer.',
        steps: [
            {text: 'Open the app drawer and start typing.'},
            {text: 'Suggestions from your search engine show under your apps.'},
        ],
        scene: 'webSuggestions',
        icon: 'system-search-symbolic',
        featureKey: 'drawer-web-suggestions',
        tryIt: 'drawer',
    },
    {
        id: 'keyboard-quarters',
        title: 'Snap windows to quarters',
        summary: 'Super+arrows fill a half, then a quarter',
        body: 'Put windows side by side without dragging.',
        steps: [
            {text: 'Press Super+Left or Super+Right to fill half the screen.'},
            {text: 'From a half, Super+Up or Super+Down makes it a quarter.'},
            {text: 'Super+Up on a top quarter maximizes it.'},
        ],
        icon: 'andromeda-tile-top-left-symbolic',
        shortcut: {schema: MUTTER_KEYS, key: 'toggle-tiled-left'},
        featureKey: 'window-tiling-quarters',
    },
    {
        id: 'clipboard',
        title: 'Clipboard history',
        summary: 'Everything you copied, at the pointer',
        body: 'Everything you copy is kept, so you can paste something from earlier.',
        steps: [
            {text: 'Press Super+V where you want to paste.', shortcut: clipboardShortcut},
            {text: 'Press a number key to paste its item. Press 1 for your newest copy.'},
            {text: 'Pin the items you use often.'},
        ],
        icon: 'andromeda-paste-symbolic',
        shortcut: clipboardShortcut,
        featureKey: 'clipboard-enabled',
        tryIt: 'clipboard',
    },
    {
        id: 'desks',
        title: 'Desks',
        summary: 'Keep each task on its own desk',
        body: 'Keep each task on its own desk, with its own windows.',
        steps: [
            {text: 'Add a desk from the overview, or from the desk switcher on the taskbar.'},
            {text: 'Ctrl+Super+[ and ] move between desks.'},
            {text: 'Shift+Super+[ and ] take the window along.'},
        ],
        icon: 'desk-switcher-symbolic',
        shortcut: {schema: ANDROMEDA, key: 'desks-switch-next'},
        featureKey: 'desks-enabled',
        tryIt: 'desk-menu',
    },
    {
        id: 'drop-in',
        title: 'Drop-in',
        summary: 'Emoji, symbols and more in any text field',
        body: 'Insert emoji, symbols, math and more into any text field.',
        steps: [{text: 'Press Super+Q in a text field and search.', shortcut: dropInShortcut}],
        icon: 'andromeda-keyboard-symbolic',
        shortcut: dropInShortcut,
        featureKey: 'quick-insert-enabled',
    },
    {
        id: 'dictation',
        title: 'Dictation',
        summary: 'Talk instead of typing: clean text is typed in',
        body: 'Talk the way you talk, and clean text is typed into the focused field. It all runs on this computer.',
        steps: [
            {text: 'Click in a text field.'},
            {text: 'Hold Super+D and talk, then let go.', shortcut: dictationShortcut},
            {text: 'Or pick Dictate in Drop-in, talk, and press Enter.', shortcut: dropInShortcut},
        ],
        scene: 'dictation',
        icon: 'andromeda-microphone-symbolic',
        shortcut: dictationShortcut,
        prefsPage: 'top-bar/dictation',
    },
    {
        id: 'time-to-leave',
        title: 'Know when to leave',
        summary: 'Travel times for events with an address',
        body: 'At a Glance, beside the clock, tells you when to leave for events with an address, by car or public transit.',
        steps: [
            {text: 'Add an address to an event in your calendar.'},
            {text: 'In the 3 hours before it, open the calendar from the clock and press Travel time.'},
            {text: 'Look for "Leave by" beside the clock, about an hour before you need to go.'},
        ],
        icon: 'mark-location-symbolic',
        prefsPage: 'top-bar/glance-travel',
        settingsLabel: 'Time to leave settings',
    },
];
