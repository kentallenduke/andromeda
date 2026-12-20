import {browserTheme, currentBrowserTheme, parseBrowserTheme, publishBrowserTheme, setBrowserThemeSink} from '../lib/browserTheme.js';

function equal(actual, expected, message) {
    if (JSON.stringify(actual) !== JSON.stringify(expected))
        throw new Error(`${message}: got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
}

const roles = {
    surface: 0xff010203,
    surfaceContainerLowest: 0xff040506,
    surfaceContainerLow: 0xff070809,
    surfaceContainer: 0xff0a0b0c,
    surfaceContainerHigh: 0xff0d0e0f,
    surfaceContainerHighest: 0xff101112,
    onSurface: 0xff131415,
    onSurfaceVariant: 0xff161718,
    primary: 0xff191a1b,
    primaryContainer: 0xff1c1d1e,
    onPrimaryContainer: 0xff1f2021,
    outlineVariant: 0xff222324,
};

const lightExpected = {
    dark: false,
    colors: {
        frame: '#0d0e0f',
        frame_inactive: '#0d0e0f',
        sidebar: '#0d0e0f',
        toolbar: '#070809',
        tab_selected: '#040506',
        toolbar_field: '#0d0e0f',
        toolbar_field_focus: '#0d0e0f',
        popup: '#070809',
        ntp_background: '#010203',
        ntp_card_background: '#040506',
        tab_text: '#131415',
        bookmark_text: '#131415',
        toolbar_field_text: '#131415',
        toolbar_field_text_focus: '#131415',
        popup_text: '#131415',
        sidebar_text: '#131415',
        ntp_text: '#131415',
        tab_background_text: '#161718',
        icons: '#161718',
        tab_line: '#191a1b',
        toolbar_field_border_focus: '#191a1b',
        icons_attention: '#191a1b',
        toolbar_field_highlight: '#1c1d1e',
        popup_highlight: '#1c1d1e',
        sidebar_highlight: '#1c1d1e',
        toolbar_field_highlight_text: '#1f2021',
        popup_highlight_text: '#1f2021',
        sidebar_highlight_text: '#1f2021',
        toolbar_top_separator: '#222324',
        toolbar_bottom_separator: '#222324',
        popup_border: '#222324',
        sidebar_border: '#222324',
    },
};

const darkExpected = {
    dark: true,
    colors: {
        ...lightExpected.colors,
        frame: '#0a0b0c',
        frame_inactive: '#0a0b0c',
        sidebar: '#0a0b0c',
        toolbar: '#0d0e0f',
        tab_selected: '#101112',
        toolbar_field: '#070809',
        toolbar_field_focus: '#070809',
        popup: '#0d0e0f',
        ntp_card_background: '#0d0e0f',
    },
};

const lightJson = browserTheme(roles, false);
const darkJson = browserTheme(roles, true);
equal(JSON.parse(lightJson), lightExpected, 'light theme maps all 32 Firefox keys');
equal(JSON.parse(darkJson), darkExpected, 'dark theme maps all 32 Firefox keys');
equal(Object.keys(JSON.parse(lightJson).colors).length, 32, 'light theme key count');
equal(Object.keys(JSON.parse(darkJson).colors).length, 32, 'dark theme key count');

equal(currentBrowserTheme(), '', 'initial theme is empty');
const first = [];
const second = [];
setBrowserThemeSink(text => first.push(text));
publishBrowserTheme('');
equal(first, [], 'unchanged empty text does not notify sink');
publishBrowserTheme(lightJson);
publishBrowserTheme(lightJson);
equal(first, [lightJson], 'unchanged theme text does not notify sink twice');
equal(currentBrowserTheme(), lightJson, 'current theme updates');

setBrowserThemeSink(text => second.push(text));
publishBrowserTheme(darkJson);
equal(first, [lightJson], 'replaced sink receives no further updates');
equal(second, [darkJson], 'new sink receives updates');
equal(currentBrowserTheme(), darkJson, 'current theme updates with replaced sink');

setBrowserThemeSink(null);
publishBrowserTheme('');
equal(second, [darkJson], 'null sink receives no further updates');
equal(currentBrowserTheme(), '', 'current theme clears with null sink');

equal(parseBrowserTheme(lightJson), lightExpected, 'parseBrowserTheme accepts full light theme');
equal(parseBrowserTheme(darkJson), darkExpected, 'parseBrowserTheme accepts full dark theme');
const small = JSON.stringify({dark: false, colors: {frame: '#1a2b3c'}});
equal(parseBrowserTheme(small + ' '.repeat(8192 - small.length)), {dark: false, colors: {frame: '#1a2b3c'}},
    'parseBrowserTheme accepts exact 8 KiB payload');
for (const invalid of [
    '', null, 'null', '{', '[]',
    small + ' '.repeat(8193 - small.length),
    JSON.stringify({dark: 1, colors: {frame: '#1a2b3c'}}),
    JSON.stringify({dark: false, colors: {}}),
    JSON.stringify({dark: false, colors: {frame: '#1a2b3c'}, extra: 1}),
    JSON.stringify({dark: false, colors: {unknown: '#1a2b3c'}}),
    JSON.stringify({dark: false, colors: {frame: '#123'}}),
    JSON.stringify({dark: false, colors: {frame: '#1a2b3c4d'}}),
    JSON.stringify({dark: false, colors: {frame: 'rgb(1, 2, 3)'}}),
])
    equal(parseBrowserTheme(invalid), null, `parseBrowserTheme rejects ${invalid}`);

print('Browser theme mapping and holder checks PASS');
